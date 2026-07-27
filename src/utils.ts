import { type NostrEvent, type UnsignedEvent } from "nostr-tools";

/**
 * Type definition for an alias/claim record
 */
export interface Alias {
  alias: string;
  pubkey: string;
  mint_url: string;
  relay_url?: string | null;
  p2pk_pubkey?: string | null;
  created_at: number;
  claimed_at?: string;
  lightningAddress?: string;
  lnurlpUrl?: string;
  lnurl?: string;
}

export interface ClaimResult {
  status: "success" | "error";
  message?: string;
  reason?: string;
}

export interface ClaimRequest {
  alias: string;
  mintUrl: string;
  p2pkPubkey?: string;
}

export function constructClaimRequest(
  alias: string,
  mintUrl: string,
  p2pkPubkey?: string,
): ClaimRequest {
  if (!/^[a-zA-Z0-9_]{1,30}$/.test(alias)) {
    throw new Error(
      "Alias must be 1-30 characters, alphanumeric and underscores only",
    );
  }

  return {
    alias,
    mintUrl,
    ...(p2pkPubkey ? { p2pkPubkey } : {}),
  };
}

/**
 * Constructs the NIP-98 event that authorizes a claim request.
 * The returned event must be signed before calling postClaimRequest.
 */
export async function constructClaimAuthorizationEvent(
  request: ClaimRequest,
  pubkey: string,
  url: string,
): Promise<UnsignedEvent> {
  const payload = JSON.stringify(request);
  const payloadHash = await sha256Hex(payload);

  return {
    kind: 27235,
    pubkey,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ["u", url],
      ["method", "POST"],
      ["payload", payloadHash],
    ],
    content: "",
  };
}

/**
 * Posts a claim request using a signed NIP-98 authorization event.
 */
export async function postClaimRequest(
  request: ClaimRequest,
  authorizationEvent: NostrEvent,
  url: string,
): Promise<ClaimResult> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Nostr ${encodeBase64(JSON.stringify(authorizationEvent))}`,
      },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `HTTP error! status: ${response.status}, message: ${errorText}`,
      );
    }

    return (await response.json()) as ClaimResult;
  } catch (error) {
    console.error("Failed to post claim request:", error);
    throw new Error(
      `Failed to post claim request: ${(error as Error).message}`,
    );
  }
}

/**
 * Queries existing claims for a given public key
 *
 * @param pubkey - The public key to query claims for
 * @param domain - Optional domain or absolute base URL. Omit for the current origin.
 * @returns Promise resolving to the query result with aliases array
 */
export async function queryExistingClaim(
  pubkey: string,
  domain?: string,
): Promise<{
  status: "success" | "error";
  data?: Alias[];
  reason?: string;
}> {
  try {
    const response = await fetch(
      apiUrl(`/api/aliases?pubkey=${encodeURIComponent(pubkey)}`, domain),
      {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
        },
      },
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `HTTP error! status: ${response.status}, message: ${errorText}`,
      );
    }

    return (await response.json()) as {
      status: "success" | "error";
      data?: Alias[];
      reason?: string;
    };
  } catch (error) {
    console.error("Failed to query existing claims:", error);
    throw new Error(`Failed to query claims: ${(error as Error).message}`);
  }
}

function apiUrl(path: string, domain?: string): string {
  if (!domain) return path;

  const baseUrl = /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
  return `${baseUrl.replace(/\/+$/, "")}${path}`;
}

async function sha256Hex(value: string): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary);
}
