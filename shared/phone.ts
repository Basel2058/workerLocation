// Phone numbers as people type or paste them ("052-603-7363", "٠٥٢٦٠٣٧٣٦٣", "+972 (0)52 603 7363") and the full
// international number that WhatsApp links need ("972526037363"). WhatsApp does not understand local numbers.

import { stripInvisible } from './text';

/** A typed or pasted number with plain digits, spaces and dashes, otherwise left as it was written. */
export function cleanPhone(raw: string): string {
  return stripInvisible(raw)
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)) // Arabic digits ٠-٩
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0)) // Persian digits ۰-۹
    .replace(/\uff0b/g, '+')
    .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

interface Country {
  /** Calling code: 972 for Israel. */
  code: string;
  /** What local numbers start with and international ones leave out: the 0 of 052. */
  trunk: string;
  /** Digits of a mobile number without the trunk prefix. */
  length: number;
}

const country = (code: string, trunk: string, length: number): Country => ({ code, trunk, length });
const ISRAEL = country('972', '0', 9);
const PALESTINE = country('970', '0', 9);
const NORTH_AMERICA = country('1', '1', 10);

/** The country a company is in, by its time zone. */
const BY_TIME_ZONE: Record<string, Country> = {
  'Asia/Jerusalem': ISRAEL,
  'Asia/Tel_Aviv': ISRAEL,
  'Asia/Hebron': PALESTINE,
  'Asia/Gaza': PALESTINE,
  'Asia/Amman': country('962', '0', 9),
  'Asia/Beirut': country('961', '0', 8),
  'Asia/Damascus': country('963', '0', 9),
  'Asia/Baghdad': country('964', '0', 10),
  'Asia/Riyadh': country('966', '0', 9),
  'Asia/Dubai': country('971', '0', 9),
  'Asia/Qatar': country('974', '', 8),
  'Asia/Bahrain': country('973', '', 8),
  'Asia/Kuwait': country('965', '', 8),
  'Asia/Muscat': country('968', '', 8),
  'Asia/Aden': country('967', '0', 9),
  'Africa/Cairo': country('20', '0', 10),
  'Africa/Tripoli': country('218', '0', 9),
  'Africa/Tunis': country('216', '', 8),
  'Africa/Algiers': country('213', '0', 9),
  'Africa/Casablanca': country('212', '0', 9),
  'Africa/Khartoum': country('249', '0', 9),
  'Europe/Istanbul': country('90', '0', 10),
  'Asia/Nicosia': country('357', '', 8),
  'Europe/London': country('44', '0', 10),
  'Europe/Dublin': country('353', '0', 9),
  'Europe/Paris': country('33', '0', 9),
  'Europe/Berlin': country('49', '0', 10),
  'Europe/Madrid': country('34', '', 9),
  'Europe/Lisbon': country('351', '', 9),
  'Europe/Rome': country('39', '', 10),
  'Europe/Amsterdam': country('31', '0', 9),
  'Europe/Brussels': country('32', '0', 9),
  'Europe/Zurich': country('41', '0', 9),
  'Europe/Vienna': country('43', '0', 10),
  'Europe/Stockholm': country('46', '0', 9),
  'Europe/Oslo': country('47', '', 8),
  'Europe/Copenhagen': country('45', '', 8),
  'Europe/Helsinki': country('358', '0', 9),
  'Europe/Warsaw': country('48', '', 9),
  'Europe/Prague': country('420', '', 9),
  'Europe/Budapest': country('36', '06', 9),
  'Europe/Bucharest': country('40', '0', 9),
  'Europe/Sofia': country('359', '0', 9),
  'Europe/Athens': country('30', '', 10),
  'Europe/Kyiv': country('380', '0', 9),
  'Europe/Kiev': country('380', '0', 9),
  'Europe/Moscow': country('7', '8', 10),
  'Asia/Tbilisi': country('995', '0', 9),
  'Asia/Karachi': country('92', '0', 10),
  'Asia/Kolkata': country('91', '0', 10),
  'Asia/Calcutta': country('91', '0', 10),
  'Australia/Sydney': country('61', '0', 9),
  'Australia/Melbourne': country('61', '0', 9),
  'Australia/Brisbane': country('61', '0', 9),
  'Australia/Perth': country('61', '0', 9),
  'America/New_York': NORTH_AMERICA,
  'America/Detroit': NORTH_AMERICA,
  'America/Chicago': NORTH_AMERICA,
  'America/Denver': NORTH_AMERICA,
  'America/Phoenix': NORTH_AMERICA,
  'America/Los_Angeles': NORTH_AMERICA,
  'America/Toronto': NORTH_AMERICA,
  'America/Vancouver': NORTH_AMERICA,
};

const COUNTRIES = [...new Set(Object.values(BY_TIME_ZONE))];

/** Whether the country of a time zone is known, so that local numbers can be completed. */
export const knowsCountry = (timeZone: string | null | undefined): boolean => !!timeZone && !!BY_TIME_ZONE[timeZone];

/** Both countries dial each other's numbers locally: 056 and 059 are Palestinian, the other 05x prefixes Israeli. */
function localCountry(national: string, home: Country): Country {
  if (home !== ISRAEL && home !== PALESTINE) return home;
  if (/^5[69]/.test(national)) return PALESTINE;
  if (/^5/.test(national)) return ISRAEL;
  return home;
}

/**
 * The full number with its country code and without "+", as WhatsApp links need it, or null when the country
 * cannot be known. `timeZone` is the company's: it tells which country a local number belongs to.
 */
export function internationalDigits(raw: string, timeZone: string | null | undefined): string | null {
  const cleaned = cleanPhone(raw);
  let digits = cleaned.replace(/\D/g, '');
  let international = cleaned.startsWith('+');
  if (!international && digits.startsWith('00')) {
    international = true;
    digits = digits.slice(2);
  }
  // No country code starts with 0: "+052…" is a local number with a stray plus.
  if (digits.startsWith('0')) international = false;

  const home = timeZone ? BY_TIME_ZONE[timeZone] : undefined;
  if (!international && home) {
    // "972526037363", written in full but without the plus.
    const inFull = digits.startsWith(home.code) && digits.length >= home.code.length + home.length - 1;
    if (!inFull) {
      // The trunk 0 may be missing: spreadsheets drop it ("526037363").
      const national = home.trunk && digits.startsWith(home.trunk) ? digits.slice(home.trunk.length) : digits;
      if (national.length < 7) return null;
      digits = localCountry(national, home).code + national;
    }
    international = true;
  }
  if (!international) return null;

  // "+972 (0)52…": the 0 is only for calls inside the country.
  const target = COUNTRIES.find((c) => c.trunk === '0' && digits.startsWith(`${c.code}0`));
  if (target) digits = target.code + digits.slice(target.code.length + 1);
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}
