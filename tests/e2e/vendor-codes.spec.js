'use strict';

const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

const DELTA = path.join(__dirname, '../fixtures/delta-error-codes.csv');
const BOM = String.fromCharCode(0xfeff);

async function openVendorCodesTab(page) {
  await page.locator('#navConfigEditor').click();
  await page.locator('[data-onclick="switchConfigTab(\'vendorcodes\')"]').click();
  await expect(page.locator('#configTabContent .card-header h3').first()).toBeVisible({ timeout: 10000 });
}

// Couple fabricant / modèle saisi à la main (aucune borne de ce fabricant en base e2e)
async function selectCouple(page, vendor, model) {
  await page.locator('[data-onclick="openVendorCoupleModal()"]').click();
  await page.locator('#vendorCoupleVendor').fill(vendor);
  await page.locator('#vendorCoupleModel').fill(model);
  await page.locator('#modalContent [data-onclick="confirmVendorCouple()"]').click();
  await expect(page.locator('#vendorCodesCard .card-header h3')).toContainText(vendor, { timeout: 10000 });
}

const csrfHeaders = async (page) => {
  const csrf = (await page.context().cookies()).find((c) => c.name === 'XSRF-TOKEN')?.value ?? '';
  return { 'x-xsrf-token': csrf };
};

test.describe('Codes d\'erreur fournisseur (Administration)', () => {
  test('routes réservées à un utilisateur connecté', async ({ playwright }) => {
    const anon = await playwright.request.newContext({ baseURL: 'http://localhost:3099' });
    expect((await anon.get('/api/vendor-error-codes/models')).status()).toBe(401);
    expect((await anon.get('/api/vendor-error-codes/template.csv')).status()).toBe(401);
    await anon.dispose();
  });

  test('fichier type : CSV UTF-8 avec BOM, en-tête code;label;details, réimportable', async ({ loggedInPage: page }) => {
    const resp = await page.request.get('/api/vendor-error-codes/template.csv');
    expect(resp.status()).toBe(200);
    expect(resp.headers()['content-type']).toMatch(/text\/csv/);
    const text = (await resp.body()).toString('utf8');
    expect(text.startsWith(`${BOM}code;label;details\r\n`)).toBe(true);

    const imp = await page.request.post('/api/vendor-error-codes/import?vendor=E2E-Template&model=&mode=merge', {
      headers: { ...(await csrfHeaders(page)), 'content-type': 'text/csv' },
      data: await resp.body(),
    });
    expect(imp.status()).toBe(200);
    expect(await imp.json()).toMatchObject({ added: 2, updated: 0, rejected: [] });
  });

  test('import du fichier Delta, recherche, export réimportable', async ({ loggedInPage: page }) => {
    await openVendorCodesTab(page);
    await selectCouple(page, 'E2E-Delta', 'DC Wallbox');
    await expect(page.locator('#vendorCodesCard')).toContainText(/aucun code|no code/i);

    await page.locator('[data-onclick="openVendorImportModal()"]').click();
    await page.locator('#vendorImportFile').setInputFiles(DELTA);
    await page.locator('#vendorImportRun').click();
    await expect(page.locator('#vendorImportResult')).toContainText('143', { timeout: 10000 });
    await page.locator('#modalContent [data-onclick="closeModal()"]').click();

    await expect(page.locator('#vendorCodesBody tr')).toHaveCount(143);
    await page.locator('#vendorCodeSearch').fill('currentdemand'); // 4 libellés du fichier Delta
    await expect(page.locator('#vendorCodesBody tr')).toHaveCount(4);
    await page.locator('#vendorCodeSearch').fill('00c313');
    await expect(page.locator('#vendorCodesBody tr')).toHaveCount(1);
    await expect(page.locator('#vendorCodesBody tr')).toContainText('Stop charging at CurrentDemand');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('[data-onclick="exportVendorCodes()"]').click(),
    ]);
    const exported = fs.readFileSync(await download.path(), 'utf8');
    expect(exported.startsWith(`${BOM}code;label;details`)).toBe(true);
    expect(exported).toContain('00C313;Stop charging at CurrentDemand;');

    // L'export se réimporte à l'identique : tout est « mis à jour », rien d'ajouté ni de rejeté
    const imp = await page.request.post('/api/vendor-error-codes/import?vendor=E2E-Delta&model=DC%20Wallbox&mode=merge', {
      headers: { ...(await csrfHeaders(page)), 'content-type': 'text/csv' },
      data: Buffer.from(exported, 'utf8'),
    });
    expect(await imp.json()).toMatchObject({ added: 0, updated: 143, rejected: [], warnings: [] });
  });

  test('import refusé : en-tête invalide (fichier Delta brut)', async ({ loggedInPage: page }) => {
    await openVendorCodesTab(page);
    await selectCouple(page, 'E2E-Bad', '');
    await page.locator('[data-onclick="openVendorImportModal()"]').click();
    await page.locator('#vendorImportFile').setInputFiles({
      name: 'raw.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Alarm code;Description;;;\r\n004001;Voltage;;;\r\n'),
    });
    await page.locator('#vendorImportRun').click();
    await expect(page.locator('#vendorImportReport .alert-danger')).toContainText(/code.*label/i, { timeout: 10000 });
  });

  test('ajout, modification et suppression d\'un code', async ({ loggedInPage: page }) => {
    await openVendorCodesTab(page);
    await selectCouple(page, 'E2E-Manual', 'M1');

    await page.locator('#vendorCodesCard [data-onclick="openVendorCodeModal()"]').click();
    await page.locator('#vendorCodeCode').fill('ab12');
    await page.locator('#vendorCodeLabel').fill('Surchauffe');
    await page.locator('#vendorCodeDetails').fill('Vérifier la ventilation');
    await page.locator('#modalContent [data-onclick="withBtn(this, saveVendorCode)"]').click();
    const row = page.locator('#vendorCodesBody tr');
    await expect(row).toHaveCount(1, { timeout: 10000 });
    await expect(row).toContainText('AB12');
    await expect(row).toContainText('Vérifier la ventilation');

    // Doublon refusé (casse ignorée)
    await page.locator('#vendorCodesCard [data-onclick="openVendorCodeModal()"]').click();
    await page.locator('#vendorCodeCode').fill('AB12');
    await page.locator('#vendorCodeLabel').fill('Autre');
    await page.locator('#modalContent [data-onclick="withBtn(this, saveVendorCode)"]').click();
    await expect(page.locator('.toast-error')).toContainText(/existe déjà|already exists/i, { timeout: 10000 });
    await page.locator('#modalContent [data-onclick="closeModal()"]').click();

    await row.locator('button', { hasText: /modifier|edit/i }).click();
    await page.locator('#vendorCodeLabel').fill('Surchauffe module');
    await page.locator('#modalContent [data-onclick="withBtn(this, saveVendorCode)"]').click();
    await expect(page.locator('#vendorCodesBody tr')).toContainText('Surchauffe module', { timeout: 10000 });

    await page.locator('#vendorCodesBody tr button.btn-danger').click();
    await page.locator('#confirmBtnOk').click();
    await expect(page.locator('#vendorCodesCard')).toContainText(/aucun code|no code/i, { timeout: 10000 });
  });
});

test.describe('Page Alertes : signification des codes fournisseur', () => {
  test('libellé décodé sous le code ; code inconnu : « Ajouter ce code » pré-rempli', async ({ loggedInPage: page }) => {
    const base = {
      ocpp_version: '1.6', site_name: 'Site', chargepoint_id: 1, chargepoint_name: 'CP',
      chargepoint_vendor: 'E2E-Alert', chargepoint_model: 'AX', created_at: '2026-12-04 12:00:00',
      event_type: 'status_error', connector_id: 1, status: 'Faulted', error_code: 'OtherError', level: 'blocking',
    };
    const events = [
      { ...base, id: 2, vendor_error_code: '00C313', vendor_code: '00C313', vendor_code_label: 'Stop charging at CurrentDemand', vendor_code_details: 'Voir le véhicule' },
      { ...base, id: 1, vendor_error_code: '00C399', vendor_code: '00C399', vendor_code_label: null },
      { ...base, id: 3, ocpp_version: '2.0.1', evse_id: 1, status: null, level: 'warning', error_code: 'T42', vendor_code: 'T42', vendor_code_label: 'Défaut 2.0.1' },
    ];
    await page.route('**/api/error-events*', (route) => route.fulfill({ json: events }));
    await page.locator('#navErrorEvents').click();
    const rows = page.locator('#pageContent tbody tr');
    await expect(rows).toHaveCount(3, { timeout: 10000 });

    const label = rows.nth(0).locator('.vendor-code-label');
    await expect(label).toContainText('Stop charging at CurrentDemand');
    await expect(label).toHaveAttribute('title', 'Voir le véhicule');
    // 2.0.1 : signification sous le code d'erreur (techCode)
    await expect(rows.nth(2).locator('.vendor-code-label')).toContainText('Défaut 2.0.1');

    await rows.nth(1).locator('a', { hasText: /ajouter ce code|add this code/i }).click();
    await expect(page.locator('#vendorCodeCode')).toHaveValue('00C399');
    await expect(page.locator('#modalContent')).toContainText('E2E-Alert');
    await expect(page.locator('#vendorCodeModel option').first()).toHaveText('AX');
    await page.locator('#vendorCodeModel').selectOption('all');
    await page.locator('#vendorCodeLabel').fill('Code ajouté depuis une alerte');
    await page.locator('#modalContent [data-onclick="withBtn(this, saveVendorCode)"]').click();
    await expect(page.locator('.toast-success')).toBeVisible({ timeout: 10000 });

    const saved = await (await page.request.get('/api/vendor-error-codes?vendor=E2E-Alert&model=')).json();
    expect(saved).toEqual([expect.objectContaining({ code: '00C399', model: '', label: 'Code ajouté depuis une alerte' })]);
  });
});
