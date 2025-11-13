// Main handler and middleware - primary API
import { LnutsHandler as Lnh } from "./handler.js";
import type { LnutsOptions as Lno } from "./handler.js";

// Middleware helpers for easy integration
export {
  createLnutsMiddleware,
  withLnuts,
  createConditionalLnutsMiddleware,
  isLnutsAvailable,
  getLnuts,
  hasLnuts,
} from "./middleware.js";

import { LnutsHandler } from "./handler.js";
import type { LnutsOptions } from "./handler.js";

// Re-export all services for advanced usage
export * from "./db/schema.js";
export * from "./nostr/delivery.js";
export * from "./cashu/client.js";

// Convenience factory function
export function lnuts(options?: Lno) {
  return new Lnh(options);
}

// Default export for simple imports
export default LnutsHandler;
