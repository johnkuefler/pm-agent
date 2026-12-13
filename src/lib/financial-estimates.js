'use strict';

function maskDurationDigits(text) {
  // Task intake must ask for effort. The old estimate-near-digits rule treated even
  // "estimate: 30 minutes" as money and replaced the whole clarification with a refusal.
  // Mask only explicit duration digits, preserving offsets and all other numbers.
  // Currency, rates, budgets and compensation are still checked on the ORIGINAL text
  // by the caller, so adding "hours" cannot hide an actual financial figure.
  return String(text || '').replace(
    /\b\d+(?:,\d{3})*(?:\.\d+)?(?:\s*(?:-|to|\u2013)\s*\d+(?:,\d{3})*(?:\.\d+)?)?\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|h|m)\b/gi,
    duration => duration.replace(/\d/g, ' '));
}

function containsFinancialEstimate(text) {
  const withoutDurations = maskDurationDigits(text);
  // A due date can follow a duration on the same line. Only mask labeled calendar
  // dates. A bare estimate, amount following the date or invalid date still counts.
  const withoutDates = withoutDurations.replace(
    /\b(?:start(?:ing)?|due)(?: date)?[: ]+\d{4}-\d{2}-\d{2}\b/gi,
    value => {
      const date = value.slice(-10);
      return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date)
        ? value.replace(/\d/g, ' ') : value;
    });
  return /\bestimate\b[^.\n]{0,40}\d/i.test(withoutDates);
}

module.exports = { containsFinancialEstimate, maskDurationDigits };
