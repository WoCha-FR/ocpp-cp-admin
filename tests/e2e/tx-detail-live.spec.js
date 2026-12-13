'use strict';

// Détail d'une session en cours actualisé en direct : un relevé (MeterValues) ou la fin de la
// session (StopTransaction) mettent à jour la page sans rechargement ; les événements d'une autre
// session ne la touchent pas, et la barre garde ses boutons.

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

function meterValues(transactionId, connectorId, wh) {
  return {
    connectorId,
    transactionId,
    meterValue: [
      {
        timestamp: new Date().toISOString(),
        sampledValue: [{ value: String(wh), measurand: 'Energy.Active.Import.Register', unit: 'Wh' }],
      },
    ],
  };
}

test('détail d’une session en cours : relevés et fin affichés en direct', async ({
  loggedInPage: page,
}) => {
  const suffix = Date.now();
  const identity = `E2ELIVE-${suffix}`;
  const site = await apiCall(page, 'POST', '/sites', { name: `E2ELive${suffix}`, address: '' });
  expect(site.status).toBe(201);
  const cp = await apiCall(page, 'POST', '/chargepoints', {
    identity,
    name: `Borne direct ${suffix}`,
    mode: 3,
    site_id: site.body.id,
  });
  expect(cp.status).toBeLessThan(300);

  const cli = new RPCClient({
    endpoint: OCPP_ENDPOINT,
    identity,
    protocols: ['ocpp1.6'],
    strictMode: false,
  });
  cli.handle('GetConfiguration', () => ({ configurationKey: [], unknownKey: [] }));
  cli.handle(() => ({ status: 'Accepted' }));
  await cli.connect();
  try {
    await cli.call('BootNotification', { chargePointVendor: 'E2E', chargePointModel: 'SIM' });
    const startedAt = new Date(Date.now() - 600 * 1000).toISOString();
    const a = await cli.call('StartTransaction', {
      connectorId: 1,
      idTag: 'LIVEA',
      meterStart: 1000,
      timestamp: startedAt,
    });
    const b = await cli.call('StartTransaction', {
      connectorId: 2,
      idTag: 'LIVEB',
      meterStart: 0,
      timestamp: startedAt,
    });
    await cli.call('MeterValues', meterValues(a.transactionId, 1, 2000));

    const list = await apiCall(page, 'GET', `/transactions?site_id=${site.body.id}&limit=all`);
    const rowA = list.body.data.find((t) => String(t.transaction_id) === String(a.transactionId));

    await page.evaluate((id) => showTransactionDetail(id, 'transactions'), rowA.id);
    const content = page.locator('#pageContent .detail-sections');
    await expect(content).toContainText('1.00 kWh', { timeout: 10000 });
    const closeBtn = page.locator('#topbarActions [data-onclick*="closeTransactionManually"]');
    await expect(closeBtn).toBeVisible();

    // Relevé d'une AUTRE session : la page n'est pas rechargée
    let reloads = 0;
    page.on('request', (r) => {
      if (r.url().endsWith(`/api/transactions/${rowA.id}/values`)) reloads++;
    });
    await cli.call('MeterValues', meterValues(b.transactionId, 2, 5000));
    await page.waitForTimeout(2000);
    expect(reloads).toBe(0);

    // Relevé de la session affichée : énergie à jour, boutons conservés
    await cli.call('MeterValues', meterValues(a.transactionId, 1, 4000));
    await expect(content).toContainText('3.00 kWh', { timeout: 10000 });
    await expect(closeBtn).toBeVisible();

    // Fin de la session affichée : statut Terminée, plus de bouton de clôture manuelle
    await cli.call('StopTransaction', {
      transactionId: a.transactionId,
      meterStop: 5000,
      timestamp: new Date().toISOString(),
      reason: 'Local',
    });
    await expect(content).toContainText('4.00 kWh', { timeout: 10000 });
    await expect(content).toContainText(/Terminée|Completed/);
    await expect(closeBtn).toHaveCount(0);

    await cli.call('StopTransaction', {
      transactionId: b.transactionId,
      meterStop: 5000,
      timestamp: new Date().toISOString(),
      reason: 'Local',
    });
  } finally {
    await cli.close();
  }
});
