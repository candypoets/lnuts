import type { Database } from "better-sqlite3";
import { MintQuoteState } from "@cashu/cashu-ts";
import { createPaymentQueries } from "../db/queries/payments.js";
import type { PaymentData } from "../types/index.js";
import { validateP2pkPubkey } from "../nostr/validation.js";
import type { WalletProvider } from "./wallet-provider.js";

export interface PaymentPollerOptions {
  db: Database;
  walletProvider: WalletProvider;
  intervalMs?: number;
}

export function createPaymentPoller(options: PaymentPollerOptions) {
  let interval: NodeJS.Timeout | null = null;
  const { db, walletProvider, intervalMs = 1000 } = options;
  const payments = createPaymentQueries(db);

  async function pollOnce() {
    const pendingPayments = payments.getPending();
    const currentTime = Math.floor(Date.now() / 1000);

    for (const payment of pendingPayments) {
      if (!shouldPoll(payment, currentTime)) continue;

      try {
        await processPayment(payment, currentTime);
      } catch (error) {
        console.error(`Failed to process payment ${payment.id}:`, error);
        // Leave the quote pending. Network and mint errors are retryable until
        // the mint's own expiry says the invoice can no longer be paid.
      }
    }
  }

  async function processPayment(payment: PaymentData, currentTime: number) {
    const wallet = await walletProvider.getWallet(payment.mint_url);

    // Check quote status with cashu-ts
    const quote = await wallet.checkMintQuoteBolt11(payment.mint_quote_id!);
    if (
      Number.isSafeInteger(quote.expiry) &&
      quote.expiry !== payment.mint_quote_expiry
    ) {
      payments.updateQuoteExpiry(payment.id, quote.expiry);
    }

    if (quote.state === MintQuoteState.UNPAID) {
      const expiry = quote.expiry || payment.mint_quote_expiry;
      if (expiry && currentTime >= expiry) {
        payments.updateStatus(payment.id, "expired");
        console.log(`Mint quote expired for payment ${payment.id}`);
        return;
      }

      console.log(`Payment ${payment.id} state: ${quote.state}`);
      return;
    }

    if (quote.state !== MintQuoteState.PAID) {
      console.log(`Payment ${payment.id} state: ${quote.state}`);
      return;
    }

    console.log(`Invoice paid for payment ${payment.id}, minting tokens...`);

    const lockingPubkey = payment.locking_pubkey || payment.recipient_pubkey;

    // Proofs must always be locked to the key snapshotted with the invoice.
    const formattedPubkey = validateP2pkPubkey(lockingPubkey);
    const p2pkOptions = {
      type: "p2pk" as const,
      options: { pubkey: formattedPubkey },
    };

    console.log("payment amount in sats:", Math.floor(payment.amount / 1000));

    const proofs = await wallet.mintProofsBolt11(
      Math.floor(payment.amount / 1000),
      payment.mint_quote_id!,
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

    console.log(`Proofs ready for authenticated claim: ${payment.id}`);
  }

  function shouldPoll(
    payment: PaymentData,
    currentTime: number,
  ): boolean {
    // Calculate age of the payment in seconds
    const createdAt = Math.floor(
      new Date(payment.created_at.replace(" ", "T") + "Z").getTime() / 1000,
    );
    const ageInSeconds = currentTime - createdAt;

    // Always perform a final status check at or after the mint's expiry.
    if (
      payment.mint_quote_expiry &&
      currentTime >= payment.mint_quote_expiry
    ) {
      return true;
    }

    // Poll quickly while the payer is active, then back off until expiry.
    const pollEverySeconds =
      ageInSeconds < 10 ? 1 : ageInSeconds < 60 ? 5 : 30;
    if (currentTime % pollEverySeconds !== 0) return false;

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
