// Strict numeric and milestone validator for AI-generated cricket commentary.
// Ensures AI never invents scores, run counts, sequence numbers, or milestones.

const MAX_COMMENTARY_LENGTH = 220;
const HTML_TAG_RE = /<[^>]*>/;
const THOUSANDS_COMMA_RE = /\d{1,3}(?:,\d{3})+(?:\.\d+)?/g;
const DIGIT_TOKEN_RE = /\d+(?:\.\d+)?/g;
const DEVANAGARI_DIGIT_RE = /[\u0966-\u096F]/g;

function normalizeDevanagariDigits(text) {
  return text.replace(DEVANAGARI_DIGIT_RE, (ch) => String(ch.charCodeAt(0) - 0x0966));
}

const MILESTONE_CHECKS = Object.freeze([
  { re: /\bdozen\b/i, flag: 'isDozen' },
  { re: /\b(?:half[-\s]?century|fifty)\b/i, flag: 'isHalfCentury' },
  { re: /(?<!half[-\s])\b(?:century|hundred)\b/i, flag: 'isCentury' },
  { re: /\bthousand\b/i, flag: 'isThousand' },
  { re: /\bhat[-\s]?trick\b/i, flag: 'isHatTrick' },
]);

const HINGLISH_MILESTONE_CHECKS = Object.freeze([
  { re: /\b(?:ardh[-\s]?shatak|pachaas|pachas)\b/i, flag: 'isHalfCentury' },
  { re: /\b(?:shatak|sau)\b/i, flag: 'isCentury' },
  { re: /\bhat[-\s]?trick\b/i, flag: 'isHatTrick' },
  { re: /(?<![\p{L}\p{N}])(?:अर्ध[-\s]?शतक|पचास)(?![\p{L}\p{N}])/iu, flag: 'isHalfCentury' },
  { re: /(?<![\p{L}\p{N}])(?:शतक|सौ)(?![\p{L}\p{N}])/iu, flag: 'isCentury' },
  { re: /(?<![\p{L}\p{N}])(?:हैट[-\s]?ट्रिक|हैट्रिक)(?![\p{L}\p{N}])/iu, flag: 'isHatTrick' },
]);

// Cricket noun units for ambiguous words like "do" (verb vs number 2).
const HINGLISH_UNIT = '(?:runs?|balls?|overs?|wickets?)';
const HINDI_UNIT = '(?:रनों|रन|गेंदों|गेंद|बॉल|ओवरों|ओवर|विकेटों|विकेट|runs?|balls?|overs?|wickets?)';

// Safe Hinglish & Hindi (Devanagari) number words.
// Ambiguous words like "do" only trigger next to run, runs, ball, balls, over, overs, or wicket(s).
const HINGLISH_RUN_WORDS = Object.freeze([
  { re: /\bshunya\b/i, value: 0 },
  { re: new RegExp(`\\bek\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 1 },
  { re: new RegExp(`\\bdo\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 2 },
  { re: new RegExp(`\\bteen\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 3 },
  { re: new RegExp(`\\b(?:chaar|char)\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 4 },
  { re: new RegExp(`\\b(?:paanch|panch)\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 5 },
  { re: new RegExp(`\\b(?:chhe|che)\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 6 },
  { re: new RegExp(`\\b(?:saat|sat)\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 7 },
  { re: new RegExp(`\\b(?:aath|ath)\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 8 },
  { re: new RegExp(`\\bnau\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 9 },
  { re: new RegExp(`\\bdas\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 10 },
  { re: new RegExp(`\\bgyarah\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 11 },
  { re: new RegExp(`\\b(?:baarah|barah)\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 12 },
  { re: new RegExp(`\\bterah\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 13 },
  { re: new RegExp(`\\bchaudah\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 14 },
  { re: new RegExp(`\\b(?:pandrah|pandra)\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 15 },
  { re: new RegExp(`\\bsolah\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 16 },
  { re: new RegExp(`\\bsatrah\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 17 },
  { re: new RegExp(`\\b(?:atharah|attharah)\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 18 },
  { re: new RegExp(`\\bunnees\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 19 },
  { re: new RegExp(`\\bbees\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 20 },
  { re: new RegExp(`\\bpachees\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 25 },
  { re: new RegExp(`\\btees\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 30 },
  { re: new RegExp(`\\b(?:chalees|chalis)\\s+${HINGLISH_UNIT}\\b`, 'i'), value: 40 },
  { re: /\bchauka\b/i, value: 4 },
  { re: /\bchhakka\b/i, value: 6 },
]);

const HINDI_RUN_WORDS = Object.freeze([
  { re: /(?<![\p{L}\p{N}])शून्य(?![\p{L}\p{N}])/iu, value: 0 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])एक\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 1 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])दो\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 2 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])तीन\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 3 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])चार\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 4 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])(?:पांच|पाँच)\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 5 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])(?:छह|छः)\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 6 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])सात\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 7 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])आठ\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 8 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])नौ\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 9 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])दस\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 10 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])ग्यारह\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 11 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])बारह\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 12 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])तेरह\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 13 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])चौदह\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 14 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])पंद्रह\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 15 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])सोलह\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 16 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])सत्रह\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 17 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])अठारह\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 18 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])उन्नीस\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 19 },
  { re: new RegExp(`(?<![\\p{L}\\p{N}])बीस\\s+${HINDI_UNIT}(?![\\p{L}\\p{N}])`, 'iu'), value: 20 },
  { re: /(?<![\p{L}\p{N}])चौका(?![\p{L}\p{N}])/iu, value: 4 },
  { re: /(?<![\p{L}\p{N}])छक्का(?![\p{L}\p{N}])/iu, value: 6 },
]);

const ONES_AND_TEENS = Object.freeze({
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
});

const TENS = Object.freeze({
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
});

const COMPOUND_ONES = Object.freeze({
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
});

const COMPOUND_NUMBER_RE =
  /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[-\s](one|two|three|four|five|six|seven|eight|nine)\b/gi;
const SINGLE_WORD_NUMBER_RE =
  /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/gi;
const ONE_RUN_RE = /\bone\s+runs?\b/gi;

function normalizeNumberToken(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return String(num);
}

function addAllowed(set, value) {
  const normalized = normalizeNumberToken(value);
  if (normalized !== null) {
    set.add(normalized);
  }
}

/**
 * Derive boundary and wicket booleans from a verified ball object.
 * Does NOT assume half-century or century unless batter score is provided.
 */
export function buildBallValidationContext(ball) {
  const batterScore =
    typeof ball?.batterScore === 'number' && Number.isFinite(ball.batterScore)
      ? ball.batterScore
      : null;

  return {
    runs: ball?.runs,
    batRuns: ball?.batRuns,
    extraRuns: ball?.extraRuns,
    isFour: ball?.batRuns === 4,
    isSix: ball?.batRuns === 6,
    isWicket: Boolean(ball?.wicket),
    isHalfCentury: batterScore !== null ? batterScore >= 50 && batterScore < 100 : false,
    isCentury: batterScore !== null ? batterScore >= 100 : false,
  };
}

/**
 * Build a strict Set of numeric strings allowed in AI commentary for one ball.
 * Explicitly excludes ball.seq and ball.ts.
 */
export function buildAllowedNumbersForBall(ball) {
  const allowed = new Set();
  if (!ball || typeof ball !== 'object') return allowed;

  addAllowed(allowed, ball.runs);
  addAllowed(allowed, ball.batRuns);
  addAllowed(allowed, ball.extraRuns);
  addAllowed(allowed, ball.over);
  addAllowed(allowed, ball.ball);
  addAllowed(allowed, ball.innings);

  const score = ball.score;
  if (score && typeof score === 'object') {
    addAllowed(allowed, score.runs);
    addAllowed(allowed, score.wickets);
    addAllowed(allowed, score.runRate);

    if (typeof score.overs === 'string' && score.overs.trim()) {
      const trimmedOvers = score.overs.trim();
      addAllowed(allowed, trimmedOvers);
      const completedOvers = trimmedOvers.split('.')[0];
      addAllowed(allowed, completedOvers);
    }
  }

  return allowed;
}

function normalizeAllowedSet(allowedNumbers) {
  const normalized = new Set();
  if (!allowedNumbers) return normalized;
  for (const item of allowedNumbers) {
    const token = normalizeNumberToken(item);
    if (token !== null) {
      normalized.add(token);
    }
  }
  return normalized;
}

/**
 * Returns true if commentary text must be rejected (invalid/invented number,
 * unsupported milestone, HTML tag, empty string, or over length limit).
 */
export function hasInvalidNumber(text, allowedNumbers, context = {}, options = {}) {
  if (typeof text !== 'string') return true;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_COMMENTARY_LENGTH) return true;
  if (HTML_TAG_RE.test(trimmed)) return true;

  const allowed = normalizeAllowedSet(allowedNumbers);

  // Normalize Devanagari digits (०-९ -> 0-9) and strip thousands commas ("1,200" -> "1200").
  const normalizedDigits = normalizeDevanagariDigits(trimmed);
  const withoutCommas = normalizedDigits.replace(THOUSANDS_COMMA_RE, (match) =>
    match.replaceAll(',', '')
  );

  const digitMatches = withoutCommas.match(DIGIT_TOKEN_RE) ?? [];
  for (const rawDigit of digitMatches) {
    const normalized = normalizeNumberToken(rawDigit);
    if (normalized === null || !allowed.has(normalized)) {
      return true;
    }
  }

  // Reject unsupported cricket milestones.
  for (const check of MILESTONE_CHECKS) {
    if (check.re.test(withoutCommas) && !context?.[check.flag]) {
      return true;
    }
  }

  // Check Devanagari Hindi milestones & words unconditionally (safe: never collide with English prose).
  for (const hw of HINDI_RUN_WORDS) {
    if (hw.re.test(withoutCommas) && !allowed.has(String(hw.value))) {
      return true;
    }
  }

  for (const check of HINGLISH_MILESTONE_CHECKS) {
    if (check.re.test(withoutCommas) && !context?.[check.flag]) {
      return true;
    }
  }

  if (options?.hinglish) {
    for (const hw of HINGLISH_RUN_WORDS) {
      if (hw.re.test(withoutCommas) && !allowed.has(String(hw.value))) {
        return true;
      }
    }
  }

  // Reject "one run" when runs !== 1 while allowing pronoun uses like "that one raced away".
  if (ONE_RUN_RE.test(withoutCommas)) {
    ONE_RUN_RE.lastIndex = 0;
    const oneAllowed =
      context?.runs !== undefined ? context.runs === 1 : allowed.has('1');
    if (!oneAllowed) return true;
  }
  ONE_RUN_RE.lastIndex = 0;

  // Check compound spelled-out numbers (e.g. "twenty-four" -> 24) first,
  // blanking matched spans so their halves are not double-checked separately.
  let remainingText = withoutCommas.replace(
    COMPOUND_NUMBER_RE,
    (_, tensWord, onesWord) => {
      const value = TENS[tensWord.toLowerCase()] + COMPOUND_ONES[onesWord.toLowerCase()];
      return allowed.has(String(value)) ? ' ' : '__INVALID_COMPOUND__';
    }
  );
  if (remainingText.includes('__INVALID_COMPOUND__')) return true;

  const wordMatches = remainingText.match(SINGLE_WORD_NUMBER_RE) ?? [];
  for (const word of wordMatches) {
    const lower = word.toLowerCase();
    if (lower === 'fifty' && context?.isHalfCentury) continue;
    const value = ONES_AND_TEENS[lower] ?? TENS[lower];
    if (value !== undefined && !allowed.has(String(value))) {
      return true;
    }
  }

  return false;
}
