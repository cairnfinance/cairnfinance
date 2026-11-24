import { Keypair } from '@stellar/stellar-sdk';
import {
  PASSPHRASE, RPC_URL, authorizeSmartAction, prepareAction, prepareWalletDeployment,
  submitTransaction, transactionHash, waitForTransaction,
} from './chain.js';
import { testnetDeployment } from './deployment.js';

const setupKey = 'cairn-pending-passkey-deployment';
let kitRequest;
let feeAccountRequest;

function passkeyKit() {
  if (!globalThis.isSecureContext || !globalThis.PublicKeyCredential) {
    throw new Error('Open Cairn in a browser that supports passkeys.');
  }
  kitRequest ??= Promise.all([import('smart-account-kit'), import('smart-account-kit/storage')])
    .then(([{ SmartAccountKit }, { IndexedDBStorage }]) => {
      const storage = new IndexedDBStorage('cairn-testnet-passkeys');
      const kit = new SmartAccountKit({
        ...testnetDeployment.passkey,
        rpcUrl: RPC_URL,
        networkPassphrase: PASSPHRASE,
        storage,
        rpId: location.hostname,
        rpName: 'Cairn',
        allowedOrigins: [location.origin],
      });
      return { kit, storage };
    }).catch(error => {
      kitRequest = undefined;
      throw error;
    });
  return kitRequest;
}

function testnetFeeAccount() {
  feeAccountRequest ??= (async () => {
    const key = Keypair.random();
    const url = new URL('https://friendbot.stellar.org/');
    url.searchParams.set('addr', key.publicKey());
    const response = await fetch(url, { signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error('Stellar’s Testnet fee faucet is unavailable. Try again in a moment.');
    return key;
  })().catch(error => {
    feeAccountRequest = undefined;
    throw error;
  });
  return feeAccountRequest;
}

function connected(result) {
  if (!result?.contractId) throw new Error('No Cairn passkey wallet was found.');
  return { kind: 'passkey', label: 'Cairn passkey', address: result.contractId };
}

function pendingSetup() {
  try { return JSON.parse(localStorage.getItem(setupKey)); } catch { return null; }
}

export async function createPasskeyWallet(update) {
  const { kit, storage } = await passkeyKit();
  let pending = pendingSetup();
  if (!pending) {
    const result = await kit.createWallet('Cairn', 'Cairn Testnet wallet', {
      autoSubmit: false,
      authenticatorSelection: { residentKey: 'required', authenticatorAttachment: 'platform' },
    });
    if (!result.relayerPayload) throw new Error('The passkey wallet deployment could not be prepared.');
    pending = { contractId: result.contractId, credentialId: result.credentialId, artifacts: result.relayerPayload };
    localStorage.setItem(setupKey, JSON.stringify(pending));
  }
  update('Creating your wallet on Stellar Testnet…');
  if (pending.hash) {
    const status = await waitForTransaction(pending.hash, pending.expiresAt);
    if (status.status === 'confirmed') return finishWallet(kit, storage, pending, status.ledger);
    if (status.status === 'pending') throw new Error('Wallet setup is still confirming. Tap Continue to check again.');
    if (status.status === 'unavailable') throw new Error('Unlock with your passkey to recover this wallet from Stellar.');
  }

  const signed = await prepareWalletDeployment(await testnetFeeAccount(), pending.artifacts);
  pending.hash = transactionHash(signed);
  pending.expiresAt = Number(signed.timeBounds.maxTime);
  localStorage.setItem(setupKey, JSON.stringify(pending));
  const submitted = await submitTransaction(signed);
  if (submitted === 'rejected' || submitted === 'retry') {
    delete pending.hash;
    localStorage.setItem(setupKey, JSON.stringify(pending));
    throw new Error('Stellar Testnet could not submit wallet setup. Tap Continue to retry.');
  }
  const status = await waitForTransaction(pending.hash, pending.expiresAt);
  if (status.status !== 'confirmed') throw new Error('Wallet setup is awaiting confirmation. Tap Continue to check again.');
  return finishWallet(kit, storage, pending, status.ledger);
}

async function finishWallet(kit, storage, pending, ledger) {
  await storage.update(pending.credentialId, {
    creationTransactionHash: pending.hash,
    creationLedger: ledger,
    deploymentStatus: 'deployed',
  });
  const result = await kit.connectWallet({ credentialId: pending.credentialId, contractId: pending.contractId });
  localStorage.removeItem(setupKey);
  return connected(result);
}

export async function openPasskeyWallet() {
  const { kit } = await passkeyKit();
  const result = await kit.connectWallet({ fresh: true });
  if (result?.contractId === pendingSetup()?.contractId) localStorage.removeItem(setupKey);
  return connected(result);
}

export async function disconnectPasskeyWallet() {
  await (await passkeyKit()).kit.disconnect();
}

export async function preparePasskeyAction(action, wallet) {
  const { kit } = await passkeyKit();
  const feeKey = await testnetFeeAccount();
  const unsigned = await prepareAction(action, wallet.address, feeKey.publicKey());
  return authorizeSmartAction(unsigned, wallet.address, feeKey, (entry, expiration) =>
    kit.signAuthEntry(entry, { contextRuleIds: [0], expiration }));
}
