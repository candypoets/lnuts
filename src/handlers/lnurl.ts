import type { Database } from "better-sqlite3";
import type { Wallet } from "@cashu/cashu-ts";
import { createHash } from "crypto";
import { validateEvent, verifyEvent } from "nostr-tools";
import { createClaimQueries } from "../db/queries/claims.js";
import { createPaymentQueries } from "../db/queries/payments.js";
import { validateAmount } from "../nostr/validation.js";
import type { LnutsOptions, ApiResponse } from "../types/index.js";

export interface LnurlHandlerDeps {
  db: Database;
  wallet: Wallet;
  options: Required<LnutsOptions>;
  servicePubkey: string;
}

export function createLnurlHandlers(deps: LnurlHandlerDeps) {
  const claims = createClaimQueries(deps.db);
  const payments = createPaymentQueries(deps.db);

  return {
    /**
     * Handle initial LNURL-pay request
     * Returns metadata and callback URL
     */
    async handlePayRequest(alias: string): Promise<ApiResponse> {
      console.log("lnurl pay request for ", alias);

      const claim = claims.getByAlias(alias);

      if (!claim) {
        return {
          status: "error",
          reason: `Alias ${alias}@${deps.options.domain} not found`,
        };
      }

      // Return LNURL-pay compatible response
      return {
        status: "success",
        data: {
          callback: `https://${deps.options.domain}/.well-known/lnurlp/${alias}/callback`,
          maxSendable: 1000000000, // 10 million sats max
          minSendable: 1000, // 1 sat min
          metadata: `[["text/plain", "Pay to ${alias}@${deps.options.domain}"], ["text/identifier", "${alias}@${deps.options.domain}"]]`,
          tag: "payRequest",
          commentAllowed: 100,
          allowsNostr: true,
          nostrPubkey: deps.servicePubkey,
        },
      };
    },

    /**
     * Handle LNURL-pay callback - generate invoice
     */
    async handleCallback(
      alias: string,
      amount: number,
      comment?: string,
      nostrParam?: string,
    ): Promise<ApiResponse> {
      console.log("lnurl callback for ", alias, amount);

      // Validate amount
      const amountValidation = validateAmount(amount);
      if (!amountValidation.valid) {
        return { status: "error", reason: amountValidation.reason };
      }

      // Look up claim
      const claim = claims.getByAlias(alias);
      if (!claim) {
        return {
          status: "error",
          reason: `Alias ${alias}@${deps.options.domain} not found`,
        };
      }

      let descriptionHash: string | undefined;

      if (nostrParam) {
        const validation = validateZapRequest(nostrParam, amount);
        if (!validation.valid) {
          return { status: "error", reason: validation.reason };
        }
        descriptionHash = validation.descriptionHash;
      }

      try {
        // Request mint quote from Cashu mint
        const quote = await deps.wallet.createMintQuoteBolt11(
          Math.floor(amount / 1000), // Convert msats to sats
          descriptionHash,
        );

        // Store payment session
        payments.create({
          id: quote.quote,
          alias,
          invoice: quote.request,
          amount,
          mint_url: deps.options.mintUrl,
          mint_quote_id: quote.quote,
          status: "pending",
        });

        console.log(
          `Generated invoice for ${alias}: ${quote.quote}, amount: ${amount} msats`,
        );

        // Return LNURL-pay compatible response with invoice
        return {
          status: "success",
          data: {
            pr: quote.request,
            successAction: {
              tag: "message",
              message: `Payment to ${alias}@${deps.options.domain} will be sent as Cashu tokens via Nostr`,
            },
            routes: [],
          },
        };
      } catch (error) {
        console.error("Failed to generate invoice:", error);
        return {
          status: "error",
          reason: "Failed to generate invoice",
        };
      }
    },
  };
}

/**
 * Validate a Nostr zap request
 */
function validateZapRequest(
  nostrParam: string,
  amount: number,
): { valid: boolean; reason?: string; descriptionHash?: string } {
  try {
    const zapEvent = JSON.parse(nostrParam);

    // Validate zap event
    if (!validateEvent(zapEvent) || !verifyEvent(zapEvent)) {
      return {
        valid: false,
        reason: "Invalid zap request event or signature",
      };
    }

    if (zapEvent.kind !== 9734) {
      return { valid: false, reason: "Invalid zap request kind" };
    }

    // Validate amount tag
    const amountTag = zapEvent.tags.find((t: string[]) => t[0] === "amount");
    if (!amountTag || Number(amountTag[1]) !== amount) {
      return { valid: false, reason: "Amount mismatch in zap request" };
    }

    // Calculate description hash
    const descriptionHash = createHash("sha256")
      .update(nostrParam)
      .digest("hex");

    return { valid: true, descriptionHash };
  } catch (error) {
    console.error("Error processing zap request:", error);
    return { valid: false, reason: "Invalid nostr parameter" };
  }
}
