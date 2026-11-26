import {
  Account, Address, Asset, Contract, Keypair, Networks, Operation, StrKey, TransactionBuilder,
  nativeToScVal, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { testnetDeployment } from './deployment.js';

export const FACTORY = testnetDeployment.factory;
export const RPC_URL = testnetDeployment.rpcUrl;
export const PASSPHRASE = Networks.TESTNET;
const READ_ACCOUNT = StrKey.encodeEd25519PublicKey(new Uint8Array(32));
const { XLM, ...issuedAssets } = testnetDeployment.assets;
const ASSET_CATALOG = Object.entries(testnetDeployment.assets);
const ISSUED_ASSETS = Object.entries(issuedAssets).map(([symbol, { issuer }]) => ({
  symbol, issuer, asset: new Asset(symbol, issuer),
}));
const ASSETS = new Set(ASSET_CATALOG.map(([, { contract }]) => contract));
const MAX_AMOUNT = (1n << 127n) - 1n;
const TRANSACTION_LIFETIME = 180;
const server = new rpc.Server(RPC_URL, { timeout: 15000 });
const metadata = new Map();

function scaleFor(decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error('Unsupported token precision.');
  return 10n ** BigInt(decimals);
}

export function toBaseUnits(value, decimals = 7) {
  const scale = scaleFor(decimals);
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,38})(?:\.\d{1,18})?$/.test(value.trim())) {
    throw new Error('Enter a positive token amount.');
  }
  const [whole, fraction = ''] = value.trim().split('.');
  if (fraction.length > decimals) throw new Error('This token accepts up to ' + decimals + ' decimal places.');
  const amount = BigInt(whole) * scale + BigInt(fraction.padEnd(decimals, '0') || '0');
  if (amount <= 0n || amount > MAX_AMOUNT) throw new Error('Enter a positive amount within the token limit.');
  return amount;
}

export function formatUnits(value, decimals = 7) {
  if (value == null) return '—';
  const scale = scaleFor(decimals);
  const signed = BigInt(value);
  const amount = signed < 0n ? -signed : signed;
  const fraction = (amount % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return (signed < 0n ? '-' : '') + (amount / scale) + (fraction ? '.' + fraction : '');
}

// Rounds down for display: amounts of one or more keep `places` decimals, smaller amounts keep full precision.
export function displayUnits(value, decimals = 7, places = 2) {
  if (value == null) return '—';
  const [whole, fraction = ''] = formatUnits(value, decimals).split('.');
  const digits = whole.replace('-', '');
  const kept = digits === '0' ? fraction : fraction.slice(0, places).replace(/0+$/, '');
  return (whole.startsWith('-') ? '-' : '') + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (kept ? '.' + kept : '');
}

// Formats a seven-decimal USD accounting amount.
export function displayUsd(value) {
  if (value == null) return '—';
  const amount = BigInt(value);
  if (amount > 0n && amount < 100_000n) return '< $0.01';
  const [whole, fraction = ''] = displayUnits(amount, 7, 2).split('.');
  return '$' + whole + '.' + fraction.padEnd(2, '0');
}

export function positionValue(shares, nav) {
  return shares == null || !nav ? null : BigInt(shares) * BigInt(nav.share_price) / 10_000_000n;
}

function openingSteps({ asset_a: a, asset_b: b }) {
  const scaleA = scaleFor(a.decimals);
  const scaleB = scaleFor(b.decimals);
  const valueA = BigInt(a.price) * scaleB;
  const valueB = BigInt(b.price) * scaleA;
  const weightedA = valueA * BigInt(b.weight_bps);
  const weightedB = valueB * BigInt(a.weight_bps);
  let divisor = weightedA;
  let remainder = weightedB;
  while (remainder !== 0n) [divisor, remainder] = [remainder, divisor % remainder];

  // The vault requires an exact initial ratio and at least one share base unit.
  const stepA = weightedB / divisor;
  const stepB = weightedA / divisor;
  const pairValue = stepA * valueA + stepB * valueB;
  return { stepA, stepB, pairs: (scaleA * scaleB - 1n) / pairValue + 1n };
}

export function minimumOpeningDeposit(config) {
  const { stepA, stepB, pairs } = openingSteps(config);
  return { a: formatUnits(stepA * pairs, config.asset_a.decimals), b: formatUnits(stepB * pairs, config.asset_b.decimals) };
}

// Returns the deposit closest to `value` of the `lead` asset that the vault accepts.
export function balancedDeposit({ config, reserves, supply, assets = [] }, lead, value) {
  const decimals = { a: config.asset_a.decimals, b: config.asset_b.decimals };
  const amount = toBaseUnits(value, decimals[lead]);
  let a;
  let b;
  if (BigInt(supply) > 0n) {
    const reserveA = BigInt(reserves.a);
    const reserveB = BigInt(reserves.b);
    if (reserveA <= 0n || reserveB <= 0n) throw new Error('This basket has no reserves to match.');
    // Rounding the first asset up keeps the second at or just above the amount typed.
    a = lead === 'a' ? amount : (amount * reserveA + reserveB - 1n) / reserveB;
    b = a * reserveB / reserveA;
  } else {
    const { stepA, stepB, pairs: minimum } = openingSteps(config);
    const pairs = lead === 'a' ? amount / stepA : amount / stepB;
    if (pairs < minimum) {
      const least = minimumOpeningDeposit(config);
      const [symbolA = '', symbolB = ''] = assets.map(asset => ' ' + asset.symbol);
      throw new Error('The first deposit needs at least ' + least.a + symbolA + ' and ' + least.b + symbolB + '.');
    }
    [a, b] = [pairs * stepA, pairs * stepB];
  }
  if (a <= 0n || b <= 0n) throw new Error('This amount is too small for the basket’s ratio.');
  return { a: formatUnits(a, decimals.a), b: formatUnits(b, decimals.b) };
}

function parseMinimum(value, allowZero = false) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,38})$/.test(value)) {
    throw new Error('Refresh the quote before confirming.');
  }
  const amount = BigInt(value);
  if ((!allowZero && amount === 0n) || amount > MAX_AMOUNT) throw new Error('The quoted amount is invalid.');
  return amount;
}

function address(value) {
  return new Address(value).toScVal();
}

function number(value, type) {
  return nativeToScVal(value, { type });
}

function map(fields) {
  const keys = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(keys.map(key => new xdr.ScMapEntry({
    key: nativeToScVal(key, { type: 'symbol' }),
    val: fields[key],
  })));
}

function amountMap(a, b) {
  return map({ a: number(a, 'i128'), b: number(b, 'i128') });
}

function u32(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error('Invalid basket number.');
  }
  return number(value, 'u32');
}

function transaction(source, contract, method, parameters) {
  return new TransactionBuilder(source, { fee: '1000', networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(contract).call(method, ...parameters))
    .setTimeout(TRANSACTION_LIFETIME)
    .build();
}

const vaultErrors = {
  5: 'Enter positive amounts for the deposit or redemption.',
  6: 'These amounts do not match the basket’s required asset ratio.',
  7: 'This deposit is too small to issue a share.',
  8: 'Your wallet does not hold enough shares.',
  9: 'This redemption is too small to return either asset.',
  10: 'The quote changed. Review the amounts again.',
};
const factoryErrors = {
  1: 'Choose two different assets.',
  2: 'The two weights must be positive and total 100%.',
  3: 'Check the basket name and share symbol.',
  4: 'One of the test assets is no longer approved for new baskets.',
};

const assetErrors = {
  6: () => 'This wallet account was not found on Stellar Testnet.',
  10: symbol => 'This wallet does not hold enough ' + symbol + '. Add more ' + symbol + ' and try again.',
  11: symbol => symbol + ' is not authorized for this wallet.',
  13: symbol => 'Add a ' + symbol + ' trustline to this wallet first. Open Wallet, then Get Testnet tokens.',
};
const assetSymbols = new Map(ASSET_CATALOG.map(([symbol, { contract }]) => [contract, symbol]));

// Token transfers fail inside the asset contract, whose error codes overlap with Cairn's contract codes.
function failedAsset(events = []) {
  try {
    for (const { event } of events) {
      const topic = event?.body?.v0?.topics?.[0];
      if (!topic || scValToNative(topic) !== 'error') continue;
      const id = event.contractId?.value ?? event.contractId;
      return assetSymbols.get(StrKey.encodeContract(id)) ?? null;
    }
  } catch {
    // Older event formats fall back to the contract error code alone.
  }
  return null;
}

function simulationError(method, simulation) {
  const message = String(simulation?.error ?? simulation ?? '');
  const code = /Error\(Contract,\s*#(\d+)\)/.exec(message)?.[1];
  const asset = code && failedAsset(simulation?.events);
  if (asset && assetErrors[code]) return new Error(assetErrors[code](asset));
  const errors = method === 'create_basket' ? factoryErrors : vaultErrors;
  if (!asset && errors[code]) return new Error(errors[code]);
  if (/insufficient|balance|trustline/i.test(message)) {
    return new Error('Check this wallet’s test-asset balances, trustlines, and test XLM for fees.');
  }
  return new Error('Stellar Testnet could not simulate this request. ' + message.slice(0, 360));
}

export async function read(contract, method, parameters = []) {
  const tx = transaction(new Account(READ_ACCOUNT, '0'), contract, method, parameters);
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) throw simulationError(method, simulation);
  if (!simulation.result) throw new Error('Stellar Testnet did not return a contract value.');
  return scValToNative(simulation.result.retval);
}

export async function listBaskets(start, limit) {
  const first = testnetDeployment.firstPublicBasketId;
  const [count, baskets] = await Promise.all([
    read(FACTORY, 'basket_count'),
    read(FACTORY, 'baskets', [u32(first + start), u32(limit)]),
  ]);
  return { count: Math.max(0, count - first), baskets };
}

export function basketPage(id, pageSize) {
  return Math.floor(Math.max(0, id - testnetDeployment.firstPublicBasketId) / pageSize) * pageSize;
}

export async function getBasket(id) {
  const basket = await read(FACTORY, 'basket', [u32(id)]);
  if (!basket || !StrKey.isValidContract(basket.vault) || !StrKey.isValidContract(basket.share_token)) {
    throw new Error('This basket was not found in the testnet registry.');
  }
  return basket;
}

export async function basketDetails(basket, owner) {
  const [name, symbol, config, reserves, supply, shares, nav] = await Promise.all([
    read(basket.share_token, 'name'),
    read(basket.share_token, 'symbol'),
    read(basket.vault, 'config'),
    read(basket.vault, 'reserves'),
    read(basket.share_token, 'total_supply'),
    owner ? read(basket.share_token, 'balance', [address(owner)]) : null,
    read(basket.vault, 'nav').catch(() => null),
  ]);
  const assets = await Promise.all([assetMetadata(config.asset_a.token), assetMetadata(config.asset_b.token)]);
  return { ...basket, name, symbol, config, assets, reserves, supply, shares, nav };
}

const summaries = new Map();

// Names, weights and assets never change after creation, so list rows can reuse them.
export function basketSummary(basket) {
  if (!summaries.has(basket.vault)) {
    const request = Promise.all([read(basket.share_token, 'name'), read(basket.vault, 'config')])
      .then(async ([name, config]) => {
        const assets = await Promise.all([assetMetadata(config.asset_a.token), assetMetadata(config.asset_b.token)]);
        return { name, weights: [config.asset_a.weight_bps, config.asset_b.weight_bps], symbols: assets.map(asset => asset.symbol) };
      })
      .catch(error => {
        summaries.delete(basket.vault);
        throw error;
      });
    summaries.set(basket.vault, request);
  }
  return summaries.get(basket.vault);
}

function assetMetadata(id) {
  if (!metadata.has(id)) {
    const request = Promise.all([read(id, 'symbol'), read(id, 'decimals')])
      .then(([symbol, decimals]) => {
        scaleFor(decimals);
        if (typeof symbol !== 'string' || !symbol) throw new Error('The token has no symbol.');
        return { id, symbol: id === XLM.contract ? 'XLM' : symbol, decimals };
      })
      .catch(error => {
        metadata.delete(id);
        throw error;
      });
    metadata.set(id, request);
  }
  return metadata.get(id);
}

export async function approvedAssets() {
  const assets = await Promise.all(ASSET_CATALOG.map(async ([symbol, { contract }]) => {
    const price = await read(FACTORY, 'asset_price', [address(contract)]);
    return price == null ? null : { id: contract, symbol };
  }));
  return assets.filter(Boolean);
}

export async function requireFundedWallet(owner) {
  if (!StrKey.isValidEd25519PublicKey(owner)) throw new Error('Enter a valid Stellar public address.');
  try {
    await server.getAccount(owner);
  } catch {
    throw new Error('Could not load this account on Stellar Testnet. Check the address and its test XLM funding.');
  }
}

export async function walletBalances(owner) {
  if (StrKey.isValidContract(owner)) {
    return Promise.all(ASSET_CATALOG.map(async ([symbol, { contract }]) => ({
      symbol, balance: await read(contract, 'balance', [address(owner)]),
    })));
  }
  const accountId = Keypair.fromPublicKey(owner).xdrAccountId();
  const accountKey = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId }));
  const trustlines = ISSUED_ASSETS.map(({ symbol, issuer, asset }) => ({
    symbol, issuer,
    key: xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId, asset: asset.toTrustLineXdrObject() })),
  }));
  const { entries } = await server.getLedgerEntries(accountKey, ...trustlines.map(({ key }) => key));
  const values = new Map(entries.map(({ key, val }) => [key.toXdr('base64'), val.value]));
  const account = values.get(accountKey.toXdr('base64'));
  if (!account) throw new Error('The wallet account was not found on Stellar Testnet.');

  return [
    { symbol: 'XLM', balance: account.balance },
    ...trustlines.map(({ symbol, issuer, key }) => {
      const entry = values.get(key.toXdr('base64'));
      return { symbol, balance: entry?.balance ?? null, missingTrustline: !entry && owner !== issuer };
    }),
  ];
}

function createParams(action) {
  const name = typeof action.name === 'string' ? action.name.trim() : '';
  const symbol = typeof action.symbol === 'string' ? action.symbol.trim().toUpperCase() : '';
  if (!name || new TextEncoder().encode(name).length > 64) throw new Error('Use a basket name of 1–64 bytes.');
  if (!/^[A-Z0-9]{1,12}$/.test(symbol)) throw new Error('Use 1–12 letters or digits for the share symbol.');
  if (!ASSETS.has(action.first) || !ASSETS.has(action.second)) throw new Error('Choose two approved Testnet assets.');
  if (action.first === action.second) throw new Error('Choose two different assets.');
  if (!Number.isInteger(action.weightBps) || action.weightBps < 1 || action.weightBps > 9999) {
    throw new Error('Enter a first-asset weight between 0.01% and 99.99%.');
  }
  return map({
    name: nativeToScVal(name, { type: 'string' }),
    symbol: nativeToScVal(symbol, { type: 'string' }),
    asset_a: address(action.first),
    asset_b: address(action.second),
    weight_a_bps: u32(action.weightBps),
    weight_b_bps: u32(10_000 - action.weightBps),
  });
}

export function validateCreation(action) {
  createParams(action);
}

export async function quoteAction(action) {
  const { vault } = await getBasket(action.basketId);
  if (action.type === 'deposit') {
    const config = await read(vault, 'config');
    const { a, b } = depositAmounts(action, config);
    const shares = await read(vault, 'preview_deposit', [amountMap(a, b)]);
    return { minShares: shares.toString() };
  }
  if (action.type === 'redeem') {
    const amounts = await read(vault, 'preview_redeem', [number(toBaseUnits(action.shares), 'i128')]);
    return { minA: amounts.a.toString(), minB: amounts.b.toString() };
  }
  throw new Error('Choose deposit or redeem.');
}

function depositAmounts(action, config) {
  return {
    a: toBaseUnits(action.a, config.asset_a.decimals),
    b: toBaseUnits(action.b, config.asset_b.decimals),
  };
}

export function requireXlmDepositBudget(account, baseReserve, amount, fee) {
  const extension = account.ext.v1;
  const sponsorship = extension?.ext.v2;
  const reserveUnits = 2 + account.numSubEntries + (sponsorship?.numSponsoring ?? 0) - (sponsorship?.numSponsored ?? 0);
  const reserve = BigInt(reserveUnits) * BigInt(baseReserve);
  const selling = extension?.liabilities.selling ?? 0n;
  if (amount + BigInt(fee) > account.balance - reserve - selling) {
    throw new Error('Lower the XLM deposit to leave enough for your Stellar account reserve and transaction fee.');
  }
}

export async function prepareAction(action, owner, feePayer = owner) {
  if (!action || !StrKey.isValidEd25519PublicKey(feePayer) ||
      (!StrKey.isValidContract(owner) && owner !== feePayer)) {
    throw new Error('Connect a Stellar test wallet first.');
  }
  const signer = address(owner);
  let contract = FACTORY;
  let method = 'create_basket';
  let parameters;
  let xlmAmount = 0n;
  switch (action.type) {
    case 'create':
      parameters = [signer, createParams(action)];
      break;
    case 'deposit': {
      ({ vault: contract } = await getBasket(action.basketId));
      method = 'deposit';
      const config = await read(contract, 'config');
      const { a, b } = depositAmounts(action, config);
      if (config.asset_a.token === XLM.contract) xlmAmount = a;
      if (config.asset_b.token === XLM.contract) xlmAmount = b;
      parameters = [signer, amountMap(a, b), number(parseMinimum(action.minShares), 'i128')];
      break;
    }
    case 'redeem':
      ({ vault: contract } = await getBasket(action.basketId));
      method = 'redeem';
      parameters = [signer, number(toBaseUnits(action.shares), 'i128'),
        amountMap(parseMinimum(action.minA, true), parseMinimum(action.minB, true))];
      break;
    default:
      throw new Error('Unknown Cairn transaction.');
  }

  const [account, ledger] = xlmAmount > 0n && feePayer === owner
    ? await Promise.all([server.getAccountEntry(owner), server.getLatestLedger()])
    : [null, null];
  const source = account ? new Account(owner, account.seqNum.toString()) : await server.getAccount(feePayer);
  const tx = transaction(source, contract, method, parameters);
  if (account) requireXlmDepositBudget(account, ledger.headerXdr.baseReserve, xlmAmount, tx.fee);
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) throw simulationError(method, simulation);
  const unsigned = rpc.assembleTransaction(tx, simulation).build();
  if (account) requireXlmDepositBudget(account, ledger.headerXdr.baseReserve, xlmAmount, unsigned.fee);
  return unsigned;
}

export async function prepareWalletDeployment(feeKey, artifacts) {
  const func = xdr.HostFunction.fromXdr(artifacts.func, 'base64');
  const auth = artifacts.auth.map(entry => xdr.SorobanAuthorizationEntry.fromXdr(entry, 'base64'));
  const source = await server.getAccount(feeKey.publicKey());
  const raw = new TransactionBuilder(source, { fee: '1000', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeHostFunction({ func, auth }))
    .setTimeout(TRANSACTION_LIFETIME).build();
  const simulation = await server.simulateTransaction(raw, undefined, 'enforce');
  if (rpc.Api.isSimulationError(simulation)) throw simulationError('deploy_wallet', simulation);
  const signed = rpc.assembleTransaction(raw, simulation).build();
  signed.sign(feeKey);
  return signed;
}

export async function authorizeSmartAction(unsigned, owner, feeKey, signEntry) {
  const operation = unsigned.operations[0];
  const auth = operation?.auth ?? [];
  const entry = auth[0];
  const credentialType = entry?.credentials.type;
  if (unsigned.source !== feeKey.publicKey() || unsigned.operations.length !== 1 ||
      operation?.type !== 'invokeHostFunction' || auth.length !== 1 ||
      !['sorobanCredentialsAddress', 'sorobanCredentialsAddressV2'].includes(credentialType) ||
      Address.fromScAddress(entry.credentials.value.address).toString() !== owner) {
    throw new Error('The transaction did not request the expected passkey authorization.');
  }
  const { sequence } = await server.getLatestLedger();
  const authorized = xdr.SorobanAuthorizationEntry.fromXdr(await signEntry(entry.toXdr('base64'), sequence + 36), 'base64');
  const source = new Account(unsigned.source, (BigInt(unsigned.sequence) - 1n).toString());
  const raw = new TransactionBuilder(source, { fee: '1000', networkPassphrase: PASSPHRASE })
    .setTimebounds(Number(unsigned.timeBounds.minTime), Number(unsigned.timeBounds.maxTime))
    .addOperation(Operation.invokeHostFunction({ func: operation.func, auth: [authorized] })).build();
  const simulation = await server.simulateTransaction(raw, undefined, 'enforce');
  if (rpc.Api.isSimulationError(simulation)) throw simulationError('authorize', simulation);
  const signed = rpc.assembleTransaction(raw, simulation).build();
  signed.sign(feeKey);
  return signed;
}

export function basketShares(basket, owner) {
  return read(basket.share_token, 'balance', [address(owner)]);
}

export function transactionHash(transaction) {
  return Array.from(transaction.hash(), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function signedTransaction(unsigned, signedXdr, owner) {
  let signed;
  try {
    signed = TransactionBuilder.fromXDR(signedXdr, PASSPHRASE);
  } catch {
    throw new Error('Paste a valid signed Stellar transaction envelope.');
  }
  if (signed.source !== owner || transactionHash(signed) !== transactionHash(unsigned)) {
    throw new Error('The wallet returned a different transaction.');
  }
  const signer = Keypair.fromPublicKey(owner);
  if (!signed.signatures.some(signature => signer.verify(signed.hash(), signature.signature))) {
    throw new Error('The transaction is missing the connected wallet’s signature.');
  }
  return signed;
}

export async function submitTransaction(signed) {
  const hash = transactionHash(signed);
  let result;
  try {
    result = await server.sendTransaction(signed);
  } catch {
    return 'uncertain';
  }
  if (result.hash !== hash) return 'uncertain';
  if (result.status === 'ERROR') return 'rejected';
  if (result.status === 'TRY_AGAIN_LATER') return 'retry';
  return result.status === 'PENDING' || result.status === 'DUPLICATE' ? 'accepted' : 'uncertain';
}

export async function waitForTransaction(hash, expiresAt) {
  const deadline = Date.now() + 28_000;
  do {
    const result = await server.getTransaction(hash).catch(() => null);
    if (!result) return { status: 'pending' };
    if (result.status === 'SUCCESS') {
      return { status: 'confirmed', ledger: result.ledger, value: result.returnValue ? scValToNative(result.returnValue) : null };
    }
    if (result.status === 'FAILED') return { status: 'failed' };
    if (result.status === 'NOT_FOUND' && Number(result.latestLedgerCloseTime) > expiresAt) {
      const coversTransaction = Number(result.oldestLedgerCloseTime) <= expiresAt - TRANSACTION_LIFETIME;
      return { status: coversTransaction ? 'expired' : 'unavailable' };
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  } while (Date.now() < deadline);
  return { status: 'pending' };
}

export function receiptUrl(hash) {
  return testnetDeployment.receiptBase + hash;
}
