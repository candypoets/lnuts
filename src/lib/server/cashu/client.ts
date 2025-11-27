import { MintQuoteState, Wallet, Mint } from "@cashu/cashu-ts";
import { type Proof, type GetInfoResponse } from "@cashu/cashu-ts";

/**
 * CashuMintClient provides a simplified interface to interact with Cashu mints
 * using the official @cashu/cashu-ts library. It handles mint quotes, token minting,
 * and mint information retrieval.
 *
 * This client abstracts away the cryptographic complexities of blinded minting
 * and provides a clean API for common operations.
 */
export class CashuMintClient {
  private mintUrl: string;
  private wallet: Wallet;
  private mint: Mint;
  private unit: string;
  private mintLoaded: boolean = false;

  /**
   * Create a new CashuMintClient instance
   * @param mintUrl - The URL of the Cashu mint
   * @param unit - The currency unit (default: 'sat')
   */
  constructor(mintUrl: string, unit: string = "sat") {
    this.mintUrl = mintUrl.replace(/\/$/, "");
    this.unit = unit;
    this.mint = new Mint(this.mintUrl);
    this.wallet = new Wallet(this.mint, { unit });
  }

  /**
   * Ensure the mint keys are loaded before operations
   */
  private async ensureMintLoaded(): Promise<void> {
    if (!this.mintLoaded) {
      await this.wallet.loadMint();
      this.mintLoaded = true;
    }
  }

  /**
   * Request a mint quote from the mint
   * @param amount - Amount to mint
   * @param unit - Currency unit (defaults to constructor unit)
   * @returns Quote ID, payment request (invoice), and expiry
   */
  async requestMintQuote(
    amount: number,
    unit: string = this.unit,
    descriptionHash?: string,
  ): Promise<{
    quoteId: string;
    invoice: string;
    expiry?: number;
  }> {
    await this.ensureMintLoaded();

    const quote = await this.wallet.createMintQuote(amount, descriptionHash);

    return {
      quoteId: quote.quote,
      invoice: quote.request,
      expiry: quote.expiry,
    };
  }

  /**
   * Check the status of a mint quote
   * @param quoteId - The quote ID to check
   * @returns Payment status and expiry
   */
  async checkMintQuote(quoteId: string): Promise<{
    paid: boolean;
    expiry?: number;
  }> {
    await this.ensureMintLoaded();

    const quote = await this.wallet.checkMintQuote(quoteId);

    if (quote.state !== MintQuoteState.PAID) {
      console.log(`[CashuClient] Quote ${quoteId} state: ${quote.state}`);
    }

    return {
      paid: quote.state === MintQuoteState.PAID,
      expiry: quote.expiry,
    };
  }

  /**
   * Mint tokens for a paid quote
   * @param quoteId - The paid quote ID
   * @param _outputs - Deprecated parameter kept for API compatibility (cashu-ts handles blinding)
   * @returns Minted token signatures
   */
  async mintTokens(quoteId: string, pubkey?: string): Promise<Array<Proof>> {
    await this.ensureMintLoaded();

    // Check quote status first
    const quote = await this.wallet.checkMintQuote(quoteId);

    if (quote.state !== MintQuoteState.PAID) {
      throw new Error(
        `Quote ${quoteId} is not paid. Current state: ${quote.state}`,
      );
    }

    const proofs = await this.wallet.mintProofsBolt11(
      quote.amount as number,
      quote.quote,
      {},
      pubkey ? { type: "p2pk", options: { pubkey } } : undefined,
    );

    // Map proofs to the expected signature format for compatibility
    return proofs;
  }

  /**
   * Get information about the mint
   * @returns Mint information
   */
  async getMintInfo(): Promise<GetInfoResponse> {
    return await this.mint.getInfo();
  }

  /**
   * Get the underlying cashu-ts Wallet instance for advanced operations
   */
  getWallet(): Wallet {
    return this.wallet;
  }

  /**
   * Get the underlying cashu-ts Mint instance for advanced operations
   */
  getMint(): Mint {
    return this.mint;
  }
}
