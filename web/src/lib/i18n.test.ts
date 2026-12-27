import { beforeAll, describe, expect, it, vi } from 'vitest';

// The module reads the page's address when it loads.
vi.stubGlobal('window', { location: { pathname: '/' } });
const { loadLocale, translate, translatePlain } = await import('./i18n');

const MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

describe('text direction', () => {
  beforeAll(async () => {
    await loadLocale('ar');
    await loadLocale('he');
  });

  it('keeps a name in its own direction', () => {
    expect(translate('he', 'worker.home.onSiteAt', { site: 'Main St.' })).toContain('\u2068Main St.\u2069');
  });

  it.each(['ar', 'he'] as const)('reads a time range inside a sentence from right to left in %s', (locale) => {
    const range = translate(locale, 'common.range', { from: '7:00', to: '15:30' });
    // U+2067: without it the browser falls back to left-to-right, and the shift seems to run from 15:30 to 7:00.
    expect(translate(locale, 'worker.home.todayShift', { range })).toContain(`\u2067${range}\u2069`);
  });

  it('adds no marks in English', () => {
    expect(translate('en', 'worker.home.todayShift', { range: '7:00 – 15:30' })).toBe('Today 7:00 – 15:30');
  });

  it.each(['en', 'ar', 'he'] as const)('writes the login message in %s without invisible characters', (locale) => {
    const text = translatePlain(locale, 'dev.credentials.message', {
      name: 'علي',
      app: 'OnSite',
      url: 'https://app.example',
      username: 'ali',
      password: 'k7mp-x4rt-9qwe',
    });
    expect(text).not.toMatch(MARKS);
    // The address has a line of its own (so it can be tapped), and username and password end theirs (so they can be copied).
    const lines = text.split('\n');
    expect(lines[1]).toBe('https://app.example');
    expect(lines[2]).toMatch(/: ali$/);
    expect(lines[3]).toMatch(/: k7mp-x4rt-9qwe$/);
  });
});
