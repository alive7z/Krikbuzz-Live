import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Match } from '../src/models/Match.js';
import { Ball } from '../src/models/Ball.js';
import { seedAdmin } from '../src/scripts/seedAdmin.js';
import { seedMatch } from '../src/scripts/seedMatch.js';
import { createSimulator } from '../src/sim/simulator.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');

const TEST_JWT_SECRET = 'test-jwt-secret-for-role-tests';

let mongoServer;
let app;

function tamperToken(token) {
  const [header, payload, signature] = token.split('.');
  const flipped = signature[0] === 'a' ? 'b' : 'a';
  return `${header}.${payload}.${flipped}${signature.slice(1)}`;
}

async function signupFan(email = 'fan@example.com') {
  const res = await request(app).post('/api/auth/signup').send({
    email,
    password: 'fanpassword',
    name: 'Test Fan',
  });
  expect(res.status).toBe(201);
  return res.body;
}

describe('Roles and protected routes', () => {
  beforeAll(async () => {
    mongoServer = await startInMemoryMongo();
    await Promise.all([User.init(), Match.init(), Ball.init()]);
  });

  afterAll(async () => {
    await stopInMemoryMongo(mongoServer);
  });

  beforeEach(async () => {
    await Promise.all([User.deleteMany({}), Match.deleteMany({}), Ball.deleteMany({})]);
    await seedMatch();
    const simulator = createSimulator({ matchId: 'demo' });
    await simulator.init();
    app = createApp({ jwtSecret: TEST_JWT_SECRET, simulator });
  });

  describe('GET /api/auth/me', () => {
    it('returns 401 when token is missing, malformed, tampered, wrong secret, or expired', async () => {
      const missing = await request(app).get('/api/auth/me');
      expect(missing.status).toBe(401);

      const nonBearer = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Basic abcdef');
      expect(nonBearer.status).toBe(401);

      const emptyBearer = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer ');
      expect(emptyBearer.status).toBe(401);

      const broken = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer not-a-real-jwt');
      expect(broken.status).toBe(401);

      const { token: validToken } = await signupFan('tamper@example.com');
      const tampered = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${tamperToken(validToken)}`);
      expect(tampered.status).toBe(401);

      const wrongSecret = jwt.sign({ id: '123', role: 'fan' }, 'wrong-secret', {
        expiresIn: '1h',
      });
      const badSig = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${wrongSecret}`);
      expect(badSig.status).toBe(401);

      const expired = jwt.sign({ id: '123', role: 'fan' }, TEST_JWT_SECRET, {
        expiresIn: -10,
      });
      const expiredRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${expired}`);
      expect(expiredRes.status).toBe(401);
    });

    it('returns 401 if the token is valid but the user no longer exists', async () => {
      const deletedId = new mongoose.Types.ObjectId().toString();
      const token = jwt.sign({ id: deletedId, role: 'fan' }, TEST_JWT_SECRET, {
        expiresIn: '1h',
      });

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(401);
    });

    it('returns 200 with the current public user (no passwordHash)', async () => {
      const { token, user } = await signupFan('me@example.com');

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(['email', 'id', 'name', 'role']);
      expect(res.body).toEqual(user);
      expect('passwordHash' in res.body).toBe(false);
    });
  });

  describe('POST /api/matches/:id/simulate', () => {
    it('returns 401 for missing, broken, tampered, or expired tokens', async () => {
      const missing = await request(app).post('/api/matches/demo/simulate');
      expect(missing.status).toBe(401);

      const broken = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', 'Bearer bad-token');
      expect(broken.status).toBe(401);

      const { token: validToken } = await signupFan('sim-tamper@example.com');
      const tampered = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${tamperToken(validToken)}`);
      expect(tampered.status).toBe(401);

      const expired = jwt.sign({ id: '123', role: 'admin' }, TEST_JWT_SECRET, {
        expiresIn: -5,
      });
      const expiredRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${expired}`);
      expect(expiredRes.status).toBe(401);
    });

    it('returns 403 for a fan', async () => {
      const { token } = await signupFan('regular@example.com');

      const res = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(typeof res.body.error).toBe('string');
    });

    it('returns 201 with the bowled ball for an admin', async () => {
      await seedAdmin({
        adminEmail: 'boss@example.com',
        adminPassword: 'adminpassword123',
      });

      const login = await request(app).post('/api/auth/login').send({
        email: 'boss@example.com',
        password: 'adminpassword123',
      });
      expect(login.status).toBe(200);
      expect(login.body.user.role).toBe('admin');

      const res = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${login.body.token}`);

      expect(res.status).toBe(201);
      expect(res.body.type).toBe('ball');
      expect(res.body.seq).toBe(1);
      expect(res.body.score).toBeDefined();
    });
  });

  describe('seedAdmin', () => {
    it('creates an admin and does not create duplicates when run twice', async () => {
      const first = await seedAdmin({
        adminEmail: '  Admin@Example.COM ',
        adminPassword: 'adminpassword123',
      });
      expect(first.created).toBe(true);
      expect(first.user.email).toBe('admin@example.com');
      expect(first.user.role).toBe('admin');
      expect('passwordHash' in first.user).toBe(false);

      const second = await seedAdmin({
        adminEmail: 'admin@example.com',
        adminPassword: 'adminpassword123',
      });
      expect(second.created).toBe(false);
      expect(second.promoted).toBe(false);

      const count = await User.countDocuments({ email: 'admin@example.com' });
      expect(count).toBe(1);

      const login = await request(app).post('/api/auth/login').send({
        email: 'admin@example.com',
        password: 'adminpassword123',
      });
      expect(login.status).toBe(200);
      expect(login.body.user.role).toBe('admin');
    });

    it('promotes an existing fan with the admin email without duplicating', async () => {
      await signupFan('promote@example.com');

      const res = await seedAdmin({
        adminEmail: 'promote@example.com',
        adminPassword: 'adminpassword123',
      });
      expect(res.created).toBe(false);
      expect(res.promoted).toBe(true);
      expect(res.user.role).toBe('admin');

      const count = await User.countDocuments({ email: 'promote@example.com' });
      expect(count).toBe(1);
    });

    it('fails with exit code 1 if ADMIN_EMAIL or ADMIN_PASSWORD is missing', () => {
      const result = spawnSync(process.execPath, ['src/scripts/seedAdmin.js'], {
        cwd: serverDir,
        env: {
          ...process.env,
          MONGODB_URI: mongoServer.getUri(),
          JWT_SECRET: TEST_JWT_SECRET,
          ADMIN_EMAIL: '',
          ADMIN_PASSWORD: '',
        },
        encoding: 'utf8',
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Missing ADMIN_EMAIL or ADMIN_PASSWORD/);
    });
  });
});
