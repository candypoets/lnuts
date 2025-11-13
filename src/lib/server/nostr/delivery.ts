import { SimplePool, getPublicKey, finalizeEvent, nip19 } from "nostr-tools";
import type { Event } from "nostr-tools";
import { setupDatabase } from "../db/schema";
import { env } from "$env/dynamic/private";
import { randomBytes } from "crypto";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";

console.log("db", env.LNUTS_DB_PATH);
const db = setupDatabase(env.LNUTS_DB_PATH || "./data/lnuts.db");
const pool = new SimplePool();

let ADMIN_SECRET_KEY;
// Get admin key from env for signing events
if (!env.LNUTS_ADMIN_SECRET_KEY) {
  throw new Error("LNUTS_ADMIN_SECRET_KEY environment variable is required");
} else if (env.LNUTS_ADMIN_SECRET_KEY.startsWith("nsec")) {
  const { type, data } = nip19.decode(env.LNUTS_ADMIN_SECRET_KEY);
  ADMIN_SECRET_KEY = data;
} else {
  ADMIN_SECRET_KEY = hexToBytes(env.LNUTS_ADMIN_SECRET_KEY);
}

const ADMIN_PUBKEY = getPublicKey(ADMIN_SECRET_KEY);

// Default relays to publish to
const DEFAULT_RELAYS = env.LNUTS_NOSTR_RELAYS?.split(",") || [
  "wss://relay.damus.io",
  "wss://relay.nostr.band",
  "wss://nos.lol",
];

interface TokenDeliveryResult {
  success: boolean;
  eventId?: string;
  error?: string;
}

export class NostrTokenDelivery {
  /**
   * Deliver Cashu tokens to a recipient npub via kind 9321
   */
  async deliverTokens(
    paymentId: string,
    token: any,
    recipientNpub: string,
    amount: number,
    unit: string = "sat",
  ): Promise<TokenDeliveryResult> {
    try {
      // Get recipient's preferred relays from their kind 10019 event
      const recipientRelays = await this.getRecipientRelays(recipientNpub);
      const relays =
        recipientRelays.length > 0 ? recipientRelays : DEFAULT_RELAYS;

      // Create kind 9321 event (Nutzap)
      const event = this.createNutzapEvent(token, recipientNpub, amount, unit);

      // Publish to relays
      const pubs = pool.publish(relays, event);

      // Wait for publication to complete
      await Promise.allSettled(pubs);

      console.log(
        `Published kind 9321 token event ${event.id} to ${relays.length} relays`,
      );

      // Update payment status to delivered
      const updateStmt = db.prepare(`
        UPDATE payments
        SET status = 'delivered', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
      updateStmt.run(paymentId);

      return { success: true, eventId: event.id };
    } catch (error) {
      console.error(
        `Failed to deliver tokens for payment ${paymentId}:`,
        error,
      );

      // Store failed delivery for retry
      this.storeFailedDelivery(paymentId, token, recipientNpub, error);

      // Update payment status
      const updateStmt = db.prepare(`
        UPDATE payments
        SET status = 'failed', failure_reason = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
      updateStmt.run(
        error instanceof Error ? error.message : "Delivery failed",
        paymentId,
      );

      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }

  /**
   * Create a kind 9321 Nutzap event
   */
  private createNutzapEvent(
    token: any,
    recipientPubkey: string,
    amount: number,
    unit: string,
  ): Event {
    // Convert token proofs to the format expected in kind 9321
    const proofs = token.token[0].proofs.map((proof: any) => ({
      amount: proof.amount,
      C: proof.C,
      id: proof.id,
      secret: proof.secret,
      dleq: proof.dleq,
    }));

    // Create event tags
    const tags: string[][] = [
      ["p", recipientPubkey], // Recipient
      ["u", token.token[0].mint], // Mint URL
      ["unit", unit], // Unit (sat, msat, etc)
      ["amount", amount.toString()], // Amount
    ];

    // Add each proof as a separate tag
    proofs.forEach((proof: any) => {
      tags.push(["proof", JSON.stringify(proof)]);
    });

    // Create the event
    const eventTemplate = {
      kind: 9321,
      pubkey: ADMIN_PUBKEY,
      created_at: Math.floor(Date.now() / 1000),
      tags,
      content: `Cashu tokens from ${env.LNUTS_DOMAIN || "lnuts"}`,
    };

    return finalizeEvent(eventTemplate, ADMIN_SECRET_KEY);
  }

  /**
   * Get recipient's preferred relays from their kind 10019 event
   */
  private async getRecipientRelays(pubkey: string): Promise<string[]> {
    try {
      const events = await pool.querySync(DEFAULT_RELAYS, {
        kinds: [10019],
        authors: [pubkey],
        limit: 1,
      });

      if (events.length === 0) {
        return [];
      }

      const event = events[0];
      const relayTags = event.tags.filter((tag) => tag[0] === "relay");

      return relayTags.map((tag) => tag[1]).filter(Boolean);
    } catch (error) {
      console.error(`Failed to get relays for ${pubkey}:`, error);
      return [];
    }
  }

  /**
   * Store failed delivery for retry
   */
  private storeFailedDelivery(
    paymentId: string,
    token: any,
    recipientNpub: string,
    error: any,
  ): void {
    const id = randomBytes(16).toString("hex");
    const stmt = db.prepare(`
      INSERT INTO failed_deliveries (id, payment_id, token_json, recipient_npub, failure_reason, next_retry_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    // Retry in 5 minutes
    const nextRetry = new Date(Date.now() + 5 * 60 * 1000).toISOString();

    stmt.run(
      id,
      paymentId,
      JSON.stringify(token),
      recipientNpub,
      error instanceof Error ? error.message : "Unknown error",
      nextRetry,
    );

    console.log(`Stored failed delivery ${id} for retry at ${nextRetry}`);
  }

  /**
   * Retry failed deliveries
   */
  async retryFailedDeliveries(): Promise<void> {
    const now = new Date().toISOString();

    const failed = db
      .prepare(
        `
      SELECT * FROM failed_deliveries
      WHERE next_retry_at <= ? AND retry_count < 5
      ORDER BY next_retry_at ASC
    `,
      )
      .all(now) as any[];

    for (const delivery of failed) {
      try {
        console.log(
          `Retrying failed delivery ${delivery.id} (attempt ${delivery.retry_count + 1})`,
        );

        const payment = db
          .prepare("SELECT * FROM payments WHERE id = ?")
          .get(delivery.payment_id) as any;

        if (!payment) {
          console.error(
            `Payment ${delivery.payment_id} not found for failed delivery ${delivery.id}`,
          );
          continue;
        }

        // Attempt delivery again
        const result = await this.deliverTokens(
          delivery.payment_id,
          JSON.parse(delivery.token_json),
          delivery.recipient_npub,
          payment.amount,
          "sat",
        );

        if (result.success) {
          // Delete from failed deliveries
          db.prepare("DELETE FROM failed_deliveries WHERE id = ?").run(
            delivery.id,
          );
          console.log(`Successfully retried delivery ${delivery.id}`);
        } else {
          // Increment retry count and set next retry time
          const nextRetry = new Date(
            Date.now() + Math.pow(2, delivery.retry_count) * 5 * 60 * 1000,
          );

          db.prepare(
            `
            UPDATE failed_deliveries
            SET retry_count = retry_count + 1, next_retry_at = ?, failure_reason = ?
            WHERE id = ?
          `,
          ).run(nextRetry.toISOString(), result.error, delivery.id);

          console.warn(`Retry ${delivery.id} failed: ${result.error}`);
        }
      } catch (error) {
        console.error(`Error retrying delivery ${delivery.id}:`, error);

        // Increment retry count even on unexpected errors
        const nextRetry = new Date(
          Date.now() + Math.pow(2, delivery.retry_count) * 5 * 60 * 1000,
        );

        db.prepare(
          `
          UPDATE failed_deliveries
          SET retry_count = retry_count + 1, next_retry_at = ?, failure_reason = ?
          WHERE id = ?
        `,
        ).run(
          nextRetry.toISOString(),
          "Unexpected error during retry",
          delivery.id,
        );
      }
    }
  }

  /**
   * Start automatic retry scheduler
   */
  startRetryScheduler(intervalMs: number = 5 * 60 * 1000): void {
    setInterval(() => {
      this.retryFailedDeliveries().catch((error) => {
        console.error("Error in retry scheduler:", error);
      });
    }, intervalMs);

    console.log(
      `Started token delivery retry scheduler (interval: ${intervalMs}ms)`,
    );
  }
}

// Export singleton instance
export const tokenDelivery = new NostrTokenDelivery();
