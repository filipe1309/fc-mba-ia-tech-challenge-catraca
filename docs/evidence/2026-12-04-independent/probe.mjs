// Independent evaluator probe. Run inside the candidate web container, not on host.
// Credentials are read from candidate seed/config; no sensitive value is printed.
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { pool } from '/app/dist/src/db/pool.js';
import { createApp } from '/app/dist/src/app.js';
import { loadConfig } from '/app/dist/src/config.js';
import { TicketingService } from '/app/dist/src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '/app/dist/src/modules/ticketing/infrastructure/ticketing-repository.js';
import { PaymentWorker } from '/app/dist/src/modules/ticketing/application/payment-worker.js';
import { TicketingMetrics } from '/app/dist/src/modules/ticketing/infrastructure/ticketing-metrics.js';
import { EventsRepository } from '/app/dist/src/modules/events/events.repository.js';
import { EventsService } from '/app/dist/src/modules/events/events.service.js';

const mode = process.argv[2];
const statePath = '/tmp/independent-private-state.json';
const seed = await readFile('/app/dist/src/db/seed.js', 'utf8');
const accounts = [...seed.matchAll(/email: '([^']+)', password: '([^']+)', role: '([^']+)'/g)]
  .map((m) => ({ email: m[1], password: m[2], role: m[3] }));
function check(value, label) {
  if (!value) throw new Error(label);
  console.log(`PASS ${label}`);
}
const origin = 'http://127.0.0.1:3000';
function client(base = origin, forwarded = false) {
  let cookie = '';
  const send = async (path, form, json = false) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (forwarded) headers['X-Forwarded-Proto'] = 'https';
    headers.Accept = 'text/html';
    if (json) headers['X-Api-Key'] = process.env.PARTNER_API_KEY;
    if (form) headers['Content-Type'] = json ? 'application/json' : 'application/x-www-form-urlencoded';
    const response = await fetch(`${base}${path}`, {
      method: form ? 'POST' : 'GET', headers, redirect: 'manual',
      body: form ? (json ? JSON.stringify(form) : new URLSearchParams(form)) : undefined,
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return { status: response.status, text: await response.text(), location: response.headers.get('location'), setCookie };
  };
  send.privateCookie = () => cookie;
  return send;
}
function token(page) {
  const found = /name="_csrf" value="([^"]+)"/.exec(page.text)?.[1];
  if (!found) throw new Error('csrf_token_missing');
  return found;
}
async function login(account, browser = client()) {
  const page = await browser('/login');
  check((await browser('/login', { _csrf: token(page), email: account.email, password: account.password })).status === 303,
    `seed_${account.role}_login`);
  return browser;
}
const card = (suffix) => '4'.padEnd(16 - suffix.length, '0') + suffix;
async function until(work, limit = 5000) {
  const start = performance.now();
  while (performance.now() - start < limit) {
    if (await work()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('bounded_observation_timeout');
}
async function rows(eventId) {
  return (await pool.query(`SELECT t.id, t.status, t.price_paid_cents, t.checked_in, t.channel,
    j.state AS job_state, j.outcome, j.due_at::text FROM tickets t
    JOIN payment_jobs j ON j.ticket_id=t.id WHERE t.event_id=$1 ORDER BY t.id`, [eventId])).rows;
}
async function fingerprint(eventId) {
  const event = (await pool.query('SELECT id,name,capacity,price_cents,status FROM events WHERE id=$1', [eventId])).rows;
  return createHash('sha256').update(JSON.stringify({ event, tickets: await rows(eventId) })).digest('hex');
}
try {
  console.log(`UTC=${new Date().toISOString()} MODE=${mode}`);
  check(accounts.length === 3, 'candidate_seed_accounts_read_without_disclosure');
  if (mode === 'prepare') {
    for (const account of accounts) await login(account);
    const owner = await login(accounts[0]);
    const buyer = await login(accounts[2]);
    const name = `Independent lifecycle ${Date.now()}`;
    const terms = { name, startsAt: new Date(Date.now() + 10 * 86400000).toISOString(), venue: 'Independent Hall', capacity: '6', price: '100.00' };
    const created = await owner('/organizer/events', { ...terms, _csrf: token(await owner('/organizer/events/new')) });
    check(created.status === 303, 'create_event_via_real_http');
    const eventId = created.location.split('/').at(-1);
    const management = `/organizer/events/${eventId}`;
    check((await owner(`${management}/publish`, { _csrf: token(await owner(management)) })).status === 303,
      'publish_via_real_http');
    async function storefront() {
      const start = performance.now();
      const bought = await buyer(`/events/${eventId}/purchases`, {
        _csrf: token(await buyer(`/events/${eventId}/purchases/new`)), cardNumber: card('1'),
      });
      check(bought.status === 303 && performance.now() - start < 2000, 'storefront_returns_before_gateway');
      return bought.location.split('/').at(-1);
    }
    async function partner(suffix) {
      const bought = await client()(`/api/partner/events/${eventId}/purchases`, {
        buyerEmail: accounts[2].email, cardNumber: card(suffix),
      }, true);
      check(bought.status === 202, 'partner_same_email_purchase_real_http');
      return JSON.parse(bought.text);
    }
    const oldInternal = await storefront();
    await until(async () => (await rows(eventId)).find((r) => r.id === oldInternal)?.status === 'confirmed');
    const oldExternal = await partner('3');
    const rejected = await owner(`${management}/edit`, { ...terms, capacity: '1', _csrf: token(await owner(management)) });
    check(rejected.status === 409, 'pending_plus_confirmed_reject_capacity_one');
    check((await owner(`${management}/edit`, { ...terms, price: '150.00', capacity: '8', _csrf: token(await owner(management)) })).status === 303,
      'raise_capacity_and_price_real_http');
    const newInternal = await storefront();
    const newExternal = await partner('1');
    await until(async () => {
      const current = await rows(eventId);
      return [newInternal, newExternal.ticketId].every((id) => current.find((r) => r.id === id)?.status === 'confirmed');
    });
    const current = await rows(eventId);
    check(current.length === 4 && current.filter((r) => r.price_paid_cents === 10000).length === 2
      && current.filter((r) => r.price_paid_cents === 15000).length === 2, 'both_channels_historical_prices_before_and_after_edit');
    const personal = await buyer('/my/tickets');
    check(!personal.text.includes(oldExternal.code) && !personal.text.includes(newExternal.code),
      'F04_T09_real_API_same_email_excluded_from_personal_list');
    for (const id of [oldInternal, newExternal.ticketId]) {
      const ticket = (await pool.query('SELECT code FROM tickets WHERE id=$1', [id])).rows[0];
      check((await owner(`${management}/check-in`, { code: ticket.code, _csrf: token(await owner(management)) })).text.includes('Entrada liberada'),
        'check_in_real_channel_ticket');
    }
    const state = { eventId, fingerprint: await fingerprint(eventId) };
    await writeFile(statePath, JSON.stringify(state), { mode: 0o600 });
    console.log('Prepared private lifecycle fixture; identifiers, credentials and cookies omitted.');
  } else if (mode === 'verify') {
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    // Slow pending may naturally settle while the two seed builds run: compare immutable data separately.
    const current = await rows(state.eventId);
    check(current.length === 4 && current.filter((r) => r.price_paid_cents === 10000).length === 2
      && current.filter((r) => r.price_paid_cents === 15000).length === 2, 'seed_reruns_preserve_event_and_four_ticket_job_relations');
    check(current.filter((r) => r.checked_in).length === 2, 'seed_reruns_preserve_check_in_history');
    const counts = (await pool.query(`SELECT role,count(*)::int AS count FROM users WHERE email=ANY($1::text[]) GROUP BY role ORDER BY role`,
      [accounts.map((a) => a.email)])).rows;
    check(JSON.stringify(counts) === JSON.stringify([{ role: 'organizer', count: 2 }, { role: 'participant', count: 1 }]),
      'seed_exactly_two_organizers_one_participant');
    console.log('Seed role counts: organizer=2 participant=1; fixture tickets=4 jobs=4.');
  } else if (mode === 'secure') {
    const config = { ...loadConfig(), cookieSecure: true, trustProxy: true };
    const server = createServer(createApp({ config, database: pool }));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const browser = client(`http://127.0.0.1:${server.address().port}`, true);
      const first = await browser('/login');
      check(/;\s*HttpOnly/i.test(first.setCookie ?? '') && /;\s*SameSite=Lax/i.test(first.setCookie ?? '')
        && /;\s*Secure/i.test(first.setCookie ?? ''), 'F01_T03_secure_HttpOnly_SameSite_via_trusted_https_proxy');
      const account = accounts[2];
      const logged = await browser('/login', { _csrf: token(first), email: account.email, password: account.password });
      check(logged.status === 303 && logged.setCookie !== first.setCookie, 'secure_login_rotates_session');
      const loggedOut = await browser('/logout', { _csrf: token(await browser('/my/tickets')) });
      check(loggedOut.status === 303, 'secure_session_logout');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } else if (mode === 'restart-login') {
    for (const account of accounts) await login(account);
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    check((await rows(state.eventId)).length === 4, 'web_restart_preserves_fixture');
  } else if (mode === 'sql-rollback') {
    const organizerId = (await pool.query('SELECT id FROM users WHERE email=$1', [accounts[0].email])).rows[0].id;
    const events = new EventsService(new EventsRepository(pool));
    const event = await events.createDraft({ id: organizerId, role: 'organizer' }, {
      name: `Independent SQL rollback ${Date.now()}`, startsAt: new Date(Date.now() + 86400000).toISOString(),
      venue: 'Independent SQL Hall', capacity: 2, priceCents: 10000,
    });
    await events.publish({ id: organizerId, role: 'organizer' }, event.id);
    const service = new TicketingService(new TicketingRepository(pool));
    const suffix = Date.now().toString();
    const functionName = `independent_job_failure_${suffix}`;
    await pool.query(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND event_id='${event.id}'::uuid) THEN
          RAISE EXCEPTION 'independent_job_insert_failure' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END; $$;
      CREATE TRIGGER ${functionName} BEFORE INSERT ON payment_jobs FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
    const input = { eventId: event.id, channel: 'partner', buyerEmail: accounts[2].email, cardNumber: card('1') };
    try {
      let failed = false;
      try { await service.purchaseTicket(input); } catch (error) { failed = error.code === '23514'; }
      check(failed && (await rows(event.id)).length === 0
        && (await pool.query('SELECT count(*)::int AS count FROM tickets WHERE event_id=$1', [event.id])).rows[0].count === 0,
        'F03_T08_actual_SQL_job_insert_failure_rolls_back_ticket_and_job');
    } finally {
      await pool.query(`DROP TRIGGER ${functionName} ON payment_jobs; DROP FUNCTION ${functionName}()`);
    }
    const databases = [new pool.constructor({ connectionString: process.env.DATABASE_URL }), new pool.constructor({ connectionString: process.env.DATABASE_URL })];
    try {
      const purchases = await Promise.all(databases.map((database) => new TicketingService(new TicketingRepository(database)).purchaseTicket(input)));
      check(purchases.length === 2 && (await rows(event.id)).length === 2, 'F03_T04_capacity_two_two_independent_PG_pools_accept_exactly_two');
      let soldOut = false;
      try { await service.purchaseTicket(input); } catch (error) { soldOut = error.code === 'sold_out'; }
      check(soldOut && (await rows(event.id)).length === 2, 'F03_T04_third_reservation_sold_out_no_extra_job');
    } finally { await Promise.all(databases.map((database) => database.end())); }
    const priceEvent = await events.createDraft({ id: organizerId, role: 'organizer' }, {
      name: `Independent historical pending ${Date.now()}`, startsAt: new Date(Date.now() + 86400000).toISOString(),
      venue: 'Independent Price Hall', capacity: 2, priceCents: 10000,
    });
    await events.publish({ id: organizerId, role: 'organizer' }, priceEvent.id);
    const first = await service.purchaseTicket({ ...input, eventId: priceEvent.id });
    await service.editEvent({ organizerId, eventId: priceEvent.id, startsAt: priceEvent.startsAt, capacity: 2, priceCents: 15000 });
    const second = await service.purchaseTicket({ ...input, eventId: priceEvent.id });
    const pending = await rows(priceEvent.id);
    check(pending.every((r) => r.status === 'pending') && pending.find((r) => r.id === first.ticketId).price_paid_cents === 10000
      && pending.find((r) => r.id === second.ticketId).price_paid_cents === 15000, 'F03_T05_both_pending_preserve_old_and_new_prices');
    await until(async () => (await rows(priceEvent.id)).every((r) => r.status === 'confirmed'));
    const settled = await rows(priceEvent.id);
    check(settled.find((r) => r.id === first.ticketId).price_paid_cents === 10000
      && settled.find((r) => r.id === second.ticketId).price_paid_cents === 15000
      && (await service.getEventSalesSummary(priceEvent.id)).revenueCents === 25000,
      'F03_T05_after_real_settlement_historical_prices_and_revenue_unchanged');
  } else if (mode === 'session-prepare') {
    const buyer = await login(accounts[2]);
    await writeFile('/tmp/independent-session.json', JSON.stringify({ cookie: buyer.privateCookie() }), { mode: 0o600 });
    check(true, 'private_authenticated_cookie_saved_without_disclosure');
  } else if (mode === 'session-verify') {
    const state = JSON.parse(await readFile('/tmp/independent-session.json', 'utf8'));
    const response = await fetch(`${origin}/my/tickets`, { headers: { Cookie: state.cookie }, redirect: 'manual' });
    check(response.status === 200, 'F01_T03_old_cookie_authenticates_after_actual_web_process_restart');
  } else if (mode === 'preserved-after-up') {
    const count = (await pool.query(`SELECT count(*)::int AS count FROM tickets t JOIN events e ON e.id=t.event_id
      WHERE e.name LIKE 'Independent lifecycle%'`)).rows[0].count;
    check(count === 4, 'down_up_preserves_original_four_ticket_fixture_in_named_volume');
    for (const account of accounts) await login(account);
  } else if (mode === 'http-matrix') {
    const owner = await login(accounts[0]);
    const buyer = await login(accounts[2]);
    const terms = { name: `Independent HTTP matrix ${Date.now()}`, startsAt: new Date(Date.now() + 86400000).toISOString(), venue: 'Independent Matrix Hall', capacity: '6', price: '100.00' };
    const before = (await pool.query('SELECT count(*)::int AS count FROM events')).rows[0].count;
    for (const invalid of [{ name: '' }, { venue: '' }, { startsAt: '2020-01-01T00:00:00Z' },
      { startsAt: '2030-01-01T12:00:00' }, { startsAt: 'invalid' }, { capacity: '0' }, { capacity: '-1' },
      { capacity: '1.5' }, { price: '0' }, { price: '-1' }, { price: 'not-money' }, { price: '10.501' }]) {
      check((await owner('/organizer/events', { ...terms, ...invalid, _csrf: token(await owner('/organizer/events/new')) })).status === 422,
        'F02_01_each_invalid_form_rejected_without_partial_event');
    }
    check((await pool.query('SELECT count(*)::int AS count FROM events')).rows[0].count === before,
      'F02_01_all_twelve_invalid_HTTP_forms_leave_event_count_unchanged');
    const created = await owner('/organizer/events', { ...terms, _csrf: token(await owner('/organizer/events/new')) });
    check(created.status === 303, 'matrix_event_created');
    const eventId = created.location.split('/').at(-1);
    const management = `/organizer/events/${eventId}`;
    await owner(`${management}/publish`, { _csrf: token(await owner(management)) });
    const internal = await buyer(`/events/${eventId}/purchases`, {
      _csrf: token(await buyer(`/events/${eventId}/purchases/new`)), cardNumber: card('1'),
    });
    check(internal.status === 303, 'matrix_internal_HTTP_purchase');
    const internalId = internal.location.split('/').at(-1);
    await until(async () => (await rows(eventId)).find((r) => r.id === internalId)?.status === 'confirmed');
    const lookup = await client()(`/api/partner/tickets/${internalId}`, undefined, true);
    check(lookup.status === 200 && Object.keys(JSON.parse(lookup.text)).sort().join(',') === 'checkedIn,code,eventId,status,ticketId',
      'C_27_internal_HTTP_purchase_lookup_exact_external_projection');
    const internalCode = JSON.parse(lookup.text).code;
    check((await owner(`${management}/check-in`, { _csrf: token(await owner(management)), code: internalCode })).text.includes('Entrada liberada'),
      'matrix_internal_check_in');
    await owner(`${management}/edit`, { ...terms, price: '150.00', _csrf: token(await owner(management)) });
    const tickets = [];
    for (const suffix of ['1', '3', '2']) {
      const response = await client()(`/api/partner/events/${eventId}/purchases`, { buyerEmail: accounts[2].email, cardNumber: card(suffix) }, true);
      check(response.status === 202, 'matrix_external_HTTP_purchase');
      tickets.push(JSON.parse(response.text));
    }
    await until(async () => {
      const current = await rows(eventId);
      return current.find((r) => r.id === tickets[0].ticketId)?.status === 'confirmed'
        && current.find((r) => r.id === tickets[2].ticketId)?.status === 'declined';
    });
    const page = await owner(management);
    const expected = { Confirmados: '2', Pendentes: '1', 'Check-ins': '1', 'Vagas disponíveis': '3', Estornados: '0' };
    check(Object.entries(expected).every(([key, value]) => page.text.includes(`<dt>${key}</dt><dd>${value}</dd>`))
      && /<dt>Receita<\/dt><dd>R\$\s*250,00<\/dd>/.test(page.text),
      'CT_F06_06_real_HTTP_both_channels_dashboard_2_1_1_3_revenue250_refunded0');
    const personal = await buyer('/my/tickets');
    check(personal.text.includes(internalCode) && tickets.every((t) => !personal.text.includes(t.code)),
      'C_29_same_email_real_partner_codes_not_in_personal_list');
    for (const variant of ['absent', 'empty', 'wrong']) {
      const headers = { 'Content-Type': 'application/json' };
      if (variant !== 'absent') headers['X-Api-Key'] = variant === 'empty' ? '' : 'independent-invalid';
      const response = await fetch(`${origin}/api/partner/events/${eventId}/purchases`, {
        method: 'POST', headers, body: JSON.stringify({ buyerEmail: accounts[2].email, cardNumber: card('1') }),
      });
      check(response.status === 401 && await response.text() === '{"error":"unauthorized"}',
        `C_02_C_05_valid_payload_${variant}_key_denied_without_parsing`);
    }
    check((await rows(eventId)).length === 4, 'auth_denials_create_no_extra_ticket_or_job');
    check((await owner(`${management}/cancel`, { _csrf: token(await owner(management)) })).status === 303,
      'matrix_cancel_real_HTTP');
    const canceled = await owner(management);
    check(['Confirmados', 'Pendentes', 'Check-ins', 'Vagas disponíveis'].every((key) => canceled.text.includes(`<dt>${key}</dt><dd>0</dd>`))
      && canceled.text.includes('<dt>Estornados</dt><dd>2</dd>') && /<dt>Receita<\/dt><dd>R\$\s*0,00<\/dd>/.test(canceled.text),
      'CT_F06_06_canceled_HTTP_dashboard_all_zero_except_two_refunds');
    const history = JSON.parse((await client()(`/api/partner/tickets/${internalId}`, undefined, true)).text);
    check(history.status === 'refunded' && history.checkedIn === true, 'refunded_internal_HTTP_ticket_retains_check_in_history');
  } else if (mode === 'slow-prepare') {
    const organizerId = (await pool.query('SELECT id FROM users WHERE email=$1', [accounts[0].email])).rows[0].id;
    const events = new EventsService(new EventsRepository(pool));
    const event = await events.createDraft({ id: organizerId, role: 'organizer' }, {
      name: `Independent slow recovery ${Date.now()}`, startsAt: new Date(Date.now() + 86400000).toISOString(),
      venue: 'Independent Recovery Hall', capacity: 5, priceCents: 10000,
    });
    await events.publish({ id: organizerId, role: 'organizer' }, event.id);
    const ticket = await new TicketingService(new TicketingRepository(pool)).purchaseTicket({
      eventId: event.id, channel: 'partner', buyerEmail: accounts[2].email, cardNumber: card('3'),
    });
    check((await rows(event.id))[0].status === 'pending', 'slow_standard_job_pending_before_worker_stop');
    await writeFile('/tmp/independent-slow-state.json', JSON.stringify({ eventId: event.id, ticketId: ticket.ticketId }), { mode: 0o600 });
  } else if (mode === 'slow-due') {
    const state = JSON.parse(await readFile('/tmp/independent-slow-state.json', 'utf8'));
    await until(async () => (await pool.query(`SELECT due_at <= clock_timestamp() AS due FROM payment_jobs WHERE ticket_id=$1`,
      [state.ticketId])).rows[0].due, 40000);
    const current = (await rows(state.eventId))[0];
    check(current.status === 'pending' && current.job_state === 'pending', 'slow_job_stays_persisted_pending_past_due_with_worker_offline');
  } else if (mode === 'slow-verify') {
    const state = JSON.parse(await readFile('/tmp/independent-slow-state.json', 'utf8'));
    await until(async () => (await rows(state.eventId))[0].status === 'confirmed');
    const current = await rows(state.eventId);
    check(current.length === 1 && current[0].status === 'confirmed' && current[0].job_state === 'completed',
      'F03_T25_actual_worker_process_restart_recovers_standard_slow_job_once');
    check(await new PaymentWorker(new TicketingRepository(pool)).processDueJobs(state.eventId) === 0,
      'post_restart_redelivery_noop');
  } else if (mode === 'controlled') {
    const organizerId = (await pool.query('SELECT id FROM users WHERE email=$1', [accounts[0].email])).rows[0].id;
    const metrics = new TicketingMetrics();
    const repository = new TicketingRepository(pool, metrics);
    const service = new TicketingService(repository, { metrics });
    const events = new EventsService(new EventsRepository(pool));
    const event = await events.createDraft({ id: organizerId, role: 'organizer' }, {
      name: `Independent controlled ${Date.now()}`, startsAt: new Date(Date.now() + 86400000).toISOString(),
      venue: 'Independent Hall', capacity: 8, priceCents: 10000,
    });
    await events.publish({ id: organizerId, role: 'organizer' }, event.id);
    const confirmed = await service.purchaseTicket({ eventId: event.id, channel: 'partner', buyerEmail: accounts[2].email, cardNumber: card('1') });
    const worker = new PaymentWorker(repository, { eventIdFilter: event.id, metrics });
    worker.start();
    await until(async () => (await service.getTicket(confirmed.ticketId)).status === 'confirmed');
    await worker.stop();
    let releaseEdit;
    let editLocked;
    const held = new Promise((resolve) => { editLocked = resolve; });
    const release = new Promise((resolve) => { releaseEdit = resolve; });
    let blockerPid;
    const controlledRepo = new Proxy(repository, {
      get(target, prop) {
        if (prop === 'findEventForUpdate') return async (database, id, operation) => {
          const found = await target.findEventForUpdate(database, id, operation);
          if (operation === 'edit' && id === event.id) {
            blockerPid = (await database.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
            editLocked();
            await release;
          }
          return found;
        };
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const edit = new TicketingService(controlledRepo, { metrics }).editEvent({
      organizerId, eventId: event.id, startsAt: event.startsAt, capacity: 9, priceCents: 15000,
    });
    await held;
    const purchase = service.purchaseTicket({ eventId: event.id, channel: 'partner', buyerEmail: accounts[2].email, cardNumber: card('9999') });
    const checkIn = service.checkInTicket({ eventId: event.id, code: confirmed.code });
    try {
      await until(async () => (await pool.query(`WITH RECURSIVE blocked AS (
        SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))
        UNION SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid))
        ) SELECT count(DISTINCT pid)::int AS count FROM blocked`, [blockerPid])).rows[0].count >= 2);
      check(true, 'F03_T19_two_distinct_PG_waiters_purchase_and_checkin_blocked_behind_edit_event_lock');
    } finally { releaseEdit(); }
    const [, bought, admitted] = await Promise.all([edit, purchase, checkIn]);
    check(bought.pricePaidCents === 15000 && admitted.result === 'Entrada liberada',
      'F03_T19_three_parallel_transactions_finish_with_new_price_and_single_checkin');
    worker.start();
    await until(async () => (await service.getTicket(bought.ticketId)).status === 'declined');
    await worker.stop();
    check(true, 'F03_T22_other_suffix_declines_with_real_default_gateway');

    let snapshotRead;
    let releaseSnapshot;
    const snapshotReady = new Promise((resolve) => { snapshotRead = resolve; });
    const snapshotRelease = new Promise((resolve) => { releaseSnapshot = resolve; });
    let aggregateCount = 0;
    const snapshotDatabase = new Proxy(pool, {
      get(target, prop) {
        if (prop === 'query') return async (...args) => {
          const result = await target.query(...args);
          if (typeof args[0] === 'string' && args[0].includes('WHERE e.organizer_id = $1 AND e.id = $2')) {
            aggregateCount += 1;
            snapshotRead();
            await snapshotRelease;
          }
          return result;
        };
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const server = createServer(createApp({ database: snapshotDatabase }));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const owner = await login(accounts[0], client(`http://127.0.0.1:${server.address().port}`));
      const reading = owner(`/organizer/events/${event.id}`);
      await snapshotReady;
      await service.editEvent({ organizerId, eventId: event.id, startsAt: event.startsAt, capacity: 10, priceCents: 20000 });
      releaseSnapshot();
      const oldPage = await reading;
      check(oldPage.status === 200 && aggregateCount === 1 && oldPage.text.includes('value="9"')
        && oldPage.text.includes('<dt>Vagas disponíveis</dt><dd>8</dd>'),
        'CT_F06_06_controlled_concurrent_edit_returns_one_old_coherent_HTTP_snapshot');
      const fresh = await service.getOwnedEventSalesSnapshot(organizerId, event.id);
      check(fresh.event.capacity === 10 && fresh.summary.availableSeats === 9,
        'next_snapshot_observes_committed_new_capacity_and_matching_seats');
    } finally {
      releaseSnapshot();
      await new Promise((resolve) => server.close(resolve));
    }
    // Hold a selected candidate, terminalize atomically, then resume to observe stale metric.
    const due = await service.purchaseTicket({ eventId: event.id, channel: 'partner', buyerEmail: accounts[2].email, cardNumber: card('1') });
    await until(async () => (await pool.query('SELECT due_at <= clock_timestamp() AS due FROM payment_jobs WHERE ticket_id=$1', [due.ticketId])).rows[0].due);
    let selected;
    let releaseCandidate;
    const selectedBarrier = new Promise((resolve) => { selected = resolve; });
    const candidateBarrier = new Promise((resolve) => { releaseCandidate = resolve; });
    const staleWorker = new PaymentWorker(repository, { metrics, beforeProcessCandidate: async () => { selected(); await candidateBarrier; } });
    const processing = staleWorker.processDueJobs(event.id);
    await selectedBarrier;
    await service.cancelEvent({ organizerId, eventId: event.id });
    releaseCandidate();
    check(await processing === 0, 'selected_candidate_stays_terminal_after_cancellation');
    const series = metrics.snapshot();
    check(series.some((m) => m.name === 'payment_job_stale_candidate_total' && m.value > 0)
      && !series.some((m) => m.name === 'ticket_occupancy_limit_violation_total' && m.value > 0),
      'F03_T29_runtime_stale_metric_and_no_normal_flow_occupancy_violation');
    console.log('Controlled probes used real READ COMMITTED transactions; no timing acceleration or direct business-state updates.');
  } else {
    throw new Error('unknown_probe_mode');
  }
} catch (error) {
  console.error(`FAIL ${/^[A-Za-z0-9_]+$/.test(error.message) ? error.message : 'probe_failure_details_suppressed'}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}