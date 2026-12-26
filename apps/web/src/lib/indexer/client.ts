async function getJson<T>(path: string, query: Record<string, string | undefined>): Promise<T> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v != null && v !== '') q.set(k, v);
  }
  const res = await fetch(`/api/indexer/${path}?${q}`);
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`indexer ${res.status}: ${t.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

export const indexer = {
  invoices: (freelancer: string, opts?: { status?: string; limit?: number }) =>
    getJson<{ invoices: import('$lib/types').Invoice[] }>('invoices', {
      freelancer,
      status: opts?.status,
      limit: opts?.limit != null ? String(opts.limit) : undefined,
    }),

  invoice: (id: string) =>
    getJson<{ invoice: import('$lib/types').Invoice }>('invoices/' + encodeURIComponent(id), {}),

  savings: (freelancer: string) =>
    getJson<{
      summary: { principal: number; yield: number; lifetimeYield: number };
      movements: {
        id: string;
        kind: 'autosave' | 'withdrawal' | 'yield';
        amount: number;
        at: string;
        invoiceId?: string;
      }[];
    }>('savings', { freelancer }),

  activity: (freelancer: string, limit = 50) =>
    getJson<{ events: import('$lib/components/features/activity/activity.service').ActivityEvent[] }>(
      'activity',
      { freelancer, limit: String(limit) }
    ),

  dashboard: (freelancer: string) =>
    getJson<{
      balances: {
        liquid: number;
        savings: number;
        savingsYield: number;
        lifetimeYield: number;
        escrow?: number;
        released?: number;
      };
      invoices: import('$lib/types').Invoice[];
    }>('dashboard', { freelancer }),
};