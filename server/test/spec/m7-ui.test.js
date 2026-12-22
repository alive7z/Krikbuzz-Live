import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  countBallFilters,
  filterBalls,
  groupBallsByOver,
  mergeBalls,
  mergeChatMessage,
} from '../../../client/src/utils/matchState.js';
import { getSoundEventForBall } from '../../../client/src/utils/soundEffects.js';

const CLIENT_SRC = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../client/src'
);

function readClient(rel) {
  return fs.readFileSync(path.join(CLIENT_SRC, rel), 'utf8');
}

describe('M7 Spec: UI States, Keyboard, Accessibility & Responsive Contracts', () => {
  describe('Pure UI state helpers (24 cases)', () => {
    const sampleBalls = [
      { seq: 10, innings: 1, over: 2, ball: 4, batter: 'A. Mehta', bowler: 'Z. Qureshi', runs: 4, batRuns: 4, extraRuns: 0, extraType: null, legal: true, wicket: null },
      { seq: 9, innings: 1, over: 2, ball: 3, batter: 'A. Mehta', bowler: 'Z. Qureshi', runs: 0, batRuns: 0, extraRuns: 0, extraType: null, legal: true, wicket: { kind: 'bowled', playerOut: 'R. Deshpande' } },
      { seq: 8, innings: 1, over: 2, ball: 2, batter: 'A. Mehta', bowler: 'Z. Qureshi', runs: 5, batRuns: 4, extraRuns: 1, extraType: 'noball', legal: false, wicket: null },
      { seq: 7, innings: 1, over: 2, ball: 1, batter: 'A. Mehta', bowler: 'Z. Qureshi', runs: 1, batRuns: 0, extraRuns: 1, extraType: 'wide', legal: false, wicket: null },
      { seq: 6, innings: 1, over: 1, ball: 6, batter: 'A. Mehta', bowler: 'F. Siddiqui', runs: 6, batRuns: 6, extraRuns: 0, extraType: null, legal: true, wicket: null },
      { seq: 5, kind: 'snapshot', innings: 1, over: 1, ball: 5, batter: '—', bowler: '—', runs: 0, batRuns: 0, extraRuns: 0, extraType: null, legal: false, wicket: null },
    ];

    test.each([
      ['all excludes snapshot', 'all', 5, [10, 9, 8, 7, 6]],
      ['wickets only', 'wickets', 1, [9]],
      ['boundaries includes nb+4 and 6', 'boundaries', 3, [10, 8, 6]],
      ['extras includes wide and nb', 'extras', 2, [8, 7]],
    ])('filterBalls(%s)', (_label, key, len, seqs) => {
      const out = filterBalls(sampleBalls, key);
      expect(out).toHaveLength(len);
      expect(out.map((b) => b.seq)).toEqual(seqs);
    });

    test('countBallFilters matches filterBalls results strictly', () => {
      const counts = countBallFilters(sampleBalls);
      expect(counts).toEqual({
        all: filterBalls(sampleBalls, 'all').length,
        wickets: filterBalls(sampleBalls, 'wickets').length,
        boundaries: filterBalls(sampleBalls, 'boundaries').length,
        extras: filterBalls(sampleBalls, 'extras').length,
      });
    });

    test('groupBallsByOver returns newest over first with exact totals', () => {
      const groups = groupBallsByOver(sampleBalls.filter((b) => b.kind !== 'snapshot'));
      expect(groups).toHaveLength(2);
      expect(groups[0].over).toBe(2);
      expect(groups[0].runs).toBe(10);
      expect(groups[0].wickets).toBe(1);
      expect(groups[1].over).toBe(1);
      expect(groups[1].runs).toBe(6);
    });

    test.each([
      ['mergeBalls ignores duplicate seq', [{ seq: 2, runs: 1 }], { seq: 2, runs: 4 }, 1],
      ['mergeBalls prepends newer seq', [{ seq: 1, runs: 1 }], { seq: 2, runs: 4 }, 2],
      ['mergeBalls inserts older seq in order', [{ seq: 3, runs: 1 }], { seq: 2, runs: 4 }, 2],
    ])('%s', (_label, prev, next, expectedLen) => {
      const out = mergeBalls(prev, next);
      expect(out).toHaveLength(expectedLen);
      for (let i = 1; i < out.length; i += 1) {
        expect(out[i - 1].seq).toBeGreaterThan(out[i].seq);
      }
    });

    test.each([
      ['mergeChatMessage ignores duplicate id', [{ id: 'a', text: 'hi' }], { id: 'a', text: 'hi' }, 1],
      ['mergeChatMessage appends new id', [{ id: 'a', text: 'hi' }], { id: 'b', text: 'yo' }, 2],
    ])('%s', (_label, prev, next, expectedLen) => {
      expect(mergeChatMessage(prev, next)).toHaveLength(expectedLen);
    });

    test.each([
      ['sound off -> null', { wicket: { kind: 'bowled' } }, { enabled: false, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 5000 }, null],
      ['real match -> null', { batRuns: 6 }, { enabled: true, isDemoActive: false, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 5000 }, null],
      ['replay ball -> null', { batRuns: 4 }, { enabled: true, isDemoActive: true, isFreshLive: false, lastPlayedAtMs: 0, nowMs: 5000 }, null],
      ['cooldown active -> null', { batRuns: 6 }, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 4000, nowMs: 5000 }, null],
      ['dot -> null', { batRuns: 0, extraRuns: 0, wicket: null }, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 5000 }, null],
      ['wide running extras -> null', { batRuns: 0, extraType: 'wide', extraRuns: 4, wicket: null }, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 5000 }, null],
      ['four -> four', { batRuns: 4, wicket: null }, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 5000 }, 'four'],
      ['six -> six', { batRuns: 6, wicket: null }, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 5000 }, 'six'],
      ['noball six -> six', { batRuns: 6, extraType: 'noball', wicket: null }, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 5000 }, 'six'],
      ['wicket beats six -> wicket', { batRuns: 6, wicket: { kind: 'caught' } }, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 5000 }, 'wicket'],
      ['first ball -> ok', { batRuns: 4, wicket: null }, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 2000 }, 'four'],
      ['null ball -> null', null, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 0, nowMs: 5000 }, null],
      ['exact cooldown boundary -> plays', { batRuns: 4, wicket: null }, { enabled: true, isDemoActive: true, isFreshLive: true, lastPlayedAtMs: 1000, nowMs: 2500 }, 'four'],
    ])('sound event: %s', (_label, ball, opts, expected) => {
      expect(getSoundEventForBall(ball, opts)).toBe(expected);
    });
  });

  describe('Accessibility, keyboard, responsive & theme contracts (38 cases)', () => {
    const checks = [
      // Theme & motion
      ['theme defines reduced-motion guard', 'theme.css', /@media\s*\(prefers-reduced-motion:\s*reduce\)/],
      ['theme defines kb-no-scrollbar', 'theme.css', /\.kb-no-scrollbar/],
      ['theme hides webkit scrollbar on kb-no-scrollbar', 'theme.css', /\.kb-no-scrollbar::-webkit-scrollbar/],
      ['theme defines kb-dark-scroll thin dark style', 'theme.css', /\.kb-dark-scroll/],
      ['theme prevents horizontal page overflow', 'theme.css', /overflow-x:\s*clip/],
      ['theme defines visible focus outline', 'theme.css', /kb-focusable:focus-visible/],
      // Match page (360px & 1190px)
      ['Match uses sticky solid top header', 'pages/Match.jsx', /sticky top-0 z-40/],
      ['Match shows Simulated demo in header', 'pages/Match.jsx', /Simulated demo/],
      ['Match has desktop 1024px+ split layout', 'pages/Match.jsx', /hidden lg:grid/],
      ['Match has mobile 5 bottom tabs', 'pages/Match.jsx', /lg:hidden/],
      ['Match handles ArrowLeft/ArrowRight keyboard tabs', 'pages/Match.jsx', /ArrowRight/],
      ['Match exposes aria-livepolite announcer', 'pages/Match.jsx', /aria-live="polite"/],
      ['Match defines role="tablist" for tabs', 'pages/Match.jsx', /role="tablist"/],
      ['Match defines role="tabpanel"', 'pages/Match.jsx', /role="tabpanel"/],
      // Scoreboard
      ['Scoreboard shows Simulated demo pill', 'components/Scoreboard.jsx', /Simulated demo/],
      ['Scoreboard has loading skeleton', 'components/Scoreboard.jsx', /ScoreboardSkeleton/],
      ['Scoreboard labels batting team with BAT', 'components/Scoreboard.jsx', /BAT/],
      ['Scoreboard highlights striker with Strike pill', 'components/Scoreboard.jsx', /On strike/],
      ['Scoreboard keeps tabular-nums alignment', 'components/Scoreboard.jsx', /tabular-nums/],
      ['Scoreboard hides scrollbar on over circles', 'components/Scoreboard.jsx', /kb-no-scrollbar/],
      // OtherMatchesRow
      ['OtherMatchesRow hides scrollbar', 'components/OtherMatchesRow.jsx', /kb-no-scrollbar/],
      ['OtherMatchesRow uses snap scrolling', 'components/OtherMatchesRow.jsx', /snap-x snap-mandatory/],
      ['OtherMatchesRow is keyboard focusable region', 'components/OtherMatchesRow.jsx', /aria-label="Real matches"/],
      ['OtherMatchesRow has Scroll matches left 44px button', 'components/OtherMatchesRow.jsx', /aria-label="Scroll matches left"/],
      ['OtherMatchesRow has Scroll matches right 44px button', 'components/OtherMatchesRow.jsx', /aria-label="Scroll matches right"/],
      ['OtherMatchesRow uses 44px button size (w-11 h-11)', 'components/OtherMatchesRow.jsx', /w-11 h-11/],
      ['OtherMatchesRow adds pb-3 bottom padding', 'components/OtherMatchesRow.jsx', /pb-3/],
      ['OtherMatchesRow adds right-edge fade overlay', 'components/OtherMatchesRow.jsx', /linear-gradient\(to left/],
      // Chat, Ask, Scorecard, Leaderboard, Telemetry
      ['Chat avoids scrollIntoView page hijacking', 'components/Chat.jsx', /^(?!.*\.scrollIntoView\()/s],
      ['Chat uses kb-dark-scroll', 'components/Chat.jsx', /kb-dark-scroll/],
      ['Chat has loading/empty/error states', 'components/Chat.jsx', /No messages yet/],
      ['Ask uses kb-dark-scroll', 'components/Ask.jsx', /kb-dark-scroll/],
      ['FullScorecard uses kb-dark-scroll', 'components/FullScorecard.jsx', /kb-dark-scroll/],
      ['Leaderboard uses kb-dark-scroll', 'components/Leaderboard.jsx', /kb-dark-scroll/],
      ['TelemetryDrawer uses kb-dark-scroll', 'components/TelemetryDrawer.jsx', /kb-dark-scroll/],
      // BallFeed & voice safety
      ['BallFeed uses filter chips with aria-pressed', 'components/BallFeed.jsx', /aria-pressed/],
      ['voiceCommentary has zero speechSynthesis fallback', 'utils/voiceCommentary.js', /^(?!.*speechSynthesis)/s],
      ['voiceCommentary has zero translate_tts URL', 'utils/voiceCommentary.js', /^(?!.*translate_tts)/s],
    ];

    test.each(checks)('%s', (_label, file, pattern) => {
      const content = readClient(file);
      expect(pattern.test(content)).toBe(true);
    });
  });
});
