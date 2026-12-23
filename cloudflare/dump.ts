/**
 * The whole database as SQL text, streamed row by row so photos never fill the memory.
 * Turn it back into a normal database file with: sqlite3 onsite.db < onsite-backup.sql
 */
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

function literal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (v instanceof ArrayBuffer) return `X'${Buffer.from(v).toString('hex')}'`;
  // NUL characters would end the text early in the sqlite3 tool.
  return `'${String(v).replaceAll('\0', '').replaceAll("'", "''")}'`;
}

function* lines(sql: SqlStorage): Generator<string> {
  const objects = sql
    .exec("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'")
    .toArray() as Array<{ type: string; name: string; sql: string }>;
  yield 'PRAGMA foreign_keys=OFF;\nBEGIN;\n';
  for (const o of objects.filter((x) => x.type === 'table')) {
    yield `${o.sql};\n`;
    // In pages by rowid: an open cursor must not be held while other requests write.
    let last = -1;
    for (;;) {
      const page = sql.exec(`SELECT rowid AS "_rowid", * FROM ${quote(o.name)} WHERE rowid > ? ORDER BY rowid LIMIT 20`, last).toArray();
      if (!page.length) break;
      for (const row of page) {
        const { _rowid, ...cols } = row;
        last = _rowid as number;
        yield `INSERT INTO ${quote(o.name)} (${Object.keys(cols).map(quote).join(',')}) VALUES (${Object.values(cols).map(literal).join(',')});\n`;
      }
    }
  }
  for (const o of objects.filter((x) => x.type !== 'table')) yield `${o.sql};\n`;
  yield 'COMMIT;\n';
}

export function dumpDatabase(sql: SqlStorage): ReadableStream<Uint8Array> {
  const it = lines(sql);
  const enc = new TextEncoder();
  return new ReadableStream({
    pull(c) {
      let chunk = '';
      while (chunk.length < 64 * 1024) {
        const n = it.next();
        if (n.done) {
          if (chunk) c.enqueue(enc.encode(chunk));
          c.close();
          return;
        }
        chunk += n.value;
      }
      c.enqueue(enc.encode(chunk));
    },
  });
}
