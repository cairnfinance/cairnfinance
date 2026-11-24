import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import {
  approvedMobileWallet, connectMobileWallet, signWithMobileWallet, varialAppLink, varialPairingLink,
} from './mobile-wallet.js';

const address = Keypair.random().publicKey();
const chain = 'stellar:testnet';
const method = 'stellar_signXDR';
const pairingTopic = 'a'.repeat(64);
const pairingUri = 'wc:' + pairingTopic + '@2?relay-protocol=irn&symKey=' + 'c'.repeat(64);
const stellar = { accounts: [chain + ':' + address], methods: [method] };
const session = { topic: 'b'.repeat(64), expiry: Math.floor(Date.now() / 1000) + 3600, namespaces: { stellar } };

test('Varial pairing carries the full WalletConnect URI in its registered app link', () => {
  assert.equal(varialAppLink, 'freighterwallet://wc-redirect');
  const url = new URL(varialPairingLink(pairingUri));
  assert.equal(url.protocol, 'freighterwallet:');
  assert.equal(url.hostname, 'wc-redirect');
  assert.equal(url.searchParams.get('uri'), pairingUri);
  assert.throws(() => varialPairingLink('https://example.com'));
});

test('mobile sessions require an unexpired Testnet account with signing approval', () => {
  assert.equal(approvedMobileWallet(session).address, address);
  assert.equal(approvedMobileWallet({ ...session, namespaces: { [chain]: stellar } }).address, address);
  assert.equal(approvedMobileWallet({ ...session, expiry: 0 }), null);
  for (const namespace of [
    { ...stellar, accounts: ['stellar:pubnet:' + address] },
    { ...stellar, accounts: [chain + ':invalid'] },
    { ...stellar, methods: ['stellar_signAndSubmitXDR'] },
  ]) {
    assert.equal(approvedMobileWallet({ ...session, namespaces: { stellar: namespace } }), null);
  }
});

test('a cancelled pairing cannot connect even if Varial approves it later', async () => {
  const controller = new AbortController();
  const pendingApproval = Promise.withResolvers();
  const disconnected = Promise.withResolvers();
  const client = {
    session: { keys: [session.topic] },
    core: { pairing: { disconnect: async ({ topic }) => assert.equal(topic, pairingTopic) } },
    connect: async ({ requiredNamespaces }) => {
      assert.deepEqual(requiredNamespaces.stellar, { chains: [chain], methods: [method], events: ['accountsChanged'] });
      return { uri: pairingUri, approval: () => pendingApproval.promise };
    },
    disconnect: async ({ topic }) => disconnected.resolve(topic),
  };
  await assert.rejects(connectMobileWallet(client, () => controller.abort(), controller.signal), { name: 'AbortError' });
  pendingApproval.resolve(session);
  assert.equal(await disconnected.promise, session.topic);
});

test('signing waits for the matching Testnet request and ignores an approval after cancellation', async () => {
  const client = new EventEmitter();
  client.session = { keys: [session.topic], get: () => session };
  const wallet = approvedMobileWallet(session);
  const controller = new AbortController();
  const response = Promise.withResolvers();
  let launches = 0;
  client.request = request => {
    assert.deepEqual(request, { topic: wallet.topic, chainId: chain, request: { method, params: { xdr: 'unsigned' } } });
    client.emit('session_request_sent', { ...request, chainId: 'stellar:pubnet' });
    client.emit('session_request_sent', request);
    return response.promise;
  };
  const request = signWithMobileWallet(client, wallet, 'unsigned', () => { launches += 1; }, controller.signal);
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  response.resolve({ signedXDR: 'late approval' });
  assert.equal(launches, 1);
  assert.equal(client.listenerCount('session_request_sent'), 0);

  client.request = async () => ({ signedXDR: 'approved' });
  assert.equal(await signWithMobileWallet(client, wallet, 'unsigned', () => {}, new AbortController().signal), 'approved');

  client.request = async () => { throw new Error('User rejected the request'); };
  await assert.rejects(signWithMobileWallet(client, wallet, 'unsigned', () => {}, new AbortController().signal),
    /User rejected/);
  assert.equal(client.listenerCount('session_request_sent'), 0);
});
