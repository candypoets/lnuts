import type { Database } from "better-sqlite3";
import type { PaymentData } from "../../types/index.js";

export function createPaymentQueries(db: Database) {
  return {
    getById(id: string): PaymentData | undefined {
      return db.prepare("SELECT * FROM payments WHERE id = ?").get(id) as
        | PaymentData
        | undefined;
    },

    getByAlias(alias: string): PaymentData[] {
      return db
        .prepare("SELECT * FROM payments WHERE alias = ?")
        .all(alias) as PaymentData[];
    },

    getPending(): PaymentData[] {
      return db
        .prepare(
          "SELECT * FROM payments WHERE status = 'pending' AND mint_quote_id IS NOT NULL",
        )
        .all() as PaymentData[];
    },

    getMinted(): PaymentData[] {
      return db
        .prepare("SELECT * FROM payments WHERE status = 'minted'")
        .all() as PaymentData[];
    },

    getProofsByRecipient(
      pubkey: string,
      since: number,
      through: number,
    ): PaymentData[] {
      return db
        .prepare(
          `SELECT * FROM payments
           WHERE recipient_pubkey = ?
             AND status = 'minted'
             AND token_json IS NOT NULL
             AND CAST(strftime('%s', updated_at) AS INTEGER) * 1000 >= ?
             AND CAST(strftime('%s', updated_at) AS INTEGER) * 1000 <= ?
           ORDER BY updated_at ASC, id ASC`,
        )
        .all(pubkey, since, through) as PaymentData[];
    },

    create(payment: {
      id: string;
      alias: string;
      invoice: string;
      amount: number;
      mint_url: string;
      recipient_pubkey: string;
      locking_pubkey?: string;
      mint_quote_id: string;
      mint_quote_expiry?: number;
      status: "pending" | "minted" | "expired" | "failed";
      payment_hash?: string;
    }): void {
      const stmt = db.prepare(`
        INSERT INTO payments (
          id, alias, invoice, amount, mint_url, recipient_pubkey,
          locking_pubkey, mint_quote_id, mint_quote_expiry, status, payment_hash
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      stmt.run(
        payment.id,
        payment.alias,
        payment.invoice,
        payment.amount,
        payment.mint_url,
        payment.recipient_pubkey,
        payment.locking_pubkey || payment.recipient_pubkey,
        payment.mint_quote_id,
        payment.mint_quote_expiry || null,
        payment.status,
        payment.payment_hash || null,
      );
    },

    updateStatus(
      id: string,
      status: "pending" | "minted" | "expired" | "failed",
      tokenJson?: string,
      error?: unknown,
    ): void {
      const stmt = db.prepare(`
        UPDATE payments
        SET status = ?, token_json = ?, failure_reason = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);

      const failureReason =
        error instanceof Error ? error.message : error ? String(error) : null;
      stmt.run(status, tokenJson || null, failureReason, id);
    },

    updateQuoteExpiry(id: string, expiry: number): void {
      db.prepare(`
        UPDATE payments
        SET mint_quote_expiry = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(expiry, id);
    },

    delete(id: string): boolean {
      const result = db.prepare("DELETE FROM payments WHERE id = ?").run(id);
      return result.changes > 0;
    },
  };
}
