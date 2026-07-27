import Database from "better-sqlite3";
import type { Wallet } from "@cashu/cashu-ts";
import { SimplePool, getPublicKey, nip19 } from "nostr-tools";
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
  private _servicePubkey: string = "";
  private _pool: SimplePool;
  private _paymentPoller: ReturnType<typeof createPaymentPoller>;
  private _router: Handle;

  constructor(options: LnutsOptions = {}) {
    this._options = this.validateAndMergeOptions(options);
    this._servicePubkey = this.deriveServicePubkey(
      this._options.adminSecretKey,
    );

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
      servicePubkey: this._servicePubkey,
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
      adminSecretKey: options.adminSecretKey || env.adminNsec,
      domain: options.domain || env.domain || "localhost",
      baseUrl:
        options.baseUrl ||
        env.baseUrl ||
        this.defaultBaseUrl(options.domain || env.domain || "localhost"),
      debugUi: options.debugUi ?? env.debugUi,
      autoStart: options.autoStart ?? env.autoStart,
    };

    // Validate required options
    if (!merged.adminSecretKey) {
      throw new Error(
        "adminSecretKey is required. Provide it via options or LNUTS_ADMIN_SECRET_KEY environment variable.",
      );
    }

    return merged;
  }

  private defaultBaseUrl(domain: string): string {
    const protocol =
      domain.startsWith("localhost") || domain.startsWith("127.0.0.1")
        ? "http"
        : "https";
    return `${protocol}://${domain}`;
  }

  /**
   * Derive service public key from admin secret key
   */
  private deriveServicePubkey(adminSecretKey: string): string {
    let secretHex = adminSecretKey;

    if (secretHex.startsWith("nsec")) {
      try {
        const { data } = nip19.decode(secretHex);
        secretHex = Buffer.from(data as Uint8Array).toString("hex");
      } catch (e) {
        console.error("Failed to decode admin nsec:", e);
        throw new Error("Invalid admin secret key format");
      }
    }

    try {
      const secretBytes = Buffer.from(secretHex, "hex");
      return getPublicKey(secretBytes);
    } catch (e) {
      console.error("Failed to derive service pubkey:", e);
      throw new Error("Failed to derive public key from admin secret");
    }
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

  get servicePubkey(): string {
    return this._servicePubkey;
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
