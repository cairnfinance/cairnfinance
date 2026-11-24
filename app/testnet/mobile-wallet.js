import { StrKey } from '@stellar/stellar-sdk';

const projectId = process.env.WALLETCONNECT_PROJECT_ID;
const chain = 'stellar:testnet';
const method = 'stellar_signXDR';
const pairingUriPattern = /^wc:([0-9a-f]{64})@2\?/i;
const requiredNamespaces = {
  stellar: { chains: [chain], methods: [method], events: ['accountsChanged'] },
};
const topicKey = 'cairn-varial-mobile-topic';
export const mobileWalletEnabled = Boolean(projectId);
// Varial's registered WalletConnect route retains its original Freighter scheme.
export const varialAppLink = 'freighterwallet://wc-redirect';

export async function createMobileClient(origin) {
  if (!mobileWalletEnabled) throw new Error('Varial mobile is awaiting WalletConnect setup.');
  const { SignClient } = await import('@walletconnect/sign-client');
  return SignClient.init({
    projectId,
    customStoragePrefix: 'cairn-testnet',
    telemetryEnabled: false,
    logger: 'silent',
    metadata: {
      name: 'Cairn Testnet',
      description: 'Create and manage Cairn baskets on Stellar Testnet.',
      url: origin,
      icons: [new URL('/favicon.svg', origin).href],
    },
  });
}

export function varialPairingLink(uri) {
  if (typeof uri !== 'string' || !pairingUriPattern.test(uri)) {
    throw new Error('WalletConnect did not return a valid pairing link.');
  }
  return varialAppLink + '?uri=' + encodeURIComponent(uri);
}

export function approvedMobileWallet(session) {
  if (!session?.topic || !Number.isFinite(session.expiry) || session.expiry <= Date.now() / 1000) return null;
  for (const key of ['stellar', chain]) {
    const namespace = session.namespaces?.[key];
    if (!namespace?.methods?.includes(method)) continue;
    const account = namespace.accounts?.find(value =>
      typeof value === 'string' && value.startsWith(chain + ':') && StrKey.isValidEd25519PublicKey(value.slice(chain.length + 1))
    );
    if (account) return { kind: 'mobile', label: 'Varial mobile', address: account.slice(chain.length + 1), topic: session.topic };
  }
  return null;
}

export function savedMobileTopic() {
  try { return localStorage.getItem(topicKey); } catch { return null; }
}

export function saveMobileTopic(topic) {
  try {
    if (topic) localStorage.setItem(topicKey, topic);
    else localStorage.removeItem(topicKey);
  } catch {
    // The active session can still be used in this tab.
  }
}

export function currentMobileWallet(client, topic) {
  if (!topic || !client.session.keys.includes(topic)) return null;
  return approvedMobileWallet(client.session.get(topic));
}

export function disconnectMobileWallet(client, topic) {
  if (!client.session.keys.includes(topic)) return Promise.resolve();
  return client.disconnect({ topic, reason: { code: 6000, message: 'User disconnected.' } });
}

function untilAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function connectMobileWallet(client, onLink, signal) {
  signal.throwIfAborted();
  const { uri, approval } = await client.connect({ requiredNamespaces });
  const approved = approval().then(async session => {
    const wallet = approvedMobileWallet(session);
    if (!signal.aborted && wallet) return wallet;
    await disconnectMobileWallet(client, session.topic).catch(() => {});
    signal.throwIfAborted();
    throw new Error('Varial must approve a Stellar Testnet account and transaction signing.');
  });
  const result = untilAborted(approved, signal);
  try {
    signal.throwIfAborted();
    onLink(varialPairingLink(uri));
    return await result;
  } finally {
    const topic = typeof uri === 'string' ? pairingUriPattern.exec(uri)?.[1] : null;
    if (signal.aborted && topic) void client.core.pairing.disconnect({ topic }).catch(() => {});
    void result.catch(() => {});
  }
}

export async function signWithMobileWallet(client, wallet, xdr, onSent, signal) {
  signal.throwIfAborted();
  if (currentMobileWallet(client, wallet.topic)?.address !== wallet.address) {
    throw new Error('Reconnect Varial on Stellar Testnet and try again.');
  }
  const sent = event => {
    if (event.topic === wallet.topic && event.chainId === chain &&
      event.request.method === method && event.request.params?.xdr === xdr && !signal.aborted) {
      client.off('session_request_sent', sent);
      onSent();
    }
  };
  client.on('session_request_sent', sent);
  try {
    const response = await untilAborted(client.request({
      topic: wallet.topic,
      chainId: chain,
      request: { method, params: { xdr } },
    }), signal);
    if (typeof response?.signedXDR !== 'string' || !response.signedXDR) {
      throw new Error('Varial did not return a signed transaction.');
    }
    return response.signedXDR;
  } finally {
    client.off('session_request_sent', sent);
  }
}
