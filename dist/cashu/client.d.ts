import { type Proof, type GetInfoResponse, CashuWallet, CashuMint } from "@cashu/cashu-ts";
export declare class CashuMintClient {
    private mintUrl;
    private wallet;
    private mint;
    private unit;
    private mintLoaded;
    constructor(mintUrl: string, unit?: string);
    private ensureMintLoaded;
    requestMintQuote(amount: number, unit?: string): Promise<{
        quoteId: string;
        invoice: string;
        expiry?: number;
    }>;
    checkMintQuote(quoteId: string): Promise<{
        paid: boolean;
        expiry?: number;
    }>;
    mintTokens(quoteId: string): Promise<Array<Proof>>;
    getMintInfo(): Promise<GetInfoResponse>;
    getWallet(): CashuWallet;
    getMint(): CashuMint;
}
