// Strict numeric and milestone validator for AI-generated cricket commentary.
// Ensures AI never invents scores, run counts, sequence numbers, or milestones.

const MAX_COMMENTARY_LENGTH = 220;
const HTML_TAG_RE = /<[^>]*>/;
const THOUSANDS_COMMA_RE = /\d{1,3}(?:,\d{3})+(?:\.\d+)?/g;
const DIGIT_TOKEN_RE = /\d+(?:\.\d+)?/g;

const MILESTONE_CHECKS = Object.freeze([
  { re: /\bdozen\b/i, flag: 'isDozen' },
  { re: /\b(?:half[-\s]?century|fifty)\b/i, flag: 'isHalfCentury' },
  { re: /\b(?:century|hundred)\b/i, flag: 'isCentury' },
  { re: /\bthousand\b/i, flag: 'isThousand' },
  { re: /\bhat[-\s]?trick\b/i, flag: 'isHatTrick' },
]);

const HINGLISH_MILESTONE_CHECKS = Object.freeze([
  { re: /\b(?:ardh[-\s]?shatak|pachaas|pachas)\b/i, flag: 'isHalfCentury' },
  { re: /\b(?:shatak|sau)\b/i, flag: 'isCentury' },
  { re: /\bhat[-\s]?trick\b/i, flag: 'isHatTrick' },
]);

// Safe Hinglish number words (avoids false positives on English "do" unless paired with a cricket noun).
const HINGLISH_RUN_WORDS = Object.freeze([
  { re: /\bshunya\b/i, value: 0 },
  { re: /\bek\s+(?:runs?|wickets?|overs?)\b/i, value: 1 },
  { re: /\bdo\s+(?:runs?|wickets?|overs?)\b/i, value: 2 },
  { re: /\bteen\s+(?:runs?|wickets?|overs?)\b/i, value: 3 },
  { re: /\b(?:chaar|char)\s+(?:runs?|wickets?|overs?)\b/i, value: 4 },
  { re: /\b(?:paanch|panch)\s+(?:runs?|wickets?|overs?)\b/i, value: 5 },
  { re: /\b(?:chhe|che)\s+(?:runs?|wickets?|overs?)\b/i, value: 6 },
  { re: /\b(?:saat|sat)\s+(?:runs?|wickets?|overs?)\b/i, value: 7 },
  { re: /\b(?:aath|ath)\s+(?:runs?|wickets?|overs?)\b/i, value: 8 },
  { re: /\bnau\s+(?:runs?|wickets?|overs?)\b/i, value: 9 },
  { re: /\bdas\s+(?:runs?|wickets?|overs?)\b/i, value: 10 },
  { re: /\bbaarah\s+(?:runs?|wickets?|overs?)\b/i, value: 12 },
  { re: /\bbees\s+(?:runs?|wickets?|overs?)\b/i, value: 20 },
  { re: /\bchauka\b/i, value: 4 },
  { re: /\bchhakka\b/i, value: 6 },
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

  // Strip thousands commas ("1,200" -> "1200") before extracting digit tokens.
  const withoutCommas = trimmed.replace(THOUSANDS_COMMA_RE, (match) =>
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

  if (options?.hinglish) {
    for (const check of HINGLISH_MILESTONE_CHECKS) {
      if (check.re.test(withoutCommas) && !context?.[check.flag]) {
        return true;
      }
    }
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
    const value = ONES_AND_TEENS[lower] ?? TENS[lower];
    if (value !== undefined && !allowed.has(String(value))) {
      return true;
    }
  }

  return false;
}
