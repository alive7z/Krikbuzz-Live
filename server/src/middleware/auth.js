// Verifies Bearer JWT tokens and attaches the user payload to req.user.
import jwt from 'jsonwebtoken';

export function createRequireAuth({ jwtSecret } = {}) {
  return function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string') {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const match = authHeader.match(/^Bearer (\S+)$/i);
    if (!match) {
      return res.status(401).json({ error: 'Invalid authorization header' });
    }

    const secret = jwtSecret ?? process.env.JWT_SECRET;
    if (!secret) {
      const err = new Error('Server auth secret is not configured');
      err.status = 500;
      return next(err);
    }

    try {
      const payload = jwt.verify(match[1], secret);
      if (!payload || typeof payload.id !== 'string' || typeof payload.role !== 'string') {
        return res.status(401).json({ error: 'Invalid token' });
      }

      req.user = { id: payload.id, role: payload.role };
      return next();
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
  };
}

export function requireRole(role) {
  return function checkRole(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (req.user.role !== role) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    return next();
  };
}
