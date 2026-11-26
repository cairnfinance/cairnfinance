import assert from 'node:assert/strict';
import test from 'node:test';
import { Account, Address, Asset, Contract, Keypair, Operation, StrKey, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import {
  PASSPHRASE, authorizeSmartAction, balancedDeposit, basketPage, displayUnits, displayUsd, formatUnits, minimumOpeningDeposit,
  positionValue, read, requireXlmDepositBudget, signedTransaction, toBaseUnits, transactionHash, validateCreation, walletBalances,
} from './chain.js';
import { testnetDeployment } from './deployment.js';

test('token amounts keep all seven decimal places', () => {
  assert.equal(toBaseUnits('60'), 600_000_000n);
  assert.equal(toBaseUnits('0.0000001'), 1n);
  assert.equal(formatUnits(123_456_789_012_345_678n), '12345678901.2345678');
  for (const invalid of ['0', '-1', '1e3', '0.00000001', '1,000']) {
    assert.throws(() => toBaseUnits(invalid));
  }
});

test('basket creation requires two distinct supported contracts and positive complementary weights', () => {
  const { XLM, USDC, EURC, PYUSD } = testnetDeployment.assets;
  const params = { name: 'Test basket', symbol: 'TEST', first: USDC.contract, second: EURC.contract, weightBps: 6000 };
  assert.equal(XLM.contract, Asset.native().contractId(PASSPHRASE));
  assert.doesNotThrow(() => validateCreation(params));
  assert.doesNotThrow(() => validateCreation({ ...params, second: PYUSD.contract }));
  assert.doesNotThrow(() => validateCreation({ ...params, first: XLM.contract }));
  assert.doesNotThrow(() => validateCreation({ ...params, second: XLM.contract }));
  assert.throws(() => validateCreation({ ...params, first: 'USDC' }));
  assert.throws(() => validateCreation({ ...params, second: null }));
  assert.throws(() => validateCreation({ ...params, second: USDC.contract }), /two different assets/);
  assert.throws(() => validateCreation({ ...params, weightBps: 10000 }));
  assert.throws(() => validateCreation({ ...params, name: '🙂'.repeat(17) }));
});

test('wallet balances keep XLM and distinguish absent trustlines from zero balances', async t => {
  const owner = Keypair.random().publicKey();
  const catalog = Object.entries(testnetDeployment.assets).filter(([, { issuer }]) => issuer);
  let hasTrustline = false;
  t.mock.method(rpc.Server.prototype, 'getLedgerEntries', async (account, ...keys) => {
    assert.equal(account.type, 'account');
    assert.equal(keys.length, catalog.length);
    for (const [index, [symbol, { issuer, contract }]] of catalog.entries()) {
      const key = keys[index];
      const asset = new Asset(symbol, issuer);
      assert.equal(key.type, 'trustline');
      assert.equal(key.value.asset.toXdr('base64'), asset.toTrustLineXdrObject().toXdr('base64'));
      assert.equal(asset.contractId(PASSPHRASE), contract);
    }
    const accountEntry = { key: account, val: { value: { balance: 1_000_000_001n } } };
    const trustlineEntry = { key: keys[0], val: { value: { balance: 0n } } };
    return { entries: hasTrustline ? [trustlineEntry, accountEntry] : [accountEntry] };
  });

  const missing = catalog.map(([symbol]) => ({ symbol, balance: null, missingTrustline: true }));
  const native = { symbol: 'XLM', balance: 1_000_000_001n };
  assert.deepEqual(await walletBalances(owner), [native, ...missing]);
  hasTrustline = true;
  assert.deepEqual(await walletBalances(owner), [
    native,
    { symbol: 'USDC', balance: 0n, missingTrustline: false },
    ...missing.slice(1),
  ]);
});

test('the minimum opening deposit uses the exact ratio and issues at least one share base unit', () => {
  const usdc = { price: 10_000_000n, decimals: 7, weight_bps: 6000 };
  const eurc = { price: 10_963_000n, decimals: 7, weight_bps: 4000 };
  assert.deepEqual(minimumOpeningDeposit({ asset_a: usdc, asset_b: eurc }), { a: '0.0032889', b: '0.002' });
  const xlm = { price: 1_299_770n, decimals: 7, weight_bps: 5000 };
  assert.deepEqual(minimumOpeningDeposit({ asset_a: xlm, asset_b: { ...usdc, weight_bps: 5000 } }), {
    a: '0.1', b: '0.0129977',
  });
  const lowValue = { price: 1n, decimals: 7, weight_bps: 5000 };
  assert.deepEqual(minimumOpeningDeposit({ asset_a: lowValue, asset_b: lowValue }), { a: '0.5', b: '0.5' });
});

test('deposits follow the opening ratio, then the vault reserves', () => {
  const usdc = { price: 10_000_000n, decimals: 7, weight_bps: 5000 };
  const eurc = { price: 10_963_000n, decimals: 7, weight_bps: 5000 };
  const empty = { config: { asset_a: usdc, asset_b: eurc }, reserves: { a: 0n, b: 0n }, supply: 0n,
    assets: [{ symbol: 'USDC' }, { symbol: 'EURC' }] };
  assert.deepEqual(balancedDeposit(empty, 'a', '1'), { a: '0.9998256', b: '0.912' });
  assert.deepEqual(balancedDeposit(empty, 'b', '0.912'), { a: '0.9998256', b: '0.912' });
  assert.deepEqual(balancedDeposit(empty, 'a', minimumOpeningDeposit(empty.config).a), minimumOpeningDeposit(empty.config));
  assert.throws(() => balancedDeposit(empty, 'a', '0.001'), /at least 0\.0010963 USDC and 0\.001 EURC/);

  const funded = { ...empty, reserves: { a: 230_634n, b: 29_977n }, supply: 59_954n };
  const fromA = balancedDeposit(funded, 'a', '10');
  assert.deepEqual(fromA, { a: '10', b: '1.2997649' });
  const fromB = balancedDeposit(funded, 'b', '200');
  assert.equal(fromB.b, '200');
  assert.equal(balancedDeposit(funded, 'b', fromA.b).b, fromA.b);
  for (const { a, b } of [fromA, fromB]) {
    const delta = toBaseUnits(a) * 29_977n - toBaseUnits(b) * 230_634n;
    assert.ok(delta > -230_634n && delta < 230_634n);
  }
  assert.throws(() => balancedDeposit(funded, 'a', '0.0000001'), /too small/);
});

test('display amounts are grouped and rounded down, and USD values keep cents', () => {
  assert.equal(displayUnits(1_056_613_095n), '105.66');
  assert.equal(displayUnits(98_989_040_385n), '9,898.9');
  assert.equal(displayUnits(59_954n), '0.0059954');
  assert.equal(displayUnits(null), '—');
  assert.equal(displayUsd(10_000_000n), '$1.00');
  assert.equal(displayUsd(123_456_789n), '$12.34');
  assert.equal(displayUsd(59_954n), '< $0.01');
  assert.equal(displayUsd(0n), '$0.00');
  assert.equal(positionValue(59_954n, { share_price: 20_000_000n }), 119_908n);
  assert.equal(positionValue(null, { share_price: 1n }), null);
});

test('asset contract failures name the asset instead of reusing Cairn error codes', async t => {
  const { EURC } = testnetDeployment.assets;
  const failure = code => ({
    error: 'HostError: Error(Contract, #' + code + ')',
    events: [
      { event: { contractId: { value: StrKey.decodeContract(testnetDeployment.factory) }, body: { v0: { topics: [xdr.ScVal.scvSymbol('fn_call')] } } } },
      { event: { contractId: { value: StrKey.decodeContract(EURC.contract) }, body: { v0: { topics: [xdr.ScVal.scvSymbol('error')] } } } },
    ],
  });
  let code = 13;
  t.mock.method(rpc.Server.prototype, 'simulateTransaction', async () => failure(code));
  await assert.rejects(read(testnetDeployment.factory, 'basket_count'), /Add a EURC trustline/);
  code = 10;
  await assert.rejects(read(testnetDeployment.factory, 'basket_count'), /does not hold enough EURC/);
});

test('XLM deposits account for sponsored reserves, selling liabilities, and the assembled fee', () => {
  const reserve = 5_000_000;
  const account = {
    balance: 100_000_000n,
    numSubEntries: 3,
    ext: {
      v1: {
        liabilities: { selling: 7_500_000n },
        ext: { v2: { numSponsoring: 1, numSponsored: 2 } },
      },
    },
  };
  assert.doesNotThrow(() => requireXlmDepositBudget(account, reserve, 72_400_000n, '100000'));
  assert.throws(() => requireXlmDepositBudget(account, reserve, 72_400_000n, '100001'), /Lower the XLM deposit/);
  assert.throws(() => requireXlmDepositBudget({ balance: 20_000_000n, numSubEntries: 0, ext: {} },
    reserve, 10_000_000n, '100'), /Lower the XLM deposit/);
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

test('passkey authorization accepts Testnet address V2 credentials only for the connected wallet', async t => {
  const feePayer = Keypair.random();
  const { factory: owner, assets: { XLM } } = testnetDeployment;
  const call = new Contract(owner).call('basket_count').body.value.hostFunction;
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({
      address: new Address(owner).toScAddress(),
      nonce: 1n,
      signatureExpirationLedger: 0,
      signature: xdr.ScVal.scvVoid(),
    })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call.value),
      subInvocations: [],
    }),
  });
  const unsigned = new TransactionBuilder(new Account(feePayer.publicKey(), '1'), {
    fee: '1000', networkPassphrase: PASSPHRASE,
  }).addOperation(Operation.invokeHostFunction({ func: call, auth: [entry] })).setTimeout(180).build();
  t.mock.method(rpc.Server.prototype, 'getLatestLedger', async () => ({ sequence: 100 }));
  t.mock.method(rpc.Server.prototype, 'simulateTransaction', async (transaction, _resources, mode) => {
    assert.equal(mode, 'enforce');
    assert.equal(transaction.operations[0].auth[0].toXdr('base64'), entry.toXdr('base64'));
    return { error: 'test simulation' };
  });
  const sign = t.mock.fn(async (encoded, expiration) => {
    assert.equal(encoded, entry.toXdr('base64'));
    assert.equal(expiration, 136);
    return encoded;
  });

  await assert.rejects(authorizeSmartAction(unsigned, XLM.contract, feePayer, sign), /expected passkey authorization/);
  assert.equal(sign.mock.callCount(), 0);
  await assert.rejects(authorizeSmartAction(unsigned, owner, feePayer, sign), /test simulation/);
  assert.equal(sign.mock.callCount(), 1);
});
