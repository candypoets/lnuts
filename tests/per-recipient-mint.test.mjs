import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
  LnutsHandler,
  setupDatabase,
} from "../dist/index.js";
import {
  constructClaimAuthorizationEvent,
  constructClaimRequest,
} from "../dist/utils.js";

function createTestDatabase(t) {
  const directory = mkdtempSync(join(tmpdir(), "lnuts-test-"));
  const db = setupDatabase(join(directory, "lnuts.db"));

  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true });
  });

  return db;
}

function createNip98Request(
  url,
  method,
  secretKey,
  body,
  createdAt = Math.floor(Date.now() / 1000),
) {
  const serializedBody =
    body === undefined
      ? undefined
      : typeof body === "string"
        ? body
        : JSON.stringify(body);
  const tags = [
    ["u", url],
    ["method", method],
  ];
  if (serializedBody !== undefined) {
    tags.push([
      "payload",
      createHash("sha256").update(serializedBody).digest("hex"),
    ]);
  }
  const authEvent = finalizeEvent(
    {
      kind: 27235,
      pubkey: getPublicKey(secretKey),
      created_at: createdAt,
      tags,
      content: "",
    },
    secretKey,
  );

  return new Request(url, {
    method,
    body: serializedBody,
    headers: {
      Authorization:
        `Nostr ${Buffer.from(JSON.stringify(authEvent)).toString("base64")}`,
      ...(serializedBody === undefined
        ? {}
        : { "Content-Type": "application/json" }),
    },
  });
}

test("handler does not require a service signing key", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "lnuts-handler-test-"));
  const handler = new LnutsHandler({
    dbPath: join(directory, "lnuts.db"),
    domain: "example.com",
    baseUrl: "https://example.com",
    autoStart: false,
  });

  t.after(() => {
    handler.db.close();
    rmSync(directory, { recursive: true });
  });

  assert.equal(handler.options.domain, "example.com");
  assert.equal("servicePubkey" in handler, false);
});

test("handler rejects a base URL without an HTTP scheme", () => {
  assert.throws(
    () =>
      new LnutsHandler({
        baseUrl: "befree:5173",
        autoStart: false,
      }),
    {
      message:
        'Invalid LNUTS_BASE_URL "befree:5173": expected an absolute http(s) URL including its scheme, for example "http://befree:5173"',
    },
  );
});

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
              expiry: 2_000_000_000 + quoteNumber,
            };
          },
        };
      },
    },
    options: {
      domain: "example.com",
      baseUrl: "https://example.com",
    },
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
  assert.equal(
    payments.getByAlias("alice")[0].mint_quote_expiry,
    2_000_000_001,
  );
});

test("a claim without a mint URL is rejected", async (t) => {
  const db = createTestDatabase(t);
  const secretKey = generateSecretKey();
  const handlers = createClaimHandlers({
    db,
    options: { domain: "example.com" },
  });
  const result = await handlers.handleClaimRequest(
    getPublicKey(secretKey),
    { alias: "alice" },
    Math.floor(Date.now() / 1000),
  );

  assert.equal(result.status, "error");
  assert.match(result.reason, /mintUrl/);
  assert.equal(createClaimQueries(db).getByAlias("alice"), undefined);
});

test("POST /api/claims requires NIP-98 auth bound to the JSON payload", async (t) => {
  const db = createTestDatabase(t);
  const secretKey = generateSecretKey();
  const url = "https://example.com/api/claims";
  const router = createRouter({
    db,
    walletProvider: { async getWallet() {} },
    options: {
      domain: "example.com",
      baseUrl: "https://example.com",
      debugUi: false,
      nostrRelays: [],
    },
  });
  const body = {
    alias: "alice",
    mintUrl: "https://mint.example",
  };
  const validRequest = createNip98Request(url, "POST", secretKey, body);
  const validResponse = await router({
    event: { url: new URL(url), request: validRequest },
    resolve: async () => new Response(null, { status: 404 }),
  });

  assert.equal(validResponse.status, 200);
  assert.equal(
    createClaimQueries(db).getByAlias("alice").pubkey,
    getPublicKey(secretKey),
  );

  const signedRequest = createNip98Request(url, "POST", secretKey, body);
  const tamperedRequest = new Request(url, {
    method: "POST",
    headers: signedRequest.headers,
    body: JSON.stringify({ ...body, alias: "mallory" }),
  });
  const tamperedResponse = await router({
    event: { url: new URL(url), request: tamperedRequest },
    resolve: async () => new Response(null, { status: 404 }),
  });

  assert.equal(tamperedResponse.status, 401);

  const invalidJsonResponse = await router({
    event: {
      url: new URL(url),
      request: createNip98Request(url, "POST", secretKey, '{"alias":'),
    },
    resolve: async () => new Response(null, { status: 404 }),
  });
  assert.equal(invalidJsonResponse.status, 400);
  assert.match(
    (await invalidJsonResponse.json()).reason,
    /^Invalid JSON request body: .*received 9 bytes; content-type application\/json/,
  );
});

test("claim utilities create a payload-bound NIP-98 event", async () => {
  const secretKey = generateSecretKey();
  const pubkey = getPublicKey(secretKey);
  const url = "https://example.com/api/claims";
  const request = constructClaimRequest(
    "alice",
    "https://mint.example",
  );
  const event = await constructClaimAuthorizationEvent(request, pubkey, url);
  const payloadHash = createHash("sha256")
    .update(JSON.stringify(request))
    .digest("hex");

  assert.equal(event.kind, 27235);
  assert.deepEqual(event.tags, [
    ["u", url],
    ["method", "POST"],
    ["payload", payloadHash],
  ]);
});

test("a newer signed claim changes the pubkey's only active handle", async (t) => {
  const db = createTestDatabase(t);
  const secretKey = generateSecretKey();
  const pubkey = getPublicKey(secretKey);
  const claims = createClaimQueries(db);
  const payments = createPaymentQueries(db);
  const handlers = createClaimHandlers({
    db,
    options: { domain: "example.com" },
  });
  const createdAt = Math.floor(Date.now() / 1000);

  assert.equal(
    (
      await handlers.handleClaimRequest(
        pubkey,
        { alias: "alice", mintUrl: "https://mint.example" },
        createdAt,
      )
    ).status,
    "success",
  );
  payments.create({
    id: "alice-payment",
    alias: "alice",
    invoice: "lnbc1",
    amount: 1_000,
    mint_url: "https://mint.example",
    recipient_pubkey: pubkey,
    mint_quote_id: "quote-1",
    status: "pending",
  });

  const renameResult = await handlers.handleClaimRequest(
    pubkey,
    { alias: "bob", mintUrl: "https://mint.example" },
    createdAt + 1,
  );

  assert.equal(renameResult.status, "success");
  assert.equal(claims.getByAlias("alice"), undefined);
  assert.equal(claims.getByAlias("bob").pubkey, pubkey);
  assert.equal(claims.getByPubkey(pubkey).length, 1);
  assert.equal(payments.getById("alice-payment").alias, "alice");

  const replayResult = await handlers.handleClaimRequest(
    pubkey,
    { alias: "alice", mintUrl: "https://mint.example" },
    createdAt,
  );
  assert.equal(replayResult.status, "error");
  assert.match(replayResult.reason, /newer/);
});

test("polling mints proofs with the mint stored on the payment", async (t) => {
  const db = createTestDatabase(t);
  const claims = createClaimQueries(db);
  const payments = createPaymentQueries(db);
  const requestedMints = [];
  const mintedQuoteIds = [];
  const mintConditions = [];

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
          async mintProofsBolt11(_amount, quoteId, _options, condition) {
            mintedQuoteIds.push(quoteId);
            mintConditions.push(condition);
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
  assert.deepEqual(mintConditions, [
    {
      type: "p2pk",
      options: { pubkey: `02${"a".repeat(64)}` },
    },
  ]);
  assert.equal(payments.getById("original-quote").status, "minted");
});

test("an unpaid quote is polled through its mint expiry and then expires", async (t) => {
  const db = createTestDatabase(t);
  const payments = createPaymentQueries(db);
  const expiry = Math.floor(Date.now() / 1000) - 1;
  payments.create({
    id: "expired-quote",
    alias: "alice",
    invoice: "lnbc1",
    amount: 1_000,
    mint_url: "https://mint.example",
    recipient_pubkey: "a".repeat(64),
    mint_quote_id: "expired-quote",
    mint_quote_expiry: expiry,
    status: "pending",
  });
  const poller = createPaymentPoller({
    db,
    walletProvider: {
      async getWallet() {
        return {
          async checkMintQuoteBolt11() {
            return { state: "UNPAID", expiry };
          },
        };
      },
    },
  });

  await poller.pollOnce();

  assert.equal(payments.getById("expired-quote").status, "expired");
});

test("a quote reported paid at its expiry is still minted", async (t) => {
  const db = createTestDatabase(t);
  const payments = createPaymentQueries(db);
  const expiry = Math.floor(Date.now() / 1000);
  payments.create({
    id: "paid-at-expiry",
    alias: "alice",
    invoice: "lnbc1",
    amount: 1_000,
    mint_url: "https://mint.example",
    recipient_pubkey: "a".repeat(64),
    mint_quote_id: "paid-at-expiry",
    mint_quote_expiry: expiry,
    status: "pending",
  });
  const poller = createPaymentPoller({
    db,
    walletProvider: {
      async getWallet() {
        return {
          async checkMintQuoteBolt11() {
            return { state: "PAID", expiry };
          },
          async mintProofsBolt11() {
            return [];
          },
        };
      },
    },
  });

  await poller.pollOnce();

  assert.equal(payments.getById("paid-at-expiry").status, "minted");
});

test("transient mint errors leave quotes pending for retry", async (t) => {
  const db = createTestDatabase(t);
  const payments = createPaymentQueries(db);
  payments.create({
    id: "retryable-quote",
    alias: "alice",
    invoice: "lnbc1",
    amount: 1_000,
    mint_url: "https://mint.example",
    recipient_pubkey: "a".repeat(64),
    mint_quote_id: "retryable-quote",
    mint_quote_expiry: Math.floor(Date.now() / 1000) + 300,
    status: "pending",
  });
  const poller = createPaymentPoller({
    db,
    walletProvider: {
      async getWallet() {
        throw new Error("temporary network failure");
      },
    },
  });

  await poller.pollOnce();

  assert.equal(payments.getById("retryable-quote").status, "pending");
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
  assert.equal(
    (await badUrlResponse.json()).reason,
    'NIP-98 URL mismatch: lnuts expected "https://example.com/api/proofs", but the event signed "https://example.com/api/not-proofs"',
  );
});

test("DELETE /api/claims/:alias removes the handle but preserves proofs", async (t) => {
  const db = createTestDatabase(t);
  const secretKey = generateSecretKey();
  const pubkey = getPublicKey(secretKey);
  const claims = createClaimQueries(db);
  const payments = createPaymentQueries(db);
  const deleteUrl = "https://example.com/api/claims/alice";

  claims.create({
    alias: "alice",
    pubkey,
    mint_url: "https://mint.example",
    created_at: 1,
  });
  payments.create({
    id: "payment-1",
    alias: "alice",
    invoice: "lnbc1",
    amount: 1_000,
    mint_url: "https://mint.example",
    recipient_pubkey: pubkey,
    mint_quote_id: "quote-1",
    status: "minted",
  });
  payments.updateStatus(
    "payment-1",
    "minted",
    JSON.stringify({
      token: [{ mint: "https://mint.example", proofs: [] }],
    }),
  );

  const router = createRouter({
    db,
    walletProvider: { async getWallet() {} },
    options: {
      domain: "example.com",
      baseUrl: "https://example.com",
      debugUi: false,
      nostrRelays: [],
    },
  });
  const request = createNip98Request(deleteUrl, "DELETE", secretKey);
  const response = await router({
    event: { url: new URL(deleteUrl), request },
    resolve: async () => new Response(null, { status: 404 }),
  });

  assert.equal(response.status, 200);
  assert.equal(claims.getByAlias("alice"), undefined);
  assert.equal(payments.getProofsByRecipient(pubkey, 0, Date.now()).length, 1);

  const claimHandlers = createClaimHandlers({
    db,
    options: { domain: "example.com" },
  });
  const replayResult = await claimHandlers.handleClaimRequest(
    pubkey,
    { alias: "alice", mintUrl: "https://mint.example" },
    1,
  );
  assert.equal(replayResult.status, "error");
  assert.match(replayResult.reason, /newer than the last handle deletion/);

  const newClaimResult = await claimHandlers.handleClaimRequest(
    pubkey,
    { alias: "bob", mintUrl: "https://mint.example" },
    Math.floor(Date.now() / 1000) + 1,
  );
  assert.equal(newClaimResult.status, "success");
  assert.equal(claims.getByAlias("bob").pubkey, pubkey);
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
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (alias) REFERENCES claims(alias)
    );
    INSERT INTO claims (alias, pubkey, mint_url, created_at)
    VALUES ('alice', '${"a".repeat(64)}', 'https://mint.example', 1);
    INSERT INTO claims (alias, pubkey, mint_url, created_at)
    VALUES ('bob', '${"a".repeat(64)}', 'https://mint.example', 2);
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
  assert.equal(
    createPaymentQueries(migratedDb).getById("payment-1").locking_pubkey,
    "a".repeat(64),
  );
  assert.equal(createClaimQueries(migratedDb).getByAlias("alice"), undefined);
  assert.equal(
    createClaimQueries(migratedDb).getByAlias("bob").pubkey,
    "a".repeat(64),
  );
  assert.equal(
    migratedDb.prepare("PRAGMA foreign_key_list(payments)").all().length,
    0,
  );
});
