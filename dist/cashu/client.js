import { MintQuoteState } from "@cashu/cashu-ts";
import { CashuWallet, CashuMint, } from "@cashu/cashu-ts";
export class CashuMintClient {
    constructor(mintUrl, unit = "sat") {
        this.mintLoaded = false;
        this.mintUrl = mintUrl.replace(/\/$/, "");
        this.unit = unit;
        this.mint = new CashuMint(this.mintUrl);
        this.wallet = new CashuWallet(this.mint, { unit });
    }
    async ensureMintLoaded() {
        if (!this.mintLoaded) {
            await this.wallet.loadMint();
            this.mintLoaded = true;
        }
    }
    async requestMintQuote(amount, unit = this.unit) {
        await this.ensureMintLoaded();
        const quote = await this.wallet.createMintQuote(amount);
        return {
            quoteId: quote.quote,
            invoice: quote.request,
            expiry: quote.expiry,
        };
    }
    async checkMintQuote(quoteId) {
        await this.ensureMintLoaded();
        const quote = await this.wallet.checkMintQuote(quoteId);
        return {
            paid: quote.state === MintQuoteState.PAID,
            expiry: quote.expiry,
        };
    }
    async mintTokens(quoteId) {
        await this.ensureMintLoaded();
        const quote = await this.wallet.checkMintQuote(quoteId);
        if (quote.state !== MintQuoteState.PAID) {
            throw new Error(`Quote ${quoteId} is not paid. Current state: ${quote.state}`);
        }
        const proofs = await this.wallet.mintProofs(quote.amount, quote.quote);
        return proofs;
    }
    async getMintInfo() {
        return await this.mint.getInfo();
    }
    getWallet() {
        return this.wallet;
    }
    getMint() {
        return this.mint;
    }
}
