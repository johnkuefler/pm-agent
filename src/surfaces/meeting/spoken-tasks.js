'use strict';

const { randomInt,randomUUID } = require('node:crypto');
const { keyFor } = require('../../runtime/collaboration-store');
const { createVerifiedTaskTool } = require('../../integrations/teamwork-task-request');
const { discussionLine } = require('./live-discussion');
const { explicitSpokenTask } = require('./explicit-spoken-task');

const day = 86400000;
const digits = ['zero','one','two','three','four','five','six','seven','eight','nine'];
function spokenCommand(text) {
  const words=String(text||'').trim().toLowerCase().replace(/[,!?]/g,' ').replace(/\./g,' ')
    .replace(/(confirm task)(?=\d|zero|one|two|three|four|five|six|seven|eight|nine)/,'$1 ').replace(/\s+/g,' ').trim();
  if (words==='make that a teamwork task' || /^nora (?:please )?(?:make|turn|create|add) (?:that|this)(?: into| as)? (?:a (?:new )?)?(?:teamwork task|task in teamwork)(?: please)?$/.test(words)) return {kind:'draft'};
  if (/^nora (?:task details|change task details)\b/.test(words)) return {kind:'details'};
  if (/^nora cancel (?:that|the|my) task$/.test(words)) return {kind:'cancel'};
  const match=words.match(/^nora confirm task ([\w -]+)$/);
  if (!match) return null;
  const code=match[1].split(/[ -]+/).map(t=>digits.includes(t)?String(digits.indexOf(t)):t).join('');
  return /^\d{6}$/.test(code)?{kind:'approve',code}:null;
}

function taskAudioObserver(session,onCode,now=Date.now) {
  let words='', end=-Infinity, last=-Infinity;
  return event=>{
    if (event.type!=='session.input_transcript.delta' || !event.delta) return;
    const pause=/^\s*nora[,\s]+confirm task\b/i.test(words)?4000:1100;
    if (event.start_ms-end>pause || now()-last>pause+900) words='';
    end=event.end_ms;last=now();
    words=(words+event.delta).slice(-180);
    const cmd=spokenCommand(words);
    if (!cmd) return;
    words='';
    if (cmd.kind==='approve') return onCode(cmd.code);
    if (cmd.kind==='draft') {
      const speakers=[...(session.voiceRoster||[])].filter(([,p])=>p.present && p.speaking);
      session.taskRequestVoice=null;
      if(speakers.length===1) {
        const [pid,p]=speakers[0];
        session.taskRequestVoice={at:now(),pid,account:p.stableId,joinedAt:p.joinedAt};
      }
    }
  };
}

function spokenTasks({store,actorFor,destination,privateChat,receiptDm,ended,get,send,financial,now=Date.now,
  newCode=()=>String(randomInt(100000,1000000))}) {
  async function confirm(key, code, evidence, at) {
    const result=await store.update(key,r=>{
      if (r?.state!=='preview' || r.code!==code || r.until<now() || at<r.presented) return null;
      const next={...r,[evidence]:at};
      // A transcript is never an authorization channel. Require the current microphone session
      // AND a signed, participant-attributed turn, or a signed message directly from that participant.
      if (evidence==='chatAt' || (next.audioAt && next.speakerAt && Math.abs(next.audioAt-next.speakerAt)<30000)) {
        Object.assign(next,{state:'queued',code:null,evidence:[],at:Math.max(next.at,at)});
      }
      return next;
    });
    if (result.changed && result.value.state==='queued') {
      const r=result.value;
      await privateChat(r.bot,r.pid,'Queued for after this call. I will send the result to your Nora DM.');
    }
  }
  async function microphone(bot,code) {
    const matches=(await store.scan('spokendraft')).filter(({value:r})=>r.bot===bot && r.state==='preview' && r.until>=now() && r.code===code);
    if(matches.length===1) await confirm(matches[0].key,code,'audioAt',now());
  }
  async function chat(body) {
    const data=body.data?.data,cmd=spokenCommand(data?.data?.text),p=data?.participant,zoom=p?.extra_data?.zoom;
    if(cmd?.kind!=='approve' || zoom?.guest!==false || !zoom.conf_user_id || p.is_bot) return;
    const bot=body.data?.bot?.id, recording=body.data?.recording?.id, at=Date.parse(data.timestamp?.absolute);
    if(!Number.isFinite(at) || Math.abs(now()-at)>90000)return;
    const actor=await actorFor(zoom.conf_user_id);
    const matches=(await store.scan('spokendraft')).filter(({value:r})=>r.bot===bot && r.recording===recording && r.account===zoom.conf_user_id &&
      r.pid===p.id && r.user===actor?.user && r.team===actor?.team && r.person===actor?.person && r.code===cmd.code && r.state==='preview');
    if(matches.length===1) await confirm(matches[0].key,cmd.code,'chatAt',at);
  }
  async function hear(body,row,session,visual) {
    if (row.is_assistant) return;
    let cmd=visual?{kind:'draft'}:spokenCommand(row.text);
    const at=Date.parse(row.spoken_at),bot=body.data?.bot?.id,pid=row.participant_id,recording=row.recording_id;
    if (!bot || !recording || !/^\d+$/.test(String(pid)) || !Number.isFinite(at) || Math.abs(now()-at)>90000) {session.taskStatement=null;return;}
    const roster=session.voiceRoster?.get(String(pid));
    const participant=body.data.data.participant, zoom=participant.extra_data?.zoom;
    if (participant.is_bot || zoom?.guest || !roster?.present || !roster.stableId ||
        roster.recording!==recording || !Number.isFinite(roster.joinedAt) || roster.joinedAt>at ||
        (zoom?.conf_user_id && zoom.conf_user_id!==roster.stableId)) {session.taskStatement=null;return;}
    const account=roster.stableId;
    const share=session.sharedWindow;
    const presenting=()=>share?.person===String(pid) && session.sharedWindow===share && share.view &&
      !session.muted && session.screenSink?.ready() && !financial(row.text) && !financial(share.view);
    if(visual && (!presenting() || !share.view.includes(visual)))return;
    // Recall and the live model finish in either order. Only a signed
    // presenter turn may open a private draft, never the visual data alone.
    if(!cmd && presenting()){
      share.tryDraft=async()=>{
        const draft=share.draft;
        if(!draft || Math.abs(draft.at-at)>20000 || now()-draft.at>8000 || !presenting())return;
        // A different person's command cannot borrow a presenter's identity.
        // When the two transcribers disagree, verify intent on the signed
        // text itself before accepting even a private proposal.
        if(draft.turn!==row.text){
          const result=await require('../../runtime/brain/meeting-appraisal').appraiseMeetingEvent({
            group:[...session.voiceRoster.values()].filter(p=>p.present).length>1,
            context:{sharing:true,view:share.view},turn:row.text,signal:AbortSignal.timeout(4500)
          }).catch(()=>null);
          if(result?.screen!=='draft'||result.move!=='work'||result.visibleSubject!==draft.label)return;
        }
        if(share.draft!==draft || !presenting())return;
        delete share.tryDraft;delete share.draft;
        await hear(body,row,session,draft.label).catch(()=>{});
      };
      if(share.draft && now()-share.draft.at<=8000)await share.tryDraft();
    }
    // ASR sometimes finalizes the command and the six digits as separate utterances.
    const prefix=session.taskConfirmPrefix;
    session.taskConfirmPrefix=null;
    if (!cmd && prefix?.account===account && prefix.pid===pid && prefix.recording===recording &&
        prefix.joinedAt===roster.joinedAt && at>=prefix.at && at-prefix.at<7000) {
      cmd=spokenCommand('Nora confirm task '+row.text);
    }
    if (!cmd && /^nora[,\s]+confirm task[.!?,\s]*$/i.test(row.text.trim())) {
      session.taskConfirmPrefix={account,pid,recording,joinedAt:roster.joinedAt,at};return;
    }
    const date=new Date(at).toLocaleDateString('en-CA',{timeZone:'America/Chicago'});
    const last=session.taskStatement;
    const recent=last?.account===account && last.recording===recording && last.pid===pid && last.joinedAt===roster.joinedAt &&
      at>last.at && at-last.first<45000;
    if (!cmd) {
      const continues=recent && !/^(?:the )?task (?:title )?is\b/i.test(row.text);
      session.taskStatement=financial(row.text)?null:{account,recording,pid,joinedAt:roster.joinedAt,at,first:continues?last.first:at,
        text:((continues?last.text+' ':'')+row.text).slice(-1200)};
      return;
    }
    const explicit=!visual && cmd.kind==='draft' && recent && explicitSpokenTask(last.text,date);
    session.taskStatement=null;
    const slots=(await store.scan('spokendraft')).filter(({value})=>value.bot===bot && value.account===account && value.recording===recording);
    const latest=slots.sort((a,b)=>b.value.at-a.value.at)[0];
    if (at<=(latest?.value.at||0)) return;
    const key=cmd.kind==='draft'?keyFor('spokendraft',[bot,recording,account,row.source_id]):latest?.key;
    if (!key) return;
    const prior=await store.read(key);
    if (cmd.kind==='draft' && prior) return;
    const live=()=>session.voiceRoster?.get(String(pid))?.present && session.voiceRoster.get(String(pid)).stableId===account &&
      session.voiceRoster.get(String(pid)).joinedAt===roster.joinedAt &&
      (!visual || (presenting() && share.view.includes(visual)));
    const reply=async msg=>{if(live())await privateChat(bot,pid,msg);};
    let actor;
    try { actor=await actorFor(account); }
    catch {
      await reply('I could not check your staff identity right now. Please try again in a moment.');
      return;
    }
    if (!actor) {
      if(cmd.kind==='draft') await reply('I could not match this Zoom account to a verified staff member. To link it once, type “Nora link my Slack” in this meeting chat and follow the private instructions.');
      return;
    }
    const sameActor=prior && prior.user===actor.user && prior.team===actor.team && prior.person===actor.person &&
      prior.pid===pid && prior.joinedAt===roster.joinedAt;
    const fresh=sameActor && prior.until>now();
    const advance=(state,extra={})=>store.update(key,r=>r?.version===prior?.version ?
      {...r,bot,recording,account,user:actor.user,team:actor.team,person:actor.person,pid,joinedAt:roster.joinedAt,
        at,state,until:now()+5*60000,expires:now()+2*day,...extra}:null);
    if (cmd.kind==='cancel') {
      if (!(fresh || (sameActor && prior.state==='queued')) || !['drafting','clarify','preview','queued'].includes(prior.state)) return;
      if ((await advance('cancelled',{code:null})).changed) await reply('Cancelled the pending task.');
      return;
    }
    if (cmd.kind==='approve') {
      // Only a fresh, actor-bound challenge delivered privately for this exact preview can authorize it.
      if (!fresh || prior.state!=='preview' || cmd.code!==prior.code || at<prior.presented || !live()) return;
      await confirm(key,cmd.code,'speakerAt',at);
      return;
    }
    if (cmd.kind==='details' && (!fresh || !['preview','clarify'].includes(prior.state))) return;
    const evidence=(session.transcript||[]).filter(t=>!t.is_assistant && t.start_seconds<=row.start_seconds && t.start_seconds>=row.start_seconds-120)
      .slice(-20).map(t=>discussionLine(t,session.discussionAudience,financial)).filter(Boolean).slice(-12);
    if (cmd.kind==='details') evidence.unshift(...(prior.evidence||[]));
    const bounded=evidence.slice(-18);
    const started=await advance('drafting',{code:null,args:null,evidence:bounded});
    if (!started.changed) return;
    const set=(state,extra)=>store.update(key,r=>r?.version===started.value.version?{...r,state,...extra}:null);
    try {
      const view=visual || (!explicit && cmd.kind==='draft' && presenting() && share.view);
      const draft=await destination.prepare(actor,view?[...bounded,JSON.stringify({visibleLabel:view})]:bounded,date,explicit || undefined);
      if (!live()) return;
      if (!draft.args) {
        if ((await set('clarify',{})).changed) await reply(draft.question+' Start your reply with “Nora, task details”.');
        return;
      }
      // The signed speaker turn supplies attribution; an independent live microphone turn
      // supplies the request. A stored or edited transcript alone can never queue work.
      const voice=session.taskRequestVoice;
      if (explicit && voice?.account===account && voice.pid===String(pid) && voice.joinedAt===roster.joinedAt &&
          Math.abs(voice.at-at)<9000 && now()-voice.at<30000 && !financial(last.text)) {
        session.taskRequestVoice=null;
        if ((await set('queued',{args:draft.args,evidence:[],code:null})).changed) {
          await reply('Queued for after this call:\n'+draft.preview+'\nSay “Nora, cancel that task” to withdraw it.');
        }
        return;
      }
      const code=newCode();
      await reply('Teamwork task visible to the project after this call:\n'+draft.preview+
        '\nWith my voice on, say “Nora, confirm task '+code.split('').join(' ')+'”, or send that phrase in Zoom chat. To change it, say “Nora, task details” and the correction.');
      await set('preview',{args:draft.args,code,presented:now(),audioAt:null,speakerAt:null,until:now()+5*60000});
    } catch {
      if ((await set('clarify',{})).changed) await reply('I could not verify a task draft. Please try again with “Nora, task details”.');
    }
  }

  async function processOne(key,row) {
    if (row.expires<=now()) return;
    async function notify(saved) {
      const message=saved.state==='verified' && !await authorize()
        ? 'Your Zoom task was processed. I could not verify current access to share its link.' : saved.notice;
      // A dropped connection is ambiguous. Only an explicit refusal can
      // re-open this send. A receipt retry must never create another task.
      const claim=await store.update(key,r=>r?.notice && r.receiptId===saved.receiptId &&
        r.delivery!=='sending' && !(r.notifyAfter>now()) ?
        {...r,delivery:'sending',attempts:(r.attempts||0)+1,noticeAt:now()}:null);
      if (!claim.changed) return;
      const {attempts}=claim.value;
      let delivery='unconfirmed', receiptTs;
      try {
        const receipt=await receiptDm(saved.user,message,saved.receiptId);
        if(receipt?.ok && receipt.ts && /^D[A-Z0-9]+$/.test(receipt.channel)){
          delivery='delivered';receiptTs=receipt.ts;
        }
      } catch(error) {
        if(error.retrySafe===true || error.response?.status===429)delivery=attempts<3?'retry':'failed';
      }
      await store.update(key,r=>r?.receiptId===saved.receiptId && r.delivery==='sending' ?
        {...r,delivery,receiptTs,notice:delivery==='retry'?r.notice:null,notifyAfter:now()+60000*attempts}:null);
    }
    if (row.notice) {
      if(row.delivery!=='sending' && !(row.notifyAfter>now()))await notify(row);
      return;
    }
    if (!await ended(row.bot)) return;
    const transition=(state,extra={})=>store.update(key,r=>r?.version===row.version?{...r,state,...extra}:null);
    async function finish(change,notice) {
      const saved=await store.update(key,r=>{
        const state=change(r);
        return state?{...r,state,evidence:[],code:null,notice,receiptId:randomUUID(),delivery:'ready',notifyAfter:0,attempts:0,resolvedAt:now()}:null;
      });
      if (saved.changed) await notify(saved.value);
    }
    if (row.state==='writing') {
      if(now()-row.writeAt<120000)return;
      await finish(r=>r?.version===row.version && 'uncertain','I could not verify the outcome of your Zoom task. Please check Teamwork before retrying.');
      return;
    }
    async function authorize() {
      const actor=await actorFor(row.account);
      return actor && actor.user===row.user && actor.person===row.person && actor.team===row.team &&
        !financial(row.args.name) && await destination.permitted(actor,row.args.project_id,row.args.tasklist_id) &&
        await destination.assignable(row.args);
    }
    if (!await authorize()) {
      await finish(r=>r?.version===row.version && 'denied','I could not verify permission for your queued Zoom task.');
      return;
    }
    const receipt={
      claim:async()=>{
        if(row.state==='created') return {task_id:row.taskId};
        if (!await authorize() || !(await transition('writing',{writeAt:now()})).changed) return {error:'claim unavailable'};
        return {};
      },
      created:async taskId=>store.update(key,r=>r?.state==='writing' && r.at===row.at?{...r,state:'created',taskId}:null)
    };
    const result=await createVerifiedTaskTool({get,send,receipt}).execute(row.args);
    if (result.error==='claim unavailable') return;
    await finish(r=>r?.at===row.at && ['queued','writing','created'].includes(r.state) && (result.verified?'verified':'needs_review'),
      result.verified?'Created and verified your Zoom task: '+result.url :
      'I could not verify your requested Zoom task. Please check Teamwork before retrying.');
  }
  async function tick({signal}={}) {
    for (const {key,value} of await store.scan('spokendraft')) {
      signal?.throwIfAborted();
      if (value.notice || ['queued','writing','created'].includes(value.state)) {
        try { await processOne(key,value); } catch { console.warn('Post-call task verification pending'); }
      }
    }
  }
  return {hear,microphone,chat,tick};
}
module.exports={spokenCommand,spokenTasks,taskAudioObserver};
