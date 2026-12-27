import { useLive } from '$lib/stellar/liveFlag';
import {
  claimWithPasskey,
  confirmPayment,
  connectWallet,
  fetchPublicInvoice,
  fetchCctpStatus,
  settlementFromStatus,
  loadPaymentTrack,
  clearPaymentTrack,
  InvalidSecretError,
  readWallet,
  releaseFunds,
  sendPayment,
  switchWalletNetwork,
  type PayMock,
  type PublicInvoice,
  type SettlementStepId,
} from './pay.service';

export class PayStore {
  load = $state<'loading' | 'ready' | 'not-found' | 'error'>('loading');
  invoice = $state<PublicInvoice | null>(null);
  network = $state('base');
  wallet = $state<'disconnected' | 'connecting' | 'connected'>('disconnected');
  address = $state<string | null>(null);
  chainOk = $state(true);
  balance = $state<number | null>(null);
  reading = $state(false);
  /** idle | signing | processing (simulate only) | settling (live CCTP) | funded */
  payment = $state<'idle' | 'signing' | 'processing' | 'settling' | 'funded'>('idle');
  switching = $state(false);

  // Settlement tracking (live path)
  activeStep = $state<SettlementStepId>('sent');
  canRelease = $state(false);
  settlementFailed = $state(false);
  lastError = $state<string | null>(null);
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  /** The invoice was already Funded or Released when the page opened. */
  paidBefore = $derived(
    this.invoice?.status === 'Funded' || this.invoice?.status === 'Released'
  );
  needsSwitch = $derived(
    this.wallet === 'connected' && !this.reading && !this.chainOk
  );
  insufficient = $derived(
    this.wallet === 'connected' &&
    !this.reading &&
    this.chainOk &&
    this.balance !== null &&
    !!this.invoice &&
    this.balance < this.invoice.amount
  );
  canPay = $derived(
    this.wallet === 'connected' &&
    !this.reading &&
    this.chainOk &&
    !this.insufficient &&
    this.payment === 'idle'
  );

  async loadInvoice(id: string, mock: PayMock, intent: 'pay' | 'release' = 'pay') {
    this.load = 'loading';
    this.stopPolling();
    try {
      const r = await fetchPublicInvoice(id, mock, intent);
      if (r.kind === 'not-found') {
        this.load = 'not-found';
        return;
      }
      this.invoice = r.invoice;
      this.load = 'ready';

      if (r.invoice.status === 'Funded' || r.invoice.status === 'Released') {
        this.payment = 'funded';
        this.activeStep = 'secured';
        this.canRelease = r.invoice.status === 'Funded';
        clearPaymentTrack(r.invoice.muxedId);
        return;
      }

      // Resume settlement UI if we already burned for this invoice
      const track = loadPaymentTrack(r.invoice.muxedId);
      if (track && intent === 'pay') {
        this.payment = 'settling';
        await this.refreshSettlement();
        this.startPolling();
      }
    } catch {
      this.load = 'error';
    }
  }

  async connect(mock: PayMock) {
    this.wallet = 'connecting';
    try {
      this.address = (await connectWallet()).address;
      this.wallet = 'connected';
      await this.refresh(mock);
    } catch {
      this.wallet = 'disconnected';
    }
  }

  async refresh(mock: PayMock) {
    if (!this.address) return;
    this.reading = true;
    try {
      const r = await readWallet(this.address, this.network, mock);
      this.chainOk = r.onNetwork;
      this.balance = r.balance;
    } finally {
      this.reading = false;
    }
  }

  async switchNetwork(mock: PayMock) {
    this.switching = true;
    try {
      await switchWalletNetwork();
      await this.refresh(mock);
    } finally {
      this.switching = false;
    }
  }

  /** Live: burn → register → settling UI. Simulate: still ends funded. */
  async pay(mock: PayMock): Promise<boolean> {
    if (!this.invoice) return false;
    this.payment = 'signing';
    try {
      const sendResult = await sendPayment(this.invoice, this.network, mock);
      if (sendResult.mode === 'simulate' || !sendResult.burnTx) {
        this.payment = 'processing';
        await confirmPayment(this.invoice, sendResult);
        this.payment = 'funded';
        this.activeStep = 'secured';
        this.canRelease = true;
        if (this.invoice) this.invoice = { ...this.invoice, status: 'Funded' };
        return true;
      }

      // Live CCTP
      await confirmPayment(this.invoice, sendResult);
      this.payment = 'settling';
      this.activeStep = 'sent';
      this.canRelease = false;
      this.settlementFailed = false;
      this.lastError = null;
      await this.refreshSettlement();
      this.startPolling();
      return true;
    } catch (e) {
      console.error(e);
      this.payment = 'idle';
      return false;
    }
  }

  async paySimulate(): Promise<boolean> {
    if (!this.invoice) return false;
    this.payment = 'processing';
    try {
      await confirmPayment(this.invoice, { mode: 'simulate' });
      this.payment = 'funded';
      this.activeStep = 'secured';
      this.canRelease = true;
      this.invoice = { ...this.invoice, status: 'Funded' };
      return true;
    } catch {
      this.payment = 'idle';
      return false;
    }
  }

  async refreshSettlement() {
    if (!this.invoice) return;
    try {
      const data = await fetchCctpStatus(this.invoice.muxedId);
      const s = settlementFromStatus(data);
      this.activeStep = s.activeStep;
      this.canRelease = s.canRelease;
      this.settlementFailed = s.failed;
      this.lastError = s.lastError;

      if (s.invoiceStatus === 'Funded' || s.invoiceStatus === 'Released') {
        this.invoice = { ...this.invoice, status: s.invoiceStatus };
        this.payment = 'funded';
        clearPaymentTrack(this.invoice.muxedId);
        this.stopPolling();
      } else if (s.failed) {
        this.stopPolling();
      }
    } catch (e) {
      console.warn('settlement poll failed', e);
    }
  }

  startPolling() {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      void this.refreshSettlement();
    }, 8_000);
  }

  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

export class ReleaseStore {
  method = $state('passkey');
  claimed = $state(false);
  claiming = $state(false);
  secret = $state('');
  secretError = $state<string | undefined>(undefined);
  status = $state<'idle' | 'releasing' | 'released'>('idle');

  canRelease = $derived(
    this.status === 'idle' &&
    (this.method === 'passkey' ? this.claimed : this.secret.trim().length > 0)
  );

  async claim() {
    this.claiming = true;
    try {
      await claimWithPasskey();
      this.claimed = true;
    } finally {
      this.claiming = false;
    }
  }

  async release(id: string, mock: PayMock): Promise<'ok' | 'invalid' | 'error'> {
    this.status = 'releasing';
    try {
      await releaseFunds(
        id,
        this.method === 'passkey'
          ? { method: 'passkey' }
          : { method: 'secret', secret: this.secret },
        mock
      );

      // Live: confirm invoice is actually Released
      if (useLive() && !mock) {
        const { getInvoice } = await import('$lib/stellar/amanaClient');
        let inv = await getInvoice(Number(id));
        // if URL was muxed, resolve first (same as releaseFunds)
        const status =
          inv && typeof inv.status === 'object' && inv.status && 'tag' in inv.status
            ? (inv.status as { tag: string }).tag
            : String((inv as any)?.status ?? '');
        if (status !== 'Released' && status !== '2') {
          // brief retry for RPC lag
          await new Promise((r) => setTimeout(r, 2000));
          inv = await getInvoice(Number(id));
        }
        const status2 =
          inv && typeof inv.status === 'object' && inv.status && 'tag' in inv.status
            ? (inv.status as { tag: string }).tag
            : String((inv as any)?.status ?? '');
        if (status2 !== 'Released' && status2 !== '2') {
          this.status = 'idle';
          return 'error';
        }
      }

      this.status = 'released';
      return 'ok';
    } catch (e) {
      this.status = 'idle';
      if (e instanceof InvalidSecretError) {
        this.secretError = 'Claim secret is invalid or already used';
        return 'invalid';
      }
      console.error('[release]', e);
      return 'error';
    }
  }
}