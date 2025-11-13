import Database from "better-sqlite3";
export declare function setupDatabase(dbPath?: string): Database.Database;
export type Claim = {
    alias: string;
    pubkey: string;
    mint_url: string;
    created_at: number;
    claimed_at: string;
};
export type Payment = {
    id: string;
    alias: string;
    invoice: string;
    amount: number;
    status: "pending" | "paid" | "minted" | "delivered" | "failed";
    mint_url: string;
    payment_hash: string | null;
    mint_quote_id: string | null;
    token_json: string | null;
    failure_reason: string | null;
    created_at: string;
    updated_at: string;
};
export type FailedDelivery = {
    id: string;
    payment_id: string;
    token_json: string;
    recipient_npub: string;
    failure_reason: string | null;
    retry_count: number;
    next_retry_at: string | null;
    created_at: string;
};
