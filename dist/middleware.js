import { LnutsHandler } from "./handler.js";
export function createLnutsMiddleware(options) {
    const handler = new LnutsHandler(options);
    return handler.handle;
}
export function withLnuts(options) {
    const handler = new LnutsHandler(options);
    return handler.handle;
}
export function createConditionalLnutsMiddleware(shouldInitialize, options) {
    const handler = new LnutsHandler({ ...options, autoStart: false });
    return async ({ event, resolve }) => {
        if (shouldInitialize(event)) {
            event.locals.lnuts = {
                db: handler.db,
                tokenDelivery: handler.tokenDelivery,
                mintClient: handler.mintClient,
                options: handler.options,
            };
        }
        return resolve(event);
    };
}
export function isLnutsAvailable(event) {
    return !!event.locals.lnuts;
}
export function getLnuts(event) {
    if (!event.locals.lnuts) {
        throw new Error("lnuts is not initialized. Make sure you added the lnuts middleware to hooks.server.ts");
    }
    return event.locals.lnuts;
}
export function hasLnuts(event) {
    return isLnutsAvailable(event);
}
