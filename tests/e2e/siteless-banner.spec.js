'use strict';

// Bandeau admin « bornes sans site » : il suit l'affectation faite par « Modifier » (champ Site),
// sans recharger la page (ORPH-01).

const { test, expect } = require('./fixtures');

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

test('bornes sans site : le bandeau se met à jour après « Modifier » → Site', async ({
  loggedInPage: page,
}) => {
  const suffix = Date.now();
  const identity = `E2EORPH-${suffix}`;
  const site = await apiCall(page, 'POST', '/sites', { name: `E2EOrph${suffix}`, address: '' });
  expect(site.status).toBe(201);
  // Comme ORPH-01 : borne d'un site supprimé, donc sans site
  const tmp = await apiCall(page, 'POST', '/sites', { name: `E2EOrphTmp${suffix}`, address: '' });
  expect(tmp.status).toBe(201);
  const cp = await apiCall(page, 'POST', '/chargepoints', {
    identity,
    name: identity,
    mode: 3,
    site_id: tmp.body.id,
  });
  expect(cp.status).toBeLessThan(300);
  expect((await apiCall(page, 'DELETE', `/sites/${tmp.body.id}`)).status).toBeLessThan(300);

  try {
    await page.reload();
    const banner = page.locator('#sitePromptContainer');
    await expect(banner).toContainText(identity, { timeout: 10000 });

    await page.evaluate((id) => showEditChargepointModal(id), cp.body.id);
    await page.locator('#editSiteId').selectOption(String(site.body.id));
    await page.locator('#modalContent [data-onclick*="updateChargepoint"]').click();
    await expect(page.locator('.toast-success')).toBeVisible({ timeout: 10000 });
    await expect(banner).not.toContainText(identity, { timeout: 10000 });
  } finally {
    await apiCall(page, 'DELETE', `/chargepoints/${cp.body.id}`);
  }
});
