'use strict';

const { keyFor, collaborationStore } = require('../collaboration-store');
const { feeds, fetchStories, expand } = require('../../integrations/public-ai-feeds');
const { newsIndex, publicEvidence } = require('./public-news-index');
const seeds = require('./public-news-seeds.json');

const DAY = 86400000;
function publicNews({ store, db, directory, fetchFeed = fetchStories, expandStories = expand, now = Date.now, financial = () => false, logger = console }) {
  store ||= collaborationStore({db,directory});
  const key = feed => keyFor('ainews',feed[1]);
  let index = newsIndex(seeds,now);
  async function hydrate() {
    const rows = await Promise.all(feeds.map(feed => store.read(key(feed))));
    const corpus = new Map(), urls = new Set();
    for (const s of [...seeds,...rows.flatMap(r=>r?.stories || [])]) {
      const url = s.sources[0].url;
      if (urls.has(url) || financial(JSON.stringify(publicEvidence(s)))) continue;
      urls.add(url);
      corpus.set(s.id,s);
    }
    index = newsIndex([...corpus.values()],now);
  }
  async function refresh(feed) {
    const stamp = now(), day = new Date(stamp).toISOString().slice(0,10);
    const claim = await store.update(key(feed), prev => prev?.day === day || prev?.retryAt > stamp ? null :
      { ...prev, retryAt: stamp+30*60000, attempt:stamp });
    if (!claim.changed) return;
    const prior = claim.value.stories || [];
    const existing = new Map(prior.map(s=>[s.id,s]));
    const incoming = (await fetchFeed(feed)).slice(0,12);
    if (!incoming.length) throw Error('No recent publisher entries');
    const fresh = incoming.filter(s=>!existing.has(s.id) || existing.get(s.id).evidence!==s.evidence);
    let additions = fresh;
    try { additions = await expandStories(fresh); }
    catch { logger.warn('Public news search phrase expansion unavailable for '+feed[0]); }
    for (const s of additions) existing.set(s.id,s);
    const stories = [...existing.values()].filter(s=>stamp-Date.parse(s.published)<=90*DAY)
      .sort((a,b)=>b.published.localeCompare(a.published)).slice(0,240);
    await store.update(key(feed), r=>r?.attempt===stamp ? {day,stories,retrievedAt:stamp} : null);
    logger.log('Public news refreshed '+feed[0]+': '+stories.length+' stories');
  }
  async function tick() {
    const results = await Promise.allSettled(feeds.map(refresh));
    await hydrate();
    for (const [i,r] of results.entries()) if (r.status==='rejected') logger.warn('Public news refresh failed for '+feeds[i][0]+': '+String(r.reason?.message).slice(0,120));
  }
  return { tick, hydrate, lookup:(text,prior,partial)=>index.lookup(text,prior,partial), size:()=>index.size };
}
module.exports = { publicNews };
