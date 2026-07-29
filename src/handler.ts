import Database from "better-sqlite3";
import type { Wallet } from "@cashu/cashu-ts";
import { SimplePool, type Event } from "nostr-tools";
import { join } from "path";
import { WebSocket } from "ws";

import { setupDatabase } from "./db/schema.js";
import { env } from "./env.js";
import { createRouter } from "./handlers/router.js";
import { createPaymentPoller } from "./services/payment-poller.js";
import type { LnutsOptions, ResolvedLnutsOptions } from "./types/index.js";
import type { Handle } from "@sveltejs/kit";
import {
  createWalletProvider,
  type WalletProvider,
} from "./services/wallet-provider.js";
import { createZapSigner, type ZapSigner } from "./nostr/zaps.js";

// Set up WebSocket for Node.js environment
// @ts-ignore
if (!global.WebSocket) {
  // @ts-ignore
  global.WebSocket = WebSocket;
}

export class LnutsHandler {
  private _db: Database.Database;
  private _walletProvider: WalletProvider;
  private _options: ResolvedLnutsOptions;
  private _zapSecretKey?: string;
  private _zapSigner?: ZapSigner;
  private _pool: SimplePool;
  private _paymentPoller: ReturnType<typeof createPaymentPoller>;
  private _router: Handle;

  constructor(options: LnutsOptions = {}) {
    this._options = this.validateAndMergeOptions(options);
    this._zapSecretKey = options.zapSecretKey || env.zapNsec;
    this._zapSigner = this._zapSecretKey
      ? createZapSigner(this._zapSecretKey)
      : undefined;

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
      zapSigner: this._zapSigner,
      publishZapReceipt: async (relays: string[], event: Event) => {
        await Promise.all(this._pool.publish(relays, event));
      },
    });

    // Initialize router
    this._router = createRouter({
      db: this._db,
      walletProvider: this._walletProvider,
      options: this._options,
      zapPubkey: this._zapSigner?.publicKey,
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
  private validateAndMergeOptions(options: LnutsOptions): ResolvedLnutsOptions {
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

  get options(): Readonly<ResolvedLnutsOptions> {
    return this._options;
  }

  get pool(): SimplePool {
    return this._pool;
  }

  get zapPubkey(): string | undefined {
    return this._zapSigner?.publicKey;
  }

  /**
   * Clone handler with different options
   */
  clone(options?: Partial<LnutsOptions>): LnutsHandler {
    return new LnutsHandler({
      ...this._options,
      zapSecretKey: this._zapSecretKey,
      ...options,
    });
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
        options: ResolvedLnutsOptions;
      };
    }
  }
}
