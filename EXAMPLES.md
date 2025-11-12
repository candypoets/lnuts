# lnuts Usage Examples

This document provides comprehensive examples of how to use lnuts in your SvelteKit application.

## Basic Setup

### Method 1: Simple Middleware (Recommended)

The easiest way to add lnuts to your SvelteKit app:

```typescript
// src/hooks.server.ts
import { createLnutsMiddleware } from 'lnuts/server';

export const handle = createLnutsMiddleware({
  // Optional: override environment variables
  // dbPath: './data/lnuts.db',
  // mintUrl: 'https://mint.example.com',
  // nostrRelays: ['wss://relay.damus.io'],
  // adminSecretKey: process.env.ADMIN_SECRET_KEY,
  // domain: 'mydomain.com',
});
```

### Method 2: Using the Handler Class Directly

For more control over the lifecycle:

```typescript
// src/hooks.server.ts
import { LnutsHandler } from 'lnuts/server';

// Create handler instance
const lnuts = new LnutsHandler({
  autoStart: true, // Start services automatically
});

// Export the handle function
export const handle = lnuts.handle;

// Optional: Graceful shutdown
process.on('SIGTERM', async () => {
  await lnuts.stop();
  process.exit(0);
});
```

### Method 3: Manual Service Management

When you need full control:

```typescript
// src/hooks.server.ts
import { LnutsHandler } from 'lnuts/server';

const lnuts = new LnutsHandler({ autoStart: false });

// Start services manually when needed
await lnuts.start();

export const handle = lnuts.handle;
```

## Advanced Middleware Composition

### Combining with Other Middleware

Use SvelteKit's `sequence` helper to combine lnuts with other middleware:

```typescript
// src/hooks.server.ts
import { sequence } from '@sveltejs/kit/hooks';
import { withLnuts } from 'lnuts/server';
import { createAuthMiddleware } from './auth';

const auth = createAuthMiddleware();

export const handle = sequence(
  withLnuts(), // Add lnuts services
  auth,        // Add authentication
  // ... other middleware
);
```

### Conditional Initialization

Only initialize lnuts for specific routes:

```typescript
// src/hooks.server.ts
import { createConditionalLnutsMiddleware } from 'lnuts/server';

export const handle = createConditionalLnutsMiddleware(
  (event) => {
    // Only initialize for LNURL and API routes
    const path = event.url.pathname;
    return path.startsWith('/.well-known/lnurlp') || 
           path.startsWith('/api/lnuts');
  },
  { /* options */ }
);
```

## Using Services in Routes

### In +server.ts Routes

```typescript
// src/routes/.well-known/lnurlp/[alias]/+server.ts
import { json } from '@sveltejs/kit';
import { getLnuts } from 'lnuts/server';
import { handleLnurlPayRequest } from 'lnuts/server';

export async function GET({ params, event }) {
  // Get lnuts services
  const { db, options } = getLnuts(event);
  
  const result = await handleLnurlPayRequest(params.alias);
  
  if (result.status === 'error') {
    return json({ status: 'ERROR', reason: result.reason }, { status: 404 });
  }
  
  return json(result);
}
```

### In +page.server.ts

```typescript
// src/routes/admin/+page.server.ts
import { getLnuts } from 'lnuts/server';
import { error } from '@sveltejs/kit';

export async function load({ event }) {
  const { db } = getLnuts(event);
  
  // Get statistics
  const stats = db.prepare(`
    SELECT 
      (SELECT COUNT(*) FROM claims) as total_claims,
      (SELECT COUNT(*) FROM payments WHERE status = 'paid') as total_payments,
      (SELECT SUM(amount) FROM payments WHERE status = 'paid') as total_volume
  `).get();
  
  return { stats };
}
```

### In Form Actions

```typescript
// src/routes/api/admin/claims/+page.server.ts
import { getLnuts } from 'lnuts/server';
import { json } from '@sveltejs/kit';

export const actions = {
  deleteClaim: async ({ request, event }) => {
    const { db } = getLnuts(event);
    const data = await request.formData();
    const alias = data.get('alias');
    
    const stmt = db.prepare('DELETE FROM claims WHERE alias = ?');
    stmt.run(alias);
    
    return { success: true };
  }
};
```

## Direct Service Access

### Using Individual Services

```typescript
// In a route or server file
import { LnutsHandler } from 'lnuts/server';

const lnuts = new LnutsHandler();

// Access database directly
const claims = lnuts.db.prepare('SELECT * FROM claims').all();

// Use token delivery service
await lnuts.tokenDelivery.deliverTokens(
  paymentId,
  token,
  recipientNpub,
  amount
);

// Use mint client
const { quoteId, invoice } = await lnuts.mintClient.requestMintQuote(1000, 'sat');

// Access Nostr listener
await lnuts.nostrListener.start();
```

## Configuration Examples

### Environment Variables (Recommended)

```bash
# .env
LNUTS_DOMAIN=mydomain.com
LNUTS_MINT_URL=https://mint.example.com
LNUTS_NOSTR_RELAYS=wss://relay.damus.io,wss://relay.nostr.band
LNUTS_ADMIN_SECRET_KEY=your_secret_key_here
LNUTS_DB_PATH=./data/lnuts.db
```

```typescript
// src/hooks.server.ts
import { createLnutsMiddleware } from 'lnuts/server';

// No options needed - uses environment variables
export const handle = createLnutsMiddleware();
```

### Programmatic Configuration

```typescript
// src/hooks.server.ts
import { createLnutsMiddleware } from 'lnuts/server';

export const handle = createLnutsMiddleware({
  domain: 'mydomain.com',
  mintUrl: 'https://mint.example.com',
  nostrRelays: [
    'wss://relay.damus.io',
    'wss://relay.nostr.band',
    'wss://nos.lol'
  ],
  adminSecretKey: process.env.ADMIN_SECRET_KEY!,
  dbPath: './data/lnuts.db',
  autoStart: true,
});
```

### Multiple Instances

```typescript
// src/hooks.server.ts
import { LnutsHandler } from 'lnuts/server';

// Production instance
const productionLnuts = new LnutsHandler({
  domain: 'mydomain.com',
  mintUrl: 'https://mint.mydomain.com',
  dbPath: './data/production.db',
});

// Test instance
const testLnuts = new LnutsHandler({
  domain: 'test.mydomain.com',
  mintUrl: 'https://test.mint.example.com',
  dbPath: './data/test.db',
});

// Route-specific handlers
export const handle = async ({ event, resolve }) => {
  if (event.url.hostname === 'test.mydomain.com') {
    event.locals.lnuts = {
      db: testLnuts.db,
      nostrListener: testLnuts.nostrListener,
      tokenDelivery: testLnuts.tokenDelivery,
      mintClient: testLnuts.mintClient,
      options: testLnuts.options,
    };
  } else {
    event.locals.lnuts = {
      db: productionLnuts.db,
      nostrListener: productionLnuts.nostrListener,
      tokenDelivery: productionLnuts.tokenDelivery,
      mintClient: productionLnuts.mintClient,
      options: productionLnuts.options,
    };
  }
  
  return resolve(event);
};
```

## Type Safety

### Augmenting App.Locals

The library automatically augments `App.Locals` with lnuts types. You can use it like:

```typescript
// In your routes
export async function GET({ event }) {
  // TypeScript knows about event.locals.lnuts
  if (event.locals.lnuts) {
    const { db, mintClient, options } = event.locals.lnuts;
    // All typed correctly!
  }
}
```

### Custom Types

```typescript
// src/app.d.ts
declare global {
  namespace App {
    interface Locals {
      // Your other locals
      user?: User;
      session?: Session;
      // lnuts is automatically added
    }
  }
}
```

## Error Handling

### Checking if lnuts is Available

```typescript
// src/routes/api/lnuts/+server.ts
import { isLnutsAvailable, getLnuts } from 'lnuts/server';
import { error } from '@sveltejs/kit';

export async function GET({ event }) {
  if (!isLnutsAvailable(event)) {
    throw error(500, 'lnuts is not initialized');
  }
  
  const { db } = getLnuts(event);
  // ... use db
}
```

### Graceful Degradation

```typescript
// src/routes/+page.server.ts
export async function load({ event }) {
  const stats = event.locals.lnuts 
    ? event.locals.lnuts.db.prepare('SELECT COUNT(*) as count FROM claims').get()
    : { count: 0 };
    
  return { stats };
}
```

## Testing

### Mocking lnuts in Tests

```typescript
// test/setup.ts
import { vi } from 'vitest';

vi.mock('lnuts/server', () => ({
  getLnuts: vi.fn(() => ({
    db: {
      prepare: vi.fn(),
    },
    mintClient: {
      requestMintQuote: vi.fn(),
    },
    tokenDelivery: {
      deliverTokens: vi.fn(),
    },
    options: {
      domain: 'test.com',
      mintUrl: 'https://test.mint.com',
    },
  })),
  isLnutsAvailable: vi.fn(() => true),
}));
```

## Complete Example: LNURL Server

```typescript
// src/routes/.well-known/lnurlp/[alias]/+server.ts
import { json } from '@sveltejs/kit';
import { getLnuts, handleLnurlPayRequest, handleLnurlCallback } from 'lnuts/server';

export async function GET({ params, url, event }) {
  const { alias } = params;
  const callback = url.searchParams.get('callback');
  
  if (callback) {
    // This is a callback request
    const amount = parseInt(url.searchParams.get('amount') || '0');
    const comment = url.searchParams.get('comment') || undefined;
    
    const result = await handleLnurlCallback(alias, amount, comment);
    
    if (result.status === 'error') {
      return json({ status: 'ERROR', reason: result.reason }, { status: 400 });
    }
    
    return json(result);
  } else {
    // This is an initial request
    const result = await handleLnurlPayRequest(alias);
    
    if (result.status === 'error') {
      return json({ status: 'ERROR', reason: result.reason }, { status: 404 });
    }
    
    return json(result);
  }
}
```

## Complete Example: Admin Dashboard

```typescript
// src/routes/admin/+page.server.ts
import { getLnuts } from 'lnuts/server';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ event }) => {
  const { db } = getLnuts(event);
  
  const [stats, recentClaims, recentPayments] = await Promise.all([
    db.prepare(`
      SELECT 
        (SELECT COUNT(*) FROM claims) as totalClaims,
        (SELECT COUNT(*) FROM payments WHERE status = 'paid') as totalPayments,
        (SELECT SUM(amount) FROM payments WHERE status = 'paid') as totalVolume,
        (SELECT COUNT(*) FROM failed_deliveries WHERE next_retry_at > datetime('now')) as pendingRetries
    `).get(),
    
    db.prepare(`
      SELECT * FROM claims 
      ORDER BY claimed_at DESC 
      LIMIT 10
    `).all(),
    
    db.prepare(`
      SELECT * FROM payments 
      WHERE status = 'paid' 
      ORDER BY created_at DESC 
      LIMIT 10
    `).all(),
  ]);
  
  return {
    stats,
    recentClaims,
    recentPayments,
  };
};