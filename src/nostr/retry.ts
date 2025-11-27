import type { Database } from "better-sqlite3";
import type { SimplePool } from "nostr-tools";
import type { Wallet } from "@cashu/cashu-ts";
import { deliverTokens } from "./delivery.js";
import { createPaymentQueries } from "../db/queries/payments.js";
import type { ClaimData, NostrConfig, RetryScheduler } from "../types/index.js";
import { createClaimQueries } from "../db/queries/claims.js";

export interface RetrySchedulerOptions {
  db: Database;
  wallet: Wallet;
  pool: SimplePool;
  config: NostrConfig;
  intervalMs?: number;
}

/**
 * Create a retry scheduler for failed token deliveries
 */
export function createRetryScheduler(
  options: RetrySchedulerOptions,
): RetryScheduler {
  let interval: NodeJS.Timeout | null = null;
  const { db, wallet, pool, config, intervalMs = 5 * 60 * 1000 } = options;
  const payments = createPaymentQueries(db);
  const claims = createClaimQueries(db);

  async function retryFailedDeliveries(): Promise<void> {
    const minted = payments.getMinted();

    for (const payment of minted) {
      try {
        console.log(`Retrying delivery ${payment.id}`);

        const claim = claims.getByAlias(payment.alias) as ClaimData;

        const result = await deliverTokens(payment, claim, {
          wallet,
          pool,
          db,
          config,
        });

        if (result.success) {
          console.log(
            `Successfully retried delivery ${payment.id} for claim ${claim.alias}`,
          );
        } else {
        }
      } catch (error) {}
    }
  }

  return {
    start() {
      if (!interval) {
        // Run immediately on start
        retryFailedDeliveries().catch(console.error);

        // Then schedule periodic retries
        interval = setInterval(() => {
          retryFailedDeliveries().catch(console.error);
        }, intervalMs);

        console.log(`Started retry scheduler (${intervalMs}ms interval)`);
      }
    },

    stop() {
      if (interval) {
        clearInterval(interval);
        interval = null;
        console.log("Stopped retry scheduler");
      }
    },

    async retryNow() {
      await retryFailedDeliveries();
    },
  };
}
