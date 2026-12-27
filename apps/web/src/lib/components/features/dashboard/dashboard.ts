import type { Invoice } from '$lib/types';
import { sampleBalances, sampleInvoices } from '$lib/fixtures/sample';
import { useLive } from '$lib/stellar/liveFlag';
import { getKit, getSavings, getFreelancerAddress } from '$lib/stellar/amanaClient';
import { loadInvoices } from '$lib/components/features/invoices/invoices';
import { fromContractAmount } from '$lib/stellar/mapInvoice';
import { indexer } from '$lib/indexer/client';
import { env } from '$env/dynamic/public';
import { Client as UsdcClient } from 'usdc-bindings';

export interface DashboardData {
  balances: { liquid: number; savings: number; savingsYield: number; lifetimeYield: number };
  invoices: Invoice[];
}

export type Simulate = 'empty' | 'error' | 'slow' | null | undefined;

export async function loadDashboard(simulate?: Simulate): Promise<DashboardData> {
  if (!useLive() || simulate) {
    await new Promise((r) => setTimeout(r, simulate === 'slow' ? 4000 : 600));
    if (simulate === 'error') throw new Error('Could not load the dashboard');
    if (simulate === 'empty') {
      return { balances: { liquid: 0, savings: 0, savingsYield: 0, lifetimeYield: 0 }, invoices: [] };
    }
    return { balances: sampleBalances, invoices: sampleInvoices };
  }

  const freelancer = await getFreelancerAddress();
  const data = await indexer.dashboard(freelancer);

  let liquid = data.balances.liquid ?? 0;
  try {
    const usdc = new UsdcClient({
      contractId: env.PUBLIC_USDC_SAC!,
      networkPassphrase: env.PUBLIC_STELLAR_NETWORK_PASSPHRASE!,
      rpcUrl: env.PUBLIC_STELLAR_RPC_URL!,
    });
    const bal = await usdc.balance({ id: freelancer });
    liquid = fromContractAmount(bal.result);
  } catch (e) {
    console.warn('[dashboard] USDC balance read failed', e);
  }

  return {
    balances: {
      liquid,
      savings: data.balances.savings,
      savingsYield: data.balances.savingsYield,
      lifetimeYield: data.balances.lifetimeYield,
    },
    invoices: data.invoices,
  };
}

/** Created and Funded invoices are "active". */
export function summarise(invoices: Invoice[]) {
  const active = invoices.filter((i) => i.status === 'Created' || i.status === 'Funded');
  return {
    activeCount: active.length,
    activeTotal: active.reduce((sum, i) => sum + i.amount, 0),
    accruedYield: invoices.filter((i) => i.status === 'Funded').reduce((sum, i) => sum + (i.accruedYield ?? 0), 0),
    recent: [...invoices].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5)
  };
}
