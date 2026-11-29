import connectPgSimple from 'connect-pg-simple';
import session from 'express-session';
import type { RequestHandler } from 'express';
import type { Pool as PgPool } from 'pg';

const PgSessionStore = connectPgSimple(session);

export function createSessionMiddleware(database: PgPool, secret: string, secure: boolean): RequestHandler {
  return session({
    name: 'catraca.sid',
    secret,
    store: new PgSessionStore({
      pool: database,
      tableName: 'sessions',
      createTableIfMissing: false,
      pruneSessionInterval: 900,
    }),
    resave: false,
    saveUninitialized: false,
    unset: 'destroy',
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/',
      maxAge: 24 * 60 * 60 * 1000,
    },
  });
}