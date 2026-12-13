'use strict';

const express = require('express');
const request = require('supertest');
const { createRateLimiters, clientIpKey } = require('../../src/rateLimits');

// Application minimale : X-Test-IP simule l'adresse du client, X-Test-Auth une session ouverte
function buildApp() {
  const limiters = createRateLimiters();
  const app = express();
  app.use((req, res, next) => {
    Object.defineProperty(req, 'ip', { value: req.get('x-test-ip') || '203.0.113.1' });
    req.isAuthenticated = () => req.get('x-test-auth') === '1';
    next();
  });
  app.use(limiters.api);
  app.post('/login', limiters.login, (req, res) =>
    req.get('x-test-ok') === '1'
      ? res.json({ ok: true })
      : res.status(401).json({ error: 'ERR_INVALID_AUTH' })
  );
  app.post('/forgot', limiters.forgotPassword, (req, res) => res.json({ ok: true }));
  app.post('/test-email', limiters.testEmail, (req, res) => res.json({ ok: true }));
  app.get('/data', (req, res) => res.json({ ok: true }));
  return app;
}

async function statuses(app, n, build) {
  const out = [];
  for (let i = 0; i < n; i++) out.push((await build(request(app))).status);
  return out;
}

describe('rateLimits', () => {
  it('clientIpKey uses the client address, IPv6 grouped by /56', () => {
    expect(clientIpKey({ ip: '203.0.113.7' })).toBe('203.0.113.7');
    expect(clientIpKey({ ip: '::ffff:203.0.113.7' })).toBe('203.0.113.7');
    expect(clientIpKey({ ip: '2001:db8:1:2a00::1' })).toBe(
      clientIpKey({ ip: '2001:db8:1:2aff::9' })
    );
    expect(typeof clientIpKey({ ip: '2001:db8::1' })).toBe('string');
  });

  it('blocks failed logins after 10 per address, other addresses unaffected', async () => {
    const app = buildApp();
    const codes = await statuses(app, 11, (r) => r.post('/login'));
    expect(codes.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(codes[10]).toBe(429);
    const blocked = await request(app).post('/login');
    expect(blocked.body).toEqual({ error: 'ERR_TOO_MANY_REQUESTS' });
    expect((await request(app).post('/login').set('x-test-ip', '198.51.100.9')).status).toBe(401);
  });

  it('does not count successful logins', async () => {
    const app = buildApp();
    const codes = await statuses(app, 15, (r) => r.post('/login').set('x-test-ok', '1'));
    expect(codes).toEqual(Array(15).fill(200));
  });

  it('limits forgot-password to 5 requests per address', async () => {
    const codes = await statuses(buildApp(), 6, (r) => r.post('/forgot'));
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it('limits test emails to 5 per address, authenticated session included', async () => {
    const codes = await statuses(buildApp(), 6, (r) =>
      r.post('/test-email').set('x-test-auth', '1')
    );
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it('limits unauthenticated API requests to 300 per minute, not authenticated ones', async () => {
    const app = buildApp();
    const anon = await statuses(app, 301, (r) => r.get('/data'));
    expect(anon.filter((c) => c === 200)).toHaveLength(300);
    expect(anon[300]).toBe(429);
    const authed = await statuses(app, 120, (r) => r.get('/data').set('x-test-auth', '1'));
    expect(authed.every((c) => c === 200)).toBe(true);
  });
});
