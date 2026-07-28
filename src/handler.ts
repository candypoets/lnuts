import Database from "better-sqlite3";
import type { Wallet } from "@cashu/cashu-ts";
import { SimplePool } from "nostr-tools";
import { join } from "path";
import { WebSocket } from "ws";

import { setupDatabase } from "./db/schema.js";
import { env } from "./env.js";
import { createRouter } from "./handlers/router.js";
import { createPaymentPoller } from "./services/payment-poller.js";
import type { LnutsOptions } from "./types/index.js";
import type { Handle } from "@sveltejs/kit";
import {
  createWalletProvider,
  type WalletProvider,
} from "./services/wallet-provider.js";

// Set up WebSocket for Node.js environment
// @ts-ignore
if (!global.WebSocket) {
  // @ts-ignore
  global.WebSocket = WebSocket;
}

export class LnutsHandler {
  private _db: Database.Database;
  private _walletProvider: WalletProvider;
  private _options: Required<LnutsOptions>;
  private _pool: SimplePool;
  private _paymentPoller: ReturnType<typeof createPaymentPoller>;
  private _router: Handle;

  constructor(options: LnutsOptions = {}) {
    this._options = this.validateAndMergeOptions(options);

    // Initialize core services
    this._db = setupDatabase(join(this._options.dbPath));

    this._walletProvider = createWalletProvider();

    // Initialize Nostr
    this._pool = new SimplePool();
    // Initialize services
    this._paymentPoller = createPaymentPoller({
      db: this._db,
      walletProvider: this._walletProvider,
      intervalMs: 1000,
    });

    // Initialize router
    this._router = createRouter({
      db: this._db,
      walletProvider: this._walletProvider,
      options: this._options,
    });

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
      // Start payment polling
      this._paymentPoller.start();

      console.log("lnuts handler started successfully");
    } catch (error) {
      console.error("Failed to start lnuts handler:", error);
      throw error;
    }
  }

  /**
   * Stop all services
   */
  async stop(): Promise<void> {
    this._paymentPoller.stop();
    console.log("lnuts handler stopped");
  }

  /**
   * Get the handle function for SvelteKit integration
   */
  get handle(): Handle {
    return this._router;
  }

  /**
   * Validate and merge options with defaults
   */
  private validateAndMergeOptions(
    options: LnutsOptions,
  ): Required<LnutsOptions> {
    const merged = {
      dbPath: options.dbPath || env.databasePath,
      nostrRelays: options.nostrRelays ||
        env.defaultRelays || [
          "wss://relay.damus.io",
          "wss://relay.nostr.band",
          "wss://nos.lol",
        ],
      domain: options.domain || env.domain || "localhost",
      baseUrl:
        options.baseUrl ||
        env.baseUrl ||
        this.defaultBaseUrl(options.domain || env.domain || "localhost"),
      debugUi: options.debugUi ?? env.debugUi,
      autoStart: options.autoStart ?? env.autoStart,
    };

    merged.baseUrl = this.validateBaseUrl(merged.baseUrl);
    return merged;
  }

  private validateBaseUrl(baseUrl: string): string {
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new Error(
        `Invalid LNUTS_BASE_URL "${baseUrl}": expected an absolute ` +
          `http(s) URL including its scheme, for example "http://${baseUrl}"`,
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new Error(
        `Invalid LNUTS_BASE_URL "${baseUrl}": expected an absolute ` +
          `http(s) URL including its scheme, for example "http://${baseUrl}"`,
      );
    }

    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error(
        `Invalid LNUTS_BASE_URL "${baseUrl}": expected an http(s) origin ` +
          `without credentials, a path, query parameters, or a fragment`,
      );
    }

    return parsed.origin;
  }

  private defaultBaseUrl(domain: string): string {
    const protocol =
      domain.startsWith("localhost") || domain.startsWith("127.0.0.1")
        ? "http"
        : "https";
    return `${protocol}://${domain}`;
  }

  // Getters for accessing internal services
  get db(): Database.Database {
    return this._db;
  }

  getWallet(mintUrl: string): Promise<Wallet> {
    return this._walletProvider.getWallet(mintUrl);
  }

  get options(): Readonly<Required<LnutsOptions>> {
    return this._options;
  }

  get pool(): SimplePool {
    return this._pool;
  }

  /**
   * Clone handler with different options
   */
  clone(options?: Partial<LnutsOptions>): LnutsHandler {
    return new LnutsHandler({ ...this._options, ...options });
  }

  /**
   * Manual trigger for payment polling
   */
  async pollPayments(): Promise<void> {
    await this._paymentPoller.pollOnce();
  }

}

// Maintain backward compatibility
export { LnutsHandler as default };
export type { LnutsOptions };

// Type augmentation for SvelteKit
declare global {
  namespace App {
    interface Locals {
      lnuts?: {
        db: Database.Database;
        options: Required<LnutsOptions>;
      };
    }
  }
}
