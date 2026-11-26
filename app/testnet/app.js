import { getNetwork, isConnected, requestAccess, signTransaction } from '@stellar/varial-sdk';
import {
  PASSPHRASE, approvedAssets, balancedDeposit, basketDetails, basketPage, basketShares, basketSummary, displayUnits, displayUsd,
  formatUnits, listBaskets, minimumOpeningDeposit, positionValue, prepareAction, quoteAction, read, receiptUrl, requireFundedWallet,
  signedTransaction, submitTransaction, toBaseUnits, transactionHash, validateCreation, waitForTransaction, walletBalances,
} from './chain.js';
import { testnetDeployment } from './deployment.js';
import {
  connectMobileWallet, createMobileClient, currentMobileWallet, disconnectMobileWallet, mobileWalletEnabled,
  savedMobileTopic, saveMobileTopic, signWithMobileWallet, varialAppLink,
} from './mobile-wallet.js';
import { cairnArt, icons } from './cairn-art.js';
import { createPasskeyWallet, disconnectPasskeyWallet, openPasskeyWallet, preparePasskeyAction } from './passkey-wallet.js';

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
  wallet: null, assets: [], basket: null, selected: null, offset: 0, review: null, signing: null,
  tracking: null, busy: false, detailRequest: 0, registryRequest: 0, balanceRequest: 0, assetRequest: 0,
  screen: 'welcome-view', resumeAfterConnect: null, basketBack: 'baskets-view', walletBack: 'baskets-view',
  portfolioRequest: 0, balances: null, registry: null, depositLead: 'a', noticeTimer: 0,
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

function worthText(value) {
  if (!value) return '';
  const usd = displayUsd(value);
  return (usd.startsWith('<') ? 'Worth less than $0.01' : 'Worth about ' + usd) + ' at Testnet prices';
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
  const form = $('#create-form').elements;
  $('#create-submit').disabled = busy || Boolean(tracking) ||
    !assets.some(asset => asset.id === form.first.value) || !assets.some(asset => asset.id === form.second.value);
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
      row.append(cell('dt', symbol), amount);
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
    throw new Error('Switch Varial / Freighter to Stellar Testnet and try again.');
  }
}

async function connectVarial() {
  cancelMobilePairing();
  const button = $('#connect-varial');
  button.disabled = true;
  pending(button, true);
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
    setMessage('#wallet-message', error.message, true);
  } finally {
    button.disabled = false;
    pending(button, false);
  }
}

async function connectExternal(event) {
  event.preventDefault();
  cancelMobilePairing();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const address = form.elements.address.value.trim();
  button.disabled = true;
  pending(button, true);
  setMessage('#wallet-message', 'Checking the account on Testnet…');
  try {
    await requireFundedWallet(address);
    if ($('#wallet-dialog').open) await chooseWallet({ kind: 'external', label: 'External signer', address });
  } catch (error) {
    setMessage('#wallet-message', error.message, true);
  } finally {
    button.disabled = false;
    pending(button, false);
  }
}

function renderDetails(detail, animate = false) {
  const weights = [detail.config.asset_a.weight_bps, detail.config.asset_b.weight_bps];
  const connected = Boolean(state.wallet);
  const empty = detail.supply === 0n;
  $('#basket-title').textContent = detail.name;
  $('#basket-by').textContent = detail.creator === state.wallet?.address ? 'Made by you' : 'By ' + shortAddress(detail.creator);
  $('#basket-art').innerHTML = cairnArt(weights, { animate });
  $('#basket-id').textContent = '#' + detail.id;
  $('#basket-vault').textContent = shortAddress(detail.vault);
  $('#basket-vault').title = detail.vault;
  $('#vault-link').href = testnetDeployment.explorerBase + 'contract/' + detail.vault;
  $('#share-symbol').textContent = detail.symbol;
  $('#supply').textContent = displayUnits(detail.supply);
  $('#supply').title = formatUnits(detail.supply);
  $('#shares').textContent = displayUnits(detail.shares);
  $('#shares').title = formatUnits(detail.shares);
  $('.pos-val').hidden = !connected;
  $('#position-connect').hidden = connected;
  setMessage('#position-value', connected ? worthText(positionValue(detail.shares, detail.nav)) : '');
  $('#share-value').textContent = empty ? '$1.00' : detail.nav ? displayUsd(detail.nav.share_price) : '—';
  $('#share-note').textContent = empty
    ? 'No shares yet. The first deposit issues shares at $1.00 each.'
    : 'Based on the basket’s fixed Testnet prices.';
  const hasShares = detail.shares > 0n;
  $('#open-redeem').hidden = !hasShares;
  $('#copy-basket').hidden = hasShares;
  $('#open-deposit').textContent = hasShares ? 'Invest more' : 'Invest';
  $('#vault-action-basket').textContent = detail.name + ' · ' + detail.symbol;
  $('#basket-split').style.setProperty('--a', weights[0] / 100 + '%');
  $('#assets').replaceChildren(...detail.assets.map((asset, index) => {
    const leg = index === 0 ? 'a' : 'b';
    const row = document.createElement('li');
    const holding = document.createElement('div');
    holding.append(cell('strong', asset.symbol), cell('small', displayUnits(detail.reserves[leg], asset.decimals) + ' in vault'));
    holding.className = 'row-main';
    const token = cell('span', asset.symbol.slice(0, 2));
    token.className = 'token tone-' + index;
    row.append(token, holding, cell('span', weights[index] / 100 + '%'));
    $('#deposit-' + leg + '-label').textContent = asset.symbol + ' amount';
    return row;
  }));
  const opening = $('#opening-deposit');
  $('#xlm-deposit-note').hidden = !detail.assets.some(asset => asset.id === testnetDeployment.assets.XLM.contract);
  opening.hidden = !empty;
  if (!opening.hidden) {
    const amounts = minimumOpeningDeposit(detail.config);
    $('#opening-amounts').textContent = 'This is the first deposit, so it sets the ratio. The minimum is ' + amounts.a + ' ' +
      detail.assets[0].symbol + ' and ' + amounts.b + ' ' + detail.assets[1].symbol + '.';
  }
  renderDepositBalances();
  renderRedeemEstimate();
  $('#detail-status').hidden = true;
  $('#basket-content').hidden = false;
  $('#basket-dock').hidden = state.screen !== 'basket-panel';
}

function renderDepositBalances() {
  state.basket?.assets.forEach((asset, index) => {
    const holding = walletHolding(asset.id);
    const target = $('#deposit-' + (index ? 'b' : 'a') + '-balance');
    target.hidden = !holding || (holding.balance == null && !holding.missingTrustline);
    target.classList.toggle('is-error', Boolean(holding?.missingTrustline));
    target.textContent = holding?.missingTrustline ? 'Trustline needed' : 'You have ' + displayUnits(holding?.balance, asset.decimals);
  });
}

function renderRedeemEstimate() {
  const basket = state.basket;
  $('#redeem-holding').textContent = basket?.shares > 0n ? 'You hold ' + displayUnits(basket.shares) : '';
  let estimate = 'Receive both assets from the basket.';
  try {
    const shares = toBaseUnits($('#redeem-form').elements.shares.value.trim());
    if (basket?.supply > 0n && shares <= basket.supply) {
      const [a, b] = basket.assets;
      estimate = 'You receive about ' + displayUnits(BigInt(basket.reserves.a) * shares / basket.supply, a.decimals) + ' ' + a.symbol +
        ' and ' + displayUnits(BigInt(basket.reserves.b) * shares / basket.supply, b.decimals) + ' ' + b.symbol + '.';
    }
  } catch {
    // The estimate waits for a valid share amount.
  }
  $('#redeem-estimate').textContent = estimate;
}

function matchDeposit(lead) {
  const basket = state.basket;
  const fields = $('#deposit-form').elements;
  const other = lead === 'a' ? 'b' : 'a';
  const value = fields[lead].value.trim();
  state.depositLead = lead;
  setMessage('#deposit-message');
  if (!basket || !value) {
    fields[other].value = '';
    return;
  }
  try {
    toBaseUnits(value, basket.assets[lead === 'a' ? 0 : 1].decimals);
  } catch {
    fields[other].value = '';
    return;
  }
  try {
    fields[other].value = balancedDeposit(basket, lead, value)[other];
  } catch (error) {
    fields[other].value = '';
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
    const amount = amounts[index ? 'b' : 'a'];
    if (holding.balance != null && holding.balance < toBaseUnits(amount, asset.decimals)) {
      throw new Error('This deposit needs ' + amount + ' ' + asset.symbol + '. Your wallet holds ' +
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
      setMessage('#detail-status', 'Could not load the basket. ' + error.message, true);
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
  $('#vault-action-heading').textContent = action === 'deposit' ? 'Invest' : 'Cash out';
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
    state.depositLead = 'a';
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
    if (position.value) end.append(cell('small', displayUsd(position.value)));
  } else if (mine) {
    end.append(cell('span', 'Yours'));
    end.firstChild.className = 'pill';
  }
  row.append(art, main, end);
  basketSummary(basket).then(({ name, weights, symbols }) => {
    label.textContent = name;
    art.innerHTML = cairnArt(weights);
    mix.textContent = symbols.map((symbol, leg) => symbol + ' ' + weights[leg] / 100 + '%').join(' · ');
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
    info.textContent = 'Could not load baskets. Try refreshing.';
  } finally {
    if (request === state.registryRequest) list.removeAttribute('aria-busy');
  }
}

async function refreshPortfolio() {
  const request = ++state.portfolioRequest;
  const wallet = state.wallet;
  const list = $('#portfolio-list');
  renderActivity();
  setMessage('#portfolio-value');
  if (!wallet) {
    list.replaceChildren();
    return setMessage('#portfolio-status', 'Connect your wallet to see your positions.');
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
    const navs = await Promise.all(owned.map(({ basket, shares }) => shares > 0n ? read(basket.vault, 'nav').catch(() => null) : null));
    if (request !== state.portfolioRequest || wallet !== state.wallet) return;
    const values = owned.map(({ shares }, index) => positionValue(shares, navs[index]));
    list.replaceChildren(...owned.map(({ basket, shares }, index) => basketRow(basket, index, { shares, value: values[index] })));
    const total = values.reduce((sum, value) => sum + (value ?? 0n), 0n);
    setMessage('#portfolio-value', total ? 'Basket positions ' + worthText(total).replace('Worth', 'worth') + '.' : '');
    setMessage('#portfolio-status', owned.length ? '' : 'Your baskets will show up here. Invest in one from Explore, or build your own.');
  } catch {
    if (request === state.portfolioRequest && wallet === state.wallet) {
      list.replaceChildren();
      setMessage('#portfolio-status', 'Could not load positions. Try refreshing.', true);
    }
  } finally {
    if (request === state.portfolioRequest) list.removeAttribute('aria-busy');
  }
}

function readActivity(owner) {
  if (!owner) return [];
  try {
    const entries = JSON.parse(localStorage.getItem('cairn-activity-' + owner));
    return Array.isArray(entries) ? entries.filter(item => /^[a-f0-9]{64}$/.test(item?.hash) &&
      typeof item.label === 'string' && Number.isFinite(item.timestamp)) : [];
  } catch { return []; }
}

function renderActivity() {
  const receipt = readActivity(state.wallet?.address);
  $('#activity-section').hidden = !receipt.length;
  $('#activity-list').replaceChildren(...receipt.map((item, index) => {
    const row = cell('a', item.label);
    row.className = 'activity';
    row.style.setProperty('--i', index);
    row.href = receiptUrl(item.hash);
    row.target = '_blank';
    row.rel = 'noopener noreferrer';
    row.append(cell('small', new Date(item.timestamp).toLocaleDateString() + ' · ' + shortAddress(item.hash)));
    return row;
  }));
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
    if (!assets.some(asset => asset.id === first.value)) first.value = '';
    if (!assets.some(asset => asset.id === second.value)) second.value = '';
    status.textContent = assets.length >= 2 ? '' : 'Basket creation requires at least two approved assets.';
  } catch {
    if (request !== state.assetRequest) return;
    status.textContent = 'Could not verify the approved assets. Use Refresh to try again.';
  }
  status.hidden = !status.textContent;
  renderDraft();
  renderControls();
}

function draftAssets() {
  const { first, second } = $('#create-form').elements;
  return [first, second].map(field => state.assets.find(asset => asset.id === field.value)).filter(Boolean);
}

function updateAllocation(animate = false) {
  const { weight, symbol } = $('#create-form').elements;
  const selected = draftAssets();
  const first = Math.round(Number(weight.value) * 100);
  const weights = selected.length === 2 ? [first, 10000 - first] : selected.map(() => 10000);
  $('#build-art').innerHTML = cairnArt(weights, { animate });
  $('#build-total').textContent = selected.length === 2 ? '100% allocated' : 'Choose two assets';
  $('#build-total').classList.toggle('ok', selected.length === 2);
  for (const [index, row] of [...$('#draft-mix').children].entries()) {
    row.querySelector('output').textContent = weights[index] / 100 + '%';
    const slider = row.querySelector('input');
    if (slider) {
      slider.value = String(weights[index]);
      slider.style.setProperty('--fill', Math.min(100, Math.max(0, (weights[index] - 100) / 98)) + '%');
    }
  }
  symbol.placeholder = selected.length === 2 ? selected.map(asset => asset.symbol).join('').slice(0, 12) : '';
  $('#suggested-symbol').textContent = symbol.value.trim().toUpperCase() || symbol.placeholder;
}

function renderDraft() {
  const selected = draftAssets();
  $('#empty-mix').hidden = Boolean(selected.length);
  $('#split-even').hidden = selected.length !== 2;
  $('#asset-picker-label').textContent = selected.length === 2 ? 'Change assets' : selected.length ? 'Add another asset' : 'Add assets';
  $('#draft-mix').replaceChildren(...selected.map((asset, index) => {
    const row = cell('div', '');
    row.className = 'mrow';
    row.style.setProperty('--i', index);
    const top = cell('div', '');
    top.className = 'mrow-top';
    const token = cell('span', asset.symbol.slice(0, 2));
    token.className = 'token tone-' + index;
    const title = cell('strong', asset.symbol);
    title.className = 'row-main';
    const remove = cell('button', '');
    remove.type = 'button';
    remove.className = 'icon-btn';
    remove.innerHTML = icons.close;
    remove.setAttribute('aria-label', 'Remove ' + asset.symbol);
    remove.addEventListener('click', () => toggleAsset(asset));
    top.append(token, title, cell('output', ''), remove);
    row.append(top);
    if (selected.length === 2) {
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '100';
      slider.max = '9900';
      slider.step = '100';
      slider.setAttribute('aria-label', 'Weight of ' + asset.symbol);
      slider.addEventListener('input', () => {
        $('#create-form').elements.weight.value = (index === 0 ? Number(slider.value) : 10000 - Number(slider.value)) / 100;
      });
      row.append(slider);
    }
    return row;
  }));
  updateAllocation(true);
  renderControls();
}

function toggleAsset(asset) {
  const form = $('#create-form').elements;
  const selected = draftAssets().map(item => item.id);
  if (selected.includes(asset.id)) selected.splice(selected.indexOf(asset.id), 1);
  else if (selected.length < 2) selected.push(asset.id);
  else return setMessage('#asset-picker-message', 'Remove an asset before adding another.');
  [form.first.value, form.second.value] = [selected[0] ?? '', selected[1] ?? ''];
  form.weight.value = '50';
  setMessage('#create-message');
  renderDraft();
  renderAssetPicker();
}

function renderAssetPicker(animate = false) {
  const query = $('#asset-search').value.trim().toLowerCase();
  $('#asset-options').classList.toggle('still', !animate);
  const selected = draftAssets().map(item => item.id);
  const assets = state.assets.filter(asset => asset.symbol.toLowerCase().includes(query));
  setMessage('#asset-picker-message', assets.length ? '' : state.assets.length ? 'No approved assets match.' : 'Loading approved assets…');
  $('#asset-options').replaceChildren(...assets.map((asset, index) => {
    const option = cell('button', '');
    option.type = 'button';
    option.className = 'row';
    option.style.setProperty('--i', index);
    const symbol = cell('span', asset.symbol.slice(0, 2));
    symbol.className = 'token';
    const name = cell('strong', asset.symbol);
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
  $('#confirm').textContent = state.wallet.kind === 'passkey' ? 'Approve with passkey' : 'Continue to signing';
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
    showReview(action, 'Create a new basket on Stellar Testnet.', [
      ['Name', action.name], ['Share symbol', action.symbol],
      [first.symbol, action.weightBps / 100 + '%'], [second.symbol, (10_000 - action.weightBps) / 100 + '%'],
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
  const values = new FormData(form);
  const action = type === 'deposit'
    ? { type, basketId: basket.id, a: String(values.get('a')).trim(), b: String(values.get('b')).trim() }
    : { type, basketId: basket.id, shares: String(values.get('shares')).trim() };
  const submit = form.querySelector('[type="submit"]');
  setBusy(true);
  pending(submit, true);
  setMessage('#' + type + '-message');
  try {
    if (type === 'deposit') {
      const lead = state.depositLead;
      Object.assign(action, balancedDeposit(basket, lead, action[lead]));
      form.elements.a.value = action.a;
      form.elements.b.value = action.b;
      requireHoldings(basket, action);
    }
    if (type === 'redeem' && BigInt(basket.shares) < toBaseUnits(action.shares)) {
      throw new Error('Your wallet does not hold enough shares.');
    }
    const quote = await quoteAction(action);
    if (wallet !== state.wallet || basket.id !== state.basket?.id || state.screen !== 'basket-panel' ||
      $('#' + type + '-form').hidden) return;
    const [a, b] = basket.assets;
    const [summary, rows] = type === 'deposit'
      ? ['Invest in ' + basket.name + '.', [
        ['You deposit', action.a + ' ' + a.symbol], ['', action.b + ' ' + b.symbol],
        ['You receive at least', formatUnits(quote.minShares) + ' ' + basket.symbol],
      ]]
      : ['Cash out of ' + basket.name + '.', [
        ['You redeem', action.shares + ' ' + basket.symbol],
        ['You receive at least', formatUnits(quote.minA, a.decimals) + ' ' + a.symbol], ['', formatUnits(quote.minB, b.decimals) + ' ' + b.symbol],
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
      failed: 'Testnet recorded this transaction as failed.',
    };
    notice(failures[result.status], hash, 'error');
    return;
  }
  if (action?.type === 'create') {
    resetCreateForm();
    if (state.screen === 'create-panel') showScreen('baskets-view');
  }
  const messages = { create: 'Basket created.', deposit: 'Deposit confirmed.', redeem: 'Redemption confirmed.' };
  if (transaction.owner && action) {
    try {
      const activity = readActivity(transaction.owner);
      if (!activity.some(item => item.hash === hash)) {
        activity.unshift({ hash, timestamp: Date.now(), label: messages[action.type] });
        localStorage.setItem('cairn-activity-' + transaction.owner, JSON.stringify(activity.slice(0, 20)));
      }
    } catch {
      // The on-chain receipt remains available from the confirmation.
    }
    renderActivity();
  }
  notice(messages[action?.type] ?? 'Transaction confirmed on Stellar Testnet.', hash, 'success');
  if (action?.type === 'create' || !action) await refreshRegistry(result.value?.id);
  else if (state.selected?.id === action.basketId) {
    $('#' + action.type + '-form').reset();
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
    notice(error.message, state.tracking?.hash, 'error');
  } finally {
    setBusy(false);
  }
}

async function receiveSignature(event) {
  event.preventDefault();
  const signing = state.signing;
  if (state.busy || state.tracking || !signing || signing.wallet !== state.wallet) return;
  const xdr = event.currentTarget.elements.xdr.value.trim();
  const submit = event.currentTarget.querySelector('[type="submit"]');
  setBusy(true);
  pending(submit, true);
  try {
    const signed = signedTransaction(signing.unsigned, xdr, signing.wallet.address);
    $('#sign-dialog').close();
    await sendSigned(signed, signing.action);
  } catch (error) {
    if ($('#sign-dialog').open) setMessage('#sign-message', error.message, true);
    else notice(error.message, state.tracking?.hash, 'error');
  } finally {
    setBusy(false);
    pending(submit, false);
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
    notice(error.message, state.tracking?.hash, 'error');
  } finally {
    setBusy(false);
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
$('#external-wallet-form').addEventListener('submit', connectExternal);
$('#new-basket').addEventListener('click', () => showScreen('create-panel'));
for (const [screen, id] of Object.entries(tabs)) {
  $('#' + id).addEventListener('click', () => showScreen(screen));
}
$('#close-basket').addEventListener('click', () => showScreen(state.basketBack));
$('#copy-basket').addEventListener('click', () => {
  const basket = state.basket;
  if (!basket) return;
  const form = $('#create-form').elements;
  form.first.value = basket.config.asset_a.token;
  form.second.value = basket.config.asset_b.token;
  form.weight.value = String(basket.config.asset_a.weight_bps / 100);
  form.name.value = ('Copy of ' + basket.name).slice(0, 64);
  form.symbol.value = '';
  renderDraft();
  showScreen('create-panel');
});
$('#refresh').addEventListener('click', event => spinWhile(event.currentTarget, Promise.all([refreshRegistry(), loadAssets()])));
$('#refresh-balances').addEventListener('click', event => spinWhile(event.currentTarget, refreshBalances()));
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
  $('#create-form').elements.weight.value = '50';
  updateAllocation();
});
$('#create-form').addEventListener('submit', reviewCreate);
for (const type of ['deposit', 'redeem']) {
  $('#open-' + type).addEventListener('click', () => showVaultForm(type));
  $('#' + type + '-form').addEventListener('submit', event => reviewVault(event, type));
}
for (const leg of ['a', 'b']) $('#deposit-form').elements[leg].addEventListener('input', () => matchDeposit(leg));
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
$('#use-opening-deposit').addEventListener('click', () => {
  if (state.basket?.supply !== 0n) return;
  const amounts = minimumOpeningDeposit(state.basket.config);
  const { a, b } = $('#deposit-form').elements;
  a.value = amounts.a;
  b.value = amounts.b;
  state.depositLead = 'a';
  setMessage('#deposit-message');
});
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
$('#close-sign').addEventListener('click', () => $('#sign-dialog').close());
$('#sign-dialog').addEventListener('close', () => { state.signing = null; $('#signed-form').reset(); });
$('#copy-xdr').addEventListener('click', copyUnsigned);
$('#signed-form').addEventListener('submit', receiveSignature);
$('#signed-form').addEventListener('input', () => setMessage('#sign-message'));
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
  head.append(cell('strong', symbol));
  if (funding) {
    const link = cell('a', funding.label + ' ↗');
    link.href = funding.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', 'Get ' + symbol + ' from the ' + funding.label);
    head.append(link);
  } else {
    head.append(cell('small', 'Developer test asset'));
  }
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
