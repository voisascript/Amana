import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { schema } from '../db/client.js';

function num(v: unknown): number {
  if (v == null) return 0;
  return Number(v);
}

function iso(d: Date | string | null | undefined): string | undefined {
  if (!d) return undefined;
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

/** Map DB invoice → frontend Invoice shape (no claim secret). */
export function mapInvoiceRow(row: typeof schema.invoices.$inferSelect) {
  return {
    id: row.id.toString(),
    amount: num(row.amount),
    saveRatio: row.saveBps / 100,
    status: row.status as 'Created' | 'Funded' | 'Released' | 'Cancelled',
    description: row.description ?? undefined,
    freelancer: row.freelancer,
    client: row.client ?? undefined,
    muxedId: row.muxedId.toString(),
    createdAt: iso(row.createdAt) ?? new Date().toISOString(),
    fundedAt: iso(row.fundedAt),
    releasedAt: iso(row.releasedAt),
    cancelledAt: iso(row.cancelledAt),
  };
}

export async function listInvoices(
  db: Db,
  opts: { freelancer: string; status?: string; limit?: number }
) {
  const limit = Math.min(opts.limit ?? 100, 200);
  const conditions = [eq(schema.invoices.freelancer, opts.freelancer)];
  if (opts.status) conditions.push(eq(schema.invoices.status, opts.status));

  const rows = await db
    .select()
    .from(schema.invoices)
    .where(and(...conditions))
    .orderBy(desc(schema.invoices.createdAt))
    .limit(limit);

  return rows.map(mapInvoiceRow);
}

export async function getInvoice(db: Db, id: string) {
  const [row] = await db
    .select()
    .from(schema.invoices)
    .where(eq(schema.invoices.id, BigInt(id)))
    .limit(1);
  return row ? mapInvoiceRow(row) : null;
}

export async function getSavings(db: Db, freelancer: string) {
  const [bal] = await db
    .select()
    .from(schema.savingsBalances)
    .where(eq(schema.savingsBalances.freelancer, freelancer))
    .limit(1);

  const movements = await db
    .select()
    .from(schema.savingsMovements)
    .where(eq(schema.savingsMovements.freelancer, freelancer))
    .orderBy(desc(schema.savingsMovements.createdAt))
    .limit(50);

  return {
    summary: {
      principal: num(bal?.principal),
      yield: 0,
      lifetimeYield: 0,
    },
    movements: movements.map((m) => ({
      id: m.id.toString(),
      kind: m.kind as 'autosave' | 'withdrawal' | 'yield',
      amount: num(m.amount),
      at: iso(m.createdAt) ?? new Date().toISOString(),
      invoiceId: m.invoiceId != null ? m.invoiceId.toString() : undefined,
    })),
  };
}

export async function getActivity(
  db: Db,
  opts: { freelancer: string; limit?: number }
) {
  const limit = Math.min(opts.limit ?? 50, 100);

  // Invoice events for this freelancer's invoices
  const invEvents = await db.execute(sql`
    SELECT e.id, e.type, e.payload, e.tx_hash, e.created_at, e.invoice_id,
           i.amount AS inv_amount, i.status AS inv_status
    FROM events e
    JOIN invoices i ON i.id = e.invoice_id
    WHERE i.freelancer = ${opts.freelancer}
      AND e.type IN ('inv_crt', 'inv_fnd', 'inv_rel', 'inv_cnl')
    ORDER BY e.created_at DESC
    LIMIT ${limit}
  `);

  // Savings movements for freelancer
  const sav = await db
    .select()
    .from(schema.savingsMovements)
    .where(eq(schema.savingsMovements.freelancer, opts.freelancer))
    .orderBy(desc(schema.savingsMovements.createdAt))
    .limit(limit);

  type Row = Record<string, unknown>;
  const invRows = (Array.isArray(invEvents) ? invEvents : (invEvents as { rows?: Row[] }).rows ?? []) as Row[];

  const word: Record<string, string> = {
    inv_crt: 'created',
    inv_fnd: 'funded',
    inv_rel: 'released',
    inv_cnl: 'cancelled',
  };

  const invoiceEvents = invRows.map((r) => {
    const type = String(r.type);
    const statusMap: Record<string, string> = {
      inv_crt: 'Created',
      inv_fnd: 'Funded',
      inv_rel: 'Released',
      inv_cnl: 'Cancelled',
    };
    return {
      id: `e-${r.id}`,
      type: 'invoice' as const,
      title: `INV-${r.invoice_id} ${word[type] ?? type}`,
      at: iso(r.created_at as Date) ?? new Date().toISOString(),
      amount: num(r.inv_amount),
      invoiceId: String(r.invoice_id),
      status: statusMap[type] as 'Created' | 'Funded' | 'Released' | 'Cancelled',
    };
  });

  const savingsEvents = sav.map((m) => {
    const titles: Record<string, string> = {
      yield: 'Yield credited',
      withdrawal: 'Withdrawal',
      autosave: m.invoiceId != null ? `Auto-save from INV-${m.invoiceId}` : 'Auto-save',
    };
    return {
      id: `s-${m.id}`,
      type: 'savings' as const,
      title: titles[m.kind] ?? m.kind,
      at: iso(m.createdAt) ?? new Date().toISOString(),
      amount: num(m.amount),
      savingsKind: m.kind as 'yield' | 'withdrawal' | 'autosave',
      invoiceId: m.invoiceId != null ? m.invoiceId.toString() : undefined,
    };
  });

  return [...invoiceEvents, ...savingsEvents]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit);
}

export async function getDashboard(db: Db, freelancer: string) {
  const invoices = await listInvoices(db, { freelancer, limit: 50 });
  const savings = await getSavings(db, freelancer);

  const escrow = invoices
    .filter((i) => i.status === 'Funded')
    .reduce((s, i) => s + i.amount, 0);

  // Lifetime liquid released from event payloads when present
  const rel = await db.execute(sql`
    SELECT COALESCE(SUM((e.payload->>'liquid')::numeric), 0) AS liquid
    FROM events e
    JOIN invoices i ON i.id = e.invoice_id
    WHERE i.freelancer = ${freelancer} AND e.type = 'inv_rel'
  `);
  const relRows = (Array.isArray(rel) ? rel : (rel as { rows?: Row[] }).rows ?? []) as {
    liquid?: unknown;
  }[];
  const releasedLiquid = num(relRows[0]?.liquid);

  return {
    balances: {
      liquid: 0, // wallet USDC stays on-chain in UI if needed
      savings: savings.summary.principal,
      savingsYield: 0,
      lifetimeYield: 0,
      escrow,
      released: releasedLiquid,
    },
    invoices,
  };
}

type Row = Record<string, unknown>;