import { type Browser, expect, type Page, test } from '@playwright/test';

async function open(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/');
  await page.getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  return page;
}

test('a parcel goes from the warehouse to the door', async ({ browser }) => {
  const dispatcher = await open(browser, 'Dispatcher');
  await dispatcher.goto('/new-trip');
  await dispatcher.getByRole('checkbox').first().check();
  await dispatcher.getByLabel('Vehicle').selectOption({ index: 2 });
  await dispatcher.getByLabel('Driver').selectOption({ label: 'Ravi Kumar' });
  await dispatcher.getByRole('button', { name: 'Find best route' }).click();
  await dispatcher.getByRole('button', { name: 'Create trip' }).click();
  await expect(dispatcher.getByRole('heading', { name: /TRP-/ })).toBeVisible();
  const code = await dispatcher.getByRole('link', { name: /SHP-/ }).innerText();

  const driver = await open(browser, 'Driver');
  await driver.getByRole('button', { name: 'Start trip' }).click();
  await driver.getByRole('button', { name: 'Demo: move vehicle' }).click();
  await driver.getByLabel('Who took the parcel?').fill('Security desk');
  await expect(driver.getByRole('button', { name: 'Mark as delivered' })).toBeDisabled();
  await driver.getByRole('button', { name: 'Sign with typed name' }).click();
  await driver.getByRole('button', { name: 'Mark as delivered' }).click();
  await expect(driver.getByText('You have no trip right now')).toBeVisible();

  await dispatcher.goto('/shipments?status=delivered');
  await dispatcher.getByRole('link', { name: code }).click();
  await expect(dispatcher.getByText('Security desk')).toBeVisible();
  await expect(dispatcher.getByAltText('Signature of Security desk')).toBeVisible();
});

test('the helper suggests a trip and waits for approval', async ({ browser }) => {
  const page = await open(browser, 'Dispatcher');
  await page.goto('/helper');
  await page.getByRole('button', { name: 'Suggest a trip' }).click();
  await expect(page.getByRole('heading', { name: 'Waiting for you' })).toBeVisible();
  await page.getByRole('button', { name: 'Approve and create trip' }).click();
  await expect(page.getByRole('heading', { name: 'Trip created' })).toBeVisible();
});

test('a customer asks a question and cannot open staff pages', async ({ browser }) => {
  const page = await open(browser, 'Customer');
  await page.goto('/assistant');
  await page.getByLabel('Your question').fill('Can I cancel a shipment?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByText('Sources: [1] Cancelling a shipment')).toBeVisible();
  await page.goto('/fleet');
  await expect(page).toHaveURL(/shipments/);
});
