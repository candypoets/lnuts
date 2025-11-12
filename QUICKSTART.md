# lnuts Quick Start Guide

Get lnuts running in your SvelteKit app in 5 minutes.

## Prerequisites

- SvelteKit project (Node.js 18+)
- SQLite (included via better-sqlite3)
- Cashu mint URL
- Nostr private key (for admin)

## Installation

```bash
npm install lnuts
```

## Configuration

Create `.env` file:

```env
LNUTS_DOMAIN=yourdomain.com
LNUTS_MINT_URL=https://mint.example.com
LNUTS_NOSTR_RELAYS=wss://relay.damus.io,wss://relay.nostr.band
LNUTS_ADMIN_SECRET_KEY=nsec1youradminkeyhere
```

## Integration

### 1. Add Middleware

Create `src/hooks.server.ts`:

```typescript
import { createLnutsMiddleware } from 'lnuts/server';

export const handle = createLnutsMiddleware();
```

### 2. Create Required Routes

#### LNURL Metadata Endpoint
`src/routes/.well-known/lnurlp/[alias]/+server.ts`:
```typescript
import { json } from '@sveltejs/kit';
import { handleLnurlPayRequest } from 'lnuts/server';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
  const result = await handleLnurlPayRequest(params.alias);
  if (result.status === 'error') {
    return json({ status: 'ERROR', reason: result.reason }, { status: 404 });
  }
  return json(result);
};
```

#### LNURL Callback Endpoint
`src/routes/.well-known/lnurlp/[alias]/callback/+server.ts`:
```typescript
import { json } from '@sveltejs/kit';
import { handleLnurlCallback } from 'lnuts/server';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, url }) => {
  const amount = parseInt(url.searchParams.get('amount') || '0');
  const comment = url.searchParams.get('comment') || undefined;

  const result = await handleLnurlCallback(params.alias, amount, comment);
  if (result.status === 'error') {
    return json({ status: 'ERROR', reason: result.reason }, { status: 400 });
  }
  return json(result);
};
```

## Verify Installation

### Start your app:
```bash
npm run dev
```

### Test LNURL endpoint:
```bash
curl http://localhost:5173/.well-known/lnurlp/test
```

Expected response:
```json
{"status":"ERROR","reason":"Alias test@yourdomain.com not found"}
```

### Test webhook:
```bash
curl -X POST http://localhost:5173/api/webhook/cashu \
  -H "Content-Type: application/json" \
  -d '{"type":"mint_quote_paid","quote":"test"}'
```

Expected response:
```json
{"status":"success"}
```

## Next Steps

- **Claim an address**: Send a Nostr kind 9321 event (see `examples/nostr-claim.md`)
- **Configure your mint**: Set webhook URL to `https://yourdomain.com/api/webhook/cashu`
- **Add admin routes**: See `ROUTES.md` for optional monitoring endpoints
- **Customize**: See `EXAMPLES.md` for advanced patterns

## Troubleshooting

**"lnuts is not initialized" error**:
- Ensure `src/hooks.server.ts` exists and exports the handle function
- Check that environment variables are set

**LNURL endpoint returns 404**:
- Verify route files are in correct locations
- Check SvelteKit routing is working

**Webhook not processing**:
- Verify mint can reach your webhook URL
- Check server logs for errors

---

For detailed documentation, see:
- `ROUTES.md` - Complete route documentation
- `EXAMPLES.md` - Advanced usage patterns
- `README.md` - Full configuration options
