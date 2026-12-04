'use strict';

// Pages Configuration et Administration : revenir sur la page rouvre l'onglet par défaut, comme la
// page Badges (l'onglet quitté n'est plus mémorisé).

const { test, expect } = require('./fixtures');

const dashboardLink = '.sidebar-nav a[data-page="dashboard"]';

test('Administration : retour sur la page → onglet Informations', async ({ loggedInPage: page }) => {
  await page.locator('#navAdmin').click();
  await page.locator(`[data-onclick="switchAdminTab('cleanup')"]`).click();
  await expect(page.locator(`#pageContent .tab.active`)).toHaveAttribute(
    'data-onclick',
    "switchAdminTab('cleanup')"
  );
  await page.locator(dashboardLink).first().click();
  await page.locator('#navAdmin').click();
  await expect(page.locator(`#pageContent .tab.active`)).toHaveAttribute(
    'data-onclick',
    "switchAdminTab('info')",
    { timeout: 10000 }
  );
});

test('Configuration : retour sur la page → onglet Application', async ({ loggedInPage: page }) => {
  await page.locator('#navConfigEditor').click();
  const other = page.locator(`#pageContent .tab[data-onclick^="switchConfigTab('chargepoints"]`).first();
  await other.click();
  await expect(other).toHaveClass(/active/);
  await page.locator(dashboardLink).first().click();
  await page.locator('#navConfigEditor').click();
  await expect(page.locator(`#pageContent .tab.active`)).toHaveAttribute(
    'data-onclick',
    "switchConfigTab('app')",
    { timeout: 10000 }
  );
});
