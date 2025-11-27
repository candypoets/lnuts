import { finalizeEvent, type Event, type UnsignedEvent } from "nostr-tools";
import type { NostrConfig, TokenPayload } from "../types/index.js";

/**
 * Create a kind 9321 Nutzap event
 */
export function createNutzapEvent(
  token: TokenPayload,
  recipientPubkey: string,
  amount: number,
  unit: string,
  config: NostrConfig,
): Event {
  const proofs = token.token[0].proofs;
  console.log("proofs sent", proofs);

  // Create event tags
  const tags: string[][] = [
    ["p", recipientPubkey], // Recipient
    ["u", token.token[0].mint], // Mint URL
    ["unit", unit], // Unit (sat, msat, etc)
    ["amount", amount.toString()], // Amount
  ];

  // Add each proof as a separate tag
  proofs.forEach((proof) => {
    tags.push(["proof", JSON.stringify(proof)]);
  });

  // Create the event
  const eventTemplate: UnsignedEvent = {
    kind: 9321,
    pubkey: config.adminPubkey,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: `Cashu tokens from ${config.domain}`,
  };

  return finalizeEvent(eventTemplate, config.adminSecretKey);
}

/**
 * Create a kind 9735 Zap Receipt event
 */
export function createZapReceipt(
  recipientPubkey: string,
  nutzapEventId: string,
  amount: number,
  paymentId: string,
  config: NostrConfig,
): Event {
  // Convert msats to sats for display
  const amountInSats = Math.floor(amount / 1000);

  // Create event tags for zap receipt
  const tags: string[][] = [
    ["p", recipientPubkey], // Recipient
    ["e", nutzapEventId], // Reference to the nutzap event
    ["amount", amount.toString()], // Amount in millisatoshis
    ["x", paymentId], // Internal payment reference
  ];

  // Create the zap receipt event
  const eventTemplate: UnsignedEvent = {
    kind: 9735,
    pubkey: config.adminPubkey,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: `Zap confirmation: ${amountInSats} sats via Cashu from ${config.domain}`,
  };

  return finalizeEvent(eventTemplate, config.adminSecretKey);
}
