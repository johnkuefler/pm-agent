'use strict';

const {randomBytes}=require('node:crypto');
const {keyFor}=require('../../runtime/collaboration-store');
const {hash}=require('../../runtime/source-attestation');
const {signedActor}=require('./drive-pdfs');
const {fetchSlackChannelHistory}=require('./web-api');
const {browserAgent,scope,unsafe,denied}=require('./browser-agent');

const key=code=>keyFor('browserapproval',code);
const same=(a,b)=>a.binding===b.binding&&a.team===b.team&&a.requester===b.requester&&a.channel===b.channel;
const command=/^(approve|cancel) browser ([a-f0-9]{16})$/i;
const eligible=e=>e&&!e.edited&&!e.bot_id&&!e.app_id&&!e.files?.length&&!e.file_ids?.length&&!e.thread_ts&&!e.subtype;
const unavailable='I couldn’t verify this browser request. Send a fresh request in your one-to-one DM with me.';
const invalid='That approval is unavailable, expired or already used. I didn’t start another action.';
const fingerprint=p=>hash([p.code,p.plan,p.origin,p.digest,p.expires]);
const active=(p,now)=>p&&p.expires>now&&p.id===fingerprint(p);
function describe(plan){
  if(plan.type==='priority')return 'Teamwork training, Website launch\nCheck the contact form ('+plan.task+')\nPriority from '+plan.before+' to '+plan.to+'\n'+plan.taskUrl;
  return ['Public form on '+plan.page,'POST to '+plan.destination,'Button '+JSON.stringify(plan.submit),
    ...plan.fields.map((f,i)=>f.label+' ('+f.name+') = '+JSON.stringify(plan.values[i]))].join('\n');
}
function browserTasks({store,access,bridge,bind,authorized,queue,financial,get,ask,history=fetchSlackChannelHistory,now=Date.now}){
  const agent=browserAgent({get,financial,ask});
  const member=async o=>(await access.verifiedStaff([o.requester],o.team))?.[0];
  async function current(o,digest){
    const age=now()-Number(o.request_ts)*1000;
    if(!(age>=-30000&&age<1800000)||!o.channel.startsWith('D')||o.thread_ts!==null||!await authorized(o))throw Error('Expired');
    const m=(await history(o.channel,o.request_ts,1))?.[0];
    if(!eligible(m)||m.ts!==o.request_ts||m.user!==o.requester||hash(m.text)!==digest)throw Error('Request changed');
    return m.text;
  }
  const submit=(origin,args)=>queue({origin,args,connectionId:'native-nora-browser',toolName:'browser_task',label:'Browser task'});
  async function decision(match,o,text){
    const code=match[2].toLowerCase(),cancel=match[1].toLowerCase()==='cancel';
    await current(o,hash(text));
    const r=await store.update(key(code),p=>{
      if(!active(p,now())||!same(p.origin,o))return;
      if(cancel&&['pending','review','queued'].includes(p.state))return {...p,state:'cancelled'};
      if(!cancel&&p.state==='pending'&&Number(o.request_ts)>Number(p.origin.request_ts))
        return {...p,approval:o,proof:hash(text),state:p.plan.type==='form'?'review':'queued'};
    });
    if(!r.changed)return invalid;
    if(cancel)return 'Cancelled. I won’t send that change.';
    if(r.value.state==='review')return 'I saved your approval. A dashboard operator must also approve this submission in Nora Connections before it expires.';
    await submit(r.value.origin,{code,digest:r.value.digest});
    return 'I’ll recheck the task and confirm the result here.';
  }
  async function handle(e,source,force=false){
    if(e?.channel_type!=='im')return;
    const decisionForTurn=require('./turn').turn(e);
    if(!force && decisionForTurn && !/^(?:approve|cancel) browser\b/i.test(e.text.trim())){
      if(decisionForTurn.route!=='browser')return;
      force=true;
    }
    const text=e.text||'',input=text.trim(),match=input.match(command);
    if(!force&&!/^(?:approve|cancel) browser\b/i.test(input)&&!/\b(?:use|using|via|in|with|through|open|from) (?:(?:your|the|a|hosted|web|cloud) ){0,3}browser\b/i.test(input)&&
      !(/\b(?:look|check|read|compare|review|browse|inspect|open|summarize|find|explain|visit|submit|what|how|which)\b/i.test(input)&&
      /https:\/\/(?![^/ ]*(?:teamwork\.com|google\.com|zoom\.us|slack\.com|atlassian\.net)(?:\/|\b))/i.test(input))&&
      !(/\b(?:training task|check the contact form|41936171)\b/i.test(input)&&/\bpriority\b/i.test(input)))return;
    if(e.type!=='message'||!eligible(e)||!signedActor(e,source)||!e.channel.startsWith('D'))return unavailable;
    try{
      const o=await bind({kind:'slack',channel:e.channel,requester:e.user,thread_ts:null},source);
      if(!await member(o))return unavailable;
      if(match)return await decision(match,o,text);
      if(/^(?:approve|cancel) browser\b/i.test(input))return invalid;
      if(!bridge||text.length>3800||unsafe.test(text)||financial(text)||!scope(text))return denied;
      await submit(o,{digest:hash(text)});
      return 'I’ll check that in my browser and report back here. I’ll ask before making any changes.';
    }catch{return unavailable;}
  }
  function attach(defs,executors,source,text){
    const e={...source?.source_snapshot?.event,text};
    if(!bridge||!eligible(e)||!signedActor(e,source)||!scope(text))return;
    defs.push({name:'nora_browser',description:'Use the hosted browser when a dedicated tool cannot inspect a public HTTPS link in this DM or a Teamwork training screen. This queues the exact original request. The result arrives privately. Changes always need a separate exact review. Never try an alternate write, invent an approval code or claim completion.',
      input_schema:{type:'object',properties:{},additionalProperties:false}});
    executors.nora_browser=()=>handle(e,source,true);
  }
  async function propose(plan,origin,digest){
    const code=randomBytes(8).toString('hex');
    const p={plan,code,origin,digest,state:'pending',expires:now()+900000};
    p.id=fingerprint(p);
    const details=describe(plan);
    if(financial(details)||unsafe.test(details)||details.length>2700||!(await store.update(key(code),old=>old?null:p)).changed)throw Error('Invalid proposal');
    return {text:'Nothing has changed yet. Please review this exact action.\n'+'\x60\x60\x60\n'+details+'\n\x60\x60\x60\n'+
      (plan.type==='form'?'An operator must also approve this external submission. ':'')+
      'Within 15 minutes, reply with \x60Approve browser '+code+'\x60 or \x60Cancel browser '+code+'\x60.',...(plan.space&&{space:plan.space}),proposal:code};
  }
  async function list(){
    return (await store.scan('browserapproval')).map(r=>r.value).filter(p=>active(p,now())&&p.state==='review'&&p.plan.type==='form')
      .map(p=>({code:p.code,id:p.id,requester:p.origin.requester,expires:p.expires,details:describe(p.plan)}));
  }
  async function decide({code,id,action}={}){
    if(!/^[a-f0-9]{16}$/.test(code)||!['approve','deny'].includes(action))return false;
    const r=await store.update(key(code),p=>active(p,now())&&p.id===id&&p.state==='review'&&p.plan.type==='form'
      ?{...p,operator:{id,action,at:now()},state:action==='approve'?'queued':'denied'}:null);
    if(!r.changed)return false;
    await submit(r.value.origin,{code,digest:r.value.digest});
    return true;
  }
  async function commit({origin,args},rpc,show){
    const k=key(args.code),p=await store.read(k);
    if(!active(p,now())||!same(origin,p.origin)||p.digest!==args.digest||origin.request_ts!==p.origin.request_ts)return {text:invalid};
    if(p.state==='denied')return {text:'An operator declined that form submission. Nothing was sent.'};
    if(p.state!=='queued'||!p.approval||!same(p.approval,p.origin))return {text:invalid};
    const a=p.plan,form=a.type==='form';
    if(form&&(p.operator?.id!==p.id||p.operator.action!=='approve'))return {text:invalid};
    async function verify(){
      const [,reply,actor]=await Promise.all([current(p.origin,p.digest),current(p.approval,p.proof),member(origin)]);
      if(!actor||financial(describe(a))||reply.trim().toLowerCase()!=='approve browser '+p.code||
        (!form&&(a.type!=='priority'||!await agent.allowed(actor,a.space,true))))throw Error('Grant changed');
    }
    await verify();
    if(form){
      const screen=await rpc({op:'webStart',urls:[a.page]});
      if(screen.url!==a.page||!screen.forms.some(f=>f.fingerprint===a.fingerprint&&f.destination===a.destination))throw Error('Form changed');
    }else{
      const first=await rpc({op:'open',space:a.space});
      if(!first.grant||first.grant!==a.grant)throw Error('Login changed');
      show('working',0,'Teamwork training',first);
      const screen=await rpc({op:'act',label:'Open sample task',capture:false});
      if(screen.view!=='task')throw Error('Wrong view');
      show('working',1,'Open sample task',screen);
    }
    await verify();
    if(!form){
      const state=await agent.snapshot();
      if(state.before!==a.before||state.updatedAt!==a.updatedAt)throw Error('Task changed');
    }
    // Consume before the only command capable of a side effect. A lost
    // response is an unknown outcome, never an instruction to replay.
    const claim=await store.update(k,v=>active(v,now())&&v.id===p.id&&v.version===p.version&&v.state==='queued'?{...v,state:'sending'}:null);
    if(!claim.changed)return {text:invalid};
    let text='I lost confirmation. Please check the destination before trying again. I won’t retry automatically.';
    try{
      if(form){
        const {accepted,status}=await rpc({op:'submitForm',approved:true,page:a.page,destination:a.destination,fingerprint:a.fingerprint,values:a.values});
        if(accepted)text='The site accepted the submission (HTTP '+status+'). I couldn’t independently verify the downstream result.';
      }else{
        const r=await rpc({op:'trainingPriority',approved:true,from:a.before,to:a.to});
        if(r.accepted&&(await agent.snapshot()).before===a.to)text='I verified the priority on <'+a.taskUrl+'|Check the contact form> is now '+a.to+'.';
      }
    }catch{}
    await store.update(k,v=>v?.state==='sending'?{...v,state:'closed',completedAt:now()}:null).catch(()=>{});
    return {text,...(!form&&{space:a.space})};
  }
  async function execute(job){
    const {origin,args}=job;
    try{
      const request=await current(origin,args.digest),actor=await member(origin);
      if(!actor)throw Error('Not authorized');
      if(!bridge?.ready())return {text:'My browser is busy or offline. Nothing was sent. Please try a fresh request shortly.'};
      return await bridge.run(async(rpc,show=()=>{})=>{
        if(args.code)return commit(job,rpc,show);
        const check=()=>current(origin,args.digest);
        const result=await agent.prepare({request,member:actor,rpc,show,check});
        if(result.plan)return propose(result.plan,origin,args.digest);
        return result;
      });
    }catch{return {text:'I couldn’t verify the page, permissions or current details. I stopped before sending a change.'};}
  }
  async function validate(job){
    try{
      await current(job.origin,job.args.digest);
      const actor=await member(job.origin),result=job.result;
      if(!actor||financial(result?.text||''))return false;
      if(result?.proposal){
        const proposal=await store.read(key(result.proposal));
        if(!active(proposal,now())||proposal.state!=='pending'||!same(proposal.origin,job.origin))return false;
      }
      return !result?.space||await agent.allowed(actor,result.space);
    }catch{return false;}
  }
  return {handle,attach,execute,validate,list,decide};
}
module.exports={browserTasks};
