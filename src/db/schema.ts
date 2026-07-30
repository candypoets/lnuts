import Database from "better-sqlite3";
import { dirname, extname, join } from "path";
import { mkdirSync } from "fs";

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

  CREATE TABLE IF NOT EXISTS claim_tombstones (
    pubkey TEXT PRIMARY KEY,
    deleted_at INTEGER NOT NULL
  );
  `,

  `
  CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    alias TEXT NOT NULL,
    invoice TEXT NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT DEFAULT 'pending',
    mint_url TEXT NOT NULL,
    recipient_pubkey TEXT,
    locking_pubkey TEXT,
    payment_hash TEXT,
    mint_quote_id TEXT,
    mint_quote_expiry INTEGER,
    zap_request_json TEXT,
    zap_relays_json TEXT,
    zap_signer_pubkey TEXT,
    zap_receipt_json TEXT,
    zap_receipt_published_at TIMESTAMP,
    mint_preview_json TEXT,
    token_json TEXT,
    failure_reason TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_payments_alias ON payments(alias);
  CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
  CREATE INDEX IF NOT EXISTS idx_payments_payment_hash ON payments(payment_hash);
  `,
];

export function setupDatabase(
  dbPath: string = "./data/lnuts.db",
): Database.Database {
  const databaseFile = extname(dbPath) ? dbPath : join(dbPath, "lnuts.db");
  mkdirSync(dirname(databaseFile), { recursive: true });
  console.log("database", databaseFile);
  const db = new Database(databaseFile);

  // Enable foreign keys
  db.pragma("foreign_keys = ON");

  // Run migrations
  for (const migration of migrations) {
    db.exec(migration);
  }

  // Delivery retries were removed in v0.2.0. Dropping this obsolete child table
  // also allows old payment tables to be rebuilt without their claims FK.
  db.exec("DROP TABLE IF EXISTS failed_deliveries");

  const paymentColumns = db
    .prepare("PRAGMA table_info(payments)")
    .all() as Array<{ name: string }>;
  if (!paymentColumns.some((column) => column.name === "recipient_pubkey")) {
    db.exec("ALTER TABLE payments ADD COLUMN recipient_pubkey TEXT");
  }
  if (!paymentColumns.some((column) => column.name === "locking_pubkey")) {
    db.exec("ALTER TABLE payments ADD COLUMN locking_pubkey TEXT");
  }
  if (!paymentColumns.some((column) => column.name === "mint_quote_expiry")) {
    db.exec("ALTER TABLE payments ADD COLUMN mint_quote_expiry INTEGER");
  }
  if (!paymentColumns.some((column) => column.name === "zap_request_json")) {
    db.exec("ALTER TABLE payments ADD COLUMN zap_request_json TEXT");
  }
  if (!paymentColumns.some((column) => column.name === "zap_relays_json")) {
    db.exec("ALTER TABLE payments ADD COLUMN zap_relays_json TEXT");
  }
  if (!paymentColumns.some((column) => column.name === "zap_signer_pubkey")) {
    db.exec("ALTER TABLE payments ADD COLUMN zap_signer_pubkey TEXT");
  }
  if (!paymentColumns.some((column) => column.name === "zap_receipt_json")) {
    db.exec("ALTER TABLE payments ADD COLUMN zap_receipt_json TEXT");
  }
  if (
    !paymentColumns.some((column) => column.name === "zap_receipt_published_at")
  ) {
    db.exec(
      "ALTER TABLE payments ADD COLUMN zap_receipt_published_at TIMESTAMP",
    );
  }
  if (!paymentColumns.some((column) => column.name === "mint_preview_json")) {
    db.exec("ALTER TABLE payments ADD COLUMN mint_preview_json TEXT");
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_payments_recipient_pubkey ON payments(recipient_pubkey)",
  );
  db.exec(`
    UPDATE payments
    SET recipient_pubkey = (
      SELECT claims.pubkey FROM claims WHERE claims.alias = payments.alias
    )
    WHERE recipient_pubkey IS NULL
  `);
  db.exec(`
    UPDATE payments
    SET locking_pubkey = COALESCE(
      (
        SELECT claims.p2pk_pubkey
        FROM claims
        WHERE claims.alias = payments.alias
      ),
      recipient_pubkey
    )
    WHERE locking_pubkey IS NULL
  `);

  removePaymentsClaimForeignKey(db);

  // Older versions allowed several aliases per pubkey. Keep the most recently
  // signed claim and release the remaining aliases before enforcing 1:1.
  db.exec(`
    DELETE FROM claims
    WHERE rowid NOT IN (
      SELECT newest.rowid
      FROM claims AS newest
      WHERE newest.rowid = (
        SELECT candidate.rowid
        FROM claims AS candidate
        WHERE candidate.pubkey = newest.pubkey
        ORDER BY candidate.created_at DESC, candidate.claimed_at DESC,
                 candidate.alias ASC
        LIMIT 1
      )
    )
  `);
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_claims_pubkey_unique ON claims(pubkey)",
  );

  return db;
}

function removePaymentsClaimForeignKey(db: Database.Database): void {
  const foreignKeys = db
    .prepare("PRAGMA foreign_key_list(payments)")
    .all() as Array<{ table: string }>;

  if (!foreignKeys.some((foreignKey) => foreignKey.table === "claims")) {
    return;
  }

  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE payments RENAME TO payments_with_claim_fk;

        CREATE TABLE payments (
          id TEXT PRIMARY KEY,
          alias TEXT NOT NULL,
          invoice TEXT NOT NULL,
          amount INTEGER NOT NULL,
          status TEXT DEFAULT 'pending',
          mint_url TEXT NOT NULL,
          recipient_pubkey TEXT,
          locking_pubkey TEXT,
          payment_hash TEXT,
          mint_quote_id TEXT,
          mint_quote_expiry INTEGER,
          zap_request_json TEXT,
          zap_relays_json TEXT,
          zap_signer_pubkey TEXT,
          zap_receipt_json TEXT,
          zap_receipt_published_at TIMESTAMP,
          mint_preview_json TEXT,
          token_json TEXT,
          failure_reason TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        INSERT INTO payments (
          id, alias, invoice, amount, status, mint_url, recipient_pubkey,
          locking_pubkey, payment_hash, mint_quote_id, mint_quote_expiry,
          zap_request_json, zap_relays_json, zap_signer_pubkey,
          zap_receipt_json, zap_receipt_published_at, mint_preview_json, token_json,
          failure_reason, created_at, updated_at
        )
        SELECT
          id, alias, invoice, amount, status, mint_url, recipient_pubkey,
          locking_pubkey, payment_hash, mint_quote_id, mint_quote_expiry,
          zap_request_json, zap_relays_json, zap_signer_pubkey,
          zap_receipt_json, zap_receipt_published_at, mint_preview_json, token_json,
          failure_reason, created_at, updated_at
        FROM payments_with_claim_fk;

        DROP TABLE payments_with_claim_fk;

        CREATE INDEX idx_payments_alias ON payments(alias);
        CREATE INDEX idx_payments_status ON payments(status);
        CREATE INDEX idx_payments_payment_hash ON payments(payment_hash);
        CREATE INDEX idx_payments_recipient_pubkey ON payments(recipient_pubkey);
      `);
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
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
  status: "pending" | "minted" | "expired" | "failed";
  mint_url: string;
  recipient_pubkey: string | null;
  locking_pubkey: string | null;
  payment_hash: string | null;
  mint_quote_id: string | null;
  mint_quote_expiry: number | null;
  zap_request_json: string | null;
  zap_relays_json: string | null;
  zap_signer_pubkey: string | null;
  zap_receipt_json: string | null;
  zap_receipt_published_at: string | null;
  mint_preview_json: string | null;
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
