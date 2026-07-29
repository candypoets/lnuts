// Main handler export
export { LnutsHandler } from "./handler.js";
export type { LnutsOptions, ResolvedLnutsOptions } from "./types/index.js";

// Type exports
export type {
  ClaimData,
  PaymentData,
  FailedDeliveryData,
  ApiResponse,
} from "./types/index.js";

// Database exports
export { setupDatabase } from "./db/schema.js";
export type { Payment, Claim, FailedDelivery } from "./db/schema.js";

// Query function exports
export { createClaimQueries } from "./db/queries/claims.js";
export { createPaymentQueries } from "./db/queries/payments.js";

// Handler exports
export { createClaimHandlers } from "./handlers/claims.js";
export type { ClaimRequestData } from "./handlers/claims.js";
export { createLnurlHandlers } from "./handlers/lnurl.js";
export { createRouter } from "./handlers/router.js";

// Service exports
export { createPaymentPoller } from "./services/payment-poller.js";

// Nostr exports
export { getRecipientWalletInfo } from "./nostr/wallet-info.js";
export { authenticateNip98Request, Nip98AuthError } from "./nostr/nip98.js";
export {
  validateP2pkPubkey,
  validateAlias,
  validateAmount,
} from "./nostr/validation.js";
export {
  createZapReceipt,
  createZapSigner,
  validateZapInvoice,
  validateZapRequest,
  ZapRequestError,
} from "./nostr/zaps.js";
export type {
  ValidatedZapInvoice,
  ValidatedZapRequest,
  ZapSigner,
} from "./nostr/zaps.js";

// Middleware exports
export {
  createLnutsMiddleware,
  withLnuts,
  createExpressMiddleware,
} from "./middleware.js";

// Environment configuration
export { env } from "./env.js";
