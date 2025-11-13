import Database from "better-sqlite3";
import { join } from "path";
const migrations = [
    `
  CREATE TABLE IF NOT EXISTS claims (
    alias TEXT PRIMARY KEY,
    pubkey TEXT NOT NULL,
    mint_url TEXT NOT NULL,
    relay_url TEXT,
    created_at INTEGER NOT NULL,
    claimed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_claims_pubkey ON claims(pubkey);
  `,
    `
  CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    alias TEXT NOT NULL,
    invoice TEXT NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT DEFAULT 'pending',
    mint_url TEXT NOT NULL,
    payment_hash TEXT,
    mint_quote_id TEXT,
    token_json TEXT,
    failure_reason TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (alias) REFERENCES claims(alias)
  );

  CREATE INDEX IF NOT EXISTS idx_payments_alias ON payments(alias);
  CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
  CREATE INDEX IF NOT EXISTS idx_payments_payment_hash ON payments(payment_hash);
  `,
    `
  CREATE TABLE IF NOT EXISTS failed_deliveries (
    id TEXT PRIMARY KEY,
    payment_id TEXT NOT NULL,
    token_json TEXT NOT NULL,
    recipient_npub TEXT NOT NULL,
    failure_reason TEXT,
    retry_count INTEGER DEFAULT 0,
    next_retry_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (payment_id) REFERENCES payments(id)
  );

  CREATE INDEX IF NOT EXISTS idx_failed_deliveries_retry ON failed_deliveries(next_retry_at);
  CREATE INDEX IF NOT EXISTS idx_failed_deliveries_recipient ON failed_deliveries(recipient_npub);
  `,
];
export function setupDatabase(dbPath = "./data") {
    console.log("dbPath", dbPath);
    const db = new Database(join(dbPath, "lnuts.db"));
    db.pragma("foreign_keys = ON");
    for (const migration of migrations) {
        db.exec(migration);
    }
    return db;
}
