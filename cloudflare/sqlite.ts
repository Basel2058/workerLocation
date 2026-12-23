/**
 * The part of better-sqlite3 that the server uses, on top of a Durable Object's built-in SQLite.
 * wrangler.jsonc points `import 'better-sqlite3'` here, so the server code stays the same on every host.
 */
type Value = string | number | null | ArrayBuffer;
type Row = Record<string, unknown>;

const bind = (v: unknown): Value => {
  if (v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  // Copy: a Buffer is usually a window into a bigger shared pool.
  if (v instanceof Uint8Array) return v.slice().buffer as ArrayBuffer;
  return v as Value;
};

const fromDb = (row: Row): Row => {
  for (const k in row) if (row[k] instanceof ArrayBuffer) row[k] = Buffer.from(row[k] as ArrayBuffer);
  return row;
};

class Statement {
  /** Names of @name parameters in order; SQL text in quotes is left alone. */
  private names: string[] = [];
  private text: string;
  constructor(
    private sql: SqlStorage,
    text: string,
  ) {
    this.text = text.replace(/'(?:[^']|'')*'|"[^"]*"|--[^\n]*|@([A-Za-z_]\w*)/g, (m, name?: string) => {
      if (!name) return m;
      this.names.push(name);
      return '?';
    });
  }
  private args(args: unknown[]): Value[] {
    if (!this.names.length) return args.map(bind);
    const values = args[0] as Record<string, unknown>;
    return this.names.map((n) => {
      if (!(n in values)) throw new Error(`Missing SQL parameter ${n}`);
      return bind(values[n]);
    });
  }
  all(...args: unknown[]): Row[] {
    return this.sql.exec(this.text, ...this.args(args)).toArray().map(fromDb);
  }
  get(...args: unknown[]): Row | undefined {
    const next = this.sql.exec(this.text, ...this.args(args)).next();
    return next.done ? undefined : fromDb(next.value as Row);
  }
  run(...args: unknown[]): { changes: number; lastInsertRowid: number } {
    this.sql.exec(this.text, ...this.args(args)).toArray();
    const r = this.sql.exec('SELECT changes() AS c, last_insert_rowid() AS id').one();
    return { changes: r.c as number, lastInsertRowid: r.id as number };
  }
}

export default class Database {
  constructor(private storage: DurableObjectStorage) {}
  prepare(text: string): Statement {
    return new Statement(this.storage.sql, text);
  }
  exec(text: string): this {
    this.storage.sql.exec(text);
    return this;
  }
  transaction<A extends unknown[], T>(fn: (...args: A) => T): (...args: A) => T {
    return (...args) => this.storage.transactionSync(() => fn(...args));
  }
  /** Cloudflare manages the file (journal, vacuum), so only the health check does something here. */
  pragma(text: string): unknown {
    if (!text.startsWith('quick_check')) return undefined;
    const row = this.storage.sql.exec('PRAGMA quick_check').toArray()[0];
    return row ? Object.values(row)[0] : 'ok';
  }
  close(): void {}
}
