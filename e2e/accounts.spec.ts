import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { phoneContext, signIn } from './helpers';

// The app owner enters other people's accounts, and what happens when the server cannot be reached.
test.describe.configure({ mode: 'serial' });

const headers = { 'x-requested-with': 'onsite' };

/** A browser signed in as the app owner. */
async function ownerContext(browser: Browser, options: Parameters<Browser['newContext']>[0] = {}): Promise<BrowserContext> {
  const context = await browser.newContext({ locale: 'en-GB', timezoneId: 'Europe/London', ...options });
  const res = await context.request.post('/api/auth/login', { headers, data: { username: 'developer', password: 'developer123' } });
  expect(res.ok()).toBe(true);
  return context;
}

interface Person {
  id: number;
  companyId: number;
  username: string;
}

async function person(api: APIRequestContext, username: string): Promise<Person> {
  const people = (await (await api.get('/api/dev/users?includeInactive=1')).json()) as Person[];
  return people.find((p) => p.username === username)!;
}

/** A new account in the demo company. */
async function createPerson(api: APIRequestContext, data: Record<string, unknown>): Promise<Person> {
  const { companyId } = await person(api, 'aisha');
  const res = await api.post('/api/dev/users', { headers, data: { role: 'worker', companyId, password: 'secret-pass-1', ...data } });
  expect(res.ok()).toBe(true);
  return (await res.json()).user;
}

const problems = (page: Page) => {
  const list: string[] = [];
  page.on('pageerror', (e) => list.push(e.message));
  return list;
};

test('the owner enters a worker’s account, checks them in and out by hand and goes back', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const api = owner.request;
  const lena = await createPerson(api, { username: 'lena.hand', fullName: 'Lena Hand' });
  const page = await owner.newPage();
  const errors = problems(page);

  await page.goto('/dev/people');
  await page.getByPlaceholder('Name, username or phone').fill('lena.hand');
  await page.getByRole('link', { name: 'Enter Lena Hand’s account' }).click();
  await expect(page).toHaveURL(new RegExp(`/as/${lena.id}/w$`));
  await expect(page.getByText('You are in Lena Hand’s account.')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Good \w+, Lena/ })).toBeVisible();
  await expect(page).toHaveTitle('Lena Hand · OnSite');

  // The owner is not at the workplace: no camera, no GPS, but a workplace and a reason.
  await page.getByRole('button', { name: 'Check in' }).click();
  const dialog = page.getByRole('dialog', { name: 'Check Lena Hand in by hand' });
  await expect(dialog.getByRole('button', { name: 'Check in' })).toBeDisabled();
  await dialog.getByLabel('Workplace').selectOption({ label: 'North Yard' });
  await dialog.getByLabel('Reason').fill('Her phone is broken');
  await dialog.getByRole('button', { name: 'Check in' }).click();
  await expect(page.getByText('Lena Hand is checked in')).toBeVisible();
  await expect(page.getByText('On site · North Yard')).toBeVisible();

  // Reloading stays in the account.
  await page.reload();
  await page.getByRole('button', { name: 'Check out' }).click();
  await page.getByRole('dialog').getByLabel('Reason').fill('Her phone is broken');
  await page.getByRole('dialog').getByRole('button', { name: 'Check out' }).click();
  await expect(page.getByText('Not checked in')).toBeVisible();

  // The browser of the owner never becomes the worker's phone, and its notifications are not offered.
  await page.getByRole('link', { name: 'Me', exact: true }).click();
  await expect(page.getByText('No phone yet')).toBeVisible();
  await expect(page.getByText('Notifications', { exact: true })).toHaveCount(0);
  expect((await (await api.get(`/api/dev/users/${lena.id}`)).json()).devices).toEqual([]);

  await page.getByRole('link', { name: 'Back to console' }).click();
  await expect(page).toHaveURL(new RegExp(`/dev/people/${lena.id}$`));
  await expect(page.getByRole('heading', { name: 'Lena Hand' })).toBeVisible();

  await page.getByRole('link', { name: 'Change history' }).first().click();
  await expect(page.getByText('Entered the account of Lena Hand')).toHaveCount(1);
  await expect(page.getByText(/in Lena Hand’s account/).first()).toBeVisible();
  expect(errors).toEqual([]);

  // Her first real phone is still approved by itself.
  const phone = await phoneContext(browser);
  const own = await phone.newPage();
  await signIn(own, 'lena.hand', 'secret-pass-1');
  await expect(own.getByRole('button', { name: 'Check in' })).toBeEnabled({ timeout: 15_000 });
  await expect(own.getByText('You are in')).toHaveCount(0);
  await phone.close();
  await owner.close();
});

test('the owner changes things in a manager’s account while another tab stays the owner’s', async ({ browser }) => {
  const owner = await ownerContext(browser, { viewport: { width: 1280, height: 900 } });
  const api = owner.request;
  const manager = await createPerson(api, { role: 'manager', username: 'second.manager', fullName: 'Second Manager' });
  const console_ = await owner.newPage();
  await console_.goto('/dev/people');
  const page = await owner.newPage();
  const errors = problems(page);
  await page.goto(`/dev/people/${manager.id}`);
  await page.getByRole('link', { name: 'Enter account' }).click();
  await expect(page).toHaveURL(new RegExp(`/as/${manager.id}/m$`));
  await expect(page.getByText('Changes are logged under your name.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  for (const [link, heading] of [['Requests', 'Requests'], ['Schedule', 'Schedule'], ['Hours', 'Hours'], ['Team', 'Team']] as const) {
    await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: link }).click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }

  // Plan a shift as the manager would.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Schedule' }).click();
  for (let week = 0; week < 4; week++) await page.getByRole('button', { name: 'Next week' }).click(); // Past the demo shifts.
  await page.getByRole('button', { name: 'Add shifts' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Tom Fletcher').click(); // Monday is chosen already.
  await dialog.getByRole('button', { name: 'Add 1 shift' }).click();
  await expect(page.getByText('1 shift added')).toBeVisible();

  // A password for the manager, without knowing the old one; the owner stays signed in.
  await page.getByRole('link', { name: /Account settings/ }).click();
  await expect(page.getByRole('button', { name: 'Turn on' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(page.getByLabel('Current password')).toHaveCount(0);
  await page.getByLabel('New password', { exact: true }).fill('brand-new-pass-7');
  await page.getByLabel('Repeat new password').fill('brand-new-pass-7');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByText(/Password changed/)).toBeVisible();

  // CSV downloads are made in the account too.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Hours' }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Summary CSV' }).click()]);
  expect(file.suggestedFilename()).toMatch(/\.csv$/);

  await console_.reload();
  await expect(console_.getByRole('heading', { name: 'People' })).toBeVisible();
  await console_.getByRole('link', { name: 'Change history' }).first().click();
  await expect(console_.getByText('Reset the password of Second Manager')).toBeVisible();
  await expect(console_.getByText(/App Owner \(Owner\) · in Second Manager’s account/).first()).toBeVisible();
  expect(errors).toEqual([]);

  const other = await browser.newContext({ locale: 'en-GB' });
  const own = await other.newPage();
  await signIn(own, 'second.manager', 'brand-new-pass-7');
  await expect(own.getByRole('heading', { name: 'Today' })).toBeVisible();
  await other.close();
  await owner.close();
});

test('an account opens in its own language, and the owner keeps theirs', async ({ browser }) => {
  const owner = await ownerContext(browser, { viewport: { width: 390, height: 844 } });
  const api = owner.request;
  await api.post('/api/auth/locale', { headers, data: { locale: 'en' } });
  const samir = await createPerson(api, { username: 'samir.ar', fullName: 'Samir Ar', locale: 'ar' });
  // A shift today, to see which way round its times are shown.
  const { companyId } = await person(api, 'aisha');
  const { sites } = await (await api.get(`/api/dev/companies/${companyId}`)).json();
  const date = new Date().toISOString().slice(0, 10);
  const shift = await api.post('/api/m/shifts', {
    headers: { ...headers, 'x-company-id': String(companyId) },
    data: { workerIds: [samir.id], siteId: sites[0].id, dates: [date], start: '08:10', end: '22:50' },
  });
  expect(shift.ok()).toBe(true);

  const page = await owner.newPage();
  await page.goto(`/as/${samir.id}`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByText(/أنت داخل حساب/)).toBeVisible();

  // Read from right to left, the start comes first: it is the one further to the right.
  const line = page.locator('p', { hasText: 'اليوم' }).filter({ hasText: '8:10' });
  await expect(line).toBeVisible();
  const [start, end] = await line.evaluate((el) =>
    ['8:10', '10:50'].map((time) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(time);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + time.length);
        return range.getBoundingClientRect().left;
      }
      return NaN;
    }),
  );
  expect(start).toBeGreaterThan(end!);

  await page.getByRole('link', { name: 'العودة إلى الإدارة' }).click();
  await expect(page.getByRole('heading', { name: 'Samir Ar' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  const locale = async (path: string, extra = {}) => (await (await api.get(path, { headers: extra })).json()).user.locale;
  expect(await locale('/api/auth/me')).toBe('en');
  expect(await locale('/api/auth/me', { 'x-act-as': String(samir.id) })).toBe('ar');
  await owner.close();
});

test('nobody but the owner gets into another account', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const aisha = await person(owner.request, 'aisha');
  const manager = await person(owner.request, 'demo.manager');

  // A worker with the address ends up in their own app.
  await createPerson(owner.request, { username: 'curious.worker', fullName: 'Curious Worker' });
  const phone = await phoneContext(browser);
  const page = await phone.newPage();
  await signIn(page, 'curious.worker', 'secret-pass-1');
  await expect(page.getByRole('heading', { name: /Curious/ })).toBeVisible();
  for (const target of [aisha.id, manager.id, 999_999]) {
    await page.goto(`/as/${target}`);
    await expect(page).toHaveURL(/\/w$/);
    await expect(page.getByRole('heading', { name: /Curious/ })).toBeVisible();
  }
  await phone.close();

  // Someone who is not signed in has to sign in first; as the owner they are then in the account.
  const fresh = await browser.newContext({ locale: 'en-GB' });
  const login = await fresh.newPage();
  await login.goto(`/as/${manager.id}/m/team`);
  await login.getByLabel('Username').fill('developer');
  await login.getByLabel('Password', { exact: true }).fill('developer123');
  await login.getByRole('button', { name: 'Sign in' }).click();
  await expect(login.getByText('You are in Sarah Mitchell’s account.')).toBeVisible();
  await expect(login.getByRole('heading', { name: 'Team' })).toBeVisible();
  await fresh.close();
  await owner.close();
});

test('without a connection the app waits and opens by itself, instead of asking to sign in', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'en-GB', serviceWorkers: 'block' });
  const page = await context.newPage();
  await signIn(page, 'demo.manager', 'manager123');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await page.route('**/api/**', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('heading', { name: 'No connection' })).toBeVisible();
  await expect(page.getByLabel('Username')).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'No connection' })).toBeVisible();
  await page.unroute('**/api/**');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await context.close();
});

test('a screen that crashes shows a way out and is reported', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'en-GB', serviceWorkers: 'block' });
  const page = await context.newPage();
  await signIn(page, 'demo.manager', 'manager123');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await page.route('**/api/m/team', (route) => route.fulfill({ json: { not: 'a list' } }));
  const report = page.waitForRequest('**/api/client-log');
  await page.goto('/m/team');
  await expect(page.getByRole('heading', { name: 'Something went wrong.' })).toBeVisible();
  expect((await report).postDataJSON().message).toMatch(/filter/);
  await page.unroute('**/api/m/team');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible();
  await context.close();
});
