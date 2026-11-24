import assert from 'node:assert/strict';
import test from 'node:test';
import { Account, Asset, Keypair, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { PASSPHRASE, basketPage, formatUnits, signedTransaction, toBaseUnits, transactionHash, validateCreation, walletBalances } from './chain.js';
import { testnetDeployment } from './deployment.js';

test('token amounts keep all seven decimal places', () => {
  assert.equal(toBaseUnits('60'), 600_000_000n);
  assert.equal(toBaseUnits('0.0000001'), 1n);
  assert.equal(formatUnits(123_456_789_012_345_678n), '12345678901.2345678');
  for (const invalid of ['0', '-1', '1e3', '0.00000001', '1,000']) {
    assert.throws(() => toBaseUnits(invalid));
  }
});

test('only approved asset codes and positive complementary weights can be built', () => {
  const params = { name: 'Test basket', symbol: 'TEST', first: testnetDeployment.assets.CAIRNA, weightBps: 6000 };
  assert.doesNotThrow(() => validateCreation(params));
  assert.throws(() => validateCreation({ ...params, first: 'USDC' }));
  assert.throws(() => validateCreation({ ...params, weightBps: 10000 }));
  assert.throws(() => validateCreation({ ...params, name: '🙂'.repeat(17) }));
});

test('wallet balances keep XLM and distinguish absent trustlines from zero balances', async t => {
  const owner = Keypair.random().publicKey();
  let hasTrustline = false;
  t.mock.method(rpc.Server.prototype, 'getLedgerEntries', async (account, assetA, assetB) => {
    assert.equal(account.type, 'account');
    for (const [symbol, key] of [['CAIRNA', assetA], ['CAIRNB', assetB]]) {
      const asset = new Asset(symbol, testnetDeployment.assetIssuer);
      assert.equal(key.type, 'trustline');
      assert.equal(key.value.asset.toXdr('base64'), asset.toTrustLineXdrObject().toXdr('base64'));
      assert.equal(asset.contractId(PASSPHRASE), testnetDeployment.assets[symbol]);
    }
    const accountEntry = { key: account, val: { value: { balance: 1_000_000_001n } } };
    const trustlineEntry = { key: assetA, val: { value: { balance: 0n } } };
    return { entries: hasTrustline ? [trustlineEntry, accountEntry] : [accountEntry] };
  });

  assert.deepEqual(await walletBalances(owner), [
    { symbol: 'XLM', balance: 1_000_000_001n },
    { symbol: 'CAIRNA', balance: null, missingTrustline: true },
    { symbol: 'CAIRNB', balance: null, missingTrustline: true },
  ]);
  hasTrustline = true;
  assert.deepEqual(await walletBalances(owner), [
    { symbol: 'XLM', balance: 1_000_000_001n },
    { symbol: 'CAIRNA', balance: 0n, missingTrustline: false },
    { symbol: 'CAIRNB', balance: null, missingTrustline: true },
  ]);
});

test('amounts respect each token’s precision and registry pages start after early fixtures', () => {
  assert.equal(toBaseUnits('0.125', 3), 125n);
  assert.equal(formatUnits(-125n, 3), '-0.125');
  assert.equal(toBaseUnits('3', 0), 3n);
  assert.throws(() => toBaseUnits('0.125', 2));
  assert.equal(basketPage(testnetDeployment.firstPublicBasketId, 10), 0);
  assert.equal(basketPage(testnetDeployment.firstPublicBasketId + 10, 10), 10);
});

test('a signed XDR must have the same transaction and the connected wallet signature', () => {
  const owner = Keypair.random();
  const other = Keypair.random();
  const build = value => new TransactionBuilder(new Account(owner.publicKey(), '1'), {
    fee: '100', networkPassphrase: PASSPHRASE,
  }).addOperation(Operation.manageData({ name: 'check', value })).setTimeout(0).build();
  const original = build('exact');
  assert.match(transactionHash(original), /^[a-f0-9]{64}$/);
  assert.equal(transactionHash(original), Buffer.from(original.hash()).toString('hex'));
  const signed = build('exact');
  signed.sign(owner);
  assert.doesNotThrow(() => signedTransaction(original, signed.toXDR(), owner.publicKey()));
  const changed = build('changed');
  changed.sign(owner);
  assert.throws(() => signedTransaction(original, changed.toXDR(), owner.publicKey()), /different transaction/);
  const wrong = build('exact');
  wrong.sign(other);
  assert.throws(() => signedTransaction(original, wrong.toXDR(), owner.publicKey()), /missing the connected wallet/);
});
