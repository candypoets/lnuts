import { SimplePool, getPublicKey, finalizeEvent, nip19 } from "nostr-tools";
import { setupDatabase } from "../db/schema";
import { env } from "../env.js";
import { randomBytes } from "crypto";
import { utils } from "nostr-tools";
const { bytesToHex, hexToBytes } = utils;
console.log("db", env.databasePath);
const db = setupDatabase(env.databasePath);
const pool = new SimplePool();
let ADMIN_SECRET_KEY;
if (!env.adminNsec) {
    throw new Error("LNUTS_ADMIN_NSEC environment variable is required");
}
else if (env.adminNsec.startsWith("nsec")) {
    const { type, data } = nip19.decode(env.adminNsec);
    ADMIN_SECRET_KEY = data;
}
else {
    ADMIN_SECRET_KEY = hexToBytes(env.adminNsec);
}
const ADMIN_PUBKEY = getPublicKey(ADMIN_SECRET_KEY);
const DEFAULT_RELAYS = env.defaultRelays || [
    "wss://relay.damus.io",
    "wss://relay.nostr.band",
    "wss://nos.lol",
];
export class NostrTokenDelivery {
    async deliverTokens(paymentId, token, recipientNpub, amount, unit = "sat") {
        try {
            const recipientRelays = await this.getRecipientRelays(recipientNpub);
            const relays = recipientRelays.length > 0 ? recipientRelays : DEFAULT_RELAYS;
            const event = this.createNutzapEvent(token, recipientNpub, amount, unit);
            const pubs = pool.publish(relays, event);
            await Promise.allSettled(pubs);
            console.log(`Published kind 9321 token event ${event.id} to ${relays.length} relays`);
            const updateStmt = db.prepare(`
        UPDATE payments
        SET status = 'delivered', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
            updateStmt.run(paymentId);
            return { success: true, eventId: event.id };
        }
        catch (error) {
            console.error(`Failed to deliver tokens for payment ${paymentId}:`, error);
            this.storeFailedDelivery(paymentId, token, recipientNpub, error);
            const updateStmt = db.prepare(`
        UPDATE payments
        SET status = 'failed', failure_reason = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
            updateStmt.run(error instanceof Error ? error.message : "Delivery failed", paymentId);
            return {
                success: false,
                error: error instanceof Error ? error.message : "Unknown error",
            };
        }
    }
    createNutzapEvent(token, recipientPubkey, amount, unit) {
        const proofs = token.token[0].proofs.map((proof) => ({
            amount: proof.amount,
            C: proof.C,
            id: proof.id,
            secret: proof.secret,
            dleq: proof.dleq,
        }));
        const tags = [
            ["p", recipientPubkey],
            ["u", token.token[0].mint],
            ["unit", unit],
            ["amount", amount.toString()],
        ];
        proofs.forEach((proof) => {
            tags.push(["proof", JSON.stringify(proof)]);
        });
        const eventTemplate = {
            kind: 9321,
            pubkey: ADMIN_PUBKEY,
            created_at: Math.floor(Date.now() / 1000),
            tags,
            content: `Cashu tokens from ${env.domain || "lnuts"}`,
        };
        return finalizeEvent(eventTemplate, ADMIN_SECRET_KEY);
    }
    async getRecipientRelays(pubkey) {
        try {
            const events = await pool.querySync(DEFAULT_RELAYS, {
                kinds: [10019],
                authors: [pubkey],
                limit: 1,
            });
            if (events.length === 0) {
                return [];
            }
            const event = events[0];
            if (!event) {
                return [];
            }
            const relayTags = event.tags.filter((tag) => tag[0] === "relay");
            return relayTags.map((tag) => tag[1]).filter(Boolean);
        }
        catch (error) {
            console.error(`Failed to get relays for ${pubkey}:`, error);
            return [];
        }
    }
    storeFailedDelivery(paymentId, token, recipientNpub, error) {
        const id = randomBytes(16).toString("hex");
        const stmt = db.prepare(`
      INSERT INTO failed_deliveries (id, payment_id, token_json, recipient_npub, failure_reason, next_retry_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
        const nextRetry = new Date(Date.now() + 5 * 60 * 1000).toISOString();
        stmt.run(id, paymentId, JSON.stringify(token), recipientNpub, error instanceof Error ? error.message : "Unknown error", nextRetry);
        console.log(`Stored failed delivery ${id} for retry at ${nextRetry}`);
    }
    async retryFailedDeliveries() {
        const now = new Date().toISOString();
        const failed = db
            .prepare(`
      SELECT * FROM failed_deliveries
      WHERE next_retry_at <= ? AND retry_count < 5
      ORDER BY next_retry_at ASC
    `)
            .all(now);
        for (const delivery of failed) {
            try {
                console.log(`Retrying failed delivery ${delivery.id} (attempt ${delivery.retry_count + 1})`);
                const payment = db
                    .prepare("SELECT * FROM payments WHERE id = ?")
                    .get(delivery.payment_id);
                if (!payment) {
                    console.error(`Payment ${delivery.payment_id} not found for failed delivery ${delivery.id}`);
                    continue;
                }
                const result = await this.deliverTokens(delivery.payment_id, JSON.parse(delivery.token_json), delivery.recipient_npub, payment.amount, "sat");
                if (result.success) {
                    db.prepare("DELETE FROM failed_deliveries WHERE id = ?").run(delivery.id);
                    console.log(`Successfully retried delivery ${delivery.id}`);
                }
                else {
                    const nextRetry = new Date(Date.now() + Math.pow(2, delivery.retry_count) * 5 * 60 * 1000);
                    db.prepare(`
            UPDATE failed_deliveries
            SET retry_count = retry_count + 1, next_retry_at = ?, failure_reason = ?
            WHERE id = ?
          `).run(nextRetry.toISOString(), result.error, delivery.id);
                    console.warn(`Retry ${delivery.id} failed: ${result.error}`);
                }
            }
            catch (error) {
                console.error(`Error retrying delivery ${delivery.id}:`, error);
                const nextRetry = new Date(Date.now() + Math.pow(2, delivery.retry_count) * 5 * 60 * 1000);
                db.prepare(`
          UPDATE failed_deliveries
          SET retry_count = retry_count + 1, next_retry_at = ?, failure_reason = ?
          WHERE id = ?
        `).run(nextRetry.toISOString(), "Unexpected error during retry", delivery.id);
            }
        }
    }
    startRetryScheduler(intervalMs = 5 * 60 * 1000) {
        setInterval(() => {
            this.retryFailedDeliveries().catch((error) => {
                console.error("Error in retry scheduler:", error);
            });
        }, intervalMs);
        console.log(`Started token delivery retry scheduler (interval: ${intervalMs}ms)`);
    }
}
export const tokenDelivery = new NostrTokenDelivery();
