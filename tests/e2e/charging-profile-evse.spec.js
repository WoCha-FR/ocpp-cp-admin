'use strict';

// Profils de charge : la cible est un EVSE en 2.0.1 (envoyée comme evseId), un connecteur en 1.6.
// Deux EVSE ont chacun leur connecteur n° 1 : une liste de connecteurs ne permettait pas de viser
// l'EVSE 2 (CONF-11).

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

async function createChargepoint(page, identity, suffix) {
  const site = await apiCall(page, 'POST', '/sites', { name: `E2EProf${identity}`, address: '' });
  expect(site.status).toBe(201);
  const cp = await apiCall(page, 'POST', '/chargepoints', {
    identity,
    name: `Borne profils ${suffix}`,
    mode: 3,
    site_id: site.body.id,
  });
  expect(cp.status).toBeLessThan(300);
  return cp.body.id;
}

async function openCreateProfileModal(page, cpId) {
  await page.evaluate((id) => showChargepointDetail(id, 'profiles'), cpId);
  const newBtn = page.locator('#detailTabContent [data-onclick^="showCreateProfileModal"]');
  await expect(newBtn).toBeVisible({ timeout: 10000 });
  await newBtn.click();
  await page.locator('#cp_purpose').selectOption('TxDefaultProfile');
  return page.locator('#cp_connector');
}

test('profil de charge 2.0.1 : choix de l’EVSE, envoyé comme evseId', async ({
  loggedInPage: page,
}) => {
  const suffix = Date.now();
  const identity = `E2EPROF201-${suffix}`;
  const cpId = await createChargepoint(page, identity, suffix);

  const received = [];
  const cli = new RPCClient({
    endpoint: OCPP_ENDPOINT,
    identity,
    protocols: ['ocpp2.0.1'],
    strictMode: false,
  });
  cli.handle('SetChargingProfile', ({ params }) => {
    received.push(params);
    return { status: 'Accepted' };
  });
  cli.handle(() => ({ status: 'Accepted' }));
  await cli.connect();
  try {
    for (const evseId of [1, 2]) {
      await cli.call('StatusNotification', {
        timestamp: new Date().toISOString(),
        connectorStatus: 'Available',
        evseId,
        connectorId: 1,
      });
    }

    const select = await openCreateProfileModal(page, cpId);
    await expect(page.locator('#cp_connector_row label')).toHaveText('EVSE');
    const options = await select
      .locator('option')
      .evaluateAll((els) => els.map((o) => ({ value: o.value, text: o.textContent.trim() })));
    expect(options.map((o) => o.value)).toEqual(['0', '1', '2']);
    expect(options[1].text).toBe('EVSE 1');
    expect(options[2].text).toBe('EVSE 2');

    await select.selectOption('2');
    await page.locator('#cp_periods_container .period-limit').first().fill('4000');
    await page.locator('.modal-actions [data-onclick*="submitCreateProfile"]').click();
    await expect.poll(() => received.length, { timeout: 10000 }).toBe(1);
    expect(received[0].evseId).toBe(2);
  } finally {
    await cli.close();
  }
});

test('profil de charge 1.6 : la liste reste celle des connecteurs', async ({
  loggedInPage: page,
}) => {
  const suffix = Date.now();
  const identity = `E2EPROF16-${suffix}`;
  const cpId = await createChargepoint(page, identity, suffix);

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
    for (const connectorId of [1, 2]) {
      await cli.call('StatusNotification', {
        connectorId,
        errorCode: 'NoError',
        status: 'Available',
      });
    }
    const select = await openCreateProfileModal(page, cpId);
    await expect(page.locator('#cp_connector_row label')).toHaveText(/Connecteur|Connector/);
    const values = await select.locator('option').evaluateAll((els) => els.map((o) => o.value));
    expect(values).toEqual(['0', '1', '2']);
  } finally {
    await cli.close();
  }
});
