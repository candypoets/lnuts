import Database from "better-sqlite3";
import { createHash } from "crypto";
import type { Event } from "nostr-tools";
import { getPublicKey, nip19, validateEvent, verifyEvent } from "nostr-tools";
import { CashuMintClient } from "./cashu/client.js";
import { setupDatabase, type Payment } from "./db/schema.js";
import { env } from "./env.js";
import { NostrTokenDelivery } from "./nostr/delivery.js";

import { join } from "path";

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
  private _pollingInterval: NodeJS.Timeout | null = null;
  private _servicePubkey: string = "";

  constructor(options: LnutsOptions = {}) {
    this._options = {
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

    let secretHex = this._options.adminSecretKey;
    if (secretHex.startsWith("nsec")) {
      try {
        const { data } = nip19.decode(secretHex);
        secretHex = Buffer.from(data as Uint8Array).toString("hex");
      } catch (e) {
        console.error("Failed to decode admin nsec:", e);
      }
    }

    try {
      const secretBytes = Buffer.from(secretHex, "hex");
      this._servicePubkey = getPublicKey(secretBytes);
    } catch (e) {
      console.error("Failed to derive service pubkey:", e);
    }

    // Initialize database
    this._db = setupDatabase(join(this._options.dbPath));

    // Initialize mint client
    this._mintClient = new CashuMintClient(this._options.mintUrl);

    this._tokenDelivery = new NostrTokenDelivery(this._options);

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

      // Start MintQuote polling
      this.startMintQuotePolling();

      console.log("lnuts handler started successfully");
    } catch (error) {
      console.error("Failed to start lnuts handler:", error);
      throw error;
    }
  }

  /**
   * Start polling for paid MintQuotes
   */
  startMintQuotePolling(intervalMs: number = 1000): void {
    this._pollingInterval = setInterval(async () => {
      try {
        await this.pollMintQuotes();
      } catch (error) {
        console.error("Error in MintQuote polling:", error);
      }
    }, intervalMs);

    console.log(`Started MintQuote polling (interval: ${intervalMs}ms)`);
  }

  /**
   * Poll pending payments and check if their MintQuotes are paid
   *
   * Progressive polling strategy:
   * - Requests 0-9s old: check every poll cycle (10s)
   * - Requests 10-19s old: check every 2nd poll cycle (20s)
   * - Requests 20-29s old: check every 3rd poll cycle (30s)
   * - And so on...
   * - Requests >100s old: never check (abandoned)
   */
  async pollMintQuotes(): Promise<void> {
    // Get all pending payments
    const pendingPayments = this._db
      .prepare(
        "SELECT * FROM payments WHERE status = 'pending' AND mint_quote_id IS NOT NULL",
      )
      .all() as Payment[];

    const currentTime = Math.floor(Date.now() / 1000); // Current timestamp in seconds
    // Use a stable poll cycle counter based on current time and 10-second polling interval
    const pollCycleCounter = Math.floor(currentTime / 10);

    // console.log(
    //   `Polliing ${pendingPayments.length} pending payments (cycle: ${pollCycleCounter})`,
    // );

    for (const payment of pendingPayments) {
      // Calculate age of the mint request in seconds
      const createdAt = Math.floor(
        new Date(payment.created_at.replace(" ", "T") + "Z").getTime() / 1000,
      );
      const ageInSeconds = currentTime - createdAt;

      // Skip if request is too old (>100 seconds)
      if (ageInSeconds > 100) {
        continue;
      }

      // Calculate age in 10-second intervals (demultiplicator)
      const ageIntervals = Math.floor(ageInSeconds / 10);

      // Progressive polling logic:
      // - Age 0-9s (interval 0): check every poll
      // - Age 10-19s (interval 1): check every 2nd poll (when pollCycleCounter % 2 === 0)
      // - Age 20-29s (interval 2): check every 3rd poll (when pollCycleCounter % 3 === 0), etc.
      if (ageIntervals > 0) {
        const pollFrequency = ageIntervals + 1;

        // Skip this poll if it's not the right cycle for this age group
        if (pollCycleCounter % pollFrequency !== 0) {
          console.log(
            `Skipping payment ${payment.id} (age: ${ageInSeconds}s, frequency: every ${pollFrequency} polls)`,
          );
          continue;
        }
      }

      console.log(`Checking payment ${payment.id} (age: ${ageInSeconds}s)`);

      try {
        // Check if invoice is paid
        const { paid } = await this._mintClient.checkMintQuote(
          payment.mint_quote_id as string,
        );

        console.log(`Payment ${payment.id} check result: paid=${paid}`);

        if (!paid) {
          continue;
        }

        console.log(
          `Invoice paid for payment ${payment.id}, minting tokens...`,
        );

        // Update payment status
        const updateStmt = this._db.prepare(`
          UPDATE payments
          SET status = 'minted', token_json = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `);

        updateStmt.run("", payment.id);

        console.log(`Tokens minted for payment ${payment.id}`);

        // Get claim info to determine recipient
        const claim = this._db
          .prepare("SELECT * FROM claims WHERE alias = ?")
          .get(payment.alias) as any;

        if (claim) {
          // Deliver tokens via Nostr with optional P2PK locking
          const result = await this._tokenDelivery.deliverTokens(
            payment,
            claim.pubkey,
            "sat",
            claim.p2pk_pubkey, // Pass the P2PK pubkey if set
          );

          if (!result.success) {
            console.error(
              `Failed to deliver tokens for payment ${payment.id}: ${result.error}`,
            );
          }
        }
      } catch (error) {
        console.error(
          `Failed to process payment ${payment.id} in polling:`,
          error,
        );

        // Update payment status to failed
        const updateStmt = this._db.prepare(`
          UPDATE payments
          SET status = 'failed', failure_reason = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `);

        updateStmt.run(
          error instanceof Error ? error.message : "Unknown error",
          payment.id,
        );
      }
    }
  }

  /**
   * Handle function for use in hooks.server.ts
   * This follows the SvelteKit middleware pattern
   */
  get handle(): (params: {
    event: { url: URL; request: Request };
    resolve: (event: { request: Request }) => Response | Promise<Response>;
  }) => Promise<Response> {
    return async ({ event, resolve }) => {
      const { pathname } = event.url;

      // Handle LNURL-pay request
      const lnurlpMatch = pathname.match(/^\/\.well-known\/lnurlp\/([^/]+)$/);
      if (lnurlpMatch) {
        const alias = lnurlpMatch[1];
        const result = await this.handleLnurlPayRequest(alias!);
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
        const nostrParam = event.url.searchParams.get("nostr") || undefined;

        const result = await this.handleLnurlCallback(
          alias!,
          amount,
          comment,
          nostrParam,
        );
        return new Response(JSON.stringify(result), {
          headers: { "Content-Type": "application/json" },
        });
      }

      // Handle claim event submission
      if (pathname === "/api/claims" && event.request.method === "POST") {
        try {
          const claimEvent = await event.request.json();
          const result = await this.handleClaimEvent(claimEvent as Event);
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
   * Handle initial LNURL-pay request
   * Returns metadata and callback URL
   */
  async handleLnurlPayRequest(alias: string) {
    console.log("lnurl pay request for ", alias);
    // Look up the alias in claims
    const claim = this._db
      .prepare("SELECT * FROM claims WHERE alias = ?")
      .get(alias) as any;

    if (!claim) {
      return {
        status: "error",
        reason: `Alias ${alias}@${this._options.domain} not found`,
      };
    }

    // Return LNURL-pay compatible response
    return {
      callback: `https://${this._options.domain}/.well-known/lnurlp/${alias}/callback`,
      maxSendable: 1000000000, // 10 million sats max
      minSendable: 1000, // 1 sat min
      metadata: `[["text/plain", "Pay to ${alias}@${this._options.domain}"], ["text/identifier", "${alias}@${this._options.domain}"]]`,
      tag: "payRequest",
      commentAllowed: 100,
      allowsNostr: true,
      nostrPubkey: this._servicePubkey,
    };
  }

  /**
   * Handle LNURL-pay callback - generate invoice
   */
  async handleLnurlCallback(
    alias: string,
    amount: number,
    comment?: string,
    nostrParam?: string,
  ) {
    console.log("lnurl callback for ", alias, amount);
    // Validate amount
    if (amount < 1000) {
      return {
        status: "error",
        reason: "Amount too small, minimum 1 sat",
      };
    }

    if (amount > 1000000000) {
      return {
        status: "error",
        reason: "Amount too large, maximum 10 million sats",
      };
    }

    // Look up claim
    const claim = this._db
      .prepare("SELECT * FROM claims WHERE alias = ?")
      .get(alias) as any;

    if (!claim) {
      return {
        status: "error",
        reason: `Alias ${alias}@${this._options.domain} not found`,
      };
    }

    let descriptionHash: string | undefined;

    if (nostrParam) {
      try {
        const zapEvent = JSON.parse(nostrParam);

        // Validate zap event
        if (!validateEvent(zapEvent) || !verifyEvent(zapEvent)) {
          return {
            status: "error",
            reason: "Invalid zap request event or signature",
          };
        }

        if (zapEvent.kind !== 9734) {
          return { status: "error", reason: "Invalid zap request kind" };
        }

        // Validate amount tag
        const amountTag = zapEvent.tags.find(
          (t: string[]) => t[0] === "amount",
        );
        if (!amountTag || Number(amountTag[1]) !== amount) {
          return { status: "error", reason: "Amount mismatch in zap request" };
        }

        // Calculate description hash
        descriptionHash = createHash("sha256").update(nostrParam).digest("hex");
      } catch (error) {
        console.error("Error processing zap request:", error);
        return { status: "error", reason: "Invalid nostr parameter" };
      }
    }

    try {
      // Request mint quote from Cashu mint
      const { quoteId, invoice, expiry } =
        await this._mintClient.requestMintQuote(
          Math.floor(amount / 1000), // Convert msats to sats
          "sat",
          descriptionHash,
        );

      const paymentId = quoteId;
      // Store payment session
      const stmt = this._db.prepare(`
        INSERT INTO payments (id, alias, invoice, amount, mint_url, mint_quote_id, status)
        VALUES (?, ?, ?, ?, ?, ?, 'pending')
      `);

      stmt.run(
        paymentId,
        alias,
        invoice,
        amount,
        this._options.mintUrl,
        quoteId,
      );

      console.log(
        `Generated invoice for ${alias}: ${paymentId}, amount: ${amount} msats`,
      );

      // Return LNURL-pay compatible response with invoice
      return {
        pr: invoice,
        successAction: {
          tag: "message",
          message: `Payment to ${alias}@${this._options.domain} will be sent as Cashu tokens via Nostr`,
        },
        routes: [],
      };
    } catch (error) {
      console.error("Failed to generate invoice:", error);

      return {
        status: "error",
        reason: "Failed to generate invoice",
      };
    }
  }

  /**
   * Handle Nostr claim event (kind 10020)
   * Verifies and stores alias to pubkey mapping with optional P2PK pubkey for locking proofs
   */
  async handleClaimEvent(
    event: Event,
  ): Promise<{ status: string; message?: string; reason?: string }> {
    try {
      // Validate event structure
      if (!validateEvent(event)) {
        return {
          status: "error",
          reason: "Invalid event structure",
        };
      }

      // Verify event signature
      if (!verifyEvent(event)) {
        return {
          status: "error",
          reason: "Invalid event signature",
        };
      }

      // Check event kind (10020 is the extended claim event with P2PK support)
      if (event.kind !== 10020) {
        return {
          status: "error",
          reason: `Invalid event kind: expected 10020, got ${event.kind}`,
        };
      }

      // Parse content as JSON
      let claimData: any;
      try {
        claimData = JSON.parse(event.content);
      } catch {
        return {
          status: "error",
          reason: "Invalid JSON content",
        };
      }

      // Validate claim data structure
      if (!claimData.alias || typeof claimData.alias !== "string") {
        return {
          status: "error",
          reason: "Missing or invalid alias in event content",
        };
      }

      // Validate alias format (alphanumeric and underscores only, reasonable length)
      if (!/^[a-zA-Z0-9_]{1,30}$/.test(claimData.alias)) {
        return {
          status: "error",
          reason:
            "Alias must be 1-30 characters, alphanumeric and underscores only",
        };
      }

      // Get relay from tags or use default
      const relayTag = event.tags.find((tag) => tag[0] === "relay");
      const relayUrl = relayTag?.[1];

      const mintTag = event.tags.find((tag) => tag[0] === "mint");
      const mintUrlTag = mintTag?.[1];

      // Extract P2PK pubkey from 'p' tag if present
      // This pubkey will be used to lock the proofs
      const pTag = event.tags.find((tag) => tag[0] === "pubkey");
      const p2pkPubkey = pTag?.[1];

      // use default Mint Url
      const mintUrl = mintUrlTag || this._options.mintUrl;

      if (!mintUrl) {
        return {
          status: "error",
          reason: "No mint URL specified",
        };
      }

      const alias = claimData.alias;

      // Check if alias is already claimed by someone else
      const existingClaim = this._db
        .prepare("SELECT * FROM claims WHERE alias = ?")
        .get(alias);

      if (existingClaim && (existingClaim as any).pubkey !== event.pubkey) {
        return {
          status: "error",
          reason: `Alias ${alias} is already claimed by another user`,
        };
      }

      // If alias is claimed by the same pubkey, update it
      if (existingClaim && (existingClaim as any).pubkey === event.pubkey) {
        const stmt = this._db.prepare(`
            UPDATE claims
            SET mint_url = ?, relay_url = ?, p2pk_pubkey = ?, created_at = ?
            WHERE alias = ?
          `);

        stmt.run(
          mintUrl,
          relayUrl || null,
          p2pkPubkey || null,
          event.created_at,
          alias,
        );

        console.log(`Updated claim for ${alias}@${this._options.domain}`);

        return {
          status: "success",
          message: `Alias ${alias}@${this._options.domain} updated successfully`,
        };
      }

      // Insert the new claim with optional P2PK pubkey for locking proofs
      const insertStmt = this._db.prepare(`
          INSERT INTO claims (alias, pubkey, mint_url, relay_url, p2pk_pubkey, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `);

      insertStmt.run(
        alias,
        event.pubkey,
        mintUrl,
        relayUrl || null,
        p2pkPubkey || null,
        event.created_at,
      );

      console.log(`Successfully claimed ${alias}@${this._options.domain}`);

      return {
        status: "success",
        message: `Alias ${alias}@${this._options.domain} claimed successfully`,
      };
    } catch (error) {
      console.error("Error processing claim event:", error);

      return {
        status: "error",
        reason:
          error instanceof Error
            ? error.message
            : "Unknown error processing claim",
      };
    }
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
   * Delete a claimed alias
   * @param pubkey The user's public key
   * @param alias The alias to delete
   * @returns Status of the operation
   */
  async deleteAlias(
    pubkey: string,
    alias: string,
  ): Promise<{ status: string; message?: string; reason?: string }> {
    try {
      // Check if the alias exists and belongs to this pubkey
      const existingClaim = this._db
        .prepare("SELECT * FROM claims WHERE alias = ? AND pubkey = ?")
        .get(alias, pubkey);

      if (!existingClaim) {
        return {
          status: "error",
          reason: `Alias ${alias} does not exist or does not belong to this user`,
        };
      }

      // Delete the claim
      const stmt = this._db.prepare(
        "DELETE FROM claims WHERE alias = ? AND pubkey = ?",
      );
      stmt.run(alias, pubkey);

      console.log(
        `Successfully deleted alias ${alias}@${this._options.domain}`,
      );

      return {
        status: "success",
        message: `Alias ${alias}@${this._options.domain} deleted successfully`,
      };
    } catch (error) {
      console.error("Error deleting alias:", error);

      return {
        status: "error",
        reason:
          error instanceof Error
            ? error.message
            : "Unknown error deleting alias",
      };
    }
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
export * from "./cashu/client.js";
export * from "./db/schema.js";
export * from "./nostr/delivery.js";
