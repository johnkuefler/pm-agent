'use strict';

// No I/O, authorizations or model calls. One decision for the current exchange.
// An invitation to talk can narrow tool access. It can never grant it.
const enabled = () => process.env.NORA_SOCIAL_ENABLED !== '0';
const words = s => String(s || '').trim().toLowerCase().replace(/[’]/g,"'").replace(/\s+/g,' ');
const requests = /\?|\b(?:can you|could you|would you|what|which|who|how|where|why|when|please|let's|go ahead|make|create|book|change|add|assign|post|send|move|update|mark|complete|schedule|cancel|tell|find|give|help|show|look up|set|check|remind|list|read|reopen|prioritize|invite|email|message|dm|pull|lookup|log|record|file|share|write|draft|upload|approve|delete|remove|put|do it|close|queue|start|stop|join)\b/;
const pause = /^(?:(?:hey )?nora[, ]+)?(?:please )?(?:stop (?:joking|the jokes|replying|responding|chiming in)|no (?:more )?jokes|enough (?:jokes|with the jokes)|ease up on (?:the )?jokes|let's drop it|let us talk|stay (?:out of (?:this|it)|quiet)|you don't (?:need|have) to (?:reply|respond)(?: to everything)?)(?: (?:in this thread|here|today|for now|for today|please|anymore))*[.! ]*$/;
const closing = /^(?:thank(?:s| you)(?: so much)?|got it|ok(?:ay)?|perfect|all (?:good|set)|sounds good|that's (?:it|all)|appreciate it|makes sense|that helps|cool|great|nice|lol|ha(?:ha)+|we're good|i'll (?:take it from here|handle (?:that|it)))(?:[,!. ]+(?:thanks|that helps|thank you|perfect|nora))*[.! ]*$/;
const repair = /^(?:actually[, ]|no[, ]|sorry[, ]|i (?:meant|said|told you|already)|that(?:'s| is| was) (?:the wrong|not|wrong|incorrect)|wrong (?:one|client|project)|you (?:missed|forgot|got)|(?:that|the) link (?:doesn't work|is broken)|are you sure)/;
const strain = /\b(?:i(?:'m| am| feel| have been) (?:so |really |completely )?(?:overwhelmed|drowning|stressed|swamped|exhausted|burnt out|struggling)|too much on my plate|i don't (?:even )?know where to start|rough day|i'm buried)\b/;
const win = /\b(?:we (?:finally )?(?:got (?:the |our )?(?:approval|sign[- ]?off)|did it|shipped|won|got it approved)|(?:they|the client) (?:finally )?(?:approved it|signed off)|i (?:finally )?(?:did it|got (?:the )?approval)|(?:it|that|the draft) (?:finally )?(?:got approved|went live)|it worked|we're live)\b/;
const mixed = /\b(?:except|but|however|if|might|maybe|unless|not|no longer|hasn't|didn't|wasn't|pending|waiting|still|withdrawn|revoked|lost|blocked|until|almost|think|wish|hope|sarcasm|sort of|apparently|unfortunately|bad news)\b/;
const offer = /\b(?:(?:do you )?want me to|would you like (?:me|to)|should i (?:go ahead|create|make|update|book|send|mark|move)|let me know if|i can (?:also|create|update|make|book|mark|move))\b/i;
const prep = /\b(?:prep(?:are)? (?:me |us )?for|before (?:my|our|the|a) (?:next )?(?:call|meeting|check-in)|talking points for|meeting prep)\b/;
function classify(text) {
  const s = words(text);
  if (pause.test(s)) return 'pause';
  if (closing.test(s)) return 'close';
  if (/^(?:actually[, ]+)?(?:it|that|the draft) was approved(?: this morning| today| yesterday)?[.! ]*$/.test(s))return 'win';
  if (repair.test(s) && !/^you got (?:it|this)/.test(s)) return 'repair';
  if (strain.test(s) || justListen.test(s)) return 'support';
  if (prep.test(s)) return 'prep';
  const shared=s.replace(/\b(?:i )?just wanted to tell you\b/g,'').replace(/\bthe draft\b/g,'');
  if (win.test(s) && !/\b(?:we won.t|we won t)\b/.test(s) && !mixed.test(s) && !requests.test(shared) && !/["<>]|https?:/.test(s)) return 'win';
  if (/\b(?:what (?:should|can) i (?:do|tackle|focus on|put off)|where (?:do|should) i start|prioriti[sz]e|take off my plate|what can wait|i have (?:ten|\d+) minutes)\b/.test(s)) return 'prioritize';
  return 'work';
}

const justListen=/\b(?:just venting|just (?:need|want) to vent|no advice (?:needed|please)|just listen)\b/;
const guidance = {
  repair:'Answer the corrected question directly. When the answer is in their message, use it and stop. Do not broaden the question or ask for project details. If a current record is needed, recheck the corrected subject using available tools. Own your mistakes briefly. Never repeat a write to repair uncertainty. Ask for at most one choice, only if required. Never add an offer.',
  support:'When venting or asking you to listen, acknowledge only what they said. No advice, assumptions or questions. If they ask for help, use one detail they already shared to shrink the problem to one step. Never assume what can wait or ask for a list.',
  prioritize:'Use the authorized facts already given or check the requested live scope. Recommend one achievable first step and why. Name what can wait only if supported. Never move anything on your own.',
  prep:'Lead with one unresolved decision or blocker from authorized meeting evidence, with its date. Distinguish open questions from decisions. Never imply an old issue is still open without support.',
  win:'They are sharing good news with you. Respond once in a short sentence grounded only in what they reported. No question, offer, tool, status change, invented struggle or next assignment.',
  close:'Let them have the last word. Return [silence] for a closing without a request.',
  pause:'End the banter now. Return [silence] unless there is a distinct request.',
};
const baseline='Keep holds intact. Approval of part of a deliverable never implies permission to launch, publish or send. Favor reversible next steps. Use only relevant evidence for this request. Include at most one new, time-saving observation if it materially changes the next step. Skip repeated advice, unsolicited offers and closing questions. Preserve required clarifications and confirmations.';
const voicePolicy='When invited, share good news in one beat without offering work. For strain, listen or use what was said to make one step easier. Own mistakes, correct only the disputed detail. A closing needs no reply. Leave decisions with the caller. Never initiate work.';
const threadPolicy='For a clear win directly shared with Nora, return REACT tada instead of WORK. Never use WORK for an update that just shares approval. For encouragement directed at Nora, return REACT heart. For explicit strain directed to Nora in this exchange, return CARE followed by one gentle sentence without advice or questions. Only use these when allowBanter is true and Nora is clearly included. A request for help or correction is WORK, including after a joke. Do not react to unrelated updates, uncertain outcomes or sensitive news. Skip a closing or handoff to people.';
function suppliedStatus(text) {
  const recap=classify(text)==='repair' && words(text).match(/^([^?]{1,230})[.!] +what(?:'s| is| did i say (?:is|was)) (?:still )?(on hold|approved|blocked|pending|paused)\??$/);
  return Boolean(recap && !requests.test(recap[1]) && recap[1].includes(recap[2]) && !/[<>]|https?:/.test(recap[1]));
}
function plan(text, profile={}, recent=[]) {
  const kind=classify(text);
  if (!enabled()) return {kind:'work',hint:'',optional:false};
  const prior=recent.slice(-6).filter(t=>t.role==='assistant').map(t=>String(t.content));
  const optional=profile.initiative!=='minimal' && !['pause','close','win','repair','support'].includes(kind)
    && !prior.some(t=>offer.test(t) || /\b(?:one thing to watch|watch for|i'd recommend|heads.up|worth flagging)\b/i.test(t));
  const hints=[guidance[kind], baseline];
  // A restatement of a status just supplied is a conversation question.
  // Preserve tools for requests to verify, search, or change anything.
  const restate=suppliedStatus(text);
  const listenOnly=kind==='support' && justListen.test(words(text)) &&
    !requests.test(words(text).replace(/\bplease just listen\b|\bno advice please\b/g,''));
  if(listenOnly)hints.push('They explicitly want to vent. Respond with one brief acknowledgment and stop. Leave out advice, plans, the time, prior conversations and assumptions about their day.');
  // A short recall question inherits only the corrected exchange. Preserve
  // normal history and tools for a named source, live check or action.
  const previous=recent.slice(0,-1).findLastIndex(t=>t.role==='user');
  const recall=previous>=0 && /^what(?:'s| (?:was|is|got|did i say (?:was|is))) (?:still )?(?:approved|on hold|blocked|paused|pending)(?: again)?[?!.]*$/.test(words(text))
    && suppliedStatus(String(recent[previous].content).replace(/^\[[^\n\]]+\]: /,''));
  if(restate || recall)hints.push('Restate only the answer the person supplied in this exchange in one sentence. Do not infer a project or client. No lookup, disclaimer, question or offer.');
  if (!optional) hints.push('Do not volunteer additional work or advice.');
  if (profile.humor==='off' || profile.tone==='direct') hints.push('Use plain, kind language. No jokes, teasing, GIFs or emoji.');
  if (profile.humor==='welcome') hints.push('Light humor only if invited and the expression setting allows it.');
  if (profile.tone==='warm') hints.push('Use a personable tone within the current expression setting.');
  if (profile.initiative==='helpful' && optional) hints.push('Look for one concrete risk or shortcut in the requested evidence.');
  if (profile.choice==='options') hints.push('When a choice matters, give two supported options if available.');
  if (profile.choice==='recommend') hints.push('When a choice matters, recommend the strongest supported option and give one reason.');
  if (profile.role && /\b(?:my role|my responsibilities|my work|for me|prioriti[sz]e)\b/i.test(text))
    hints.push('Work perspective only, never an assignment or permission: '+profile.role+'.');
  return {kind,hint:hints.filter(Boolean).join(' '),optional:optional && !recall,restate,listenOnly,localOnly:restate || listenOnly,recallFrom:recall ? previous : null,
    conversational:restate || recall || listenOnly || (kind==='win' || kind==='support' && !requests.test(words(text).replace('where to start',''))) && words(text).length<160 && !/[;:\n]|https?|<@/i.test(text)};
}

function finish(text, reply, decision, wrote) {
  if (!enabled() || wrote || !decision || !reply) return reply;
  if (decision.kind==='pause' || decision.kind==='close')return '[silence]';
  if (/^\[/.test(reply)) return reply;
  if (decision.listenOnly) {
    const first=reply.split(/(?<=[.!])\s+|\n/)[0];
    if (!decision.level)return 'Understood.';
    if (!first || first.length>125 || offer.test(first) || /\?|\d|[;:]|\b(?:try|log off|take a|should|need to|have to|back-to-back|just do|you can|go ahead|go home|let's)\b/i.test(first))return 'I hear you.';
    return first;
  }
  if (decision.restate || decision.recallFrom!=null) {
    const first=reply.split(/(?<=[.!])\s+|\n/)[0];
    if (/\b(?:hold|approved|blocked|pending|paused)\b/i.test(first))return first;
  }
  if (decision.kind==='win' && decision.conversational) {
    // A celebration must never turn into a confirmation prompt.
    const first=reply.split(/(?<=[.!])\s+|\n/)[0];
    if (offer.test(first) || first.includes('?') || /\b(?:go ahead|clear to|ready to|can proceed|move forward|can go|clears the path|can now|all that waiting)\b/i.test(first)) return 'That’s great news!';
    return first;
  }
  if (decision.kind==='support' && decision.conversational && (/\?/.test(reply) || /what.s (?:the|most|on)|tell me|if you (?:tell|share)/i.test(reply))) {
    const first=reply.split(/(?<=[.!])\s+|\n/)[0];
    if (!first.includes('?')) return first;
  }
  return reply;
}

function socialPreference(s) {
  if (!enabled()) return;
  const t=words(s).replace(/[.! ]+$/,'').replace(/^(?:please |remember (?:that )?)/,'');
  if (/^(?:no (?:more )?jokes|stop joking|ease up on (?:the )?jokes|turn off (?:jokes|humor)|keep it serious)(?: (?:please|with me|from now on))?$/.test(t)) return {humor:'off'};
  if (/^(?:jokes are (?:fine|ok|welcome)|turn (?:humor|jokes) (?:back )?on|i like (?:humor|jokes))$/.test(t)) return {humor:'welcome'};
  if (/^(?:just answer (?:the question|what i ask)|no (?:extra |unsolicited )?suggestions|keep suggestions to a minimum|be less proactive)$/.test(t)) return {initiative:'minimal'};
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
module.exports={enabled, classify, plan, finish, socialPreference, describe, offer, voicePolicy, threadPolicy, guidance};
