import { flagInfo, type LiveCounts, type LiveResponse, type LiveRow, type LiveStatus, type TimeEntry } from '../../../shared/types';
import { changeCount, type DB } from '../db';
import type { CompanyRow } from '../db/rows';
import { addMinutes, dayRange, minutesBetween, nowIso, todayLocal } from '../lib/time';
import { companySettings, listSites, toSite } from './companies';
import { closeStaleEntries, ENTRY_SELECT, toTimeEntries, type EntryListRow } from './entries';
import { latestPresenceByWorker, type PresenceWithPosition } from './presence';
import { earliestStart, listShifts, shiftForEntry } from './shifts';

const STATUS_ORDER: Record<LiveStatus, number> = {
  late: 0,
  missing_checkout: 1,
  on_site: 2,
  upcoming: 3,
  absent: 4,
  checked_out: 5,
};

const boards = new WeakMap<DB, Map<string, { board: LiveResponse; changes: number; until: number }>>();

/**
 * The board for a manager's screen. Every open screen asks three times a minute, so while nothing in the database has
 * changed they share one answer, for up to a minute (lateness counts minutes). Any check-in or edit shows at once.
 */
export function getLiveBoard(db: DB, company: CompanyRow, siteId?: number): LiveResponse {
  const kept = boards.get(db) ?? new Map<string, { board: LiveResponse; changes: number; until: number }>();
  boards.set(db, kept);
  const key = `${company.id}/${siteId ?? ''}`;
  const last = kept.get(key);
  if (last && last.until > Date.now() && last.changes === changeCount(db)) return last.board;
  const board = getLive(db, company, { siteId });
  kept.set(key, { board, changes: changeCount(db), until: Date.now() + 60_000 });
  return board;
}

/** Today's attendance board: every scheduled shift plus anyone checked in without a shift. */
export function getLive(db: DB, company: CompanyRow, opts: { siteId?: number; now?: string } = {}): LiveResponse {
  const tz = company.timezone;
  const now = opts.now ?? nowIso();
  const date = todayLocal(tz, now);
  const day = dayRange(date, tz);
  const settings = companySettings(company);
  closeStaleEntries(db, now, { companyId: company.id });

  const sites = listSites(db, company.id, true).map(toSite);
  const shifts = listShifts(db, company.id, day.start, day.end, { siteId: opts.siteId });
  // Checked in today, still checked in, or belonging to a shift of today. Three lookups with an index each: joined by OR,
  // the database would read all attendance there ever was, every time the board refreshes.
  const entryRows = db
    .prepare(
      `${ENTRY_SELECT}
       WHERE e.status <> 'void' AND e.id IN (
         SELECT id FROM time_entries WHERE company_id = @company AND clock_in_at >= @start AND clock_in_at < @end
         UNION
         SELECT id FROM time_entries WHERE +company_id = @company AND status = 'open'
         UNION
         SELECT te.id FROM shifts sh CROSS JOIN time_entries te ON te.shift_id = sh.id
         WHERE sh.company_id = @company AND sh.starts_at > @earliest AND sh.starts_at < @end AND sh.ends_at > @start)
       ORDER BY e.clock_in_at`,
    )
    .all({ company: company.id, start: day.start, end: day.end, earliest: earliestStart(day.start) }) as EntryListRow[];
  const entries = toTimeEntries(db, entryRows, settings.lateGraceMin).filter(
    (e) => !opts.siteId || e.siteId === opts.siteId || shifts.some((s) => s.id === e.shiftId),
  );
  const workers = new Map(
    (
      db.prepare("SELECT id, full_name, phone FROM users WHERE company_id = ? AND role = 'worker'").all(company.id) as Array<{
        id: number;
        full_name: string;
        phone: string;
      }>
    ).map((w) => [w.id, w]),
  );
  const presence = latestPresenceByWorker(db, company.id, day.start);

  // Attach entries to shifts: linked ones directly, unlinked ones by time (see shiftForEntry).
  const byShift = new Map<number, TimeEntry[]>();
  const loose: TimeEntry[] = [];
  for (const e of entries) {
    let shiftId = e.shiftId && shifts.some((s) => s.id === e.shiftId) ? e.shiftId : null;
    if (!shiftId && !e.shiftId) shiftId = shiftForEntry(shifts, e, settings.earlyCheckInMin, now)?.id ?? null;
    if (shiftId) byShift.set(shiftId, [...(byShift.get(shiftId) ?? []), e]);
    else if (!e.shiftId) loose.push(e);
  }

  const rows: LiveRow[] = [];
  const grace = settings.lateGraceMin;
  for (const shift of shifts) {
    const worker = workers.get(shift.worker_id);
    if (!worker) continue;
    const list = byShift.get(shift.id) ?? [];
    const open = list.find((e) => e.status === 'open');
    const incomplete = list.find((e) => e.status === 'incomplete');
    const first = list[0];
    const last = list[list.length - 1];
    let status: LiveStatus;
    let late: number | null = first ? first.lateMinutes : null;
    let leftEarly: number | null = null;
    let entry: TimeEntry | undefined;
    if (open) {
      status = 'on_site';
      entry = open;
    } else if (incomplete) {
      status = 'missing_checkout';
      entry = incomplete;
    } else if (last) {
      status = 'checked_out';
      entry = last;
      const early = last.clockOutAt ? minutesBetween(last.clockOutAt, shift.ends_at) : 0;
      leftEarly = early > grace ? early : null;
    } else if (now < addMinutes(shift.starts_at, grace)) {
      status = 'upcoming';
    } else if (now < shift.ends_at) {
      status = 'late';
      late = minutesBetween(shift.starts_at, now);
    } else {
      status = 'absent';
    }
    rows.push(
      buildRow(`shift-${shift.id}`, worker, status, late, leftEarly, entry, list, presence.get(worker.id) ?? null, {
        id: shift.id,
        startsAt: shift.starts_at,
        endsAt: shift.ends_at,
        siteId: shift.site_id,
        siteName: shift.site_name,
      }),
    );
  }

  // Check-ins without a shift: one row per worker, showing the latest entry.
  const looseByWorker = new Map<number, TimeEntry[]>();
  for (const e of loose) looseByWorker.set(e.workerId, [...(looseByWorker.get(e.workerId) ?? []), e]);
  for (const [workerId, list] of looseByWorker) {
    const worker = workers.get(workerId);
    if (!worker) continue;
    const entry = list.find((e) => e.status === 'open') ?? list.find((e) => e.status === 'incomplete') ?? list[list.length - 1]!;
    const status: LiveStatus =
      entry.status === 'open' ? 'on_site' : entry.status === 'incomplete' ? 'missing_checkout' : 'checked_out';
    rows.push(buildRow(`entry-${entry.id}`, worker, status, null, null, entry, list, presence.get(workerId) ?? null, null));
  }

  rows.sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      Number(b.needsReview) - Number(a.needsReview) ||
      (a.shift?.startsAt ?? a.entry?.clockInAt ?? '').localeCompare(b.shift?.startsAt ?? b.entry?.clockInAt ?? '') ||
      a.worker.name.localeCompare(b.worker.name),
  );

  const counts: LiveCounts = {
    total: rows.length,
    onSite: rows.filter((r) => r.status === 'on_site').length,
    late: rows.filter((r) => r.status === 'late').length,
    absent: rows.filter((r) => r.status === 'absent').length,
    checkedOut: rows.filter((r) => r.status === 'checked_out').length,
    upcoming: rows.filter((r) => r.status === 'upcoming').length,
    missingCheckout: rows.filter((r) => r.status === 'missing_checkout').length,
    lateArrivals: rows.filter((r) => r.lateMinutes !== null && r.status !== 'late').length,
    review: rows.filter((r) => r.needsReview).length,
  };
  return { now, date, timezone: tz, sites, rows, counts };
}

function buildRow(
  key: string,
  worker: { id: number; full_name: string; phone: string },
  status: LiveStatus,
  lateMinutes: number | null,
  leftEarlyMinutes: number | null,
  entry: TimeEntry | undefined,
  list: TimeEntry[],
  presence: PresenceWithPosition | null,
  shift: LiveRow['shift'],
): LiveRow {
  const punch = entry ? (entry.outPunch ?? entry.inPunch) : null;
  let location: LiveRow['location'] =
    punch && punch.lat !== null && punch.lng !== null
      ? { lat: punch.lat, lng: punch.lng, accuracy: punch.accuracy, at: punch.at, kind: punch.type }
      : null;
  const answered = presence?.check.respondedAt;
  if (presence && answered && presence.lat !== null && presence.lng !== null && (!location || answered > location.at)) {
    location = { lat: presence.lat, lng: presence.lng, accuracy: presence.accuracy, at: answered, kind: 'check' };
  }
  const flags = new Set<string>();
  for (const e of list) for (const f of e.flags) if (flagInfo(f).severity !== 'info') flags.add(f);
  return {
    key,
    worker: { id: worker.id, name: worker.full_name, phone: worker.phone },
    shift,
    status,
    lateMinutes,
    leftEarlyMinutes,
    entry: entry
      ? { id: entry.id, clockInAt: entry.clockInAt, clockOutAt: entry.clockOutAt, siteName: entry.siteName, status: entry.status }
      : null,
    location,
    needsReview: list.some((e) => e.needsReview),
    flags: [...flags],
    selfieId: punch?.selfieId ?? null,
    presence: presence?.check ?? null,
  };
}
