'use strict';

const { test, expect } = require('./fixtures');

test.describe('Page Alertes (historique d\'erreurs)', () => {
  test('le lien de navigation "Alertes" est visible pour un admin', async ({ loggedInPage: page }) => {
    await expect(page.locator('#navErrorEvents')).toBeVisible({ timeout: 10000 });
  });

  test('navigue vers la page Alertes depuis la sidebar', async ({ loggedInPage: page }) => {
    await page.locator('#navErrorEvents').click();
    await page.locator('#pageContent').waitFor({ timeout: 10000 });

    const title = page.locator('#pageTitle');
    await expect(title).toBeVisible({ timeout: 10000 });
  });

  test('affiche les filtres (site, borne, type, période)', async ({ loggedInPage: page }) => {
    await page.locator('#navErrorEvents').click();
    await page.locator('#eeFilterCp').waitFor({ timeout: 10000 });

    await expect(page.locator('#eeFilterSite')).toBeVisible();
    await expect(page.locator('#eeFilterCp')).toBeVisible();
    await expect(page.locator('#eeFilterType')).toBeVisible();
    // flatpickr crée un alt input (class="form-control input") comme sibling de l'input original
    await expect(page.locator('#eeFilterFrom + input')).toBeVisible();
    await expect(page.locator('#eeFilterTo + input')).toBeVisible();
  });

  test('affiche un tableau ou un message vide (pas d\'erreur JS)', async ({ loggedInPage: page }) => {
    await page.locator('#navErrorEvents').click();
    await page.locator('#pageContent').waitFor({ timeout: 10000 });

    // Attendre que la page ait fini de charger (disparition du spinner ou présence de contenu)
    await page.waitForSelector('#eeFilterCp', { timeout: 10000 });

    const hasTable = await page.locator('#pageContent table').count() > 0;
    const hasEmpty = await page.locator('#pageContent .text-muted').count() > 0;
    expect(hasTable || hasEmpty).toBeTruthy();
  });

  test('le bouton réinitialiser les filtres est présent', async ({ loggedInPage: page }) => {
    await page.locator('#navErrorEvents').click();
    await page.locator('#eeFilterCp').waitFor({ timeout: 10000 });

    await expect(page.locator('[data-onclick="resetErrorEventsFilters()"]')).toBeVisible();
  });

  test('distingue panne borne, panne connecteur et avertissement, avec le statut', async ({ loggedInPage: page }) => {
    const base = { ocpp_version: '1.6', site_name: 'Site', chargepoint_id: 1, chargepoint_name: 'CP', created_at: '2026-12-04 12:00:00' };
    const events = [
      { ...base, id: 3, event_type: 'status_error', connector_id: 0, status: 'Faulted', error_code: 'OtherError', level: 'blocking_cp' },
      { ...base, id: 2, event_type: 'status_error', connector_id: 1, status: 'Faulted', error_code: 'OtherError', level: 'blocking' },
      { ...base, id: 1, event_type: 'status_error', connector_id: 1, status: 'Charging', error_code: 'HighTemperature', level: 'warning' },
    ];
    const requested = [];
    await page.route('**/api/error-events*', (route) => {
      requested.push(new URL(route.request().url()).searchParams.toString());
      return route.fulfill({ json: events });
    });
    await page.locator('#navErrorEvents').click();
    const rows = page.locator('#pageContent tbody tr');
    await expect(rows).toHaveCount(3, { timeout: 10000 });

    await expect(rows.nth(0).locator('.badge-red').first()).toHaveText(/panne borne|charge point fault/i);
    await expect(rows.nth(1).locator('.badge-red').first()).toHaveText(/panne connecteur|connector fault/i);
    await expect(rows.nth(2).locator('.badge-orange')).toHaveText(/avertissement|warning/i);
    await expect(rows.nth(2)).toContainText('Charging');

    // Le filtre « Avertissements » envoie level=warning
    await page.locator('#eeFilterType').selectOption('warning');
    await expect.poll(() => requested.some((q) => q.includes('level=warning'))).toBe(true);
    expect(requested.some((q) => q.includes('event_type=warning'))).toBe(false);
  });

  test('les filtres se réinitialisent à chaque ouverture de page', async ({ loggedInPage: page }) => {
    // Aller sur la page, sélectionner un type
    await page.locator('#navErrorEvents').click();
    await page.locator('#eeFilterType').waitFor({ timeout: 10000 });
    await page.locator('#eeFilterType').selectOption('disconnect');

    // Naviguer ailleurs puis revenir
    await page.locator('[data-page="dashboard"]').click();
    await page.locator('#navErrorEvents').click();
    await page.locator('#eeFilterType').waitFor({ timeout: 10000 });

    // Le filtre doit être remis à vide
    const selectedValue = await page.locator('#eeFilterType').inputValue();
    expect(selectedValue).toBe('');
  });
});
