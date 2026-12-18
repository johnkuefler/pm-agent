'use strict';

// Uses paid provider calls and a local fixture document. Supply a 24 kHz mono PCM16 WAV
// asking Nora to look up who reviews the checklist in the pilot handbook.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { answerKnowledge } = require('../src/runtime/knowledge-answer');
const { collaborationStore } = require('../src/runtime/collaboration-store');
const { voiceLookup } = require('../src/surfaces/meeting/live-lookup');
const { createGptLiveMeetingRelay, DEFAULT_MODEL } = require('../src/surfaces/meeting/gpt-live-relay');

// Match the relay's PCM16 energy gate. Silence and captions alone are not speech.
function audible(pcm, threshold = 125) {
  let energy=0;
  for (let i=0;i+1<pcm.length;i+=2) energy+=pcm.readInt16LE(i)**2;
  return energy>(pcm.length>>1)*threshold**2;
}

function observeReply(report, reviewer) {
  let speech='';
  return (msg, elapsed) => {
    if (msg.type==='session.output_audio.delta') {
      const pcm=Buffer.from(msg.delta,'base64');
      if (!audible(pcm)) return;
      report.question_end_to_first_audio_ms ??= elapsed;
      if (report.references) report.answer_audio_bytes+=pcm.length;
    }
    if (msg.type==='session.output_transcript.delta' && report.references) speech+=msg.delta;
    if (report.answer_audio_bytes && speech.toLowerCase().split(/\W+/).includes(reviewer.toLowerCase())) {
      report.question_end_to_verified_reply_ms ??= elapsed;
      report.verified_spoken_answer=true;
    }
  };
}

function pilot(site,report,reviewer,deep=false) {
  // Only the MCP boundary is local. The real adapter still validates scope,
  // distinguishes a site search from a bound page and requires a full read.
  const page={id:'7258',spaceId:'21',type:'page',status:'current',title:'Pilot handbook',
    body:(deep?'The building has designated parking spaces for visitors. '.repeat(170):'')+'The pilot checklist reviewer is '+reviewer+'.'};
  const resource={type:'confluence',transport:'mcp',cloudId:'fixture',title:site?'Agency site':page.title,
    link:'https://example.org/'+(site?'{pageId}':page.id),
    ...(site?{entireSite:true}:{spaceId:page.spaceId,pageId:page.id})};
  const scopeNow=()=>({revision:'fixture',resources:['docs'],catalog:{docs:resource}});
  const lookup=require('../src/runtime/knowledge-service').knowledgeService({financial:()=>false,
    callKnowledgeTool:async (source,tool,args)=>{
      if(source!=='confluence'||args.cloudId!==resource.cloudId)throw Error('Outside fixture.');
      if(site && tool==='searchConfluenceUsingCql'){
        report.searches++;
        const match=[...args.cql.matchAll(/~ "([^"]+)"/g)].some(([,q])=>
          (page.title+' '+page.body).toLowerCase().includes(q.toLowerCase()));
        return {structuredContent:{results:match?[{id:page.id,title:page.title,type:page.type}]:[]}};
      }
      if(tool!=='getConfluencePage'||args.pageId!==page.id)throw Error('Unknown fixture page.');
      report.reads++;
      return {structuredContent:page};
    }});
  return {scopeNow,lookup};
}

async function main() {
  if (!process.env.OPENAI_API_KEY || !process.env.ANTHROPIC_API_KEY) throw new Error('Both voice and knowledge provider credentials are required.');
  process.env.NORA_VOICE_LOOKUPS_ENABLED = '1';
  const wav = await fs.readFile(process.argv[2]);
  const offset = wav.indexOf('data', 12);
  if (offset < 0 || wav.readUInt32LE(24) !== 24000 || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16) throw new Error('Use 24 kHz mono PCM16.');
  const data = wav.subarray(offset + 8, offset + 8 + wav.readUInt32LE(offset + 4));
  // Timestamp the actual last voiced input packet. Ignore trailing WAV silence
  // and timer drift while forwarding the recording in real time.
  let lastVoice=Math.floor((data.length-1)/960)*960;
  while(lastVoice>=0 && !audible(data.subarray(lastVoice,lastVoice+960),160))lastVoice-=960;
  if(lastVoice<0)throw Error('No audible input.');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-provider-check-'));
  const store = collaborationStore({ directory, postgres: () => false });
  const server = http.createServer();
  const site=process.argv.includes('--site');
  const report = { fixture:site?'site':'page', searches:0, reads:0, references:0, confirmed_model:null,
    answer_audio_bytes:0, verified_spoken_answer:false, knowledge_calls:0, knowledge_provider_ms:0, lookup_wall_ms:0 };
  const reviewers=['Morgan','David','Lisa','Kevin'];
  const reviewer=reviewers[require('node:crypto').randomInt(reviewers.length)];
  const semantic=process.argv.includes('--semantic');
  const {scopeNow,lookup}=pilot(site,report,reviewer,semantic);
  const internalContext=semantic ? await require('../test/helpers/semantic-memory').pilotContext(scopeNow().catalog.docs,lookup,report) : undefined;
  const observe=observeReply(report,reviewer);
  let endOfQuestion, started=false, connection;
  report.appraisal_enabled=process.env.NORA_MEETING_APPRAISAL==='1';
  const answer = async opts => {
    const start = Date.now();
    // Separate caption and appraisal latency from the source read and synthesis.
    if(endOfQuestion!==undefined)report.question_end_to_lookup_start_ms ??= start-endOfQuestion;
    const ask = async (...args) => {
      report.knowledge_calls++;
      const before = Date.now();
      try { return await require('axios').post(...args); }
      finally { report.knowledge_provider_ms += Date.now() - before; }
    };
    try { return await answerKnowledge({ ...opts, internalContext, scopeNow, financial:() => false, post: ask, lookup }); }
    finally { report.lookup_wall_ms += Date.now() - start; }
  };
  const session = {muted:false,direct:true};
  const service = createGptLiveMeetingRelay({ server, apiKey:process.env.OPENAI_API_KEY, resolveBotId:() => 'fixture',
    recordVoice:async stats=>{
      report.captioned=stats.captioned||0;
      report.compared=stats.lookupCompared||0;
      report.diverged=stats.lookupDiverged||0;
      report.sourceChecks=stats.voiceSources||0;
      report.sourceConcerns=stats.voiceSourceConcerns||0;
    },
    getSession:() => session, voiceAccess:async () => ({ muted:false, mode:'conversation', canLookup:()=>true,
      valid:() => true, scopeNow, greet:async () => false,
      bridge:opts => voiceLookup({ ...opts,bot:'fixture',store,scopeNow,answer,references:async refs => {
        report.references=refs.length;
        if(endOfQuestion!==undefined)report.question_end_to_lookup_ms=Date.now()-endOfQuestion;
        return '';
      } }) }) });
  try {
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    connection = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws/gpt-live?token=local');
    connection.on('message', raw => {
      const msg=JSON.parse(raw);
      if (msg.type==='session.started') { started=true; report.confirmed_model=msg.session?.model; }
      if (msg.type==='error') report.provider_error=msg.error?.code || 'voice_error';
      if(endOfQuestion!==undefined)observe(msg,Date.now()-endOfQuestion);
    });
    const deadline=Date.now()+45000;
    while (!started && Date.now()<deadline && !report.provider_error) await delay(25);
    if (!started) throw new Error('Voice session did not start.');
    if (report.confirmed_model!==DEFAULT_MODEL) throw new Error('Unexpected voice model: '+report.confirmed_model);
    for (let pos=0; Date.now()<deadline && !report.verified_spoken_answer && !report.provider_error; pos+=4800) {
      if(pos<=lastVoice && pos+4800>lastVoice)endOfQuestion=Date.now();
      const pcm=pos<data.length ? data.subarray(pos,pos+4800) : Buffer.alloc(4800);
      connection.send(JSON.stringify({type:'session.input_audio.append',audio:pcm.toString('base64')}));
      await delay(100);
    }
    if(report.verified_spoken_answer) {
      await delay(1200);
      connection.close();
      const until=Date.now()+6000;
      while(report.captioned===undefined && Date.now()<until)await delay(50);
    }
    console.log(JSON.stringify(report));
    if(semantic && !report.semantic_hits)throw new Error('No semantic match');
    if (site && !semantic && !report.searches)throw new Error('Site discovery was not exercised.');
    if (!report.verified_spoken_answer || !report.reads || !report.references) throw new Error('A source-backed spoken answer was not confirmed.');
    if (!report.compared || report.diverged)throw new Error('Relay caption check needs inspection.');
    if (!report.sourceChecks || report.sourceConcerns)throw new Error('Lookup evidence check needs inspection.');
  } finally {
    connection?.terminate(); service.close(); server.close();
    await fs.rm(directory,{force:true,recursive:true});
  }
}
module.exports={observeReply,pilot};
if(require.main===module)main().catch(e=>{ console.error(e.message); process.exitCode=1; });
