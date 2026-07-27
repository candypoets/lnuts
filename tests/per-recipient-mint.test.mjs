import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools";
import {
  createClaimHandlers,
  createClaimQueries,
  createLnurlHandlers,
  createPaymentQueries,
  createPaymentPoller,
  createRouter,
  setupDatabase,
} from "../dist/index.js";

function createTestDatabase(t) {
  const directory = mkdtempSync(join(tmpdir(), "lnuts-test-"));
  const db = setupDatabase(join(directory, "lnuts.db"));

  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true });
  });

  return db;
}

test("each recipient's mint is used for its quote and payment", async (t) => {
  const db = createTestDatabase(t);
  const claims = createClaimQueries(db);
  const requestedMints = [];
  let quoteNumber = 0;

  claims.create({
    alias: "alice",
    pubkey: "a".repeat(64),
    mint_url: "https://mint-a.example",
    created_at: 1,
  });
  claims.create({
    alias: "bob",
    pubkey: "b".repeat(64),
    mint_url: "https://mint-b.example",
    created_at: 1,
  });

  const handlers = createLnurlHandlers({
    db,
    walletProvider: {
      async getWallet(mintUrl) {
        requestedMints.push(mintUrl);
        return {
          async createMintQuoteBolt11() {
            quoteNumber += 1;
            return {
              quote: `quote-${quoteNumber}`,
              request: `lnbc-${quoteNumber}`,
            };
          },
        };
      },
    },
    options: {
      domain: "example.com",
      baseUrl: "https://example.com",
    },
    servicePubkey: "c".repeat(64),
  });

  assert.equal((await handlers.handleCallback("alice", 1_000)).status, "success");
  assert.equal((await handlers.handleCallback("bob", 2_000)).status, "success");
  assert.deepEqual(requestedMints, [
    "https://mint-a.example",
    "https://mint-b.example",
  ]);

  const payments = createPaymentQueries(db);
  assert.equal(payments.getByAlias("alice")[0].mint_url, "https://mint-a.example");
  assert.equal(payments.getByAlias("bob")[0].mint_url, "https://mint-b.example");
});

test("a claim without a mint tag is rejected", async (t) => {
  const db = createTestDatabase(t);
  const secretKey = generateSecretKey();
  const event = finalizeEvent(
    {
      kind: 10020,
      pubkey: getPublicKey(secretKey),
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content: JSON.stringify({ alias: "alice" }),
    },
    secretKey,
  );

  const handlers = createClaimHandlers({
    db,
    options: { domain: "example.com" },
  });
  const result = await handlers.handleClaimEvent(event);

  assert.equal(result.status, "error");
  assert.match(result.reason, /mint URL must be specified/);
  assert.equal(createClaimQueries(db).getByAlias("alice"), undefined);
});

test("polling mints proofs with the mint stored on the payment", async (t) => {
  const db = createTestDatabase(t);
  const claims = createClaimQueries(db);
  const payments = createPaymentQueries(db);
  const requestedMints = [];
  const mintedQuoteIds = [];

  claims.create({
    alias: "alice",
    pubkey: "a".repeat(64),
    mint_url: "https://new-preference.example",
    relay_url: "wss://relay.example",
    created_at: 1,
  });
  payments.create({
    id: "original-quote",
    alias: "alice",
    invoice: "lnbc1",
    amount: 1_000,
    mint_url: "https://original-mint.example",
    recipient_pubkey: "a".repeat(64),
    mint_quote_id: "original-quote",
    status: "pending",
  });

  const poller = createPaymentPoller({
    db,
    walletProvider: {
      async getWallet(mintUrl) {
        requestedMints.push(mintUrl);
        return {
          async checkMintQuoteBolt11() {
            return { state: "PAID" };
          },
          async mintProofsBolt11(_amount, quoteId) {
            mintedQuoteIds.push(quoteId);
            return [
              {
                amount: 1,
                id: "keyset",
                secret: "secret",
                C: "02abcdef",
              },
            ];
          },
        };
      },
    },
  });

  await poller.pollOnce();

  assert.deepEqual(requestedMints, ["https://original-mint.example"]);
  assert.deepEqual(mintedQuoteIds, ["original-quote"]);
  assert.equal(payments.getById("original-quote").status, "minted");
});

test("GET /api/proofs returns proofs only to the NIP-98 signer", async (t) => {
  const db = createTestDatabase(t);
  const payments = createPaymentQueries(db);
  const ownerSecretKey = generateSecretKey();
  const ownerPubkey = getPublicKey(ownerSecretKey);
  const publicUrl = "https://example.com/api/proofs";

  createClaimQueries(db).create({
    alias: "alice",
    pubkey: ownerPubkey,
    mint_url: "https://mint.example",
    created_at: 1,
  });
  payments.create({
    id: "payment-1",
    alias: "alice",
    invoice: "lnbc1",
    amount: 1_000,
    mint_url: "https://mint.example",
    recipient_pubkey: ownerPubkey,
    mint_quote_id: "quote-1",
    status: "minted",
  });
  const token = {
    token: [
      {
        mint: "https://mint.example",
        proofs: [{ amount: 1, id: "keyset", secret: "secret", C: "02abcdef" }],
      },
    ],
  };
  payments.updateStatus("payment-1", "minted", JSON.stringify(token));

  const router = createRouter({
    db,
    walletProvider: { async getWallet() {} },
    options: {
      domain: "example.com",
      baseUrl: "https://example.com",
      debugUi: false,
      nostrRelays: [],
    },
    servicePubkey: "c".repeat(64),
  });

  async function requestProofs(
    secretKey,
    requestUrl = publicUrl,
    signedUrl = requestUrl,
  ) {
    const authEvent = finalizeEvent(
      {
        kind: 27235,
        pubkey: getPublicKey(secretKey),
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["u", signedUrl],
          ["method", "GET"],
        ],
        content: "",
      },
      secretKey,
    );
    const request = new Request(requestUrl, {
      headers: {
        Authorization:
          `Nostr ${Buffer.from(JSON.stringify(authEvent)).toString("base64")}`,
      },
    });

    return router({
      event: { url: new URL(requestUrl), request },
      resolve: async () => new Response(null, { status: 404 }),
    });
  }

  const ownerResponse = await requestProofs(ownerSecretKey);
  assert.equal(ownerResponse.status, 200);
  const ownerBody = await ownerResponse.json();
  assert.equal(ownerBody.data.proofs.length, 1);
  assert.equal(ownerBody.data.proofs[0].paymentId, "payment-1");
  assert.deepEqual(ownerBody.data.proofs[0].token, token);
  assert.equal(typeof ownerBody.data.receivedThrough, "number");

  const incrementalUrl =
    `${publicUrl}?since=${ownerBody.data.receivedThrough}`;
  const incrementalResponse = await requestProofs(
    ownerSecretKey,
    incrementalUrl,
  );
  assert.equal(incrementalResponse.status, 200);
  const incrementalBody = await incrementalResponse.json();
  assert.equal(incrementalBody.data.proofs.length, 1);
  assert.equal(incrementalBody.data.proofs[0].paymentId, "payment-1");

  const strangerResponse = await requestProofs(generateSecretKey());
  assert.equal(strangerResponse.status, 200);
  assert.deepEqual((await strangerResponse.json()).data.proofs, []);

  const badUrlResponse = await requestProofs(
    ownerSecretKey,
    publicUrl,
    "https://example.com/api/not-proofs",
  );
  assert.equal(badUrlResponse.status, 401);
});

test("existing payments are migrated with a recipient ownership snapshot", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "lnuts-migration-test-"));
  const dbPath = join(directory, "lnuts.db");
  const oldDb = new Database(dbPath);
  oldDb.exec(`
    CREATE TABLE claims (
      alias TEXT PRIMARY KEY,
      pubkey TEXT NOT NULL,
      mint_url TEXT NOT NULL,
      relay_url TEXT,
      p2pk_pubkey TEXT,
      created_at INTEGER NOT NULL,
      claimed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE payments (
      id TEXT PRIMARY KEY,
      alias TEXT NOT NULL,
      invoice TEXT NOT NULL,
      amount INTEGER NOT NULL,
      status TEXT DEFAULT 'pending',
      mint_url TEXT NOT NULL,
      payment_hash TEXT,
      mint_quote_id TEXT,
      token_json TEXT,
      failure_reason TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO claims (alias, pubkey, mint_url, created_at)
    VALUES ('alice', '${"a".repeat(64)}', 'https://mint.example', 1);
    INSERT INTO payments (id, alias, invoice, amount, status, mint_url)
    VALUES ('payment-1', 'alice', 'lnbc1', 1000, 'minted', 'https://mint.example');
  `);
  oldDb.close();

  const migratedDb = setupDatabase(dbPath);
  t.after(() => {
    migratedDb.close();
    rmSync(directory, { recursive: true });
  });

  assert.equal(
    createPaymentQueries(migratedDb).getById("payment-1").recipient_pubkey,
    "a".repeat(64),
  );
});
