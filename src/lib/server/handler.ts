import type { Handle } from "@sveltejs/kit";
import Database from "better-sqlite3";
import { setupDatabase } from "./db/schema.js";
import { NostrTokenDelivery } from "./nostr/delivery.js";
import { CashuMintClient } from "./cashu/client.js";
import { env } from "$env/dynamic/private";
import {
  handleLnurlPayRequest,
  handleLnurlCallback,
  handleClaimEvent,
} from "./lnurl/handler.js";

export interface LnutsOptions {
  dbPath?: string;
  mintUrl?: string;
  nostrRelays?: string[];
  adminSecretKey?: string;
  domain?: string;
  autoStart?: boolean;
}

export class LnutsHandler {
  private _db: Database.Database;
  private _tokenDelivery: NostrTokenDelivery;
  private _mintClient: CashuMintClient;
  private _options: Required<LnutsOptions>;

  constructor(options: LnutsOptions = {}) {
    this._options = {
      dbPath: options.dbPath || env.LNUTS_DB_PATH || "./data/lnuts.db",
      mintUrl: options.mintUrl || env.LNUTS_MINT_URL,
      nostrRelays: options.nostrRelays ||
        env.LNUTS_NOSTR_RELAYS?.split(",") || [
          "wss://relay.damus.io",
          "wss://relay.nostr.band",
          "wss://nos.lol",
        ],
      adminSecretKey: options.adminSecretKey || env.LNUTS_ADMIN_SECRET_KEY,
      domain: options.domain || env.LNUTS_DOMAIN || "localhost",
      autoStart: options.autoStart ?? true,
    };

    // Validate required options
    if (!this._options.mintUrl) {
      throw new Error(
        "mintUrl is required. Provide it via options or LNUTS_MINT_URL environment variable.",
      );
    }
    if (!this._options.adminSecretKey) {
      throw new Error(
        "adminSecretKey is required. Provide it via options or LNUTS_ADMIN_SECRET_KEY environment variable.",
      );
    }

    // Initialize database
    this._db = setupDatabase(this._options.dbPath);

    // Initialize mint client
    this._mintClient = new CashuMintClient(this._options.mintUrl);

    this._tokenDelivery = new NostrTokenDelivery();

    // Auto-start services if enabled
    if (this._options.autoStart) {
      this.start().catch(console.error);
    }
  }

  /**
   * Start all services
   */
  async start(): Promise<void> {
    try {
      // Start token delivery retry scheduler
      this._tokenDelivery.startRetryScheduler();

      console.log("lnuts handler started successfully");
    } catch (error) {
      console.error("Failed to start lnuts handler:", error);
      throw error;
    }
  }

  /**
   * Handle function for use in hooks.server.ts
   * This follows the SvelteKit middleware pattern
   */
  get handle(): Handle {
    return async ({ event, resolve }) => {
      const { pathname } = event.url;

      // Handle LNURL-pay request
      const lnurlpMatch = pathname.match(/^\/\.well-known\/lnurlp\/([^/]+)$/);
      if (lnurlpMatch) {
        const alias = lnurlpMatch[1];
        const result = await handleLnurlPayRequest(alias);
        return new Response(JSON.stringify(result), {
          headers: { "Content-Type": "application/json" },
        });
      }

      // Handle LNURL-pay callback
      const callbackMatch = pathname.match(
        /^\/\.well-known\/lnurlp\/([^/]+)\/callback$/,
      );
      if (callbackMatch) {
        const alias = callbackMatch[1];
        const amount = Number(event.url.searchParams.get("amount"));
        const comment = event.url.searchParams.get("comment") || undefined;

        const result = await handleLnurlCallback(alias, amount, comment);
        return new Response(JSON.stringify(result), {
          headers: { "Content-Type": "application/json" },
        });
      }

      // Handle claim event submission
      if (pathname === "/api/claims" && event.request.method === "POST") {
        try {
          const claimEvent = await event.request.json();
          const result = await handleClaimEvent(claimEvent);
          return new Response(JSON.stringify(result), {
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

      return resolve(event);
    };
  }

  /**
   * Get the database instance
   */
  get db(): Database.Database {
    return this._db;
  }

  /**
   * Get the token delivery service
   */
  get tokenDelivery(): NostrTokenDelivery {
    return this._tokenDelivery;
  }

  /**
   * Get the Cashu mint client
   */
  get mintClient(): CashuMintClient {
    return this._mintClient;
  }

  /**
   * Get configuration options
   */
  get options(): Readonly<Required<LnutsOptions>> {
    return this._options;
  }

  /**
   * Create a new handler instance with the same configuration
   * Useful for creating multiple instances with shared config
   */
  clone(options?: Partial<LnutsOptions>): LnutsHandler {
    return new LnutsHandler({ ...this._options, ...options });
  }
}

// Type augmentation for SvelteKit
declare global {
  namespace App {
    interface Locals {
      lnuts?: {
        db: Database.Database;
        tokenDelivery: NostrTokenDelivery;
        mintClient: CashuMintClient;
        options: Required<LnutsOptions>;
      };
    }
  }
}

// Export types and classes for convenience
export * from "./db/schema.js";
export * from "./nostr/delivery.js";
export * from "./cashu/client.js";
export * from "./lnurl/handler.js";
