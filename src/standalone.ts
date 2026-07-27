#!/usr/bin/env node

import { createServer, type IncomingMessage } from "node:http";
import type { RequestEvent } from "@sveltejs/kit";
import { LnutsHandler } from "./handler.js";
import { env } from "./env.js";

const port = Number(env.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`LNUTS_PORT must be a valid TCP port, received: ${env.port}`);
}

const handler = new LnutsHandler();

const server = createServer(async (incoming, outgoing) => {
  try {
    const host = incoming.headers.host || `localhost:${port}`;
    const url = new URL(incoming.url || "/", `http://${host}`);
    const headers = requestHeaders(incoming);
    const body = await readRequestBody(incoming);
    const request = new Request(url, {
      method: incoming.method,
      headers,
      body,
    });

    const event = {
      url,
      request,
      locals: {},
      params: {},
      route: { id: null },
      platform: undefined,
      cookies: null,
      fetch: globalThis.fetch,
      getClientAddress: () => incoming.socket.remoteAddress || "",
      isDataRequest: false,
      isSubRequest: false,
      setHeaders: () => {},
    } as unknown as RequestEvent;

    const response = await handler.handle({
      event,
      resolve: async () => {
        if (url.pathname === "/") {
          return new Response(null, {
            status: 302,
            headers: { Location: "/lnuts" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    outgoing.statusCode = response.status;
    response.headers.forEach((value, key) => outgoing.setHeader(key, value));
    if (incoming.method === "HEAD") {
      outgoing.end();
      return;
    }
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error("Request failed:", error);
    outgoing.statusCode = 500;
    outgoing.setHeader("Content-Type", "application/json");
    outgoing.end(
      JSON.stringify({ status: "error", reason: "Internal server error" }),
    );
  }
});

server.listen(port, () => {
  console.log(`lnuts is listening on http://localhost:${port}`);
  if (handler.options.debugUi) {
    console.log(`diagnostics: http://localhost:${port}/lnuts`);
  }
});

async function shutdown(): Promise<void> {
  server.close();
  await handler.stop();
}

process.once("SIGINT", () => {
  shutdown().finally(() => process.exit(0));
});
process.once("SIGTERM", () => {
  shutdown().finally(() => process.exit(0));
});

function requestHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    }
  }
  return headers;
}

async function readRequestBody(
  request: IncomingMessage,
): Promise<Buffer | undefined> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;

  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}
