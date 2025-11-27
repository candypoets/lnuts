import Database from "better-sqlite3";
import { Wallet, Mint } from "@cashu/cashu-ts";
import { SimplePool, getPublicKey, nip19, utils } from "nostr-tools";
import { join } from "path";
import { WebSocket } from "ws";

import { setupDatabase } from "./db/schema.js";
import { env } from "./env.js";
import { createRouter } from "./handlers/router.js";
import { createPaymentPoller } from "./services/payment-poller.js";
import { createRetryScheduler } from "./nostr/retry.js";
import type {
  LnutsOptions,
  NostrConfig,
  RetryScheduler,
} from "./types/index.js";
import type { Handle } from "@sveltejs/kit";

// Set up WebSocket for Node.js environment
// @ts-ignore
if (!global.WebSocket) {
  // @ts-ignore
  global.WebSocket = WebSocket;
}

export class LnutsHandler {
  private _db: Database.Database;
  private _mint: Mint;
  private _wallet: Wallet;
  private _options: Required<LnutsOptions>;
  private _servicePubkey: string = "";
  private _pool: SimplePool;
  private _nostrConfig: NostrConfig;
  private _paymentPoller: ReturnType<typeof createPaymentPoller>;
  private _retryScheduler: RetryScheduler;
  private _router: Handle;
  private _walletInitialized: boolean = false;

  constructor(options: LnutsOptions = {}) {
    this._options = this.validateAndMergeOptions(options);
    this._servicePubkey = this.deriveServicePubkey(
      this._options.adminSecretKey,
    );

    // Initialize core services
    this._db = setupDatabase(join(this._options.dbPath));

    // Initialize Cashu directly
    this._mint = new Mint(this._options.mintUrl.replace(/\/$/, ""));
    this._wallet = new Wallet(this._mint, { unit: "sat" });

    // Initialize Nostr
    this._pool = new SimplePool();
    this._nostrConfig = this.createNostrConfig(this._options);

    // Create service dependencies
    const deliveryDeps = {
      wallet: this._wallet,
      pool: this._pool,
      db: this._db,
      config: this._nostrConfig,
    };

    // Initialize services
    this._paymentPoller = createPaymentPoller({
      db: this._db,
      wallet: this._wallet,
      deliveryDeps,
      intervalMs: 1000,
    });

    this._retryScheduler = createRetryScheduler({
      db: this._db,
      wallet: this._wallet,
      pool: this._pool,
      config: this._nostrConfig,
      intervalMs: 5 * 60 * 1000,
    });

    // Initialize router
    this._router = createRouter({
      db: this._db,
      wallet: this._wallet,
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
      // Initialize wallet (load mint keys)
      await this.initializeWallet();

      // Start retry scheduler
      // this._retryScheduler.start();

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
    this._retryScheduler.stop();
    console.log("lnuts handler stopped");
  }

  /**
   * Initialize wallet (load mint keys)
   */
  private async initializeWallet(): Promise<void> {
    if (!this._walletInitialized) {
      await this._wallet.loadMint();
      this._walletInitialized = true;
      console.log("Wallet initialized and mint keys loaded");
    }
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
      mintUrl: options.mintUrl || env.mintUrl,
      nostrRelays: options.nostrRelays ||
        env.defaultRelays || [
          "wss://relay.damus.io",
          "wss://relay.nostr.band",
          "wss://nos.lol",
        ],
      adminSecretKey: options.adminSecretKey || env.adminNsec,
      domain: options.domain || env.domain || "localhost",
      autoStart: options.autoStart ?? true,
    };

    // Validate required options
    if (!merged.mintUrl) {
      throw new Error(
        "mintUrl is required. Provide it via options or LNUTS_MINT_URL environment variable.",
      );
    }
    if (!merged.adminSecretKey) {
      throw new Error(
        "adminSecretKey is required. Provide it via options or LNUTS_ADMIN_SECRET_KEY environment variable.",
      );
    }

    return merged;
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

  /**
   * Create Nostr configuration from options
   */
  private createNostrConfig(options: Required<LnutsOptions>): NostrConfig {
    let secretKey: Uint8Array;

    if (options.adminSecretKey.startsWith("nsec")) {
      const { data } = nip19.decode(options.adminSecretKey);
      secretKey = data as Uint8Array;
    } else {
      secretKey = utils.hexToBytes(options.adminSecretKey);
    }

    return {
      adminSecretKey: secretKey,
      adminPubkey: getPublicKey(secretKey),
      defaultRelays: options.nostrRelays,
      domain: options.domain,
    };
  }

  // Getters for accessing internal services
  get db(): Database.Database {
    return this._db;
  }

  get wallet(): Wallet {
    return this._wallet;
  }

  get mint(): Mint {
    return this._mint;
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

  /**
   * Manual trigger for retry processing
   */
  async retryFailedDeliveries(): Promise<void> {
    await this._retryScheduler.retryNow();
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
        wallet: Wallet;
        mint: Mint;
        options: Required<LnutsOptions>;
      };
    }
  }
}
