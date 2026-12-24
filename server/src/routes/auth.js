import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { User } from '../models/User.js';
import { createRequireAuth } from '../middleware/auth.js';
import { createLoginRateLimiter } from '../middleware/rateLimit.js';

const BCRYPT_ROUNDS = 10;
const JWT_EXPIRES_IN = '7d';
const INVALID_CREDENTIALS_ERROR = 'Invalid email or password';

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Please provide a valid email')),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  name: z.string().trim().min(1, 'Name is required').max(40, 'Name must be 40 characters or fewer'),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Please provide a valid email')),
  password: z.string().min(1, 'Password is required'),
});

const updateNameSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(40, 'Name must be 40 characters or fewer'),
});

function createToken(user, jwtSecret) {
  return jwt.sign({ id: user._id.toString(), role: user.role }, jwtSecret, {
    expiresIn: JWT_EXPIRES_IN,
  });
}

function firstValidationMessage(zodError) {
  return zodError.issues[0]?.message || 'Invalid input';
}

export function createAuthRouter({
  jwtSecret,
  loginRateLimiter = createLoginRateLimiter(),
  requireAuth = createRequireAuth({ jwtSecret }),
} = {}) {
  const router = Router();

  function getSecret() {
    const secret = jwtSecret ?? process.env.JWT_SECRET;
    if (!secret) {
      const err = new Error('Server auth secret is not configured');
      err.status = 500;
      throw err;
    }
    return secret;
  }

  router.post('/signup', async (req, res, next) => {
    try {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: firstValidationMessage(parsed.error) });
      }

      const { email, password, name } = parsed.data;

      const existing = await User.findOne({ email }).select('_id').lean();
      if (existing) {
        return res.status(409).json({ error: 'Email is already taken' });
      }

      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

      // Always force role to "fan", ignoring any role sent by the client.
      const user = await User.create({
        email,
        passwordHash,
        name,
        role: 'fan',
      });

      const token = createToken(user, getSecret());
      return res.status(201).json({
        token,
        user: user.toPublicUser(),
      });
    } catch (err) {
      // Handle race condition when two signups hit the unique email index simultaneously.
      if (err?.code === 11000) {
        return res.status(409).json({ error: 'Email is already taken' });
      }
      return next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: firstValidationMessage(parsed.error) });
      }

      const { email, password } = parsed.data;

      if (loginRateLimiter.isBlocked(req.ip, email)) {
        return res.status(429).json({
          error: 'Too many failed login attempts. Please try again later.',
        });
      }

      const user = await User.findOne({ email });
      if (!user) {
        loginRateLimiter.recordFailure(req.ip, email);
        return res.status(401).json({ error: INVALID_CREDENTIALS_ERROR });
      }

      const matches = await bcrypt.compare(password, user.passwordHash);
      if (!matches) {
        loginRateLimiter.recordFailure(req.ip, email);
        return res.status(401).json({ error: INVALID_CREDENTIALS_ERROR });
      }

      const token = createToken(user, getSecret());
      return res.status(200).json({
        token,
        user: user.toPublicUser(),
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/me', requireAuth, async (req, res, next) => {
    try {
      const user = await User.findById(req.user.id);
      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      return res.status(200).json(user.toPublicUser());
    } catch (err) {
      return next(err);
    }
  });

  router.patch('/me', requireAuth, async (req, res, next) => {
    try {
      const parsed = updateNameSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: firstValidationMessage(parsed.error) });
      }

      const user = await User.findByIdAndUpdate(
        req.user.id,
        { $set: { name: parsed.data.name } },
        { new: true }
      );
      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      return res.status(200).json(user.toPublicUser());
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
