# lnuts Route Documentation

This document describes the HTTP routes required to use lnuts in your SvelteKit application.

## Overview

lnuts is a library that provides the business logic for LNURL-pay to Cashu bridging, but you need to create the HTTP endpoints (routes) in your SvelteKit app to expose this functionality. This gives you full control over your URL structure and allows integration into existing applications.

## Required Routes

### 1. LNURL Metadata Endpoint

**Path**: `/.well-known/lnurlp/[alias]`

**Method**: `GET`

**Purpose**: Returns LNURL-pay metadata for a claimed alias. This is the first endpoint Lightning wallets call when scanning a LNURL QR code.

**Implementation**:
```typescript
// src/routes/.well-known/lnurlp/[alias]/+server.ts
import { json } from '@sveltejs/kit';
import { handleLnurlPayRequest } from 'lnuts/server';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
  try {
    const { alias } = params;

    if (!alias) {
      return json(
        { status: 'ERROR', reason: 'Alias is required' },
        { status: 400 }
      );
    }

    const result = await handleLnurlPayRequest(alias);

    // If it's an error response, return appropriate status
    if (result.status === 'error') {
      return json(
        { status: 'ERROR', reason: result.reason },
        { status: 404 }
      );
    }

    return json(result);
  } catch (error) {
    console.error('LNURL-pay request error:', error);
    return json(
      { status: 'ERROR', reason: 'Internal server error' },
      { status: 500 }
    );
  }
};
```

**Response Format (Success)**:
```json
{
  "callback": "https://yourdomain.com/.well-known/lnurlp/alice/callback",
  "maxSendable": 1000000000,
  "minSendable": 1000,
  "metadata": "[[\"text/plain\", \"Pay to alice@yourdomain.com\"], [\"text/identifier\", \"alice@yourdomain.com\"]]",
  "tag": "payRequest",
  "commentAllowed": 100
}
```

**Response Format (Error)**:
```json
{
  "status": "ERROR",
  "reason": "Alias alice@yourdomain.com not found"
}
```

---

### 2. LNURL Callback Endpoint

**Path**: `/.well-known/lnurlp/[alias]/callback`

**Method**: `GET`

**Purpose**: Generates a Lightning invoice for the specified amount. Called by Lightning wallets after receiving metadata.

**Implementation**:
```typescript
// src/routes/.well-known/lnurlp/[alias]/callback/+server.ts
import { json } from '@sveltejs/kit';
import { handleLnurlCallback } from 'lnuts/server';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, url }) => {
  try {
    const { alias } = params;
    const amount = url.searchParams.get('amount');
    const comment = url.searchParams.get('comment');

    if (!alias) {
      return json(
        { status: 'ERROR', reason: 'Alias is required' },
        { status: 400 }
      );
    }

    if (!amount) {
      return json(
        { status: 'ERROR', reason: 'Amount is required' },
        { status: 400 }
      );
    }

    const amountMsats = parseInt(amount, 10);
    if (isNaN(amountMsats) || amountMsats <= 0) {
      return json(
        { status: 'ERROR', reason: 'Invalid amount' },
        { status: 400 }
      );
    }

    const result = await handleLnurlCallback(
      alias,
      amountMsats,
      comment || undefined
    );

    // If it's an error response, return appropriate status
    if (result.status === 'error') {
      return json(
        { status: 'ERROR', reason: result.reason },
        { status: 400 }
      );
    }

    return json(result);
  } catch (error) {
    console.error('LNURL callback error:', error);
    return json(
      { status: 'ERROR', reason: 'Internal server error' },
      { status: 500 }
    );
  }
};
```

**Query Parameters**:
- `amount` (required): Amount in millisatoshis
- `comment` (optional): User-provided comment

**Response Format (Success)**:
```json
{
  "pr": "lnbc10n1pj9x7k0pp5...",
  "successAction": {
    "tag": "message",
    "message": "Payment to alice@yourdomain.com will be sent as Cashu tokens via Nostr"
  },
  "routes": []
}
```

**Response Format (Error)**:
```json
{
  "status": "ERROR",
  "reason": "Amount too small, minimum 1 sat"
}
```

---

## Webhook Routes

### Cashu Mint Webhook

**Path**: `/api/webhook/cashu`

**Method**: `POST`

**Purpose**: Receives payment notifications from the Cashu mint. When an invoice is paid, the mint calls this endpoint to notify your application.

**Implementation**:
```typescript
// src/routes/api/webhook/cashu/+server.ts
import { json } from '@sveltejs/kit';
import { getLnuts, checkAndMintTokens } from 'lnuts/server';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, event }) => {
  try {
    const body = await request.json();

    console.log('Received Cashu webhook:', JSON.stringify(body, null, 2));

    // Handle mint quote paid notification
    if (body.type === 'mint_quote_paid') {
      const quoteId = body.quote;

      // Check and mint tokens for this payment
      // The tokenDelivery service will automatically deliver tokens via Nostr
      const payment = await checkAndMintTokens(quoteId);

      console.log(`Processed payment ${payment.id}, status: ${payment.status}`);
    }

    // Always return success to the mint
    return json({ status: 'success' }, { status: 200 });
  } catch (error) {
    console.error('Webhook processing error:', error);
    // Still return success to prevent mint from retrying
    return json({ status: 'success' }, { status: 200 });
  }
};
```

**Webhook Payload Format**:
```json
{
  "type": "mint_quote_paid",
  "quote": "quote_id_from_mint",
  "payment_hash": "abc123...",
  "paid": true
}
```

**Important**: Always return a 200 status code, even on error, to prevent the mint from retrying the webhook indefinitely.

---

## Optional Admin Routes

### Admin Stats Endpoint

**Path**: `/api/admin/stats`

**Method**: `GET`

**Purpose**: Returns system statistics for monitoring.

**Implementation**:
```typescript
// src/routes/api/admin/stats/+server.ts
import { json } from '@sveltejs/kit';
import { getLnuts } from 'lnuts/server';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ event }) => {
  try {
    const { db } = getLnuts(event);

    const stats = db.prepare(`
      SELECT 
        (SELECT COUNT(*) FROM claims) as total_claims,
        (SELECT COUNT(*) FROM payments) as total_payments,
        (SELECT COUNT(*) FROM payments WHERE status = 'pending') as pending_payments,
        (SELECT COUNT(*) FROM payments WHERE status = 'minted') as minted_payments,
        (SELECT COUNT(*) FROM payments WHERE status = 'delivered') as delivered_payments,
        (SELECT COUNT(*) FROM payments WHERE status = 'failed') as failed_payments,
        (SELECT COUNT(*) FROM failed_deliveries) as failed_deliveries
    `).get();

    return json({
      ...stats,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Error getting admin stats:', error);
    return json({ error: 'Failed to fetch stats' }, { status: 500 });
  }
};
```

**Response Format**:
```json
{
  "total_claims": 42,
  "total_payments": 150,
  "pending_payments": 3,
  "minted_payments": 145,
  "delivered_payments": 140,
  "failed_payments": 5,
  "failed_deliveries": 2,
  "timestamp": "2024-01-15T10:30:00.000Z"
}
```

---

### Admin Claims List Endpoint

**Path**: `/api/admin/claims`

**Method**: `GET`

**Purpose**: Returns paginated list of claimed addresses.

**Implementation**:
```typescript
// src/routes/api/admin/claims/+server.ts
import { json } from '@sveltejs/kit';
import { getLnuts } from 'lnuts/server';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ event }) => {
  try {
    const { db } = getLnuts(event);
    const url = event.url;
    
    const page = parseInt(url.searchParams.get('page') || '1', 10);
    const limit = parseInt(url.searchParams.get('limit') || '20', 10);
    const offset = (page - 1) * limit;

    const claims = db.prepare(`
      SELECT c.*, p.amount, p.status, p.created_at as payment_created_at
      FROM claims c
      LEFT JOIN (
        SELECT alias, MAX(amount) as amount, status, created_at
        FROM payments
        GROUP BY alias
      ) p ON c.alias = p.alias
      ORDER BY c.claimed_at DESC
      LIMIT ? OFFSET ?
    `).all(limit, offset);

    const total = db.prepare('SELECT COUNT(*) as count FROM claims').get();

    return json({
      claims,
      pagination: {
        page,
        limit,
        total: total.count,
        pages: Math.ceil(total.count / limit)
      }
    });
  } catch (error) {
    console.error('Error getting claims:', error);
    return json({ error: 'Failed to fetch claims' }, { status: 500 });
  }
};
```

**Query Parameters**:
- `page` (optional): Page number (default: 1)
- `limit` (optional): Items per page (default: 20)

---

### Admin Payments List Endpoint

**Path**: `/api/admin/payments`

**Method**: `GET`

**Purpose**: Returns paginated list of payment sessions.

**Implementation**:
```typescript
// src/routes/api/admin/payments/+server.ts
import { json } from '@sveltejs/kit';
import { getLnuts } from 'lnuts/server';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ event }) => {
  try {
    const { db } = getLnuts(event);
    const url = event.url;
    
    const page = parseInt(url.searchParams.get('page') || '1', 10);
    const limit = parseInt(url.searchParams.get('limit') || '20', 10);
    const status = url.searchParams.get('status');
    const offset = (page - 1) * limit;

    let query = 'SELECT * FROM payments';
    let params: any[] = [];
    
    if (status) {
      query += ' WHERE status = ?';
      params.push(status);
    }
    
    query += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const payments = db.prepare(query).all(...params);
    const total = db.prepare('SELECT COUNT(*) as count FROM payments').get();

    return json({
      payments,
      pagination: {
        page,
        limit,
        total: total.count,
        pages: Math.ceil(total.count / limit)
      }
    });
  } catch (error) {
    console.error('Error getting payments:', error);
    return json({ error: 'Failed to fetch payments' }, { status: 500 });
  }
};
```

**Query Parameters**:
- `page` (optional): Page number (default: 1)
- `limit` (optional): Items per page (default: 20)
- `status` (optional): Filter by status (pending, paid, minted, delivered, failed)

---

## Complete Example: Full Implementation

Here's a complete example showing how to set up all required routes in your SvelteKit application:

### Directory Structure
```
src/
├── hooks.server.ts              # lnuts middleware
└── routes/
    ├── .well-known/
    │   └── lnurlp/
    │       └── [alias]/
    │           ├── +server.ts   # Metadata endpoint
    │           └── callback/
    │               └── +server.ts  # Callback endpoint
    └── api/
        └── webhook/
            └── cashu/
                └── +server.ts   # Webhook endpoint
```

### hooks.server.ts
```typescript
// src/hooks.server.ts
import { createLnutsMiddleware } from 'lnuts/server';

export const handle = createLnutsMiddleware();
```

### LNURL Routes
Create the routes as shown in the "Required Routes" section above.

### Webhook Route
Create the webhook route as shown in the "Webhook Routes" section above.

---

## Testing Your Routes

### Test LNURL Metadata
```bash
curl https://yourdomain.com/.well-known/lnurlp/alice
```

### Test LNURL Callback
```bash
curl "https://yourdomain.com/.well-known/lnurlp/alice/callback?amount=100000"
```

### Test Webhook
```bash
curl -X POST https://yourdomain.com/api/webhook/cashu \
  -H "Content-Type: application/json" \
  -d '{"type":"mint_quote_paid","quote":"test-quote-id"}'
```

### Test Admin Endpoints
```bash
# Get stats
curl https://yourdomain.com/api/admin/stats

# Get claims (paginated)
curl https://yourdomain.com/api/admin/claims?page=1&limit=10

# Get payments (filtered)
curl https://yourdomain.com/api/admin/payments?status=paid&page=1
```

---

## Security Considerations

### Protecting Admin Routes
Add authentication to admin routes:

```typescript
// src/routes/api/admin/+layout.server.ts
import { redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
  // Check if user is authenticated and is an admin
  if (!locals.user || !locals.user.isAdmin) {
    throw redirect(302, '/login');
  }
  
  return {};
};
```

### Webhook Authentication
Consider adding a secret token to verify webhook requests:

```typescript
// src/routes/api/webhook/cashu/+server.ts
export const POST: RequestHandler = async ({ request, event }) => {
  const token = request.headers.get('x-webhook-token');
  
  if (token !== WEBHOOK_SECRET_TOKEN) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }
  
  // ... rest of webhook logic
};
```

---

## Troubleshooting

### Routes Not Working
- Ensure `src/hooks.server.ts` is properly configured with lnuts middleware
- Check that environment variables are set correctly
- Verify the Cashu mint URL is accessible

### Webhook Not Called
- Check mint configuration for webhook URL
- Verify your server is publicly accessible
- Check server logs for webhook requests

### LNURL Not Scanning
- Verify the `.well-known/lnurlp` path is correct
- Check that the alias exists in the claims table
- Ensure your domain is properly configured

---

## Additional Resources

- See the `examples/` directory for complete working implementations
- Check `EXAMPLES.md` for more detailed usage patterns
- Review the main README for configuration options