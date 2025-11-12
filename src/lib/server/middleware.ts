import type { Handle } from "@sveltejs/kit";
import { LnutsHandler, type LnutsOptions } from "./handler.js";

/**
 * Creates a SvelteKit middleware handle function for lnuts
 * This is the simplest way to add lnuts to your hooks.server.ts
 *
 * @example
 * ```ts
 * // src/hooks.server.ts
 * import { createLnutsMiddleware } from 'lnuts/server';
 *
 * export const handle = createLnutsMiddleware({
 *   // options override environment variables
 * });
 * ```
 */
export function createLnutsMiddleware(options?: LnutsOptions): Handle {
  const handler = new LnutsHandler(options);
  return handler.handle;
}

/**
 * Higher-order function to compose lnuts with other middleware
 * Useful when you have multiple handle functions
 *
 * @example
 * ```ts
 * // src/hooks.server.ts
 * import { withLnuts } from 'lnuts/server';
 * import { sequence } from '@sveltejs/kit/hooks';
 *
 * const myOtherHandle: Handle = async ({ event, resolve }) => {
 *   // ... your logic
 *   return resolve(event);
 * };
 *
 * export const handle = sequence(
 *   withLnuts(),
 *   myOtherHandle
 * );
 * ```
 */
export function withLnuts(options?: LnutsOptions): Handle {
  const handler = new LnutsHandler(options);
  return handler.handle;
}

/**
 * Creates a middleware that only initializes lnuts for specific routes
 * Useful for performance if you don't need lnuts on all routes
 *
 * @example
 * // src/hooks.server.ts
 * import { createConditionalLnutsMiddleware } from 'lnuts/server';
 *
 * export const handle = createConditionalLnutsMiddleware(
 *   (event) => event.url.pathname.startsWith('/.well-known/lnurlp'),
 * );
 **/
export function createConditionalLnutsMiddleware(
  shouldInitialize: (event: Parameters<Handle>[0]["event"]) => boolean,
  options?: LnutsOptions,
): Handle {
  const handler = new LnutsHandler({ ...options, autoStart: false });

  return async ({ event, resolve }) => {
    // Only initialize if the condition matches
    if (shouldInitialize(event)) {
      event.locals.lnuts = {
        db: handler.db,
        nostrListener: handler.nostrListener,
        tokenDelivery: handler.tokenDelivery,
        mintClient: handler.mintClient,
        options: handler.options,
      };
    }

    return resolve(event);
  };
}

/**
 * Utility to check if lnuts is available in the current request
 */
export function isLnutsAvailable(
  event: Parameters<Handle>[0]["event"],
): boolean {
  return !!event.locals.lnuts;
}

/**
 * Gets the lnuts handler instance from the event
 * Throws an error if lnuts is not initialized
 */
export function getLnuts(
  event: Parameters<Handle>[0]["event"],
): NonNullable<App.Locals["lnuts"]> {
  if (!event.locals.lnuts) {
    throw new Error(
      "lnuts is not initialized. Make sure you added the lnuts middleware to hooks.server.ts",
    );
  }
  return event.locals.lnuts;
}

/**
 * Type guard to check if lnuts is available
 */
export function hasLnuts(
  event: Parameters<Handle>[0]["event"],
): event is Parameters<Handle>[0]["event"] & {
  locals: { lnuts: NonNullable<App.Locals["lnuts"]> };
} {
  return isLnutsAvailable(event);
}
