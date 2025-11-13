import { setupDatabase } from "./db/schema.js";
import { NostrTokenDelivery } from "./nostr/delivery.js";
import { CashuMintClient } from "./cashu/client.js";
import { env } from "./env.js";
import { validateEvent, verifyEvent } from "nostr-tools";
import { join } from "path";
export class LnutsHandler {
    constructor(options = {}) {
        this._pollingInterval = null;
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
        if (!this._options.mintUrl) {
            throw new Error("mintUrl is required. Provide it via options or LNUTS_MINT_URL environment variable.");
        }
        if (!this._options.adminSecretKey) {
            throw new Error("adminSecretKey is required. Provide it via options or LNUTS_ADMIN_SECRET_KEY environment variable.");
        }
        this._db = setupDatabase(join(this._options.dbPath));
        this._mintClient = new CashuMintClient(this._options.mintUrl);
        this._tokenDelivery = new NostrTokenDelivery();
        if (this._options.autoStart) {
            this.start().catch(console.error);
        }
    }
    async start() {
        try {
            this._tokenDelivery.startRetryScheduler();
            this.startMintQuotePolling();
            console.log("lnuts handler started successfully");
        }
        catch (error) {
            console.error("Failed to start lnuts handler:", error);
            throw error;
        }
    }
    startMintQuotePolling(intervalMs = 10000) {
        this._pollingInterval = setInterval(async () => {
            try {
                await this.pollMintQuotes();
            }
            catch (error) {
                console.error("Error in MintQuote polling:", error);
            }
        }, intervalMs);
        console.log(`Started MintQuote polling (interval: ${intervalMs}ms)`);
    }
    async pollMintQuotes() {
        const pendingPayments = this._db
            .prepare("SELECT * FROM payments WHERE status = 'pending' AND mint_quote_id IS NOT NULL")
            .all();
        const currentTime = Math.floor(Date.now() / 1000);
        const pollCycleCounter = Math.floor(currentTime / 10);
        console.log(`Polling ${pendingPayments.length} pending payments (cycle: ${pollCycleCounter})`);
        for (const payment of pendingPayments) {
            const createdAt = Math.floor(new Date(payment.created_at).getTime() / 1000);
            const ageInSeconds = currentTime - createdAt;
            if (ageInSeconds > 100) {
                continue;
            }
            const ageIntervals = Math.floor(ageInSeconds / 10);
            if (ageIntervals > 0) {
                const pollFrequency = ageIntervals + 1;
                if (pollCycleCounter % pollFrequency !== 0) {
                    console.log(`Skipping payment ${payment.id} (age: ${ageInSeconds}s, frequency: every ${pollFrequency} polls)`);
                    continue;
                }
            }
            console.log(`Checking payment ${payment.id} (age: ${ageInSeconds}s)`);
            try {
                const { paid } = await this._mintClient.checkMintQuote(payment.mint_quote_id);
                if (!paid) {
                    continue;
                }
                console.log(`Invoice paid for payment ${payment.id}, minting tokens...`);
                const proofs = await this._mintClient.mintTokens(payment.mint_quote_id);
                const token = {
                    token: [
                        {
                            mint: payment.mint_url,
                            proofs,
                        },
                    ],
                };
                const updateStmt = this._db.prepare(`
          UPDATE payments
          SET status = 'minted', token_json = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `);
                updateStmt.run(JSON.stringify(token), payment.id);
                console.log(`Tokens minted for payment ${payment.id}`);
                const claim = this._db
                    .prepare("SELECT * FROM claims WHERE alias = ?")
                    .get(payment.alias);
                if (claim) {
                    const result = await this._tokenDelivery.deliverTokens(payment.id, token, claim.pubkey, payment.amount, "sat");
                    if (!result.success) {
                        console.error(`Failed to deliver tokens for payment ${payment.id}: ${result.error}`);
                    }
                }
            }
            catch (error) {
                console.error(`Failed to process payment ${payment.id} in polling:`, error);
                const updateStmt = this._db.prepare(`
          UPDATE payments
          SET status = 'failed', failure_reason = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `);
                updateStmt.run(error instanceof Error ? error.message : "Unknown error", payment.id);
            }
        }
    }
    get handle() {
        return async ({ event, resolve }) => {
            const { pathname } = event.url;
            const lnurlpMatch = pathname.match(/^\/\.well-known\/lnurlp\/([^/]+)$/);
            if (lnurlpMatch) {
                const alias = lnurlpMatch[1];
                const result = await this.handleLnurlPayRequest(alias);
                return new Response(JSON.stringify(result), {
                    headers: { "Content-Type": "application/json" },
                });
            }
            const callbackMatch = pathname.match(/^\/\.well-known\/lnurlp\/([^/]+)\/callback$/);
            if (callbackMatch) {
                const alias = callbackMatch[1];
                const amount = Number(event.url.searchParams.get("amount"));
                const comment = event.url.searchParams.get("comment") || undefined;
                const result = await this.handleLnurlCallback(alias, amount, comment);
                return new Response(JSON.stringify(result), {
                    headers: { "Content-Type": "application/json" },
                });
            }
            if (pathname === "/api/claims" && event.request.method === "POST") {
                try {
                    const claimEvent = await event.request.json();
                    const result = await this.handleClaimEvent(claimEvent);
                    return new Response(JSON.stringify(result), {
                        headers: { "Content-Type": "application/json" },
                    });
                }
                catch (error) {
                    return new Response(JSON.stringify({
                        status: "error",
                        reason: "Invalid request body",
                    }), {
                        status: 400,
                        headers: { "Content-Type": "application/json" },
                    });
                }
            }
            return resolve(event);
        };
    }
    async handleLnurlPayRequest(alias) {
        const claim = this._db
            .prepare("SELECT * FROM claims WHERE alias = ?")
            .get(alias);
        if (!claim) {
            return {
                status: "error",
                reason: `Alias ${alias}@${this._options.domain} not found`,
            };
        }
        return {
            callback: `https://${this._options.domain}/.well-known/lnurlp/${alias}/callback`,
            maxSendable: 1000000000,
            minSendable: 1000,
            metadata: `[["text/plain", "Pay to ${alias}@${this._options.domain}"], ["text/identifier", "${alias}@${this._options.domain}"]]`,
            tag: "payRequest",
            commentAllowed: 100,
        };
    }
    async handleLnurlCallback(alias, amount, comment) {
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
        const claim = this._db
            .prepare("SELECT * FROM claims WHERE alias = ?")
            .get(alias);
        if (!claim) {
            return {
                status: "error",
                reason: `Alias ${alias}@${this._options.domain} not found`,
            };
        }
        try {
            const { quoteId, invoice, expiry } = await this._mintClient.requestMintQuote(Math.floor(amount / 1000), "sat");
            const paymentId = quoteId;
            const stmt = this._db.prepare(`
        INSERT INTO payments (id, alias, invoice, amount, mint_url, mint_quote_id, status)
        VALUES (?, ?, ?, ?, ?, ?, 'pending')
      `);
            stmt.run(paymentId, alias, invoice, amount, this._options.mintUrl, quoteId);
            console.log(`Generated invoice for ${alias}: ${paymentId}, amount: ${amount} msats`);
            return {
                pr: invoice,
                successAction: {
                    tag: "message",
                    message: `Payment to ${alias}@${this._options.domain} will be sent as Cashu tokens via Nostr`,
                },
                routes: [],
            };
        }
        catch (error) {
            console.error("Failed to generate invoice:", error);
            return {
                status: "error",
                reason: "Failed to generate invoice",
            };
        }
    }
    async handleClaimEvent(event) {
        try {
            if (!validateEvent(event)) {
                return {
                    status: "error",
                    reason: "Invalid event structure",
                };
            }
            if (!verifyEvent(event)) {
                return {
                    status: "error",
                    reason: "Invalid event signature",
                };
            }
            if (event.kind !== 9322) {
                return {
                    status: "error",
                    reason: `Invalid event kind: expected 9322, got ${event.kind}`,
                };
            }
            let claimData;
            try {
                claimData = JSON.parse(event.content);
            }
            catch {
                return {
                    status: "error",
                    reason: "Invalid JSON content",
                };
            }
            if (!claimData.alias || typeof claimData.alias !== "string") {
                return {
                    status: "error",
                    reason: "Missing or invalid alias in event content",
                };
            }
            if (!/^[a-zA-Z0-9_]{1,30}$/.test(claimData.alias)) {
                return {
                    status: "error",
                    reason: "Alias must be 1-30 characters, alphanumeric and underscores only",
                };
            }
            const relayTag = event.tags.find((tag) => tag[0] === "relay");
            const relayUrl = relayTag?.[1];
            const mintTag = event.tags.find((tag) => tag[0] === "mint");
            const mintUrlTag = mintTag?.[1];
            const mintUrl = mintUrlTag || this._options.mintUrl;
            if (!mintUrl) {
                return {
                    status: "error",
                    reason: "No mint URL specified",
                };
            }
            const alias = claimData.alias;
            const existingClaim = this._db
                .prepare("SELECT * FROM claims WHERE alias = ?")
                .get(alias);
            if (existingClaim && existingClaim.pubkey !== event.pubkey) {
                return {
                    status: "error",
                    reason: `Alias ${alias} is already claimed by another user`,
                };
            }
            if (existingClaim && existingClaim.pubkey === event.pubkey) {
                const stmt = this._db.prepare(`
            UPDATE claims
            SET mint_url = ?, relay_url = ?, created_at = ?
            WHERE alias = ?
          `);
                stmt.run(mintUrl, relayUrl || null, event.created_at, alias);
                console.log(`Updated claim for ${alias}@${this._options.domain}`);
                return {
                    status: "success",
                    message: `Alias ${alias}@${this._options.domain} updated successfully`,
                };
            }
            const insertStmt = this._db.prepare(`
          INSERT INTO claims (alias, pubkey, mint_url, relay_url, created_at)
          VALUES (?, ?, ?, ?, ?)
        `);
            insertStmt.run(alias, event.pubkey, mintUrl, relayUrl || null, event.created_at);
            console.log(`Successfully claimed ${alias}@${this._options.domain}`);
            return {
                status: "success",
                message: `Alias ${alias}@${this._options.domain} claimed successfully`,
            };
        }
        catch (error) {
            console.error("Error processing claim event:", error);
            return {
                status: "error",
                reason: error instanceof Error
                    ? error.message
                    : "Unknown error processing claim",
            };
        }
    }
    get db() {
        return this._db;
    }
    get tokenDelivery() {
        return this._tokenDelivery;
    }
    get mintClient() {
        return this._mintClient;
    }
    async deleteAlias(pubkey, alias) {
        try {
            const existingClaim = this._db
                .prepare("SELECT * FROM claims WHERE alias = ? AND pubkey = ?")
                .get(alias, pubkey);
            if (!existingClaim) {
                return {
                    status: "error",
                    reason: `Alias ${alias} does not exist or does not belong to this user`,
                };
            }
            const stmt = this._db.prepare("DELETE FROM claims WHERE alias = ? AND pubkey = ?");
            stmt.run(alias, pubkey);
            console.log(`Successfully deleted alias ${alias}@${this._options.domain}`);
            return {
                status: "success",
                message: `Alias ${alias}@${this._options.domain} deleted successfully`,
            };
        }
        catch (error) {
            console.error("Error deleting alias:", error);
            return {
                status: "error",
                reason: error instanceof Error
                    ? error.message
                    : "Unknown error deleting alias",
            };
        }
    }
    get options() {
        return this._options;
    }
    clone(options) {
        return new LnutsHandler({ ...this._options, ...options });
    }
}
export * from "./db/schema.js";
export * from "./nostr/delivery.js";
export * from "./cashu/client.js";
