import { type NostrEvent, type UnsignedEvent } from "nostr-tools";
export declare function constructClaimEvent(alias: string, pubkey: string, mintUrl?: string, relays?: string[]): UnsignedEvent;
export declare function postClaimEvent(event: NostrEvent, domain?: string): Promise<{
    status: string;
    message?: string;
    reason?: string;
}>;
