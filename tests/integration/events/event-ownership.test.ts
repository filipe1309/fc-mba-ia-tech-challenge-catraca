import { randomUUID } from 'node:crypto';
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

const login = async (app: express.Express, email: string, password: string) => {
  const client = request.agent(app);
  const page = await client.get('/login').expect(200);
  await client
    .post('/login')
    .type('form')
    .send({ _csrf: csrfFrom(page.text), email, password })
    .expect(303);
  return client;
};

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});
afterAll(async () => closePool());

describe('F02 event ownership', () => {
  it('creates a draft for the authenticated organizer and hides it from other identities', async () => {
    const app = createApp();
    const organizerA = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    const organizerB = await login(app, 'organizador-b@catraca.local', 'CatracaOrgB!2026');
    const participant = await login(app, 'participante@catraca.local', 'CatracaParticipante!2026');
    const form = await organizerA.get('/organizer/events/new').set('Accept', 'text/html').expect(200);
    const name = `F02-ownership-${randomUUID()}`;
    const startsAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

    const created = await organizerA
      .post('/organizer/events')
      .type('form')
      .send({
        _csrf: csrfFrom(form.text),
        name,
        startsAt,
        venue: 'Ownership Hall',
        capacity: '2',
        price: '100.00',
        organizerId: '00000000-0000-0000-0000-000000000001',
      })
      .expect(303);
    const eventId = /\/organizer\/events\/([0-9a-f-]+)$/.exec(created.headers.location)?.[1];
    expect(eventId).toBeTruthy();

    const owners = await pool.query(
      `SELECT e.id, e.organizer_id, e.name, e.price_cents, e.status,
              a.id AS organizer_a_id
       FROM events e CROSS JOIN users a
       WHERE e.id = $1 AND a.email = $2`,
      [eventId, 'organizador-a@catraca.local'],
    );
    expect(owners.rows).toHaveLength(1);
    expect(owners.rows[0]).toMatchObject({
      organizer_id: owners.rows[0].organizer_a_id,
      name,
      price_cents: 10000,
      status: 'draft',
    });

    const ownerPage = await organizerA
      .get(`/organizer/events/${eventId}`)
      .set('Accept', 'text/html')
      .expect(200);
    expect(ownerPage.text).toContain(name);

    const otherOwnerPage = await organizerB
      .get(`/organizer/events/${eventId}`)
      .set('Accept', 'text/html')
      .expect(404);
    expect(otherOwnerPage.text).not.toContain(name);
    const participantPage = await participant
      .get(`/organizer/events/${eventId}`)
      .set('Accept', 'text/html')
      .expect(403);
    expect(participantPage.text).not.toContain(name);
    const visitorPage = await request(app)
      .get(`/organizer/events/${eventId}`)
      .set('Accept', 'text/html')
      .expect(303);
    expect(visitorPage.headers.location).toBe('/login');

    const listA = await organizerA
      .get('/organizer/events')
      .set('Accept', 'text/html')
      .expect(200);
    const listB = await organizerB
      .get('/organizer/events')
      .set('Accept', 'text/html')
      .expect(200);
    expect(listA.text).toContain(name);
    expect(listB.text).not.toContain(name);

    const bForm = await organizerB.get('/login').expect(200);
    const unauthorizedPublish = await organizerB
      .post(`/organizer/events/${eventId}/publish`)
      .type('form')
      .send({ _csrf: csrfFrom(bForm.text) })
      .expect(404);
    expect(unauthorizedPublish.text).not.toContain(name);
    const participantForm = await participant.get('/login').expect(200);
    const participantPublish = await participant
      .post(`/organizer/events/${eventId}/publish`)
      .type('form')
      .send({ _csrf: csrfFrom(participantForm.text) })
      .expect(403);
    expect(participantPublish.text).not.toContain(name);
    const visitor = request.agent(app);
    const visitorForm = await visitor.get('/login').expect(200);
    const visitorPublish = await visitor
      .post(`/organizer/events/${eventId}/publish`)
      .type('form')
      .set('Accept', 'text/html')
      .send({ _csrf: csrfFrom(visitorForm.text) })
      .expect(303);
    expect(visitorPublish.headers.location).toBe('/login');
    expect(visitorPublish.text).not.toContain(name);
    const unchanged = await pool.query('SELECT status, organizer_id FROM events WHERE id = $1', [eventId]);
    expect(unchanged.rows[0]).toMatchObject({ status: 'draft', organizer_id: owners.rows[0].organizer_a_id });
  });

  it('shows field-level validation errors and never persists a partially valid event', async () => {
    const app = createApp();
    const organizer = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    const form = await organizer.get('/organizer/events/new').set('Accept', 'text/html').expect(200);
    const marker = `F02-invalid-${randomUUID()}`;
    const valid = {
      _csrf: csrfFrom(form.text),
      name: `${marker}-name`,
      startsAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      venue: marker,
      capacity: '2',
      price: '10.00',
    };
    const invalidCases = [
      { field: 'name', body: { ...valid, name: ' ' }, message: 'Name must be present and 120 characters or fewer.' },
      { field: 'startsAt', body: { ...valid, startsAt: '2020-01-01T00:00:00Z' }, message: 'Start date must be in the future.' },
      { field: 'venue', body: { ...valid, venue: ' ' }, message: 'Venue must be present and 200 characters or fewer.' },
      { field: 'capacity', body: { ...valid, capacity: '1.5' }, message: 'Capacity must be a whole number greater than zero.' },
      { field: 'price', body: { ...valid, price: '10.501' }, message: 'Price must be a positive amount with at most two decimal places.' },
    ];

    for (const invalidCase of invalidCases) {
      const response = await organizer
        .post('/organizer/events')
        .type('form')
        .send(invalidCase.body)
        .expect(422);
      expect(response.text).toContain(`data-error-for="${invalidCase.field}"`);
      expect(response.text).toContain(invalidCase.message);
      expect(response.text).toContain(marker);
    }

    const persisted = await pool.query('SELECT id FROM events WHERE venue = $1', [marker]);
    expect(persisted.rows).toHaveLength(0);
  });
});
