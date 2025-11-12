import { CashuMintClient } from "../cashu/client";
import { setupDatabase } from "../db/schema";
import { env } from "$env/dynamic/private";
import { validateEvent, verifyEvent, nip19 } from "nostr-tools";
import type { Event } from "nostr-tools";
import type { NPub } from "nostr-tools/nip19";

const db = setupDatabase(env.LNUTS_DB_PATH || "./data/lnuts.db");
const mintUrl = env.LNUTS_MINT_URL;
const domain = env.LNUTS_DOMAIN || "localhost";

if (!mintUrl) {
  throw new Error("LNUTS_MINT_URL environment variable is required");
}

const mintClient = new CashuMintClient(mintUrl);

/**
 * Handle initial LNURL-pay request
 * Returns metadata and callback URL
 */
export async function handleLnurlPayRequest(alias: string) {
  // Look up the alias in claims
  const claim = db
    .prepare("SELECT * FROM claims WHERE alias = ?")
    .get(alias) as any;

  if (!claim) {
    return {
      status: "error",
      reason: `Alias ${alias}@${domain} not found`,
    };
  }

  // Return LNURL-pay compatible response
  return {
    callback: `https://${domain}/.well-known/lnurlp/${alias}/callback`,
    maxSendable: 1000000000, // 10 million sats max
    minSendable: 1000, // 1 sat min
    metadata: `[["text/plain", "Pay to ${alias}@${domain}"], ["text/identifier", "${alias}@${domain}"]]`,
    tag: "payRequest",
    commentAllowed: 100,
  };
}

/**
 * Handle LNURL-pay callback - generate invoice
 */
export async function handleLnurlCallback(
  alias: string,
  amount: number,
  comment?: string,
) {
  // Validate amount
  if (amount < 1000) {
    return {
      status: "error",
      reason: "Amount too small, minimum 1 sat",
    };
  }

  if (amount > 1000000000) {
    return {
      status: "error",
      reason: "Amount too large, maximum 10 million sats",
    };
  }

  // Look up claim
  const claim = db
    .prepare("SELECT * FROM claims WHERE alias = ?")
    .get(alias) as any;

  if (!claim) {
    return {
      status: "error",
      reason: `Alias ${alias}@${domain} not found`,
    };
  }

  try {
    // Request mint quote from Cashu mint
    const { quoteId, invoice, expiry } = await mintClient.requestMintQuote(
      Math.floor(amount / 1000), // Convert msats to sats
      "sat",
    );

    const paymentId = quoteId;
    // Store payment session
    const stmt = db.prepare(`
      INSERT INTO payments (id, alias, invoice, amount, mint_url, mint_quote_id, status)
      VALUES (?, ?, ?, ?, ?, ?, 'pending')
    `);

    stmt.run(paymentId, alias, invoice, amount, mintUrl, quoteId);

    console.log(
      `Generated invoice for ${alias}: ${paymentId}, amount: ${amount} msats`,
    );

    // Return LNURL-pay compatible response with invoice
    return {
      pr: invoice,
      successAction: {
        tag: "message",
        message: `Payment to ${alias}@${domain} will be sent as Cashu tokens via Nostr`,
      },
      routes: [],
    };
  } catch (error) {
    console.error("Failed to generate invoice:", error);

    return {
      status: "error",
      reason: "Failed to generate invoice",
    };
  }
}

/**
 * Check payment status and mint tokens when paid
 */
export async function checkAndMintTokens(paymentId: string) {
  const payment = db
    .prepare("SELECT * FROM payments WHERE id = ?")
    .get(paymentId) as any;

  if (!payment) {
    throw new Error(`Payment ${paymentId} not found`);
  }

  if (payment.status !== "pending") {
    return payment;
  }

  try {
    // Check if invoice is paid
    const { paid } = await mintClient.checkMintQuote(payment.mint_quote_id);

    if (!paid) {
      return payment;
    }

    console.log(`Invoice paid for payment ${paymentId}, minting tokens...`);

    const proofs = await mintClient.mintTokens(payment.mint_quote_id);

    // Create Cashu token
    const token = {
      token: [
        {
          mint: payment.mint_url,
          proofs,
        },
      ],
    };

    // Update payment status
    const updateStmt = db.prepare(`
      UPDATE payments
      SET status = 'minted', token_json = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);

    updateStmt.run(JSON.stringify(token), paymentId);

    console.log(`Tokens minted for payment ${paymentId}`);

    return {
      ...payment,
      status: "minted",
      token_json: JSON.stringify(token),
    };
  } catch (error) {
    console.error(`Failed to mint tokens for payment ${paymentId}:`, error);

    const updateStmt = db.prepare(`
      UPDATE payments
      SET status = 'failed', failure_reason = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);

    updateStmt.run(
      error instanceof Error ? error.message : "Unknown error",
      paymentId,
    );

    throw error;
  }
}

/**
 * Handle Nostr claim event (kind 9322)
 * Verifies and stores alias to pubkey mapping
 */
export async function handleClaimEvent(
  event: Event,
): Promise<{ status: string; message?: string; reason?: string }> {
  try {
    // Validate event structure
    if (!validateEvent(event)) {
      return {
        status: "error",
        reason: "Invalid event structure",
      };
    }

    // Verify event signature
    if (!verifyEvent(event)) {
      return {
        status: "error",
        reason: "Invalid event signature",
      };
    }

    // Check event kind
    if (event.kind !== 9322) {
      return {
        status: "error",
        reason: `Invalid event kind: expected 9322, got ${event.kind}`,
      };
    }

    // Parse content as JSON
    let claimData: any;
    try {
      claimData = JSON.parse(event.content);
    } catch {
      return {
        status: "error",
        reason: "Invalid JSON content",
      };
    }

    // Validate claim data structure
    if (!claimData.alias || typeof claimData.alias !== "string") {
      return {
        status: "error",
        reason: "Missing or invalid alias in event content",
      };
    }

    // Validate alias format (should be npub...)
    if (!claimData.alias.startsWith("npub")) {
      return {
        status: "error",
        reason: "Alias must be a valid npub",
      };
    }

    // Decode and verify npub matches event pubkey
    let decodedNpub: string;
    try {
      const decoded = nip19.decode(claimData.alias as NPub);
      if (decoded.type !== "npub") {
        return {
          status: "error",
          reason: "Alias is not a valid npub",
        };
      }
      decodedNpub = decoded.data;
    } catch (error) {
      return {
        status: "error",
        reason: "Failed to decode npub alias",
      };
    }

    // The pubkey in the alias should match the event author
    if (decodedNpub !== event.pubkey) {
      return {
        status: "error",
        reason: "Alias pubkey does not match event author",
      };
    }

    // Get relay from tags or use default
    const relayTag = event.tags.find((tag) => tag[0] === "relay");
    const relayUrl = relayTag?.[1];

    // use default Mint Url
    const mintUrl = env.LNUTS_MINT_URL;

    if (!mintUrl) {
      return {
        status: "error",
        reason: "No mint URL specified",
      };
    }

    const alias = claimData.alias;

    // Check if alias is already claimed
    const existingClaim = db
      .prepare("SELECT * FROM claims WHERE alias = ?")
      .get(alias);

    if (existingClaim) {
      return {
        status: "error",
        reason: `Alias ${alias} is already claimed`,
      };
    }

    // Insert the claim
    const stmt = db.prepare(`
      INSERT INTO claims (alias, npub, mint_url, relay_url, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    stmt.run(alias, alias, mintUrl, relayUrl || null, event.created_at);

    console.log(`Successfully claimed ${alias}@${domain}`);

    return {
      status: "success",
      message: `Alias ${alias}@${domain} claimed successfully`,
    };
  } catch (error) {
    console.error("Error processing claim event:", error);

    return {
      status: "error",
      reason:
        error instanceof Error
          ? error.message
          : "Unknown error processing claim",
    };
  }
}
