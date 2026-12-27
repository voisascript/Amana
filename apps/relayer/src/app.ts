import { Hono } from 'hono';
import { logger as honoLogger } from 'hono/logger';
import { config } from './config.js';
import { logger } from './logger.js';
import { checkDb } from './db/client.js';
import { pollOnce } from './indexer/poller.js';
import { getDb, schema } from './db/client.js';
import { desc, eq } from 'drizzle-orm';
import { callOnDeposit } from './stellar/onDeposit.js';
import { claimOnce } from './claimer/poller.js';
import { cors } from 'hono/cors';
import {
  listInvoices,
  getInvoice,
  getSavings,
  getActivity,
  getDashboard,
} from './api/reads.js';
import { callReleaseWithSecret } from './stellar/releaseWithSecret.js';

const app = new Hono();

// Request logging (dev-friendly)
app.use('*', honoLogger());
app.use(
  '/cctp/*',
  cors({
    origin: [
      'http://localhost:5173', 
      'http://127.0.0.1:5173', 
      'http://localhost:4173', 
      'https://refactored-space-spork-xrvvrxqvx5xjfpgj5-5173.app.github.dev/'
    ],
    allowMethods: ['POST', 'GET', 'OPTIONS'],
    allowHeaders: ['Content-Type']
  })
);

app.use(
  '/api/*',
  cors({
    origin: [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:4173',
      // add your codespace / deploy origins
      'https://refactored-space-spork-xrvvrxqvx5xjfpgj5-5173.app.github.dev/'
    ],
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
  })
);

// Allow JSON.stringify to serialize BigInt values as strings
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

/**
 * GET /health
 * Exit criterion for B1 — must return 200 with basic service info.
 */
app.get('/health', async (c) => {
  const dbOk = config.DATABASE_URL ? await checkDb() : null;

  return c.json({
    status: dbOk === false ? 'degraded' : 'ok',
    service: 'amana-relayer',
    version: '0.1.0',
    env: config.NODE_ENV,
    stellar: {
      rpc: config.STELLAR_RPC_URL,
      network: config.STELLAR_NETWORK_PASSPHRASE,
      amanaCoreId: config.AMANA_CORE_ID,
    },
    hasRelayerKey: Boolean(config.RELAYER_SECRET_KEY),
    hasDatabaseUrl: Boolean(config.DATABASE_URL),
    database: dbOk === null ? 'not_configured' : dbOk ? 'up' : 'down',
    timestamp: new Date().toISOString(),
  });
});

app.post('/admin/indexer/tick', async (c) => {
  // optional: require ADMIN_API_KEY header
  if (config.ADMIN_API_KEY) {
    const key = c.req.header('x-admin-key');
    if (key !== config.ADMIN_API_KEY) return c.json({ error: 'unauthorized' }, 401);
  }
  await pollOnce();
  return c.json({ ok: true });
});

app.get('/admin/indexer/status', async (c) => {
  if (!config.DATABASE_URL) return c.json({ configured: false });
  const db = getDb();
  const state = await db.select().from(schema.indexerState);
  const recent = await db
    .select()
    .from(schema.events)
    .orderBy(desc(schema.events.id))
    .limit(10);
  return c.json({ configured: true, state, recentEvents: recent });
});

/** Frontend calls this right after a successful burn */
app.post('/cctp/register', async (c) => {
  const body = await c.req.json();
  const muxedId = BigInt(body.muxedId);
  const amountStellar = String(body.amountStellar); // 7-dec integer string
  const amountEvm = body.amountEvm != null ? String(body.amountEvm) : null;
  const burnTx = String(body.burnTx || '');
  const sourceChain = String(body.sourceChain || 'base');
  const sourceDomain =
    body.sourceDomain != null
      ? Number(body.sourceDomain)
      : sourceChain.toLowerCase().includes('arbitrum')
        ? 3
        : 6;

  if (!config.DATABASE_URL) return c.json({ error: 'db not configured' }, 500);

  const db = getDb();

  // idempotent on burnTx
  if (burnTx) {
    const existing = await db
      .select()
      .from(schema.cctpTransfers)
      .where(eq(schema.cctpTransfers.burnTx, burnTx))
      .limit(1);
    if (existing[0]) return c.json({ ok: true, id: existing[0].id.toString(), deduped: true });
  }

  const [row] = await db
    .insert(schema.cctpTransfers)
    .values({
      muxedId,
      amountEvm,
      amountStellar,
      sourceChain,
      sourceDomain,
      burnTx: burnTx || null,
      status: 'pending',
      attempts: 0,
      createdAt: new Date(),
      updatedAt: new Date()
    })
    .returning();

  return c.json({ ok: true, id: row.id.toString() });
});

/** Demo / judge escape hatch */
app.post('/cctp/force-claim', async (c) => {
  if (config.ADMIN_API_KEY) {
    const key = c.req.header('x-admin-key');
    if (key !== config.ADMIN_API_KEY) return c.json({ error: 'unauthorized' }, 401);
  }
  const body = await c.req.json();
  const muxedId = BigInt(body.muxedId);
  const amount7 = BigInt(body.amount7);

  // For demos when CCTP is slow: you may need transfer-then-deposit.
  // Wire transferUsdcToCore here if skipTransfer fails.
  const txHash = await callOnDeposit(muxedId, amount7);

  if (config.DATABASE_URL) {
    const db = getDb();
    await db.insert(schema.cctpTransfers).values({
      muxedId,
      amountStellar: amount7.toString(),
      status: 'claimed',
      onDepositTx: txHash,
      sourceChain: 'force',
      attempts: 1,
      createdAt: new Date(),
      updatedAt: new Date()
    });
  }

  return c.json({ ok: true, txHash });
});

app.post('/admin/claimer/tick', async (c) => {
  if (config.ADMIN_API_KEY) {
    const key = c.req.header('x-admin-key');
    if (key !== config.ADMIN_API_KEY) return c.json({ error: 'unauthorized' }, 401);
  }
  await claimOnce();
  return c.json({ ok: true });
});

app.get('/cctp/transfers/:id', async (c) => {
  if (!config.DATABASE_URL) return c.json({ error: 'db not configured' }, 500);
  const id = BigInt(c.req.param('id'));
  const db = getDb();
  const [row] = await db
    .select()
    .from(schema.cctpTransfers)
    .where(eq(schema.cctpTransfers.id, id))
    .limit(1);
  if (!row) return c.json({ error: 'not_found' }, 404);
  return c.json(row);
});

app.post('/api/v1/release-with-secret', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const invoiceId = BigInt(String(body.invoiceId ?? ''));
  const claimSecret = String(body.claimSecret ?? '').trim();

  if (!claimSecret) return c.json({ error: 'claimSecret required' }, 400);

  try {
    const txHash = await callReleaseWithSecret(invoiceId, claimSecret);
    return c.json({ ok: true, txHash });
  } catch (e: any) {
    const msg = String(e?.message || e);
    const status =
      /ClaimSecretMismatch|ClaimSecretUsed|#9|#8|64 hex/i.test(msg) ? 400 : 500;
    return c.json({ error: msg }, status);
  }
});

/**
 * Client status page polls this by muxed id.
 * Returns latest CCTP transfer + invoice row (if indexed).
 */
app.get('/cctp/status/:muxedId', async (c) => {
  if (!config.DATABASE_URL) return c.json({ error: 'db not configured' }, 500);

  let muxedId: bigint;
  try {
    muxedId = BigInt(c.req.param('muxedId'));
  } catch {
    return c.json({ error: 'invalid_muxed_id' }, 400);
  }

  const db = getDb();

  const transfers = await db
    .select()
    .from(schema.cctpTransfers)
    .where(eq(schema.cctpTransfers.muxedId, muxedId))
    .orderBy(desc(schema.cctpTransfers.id))
    .limit(1);

  const transfer = transfers[0] ?? null;

  const invoices = await db
    .select()
    .from(schema.invoices)
    .where(eq(schema.invoices.muxedId, muxedId))
    .limit(1);

  const invoice = invoices[0] ?? null;

  return c.json({
    muxedId: muxedId.toString(),
    transfer: transfer
      ? {
          id: transfer.id.toString(),
          status: transfer.status,
          burnTx: transfer.burnTx,
          forwardTx: transfer.forwardTx ?? null,
          onDepositTx: transfer.onDepositTx,
          attempts: transfer.attempts,
          lastError: transfer.lastError,
          updatedAt: transfer.updatedAt,
          createdAt: transfer.createdAt,
        }
      : null,
    invoice: invoice
      ? {
          id: invoice.id.toString(),
          status: invoice.status,
          amount: invoice.amount,
          fundedAt: invoice.fundedAt,
          releasedAt: invoice.releasedAt,
        }
      : null,
  });
});

function requireFreelancer(c: { req: { query: (k: string) => string | undefined } }) {
  const f = c.req.query('freelancer')?.trim();
  if (!f) return null;
  return f;
}

app.get('/api/v1/invoices', async (c) => {
  if (!config.DATABASE_URL) return c.json({ error: 'db not configured' }, 500);
  const freelancer = requireFreelancer(c);
  if (!freelancer) return c.json({ error: 'freelancer required' }, 400);
  const status = c.req.query('status') || undefined;
  const limit = Number(c.req.query('limit') || 100);
  const db = getDb();
  const invoices = await listInvoices(db, { freelancer, status, limit });
  return c.json({ invoices });
});

app.get('/api/v1/invoices/:id', async (c) => {
  if (!config.DATABASE_URL) return c.json({ error: 'db not configured' }, 500);
  const db = getDb();
  const inv = await getInvoice(db, c.req.param('id'));
  if (!inv) return c.json({ error: 'not_found' }, 404);
  // Never return claim secrets
  return c.json({ invoice: inv });
});

app.get('/api/v1/savings', async (c) => {
  if (!config.DATABASE_URL) return c.json({ error: 'db not configured' }, 500);
  const freelancer = requireFreelancer(c);
  if (!freelancer) return c.json({ error: 'freelancer required' }, 400);
  const db = getDb();
  return c.json(await getSavings(db, freelancer));
});

app.get('/api/v1/activity', async (c) => {
  if (!config.DATABASE_URL) return c.json({ error: 'db not configured' }, 500);
  const freelancer = requireFreelancer(c);
  if (!freelancer) return c.json({ error: 'freelancer required' }, 400);
  const limit = Number(c.req.query('limit') || 50);
  const db = getDb();
  const events = await getActivity(db, { freelancer, limit });
  return c.json({ events });
});

app.get('/api/v1/dashboard', async (c) => {
  if (!config.DATABASE_URL) return c.json({ error: 'db not configured' }, 500);
  const freelancer = requireFreelancer(c);
  if (!freelancer) return c.json({ error: 'freelancer required' }, 400);
  const db = getDb();
  return c.json(await getDashboard(db, freelancer));
});

/**
 * Root — tiny landing so Render health checks / browsers don't 404.
 */
app.get('/', (c) => {
  return c.json({
    name: 'Amana Relayer',
    docs: 'See apps/relayer/README.md',
    health: '/health',
  });
});

// 404
app.notFound((c) => c.json({ error: 'not_found' }, 404));

// Error handler
app.onError((err, c) => {
  logger.error({ err }, 'Unhandled error');
  return c.json({ error: 'internal_error', message: err.message }, 500);
});

export { app };