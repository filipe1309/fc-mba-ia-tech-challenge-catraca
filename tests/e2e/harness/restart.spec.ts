import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { requireAuthenticated } from '../../../src/modules/identity/auth-middleware.js';

let browser: Browser;
let server: Server;
let baseUrl: string;

const createHarnessApp = () => {
  const app = createApp();
  app.get('/__test/principal', requireAuthenticated, (req, res) => {
    res.json({ userId: req.authPrincipal?.userId, role: req.authPrincipal?.role });
  });
  return app;
};

const listen = async (app: express.Express) => {
  const nextServer = createServer(app);
  await new Promise<void>((resolve, reject) => {
    nextServer.once('error', reject);
    nextServer.listen(0, '127.0.0.1', resolve);
  });
  const address = nextServer.address();
  if (!address || typeof address === 'string') throw new Error('Harness server did not bind a TCP port');
  server = nextServer;
  baseUrl = `http://127.0.0.1:${address.port}`;
};

const close = async () =>
  new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
  await closePool();
});

describe('foundation web-process restart behavior', () => {
  it('keeps an authenticated browser session across a web process restart and seed reruns', async () => {
    await listen(createHarnessApp());
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${baseUrl}/login`);
    await page.getByLabel('Email').fill('participante@catraca.local');
    await page.getByLabel('Password').fill('CatracaParticipante!2026');
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.waitForURL(`${baseUrl}/`);

    const beforeRestart = await page.request.get(`${baseUrl}/__test/principal`);
    expect(beforeRestart.status()).toBe(200);
    const principal = await beforeRestart.json();
    expect(principal.role).toBe('participant');

    await close();
    await seedDemoUsers(pool);
    await listen(createHarnessApp());
    const afterRestart = await page.request.get(`${baseUrl}/__test/principal`);
    expect(afterRestart.status()).toBe(200);
    expect(await afterRestart.json()).toEqual(principal);

    const seeded = await pool.query("SELECT count(*)::int AS count FROM users WHERE email IN ('organizador-a@catraca.local', 'organizador-b@catraca.local', 'participante@catraca.local')");
    expect(seeded.rows[0].count).toBe(3);
    await context.close();
  });
});