'use strict';

// Page Tarification d'un site : une période choisie, vue, puis modifiée seule.
// Avant, le modal mêlait toutes les grilles : un ajout de grille raté (doublon) ou fait après la
// saisie laissait les modifications sur la grille d'origine, et tout l'historique était recalculé
// (TAR-07).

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

const per = (label, days, start, end, price) => ({
  label,
  days,
  start_time: start,
  end_time: end,
  price_per_kwh: price,
});
// Origine : 0,25 avec heures creuses et week-end ; puis 0,40 au 01/01/2099
const ORIGIN = {
  valid_from: null,
  default_price_per_kwh: 0.25,
  periods: [per('HC', [1, 2, 3, 4, 5], '22:00', '06:00', 0.15), per('WE', [6, 7], '06:00', '22:00', 0.1)],
};

// Site avec tarif, page Tarification ouverte
async function openTariffPage(page, name) {
  const siteName = `E2ETarPage${name}${Date.now()}`;
  const site = await apiCall(page, 'POST', '/sites', { name: siteName, address: '' });
  expect(site.status).toBe(201);
  const saved = await apiCall(page, 'PUT', `/sites/${site.body.id}/tariff`, {
    currency: 'EUR',
    timezone: 'Europe/Paris',
    grids: [ORIGIN, { valid_from: '2099-01-01', default_price_per_kwh: 0.4, periods: [] }],
  });
  expect(saved.status).toBe(200);
  await page.locator('#navSites').click();
  const row = page.locator('#pageContent table tbody tr', { hasText: siteName });
  await row.locator('[data-onclick*="renderSiteTariff"]').click();
  await expect(page.locator('#tariffGridsTable tbody tr')).toHaveCount(2, { timeout: 10000 });
  return site.body.id;
}

const grids = async (page, siteId) => (await apiCall(page, 'GET', `/sites/${siteId}/tariff`)).body.grids;

async function newPeriod(page, date) {
  await page.locator('#tariffNewPeriodBtn').click();
  await page.locator('#tariffNewFrom').fill(date);
  await page.locator('#tariffNewNextBtn').click();
}

// Nouvelle période éditée : toutes les tranches retirées, prix par défaut 0,30
async function flatAt030(page) {
  await expect(page.locator('#tariffDefaultPrice')).toBeVisible();
  while (await page.locator('#tariffPeriods .tariff-remove').count()) {
    await page.locator('#tariffPeriods .tariff-remove').first().click();
  }
  await page.locator('#tariffDefaultPrice').fill('0.3');
  await page.locator('#tariffSaveBtn').click();
}

test('nouvelle période : copie modifiée seule, la période d\'origine reste intacte', async ({
  loggedInPage: page,
}) => {
  const siteId = await openTariffPage(page, 'New');
  await newPeriod(page, '2026-11-21');
  // copie de la période en vigueur à cette date (l'origine) : ses deux tranches
  await expect(page.locator('#tariffPeriods .tariff-period')).toHaveCount(2);
  await expect(page.locator('#tariffEditTitle')).toContainText(/21.11.2026|11.21.2026/);
  await flatAt030(page);
  await expect(page.locator('.toast-success')).toBeVisible({ timeout: 10000 });

  const after = await grids(page, siteId);
  expect(after.map((g) => g.valid_from)).toEqual([null, '2026-11-21', '2099-01-01']);
  expect(after[0].default_price_per_kwh).toBe(0.25);
  expect(after[0].periods).toHaveLength(2);
  expect(after[1]).toMatchObject({ default_price_per_kwh: 0.3, periods: [] });
  // la page affiche la période créée
  await expect(page.locator('#tariffSelectedCard h3')).toContainText(/21.11.2026|11.21.2026/);
});

test('nouvelle période à une date déjà prise : refusée dans le modal, rien n\'est envoyé', async ({
  loggedInPage: page,
}) => {
  const siteId = await openTariffPage(page, 'Dup');
  let puts = 0;
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().includes('/tariff')) puts++;
  });
  await newPeriod(page, '2099-01-01');
  await expect(page.locator('#tariffNewFromError')).not.toBeEmpty();
  await expect(page.locator('#tariffDefaultPrice')).toHaveCount(0);
  expect(puts).toBe(0);
  expect((await grids(page, siteId)).map((g) => g.valid_from)).toEqual([null, '2099-01-01']);
});

test('aperçu du recalcul annulé : rien n\'est gardé, le nouvel essai repart de l\'enregistré', async ({
  loggedInPage: page,
}) => {
  const siteId = await openTariffPage(page, 'Cancel');
  // le serveur demande une confirmation (sessions déjà clôturées concernées)
  await page.route('**/api/sites/*/tariff', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'ERR_TARIFF_RECALC_CONFIRM_REQUIRED',
            preview: { count: 2, totals: [], sessions: [] },
          }),
        })
      : route.continue()
  );
  await newPeriod(page, '2026-11-21');
  await flatAt030(page);
  // l'aperçu rappelle la période modifiée
  await expect(page.locator('#confirmMessage')).toContainText(/21.11.2026|11.21.2026/);
  await page.locator('#confirmBtnCancel').click();
  await expect(page.locator('#tariffDefaultPrice')).toBeHidden();
  await page.unroute('**/api/sites/*/tariff');
  expect((await grids(page, siteId)).map((g) => g.valid_from)).toEqual([null, '2099-01-01']);

  // même date : acceptée (aucun brouillon resté), copie de l'origine intacte
  await newPeriod(page, '2026-11-21');
  await expect(page.locator('#tariffEditTitle')).toContainText(/21.11.2026|11.21.2026/);
  await expect(page.locator('#tariffPeriods .tariff-period')).toHaveCount(2);
});

test('période d\'origine : avertissement ; période future supprimée sans confirmation de recalcul', async ({
  loggedInPage: page,
}) => {
  const siteId = await openTariffPage(page, 'Del');
  const rows = page.locator('#tariffGridsTable tbody tr');

  await rows.nth(0).click();
  await page.locator('#tariffEditBtn').click();
  await expect(page.locator('#tariffOriginWarning')).toContainText(/01.01.2099/);
  await page.locator('#modalContent [data-onclick="closeModal()"]').click();

  await rows.nth(1).click();
  await expect(page.locator('#tariffSelectedCard h3')).toContainText(/01.01.2099/);
  await page.locator('#tariffDeleteBtn').click();
  await page.locator('#confirmBtnOk').click();
  await expect(page.locator('.toast-success')).toBeVisible({ timeout: 10000 });
  expect((await grids(page, siteId)).map((g) => g.valid_from)).toEqual([null]);
  await expect(rows).toHaveCount(1);
});
