import { getNetwork, isConnected, requestAccess, signTransaction } from '@stellar/varial-sdk';
import {
  MAX_ASSETS, MIN_ASSETS, PASSPHRASE, SHARE_UNIT, approvedAssets, basketDetails, basketPage, basketShares, basketSummary,
  contractUrl, displayUnits, formatUnits, getBasket, listBaskets, openingShares, perShare, prepareAction, proportionalDeposit,
  quoteAction, receiptUrl, requireFundedWallet, signedTransaction, submitTransaction, toBaseUnits, transactionHash,
  validateCreation, waitForTransaction, walletBalances,
} from './chain.js';
import { testnetDeployment } from './deployment.js';
import {
  connectMobileWallet, createMobileClient, currentMobileWallet, disconnectMobileWallet, mobileWalletEnabled,
  savedMobileTopic, saveMobileTopic, signWithMobileWallet, varialAppLink,
} from './mobile-wallet.js';
import { cairnArt, icons } from './cairn-art.js';
import { createPasskeyWallet, disconnectPasskeyWallet, openPasskeyWallet, preparePasskeyAction } from './passkey-wallet.js';
import { backingState, publicBasketUrl, saveCairnImage, weightText } from './basket-view.js';

const $ = selector => document.querySelector(selector);
const PAGE_SIZE = 10;
const RECEIPT_KEY = 'cairn-testnet-pending';
const tabs = { 'baskets-view': 'baskets-tab', 'create-panel': 'build-tab', 'portfolio-view': 'portfolio-tab' };
const screens = ['welcome-view', 'ready-view', ...Object.keys(tabs), 'wallet-view', 'basket-panel'];
const catalogSymbols = new Map(Object.entries(testnetDeployment.assets).map(([symbol, { contract }]) => [contract, symbol]));
let mobileClientRequest;
let mobilePairing;
let mobileApproval;
const state = {
  wallet: null, assets: [], basket: null, selected: null, offset: 0, review: null,
  tracking: null, busy: false, detailRequest: 0, registryRequest: 0, balanceRequest: 0, assetRequest: 0,
  screen: 'welcome-view', resumeAfterConnect: null, basketBack: 'baskets-view', walletBack: 'baskets-view',
  portfolioRequest: 0, balances: null, registry: null, depositLead: 0, noticeTimer: 0,
  draft: { assets: [], weights: [] },
};

function showScreen(screen) {
  if (state.screen === screen) return;
  state.screen = screen;
  if ($('#notice').dataset.kind === 'error' && !state.tracking) hideNotice();
  for (const id of screens) $('#' + id).hidden = id !== screen;
  for (const [view, id] of Object.entries(tabs)) {
    if (view === screen) $('#' + id).setAttribute('aria-current', 'page');
    else $('#' + id).removeAttribute('aria-current');
  }
  $('#main-nav').hidden = !tabs[screen];
  $('#basket-dock').hidden = screen !== 'basket-panel' || !state.basket;
  $('#view').scrollTop = 0;
  $('#' + screen + ' h1').focus({ preventScroll: true });
  if (screen === 'portfolio-view') void refreshPortfolio();
}

function showWallet(funding = false) {
  if (state.screen !== 'wallet-view') {
    state.walletBack = tabs[state.screen] || state.screen === 'basket-panel' ? state.screen : 'baskets-view';
  }
  showScreen('wallet-view');
  if (funding) {
    $('#wallet-asset-help').open = true;
    if (state.wallet) $('#wallet-asset-help').scrollIntoView({ block: 'nearest' });
    else openWallet();
  }
}

function setMessage(selector, message = '', problem = false) {
  const target = $(selector);
  target.textContent = message;
  target.hidden = !message;
  target.classList.toggle('is-error', problem);
}

function hideNotice() {
  clearTimeout(state.noticeTimer);
  $('#notice').hidden = true;
}

function notice(message, hash = '', kind = 'status') {
  const box = $('#notice');
  clearTimeout(state.noticeTimer);
  $('#notice-text').textContent = message;
  box.dataset.kind = kind;
  box.hidden = false;
  box.classList.remove('pop');
  void box.offsetWidth;
  box.classList.add('pop');
  const link = $('#receipt-link');
  link.hidden = !hash;
  if (hash) link.href = receiptUrl(hash);
  if (kind === 'success') state.noticeTimer = setTimeout(hideNotice, 9000);
  if (kind === 'error') box.focus({ preventScroll: true });
}

function pending(button, active) {
  button.classList.toggle('loading', active);
  if (active) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

async function spinWhile(button, task) {
  button.classList.add('busy');
  try {
    return await task;
  } finally {
    button.classList.remove('busy');
  }
}

async function copyText(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Select to copy';
  }
  setTimeout(() => { button.textContent = label; }, 1600);
}

function skeletonRows(count) {
  return Array.from({ length: count }, () => {
    const row = cell('div', '');
    row.className = 'row skeleton-row';
    row.setAttribute('aria-hidden', 'true');
    row.innerHTML = '<span class="row-ic"></span><span class="row-main"><i></i><i></i></span>';
    return row;
  });
}

function shortAddress(value) {
  return value.slice(0, 6) + '…' + value.slice(-5);
}

function cell(tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}

function external(text, href, label) {
  const link = cell('a', text);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  if (label) link.setAttribute('aria-label', label);
  return link;
}

function draftTotal() {
  return state.draft.weights.reduce((sum, weight) => sum + weight, 0);
}

function renderControls() {
  const { busy, tracking, assets, draft } = state;
  for (const button of document.querySelectorAll('.requires-wallet')) button.disabled = busy || Boolean(tracking);
  $('#new-basket').disabled = busy || Boolean(tracking) || assets.length < MIN_ASSETS;
  $('#open-wallet').disabled = busy;
  $('#confirm').disabled = busy || Boolean(tracking);
  $('#create-submit').disabled = busy || Boolean(tracking) || draft.assets.length < MIN_ASSETS ||
    !draft.assets.every(id => assets.some(asset => asset.id === id)) || draftTotal() !== 10_000;
  $('#check-tx').hidden = !tracking;
  $('#check-tx').disabled = busy;
}

function setBusy(busy) {
  state.busy = busy;
  renderControls();
}

function updateWallet() {
  const wallet = state.wallet;
  $('#open-wallet-label').textContent = wallet ? shortAddress(wallet.address) : 'Connect';
  $('#open-wallet').classList.toggle('connected', Boolean(wallet));
  $('#open-wallet').setAttribute('aria-label', wallet ? 'Open connected wallet' : 'Connect wallet');
  $('#connected-wallet').hidden = !wallet;
  $('#wallet-connect-card').hidden = Boolean(wallet);
  $('#holdings').hidden = !wallet;
  $('#connected-name').textContent = wallet?.label ?? '';
  $('#connected-address').textContent = wallet?.address ?? '';
  $('#funding-help').textContent = wallet?.kind === 'passkey'
    ? 'Use the contract address above when funding your smart wallet. Stellar Lab supports funding contract addresses.'
    : 'For an issued token, add a trustline using its asset code and issuer.';
  setMessage('#copy-address-message');
  if (state.registry) renderRegistry();
}

function walletHolding(assetId) {
  const { balances, wallet } = state;
  if (!balances || balances.owner !== wallet?.address) return null;
  return balances.items.get(catalogSymbols.get(assetId)) ?? null;
}

async function refreshBalances() {
  const request = ++state.balanceRequest;
  const wallet = state.wallet;
  const status = $('#wallet-balance-status');
  const target = $('#wallet-balances');
  const refresh = $('#refresh-balances');
  refresh.disabled = true;
  target.hidden = true;
  $('#portfolio-cash').textContent = '—';
  status.hidden = false;
  if (!wallet) return;
  status.textContent = 'Loading balances…';
  try {
    const balances = await walletBalances(wallet.address);
    if (request !== state.balanceRequest) return;
    state.balances = { owner: wallet.address, items: new Map(balances.map(item => [item.symbol, item])) };
    target.replaceChildren(...balances.map(({ symbol, balance, missingTrustline }) => {
      const row = document.createElement('div');
      const amount = cell('dd', missingTrustline ? 'Trustline needed' : balance === null ? 'Asset issuer' : displayUnits(balance));
      if (balance != null) amount.title = formatUnits(balance) + ' ' + symbol;
      if (missingTrustline) amount.className = 'needs';
      row.append(cell('dt', 'Testnet ' + symbol), amount);
      return row;
    }));
    status.hidden = true;
    target.hidden = false;
    const usdc = balances.find(asset => asset.symbol === 'USDC');
    if (usdc?.balance != null) $('#portfolio-cash').textContent = displayUnits(usdc.balance) + ' USDC';
    renderDepositBalances();
  } catch {
    if (request === state.balanceRequest) status.textContent = 'Could not read balances from Stellar Testnet. Try refreshing.';
  } finally {
    if (request === state.balanceRequest) refresh.disabled = false;
  }
}

async function chooseWallet(wallet, destination) {
  const resume = wallet && state.resumeAfterConnect;
  state.resumeAfterConnect = null;
  state.wallet = wallet;
  updateWallet();
  $('#wallet-dialog').close();
  if (destination) {
    showScreen(destination);
  } else if (!resume) {
    showWallet();
    if (wallet) $('#holdings-heading').focus({ preventScroll: true });
  }
  if (!wallet) $('#wallet-connect').focus();
  const balances = refreshBalances();
  await loadDetails();
  if (resume && state.wallet === wallet) resume();
  await balances;
}

function openWallet(resumeAfterConnect = null) {
  if (state.wallet) return showWallet();
  state.resumeAfterConnect = resumeAfterConnect;
  setMessage('#wallet-message');
  $('#wallet-dialog').showModal();
  if (mobileWalletEnabled && matchMedia('(pointer: coarse)').matches) void mobileClient().catch(() => {});
}

async function connectPasskey(create, fromDialog = false) {
  if (state.busy || state.wallet) return;
  const status = fromDialog ? '#wallet-message' : '#welcome-message';
  const button = $('#' + (fromDialog ? (create ? 'wallet-passkey' : 'wallet-passkey-open') : (create ? 'create-passkey' : 'unlock-passkey')));
  pending(button, true);
  for (const id of ['create-passkey', 'unlock-passkey', 'wallet-passkey', 'wallet-passkey-open']) $('#' + id).disabled = true;
  cancelMobilePairing();
  setBusy(true);
  setMessage(status, create ? 'Waiting for your device…' : 'Unlock with your Cairn passkey…');
  try {
    const wallet = create ? await createPasskeyWallet(message => setMessage(status, message)) : await openPasskeyWallet();
    const fromWelcome = state.screen === 'welcome-view';
    if (fromWelcome) $('#ready-address').textContent = wallet.address;
    setBusy(false);
    await chooseWallet(wallet, fromWelcome ? (create ? 'ready-view' : 'baskets-view') : undefined);
  } catch (error) {
    const message = error.name === 'NotAllowedError' ? 'Passkey approval was cancelled. Try again when you’re ready.' : error.message;
    setMessage(status, message, true);
    if (fromDialog && !$('#wallet-dialog').open) notice(message, '', 'error');
  } finally {
    setBusy(false);
    pending(button, false);
    for (const id of ['create-passkey', 'unlock-passkey', 'wallet-passkey', 'wallet-passkey-open']) $('#' + id).disabled = false;
  }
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
      setMessage('#wallet-message', 'In Varial on Stellar Testnet, tap Connect, then return to Cairn.');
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
      setMessage('#wallet-message', detail, true);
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
    if (state.screen === 'welcome-view') showScreen('baskets-view');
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
  } else if (wallet?.kind === 'passkey') {
    await disconnectPasskeyWallet().catch(() => {});
  }
}

async function requireVarialTestnet() {
  const network = await getNetwork();
  if (network.error || network.networkPassphrase !== PASSPHRASE) {
    throw new Error('Switch Varial to Stellar Testnet and try again.');
  }
}

async function connectVarial() {
  cancelMobilePairing();
  const button = $('#connect-varial');
  button.disabled = true;
  pending(button, true);
  setMessage('#wallet-message', 'Looking for Varial…');
  try {
    const available = await isConnected();
    if (!available.isConnected) {
      throw new Error(mobileWalletEnabled ? 'Varial extension unavailable here. Use Varial mobile on your phone.'
        : 'Varial extension unavailable here. Install Varial, or use a Cairn passkey.');
    }
    const access = await requestAccess();
    if (access.error || !access.address) throw new Error(access.error?.message || 'Wallet access was declined.');
    await requireVarialTestnet();
    await requireFundedWallet(access.address);
    if ($('#wallet-dialog').open) await chooseWallet({ kind: 'varial', label: 'Varial', address: access.address });
  } catch (error) {
    setMessage('#wallet-message', error.message, true);
  } finally {
    button.disabled = false;
    pending(button, false);
  }
}

function assetToken(asset, index) {
  const token = cell('span', asset.symbol.slice(0, 2));
  token.className = 'token tone-' + index;
  return token;
}

function renderSplit(target, weights) {
  target.replaceChildren(...weights.map((weight, index) => {
    const part = cell('i', '');
    part.className = 'tone-' + index;
    part.style.flexGrow = String(weight);
    return part;
  }));
}

function renderBacking(detail) {
  const view = backingState(detail.backing, detail.assets);
  const badge = $('#backing-badge');
  badge.textContent = view.badge;
  badge.dataset.state = view.state;
  $('#backing-text').textContent = view.text;
  $('#backing-rows').replaceChildren(...(detail.backing?.assets ?? []).map((asset, index) => {
    const row = document.createElement('div');
    const meta = detail.assets[index];
    const value = cell('dd', displayUnits(asset.balance, meta.decimals) + ' held · ' +
      displayUnits(asset.reserve, meta.decimals) + ' recorded');
    if (!asset.reconciled) value.className = 'is-error';
    row.append(cell('dt', 'Testnet ' + meta.symbol), value);
    return row;
  }));
  $('#public-link').href = publicBasketUrl(detail.id, location.origin);
}

function renderDetails(detail, animate = false) {
  const weights = detail.config.weights_bps;
  const connected = Boolean(state.wallet);
  const empty = detail.supply === 0n;
  $('#basket-title').textContent = detail.name;
  $('#basket-by').textContent = detail.creator === state.wallet?.address ? 'Made by you' : 'By ' + shortAddress(detail.creator);
  $('#basket-art').innerHTML = cairnArt(weights, { animate });
  $('#basket-id').textContent = '#' + detail.id;
  for (const [id, address] of [['vault', detail.vault], ['share-token', detail.share_token]]) {
    $('#basket-' + id).textContent = shortAddress(address);
    $('#basket-' + id).title = address;
    $('#' + id + '-link').href = contractUrl(address);
  }
  $('#share-symbol').textContent = detail.symbol;
  $('#supply').textContent = displayUnits(detail.supply);
  $('#supply').title = formatUnits(detail.supply);
  $('#shares').textContent = displayUnits(detail.shares);
  $('#shares').title = formatUnits(detail.shares);
  $('.pos-val').hidden = !connected;
  $('#position-connect').hidden = connected;
  const hasShares = detail.shares > 0n;
  setMessage('#position-backing', connected && hasShares && !empty
    ? 'Redeemable for about ' + detail.assets.map((asset, index) => displayUnits(BigInt(detail.reserves[index]) * detail.shares /
      detail.supply, asset.decimals) + ' ' + asset.symbol).join(', ') + '.'
    : '');
  $('#open-redeem').hidden = !hasShares;
  $('#open-deposit').textContent = hasShares ? 'Deposit more' : 'Deposit';
  $('#vault-action-basket').textContent = detail.name + ' · ' + detail.symbol;
  renderSplit($('#basket-split'), weights);
  $('#assets').replaceChildren(...detail.assets.map((asset, index) => {
    const row = document.createElement('li');
    const holding = document.createElement('div');
    const each = perShare(detail.backing, index);
    holding.append(cell('strong', 'Testnet ' + asset.symbol), cell('small', displayUnits(detail.reserves[index], asset.decimals) +
      ' in vault' + (empty || each == null ? '' : ' · ' + displayUnits(each, asset.decimals) + ' per share')));
    holding.className = 'row-main';
    row.append(assetToken(asset, index), holding, cell('span', weightText(weights[index])));
    return row;
  }));
  renderBacking(detail);
  renderDepositFields(detail);
  renderRedeemEstimate();
  $('#detail-status').hidden = true;
  $('#basket-content').hidden = false;
  $('#basket-dock').hidden = state.screen !== 'basket-panel';
}

function depositInputs() {
  return [...$('#deposit-fields').querySelectorAll('input')];
}

function renderDepositFields(detail) {
  const container = $('#deposit-fields');
  if (container.dataset.basket !== String(detail.id)) {
    container.dataset.basket = String(detail.id);
    container.replaceChildren(...detail.assets.map((asset, index) => {
      const label = document.createElement('label');
      const top = cell('span', '');
      top.className = 'lbl-row';
      const balance = cell('span', '');
      balance.className = 'bal';
      balance.hidden = true;
      top.append(cell('span', 'Testnet ' + asset.symbol + ' amount'), balance);
      const input = document.createElement('input');
      input.inputMode = 'decimal';
      input.autocomplete = 'off';
      input.required = true;
      input.dataset.index = String(index);
      input.addEventListener('input', () => matchDeposit(index));
      label.append(top, input);
      return label;
    }));
  }
  const empty = detail.supply === 0n;
  $('#opening-deposit').hidden = !empty;
  $('#deposit-hint').hidden = empty;
  if (empty) {
    $('#opening-amounts').textContent = 'This is the first deposit, so your amounts set the basket’s starting reserves. You receive one share for each whole ' +
      detail.assets[0].symbol + '. The creator’s target weights are ' + detail.assets.map((asset, index) =>
      asset.symbol + ' ' + weightText(detail.config.weights_bps[index])).join(', ') + '. Cairn uses no prices, so choose amounts that match the weights you want.';
  }
  $('#xlm-deposit-note').hidden = !detail.assets.some(asset => asset.id === testnetDeployment.assets.XLM.contract);
  renderDepositBalances();
}

function renderDepositBalances() {
  const labels = $('#deposit-fields').querySelectorAll('.bal');
  state.basket?.assets.forEach((asset, index) => {
    const target = labels[index];
    if (!target) return;
    const holding = walletHolding(asset.id);
    target.hidden = !holding || (holding.balance == null && !holding.missingTrustline);
    target.classList.toggle('is-error', Boolean(holding?.missingTrustline));
    target.textContent = holding?.missingTrustline ? 'Trustline needed' : 'You have ' + displayUnits(holding?.balance, asset.decimals);
  });
}

function renderRedeemEstimate() {
  const basket = state.basket;
  $('#redeem-holding').textContent = basket?.shares > 0n ? 'You hold ' + displayUnits(basket.shares) : '';
  let estimate = 'Receive every asset in the basket, in proportion to your shares.';
  try {
    const shares = toBaseUnits($('#redeem-form').elements.shares.value.trim());
    if (basket?.supply > 0n && shares <= basket.supply) {
      estimate = 'You receive about ' + basket.assets.map((asset, index) =>
        displayUnits(BigInt(basket.reserves[index]) * shares / basket.supply, asset.decimals) + ' ' + asset.symbol).join(', ') + '.';
    }
  } catch {
    // The estimate waits for a valid share amount.
  }
  $('#redeem-estimate').textContent = estimate;
}

function depositPreview(basket, amounts) {
  try {
    const shares = basket.supply === 0n ? openingShares(basket.config, amounts) : proportionalDeposit(basket, state.depositLead,
      amounts[state.depositLead]).shares;
    return shares > 0n ? 'You receive about ' + displayUnits(shares) + ' ' + basket.symbol + '.' : '';
  } catch {
    return '';
  }
}

function matchDeposit(lead) {
  const basket = state.basket;
  const fields = depositInputs();
  const value = fields[lead].value.trim();
  state.depositLead = lead;
  setMessage('#deposit-message');
  setMessage('#deposit-preview');
  if (!basket) return;
  if (basket.supply === 0n) {
    const amounts = fields.map(field => field.value.trim());
    if (amounts.every(Boolean)) setMessage('#deposit-preview', depositPreview(basket, amounts));
    return;
  }
  const others = fields.filter((_, index) => index !== lead);
  if (!value) {
    for (const field of others) field.value = '';
    return;
  }
  try {
    toBaseUnits(value, basket.assets[lead].decimals);
  } catch {
    for (const field of others) field.value = '';
    return;
  }
  try {
    const { amounts } = proportionalDeposit(basket, lead, value);
    fields.forEach((field, index) => { if (index !== lead) field.value = amounts[index]; });
    setMessage('#deposit-preview', depositPreview(basket, amounts));
  } catch (error) {
    for (const field of others) field.value = '';
    setMessage('#deposit-message', error.message);
  }
}

function requireHoldings(basket, amounts) {
  basket.assets.forEach((asset, index) => {
    const holding = walletHolding(asset.id);
    if (!holding) return;
    if (holding.missingTrustline) {
      throw new Error('Add a ' + asset.symbol + ' trustline to this wallet first. Open Wallet, then Get Testnet tokens.');
    }
    if (holding.balance != null && holding.balance < toBaseUnits(amounts[index], asset.decimals)) {
      throw new Error('This deposit needs ' + amounts[index] + ' ' + asset.symbol + '. Your wallet holds ' +
        displayUnits(holding.balance, asset.decimals) + ' ' + asset.symbol + '.');
    }
  });
}

async function loadDetails() {
  const request = ++state.detailRequest;
  const record = state.selected;
  const same = Boolean(record) && state.basket?.id === record.id;
  state.basket = null;
  $('#basket-dock').hidden = true;
  if (!same) $('#basket-content').hidden = true;
  if (!record) return;
  setMessage('#detail-status');
  $('#detail-skeleton').hidden = same;
  try {
    const detail = await basketDetails(record, state.wallet?.address);
    if (request !== state.detailRequest) return;
    state.basket = detail;
    renderDetails(detail, !same);
  } catch (error) {
    if (request === state.detailRequest) {
      $('#basket-content').hidden = true;
      setMessage('#detail-status', 'Could not load the basket from Stellar Testnet. ' + error.message, true);
    }
  } finally {
    if (request === state.detailRequest) $('#detail-skeleton').hidden = true;
  }
}

function showVaultForm(action) {
  const dialog = $('#vault-action-dialog');
  for (const type of ['deposit', 'redeem']) {
    const active = type === action;
    $('#' + type + '-form').hidden = !active;
    $('#open-' + type).setAttribute('aria-expanded', String(active));
  }
  if (!action) return dialog.close();
  $('#vault-action-heading').textContent = action === 'deposit' ? 'Deposit' : 'Redeem';
  renderDepositBalances();
  renderRedeemEstimate();
  if (!dialog.open) dialog.showModal();
}

function openBasket(record) {
  if (tabs[state.screen]) state.basketBack = state.screen;
  if (state.selected?.id !== record.id) {
    $('#basket-title').textContent = 'Basket #' + record.id;
    $('#basket-by').textContent = '';
    $('#basket-art').innerHTML = cairnArt([]);
    basketSummary(record).then(({ name }) => {
      if (state.selected?.id === record.id && !state.basket) $('#basket-title').textContent = name;
    }).catch(() => {});
    for (const type of ['deposit', 'redeem']) {
      $('#' + type + '-form').reset();
      setMessage('#' + type + '-message');
    }
    setMessage('#deposit-preview');
    state.depositLead = 0;
    showVaultForm(null);
  }
  state.selected = record;
  showScreen('basket-panel');
  return loadDetails();
}

function basketRow(basket, index = 0, position = null) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'row';
  row.style.setProperty('--i', index);
  const art = cell('span', '');
  art.className = 'row-ic';
  art.innerHTML = cairnArt([]);
  const label = cell('strong', 'Basket #' + basket.id);
  const mine = basket.creator === state.wallet?.address;
  const mix = cell('small', mine ? 'Made by you' : 'By ' + shortAddress(basket.creator));
  const main = cell('span', '');
  main.className = 'row-main';
  main.append(label, mix);
  const end = cell('span', '');
  end.className = 'row-end';
  if (position) {
    end.append(cell('strong', displayUnits(position.shares) + ' shares'));
  } else if (mine) {
    end.append(cell('span', 'Yours'));
    end.firstChild.className = 'pill';
  }
  row.append(art, main, end);
  basketSummary(basket).then(({ name, weights, symbols }) => {
    label.textContent = name;
    art.innerHTML = cairnArt(weights);
    mix.textContent = symbols.map((symbol, leg) => symbol + ' ' + weightText(weights[leg])).join(' · ');
  }).catch(() => {});
  row.addEventListener('click', () => openBasket(basket));
  return row;
}

function renderRegistry() {
  const { count, baskets } = state.registry;
  const info = $('#registry-status');
  $('#basket-list').replaceChildren(...baskets.map((basket, index) => basketRow(basket, index)));
  info.hidden = Boolean(baskets.length);
  info.textContent = count ? 'No baskets on this page.' : 'No baskets yet. Create the first one.';
  $('#pagination').hidden = count <= PAGE_SIZE;
  $('#prev-page').disabled = state.registry.offset === 0;
  $('#next-page').disabled = state.registry.offset + PAGE_SIZE >= count;
  $('#page-label').textContent = (state.registry.offset + 1) + '–' + Math.min(state.registry.offset + PAGE_SIZE, count) + ' of ' + count;
}

async function refreshRegistry(preferredId) {
  const request = ++state.registryRequest;
  const info = $('#registry-status');
  const list = $('#basket-list');
  if (preferredId != null) state.offset = basketPage(preferredId, PAGE_SIZE);
  info.hidden = true;
  list.setAttribute('aria-busy', 'true');
  if (state.registry?.offset !== state.offset) list.replaceChildren(...skeletonRows(3));
  try {
    const page = await listBaskets(state.offset, PAGE_SIZE);
    if (request !== state.registryRequest) return;
    state.registry = { ...page, offset: state.offset };
    renderRegistry();
    const created = page.baskets.find(basket => basket.id === preferredId);
    if (created && state.screen !== 'wallet-view') await openBasket(created);
  } catch {
    if (request !== state.registryRequest) return;
    for (const row of list.querySelectorAll('.skeleton-row')) row.remove();
    info.hidden = false;
    info.textContent = 'Could not load baskets from Stellar Testnet. Try refreshing.';
  } finally {
    if (request === state.registryRequest) list.removeAttribute('aria-busy');
  }
}

async function refreshPortfolio() {
  const request = ++state.portfolioRequest;
  const wallet = state.wallet;
  const list = $('#portfolio-list');
  if (!wallet) {
    list.replaceChildren();
    return setMessage('#portfolio-status', 'Connect your wallet to see your baskets.');
  }
  setMessage('#portfolio-status');
  if (!list.children.length) list.replaceChildren(...skeletonRows(2));
  list.setAttribute('aria-busy', 'true');
  try {
    const owned = [];
    for (let offset = 0, count = 1; offset < count; offset += PAGE_SIZE) {
      const page = await listBaskets(offset, PAGE_SIZE);
      count = page.count;
      const balances = await Promise.all(page.baskets.map(basket => basketShares(basket, wallet.address)));
      if (request !== state.portfolioRequest || wallet !== state.wallet) return;
      page.baskets.forEach((basket, index) => {
        if (basket.creator === wallet.address || balances[index] > 0n) owned.push({ basket, shares: balances[index] });
      });
    }
    list.replaceChildren(...owned.map(({ basket, shares }, index) => basketRow(basket, index, { shares })));
    setMessage('#portfolio-status', owned.length ? '' : 'Your baskets will show up here. Deposit in one from Explore, or build your own.');
  } catch {
    if (request === state.portfolioRequest && wallet === state.wallet) {
      list.replaceChildren();
      setMessage('#portfolio-status', 'Could not load your baskets from Stellar Testnet. Try refreshing.', true);
    }
  } finally {
    if (request === state.portfolioRequest) list.removeAttribute('aria-busy');
  }
}

async function loadAssets() {
  const request = ++state.assetRequest;
  const status = $('#asset-status');
  state.assets = [];
  renderControls();
  try {
    const assets = await approvedAssets();
    if (request !== state.assetRequest) return;
    state.assets = assets;
    const kept = state.draft.assets.filter(id => assets.some(asset => asset.id === id));
    if (kept.length !== state.draft.assets.length) setDraft(kept);
    status.textContent = assets.length >= MIN_ASSETS ? '' : 'Basket creation requires at least two approved assets.';
  } catch {
    if (request !== state.assetRequest) return;
    status.textContent = 'Could not verify the approved assets on Stellar Testnet. Use Refresh to try again.';
  }
  status.hidden = !status.textContent;
  renderDraft();
  renderControls();
}

function evenWeights(count) {
  if (!count) return [];
  const base = Math.floor(10_000 / count);
  return Array.from({ length: count }, (_, index) => base + (index < 10_000 - base * count ? 1 : 0));
}

function setDraft(assets) {
  state.draft = { assets, weights: evenWeights(assets.length) };
}

// Moving one weight shares the difference across the other assets, so the total stays at 100%.
function rebalance(weights, index, value) {
  const others = weights.map((weight, position) => ({ weight, position })).filter(item => item.position !== index);
  const floor = 100 * others.length;
  const target = Math.min(Math.max(value, 100), 10_000 - floor);
  const spare = 10_000 - target - floor;
  const current = others.reduce((sum, item) => sum + item.weight - 100, 0);
  const next = [...weights];
  next[index] = target;
  let given = 0;
  others.forEach((item, order) => {
    const share = order === others.length - 1 ? spare - given
      : Math.round(current > 0 ? (item.weight - 100) * spare / current : spare / others.length);
    next[item.position] = 100 + share;
    given += share;
  });
  return next;
}

function draftAssets() {
  return state.draft.assets.map(id => state.assets.find(asset => asset.id === id)).filter(Boolean);
}

function updateAllocation(animate = false) {
  const { symbol } = $('#create-form').elements;
  const selected = draftAssets();
  const { weights } = state.draft;
  const ready = selected.length >= MIN_ASSETS;
  $('#build-art').innerHTML = cairnArt(selected.length ? weights : [], { animate });
  $('#build-total').textContent = ready ? weightText(draftTotal()) + ' allocated' : 'Choose ' + MIN_ASSETS + ' to ' + MAX_ASSETS + ' assets';
  $('#build-total').classList.toggle('ok', ready && draftTotal() === 10_000);
  for (const [index, row] of [...$('#draft-mix').children].entries()) {
    row.querySelector('output').textContent = weightText(weights[index]);
    const slider = row.querySelector('input');
    if (slider) {
      slider.value = String(weights[index]);
      slider.style.setProperty('--fill', Math.min(100, Math.max(0, (weights[index] - 100) / 98)) + '%');
    }
  }
  symbol.placeholder = ready ? selected.map(asset => asset.symbol).join('').slice(0, 12) : '';
  $('#suggested-symbol').textContent = symbol.value.trim().toUpperCase() || symbol.placeholder;
  renderControls();
}

function renderDraft() {
  const selected = draftAssets();
  $('#empty-mix').hidden = Boolean(selected.length);
  $('#split-even').hidden = selected.length < MIN_ASSETS;
  $('#asset-picker-label').textContent = selected.length >= MAX_ASSETS ? 'Change assets' : selected.length ? 'Add another asset' : 'Add assets';
  $('#draft-mix').replaceChildren(...selected.map((asset, index) => {
    const row = cell('div', '');
    row.className = 'mrow';
    row.style.setProperty('--i', index);
    const top = cell('div', '');
    top.className = 'mrow-top';
    const title = cell('strong', 'Testnet ' + asset.symbol);
    title.className = 'row-main';
    const remove = cell('button', '');
    remove.type = 'button';
    remove.className = 'icon-btn';
    remove.innerHTML = icons.close;
    remove.setAttribute('aria-label', 'Remove ' + asset.symbol);
    remove.addEventListener('click', () => toggleAsset(asset));
    top.append(assetToken(asset, index), title, cell('output', ''), remove);
    row.append(top);
    if (selected.length >= MIN_ASSETS) {
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '100';
      slider.max = String(10_000 - 100 * (selected.length - 1));
      slider.step = '100';
      slider.setAttribute('aria-label', 'Weight of ' + asset.symbol);
      slider.addEventListener('input', () => {
        state.draft.weights = rebalance(state.draft.weights, index, Number(slider.value));
        setMessage('#create-message');
        updateAllocation();
      });
      row.append(slider);
    }
    return row;
  }));
  updateAllocation(true);
}

function toggleAsset(asset) {
  const selected = [...state.draft.assets];
  if (selected.includes(asset.id)) selected.splice(selected.indexOf(asset.id), 1);
  else if (selected.length < MAX_ASSETS) selected.push(asset.id);
  else return setMessage('#asset-picker-message', 'A basket holds up to ' + MAX_ASSETS + ' assets. Remove one before adding another.');
  setDraft(selected);
  setMessage('#create-message');
  renderDraft();
  renderAssetPicker();
}

function renderAssetPicker(animate = false) {
  const query = $('#asset-search').value.trim().toLowerCase();
  $('#asset-options').classList.toggle('still', !animate);
  const selected = state.draft.assets;
  const assets = state.assets.filter(asset => asset.symbol.toLowerCase().includes(query));
  setMessage('#asset-picker-message', assets.length ? '' : state.assets.length ? 'No approved assets match.' : 'Loading approved assets…');
  $('#asset-options').replaceChildren(...assets.map((asset, index) => {
    const option = cell('button', '');
    option.type = 'button';
    option.className = 'row';
    option.style.setProperty('--i', index);
    const symbol = cell('span', asset.symbol.slice(0, 2));
    symbol.className = 'token';
    const name = cell('strong', 'Testnet ' + asset.symbol);
    name.className = 'row-main';
    const active = selected.includes(asset.id);
    const pick = cell('span', '');
    pick.className = 'pick';
    pick.innerHTML = active ? icons.check : icons.plus;
    option.setAttribute('aria-pressed', String(active));
    option.append(symbol, name, pick);
    option.addEventListener('click', () => toggleAsset(asset));
    return option;
  }));
}

function resetCreateForm() {
  $('#create-form').reset();
  $('#create-form details').open = false;
  setDraft([]);
  setMessage('#create-message');
  renderDraft();
}

function showReview(action, summary, rows) {
  state.review = { wallet: state.wallet, action };
  $('#review-summary').textContent = summary;
  $('#review-rows').replaceChildren(...rows.map(([term, value]) => {
    const row = document.createElement('div');
    row.append(cell('dt', term), cell('dd', value));
    return row;
  }));
  $('#review-wallet').textContent = shortAddress(state.wallet.address) + ' · Stellar Testnet';
  $('#confirm').textContent = state.wallet.kind === 'passkey' ? 'Approve with passkey' : 'Approve in Varial';
  $('#review-dialog').showModal();
}

function reviewCreate(event) {
  event.preventDefault();
  if (state.busy || state.tracking || state.assets.length < MIN_ASSETS) return;
  const form = event.currentTarget;
  if (!state.wallet) return openWallet(() => {
    if (state.screen === 'create-panel') form.requestSubmit();
  });
  const values = new FormData(form);
  const selected = draftAssets();
  const action = {
    type: 'create', name: String(values.get('name')).trim(),
    symbol: String(values.get('symbol')).trim().toUpperCase() || form.elements.symbol.placeholder,
    assets: selected.map(asset => asset.id), weights: [...state.draft.weights],
  };
  setMessage('#create-message');
  try {
    if (selected.length !== state.draft.assets.length) throw new Error('Choose approved Testnet assets.');
    validateCreation(action);
    showReview(action, 'Create a new basket on Stellar Testnet.', [
      ['Name', action.name], ['Share symbol', action.symbol],
      ...selected.map((asset, index) => ['Testnet ' + asset.symbol, weightText(action.weights[index]) + ' target']),
    ]);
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
  const action = type === 'deposit'
    ? { type, basketId: basket.id, amounts: depositInputs().map(field => field.value.trim()) }
    : { type, basketId: basket.id, shares: String(new FormData(form).get('shares')).trim() };
  const submit = form.querySelector('[type="submit"]');
  setBusy(true);
  pending(submit, true);
  setMessage('#' + type + '-message');
  try {
    if (type === 'deposit') {
      if (basket.supply > 0n) {
        action.amounts = proportionalDeposit(basket, state.depositLead, action.amounts[state.depositLead]).amounts;
        depositInputs().forEach((field, index) => { field.value = action.amounts[index]; });
      } else {
        action.amounts.forEach((amount, index) => toBaseUnits(amount, basket.assets[index].decimals));
      }
      requireHoldings(basket, action.amounts);
    }
    if (type === 'redeem' && BigInt(basket.shares) < toBaseUnits(action.shares)) {
      throw new Error('Your wallet does not hold enough shares.');
    }
    const quote = await quoteAction(action);
    if (wallet !== state.wallet || basket.id !== state.basket?.id || state.screen !== 'basket-panel' ||
      $('#' + type + '-form').hidden) return;
    const legs = (values, label) => basket.assets.map((asset, index) => [index ? '' : label, values[index] + ' ' + asset.symbol]);
    const [summary, rows] = type === 'deposit'
      ? ['Deposit into ' + basket.name + '.', [
        ...legs(action.amounts, 'You deposit'),
        ['You receive at least', formatUnits(quote.minShares) + ' ' + basket.symbol],
      ]]
      : ['Redeem shares of ' + basket.name + '.', [
        ['You redeem', action.shares + ' ' + basket.symbol],
        ...legs(quote.minAmounts.map((amount, index) => formatUnits(amount, basket.assets[index].decimals)), 'You receive at least'),
      ]];
    $('#vault-action-dialog').close();
    showReview({ ...action, ...quote }, summary, rows);
  } catch (error) {
    if (wallet === state.wallet && basket.id === state.basket?.id) setMessage('#' + type + '-message', error.message);
  } finally {
    setBusy(false);
    pending(submit, false);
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
      failed: 'Testnet recorded this transaction as failed. Open the receipt to see why.',
    };
    notice(failures[result.status], hash, 'error');
    return;
  }
  if (action?.type === 'create') {
    resetCreateForm();
    if (state.screen === 'create-panel') showScreen('baskets-view');
  }
  const messages = { create: 'Basket created.', deposit: 'Deposit confirmed.', redeem: 'Redemption confirmed.' };
  notice(messages[action?.type] ?? 'Transaction confirmed on Stellar Testnet.', hash, 'success');
  if (action?.type === 'create' || !action) await refreshRegistry(result.value?.id);
  else if (state.selected?.id === action.basketId) {
    $('#' + action.type + '-form').reset();
    for (const field of depositInputs()) field.value = '';
    setMessage('#deposit-preview');
    showVaultForm(null);
    await loadDetails();
  }
  await refreshBalances();
  if (state.screen === 'portfolio-view') void refreshPortfolio();
}

async function sendSigned(signed, action) {
  const expiresAt = Number(signed.timeBounds.maxTime);
  if (expiresAt <= Date.now() / 1000) throw new Error('This transaction expired. Review the action again.');
  const hash = transactionHash(signed);
  track({ hash, expiresAt, action, owner: state.wallet?.address });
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
    if (wallet.kind === 'passkey') {
      notice('Approve the transaction with your Cairn passkey…');
      const signed = await preparePasskeyAction(action, wallet);
      if (state.wallet !== wallet) throw new Error('The connected wallet changed. Review the transaction again.');
      await sendSigned(signed, action);
      return;
    }
    const unsigned = await prepareAction(action, wallet.address);
    let signedXdr;
    if (wallet.kind === 'mobile') {
      signedXdr = await requestMobileApproval(wallet, unsigned);
    } else {
      await requireVarialTestnet();
      notice('Approve the transaction in Varial…');
      const result = await signTransaction(unsigned.toXDR(), { networkPassphrase: PASSPHRASE, address: wallet.address });
      if (result.error || !result.signedTxXdr) throw new Error(result.error?.message || 'Wallet signing was cancelled.');
      signedXdr = result.signedTxXdr;
    }
    if (state.wallet !== wallet) throw new Error('The connected wallet changed. Review the transaction again.');
    await sendSigned(signedTransaction(unsigned, signedXdr, wallet.address), action);
  } catch (error) {
    notice(error.message, state.tracking?.hash, 'error');
  } finally {
    setBusy(false);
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
    notice(error.message, state.tracking?.hash, 'error');
  } finally {
    setBusy(false);
  }
}

function openShare() {
  const basket = state.basket;
  if (!basket) return;
  const consent = $('#share-consent');
  consent.checked = false;
  $('#share-url').textContent = publicBasketUrl(basket.id, location.origin, true);
  $('#share-name').textContent = basket.name;
  renderShareControls();
  setMessage('#share-message');
  $('#share-dialog').showModal();
}

function renderShareControls() {
  const allowed = $('#share-consent').checked;
  for (const id of ['share-native', 'share-copy', 'share-image']) $('#' + id).disabled = !allowed;
  $('#share-native').hidden = !navigator.share;
  $('#share-url').hidden = !allowed;
}

async function shareBasket(kind) {
  const basket = state.basket;
  if (!basket || !$('#share-consent').checked) return;
  const url = publicBasketUrl(basket.id, location.origin, true);
  const text = 'What’s in my cairn, and why? ' + basket.name + ' on Stellar Testnet: ' +
    basket.assets.map((asset, index) => asset.symbol + ' ' + weightText(basket.config.weights_bps[index])).join(', ') +
    '. Test assets only.';
  try {
    if (kind === 'native') {
      await navigator.share({ title: basket.name + ' · Cairn', text, url });
    } else if (kind === 'copy') {
      await copyText(text + ' ' + url, $('#share-copy'));
    } else {
      await saveCairnImage(cairnArt(basket.config.weights_bps), basket.name, basket.assets.map((asset, index) =>
        asset.symbol + ' ' + weightText(basket.config.weights_bps[index])).join(' · '));
      setMessage('#share-message', 'Image saved. Post it with your link.');
    }
  } catch (error) {
    if (error?.name !== 'AbortError') setMessage('#share-message', 'Sharing is unavailable here. Copy the link instead.', true);
  }
}

$('#open-wallet').addEventListener('click', () => openWallet());
$('#welcome-wallet').addEventListener('click', () => openWallet());
$('#create-passkey').addEventListener('click', () => connectPasskey(true));
$('#unlock-passkey').addEventListener('click', () => connectPasskey(false));
$('#wallet-passkey').addEventListener('click', () => connectPasskey(true, true));
$('#wallet-passkey-open').addEventListener('click', () => connectPasskey(false, true));
for (const id of ['ready-fund', 'explore-fund', 'portfolio-fund']) {
  $('#' + id).addEventListener('click', () => showWallet(true));
}
for (const id of ['ready-explore', 'welcome-explore']) {
  $('#' + id).addEventListener('click', () => showScreen('baskets-view'));
}
$('#profile-open').addEventListener('click', () => showWallet());
$('#portfolio-refresh').addEventListener('click', event =>
  spinWhile(event.currentTarget, Promise.all([refreshPortfolio(), refreshBalances()])));
// Stay on the basket after connecting so the position appears in place.
$('#position-connect').addEventListener('click', () => openWallet(() => {}));
$('#notice-close').addEventListener('click', hideNotice);
$('#close-profile').addEventListener('click', () => showScreen(state.walletBack));
$('#wallet-connect').addEventListener('click', () => openWallet());
$('#close-wallet').addEventListener('click', () => $('#wallet-dialog').close());
$('#wallet-dialog').addEventListener('close', cancelMobilePairing);
$('#disconnect').addEventListener('click', disconnectWallet);
$('#copy-address').addEventListener('click', copyWalletAddress);
$('#connect-mobile').hidden = !mobileWalletEnabled;
$('#connect-mobile').addEventListener('click', connectVarialMobile);
$('#connect-varial').addEventListener('click', connectVarial);
$('#new-basket').addEventListener('click', () => showScreen('create-panel'));
for (const [screen, id] of Object.entries(tabs)) {
  $('#' + id).addEventListener('click', () => showScreen(screen));
}
$('#close-basket').addEventListener('click', () => showScreen(state.basketBack));
$('#share-basket').addEventListener('click', openShare);
$('#share-consent').addEventListener('change', renderShareControls);
$('#share-native').addEventListener('click', () => shareBasket('native'));
$('#share-copy').addEventListener('click', () => shareBasket('copy'));
$('#share-image').addEventListener('click', () => shareBasket('image'));
$('#close-share').addEventListener('click', () => $('#share-dialog').close());
$('#refresh').addEventListener('click', event => spinWhile(event.currentTarget, Promise.all([refreshRegistry(), loadAssets()])));
$('#refresh-balances').addEventListener('click', event => spinWhile(event.currentTarget, refreshBalances()));
$('#retry-backing').addEventListener('click', event => spinWhile(event.currentTarget, loadDetails()));
$('#prev-page').addEventListener('click', () => { state.offset -= PAGE_SIZE; refreshRegistry(null); });
$('#next-page').addEventListener('click', () => { state.offset += PAGE_SIZE; refreshRegistry(null); });
$('#create-form').addEventListener('input', () => {
  setMessage('#create-message');
  updateAllocation();
});
$('#open-asset-picker').addEventListener('click', () => {
  $('#asset-search').value = '';
  renderAssetPicker(true);
  $('#asset-picker').showModal();
});
$('#asset-search').addEventListener('input', () => renderAssetPicker());
$('#close-asset-picker').addEventListener('click', () => $('#asset-picker').close());
$('#split-even').addEventListener('click', () => {
  state.draft.weights = evenWeights(state.draft.assets.length);
  updateAllocation();
});
$('#create-form').addEventListener('submit', reviewCreate);
for (const type of ['deposit', 'redeem']) {
  $('#open-' + type).addEventListener('click', () => showVaultForm(type));
  $('#' + type + '-form').addEventListener('submit', event => reviewVault(event, type));
}
$('#redeem-form').addEventListener('input', () => {
  setMessage('#redeem-message');
  renderRedeemEstimate();
});
$('#close-vault-action').addEventListener('click', () => showVaultForm(null));
for (const button of document.querySelectorAll('[data-redeem]')) {
  button.addEventListener('click', () => {
    const shares = state.basket?.shares;
    if (shares > 0n) $('#redeem-form').elements.shares.value = formatUnits(shares * BigInt(button.dataset.redeem) / 100n);
    setMessage('#redeem-message');
    renderRedeemEstimate();
  });
}
$('#cancel-review').addEventListener('click', () => {
  const action = state.review?.action.type;
  $('#review-dialog').close();
  if (action === 'deposit' || action === 'redeem') showVaultForm(action);
});
$('#review-dialog').addEventListener('close', () => { state.review = null; });
$('#confirm').addEventListener('click', confirm);
$('#cancel-mobile-sign').addEventListener('click', () => $('#mobile-sign-dialog').close());
$('#mobile-sign-dialog').addEventListener('close', () =>
  mobileApproval?.abort(new Error('Approval cancelled. Review the action to try again.'))
);
for (const dialog of document.querySelectorAll('dialog')) {
  // Tapping the dimmed backdrop closes a sheet, as long as the press also started there.
  let fromBackdrop = false;
  const outside = event => {
    const box = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < box.left || event.clientX > box.right ||
      event.clientY < box.top || event.clientY > box.bottom);
  };
  dialog.addEventListener('pointerdown', event => { fromBackdrop = outside(event); });
  dialog.addEventListener('click', event => {
    if (fromBackdrop && outside(event)) dialog.close();
    fromBackdrop = false;
  });
}
$('#check-tx').addEventListener('click', resumeConfirmation);

updateWallet();
for (const element of document.querySelectorAll('[data-icon]')) {
  element.insertAdjacentHTML('afterbegin', icons[element.dataset.icon]);
}
$('#welcome-art').innerHTML = cairnArt([50, 30, 16], { monochrome: true, animate: true });
$('#feature-art').innerHTML = cairnArt([34, 24, 18, 14, 10], { animate: true });
renderDraft();
void restoreVarialMobile();
$('#wallet-asset-list').replaceChildren(...Object.entries(testnetDeployment.assets).map(([symbol, { issuer, funding }]) => {
  const asset = document.createElement('li');
  const head = cell('div', '');
  head.className = 'token-head';
  head.append(cell('strong', 'Testnet ' + symbol), external(funding.label + ' ↗', funding.url, 'Get Testnet ' + symbol + ' from the ' + funding.label));
  asset.append(head);
  if (issuer) {
    const row = cell('div', '');
    row.className = 'issuer';
    const copy = cell('button', 'Copy');
    copy.type = 'button';
    copy.className = 'link';
    copy.setAttribute('aria-label', 'Copy the ' + symbol + ' issuer address');
    copy.addEventListener('click', () => copyText(issuer, copy));
    row.append(cell('small', 'Issuer'), cell('code', issuer), copy);
    asset.append(row);
  } else {
    asset.append(cell('small', 'Native Stellar asset. No trustline needed.'));
  }
  return asset;
}));
refreshRegistry();
loadAssets();
// A public basket page links here with ?basket=<id> to open that basket directly.
const linkedBasket = new URLSearchParams(location.search).get('basket');
if (/^\d{1,9}$/.test(linkedBasket ?? '')) {
  getBasket(Number(linkedBasket)).then(basket => {
    if (state.screen === 'welcome-view') state.basketBack = 'baskets-view';
    return openBasket(basket);
  }).catch(() => notice('That basket was not found on Stellar Testnet.', '', 'error'));
}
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
