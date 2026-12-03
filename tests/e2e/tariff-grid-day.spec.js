'use strict';

// Une grille tarifaire datée commence à minuit heure du site : son jour (AAAA-MM-JJ) s'affiche
// sans heure. Avant correctif, new Date('AAAA-MM-JJ') (minuit UTC) s'affichait « 01:00 » à Paris (TAR-06).

const { test, expect } = require('./fixtures');

test.use({ timezoneId: 'Europe/Paris' });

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

test('grille datée : jour affiché sans heure (liste des sites et éditeur)', async ({
  loggedInPage: page,
}) => {
  const siteName = `E2ETarDay${Date.now()}`;
  const site = await apiCall(page, 'POST', '/sites', { name: siteName, address: '' });
  expect(site.status).toBe(201);
  const flat = (price, from = null) => ({ valid_from: from, default_price_per_kwh: price, periods: [] });
  const saved = await apiCall(page, 'PUT', `/sites/${site.body.id}/tariff`, {
    currency: 'EUR',
    timezone: 'Europe/Paris',
    grids: [flat(0.2), flat(0.3, '2099-11-21')],
  });
  expect(saved.status).toBe(200);

  // Liste des sites : prochain tarif annoncé au jour, sans heure
  await page.locator('#navSites').click();
  const row = page.locator('#pageContent table tbody tr', { hasText: siteName });
  await expect(row).toBeVisible({ timeout: 10000 });
  const next = row.locator('.td-meta', { hasText: '2099' });
  await expect(next).toContainText(/21.11.2099|11.21.2099/);
  await expect(next).not.toContainText(/\d{2}:\d{2}/);

  // Page Tarification : périodes (début et fin calculée) sans heure
  await row.locator('[data-onclick*="renderSiteTariff"]').click();
  const rows = page.locator('#tariffGridsTable tbody tr');
  await expect(rows).toHaveCount(2, { timeout: 5000 });
  await expect(rows.nth(0)).toContainText(/20.11.2099|11.20.2099/); // veille de la suivante
  await expect(rows.nth(1)).toContainText(/21.11.2099|11.21.2099/);
  for (const text of await rows.locator('td:first-child').allTextContents()) {
    expect(text).not.toMatch(/\d{2}:\d{2}/);
  }

  // Nouvelle période : titre du modal au jour, sans heure
  await page.locator('#tariffNewPeriodBtn').click();
  await page.locator('#tariffNewFrom').fill('2099-12-01');
  await page.locator('#tariffNewNextBtn').click();
  const title = page.locator('#tariffEditTitle');
  await expect(title).toContainText(/01.12.2099|12.01.2099/);
  await expect(title).not.toContainText(/\d{2}:\d{2}/);
});
