import Database from "better-sqlite3";
import { join } from "path";

const migrations = [
  `
  CREATE TABLE IF NOT EXISTS claims (
    alias TEXT PRIMARY KEY,
    pubkey TEXT NOT NULL,
    mint_url TEXT NOT NULL,
    relay_url TEXT,
    p2pk_pubkey TEXT,
    created_at INTEGER NOT NULL,
    claimed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_claims_pubkey ON claims(pubkey);
  CREATE INDEX IF NOT EXISTS idx_claims_p2pk_pubkey ON claims(p2pk_pubkey);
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

export function setupDatabase(dbPath: string = "./data"): Database.Database {
  console.log("dbPath", dbPath);
  const db = new Database(join(dbPath, "lnuts.db"));

  // Enable foreign keys
  db.pragma("foreign_keys = ON");

  // Run migrations
  for (const migration of migrations) {
    db.exec(migration);
  }

  return db;
}

export type Claim = {
  alias: string;
  pubkey: string;
  mint_url: string;
  relay_url?: string | null;
  p2pk_pubkey?: string | null;
  created_at: number;
  claimed_at: string;
};

export type Payment = {
  id: string;
  alias: string;
  invoice: string;
  amount: number;
  status: "pending" | "paid" | "minted" | "delivered" | "failed";
  mint_url: string;
  payment_hash: string | null;
  mint_quote_id: string | null;
  token_json: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
};

export type FailedDelivery = {
  id: string;
  payment_id: string;
  token_json: string;
  recipient_npub: string;
  failure_reason: string | null;
  retry_count: number;
  next_retry_at: string | null;
  created_at: string;
};
