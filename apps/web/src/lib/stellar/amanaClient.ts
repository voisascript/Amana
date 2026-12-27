import { Buffer } from 'buffer';
import { SmartAccountKit, IndexedDBStorage } from 'smart-account-kit';
import {
  Client,
  networks,
  type Config,
  type Invoice,
  type SavingsBalance,
  type CreateInvoiceResult
} from 'bindings';
import { env } from '$env/dynamic/public';
import { nativeToScVal } from '@stellar/stellar-sdk';
import type { Option } from '@stellar/stellar-sdk/contract';

const RPC = (env.PUBLIC_STELLAR_RPC_URL as string) || 'https://soroban-testnet.stellar.org';
const PASSPHRASE =
  (env.PUBLIC_STELLAR_NETWORK_PASSPHRASE as string) ||
  networks.testnet.networkPassphrase;
const CORE_ID =
  (env.PUBLIC_AMANA_CORE_ID as string) || networks.testnet.contractId;

/** stellar-accounts v0.8.0 + prior builds accepted for connect/sign */
const ACCOUNT_WASM_HASH =
  (env.PUBLIC_ACCOUNT_WASM_HASH as string) ||
  'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';

const WEBAUTHN_VERIFIER =
  (env.PUBLIC_WEBAUTHN_VERIFIER_ADDRESS as string) ||
  (env.PUBLIC_WEBAUTHN_VERIFIER as string) || // legacy alias
  '';

const RELAYER_URL = (env.PUBLIC_RELAYER_URL as string) || '/api/relayer';

const NATIVE_TOKEN =
  (env.PUBLIC_NATIVE_TOKEN_CONTRACT as string) ||
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

const ACCEPTED_WASM_HASHES = [
  'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1', // v0.8.0
  '203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f', // v0.7.3
  '1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a'  // older
];

let kitSingleton: SmartAccountKit | null = null;

function assertKitConfig() {
  if (!ACCOUNT_WASM_HASH || ACCOUNT_WASM_HASH.length < 60) {
    throw new Error(
      'PUBLIC_ACCOUNT_WASM_HASH is missing or invalid. Set it in apps/web/.env'
    );
  }
  if (!WEBAUTHN_VERIFIER || !WEBAUTHN_VERIFIER.startsWith('C')) {
    throw new Error(
      'PUBLIC_WEBAUTHN_VERIFIER_ADDRESS is missing or invalid (got: ' +
      JSON.stringify(WEBAUTHN_VERIFIER || '(empty)') +
      '). Must be a C… contract address, not the string "auth".'
    );
  }
}

/** Singleton Smart Account Kit. Safe to call from browser only. */
export function getKit(): SmartAccountKit {
  if (typeof window === 'undefined') {
    throw new Error('SmartAccountKit is browser-only');
  }
  if (!kitSingleton) {
    assertKitConfig();
    kitSingleton = new SmartAccountKit({
      rpcUrl: RPC,
      networkPassphrase: PASSPHRASE,
      accountWasmHash: ACCOUNT_WASM_HASH,
      acceptedWasmHashes: ACCEPTED_WASM_HASHES,
      acceptedBirthWasmHashes: [ACCOUNT_WASM_HASH],
      webauthnVerifierAddress: WEBAUTHN_VERIFIER,
      storage: new IndexedDBStorage(),
      relayerUrl: RELAYER_URL,
      rpName: 'Amana',
      sessionExpiryMs: 7 * 24 * 60 * 60 * 1000
    });
  }
  return kitSingleton;
}

export function getNativeTokenContract(): string {
  return NATIVE_TOKEN;
}

function viewClient() {
  return new Client({
    contractId: CORE_ID,
    networkPassphrase: PASSPHRASE,
    rpcUrl: RPC
  });
}

function unwrapResult<T>(r: unknown): T {
  if (r && typeof r === 'object') {
    const o = r as Record<string, unknown>;
    if (typeof o.unwrap === 'function') return (o.unwrap as () => T)();
    if ('ok' in o) return o.ok as T;
    if ('_ok' in o) return o._ok as T;
  }
  return r as T;
}

function unwrapOption<T>(r: unknown): T | null {
  if (r == null) return null;
  if (typeof r === 'object' && r !== null && 'tag' in r) {
    const o = r as { tag: string; values?: readonly [T] };
    return o.tag === 'Some' && o.values ? o.values[0] : null;
  }
  return r as T;
}

// ---------- Views ----------

export async function getConfig(): Promise<Config> {
  const tx = await viewClient().get_config();
  return tx.result as Config;
}

export async function getInvoice(id: number | bigint): Promise<Invoice> {
  const tx = await viewClient().get_invoice({ invoice_id: BigInt(id) });
  return unwrapResult<Invoice>(tx.result);
}

export async function getSavings(freelancer: string): Promise<SavingsBalance | null> {
  const tx = await viewClient().get_savings({ freelancer });
  return unwrapOption<SavingsBalance>(tx.result);
}

export async function getInvoiceIdByMuxed(muxedId: number | bigint): Promise<bigint | null> {
  const tx = await viewClient().get_invoice_id_by_muxed({ muxed_id: BigInt(muxedId) });
  return unwrapOption<bigint>(tx.result);
}

// ---------- Writes ----------

/**
 * Create invoice on-chain via Passkey smart account.
 * Uses bindings for correct XDR encoding, kit for auth + fee sponsorship.
 */
export async function createInvoiceOnChain(params: {
  freelancer: string;
  amount: bigint;
  saveBps: number;
  description: string;
  client?: string | null;
  /** 32-byte secret generated in the browser; required for Approach B */
  claimSecret: Uint8Array;
}): Promise<{ invoiceId: number; claimSecret: Uint8Array; muxedId: number }> {
  const kit = getKit();
  const freelancer = await getFreelancerAddress();

  if (!params.claimSecret || params.claimSecret.length !== 32) {
    throw new Error('claimSecret must be exactly 32 bytes');
  }

  // Keep the encoding path that already works for you (ScVals).
  // claim_secret = BytesN<32> / buffer
  const clientScVal =
    params.client && params.client.length > 0
      ? nativeToScVal(params.client, { type: 'address' })
      : nativeToScVal(null); // Option::None — if this fails, use freelancer Some path below

  const args = [
    nativeToScVal(freelancer, { type: 'address' }),
    nativeToScVal(params.amount, { type: 'i128' }),
    nativeToScVal(Number(params.saveBps), { type: 'u32' }),
    nativeToScVal(params.description || 'Invoice', { type: 'string' }),
    clientScVal,
    nativeToScVal(Buffer.from(params.claimSecret), { type: 'bytes' })
    // If kit rejects type:'bytes', try without type or:
    // nativeToScVal(Buffer.from(params.claimSecret))
  ];

  // Fallback if Option None still traps: pass Some(freelancer) instead of null
  // const args = [
  //   nativeToScVal(freelancer, { type: 'address' }),
  //   nativeToScVal(params.amount, { type: 'i128' }),
  //   nativeToScVal(Number(params.saveBps), { type: 'u32' }),
  //   nativeToScVal(params.description || 'Invoice', { type: 'string' }),
  //   nativeToScVal(freelancer, { type: 'address' }),
  //   nativeToScVal(Buffer.from(params.claimSecret), { type: 'bytes' })
  // ];

  console.info('[createInvoiceOnChain] execute args', {
    core: CORE_ID,
    freelancer,
    amount: params.amount.toString(),
    saveBps: Number(params.saveBps),
    description: params.description || 'Invoice',
    client: params.client ?? null,
    claimSecretLen: params.claimSecret.length
  });

  const result = await kit.executeAndSubmit(CORE_ID, 'create_invoice', args);
  const anyResult = result as any;

  console.info('[createInvoiceOnChain] raw result', anyResult);

  if (anyResult && anyResult.success === false) {
    const err = anyResult.error;
    console.error('[createInvoiceOnChain] submit failed', {
      message: err?.message,
      code: err?.code,
      contractCode: err?.contractCode,
      contractErrorName: err?.contractErrorName,
      raw: anyResult
    });
    throw new Error(
      String(
        err?.message ||
          err?.contractErrorName ||
          err?.code ||
          'executeAndSubmit failed'
      )
    );
  }

  // Prefer kit return if present; otherwise recover id from chain.
  // Always trust the client-held secret.
  let invoiceId = 0;
  let muxedId = 0;

  let ret =
    anyResult?.returnValue ??
    anyResult?.result ??
    anyResult?.value ??
    null;

  if (ret && typeof ret === 'object') {
    if (typeof (ret as any).unwrap === 'function') {
      try {
        ret = (ret as any).unwrap();
      } catch {
        /* ignore */
      }
    } else if ('ok' in (ret as object)) {
      ret = (ret as any).ok;
    } else if ('_ok' in (ret as object)) {
      ret = (ret as any)._ok;
    }
  }

  invoiceId = Number((ret as any)?.invoice_id ?? (ret as any)?.invoiceId);
  muxedId = Number(
    (ret as any)?.muxed_id ?? (ret as any)?.muxedId ?? invoiceId
  );

  if (!Number.isFinite(invoiceId) || invoiceId <= 0) {
    const config = await getConfig();
    invoiceId = Number(config.next_invoice_id) - 1;
    muxedId = invoiceId;
    console.warn(
      '[createInvoiceOnChain] no returnValue; recovered invoiceId from get_config',
      { invoiceId, hash: anyResult?.hash }
    );
  }

  if (!Number.isFinite(invoiceId) || invoiceId <= 0) {
    throw new Error(
      'Create may have succeeded but invoice id could not be resolved.'
    );
  }

  try {
    const inv = await getInvoice(invoiceId);
    muxedId = Number(inv.muxed_id ?? invoiceId);
  } catch (e) {
    console.warn('[createInvoiceOnChain] getInvoice after create failed', e);
  }

  return {
    invoiceId,
    claimSecret: params.claimSecret, // ← always the browser-generated secret
    muxedId: Number.isFinite(muxedId) && muxedId > 0 ? muxedId : invoiceId
  };
}

export async function cancelInvoiceOnChain(invoiceId: number | bigint) {
  const kit = getKit();
  await getFreelancerAddress();
  await kit.executeAndSubmit(CORE_ID, 'cancel_invoice', [BigInt(invoiceId)]);
}

export async function withdrawSavingsOnChain(freelancer: string, amount: bigint) {
  const kit = getKit();
  await getFreelancerAddress();
  await kit.executeAndSubmit(CORE_ID, 'withdraw_savings', [freelancer, amount]);
}

/** Secret path is permissionless — submitted by the relayer, not Passkey. */
export async function releaseWithSecretOnChain(
  invoiceId: number | bigint,
  claimSecret: Uint8Array | string
) {
  let hex: string;
  if (typeof claimSecret === 'string') {
    hex = claimSecret.trim().replace(/^0x/i, '');
  } else {
    hex = Buffer.from(claimSecret).toString('hex');
  }
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('Claim secret must be 64 hex characters (32 bytes)');
  }

  const res = await fetch('/api/release-with-secret', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      invoiceId: String(invoiceId),
      claimSecret: hex,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(String(data.error || data.message || `release failed (${res.status})`));
  }
  return data;
}

export async function claimReleaserOnChain(invoiceId: number | bigint, client: string) {
  const kit = getKit();
  const args = [
    nativeToScVal(BigInt(invoiceId), { type: 'u64' }),
    nativeToScVal(client, { type: 'address' }),
  ];

  const result = await kit.executeAndSubmit(CORE_ID, 'claim_releaser', args);
  const any = result as any;
  if (any?.success === false) {
    const msg = String(
      any.error?.message || any.error?.contractErrorName || any.error?.code || 'claim_releaser failed'
    );
    throw new Error(msg);
  }
  return any;
}

/** Silent restore or prompt. Returns C… contract id of the Passkey smart account. */
export async function getFreelancerAddress(opts?: { prompt?: boolean }): Promise<string> {
  const kit = getKit();
  const session = await kit.connectWallet(opts?.prompt ? { prompt: true } : undefined);
  if (!session?.contractId) {
    throw new Error('Passkey smart account not connected');
  }
  return session.contractId;
}

/** Permissionless in v1 — call after USDC is on AmanaCore (real mint or simulate). */
export async function onDepositOnChain(muxedId: number | bigint, amount7: bigint) {
  // Prefer a dedicated funded G-key for demo if kit/passkey is awkward for clients.
  // Option A: stellar CLI / server-side (B4).
  // Option B: any connected kit session that can pay fees via relayer:

  const kit = getKit();
  // ensure session if you use Passkey as fee path; otherwise use RPC + secret on server
  const args = [
    nativeToScVal(BigInt(muxedId), { type: 'u64' }),
    nativeToScVal(amount7, { type: 'i128' })
  ];
  const result = await kit.executeAndSubmit(CORE_ID, 'on_deposit', args);
  const any = result as any;
  if (any?.success === false) {
    throw new Error(String(any.error?.message || 'on_deposit failed'));
  }
  return any;
}