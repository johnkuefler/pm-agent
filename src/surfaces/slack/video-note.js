'use strict';
const {signedActor}=require('./drive-pdfs');
const {hash}=require('../../runtime/source-attestation');
const {keyFor}=require('../../runtime/collaboration-store');
const {profiles}=require('../../runtime/brain/emotion');
const {fetchSlackChannelHistory,shareVideoDraft}=require('./web-api');
const connectionId='native-nora-video', toolName='private_video_draft';
const isVideo=job=>job.connection_id===connectionId && job.tool_name===toolName;
const fallback='I couldn’t verify a private recording. Send me a new DM with who it’s for and what you want them to hear.';
function capability(decision){
  if(!['recording','video_help'].includes(decision?.route))return '';
  return '\nCurrent Slack capability, separate from your inline tools. You CAN record narrated tutorials as a playable video in a verified staff DM. You can demonstrate supported Teamwork workflows with sample data, record isolated browser exercises, or illustrate documented steps. For an ability question, answer only the distinction asked about in one natural, present-tense sentence. No feature list, speculation about earlier replies, job status or offer of more work. Respect requests for text only. Only report an actual delivery with a verified receipt.';
}
function videoNotes({store,bind,authorized,queue,post,financial,clock=Date.now,
  social,personal,browser,history=fetchSlackChannelHistory,share=shareVideoDraft,voice,render,sources,ask,produce}) {
  const safe=text=>typeof text==='string' && text.length<=1600 && !financial(text)
    && !/(?:https?:|www\.|[<>@\\{}]|\b(?:password|passcode|secret|token|api key)\b)/i.test(text);
  const requestSafe=text=>{
    if(safe(text))return true;
    if(typeof text!=='string'||text.length>1600||financial(text))return false;
    const page=require('./tutorial/studio').destination(text);
    return !!page&&page.text!==text&&safe(page.text)&&!!page.text.replace("the public page at "+page.product,"").trim();
  };
  // Run the same appraisal before the workflows being demonstrated.
  // "Show me how to create a task" inside a video request isn't a write.
  const screened=new WeakSet();
  async function inbound(event,source) {
    const turn=require('./turn').turn(event);
    if(event?.channel_type!=='im'||event.type!=='message'||event.subtype||event.files?.length||
      event.thread_ts||!requestSafe(event.text)||(turn?.route!=='recording' && turn?.kind!=='record')||
      !signedActor(event,source))return null;
    screened.add(source);
    const decision=await social.plan(event.text,personal.profile(source),[],undefined,true);
    if(decision.kind==='record'&&await request(event,source,decision,true))return '';
    return null;
  }
  async function request(event,source,decision,early=false) {
    if(!early&&screened.has(source))return false;
    if(decision.kind!=='record'||!event||!signedActor(event,source)||event.subtype||event.file_ids?.length
        || event.thread_ts || !/^D[A-Z0-9]+$/.test(event.channel) || !requestSafe(event.text))return false;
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
      message='I’ll check the details first. If I can verify them, I’ll put the video here for you to review.';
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
        && requestSafe(m.text) && hash(m.text)===args.digest ? m.text : null;
    };
    let producingTutorial=false;
    try{
      const text=await current();
      if(!text)return {message:fallback};
      const speaker=voice || require('./video-voice');
      const style=profiles[args.level].instruction+(args.plain?' Plain delivery without jokes.':'');
      const studio=require('./tutorial/studio'),source=studio.destination(text);
      const plan=speaker.plan?await speaker.plan(source?.text||text,style):{intent:'record',script:await speaker.write(text,style)};
      if(!safe(text)&&!['public','supplied'].includes(plan.intent))return {message:fallback};
      if(['slack','teamwork','supplied','guide','public'].includes(plan.intent)){
        producingTutorial=true;
        const live=plan.intent==='teamwork'||plan.intent==='public'&&plan.screen==='project';
        const footage=plan.footage===true;
        const workspace=!live&&(plan.intent==='public'||plan.intent==='supplied'&&footage)&&
          ['assignments','workspace','comments','project'].includes(plan.screen);
        const assignments=(live||workspace)&&['assignments','comments'].includes(plan.screen);
        let lesson;
        if(source&&['public','supplied'].includes(plan.intent)){
          lesson=await studio.record({source,style,bridge:browser,current,safe,ask});
          if(!lesson)return {message:'I couldn’t verify the complete workflow in this practice session. I held off sending a partial recording.'};
        }else if(assignments){
          lesson=await require('./tutorial/assignments').record({text,style,safe,current,bridge:browser,ask,comments:plan.screen==='comments'});
        }else if(live||workspace){
          const manual=plan.intent==='public'&&safe(plan.query)&&plan.query?
            signal=>require('./tutorial/public-guide').manuals(plan.query,signal,sources?.manualTransport):null;
          if(browser?.ready())lesson=await require('./tutorial/browser').walkthrough({text,style,bridge:browser,safe,current,ask,workspace,manual});
          if(!lesson&&!await current())return {message:fallback};
        }
        if(!lesson&&assignments)return {message:'I couldn’t verify the example in My tasks. I held the video so you don’t get a checklist with the screens missing.'};
        if(!lesson&&!live&&!footage)lesson=await require('./tutorial/guide').prepare({plan,text,style,safe,origin:o,sources,ask});
        if(!lesson)return {message:'I couldn’t verify all the steps, so I held off recording. Send a new video request with the steps or the exact Confluence page title and I can make an illustrated walkthrough.'};
        const allowed=async()=>Boolean(await current()&&(!lesson.valid||await lesson.valid()));
        const production=produce||require('./tutorial/production');
        if(!await current())return {message:fallback};
        const takes=await production.narrate(lesson,speaker,style,o.team+'/'+o.requester,safe);
        const bytes=await production.render(lesson,takes);
        if(!await allowed())return {message:fallback};
        producingTutorial=false;
        const file=await share(o.channel,bytes,allowed,undefined,{title:lesson.title,url:lesson.url,example:lesson.kind!=='guide',...(lesson.kind==='browser'?{recorded:true}:{}),...(lesson.workspace?{workspace:true}:{}),...(lesson.clips?.some(c=>c.example)?{practice:true}:{}),...(lesson.studio?{studio:true}:{})});
        return {file};
      }
      if(plan.intent!=='record')return {message:'I only make private drafts here. For a tutorial, ask me to make a video and tell me which process to show.'};
      const script=plan.script;
      if(!safe(script)||/^skip\b/i.test(script)||script.length<25||script.length>355)
        return {message:'I need a little more direction. In one DM, ask me to record a short video and include the audience and main point. I’ll keep the draft private.'};
      // Retry a private take once. Never retry the upload or relax the script check.
      let recording;
      for(let attempt=0;attempt<2;attempt++){
        if(attempt && !await current())return {message:fallback};
        const take=await speaker.record(script,style,o.team+'/'+o.requester).catch(()=>null);
        if(take && safe(take.words.map(w=>w.text).join('')) && speaker.matches(script,take.words)){
          recording=take;
          break;
        }
      }
      if(!recording)throw Error('Take mismatch');
      const bytes=await (render || require('./video-render').render)(recording);
      if(!await current())return {message:fallback};
      const file=await share(o.channel,bytes,current);
      return {file};
    }catch{
      if(producingTutorial)return {message:'I couldn’t finish and verify the recording. Nothing was shared. Please try the video request again.'};
      throw Error('Private preview not confirmed');
    }
  }
  return {inbound,request,execute,capability};
}
module.exports={videoNotes,isVideo,connectionId};
