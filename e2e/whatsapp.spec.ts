import { expect, test, type Locator } from '@playwright/test';
import { signIn } from './helpers';

const headers = { 'x-requested-with': 'onsite' };
// Direction marks and zero-width characters: nobody sees them, but copied with a password they break it.
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;

const link = async (locator: Locator) => new URL((await locator.getAttribute('href'))!);

test('login details go out on WhatsApp to a local number, in clean text', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'en-GB', timezoneId: 'Asia/Jerusalem', permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  await signIn(page, 'developer', 'developer123');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  const company = await (await context.request.post('/api/dev/companies', { headers, data: { name: 'שיפוצי הצפון', timezone: 'Asia/Jerusalem' } })).json();
  const manager = await (
    await context.request.post('/api/dev/users', {
      headers,
      data: { role: 'manager', companyId: company.id, username: 'north.manager', fullName: 'North Manager', password: 'north-pass-1', locale: 'en' },
    })
  ).json();

  const create = async (language: string, name: string, phone: string) => {
    await page.goto(`/dev/companies/${company.id}`);
    await page.getByRole('tab', { name: 'People' }).click();
    await page.getByRole('button', { name: 'Add worker' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Full name').fill(name);
    if (phone) await dialog.getByLabel('Phone number').fill(phone);
    await dialog.getByLabel('Language').selectOption(language);
    await dialog.getByRole('button', { name: 'Create account' }).click();
    const details = page.getByRole('dialog', { name: 'Login details' });
    await expect(details).toBeVisible();
    return details;
  };

  for (const [language, name, phone] of [
    ['ar', 'Ali Arabic', '052-603-7363'],
    ['he', 'Dana Hebrew', '٠٥٢٦٠٣٧٣٦٣'],
    ['en', 'Eve English', '+972 52 603 7363'],
  ] as const) {
    const details = await create(language, name, phone);
    const url = await link(details.getByRole('link', { name: 'Send on WhatsApp' }));
    expect(url.origin + url.pathname).toBe('https://wa.me/972526037363');
    await expect(details.getByText('+972526037363')).toBeVisible();
    const text = url.searchParams.get('text')!;
    const [username, password] = await details.locator('.font-mono').allTextContents();
    expect(text).not.toMatch(INVISIBLE);
    expect(text.split('\n')[1]).toBe(new URL(page.url()).origin);
    expect(text).toMatch(new RegExp(`: ${username}\\n.+: ${password}$`));

    // The copied message is the same, and its confirmation is on top of the dialog.
    await details.getByRole('button', { name: 'Copy message' }).click();
    const toast = page.getByText('Message copied');
    await expect(toast).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    expect(await toast.evaluate((el) => el.closest('[popover]')?.matches(':popover-open'))).toBe(true);
    await details.getByRole('button', { name: 'Done' }).click();

    // What was sent works for signing in.
    const res = await (await browser.newContext()).request.post('/api/auth/login', { headers, data: { username, password } });
    expect(res.ok()).toBe(true);
  }

  // Without a number the message can still be sent; WhatsApp asks to whom.
  const details = await create('ar', 'No Number', '');
  const url = await link(details.getByRole('link', { name: 'Send on WhatsApp' }));
  expect(url.origin + url.pathname).toBe('https://wa.me/');
  expect(url.searchParams.get('text')).toContain('no.number');
  await expect(details.getByText('There is no full phone number')).toBeVisible();

  // The manager's WhatsApp button for the same people.
  const workers = await (await context.request.get(`/api/dev/users?companyId=${company.id}&role=worker`)).json();
  const id = (name: string) => workers.find((w: { fullName: string }) => w.fullName === name).id;
  await page.goto(`/as/${manager.user.id}/m/team/${id('Ali Arabic')}`);
  expect((await link(page.getByRole('link', { name: 'WhatsApp' }))).href).toBe('https://wa.me/972526037363');
  await page.goto(`/as/${manager.user.id}/m/team/${id('No Number')}`);
  await expect(page.getByRole('heading', { name: 'No Number' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'WhatsApp' })).toHaveCount(0);
  await context.close();
});
