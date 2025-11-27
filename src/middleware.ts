import type { Handle, RequestEvent } from "@sveltejs/kit";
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
 * Creates an Express middleware for lnuts
 * Automatically adapts the SvelteKit-style handler to Express
 *
 * @example
 * ```js
 * import express from 'express';
 * import { createExpressMiddleware } from 'lnuts/server';
 *
 * const app = express();
 * app.use(createExpressMiddleware());
 * ```
 */
export function createExpressMiddleware(options?: LnutsOptions) {
  const handler = new LnutsHandler(options);

  return async (req: any, res: any, next: any) => {
    // Create a SvelteKit-compatible event object from Express request
    const url = new URL(req.url, `http://${req.headers.host}`);

    // Build headers object
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === "string") {
        headers.set(key, value);
      } else if (Array.isArray(value)) {
        value.forEach((v) => headers.append(key, v));
      }
    }

    // Build the request object
    let body: string | undefined;
    if (req.method !== "GET" && req.method !== "HEAD") {
      if (req.body) {
        if (typeof req.body === "object") {
          body = JSON.stringify(req.body);
          headers.set("content-type", "application/json");
        } else {
          body = req.body;
        }
      }
    }

    const request = new Request(url.toString(), {
      method: req.method,
      headers,
      body,
    });

    // Create the SvelteKit event object
    const event = {
      url,
      request,
      locals: {},
      params: req.params || {},
      route: { id: req.path },
      platform: undefined,
      cookies: null as any, // Not needed for lnuts routes
      fetch: globalThis.fetch,
      getClientAddress: () => req.ip || req.connection?.remoteAddress || "",
      isDataRequest: false,
      isSubRequest: false,
      setHeaders: () => {},
    };

    // Call the lnuts handler
    const response = await handler.handle({
      event: event as unknown as RequestEvent,
      resolve: async () => {
        // Return 404 if lnuts doesn't handle this route
        return new Response(null, { status: 404 });
      },
    });

    // Check if lnuts handled the request
    if (response.status === 404) {
      // Pass to next middleware if not handled
      return next();
    }

    // Send the response
    res.status(response.status);

    // Copy headers from Response to Express response
    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    // Send the body
    body = await response.text();
    res.send(body);
  };
}
