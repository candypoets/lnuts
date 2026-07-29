import { createHash } from "node:crypto";
import { decode } from "light-bolt11-decoder";
import {
  finalizeEvent,
  getPublicKey,
  nip19,
  verifyEvent,
  type Event,
  type VerifiedEvent,
} from "nostr-tools";

const HEX_32_BYTES = /^[0-9a-f]{64}$/;
const MAX_ZAP_RELAYS = 10;

export interface ZapSigner {
  publicKey: string;
  secretKey: Uint8Array;
}

export interface ValidatedZapRequest {
  event: VerifiedEvent;
  raw: string;
  relays: string[];
}

export interface ValidatedZapInvoice {
  commitment: "description_hash" | "description";
  expiresAt: number;
}

export class ZapRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZapRequestError";
  }
}

type Bolt11Section = {
  name: string;
  value?: unknown;
};

type DecodedBolt11 = {
  sections: Bolt11Section[];
};

export function createZapSigner(secret: string): ZapSigner {
  let secretKey: Uint8Array;

  if (secret.startsWith("nsec1")) {
    try {
      const decoded = nip19.decode(secret);
      if (decoded.type !== "nsec") {
        throw new Error();
      }
      secretKey = decoded.data;
    } catch {
      throw new Error("LNUTS_ZAP_NSEC must be an nsec or 64-character hex key");
    }
  } else {
    if (!HEX_32_BYTES.test(secret.toLowerCase())) {
      throw new Error("LNUTS_ZAP_NSEC must be an nsec or 64-character hex key");
    }
    secretKey = Uint8Array.from(Buffer.from(secret, "hex"));
  }

  try {
    return {
      publicKey: getPublicKey(secretKey),
      secretKey,
    };
  } catch {
    throw new Error("LNUTS_ZAP_NSEC is not a valid secp256k1 secret key");
  }
}

export function validateZapRequest(
  raw: string,
  amount: number,
  recipientPubkey: string,
  zapSignerPubkey: string,
): ValidatedZapRequest {
  let event: Event;
  try {
    event = JSON.parse(raw) as Event;
  } catch {
    throw new ZapRequestError("Invalid NIP-57 zap request JSON");
  }

  if (!event || typeof event !== "object" || event.kind !== 9734) {
    throw new ZapRequestError("NIP-57 zap request must be a kind 9734 event");
  }
  let validSignature = false;
  try {
    validSignature = verifyEvent(event);
  } catch {
    validSignature = false;
  }
  if (!validSignature) {
    throw new ZapRequestError("NIP-57 zap request signature is invalid");
  }
  if (!Array.isArray(event.tags)) {
    throw new ZapRequestError("NIP-57 zap request must contain tags");
  }

  const pTags = tagsNamed(event, "p");
  if (
    pTags.length !== 1 ||
    !HEX_32_BYTES.test(pTags[0][1] || "") ||
    pTags[0][1] !== recipientPubkey
  ) {
    throw new ZapRequestError(
      "NIP-57 zap request must contain exactly one p tag for this recipient",
    );
  }

  const relayTags = tagsNamed(event, "relays");
  if (relayTags.length !== 1) {
    throw new ZapRequestError(
      "NIP-57 zap request must contain exactly one relays tag",
    );
  }
  const relays = [...new Set(relayTags[0].slice(1))];
  if (relays.length === 0 || relays.length > MAX_ZAP_RELAYS) {
    throw new ZapRequestError(
      `NIP-57 zap request must contain between 1 and ${MAX_ZAP_RELAYS} relays`,
    );
  }
  for (const relay of relays) {
    validateRelayUrl(relay);
  }

  const amountTags = tagsNamed(event, "amount");
  if (
    amountTags.length > 1 ||
    (amountTags.length === 1 && amountTags[0][1] !== String(amount))
  ) {
    throw new ZapRequestError(
      "NIP-57 zap request amount does not match the callback amount",
    );
  }

  const eTags = tagsNamed(event, "e");
  if (
    eTags.length > 1 ||
    (eTags.length === 1 && !HEX_32_BYTES.test(eTags[0][1] || ""))
  ) {
    throw new ZapRequestError("NIP-57 zap request has an invalid e tag");
  }

  const aTags = tagsNamed(event, "a");
  if (
    aTags.length > 1 ||
    (aTags.length === 1 && !/^\d+:[0-9a-f]{64}:.*$/.test(aTags[0][1] || ""))
  ) {
    throw new ZapRequestError("NIP-57 zap request has an invalid a tag");
  }

  const uppercasePTags = tagsNamed(event, "P");
  if (
    uppercasePTags.length > 1 ||
    (uppercasePTags.length === 1 && uppercasePTags[0][1] !== zapSignerPubkey)
  ) {
    throw new ZapRequestError("NIP-57 zap request has an invalid P tag");
  }

  return {
    event: event as VerifiedEvent,
    raw,
    relays,
  };
}

export function validateZapInvoice(
  invoice: string,
  zapRequest: string,
  amountMillisats: number,
): ValidatedZapInvoice {
  let decoded: DecodedBolt11;
  try {
    decoded = decode(invoice) as DecodedBolt11;
  } catch {
    throw new ZapRequestError("Mint returned an invalid Bolt11 invoice");
  }

  const amount = decoded.sections.find((section) => section.name === "amount");
  if (String(amount?.value) !== String(amountMillisats)) {
    throw new ZapRequestError(
      "Bolt11 invoice amount does not match the zap amount",
    );
  }

  const expectedHash = createHash("sha256").update(zapRequest).digest("hex");
  let commitment: ValidatedZapInvoice["commitment"];
  const descriptionHash = decoded.sections.find(
    (section) => section.name === "description_hash",
  );
  if (String(descriptionHash?.value).toLowerCase() === expectedHash) {
    commitment = "description_hash";
  } else {
    const description = decoded.sections.find(
      (section) => section.name === "description",
    );
    if (description?.value !== zapRequest) {
      throw new ZapRequestError(
        "Bolt11 invoice does not commit to the exact zap request",
      );
    }
    commitment = "description";
  }

  const timestamp = Number(
    decoded.sections.find((section) => section.name === "timestamp")?.value,
  );
  const expirySection = decoded.sections.find(
    (section) => section.name === "expiry",
  );
  const expirySeconds =
    expirySection === undefined ? 3_600 : Number(expirySection.value);
  const expiresAt = timestamp + expirySeconds;

  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    !Number.isSafeInteger(expirySeconds) ||
    expirySeconds <= 0 ||
    !Number.isSafeInteger(expiresAt)
  ) {
    throw new ZapRequestError("Bolt11 invoice has an invalid expiry");
  }

  return { commitment, expiresAt };
}

export function createZapReceipt(
  zapRequestJson: string,
  invoice: string,
  createdAt: number,
  signer: ZapSigner,
): VerifiedEvent {
  const zapRequest = JSON.parse(zapRequestJson) as VerifiedEvent;
  const tags: string[][] = [
    [...tagsNamed(zapRequest, "p")[0]],
    ["P", zapRequest.pubkey],
  ];

  for (const tagName of ["e", "a", "k"]) {
    const tag = tagsNamed(zapRequest, tagName)[0];
    if (tag) tags.push([...tag]);
  }

  tags.push(["bolt11", invoice], ["description", zapRequestJson]);

  return finalizeEvent(
    {
      kind: 9735,
      created_at: createdAt,
      tags,
      content: "",
    },
    signer.secretKey,
  );
}

function tagsNamed(event: Pick<Event, "tags">, name: string): string[][] {
  return event.tags.filter((tag) => tag[0] === name);
}

function validateRelayUrl(relay: string): void {
  let parsed: URL;
  try {
    parsed = new URL(relay);
  } catch {
    throw new ZapRequestError(`Invalid NIP-57 relay URL: ${relay}`);
  }

  if (
    !["ws:", "wss:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new ZapRequestError(`Invalid NIP-57 relay URL: ${relay}`);
  }
}
