import type { Database } from "better-sqlite3";
import type { Event } from "nostr-tools";
import { validateEvent, verifyEvent } from "nostr-tools";
import { createClaimQueries } from "../db/queries/claims.js";
import { validateAlias } from "../nostr/validation.js";
import type { LnutsOptions, ApiResponse, ClaimData } from "../types/index.js";
import { normalizeMintUrl } from "../services/wallet-provider.js";

export interface ClaimHandlerDeps {
  db: Database;
  options: Required<LnutsOptions>;
}

export function createClaimHandlers(deps: ClaimHandlerDeps) {
  const claims = createClaimQueries(deps.db);

  return {
    /**
     * Handle Nostr claim event (kind 10020)
     * Verifies and stores alias to pubkey mapping with optional P2PK pubkey for locking proofs
     */
    async handleClaimEvent(event: Event): Promise<ApiResponse> {
      try {
        // Validate event structure
        if (!validateEvent(event)) {
          return { status: "error", reason: "Invalid event structure" };
        }

        // Verify event signature
        if (!verifyEvent(event)) {
          return { status: "error", reason: "Invalid event signature" };
        }

        // Check event kind (10020 is the extended claim event with P2PK support)
        if (event.kind !== 10020) {
          return {
            status: "error",
            reason: `Invalid event kind: expected 10020, got ${event.kind}`,
          };
        }

        // Parse and validate content
        const validation = validateClaimContent(event.content);
        if (!validation.valid) {
          return { status: "error", reason: validation.reason };
        }

        const { alias } = validation.data!;

        // Extract tags
        const relayTag = event.tags.find((tag) => tag[0] === "relay");
        const relayUrl = relayTag?.[1];

        const mintTag = event.tags.find((tag) => tag[0] === "mint");
        const mintUrlTag = mintTag?.[1];

        // Extract P2PK pubkey from 'pubkey' tag if present
        // This pubkey will be used to lock the proofs
        const pTag = event.tags.find((tag) => tag[0] === "pubkey");
        const p2pkPubkey = pTag?.[1];

        if (!mintUrlTag) {
          return {
            status: "error",
            reason: "A mint URL must be specified in the mint tag",
          };
        }

        let mintUrl: string;
        try {
          mintUrl = normalizeMintUrl(mintUrlTag);
        } catch (error) {
          return {
            status: "error",
            reason: error instanceof Error ? error.message : "Invalid mint URL",
          };
        }

        // Check if alias is already claimed by someone else
        const existingClaim = claims.getByAlias(alias);

        if (existingClaim && existingClaim.pubkey !== event.pubkey) {
          return {
            status: "error",
            reason: `Alias ${alias} is already claimed by another user`,
          };
        }

        // If alias is claimed by the same pubkey, update it
        if (existingClaim && existingClaim.pubkey === event.pubkey) {
          claims.update(alias, {
            mint_url: mintUrl,
            relay_url: relayUrl || null,
            p2pk_pubkey: p2pkPubkey || null,
            created_at: event.created_at,
          });

          console.log(`Updated claim for ${alias}@${deps.options.domain}`);

          return {
            status: "success",
            message: `Alias ${alias}@${deps.options.domain} updated successfully`,
          };
        }

        // Insert the new claim with optional P2PK pubkey for locking proofs
        claims.create({
          alias,
          pubkey: event.pubkey,
          mint_url: mintUrl,
          relay_url: relayUrl || undefined,
          p2pk_pubkey: p2pkPubkey || undefined,
          created_at: event.created_at,
        });

        console.log(`Successfully claimed ${alias}@${deps.options.domain}`);

        return {
          status: "success",
          message: `Alias ${alias}@${deps.options.domain} claimed successfully`,
        };
      } catch (error) {
        console.error("Error processing claim event:", error);
        return {
          status: "error",
          reason: error instanceof Error ? error.message : "Unknown error processing claim",
        };
      }
    },

    /**
     * Delete a claimed alias
     */
    async deleteAlias(pubkey: string, alias: string): Promise<ApiResponse> {
      try {
        const existingClaim = claims.getByAlias(alias);

        if (!existingClaim || existingClaim.pubkey !== pubkey) {
          return {
            status: "error",
            reason: `Alias ${alias} does not exist or does not belong to this user`,
          };
        }

        const deleted = claims.delete(alias, pubkey);

        if (!deleted) {
          return {
            status: "error",
            reason: `Failed to delete alias ${alias}`,
          };
        }

        console.log(`Successfully deleted alias ${alias}@${deps.options.domain}`);
        return {
          status: "success",
          message: `Alias ${alias}@${deps.options.domain} deleted successfully`,
        };
      } catch (error) {
        console.error("Error deleting alias:", error);
        return {
          status: "error",
          reason: error instanceof Error ? error.message : "Unknown error deleting alias",
        };
      }
    },

    /**
     * Query aliases by public key
     */
    async queryAliasByPubkey(pubkey: string): Promise<ApiResponse<ClaimData[]>> {
      try {
        const userClaims = claims.getByPubkey(pubkey);

        return {
          status: "success",
          data: userClaims,
        };
      } catch (error) {
        console.error("Error querying aliases:", error);
        return {
          status: "error",
          reason: error instanceof Error ? error.message : "Unknown error querying aliases",
        };
      }
    },

    /**
     * Get a single alias
     */
    async getAlias(alias: string): Promise<ApiResponse<ClaimData>> {
      try {
        const claim = claims.getByAlias(alias);

        if (!claim) {
          return {
            status: "error",
            reason: `Alias ${alias} not found`,
          };
        }

        return {
          status: "success",
          data: claim,
        };
      } catch (error) {
        console.error("Error getting alias:", error);
        return {
          status: "error",
          reason: error instanceof Error ? error.message : "Unknown error getting alias",
        };
      }
    },
  };
}

/**
 * Validate claim event content
 */
function validateClaimContent(content: string): {
  valid: boolean;
  reason?: string;
  data?: { alias: string };
} {
  try {
    const claimData = JSON.parse(content);

    // Validate claim data structure
    if (!claimData.alias || typeof claimData.alias !== "string") {
      return {
        valid: false,
        reason: "Missing or invalid alias in event content",
      };
    }

    // Validate alias format
    if (!validateAlias(claimData.alias)) {
      return {
        valid: false,
        reason: "Alias must be 1-30 characters, alphanumeric and underscores only",
      };
    }

    return { valid: true, data: { alias: claimData.alias } };
  } catch {
    return {
      valid: false,
      reason: "Invalid JSON content",
    };
  }
}
