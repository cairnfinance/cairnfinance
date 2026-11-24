import { getNetwork, isConnected, requestAccess, signTransaction } from '@stellar/varial-sdk';
import {
  PASSPHRASE, approvedAssets, basketDetails, basketPage, formatUnits, listBaskets, minimumOpeningDeposit, prepareAction,
  quoteAction, read, receiptUrl, requireFundedWallet, signedTransaction, submitTransaction,
  toBaseUnits, transactionHash, validateCreation, waitForTransaction, walletBalances,
} from './chain.js';
import { testnetDeployment } from './deployment.js';
import {
  connectMobileWallet, createMobileClient, currentMobileWallet, disconnectMobileWallet, mobileWalletEnabled,
  savedMobileTopic, saveMobileTopic, signWithMobileWallet, varialAppLink,
} from './mobile-wallet.js';

const $ = selector => document.querySelector(selector);
const PAGE_SIZE = 10;
const RECEIPT_KEY = 'cairn-testnet-pending';
const screens = ['baskets-view', 'wallet-view', 'create-panel', 'basket-panel'];
let mobileClientRequest;
let mobilePairing;
let mobileApproval;
const state = {
  wallet: null, assets: [], basket: null, selected: null, offset: 0, review: null, signing: null,
  tracking: null, busy: false, detailRequest: 0, registryRequest: 0, balanceRequest: 0, assetRequest: 0,
  screen: 'baskets-view', resumeAfterConnect: null,
};

function showScreen(screen) {
  if (state.screen === screen) return;
  state.screen = screen;
  for (const id of screens) $('#' + id).hidden = id !== screen;
  const wallet = screen === 'wallet-view';
  for (const [tab, active] of [['#wallet-tab', wallet], ['#baskets-tab', !wallet]]) {
    if (active) $(tab).setAttribute('aria-current', 'page');
    else $(tab).removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  $('#' + screen + ' h1').focus({ preventScroll: true });
}

function setMessage(selector, message = '') {
  const target = $(selector);
  target.textContent = message;
  target.hidden = !message;
}

function notice(message, hash = '', problem = false) {
  const box = $('#notice');
  $('#notice-text').textContent = message;
  box.hidden = false;
  box.dataset.kind = problem ? 'error' : 'status';
  const link = $('#receipt-link');
  link.hidden = !hash;
  if (hash) link.href = receiptUrl(hash);
  if (problem) box.focus();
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
  $('#open-wallet').setAttribute('aria-label', wallet ? 'Open connected wallet' : 'Connect wallet');
  $('#connected-wallet').hidden = !wallet;
  $('#wallet-connect-card').hidden = Boolean(wallet);
  $('#holdings').hidden = !wallet;
  $('#connected-name').textContent = wallet?.label ?? '';
  $('#connected-address').textContent = wallet?.address ?? '';
  setMessage('#copy-address-message');
}

async function refreshBalances() {
  const request = ++state.balanceRequest;
  const wallet = state.wallet;
  const status = $('#wallet-balance-status');
  const target = $('#wallet-balances');
  const refresh = $('#refresh-balances');
  refresh.disabled = true;
  target.hidden = true;
  status.hidden = false;
  if (!wallet) return;
  status.textContent = 'Loading balances…';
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
  } catch {
    if (request === state.balanceRequest) status.textContent = 'Could not read balances from Stellar Testnet. Try refreshing.';
  } finally {
    if (request === state.balanceRequest) refresh.disabled = false;
  }
}

async function chooseWallet(wallet) {
  const resume = wallet && state.resumeAfterConnect;
  state.resumeAfterConnect = null;
  state.wallet = wallet;
  updateWallet();
  $('#wallet-dialog').close();
  if (!resume) {
    showScreen('wallet-view');
    if (wallet) $('#holdings-heading').focus({ preventScroll: true });
  }
  if (!wallet) $('#wallet-connect').focus();
  const balances = refreshBalances();
  await loadDetails();
  if (resume && state.wallet === wallet) resume();
  await balances;
}

function openWallet(resumeAfterConnect = null) {
  if (state.wallet) return showScreen('wallet-view');
  state.resumeAfterConnect = resumeAfterConnect;
  setMessage('#wallet-message');
  $('#wallet-dialog').showModal();
  if (mobileWalletEnabled && matchMedia('(pointer: coarse)').matches) void mobileClient().catch(() => {});
}

function showVarialLink(selector, url) {
  const link = $(selector);
  if (!url) {
    link.hidden = true;
    link.removeAttribute('href');
    return;
  }
  link.href = url;
  link.hidden = false;
  // A direct tap is also available when the browser expires the original tap during relay setup.
  if (navigator.userActivation?.isActive) link.click();
}

function cancelMobilePairing() {
  mobilePairing?.abort();
  mobilePairing = null;
  $('#connect-mobile').disabled = false;
  showVarialLink('#mobile-pair-link');
}

function mobileClient() {
  mobileClientRequest ??= createMobileClient(location.origin).then(client => {
    const disconnect = ({ topic }) => {
      const wallet = state.wallet;
      if (wallet?.kind !== 'mobile' || wallet.topic !== topic) return;
      mobileApproval?.abort(new Error('Varial disconnected. Connect again to approve this transaction.'));
      void disconnectWallet();
    };
    client.on('session_delete', disconnect);
    client.on('session_expire', disconnect);
    client.on('session_update', event => {
      const wallet = state.wallet;
      if (wallet?.kind === 'mobile' && wallet.topic === event.topic &&
        currentMobileWallet(client, event.topic)?.address !== wallet.address) disconnect(event);
    });
    client.on('session_event', event => {
      const { chainId, event: change } = event.params;
      const wallet = state.wallet;
      if (wallet?.kind === 'mobile' && wallet.topic === event.topic && chainId === 'stellar:testnet' &&
        change.name === 'accountsChanged' && Array.isArray(change.data) && !change.data.some(value =>
          value === wallet.address || value === chainId + ':' + wallet.address
        )) disconnect(event);
    });
    client.on('proposal_expire', () => {});
    return client;
  }).catch(error => {
    mobileClientRequest = undefined;
    throw error;
  });
  return mobileClientRequest;
}

async function connectVarialMobile() {
  if (!mobileWalletEnabled || mobilePairing) return;
  const attempt = new AbortController();
  mobilePairing = attempt;
  $('#connect-mobile').disabled = true;
  setMessage('#wallet-message', 'Preparing your Varial connection…');
  let client;
  let wallet;
  try {
    client = await mobileClient();
    attempt.signal.throwIfAborted();
    wallet = currentMobileWallet(client, savedMobileTopic()) ?? await connectMobileWallet(client, url => {
      setMessage('#wallet-message', 'Approve the connection in Varial on Stellar Testnet, then return to Cairn.');
      showVarialLink('#mobile-pair-link', url);
    }, attempt.signal);
    await requireFundedWallet(wallet.address);
    attempt.signal.throwIfAborted();
    if (!$('#wallet-dialog').open || mobilePairing !== attempt) return;
    saveMobileTopic(wallet.topic);
    await chooseWallet(wallet);
  } catch (error) {
    if (!attempt.signal.aborted) {
      const detail = wallet ? error.message : 'Could not connect to Varial. Check that the app is installed and set to Stellar Testnet.';
      setMessage('#wallet-message', detail);
    }
  } finally {
    if (wallet && state.wallet !== wallet) {
      if (savedMobileTopic() === wallet.topic) saveMobileTopic(null);
      void disconnectMobileWallet(client, wallet.topic).catch(() => {});
    }
    if (mobilePairing === attempt) cancelMobilePairing();
  }
}

async function restoreVarialMobile() {
  const topic = mobileWalletEnabled && savedMobileTopic();
  if (!topic) return;
  try {
    const wallet = currentMobileWallet(await mobileClient(), topic);
    if (!wallet) return saveMobileTopic(null);
    if (state.wallet || $('#wallet-dialog').open) return;
    state.wallet = wallet;
    updateWallet();
    await Promise.all([refreshBalances(), loadDetails()]);
  } catch {
    // A temporary relay outage does not invalidate the saved session.
  }
}

async function disconnectWallet() {
  const wallet = state.wallet;
  if (wallet?.kind === 'mobile') saveMobileTopic(null);
  await chooseWallet(null);
  if (wallet?.kind === 'mobile') {
    await mobileClient().then(client => disconnectMobileWallet(client, wallet.topic)).catch(() => {});
  }
}

async function requireVarialTestnet() {
  const network = await getNetwork();
  if (network.error || network.networkPassphrase !== PASSPHRASE) {
    throw new Error('Switch Varial / Freighter to Stellar Testnet and try again.');
  }
}

async function connectVarial() {
  cancelMobilePairing();
  const button = $('#connect-varial');
  button.disabled = true;
  setMessage('#wallet-message', 'Looking for Varial / Freighter…');
  try {
    const available = await isConnected();
    if (!available.isConnected) {
      if (mobileWalletEnabled) throw new Error('Wallet extension unavailable here. Use Varial mobile on your phone.');
      $('#external-wallet-options').open = true;
      throw new Error('Wallet extension unavailable here. You can use a public address.');
    }
    const access = await requestAccess();
    if (access.error || !access.address) throw new Error(access.error?.message || 'Wallet access was declined.');
    await requireVarialTestnet();
    await requireFundedWallet(access.address);
    if ($('#wallet-dialog').open) await chooseWallet({ kind: 'varial', label: 'Varial / Freighter', address: access.address });
  } catch (error) {
    setMessage('#wallet-message', error.message);
  } finally {
    button.disabled = false;
  }
}

async function connectExternal(event) {
  event.preventDefault();
  cancelMobilePairing();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const address = form.elements.address.value.trim();
  button.disabled = true;
  setMessage('#wallet-message', 'Checking the account on Testnet…');
  try {
    await requireFundedWallet(address);
    if ($('#wallet-dialog').open) await chooseWallet({ kind: 'external', label: 'External signer', address });
  } catch (error) {
    setMessage('#wallet-message', error.message);
  } finally {
    button.disabled = false;
  }
}

function renderDetails(detail) {
  $('#basket-title').textContent = detail.name;
  $('#basket-id').textContent = '#' + detail.id;
  $('#basket-creator').textContent = detail.creator;
  $('#basket-vault').textContent = detail.vault;
  $('#share-symbol').textContent = detail.symbol;
  $('#supply').textContent = formatUnits(detail.supply);
  $('#shares').textContent = formatUnits(detail.shares);
  $('#basket-split').value = detail.config.asset_a.weight_bps;
  $('#assets').replaceChildren(...detail.assets.map((asset, index) => {
    const leg = index === 0 ? 'a' : 'b';
    const row = document.createElement('li');
    const holding = document.createElement('div');
    holding.append(cell('strong', asset.symbol), cell('small', formatUnits(detail.reserves[leg], asset.decimals) + ' in vault'));
    row.append(holding, cell('span', detail.config['asset_' + leg].weight_bps / 100 + '%'));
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
  if (!record) return;
  setMessage('#detail-status', 'Loading basket…');
  try {
    const detail = await basketDetails(record, state.wallet?.address);
    if (request !== state.detailRequest) return;
    state.basket = detail;
    renderDetails(detail);
  } catch (error) {
    if (request === state.detailRequest) setMessage('#detail-status', 'Could not load the basket. ' + error.message);
  }
}

function showVaultForm(action) {
  for (const type of ['deposit', 'redeem']) {
    const active = type === action;
    $('#' + type + '-form').hidden = !active;
    $('#open-' + type).setAttribute('aria-expanded', String(active));
  }
  if (action) $('#' + action + '-heading').focus();
}

function openBasket(record) {
  if (state.selected?.id !== record.id) {
    $('#basket-title').textContent = 'Basket #' + record.id;
    for (const type of ['deposit', 'redeem']) {
      $('#' + type + '-form').reset();
      setMessage('#' + type + '-message');
    }
    showVaultForm(null);
  }
  state.selected = record;
  showScreen('basket-panel');
  return loadDetails();
}

async function refreshRegistry(preferredId) {
  const request = ++state.registryRequest;
  const info = $('#registry-status');
  if (preferredId != null) state.offset = basketPage(preferredId, PAGE_SIZE);
  info.hidden = false;
  info.textContent = 'Loading baskets…';
  try {
    const { count, baskets } = await listBaskets(state.offset, PAGE_SIZE);
    if (request !== state.registryRequest) return;
    $('#basket-list').replaceChildren(...baskets.map(basket => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'basket-row';
      const label = cell('strong', 'Basket #' + basket.id);
      button.append(label);
      read(basket.share_token, 'name').then(name => { label.textContent = name; }).catch(() => {});
      button.addEventListener('click', () => openBasket(basket));
      return button;
    }));
    info.hidden = Boolean(baskets.length);
    info.textContent = count ? 'No baskets on this page.' : 'No baskets yet. Create the first one.';
    $('#pagination').hidden = count <= PAGE_SIZE;
    $('#prev-page').disabled = state.offset === 0;
    $('#next-page').disabled = state.offset + PAGE_SIZE >= count;
    $('#page-label').textContent = (state.offset + 1) + '–' + Math.min(state.offset + PAGE_SIZE, count) + ' of ' + count;
    const created = baskets.find(basket => basket.id === preferredId);
    if (created && state.screen !== 'wallet-view') await openBasket(created);
  } catch (error) {
    if (request === state.registryRequest) info.textContent = 'Could not load baskets. Try refreshing.';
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
      select.replaceChildren(new Option('Select', ''), ...assets.map(asset => new Option(asset.symbol, asset.id)));
      if (assets.some(asset => asset.id === selected)) select.value = selected;
    }
    status.textContent = assets.length >= 2 ? '' : 'Basket creation requires at least two approved assets.';
  } catch {
    if (request !== state.assetRequest) return;
    status.textContent = 'Could not verify the approved assets. Use Refresh to try again.';
  }
  status.hidden = !status.textContent;
  updateAllocation();
  renderControls();
}

function updateAllocation() {
  const { first: firstSelect, second: secondSelect, weight, symbol } = $('#create-form').elements;
  const firstId = firstSelect.value;
  if (firstId && secondSelect.value === firstId) secondSelect.value = '';
  for (const option of secondSelect.options) option.disabled = Boolean(firstId) && option.value === firstId;
  const first = state.assets.find(asset => asset.id === firstId);
  const second = state.assets.find(asset => asset.id === secondSelect.value);
  const bps = Math.round(Number(weight.value) * 100);
  const validWeight = bps > 0 && bps < 10000;
  const split = $('#create-split');
  split.hidden = !validWeight;
  if (validWeight) split.value = bps;
  $('#first-weight').textContent = (first?.symbol ?? 'First asset') + (validWeight ? ' ' + bps / 100 + '%' : '');
  $('#second-weight').textContent = (second?.symbol ?? 'Second asset') + (validWeight ? ' ' + (10000 - bps) / 100 + '%' : '');
  symbol.placeholder = first && second ? (first.symbol + second.symbol).slice(0, 12) : '';
  $('#suggested-symbol').textContent = symbol.value.trim().toUpperCase() || symbol.placeholder;
}

function setSplit(value) {
  const custom = value === 'custom';
  const control = $('#create-form').elements.weight;
  $('#custom-weight').hidden = !custom;
  if (!custom) control.value = value;
  for (const button of document.querySelectorAll('[data-weight]')) {
    button.setAttribute('aria-pressed', String(button.dataset.weight === value));
  }
  updateAllocation();
  if (custom) control.focus();
}

function resetCreateForm() {
  $('#create-form').reset();
  $('#create-form details').open = false;
  setMessage('#create-message');
  setSplit('50');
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
  const form = event.currentTarget;
  if (!state.wallet) return openWallet(() => {
    if (state.screen === 'create-panel') form.requestSubmit();
  });
  const values = new FormData(form);
  const action = {
    type: 'create', name: String(values.get('name')).trim(),
    symbol: String(values.get('symbol')).trim().toUpperCase() || form.elements.symbol.placeholder,
    first: values.get('first'), second: values.get('second'), weightBps: Math.round(Number(values.get('weight')) * 100),
  };
  setMessage('#create-message');
  try {
    validateCreation(action);
    const first = state.assets.find(asset => asset.id === action.first);
    const second = state.assets.find(asset => asset.id === action.second);
    if (!first || !second) throw new Error('Choose two approved Testnet assets.');
    showReview(action, 'Create ' + action.name + ' (' + action.symbol + ') with ' +
      action.weightBps / 100 + '% ' + first.symbol + ' and ' + (10_000 - action.weightBps) / 100 + '% ' + second.symbol + '.');
  } catch (error) {
    setMessage('#create-message', error.message);
  }
}

async function reviewVault(event, type) {
  event.preventDefault();
  if (state.busy || state.tracking || !state.basket) return;
  const form = event.currentTarget;
  if (!state.wallet) return openWallet(() => {
    if (state.screen === 'basket-panel' && !form.hidden) form.requestSubmit();
  });
  const basket = state.basket;
  const wallet = state.wallet;
  const values = new FormData(form);
  const action = type === 'deposit'
    ? { type, basketId: basket.id, a: String(values.get('a')), b: String(values.get('b')) }
    : { type, basketId: basket.id, shares: String(values.get('shares')) };
  setBusy(true);
  setMessage('#' + type + '-message');
  try {
    if (type === 'redeem' && BigInt(basket.shares) < toBaseUnits(action.shares)) {
      throw new Error('Your wallet does not hold enough shares.');
    }
    const quote = await quoteAction(action);
    if (wallet !== state.wallet || basket.id !== state.basket?.id || state.screen !== 'basket-panel' ||
      $('#' + type + '-form').hidden) return;
    const [a, b] = basket.assets;
    const description = type === 'deposit'
      ? 'Deposit ' + action.a + ' ' + a.symbol + ' and ' + action.b + ' ' + b.symbol + ' into ' + basket.name +
        '.\nReceive at least ' + formatUnits(quote.minShares) + ' ' + basket.symbol + ' shares.'
      : 'Redeem ' + action.shares + ' ' + basket.symbol + ' shares.\nReceive at least ' +
        formatUnits(quote.minA, a.decimals) + ' ' + a.symbol + ' and ' + formatUnits(quote.minB, b.decimals) + ' ' + b.symbol + '.';
    showReview({ ...action, ...quote }, description);
  } catch (error) {
    if (wallet === state.wallet && basket.id === state.basket?.id) setMessage('#' + type + '-message', error.message);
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
    resetCreateForm();
    if (state.screen === 'create-panel') showScreen('baskets-view');
  }
  const messages = { create: 'Basket created.', deposit: 'Deposit confirmed.', redeem: 'Redemption confirmed.' };
  notice(messages[action?.type] ?? 'Transaction confirmed on Stellar Testnet.', hash);
  if (action?.type === 'create' || !action) await refreshRegistry(result.value?.id);
  else if (state.selected?.id === action.basketId) {
    $('#' + action.type + '-form').reset();
    showVaultForm(null);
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

async function requestMobileApproval(wallet, unsigned) {
  const client = await mobileClient();
  const dialog = $('#mobile-sign-dialog');
  const attempt = new AbortController();
  const timeout = setTimeout(() => attempt.abort(new Error('This transaction expired. Review the action again.')),
    Math.max(0, Number(unsigned.timeBounds.maxTime) * 1000 - Date.now()));
  mobileApproval = attempt;
  $('#notice').hidden = true;
  setMessage('#mobile-sign-message', 'Sending approval request…');
  dialog.showModal();
  try {
    const signed = await signWithMobileWallet(client, wallet, unsigned.toXDR(), () => {
      setMessage('#mobile-sign-message', 'Approve in Varial, then return to Cairn.');
      showVarialLink('#mobile-sign-link', varialAppLink);
    }, attempt.signal);
    attempt.signal.throwIfAborted();
    if (!dialog.open || state.wallet !== wallet) throw new Error('Approval cancelled. Review the action to try again.');
    return signed;
  } finally {
    clearTimeout(timeout);
    mobileApproval = null;
    showVarialLink('#mobile-sign-link');
    dialog.close();
  }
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
      $('#notice').hidden = true;
      $('#unsigned-xdr').value = unsigned.toXDR();
      $('#unsigned-details').open = false;
      $('#signed-form').reset();
      setMessage('#sign-message');
      $('#sign-dialog').showModal();
      return;
    }

    let signedXdr;
    if (wallet.kind === 'mobile') {
      signedXdr = await requestMobileApproval(wallet, unsigned);
    } else {
      await requireVarialTestnet();
      notice('Approve the transaction in your wallet…');
      const result = await signTransaction(unsigned.toXDR(), { networkPassphrase: PASSPHRASE, address: wallet.address });
      if (result.error || !result.signedTxXdr) throw new Error(result.error?.message || 'Wallet signing was cancelled.');
      signedXdr = result.signedTxXdr;
    }
    if (state.wallet !== wallet) throw new Error('The connected wallet changed. Review the transaction again.');
    await sendSigned(signedTransaction(unsigned, signedXdr, wallet.address), action);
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
    if ($('#sign-dialog').open) setMessage('#sign-message', error.message);
    else notice(error.message, state.tracking?.hash, true);
  } finally {
    setBusy(false);
  }
}

async function copyUnsigned() {
  const field = $('#unsigned-xdr');
  try {
    await navigator.clipboard.writeText(field.value);
    setMessage('#sign-message', 'Transaction copied.');
  } catch {
    $('#unsigned-details').open = true;
    field.select();
    setMessage('#sign-message', 'Copy the selected transaction.');
  }
}

async function copyWalletAddress() {
  if (!state.wallet) return;
  try {
    await navigator.clipboard.writeText(state.wallet.address);
    setMessage('#copy-address-message', 'Address copied.');
  } catch {
    setMessage('#copy-address-message', 'Select the address above to copy it.');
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

$('#open-wallet').addEventListener('click', () => openWallet());
$('#wallet-connect').addEventListener('click', () => openWallet());
$('#close-wallet').addEventListener('click', () => $('#wallet-dialog').close());
$('#wallet-dialog').addEventListener('close', cancelMobilePairing);
$('#disconnect').addEventListener('click', disconnectWallet);
$('#copy-address').addEventListener('click', copyWalletAddress);
$('#connect-mobile').hidden = !mobileWalletEnabled;
$('#connect-mobile').addEventListener('click', connectVarialMobile);
$('#connect-varial').addEventListener('click', connectVarial);
$('#external-wallet-form').addEventListener('submit', connectExternal);
$('#new-basket').addEventListener('click', () => showScreen('create-panel'));
for (const id of ['close-create', 'close-basket', 'baskets-tab']) {
  $('#' + id).addEventListener('click', () => showScreen('baskets-view'));
}
$('#wallet-tab').addEventListener('click', () => showScreen('wallet-view'));
$('#refresh').addEventListener('click', () => Promise.all([refreshRegistry(), loadAssets()]));
$('#refresh-balances').addEventListener('click', refreshBalances);
$('#prev-page').addEventListener('click', () => { state.offset -= PAGE_SIZE; refreshRegistry(null); });
$('#next-page').addEventListener('click', () => { state.offset += PAGE_SIZE; refreshRegistry(null); });
$('#create-form').addEventListener('input', () => {
  setMessage('#create-message');
  updateAllocation();
});
for (const button of document.querySelectorAll('[data-weight]')) {
  button.addEventListener('click', () => setSplit(button.dataset.weight));
}
$('#create-form').addEventListener('submit', reviewCreate);
for (const type of ['deposit', 'redeem']) {
  $('#open-' + type).addEventListener('click', () => showVaultForm($('#' + type + '-form').hidden ? type : null));
  $('#' + type + '-form').addEventListener('input', () => setMessage('#' + type + '-message'));
  $('#' + type + '-form').addEventListener('submit', event => reviewVault(event, type));
}
$('#use-opening-deposit').addEventListener('click', () => {
  if (state.basket?.supply !== 0n) return;
  const amounts = minimumOpeningDeposit(state.basket.config);
  const { a, b } = $('#deposit-form').elements;
  a.value = amounts.a;
  b.value = amounts.b;
  setMessage('#deposit-message');
});
$('#cancel-review').addEventListener('click', () => $('#review-dialog').close());
$('#review-dialog').addEventListener('close', () => { state.review = null; });
$('#confirm').addEventListener('click', confirm);
$('#cancel-mobile-sign').addEventListener('click', () => $('#mobile-sign-dialog').close());
$('#mobile-sign-dialog').addEventListener('close', () =>
  mobileApproval?.abort(new Error('Approval cancelled. Review the action to try again.'))
);
$('#close-sign').addEventListener('click', () => $('#sign-dialog').close());
$('#sign-dialog').addEventListener('close', () => { state.signing = null; $('#signed-form').reset(); });
$('#copy-xdr').addEventListener('click', copyUnsigned);
$('#signed-form').addEventListener('submit', receiveSignature);
$('#check-tx').addEventListener('click', resumeConfirmation);

updateWallet();
void restoreVarialMobile();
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
