'use strict';

const {detectClaims} = require('../../runtime/execution-claim-guard');
const care = require('../../runtime/brain/social/care');

const groupJudgment = 'This is a shared group DM. Plain Nora can address you just like @Nora. Choose WORK for a request directed to you, including suggestions, drafting, planning or follow-up questions, even after a long break or a friendly opening. If unaddressed, require a clear continuation of your own exchange. Skip people talking about you or asking each other, and bare approvals. A social cooldown never blocks WORK.';

async function groupAnswer({answer, scopeNow, recent, speakerName, question, financial}) {
  // Only the verified shared exchange, never private memory or approvals.
  const history = recent.filter(r => r.speaker !== 'bot' && r.text !== '[restricted]')
    .map(r => r.speaker === 'Nora' ? {answer:r.text} : {question:r.text, sameRequester:r.sameRequester});
  const result = await answer({
    scopeNow, history, question, groupSpeaker:{name:speakerName}, signal:AbortSignal.timeout(30000),
    style: [care.standard, care.craft,
      'You are answering in a Slack group DM. Only groupSpeaker identifies the current requester. Never infer identity from earlier names or other messages. Omit greetings and names when addressing the requester. Answer the request directly in at most 180 words. Give concrete, usable ideas when asked. Suggestions and drafts are advice. Do not assume shared knowledge of private information. If a request requires a private lookup or performing an action, ask the requester to DM you directly. Do not promise or claim actions.'
    ].join(' '),
  });
  if (!result?.text || result.quiet || result.handoff) return null;
  const text = result.text.trim().replace(/\s*\u2014\s*/g,', ');
  if (!text || /[<>]|@(here|channel|everyone)\b|https?:\/\/|\[(?:silence|react:|no reply)/i.test(text)
      || financial(text) || detectClaims(text,question).length) return null;
  const links = (result.sources || []).slice(0,3).map(s=>s.url)
    .filter(url=>/^https:\/\/[^\s<>|]+$/i.test(url) && !financial(url));
  return [text,...new Set(links)].join('\n');
}
module.exports = {groupJudgment,groupAnswer};
