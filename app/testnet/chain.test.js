import assert from 'node:assert/strict';
import test from 'node:test';
import { Account, Address, Asset, Contract, Keypair, Operation, StrKey, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import {
  PASSPHRASE, authorizeSmartAction, basketPage, displayUnits, formatUnits, openingShares, proportionalDeposit,
  read, requireXlmDepositBudget, signedTransaction, toBaseUnits, transactionHash, validateCreation, walletBalances,
} from './chain.js';
import { backingState, publicBasketUrl, weightText } from './basket-view.js';
import { testnetDeployment } from './deployment.js';

test('token amounts keep all seven decimal places', () => {
  assert.equal(toBaseUnits('60'), 600_000_000n);
  assert.equal(toBaseUnits('0.0000001'), 1n);
  assert.equal(formatUnits(123_456_789_012_345_678n), '12345678901.2345678');
  for (const invalid of ['0', '-1', '1e3', '0.00000001', '1,000']) {
    assert.throws(() => toBaseUnits(invalid));
  }
});

test('basket creation takes two to five distinct approved assets with positive weights totalling 100%', () => {
  const { XLM, USDC } = testnetDeployment.assets;
  const params = { name: 'Test basket', symbol: 'TEST', assets: [XLM.contract, USDC.contract], weights: [6000, 4000] };
  assert.equal(XLM.contract, Asset.native().contractId(PASSPHRASE));
  assert.deepEqual(Object.keys(testnetDeployment.assets), ['XLM', 'USDC']);
  assert.doesNotThrow(() => validateCreation(params));
  assert.throws(() => validateCreation({ ...params, assets: [XLM.contract] }), /2 to 5/);
  assert.throws(() => validateCreation({ ...params, assets: [XLM.contract, 'USDC'] }), /approved/);
  assert.throws(() => validateCreation({ ...params, assets: [USDC.contract, USDC.contract] }), /different assets/);
  assert.throws(() => validateCreation({ ...params, weights: [10000, 0] }), /positive weight/);
  assert.throws(() => validateCreation({ ...params, weights: [5000, 4999] }), /totalling 100%/);
  assert.throws(() => validateCreation({ ...params, weights: [10000] }), /positive weight/);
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

test('the first deposit mints one share per whole unit of the first asset', () => {
  assert.equal(openingShares({ decimals: [7, 7] }, ['10', '5']), 100_000_000n);
  assert.equal(openingShares({ decimals: [6, 7] }, ['2.5', '1']), 25_000_000n);
  assert.equal(openingShares({ decimals: [18, 7] }, ['0.00000000001', '1']), 0n);
});

test('later deposits follow the reserves, rounded up to the share each leg buys', () => {
  const basket = { config: { decimals: [7, 7, 6] }, reserves: [600_000_000n, 200_000_000n, 3_000_000n], supply: 600_000_000n };
  const fromFirst = proportionalDeposit(basket, 0, '30');
  assert.equal(fromFirst.shares, 300_000_000n);
  assert.deepEqual(fromFirst.amounts, ['30', '10', '1.5']);
  const fromThird = proportionalDeposit(basket, 2, '0.000001');
  assert.equal(fromThird.shares, 200n);
  assert.deepEqual(fromThird.amounts, ['0.00002', '0.0000067', '0.000001']);
  // Every leg stays within the vault's proportion rule: no more than the cost of one more share unit.
  for (const { shares, amounts } of [fromFirst, fromThird]) {
    amounts.forEach((amount, index) => {
      const units = toBaseUnits(amount, basket.config.decimals[index]);
      const reserve = basket.reserves[index];
      assert.ok(units * basket.supply >= shares * reserve);
      assert.ok(units <= ((shares + 1n) * reserve + basket.supply - 1n) / basket.supply);
    });
  }
  assert.throws(() => proportionalDeposit({ ...basket, supply: 0n }, 0, '1'), /first deposit sets/);
  assert.throws(() => proportionalDeposit({ ...basket, supply: 1n }, 0, '0.0000001'), /too small/);
});

test('display amounts are grouped and rounded down, and weights print as percentages', () => {
  assert.equal(displayUnits(1_056_613_095n), '105.66');
  assert.equal(displayUnits(98_989_040_385n), '9,898.9');
  assert.equal(displayUnits(59_954n), '0.0059954');
  assert.equal(displayUnits(null), '—');
  assert.equal(weightText(5000), '50%');
  assert.equal(weightText(3334), '33.34%');
  assert.equal(weightText(1250), '12.5%');
});

test('backing states distinguish backed, empty, unavailable and unreconciled vaults', () => {
  const assets = [{ symbol: 'XLM' }, { symbol: 'USDC' }];
  const row = (balance, reserve) => ({ balance, reserve, reconciled: balance >= reserve });
  assert.equal(backingState(null, assets).state, 'unavailable');
  assert.equal(backingState({ total_shares: 0n, assets: [row(0n, 0n), row(0n, 0n)] }, assets).state, 'empty');
  assert.equal(backingState({ total_shares: 5n, assets: [row(10n, 10n), row(6n, 5n)] }, assets).state, 'backed');
  const short = backingState({ total_shares: 5n, assets: [row(10n, 10n), row(4n, 5n)] }, assets);
  assert.equal(short.state, 'mismatch');
  assert.match(short.text, /less USDC/);
});

test('public basket links are stable and shared links carry tracking tags', () => {
  assert.equal(publicBasketUrl(7, 'https://cairnfinance.xyz'), 'https://cairnfinance.xyz/basket/7');
  const shared = new URL(publicBasketUrl(7, 'https://cairnfinance.xyz', true));
  assert.equal(shared.pathname, '/basket/7');
  assert.equal(shared.searchParams.get('utm_source'), 'basket-share');
  assert.equal(shared.searchParams.get('utm_campaign'), 'build-your-cairn');
});

test('asset contract failures name the asset instead of reusing Cairn error codes', async t => {
  const { USDC } = testnetDeployment.assets;
  const failure = code => ({
    error: 'HostError: Error(Contract, #' + code + ')',
    events: [
      { event: { contractId: { value: StrKey.decodeContract(testnetDeployment.factory) }, body: { v0: { topics: [xdr.ScVal.scvSymbol('fn_call')] } } } },
      { event: { contractId: { value: StrKey.decodeContract(USDC.contract) }, body: { v0: { topics: [xdr.ScVal.scvSymbol('error')] } } } },
    ],
  });
  let code = 13;
  t.mock.method(rpc.Server.prototype, 'simulateTransaction', async () => failure(code));
  await assert.rejects(read(testnetDeployment.factory, 'basket_count'), /Add a USDC trustline/);
  code = 10;
  await assert.rejects(read(testnetDeployment.factory, 'basket_count'), /does not hold enough USDC/);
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

test('amounts respect each token’s precision and registry pages start at the first public basket', () => {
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
