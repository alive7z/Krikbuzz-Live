import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { createLoginRateLimiter } from '../src/middleware/rateLimit.js';

const TEST_JWT_SECRET = 'test-jwt-secret-for-auth-tests';
const TEST_MONGODB_URI =
  process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/krikbuzz_live_test';

let app;
let limiter;

describe('Login rate limiter (unit)', () => {
  it('blocks after 10 failures within 15 minutes and resets after window expires', () => {
    let clock = 1_000_000;
    const rl = createLoginRateLimiter({
      windowMs: 15 * 60 * 1000,
      maxAttempts: 10,
      now: () => clock,
    });

    for (let i = 0; i < 9; i++) {
      rl.recordFailure('1.2.3.4', 'fan@example.com');
      assert.equal(rl.isBlocked('1.2.3.4', 'fan@example.com'), false);
    }

    rl.recordFailure('1.2.3.4', 'fan@example.com');
    assert.equal(rl.isBlocked('1.2.3.4', 'fan@example.com'), true);

    // Different email or different IP is independent
    assert.equal(rl.isBlocked('1.2.3.4', 'other@example.com'), false);
    assert.equal(rl.isBlocked('5.6.7.8', 'fan@example.com'), false);

    // Case-insensitive & trimmed email match
    assert.equal(rl.isBlocked('1.2.3.4', '  FAN@EXAMPLE.COM  '), true);

    // After 15 minutes + 1ms, the window clears
    clock += 15 * 60 * 1000 + 1;
    assert.equal(rl.isBlocked('1.2.3.4', 'fan@example.com'), false);
  });
});

describe('Auth API (/api/auth)', () => {
  before(async () => {
    await mongoose.connect(TEST_MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    await User.init();
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await User.deleteMany({});
    limiter = createLoginRateLimiter();
    app = createApp({ jwtSecret: TEST_JWT_SECRET, loginRateLimiter: limiter });
  });

  it('sets Express trust proxy to 1', () => {
    assert.equal(app.get('trust proxy'), 1);
  });

  describe('POST /api/auth/signup', () => {
    it('creates a fan user, hashes password with bcrypt, and returns 201 {token, user}', async () => {
      const res = await request(app).post('/api/auth/signup').send({
        email: '  Fan@Example.COM ',
        password: 'strongpassword',
        name: '  A. Rao  ',
        role: 'admin', // Must be ignored
      });

      assert.equal(res.status, 201);
      assert.equal(typeof res.body.token, 'string');
      assert.deepEqual(Object.keys(res.body.user).sort(), ['email', 'id', 'name', 'role']);
      assert.equal(res.body.user.email, 'fan@example.com');
      assert.equal(res.body.user.name, 'A. Rao');
      assert.equal(res.body.user.role, 'fan');
      assert.equal('passwordHash' in res.body.user, false);

      // Verify JWT claims & 7-day expiry
      const payload = jwt.verify(res.body.token, TEST_JWT_SECRET);
      assert.equal(payload.id, res.body.user.id);
      assert.equal(payload.role, 'fan');
      assert.equal(payload.exp - payload.iat, 7 * 24 * 60 * 60);

      // Verify password is stored hashed in MongoDB
      const dbUser = await User.findById(res.body.user.id);
      assert.notEqual(dbUser.passwordHash, 'strongpassword');
      assert.equal(await bcrypt.compare('strongpassword', dbUser.passwordHash), true);
    });

    it('returns 409 when email is already taken (case-insensitive)', async () => {
      const first = await request(app).post('/api/auth/signup').send({
        email: 'dup@example.com',
        password: 'password123',
        name: 'First',
      });
      assert.equal(first.status, 201);

      const second = await request(app).post('/api/auth/signup').send({
        email: '  DUP@Example.com ',
        password: 'password456',
        name: 'Second',
      });
      assert.equal(second.status, 409);
      assert.equal(typeof second.body.error, 'string');
    });

    it('returns 400 on invalid email, short password, or bad name length', async () => {
      const badEmail = await request(app).post('/api/auth/signup').send({
        email: 'not-an-email',
        password: 'password123',
        name: 'Fan',
      });
      assert.equal(badEmail.status, 400);

      const shortPassword = await request(app).post('/api/auth/signup').send({
        email: 'ok@example.com',
        password: '12345',
        name: 'Fan',
      });
      assert.equal(shortPassword.status, 400);

      const emptyName = await request(app).post('/api/auth/signup').send({
        email: 'ok@example.com',
        password: 'password123',
        name: '   ',
      });
      assert.equal(emptyName.status, 400);

      const longName = await request(app).post('/api/auth/signup').send({
        email: 'ok@example.com',
        password: 'password123',
        name: 'x'.repeat(41),
      });
      assert.equal(longName.status, 400);
    });
  });

  describe('POST /api/auth/login', () => {
    beforeEach(async () => {
      await request(app).post('/api/auth/signup').send({
        email: 'player@example.com',
        password: 'secretpassword',
        name: 'K. Singh',
      });
    });

    it('returns 200 {token, user} without passwordHash on valid login', async () => {
      const res = await request(app).post('/api/auth/login').send({
        email: '  PLAYER@Example.com ',
        password: 'secretpassword',
      });

      assert.equal(res.status, 200);
      assert.equal(typeof res.body.token, 'string');
      assert.deepEqual(Object.keys(res.body.user).sort(), ['email', 'id', 'name', 'role']);
      assert.equal(res.body.user.email, 'player@example.com');
      assert.equal(res.body.user.name, 'K. Singh');
      assert.equal(res.body.user.role, 'fan');
      assert.equal('passwordHash' in res.body.user, false);

      const payload = jwt.verify(res.body.token, TEST_JWT_SECRET);
      assert.equal(payload.id, res.body.user.id);
      assert.equal(payload.role, 'fan');
      assert.equal(payload.exp - payload.iat, 7 * 24 * 60 * 60);
    });

    it('returns 401 with the exact same message for wrong email and wrong password', async () => {
      const wrongEmail = await request(app).post('/api/auth/login').send({
        email: 'nobody@example.com',
        password: 'secretpassword',
      });
      const wrongPassword = await request(app).post('/api/auth/login').send({
        email: 'player@example.com',
        password: 'wrongpassword',
      });

      assert.equal(wrongEmail.status, 401);
      assert.equal(wrongPassword.status, 401);
      assert.equal(wrongEmail.body.error, wrongPassword.body.error);
    });

    it('does not count successful logins toward the failed login limit', async () => {
      for (let i = 0; i < 12; i++) {
        const res = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', '203.0.113.10')
          .send({
            email: 'player@example.com',
            password: 'secretpassword',
          });
        assert.equal(res.status, 200);
      }
    });

    it('rate limits after 10 FAILED logins per 15 min per email and IP (respecting X-Forwarded-For)', async () => {
      for (let i = 0; i < 10; i++) {
        const res = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', '203.0.113.10')
          .send({
            email: 'player@example.com',
            password: 'wrongpassword',
          });
        assert.equal(res.status, 401);
      }

      // 11th attempt from same IP + email is blocked with 429
      const blocked = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({
          email: 'player@example.com',
          password: 'secretpassword',
        });
      assert.equal(blocked.status, 429);

      // Same email from a different IP (behind proxy) still works
      const otherIp = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({
          email: 'player@example.com',
          password: 'secretpassword',
        });
      assert.equal(otherIp.status, 200);

      // Same IP with a different email still works
      const otherEmail = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({
          email: 'different@example.com',
          password: 'wrongpassword',
        });
      assert.equal(otherEmail.status, 401);
    });
  });
});
