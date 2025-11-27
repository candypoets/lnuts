import { describe, it, expect, vi, beforeEach } from "vitest";
import { LnutsHandler } from "src/lib/server/handler"; // Adjust path if needed
import { CashuMintClient } from "src/lib/server/cashu/client"; // Actual import from provided file
import { NostrTokenDelivery } from "src/lib/server/nostr/delivery"; // Actual import from provided file
import { Database } from "sqlite3"; // Assuming sqlite3 is used based on delivery.ts
import type { Event } from "nostr-tools"; // From nostr-tools, as used in delivery.ts
import { MintQuoteState } from "@cashu/cashu-ts"; // From cashu-ts, as used in client.ts

// Configurable values for tests
const TEST_DOMAIN = "testdomain.com"; // Configurable domain
const TEST_MINT_URL = "https://testmint.example.com"; // Configurable mint URL
const TEST_ADMIN_SECRET_KEY = "test-secret-key-123"; // Configurable secret key (hex or nsec)

// Mock dependencies
vi.mock("sqlite3", () => ({
  Database: vi.fn().mockImplementation(() => ({
    prepare: vi.fn().mockReturnValue({
      run: vi.fn(),
      get: vi.fn(),
      all: vi.fn(),
      finalize: vi.fn(),
    }),
    exec: vi.fn(),
  })),
}));

vi.mock("./cashu/client", () => ({
  CashuMintClient: vi.fn().mockImplementation(() => ({
    requestMintQuote: vi.fn(),
    checkMintQuote: vi.fn(),
    mintTokens: vi.fn(),
    getMintInfo: vi.fn(),
    // Add other methods if needed
  })),
}));

vi.mock("./nostr/delivery", () => ({
  NostrTokenDelivery: vi.fn().mockImplementation(() => ({
    deliverTokens: vi.fn(),
    retryFailedDeliveries: vi.fn(),
    // Add other methods if needed
  })),
}));

vi.mock("nostr-tools", () => ({
  SimplePool: vi.fn().mockImplementation(() => ({
    publish: vi.fn().mockReturnValue([Promise.resolve()]),
    querySync: vi.fn().mockResolvedValue([]),
  })),
  getPublicKey: vi.fn().mockReturnValue("mock-pubkey"),
  finalizeEvent: vi.fn().mockImplementation((template, sk) => ({
    ...template,
    id: "mock-event-id",
    sig: "mock-sig",
  })),
  nip19: {
    decode: vi.fn().mockImplementation((nsec) => ({
      type: "nsec",
      data: new Uint8Array(32),
    })),
  },
  utils: {
    bytesToHex: vi.fn().mockImplementation((bytes) => "mock-hex"),
    hexToBytes: vi.fn().mockImplementation((hex) => new Uint8Array(32)),
  },
}));

describe("LnutsHandler", () => {
  let handler: LnutsHandler;
  let mockDb: jest.Mocked<Database>;
  let mockMintClient: jest.Mocked<CashuMintClient>;
  let mockTokenDelivery: jest.Mocked<NostrTokenDelivery>;

  beforeEach(() => {
    mockDb = new Database(":memory:") as any;
    mockMintClient = new CashuMintClient(TEST_MINT_URL) as any;
    mockTokenDelivery = new NostrTokenDelivery() as any;

    vi.clearAllMocks();

    handler = new LnutsHandler({
      dbPath: ":memory:",
      mintUrl: TEST_MINT_URL,
      adminSecretKey: TEST_ADMIN_SECRET_KEY,
      domain: TEST_DOMAIN,
      nostrRelays: ["wss://test.relay"],
      autoStart: false, // Disable auto-start for tests
    });
  });

  describe("constructor", () => {
    it("should initialize with provided options", () => {
      expect(handler.options.domain).toBe(TEST_DOMAIN);
      expect(handler.options.mintUrl).toBe(TEST_MINT_URL);
      expect(handler.options.adminSecretKey).toBe(TEST_ADMIN_SECRET_KEY);
    });

    it("should throw error if mintUrl is missing", () => {
      expect(() => {
        new LnutsHandler({ adminSecretKey: TEST_ADMIN_SECRET_KEY });
      }).toThrow("mintUrl is required");
    });

    it("should throw error if adminSecretKey is missing", () => {
      expect(() => {
        new LnutsHandler({ mintUrl: TEST_MINT_URL });
      }).toThrow("adminSecretKey is required");
    });
  });

  describe("handleLnurlPayRequest", () => {
    it("should return LNURL pay metadata for a valid claimed alias", async () => {
      const mockClaim = {
        alias: "testalias",
        claimed: 1,
        pubkey: "testpubkey",
      };
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        get: vi.fn().mockReturnValue(mockClaim),
      } as any);

      const result = await handler.handleLnurlPayRequest("testalias");

      expect(result).toMatchObject({
        callback: expect.stringContaining(TEST_DOMAIN),
        maxSendable: expect.any(Number),
        minSendable: expect.any(Number),
        metadata: expect.any(String),
        tag: "payRequest",
        commentAllowed: expect.any(Number),
      });
    });

    it("should return error if alias is not claimed", async () => {
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        get: vi.fn().mockReturnValue(null),
      } as any);

      const result = await handler.handleLnurlPayRequest("unknownalias");

      expect(result).toEqual({
        status: "ERROR",
        reason: "Alias not claimed",
      });
    });
  });

  describe("handleLnurlCallback", () => {
    it("should generate invoice for valid amount and claimed alias", async () => {
      const mockClaim = {
        alias: "testalias",
        claimed: 1,
        pubkey: "testpubkey",
      };
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        get: vi.fn().mockReturnValue(mockClaim),
      } as any);

      vi.mocked(mockMintClient.requestMintQuote).mockResolvedValueOnce({
        quoteId: "testquote",
        invoice: "testpr",
        expiry: Math.floor(Date.now() / 1000) + 3600,
      });

      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        run: vi.fn(),
      } as any);

      const result = await handler.handleLnurlCallback(
        "testalias",
        1000,
        "test comment",
      );

      expect(result).toMatchObject({
        pr: "testpr",
        successAction: {
          tag: "message",
          message: expect.any(String),
        },
        routes: [],
      });
      expect(mockMintClient.requestMintQuote).toHaveBeenCalledWith(1000, "sat");
    });

    it("should return error for invalid amount", async () => {
      const result = await handler.handleLnurlCallback("testalias", 0);

      expect(result).toEqual({
        status: "ERROR",
        reason: "Invalid amount",
      });
    });

    it("should return error if alias not claimed", async () => {
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        get: vi.fn().mockReturnValue(null),
      } as any);

      const result = await handler.handleLnurlCallback("unknownalias", 1000);

      expect(result).toEqual({
        status: "ERROR",
        reason: "Alias not claimed",
      });
    });
  });

  describe("handleClaimEvent", () => {
    it("should process a valid claim event and insert into database", async () => {
      const mockEvent: Event = {
        id: "testid",
        pubkey: "testpubkey",
        created_at: Math.floor(Date.now() / 1000),
        kind: 10020, // Extended claim event with P2PK support
        tags: [
          ["relay", "wss://test.relay"],
          ["mint", TEST_MINT_URL],
          ["p", "test-p2pk-pubkey"], // Optional P2PK pubkey for locking proofs
        ],
        content: JSON.stringify({ alias: "testalias" }),
        sig: "validsig",
      };

      // Mock event validation (assume valid)
      // Mock no existing claim
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        get: vi.fn().mockReturnValue(null),
      } as any);

      // Mock insert into claims
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        run: vi.fn(),
      } as any);

      // Mock token delivery if applicable (e.g., for confirmation)
      vi.mocked(mockTokenDelivery.deliverTokens).mockResolvedValueOnce({
        success: true,
        eventId: "mock-event-id",
      });

      const result = await handler.handleClaimEvent(mockEvent);

      expect(result).toMatchObject({
        status: "OK",
        message: expect.stringContaining("claimed"),
      });
      expect(mockDb.prepare).toHaveBeenCalled();
    });

    it("should return error for invalid event (missing tags)", async () => {
      const mockEvent: Event = {
        id: "testid",
        pubkey: "testpubkey",
        created_at: Math.floor(Date.now() / 1000),
        kind: 10020,
        tags: [],
        content: JSON.stringify({ alias: "testalias" }),
        sig: "validsig",
      };

      const result = await handler.handleClaimEvent(mockEvent);

      expect(result).toMatchObject({
        status: "ERROR",
        reason: expect.stringContaining("Invalid"),
      });
    });

    it("should return error if alias already claimed", async () => {
      const mockEvent: Event = {
        id: "testid",
        pubkey: "testpubkey",
        created_at: Math.floor(Date.now() / 1000),
        kind: 10020,
        tags: [["mint", TEST_MINT_URL]],
        content: JSON.stringify({ alias: "testalias" }),
        sig: "validsig",
      };

      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        get: vi.fn().mockReturnValue({ alias: "testalias", claimed: 1 }),
      } as any);

      const result = await handler.handleClaimEvent(mockEvent);

      expect(result).toMatchObject({
        status: "ERROR",
        reason: "Alias already claimed",
      });
    });
  });

  describe("deleteAlias", () => {
    it("should delete existing alias with correct admin secret key", async () => {
      const mockClaim = {
        alias: "testalias",
        pubkey: "testpubkey",
        claimed: 1,
      };
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        get: vi.fn().mockReturnValue(mockClaim),
      } as any);

      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        run: vi.fn(),
      } as any);

      const result = await handler.deleteAlias(
        "testalias",
        TEST_ADMIN_SECRET_KEY,
      );

      expect(result).toEqual({
        status: "OK",
        message: "Alias deleted successfully",
      });
      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM claims"),
      );
    });

    it("should return error for incorrect admin secret key", async () => {
      const result = await handler.deleteAlias("testalias", "wrong-key");

      expect(result).toMatchObject({
        status: "ERROR",
        reason: "Invalid admin secret key",
      });
    });

    it("should return error if alias not found", async () => {
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        get: vi.fn().mockReturnValue(null),
      } as any);

      const result = await handler.deleteAlias(
        "unknownalias",
        TEST_ADMIN_SECRET_KEY,
      );

      expect(result).toMatchObject({
        status: "ERROR",
        reason: "Alias not found",
      });
    });
  });

  describe("pollMintQuotes", () => {
    it("should poll and mint tokens for paid quotes", async () => {
      const mockPending = [
        {
          id: "testpayment",
          quote_id: "testquote",
          amount: 1000,
          alias: "testalias",
        },
      ];
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        all: vi.fn().mockReturnValue(mockPending),
      } as any);

      vi.mocked(mockMintClient.checkMintQuote).mockResolvedValueOnce({
        paid: true,
        expiry: Math.floor(Date.now() / 1000) + 3600,
      });

      vi.mocked(mockMintClient.mintTokens).mockResolvedValueOnce([
        { amount: 1000, C: "mockC", id: "mockid", secret: "mocksecret" },
      ]);

      vi.mocked(mockTokenDelivery.deliverTokens).mockResolvedValueOnce({
        success: true,
        eventId: "mock-event-id",
      });

      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        run: vi.fn(),
      } as any);

      await handler.pollMintQuotes();

      expect(mockMintClient.checkMintQuote).toHaveBeenCalledWith("testquote");
      expect(mockMintClient.mintTokens).toHaveBeenCalledWith("testquote");
      expect(mockTokenDelivery.deliverTokens).toHaveBeenCalled();
    });

    it("should handle unpaid quotes without minting", async () => {
      const mockPending = [
        {
          id: "testpayment",
          quote_id: "testquote",
          amount: 1000,
          alias: "testalias",
        },
      ];
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        all: vi.fn().mockReturnValue(mockPending),
      } as any);

      vi.mocked(mockMintClient.checkMintQuote).mockResolvedValueOnce({
        paid: false,
        expiry: Math.floor(Date.now() / 1000) + 3600,
      });

      await handler.pollMintQuotes();

      expect(mockMintClient.mintTokens).not.toHaveBeenCalled();
    });

    it("should expire old unpaid quotes", async () => {
      const mockPending = [
        {
          id: "testpayment",
          quote_id: "testquote",
          amount: 1000,
          alias: "testalias",
          created_at: new Date(Date.now() - 3600000).toISOString(),
        },
      ];
      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        all: vi.fn().mockReturnValue(mockPending),
      } as any);

      vi.mocked(mockMintClient.checkMintQuote).mockResolvedValueOnce({
        paid: false,
        expiry: Math.floor(Date.now() / 1000) - 3600, // Expired
      });

      vi.mocked(mockDb.prepare).mockReturnValueOnce({
        run: vi.fn(),
      } as any);

      await handler.pollMintQuotes();

      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE payments SET status = 'expired'"),
      );
    });
  });
});
