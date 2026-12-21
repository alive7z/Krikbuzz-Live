import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { createLoginRateLimiter } from '../src/middleware/rateLimit.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

const TEST_JWT_SECRET = 'test-jwt-secret-for-auth-tests';

let mongoServer;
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
      expect(rl.isBlocked('1.2.3.4', 'fan@example.com')).toBe(false);
    }

    rl.recordFailure('1.2.3.4', 'fan@example.com');
    expect(rl.isBlocked('1.2.3.4', 'fan@example.com')).toBe(true);

    // Different email or different IP is independent
    expect(rl.isBlocked('1.2.3.4', 'other@example.com')).toBe(false);
    expect(rl.isBlocked('5.6.7.8', 'fan@example.com')).toBe(false);

    // Case-insensitive & trimmed email match
    expect(rl.isBlocked('1.2.3.4', '  FAN@EXAMPLE.COM  ')).toBe(true);

    // After 15 minutes + 1ms, the window clears
    clock += 15 * 60 * 1000 + 1;
    expect(rl.isBlocked('1.2.3.4', 'fan@example.com')).toBe(false);
  });
});

describe('Auth API (/api/auth)', () => {
  beforeAll(async () => {
    mongoServer = await startInMemoryMongo();
    await User.init();
  });

  afterAll(async () => {
    await stopInMemoryMongo(mongoServer);
  });

  beforeEach(async () => {
    await User.deleteMany({});
    limiter = createLoginRateLimiter();
    app = createApp({ jwtSecret: TEST_JWT_SECRET, loginRateLimiter: limiter });
  });

  it('sets Express trust proxy to 1', () => {
    expect(app.get('trust proxy')).toBe(1);
  });

  describe('POST /api/auth/signup', () => {
    it('creates a fan user, hashes password with bcrypt, ignores role:"admin", and returns 201 {token, user}', async () => {
      const res = await request(app).post('/api/auth/signup').send({
        email: '  Fan@Example.COM ',
        password: 'strongpassword',
        name: '  A. Rao  ',
        role: 'admin',
      });

      expect(res.status).toBe(201);
      expect(typeof res.body.token).toBe('string');
      expect(Object.keys(res.body.user).sort()).toEqual(['email', 'id', 'name', 'role']);
      expect(res.body.user.email).toBe('fan@example.com');
      expect(res.body.user.name).toBe('A. Rao');
      expect(res.body.user.role).toBe('fan');
      expect('passwordHash' in res.body.user).toBe(false);

      // Verify JWT claims & 7-day expiry
      const payload = jwt.verify(res.body.token, TEST_JWT_SECRET);
      expect(payload.id).toBe(res.body.user.id);
      expect(payload.role).toBe('fan');
      expect(payload.exp - payload.iat).toBe(7 * 24 * 60 * 60);

      // Verify password is stored hashed in MongoDB
      const dbUser = await User.findById(res.body.user.id);
      expect(dbUser.passwordHash).not.toBe('strongpassword');
      expect(await bcrypt.compare('strongpassword', dbUser.passwordHash)).toBe(true);
    });

    it('returns 409 when email is already taken (case-insensitive)', async () => {
      const first = await request(app).post('/api/auth/signup').send({
        email: 'dup@example.com',
        password: 'password123',
        name: 'First',
      });
      expect(first.status).toBe(201);

      const second = await request(app).post('/api/auth/signup').send({
        email: '  DUP@Example.com ',
        password: 'password456',
        name: 'Second',
      });
      expect(second.status).toBe(409);
      expect(typeof second.body.error).toBe('string');
    });

    it('returns 400 on missing fields', async () => {
      const missingAll = await request(app).post('/api/auth/signup').send({});
      expect(missingAll.status).toBe(400);

      const missingEmail = await request(app).post('/api/auth/signup').send({
        password: 'password123',
        name: 'Fan',
      });
      expect(missingEmail.status).toBe(400);

      const missingPassword = await request(app).post('/api/auth/signup').send({
        email: 'ok@example.com',
        name: 'Fan',
      });
      expect(missingPassword.status).toBe(400);

      const missingName = await request(app).post('/api/auth/signup').send({
        email: 'ok@example.com',
        password: 'password123',
      });
      expect(missingName.status).toBe(400);
    });

    it('returns 400 on invalid email, short password, or bad name length', async () => {
      const badEmail = await request(app).post('/api/auth/signup').send({
        email: 'not-an-email',
        password: 'password123',
        name: 'Fan',
      });
      expect(badEmail.status).toBe(400);

      const shortPassword = await request(app).post('/api/auth/signup').send({
        email: 'ok@example.com',
        password: '12345',
        name: 'Fan',
      });
      expect(shortPassword.status).toBe(400);

      const emptyName = await request(app).post('/api/auth/signup').send({
        email: 'ok@example.com',
        password: 'password123',
        name: '   ',
      });
      expect(emptyName.status).toBe(400);

      const longName = await request(app).post('/api/auth/signup').send({
        email: 'ok@example.com',
        password: 'password123',
        name: 'x'.repeat(41),
      });
      expect(longName.status).toBe(400);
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

      expect(res.status).toBe(200);
      expect(typeof res.body.token).toBe('string');
      expect(Object.keys(res.body.user).sort()).toEqual(['email', 'id', 'name', 'role']);
      expect(res.body.user.email).toBe('player@example.com');
      expect(res.body.user.name).toBe('K. Singh');
      expect(res.body.user.role).toBe('fan');
      expect('passwordHash' in res.body.user).toBe(false);

      const payload = jwt.verify(res.body.token, TEST_JWT_SECRET);
      expect(payload.id).toBe(res.body.user.id);
      expect(payload.role).toBe('fan');
      expect(payload.exp - payload.iat).toBe(7 * 24 * 60 * 60);
    });

    it('returns 400 when email or password is missing', async () => {
      const missingEmail = await request(app).post('/api/auth/login').send({
        password: 'secretpassword',
      });
      expect(missingEmail.status).toBe(400);

      const missingPassword = await request(app).post('/api/auth/login').send({
        email: 'player@example.com',
      });
      expect(missingPassword.status).toBe(400);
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

      expect(wrongEmail.status).toBe(401);
      expect(wrongPassword.status).toBe(401);
      expect(wrongEmail.body.error).toBe(wrongPassword.body.error);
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
        expect(res.status).toBe(200);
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
        expect(res.status).toBe(401);
      }

      // 11th attempt from same IP + email is blocked with 429
      const blocked = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({
          email: 'player@example.com',
          password: 'secretpassword',
        });
      expect(blocked.status).toBe(429);

      // Same email from a different IP (behind proxy) still works
      const otherIp = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({
          email: 'player@example.com',
          password: 'secretpassword',
        });
      expect(otherIp.status).toBe(200);

      // Same IP with a different email still works
      const otherEmail = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({
          email: 'different@example.com',
          password: 'wrongpassword',
        });
      expect(otherEmail.status).toBe(401);
    });
  });
});
