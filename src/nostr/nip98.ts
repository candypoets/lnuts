import { validateEvent, verifyEvent, type Event } from "nostr-tools";
import { createHash } from "crypto";

const NIP98_KIND = 27235;
const DEFAULT_MAX_AGE_SECONDS = 60;

export class Nip98AuthError extends Error {}

export async function authenticateNip98Request(
  request: Request,
  expectedUrl: string,
  now = Math.floor(Date.now() / 1000),
  maxAgeSeconds = DEFAULT_MAX_AGE_SECONDS,
): Promise<Event> {
  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Nostr\s+(.+)$/i);

  if (!match) {
    throw new Nip98AuthError("Missing or invalid NIP-98 authorization header");
  }

  let event: Event;
  try {
    event = JSON.parse(
      Buffer.from(match[1], "base64").toString("utf8"),
    ) as Event;
  } catch {
    throw new Nip98AuthError("Invalid NIP-98 authorization event");
  }

  if (!validateEvent(event) || !verifyEvent(event)) {
    throw new Nip98AuthError("Invalid NIP-98 event or signature");
  }

  if (event.kind !== NIP98_KIND) {
    throw new Nip98AuthError("Invalid NIP-98 event kind");
  }

  if (Math.abs(now - event.created_at) > maxAgeSeconds) {
    throw new Nip98AuthError(
      "NIP-98 event timestamp is outside the allowed window",
    );
  }

  const urlTag = event.tags.find((tag) => tag[0] === "u");
  if (!urlTag || urlTag[1] !== expectedUrl) {
    const signedUrl = urlTag?.[1] || "(missing u tag)";
    console.warn("[lnuts] NIP-98 URL mismatch", {
      expectedUrl,
      signedUrl,
      requestUrl: request.url,
    });
    throw new Nip98AuthError(
      `NIP-98 URL mismatch: lnuts expected "${expectedUrl}", but the event signed "${signedUrl}"`,
    );
  }

  const methodTag = event.tags.find((tag) => tag[0] === "method");
  if (
    !methodTag ||
    methodTag[1]?.toUpperCase() !== request.method.toUpperCase()
  ) {
    throw new Nip98AuthError("NIP-98 method does not match the request method");
  }

  if (["POST", "PUT", "PATCH"].includes(request.method.toUpperCase())) {
    const payload = Buffer.from(await request.clone().arrayBuffer());
    const expectedPayloadHash = createHash("sha256")
      .update(payload)
      .digest("hex");
    const payloadTag = event.tags.find((tag) => tag[0] === "payload");

    if (!payloadTag || payloadTag[1] !== expectedPayloadHash) {
      throw new Nip98AuthError(
        "NIP-98 payload hash does not match the request body",
      );
    }
  }

  return event;
}
