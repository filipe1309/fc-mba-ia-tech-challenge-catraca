import ejs from 'ejs';
import type { EventRecord, PublicEvent } from './events.types.js';

const publicListTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Events · Catraca</title></head>
<body><main><h1>Events</h1><ul><% for (const event of events) { %>
<li><a href="/events/<%= event.id %>"><%= event.name %></a> — <%= event.venue %> — <time datetime="<%= event.startsAt %>"><%= event.startsAt %></time> — <%= event.priceCents %> cents</li>
<% } %></ul></main></body></html>`;

const ownedListTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Your events · Catraca</title></head>
<body><main><h1>Your events</h1><p><a href="/organizer/events/new">Create event</a></p><ul><% for (const event of events) { %>
<li><a href="/organizer/events/<%= event.id %>"><%= event.name %></a> — <%= event.status %> — <%= event.venue %> — <time datetime="<%= event.startsAt %>"><%= event.startsAt %></time></li>
<% } %></ul></main></body></html>`;

const createFormTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Create event · Catraca</title></head>
<body><main><h1>Create event</h1><% if (error) { %><p role="alert"><%= error %></p><% } %>
<form method="post" action="/organizer/events">
<input type="hidden" name="_csrf" value="<%= csrfToken %>">
<label for="name">Name</label><input id="name" name="name" maxlength="120" required aria-invalid="<%= errorField === 'name' %>" value="<%= values.name ?? '' %>"><% if (errorField === 'name') { %><small data-error-for="name"><%= error %></small><% } %>
<label for="startsAt">Start date and time (ISO-8601 with offset)</label><input id="startsAt" name="startsAt" type="text" placeholder="2027-01-01T12:00:00-03:00" required aria-invalid="<%= errorField === 'startsAt' %>" value="<%= values.startsAt ?? '' %>"><% if (errorField === 'startsAt') { %><small data-error-for="startsAt"><%= error %></small><% } %>
<label for="venue">Venue</label><input id="venue" name="venue" maxlength="200" required aria-invalid="<%= errorField === 'venue' %>" value="<%= values.venue ?? '' %>"><% if (errorField === 'venue') { %><small data-error-for="venue"><%= error %></small><% } %>
<label for="capacity">Capacity</label><input id="capacity" name="capacity" type="number" min="1" step="1" required aria-invalid="<%= errorField === 'capacity' %>" value="<%= values.capacity ?? '' %>"><% if (errorField === 'capacity') { %><small data-error-for="capacity"><%= error %></small><% } %>
<label for="price">Price in reais</label><input id="price" name="price" inputmode="decimal" placeholder="100.00" required aria-invalid="<%= errorField === 'price' %>" value="<%= values.price ?? '' %>"><% if (errorField === 'price') { %><small data-error-for="price"><%= error %></small><% } %>
<button type="submit">Save draft</button></form></main></body></html>`;

const ownedDetailTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title><%= event.name %> · Catraca</title></head>
<body><main><h1><%= event.name %></h1><p>Status: <%= event.status %></p><p><%= event.venue %></p><p><time datetime="<%= event.startsAt %>"><%= event.startsAt %></time></p><p>Capacity: <%= event.capacity %></p><p>Price: <%= event.priceCents %> cents</p>
<% if (event.status === 'draft') { %><form method="post" action="/organizer/events/<%= event.id %>/publish"><input type="hidden" name="_csrf" value="<%= csrfToken %>"><button type="submit">Publish event</button></form><% } %>
</main></body></html>`;

const publicDetailTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title><%= event.name %> · Catraca</title></head>
<body><main><h1><%= event.name %></h1><p><%= event.venue %></p><p><time datetime="<%= event.startsAt %>"><%= event.startsAt %></time></p><p>Price: <%= event.priceCents %> cents</p></main></body></html>`;

const errorTemplate = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title><%= title %></title></head><body><main><h1><%= title %></h1><p role="alert"><%= message %></p></main></body></html>`;

export function renderPublicEventList(events: readonly PublicEvent[]): string {
  return ejs.render(publicListTemplate, { events });
}

export function renderOwnedEventList(events: readonly EventRecord[]): string {
  return ejs.render(ownedListTemplate, { events });
}

export function renderCreateEventForm(
  csrfToken: string,
  values: Record<string, unknown> = {},
  errorCode = '',
): string {
  const validation: Record<string, { field: string; message: string }> = {
    invalid_name: { field: 'name', message: 'Name must be present and 120 characters or fewer.' },
    invalid_starts_at: { field: 'startsAt', message: 'Enter a valid ISO-8601 start date with an explicit UTC offset.' },
    starts_at_not_future: { field: 'startsAt', message: 'Start date must be in the future.' },
    invalid_venue: { field: 'venue', message: 'Venue must be present and 200 characters or fewer.' },
    invalid_capacity: { field: 'capacity', message: 'Capacity must be a whole number greater than zero.' },
    invalid_price: { field: 'price', message: 'Price must be a positive amount with at most two decimal places.' },
  };
  const issue = validation[errorCode];
  return ejs.render(createFormTemplate, {
    csrfToken,
    values,
    errorField: issue?.field ?? '',
    error: issue?.message ?? '',
  });
}

export function renderOwnedEvent(event: EventRecord, csrfToken: string): string {
  return ejs.render(ownedDetailTemplate, { event, csrfToken });
}

export function renderPublicEvent(event: PublicEvent): string {
  return ejs.render(publicDetailTemplate, { event });
}

export function renderEventError(title: string, message: string): string {
  return ejs.render(errorTemplate, { title, message });
}
