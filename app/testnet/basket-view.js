// Shared by the app and the public basket page.

export const SHARE_TAGS = Object.freeze({ utm_source: 'basket-share', utm_medium: 'social', utm_campaign: 'build-your-cairn' });

export function weightText(bps) {
  return (Number(bps) / 100).toFixed(2).replace(/\.?0+$/, '') + '%';
}

// A stable public link for a Testnet basket. Shared links carry tags so sign-ups they bring can be counted.
export function publicBasketUrl(id, origin, tagged = false) {
  const url = new URL('/basket/' + id, origin);
  if (tagged) for (const [key, value] of Object.entries(SHARE_TAGS)) url.searchParams.set(key, value);
  return url.href;
}

// Turns the vault's backing() result into one of four distinct page states.
export function backingState(backing, assets) {
  if (!backing) {
    return {
      state: 'unavailable', badge: 'Read unavailable',
      text: 'Stellar Testnet did not return this vault’s backing just now. This is a failed read, not a change to the basket. Try again in a moment.',
    };
  }
  const short = backing.assets.flatMap((asset, index) => asset.reconciled ? [] : [assets[index]?.symbol ?? 'an asset']);
  if (short.length) {
    return {
      state: 'mismatch', badge: 'Does not reconcile',
      text: 'The vault holds less ' + short.join(' and ') + ' than it has recorded as reserves. The contract reports this itself. ' +
        'Check the asset issuer’s controls and the vault on Stellar Expert before depositing.',
    };
  }
  if (BigInt(backing.total_shares) === 0n) {
    return {
      state: 'empty', badge: 'Empty vault',
      text: 'No shares are outstanding and the vault records no reserves. The first deposit will set this basket’s starting reserves.',
    };
  }
  return {
    state: 'backed', badge: 'Fully backed',
    text: 'For every asset, the vault’s actual balance covers the reserve it has recorded, so each share is backed by the amounts below.',
  };
}

const defs = '<defs><radialGradient id="stone-shadow"><stop stop-color="#3A3427"/><stop offset="1" stop-color="#07080A" stop-opacity="0"/></radialGradient>' +
  '<linearGradient id="stone-gloss" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".22"/><stop offset="1" stop-color="#000" stop-opacity=".16"/></linearGradient></defs>';

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char]);
}

// Saves the basket's stone stack as a square PNG for posting alongside the public link.
export async function saveCairnImage(art, title, subtitle) {
  const stack = art.replace('<svg ', '<svg x="270" y="170" width="540" height="540" ');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080">' + defs +
    '<rect width="1080" height="1080" fill="#08090B"/>' + stack +
    '<text x="540" y="810" fill="#F3F1EA" font-family="Georgia,serif" font-size="64" text-anchor="middle">' + escapeXml(title) + '</text>' +
    '<text x="540" y="880" fill="#C9C7C0" font-family="system-ui,sans-serif" font-size="34" text-anchor="middle">' + escapeXml(subtitle) + '</text>' +
    '<text x="540" y="1010" fill="#E2C47D" font-family="system-ui,sans-serif" font-size="28" text-anchor="middle">Cairn · Stellar Testnet · test assets only</text></svg>';
  const source = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('The image could not be drawn.'));
      image.src = source;
    });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1080;
    canvas.getContext('2d').drawImage(image, 0, 0);
    const link = document.createElement('a');
    link.download = title.replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').toLowerCase() + '-cairn.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  } finally {
    URL.revokeObjectURL(source);
  }
}
