import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';

let browser: Browser;
let server: Server;
let baseUrl: string;

const listen = async () => {
  const nextServer = createServer(createApp());
  await new Promise<void>((resolve, reject) => {
    nextServer.once('error', reject);
    nextServer.listen(0, '127.0.0.1', resolve);
  });
  const address = nextServer.address();
  if (!address || typeof address === 'string') throw new Error('Events browser server did not bind a TCP port');
  server = nextServer;
  baseUrl = `http://127.0.0.1:${address.port}`;
};

const closeServer = async () =>
  new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  browser = await chromium.launch({ headless: true });
  await listen();
});
afterAll(async () => {
  await browser?.close();
  await closeServer();
  await closePool();
});

describe('organizer event browser journey', () => {
  it('creates a private draft, publishes it, and exposes it publicly without leaking it to visitors', async () => {
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto(`${baseUrl}/login`);
    await ownerPage.getByLabel('Email').fill('organizador-a@catraca.local');
    await ownerPage.getByLabel('Password').fill('CatracaOrgA!2026');
    await ownerPage.getByRole('button', { name: 'Log in' }).click();
    await ownerPage.waitForURL(`${baseUrl}/`);

    const eventName = `Browser event ${Date.now()}`;
    await ownerPage.goto(`${baseUrl}/organizer/events/new`);
    await ownerPage.getByLabel('Name').fill(eventName);
    await ownerPage
      .getByLabel('Start date and time (ISO-8601 with offset)')
      .fill(new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString());
    await ownerPage.getByLabel('Venue').fill('Browser Hall');
    await ownerPage.getByLabel('Capacity').fill('2');
    await ownerPage.getByLabel('Price in reais').fill('25.99');
    await ownerPage.getByRole('button', { name: 'Save draft' }).click();
    await ownerPage.waitForURL(/\/organizer\/events\/[0-9a-f-]+$/);
    const managementUrl = ownerPage.url();
    const eventId = /\/organizer\/events\/([0-9a-f-]+)$/.exec(managementUrl)?.[1];
    expect(eventId).toBeTruthy();
    expect(await ownerPage.getByText('Status: draft').isVisible()).toBe(true);

    await ownerPage.goto(`${baseUrl}/events`);
    expect(await ownerPage.getByText(eventName).count()).toBe(0);
    await ownerPage.goto(managementUrl);
    await ownerPage.getByRole('button', { name: 'Publish event' }).click();
    await ownerPage.waitForURL(managementUrl);
    expect(await ownerPage.getByText('Status: published').isVisible()).toBe(true);
    await ownerPage.goto(`${baseUrl}/events`);
    expect(await ownerPage.getByRole('link', { name: eventName }).isVisible()).toBe(true);

    const visitorContext = await browser.newContext();
    const visitorPage = await visitorContext.newPage();
    const response = await visitorPage.goto(managementUrl);
    expect(response?.status()).toBe(200);
    expect(visitorPage.url()).toBe(`${baseUrl}/login`);
    expect(await visitorPage.getByText(eventName).count()).toBe(0);

    await visitorContext.close();
    await ownerContext.close();
  });
});
