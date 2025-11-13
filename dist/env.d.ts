interface LnutsEnvironment {
    LNUTS_DOMAIN?: string;
    LNUTS_MINT_URL?: string;
    LNUTS_ADMIN_NSEC?: string;
    LNUTS_DEFAULT_RELAYS?: string;
    LNUTS_DATABASE_PATH?: string;
    LNUTS_PORT?: string;
    NODE_ENV?: string;
}
export declare class Environment {
    private static instance;
    private env;
    private constructor();
    static getInstance(): Environment;
    get domain(): string | undefined;
    get mintUrl(): string | undefined;
    get adminNsec(): string | undefined;
    get defaultRelays(): string[];
    get databasePath(): string;
    get port(): string;
    get isDevelopment(): boolean;
    get isProduction(): boolean;
    getAll(): LnutsEnvironment;
    set(key: keyof LnutsEnvironment, value: string | undefined): void;
}
export declare const env: Environment;
export declare const getDomain: () => string;
export declare const getMintUrl: () => string;
export declare const getAdminNsec: () => string;
export declare const getDefaultRelays: () => string[];
export declare const getDatabasePath: () => string;
export declare const getPort: () => string;
export declare const isDevelopment: () => boolean;
export declare const isProduction: () => boolean;
export {};
