'use strict';

// Onglet EVSEs d'une borne 2.0.1 : l'état suit les StatusNotification sans recharger la page,
// et passe à « Inconnu » quand la borne se déconnecte (même règle que l'onglet Connecteurs).

const { RPCClient } = require('ocpp-rpc');
const { test, expect } = require('./fixtures');

const OCPP_ENDPOINT = 'ws://localhost:9099';

async function apiCall(page, method, url, data) {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === 'XSRF-TOKEN')?.value ?? '';
  const resp = await page.request.fetch('/api' + url, {
    method,
    headers: { 'x-xsrf-token': csrf, 'content-type': 'application/json' },
    data: data ? JSON.stringify(data) : undefined,
  });
  const text = await resp.text();
  return { status: resp.status(), body: text ? JSON.parse(text) : null };
}

test('onglet EVSEs : état actualisé en direct, inconnu hors ligne', async ({
  loggedInPage: page,
}) => {
  const suffix = Date.now();
  const identity = `E2EEVSE-${suffix}`;
  const site = await apiCall(page, 'POST', '/sites', { name: `E2EEvse${suffix}`, address: '' });
  expect(site.status).toBe(201);
  const cp = await apiCall(page, 'POST', '/chargepoints', {
    identity,
    name: `Borne EVSE ${suffix}`,
    mode: 3,
    site_id: site.body.id,
  });
  expect(cp.status).toBeLessThan(300);

  const cli = new RPCClient({
    endpoint: OCPP_ENDPOINT,
    identity,
    protocols: ['ocpp2.0.1'],
    strictMode: false,
  });
  cli.handle(() => ({ status: 'Accepted' }));
  await cli.connect();
  let connected = true;
  const status = (connectorStatus) =>
    cli.call('StatusNotification', {
      timestamp: new Date().toISOString(),
      connectorStatus,
      evseId: 1,
      connectorId: 1,
    });
  try {
    await status('Available');
    await page.evaluate((id) => showChargepointDetail(id, 'evses'), cp.body.id);
    const badge = page.locator('#evsesTableContainer tbody tr').first().locator('.badge');
    await expect(badge).toHaveText('Available', { timeout: 10000 });

    // Changement d'état physique : badge mis à jour sans recharger la page
    await status('Occupied');
    await expect(badge).not.toHaveText('Available', { timeout: 10000 });

    // Borne déconnectée : état inconnu
    await cli.close();
    connected = false;
    await expect(badge).toHaveText(/Inconnu|Unknown/, { timeout: 15000 });
  } finally {
    if (connected) await cli.close();
  }
});
