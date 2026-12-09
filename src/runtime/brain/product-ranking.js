'use strict';

// A campaign proposal can name a possible bestseller without reporting any sales.
// Preserve the qualifier when it is the only product identification we found.
function tentativeRanking(pages) {
  let tentative;
  for (const page of pages) {
    if (page.source !== 'wiki') continue;
    const lines = page.content.split(/\n|(?<=[.!?])\s+/);
    for (const line of lines) {
      if (!/\b(?:best[ -]?sell(?:er|ing)|top[ -]sell(?:er|ing))/i.test(line)) continue;
      const maybe = line.match(/\b(?:best|top)[ -]?sellers?\s*\(\s*((?:probably|possibly|perhaps|likely)\s+[\p{L}][\p{L}\p{N} '’-]{0,45})\)/iu);
      if (maybe) tentative ||= { page, phrase: maybe[1].trim() };
      else if (!/[?]|\b(?:could|should|would|maybe|ideally|probably|if|suggest|propos\w*)\b/i.test(line)
        && /\b(?:is|are|was|were|ranked|accounted|sold|selling|sales|units)\b/i.test(line)) return null;
    }
  }
  return tentative;
}

module.exports = { tentativeRanking };
