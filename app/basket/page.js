import { FACTORY, basketDetails, contractUrl, displayUnits, formatUnits, getBasket, perShare } from '../testnet/chain.js';
import { backingState, weightText } from '../testnet/basket-view.js';
import { cairnArt } from '../testnet/cairn-art.js';

const $ = selector => document.querySelector(selector);

function cell(tag, value, className) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
}

function link(text, href) {
  const anchor = cell('a', text);
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

function basketId() {
  const match = /^\/basket\/(\d{1,9})\/?$/.exec(location.pathname);
  const value = match?.[1] ?? new URLSearchParams(location.search).get('id');
  return /^\d{1,9}$/.test(value ?? '') ? Number(value) : null;
}

function short(value) {
  return value.slice(0, 6) + '…' + value.slice(-5);
}

function status(message, problem = false) {
  const target = $('#page-status');
  target.textContent = message;
  target.hidden = !message;
  target.classList.toggle('is-error', problem);
  $('#retry-load').hidden = !problem || !message;
}

function render(detail) {
  const weights = detail.config.weights_bps;
  const view = backingState(detail.backing, detail.assets);
  document.title = detail.name + ' · Cairn basket | Stellar Testnet';
  $('#art').innerHTML = cairnArt(weights, { animate: true });
  $('#basket-number').textContent = 'Public basket #' + detail.id + ' · ' + detail.symbol;
  $('#title').textContent = detail.name;
  $('#subtitle').textContent = detail.assets.map((asset, index) => 'Testnet ' + asset.symbol + ' ' + weightText(weights[index])).join(' · ');
  const badge = $('#backing-badge');
  badge.textContent = view.badge;
  badge.dataset.state = view.state;
  $('#backing-text').textContent = view.text;
  document.body.dataset.state = view.state;

  $('#assets').replaceChildren(...detail.assets.map((asset, index) => {
    const row = document.createElement('tr');
    const backing = detail.backing?.assets[index];
    const name = cell('th', '');
    name.scope = 'row';
    name.append(cell('span', asset.symbol.slice(0, 2), 'token tone-' + index), link('Testnet ' + asset.symbol, contractUrl(asset.id)));
    const each = perShare(detail.backing, index);
    const values = [
      weightText(weights[index]),
      detail.supply === 0n || each == null ? '—' : displayUnits(each, asset.decimals) + ' ' + asset.symbol,
      backing ? displayUnits(backing.reserve, asset.decimals) : '—',
      backing ? displayUnits(backing.balance, asset.decimals) : '—',
      backing ? (backing.reconciled ? 'Yes' : 'No') : 'Unavailable',
    ];
    row.append(name, ...values.map((value, column) => {
      const data = cell('td', value);
      data.dataset.label = ['Target weight', 'Behind one share', 'Recorded reserve', 'Vault balance', 'Reconciles'][column];
      if (column === 2 || column === 3) data.title = backing ? formatUnits(column === 2 ? backing.reserve : backing.balance, asset.decimals) : '';
      if (column === 4 && backing && !backing.reconciled) data.className = 'is-error';
      return data;
    }));
    return row;
  }));
  $('#read-at').textContent = detail.backing ? 'Read from the vault’s backing() function on Stellar Testnet at ' +
    new Date().toLocaleString() + '.' : '';

  const facts = [
    ['Outstanding shares', displayUnits(detail.supply) + ' ' + detail.symbol],
    ['Vault contract', detail.vault],
    ['Share token (SEP-41)', detail.share_token],
    ['Created by', detail.creator],
    ['Factory', FACTORY],
  ];
  $('#facts').replaceChildren(...facts.map(([term, value]) => {
    const row = document.createElement('div');
    const data = document.createElement('dd');
    if (/^[CG][A-Z2-7]{55}$/.test(value)) {
      data.append(cell('span', short(value), 'address'), link('Stellar Expert ↗', value.startsWith('C')
        ? contractUrl(value) : contractUrl(value).replace('/contract/', '/account/')));
      data.firstChild.title = value;
    } else {
      data.textContent = value;
    }
    row.append(cell('dt', term), data);
    return row;
  }));
  $('#open-app').href = '/testnet/?basket=' + detail.id;
  $('#content').hidden = false;
}

async function load() {
  const id = basketId();
  if (id == null) {
    $('#title').textContent = 'Basket not found';
    return status('This link does not name a Cairn basket.', true);
  }
  $('#title').textContent = 'Basket #' + id;
  status('Reading the basket from Stellar Testnet…');
  const retry = $('#retry');
  retry.disabled = true;
  let basket;
  try {
    basket = await getBasket(id);
  } catch (error) {
    $('#content').hidden = true;
    document.body.dataset.state = 'unavailable';
    const missing = /not found/i.test(error.message);
    if (missing) $('#title').textContent = 'Basket not found';
    status(missing ? 'There is no basket #' + id + ' in the Cairn registry on Stellar Testnet.'
      : 'Could not read this basket from Stellar Testnet right now. Try again in a moment.', true);
    return;
  } finally {
    retry.disabled = false;
  }
  try {
    render(await basketDetails(basket, null));
    status('');
  } catch {
    $('#content').hidden = true;
    document.body.dataset.state = 'unavailable';
    status('Could not read this basket’s vault from Stellar Testnet right now. Try again in a moment.', true);
  }
}

$('#retry').addEventListener('click', load);
$('#retry-load').addEventListener('click', load);
load();
