import type { Event } from "nostr-tools";
import type { Proof } from "@cashu/cashu-ts";
import type { Database } from "better-sqlite3";
import type { SimplePool } from "nostr-tools";
import type { Wallet } from "@cashu/cashu-ts";

export interface LnutsOptions {
  dbPath?: string;
  mintUrl?: string;
  nostrRelays?: string[];
  adminSecretKey?: string;
  domain?: string;
  autoStart?: boolean;
}

export interface ClaimData {
  alias: string;
  pubkey: string;
  mint_url: string;
  relay_url?: string;
  p2pk_pubkey?: string;
  created_at: number;
  claimed_at?: string;
}

export interface PaymentData {
  id: string;
  alias: string;
  invoice: string;
  amount: number;
  status: 'pending' | 'minted' | 'delivered' | 'failed';
  mint_url: string;
  payment_hash?: string;
  mint_quote_id?: string;
  token_json?: string;
  failure_reason?: string;
  created_at: string;
  updated_at: string;
}

export interface FailedDeliveryData {
  id: string;
  payment_id: string;
  token_json: string;
  recipient_npub: string;
  failure_reason?: string;
  retry_count: number;
  next_retry_at: string;
  created_at: string;
}

export interface ApiResponse<T = any> {
  status: 'success' | 'error';
  data?: T;
  message?: string;
  reason?: string;
}

export interface NostrConfig {
  adminSecretKey: Uint8Array;
  adminPubkey: string;
  defaultRelays: string[];
  domain: string;
}

export interface TokenPayload {
  token: {
    mint: string;
    proofs: Proof[];
  }[];
}

export interface TokenDeliveryResult {
  success: boolean;
  eventId?: string;
  error?: string;
}

export interface NostrDeliveryDeps {
  wallet: Wallet;
  pool: SimplePool;
  db: Database;
  config: NostrConfig;
  unit?: string;
  p2pkPubkey?: string;
}

export interface RetryScheduler {
  start(): void;
  stop(): void;
  retryNow(): Promise<void>;
}
