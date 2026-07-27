import type { Database } from "better-sqlite3";
import { createHash } from "crypto";
import { createClaimQueries } from "../db/queries/claims.js";
import { createPaymentQueries } from "../db/queries/payments.js";
import { validateAmount } from "../nostr/validation.js";
import type { LnutsOptions, ApiResponse } from "../types/index.js";
import type { WalletProvider } from "../services/wallet-provider.js";

export interface LnurlHandlerDeps {
  db: Database;
  walletProvider: WalletProvider;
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
          callback: `${deps.options.baseUrl}/.well-known/lnurlp/${alias}/callback`,
          maxSendable: 1000000000, // 10 million sats max
          minSendable: 1000, // 1 sat min
          metadata: `[["text/plain", "Pay to ${alias}@${deps.options.domain}"], ["text/identifier", "${alias}@${deps.options.domain}"]]`,
          tag: "payRequest",
          commentAllowed: 100,
          allowsNostr: false,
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

      try {
        // Request a quote from the mint selected by this recipient.
        const wallet = await deps.walletProvider.getWallet(claim.mint_url);
        const quote = await wallet.createMintQuoteBolt11(
          Math.floor(amount / 1000), // Convert msats to sats
        );

        // Store payment session
        payments.create({
          id: createHash("sha256")
            .update(`${claim.mint_url}:${quote.quote}`)
            .digest("hex"),
          alias,
          invoice: quote.request,
          amount,
          mint_url: claim.mint_url,
          recipient_pubkey: claim.pubkey,
          locking_pubkey: claim.p2pk_pubkey || claim.pubkey,
          mint_quote_id: quote.quote,
          mint_quote_expiry: quote.expiry,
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
              message: `Payment to ${alias}@${deps.options.domain} is available as Cashu ecash`,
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
