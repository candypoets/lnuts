import type { SimplePool } from "nostr-tools";

/**
 * Get recipient's preferred relays and wallet pubkey from their kind 10019 event
 */
export async function getRecipientWalletInfo(
  pubkey: string,
  pool: SimplePool,
  fallbackRelays: string[],
): Promise<{ relays: string[]; walletPubkey?: string }> {
  try {
    const events = await pool.querySync(fallbackRelays, {
      kinds: [10019],
      authors: [pubkey],
      limit: 1,
    });

    if (events.length === 0) {
      return { relays: [] };
    }

    const event = events[0];
    if (!event) {
      return { relays: [] };
    }

    const relayTags = event.tags.filter((tag) => tag[0] === "relay");
    const relays = relayTags.map((tag) => tag[1]).filter(Boolean) as string[];

    const pTag = event.tags.find((tag) => tag[0] === "p");
    const walletPubkey = pTag ? pTag[1] : undefined;

    return { relays, walletPubkey };
  } catch (error) {
    console.error(`Failed to get wallet info for ${pubkey}:`, error);
    return { relays: [] };
  }
}
