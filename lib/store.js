import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";

const databaseUrl = () => process.env.DATABASE_URL?.trim() ?? "";
const published = () => (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";

const cache = globalThis;
const transactionClient = new AsyncLocalStorage();

function dataDir() {
  return process.env.DATA_DIR?.trim() || path.join(process.cwd(), "data");
}

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

async function migrationFiles() {
  return (await readdir(path.join(process.cwd(), "migrations")))
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

function adaptSqlite(sql) {
  return sql.replaceAll("BIGSERIAL PRIMARY KEY", "INTEGER PRIMARY KEY AUTOINCREMENT");
}

async function sqliteSchema(db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)");
  const done = new Set(db.prepare("SELECT name FROM schema_migrations").all().map((row) => row.name));
  for (const file of await migrationFiles()) {
    if (done.has(file)) continue;
    const sql = adaptSqlite(await readFile(path.join(process.cwd(), "migrations", file), "utf8"));
    db.exec("BEGIN");
    try {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(file);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

async function postgresSchema(pool) {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
  );
  const done = new Set((await pool.query("SELECT name FROM schema_migrations")).rows.map((row) => row.name));
  for (const file of await migrationFiles()) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(process.cwd(), "migrations", file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

export async function openStore() {
  if (cache.__tongxiStore) return cache.__tongxiStore;

  if (databaseUrl() !== "") {
    const pool = new pg.Pool({ connectionString: databaseUrl(), max: 5 });
    await postgresSchema(pool);
    cache.__tongxiStore = {
      kind: "postgres",
      pool,
      async query(sql, params = []) {
        const client = transactionClient.getStore();
        const result = client ? await client.query(toPg(sql), params) : await pool.query(toPg(sql), params);
        return result.rows;
      },
      async exec(sql) {
        const client = transactionClient.getStore();
        if (client) await client.query(sql);
        else await pool.query(sql);
      },
      async close() {
        await pool.end();
        cache.__tongxiStore = undefined;
      },
    };
    return cache.__tongxiStore;
  }

  const building =
    process.env.npm_lifecycle_event === "build" ||
    process.env.NEXT_PHASE === "phase-production-build";
  if (published() && !building) {
    throw new Error("DATABASE_URL is not set");
  }

  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "tongxi.db"));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  await sqliteSchema(db);

  cache.__tongxiStore = {
    kind: "sqlite",
    db,
    async query(sql, params = []) {
      const stmt = db.prepare(sql);
      const head = sql.trim().slice(0, 6).toUpperCase();
      if (head.startsWith("SELECT") || head.startsWith("WITH") || sql.includes("RETURNING")) {
        return stmt.all(...params);
      }
      stmt.run(...params);
      return [];
    },
    async exec(sql) {
      db.exec(sql);
    },
    async close() {
      db.close();
      cache.__tongxiStore = undefined;
    },
  };
  return cache.__tongxiStore;
}

export async function q(sql, params = []) {
  const store = await openStore();
  return store.query(sql, params);
}

export async function one(sql, params = []) {
  const rows = await q(sql, params);
  return rows[0] ?? null;
}

export async function withTransaction(fn) {
  const store = await openStore();
  if (store.kind === "sqlite") {
    store.db.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn();
      store.db.exec("COMMIT");
      return result;
    } catch (error) {
      store.db.exec("ROLLBACK");
      throw error;
    }
  }

  const client = await store.pool.connect();
  try {
    await client.query("BEGIN");
    const result = await transactionClient.run(client, fn);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection may already be closed after a failed transaction.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function resetMessageSequence() {
  const store = await openStore();
  const row = await one("SELECT MAX(seq) AS seq FROM messages");
  const max = row?.seq == null ? null : Number(row.seq);
  if (store.kind === "postgres") {
    if (max == null || !Number.isFinite(max)) {
      await q("SELECT setval(pg_get_serial_sequence('messages', 'seq'), 1, false)");
    } else {
      await q("SELECT setval(pg_get_serial_sequence('messages', 'seq'), ?, true)", [max]);
    }
    return;
  }
  const next = max == null || !Number.isFinite(max) ? 0 : max;
  const existing = await one("SELECT seq FROM sqlite_sequence WHERE name = 'messages'");
  if (existing) await q("UPDATE sqlite_sequence SET seq = ? WHERE name = 'messages'", [next]);
  else await q("INSERT INTO sqlite_sequence (name, seq) VALUES ('messages', ?)", [next]);
}
