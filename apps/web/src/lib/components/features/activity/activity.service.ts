import { sampleInvoices } from '$lib/fixtures/sample';
import type { InvoiceStatus } from '$lib/types';
import { useLive } from '$lib/stellar/liveFlag';
import { getFreelancerAddress } from '$lib/stellar/amanaClient';
import { indexer } from '$lib/indexer/client';

export type SavingsEventKind = 'yield' | 'withdrawal' | 'autosave';
export interface ActivityEvent {
  id: string;
  type: 'invoice' | 'savings';
  title: string;
  at: string; // ISO
  /** USDC. Savings: signed (+ in, − out). Invoice: the invoice amount. */
  amount: number;
  invoiceId?: string;
  status?: InvoiceStatus;          // invoice events
  savingsKind?: SavingsEventKind;  // savings events
}

/** Dev only: /activity?mock=empty | error | slow */
export type ActivityMock = 'empty' | 'error' | 'slow' | undefined;

// TODO(chain): replace with the indexed invoice and savings events. Until then the feed is built from the design sample content.
// The savings rows mirror the Savings screen sample (times are illustrative).
export async function fetchActivity(mock?: ActivityMock): Promise<ActivityEvent[]> {
  if (!useLive() || mock) {
    await new Promise((r) => setTimeout(r, mock === 'slow' ? 4000 : 700));
    if (mock === 'error') throw new Error('Activity could not be loaded');
    if (mock === 'empty') return [];
    const invoiceEvents: ActivityEvent[] = sampleInvoices.flatMap((i) => {
      const e = (status: InvoiceStatus, at: string | undefined, word: string): ActivityEvent[] =>
        at ? [{ id: `${i.id}-${status}`, type: 'invoice', title: `${i.id} ${word}`, at, amount: i.amount, invoiceId: i.id, status }] : [];
      return [...e('Created', i.createdAt, 'created'), ...e('Funded', i.fundedAt, 'funded'), ...e('Released', i.releasedAt, 'released'), ...e('Cancelled', i.cancelledAt, 'cancelled')];
    });
    const savingsEvents: ActivityEvent[] = [
      { id: 's-yield', type: 'savings', title: 'Yield credited', at: '2026-12-08T00:00:00', amount: 14.2731, savingsKind: 'yield' },
      { id: 's-withdraw', type: 'savings', title: 'Withdrawal', at: '2026-12-03T16:05:00', amount: -100, savingsKind: 'withdrawal' },
      { id: 's-auto', type: 'savings', title: 'Auto-save from INV-1041', at: '2026-12-01T09:30:00', amount: 45, savingsKind: 'autosave' }
    ];
    return [...invoiceEvents, ...savingsEvents].sort((a, b) => b.at.localeCompare(a.at));
  }

  const freelancer = await getFreelancerAddress();
  const { events } = await indexer.activity(freelancer);
  return events;
}
