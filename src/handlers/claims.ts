import type { Database } from "better-sqlite3";
import { createClaimQueries } from "../db/queries/claims.js";
import { validateAlias, validateP2pkPubkey } from "../nostr/validation.js";
import type {
  ResolvedLnutsOptions,
  ApiResponse,
  ClaimData,
} from "../types/index.js";
import { normalizeMintUrl } from "../services/wallet-provider.js";

export interface ClaimHandlerDeps {
  db: Database;
  options: Pick<ResolvedLnutsOptions, "domain">;
}

export interface ClaimRequestData {
  alias: string;
  mintUrl: string;
  p2pkPubkey?: string;
}

export function createClaimHandlers(deps: ClaimHandlerDeps) {
  const claims = createClaimQueries(deps.db);

  return {
    async handleClaimRequest(
      pubkey: string,
      requestData: ClaimRequestData,
      createdAt: number,
    ): Promise<ApiResponse> {
      try {
        const validation = validateClaimRequest(requestData);
        if (!validation.valid) {
          return { status: "error", reason: validation.reason };
        }

        const { alias, mintUrl: requestedMintUrl } = validation.data!;
        let { p2pkPubkey } = validation.data!;

        if (p2pkPubkey) {
          try {
            p2pkPubkey = validateP2pkPubkey(p2pkPubkey);
          } catch (error) {
            return {
              status: "error",
              reason:
                error instanceof Error ? error.message : "Invalid P2PK pubkey",
            };
          }
        }

        let mintUrl: string;
        try {
          mintUrl = normalizeMintUrl(requestedMintUrl);
        } catch (error) {
          return {
            status: "error",
            reason: error instanceof Error ? error.message : "Invalid mint URL",
          };
        }

        const deletedAt = claims.getDeletedAt(pubkey);
        if (deletedAt !== undefined && createdAt <= deletedAt) {
          return {
            status: "error",
            reason: "Claim must be newer than the last handle deletion",
          };
        }

        // The alias itself must be available or already owned by this signer.
        const existingClaim = claims.getByAlias(alias);

        if (existingClaim && existingClaim.pubkey !== pubkey) {
          return {
            status: "error",
            reason: `Alias ${alias} is already claimed by another user`,
          };
        }

        const currentClaim = claims.getByPubkey(pubkey)[0];

        if (currentClaim) {
          if (createdAt <= currentClaim.created_at) {
            return {
              status: "error",
              reason: "Claim update must be newer than the current claim",
            };
          }

          if (currentClaim.alias === alias) {
            claims.update(alias, {
              mint_url: mintUrl,
              relay_url: null,
              p2pk_pubkey: p2pkPubkey || null,
              created_at: createdAt,
            });

            console.log(`Updated claim for ${alias}@${deps.options.domain}`);

            return {
              status: "success",
              message: `Alias ${alias}@${deps.options.domain} updated successfully`,
            };
          }

          const renamed = claims.rename(currentClaim.alias, pubkey, alias, {
            mint_url: mintUrl,
            relay_url: null,
            p2pk_pubkey: p2pkPubkey || null,
            created_at: createdAt,
          });

          if (!renamed) {
            return {
              status: "error",
              reason: `Failed to change alias ${currentClaim.alias} to ${alias}`,
            };
          }

          console.log(
            `Changed claim ${currentClaim.alias}@${deps.options.domain} to ${alias}@${deps.options.domain}`,
          );

          return {
            status: "success",
            message:
              `Alias changed from ${currentClaim.alias}@${deps.options.domain} ` +
              `to ${alias}@${deps.options.domain}`,
          };
        }

        // Insert the pubkey's first active alias.
        claims.create({
          alias,
          pubkey,
          mint_url: mintUrl,
          relay_url: undefined,
          p2pk_pubkey: p2pkPubkey || undefined,
          created_at: createdAt,
        });

        console.log(`Successfully claimed ${alias}@${deps.options.domain}`);

        return {
          status: "success",
          message: `Alias ${alias}@${deps.options.domain} claimed successfully`,
        };
      } catch (error) {
        console.error("Error processing claim request:", error);
        return {
          status: "error",
          reason:
            error instanceof Error
              ? error.message
              : "Unknown error processing claim",
        };
      }
    },

    /**
     * Delete a claimed alias
     */
    async deleteAlias(
      pubkey: string,
      alias: string,
      deletedAt: number,
    ): Promise<ApiResponse> {
      try {
        const existingClaim = claims.getByAlias(alias);

        if (!existingClaim || existingClaim.pubkey !== pubkey) {
          return {
            status: "error",
            reason: `Alias ${alias} does not exist or does not belong to this user`,
          };
        }

        const deletionTimestamp = Math.max(deletedAt, existingClaim.created_at);
        const deleted = claims.delete(alias, pubkey, deletionTimestamp);

        if (!deleted) {
          return {
            status: "error",
            reason: `Failed to delete alias ${alias}`,
          };
        }

        console.log(
          `Successfully deleted alias ${alias}@${deps.options.domain}`,
        );
        return {
          status: "success",
          message: `Alias ${alias}@${deps.options.domain} deleted successfully`,
        };
      } catch (error) {
        console.error("Error deleting alias:", error);
        return {
          status: "error",
          reason:
            error instanceof Error
              ? error.message
              : "Unknown error deleting alias",
        };
      }
    },

    /**
     * Query aliases by public key
     */
    async queryAliasByPubkey(
      pubkey: string,
    ): Promise<ApiResponse<ClaimData[]>> {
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
          reason:
            error instanceof Error
              ? error.message
              : "Unknown error querying aliases",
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
          reason:
            error instanceof Error
              ? error.message
              : "Unknown error getting alias",
        };
      }
    },
  };
}

function validateClaimRequest(requestData: unknown): {
  valid: boolean;
  reason?: string;
  data?: ClaimRequestData;
} {
  if (!requestData || typeof requestData !== "object") {
    return {
      valid: false,
      reason: "Invalid claim request",
    };
  }

  const data = requestData as Partial<ClaimRequestData>;
  if (!data.alias || typeof data.alias !== "string") {
    return { valid: false, reason: "Missing or invalid alias" };
  }
  if (!validateAlias(data.alias)) {
    return {
      valid: false,
      reason:
        "Alias must be 1-30 characters, alphanumeric and underscores only",
    };
  }
  if (!data.mintUrl || typeof data.mintUrl !== "string") {
    return { valid: false, reason: "Missing or invalid mintUrl" };
  }
  if (data.p2pkPubkey !== undefined && typeof data.p2pkPubkey !== "string") {
    return { valid: false, reason: "Invalid p2pkPubkey" };
  }

  return { valid: true, data: data as ClaimRequestData };
}
