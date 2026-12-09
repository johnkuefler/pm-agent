'use strict';

// Document expansion happens during ingestion. The conversation path only probes
// postings for the user's words; no private utterance is sent to an embedding API.
const stop = new Set(('a an the at by from for in of to on this these it its was is were are and or as be ' +
  'how who what why when can you she he we they that did does do had have me my her him about anyone someone ' +
  'remember seen saw see think like one just with called said could would should then there thing went ' +
  'hey okay yeah where going made make making thing kind sort some way people getting got doing get up out down into very back actually seem enough know wanna gonna look tell nora really something being news story happened happens somebody people say says').split(' '));
const generic = new Set('ai model bot robot chatbot assistant video clip viral experiment tech company release new other ask repeat folks world public content talk ask company thing sound'.split(' '));
function terms(s) {
  const words = String(s || '').toLowerCase().replace(/\b(?:a |one )?hundred\b/g, '100')
    .replace(/\bartificial intelligence\b/g,'ai').match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.map(w => w.length > 5 ? w.replace(/ies$/, 'y').replace(/(?:ing|ed|s)$/, '') : w)
    .filter(w => w.length > 1 && !stop.has(w)))];
}
const literal = /^(?:(?:hey\s+)?nora[\s,:]+)?(?:can you |could you |please )?(?:say|repeat|print|type|write)\b.{0,90}?\b(?:times|in a row)[\s.!?]*$/i;
const reference = /\b(?:ai|artificial intelligence|chat\s?bot|avatar|robot|model|viral|experiment|clip|researchers?|heard about|in the news)\b/i;
function skip(text) {
  return !text || literal.test(text.trim()) || /\b(?:teamwork|confluence|client wiki|our (?:task|project)|(?:create|update|assign) (?:a |the )?task)\b/i.test(text);
}
function newsIndex(stories, now = Date.now) {
  const postings = new Map(), byId = new Map();
  for (const story of stories) {
    byId.set(story.id, story);
    const weights = new Map();
    for (const [field, boost] of [[story.evidence,1],[story.terms?.join(' '),1.5],[story.title,2]]) {
      for (const word of terms(field)) weights.set(word, Math.max(weights.get(word) || 0, boost));
    }
    for (const [word, boost] of weights) {
      if (!postings.has(word)) postings.set(word, []);
      postings.get(word).push([story.id,boost]);
    }
  }
  // A roundup represents the most recent week, with at most one item per publisher.
  const newest = stories.slice().sort((a,b) => b.published.localeCompare(a.published));
  function latest() {
    const selected = [], publishers = new Set();
    for (const story of newest) {
      if (now() - Date.parse(story.published) > 7 * 86400000) break;
      const publisher = story.sources[0].title;
      if (publishers.has(publisher)) continue;
      publishers.add(publisher);
      selected.push(story);
      if (selected.length === 3) break;
    }
    return selected.length ? { id:'headlines-'+selected.map(s=>s.id).join('-'), title:'Recent AI headlines',
      published:selected[0].published, evidence:selected.map(s=>s.published+' ('+s.sources[0].title+'): '+s.title).join('\n'),
      sources:selected.map(s=>({...s.sources[0],title:s.title})) } : null;
  }
  function lookup(query, previous = '', partial = false) {
    if (skip(query)) return null;
    if (/\b(?:latest|today.s|daily|recent|new)\s+(?:in\s+)?ai\s+(?:news|headlines|stories|updates)|\b(?:what(?:.s| is) (?:new|happening|going on)|what happened)\s+(?:today\s+)?in ai\b/i.test(query)) return latest();
    const followup = /^(?:why\b|did they\b|what caused\b|what about that\b|was (?:it|that)\b|(?:got|have|where.s|send me) (?:a |the )?(?:source|link|clip)\b)/i.test(query.trim());
    const text = followup ? previous.slice(-550) + ' ' + query : query;
    const scores = new Map();
    for (const word of terms(text.slice(-950))) {
      const hits = postings.get(word);
      if (!hits) continue;
      const idf = Math.log(1 + (byId.size - hits.length + .5) / (hits.length + .5));
      for (const [id, boost] of hits) {
        const v = scores.get(id) || {score:0, distinct:0, specific:0, uncommon:0};
        v.score += (1 + idf) * boost * (generic.has(word) ? .25 : 1);
        v.distinct++; if (!generic.has(word)) v.specific++;
        if (!generic.has(word) && hits.length <= Math.max(1, byId.size / 5)) v.uncommon++;
        scores.set(id,v);
      }
    }
    const ranked = [...scores].filter(([id,v]) => {
      const s = byId.get(id);
      return now() - Date.parse(s.published) <= 90 * 86400000 && v.specific >= 2 && (!partial || v.uncommon >= 2) &&
        (reference.test(text) || v.specific >= 3) && v.distinct >= 3;
    }).sort((a,b) => b[1].score-a[1].score);
    if (!ranked.length || (ranked[1] && ranked[0][1].score < ranked[1][1].score * (partial ? 1.4 : 1.2))) return null;
    return byId.get(ranked[0][0]);
  }
  return { lookup, size: byId.size };
}
function publicEvidence(story) {
  return { title:story.title, published:story.published, evidence:story.evidence, sources:story.sources };
}
module.exports = { newsIndex, publicEvidence, skip };
