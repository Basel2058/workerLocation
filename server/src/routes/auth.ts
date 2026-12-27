import type { FastifyInstance, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { LOCALES } from '../../../shared/i18n';
import { stripInvisible } from '../../../shared/text';
import type { LoginResponse, MeResponse } from '../../../shared/types';
import { getDummyHash, hashPassword, passwordProblem, verifyPassword } from '../auth/password';
import {
  completeMfa,
  createSession,
  revokeSession,
  revokeUserSessions,
  SESSION_COOKIE,
  sessionTtlMs,
  setSessionCookie,
} from '../auth/sessions';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../auth/totp';
import type { CompanyRow, UserRow } from '../db/rows';
import { actorOf, rateLimit, requireAuth, requireOwnDevice } from '../http';
import { msg, tr } from '../i18n';
import { AppError, badRequest, forbidden, unauthorized } from '../lib/errors';
import { nowIso } from '../lib/time';
import { audit, securityEvent } from '../services/logs';
import { isLocked, toSessionUser } from '../services/users';

const MAX_FAILED_LOGINS = 8;
const LOCK_MINUTES = 15;

const loginSchema = z.object({
  username: z.string().trim().min(1).max(100),
  password: z.string().min(1).max(200),
});

export default async function authRoutes(app: FastifyInstance) {
  const { db, config } = app.ctx;

  const companyOf = (user: UserRow) =>
    user.company_id
      ? ((db.prepare('SELECT * FROM companies WHERE id = ?').get(user.company_id) as CompanyRow | undefined) ?? null)
      : null;

  /** The change history shows when the owner opened an account: once per visit, not for every page load. */
  function recordVisit(req: FastifyRequest): void {
    const { owner, user } = req.auth!;
    if (!owner) return;
    const recent = db
      .prepare(
        `SELECT 1 FROM audit_log WHERE id > (SELECT coalesce(max(id), 0) - 300 FROM audit_log)
           AND action = 'user.open_account' AND actor_id = ? AND entity_id = ? AND at > ?`,
      )
      .get(owner.id, String(user.id), new Date(Date.now() - 30 * 60_000).toISOString());
    if (recent) return;
    audit(db, { ...actorOf(req), actingAs: undefined }, 'user.open_account', {
      companyId: user.company_id,
      entity: 'user',
      entityId: user.id,
      summary: msg('Entered the account of {name}', { name: user.full_name }),
    });
  }

  app.post('/api/auth/login', async (req, reply): Promise<LoginResponse> => {
    const body = loginSchema.parse(req.body);
    const username = stripInvisible(body.username).trim().toLowerCase();
    rateLimit(req, `login-ip:${req.ip}`, 30, 15 * 60_000);
    rateLimit(req, `login-user:${username}`, 10, 15 * 60_000);

    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
    const invalid = () => new AppError(401, 'INVALID_CREDENTIALS', 'Wrong username or password.');
    if (!user) {
      await verifyPassword(body.password, await getDummyHash());
      securityEvent(db, {
        kind: 'login_failed',
        severity: 'info',
        message: msg('Sign-in with unknown username “{username}”', { username }),
        ip: req.ip,
      });
      throw invalid();
    }
    if (isLocked(user)) {
      const minutes = Math.max(1, Math.ceil((Date.parse(user.locked_until!) - Date.now()) / 60_000));
      throw new AppError(429, 'ACCOUNT_LOCKED', tr('Too many wrong passwords. Try again in {count} minutes.', { count: minutes }));
    }
    if (!(await verifyPassword(body.password, user.password_hash))) {
      const failed = user.failed_logins + 1;
      const lock = failed >= MAX_FAILED_LOGINS;
      db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(
        lock ? 0 : failed,
        lock ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : user.locked_until,
        user.id,
      );
      securityEvent(db, {
        companyId: user.company_id,
        userId: user.id,
        kind: lock ? 'account_locked' : 'login_failed',
        severity: lock ? 'warn' : 'info',
        message: lock
          ? msg('{name}’s account was locked for {minutes} minutes after {count} wrong passwords.', {
              name: user.full_name,
              minutes: LOCK_MINUTES,
              count: MAX_FAILED_LOGINS,
            })
          : msg('Wrong password for {name}.', { name: user.full_name }),
        ip: req.ip,
      });
      throw invalid();
    }
    if (!user.active) throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is turned off. Contact your manager.');
    const company = companyOf(user);
    if (company && !company.active && user.role !== 'developer') {
      throw new AppError(403, 'COMPANY_INACTIVE', 'This company account is not active. Contact the app owner.');
    }

    db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ?, last_seen_at = ? WHERE id = ?').run(
      nowIso(),
      nowIso(),
      user.id,
    );
    const mfa = !!user.totp_enabled;
    const session = createSession(db, user, req.ip, req.headers['user-agent'] ?? '', mfa);
    setSessionCookie(reply, config, session.token, mfa ? 10 * 60_000 : sessionTtlMs(user.role));
    if (mfa) return { needsTotp: true };
    return { user: toSessionUser(user, company) };
  });

  app.post('/api/auth/totp', async (req, reply): Promise<LoginResponse> => {
    const { code } = z.object({ code: z.string().max(20) }).parse(req.body);
    const auth = req.auth;
    if (!auth || !auth.session.mfa_pending) throw unauthorized();
    rateLimit(req, `totp:${auth.session.id}`, 6, 10 * 60_000, 'Too many wrong codes. Sign in again in a few minutes.');
    const step = auth.user.totp_secret ? verifyTotp(auth.user.totp_secret, code, auth.user.totp_last_step) : null;
    if (step === null) throw new AppError(401, 'INVALID_CODE', 'That code is not right. Use the current code from your app.');
    db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, auth.user.id);
    completeMfa(db, auth.session, auth.user);
    // Re-send the cookie with the full lifetime (the pending one expires in minutes).
    const token = req.cookies[SESSION_COOKIE]!;
    setSessionCookie(reply, config, token, sessionTtlMs(auth.user.role));
    return { user: toSessionUser(auth.user, auth.company) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    // Leaving someone's account does not sign the owner out.
    if (req.auth?.owner) return { ok: true };
    if (req.auth) revokeSession(db, req.auth.session.id);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req): Promise<MeResponse> => {
    const auth = requireAuth(req, { allowPasswordChange: true });
    const user = toSessionUser(auth.user, auth.company);
    if (!auth.owner) return { user, owner: null };
    recordVisit(req);
    // Choosing the first password is up to the person, so it does not stop the owner.
    return { user: { ...user, mustChangePassword: false }, owner: { id: auth.owner.id, name: auth.owner.full_name } };
  });

  // The language the person uses; notifications and messages to them follow it.
  app.post('/api/auth/locale', async (req) => {
    const auth = requireAuth(req, { allowPasswordChange: true });
    const { locale } = z.object({ locale: z.enum(LOCALES) }).parse(req.body);
    db.prepare('UPDATE users SET locale = ? WHERE id = ?').run(locale, auth.user.id);
    if (auth.owner) {
      audit(db, actorOf(req), 'user.update', {
        companyId: auth.user.company_id,
        entity: 'user',
        entityId: auth.user.id,
        summary: msg('Updated {name}', { name: auth.user.full_name }),
        details: { before: { locale: auth.user.locale }, changes: { locale } },
      });
    }
    return { ok: true };
  });

  app.post('/api/auth/change-password', async (req) => {
    const auth = requireAuth(req, { allowPasswordChange: true });
    const body = z.object({ currentPassword: z.string().max(200).default(''), newPassword: z.string().max(200) }).parse(req.body);
    rateLimit(req, `pwchange:${auth.user.id}`, 10, 15 * 60_000);
    // The owner sets a new password without knowing the old one, as in the owner console.
    if (!auth.owner && !(await verifyPassword(body.currentPassword, auth.user.password_hash))) {
      throw badRequest('Your current password is not right.', 'WRONG_PASSWORD');
    }
    const problem = passwordProblem(body.newPassword, auth.user.username);
    if (problem) throw badRequest(problem, 'WEAK_PASSWORD');
    if (body.newPassword === body.currentPassword) throw badRequest('Choose a password you have not used here before.', 'WEAK_PASSWORD');
    db.prepare(
      'UPDATE users SET password_hash = ?, must_change_password = 0, password_changed_at = ?, updated_at = ? WHERE id = ?',
    ).run(await hashPassword(body.newPassword), nowIso(), nowIso(), auth.user.id);
    revokeUserSessions(db, auth.user.id, auth.session.id);
    audit(db, actorOf(req), auth.owner ? 'user.reset_password' : 'user.change_password', {
      companyId: auth.user.company_id,
      entity: 'user',
      entityId: auth.user.id,
      summary: msg(auth.owner ? 'Reset the password of {name}' : '{name} changed their password', { name: auth.user.full_name }),
    });
    return { ok: true };
  });

  // Two-factor sign-in (authenticator app) — offered to managers and the developer.
  app.post('/api/auth/totp/setup', async (req) => {
    const auth = requireAuth(req);
    // It needs the person's own authenticator app; turned on by someone else, it would lock them out.
    requireOwnDevice(auth);
    if (auth.user.role === 'worker') throw forbidden();
    if (auth.user.totp_enabled) throw badRequest('Two-step sign-in is already on.');
    const secret = generateTotpSecret();
    db.prepare('UPDATE users SET totp_secret = ? WHERE id = ?').run(secret, auth.user.id);
    const url = otpauthUrl(secret, auth.user.username, config.appName);
    const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { secret, otpauthUrl: url, qrSvg };
  });

  app.post('/api/auth/totp/enable', async (req) => {
    const auth = requireAuth(req);
    requireOwnDevice(auth);
    const { code } = z.object({ code: z.string().max(20) }).parse(req.body);
    rateLimit(req, `totp-enable:${auth.user.id}`, 10, 10 * 60_000);
    if (!auth.user.totp_secret || auth.user.totp_enabled) throw badRequest('Start the setup again.');
    const step = verifyTotp(auth.user.totp_secret, code, null);
    if (step === null) throw badRequest('That code is not right. Check the time on your phone and try again.', 'INVALID_CODE');
    db.prepare('UPDATE users SET totp_enabled = 1, totp_last_step = ? WHERE id = ?').run(step, auth.user.id);
    audit(db, actorOf(req), 'user.totp_enable', {
      companyId: auth.user.company_id,
      entity: 'user',
      entityId: auth.user.id,
      summary: msg('{name} turned on two-step sign-in', { name: auth.user.full_name }),
    });
    return { ok: true };
  });

  app.post('/api/auth/totp/disable', async (req) => {
    const auth = requireAuth(req);
    const { password } = z.object({ password: z.string().max(200).default('') }).parse(req.body);
    rateLimit(req, `totp-disable:${auth.user.id}`, 10, 15 * 60_000);
    if (!auth.owner && !(await verifyPassword(password, auth.user.password_hash))) {
      throw badRequest('Your password is not right.', 'WRONG_PASSWORD');
    }
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = NULL WHERE id = ?').run(auth.user.id);
    audit(db, actorOf(req), auth.owner ? 'user.reset_2fa' : 'user.totp_disable', {
      companyId: auth.user.company_id,
      entity: 'user',
      entityId: auth.user.id,
      summary: msg(auth.owner ? 'Turned off two-step sign-in for {name}' : '{name} turned off two-step sign-in', { name: auth.user.full_name }),
    });
    return { ok: true };
  });
}
