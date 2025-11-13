import Database from "better-sqlite3";
import { NostrTokenDelivery } from "./nostr/delivery.js";
import { CashuMintClient } from "./cashu/client.js";
import type { Event } from "nostr-tools";
export interface LnutsOptions {
    dbPath?: string;
    mintUrl?: string;
    nostrRelays?: string[];
    adminSecretKey?: string;
    domain?: string;
    autoStart?: boolean;
}
export declare class LnutsHandler {
    private _db;
    private _tokenDelivery;
    private _mintClient;
    private _options;
    private _pollingInterval;
    constructor(options?: LnutsOptions);
    start(): Promise<void>;
    startMintQuotePolling(intervalMs?: number): void;
    pollMintQuotes(): Promise<void>;
    get handle(): (params: {
        event: {
            url: URL;
            request: Request;
        };
        resolve: (event: {
            request: Request;
        }) => Response | Promise<Response>;
    }) => Promise<Response>;
    handleLnurlPayRequest(alias: string): Promise<{
        status: string;
        reason: string;
        callback?: undefined;
        maxSendable?: undefined;
        minSendable?: undefined;
        metadata?: undefined;
        tag?: undefined;
        commentAllowed?: undefined;
    } | {
        callback: string;
        maxSendable: number;
        minSendable: number;
        metadata: string;
        tag: string;
        commentAllowed: number;
        status?: undefined;
        reason?: undefined;
    }>;
    handleLnurlCallback(alias: string, amount: number, comment?: string): Promise<{
        status: string;
        reason: string;
        pr?: undefined;
        successAction?: undefined;
        routes?: undefined;
    } | {
        pr: string;
        successAction: {
            tag: string;
            message: string;
        };
        routes: any[];
        status?: undefined;
        reason?: undefined;
    }>;
    handleClaimEvent(event: Event): Promise<{
        status: string;
        message?: string;
        reason?: string;
    }>;
    get db(): Database.Database;
    get tokenDelivery(): NostrTokenDelivery;
    get mintClient(): CashuMintClient;
    deleteAlias(pubkey: string, alias: string): Promise<{
        status: string;
        message?: string;
        reason?: string;
    }>;
    get options(): Readonly<Required<LnutsOptions>>;
    clone(options?: Partial<LnutsOptions>): LnutsHandler;
}
declare global {
    namespace App {
        interface Locals {
            lnuts?: {
                db: Database.Database;
                tokenDelivery: NostrTokenDelivery;
                mintClient: CashuMintClient;
                options: Required<LnutsOptions>;
            };
        }
    }
}
export * from "./db/schema.js";
export * from "./nostr/delivery.js";
export * from "./cashu/client.js";
