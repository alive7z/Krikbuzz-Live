import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  ABUSE_TERMS_EN,
  ABUSE_TERMS_HI,
  ABUSE_TERMS_HINGLISH,
  checkLocalAbuse,
} from '../../src/ai/localFilter.js';
import { Match } from '../../src/models/Match.js';
import { Message } from '../../src/models/Message.js';
import { User } from '../../src/models/User.js';
import { createSlidingWindowStore } from '../../src/middleware/rateLimit.js';
import { DEMO_MATCH_SEED } from '../../src/scripts/seedMatch.js';
import { startInMemoryMongo, stopInMemoryMongo } from '../helpers/mongo.js';

const JWT_SECRET = 'spec-m5-jwt-secret-key-at-least-32-chars!!';

function evadeSpace(term) {
  return [...term].join(' ');
}

function evadeLeet(term) {
  const map = { o: '0', i: '1', e: '3', a: '4', s: '5', t: '7' };
  return [...term].map((ch) => map[ch] ?? ch).join('');
}

function evadeRepeat(term) {
  if (term.length < 3) return `${term[0]}${term[0]}${term[0]}${term.slice(1)}`;
  const idx = term.indexOf(' ');
  const target = idx === -1 ? 1 : 0;
  return `${term.slice(0, target)}${term[target].repeat(3)}${term.slice(target + 1)}`;
}

function evadeZeroWidth(term) {
  return [...term].join('\u200B');
}

function evadeDot(term) {
  return [...term].join('.');
}

const CLEAN_CRICKET_PHRASES = [
  'What a shot by the opener!',
  'Massive six over long-on!',
  'Clean bowled through the gate!',
  'Four runs through extra cover.',
  'Classy flick off the pads for two.',
  'Pass the ball to the spinner now.',
  'Classic straight drive down the ground.',
  'Assist from the fielder on the boundary!',
  'Great assessment of the pitch conditions.',
  'What a match this is turning out to be!',
  'Time to kill the game with a quick 20 runs.',
  'Brilliant duck-under against the bouncer.',
  'Sharp fielding by the slip cordon.',
  'Perfect yorker right at the base of off stump.',
  'Textbook pull shot into the stands.',
  'Massive appeal for LBW turned down.',
  'He picked the googly straight from the hand.',
  'Superb sweep behind square leg.',
  'That ball swung late into the pads.',
  'Tight over from the pacer, just 2 runs.',
  'Need 45 off 30 balls, game on!',
  'Required run rate is climbing fast.',
  'Good running between the wickets.',
  'Direct hit from cover, close call!',
  'Third umpire checking the side-on angle.',
  'Not out! Bat was grounded inside the crease.',
  'Soft hands guided it to third man.',
  'Dancing down the track to the off-spinner.',
  'He missed the slower ball completely.',
  'Brilliant captaincy moving mid-off wider.',
  'Fielders are crowding the bat right now.',
  'Short ball strategy paying off well.',
  'Wide called by the umpire, extra run.',
  'No-ball! Free hit coming up next!',
  'Dot ball builds huge pressure here.',
  'Two consecutive boundaries this over.',
  'Hat-trick ball coming up, crowd is loud!',
  'Half-century partnership on the board.',
  'Big wicket just before the death overs.',
  'Economical spell under heavy dew.',
  'Super over would be insane tonight!',
  'Powerplay ends at 54 for 1.',
  'Death bowling execution is top class.',
  'Smart rotation of strike keeps scoreboard ticking.',
  'Lofted drive clears mid-on safely.',
  'Edges just short of first slip!',
  'Brilliant diving stop saves three runs.',
  'Keeper collects cleanly down the leg side.',
  'Stumping chance missed by a fraction.',
  'Pitch looks flat for batting in second innings.',
  'Score 180 looks very defendable here.',
  'Predicting 6-10 runs in the next over.',
  'Going bold with 11+ this over!',
  'Safe pick 0-5 against this bowler.',
  'Who else loves T20 cricket nights?',
  'Check the worm chart, chase is right on track.',
  'Win probability swung hard after that wicket.',
  'Full scorecard looks super clean.',
  'This match is absolute cinema!',
  'McGregor would approve of that footwork.',
  'ABC of batting: watch the ball closely.',
  'Disc swing motion from the fast bowler.',
  'Skill level of that reverse sweep is unreal.',
  'Mass celebration in the stadium right now.',
  'What a catch at deep mid-wicket!',
  'One bounce into the advertising boards.',
  'Inside edge races past the stumps for four.',
  'Umpire signals four leg byes.',
  'Two byes sneaked through the keeper.',
  'Bowling change brings immediate reward.',
  'Tailender hangs on bravely for a single.',
  'Last pair at the crease, nail-biting finish.',
  'Slog sweep sails way into the second tier.',
  'Kya shaandaar chauka maara hai!',
  'Zabardast chhakka straight down the ground!',
  'Kya bowling hai bhai, ekdum tight!',
  'Ab match bahut interesting ho gaya hai.',
  'Agle over mein 11+ run aa sakte hain.',
  'Out ho gaya yaar, badhiya ball thi!',
  'Spinner ko lao bhai, wicket milega.',
  'Badiya fielding boundary line par!',
  'Do run badi aasani se le liye.',
  'Run rate kaafi achha chal raha hai.',
  'Is pitch par 190 defend ho jayega.',
  'Captain ka decision bilkul sahi tha.',
  'Aaj ka game super close lag raha hai.',
  'Bhai kya timing thi us drive ki!',
  'Keeper ne badiya stumping miss nahi ki.',
  'Last over drama hone wala hai!',
  'शानदार चौका मारा बल्लेबाज ने!',
  'क्या बेहतरीन गेंदबाजी हो रही है आज।',
  'अब मैच बहुत रोमांचक हो गया है।',
  'विकेट गिर गया, जबरदस्त कैच पकड़ा!',
  'छक्का सीधे दर्शकों के बीच गया!',
  'अगले ओवर में बड़े रन बन सकते हैं।',
  'बल्लेबाज ने शानदार दो रन दौड़कर लिए।',
  'अच्छा खेल चल रहा है दोनों टीमों के बीच।',
  'Boundary cushion touched, umpire says four.',
  'Crowd on its feet cheering every ball.',
  'Great sportsmanship checking on the batter.',
  'Calm head under pressure wins matches.',
  'Brilliant finish, well played both teams!',
  'GG everyone, fun match to follow live!',
  'Cannot wait for the next innings to start.',
  'Love watching this live feed update fast.',
];

describe('M5 Spec: Chat Rate Limits, Abuse Corpus & Moderation Order', () => {
  describe('English abuse corpus x evasions (55 cases)', () => {
    const cases = [];
    for (const term of ABUSE_TERMS_EN) {
      cases.push([`${term} (plain)`, term]);
      cases.push([`${term} (spaced)`, evadeSpace(term)]);
      cases.push([`${term} (leet)`, evadeLeet(term)]);
      cases.push([`${term} (repeat)`, evadeRepeat(term)]);
      cases.push([`${term} (zero-width)`, evadeZeroWidth(term)]);
    }
    test.each(cases)('blocks EN %s', (_label, text) => {
      expect(checkLocalAbuse(text).flagged).toBe(true);
    });
  });

  describe('Hindi (Devanagari) abuse corpus x evasions (24 cases)', () => {
    const cases = [];
    for (const term of ABUSE_TERMS_HI) {
      cases.push([`${term} (plain)`, term]);
      cases.push([`${term} (zero-width)`, evadeZeroWidth(term)]);
      cases.push([`${term} (dotted)`, evadeDot(term)]);
    }
    test.each(cases)('blocks HI %s', (_label, text) => {
      expect(checkLocalAbuse(text).flagged).toBe(true);
    });
  });

  describe('Hinglish abuse corpus x evasions (60 cases)', () => {
    const cases = [];
    for (const term of ABUSE_TERMS_HINGLISH) {
      cases.push([`${term} (plain)`, term]);
      cases.push([`${term} (spaced)`, evadeSpace(term)]);
      cases.push([`${term} (leet)`, evadeLeet(term)]);
      cases.push([`${term} (repeat)`, evadeRepeat(term)]);
      cases.push([`${term} (zero-width)`, evadeZeroWidth(term)]);
    }
    test.each(cases)('blocks Hinglish %s', (_label, text) => {
      expect(checkLocalAbuse(text).flagged).toBe(true);
    });
  });

  describe(`Clean cricket phrase allowlist (${CLEAN_CRICKET_PHRASES.length} cases)`, () => {
    test.each(CLEAN_CRICKET_PHRASES)('allows clean phrase: %s', (phrase) => {
      expect(checkLocalAbuse(phrase).flagged).toBe(false);
    });
  });

  describe('Sliding window rate limit (fake clock), AI fallback & status order', () => {
    let mongoServer;
    let fanToken;
    let fan2Token;
    let fanUser;
    let fan2User;

    beforeAll(async () => {
      mongoServer = await startInMemoryMongo();
      await Match.create({ ...DEMO_MATCH_SEED, cycle: 1, lastSeq: 0, state: { innings: 1, status: 'live' } });
      await Match.create({ ...DEMO_MATCH_SEED, _id: 'other', cycle: 1, lastSeq: 0, state: { innings: 1, status: 'live' } });
      const hash = await bcrypt.hash('password123', 4);
      fanUser = await User.create({ email: 'm5fan1@example.com', name: 'M5 Fan 1', passwordHash: hash, role: 'fan' });
      fan2User = await User.create({ email: 'm5fan2@example.com', name: 'M5 Fan 2', passwordHash: hash, role: 'fan' });
      fanToken = jwt.sign({ id: fanUser._id.toString(), role: 'fan' }, JWT_SECRET, { expiresIn: '1h' });
      fan2Token = jwt.sign({ id: fan2User._id.toString(), role: 'fan' }, JWT_SECRET, { expiresIn: '1h' });
    });

    afterAll(async () => {
      await stopInMemoryMongo(mongoServer);
    });

    beforeEach(async () => {
      await Message.deleteMany({});
    });

    test('sliding window allows 5 messages in 10s, blocks 6th with 429 + Retry-After, and expires slots precisely', async () => {
      let nowMs = 100_000;
      const store = createSlidingWindowStore({ sweepIntervalMs: 60_000, now: () => nowMs });
      const callAI = vi.fn(async () => ({ ok: true, text: '{"flagged":false}', provider: 'mock' }));
      const app = createApp({ jwtSecret: JWT_SECRET, chatRateLimitStore: store, aiGateway: { callAI } });

      try {
        for (let i = 1; i <= 5; i += 1) {
          const res = await request(app)
            .post('/api/matches/demo/chat')
            .set('Authorization', `Bearer ${fanToken}`)
            .send({ text: `Msg ${i}` });
          expect(res.status).toBe(201);
          nowMs += 1_000; // t = 100s, 101s, 102s, 103s, 104s
        }

        // t = 105s: still 5 messages in [95s, 105s] -> 429
        const blocked = await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fanToken}`)
          .send({ text: 'Msg 6' });
        expect(blocked.status).toBe(429);
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

        // Separate user is unaffected
        const user2 = await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fan2Token}`)
          .send({ text: 'Fan 2 msg' });
        expect(user2.status).toBe(201);

        // Separate match is unaffected for fan 1
        const otherMatch = await request(app)
          .post('/api/matches/other/chat')
          .set('Authorization', `Bearer ${fanToken}`)
          .send({ text: 'Other room msg' });
        expect(otherMatch.status).toBe(201);

        // t = 110s: first message at t=100s just expired -> allowed!
        nowMs = 110_000;
        const allowedAgain = await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fanToken}`)
          .send({ text: 'Msg 7' });
        expect(allowedAgain.status).toBe(201);
      } finally {
        store.destroy();
      }
    });

    test.each([
      ['AI flags abuse', async () => ({ ok: true, text: '{"flagged":true,"reason":"toxic"}', provider: 'mock' }), 'mean comment here', 422],
      ['AI approves clean', async () => ({ ok: true, text: '{"flagged":false}', provider: 'mock' }), 'great shot!', 201],
      ['AI timeout fallback allows clean', async () => ({ ok: false, reason: 'timeout' }), 'nice over!', 201],
      ['AI throws fallback allows clean', async () => { throw new Error('boom'); }, 'well played!', 201],
      ['AI bad JSON fallback allows clean', async () => ({ ok: true, text: 'not-json', provider: 'mock' }), 'super yorker!', 201],
    ])('AI moderation: %s -> %i', async (_label, impl, text, expectedStatus) => {
      const store = createSlidingWindowStore({ sweepIntervalMs: 60_000 });
      const callAI = vi.fn(impl);
      const app = createApp({ jwtSecret: JWT_SECRET, chatRateLimitStore: store, aiGateway: { callAI } });
      try {
        const res = await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fanToken}`)
          .send({ text });
        expect(res.status).toBe(expectedStatus);
      } finally {
        store.destroy();
      }
    });

    test('enforces strict status order: 401 before 400 before 429 before 422 before 201', async () => {
      let nowMs = 500_000;
      const store = createSlidingWindowStore({ sweepIntervalMs: 60_000, now: () => nowMs });
      const callAI = vi.fn(async () => ({ ok: true, text: '{"flagged":false}', provider: 'mock' }));
      const app = createApp({ jwtSecret: JWT_SECRET, chatRateLimitStore: store, aiGateway: { callAI } });

      try {
        // 401 before 400 even with invalid body
        expect((await request(app).post('/api/matches/demo/chat').send({})).status).toBe(401);
        // 400 before 429/422
        expect((await request(app).post('/api/matches/demo/chat').set('Authorization', `Bearer ${fanToken}`).send({ text: '' })).status).toBe(400);
        // 422 before saving, zero AI calls for local abuse
        expect((await request(app).post('/api/matches/demo/chat').set('Authorization', `Bearer ${fanToken}`).send({ text: 'you bastard' })).status).toBe(422);
        expect(callAI).not.toHaveBeenCalled();

        // Advance past the 10s window, then fill 5 clean messages (201)
        nowMs += 11_000;
        for (let i = 1; i <= 5; i += 1) {
          expect((await request(app).post('/api/matches/demo/chat').set('Authorization', `Bearer ${fanToken}`).send({ text: `ok ${i}` })).status).toBe(201);
        }
        // 429 must fire BEFORE 422 moderation check once rate limit is hit
        const rlBeforeMod = await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fanToken}`)
          .send({ text: 'you bastard' });
        expect(rlBeforeMod.status).toBe(429);
      } finally {
        store.destroy();
      }
    });
  });
});
