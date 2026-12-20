'use strict';

const care=require('./care');
const enabled = () => process.env.NORA_SOCIAL_ENABLED !== '0';
const words = s => String(s || '').trim().toLowerCase().replace(/[’]/g,"'").replace(/\s+/g,' ');
const guidance = {
  repair:'Answer the corrected question directly. When the answer is in their message, use it and stop. Do not broaden the question or ask for project details. If a current record is needed, recheck the corrected subject using available tools. Own your mistakes briefly. Never repeat a write to repair uncertainty. Ask for at most one choice, only if required. Never add an offer.',
  support:'When venting or asking you to listen, acknowledge only what they said. No advice, assumptions or questions. If they ask for help, use one detail they already shared to shrink the problem to one step. Never assume what can wait or ask for a list.',
  prioritize:'Use the authorized facts already given or check the requested live scope. Recommend one achievable first step and why. Name what can wait only if supported. Never move anything on your own.',
  prep:'Lead with one unresolved decision or blocker from authorized meeting evidence, with its date. Distinguish open questions from decisions. Never imply an old issue is still open without support.',
  win:'They are sharing good news with you. Respond once in a short sentence grounded only in what they reported. No question, offer, tool, status change, invented struggle or next assignment.',
  close:'Let them have the last word. Return [silence] for a closing without a request.',
  pause:'End the banter now. Return [silence] unless there is a distinct request.',
};
const baseline='Keep holds intact. Approval of part of a deliverable never implies permission to launch, publish or send. Favor reversible next steps. Use only relevant evidence for this request. Include at most one new, time-saving observation if it materially changes the next step. Skip repeated advice, unsolicited offers and closing questions. Never describe a planned video as recorded or shared. Preserve required clarifications and confirmations.';
const voicePolicy='Complete the requested answer now, paced clearly. Pause between parts only when asked to wait. In a recap keep owners and open checks intact. When invited, share good news in one beat without offering work. Acknowledge specific frustration and help with one manageable step when welcome. Own mistakes and correct only the disputed detail. A closing needs no reply. Leave decisions with the caller. Never initiate work.';
const threadPolicy=care.standard+' If included and allowBanter is true, also consider a light acknowledgment (REACT tada or REACT heart), or CARE followed by one supportive sentence without unsolicited advice. When someone speaks to you personally and shares what mattered about your contribution, prefer CARE in your own words. Answer the substance warmly and specifically. This is different from a bare thanks or people talking about you. Do not require a tag. Match the meaning and intensity in context. Avoid reacting to ambiguous, private or sensitive news. PAUSE for a request to stop participating. SKIP for a closing or handoff. Prioritize a substantive request over a social cue.';

const cues={
  listen: 'Listen. Just one kind acknowledgment, without assumptions, questions, humor, advice, offers or tying it to older work.',
  recall: 'Restate only what they told you, briefly. Do not infer a project, source, meeting or client, ask for more details, or offer work.',
  compose:care.craft,
  record:'If a private clip cannot be made in this conversation, draft the words and explain that recording requires a direct message with the audience and gist. Do not claim to have made it.',
  reflect: 'Answer the personal question in first person. Give one specific perspective about what matters to the people involved. Do not turn it into a recap, a training answer or an offer of work.',
  chat: 'Respond naturally and briefly. No unsolicited work.',
  celebrate: guidance.win, close: guidance.close, pause: guidance.pause, prepare: guidance.prep, prioritize: guidance.prioritize
};
function plan(assessment, profile={}, standard=care.standard) {
  const {event,focus,initiative,workload,subject}=assessment || {};
  let move=assessment?.move;
  const onboarding=workload==='team_onboarding' || move==='onboard';
  const organization=workload!=='change_requested' && (workload==='agency_context' || onboarding || move==='agency');
  if(organization)move='work';
  if(workload==='speaker_statement' && move==='work')move='recall';
  if((workload==='change_requested' && !['compose','record'].includes(move)) || (workload==='lookup_requested' && move!=='prepare')
     || (move==='prioritize' && (workload!=='personal_task_list'||subject!=='speaker_alone')))move='work';
  const optional=care.extra({move,event,initiative},profile);
  const conversational=['listen','celebrate','recall','chat','reflect','pause','close'].includes(move);
  const standalone=['compose','record'].includes(move) || (move==='work' && workload==='none');
  const drafting=['compose','record'].includes(move);
  const hint=[standard,optional && care.initiative,optional && move==='compose' && care.scene,
    drafting ? 'Produce a draft only. Do not use tools, claim actions or invent commitments.'
      : conversational ? 'Answer directly from what the person said. Keep tentative statements tentative. Distinguish settled from open. Do not discuss tools, solicit assignments, claim live facts or carry out actions.' : baseline,
    organization && 'Use agency evidence for the specific process asked about. Separate documented steps from a recommendation. Do not ask for a client project to answer a general question.',
    onboarding && 'Speak directly to the newcomer when they are the one asking. Welcome them once and offer one manageable first step. For a person welcoming incoming teammates, give one practical way to help them feel included. Never infer readiness from a guide. No client kickoff advice.',
    !organization && !conversational && !drafting && 'First answer anything settled by the speaker’s own words, preserving uncertainty. Never import an unrelated client, receipt or earlier topic. Ask for a project only when a live project record is essential.',
    cues[move], !conversational && event==='repair' && guidance.repair,
    event==='strain' && guidance.support,
    !optional && 'Do not volunteer additional work or advice.',
    (profile.humor==='off'||profile.tone==='direct') && 'Use plain, kind language without jokes or emoji.',
    profile.tone==='warm' && 'Use a personable tone within the expression setting.',
    profile.initiative==='helpful' && optional && 'Look for one concrete risk or shortcut in the evidence.',
    profile.choice==='options' && 'If a choice matters, give two supported options if available.',
    profile.choice==='recommend' && 'If a choice matters, recommend one option with a reason.',
    profile.role && 'If relevant, adapt to this work perspective only, never an assignment or permission: '+profile.role+'.'
  ].filter(Boolean).join(' ');
  return {kind:move||'work',event,optional,conversational,hint,organization,onboarding,
    personal:move==='prioritize' && assessment.workload==='personal_task_list',
    currentOnly:(conversational || standalone) && focus==='current',
    localOnly:(conversational || drafting) && focus==='current', lastOnly:(conversational || standalone) && focus==='last'};
}

// Explicit, durable setting commands require an exact match in a verified DM.
// A prediction, quote or passing mood can never edit a person's saved defaults.
function socialPreference(s) {
  if (!enabled()) return;
  const t=words(s).replace(/[.! ]+$/,'').replace(/^(?:please |remember (?:that )?)/,'');
  if (/^(?:no (?:more )?jokes|stop joking|ease up on (?:the )?jokes|turn off (?:jokes|humor)|keep it serious)(?: (?:please|with me|from now on))?$/.test(t)) return {humor:'off'};
  if (/^(?:jokes are (?:fine|ok|welcome)|turn (?:humor|jokes) (?:back )?on|i like (?:humor|jokes))$/.test(t)) return {humor:'welcome'};
  if (/^(?:just answer (?:the question|what i ask)|no (?:extra |unsolicited )?suggestions|keep suggestions to a minimum|be less proactive|stop (?:nudging|pestering) me|no (?:more )?(?:nudges|extra suggestions))$/.test(t)) return {initiative:'minimal'};
  if (/^(?:be (?:more )?proactive|flag (?:risks|blockers) for me|i like (?:proactive )?suggestions)$/.test(t)) return {initiative:'helpful'};
  if (/^(?:always give me|i prefer|i like|always show me) (?:two |a few )?options$/.test(t)) return {choice:'options'};
  if (/^(?:i prefer (?:a |one )?recommendations?|always recommend one option|always give me your best recommendation)$/.test(t)) return {choice:'recommend'};
  const time=/^(?:i prefer|i like|i usually prefer) (?:meetings (?:in the )?)?(morning|afternoon)s?(?: meetings)?$/.exec(t);
  if(time)return {schedule:time[1]};
  const tone=/^(?:i prefer (?:a )?|keep it |be )(direct|warm)(?: (?:style|tone|with me))?$/.exec(t);
  if(tone)return {tone:tone[1]};
  const role=/^my (?:usual )?(?:role|responsibility) is (?:a |an )?(project management|project manager|account manager|design|designer|developer|development|copywriting|copywriter|strategy|strategist|email marketing|qa|creative direction|production|client communications|scheduling|content|analytics)$/.exec(t);
  if(role)return {role:role[1]};
}
function describe(profile) {
  return ['tone','humor','initiative','choice','schedule','role'].filter(k=>profile[k]).map(k=>k+' = '+profile[k]);
}
module.exports={enabled,plan,socialPreference,describe,voicePolicy,threadPolicy,guidance,cues};
