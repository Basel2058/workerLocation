import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanPhone, internationalDigits } from '../../shared/phone';
import { generatePassword } from '../src/lib/crypto';
import { Client, makeApp, seed, type Seeded } from './helpers';

const ISRAEL = 'Asia/Jerusalem';

describe('international phone numbers', () => {
  it.each([
    ['052-603-7363', ISRAEL, '972526037363'],
    ['0526037363', ISRAEL, '972526037363'],
    ['526037363', ISRAEL, '972526037363'], // Excel drops the leading 0.
    ['972526037363', ISRAEL, '972526037363'],
    ['+972 52-603-7363', ISRAEL, '972526037363'],
    ['00972526037363', ISRAEL, '972526037363'],
    ['+972 (0)52-603-7363', ISRAEL, '972526037363'],
    ['٠٥٢٦٠٣٧٣٦٣', ISRAEL, '972526037363'], // Arabic keyboard.
    ['\u202a+972 52\u2011603\u20117363\u202c', ISRAEL, '972526037363'], // Copied from a WhatsApp contact.
    ['04-8123456', ISRAEL, '97248123456'],
    ['059-912-3456', ISRAEL, '970599123456'],
    ['052-1234567', 'Asia/Hebron', '972521234567'],
    ['0599123456', 'Asia/Gaza', '970599123456'],
    ['079 123 4567', 'Asia/Amman', '962791234567'],
    ['03 123 456', 'Asia/Beirut', '9613123456'],
    ['010 1234 5678', 'Africa/Cairo', '201012345678'],
    ['5512 3456', 'Asia/Qatar', '97455123456'],
    ['07700 900123', 'Europe/London', '447700900123'],
    ['9123456789', 'Asia/Kolkata', '919123456789'], // Starts like India's own code, but is a local number.
    ['(212) 555-0123', 'America/New_York', '12125550123'],
    ['+44 7700 900123', ISRAEL, '447700900123'], // A foreign number stays as it is.
    ['+972526037363', null, '972526037363'],
  ])('%s in %s is %s', (typed, timeZone, expected) => {
    expect(internationalDigits(typed, timeZone)).toBe(expected);
  });

  it('gives nothing when the country is unknown or it is not a number', () => {
    expect(internationalDigits('0526037363', 'UTC')).toBeNull();
    expect(internationalDigits('0526037363', null)).toBeNull();
    expect(internationalDigits('', ISRAEL)).toBeNull();
    expect(internationalDigits('123', ISRAEL)).toBeNull();
  });

  it('cleans what people paste without changing how they write it', () => {
    expect(cleanPhone('\u202a+972 52\u2011603\u20117363\u202c')).toBe('+972 52-603-7363');
    expect(cleanPhone(' ٠٥٢-٦٠٣ ٧٣٦٣ ')).toBe('052-603 7363');
  });
});

describe('login details', () => {
  let app: FastifyInstance;
  let s: Seeded;
  beforeEach(async () => {
    app = await makeApp();
    s = await seed(app);
  });
  afterEach(async () => {
    await app.close();
  });

  it('accepts phone numbers typed on an Arabic keyboard or pasted from a contact', async () => {
    const id = s.workers[0]!.id;
    const arabic = await s.dev.patch(`/api/dev/users/${id}`, { phone: '٠٧٩١٢٣٤٥٦٧' });
    expect(arabic.status).toBe(200);
    expect(arabic.body.phone).toBe('0791234567');
    const pasted = await s.dev.patch(`/api/dev/users/${id}`, { phone: '\u202a+962 79\u2011123\u20114567\u202c' });
    expect(pasted.body.phone).toBe('+962 79-123-4567');
    expect((await s.dev.patch(`/api/dev/users/${id}`, { phone: 'call me' })).body.error.code).toBe('VALIDATION');
    expect((await s.dev.patch(`/api/dev/users/${id}`, { phone: '--------' })).body.error.code).toBe('VALIDATION');
    expect((await s.dev.patch(`/api/dev/users/${id}`, { phone: '' })).body.phone).toBe('');
  });

  it('tells which country a local number belongs to', async () => {
    const people = await s.dev.get(`/api/dev/users?companyId=${s.companyId}`);
    expect(people.body.every((u: { timezone: string }) => u.timezone === 'Asia/Amman')).toBe(true);
    const owners = await s.dev.get('/api/dev/users?role=developer');
    expect(owners.body[0].timezone).toBeNull();
  });

  it('signs in with a username and password copied from a chat, invisible characters included', async () => {
    const c = new Client(app);
    const res = await c.post('/api/auth/login', { username: '\u2068ali\u2069', password: '\u2068ali-pass-1\u2069 ' });
    expect(res.status).toBe(200);
    expect((await new Client(app).post('/api/auth/login', { username: 'ali', password: '\u2068ali-pass-2\u2069' })).status).toBe(401);
  });

  it('stores a pasted new password the way it would be typed', async () => {
    const c = new Client(app);
    await c.login('bea', 'bea-pass-1');
    const changed = await c.post('/api/auth/change-password', { currentPassword: 'bea-pass-1', newPassword: '\u2068new-secret-9\u2069' });
    expect(changed.status).toBe(200);
    expect((await new Client(app).post('/api/auth/login', { username: 'bea', password: 'new-secret-9' })).status).toBe(200);
  });

  it('accepts a password however it was stored: with spaces, with characters that join emoji, or older ones as typed', async () => {
    const { hashPassword, verifyPassword } = await import('../src/auth/password');
    const family = 'my 👨\u200d👩\u200d👧 family';
    expect(await verifyPassword(family, await hashPassword(family))).toBe(true);
    const spaced = ' two\u200b words ';
    expect(await verifyPassword(spaced, await hashPassword(spaced))).toBe(true);
    expect(await verifyPassword('two words', await hashPassword(spaced))).toBe(false);
  });

  it('generates passwords that start with a letter', () => {
    for (let i = 0; i < 2000; i++) expect(generatePassword()).toMatch(/^[a-z][a-z2-9]{3}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  });
});
