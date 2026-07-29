import type { Handle } from "@sveltejs/kit";
import type { Database } from "better-sqlite3";
import { bech32 } from "@scure/base";
import { nip19, type Event } from "nostr-tools";
import { createClaimHandlers, type ClaimRequestData } from "./claims.js";
import { createLnurlHandlers } from "./lnurl.js";
import type { ResolvedLnutsOptions } from "../types/index.js";
import { createDebugPage } from "../ui/debug.js";
import type { WalletProvider } from "../services/wallet-provider.js";
import { createPaymentQueries } from "../db/queries/payments.js";
import { authenticateNip98Request, Nip98AuthError } from "../nostr/nip98.js";

export interface RouterDeps {
  db: Database;
  walletProvider: WalletProvider;
  options: ResolvedLnutsOptions;
  zapPubkey?: string;
}

export function createRouter(deps: RouterDeps): Handle {
  const payments = createPaymentQueries(deps.db);
  const claimHandlers = createClaimHandlers({
    db: deps.db,
    options: deps.options,
  });

  const lnurlHandlers = createLnurlHandlers({
    db: deps.db,
    walletProvider: deps.walletProvider,
    options: deps.options,
    zapPubkey: deps.zapPubkey,
  });

  return async ({ event, resolve }) => {
    const { pathname } = event.url;

    if (
      deps.options.debugUi &&
      (pathname === "/lnuts" || pathname === "/lnuts/")
    ) {
      return new Response(createDebugPage(), {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'none'; connect-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (
      deps.options.debugUi &&
      pathname === "/api/lnuts/status" &&
      event.request.method === "GET"
    ) {
      const counts = {
        claims: (
          deps.db.prepare("SELECT COUNT(*) AS count FROM claims").get() as {
            count: number;
          }
        ).count,
        payments: (
          deps.db.prepare("SELECT COUNT(*) AS count FROM payments").get() as {
            count: number;
          }
        ).count,
      };

      return jsonResponse({
        status: "success",
        data: {
          domain: deps.options.domain,
          baseUrl: deps.options.baseUrl,
          nostrRelays: deps.options.nostrRelays,
          zapPubkey: deps.zapPubkey || null,
          counts,
        },
      });
    }

    // Handle LNURL-pay request
    const lnurlpMatch = pathname.match(/^\/\.well-known\/lnurlp\/([^/]+)$/);
    if (lnurlpMatch) {
      const alias = lnurlpMatch[1];
      const result = await lnurlHandlers.handlePayRequest(alias);

      // For LNURL-pay, we need to return the data directly, not wrapped in status/data
      if (result.status === "success" && result.data) {
        return new Response(JSON.stringify(result.data), {
          headers: { "Content-Type": "application/json" },
        });
      }

      // Return error
      return new Response(
        JSON.stringify({ status: "ERROR", reason: result.reason }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Handle LNURL-pay callback
    const callbackMatch = pathname.match(
      /^\/\.well-known\/lnurlp\/([^/]+)\/callback$/,
    );
    if (callbackMatch) {
      const alias = callbackMatch[1];
      const amount = Number(event.url.searchParams.get("amount"));
      const comment = event.url.searchParams.get("comment") || undefined;
      const nostrParam = event.url.searchParams.get("nostr") || undefined;

      const result = await lnurlHandlers.handleCallback(
        alias,
        amount,
        comment,
        nostrParam,
      );

      // For LNURL-pay callback, we need to return the data directly
      if (result.status === "success" && result.data) {
        return new Response(JSON.stringify(result.data), {
          headers: { "Content-Type": "application/json" },
        });
      }

      // Return error
      return new Response(
        JSON.stringify({ status: "ERROR", reason: result.reason }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Create, update, or rename the NIP-98 signer's handle.
    if (pathname === "/api/claims" && event.request.method === "POST") {
      const publicRequestUrl = new URL(
        `${event.url.pathname}${event.url.search}`,
        deps.options.baseUrl,
      ).toString();
      let authEvent: Event;
      try {
        authEvent = await authenticateNip98Request(
          event.request,
          publicRequestUrl,
        );
      } catch (error) {
        if (error instanceof Nip98AuthError) {
          return nip98UnauthorizedResponse(error);
        }
        throw error;
      }

      const rawBody = await event.request.text();
      let requestData: ClaimRequestData;
      try {
        requestData = JSON.parse(rawBody) as ClaimRequestData;
      } catch (error) {
        const parseError =
          error instanceof Error ? error.message : "Unknown JSON parse error";
        const contentType =
          event.request.headers.get("content-type") || "(missing)";
        console.warn("[lnuts] Invalid claim request body", {
          publicRequestUrl,
          contentType,
          contentLength: event.request.headers.get("content-length"),
          bodyLength: Buffer.byteLength(rawBody, "utf8"),
          parseError,
        });
        return jsonResponse(
          {
            status: "error",
            reason:
              `Invalid JSON request body: ${parseError} ` +
              `(received ${Buffer.byteLength(rawBody, "utf8")} bytes; ` +
              `content-type ${contentType})`,
          },
          400,
        );
      }

      const result = await claimHandlers.handleClaimRequest(
        authEvent.pubkey,
        requestData,
        authEvent.created_at,
      );

      return jsonResponse(result, result.status === "error" ? 400 : 200);
    }

    // Delete the signer's active handle. Historical payments retain their
    // recipient_pubkey and remain available from /api/proofs.
    const deleteClaimMatch = pathname.match(/^\/api\/claims\/([^/]+)$/);
    if (deleteClaimMatch && event.request.method === "DELETE") {
      try {
        const publicRequestUrl = new URL(
          `${event.url.pathname}${event.url.search}`,
          deps.options.baseUrl,
        ).toString();
        const authEvent = await authenticateNip98Request(
          event.request,
          publicRequestUrl,
        );
        const alias = decodeURIComponent(deleteClaimMatch[1]);
        const result = await claimHandlers.deleteAlias(
          authEvent.pubkey,
          alias,
          authEvent.created_at,
        );

        return jsonResponse(result, result.status === "success" ? 200 : 403);
      } catch (error) {
        if (error instanceof Nip98AuthError) {
          return nip98UnauthorizedResponse(error);
        }

        console.error("Failed to delete alias:", error);
        return jsonResponse(
          { status: "error", reason: "Failed to delete alias" },
          500,
        );
      }
    }

    // Return minted proofs to their owner using NIP-98 HTTP authentication.
    if (pathname === "/api/proofs" && event.request.method === "GET") {
      try {
        const publicRequestUrl = new URL(
          `${event.url.pathname}${event.url.search}`,
          deps.options.baseUrl,
        ).toString();
        const authEvent = await authenticateNip98Request(
          event.request,
          publicRequestUrl,
        );
        const sinceParam = event.url.searchParams.get("since");
        const since = sinceParam === null ? 0 : Number(sinceParam);

        if (!Number.isSafeInteger(since) || since < 0) {
          return jsonResponse(
            {
              status: "error",
              reason:
                "since must be a non-negative Unix timestamp in milliseconds",
            },
            400,
          );
        }

        // SQLite timestamps have second precision. Using a second-aligned,
        // inclusive boundary prevents proofs minted at the edge from being lost.
        const normalizedSince = Math.floor(since / 1000) * 1000;
        const receivedThrough = Math.floor(Date.now() / 1000) * 1000;
        const claimablePayments = payments.getProofsByRecipient(
          authEvent.pubkey,
          normalizedSince,
          receivedThrough,
        );

        return jsonResponse({
          status: "success",
          data: {
            proofs: claimablePayments.map((payment) => ({
              paymentId: payment.id,
              alias: payment.alias,
              amount: payment.amount,
              mintUrl: payment.mint_url,
              token: JSON.parse(payment.token_json as string),
              mintedAt: Date.parse(`${payment.updated_at.replace(" ", "T")}Z`),
            })),
            receivedThrough,
          },
        });
      } catch (error) {
        if (error instanceof Nip98AuthError) {
          return nip98UnauthorizedResponse(error);
        }

        console.error("Failed to return claimable proofs:", error);
        return jsonResponse(
          { status: "error", reason: "Failed to retrieve proofs" },
          500,
        );
      }
    }

    // Query aliases by public key
    if (pathname === "/api/aliases" && event.request.method === "GET") {
      const pubkey = event.url.searchParams.get("pubkey");

      if (!pubkey) {
        return new Response(
          JSON.stringify({
            status: "error",
            reason: "Missing pubkey parameter",
          }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      try {
        const normalizedPubkey = normalizePublicKey(pubkey);
        const result = await claimHandlers.queryAliasByPubkey(normalizedPubkey);
        const status = result.status === "error" ? 400 : 200;

        if (result.status === "success" && result.data) {
          return jsonResponse(
            {
              ...result,
              data: result.data.map((claim) => {
                const lnurlpUrl =
                  `${deps.options.baseUrl}/.well-known/lnurlp/` +
                  encodeURIComponent(claim.alias);
                return {
                  ...claim,
                  lightningAddress: `${claim.alias}@${deps.options.domain}`,
                  lnurlpUrl,
                  lnurl: encodeLnurl(lnurlpUrl),
                };
              }),
            },
            status,
          );
        }

        return jsonResponse(result, status);
      } catch (error) {
        return jsonResponse(
          {
            status: "error",
            reason:
              error instanceof Error ? error.message : "Invalid public key",
          },
          400,
        );
      }
    }

    // Get single alias info
    if (
      pathname.match(/^\/api\/claims\/[^/]+$/) &&
      event.request.method === "GET"
    ) {
      const alias = pathname.split("/").pop()!;
      const result = await claimHandlers.getAlias(alias);
      const status = result.status === "error" ? 404 : 200;

      return new Response(JSON.stringify(result), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Pass through to the next handler
    return resolve(event);
  };
}

function normalizePublicKey(value: string): string {
  if (/^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase();

  if (value.startsWith("npub1")) {
    const decoded = nip19.decode(value);
    if (decoded.type === "npub" && typeof decoded.data === "string") {
      return decoded.data.toLowerCase();
    }
  }

  throw new Error("Public key must be an npub or 64-character hex value");
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function nip98UnauthorizedResponse(error: Nip98AuthError): Response {
  return new Response(
    JSON.stringify({ status: "error", reason: error.message }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "WWW-Authenticate": "Nostr",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

function encodeLnurl(url: string): string {
  const words = bech32.toWords(Buffer.from(url, "utf8"));
  return bech32.encode("lnurl", words, 2000).toUpperCase();
}
