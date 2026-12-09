'use strict';

// The map operates on Nora's work and independently observed outcomes. No part
// accepts model-authored settings, guesses a person's mood, or grants access.
const names = Object.freeze(['desire', 'pleasure', 'surprise', 'curiosity', 'fear', 'stress',
  'frustration', 'disgust', 'trust', 'guilt', 'sadness', 'calm', 'fatigue']);
const HOUR = 3600000;
const clamp = (n, max = 1) => Math.min(max, Math.max(0, Number(n) || 0));
const fade = (age, halfLife) => 2 ** (-Math.max(0, age) / halfLife);
const entropy = p => p <= 0 || p >= 1 ? 0 : -p * Math.log2(p) - (1 - p) * Math.log2(1 - p);

function affectPolicy(level = 4, disabled = (process.env.NORA_AFFECT_DISABLED || '').split(',').map(s => s.trim())) {
  const off = new Set(disabled);
  const intensity = Number.isInteger(level) && level >= 0 && level <= 10 ? level / 10 : 0;
  const gain = name => off.has(name) || off.has('all') ? 0 : intensity;
  const on = name => gain(name) > 0;
  function forecast(prior = {}, at) {
    const confidence = prior.probability ?? .75;
    return .75 + (confidence - .75) * fade(at - (prior.at ?? at), 24 * HOUR);
  }
  function observed(prior = {}, predicted, succeeded, at) {
    const outcome = Number(succeeded);
    const error = Math.abs(outcome - predicted);
    const surprise = error >= .5 ? gain('surprise') * clamp(error * (predicted >= .7 ? 1.25 : 1)) : 0;
    const weight = .15 + .4 * surprise;
    const day = Math.floor(at / (24 * HOUR));
    const days = (prior.days || []).filter(row => row.day >= day - 6 && row.day <= day).map(row => ({ ...row }));
    let bucket = days.find(row => row.day === day);
    if (!bucket) { bucket = { day, runs: 0, successes: 0, brier: 0, baselineBrier: 0 }; days.push(bucket); }
    bucket.runs++;
    bucket.successes += outcome;
    bucket.brier += error ** 2;
    bucket.baselineBrier += (.75 - outcome) ** 2;
    return { at, probability: clamp(predicted + weight * (outcome - predicted)), surprise, days,
      losses: succeeded ? 0 : clamp((prior.losses || 0) * fade(at - (prior.at ?? at), 12 * HOUR) + predicted, 4) };
  }
  function priority(item, at) {
    const age = Math.max(0, (at - item.next) / HOUR);
    // Age dominates the bounded tie breakers so difficult clients cannot starve.
    const p = forecast(item.previous, at);
    const cost = clamp(item.cost);
    const value = clamp(item.value);
    const desire = on('desire') ? p * value - cost : 0;
    const curiosity = on('curiosity') ? clamp(entropy(p) * (1 - cost) / Math.max(.25, cost)) : 0;
    return age * 8 + gain('desire') * desire + gain('curiosity') * curiosity * .25;
  }
  function retryMinutes(observation) {
    if (on('sadness') && observation.losses >= 1.25) return Math.min(25, 5 + 5 * observation.losses * gain('sadness'));
    return 5 - 2 * observation.surprise;
  }
  function workload(prev = {}, { due, capacity, at }) {
    const ratio = clamp(due / Math.max(1, capacity), 3);
    const elapsed = Math.max(0, at - (prev.at ?? at - 60000));
    const w = 1 - fade(elapsed, 24 * HOUR);
    const load = (prev.load || 0) * (1 - w) + ratio * w;
    const lastClear = prev.lastClear ?? at;
    const pressure = gain('stress') * clamp(load - 1);
    const debt = on('fatigue') && due > capacity && at - lastClear >= HOUR / gain('fatigue');
    return { at, load, lastClear: due === 0 ? at : lastClear,
      concurrency: pressure >= .35 ? 2 : 4, consolidateFirst: Boolean(debt) };
  }
  function checkDepth({ harm, irreversibility, reach }) {
    const risk = clamp(harm) * clamp(irreversibility) * clamp(reach);
    return risk < .2 ? 0 : Math.ceil(3 * gain('fear') * risk);
  }
  function review(previous, outcome, at) {
    const age = at - (previous.at ?? at);
    let trust = .5 + ((previous.trust ?? .5) - .5) * fade(age, 30 * 24 * HOUR);
    if (outcome === 'helped' || outcome === 'repaired') trust += .1 * (1 - trust);
    if (outcome === 'harm') trust *= .35;
    return { trust: clamp(trust), at };
  }
  return { on, gain, forecast, observed, priority, retryMinutes, workload, review, checkDepth,
    retryLimit: on('frustration') ? Math.ceil(3 - gain('frustration')) : Infinity,
    noGainLimit: on('calm') ? Math.ceil(4 - 2 * gain('calm')) : Infinity,
    quarantineMs: HOUR * gain('disgust'),
    stopPolishingMs: HOUR * gain('pleasure'),
    trustChecks: (trust, recency) => Math.ceil(3 * gain('trust') * (1 - clamp(trust)) * clamp(recency)),
  };
}
module.exports = { affectPolicy, names, HOUR };
