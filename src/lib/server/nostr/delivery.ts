import { Mint, Wallet } from "@cashu/cashu-ts";
import { randomBytes } from "crypto";
import type { Event } from "nostr-tools";
import {
  SimplePool,
  finalizeEvent,
  getPublicKey,
  nip19,
  utils,
} from "nostr-tools";
import { WebSocket } from "ws";
import { setupDatabase, type Payment } from "../db/schema.js";
import { env } from "../env.js";
// @ts-ignore
if (!global.WebSocket) {
  // @ts-ignore
  global.WebSocket = WebSocket;
}
const { bytesToHex, hexToBytes } = utils;

console.log("db", env.databasePath);
const db = setupDatabase(env.databasePath);
const pool = new SimplePool();

let ADMIN_SECRET_KEY: Uint8Array;
// Get admin key from env for signing events
if (!env.adminNsec) {
  throw new Error("LNUTS_ADMIN_NSEC environment variable is required");
} else if (env.adminNsec.startsWith("nsec")) {
  const { type, data } = nip19.decode(env.adminNsec);
  ADMIN_SECRET_KEY = data as Uint8Array;
} else {
  ADMIN_SECRET_KEY = hexToBytes(env.adminNsec);
}

const ADMIN_PUBKEY = getPublicKey(ADMIN_SECRET_KEY);

// Default relays to publish to
const DEFAULT_RELAYS = env.defaultRelays || [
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
  mint: Mint;
  wallet: Wallet;

  constructor(options: { mintUrl: string }) {
    this.mint = new Mint(options.mintUrl);
    this.wallet = new Wallet(this.mint, { unit: "sat" });
    this.wallet.loadMint();
  }

  /**
   * Validate and format a Cashu P2PK pubkey
   * - Ensures it's prefixed with "02" for Cashu compatibility
   * - Validates length is exactly 66 characters (02 prefix + 64 hex chars)
   * - Validates it's valid hexadecimal
   */
  private validateP2pkPubkey(pubkey: string): string {
    // Ensure pubkey is prefixed with "02"
    const keyWithPrefix = pubkey.startsWith("02") ? pubkey : "02" + pubkey;

    // Validate: should be 66 characters (02 prefix + 64 hex chars)
    if (keyWithPrefix.length !== 66) {
      throw new Error(
        `Invalid p2pk pubkey length: expected 66 characters, got ${keyWithPrefix.length}`,
      );
    }

    // Validate: should be valid hex
    if (!/^[0-9a-fA-F]{66}$/.test(keyWithPrefix)) {
      throw new Error("Invalid p2pk pubkey: must be valid hexadecimal");
    }

    return keyWithPrefix;
  }

  /**
   * Deliver Cashu tokens to a recipient npub via kind 9321
   */
  async deliverTokens(
    payment: Payment,
    recipientNpub: string,
    unit: string = "sat",
    p2pkPubkey?: string,
  ): Promise<TokenDeliveryResult> {
    try {
      // Get recipient's preferred relays from their kind 10019 event
      const { relays: recipientRelays, walletPubkey } =
        await this.getRecipientWalletInfo(recipientNpub);
      console.log("Recipient relays:", recipientRelays);

      // Use p2pkPubkey if provided, otherwise fall back to walletPubkey from kind 10019
      const lockingPubkey = p2pkPubkey || walletPubkey;
      console.log("Locking pubkey:", lockingPubkey);

      const relays =
        recipientRelays.length > 0 ? recipientRelays : DEFAULT_RELAYS;

      console.log("Relays:", relays);

      console.log("payment amount in sats:", Math.floor(payment.amount / 1000));

      // Mint tokens with P2PK locking if pubkey is provided
      let p2pkPubkeyFormatted: string | undefined;
      if (p2pkPubkey) {
        p2pkPubkeyFormatted = this.validateP2pkPubkey(p2pkPubkey);
      }

      const proofs = await this.wallet.mintProofs(
        Math.floor(payment.amount / 1000), // Use floor to match the invoice amount conversion
        payment.id,
        {},
        p2pkPubkeyFormatted
          ? { type: "p2pk", options: { pubkey: p2pkPubkeyFormatted } }
          : undefined,
      );

      // Create Cashu token
      const token = {
        token: [
          {
            mint: payment.mint_url,
            proofs,
          },
        ],
      };

      // Create kind 9321 event (Nutzap)
      const event = this.createNutzapEvent(
        token,
        recipientNpub,
        payment.amount,
        unit,
      );

      console.log("Event:", event);

      // Publish to relays
      const pubs = pool.publish(relays, event);

      // Wait for publication to complete
      const results = await Promise.allSettled(pubs);

      const successful = results.filter((r) => r.status === "fulfilled").length;

      if (successful === 0) {
        const errors = results
          .filter((r) => r.status === "rejected")
          .map((r) => (r as PromiseRejectedResult).reason)
          .join(", ");
        throw new Error(
          `Failed to publish to any of the ${relays.length} relays. Errors: ${errors}`,
        );
      }

      console.log(
        `Published kind 9321 token event ${event.id} to ${successful}/${relays.length} relays`,
      );

      // Create and publish kind 9735 Zap Receipt
      const zapReceipt = this.createZapReceipt(
        recipientNpub,
        event.id,
        payment.amount,
        payment.id,
      );

      console.log("Zap Receipt:", zapReceipt);

      const zapPubs = pool.publish(relays, zapReceipt);
      const zapResults = await Promise.allSettled(zapPubs);
      const zapSuccessful = zapResults.filter(
        (r) => r.status === "fulfilled",
      ).length;

      console.log(
        `Published kind 9735 zap receipt ${zapReceipt.id} to ${zapSuccessful}/${relays.length} relays`,
      );

      // Update payment status to delivered
      const updateStmt = db.prepare(`
        UPDATE payments
        SET status = 'delivered', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
      updateStmt.run(payment.id);

      return { success: true, eventId: event.id };
    } catch (error) {
      console.error(
        `Failed to deliver tokens for payment ${payment.id}:`,
        error,
      );

      // Store failed delivery for retry
      this.storeFailedDelivery(payment.id, "", recipientNpub, error);

      // Update payment status
      const updateStmt = db.prepare(`
        UPDATE payments
        SET status = 'failed', failure_reason = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
      updateStmt.run(
        error instanceof Error ? error.message : "Delivery failed",
        payment.id,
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
    const proofs = token.token[0].proofs;
    console.log("proofs sent", proofs);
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
      content: `Cashu tokens from ${env.domain || "lnuts"}`,
    };
    return finalizeEvent(eventTemplate, ADMIN_SECRET_KEY);
  }

  /**
   * Create a kind 9735 Zap Receipt event
   */
  private createZapReceipt(
    recipientPubkey: string,
    nutzapEventId: string,
    amount: number,
    paymentId: string,
  ): Event {
    // Convert msats to sats for display
    const amountInSats = Math.floor(amount / 1000);

    // Create event tags for zap receipt
    const tags: string[][] = [
      ["p", recipientPubkey], // Recipient
      ["e", nutzapEventId], // Reference to the nutzap event
      ["amount", amount.toString()], // Amount in millisatoshis
      ["x", paymentId], // Internal payment reference
    ];

    // Create the zap receipt event
    const eventTemplate = {
      kind: 9735,
      pubkey: ADMIN_PUBKEY,
      created_at: Math.floor(Date.now() / 1000),
      tags,
      content: `Zap confirmation: ${amountInSats} sats via Cashu from ${env.domain || "lnuts"}`,
    };

    return finalizeEvent(eventTemplate, ADMIN_SECRET_KEY);
  }

  /**

   * Get recipient's preferred relays from their kind 10019 event
   */
  private async getRecipientWalletInfo(
    pubkey: string,
  ): Promise<{ relays: string[]; walletPubkey?: string }> {
    try {
      const events = await pool.querySync(DEFAULT_RELAYS, {
        kinds: [10019],
        authors: [pubkey],
        limit: 1,
      });

      if (events.length === 0) {
        return { relays: [] };
      }

      const event = events[0];
      if (!event) {
        return { relays: [] };
      }

      const relayTags = event.tags.filter((tag) => tag[0] === "relay");
      const relays = relayTags.map((tag) => tag[1]).filter(Boolean) as string[];

      const pTag = event.tags.find((tag) => tag[0] === "p");
      const walletPubkey = pTag ? pTag[1] : undefined;

      return { relays, walletPubkey };
    } catch (error) {
      console.error(`Failed to get relays for ${pubkey}:`, error);
      return { relays: [] };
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
          payment,
          delivery.recipient_npub,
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
    // setInterval(() => {
    //   this.retryFailedDeliveries().catch((error) => {
    //     console.error("Error in retry scheduler:", error);
    //   });
    // }, intervalMs);

    console.log(
      `Started token delivery retry scheduler (interval: ${intervalMs}ms)`,
    );
  }
}
