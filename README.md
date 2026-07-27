# lnuts

**Turn any Node server into a full LNURL-pay server with just a few configuration variables!**

A Nostr-native LNURL-pay server that bridges Lightning payments to Cashu tokens.
Anyone can claim an `npub@domain.com` address, select a mint, and retrieve the
resulting ecash through a NIP-98-authenticated endpoint.

## Features

- **LNURL-pay Endpoint**: Serve `/.well-known/lnurlp/[alias]` for Lightning payments
- **Nostr Integration**: Claim addresses via Nostr kind 10020 events with optional P2PK locking
- **Cashu Mint Bridge**: Automatically mint Cashu tokens when payments are received
- **Recipient-selected mints**: Each claimed address chooses its own Cashu mint
- **Private proof retrieval**: Owners pull proofs through NIP-98 HTTP authentication
- **Automatic Polling**: Continuously polls paid MintQuotes and stores the resulting tokens
- **Built-in diagnostics**: Inspect configuration, claims, and LNURL-pay responses at `/lnuts`
- **SQLite Storage**: Persistent storage for claims and payments

## Architecture

```
User → Lightning Payment → LNURL-pay → Cashu Mint → Authenticated proof API → User
```

1. Users claim `npub@domain.com` via Nostr kind 10020 events and select a Cashu mint
2. Payments come in via LNURL-pay endpoint using an invoice from that mint
3. The selected Cashu mint generates tokens when payment is confirmed
4. Tokens remain on the server until the recipient requests `GET /api/proofs`
5. A valid NIP-98 event proves ownership before any proofs are returned

## Installation

Requires Node.js 22.4 or newer (matching the installed `cashu-ts` runtime).

```bash
npm install @candypoets/lnuts
```

## Configuration

Set up environment variables:

```env
# Required in production
LNUTS_DOMAIN=mydomain.com
LNUTS_ADMIN_NSEC=nsec1...

# Optional
LNUTS_BASE_URL=https://mydomain.com
LNUTS_DATABASE_PATH=./data/lnuts.db
LNUTS_DEFAULT_RELAYS=wss://relay.damus.io,wss://relay.nostr.band,wss://nos.lol
LNUTS_PORT=3000
LNUTS_DEBUG_UI=true
LNUTS_AUTO_START=true
```

`LNUTS_ADMIN_SECRET_KEY` remains accepted as an alias for
`LNUTS_ADMIN_NSEC`. Keep either value server-side and never expose or commit it.
`LNUTS_BASE_URL` is especially useful locally, for example
`http://localhost:3000`; otherwise it is derived from `LNUTS_DOMAIN`.
There is no server-wide default mint: every claim must include a `mint` tag.

## Standalone server and diagnostics UI

No host framework is required:

```bash
cp .env.example .env
npm run build
npm start
```

Open `http://localhost:3000/lnuts`. The page can:

- connect to a NIP-07 browser extension or accept an npub/hex public key;
- list names already claimed by that key;
- show each Lightning address, LNURL-pay URL, and encoded LNURL;
- probe an alias and display the raw LNURL-pay response;
- show the effective non-secret server configuration.

For a local UI-only smoke test without contacting the mint, set
`LNUTS_AUTO_START=false`. Turn it back on to exercise invoice creation,
payment polling and minting.

## Usage with SvelteKit

### 1. Quick Start with Middleware

The simplest way to add lnuts to your SvelteKit app:

```typescript
// src/hooks.server.ts
import { createLnutsMiddleware } from '@candypoets/lnuts/server';

export const handle = createLnutsMiddleware();
```

### 2. Advanced: Compose with Other Middleware

```typescript
// src/hooks.server.ts
import { sequence } from '@sveltejs/kit/hooks';
import { withLnuts } from '@candypoets/lnuts/server';

const myAuthMiddleware = async ({ event, resolve }) => {
  // Your auth logic
  return resolve(event);
};

export const handle = sequence(
  withLnuts(),
  myAuthMiddleware
);
```

### 3. Create Required Routes

LNURL-pay endpoints are automatically handled by the middleware at:
- `GET /.well-known/lnurlp/[alias]` - Returns LNURL metadata
- `GET /.well-known/lnurlp/[alias]/callback` - Generates Lightning invoice

API endpoints for managing claims:
- `POST /api/claims` - Submit a Nostr event to claim an alias
- `GET /api/claims/[alias]` - Get information about a specific alias
- `GET /api/aliases?pubkey=[pubkey]` - Query all aliases owned by a public key
- `GET /api/lnuts/status` - Non-secret diagnostics data when the UI is enabled
- `GET /lnuts` - Built-in diagnostics UI when enabled

All routes are automatically handled by the middleware - no additional route files needed!

## Usage with Node.js / Express

### Express Server Integration

```javascript
import express from 'express';
import { createExpressMiddleware } from '@candypoets/lnuts/server';

const app = express();
const port = 3000;

// Add body parser for JSON
app.use(express.json());

// Apply lnuts middleware - it handles all routes automatically
app.use(createExpressMiddleware({
  // Optional: override environment variables
  domain: 'mydomain.com',
  adminSecretKey: process.env.LNUTS_ADMIN_SECRET_KEY
}));

// Your other routes
app.get('/', (req, res) => {
  res.send('Hello World!');
});

app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
```

All routes are automatically handled by the middleware - no additional configuration needed!

## Handler Class API

### Constructor Options

```typescript
interface LnutsOptions {
  dbPath?: string;           // SQLite file or containing directory
  nostrRelays?: string[];    // Nostr relays to connect to
  adminSecretKey?: string;   // Nostr private key for signing events (required)
  domain?: string;           // Domain name for LNURL metadata
  baseUrl?: string;          // Public origin, including scheme
  debugUi?: boolean;         // Serve /lnuts and its status endpoint
  autoStart?: boolean;       // Whether to auto-start services (default: true)
}
```

### Creating an Instance

```typescript
import { LnutsHandler } from '@candypoets/lnuts';

// Using environment variables
const lnuts = new LnutsHandler();

// With custom options
const lnuts = new LnutsHandler({
  domain: 'mydomain.com',
  adminSecretKey: 'nsec1...' // or hex private key,
  dbPath: './data/lnuts.db',
  autoStart: false  // Manual service start
});

// Manually start services if autoStart is false
await lnuts.start();
```

### Properties

- `db`: Direct access to the SQLite database instance
- `options`: Configuration options used by the handler
- `servicePubkey`: Derived public key for Nostr events
- `pool`: SimplePool instance for Nostr operations
- `handle`: SvelteKit-compatible handle function

### Methods

- `start()`: Start payment polling
- `stop()`: Stop all services
- `getWallet(mintUrl)`: Get the cached Cashu wallet for a recipient-selected mint
- `pollPayments()`: Manually trigger payment polling
- `clone(options)`: Create a new handler instance with modified options

## Database Schema

### Claims Table
- `alias`: The claimed username
- `pubkey`: Nostr pubkey of the claimer
- `p2pk_pubkey`: Optional P2PK pubkey for token locking
- `relay`: Optional retained recipient metadata
- `claimed_at`: Timestamp of claim

### Payments Table
- `id`: Unique payment ID
- `alias`: Associated username
- `quote_id`: Cashu mint quote ID
- `amount`: Payment amount in sats
- `invoice`: Lightning invoice
- `comment`: Optional payment comment
- `recipient_pubkey`: Snapshot of the owner entitled to retrieve the proofs
- `status`: pending | minted | failed
- `created_at`: Payment creation timestamp
- `updated_at`: Last update timestamp

## Automatic Services

### Payment Polling

The handler automatically polls the Cashu mint for paid invoices:
- Default interval: 1 second
- Automatically mints tokens when payment is confirmed
- Stores tokens for authenticated retrieval

## API Endpoints

### Submit Claim Event

`POST /api/claims`

Submit a Nostr kind 10020 event to claim an alias:

```bash
curl -X POST http://localhost:3000/api/claims \
  -H "Content-Type: application/json" \
  -d '{
    "kind": 10020,
    "tags": [
      ["name", "alice"],
      ["relay", "wss://relay.damus.io"],
      ["mint", "https://mint.example.com"],
      ["p2pk", "02abc..."]
    ],
    "content": "",
    "pubkey": "user_pubkey",
    "created_at": 1234567890,
    "id": "event_id",
    "sig": "signature"
  }'
```

Response:
```json
{
  "status": "success",
  "data": {
    "alias": "alice",
    "pubkey": "user_pubkey",
    "relay": "wss://relay.damus.io",
    "p2pk_pubkey": "02abc..."
  }
}
```

### Get Alias Information

`GET /api/claims/[alias]`

Get information about a specific claimed alias:

```bash
curl http://localhost:3000/api/claims/alice
```

Response:
```json
{
  "status": "success",
  "data": {
    "alias": "alice",
    "pubkey": "user_pubkey",
    "relay": "wss://relay.damus.io",
    "p2pk_pubkey": "02abc...",
    "claimed_at": "2024-01-01T00:00:00Z"
  }
}
```

### Query Aliases by Public Key

`GET /api/aliases?pubkey=[pubkey]`

Get all aliases owned by a specific public key:

```bash
curl http://localhost:3000/api/aliases?pubkey=02abc123...
```

Response:
```json
{
  "status": "success",
  "data": [
    {
      "alias": "alice",
      "relay": "wss://relay.damus.io",
      "p2pk_pubkey": "02abc...",
      "claimed_at": "2024-01-01T00:00:00Z"
    },
    {
      "alias": "bob",
      "relay": "wss://nos.lol",
      "p2pk_pubkey": null,
      "claimed_at": "2024-01-02T00:00:00Z"
    }
  ]
}
```

### Retrieve proofs

`GET /api/proofs?since=[timestamp]`

The request must carry a valid [NIP-98](https://nips.nostr.com/98)
`Authorization` header. The signed event must be kind `27235`, no more than 60
seconds old, and contain the exact public URL—including the `since` query
parameter—and HTTP method:

```javascript
import { finalizeEvent } from 'nostr-tools';

const since = localStorage.getItem('lnuts-received-through') || '0';
const url = `https://mydomain.com/api/proofs?since=${since}`;
const authEvent = finalizeEvent({
  kind: 27235,
  pubkey,
  created_at: Math.floor(Date.now() / 1000),
  tags: [
    ['u', url],
    ['method', 'GET']
  ],
  content: ''
}, secretKey);

const response = await fetch(url, {
  headers: {
    Authorization:
      `Nostr ${btoa(JSON.stringify(authEvent))}`
  }
});
const { data } = await response.json();

// Save this only after importing every returned token successfully.
localStorage.setItem(
  'lnuts-received-through',
  String(data.receivedThrough)
);
```

`since` is a Unix timestamp in milliseconds meaning “I have received everything
through this time.” Omit it on the first request. The response contains
`data.proofs` and `data.receivedThrough`; use `receivedThrough` as the next
request's `since` value.

Each proof entry contains `paymentId`, `alias`, `amount` in millisatoshis,
`mintUrl`, `mintedAt`, and the Cashu `token`. Timestamp boundaries are inclusive,
so a payment at the exact boundary can appear again. Clients must deduplicate by
`paymentId`; this intentional overlap prevents payments from being missed.

## Client Utilities

The library provides utility functions to help clients interact with the lnuts API:

### `constructClaimEvent`

Creates an unsigned Nostr kind 10020 event for claiming an alias:

```typescript
import { constructClaimEvent } from '@candypoets/lnuts/utils';

const claimEvent = constructClaimEvent(
  'alice',                           // alias to claim
  'pubkey_hex',                      // your Nostr public key
  'https://mint.example.com',        // Cashu mint URL
  ['wss://relay.damus.io'],          // optional: preferred relays
  '02abc...'                         // optional: P2PK pubkey for locking
);

// Sign the event with your Nostr private key
const signedEvent = finalizeEvent(claimEvent, privateKey);
```

Parameters:
- `alias`: The alias to claim (1-30 chars, alphanumeric and underscores only)
- `pubkey`: Nostr public key of the claimer
- `mintUrl`: Required Cashu mint URL to use for invoices and ecash issuance
- `relays`: (optional) Array of preferred relay URLs retained as claim metadata
- `p2pkPubkey`: (optional) P2PK public key for locking tokens

Returns an unsigned Nostr event ready for signing.

### `postClaimEvent`

Submits a signed claim event to the lnuts API:

```typescript
import { postClaimEvent } from '@candypoets/lnuts/utils';
import { finalizeEvent } from 'nostr-tools';

// Create and sign the claim event
const unsignedEvent = constructClaimEvent('alice', pubkey, mintUrl);
const signedEvent = finalizeEvent(unsignedEvent, privateKey);

// Submit the claim
try {
  const result = await postClaimEvent(
    signedEvent,
    'mydomain.com'  // optional: defaults to LNUTS_DOMAIN env var
  );
  
  if (result.status === 'success') {
    console.log('Alias claimed successfully!');
  } else {
    console.error('Claim failed:', result.reason);
  }
} catch (error) {
  console.error('Error posting claim:', error);
}
```

Parameters:
- `event`: The signed Nostr kind 10020 claim event
- `domain`: (optional) The domain to claim the handle on

Returns a promise resolving to:
```typescript
{
  status: 'success' | 'error',
  message?: string,  // Success message
  reason?: string    // Error reason
}
```

### Complete Example

Here's a complete example of claiming an alias:

```typescript
import { constructClaimEvent, postClaimEvent } from '@candypoets/lnuts/utils';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools';

// Generate or use existing Nostr keys
const secretKey = generateSecretKey();
const pubkey = getPublicKey(secretKey);

// Create the claim event
const claimEvent = constructClaimEvent(
  'alice',
  pubkey,
  'https://mint.example.com',
  ['wss://relay.damus.io', 'wss://nos.lol'],
  '02abc123...'  // optional P2PK pubkey
);

// Sign the event
const signedEvent = finalizeEvent(claimEvent, secretKey);

// Submit the claim
const result = await postClaimEvent(signedEvent, 'mydomain.com');

if (result.status === 'success') {
  console.log(`Successfully claimed alice@mydomain.com!`);
  // The alias will now receive Lightning payments that get converted to Cashu tokens
}
```

## Nostr authentication

### Claim Event (Kind 10020)

Users claim addresses by publishing this event:

```json
{
  "kind": 10020,
  "tags": [
    ["name", "alice"],
    ["relay", "wss://relay.damus.io"],
    ["mint", "https://mint.example.com"],
    ["p2pk", "02abc..."]  // Optional: P2PK pubkey for token locking
  ],
  "content": "",
  "pubkey": "user_pubkey",
  "created_at": 1234567890
}
```

Proofs are never published to Nostr relays. Kind `27235` is used only as the
short-lived HTTP authorization event for `GET /api/proofs`.

## Security Considerations

### Admin Secret Key

- Store securely, never commit to version control
- Use environment variables or secure key management
- Supports both `nsec` (bech32) and hex format

### Database Security

- Default location is configurable via `dbPath`
- Ensure proper file permissions
- Regular backups recommended

## Development

```bash
# Install dependencies
npm install

# Run the self-contained server with environment variables
LNUTS_DOMAIN=localhost:3000 \
LNUTS_BASE_URL=http://localhost:3000 \
LNUTS_ADMIN_NSEC=nsec1... \
npm start
```

## Testing

```bash
# Test LNURL endpoint
curl http://localhost:3000/.well-known/lnurlp/alice

# Test callback
curl "http://localhost:3000/.well-known/lnurlp/alice/callback?amount=1000000"

# Submit a claim (requires valid Nostr event)
curl -X POST http://localhost:3000/api/claims \
  -H "Content-Type: application/json" \
  -d '{"kind":10020,"tags":[["mint","https://testnut.cashu.space"]],...}'

# Get alias information
curl http://localhost:3000/api/claims/alice

# Query aliases by public key
curl http://localhost:3000/api/aliases?pubkey=02abc...

# Test the diagnostics status
curl http://localhost:3000/api/lnuts/status
```

## Examples

The package can run standalone or as SvelteKit/Express middleware; no generated
route files are required.

## Troubleshooting

### Services Not Starting

- Check that `adminSecretKey` is properly configured
- Verify the mint selected in the recipient's claim is accessible
- Check database file permissions

### Proofs Not Available

- Verify the payment has reached the `minted` state
- Verify the NIP-98 event URL exactly matches the public `/api/proofs` URL
- Verify the event is signed by the pubkey that owned the alias when the invoice was created

### LNURL Not Working

- Ensure `.well-known/lnurlp` routes are properly configured
- Verify domain configuration matches actual hostname
- Check that aliases exist in claims table

## License

MIT
