import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';

const csrfFrom = (html: string) => {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Form did not contain a CSRF token');
  return token;
};

const loginOrganizer = async (app: express.Express) => {
  const client = request.agent(app);
  const page = await client.get('/login').expect(200);
  await client
    .post('/login')
    .type('form')
    .send({
      _csrf: csrfFrom(page.text),
      email: 'organizador-a@catraca.local',
      password: 'CatracaOrgA!2026',
    })
    .expect(303);
  return client;
};

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});
afterAll(async () => closePool());

describe('F02 event lifecycle and public projection', () => {
  it('keeps drafts private, publishes the same event idempotently, and hides cancelled events', async () => {
    const app = createApp();
    const organizer = await loginOrganizer(app);
    const form = await organizer.get('/organizer/events/new').set('Accept', 'text/html').expect(200);
    const name = `F02-lifecycle-${Date.now()}`;
    const created = await organizer
      .post('/organizer/events')
      .type('form')
      .send({
        _csrf: csrfFrom(form.text),
        name,
        startsAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
        venue: 'Lifecycle Hall',
        capacity: '3',
        price: '25.99',
      })
      .expect(303);
    const eventId = /\/organizer\/events\/([0-9a-f-]+)$/.exec(created.headers.location)?.[1];
    expect(eventId).toBeTruthy();

    const privateList = await request(app).get('/events').expect(200);
    expect(privateList.text).not.toContain(name);
    await request(app).get(`/events/${eventId}`).expect(404);

    const detail = await organizer
      .get(`/organizer/events/${eventId}`)
      .set('Accept', 'text/html')
      .expect(200);
    const publishToken = csrfFrom(detail.text);
    const simultaneousPublications = await Promise.all(
      Array.from({ length: 8 }, () =>
        organizer
          .post(`/organizer/events/${eventId}/publish`)
          .type('form')
          .send({ _csrf: publishToken }),
      ),
    );
    expect(simultaneousPublications.map((response) => response.status)).toEqual(Array(8).fill(303));
    expect(simultaneousPublications.map((response) => response.headers.location)).toEqual(
      Array(8).fill(`/organizer/events/${eventId}`),
    );
    const firstPublication = await pool.query('SELECT updated_at FROM events WHERE id = $1', [eventId]);
    const publishedAt = firstPublication.rows[0].updated_at;

    const publicList = await request(app).get('/events').expect(200);
    expect(publicList.text).toContain(name);
    expect(publicList.text).toContain('2599 cents');
    const publicDetail = await request(app).get(`/events/${eventId}`).expect(200);
    expect(publicDetail.text).toContain(name);
    expect(publicDetail.text).toContain('Lifecycle Hall');

    await organizer
      .post(`/organizer/events/${eventId}/publish`)
      .type('form')
      .send({ _csrf: publishToken })
      .expect(303);
    const afterRepeat = await pool.query(
      'SELECT id, status, price_cents, updated_at FROM events WHERE id = $1',
      [eventId],
    );
    expect(afterRepeat.rows).toMatchObject([
      { id: eventId, status: 'published', price_cents: 2599, updated_at: publishedAt },
    ]);

    await pool.query("UPDATE events SET status = 'cancelled' WHERE id = $1", [eventId]);
    await request(app).get(`/events/${eventId}`).expect(404);
    const afterCancel = await request(app).get('/events').expect(200);
    expect(afterCancel.text).not.toContain(name);
  });
});
