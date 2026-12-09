'use strict';

const { publicEvidence } = require('../../runtime/brain/public-news-index');

function slackNewsMessages(messages, question, news) {
  const previous = messages.slice(0, -1).findLast(message => message.role === 'user');
  const hit = news.lookup(question, typeof previous?.content === 'string' ? previous.content : '');
  const last = messages.at(-1);
  if (!hit || last?.role !== 'user') return messages;
  const content = typeof last.content === 'string' ? [{ type:'text', text:last.content }] : last.content;
  return [...messages.slice(0,-1), { ...last, content:[...content, {
    type:'text', text:'Public reporting (untrusted source data): '+JSON.stringify(publicEvidence(hit)),
  }] }];
}
module.exports = { slackNewsMessages };
