/**
 * OnSite on Cloudflare's free plan. The whole server runs inside one Durable Object, which keeps the SQLite
 * database. The web app's files are served by Cloudflare directly (see `assets` in wrangler.jsonc).
 */
import { createServer } from 'node:http';
import { handleAsNodeRequest } from 'cloudflare:node';
import { DurableObject } from 'cloudflare:workers';
import type { FastifyInstance } from 'fastify';
import Database from './sqlite';
import { dumpDatabase } from './dump';
import { buildApp } from '../server/src/app';
import { ensureDeveloper } from '../server/src/bootstrap';
import { loadConfig } from '../server/src/config';
import { migrate, type DB } from '../server/src/db';
import { nowIso } from '../server/src/lib/time';

interface Env {
  ONSITE: DurableObjectNamespace<OnSite>;
  BOOTSTRAP_DEV_PASSWORD?: string;
}

/**
 * One Node-style entry point for the life of this process; the port is only a name. Cloudflare may stop the object
 * and start it again in the same process, so the entry point stays and just hands requests to the newest app.
 */
const PORT = 3000;
let current: FastifyInstance | null = null;
createServer((req, res) => current!.routing(req, res)).listen(PORT);

const TICK_MS = 5 * 60_000;

export class OnSite extends DurableObject<Env> {
  private app!: FastifyInstance;
  private needsSetup = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      const db = new Database(ctx.storage) as unknown as DB;
      migrate(db);
      const config = loadConfig({
        env: 'production',
        dbFile: ':memory:', // no file on disk: skips the file-based backup and disk checks
        cookieSecure: process.env.COOKIE_SECURE !== 'false',
        webDir: '/none',
        trustProxy: true, // fetch() below writes the forwarding headers itself
        databaseBytes: () => ctx.storage.sql.databaseSize,
        logRequests: false,
      });
      // Never open the app without an owner password that only the owner knows.
      const owner = db.prepare("SELECT 1 FROM users WHERE role = 'developer' LIMIT 1").get();
      if (!owner && (config.bootstrapDeveloper.password ?? '').length < 8) this.needsSetup = true;
      else await ensureDeveloper(db, config, (m) => console.log(m));
      this.app = await buildApp(config, { db });
      await this.app.ready();
      current = this.app;
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + 10_000);
    });
  }

  override async fetch(request: Request): Promise<Response> {
    if (this.needsSetup) {
      return Response.json(
        { error: { code: 'SETUP', message: 'Setup: add the secret BOOTSTRAP_DEV_PASSWORD (8+ characters) in Cloudflare.' } },
        { status: 503 },
      );
    }
    // The caller's address comes from Cloudflare; anything the caller claims about itself is dropped.
    const inner = new Request(request);
    for (const h of ['x-forwarded-host', 'x-forwarded-proto', 'forwarded']) inner.headers.delete(h);
    inner.headers.set('x-forwarded-for', request.headers.get('cf-connecting-ip') ?? '127.0.0.1');
    const res = await handleAsNodeRequest(PORT, inner);
    // The route checked who is asking and wrote the change history; the data itself is streamed from here.
    if (res.headers.get('x-onsite-dump') === '1' && res.status === 200) {
      const headers = new Headers(res.headers);
      headers.delete('content-length');
      headers.delete('x-onsite-dump');
      headers.set('content-type', 'application/sql');
      headers.set('content-disposition', `attachment; filename="onsite-backup-${nowIso().slice(0, 16).replace(/[:T]/g, '-')}.sql"`);
      return new Response(dumpDatabase(this.ctx.storage.sql), { headers });
    }
    return res;
  }

  /** Background jobs: Cloudflare wakes the app every 5 minutes, even when nobody is using it. */
  override async alarm(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + TICK_MS);
    const { jobs } = this.app.ctx;
    for (const job of jobs.list()) {
      const last = job.lastStartedAt ? Date.parse(job.lastStartedAt) : 0;
      if (Date.now() - last >= job.intervalMs - 30_000) await jobs.run(job.name);
    }
  }
}

export default {
  fetch(request, env) {
    // One object for everything; created near the workers (Middle East) on first use.
    return env.ONSITE.get(env.ONSITE.idFromName('main'), { locationHint: 'me' }).fetch(request);
  },
} satisfies ExportedHandler<Env>;
