import { sampleBalances } from '$lib/fixtures/sample';
import { useLive } from '$lib/stellar/liveFlag';
import {
  getFreelancerAddress,
  getSavings,
  withdrawSavingsOnChain
} from '$lib/stellar/amanaClient';
import { fromContractAmount, toContractAmount } from '$lib/stellar/mapInvoice';
import { indexer } from '$lib/indexer/client';

export type MovementKind = 'autosave' | 'withdrawal' | 'yield';

export interface SavingsMovement {
  id: string;
  kind: MovementKind;
  /** USDC. Positive = money in, negative = money out. Yield uses 4 decimals (D5). */
  amount: number;
  at: string; // ISO
  /** Set for auto-save movements. */
  invoiceId?: string;
}

export interface SavingsSummary {
  /** USDC the freelancer can withdraw today. */
  principal: number;
  /** Accrued yield, 4dp. */
  yield: number;
  lifetimeYield: number;
}

export interface SavingsData { summary: SavingsSummary; movements: SavingsMovement[]; }

/** Dev-only switches so every state can be checked: /savings?mock=empty | error | slow */
export type MockMode = 'empty' | 'error' | 'slow' | 'withdraw-error' | undefined;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchSavings(mock?: MockMode): Promise<SavingsData> {
  if (!useLive() || mock) {
    await wait(mock === 'slow' ? 4000 : 700);
    if (mock === 'error') throw new Error('Savings could not be loaded');
    if (mock === 'empty') {
      return { summary: { principal: 0, yield: 0, lifetimeYield: 0 }, movements: [] };
    }
    return {
      summary: {
        principal: sampleBalances.savings,
        yield: sampleBalances.savingsYield,
        lifetimeYield: sampleBalances.lifetimeYield
      },
      movements: [ /* samples */ ]
    };
  }

  /* const freelancer = await getFreelancerAddress();
  const bal = await getSavings(freelancer);
  const principal =
    bal?.principal != null ? fromContractAmount(bal.principal) : 0;

  return {
    summary: { principal, yield: 0, lifetimeYield: 0 },
    movements: []
  }; */

  const freelancer = await getFreelancerAddress();
  // History from indexer; principal can prefer on-chain for accuracy
  const data = await indexer.savings(freelancer);

  try {
    const bal = await getSavings(freelancer);
    if (bal?.principal != null) {
      data.summary.principal = fromContractAmount(bal.principal);
    }
  } catch {
    /* use indexed principal */
    
  }

  return data;
}

export async function submitWithdrawal(amount: number, mock?: MockMode): Promise<void> {
  if (!useLive() || mock) {
    await wait(800);
    if (mock === 'withdraw-error') throw new Error('Withdrawal rejected');
    return;
  }

  const freelancer = await getFreelancerAddress();
  await withdrawSavingsOnChain(freelancer, toContractAmount(amount));
}

export async function settleWithdrawal(): Promise<void> {
  if (!useLive()) await wait(2200);
}
