import type { Wallet } from "@cashu/cashu-ts";
import type { Database } from "better-sqlite3";
import type { SimplePool } from "nostr-tools";
import { createPaymentQueries } from "../db/queries/payments.js";
import type {
  ClaimData,
  NostrConfig,
  PaymentData,
  TokenDeliveryResult,
  TokenPayload,
} from "../types/index.js";
import { createNutzapEvent, createZapReceipt } from "./events.js";

/**
 * Deliver Cashu tokens to a recipient via Nostr
 */
export async function deliverTokens(
  payment: PaymentData,
  claim: ClaimData,
  options: {
    wallet: Wallet;
    pool: SimplePool;
    db: Database;
    config: NostrConfig;
    unit?: string;
    p2pkPubkey?: string;
  },
): Promise<TokenDeliveryResult> {
  const { wallet, pool, db, config, unit = "sat", p2pkPubkey } = options;
  const payments = createPaymentQueries(db);

  try {
    const relays = [claim?.relay_url, ...config.defaultRelays].filter(
      Boolean,
    ) as string[];
    console.log("Using relays:", relays);

    const token = JSON.parse(payment.token_json as string);

    // Create and publish Nutzap event
    const nutzapEvent = createNutzapEvent(
      token,
      claim.pubkey,
      payment.amount,
      unit,
      config,
    );

    console.log("Nutzap event:", nutzapEvent);

    const nutzapPubs = pool.publish(relays, nutzapEvent);
    const nutzapResults = await Promise.allSettled(nutzapPubs);

    const successful = nutzapResults.filter(
      (r) => r.status === "fulfilled",
    ).length;
    if (successful === 0) {
      const errors = nutzapResults
        .filter((r) => r.status === "rejected")
        .map((r) => (r as PromiseRejectedResult).reason)
        .join(", ");
      throw new Error(
        `Failed to publish to any of the ${relays.length} relays. Errors: ${errors}`,
      );
    }

    console.log(
      `Published nutzap ${nutzapEvent.id} to ${successful}/${relays.length} relays`,
    );

    // Create and publish Zap Receipt
    const zapReceipt = createZapReceipt(
      claim.pubkey,
      nutzapEvent.id,
      payment.amount,
      payment.id,
      config,
    );

    console.log("Zap Receipt:", zapReceipt);

    const zapPubs = pool.publish(relays, zapReceipt);
    const zapResults = await Promise.allSettled(zapPubs);
    const zapSuccessful = zapResults.filter(
      (r) => r.status === "fulfilled",
    ).length;

    console.log(
      `Published zap receipt ${zapReceipt.id} to ${zapSuccessful}/${relays.length} relays`,
    );

    // Update payment status to delivered
    payments.updateStatus(payment.id, "delivered");

    return { success: true, eventId: nutzapEvent.id };
  } catch (error) {
    console.error(`Failed to deliver tokens for payment ${payment.id}:`, error);

    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}
