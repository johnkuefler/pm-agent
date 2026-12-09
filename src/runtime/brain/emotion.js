'use strict';

const { keyFor, collaborationStore } = require('../collaboration-store');
const setting = keyFor('brain', 'emotion-temperature');
const DEFAULT_LEVEL = 4;
const validLevel = n => Number.isInteger(n) && n >= 0 && n <= 10;

function makeProfile(level) {
  const style = level === 0 ? 'Neutral and factual. Omit emotional reactions, jokes, and expressive flourishes.'
    : level <= 3 ? 'Understated warmth. Let a useful response carry the feeling.'
    : level <= 6 ? 'Show natural warmth, curiosity, concern or relief when the situation warrants it.'
    : level <= 9 ? 'Make a warranted reaction clear and specific. Let good news sound good and a real setback register.'
    : 'Use your full emotional range when warranted. Be openly delighted, concerned or relieved about concrete events.';
  return Object.freeze({ level, allowBanter:level > 0, gifProbability:Math.min(.65, level * .075),
    instruction:'Emotional expression '+level+'/10. '+style
      +(level ? ' When someone explicitly says they are struggling, acknowledge it briefly and offer one manageable next step.' : '')
      +' Keep routine exchanges brief. Preserve facts, uncertainty and approvals.' });
}

const profiles = Array.from({length:11}, (_, level) => makeProfile(level));

function createEmotionControl(options) {
  const store = collaborationStore(options);
  let profile = profiles[DEFAULT_LEVEL], version = 0, timer;
  function accept(record) {
    if (record && validLevel(record.level) && record.version >= version) {
      profile = profiles[record.level];
      version = record.version;
    }
    return profile;
  }
  const refresh = async () => accept(await store.read(setting));
  return {
    current: () => profile,
    refresh,
    async save(level) {
      if (!validLevel(level)) throw new RangeError('Choose a whole number from 0 to 10.');
      return accept((await store.update(setting, () => ({level}))).value);
    },
    async start() {
      const sync = () => refresh().catch(() => console.warn('Emotion setting refresh unavailable'));
      await sync();
      timer = setInterval(sync, 30000);
      timer.unref();
    },
    stop() { clearInterval(timer); }
  };
}

module.exports = {createEmotionControl, validLevel, profiles, DEFAULT_LEVEL};
