import { DatabaseSync } from 'node:sqlite';

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS users (
      id         INTEGER PRIMARY KEY,          -- Telegram user id
      name       TEXT    NOT NULL,
      stamps     INTEGER NOT NULL DEFAULT 0,   -- stamps on the card right now
      redeemed   INTEGER NOT NULL DEFAULT 0,   -- rewards taken so far
      created_at INTEGER NOT NULL
    );

    -- One-time QR codes.
    --   stamp : made by staff,       used by a customer
    --   redeem: made by a customer,  used by staff
    CREATE TABLE IF NOT EXISTS codes (
      token      TEXT    PRIMARY KEY,
      kind       TEXT    NOT NULL,
      value      INTEGER NOT NULL DEFAULT 1,   -- how many stamps a stamp code gives
      created_by INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_by    INTEGER,
      used_at    INTEGER
    );

    -- History, for the staff "today" numbers.
    CREATE TABLE IF NOT EXISTS events (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id  INTEGER NOT NULL,
      kind     TEXT    NOT NULL,               -- 'stamp' | 'redeem'
      amount   INTEGER NOT NULL,
      staff_id INTEGER NOT NULL,
      at       INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_at ON events (at);
  `);
  return db;
}
