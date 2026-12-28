// The Worker's database (Cloudflare D1) as a SQLite file: the same SQL, the same answers.
import { DatabaseSync } from 'node:sqlite';

function bind(v) {
  if (v === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  if (typeof v === 'boolean') return v ? 1n : 0n;
  if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return v;
}

export function openDatabase(file) {
  const db = new DatabaseSync(file);
  // WAL: a reader syncing does not wait for a page being drawn, and a cut in power loses nothing written.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = OFF');
  const ready = new Map();
  const statement = (sql) => {
    let s = ready.get(sql);
    if (!s) {
      if (ready.size > 400) ready.clear();
      s = db.prepare(sql);
      ready.set(sql, s);
    }
    return s;
  };
  const changes = db.prepare('SELECT changes() AS n');
  const run = (sql, params) => {
    const s = statement(sql);
    const values = params.map(bind);
    if (s.columns().length) {
      const results = s.all(...values).map((r) => ({ ...r }));
      const wrote = /^\s*(insert|update|delete|replace|with)\b/i.test(sql);
      return { results, success: true, meta: { changes: wrote ? Number(changes.get().n) : 0, rows_read: results.length } };
    }
    const r = s.run(...values);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  class Statement {
    constructor(sql, params = []) {
      this.sql = sql;
      this.params = params;
    }
    bind(...params) { return new Statement(this.sql, params); }
    now() { return run(this.sql, this.params); }
    async all() { return this.now(); }
    async run() { return this.now(); }
    async raw() { return this.now().results.map((r) => Object.values(r)); }
    async first(column) {
      const row = this.now().results[0];
      if (!row) return null;
      return column ? row[column] ?? null : row;
    }
  }
  return {
    sqlite: db,
    prepare: (sql) => new Statement(sql),
    // All of it or nothing, like D1.
    async batch(list) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = list.map((s) => s.now());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    async exec(sql) {
      db.exec(sql);
      return { count: 1 };
    },
  };
}
