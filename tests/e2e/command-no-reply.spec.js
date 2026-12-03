'use strict';

// Une commande sans réponse (borne muette) ne bloque pas les commandes vers les autres bornes.
// Avant correctif, withBtn verrouillait document (event.currentTarget de l'écouteur délégué) :
// tout autre clic s'arrêtait en silence pendant toute l'attente (CONF-22).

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

async function connectChargepoint(page, siteId, identity, onReset) {
  const cp = await apiCall(page, 'POST', '/chargepoints', {
    identity,
    name: identity,
    mode: 3,
    site_id: siteId,
  });
  expect(cp.status).toBeLessThan(300);
  const cli = new RPCClient({
    endpoint: OCPP_ENDPOINT,
    identity,
    protocols: ['ocpp1.6'],
    strictMode: false,
  });
  cli.handle('GetConfiguration', () => ({ configurationKey: [], unknownKey: [] }));
  cli.handle('Reset', onReset);
  cli.handle(() => ({ status: 'Accepted' }));
  await cli.connect();
  return { id: cp.body.id, cli };
}

const softReset = (page) =>
  page.locator(`#detailTabContent [data-onclick*="'Reset',{type:'Soft'}"]`);

test('une borne qui ne répond pas ne bloque pas les commandes vers une autre borne', async ({
  loggedInPage: page,
}) => {
  const suffix = Date.now();
  const site = await apiCall(page, 'POST', '/sites', { name: `E2ENoReply${suffix}`, address: '' });
  expect(site.status).toBe(201);

  // A ne répond jamais à Reset ; B répond normalement
  const a = await connectChargepoint(
    page,
    site.body.id,
    `E2ENOREPLYA-${suffix}`,
    () => new Promise(() => {})
  );
  let bResets = 0;
  const b = await connectChargepoint(page, site.body.id, `E2ENOREPLYB-${suffix}`, () => {
    bResets++;
    return { status: 'Accepted' };
  });

  try {
    await page.evaluate((id) => showChargepointDetail(id, 'infos'), a.id);
    await expect(softReset(page)).toBeVisible({ timeout: 10000 });
    await softReset(page).click();
    // Seul le bouton cliqué est verrouillé, jamais document
    await expect(softReset(page)).toBeDisabled();
    expect(await page.evaluate(() => document.disabled === true)).toBe(false);

    // A attend toujours sa réponse : la commande vers B part quand même
    await page.evaluate((id) => showChargepointDetail(id, 'infos'), b.id);
    await expect(softReset(page)).toBeEnabled({ timeout: 10000 });
    await softReset(page).click();
    await expect.poll(() => bResets, { timeout: 5000 }).toBe(1);
  } finally {
    await a.cli.close({ force: true });
    await b.cli.close();
  }
});
