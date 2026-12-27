import {
  Keypair,
  TransactionBuilder,
  rpc as StellarRpc,
  Contract,
  nativeToScVal,
  BASE_FEE,
} from '@stellar/stellar-sdk';
import { config } from '../config.js';
import { logger } from '../logger.js';

const CONTRACT_ERRORS: Record<number, string> = {
  5: 'InvalidStatus',
  8: 'ClaimSecretUsed',
  9: 'ClaimSecretMismatch',
  10: 'InsufficientBalance',
  14: 'AlreadyReleased',
};

function explain(msg: string): string {
  const m = msg.match(/Error\(Contract,\s*#(\d+)\)/);
  if (!m) return msg;
  const code = Number(m[1]);
  return `${msg} → ${CONTRACT_ERRORS[code] ?? `Unknown(${code})`}`;
}

/** Permissionless release — fee payer is relayer; auth is the secret. */
export async function callReleaseWithSecret(
  invoiceId: bigint,
  secretHex: string
): Promise<string> {
  const secret = config.RELAYER_SECRET_KEY;
  if (!secret) throw new Error('RELAYER_SECRET_KEY not set');

  const hex = secretHex.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('Claim secret must be 64 hex characters');
  }
  const secretBytes = Buffer.from(hex, 'hex');

  const kp = Keypair.fromSecret(secret);
  const server = new StellarRpc.Server(config.STELLAR_RPC_URL, { allowHttp: true });
  const account = await server.getAccount(kp.publicKey());
  const contract = new Contract(config.AMANA_CORE_ID);

  const op = contract.call(
    'release_with_secret',
    nativeToScVal(invoiceId, { type: 'u64' }),
    nativeToScVal(secretBytes, { type: 'bytes' })
  );

  let tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.STELLAR_NETWORK_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(180)
    .build();

  try {
    tx = await server.prepareTransaction(tx);
  } catch (e: any) {
    throw new Error(explain(String(e?.message || e)));
  }

  tx.sign(kp);
  const send = await server.sendTransaction(tx);
  if (send.status === 'ERROR') {
    throw new Error(explain(send.errorResult?.toString() || 'send failed'));
  }

  const hash = send.hash;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const st = await server.getTransaction(hash);
    if (st.status === 'SUCCESS') {
      logger.info({ hash, invoiceId: invoiceId.toString() }, 'release_with_secret ok');
      return hash;
    }
    if (st.status === 'FAILED') {
      throw new Error(explain('release_with_secret tx failed'));
    }
  }
  throw new Error('release_with_secret timeout');
}