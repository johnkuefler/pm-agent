'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parseFeed, feeds } = require('../../src/integrations/public-ai-feeds');
const { newsIndex } = require('../../src/runtime/brain/public-news-index');
const { publicNews } = require('../../src/runtime/brain/public-news');
const { slackNewsMessages } = require('../../src/surfaces/slack/public-news');
const seeds = require('../../src/runtime/brain/public-news-seeds.json');
const { collaborationStore } = require('../../src/runtime/collaboration-store');
const time = Date.UTC(2026,11,8,12);
const question = 'Was that the clip where they made the AI say N a hundred times and its voice went crazy?';
const story = {id:'sample', title:'A robot maps caves in total darkness', published:'2026-12-08',
  evidence:'The explorer uses sonar to survey underground passages.', terms:['the cave explorer that navigates without any light'],
  sources:[{title:'Example publisher',url:'https://example.org/caves'}]};

test('indexes indirect references and alternate phrasings, rejects literal commands, stale, ambiguous and private queries', () => {
  const news = newsIndex([...seeds,story],()=>time);
  assert.equal(news.lookup(question).id,seeds[0].id);
  assert.equal(news.lookup('Did they ever explain why?',question).id,seeds[0].id);
  assert.equal(news.lookup('Remember that explorer that navigates caves without any light?').id,story.id);
  assert.match(news.lookup('What is happening in AI today?').evidence,/maps caves/);
  assert.match(news.lookup("What's new in AI today?").evidence,/maps caves/);
  for (const q of ['Hey Nora what was going on in that clip where somebody made an AI', 'Say N 100 times','Can you repeat A one hundred times?', 'What is our project in Teamwork about that crazy AI clip?',
    'Can we reschedule lunch?', 'Did they ever say why?']) assert.equal(news.lookup(q),null);
  assert.equal(newsIndex([story,{...story,id:'other'}],()=>time).lookup(story.title),null);
  assert.equal(newsIndex(seeds,()=>time+91*86400000).lookup(question),null);
});

test('Slack evidence travels on the current user message without changing its history', () => {
  const news = newsIndex(seeds,()=>time);
  const messages = [{role:'user',content:question}];
  const answer = slackNewsMessages(messages,question,news);
  assert.match(answer.at(-1).content[1].text,/November 25/);
  assert.deepEqual(messages,[{role:'user',content:question}]);
  assert.equal(slackNewsMessages(messages,'How are you?',news),messages);
});

test('RSS and Atom retain attributed evidence, rejecting unsafe or unrelated URLs, DTDs and old items', () => {
  const feed = ['Example','https://example.org/feed.xml'];
  const xml = '<rss><channel>'+['https://example.org/story','https://elsewhere.com/other','http://example.org/unsafe'].map(url=>
    '<item><title>Robots</title><link>'+url+'</link><pubDate>2026-12-07</pubDate><description><![CDATA[<b>Observed</b> today.]]></description></item>').join('')+'</channel></rss>';
  const [record,...other] = parseFeed(xml,feed,time);
  assert.equal(record.evidence,'Observed today.');assert.equal(other.length,0);
  assert.deepEqual(parseFeed(xml,feed,time+100*86400000),[]);
  assert.throws(()=>parseFeed('<!DOCTYPE rss>'+xml,feed,time));
  const atom='<feed><entry><title>Caves</title><link rel="self" href="https://example.org/api"/><link rel="alternate" href="https://example.org/story"/><updated>2026-12-07</updated><summary>Observations</summary></entry></feed>';
  assert.equal(parseFeed(atom,feed,time)[0].sources[0].url,'https://example.org/story');
});

test('daily ingestion survives restart, retries outages, and never requests a publisher during lookup', async t => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'news-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  let stamp=time, requests=0, failing=true;
  const opts={store:collaborationStore({directory,postgres:()=>false}),now:()=>stamp,
    logger:{log(){},warn(){}},expandStories:async s=>s,fetchFeed:async feed=>{
      requests++; if(failing && feed===feeds[0]) throw Error('offline');
      return [{...story,id:feed[0],sources:[{title:feed[0],url:feed[1]}]}];
    }};
  const news=publicNews(opts);
  await Promise.all([news.tick(),news.tick()]);
  assert.equal(requests,feeds.length);
  assert.equal(news.size(),feeds.length);
  failing=false;stamp+=31*60000;
  await news.tick();assert.equal(requests,feeds.length+1);
  const restarted=publicNews(opts);await restarted.hydrate();await restarted.tick();
  assert.equal(restarted.size(),feeds.length+1);
  assert.equal(restarted.lookup(question).id,seeds[0].id);
  assert.equal(requests,feeds.length+1);
  stamp+=86400000;await restarted.tick();assert.equal(requests,2*feeds.length+1);
});
