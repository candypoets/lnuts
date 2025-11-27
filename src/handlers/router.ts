import type { Handle } from "@sveltejs/kit";
import type { Database } from "better-sqlite3";
import type { Wallet } from "@cashu/cashu-ts";
import type { Event } from "nostr-tools";
import { createClaimHandlers } from "./claims.js";
import { createLnurlHandlers } from "./lnurl.js";
import type { LnutsOptions } from "../types/index.js";

export interface RouterDeps {
  db: Database;
  wallet: Wallet;
  options: Required<LnutsOptions>;
  servicePubkey: string;
}

export function createRouter(deps: RouterDeps): Handle {
  const claimHandlers = createClaimHandlers({
    db: deps.db,
    options: deps.options,
  });

  const lnurlHandlers = createLnurlHandlers({
    db: deps.db,
    wallet: deps.wallet,
    options: deps.options,
    servicePubkey: deps.servicePubkey,
  });

  return async ({ event, resolve }) => {
    const { pathname } = event.url;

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

    // Handle claim event submission
    if (pathname === "/api/claims" && event.request.method === "POST") {
      try {
        const claimEvent = (await event.request.json()) as Event;
        const result = await claimHandlers.handleClaimEvent(claimEvent);

        const status = result.status === "error" ? 400 : 200;
        return new Response(JSON.stringify(result), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      } catch (error) {
        return new Response(
          JSON.stringify({
            status: "error",
            reason: "Invalid request body",
          }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          },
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

      const result = await claimHandlers.queryAliasByPubkey(pubkey);
      const status = result.status === "error" ? 400 : 200;

      return new Response(JSON.stringify(result), {
        status,
        headers: { "Content-Type": "application/json" },
      });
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
