import { sampleBalances, sampleInvoices, sampleUser } from '$lib/fixtures/sample';
import { getConfig, getFreelancerAddress, getInvoice, getSavings } from '$lib/stellar/amanaClient';
import { useLive } from '$lib/stellar/liveFlag';
import { fromContractAmount, mapContractInvoice } from '$lib/stellar/mapInvoice';
import { Client as UsdcClient } from 'usdc-bindings';
import { env } from '$env/dynamic/public';
import type { Invoice } from '$lib/types';

/** Dev only: /settings?mock=slow | error | empty | nobalance */
export type SettingsMock = 'slow' | 'error' | 'empty' | 'nobalance' | undefined;

export interface Money {
  liquid: number;
  savings: number;
  /** null when the live contract reads cannot provide it yet. */
  savingsYield: number | null;
  lifetimeYield: number | null;
  released: number;
  escrow: number;
  invoices: Invoice[];
  updatedAt: Date;
}

const DEMO_ADDRESS = `CBQ7${'SAMPLE'.repeat(8)}X4KD`;

export const isTestnet = () => !env.PUBLIC_STELLAR_NETWORK_PASSPHRASE?.startsWith('Public Global');

const total = (list: Invoice[], status: Invoice['status']) =>
  list.filter((i) => i.status === status).reduce((sum, i) => sum + i.amount, 0);

/** loadInvoices() returns every freelancer's invoices, so filter by owner here. */
async function ownInvoices(address: string): Promise<Invoice[]> {
  const next = Number((await getConfig()).next_invoice_id);
  const out: Invoice[] = [];
  for (let id = 1; id < next; id++) {
    // A failed read throws: a partial total would be wrong.
    const raw = await getInvoice(id);
    if (raw.freelancer === address) out.push(mapContractInvoice(raw));
  }
  return out;
}

async function loadMoney(address: string, mock: SettingsMock): Promise<Money> {
  let invoices: Invoice[];
  let base: Pick<Money, 'liquid' | 'savings' | 'savingsYield' | 'lifetimeYield'>;

  if (!useLive() || mock) {
    if (mock === 'nobalance') throw new Error('Balances unavailable');
    const empty = mock === 'empty';
    invoices = empty ? [] : sampleInvoices;
    base = empty ? { liquid: 0, savings: 0, savingsYield: 0, lifetimeYield: 0 } : sampleBalances;
  } else {
    const usdc = new UsdcClient({
      contractId: env.PUBLIC_USDC_SAC!,
      networkPassphrase: env.PUBLIC_STELLAR_NETWORK_PASSPHRASE!,
      rpcUrl: env.PUBLIC_STELLAR_RPC_URL!
    });
    const [liquid, savings, own] = await Promise.all([
      usdc.balance({ id: address }),
      getSavings(address),
      ownInvoices(address)
    ]);
    invoices = own;
    base = {
      liquid: fromContractAmount(liquid.result),
      savings: savings ? fromContractAmount(savings.principal) : 0,
      savingsYield: null,
      lifetimeYield: null
    };
  }

  return { ...base, invoices, released: total(invoices, 'Released'), escrow: total(invoices, 'Funded'), updatedAt: new Date() };
}

export class SettingsStore {
  status = $state<'loading' | 'error' | 'ready'>('loading');
  address = $state('');
  device = $state('');
  money = $state.raw<Money | null>(null);
  moneyStatus = $state<'loading' | 'error' | 'ready'>('loading');

  async load(mock?: SettingsMock) {
    this.status = 'loading';
    try {
      if (mock === 'slow') await new Promise((r) => setTimeout(r, 4000));
      if (mock === 'error') throw new Error('Settings could not be loaded');
      const live = useLive() && !mock;
      this.address = live ? await getFreelancerAddress() : DEMO_ADDRESS;
      this.device = live ? 'Passkey · Smart Account' : sampleUser.device;
      this.status = 'ready';
    } catch {
      this.status = 'error';
      return;
    }
    await this.loadBalances(mock);
  }

  async loadBalances(mock?: SettingsMock) {
    this.moneyStatus = 'loading';
    try {
      this.money = await loadMoney(this.address, mock);
      this.moneyStatus = 'ready';
    } catch {
      this.moneyStatus = 'error';
    }
  }
}

/** Never includes claim secrets or payment links. */
export function exportCsv(invoices: Invoice[]) {
  // Quote every cell and defuse spreadsheet formulas in free text.
  const cell = (v: unknown) => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;
  const rows = [
    ['Invoice', 'Amount (USDC)', 'Save %', 'Status', 'Created', 'Funded', 'Released', 'Description'],
    ...invoices.map((i) => [i.id, i.amount.toFixed(2), i.saveRatio, i.status, i.createdAt, i.fundedAt, i.releasedAt, i.description])
  ];
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(',')).join('\n')], { type: 'text/csv' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: 'amana-activity.csv' });
  link.click();
  URL.revokeObjectURL(url);
}
