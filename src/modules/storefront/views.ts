import ejs from 'ejs';
import type { ParticipantTicket, StorefrontEvent } from './storefront-service.js';

const eventsTemplate = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Eventos · Catraca</title></head>
<body><header><a href="/" aria-label="Catraca início">Catraca</a> <a href="/my/tickets">Meus ingressos</a> <a href="/participants/new">Criar conta</a> <a href="/login">Entrar</a></header>
<main><h1>Eventos disponíveis</h1><% if (events.length === 0) { %><p>Nenhum evento disponível.</p><% } %>
<ul><% for (const event of events) { %><li><article><h2><%= event.name %></h2><p><time datetime="<%= event.startsAt %>"><%= event.startsAt %></time></p><p><%= event.venue %></p><p>R$ <%= (event.priceCents / 100).toFixed(2) %></p>
<% if (event.availableSeats === 0) { %><p>Ingressos esgotados</p><% } else { %><p>Vagas disponíveis: <%= event.availableSeats %></p><a href="/events/<%= event.id %>/purchases/new">Comprar 1 ingresso</a><% } %></article></li><% } %></ul></main></body></html>`;

const registrationTemplate = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Criar conta · Catraca</title></head>
<body><main><a href="/">Voltar aos eventos</a><h1>Criar conta de participante</h1><% if (error) { %><p role="alert"><%= error %></p><% } %>
<form method="post" action="/participants"><input type="hidden" name="_csrf" value="<%= csrfToken %>">
<label for="name">Nome</label><input id="name" name="name" autocomplete="name" required maxlength="120">
<label for="email">E-mail</label><input id="email" name="email" type="email" autocomplete="email" required>
<label for="password">Senha</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="12" required>
<button type="submit">Criar conta</button></form><a href="/login">Entrar</a></main></body></html>`;

const purchaseTemplate = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Comprar ingresso · Catraca</title></head>
<body><main><a href="/">Voltar aos eventos</a><h1><%= event.name %></h1><p><%= event.venue %></p><p>R$ <%= (event.priceCents / 100).toFixed(2) %></p>
<% if (error) { %><p role="alert"><%= error %></p><% } %>
<% if (event.availableSeats === 0) { %><p>Ingressos esgotados</p><% } else { %><form method="post" action="/events/<%= event.id %>/purchases"><input type="hidden" name="_csrf" value="<%= csrfToken %>"><label for="cardNumber">Número do cartão</label><input id="cardNumber" name="cardNumber" inputmode="numeric" autocomplete="cc-number" required maxlength="16"><button type="submit">Comprar 1 ingresso</button></form><% } %></main></body></html>`;

const ticketsTemplate = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Meus ingressos · Catraca</title></head>
<body><main><a href="/">Voltar aos eventos</a><h1>Meus ingressos</h1><form method="post" action="/logout"><input type="hidden" name="_csrf" value="<%= csrfToken %>"><button type="submit">Sair</button></form><% if (tickets.length === 0) { %><p>Você ainda não possui ingressos.</p><% } %>
<ul><% for (const ticket of tickets) { %><li><article><h2><%= ticket.eventName %></h2><p><time datetime="<%= ticket.eventStartsAt %>"><%= ticket.eventStartsAt %></time></p><p>Status: <%= ticket.label %></p><p>Código: <%= ticket.code %></p></article></li><% } %></ul></main></body></html>`;

const purchaseResultTemplate = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Ingresso · Catraca</title></head>
<body><main><a href="/my/tickets">Meus ingressos</a><h1><%= ticket.eventName %></h1><p>Status: <%= ticket.label %></p><p>Código: <%= ticket.code %></p><p>Recarregue esta página para consultar o estado atualizado.</p></main></body></html>`;

export function renderEvents(events: readonly StorefrontEvent[]): string {
  return ejs.render(eventsTemplate, { events });
}

export function renderRegistrationForm(csrfToken: string, error = ''): string {
  return ejs.render(registrationTemplate, { csrfToken, error });
}

export function renderPurchaseForm(event: StorefrontEvent, csrfToken: string, error = ''): string {
  return ejs.render(purchaseTemplate, { event, csrfToken, error });
}

export function renderParticipantTickets(tickets: readonly ParticipantTicket[], csrfToken: string): string {
  return ejs.render(ticketsTemplate, { tickets, csrfToken });
}

export function renderPurchaseResult(ticket: ParticipantTicket): string {
  return ejs.render(purchaseResultTemplate, { ticket });
}