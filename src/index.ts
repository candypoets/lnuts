// Main handler export
export { LnutsHandler } from "./handler.js";
export type { LnutsOptions } from "./types/index.js";

// Type exports
export type {
  ClaimData,
  PaymentData,
  FailedDeliveryData,
  ApiResponse,
  NostrConfig,
  TokenDeliveryResult,
  TokenPayload,
  RetryScheduler,
} from "./types/index.js";

// Database exports
export { setupDatabase } from "./db/schema.js";
export type { Payment, Claim, FailedDelivery } from "./db/schema.js";

// Query function exports
export { createClaimQueries } from "./db/queries/claims.js";
export { createPaymentQueries } from "./db/queries/payments.js";

// Handler exports
export { createClaimHandlers } from "./handlers/claims.js";
export { createLnurlHandlers } from "./handlers/lnurl.js";
export { createRouter } from "./handlers/router.js";

// Service exports
export { createPaymentPoller } from "./services/payment-poller.js";
export { createRetryScheduler } from "./nostr/retry.js";

// Nostr exports
export { deliverTokens } from "./nostr/delivery.js";
export { createNutzapEvent, createZapReceipt } from "./nostr/events.js";
export { getRecipientWalletInfo } from "./nostr/wallet-info.js";
export {
  validateP2pkPubkey,
  validateAlias,
  validateAmount,
} from "./nostr/validation.js";

// Middleware exports
export {
  createLnutsMiddleware,
  withLnuts,
  createExpressMiddleware,
} from "./middleware.js";

// Environment configuration
export { env } from "./env.js";
