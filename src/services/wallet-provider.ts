import { Mint, Wallet } from "@cashu/cashu-ts";

export interface WalletProvider {
  getWallet(mintUrl: string): Promise<Wallet>;
}

export function normalizeMintUrl(mintUrl: string): string {
  let url: URL;

  try {
    url = new URL(mintUrl);
  } catch {
    throw new Error("Invalid mint URL");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Mint URL must use HTTP or HTTPS");
  }

  if (url.username || url.password) {
    throw new Error("Mint URL must not contain credentials");
  }

  return url.toString().replace(/\/$/, "");
}

export function createWalletProvider(): WalletProvider {
  const wallets = new Map<string, Promise<Wallet>>();

  return {
    async getWallet(mintUrl: string): Promise<Wallet> {
      const normalizedMintUrl = normalizeMintUrl(mintUrl);
      const cachedWallet = wallets.get(normalizedMintUrl);

      if (cachedWallet) {
        return cachedWallet;
      }

      const walletPromise = (async () => {
        const wallet = new Wallet(new Mint(normalizedMintUrl), { unit: "sat" });
        await wallet.loadMint();
        return wallet;
      })();

      wallets.set(normalizedMintUrl, walletPromise);

      try {
        return await walletPromise;
      } catch (error) {
        wallets.delete(normalizedMintUrl);
        throw error;
      }
    },
  };
}
