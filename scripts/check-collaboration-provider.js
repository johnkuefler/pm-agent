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
const { createGptLiveMeetingRelay } = require('../src/surfaces/meeting/gpt-live-relay');

async function main() {
  if (!process.env.OPENAI_API_KEY || !process.env.ANTHROPIC_API_KEY) throw new Error('Both voice and knowledge provider credentials are required.');
  process.env.NORA_VOICE_LOOKUPS_ENABLED = '1';
  const wav = await fs.readFile(process.argv[2]);
  const offset = wav.indexOf('data', 12);
  if (offset < 0 || wav.readUInt32LE(24) !== 24000 || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16) throw new Error('Use 24 kHz mono PCM16.');
  const data = wav.subarray(offset + 8, offset + 8 + wav.readUInt32LE(offset + 4));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-provider-check-'));
  const store = collaborationStore({ directory, postgres: () => false });
  const server = http.createServer();
  const scopeNow = () => ({ revision:'fixture',resources:['handbook'], catalog:{ handbook:{ type:'confluence', title:'Pilot handbook' } } });
  const report = { reads:0, references:0, confirmed_model:null, answer_audio_bytes:0, verified_spoken_answer:false,
    knowledge_provider_ms: 0, lookup_wall_ms: 0 };
  let answerAt, endOfQuestion, speech = '', started = false, done = false, connection;
  const answer = async opts => {
    const start = Date.now();
    const ask = async (...args) => {
      const before = Date.now();
      try { return await require('axios').post(...args); }
      finally { report.knowledge_provider_ms += Date.now() - before; }
    };
    try { return await answerKnowledge({ ...opts, scopeNow, financial:() => false, post: ask, lookup:async () => {
    report.reads++;
    return { resource:'handbook',documentId:'record',title:'Pilot handbook',url:'https://example.org/pilot',content:'The pilot checklist reviewer is Casey.' };
    } }); } finally { report.lookup_wall_ms += Date.now() - start; }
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
        report.references=refs.length; answerAt=Date.now(); return '';
      } }) }) });
  try {
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    connection = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws/gpt-live?token=local');
    connection.on('message', raw => {
      const msg=JSON.parse(raw);
      if (msg.type==='session.started') { started=true; report.confirmed_model=msg.session?.model; }
      if (msg.type==='session.output_audio.delta' && answerAt) report.answer_audio_bytes+=Buffer.from(msg.delta,'base64').length;
      if (msg.type==='session.output_transcript.delta') speech+=msg.delta;
      if (msg.type==='error') report.provider_error=msg.error?.code || 'voice_error';
      if (report.references && /\bCasey\b/i.test(speech) && report.answer_audio_bytes) {
        done=true; report.verified_spoken_answer=true;
        report.question_end_to_verified_reply_ms ||= Date.now()-endOfQuestion;
      }
    });
    const deadline=Date.now()+45000;
    while (!started && Date.now()<deadline && !report.provider_error) await delay(25);
    if (!started) throw new Error('Voice session did not start.');
    endOfQuestion=Date.now()+data.length/48;
    for (let pos=0; Date.now()<deadline && !done; pos+=4800) {
      const pcm=pos<data.length ? data.subarray(pos,pos+4800) : Buffer.alloc(4800);
      connection.send(JSON.stringify({type:'session.input_audio.append',audio:pcm.toString('base64')}));
      await delay(100);
    }
    if(done) {
      await delay(1200);
      connection.close();
      const until=Date.now()+6000;
      while(report.captioned===undefined && Date.now()<until)await delay(50);
    }
    console.log(JSON.stringify(report));
    if (!done) throw new Error('A source-backed spoken answer was not confirmed.');
    if (!report.compared || report.diverged)throw new Error('Relay caption check needs inspection.');
    if (!report.sourceChecks || report.sourceConcerns)throw new Error('Lookup evidence check needs inspection.');
  } finally {
    connection?.terminate(); service.close(); server.close();
    await fs.rm(directory,{force:true,recursive:true});
  }
}
main().catch(e=>{ console.error(e.message); process.exitCode=1; });
