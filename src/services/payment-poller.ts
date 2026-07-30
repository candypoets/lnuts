import type { Database } from "better-sqlite3";
import {
  MintQuoteState,
  OutputData,
  type MintPreview,
  type SerializedBlindedMessage,
} from "@cashu/cashu-ts";
import type { Event } from "nostr-tools";
import { createPaymentQueries } from "../db/queries/payments.js";
import type { PaymentData } from "../types/index.js";
import { validateP2pkPubkey } from "../nostr/validation.js";
import { createZapReceipt, type ZapSigner } from "../nostr/zaps.js";
import type { WalletProvider } from "./wallet-provider.js";

export interface PaymentPollerOptions {
  db: Database;
  walletProvider: WalletProvider;
  intervalMs?: number;
  zapSigner?: ZapSigner;
  publishZapReceipt?: (relays: string[], event: Event) => Promise<void>;
}

interface StoredMintOutput {
  blindedMessage: SerializedBlindedMessage;
  blindingFactor: string;
  secret: string;
}

interface StoredMintPreview {
  version: 1;
  method: string;
  payload: MintPreview["payload"];
  outputData: StoredMintOutput[];
  keysetId: string;
  quote: string;
}

export function createPaymentPoller(options: PaymentPollerOptions) {
  let interval: NodeJS.Timeout | null = null;
  let polling = false;
  const {
    db,
    walletProvider,
    intervalMs = 1000,
    zapSigner,
    publishZapReceipt,
  } = options;
  const payments = createPaymentQueries(db);

  async function pollOnce() {
    if (polling) return;
    polling = true;
    try {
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

      await publishPendingZapReceipts();
    } finally {
      polling = false;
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

    if (quote.state === MintQuoteState.ISSUED && !payment.mint_preview_json) {
      const error = new Error(
        `Mint quote ${payment.mint_quote_id} was issued without recoverable mint state`,
      );
      payments.updateStatus(payment.id, "failed", undefined, error);
      console.error(error.message);
      return;
    }

    if (
      quote.state !== MintQuoteState.PAID &&
      !(quote.state === MintQuoteState.ISSUED && payment.mint_preview_json)
    ) {
      console.log(`Payment ${payment.id} state: ${quote.state}`);
      return;
    }

    console.log(
      `${quote.state === MintQuoteState.ISSUED ? "Recovering" : "Minting"} tokens for payment ${payment.id}...`,
    );

    const lockingPubkey = payment.locking_pubkey || payment.recipient_pubkey;

    // Proofs must always be locked to the key snapshotted with the invoice.
    const formattedPubkey = validateP2pkPubkey(lockingPubkey);
    const p2pkOptions = {
      type: "p2pk" as const,
      options: { pubkey: formattedPubkey },
    };

    console.log("payment amount in sats:", Math.floor(payment.amount / 1000));

    let mintPreview: MintPreview;
    if (payment.mint_preview_json) {
      mintPreview = deserializeMintPreview(payment.mint_preview_json);
    } else {
      const prepared = await wallet.prepareMint(
        "bolt11",
        Math.floor(payment.amount / 1000),
        payment.mint_quote_id!,
        {},
        p2pkOptions,
      );
      const persisted = payments.saveMintPreviewIfAbsent(
        payment.id,
        serializeMintPreview(prepared),
      );
      // Another process may have prepared this payment first. Always complete
      // the exact transaction that won the durable database write.
      mintPreview = deserializeMintPreview(persisted);
    }

    const proofs = await wallet.completeMint(mintPreview);

    const token = {
      token: [
        {
          mint: payment.mint_url,
          proofs,
          unit: "sat",
        },
      ],
    };

    // Store the bearer proofs and clear the temporary blinding data atomically.
    payments.markMinted(payment.id, JSON.stringify(token));

    console.log(`Tokens minted for payment ${payment.id}`);

    console.log(`Proofs ready for authenticated claim: ${payment.id}`);
  }

  async function publishPendingZapReceipts(): Promise<void> {
    if (!zapSigner || !publishZapReceipt) return;

    for (const payment of payments.getPendingZapReceipts()) {
      try {
        if (payment.zap_signer_pubkey !== zapSigner.publicKey) {
          throw new Error(
            `Zap signer changed while payment ${payment.id} was pending`,
          );
        }
        if (!payment.zap_request_json || !payment.zap_relays_json) {
          throw new Error(`Payment ${payment.id} has incomplete zap metadata`);
        }

        let receiptJson = payment.zap_receipt_json;
        if (!receiptJson) {
          const receipt = createZapReceipt(
            payment.zap_request_json,
            payment.invoice,
            Math.floor(Date.now() / 1000),
            zapSigner,
          );
          receiptJson = JSON.stringify(receipt);
          payments.saveZapReceipt(payment.id, receiptJson);
        }

        const relays = JSON.parse(payment.zap_relays_json) as string[];
        const receipt = JSON.parse(receiptJson) as Event;
        await publishZapReceipt(relays, receipt);
        payments.markZapReceiptPublished(payment.id);
        console.log(`Published NIP-57 zap receipt for payment ${payment.id}`);
      } catch (error) {
        console.error(
          `Failed to publish zap receipt for payment ${payment.id}:`,
          error,
        );
        // The signed receipt remains stored and will be retried unchanged.
      }
    }
  }

  function shouldPoll(payment: PaymentData, currentTime: number): boolean {
    // Calculate age of the payment in seconds
    const createdAt = Math.floor(
      new Date(payment.created_at.replace(" ", "T") + "Z").getTime() / 1000,
    );
    const ageInSeconds = currentTime - createdAt;

    // Always perform a final status check at or after the mint's expiry.
    if (payment.mint_quote_expiry && currentTime >= payment.mint_quote_expiry) {
      return true;
    }

    // Poll quickly while the payer is active, then back off until expiry.
    const pollEverySeconds = ageInSeconds < 10 ? 1 : ageInSeconds < 60 ? 5 : 30;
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

function serializeMintPreview(preview: MintPreview): string {
  const stored: StoredMintPreview = {
    version: 1,
    method: preview.method,
    payload: preview.payload,
    outputData: preview.outputData.map((output) => ({
      blindedMessage: output.blindedMessage,
      blindingFactor: output.blindingFactor.toString(10),
      secret: Buffer.from(output.secret).toString("base64"),
    })),
    keysetId: preview.keysetId,
    quote: preview.quote,
  };
  return JSON.stringify(stored);
}

function deserializeMintPreview(value: string): MintPreview {
  const stored = JSON.parse(value) as StoredMintPreview;
  if (
    stored.version !== 1 ||
    typeof stored.method !== "string" ||
    typeof stored.keysetId !== "string" ||
    typeof stored.quote !== "string" ||
    !stored.payload ||
    !Array.isArray(stored.outputData)
  ) {
    throw new Error("Stored mint state has an unsupported format");
  }

  return {
    method: stored.method,
    payload: stored.payload,
    outputData: stored.outputData.map(
      (output) =>
        new OutputData(
          output.blindedMessage,
          BigInt(output.blindingFactor),
          Uint8Array.from(Buffer.from(output.secret, "base64")),
        ),
    ),
    keysetId: stored.keysetId,
    quote: stored.quote,
  };
}
