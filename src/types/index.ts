import type { Event } from "nostr-tools";

export interface LnutsOptions {
  dbPath?: string;
  nostrRelays?: string[];
  zapSecretKey?: string;
  domain?: string;
  baseUrl?: string;
  debugUi?: boolean;
  autoStart?: boolean;
}

export interface ResolvedLnutsOptions {
  dbPath: string;
  nostrRelays: string[];
  domain: string;
  baseUrl: string;
  debugUi: boolean;
  autoStart: boolean;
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
  status: "pending" | "minted" | "expired" | "failed";
  mint_url: string;
  recipient_pubkey: string;
  locking_pubkey?: string;
  payment_hash?: string;
  mint_quote_id?: string;
  mint_quote_expiry?: number;
  zap_request_json?: string;
  zap_relays_json?: string;
  zap_signer_pubkey?: string;
  zap_receipt_json?: string;
  zap_receipt_published_at?: string;
  mint_preview_json?: string;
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
  status: "success" | "error";
  data?: T;
  message?: string;
  reason?: string;
}
