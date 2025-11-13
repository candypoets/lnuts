interface TokenDeliveryResult {
    success: boolean;
    eventId?: string;
    error?: string;
}
export declare class NostrTokenDelivery {
    deliverTokens(paymentId: string, token: any, recipientNpub: string, amount: number, unit?: string): Promise<TokenDeliveryResult>;
    private createNutzapEvent;
    private getRecipientRelays;
    private storeFailedDelivery;
    retryFailedDeliveries(): Promise<void>;
    startRetryScheduler(intervalMs?: number): void;
}
export declare const tokenDelivery: NostrTokenDelivery;
export {};
