import { config } from "dotenv";
config();
export class Environment {
    constructor() {
        this.env = {
            LNUTS_DOMAIN: process.env.LNUTS_DOMAIN,
            LNUTS_MINT_URL: process.env.LNUTS_MINT_URL,
            LNUTS_ADMIN_NSEC: process.env.LNUTS_ADMIN_NSEC,
            LNUTS_DEFAULT_RELAYS: process.env.LNUTS_DEFAULT_RELAYS,
            LNUTS_DATABASE_PATH: process.env.LNUTS_DATABASE_PATH || "./lnuts.db",
            LNUTS_PORT: process.env.LNUTS_PORT || "3000",
            NODE_ENV: process.env.NODE_ENV || "development",
        };
        console.log("this.env", this.env, process.env);
    }
    static getInstance() {
        if (!Environment.instance) {
            Environment.instance = new Environment();
        }
        return Environment.instance;
    }
    get domain() {
        return this.env.LNUTS_DOMAIN;
    }
    get mintUrl() {
        return this.env.LNUTS_MINT_URL;
    }
    get adminNsec() {
        return this.env.LNUTS_ADMIN_NSEC;
    }
    get defaultRelays() {
        const relays = this.env.LNUTS_DEFAULT_RELAYS;
        if (!relays)
            return [];
        return relays
            .split(",")
            .map((relay) => relay.trim())
            .filter(Boolean);
    }
    get databasePath() {
        return this.env.LNUTS_DATABASE_PATH || "./lnuts.db";
    }
    get port() {
        return this.env.LNUTS_PORT || "3000";
    }
    get isDevelopment() {
        return this.env.NODE_ENV === "development";
    }
    get isProduction() {
        return this.env.NODE_ENV === "production";
    }
    getAll() {
        return { ...this.env };
    }
    set(key, value) {
        this.env[key] = value;
    }
}
export const env = Environment.getInstance();
export const getDomain = () => env.domain;
export const getMintUrl = () => env.mintUrl;
export const getAdminNsec = () => env.adminNsec;
export const getDefaultRelays = () => env.defaultRelays;
export const getDatabasePath = () => env.databasePath;
export const getPort = () => env.port;
export const isDevelopment = () => env.isDevelopment;
export const isProduction = () => env.isProduction;
