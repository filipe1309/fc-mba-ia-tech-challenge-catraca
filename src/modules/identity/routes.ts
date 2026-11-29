import { randomBytes } from 'node:crypto';
import ejs from 'ejs';
import { Router, type Request, type Response } from 'express';
import type { Pool as PgPool } from 'pg';
import { z } from 'zod';
import { csrfTokenForForm } from './csrf.js';
import { hashPassword, verifyPassword } from './password.js';

const signupSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().transform((email) => email.toLowerCase()),
  password: z.string().min(12).max(200),
});

const loginSchema = z.object({
  email: z.string().trim().email().transform((email) => email.toLowerCase()),
  password: z.string().min(1).max(200),
});

const signupTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Create account · Catraca</title></head>
<body><main><h1>Create participant account</h1><% if (error) { %><p role="alert"><%= error %></p><% } %>
<form method="post" action="/signup">
<input type="hidden" name="_csrf" value="<%= csrfToken %>">
<label for="name">Name</label><input id="name" name="name" autocomplete="name" required maxlength="120">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="12" required>
<button type="submit">Create account</button></form><a href="/login">Log in</a></main></body></html>`;

const loginTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Log in · Catraca</title></head>
<body><main><h1>Log in</h1><% if (error) { %><p role="alert"><%= error %></p><% } %>
<form method="post" action="/login">
<input type="hidden" name="_csrf" value="<%= csrfToken %>">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Log in</button></form><a href="/signup">Create account</a></main></body></html>`;

function renderForm(res: Response, template: string, status = 200, error = ''): void {
  res.status(status).type('html').send(
    ejs.render(template, { csrfToken: res.locals.csrfToken ?? '', error }),
  );
}

function regenerateSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}

function saveSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.save((error) => (error ? reject(error) : resolve()));
  });
}

function destroySession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.destroy((error) => (error ? reject(error) : resolve()));
  });
}

export function createIdentityRouter(database: PgPool, cookieSecure: boolean): Router {
  const router = Router();

  router.get('/signup', csrfTokenForForm, (_req, res) => renderForm(res, signupTemplate));
  router.get('/login', csrfTokenForForm, (_req, res) => renderForm(res, loginTemplate));

  router.post('/signup', async (req, res, next) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      renderForm(res, signupTemplate, 422, 'Enter a name, valid email, and password of at least 12 characters.');
      return;
    }

    try {
      const { name, email, password } = parsed.data;
      const passwordHash = await hashPassword(password);
      const result = await database.query(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES ($1, $2, $3, 'participant')
         RETURNING id`,
        [name, email, passwordHash],
      );
      await regenerateSession(req);
      req.session.userId = result.rows[0].id as string;
      await saveSession(req);
      res.redirect(303, '/');
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
        renderForm(res, signupTemplate, 409, 'Unable to create an account with those details.');
        return;
      }
      next(error);
    }
  });

  router.post('/login', async (req, res, next) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      renderForm(res, loginTemplate, 401, 'Email or password is incorrect.');
      return;
    }

    try {
      const { email, password } = parsed.data;
      const result = await database.query(
        'SELECT id, password_hash FROM users WHERE email = $1',
        [email],
      );
      const user = result.rows[0] as { id: string; password_hash: string } | undefined;
      const candidateHash = user?.password_hash ?? (await hashPassword(randomBytes(24).toString('base64url')));
      if (!user || !(await verifyPassword(password, candidateHash))) {
        renderForm(res, loginTemplate, 401, 'Email or password is incorrect.');
        return;
      }

      await regenerateSession(req);
      req.session.userId = user.id;
      await saveSession(req);
      res.redirect(303, '/');
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', async (req, res, next) => {
    try {
      await destroySession(req);
      res.clearCookie('catraca.sid', {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: cookieSecure,
      });
      res.redirect(303, '/');
    } catch (error) {
      next(error);
    }
  });

  return router;
}