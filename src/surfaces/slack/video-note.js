'use strict';
const {signedActor}=require('./drive-pdfs');
const {hash}=require('../../runtime/source-attestation');
const {keyFor}=require('../../runtime/collaboration-store');
const {profiles}=require('../../runtime/brain/emotion');
const {fetchSlackChannelHistory,shareVideoDraft}=require('./web-api');
const connectionId='native-nora-video', toolName='private_video_draft';
const isVideo=job=>job.connection_id===connectionId && job.tool_name===toolName;
const fallback='I couldn’t verify a private recording. Send me a new DM with who it’s for and what you want them to hear.';
function videoNotes({store,bind,authorized,queue,post,financial,clock=Date.now,
  history=fetchSlackChannelHistory,share=shareVideoDraft,voice,render}) {
  const safe=text=>typeof text==='string' && text.length<=1600 && !financial(text)
    && !/(?:https?:|www\.|[<>@\\{}]|\b(?:password|passcode|secret|token|api key)\b)/i.test(text);
  async function request(event,source,decision) {
    if(decision.kind!=='record'||!event||!signedActor(event,source)||event.subtype||event.file_ids?.length
        || event.thread_ts || !/^D[A-Z0-9]+$/.test(event.channel) || !safe(event.text))return false;
    const {channel,user,ts}=event;
    let message=fallback;
    try {
      const origin=await bind({kind:'slack',channel,requester:user,thread_ts:null},source);
      const key=keyFor('videonote',[origin.team,channel,user,ts]);
      const claim=await store.update(key,old=>old ? null : {expires:clock()+86400000});
      if(!claim.changed)return true;
      // Queue a reference, never the private request or a proposed audience.
      await queue({connectionId,toolName,origin,label:'your private video draft',
        args:{ts,digest:hash(event.text),level:decision.level,plain:decision.plain}});
      message='I’m making a short video draft. I’ll put it here for you to review.';
    }catch{ /* No queue receipt means no promise. */ }
    await post({channel,inboundTs:ts},message);
    return true;
  }
  async function execute(job) {
    const {origin:o,args}=job;
    const current=async()=>{
      if(!isVideo(job)||!/^\d+\.\d+$/.test(args?.ts || '')||Math.abs(clock()-Number(args.ts)*1000)>30*60000||!/^D[A-Z0-9]+$/.test(o.channel)||o.thread_ts!==null
          || !await authorized(o))return null;
      const m=(await history(o.channel,args.ts,1))?.[0];
      return m && !m.edited && !m.bot_id && !m.subtype && m.user===o.requester && m.ts===args.ts
        && safe(m.text) && hash(m.text)===args.digest ? m.text : null;
    };
    try{
      const text=await current();
      if(!text)return {message:fallback};
      const speaker=voice || require('./video-voice');
      const style=profiles[args.level].instruction+(args.plain?' Plain delivery without jokes.':'');
      const script=await speaker.write(text,style);
      if(!safe(script)||/^skip\b/i.test(script)||script.length<25||script.length>355)
        return {message:'I need a little more direction. In one DM, ask me to record a short video and include the audience and main point. I’ll keep the draft private.'};
      const recording=await speaker.record(script,style,o.team+'/'+o.requester);
      const spoken=recording.words.map(w=>w.text).join('');
      if(!safe(spoken)||!speaker.matches(script,recording.words))throw Error('Take mismatch');
      const bytes=await (render || require('./video-render').render)(recording);
      if(!await current())return {message:fallback};
      const file=await share(o.channel,bytes,current);
      return {file};
    }catch{throw Error('Private preview not confirmed');}
  }
  return {request,execute};
}
module.exports={videoNotes,isVideo,connectionId};
