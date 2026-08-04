import type { Database } from "better-sqlite3";
import { createHash } from "crypto";
import { createClaimQueries } from "../db/queries/claims.js";
import { createPaymentQueries } from "../db/queries/payments.js";
import { validateAmount } from "../nostr/validation.js";
import {
  validateZapInvoice,
  validateZapRequest,
  ZapRequestError,
} from "../nostr/zaps.js";
import type { ResolvedLnutsOptions, ApiResponse } from "../types/index.js";
import type { WalletProvider } from "../services/wallet-provider.js";

export interface LnurlHandlerDeps {
  db: Database;
  walletProvider: WalletProvider;
  options: Pick<ResolvedLnutsOptions, "domain" | "baseUrl">;
  zapPubkey?: string;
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
          allowsNostr: Boolean(deps.zapPubkey),
          ...(deps.zapPubkey ? { nostrPubkey: deps.zapPubkey } : {}),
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

      let zapRequest: ReturnType<typeof validateZapRequest> | undefined;
      if (nostrParam) {
        if (!deps.zapPubkey) {
          return {
            status: "error",
            reason: "NIP-57 zaps are not enabled on this server",
          };
        }
        try {
          zapRequest = validateZapRequest(
            nostrParam,
            amount,
            claim.pubkey,
            deps.zapPubkey,
          );
        } catch (error) {
          if (error instanceof ZapRequestError) {
            return { status: "error", reason: error.message };
          }
          throw error;
        }
      }

      try {
        // Request a quote from the mint selected by this recipient.
        const wallet = await deps.walletProvider.getWallet(claim.mint_url);
        const amountSat = Math.floor(amount / 1000);
        const quote = zapRequest
          ? await wallet.mint.createMintQuoteBolt11({
              amount: amountSat,
              unit: "sat",
              description: zapRequest.raw,
              description_hash: true,
            } as Parameters<typeof wallet.mint.createMintQuoteBolt11>[0] & {
              description_hash: true;
            })
          : await wallet.createMintQuoteBolt11(amountSat);

        let quoteExpiry = quote.expiry;
        if (zapRequest) {
          const currentTime = Math.floor(Date.now() / 1000);
          const invoice = validateZapInvoice(
            quote.request,
            zapRequest.raw,
            amount,
          );
          if (invoice.expiresAt <= currentTime) {
            throw new ZapRequestError(
              "Mint returned an expired Bolt11 invoice",
            );
          }
          quoteExpiry =
            Number.isSafeInteger(quote.expiry) && quote.expiry > 0
              ? Math.min(quote.expiry, invoice.expiresAt)
              : invoice.expiresAt;
          if (quoteExpiry <= currentTime) {
            throw new ZapRequestError("Mint returned an expired Cashu quote");
          }
        }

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
          mint_quote_expiry: quoteExpiry,
          zap_request_json: zapRequest?.raw,
          zap_relays_json: zapRequest
            ? JSON.stringify(zapRequest.relays)
            : undefined,
          zap_signer_pubkey: zapRequest ? deps.zapPubkey : undefined,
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
        if (error instanceof ZapRequestError) {
          return { status: "error", reason: error.message };
        }
        return {
          status: "error",
          reason: "Failed to generate invoice",
        };
      }
    },
  };
}
