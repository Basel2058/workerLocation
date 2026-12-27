import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, makeApp, punch, queriesOf, seed, SITE, workerWithPhone, type Seeded } from './helpers';

// What a real company has after a few weeks. helpers.ts makes queries fail here that Cloudflare would refuse.
let app: FastifyInstance;
let s: Seeded;
let manager: Client;
const DAY = 86_400_000;
const day = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString().slice(0, 10);

beforeEach(async () => {
  app = await makeApp();
  s = await seed(app);
  manager = new Client(app);
  await manager.login('maria', 'manager-pass-1');
});
afterEach(async () => {
  await app.close();
});

/** Three workers, `days` working days each, every day with a check-in and a check-out from the phone. */
function workDays(days: number): number {
  const { db } = app.ctx;
  const punch = db.prepare(
    `INSERT INTO punches (company_id, worker_id, site_id, type, result, at, lat, lng, accuracy, created_at) VALUES (?, ?, ?, ?, 'accepted', ?, 1, 1, 5, ?)`,
  );
  const entry = db.prepare(
    `INSERT INTO time_entries (company_id, worker_id, site_id, clock_in_at, clock_out_at, status, source, in_punch_id, out_punch_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'closed', 'app', ?, ?, ?, ?)`,
  );
  let count = 0;
  for (const w of s.workers) {
    for (let d = 1; d <= days; d++) {
      const from = `${day(d)}T06:00:00.000Z`;
      const to = `${day(d)}T14:00:00.000Z`;
      const a = punch.run(s.companyId, w.id, s.siteId, 'in', from, from).lastInsertRowid;
      const b = punch.run(s.companyId, w.id, s.siteId, 'out', to, to).lastInsertRowid;
      entry.run(s.companyId, w.id, s.siteId, from, to, a, b, from, to);
      count++;
    }
  }
  return count;
}

describe('a company with weeks of attendance', () => {
  it('shows hours, check-ins and CSV files for a whole month', async () => {
    const count = workDays(30);
    expect(count).toBe(90); // 180 check-ins and check-outs.
    const range = `from=${day(31)}&to=${day(0)}`;
    const sheet = await manager.get(`/api/m/timesheets?${range}`);
    expect(sheet.status).toBe(200);
    expect(sheet.body.totals.workedMinutes).toBe(count * 8 * 60);
    const entries = await manager.get(`/api/m/entries?${range}`);
    expect(entries.body).toHaveLength(count);
    expect(entries.body.every((e: { inPunch: unknown; outPunch: unknown }) => e.inPunch && e.outPunch)).toBe(true);
    for (const kind of ['summary.csv', 'entries.csv']) expect((await manager.get(`/api/m/export/${kind}?${range}`)).status).toBe(200);
    expect((await manager.get(`/api/m/workers/${s.workers[0]!.id}`)).status).toBe(200);
    expect((await manager.get('/api/m/live')).status).toBe(200);
    expect((await manager.get('/api/m/reviews')).status).toBe(200);
  });
});

describe('pages that refresh by themselves', () => {
  // They ask all day long, on every open phone and screen. Cloudflare's free plan allows 5 million rows a day for the whole
  // app and stops it until midnight UTC after that, so none of them may walk through past records.
  const GROWING = /^(SCAN|SEARCH) (shifts|sh|time_entries|e|te|punches|p|presence_checks|pc|security_events|ev|system_logs|audit_log|a)\b/;
  // By id, from a certain time on, or by an index that holds only what is still open.
  const FEW_ROWS =
    /INTEGER PRIMARY KEY|rowid=|>\?|shift_id=\?|status=\?|INDEX (punches_pending|punches_refused|entries_one_open|entries_incomplete|presence_pending|security_open|security_serious|system_logs_errors)\b/;

  it('read only the few rows they show', async () => {
    const { client: worker } = await workerWithPhone(app, s.workers[0]!);
    const asked: Array<[Client, string]> = [
      [worker, '/api/worker/home'],
      [manager, '/api/m/overview'],
      [manager, '/api/m/live'],
      [manager, '/api/m/reviews'],
      [manager, '/api/m/team'],
      [s.dev, '/api/dev/overview'],
    ];
    const slow: string[] = [];
    for (const [client, path] of asked) {
      const queries = await queriesOf(async () => expect((await client.get(path)).status).toBe(200));
      expect(queries.length).toBeGreaterThan(2);
      for (const { sql, args } of queries) {
        const plan = app.ctx.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>;
        for (const { detail } of plan) {
          if (GROWING.test(detail) && !FEW_ROWS.test(detail) && !/LIMIT 1\b/.test(sql)) slow.push(`${path}: ${detail}`);
        }
      }
    }
    expect(slow).toEqual([]);
  });

  it('share one board while nothing changes, and show a change at once', async () => {
    const { client, phone } = await workerWithPhone(app, s.workers[0]!);
    const board = async () => (await manager.get('/api/m/live')).body;
    expect((await board()).counts.onSite).toBe(0);
    const again = await queriesOf(board);
    expect(again.filter((q) => /time_entries|shifts/.test(q.sql))).toEqual([]);
    expect((await punch(client, phone, 'in', SITE)).body.result).toBe('accepted');
    expect((await board()).counts.onSite).toBe(1);
    // Each workplace has its own board.
    expect((await manager.get(`/api/m/live?siteId=${s.site2Id}`)).body.counts.total).toBe(0);
    expect((await manager.get(`/api/m/live?siteId=${s.siteId}`)).body.counts.total).toBe(1);
  });
});

describe('today’s board', () => {
  const HOUR = 3_600_000;
  const shift = (workerId: number, from: number, to: number) =>
    Number(
      app.ctx.db
        .prepare('INSERT INTO shifts (company_id, site_id, worker_id, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(s.companyId, s.siteId, workerId, new Date(from).toISOString(), new Date(to).toISOString(), 'x', 'x').lastInsertRowid,
    );
  const entry = (workerId: number, from: number, to: number | null, status: string, shiftId: number | null = null) =>
    app.ctx.db
      .prepare(
        `INSERT INTO time_entries (company_id, worker_id, site_id, shift_id, clock_in_at, clock_out_at, status, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'app', 'x', 'x')`,
      )
      .run(s.companyId, workerId, s.siteId, shiftId, new Date(from).toISOString(), to ? new Date(to).toISOString() : null, status);

  it('has last night’s shift, people still there since yesterday, and nothing older or removed', async () => {
    const [ali, bea, carl] = s.workers as [Seeded['workers'][0], Seeded['workers'][0], Seeded['workers'][0]];
    // Whatever time the test runs, Bea has not been there long enough to count as having forgotten to check out.
    app.ctx.db.prepare("UPDATE companies SET settings = json_set(settings, '$.maxOpenHours', 72)").run();
    // Midnight where the company is.
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Amman' });
    const offset = Date.parse(new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Amman' }).replace(' ', 'T') + 'Z') - Date.now();
    const midnight = Date.parse(`${today}T00:00:00Z`) - Math.round(offset / 60_000) * 60_000;
    const night = shift(ali.id, midnight - 2 * HOUR, midnight + 6 * HOUR);
    entry(ali.id, midnight - 2 * HOUR, midnight - HOUR, 'closed', night);
    entry(bea.id, midnight - 3 * HOUR, null, 'open');
    entry(carl.id, midnight - 5 * HOUR, midnight - HOUR, 'closed'); // Yesterday, over.
    entry(carl.id, Date.now() - 60_000, Date.now(), 'void');
    shift(carl.id, midnight - 30 * HOUR, midnight - 22 * HOUR);
    const rows = (await manager.get('/api/m/live')).body.rows as Array<{ worker: { id: number }; status: string; shift: { id: number } | null }>;
    expect(rows.map((r) => [r.worker.id, r.status, r.shift?.id ?? null]).sort()).toEqual([
      [ali.id, 'checked_out', night],
      [bea.id, 'on_site', null],
    ]);
  });

  it('shows the latest check-in in the team, not the one written down last', async () => {
    const ali = s.workers[0]!;
    entry(ali.id, Date.now() - 2 * HOUR, Date.now() - HOUR, 'closed');
    entry(ali.id, Date.now() - 200 * HOUR, Date.now() - 195 * HOUR, 'closed'); // Added by hand afterwards, for last week.
    const team = (await manager.get('/api/m/team')).body as Array<{ id: number; lastEntry: { clockInAt: string } | null }>;
    expect(Date.now() - Date.parse(team.find((w) => w.id === ali.id)!.lastEntry!.clockInAt)).toBeLessThan(3 * HOUR);
    expect(team.find((w) => w.id === s.workers[1]!.id)!.lastEntry).toBeNull();
  });
});

describe('searching', () => {
  const name = 'عبد الرحمن محمد أبو حسين الأحمد المقدسي'; // 70 bytes; Cloudflare's LIKE stops at 50.

  it('finds people by a long Arabic name, by part of a word and in any case', async () => {
    await s.dev.patch(`/api/dev/users/${s.workers[0]!.id}`, { fullName: name });
    const find = async (q: string) => (await s.dev.get(`/api/dev/users?q=${encodeURIComponent(q)}`)).body.map((u: { id: number }) => u.id);
    expect(await find(name)).toEqual([s.workers[0]!.id]);
    expect(await find('حسين')).toEqual([s.workers[0]!.id]);
    expect(await find('BEA')).toEqual([s.workers[1]!.id]);
    // These mean themselves, not "anything".
    expect(await find('%')).toEqual([]);
    expect(await find('_')).toEqual([]);
  });

  it('finds changes by a long name, also when they were made in that account', async () => {
    const ali = s.workers[0]!;
    await s.dev.patch(`/api/dev/users/${ali.id}`, { fullName: name });
    await s.dev.post('/api/auth/locale', { locale: 'he' }, { 'x-act-as': String(ali.id) });
    const found = (await s.dev.get(`/api/dev/audit?q=${encodeURIComponent(name)}`)).body.items as Array<{ action: string; actingAs: string | null }>;
    expect(found.some((a) => a.actingAs === name)).toBe(true);
    expect((await s.dev.get('/api/dev/audit?q=USER.UPDATE')).body.items.length).toBeGreaterThan(0);
  });
});
