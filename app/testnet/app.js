import { getNetwork, isConnected, requestAccess, signTransaction } from '@stellar/varial-sdk';
import {
  PASSPHRASE, approvedAssets, basketDetails, basketPage, formatUnits, listBaskets, minimumOpeningDeposit, prepareAction,
  quoteAction, read, receiptUrl, requireFundedWallet, signedTransaction, submitTransaction,
  toBaseUnits, transactionHash, validateCreation, waitForTransaction, walletBalances,
} from './chain.js';
import { testnetDeployment } from './deployment.js';

const $ = selector => document.querySelector(selector);
const PAGE_SIZE = 10;
const RECEIPT_KEY = 'cairn-testnet-pending';
const state = {
  wallet: null, assets: [], basket: null, selected: null, offset: 0, review: null, signing: null,
  tracking: null, busy: false, detailRequest: 0, registryRequest: 0, balanceRequest: 0, assetRequest: 0,
};

function notice(message, hash = '', problem = false) {
  $('#notice-text').textContent = message;
  $('#notice').hidden = false;
  $('#notice').dataset.kind = problem ? 'error' : 'status';
  const link = $('#receipt-link');
  link.hidden = !hash;
  if (hash) link.href = receiptUrl(hash);
}

function shortAddress(value) {
  return value.slice(0, 6) + '…' + value.slice(-5);
}

function cell(tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}

function renderControls() {
  const { busy, tracking, assets } = state;
  for (const button of document.querySelectorAll('.requires-wallet')) button.disabled = busy || Boolean(tracking);
  $('#new-basket').disabled = busy || Boolean(tracking) || assets.length < 2;
  $('#open-wallet').disabled = busy;
  $('#confirm').disabled = busy || Boolean(tracking);
  $('#check-tx').hidden = !tracking;
  $('#check-tx').disabled = busy;
}

function setBusy(busy) {
  state.busy = busy;
  renderControls();
}

function updateWallet() {
  const wallet = state.wallet;
  $('#open-wallet').textContent = wallet ? shortAddress(wallet.address) : 'Connect wallet';
  $('#connected-wallet').hidden = !wallet;
  $('#wallet-options').hidden = Boolean(wallet);
  $('#connected-name').textContent = wallet?.label ?? '';
  $('#connected-address').textContent = wallet?.address ?? '';
}

async function refreshBalances() {
  const request = ++state.balanceRequest;
  const wallet = state.wallet;
  const status = $('#wallet-balance-status');
  const target = $('#wallet-balances');
  const help = $('#wallet-asset-help');
  const refresh = $('#refresh-balances');
  refresh.disabled = true;
  target.hidden = true;
  help.hidden = true;
  status.hidden = false;
  status.textContent = wallet ? 'Reading wallet balances…' : 'Connect a wallet to see your Testnet balances.';
  if (!wallet) return;
  try {
    const balances = await walletBalances(wallet.address);
    if (request !== state.balanceRequest) return;
    target.replaceChildren(...balances.map(({ symbol, balance, missingTrustline }) => {
      const row = document.createElement('div');
      const amount = missingTrustline ? 'Trustline needed' : balance === null ? 'Asset issuer' : formatUnits(balance);
      row.append(cell('dt', symbol), cell('dd', amount));
      return row;
    }));
    status.hidden = true;
    target.hidden = false;
    help.hidden = false;
  } catch {
    if (request === state.balanceRequest) status.textContent = 'Could not read balances from Stellar Testnet. Try refreshing.';
  } finally {
    if (request === state.balanceRequest) refresh.disabled = false;
  }
}

async function chooseWallet(wallet) {
  state.wallet = wallet;
  updateWallet();
  $('#wallet-dialog').close();
  if (!state.tracking) notice(wallet ? 'Wallet connected to Stellar Testnet.' : 'Wallet disconnected.');
  await Promise.all([refreshBalances(), loadDetails()]);
}

function openWallet() {
  $('#wallet-message').textContent = '';
  updateWallet();
  $('#wallet-dialog').showModal();
}

async function requireVarialTestnet() {
  const network = await getNetwork();
  if (network.error || network.networkPassphrase !== PASSPHRASE) {
    throw new Error('Switch Varial / Freighter to Stellar Testnet and try again.');
  }
}

async function connectVarial() {
  const status = $('#wallet-message');
  const button = $('#connect-varial');
  button.disabled = true;
  status.textContent = 'Looking for Varial / Freighter…';
  try {
    const available = await isConnected();
    if (!available.isConnected) {
      throw new Error('Open Cairn in your wallet-enabled browser, or use an external signer below.');
    }
    const access = await requestAccess();
    if (access.error || !access.address) throw new Error(access.error?.message || 'Wallet access was declined.');
    await requireVarialTestnet();
    await requireFundedWallet(access.address);
    if ($('#wallet-dialog').open) await chooseWallet({ kind: 'varial', label: 'Varial / Freighter', address: access.address });
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function connectExternal(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const address = form.elements.address.value.trim();
  const status = $('#wallet-message');
  button.disabled = true;
  status.textContent = 'Checking the account on Testnet…';
  try {
    await requireFundedWallet(address);
    if ($('#wallet-dialog').open) await chooseWallet({ kind: 'external', label: 'External signer', address });
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderDetails(detail) {
  $('#basket-title').textContent = detail.name;
  $('#basket-id').textContent = 'Basket #' + detail.id + ' · Vault ' + shortAddress(detail.vault);
  $('#basket-id').hidden = false;
  $('#share-symbol').textContent = detail.symbol;
  $('#share-symbol').hidden = false;
  $('#supply').textContent = formatUnits(detail.supply);
  $('#shares').textContent = formatUnits(detail.shares);
  $('#assets').replaceChildren(...detail.assets.map((asset, index) => {
    const leg = index === 0 ? 'a' : 'b';
    const row = document.createElement('tr');
    row.append(cell('td', asset.symbol), cell('td', detail.config['asset_' + leg].weight_bps / 100 + '%'),
      cell('td', formatUnits(detail.reserves[leg], asset.decimals)));
    $('#deposit-' + leg + '-label').textContent = asset.symbol + ' amount';
    return row;
  }));
  const opening = $('#opening-deposit');
  $('#xlm-deposit-note').hidden = !detail.assets.some(asset => asset.id === testnetDeployment.assets.XLM.contract);
  opening.hidden = detail.supply !== 0n;
  if (!opening.hidden) {
    const amounts = minimumOpeningDeposit(detail.config);
    $('#opening-amounts').textContent = 'Minimum first deposit is ' + amounts.a + ' ' + detail.assets[0].symbol +
      ' and ' + amounts.b + ' ' + detail.assets[1].symbol + '.';
  }
  $('#detail-status').hidden = true;
  $('#basket-content').hidden = false;
}

async function loadDetails() {
  const request = ++state.detailRequest;
  const record = state.selected;
  state.basket = null;
  $('#basket-content').hidden = true;
  $('#detail-status').hidden = false;
  if (!record) {
    $('#basket-title').textContent = 'Choose a basket';
    $('#basket-id').hidden = true;
    $('#share-symbol').hidden = true;
    $('#detail-status').textContent = 'Create or select a basket to view its vault.';
    return;
  }
  $('#detail-status').textContent = 'Reading basket #' + record.id + ' from Testnet…';
  try {
    const detail = await basketDetails(record, state.wallet?.address);
    if (request !== state.detailRequest) return;
    state.basket = detail;
    renderDetails(detail);
  } catch (error) {
    if (request === state.detailRequest) $('#detail-status').textContent = 'Could not load the basket. ' + error.message;
  }
}

function selectBasket(record) {
  if (state.selected?.id !== record?.id) {
    $('#deposit-form').reset();
    $('#redeem-form').reset();
  }
  state.selected = record;
  for (const row of document.querySelectorAll('.basket-row')) {
    row.setAttribute('aria-current', String(Number(row.dataset.id) === record?.id));
  }
  return loadDetails();
}

async function refreshRegistry(preferredId = state.selected?.id) {
  const request = ++state.registryRequest;
  const info = $('#registry-status');
  if (preferredId != null) state.offset = basketPage(preferredId, PAGE_SIZE);
  info.hidden = false;
  info.textContent = 'Reading the Testnet registry…';
  try {
    const { count, baskets } = await listBaskets(state.offset, PAGE_SIZE);
    if (request !== state.registryRequest) return;
    $('#basket-list').replaceChildren(...baskets.map(basket => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'basket-row';
      button.dataset.id = basket.id;
      const label = cell('strong', 'Basket #' + basket.id);
      button.append(label, cell('small', 'Creator ' + shortAddress(basket.creator)));
      read(basket.share_token, 'name').then(name => { label.textContent = name; }).catch(() => {});
      button.addEventListener('click', () => selectBasket(basket));
      return button;
    }));
    info.hidden = Boolean(baskets.length);
    info.textContent = count ? 'No baskets on this page.' : 'No baskets yet. Create one to get started.';
    $('#pagination').hidden = count <= PAGE_SIZE;
    $('#prev-page').disabled = state.offset === 0;
    $('#next-page').disabled = state.offset + PAGE_SIZE >= count;
    $('#page-label').textContent = (state.offset + 1) + '–' + Math.min(state.offset + PAGE_SIZE, count) + ' of ' + count;
    await selectBasket(baskets.find(basket => basket.id === preferredId) ?? baskets[0] ?? null);
  } catch (error) {
    if (request === state.registryRequest) info.textContent = 'Could not load the registry. ' + error.message;
  }
}

async function loadAssets() {
  const request = ++state.assetRequest;
  const status = $('#asset-status');
  const { first, second } = $('#create-form').elements;
  state.assets = [];
  renderControls();
  try {
    const assets = await approvedAssets();
    if (request !== state.assetRequest) return;
    state.assets = assets;
    for (const select of [first, second]) {
      const selected = select.value;
      select.replaceChildren(new Option('Choose an asset', ''), ...assets.map(asset => new Option(asset.symbol, asset.id)));
      if (assets.some(asset => asset.id === selected)) select.value = selected;
    }
    status.textContent = assets.length >= 2 ? '' : 'Basket creation requires at least two approved assets.';
  } catch {
    if (request !== state.assetRequest) return;
    status.textContent = 'Could not verify the approved assets. Use Refresh to try again.';
  }
  status.hidden = !status.textContent;
  updateWeight();
  renderControls();
}

function updateWeight() {
  const form = $('#create-form');
  const weight = Number(form.elements.weight.value);
  const status = $('#second-weight');
  const firstId = form.elements.first.value;
  const secondSelect = form.elements.second;
  if (firstId && secondSelect.value === firstId) secondSelect.value = '';
  for (const option of secondSelect.options) option.disabled = Boolean(firstId) && option.value === firstId;
  const second = state.assets.find(asset => asset.id === secondSelect.value);
  status.hidden = !firstId || !second || !(weight > 0 && weight < 100);
  if (!status.hidden) {
    status.textContent = second.symbol + ' receives ' + Math.round((100 - weight) * 100) / 100 + '%.';
  }
}

function showReview(action, description) {
  state.review = { wallet: state.wallet, action, description };
  $('#review-summary').textContent = description;
  $('#review-wallet').textContent = shortAddress(state.wallet.address) + ' · Stellar Testnet';
  $('#review-dialog').showModal();
}

function reviewCreate(event) {
  event.preventDefault();
  if (state.busy || state.tracking || state.assets.length < 2) return;
  if (!state.wallet) return openWallet();
  const values = new FormData(event.target);
  const action = {
    type: 'create', name: String(values.get('name')).trim(), symbol: String(values.get('symbol')).trim().toUpperCase(),
    first: values.get('first'), second: values.get('second'), weightBps: Math.round(Number(values.get('weight')) * 100),
  };
  try {
    validateCreation(action);
    const first = state.assets.find(asset => asset.id === action.first);
    const second = state.assets.find(asset => asset.id === action.second);
    if (!first || !second) throw new Error('Choose two approved Testnet assets.');
    showReview(action, 'Create ' + action.name + ' (' + action.symbol + ') with ' +
      action.weightBps / 100 + '% ' + first.symbol + ' and ' + (10_000 - action.weightBps) / 100 + '% ' + second.symbol + '.');
  } catch (error) {
    notice(error.message, '', true);
  }
}

async function reviewVault(event, type) {
  event.preventDefault();
  if (state.busy || state.tracking || !state.basket) return;
  if (!state.wallet) return openWallet();
  const basket = state.basket;
  const wallet = state.wallet;
  const values = new FormData(event.target);
  const action = type === 'deposit'
    ? { type, basketId: basket.id, a: String(values.get('a')), b: String(values.get('b')) }
    : { type, basketId: basket.id, shares: String(values.get('shares')) };
  setBusy(true);
  try {
    if (type === 'redeem' && BigInt(basket.shares) < toBaseUnits(action.shares)) {
      throw new Error('Your wallet does not hold enough shares.');
    }
    const quote = await quoteAction(action);
    if (wallet !== state.wallet || basket.id !== state.basket?.id) return;
    const [a, b] = basket.assets;
    const description = type === 'deposit'
      ? 'Deposit ' + action.a + ' ' + a.symbol + ' and ' + action.b + ' ' + b.symbol + ' into ' + basket.name +
        '.\nReceive at least ' + formatUnits(quote.minShares) + ' ' + basket.symbol + ' shares.'
      : 'Redeem ' + action.shares + ' ' + basket.symbol + ' shares.\nReceive at least ' +
        formatUnits(quote.minA, a.decimals) + ' ' + a.symbol + ' and ' + formatUnits(quote.minB, b.decimals) + ' ' + b.symbol + '.';
    showReview({ ...action, ...quote }, description);
  } catch (error) {
    notice(error.message, '', true);
  } finally {
    setBusy(false);
  }
}

function track(transaction) {
  state.tracking = transaction;
  try {
    if (transaction) {
      const { hash, expiresAt } = transaction;
      sessionStorage.setItem(RECEIPT_KEY, JSON.stringify({ hash, expiresAt }));
    } else {
      sessionStorage.removeItem(RECEIPT_KEY);
    }
  } catch {
    // Confirmation remains available in this tab when storage is disabled.
  }
  renderControls();
}

async function checkTransaction() {
  const transaction = state.tracking;
  if (!transaction) return;
  const { hash, expiresAt, action } = transaction;
  const result = await waitForTransaction(hash, expiresAt);
  if (result.status === 'pending') {
    notice('Confirmation is pending. Check this transaction before submitting another.', hash);
    return;
  }
  track(null);
  if (result.status !== 'confirmed') {
    const failures = {
      expired: 'The transaction expired without appearing on Testnet.',
      unavailable: 'This transaction is outside the RPC history. Check the receipt and your balances before repeating it.',
      failed: 'Testnet recorded this transaction as failed.',
    };
    notice(failures[result.status], hash, true);
    return;
  }
  if (action?.type === 'create') {
    $('#create-panel').hidden = true;
    $('#create-form').reset();
    updateWeight();
  }
  const messages = { create: 'Basket created.', deposit: 'Deposit confirmed.', redeem: 'Redemption confirmed.' };
  notice(messages[action?.type] ?? 'Transaction confirmed on Stellar Testnet.', hash);
  if (action?.type === 'create' || !action) await refreshRegistry(result.value?.id);
  else {
    $('#' + action.type + '-form').reset();
    await loadDetails();
  }
  await refreshBalances();
}

async function sendSigned(signed, action) {
  const expiresAt = Number(signed.timeBounds.maxTime);
  if (expiresAt <= Date.now() / 1000) throw new Error('This transaction expired. Review the action again.');
  const hash = transactionHash(signed);
  track({ hash, expiresAt, action });
  const sent = await submitTransaction(signed);
  if (sent === 'rejected' || sent === 'retry') {
    track(null);
    throw new Error(sent === 'rejected' ? 'Stellar Testnet rejected the transaction.' : 'Testnet is busy. Review and try again.');
  }
  notice(sent === 'accepted' ? 'Transaction received. Waiting for confirmation…' :
    'Checking whether Testnet received the transaction…', hash);
  await checkTransaction();
}

async function confirm() {
  const review = state.review;
  if (state.busy || state.tracking || !review || review.wallet !== state.wallet) return;
  state.review = null;
  $('#review-dialog').close();
  setBusy(true);
  const { wallet, action } = review;
  try {
    notice('Preparing a Stellar Testnet transaction…');
    const unsigned = await prepareAction(action, wallet.address);
    if (wallet.kind === 'external') {
      state.signing = { ...review, unsigned };
      $('#unsigned-xdr').value = unsigned.toXDR();
      $('#signed-form').reset();
      $('#sign-message').textContent = '';
      $('#sign-dialog').showModal();
      return;
    }

    await requireVarialTestnet();
    notice('Approve the transaction in your wallet…');
    const result = await signTransaction(unsigned.toXDR(), { networkPassphrase: PASSPHRASE, address: wallet.address });
    if (result.error || !result.signedTxXdr) throw new Error(result.error?.message || 'Wallet signing was cancelled.');
    await sendSigned(signedTransaction(unsigned, result.signedTxXdr, wallet.address), action);
  } catch (error) {
    notice(error.message, state.tracking?.hash, true);
  } finally {
    setBusy(false);
  }
}

async function receiveSignature(event) {
  event.preventDefault();
  const signing = state.signing;
  if (state.busy || state.tracking || !signing || signing.wallet !== state.wallet) return;
  const xdr = event.currentTarget.elements.xdr.value.trim();
  setBusy(true);
  try {
    const signed = signedTransaction(signing.unsigned, xdr, signing.wallet.address);
    $('#sign-dialog').close();
    await sendSigned(signed, signing.action);
  } catch (error) {
    if ($('#sign-dialog').open) $('#sign-message').textContent = error.message;
    else notice(error.message, state.tracking?.hash, true);
  } finally {
    setBusy(false);
  }
}

async function copyUnsigned() {
  const field = $('#unsigned-xdr');
  try {
    await navigator.clipboard.writeText(field.value);
    $('#sign-message').textContent = 'Unsigned transaction copied.';
  } catch {
    field.select();
    $('#sign-message').textContent = 'Copy the selected transaction.';
  }
}

async function resumeConfirmation() {
  setBusy(true);
  try {
    await checkTransaction();
  } catch (error) {
    notice(error.message, state.tracking?.hash, true);
  } finally {
    setBusy(false);
  }
}

$('#open-wallet').addEventListener('click', openWallet);
$('#close-wallet').addEventListener('click', () => $('#wallet-dialog').close());
$('#disconnect').addEventListener('click', () => chooseWallet(null));
$('#connect-varial').addEventListener('click', connectVarial);
$('#external-wallet-form').addEventListener('submit', connectExternal);
$('#new-basket').addEventListener('click', () => {
  $('#create-panel').hidden = false;
  $('#create-form').elements.name.focus();
});
$('#close-create').addEventListener('click', () => { $('#create-panel').hidden = true; });
$('#refresh').addEventListener('click', () => Promise.all([refreshRegistry(), refreshBalances(), loadAssets()]));
$('#refresh-balances').addEventListener('click', refreshBalances);
$('#prev-page').addEventListener('click', () => { state.offset -= PAGE_SIZE; refreshRegistry(null); });
$('#next-page').addEventListener('click', () => { state.offset += PAGE_SIZE; refreshRegistry(null); });
$('#create-form').addEventListener('input', updateWeight);
$('#create-form').addEventListener('submit', reviewCreate);
$('#use-opening-deposit').addEventListener('click', () => {
  if (state.basket?.supply !== 0n) return;
  const amounts = minimumOpeningDeposit(state.basket.config);
  const { a, b } = $('#deposit-form').elements;
  a.value = amounts.a;
  b.value = amounts.b;
});
$('#deposit-form').addEventListener('submit', event => reviewVault(event, 'deposit'));
$('#redeem-form').addEventListener('submit', event => reviewVault(event, 'redeem'));
$('#cancel-review').addEventListener('click', () => $('#review-dialog').close());
$('#review-dialog').addEventListener('close', () => { state.review = null; });
$('#confirm').addEventListener('click', confirm);
$('#close-sign').addEventListener('click', () => $('#sign-dialog').close());
$('#sign-dialog').addEventListener('close', () => { state.signing = null; $('#signed-form').reset(); });
$('#copy-xdr').addEventListener('click', copyUnsigned);
$('#signed-form').addEventListener('submit', receiveSignature);
$('#check-tx').addEventListener('click', resumeConfirmation);

updateWallet();
$('#wallet-asset-list').replaceChildren(...Object.entries(testnetDeployment.assets).map(([symbol, { issuer, funding }]) => {
  const asset = document.createElement('li');
  asset.append(cell('strong', symbol));
  if (issuer) asset.append(cell('code', issuer));
  if (funding) {
    const link = cell('a', funding.label + ' ↗');
    link.href = funding.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', 'Get ' + symbol + ' from the ' + funding.label);
    asset.append(link);
  }
  return asset;
}));
refreshRegistry();
loadAssets();
try {
  const saved = JSON.parse(sessionStorage.getItem(RECEIPT_KEY));
  if (/^[a-f0-9]{64}$/.test(saved?.hash) && Number.isFinite(saved.expiresAt)) {
    track(saved);
    notice('Checking the last Testnet transaction…', saved.hash);
    resumeConfirmation();
  }
} catch {
  // The rest of the app is usable without browser session storage.
}
