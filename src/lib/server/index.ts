// Main handler and middleware - primary API
import { LnutsHandler as Lnh } from "./handler";
import type { LnutsOptions as Lno } from "./handler";

// Middleware helpers for easy integration
export {
  createLnutsMiddleware,
  withLnuts,
  createConditionalLnutsMiddleware,
  isLnutsAvailable,
  getLnuts,
  hasLnuts,
} from "./middleware.js";

import { LnutsHandler } from "./handler";
import type { LnutsOptions } from "./handler";

// Re-export all services for advanced usage
export * from "./db/schema.js";
export * from "./nostr/delivery.js";
export * from "./cashu/client.js";
export * from "./lnurl/handler.js";

// Convenience factory function
export function lnuts(options?: Lno) {
  return new Lnh(options);
}

// Default export for simple imports
export default LnutsHandler;
