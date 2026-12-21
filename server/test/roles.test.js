import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { seedAdmin } from '../src/scripts/seedAdmin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');

const TEST_JWT_SECRET = 'test-jwt-secret-for-role-tests';
const BASE_URI = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/krikbuzz_live_test';
const TEST_MONGODB_URI = `${BASE_URI}_roles`;

let app;

async function signupFan(email = 'fan@example.com') {
  const res = await request(app).post('/api/auth/signup').send({
    email,
    password: 'fanpassword',
    name: 'Test Fan',
  });
  assert.equal(res.status, 201);
  return res.body;
}

describe('Roles and protected routes', () => {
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
    app = createApp({ jwtSecret: TEST_JWT_SECRET });
  });

  describe('GET /api/auth/me', () => {
    it('returns 401 when token is missing, malformed, wrong secret, or expired', async () => {
      const missing = await request(app).get('/api/auth/me');
      assert.equal(missing.status, 401);

      const nonBearer = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Basic abcdef');
      assert.equal(nonBearer.status, 401);

      const emptyBearer = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer ');
      assert.equal(emptyBearer.status, 401);

      const broken = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer not-a-real-jwt');
      assert.equal(broken.status, 401);

      const wrongSecret = jwt.sign({ id: '123', role: 'fan' }, 'wrong-secret', { expiresIn: '1h' });
      const badSig = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${wrongSecret}`);
      assert.equal(badSig.status, 401);

      const expired = jwt.sign({ id: '123', role: 'fan' }, TEST_JWT_SECRET, { expiresIn: -10 });
      const expiredRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${expired}`);
      assert.equal(expiredRes.status, 401);
    });

    it('returns 401 if the token is valid but the user no longer exists', async () => {
      const deletedId = new mongoose.Types.ObjectId().toString();
      const token = jwt.sign({ id: deletedId, role: 'fan' }, TEST_JWT_SECRET, { expiresIn: '1h' });

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);
      assert.equal(res.status, 401);
    });

    it('returns 200 with the current public user (no passwordHash)', async () => {
      const { token, user } = await signupFan('me@example.com');

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);

      assert.equal(res.status, 200);
      assert.deepEqual(Object.keys(res.body).sort(), ['email', 'id', 'name', 'role']);
      assert.deepEqual(res.body, user);
      assert.equal('passwordHash' in res.body, false);
    });
  });

  describe('POST /api/matches/:id/simulate', () => {
    it('returns 401 for missing, broken, or expired tokens', async () => {
      const missing = await request(app).post('/api/matches/demo/simulate');
      assert.equal(missing.status, 401);

      const broken = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', 'Bearer bad-token');
      assert.equal(broken.status, 401);

      const expired = jwt.sign({ id: '123', role: 'admin' }, TEST_JWT_SECRET, { expiresIn: -5 });
      const expiredRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${expired}`);
      assert.equal(expiredRes.status, 401);
    });

    it('returns 403 for a fan', async () => {
      const { token } = await signupFan('regular@example.com');

      const res = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${token}`);

      assert.equal(res.status, 403);
      assert.equal(typeof res.body.error, 'string');
    });

    it('returns 501 {"error":"not built yet"} for an admin', async () => {
      await seedAdmin({
        adminEmail: 'boss@example.com',
        adminPassword: 'adminpassword123',
      });

      const login = await request(app).post('/api/auth/login').send({
        email: 'boss@example.com',
        password: 'adminpassword123',
      });
      assert.equal(login.status, 200);
      assert.equal(login.body.user.role, 'admin');

      const res = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${login.body.token}`);

      assert.equal(res.status, 501);
      assert.deepEqual(res.body, { error: 'not built yet' });
    });
  });

  describe('seedAdmin', () => {
    it('creates an admin and does not create duplicates when run twice', async () => {
      const first = await seedAdmin({
        adminEmail: '  Admin@Example.COM ',
        adminPassword: 'adminpassword123',
      });
      assert.equal(first.created, true);
      assert.equal(first.user.email, 'admin@example.com');
      assert.equal(first.user.role, 'admin');
      assert.equal('passwordHash' in first.user, false);

      const second = await seedAdmin({
        adminEmail: 'admin@example.com',
        adminPassword: 'adminpassword123',
      });
      assert.equal(second.created, false);
      assert.equal(second.promoted, false);

      const count = await User.countDocuments({ email: 'admin@example.com' });
      assert.equal(count, 1);

      const login = await request(app).post('/api/auth/login').send({
        email: 'admin@example.com',
        password: 'adminpassword123',
      });
      assert.equal(login.status, 200);
      assert.equal(login.body.user.role, 'admin');
    });

    it('promotes an existing fan with the admin email without duplicating', async () => {
      await signupFan('promote@example.com');

      const res = await seedAdmin({
        adminEmail: 'promote@example.com',
        adminPassword: 'adminpassword123',
      });
      assert.equal(res.created, false);
      assert.equal(res.promoted, true);
      assert.equal(res.user.role, 'admin');

      const count = await User.countDocuments({ email: 'promote@example.com' });
      assert.equal(count, 1);
    });

    it('fails with exit code 1 if ADMIN_EMAIL or ADMIN_PASSWORD is missing', () => {
      const result = spawnSync(process.execPath, ['src/scripts/seedAdmin.js'], {
        cwd: serverDir,
        env: {
          ...process.env,
          MONGODB_URI: TEST_MONGODB_URI,
          JWT_SECRET: TEST_JWT_SECRET,
          ADMIN_EMAIL: '',
          ADMIN_PASSWORD: '',
        },
        encoding: 'utf8',
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Missing ADMIN_EMAIL or ADMIN_PASSWORD/);
    });
  });
});
