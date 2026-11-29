import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

function constantTimeEqual(received: string, expected: string): boolean {
  const receivedDigest = createHash('sha256').update(received, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(receivedDigest, expectedDigest);
}

export const csrfTokenForForm: RequestHandler = (req, res, next) => {
  req.session.csrfToken ??= randomBytes(32).toString('base64url');
  res.locals.csrfToken = req.session.csrfToken;
  next();
};

export const csrfProtection: RequestHandler = (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }

  const bodyToken = req.body && typeof req.body === 'object' ? req.body._csrf : undefined;
  const headerToken = req.get('X-CSRF-Token');
  const token = typeof bodyToken === 'string' ? bodyToken : headerToken;
  const expected = req.session.csrfToken;
  if (!token || !expected || !constantTimeEqual(token, expected)) {
    res.status(403).send('Forbidden');
    return;
  }

  res.locals.csrfToken = expected;
  next();
};