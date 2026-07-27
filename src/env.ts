import { config } from "dotenv";

// Load environment variables from .env file if it exists
config();

interface LnutsEnvironment {
  LNUTS_DOMAIN?: string;
  LNUTS_BASE_URL?: string;
  LNUTS_ADMIN_NSEC?: string;
  LNUTS_ADMIN_SECRET_KEY?: string;
  LNUTS_DEFAULT_RELAYS?: string;
  LNUTS_DATABASE_PATH?: string;
  LNUTS_PORT?: string;
  LNUTS_DEBUG_UI?: string;
  LNUTS_AUTO_START?: string;
  NODE_ENV?: string;
}

/**
 * Environment configuration for Lnuts
 * Provides a centralized way to access environment variables
 */
export class Environment {
  private static instance: Environment;
  private env: LnutsEnvironment;

  private constructor() {
    this.env = {
      LNUTS_DOMAIN: process.env.LNUTS_DOMAIN,
      LNUTS_BASE_URL: process.env.LNUTS_BASE_URL,
      LNUTS_ADMIN_NSEC: process.env.LNUTS_ADMIN_NSEC,
      LNUTS_ADMIN_SECRET_KEY: process.env.LNUTS_ADMIN_SECRET_KEY,
      LNUTS_DEFAULT_RELAYS: process.env.LNUTS_DEFAULT_RELAYS,
      LNUTS_DATABASE_PATH:
        process.env.LNUTS_DATABASE_PATH || "./data/lnuts.db",
      LNUTS_PORT: process.env.LNUTS_PORT || "3000",
      LNUTS_DEBUG_UI: process.env.LNUTS_DEBUG_UI || "true",
      LNUTS_AUTO_START: process.env.LNUTS_AUTO_START || "true",
      NODE_ENV: process.env.NODE_ENV || "development",
    };
  }

  public static getInstance(): Environment {
    if (!Environment.instance) {
      Environment.instance = new Environment();
    }
    return Environment.instance;
  }

  get domain(): string | undefined {
    return this.env.LNUTS_DOMAIN;
  }

  get adminNsec(): string | undefined {
    return (
      this.env.LNUTS_ADMIN_NSEC || this.env.LNUTS_ADMIN_SECRET_KEY
    );
  }

  get baseUrl(): string | undefined {
    return this.env.LNUTS_BASE_URL;
  }

  get defaultRelays(): string[] {
    const relays = this.env.LNUTS_DEFAULT_RELAYS;
    if (!relays) return [];
    return relays
      .split(",")
      .map((relay) => relay.trim())
      .filter(Boolean);
  }

  get databasePath(): string {
    return this.env.LNUTS_DATABASE_PATH || "./lnuts.db";
  }

  get port(): string {
    return this.env.LNUTS_PORT || "3000";
  }

  get debugUi(): boolean {
    return this.env.LNUTS_DEBUG_UI !== "false";
  }

  get autoStart(): boolean {
    return this.env.LNUTS_AUTO_START !== "false";
  }

  get isDevelopment(): boolean {
    return this.env.NODE_ENV === "development";
  }

  get isProduction(): boolean {
    return this.env.NODE_ENV === "production";
  }

  /**
   * Get all environment variables as an object
   */
  getAll(): LnutsEnvironment {
    return { ...this.env };
  }

  /**
   * Set environment variable (useful for testing)
   */
  set(key: keyof LnutsEnvironment, value: string | undefined): void {
    this.env[key] = value;
  }
}

// Export singleton instance
export const env = Environment.getInstance();

// Export individual getters for convenience
export const getDomain = () => env.domain;
export const getBaseUrl = () => env.baseUrl;
export const getAdminNsec = () => env.adminNsec;
export const getDefaultRelays = () => env.defaultRelays;
export const getDatabasePath = () => env.databasePath;
export const getPort = () => env.port;
export const isDevelopment = () => env.isDevelopment;
export const isProduction = () => env.isProduction;
