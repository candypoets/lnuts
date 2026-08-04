import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { bech32 } from "@scure/base";
import { OutputData } from "@cashu/cashu-ts";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  verifyEvent,
} from "nostr-tools";
import {
  createClaimHandlers,
  createClaimQueries,
  createLnurlHandlers,
  createPaymentQueries,
  createPaymentPoller,
  createRouter,
  createZapSigner,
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
      Authorization: `Nostr ${Buffer.from(JSON.stringify(authEvent)).toString("base64")}`,
      ...(serializedBody === undefined
        ? {}
        : { "Content-Type": "application/json" }),
    },
  });
}

function createZapRequest(
  senderSecretKey,
  recipientPubkey,
  amount,
  relays = ["wss://relay.example"],
  extraTags = [],
) {
  return finalizeEvent(
    {
      kind: 9734,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ["p", recipientPubkey],
        ["amount", String(amount)],
        ["relays", ...relays],
        ...extraTags,
      ],
      content: "Zap!",
    },
    senderSecretKey,
  );
}

function createTestInvoice(amountMillisats, description) {
  assert.equal(amountMillisats % 100, 0);
  let timestamp = Math.floor(Date.now() / 1_000);
  const data = Array(7);
  for (let index = data.length - 1; index >= 0; index -= 1) {
    data[index] = timestamp & 31;
    timestamp = Math.floor(timestamp / 32);
  }
  const descriptionWords = bech32.toWords(
    new TextEncoder().encode(description),
  );
  data.push(
    13,
    descriptionWords.length >> 5,
    descriptionWords.length & 31,
    ...descriptionWords,
    ...Array(104).fill(0),
  );
  return bech32.encode(`lnbc${amountMillisats / 100}n`, data, 10_000);
}

function createMintPreview(quote, amount = 1) {
  const blindedMessage = {
    amount,
    B_: `02${"1".repeat(64)}`,
    id: "keyset",
  };
  return {
    method: "bolt11",
    payload: {
      quote,
      outputs: [blindedMessage],
    },
    outputData: [
      {
        blindedMessage,
        blindingFactor: 1n,
        secret: new TextEncoder().encode("prepared secret"),
        toProof() {
          throw new Error("not used by the wallet mock");
        },
      },
    ],
    keysetId: "keyset",
    quote,
  };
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

  assert.equal(
    (await handlers.handleCallback("alice", 1_000)).status,
    "success",
  );
  assert.equal((await handlers.handleCallback("bob", 2_000)).status, "success");
  assert.deepEqual(requestedMints, [
    "https://mint-a.example",
    "https://mint-b.example",
  ]);

  const payments = createPaymentQueries(db);
  assert.equal(
    payments.getByAlias("alice")[0].mint_url,
    "https://mint-a.example",
  );
  assert.equal(
    payments.getByAlias("bob")[0].mint_url,
    "https://mint-b.example",
  );
  assert.equal(
    payments.getByAlias("alice")[0].mint_quote_expiry,
    2_000_000_001,
  );
});

test("LNURL discovery advertises NIP-57 only when a zap signer is configured", async (t) => {
  const db = createTestDatabase(t);
  const recipientPubkey = getPublicKey(generateSecretKey());
  const zapPubkey = getPublicKey(generateSecretKey());
  createClaimQueries(db).create({
    alias: "alice",
    pubkey: recipientPubkey,
    mint_url: "https://mint.example",
    created_at: 1,
  });

  const dependencies = {
    db,
    walletProvider: { async getWallet() {} },
    options: {
      domain: "example.com",
      baseUrl: "https://example.com",
    },
  };
  const ordinaryResult =
    await createLnurlHandlers(dependencies).handlePayRequest("alice");
  assert.equal(ordinaryResult.data.allowsNostr, false);
  assert.equal("nostrPubkey" in ordinaryResult.data, false);

  const zapResult = await createLnurlHandlers({
    ...dependencies,
    zapPubkey,
  }).handlePayRequest("alice");
  assert.equal(zapResult.data.allowsNostr, true);
  assert.equal(zapResult.data.nostrPubkey, zapPubkey);
});

test("a valid NIP-57 request asks the mint for a description hash", async (t) => {
  const db = createTestDatabase(t);
  const recipientPubkey = getPublicKey(generateSecretKey());
  const senderSecretKey = generateSecretKey();
  const zapPubkey = getPublicKey(generateSecretKey());
  const descriptions = [];
  createClaimQueries(db).create({
    alias: "alice",
    pubkey: recipientPubkey,
    mint_url: "https://mint.example",
    created_at: 1,
  });

  const handlers = createLnurlHandlers({
    db,
    walletProvider: {
      async getWallet() {
        return {
          mint: {
            async createMintQuoteBolt11(payload) {
              assert.deepEqual(payload, {
                amount: 21,
                unit: "sat",
                description: rawZapRequest,
                description_hash: true,
              });
              descriptions.push(payload.description);
              return {
                quote: "zap-quote",
                request: createTestInvoice(
                  payload.amount * 1_000,
                  payload.description,
                ),
                expiry: null,
              };
            },
          },
        };
      },
    },
    options: {
      domain: "example.com",
      baseUrl: "https://example.com",
    },
    zapPubkey,
  });
  const zapRequest = createZapRequest(
    senderSecretKey,
    recipientPubkey,
    21_000,
    ["wss://relay.one", "wss://relay.two"],
  );
  const rawZapRequest = JSON.stringify(zapRequest);

  const result = await handlers.handleCallback(
    "alice",
    21_000,
    undefined,
    rawZapRequest,
  );

  assert.equal(result.status, "success");
  assert.deepEqual(descriptions, [rawZapRequest]);
  const payment = createPaymentQueries(db).getById(
    createHash("sha256").update("https://mint.example:zap-quote").digest("hex"),
  );
  assert.equal(payment.zap_request_json, rawZapRequest);
  assert.deepEqual(JSON.parse(payment.zap_relays_json), [
    "wss://relay.one",
    "wss://relay.two",
  ]);
  assert.equal(payment.zap_signer_pubkey, zapPubkey);
  const now = Math.floor(Date.now() / 1_000);
  assert.ok(payment.mint_quote_expiry > now);
  assert.ok(payment.mint_quote_expiry <= now + 3_600);
});

test("a zap invoice that does not commit to the request is rejected", async (t) => {
  const db = createTestDatabase(t);
  const recipientPubkey = getPublicKey(generateSecretKey());
  const zapPubkey = getPublicKey(generateSecretKey());
  createClaimQueries(db).create({
    alias: "alice",
    pubkey: recipientPubkey,
    mint_url: "https://mint.example",
    created_at: 1,
  });

  const handlers = createLnurlHandlers({
    db,
    walletProvider: {
      async getWallet() {
        return {
          mint: {
            async createMintQuoteBolt11() {
              return {
                quote: "bad-zap-quote",
                request: createTestInvoice(1_000, "not the zap request"),
                expiry: 2_000_000_000,
              };
            },
          },
        };
      },
    },
    options: {
      domain: "example.com",
      baseUrl: "https://example.com",
    },
    zapPubkey,
  });
  const zapRequest = createZapRequest(
    generateSecretKey(),
    recipientPubkey,
    1_000,
  );

  const result = await handlers.handleCallback(
    "alice",
    1_000,
    undefined,
    JSON.stringify(zapRequest),
  );

  assert.equal(result.status, "error");
  assert.match(result.reason, /does not commit/);
  assert.equal(createPaymentQueries(db).getPending().length, 0);
});

test("invalid NIP-57 requests are rejected before creating an invoice", async (t) => {
  const db = createTestDatabase(t);
  const recipientPubkey = getPublicKey(generateSecretKey());
  const senderSecretKey = generateSecretKey();
  const zapPubkey = getPublicKey(generateSecretKey());
  let quoteRequests = 0;
  createClaimQueries(db).create({
    alias: "alice",
    pubkey: recipientPubkey,
    mint_url: "https://mint.example",
    created_at: 1,
  });
  const handlers = createLnurlHandlers({
    db,
    walletProvider: {
      async getWallet() {
        quoteRequests += 1;
      },
    },
    options: {
      domain: "example.com",
      baseUrl: "https://example.com",
    },
    zapPubkey,
  });
  const wrongRecipientRequest = createZapRequest(
    senderSecretKey,
    getPublicKey(generateSecretKey()),
    1_000,
  );

  const result = await handlers.handleCallback(
    "alice",
    1_000,
    undefined,
    JSON.stringify(wrongRecipientRequest),
  );

  assert.equal(result.status, "error");
  assert.match(result.reason, /p tag for this recipient/);
  assert.equal(quoteRequests, 0);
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
  const request = constructClaimRequest("alice", "https://mint.example");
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
          async prepareMint(_method, amount, quoteId, _options, condition) {
            mintConditions.push(condition);
            return createMintPreview(quoteId, amount);
          },
          async completeMint(preview) {
            mintedQuoteIds.push(preview.quote);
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

test("paid zaps publish a durable kind 9735 receipt and retry unchanged", async (t) => {
  const db = createTestDatabase(t);
  const payments = createPaymentQueries(db);
  const recipientPubkey = getPublicKey(generateSecretKey());
  const senderSecretKey = generateSecretKey();
  const zapSigner = createZapSigner(
    Buffer.from(generateSecretKey()).toString("hex"),
  );
  const zapRequest = createZapRequest(
    senderSecretKey,
    recipientPubkey,
    1_000,
    ["wss://relay.one", "wss://relay.two"],
    [
      ["e", "e".repeat(64)],
      ["k", "1"],
    ],
  );
  const zapRequestJson = JSON.stringify(zapRequest);
  let mintCalls = 0;
  let publishCalls = 0;
  const publishedEvents = [];

  payments.create({
    id: "zap-quote",
    alias: "alice",
    invoice: "lnbc-zap",
    amount: 1_000,
    mint_url: "https://mint.example",
    recipient_pubkey: recipientPubkey,
    mint_quote_id: "zap-quote",
    status: "pending",
    zap_request_json: zapRequestJson,
    zap_relays_json: JSON.stringify(["wss://relay.one", "wss://relay.two"]),
    zap_signer_pubkey: zapSigner.publicKey,
  });

  const poller = createPaymentPoller({
    db,
    zapSigner,
    walletProvider: {
      async getWallet() {
        return {
          async checkMintQuoteBolt11() {
            return { state: "PAID" };
          },
          async prepareMint(_method, amount, quoteId) {
            return createMintPreview(quoteId, amount);
          },
          async completeMint() {
            mintCalls += 1;
            return [];
          },
        };
      },
    },
    async publishZapReceipt(relays, event) {
      publishCalls += 1;
      publishedEvents.push({ relays, event });
      if (publishCalls === 1) {
        throw new Error("relay temporarily unavailable");
      }
    },
  });

  await poller.pollOnce();

  const firstAttempt = payments.getById("zap-quote");
  assert.equal(firstAttempt.status, "minted");
  assert.equal(firstAttempt.zap_receipt_published_at, null);
  assert.ok(firstAttempt.zap_receipt_json);
  const storedReceipt = JSON.parse(firstAttempt.zap_receipt_json);
  assert.equal(storedReceipt.kind, 9735);
  assert.equal(storedReceipt.pubkey, zapSigner.publicKey);
  assert.equal(verifyEvent(storedReceipt), true);
  assert.deepEqual(
    storedReceipt.tags.find((tag) => tag[0] === "p"),
    ["p", recipientPubkey],
  );
  assert.deepEqual(
    storedReceipt.tags.find((tag) => tag[0] === "P"),
    ["P", getPublicKey(senderSecretKey)],
  );
  assert.deepEqual(
    storedReceipt.tags.find((tag) => tag[0] === "bolt11"),
    ["bolt11", "lnbc-zap"],
  );
  assert.deepEqual(
    storedReceipt.tags.find((tag) => tag[0] === "description"),
    ["description", zapRequestJson],
  );

  await poller.pollOnce();

  const secondAttempt = payments.getById("zap-quote");
  assert.equal(mintCalls, 1);
  assert.equal(publishCalls, 2);
  assert.deepEqual(publishedEvents[0].relays, [
    "wss://relay.one",
    "wss://relay.two",
  ]);
  assert.equal(publishedEvents[0].event.id, publishedEvents[1].event.id);
  assert.ok(secondAttempt.zap_receipt_published_at);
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
          async prepareMint(_method, amount, quoteId) {
            return createMintPreview(quoteId, amount);
          },
          async completeMint() {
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

test("an issued quote resumes the persisted mint after a lost response and restart", async (t) => {
  const db = createTestDatabase(t);
  const payments = createPaymentQueries(db);
  payments.create({
    id: "ambiguous-quote",
    alias: "alice",
    invoice: "lnbc1",
    amount: 2_000,
    mint_url: "https://mint.example",
    recipient_pubkey: "a".repeat(64),
    mint_quote_id: "ambiguous-quote",
    mint_quote_expiry: Math.floor(Date.now() / 1000) + 300,
    status: "pending",
  });

  let quoteChecks = 0;
  let prepareCalls = 0;
  let completeCalls = 0;
  const completedPayloads = [];
  const wallet = {
    async checkMintQuoteBolt11() {
      quoteChecks += 1;
      return { state: quoteChecks === 1 ? "PAID" : "ISSUED" };
    },
    async prepareMint(_method, amount, quoteId) {
      prepareCalls += 1;
      return createMintPreview(quoteId, amount);
    },
    async completeMint(preview) {
      completeCalls += 1;
      completedPayloads.push(JSON.stringify(preview.payload));
      if (completeCalls === 1) {
        throw new Error("mint issued proofs but the response was lost");
      }
      assert.ok(preview.outputData[0] instanceof OutputData);
      return [
        {
          amount: 2,
          id: "keyset",
          secret: "prepared secret",
          C: "02abcdef",
        },
      ];
    },
  };
  const walletProvider = {
    async getWallet() {
      return wallet;
    },
  };

  const firstPoller = createPaymentPoller({ db, walletProvider });
  await firstPoller.pollOnce();

  const interrupted = payments.getById("ambiguous-quote");
  assert.equal(interrupted.status, "pending");
  assert.ok(interrupted.mint_preview_json);

  // A new poller represents a process restart. The mint now reports that the
  // quote was already issued, so recovery must reuse the stored outputs.
  const restartedPoller = createPaymentPoller({ db, walletProvider });
  await restartedPoller.pollOnce();

  const recovered = payments.getById("ambiguous-quote");
  assert.equal(recovered.status, "minted");
  assert.equal(recovered.mint_preview_json, null);
  assert.equal(prepareCalls, 1);
  assert.equal(completeCalls, 2);
  assert.equal(completedPayloads[0], completedPayloads[1]);
  assert.equal(JSON.parse(recovered.token_json).token[0].proofs[0].amount, 2);
});

test("an issued legacy quote without prepared mint state fails explicitly", async (t) => {
  const db = createTestDatabase(t);
  const payments = createPaymentQueries(db);
  payments.create({
    id: "legacy-issued-quote",
    alias: "alice",
    invoice: "lnbc1",
    amount: 1_000,
    mint_url: "https://mint.example",
    recipient_pubkey: "a".repeat(64),
    mint_quote_id: "legacy-issued-quote",
    status: "pending",
  });
  const poller = createPaymentPoller({
    db,
    walletProvider: {
      async getWallet() {
        return {
          async checkMintQuoteBolt11() {
            return { state: "ISSUED" };
          },
        };
      },
    },
  });

  await poller.pollOnce();

  const payment = payments.getById("legacy-issued-quote");
  assert.equal(payment.status, "failed");
  assert.match(payment.failure_reason, /without recoverable mint state/);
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
        Authorization: `Nostr ${Buffer.from(JSON.stringify(authEvent)).toString("base64")}`,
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

  const incrementalUrl = `${publicUrl}?since=${ownerBody.data.receivedThrough}`;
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
  assert.ok(
    migratedDb
      .prepare("PRAGMA table_info(payments)")
      .all()
      .some((column) => column.name === "mint_preview_json"),
  );
});
