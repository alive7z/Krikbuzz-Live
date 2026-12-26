// Configurable high-severity local abuse wordlists (English, Hindi Devanagari, Hinglish).
// Zero AI calls — catches obvious abuse instantly and protects AI quota.

export const ABUSE_TERMS_EN = Object.freeze([
  'fuck',
  'fucking',
  'motherfucker',
  'bastard',
  'bitch',
  'asshole',
  'cunt',
  'nigger',
  'faggot',
  'idiot',
  'idiots',
  'moron',
  'dumbass',
  'useless loser',
  'family is trash',
  'find where you live',
  'kill yourself',
  'i will kill you',
]);

export const ABUSE_TERMS_HI = Object.freeze([
  'मादरचोद',
  'भोसड़ीके',
  'बहनचोद',
  'चूतिया',
  'हरामी',
  'कमीना',
  'रंडी',
  'तुझे मार दूंगा',
]);

export const ABUSE_TERMS_HINGLISH = Object.freeze([
  'madarchod',
  'bhenchod',
  'behenchod',
  'bhosdike',
  'chutiya',
  'harami',
  'randi',
  'kamina',
  'gandu',
  'mc',
  'bc',
  'tujhe maar dunga',
]);

const ALL_TERMS = Object.freeze([
  ...ABUSE_TERMS_EN,
  ...ABUSE_TERMS_HI,
  ...ABUSE_TERMS_HINGLISH,
]);

const LEET_MAP = {
  0: 'o',
  1: 'i',
  3: 'e',
  4: 'a',
  5: 's',
  7: 't',
  '@': 'a',
  $: 's',
};

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;
const INLINE_PUNCT_RE = /[._\-*]+/g;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeBase(input) {
  return String(input || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(ZERO_WIDTH_RE, '');
}

function applyLeet(text) {
  return text.replace(/[013457@$]/g, (ch) => LEET_MAP[ch] || ch);
}

// Joins consecutive isolated single characters separated by spaces/punctuation,
// while leaving multi-letter normal words untouched (e.g. "pass the ball" stays intact).
function joinSpacedSingles(text) {
  return text.replace(
    /(?:^|(?<=[\s.,!?;:]))([\p{L}\p{N}\p{M}])(?:[\s._\-*]+([\p{L}\p{N}\p{M}]))+(?=$|[\s.,!?;:])/gu,
    (match) => match.replace(/[\s._\-*]+/g, '')
  );
}

function buildVariants(rawText) {
  const base = normalizeBase(rawText);
  const leet = applyLeet(base);
  const dePunctTokens = leet.replace(/([\p{L}\p{M}])[._\-*]+(?=[\p{L}\p{M}])/gu, '$1');
  const joinedSingles = joinSpacedSingles(leet);
  const joinedNoPunct = joinSpacedSingles(dePunctTokens);
  const collapsedTripleDouble = joinedNoPunct.replace(/(.)\1{2,}/gu, '$1$1');
  const collapsedTripleSingle = joinedNoPunct.replace(/(.)\1{2,}/gu, '$1');

  // Also strip inline punctuation on spaced-out single letters before collapsing repeats
  const rawJoined = joinSpacedSingles(base);
  const rawCollapsed = rawJoined.replace(/(.)\1{2,}/gu, '$1');
  const rawCollapsedDouble = rawJoined.replace(/(.)\1{2,}/gu, '$1$1');

  // Space/separator-stripped form catches spaced/dotted multi-word threats (multi-word rules only).
  const noSpaces = joinedNoPunct.replace(/[\s._\-*]+/g, '');

  return {
    variants: [
      ...new Set([
        base,
        leet,
        dePunctTokens,
        joinedSingles,
        joinedNoPunct,
        collapsedTripleDouble,
        collapsedTripleSingle,
        rawJoined,
        rawCollapsed,
        rawCollapsedDouble,
      ]),
    ],
    noSpaces,
  };
}

function buildTermRegex(term) {
  const normalized = normalizeBase(term);
  const escaped = escapeRegex(normalized);
  // Unicode-aware boundary matching works cleanly for both ASCII and Devanagari scripts.
  return new RegExp(`(?:^|[\\s\\p{P}\\p{S}])${escaped}(?:$|[\\s\\p{P}\\p{S}])`, 'u');
}

function compileRule(term, lang) {
  const compact = normalizeBase(term).replace(/\s+/g, '');
  const isMultiWord = /\s/.test(term.trim());
  return {
    term,
    lang,
    regex: buildTermRegex(term),
    compactRegex:
      isMultiWord && compact.length >= 8
        ? new RegExp(escapeRegex(compact), 'u')
        : null,
  };
}

const COMPILED_RULES = [
  ...ABUSE_TERMS_EN.map((term) => compileRule(term, 'en')),
  ...ABUSE_TERMS_HI.map((term) => compileRule(term, 'hi')),
  ...ABUSE_TERMS_HINGLISH.map((term) => compileRule(term, 'hinglish')),
];

// Also export helper for tests/maintenance so wordlists stay single-source-of-truth.
export { ALL_TERMS };

export function checkLocalAbuse(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { flagged: false, reason: null };
  }

  const { variants, noSpaces } = buildVariants(text);

  for (const rule of COMPILED_RULES) {
    if (variants.some((variant) => rule.regex.test(variant))) {
      return {
        flagged: true,
        reason: `Matched local ${rule.lang} abuse filter`,
      };
    }
    if (rule.compactRegex && rule.compactRegex.test(noSpaces)) {
      return {
        flagged: true,
        reason: `Matched local ${rule.lang} abuse filter`,
      };
    }
  }

  return { flagged: false, reason: null };
}
