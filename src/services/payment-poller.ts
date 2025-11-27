import type { Database } from "better-sqlite3";
import type { Wallet } from "@cashu/cashu-ts";
import { MintQuoteState } from "@cashu/cashu-ts";
import { deliverTokens } from "../nostr/delivery.js";
import { createPaymentQueries } from "../db/queries/payments.js";
import { createClaimQueries } from "../db/queries/claims.js";
import type { NostrDeliveryDeps, PaymentData } from "../types/index.js";
import { getRecipientWalletInfo } from "../nostr/wallet-info.js";
import { validateP2pkPubkey } from "../nostr/validation.js";

export interface PaymentPollerOptions {
  db: Database;
  wallet: Wallet;
  deliveryDeps: NostrDeliveryDeps;
  intervalMs?: number;
}

export function createPaymentPoller(options: PaymentPollerOptions) {
  let interval: NodeJS.Timeout | null = null;
  const { db, wallet, deliveryDeps, intervalMs = 1000 } = options;
  const payments = createPaymentQueries(db);
  const claims = createClaimQueries(db);

  async function pollOnce() {
    const pendingPayments = payments.getPending();
    const currentTime = Math.floor(Date.now() / 1000);
    const pollCycleCounter = Math.floor(currentTime / 10);

    for (const payment of pendingPayments) {
      if (!shouldPoll(payment, currentTime, pollCycleCounter)) continue;

      try {
        await processPayment(payment);
      } catch (error) {
        console.error(`Failed to process payment ${payment.id}:`, error);
        payments.updateStatus(payment.id, "failed", undefined, error);
      }
    }
  }

  async function processPayment(payment: PaymentData) {
    // Check quote status with cashu-ts
    const quote = await wallet.checkMintQuoteBolt11(payment.mint_quote_id!);

    if (quote.state !== MintQuoteState.PAID) {
      console.log(`Payment ${payment.id} state: ${quote.state}`);
      return;
    }

    console.log(`Invoice paid for payment ${payment.id}, minting tokens...`);

    // Get claim for P2PK pubkey if needed
    const claim = claims.getByAlias(payment.alias);

    const lockingPubkey = claim?.p2pk_pubkey || claim?.pubkey;

    // Mint tokens with optional P2PK locking
    let p2pkOptions: any = undefined;
    if (lockingPubkey) {
      try {
        const formattedPubkey = validateP2pkPubkey(lockingPubkey);
        p2pkOptions = { type: "p2pk", options: { pubkey: formattedPubkey } };
      } catch (e) {
        console.warn("Invalid P2PK pubkey, minting without locking:", e);
      }
    }

    console.log("payment amount in sats:", Math.floor(payment.amount / 1000));

    const proofs = await wallet.mintProofsBolt11(
      Math.floor(payment.amount / 1000),
      payment.id,
      {},
      p2pkOptions,
    );

    const token = {
      token: [
        {
          mint: payment.mint_url,
          proofs,
          unit: "sat",
        },
      ],
    };

    // Update payment status
    payments.updateStatus(payment.id, "minted", JSON.stringify(token));

    console.log(`Tokens minted for payment ${payment.id}`);

    // Deliver tokens if we have a claim
    if (claim) {
      const result = await deliverTokens(
        payments.getById(payment.id) as PaymentData,
        claim,
        {
          ...deliveryDeps,
          p2pkPubkey: claim.p2pk_pubkey,
        },
      );

      if (!result.success) {
        console.error(
          `Failed to deliver tokens for payment ${payment.id}: ${result.error}`,
        );
      }
    }
  }

  function shouldPoll(
    payment: PaymentData,
    currentTime: number,
    pollCycleCounter: number,
  ): boolean {
    // Calculate age of the payment in seconds
    const createdAt = Math.floor(
      new Date(payment.created_at.replace(" ", "T") + "Z").getTime() / 1000,
    );
    const ageInSeconds = currentTime - createdAt;

    // Skip if request is too old (>100 seconds)
    if (ageInSeconds > 100) {
      return false;
    }

    // Progressive polling logic:
    // - Age 0-9s (interval 0): check every poll
    // - Age 10-19s (interval 1): check every 2nd poll (when pollCycleCounter % 2 === 0)
    // - Age 20-29s (interval 2): check every 3rd poll (when pollCycleCounter % 3 === 0), etc.
    const ageIntervals = Math.floor(ageInSeconds / 10);

    if (ageIntervals > 0) {
      const pollFrequency = ageIntervals + 1;

      // Skip this poll if it's not the right cycle for this age group
      if (pollCycleCounter % pollFrequency !== 0) {
        console.log(
          `Skipping payment ${payment.id} (age: ${ageInSeconds}s, frequency: every ${pollFrequency} polls)`,
        );
        return false;
      }
    }

    console.log(`Checking payment ${payment.id} (age: ${ageInSeconds}s)`);
    return true;
  }

  return {
    start() {
      if (!interval) {
        interval = setInterval(() => {
          pollOnce().catch(console.error);
        }, intervalMs);
        console.log(`Started payment polling (${intervalMs}ms interval)`);
      }
    },

    stop() {
      if (interval) {
        clearInterval(interval);
        interval = null;
        console.log("Stopped payment polling");
      }
    },

    pollOnce,
  };
}
