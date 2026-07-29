/**
 * Validate and format a Cashu P2PK pubkey
 * - Ensures it's prefixed with "02" for Cashu compatibility
 * - Validates length is exactly 66 characters (02 prefix + 64 hex chars)
 * - Validates it's valid hexadecimal
 */
export function validateP2pkPubkey(pubkey: string): string {
  // Ensure pubkey is prefixed with "02"
  const keyWithPrefix = pubkey.startsWith("02") ? pubkey : "02" + pubkey;

  // Validate: should be 66 characters (02 prefix + 64 hex chars)
  if (keyWithPrefix.length !== 66) {
    throw new Error(
      `Invalid p2pk pubkey length: expected 66 characters, got ${keyWithPrefix.length}`,
    );
  }

  // Validate: should be valid hex
  if (!/^[0-9a-fA-F]{66}$/.test(keyWithPrefix)) {
    throw new Error("Invalid p2pk pubkey: must be valid hexadecimal");
  }

  return keyWithPrefix;
}

/**
 * Validate an alias format
 * Must be alphanumeric and underscores only, 1-30 characters
 */
export function validateAlias(alias: string): boolean {
  return /^[a-zA-Z0-9_]{1,30}$/.test(alias);
}

/**
 * Validate amount in millisatoshis
 */
export function validateAmount(amount: number): {
  valid: boolean;
  reason?: string;
} {
  if (!Number.isSafeInteger(amount)) {
    return {
      valid: false,
      reason: "Amount must be an integer number of millisatoshis",
    };
  }

  if (amount < 1000) {
    return { valid: false, reason: "Amount too small, minimum 1 sat" };
  }

  if (amount > 1000000000) {
    return {
      valid: false,
      reason: "Amount too large, maximum 10 million sats",
    };
  }

  if (amount % 1000 !== 0) {
    return {
      valid: false,
      reason: "Amount must be a whole number of satoshis",
    };
  }

  return { valid: true };
}
