import type { Handle } from "@sveltejs/kit";
import { type LnutsOptions } from "./handler.js";
export declare function createLnutsMiddleware(options?: LnutsOptions): Handle;
export declare function withLnuts(options?: LnutsOptions): Handle;
export declare function createConditionalLnutsMiddleware(shouldInitialize: (event: Parameters<Handle>[0]["event"]) => boolean, options?: LnutsOptions): Handle;
export declare function isLnutsAvailable(event: Parameters<Handle>[0]["event"]): boolean;
export declare function getLnuts(event: Parameters<Handle>[0]["event"]): NonNullable<App.Locals["lnuts"]>;
export declare function hasLnuts(event: Parameters<Handle>[0]["event"]): event is Parameters<Handle>[0]["event"] & {
    locals: {
        lnuts: NonNullable<App.Locals["lnuts"]>;
    };
};
