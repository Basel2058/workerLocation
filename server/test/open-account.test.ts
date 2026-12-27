import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpCode } from '../src/auth/totp';
import { backdatePunches, Client, FakePhone, makeApp, punch, seed, SITE, workerWithPhone, type Seeded } from './helpers';

let app: FastifyInstance;
let s: Seeded;

beforeEach(async () => {
  app = await makeApp();
  s = await seed(app);
});
afterEach(async () => {
  await app.close();
});

const as = (id: number) => ({ 'x-act-as': String(id) });
const history = async () => (await s.dev.get('/api/dev/audit')).body.items as Array<Record<string, any>>;
const row = <T = any>(sql: string, ...args: unknown[]) => app.ctx.db.prepare(sql).get(...args) as T;

describe('the owner opens an account', () => {
  it('sees a worker account exactly as the worker does', async () => {
    const ali = s.workers[0]!;
    const { client, phone } = await workerWithPhone(app, ali);
    expect((await punch(client, phone, 'in', SITE)).body.result).toBe('accepted');

    const me = await s.dev.get('/api/auth/me', as(ali.id));
    expect(me.body.user).toMatchObject({ id: ali.id, role: 'worker', username: 'ali', companyName: 'Acme Builders' });
    expect(me.body.owner).toMatchObject({ name: 'Owner' });
    const own = await client.get('/api/worker/home', { 'x-device-key': phone.keyId });
    const seen = await s.dev.get('/api/worker/home', as(ali.id));
    expect(seen.body.openEntry).toEqual(own.body.openEntry);
    expect(seen.body.device).toEqual({ status: 'active', label: own.body.device.label });
    expect((await s.dev.get('/api/worker/history', as(ali.id))).body).toEqual((await client.get('/api/worker/history')).body);
    expect((await s.dev.get('/api/worker/shifts', as(ali.id))).status).toBe(200);
    // The worker's own app knows nothing about it.
    expect(own.body.byHand).toBeNull();
    expect((await client.get('/api/auth/me')).body.owner).toBeNull();
  });

  it('works in a manager account, for that company only, and leaves the console untouched', async () => {
    const other = await s.dev.post('/api/dev/companies', { name: 'Other Co', timezone: 'Asia/Jerusalem' });
    const boss = await s.dev.post('/api/dev/users', { role: 'manager', companyId: other.body.id, username: 'boss', fullName: 'Other Boss', password: 'boss-pass-1' });
    expect((await s.dev.get('/api/m/overview', as(s.manager.id))).body.company.name).toBe('Acme Builders');
    expect((await s.dev.get('/api/m/overview', as(boss.body.user.id))).body.company.name).toBe('Other Co');
    // Pinned to the manager's company, like the manager.
    const forced = await s.dev.get('/api/m/overview', { ...as(s.manager.id), 'x-company-id': String(other.body.id) });
    expect(forced.body.company.name).toBe('Acme Builders');
    expect((await s.dev.get('/api/dev/companies', as(s.manager.id))).status).toBe(403);
    // Other tabs of the same browser are still the owner.
    expect((await s.dev.get('/api/auth/me')).body).toMatchObject({ user: { role: 'developer' }, owner: null });
    expect((await s.dev.get('/api/dev/companies')).status).toBe(200);
  });

  it('puts changes under the owner’s name and says whose account it was', async () => {
    const ali = s.workers[0]!;
    const date = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const created = await s.dev.post(
      '/api/m/shifts',
      { workerIds: [ali.id], siteId: s.siteId, dates: [date], start: '08:00', end: '16:00' },
      as(s.manager.id),
    );
    expect(created.status).toBe(200);
    const [latest] = await history();
    expect(latest).toMatchObject({ action: 'shift.create', actorName: 'Owner', actorRole: 'developer', actingAs: 'Maria Manager', companyId: s.companyId });
    // The manager's own work is recorded as before.
    const m = new Client(app);
    await m.login('maria', 'manager-pass-1');
    await m.delete(`/api/m/shifts/${created.body[0].id}`);
    expect((await history())[0]).toMatchObject({ action: 'shift.delete', actorName: 'Maria Manager', actorRole: 'manager', actingAs: null });
  });

  it('records each visit once', async () => {
    const ali = s.workers[0]!;
    for (let i = 0; i < 4; i++) await s.dev.get('/api/auth/me', as(ali.id));
    await s.dev.get('/api/auth/me', as(s.workers[1]!.id));
    const visits = (await history()).filter((a) => a.action === 'user.open_account');
    expect(visits.map((v) => v.summary)).toEqual(['Entered the account of Bea Worker', 'Entered the account of Ali Worker']);
    expect(visits[0]).toMatchObject({ actorName: 'Owner', actingAs: null, companyId: s.companyId });
  });

  it('opens accounts that are turned off, locked, in a closed company or still have their first password', async () => {
    const bea = s.workers[1]!;
    await s.dev.post(`/api/dev/users/${bea.id}/reset-password`, { mustChangePassword: true });
    await s.dev.patch(`/api/dev/users/${bea.id}`, { active: false });
    await s.dev.patch(`/api/dev/companies/${s.companyId}`, { active: false });
    const me = await s.dev.get('/api/auth/me', as(bea.id));
    expect(me.status).toBe(200);
    expect(me.body.user.mustChangePassword).toBe(false);
    expect((await s.dev.get('/api/worker/home', as(bea.id))).status).toBe(200);
    expect((await s.dev.get('/api/m/live', as(s.manager.id))).status).toBe(200);
    // Nothing changed for the person: the first password still has to be replaced by them.
    expect(row('SELECT must_change_password AS n FROM users WHERE id = ?', bea.id).n).toBe(1);
  });

  it('does not make the person look active', async () => {
    const carl = s.workers[2]!;
    await s.dev.get('/api/auth/me', as(carl.id));
    await s.dev.get('/api/worker/home', as(carl.id));
    expect(row('SELECT last_seen_at, last_login_at FROM users WHERE id = ?', carl.id)).toEqual({ last_seen_at: null, last_login_at: null });
    expect(row('SELECT count(*) AS n FROM sessions WHERE user_id = ?', carl.id).n).toBe(0);
  });
});

describe('who may open accounts', () => {
  it('refuses managers, workers and strangers', async () => {
    const ali = s.workers[0]!;
    const bea = s.workers[1]!;
    const m = new Client(app);
    await m.login('maria', 'manager-pass-1');
    const w = new Client(app);
    await w.login('ali', 'ali-pass-1');
    for (const [who, target] of [[m, ali.id], [w, bea.id], [w, s.manager.id], [w, ali.id]] as const) {
      expect((await who.get('/api/auth/me', as(target))).status).toBe(403);
      expect((await who.get('/api/worker/home', as(target))).status).toBe(403);
      expect((await who.post('/api/auth/change-password', { newPassword: 'stolen-pass-1' }, as(target))).status).toBe(403);
    }
    expect((await new Client(app).get('/api/auth/me', as(ali.id))).status).toBe(401);
    // And the shortcut without the old password exists only for the owner.
    expect((await w.post('/api/auth/change-password', { newPassword: 'whatever-99' })).body.error.code).toBe('WRONG_PASSWORD');
    expect((await w.post('/api/worker/by-hand', { type: 'in', siteId: s.siteId, reason: 'please' })).status).toBe(403);
  });

  it('refuses owner accounts, unknown people and nonsense', async () => {
    const second = await s.dev.post('/api/dev/users', { role: 'developer', username: 'second', fullName: 'Second Owner', password: 'second-pass-1' });
    expect((await s.dev.get('/api/auth/me', as(second.body.user.id))).status).toBe(403);
    expect((await s.dev.get('/api/auth/me', as(99999))).status).toBe(404);
    for (const bad of ['0', '-1', 'abc', '1 OR 1=1', '']) expect((await s.dev.get('/api/auth/me', { 'x-act-as': bad })).status).toBe(404);
  });

  it('needs the owner to be fully signed in', async () => {
    const setup = await s.dev.post('/api/auth/totp/setup');
    await s.dev.post('/api/auth/totp/enable', { code: totpCode(setup.body.secret, currentStep()) });
    const half = new Client(app);
    expect((await half.post('/api/auth/login', { username: 'owner', password: 'owner-pass-1' })).body.needsTotp).toBe(true);
    expect((await half.get('/api/auth/me', as(s.workers[0]!.id))).body.error.code).toBe('MFA_REQUIRED');
    app.ctx.db.prepare("UPDATE users SET must_change_password = 1 WHERE username = 'owner'").run();
    expect((await s.dev.get('/api/auth/me', as(s.workers[0]!.id))).body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });
});

describe('changes in an opened account', () => {
  it('checks a worker in and out by hand, without pretending it came from their phone', async () => {
    const ali = s.workers[0]!;
    const home = await s.dev.get('/api/worker/home', as(ali.id));
    expect(home.body.byHand.sites.map((x: { name: string }) => x.name)).toEqual(['Main Yard', 'North Depot']);
    expect(home.body.byHand.siteId).toBeNull(); // Two workplaces and no shift: the owner picks.
    expect((await s.dev.post('/api/worker/by-hand', { type: 'in', reason: 'Phone broken' }, as(ali.id))).body.error.message).toBe('Choose a workplace.');
    expect((await s.dev.post('/api/worker/by-hand', { type: 'in', siteId: s.siteId, reason: '' }, as(ali.id))).status).toBe(400);
    expect((await s.dev.post('/api/worker/by-hand', { type: 'out', reason: 'Phone broken' }, as(ali.id))).body.error.code).toBe('NOT_IN');

    const inRes = await s.dev.post('/api/worker/by-hand', { type: 'in', siteId: s.siteId, reason: 'Phone broken' }, as(ali.id));
    expect(inRes.status).toBe(200);
    expect((await s.dev.post('/api/worker/by-hand', { type: 'in', siteId: s.siteId, reason: 'Phone broken' }, as(ali.id))).body.error.code).toBe('ALREADY_IN');
    expect((await s.dev.get('/api/worker/home', as(ali.id))).body.openEntry.siteName).toBe('Main Yard');
    expect(row('SELECT count(*) AS n FROM punches').n).toBe(0);
    app.ctx.db.prepare('UPDATE time_entries SET clock_in_at = ?').run(new Date(Date.now() - 3 * 3_600_000).toISOString());

    const outRes = await s.dev.post('/api/worker/by-hand', { type: 'out', reason: 'Phone broken' }, as(ali.id));
    expect(outRes.status).toBe(200);
    const today = new Date().toISOString().slice(0, 10);
    const m = new Client(app);
    await m.login('maria', 'manager-pass-1');
    const [entry] = (await m.get(`/api/m/entries?from=${new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)}&to=${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}`)).body;
    expect(today).toBeTruthy();
    expect(entry).toMatchObject({ workerId: ali.id, source: 'manual', status: 'closed', minutes: 180, editedByName: 'Owner', note: 'Phone broken' });
    const actions = (await history()).slice(0, 2);
    expect(actions.map((a) => a.action)).toEqual(['entry.update', 'entry.create']);
    expect(actions.every((a) => a.actorName === 'Owner' && a.actingAs === 'Ali Worker')).toBe(true);
  });

  it('suggests the workplace of the running shift', async () => {
    const ali = s.workers[0]!;
    const now = Date.now();
    app.ctx.db
      .prepare('INSERT INTO shifts (company_id, site_id, worker_id, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(s.companyId, s.site2Id, ali.id, new Date(now - 3_600_000).toISOString(), new Date(now + 3_600_000).toISOString(), 'x', 'x');
    expect((await s.dev.get('/api/worker/home', as(ali.id))).body.byHand.siteId).toBe(s.site2Id);
  });

  it('lets the worker check out on their phone after the owner checked them in', async () => {
    const ali = s.workers[0]!;
    const { client, phone } = await workerWithPhone(app, ali);
    await s.dev.post('/api/worker/by-hand', { type: 'in', siteId: s.siteId, reason: 'Phone broken' }, as(ali.id));
    const out = await punch(client, phone, 'out', SITE);
    expect(out.body).toMatchObject({ result: 'accepted', type: 'out' });
  });

  it('closes a check-in made on the phone', async () => {
    const ali = s.workers[0]!;
    const { client, phone } = await workerWithPhone(app, ali);
    await punch(client, phone, 'in', SITE);
    backdatePunches(app, ali.id, 60);
    expect((await s.dev.post('/api/worker/by-hand', { type: 'out', reason: 'Forgot' }, as(ali.id))).status).toBe(200);
    expect(row('SELECT status, source FROM time_entries WHERE worker_id = ?', ali.id)).toEqual({ status: 'closed', source: 'app' });
  });

  it('never registers the owner’s browser as the worker’s phone, nor signs or receives anything for them', async () => {
    const ali = s.workers[0]!;
    const refused = async (path: string, body: unknown = {}) => {
      const res = await s.dev.post(path, body, as(ali.id));
      expect([path, res.status, res.body.error.code]).toEqual([path, 403, 'OWN_DEVICE_ONLY']);
    };
    const phone = await FakePhone.create();
    const envelope = await phone.sign({ v: 1 });
    await refused('/api/device/challenge');
    await refused('/api/device/register', envelope);
    await refused('/api/punch/challenge', { type: 'in', keyId: phone.keyId });
    await refused('/api/punch', envelope);
    await refused('/api/presence/1/challenge', { keyId: phone.keyId });
    await refused('/api/presence/1', envelope);
    await refused('/api/push/subscribe', { endpoint: 'https://push.example/x', keys: { p256dh: 'x'.repeat(20), auth: 'y'.repeat(20) } });
    await refused('/api/push/unsubscribe', { endpoint: 'https://push.example/x' });
    expect(row('SELECT count(*) AS n FROM devices').n).toBe(0);
    expect(row('SELECT count(*) AS n FROM push_subscriptions').n).toBe(0);
    // So the worker's real phone is still their first one, approved by itself.
    expect((await workerWithPhone(app, ali)).phone.keyId).toBeTruthy();
  });

  it('sets a new password without the old one and signs the person out', async () => {
    const ali = s.workers[0]!;
    const c = new Client(app);
    await c.login('ali', 'ali-pass-1');
    expect((await s.dev.post('/api/auth/change-password', { newPassword: 'short' }, as(ali.id))).body.error.code).toBe('WEAK_PASSWORD');
    expect((await s.dev.post('/api/auth/change-password', { newPassword: 'fresh-pass-77' }, as(ali.id))).status).toBe(200);
    expect((await c.get('/api/auth/me')).status).toBe(401);
    expect((await new Client(app).post('/api/auth/login', { username: 'ali', password: 'fresh-pass-77' })).status).toBe(200);
    // The owner is still signed in, with their own password.
    expect((await s.dev.get('/api/dev/overview')).status).toBe(200);
    expect((await new Client(app).post('/api/auth/login', { username: 'owner', password: 'owner-pass-1' })).status).toBe(200);
    expect((await history())[0]).toMatchObject({ action: 'user.reset_password', actorName: 'Owner', summary: 'Reset the password of Ali Worker' });
  });

  it('changes the account’s language and keeps the owner’s', async () => {
    const ali = s.workers[0]!;
    await s.dev.post('/api/auth/locale', { locale: 'ar' });
    await s.dev.post('/api/auth/locale', { locale: 'he' }, as(ali.id));
    expect(row('SELECT locale FROM users WHERE id = ?', ali.id).locale).toBe('he');
    expect((await s.dev.get('/api/auth/me')).body.user.locale).toBe('ar');
    expect((await history())[0]).toMatchObject({ action: 'user.update', actingAs: 'Ali Worker', details: { changes: { locale: 'he' } } });
  });

  it('can turn a manager’s two-step sign-in off, but not on', async () => {
    const m = new Client(app);
    await m.login('maria', 'manager-pass-1');
    expect((await s.dev.post('/api/auth/totp/setup', {}, as(s.manager.id))).body.error.code).toBe('OWN_DEVICE_ONLY');
    const setup = await m.post('/api/auth/totp/setup');
    await m.post('/api/auth/totp/enable', { code: totpCode(setup.body.secret, currentStep()) });
    expect((await s.dev.get('/api/m/live', as(s.manager.id))).status).toBe(200);
    expect((await s.dev.post('/api/auth/totp/disable', {}, as(s.manager.id))).status).toBe(200);
    expect(row('SELECT totp_enabled AS n FROM users WHERE id = ?', s.manager.id).n).toBe(0);
  });

  it('leaving an account does not sign the owner out', async () => {
    await s.dev.post('/api/auth/logout', {}, as(s.workers[0]!.id));
    expect((await s.dev.get('/api/auth/me')).body.user.role).toBe('developer');
    await s.dev.post('/api/auth/logout');
    expect((await s.dev.get('/api/auth/me', as(s.workers[0]!.id))).status).toBe(401);
  });
});

describe('staying signed in', () => {
  it('extends the browser’s cookie together with the session', async () => {
    const c = new Client(app);
    await c.login('ali', 'ali-pass-1');
    expect((await c.get('/api/auth/me')).headers['set-cookie']).toBeUndefined();
    app.ctx.db.prepare('UPDATE sessions SET last_seen_at = ?').run(new Date(Date.now() - 3_600_000).toISOString());
    const res = await c.get('/api/auth/me');
    expect(String(res.headers['set-cookie'])).toMatch(/onsite_sid=.+Max-Age=15552000/);
    // Signing out still wins over the extension.
    app.ctx.db.prepare('UPDATE sessions SET last_seen_at = ?').run(new Date(Date.now() - 3_600_000).toISOString());
    await c.post('/api/auth/logout');
    expect(c.cookies.has('onsite_sid')).toBe(false);
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });
});
