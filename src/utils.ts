// import { env } from "$env/dynamic/private";
import { type NostrEvent, type UnsignedEvent } from "nostr-tools";
// import { LnutsHandler } from "./handler.js";

/**
 * Type definition for an alias/claim record
 */
export interface Alias {
  alias: string;
  pubkey: string;
  mint_url: string;
  relays: string[];
  p2pk_pubkey?: string;
  created_at: number;
  updated_at: number;
}

/**
 * Constructs an unsigned Nostr kind 10020 claim event for a handle
 *
 * @param alias - The alias to claim (e.g., 'alice')
 * @param pubkey - The public key of the user claiming the alias
 * @param mintUrl - The Cashu mint URL to associate with the claim
 * @param relays - Optional list of relay URLs
 * @param p2pkPubkey - Optional P2PK pubkey to lock proofs to
 * @returns The claim event structure ready for signing
 */
export function constructClaimEvent(
  alias: string,
  pubkey: string,
  mintUrl?: string,
  relays?: string[],
  p2pkPubkey?: string,
): UnsignedEvent {
  // Validate the alias is a proper npub
  if (!/^[a-zA-Z0-9_]{1,30}$/.test(alias)) {
    throw new Error(
      "Alias must be 1-30 characters, alphanumeric and underscores only",
    );
  }

  // Get the handler instance to access configuration
  // const handler = new LnutsHandler();

  // Determine domain and mint URL from configuration or parameters
  const finalMintUrl = mintUrl;
  const finalRelays = relays;

  // Create a Nostr kind 10020 event structure (extended claim with P2PK support)
  const claimEvent = {
    kind: 10020,
    pubkey,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ["mint", finalMintUrl],
      ...(finalRelays ? finalRelays.map((r) => ["r", r]) : []),
      ...(p2pkPubkey ? [["pubkey", p2pkPubkey]] : []), // Add p tag for P2PK pubkey if specified
    ],
    content: JSON.stringify({
      alias: alias,
    }),
  };

  return claimEvent;
}

/**
 * Posts a claim event to the /api/claims endpoint
 *
 * @param event - The signed Nostr kind 10020 claim event
 * @param domain - The domain to claim the handle on (defaults to LNUTS_DOMAIN env var)
 * @returns Promise resolving to the claim result
 */
export async function postClaimEvent(
  event: NostrEvent,
  domain?: string,
): Promise<{ status: string; message?: string; reason?: string }> {
  // Determine domain from configuration or parameters
  const finalDomain = domain;

  console.log(finalDomain);

  try {
    const response = await fetch(`https://${finalDomain}/api/claims`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(event),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `HTTP error! status: ${response.status}, message: ${errorText}`,
      );
    }

    return (await response.json()) as {
      status: string;
      message?: string;
      reason?: string;
    };
  } catch (error) {
    console.error("Failed to post claim event:", error);
    throw new Error(`Failed to post claim event: ${(error as Error).message}`);
  }
}

/**
 * Queries existing claims for a given public key
 *
 * @param pubkey - The public key to query claims for
 * @param domain - The domain to query (defaults to LNUTS_DOMAIN env var)
 * @returns Promise resolving to the query result with aliases array
 */
export async function queryExistingClaim(
  pubkey: string,
  domain?: string,
): Promise<{
  status: string;
  data?: Alias[];
  reason?: string;
}> {
  // Determine domain from configuration or parameters
  const finalDomain = domain;

  try {
    const response = await fetch(
      `https://${finalDomain}/api/aliases?pubkey=${encodeURIComponent(pubkey)}`,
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

    return (await response.json()) as any;
  } catch (error) {
    console.error("Failed to query existing claims:", error);
    throw new Error(`Failed to query claims: ${(error as Error).message}`);
  }
}
