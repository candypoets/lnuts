# lnuts

An LNURL-pay to Cashu mint bridge with Nostr integration. Allows anyone to claim `npub@domain.com` addresses that will receive Cashu tokens via Lightning payments.

## Features

- **LNURL-pay Endpoint**: Serve `/.well-known/lnurlp/[alias]` for Lightning payments
- **Nostr Integration**: Claim addresses via Nostr kind 9321 events
- **Cashu Mint Bridge**: Automatically mint Cashu tokens when payments are received
- **Token Delivery**: Deliver tokens back to users via Nostr kind 9321 events
- **Admin API**: Monitor and manage the system via REST endpoints
- **SQLite Storage**: Persistent storage for claims and payments

## Architecture

```
User → Lightning Payment → LNURL-pay → Cashu Mint → Nostr Delivery → User
```

1. Users claim `npub@domain.com` via Nostr kind 9321 events
2. Payments come in via LNURL-pay endpoint
3. Cashu mint generates tokens when payment is confirmed
4. Tokens are delivered back to user via Nostr

## Installation

```bash
npm install lnuts
```

## Configuration

Create a `.env` file:

```env
LNUTS_DOMAIN=mydomain.com
LNUTS_MINT_URL=https://mint.example.com
LNUTS_NOSTR_RELAYS=wss://relay.damus.io,wss://relay.nostr.band
LNUTS_ADMIN_SECRET_KEY=your_admin_secret_key_here
```

## Usage

### 1. Add Middleware to hooks.server.ts

```typescript
// src/hooks.server.ts
import { createLnutsMiddleware } from 'lnuts/server';

export const handle = createLnutsMiddleware();
```

### 2. Create Required Routes

LNURL-pay requires specific routes to function. Create these in your SvelteKit app:

#### LNURL Metadata Endpoint
```typescript
// src/routes/.well-known/lnurlp/[alias]/+server.ts
import { json } from '@sveltejs/kit';
import { handleLnurlPayRequest } from 'lnuts/server';

export async function GET({ params }) {
  const result = await handleLnurlPayRequest(params.alias);
  
  if (result.status === 'error') {
    return json({ status: 'ERROR', reason: result.reason }, { status: 404 });
  }
  
  return json(result);
}
```

#### LNURL Callback Endpoint
```typescript
// src/routes/.well-known/lnurlp/[alias]/callback/+server.ts
import { json } from '@sveltejs/kit';
import { handleLnurlCallback } from 'lnuts/server';

export async function GET({ params, url }) {
  const amount = parseInt(url.searchParams.get('amount') || '0');
  const comment = url.searchParams.get('comment') || undefined;
  
  const result = await handleLnurlCallback(params.alias, amount, comment);
  
  if (result.status === 'error') {
    return json({ status: 'ERROR', reason: result.reason }, { status: 400 });
  }
  
  return json(result);
}
```

#### Cashu Webhook Endpoint
```typescript
// src/routes/api/webhook/cashu/+server.ts
import { json } from '@sveltejs/kit';
import { getLnuts, checkAndMintTokens } from 'lnuts/server';

export async function POST({ request, event }) {
  const body = await request.json();
  
  if (body.type === 'mint_quote_paid') {
    const { tokenDelivery } = getLnuts(event);
    const payment = await checkAndMintTokens(body.quote);
    
    // Tokens are automatically delivered via the tokenDelivery service
  }
  
  return json({ status: 'success' });
}
```

### Optional: Admin API Routes

For monitoring and management:

```typescript
// src/routes/api/admin/stats/+server.ts
import { json } from '@sveltejs/kit';
import { getLnuts } from 'lnuts/server';

export async function GET({ event }) {
  const { db } = getLnuts(event);
  const stats = db.prepare('SELECT COUNT(*) as count FROM claims').get();
  return json(stats);
}
```

See the `examples/` directory for complete route implementations.

## Development

```bash
# Install dependencies
npm install

# Run development server
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview
```

## License

MIT