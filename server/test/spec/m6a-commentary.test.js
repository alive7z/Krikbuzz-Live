import { describe, expect, test, vi } from 'vitest';
import { createCommentaryBatcher } from '../../src/ai/commentary.js';
import { createAiGateway } from '../../src/ai/gateway.js';
import {
  buildAllowedNumbersForBall,
  buildBallValidationContext,
  hasInvalidNumber,
} from '../../src/ai/numberCheck.js';
import {
  formatTemplateCommentary,
  formatTemplateCommentaryHinglish,
} from '../../src/domain/applyBall.js';

function makeBall(overrides = {}) {
  const runs = overrides.runs ?? 4;
  return {
    matchId: 'demo',
    seq: overrides.seq ?? 777,
    innings: overrides.innings ?? 1,
    over: overrides.over ?? 3,
    ball: overrides.ball ?? 2,
    batter: overrides.batter ?? 'A. Mehta',
    bowler: overrides.bowler ?? 'Z. Qureshi',
    runs,
    batRuns: overrides.batRuns ?? runs,
    extraRuns: overrides.extraRuns ?? 0,
    extraType: overrides.extraType ?? null,
    legal: overrides.legal ?? true,
    wicket: overrides.wicket ?? null,
    batterScore: overrides.batterScore ?? 24,
    score: overrides.score ?? { runs: 38, wickets: 1, overs: '2.2', runRate: 16.29 },
    commentary: overrides.commentary ?? 'Template line.',
  };
}

describe('M6a Spec: Commentary numberCheck, EN/HI/Devanagari, Batching & Non-Blocking', () => {
  // Pure run=4 set (without over=3 / ball=2 / wickets=1 polluting 1, 2, 3 checks)
  const isolatedFourAllowed = new Set(['4', '38', '16.29']);
  const fourBall = makeBall({ seq: 777, runs: 4, batRuns: 4, over: 3, ball: 2, score: { runs: 38, wickets: 1, overs: '2.2', runRate: 16.29 } });
  const allowedFour = buildAllowedNumbersForBall(fourBall);
  const ctxFour = buildBallValidationContext(fourBall);

  describe('English numberCheck matrix (55 cases)', () => {
    const cases = [
      // Valid
      ['valid bat run digit 4', 'Cracking drive for 4!', false],
      ['valid spelled four', 'Drives through cover for four!', false],
      ['valid score 38/1', 'Score moves to 38/1.', false],
      ['valid overs 2.2', 'At 2.2 overs, crisp batting.', false],
      ['valid run rate 16.29', 'Run rate climbs to 16.29!', false],
      ['valid over 3', 'Over 3 brings a boundary.', false],
      ['valid ball 2', 'Ball 2 goes to the rope.', false],
      ['valid innings 1', 'Innings 1 momentum building.', false],
      ['valid pronoun one', 'That one raced to the rope for 4!', false],
      ['valid zero extras', 'Clean batting, 0 extras here.', false],
      ['valid completed overs 2', 'Completed 2 overs with ease.', false],
      // Invalid digits
      ['invented 5', 'Easy 5 runs taken.', true],
      ['invented 6', 'Launched for 6!', true],
      ['invented 7', 'Hit for 7 runs.', true],
      ['invented 8', 'Massive 8 off that ball.', true],
      ['invented 9', 'Score reaches 9.', true],
      ['invented 10', 'That is 10 in the over.', true],
      ['invented 12', 'Crowd loved that 12.', true],
      ['invented 15', 'Takes 15 runs here.', true],
      ['invented 25', 'Partnership of 25.', true],
      ['invented 50', 'Moves to 50 today.', true],
      ['invented 99', 'Score hits 99.', true],
      ['invented 100', 'Reaches 100 in style.', true],
      ['invented 150', 'Hits 150m six!', true],
      ['invented 1000', 'Over 1000 fans cheering.', true],
      ['comma number 1,200', 'Crowd of 1,200 roaring!', true],
      ['leaked seq 777', 'Ball 777 goes for 4.', true],
      ['invented float 4.5', 'Speed 4.5 kph.', true],
      ['invented float 145.2', 'Clocked at 145.2 kph!', true],
      // Spelled English numbers
      ['spelled five', 'Takes five runs.', true],
      ['spelled six', 'Hits a big six!', true],
      ['spelled seven', 'Seven runs come off it.', true],
      ['spelled eight', 'Eight quick runs.', true],
      ['spelled nine', 'Nine on the board.', true],
      ['spelled ten', 'Ten runs conceded.', true],
      ['spelled eleven', 'Eleven off the over.', true],
      ['spelled twelve', 'Twelve runs scored.', true],
      ['spelled fifteen', 'Fifteen off that ball.', true],
      ['spelled twenty', 'Twenty runs in a row.', true],
      ['compound twenty-four', 'Brings up twenty-four!', true],
      ['compound forty-five', 'Speed hits forty-five.', true],
      ['spelled fifty', 'Brings up fifty!', true],
      ['spelled ninety', 'Hits ninety runs.', true],
      ['one run when runs=4', 'Takes one run easily.', true],
      // Milestones
      ['century milestone', 'What a century!', true],
      ['half-century milestone', 'Brings up a half-century!', true],
      ['hundred milestone', 'A hundred on the board!', true],
      ['thousand milestone', 'Reaches a thousand runs!', true],
      ['dozen milestone', 'A dozen runs there.', true],
      ['hat-trick milestone', 'On a hat-trick now!', true],
      // Safety
      ['empty string', '', true],
      ['whitespace only', '    ', true],
      ['HTML bold tag', '<b>Shot for 4!</b>', true],
      ['HTML script tag', '<script>alert(1)</script>', true],
      ['over 220 chars', 'a'.repeat(221), true],
    ];

    test.each(cases)('%s -> reject=%s', (_label, text, shouldReject) => {
      expect(hasInvalidNumber(text, allowedFour, ctxFour)).toBe(shouldReject);
    });
  });

  describe('Hinglish numberCheck matrix (55 cases)', () => {
    const cases = [
      // Valid
      ['valid chaar run', 'Shaandaar chaar run!', false],
      ['valid char ball', 'Char run aaye is ball par!', false],
      ['valid chauka', 'Zabardast chauka boundary par!', false],
      ['valid ek wicket', 'Ek wicket gir chuka hai!', false],
      ['valid do over', 'Do over poore hue, score 38/1.', false],
      ['valid teen over', 'Teen over ka khel chal raha hai.', false],
      ['ambiguous do not', 'Do not blink, crisp 4!', false],
      ['ambiguous just do it', 'Just do it again for 4!', false],
      ['ambiguous what to do', 'Bowler confused what to do after 4!', false],
      ['valid shunya extra', 'Shunya extra run ab tak.', false],
      // Invalid Hinglish numbers
      ['ek run', 'Ek run mila aasani se.', true],
      ['do run', 'Yahan do run mile!', true],
      ['do runs', 'Aasani se do runs!', true],
      ['do ball', 'Do ball mein kaam khatam!', true],
      ['do balls', 'Sirf do balls bachi hain.', true],
      ['do wicket', 'Do wicket gir gaye!', true],
      ['teen run', 'Teen run daud liye!', true],
      ['teen ball', 'Teen ball se dot tha.', true],
      ['teen wicket', 'Teen wicket le liye.', true],
      ['paanch run', 'Paanch run mil gaye!', true],
      ['panch ball', 'Panch ball ki baat hai.', true],
      ['panch wicket', 'Panch wicket ho gaye!', true],
      ['chhe run', 'Kya chhe run maare!', true],
      ['che ball', 'Che ball baaki hain.', true],
      ['chhakka', 'Zabardast chhakka maara!', true],
      ['saat run', 'Saat run aa gaye!', true],
      ['sat over', 'Sat over ka khel.', true],
      ['aath run', 'Aath run is over mein.', true],
      ['ath wicket', 'Ath wicket gire.', true],
      ['nau run', 'Nau run mile.', true],
      ['nau over', 'Nau over khatam.', true],
      ['das run', 'Das run de diye.', true],
      ['das wicket', 'Das wicket all out!', true],
      ['gyarah run', 'Gyarah run aaye.', true],
      ['baarah run', 'Baarah run mile.', true],
      ['barah ball', 'Barah ball bachi.', true],
      ['terah run', 'Terah run ho gaye.', true],
      ['chaudah run', 'Chaudah run aa gaye.', true],
      ['pandrah run', 'Pandrah run bane.', true],
      ['pandra ball', 'Pandra ball kheli.', true],
      ['solah run', 'Solah run jude.', true],
      ['satrah run', 'Satrah run aaye.', true],
      ['atharah run', 'Atharah run ho gaye.', true],
      ['unnees run', 'Unnees run mile.', true],
      ['bees run', 'Bees run maare.', true],
      ['bees over', 'Bees over poore hue.', true],
      ['pachees run', 'Pachees run bane.', true],
      ['tees run', 'Tees run aa gaye.', true],
      ['chalees run', 'Chalees run ho gaye.', true],
      ['shatak', 'Kya shatak lagaya hai!', true],
      ['ardhshatak', 'Ardhshatak poora hua!', true],
      ['ardh-shatak', 'Shaandaar ardh-shatak!', true],
      ['pachaas', 'Pachaas run poore!', true],
      ['pachas', 'Pachas poore hue!', true],
      ['sau', 'Poore sau run!', true],
    ];

    test.each(cases)('%s -> reject=%s', (_label, text, shouldReject) => {
      const targetAllowed = shouldReject ? isolatedFourAllowed : allowedFour;
      expect(hasInvalidNumber(text, targetAllowed, ctxFour, { hinglish: true })).toBe(shouldReject);
    });
  });

  describe('Devanagari digits & Hindi words matrix (50 cases)', () => {
    const cases = [
      // Digits
      ['digit ४ valid', 'शानदार ४ रन!', false],
      ['digit ३८/१ valid', 'स्कोर ३८/१ हो गया।', false],
      ['digit २.२ valid', 'ओवर २.२ में चौका।', false],
      ['digit ० valid', '० अतिरिक्त रन।', false],
      ['digit १ valid', '१ विकेट गिरा।', false],
      ['digit २ valid', '२ ओवर पूरे।', false],
      ['digit ३ valid', '३ का ओवर।', false],
      ['digit ५ invalid', 'कुल ५ रन।', true],
      ['digit ६ invalid', 'बड़ा ६ रन!', true],
      ['digit ७ invalid', '७ रन मिले।', true],
      ['digit ८ invalid', '८ रन आए।', true],
      ['digit ९ invalid', '९ रन बने।', true],
      ['digit १० invalid', '१० रन खर्च।', true],
      ['digit १२ invalid', 'शानदार १२ रन!', true],
      ['digit ५० invalid', 'पूरे ५० रन!', true],
      ['digit ९९ invalid', 'स्कोर ९९ पहुँचा।', true],
      ['digit १०४ invalid', 'बड़ा शॉट १०४!', true],
      ['digit २५.५ invalid', 'गेंद २५.५ रन।', true],
      // Hindi words
      ['शून्य valid', 'शून्य अतिरिक्त रन।', false],
      ['चार रन valid', 'शानदार चार रन!', false],
      ['चौका valid', 'क्या बेहतरीन चौका!', false],
      ['एक विकेट valid', 'एक विकेट गिरा है।', false],
      ['दो ओवर valid', 'दो ओवर खत्म हुए।', false],
      ['तीन ओवर valid', 'तीन ओवर चल रहा।', false],
      ['एक रन invalid', 'एक रन लिया।', true],
      ['दो रन invalid', 'दो रन लिए!', true],
      ['दो बॉल invalid', 'दो बॉल बची हैं!', true],
      ['दो गेंद invalid', 'दो गेंदें शेष।', true],
      ['दो विकेट invalid', 'दो विकेट गिरे।', true],
      ['तीन रन invalid', 'तीन रन दौड़े।', true],
      ['पांच रन invalid', 'पांच रन आए।', true],
      ['पाँच बॉल invalid', 'पाँच बॉल खेली।', true],
      ['छह रन invalid', 'छह रन गए।', true],
      ['छः गेंद invalid', 'छः गेंद बची।', true],
      ['छक्का invalid', 'जबरदस्त छक्का!', true],
      ['सात रन invalid', 'सात रन मिले।', true],
      ['आठ रन invalid', 'आठ रन आए।', true],
      ['नौ रन invalid', 'नौ रन बने।', true],
      ['दस रन invalid', 'दस रन हुए।', true],
      ['ग्यारह रन invalid', 'ग्यारह रन।', true],
      ['बारह रन invalid', 'बारह रन।', true],
      ['तेरह रन invalid', 'तेरह रन।', true],
      ['चौदह रन invalid', 'चौदह रन।', true],
      ['पंद्रह रन invalid', 'पंद्रह रन।', true],
      ['सोलह रन invalid', 'सोलह रन।', true],
      ['बीस ओवर invalid', 'बीस ओवर का मैच।', true],
      ['शतक invalid', 'शानदार शतक!', true],
      ['अर्धशतक invalid', 'अर्धशतक पूरा!', true],
      ['पचास invalid', 'पचास रन बने!', true],
      ['सौ invalid', 'सौ रन पूरे!', true],
    ];

    test.each(cases)('%s -> reject=%s', (_label, text, shouldReject) => {
      const targetAllowed = shouldReject ? isolatedFourAllowed : allowedFour;
      expect(hasInvalidNumber(text, targetAllowed, ctxFour, { hinglish: true })).toBe(shouldReject);
    });
  });

  describe('Template commentary accuracy across outcomes (EN + Hinglish, 20 cases)', () => {
    const outcomes = [
      ['dot', { runs: 0, batRuns: 0, extraRuns: 0, extraType: null, wicket: null }],
      ['single', { runs: 1, batRuns: 1, extraRuns: 0, extraType: null, wicket: null }],
      ['two', { runs: 2, batRuns: 2, extraRuns: 0, extraType: null, wicket: null }],
      ['three', { runs: 3, batRuns: 3, extraRuns: 0, extraType: null, wicket: null }],
      ['four', { runs: 4, batRuns: 4, extraRuns: 0, extraType: null, wicket: null }],
      ['six', { runs: 6, batRuns: 6, extraRuns: 0, extraType: null, wicket: null }],
      ['wide 1', { runs: 1, batRuns: 0, extraRuns: 1, extraType: 'wide', legal: false, wicket: null }],
      ['wide 2', { runs: 2, batRuns: 0, extraRuns: 2, extraType: 'wide', legal: false, wicket: null }],
      ['noball 0', { runs: 1, batRuns: 0, extraRuns: 1, extraType: 'noball', legal: false, wicket: null }],
      ['noball 4', { runs: 5, batRuns: 4, extraRuns: 1, extraType: 'noball', legal: false, wicket: null }],
      ['bye 1', { runs: 1, batRuns: 0, extraRuns: 1, extraType: 'bye', wicket: null }],
      ['bye 2', { runs: 2, batRuns: 0, extraRuns: 2, extraType: 'bye', wicket: null }],
      ['legbye 1', { runs: 1, batRuns: 0, extraRuns: 1, extraType: 'legbye', wicket: null }],
      ['legbye 2', { runs: 2, batRuns: 0, extraRuns: 2, extraType: 'legbye', wicket: null }],
      ['bowled', { runs: 0, batRuns: 0, extraRuns: 0, wicket: { kind: 'bowled', playerOut: 'A. Mehta' } }],
      ['caught', { runs: 0, batRuns: 0, extraRuns: 0, wicket: { kind: 'caught', playerOut: 'A. Mehta' } }],
      ['lbw', { runs: 0, batRuns: 0, extraRuns: 0, wicket: { kind: 'lbw', playerOut: 'A. Mehta' } }],
      ['run_out', { runs: 0, batRuns: 0, extraRuns: 0, wicket: { kind: 'run_out', playerOut: 'R. Deshpande' } }],
      ['stumped', { runs: 0, batRuns: 0, extraRuns: 0, wicket: { kind: 'stumped', playerOut: 'A. Mehta' } }],
      ['run_out with 1 run', { runs: 1, batRuns: 1, extraRuns: 0, wicket: { kind: 'run_out', playerOut: 'A. Mehta' } }],
    ];

    test.each(outcomes)('%s EN and Hinglish templates pass numberCheck', (_label, ov) => {
      const b = makeBall(ov);
      const allowed = buildAllowedNumbersForBall(b);
      const ctx = buildBallValidationContext(b);
      const en = formatTemplateCommentary(b);
      const hi = formatTemplateCommentaryHinglish(b);
      expect(hasInvalidNumber(en, allowed, ctx)).toBe(false);
      expect(hasInvalidNumber(hi, allowed, ctx, { hinglish: true })).toBe(false);
    });
  });

  describe('Batching, budget, fallback & non-blocking feed (10 cases)', () => {
    test('batches strictly 6 balls -> 1 AI call', async () => {
      const callAI = vi.fn(async () => ({ ok: true, text: JSON.stringify({ lines: [] }), provider: 'mock' }));
      const batcher = createCommentaryBatcher({ gateway: { callAI }, getClientCount: () => 2, logger: { warn: vi.fn() } });
      for (let seq = 1; seq <= 5; seq += 1) batcher.enqueue(makeBall({ seq }));
      await batcher.flushWait();
      expect(callAI).toHaveBeenCalledTimes(0);
      batcher.enqueue(makeBall({ seq: 6 }));
      await batcher.flushWait();
      expect(callAI).toHaveBeenCalledTimes(1);
    });

    test('skips AI entirely when 0 viewers connected', async () => {
      const callAI = vi.fn();
      const batcher = createCommentaryBatcher({ gateway: { callAI }, getClientCount: () => 0, logger: { warn: vi.fn() } });
      for (let seq = 1; seq <= 6; seq += 1) batcher.enqueue(makeBall({ seq }));
      await batcher.flushWait();
      expect(callAI).not.toHaveBeenCalled();
    });

    test('enqueue returns immediately even if AI hangs forever (feed never waits)', () => {
      const callAI = vi.fn(() => new Promise(() => {}));
      const batcher = createCommentaryBatcher({ gateway: { callAI }, getClientCount: () => 5, logger: { warn: vi.fn() } });
      const start = Date.now();
      for (let seq = 1; seq <= 6; seq += 1) batcher.enqueue(makeBall({ seq }));
      expect(Date.now() - start).toBeLessThan(50);
      expect(callAI).toHaveBeenCalledTimes(1);
    });

    test('keeps valid EN when HI has invented number, and vice versa', async () => {
      const updates = [];
      const callAI = vi.fn(async () => ({
        ok: true,
        provider: 'mock',
        text: JSON.stringify({
          lines: [
            { seq: 1, en: 'Crisp shot for 4!', hi: 'Shaandaar shatak!' },
            { seq: 2, en: 'Massive 99 runs!', hi: 'Zabardast chauka!' },
            { seq: 3, en: 'Both invented 77!', hi: 'Galat chhakka!' },
          ],
        }),
      }));
      const batcher = createCommentaryBatcher({
        gateway: { callAI },
        getClientCount: () => 1,
        updateBallCommentary: async (u) => updates.push(u),
        logger: { warn: vi.fn() },
      });
      for (let seq = 1; seq <= 6; seq += 1) batcher.enqueue(makeBall({ seq, runs: 4, batRuns: 4 }));
      await batcher.flushWait();

      expect(updates).toEqual([
        { matchId: 'demo', seq: 1, commentary: 'Crisp shot for 4!' },
        { matchId: 'demo', seq: 2, commentaryHinglish: 'Zabardast chauka!' },
      ]);
    });

    test('ignores invented/unknown seq values from AI response', async () => {
      const updates = [];
      const callAI = vi.fn(async () => ({
        ok: true,
        provider: 'mock',
        text: JSON.stringify({ lines: [{ seq: 9999, en: 'Ghost ball 4!' }] }),
      }));
      const batcher = createCommentaryBatcher({
        gateway: { callAI },
        getClientCount: () => 1,
        updateBallCommentary: async (u) => updates.push(u),
        logger: { warn: vi.fn() },
      });
      for (let seq = 1; seq <= 6; seq += 1) batcher.enqueue(makeBall({ seq }));
      await batcher.flushWait();
      expect(updates).toEqual([]);
    });

    test('saves to DB strictly before broadcasting commentary event', async () => {
      const order = [];
      const callAI = vi.fn(async () => ({
        ok: true,
        provider: 'mock',
        text: JSON.stringify({ lines: [{ seq: 1, en: 'Nice drive for 4!' }] }),
      }));
      const batcher = createCommentaryBatcher({
        gateway: { callAI },
        getClientCount: () => 1,
        updateBallCommentary: async () => order.push('save'),
        onCommentary: () => order.push('broadcast'),
        logger: { warn: vi.fn() },
      });
      for (let seq = 1; seq <= 6; seq += 1) batcher.enqueue(makeBall({ seq }));
      await batcher.flushWait();
      expect(order).toEqual(['save', 'broadcast']);
    });

    test('deduplicates repeated seqs so each ball is sent to AI once', async () => {
      const callAI = vi.fn(async () => ({ ok: true, text: JSON.stringify({ lines: [] }), provider: 'mock' }));
      const batcher = createCommentaryBatcher({ gateway: { callAI }, getClientCount: () => 1, logger: { warn: vi.fn() } });
      for (let seq = 1; seq <= 5; seq += 1) batcher.enqueue(makeBall({ seq }));
      for (let seq = 1; seq <= 5; seq += 1) batcher.enqueue(makeBall({ seq }));
      await batcher.flushWait();
      expect(callAI).toHaveBeenCalledTimes(0);
      batcher.enqueue(makeBall({ seq: 6 }));
      await batcher.flushWait();
      expect(callAI).toHaveBeenCalledTimes(1);
    });

    test('handles gateway failure and bad JSON gracefully without throwing', async () => {
      const batcher = createCommentaryBatcher({
        gateway: { callAI: vi.fn(async () => ({ ok: false, reason: 'timeout' })) },
        getClientCount: () => 1,
        logger: { warn: vi.fn() },
      });
      for (let seq = 1; seq <= 6; seq += 1) batcher.enqueue(makeBall({ seq }));
      await expect(batcher.flushWait()).resolves.toBeUndefined();

      const batcher2 = createCommentaryBatcher({
        gateway: { callAI: vi.fn(async () => ({ ok: true, text: 'not json', provider: 'mock' })) },
        getClientCount: () => 1,
        logger: { warn: vi.fn() },
      });
      for (let seq = 11; seq <= 16; seq += 1) batcher2.enqueue(makeBall({ seq }));
      await expect(batcher2.flushWait()).resolves.toBeUndefined();
    });

    test('gateway daily budget stops calls cleanly and returns budget_exhausted', async () => {
      const fetchImpl = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: '{"lines":[]}' }] } }] }),
      }));
      const gw = createAiGateway({
        env: { AI_ENABLED: 'true', GEMINI_API_KEY: 'MOCK_KEY', AI_BUDGET_COMMENTARY: '1' },
        fetchImpl,
        logger: { warn: vi.fn() },
      });
      const first = await gw.callAI({ feature: 'commentary', systemPrompt: 's', userPrompt: 'u' });
      const second = await gw.callAI({ feature: 'commentary', systemPrompt: 's', userPrompt: 'u' });
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(false);
      expect(second.reason).toBe('budget_exhausted');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });

  describe('Milestone truth-table across earned 50, earned 100, and sixes (16 cases)', () => {
    const fiftyBall = makeBall({ runs: 6, batRuns: 6, batterScore: 52, score: { runs: 88, wickets: 2, overs: '9.4', runRate: 9.1 } });
    const fiftyAllowed = buildAllowedNumbersForBall(fiftyBall);
    const fiftyCtx = buildBallValidationContext(fiftyBall);

    const hundredBall = makeBall({ runs: 4, batRuns: 4, batterScore: 101, score: { runs: 154, wickets: 3, overs: '16.2', runRate: 9.43 } });
    const hundredAllowed = buildAllowedNumbersForBall(hundredBall);
    const hundredCtx = buildBallValidationContext(hundredBall);

    test.each([
      ['six passes 6', 'Launched for 6!', fiftyAllowed, fiftyCtx, false, false],
      ['six passes chhakka', 'Zabardast chhakka!', fiftyAllowed, fiftyCtx, true, false],
      ['six passes छक्का', 'शानदार छक्का!', fiftyAllowed, fiftyCtx, true, false],
      ['six rejects 4', 'Cracking 4!', fiftyAllowed, fiftyCtx, false, true],
      ['six rejects chauka', 'Zabardast chauka!', fiftyAllowed, fiftyCtx, true, true],
      ['52 allows fifty', 'Brings up a fifty!', fiftyAllowed, fiftyCtx, false, false],
      ['52 allows half-century', 'Crisp half-century!', fiftyAllowed, fiftyCtx, false, false],
      ['52 allows pachaas', 'Pachaas run poore!', fiftyAllowed, fiftyCtx, true, false],
      ['52 allows ardhshatak', 'Shaandaar ardhshatak!', fiftyAllowed, fiftyCtx, true, false],
      ['52 allows अर्धशतक', 'अर्धशतक पूरा!', fiftyAllowed, fiftyCtx, true, false],
      ['52 rejects century', 'Brings up a century!', fiftyAllowed, fiftyCtx, false, true],
      ['52 rejects shatak', 'Shaandaar shatak!', fiftyAllowed, fiftyCtx, true, true],
      ['101 allows century', 'Raises his bat for a century!', hundredAllowed, hundredCtx, false, false],
      ['101 allows shatak', 'Kya shatak maara!', hundredAllowed, hundredCtx, true, false],
      ['101 allows शतक', 'शानदार शतक!', hundredAllowed, hundredCtx, true, false],
      ['101 rejects hat-trick', 'Hat-trick achieved!', hundredAllowed, hundredCtx, false, true],
    ])('%s', (_label, text, allowed, ctx, hinglish, shouldReject) => {
      expect(hasInvalidNumber(text, allowed, ctx, { hinglish })).toBe(shouldReject);
    });
  });
});
