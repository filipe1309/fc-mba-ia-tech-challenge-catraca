import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import type { Pool as PgPool } from 'pg';
import { loadConfig } from '../../config.js';
import { pool } from '../../db/pool.js';

export interface AuthPrincipal {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: 'participant' | 'organizer';
}

declare module 'express-serve-static-core' {
  interface Request {
    authPrincipal?: AuthPrincipal;
  }
}

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    csrfToken?: string;
  }
}

function requestsHtml(req: Request): boolean {
  const acceptHeader = req.get('Accept')?.toLowerCase();
  return acceptHeader?.includes('text/html') === true && req.accepts('html') !== false;
}

export function createAuthMiddleware(database: PgPool = pool): {
  requireAuthenticated: RequestHandler;
  requireOrganizer: RequestHandler;
} {
  const loadPrincipal = async (req: Express.Request): Promise<AuthPrincipal | undefined> => {
    const userId = req.session?.userId;
    if (!userId) return undefined;
    const result = await database.query(
      'SELECT id, name, email, role FROM users WHERE id = $1',
      [userId],
    );
    const user = result.rows[0] as
      | { id: string; name: string; email: string; role: string }
      | undefined;
    if (!user || (user.role !== 'participant' && user.role !== 'organizer')) return undefined;
    return Object.freeze({ userId: user.id, name: user.name, email: user.email, role: user.role });
  };

  const requireAuthenticated: RequestHandler = async (req, res, next) => {
    try {
      const principal = await loadPrincipal(req);
      if (!principal) {
        if (requestsHtml(req)) {
          res.redirect(303, '/login');
          return;
        }
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      req.authPrincipal = principal;
      next();
    } catch (error) {
      next(error);
    }
  };

  const requireOrganizer: RequestHandler = async (req, res, next) => {
    try {
      const principal = await loadPrincipal(req);
      if (!principal) {
        if (requestsHtml(req)) {
          res.redirect(303, '/login');
          return;
        }
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      req.authPrincipal = principal;
      if (principal.role !== 'organizer') {
        res.status(403).json({ error: 'forbidden' });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };

  return { requireAuthenticated, requireOrganizer };
}

const authMiddleware = createAuthMiddleware();
export const requireAuthenticated = authMiddleware.requireAuthenticated;
export const requireOrganizer = authMiddleware.requireOrganizer;

function constantTimeEqual(received: string, expected: string): boolean {
  const receivedDigest = createHash('sha256').update(received, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(receivedDigest, expectedDigest);
}

export function createPartnerApiKeyAuth(expectedApiKey: string): RequestHandler {
  return (req, res, next) => {
    const provided = req.get('X-Api-Key');
    if (!provided || !constantTimeEqual(provided, expectedApiKey)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    next();
  };
}

export const partnerApiKeyAuth = createPartnerApiKeyAuth(loadConfig().partnerApiKey);