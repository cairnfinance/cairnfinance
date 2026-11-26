const icon = path => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';

export const icons = {
  back: icon('<path d="M15 5l-7 7 7 7"/>'),
  close: icon('<path d="M6 6l12 12M18 6L6 18"/>'),
  plus: icon('<path d="M12 5v14M5 12h14"/>'),
  check: icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  search: icon('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>'),
  explore: icon('<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>'),
  stack: icon('<ellipse cx="12" cy="17.6" rx="7.5" ry="2.9"/><ellipse cx="12" cy="11.6" rx="5.3" ry="2.4"/><ellipse cx="12" cy="6.3" rx="3.2" ry="1.9"/>'),
  portfolio: icon('<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5H12z"/><path d="M15 3.8a8.6 8.6 0 0 1 5.2 5.2H15z"/>'),
  wallet: icon('<rect x="3.5" y="6" width="17" height="13" rx="3"/><path d="M16 12.5h.01M3.5 9.5h17M7 6l8.5-2.5c.8-.2 1.5.4 1.5 1.2V6"/>'),
  refresh: icon('<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4"/>'),
  copy: icon('<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>'),
  face: icon('<path d="M4 9V7a3 3 0 0 1 3-3h2M15 4h2a3 3 0 0 1 3 3v2M20 15v2a3 3 0 0 1-3 3h-2M9 20H7a3 3 0 0 1-3-3v-2"/><path d="M9 9.5v1.5M15 9.5v1.5M12 9.5v4h-1M9.5 16c1.4 1.1 3.6 1.1 5 0"/>'),
};

const colors = ['#E2C47D', '#5FD49A', '#93A8FF', '#B9A3E3', '#E39A9A'];
const offsets = [0, -3, 2.5, -2, 3];
const rotations = [0, -4, 3, -3, 4];

export function cairnArt(weights, { monochrome = false, animate = false } = {}) {
  const stones = weights.map((weight, index) => ({
    weight, color: monochrome ? ['#E2C47D', '#C1A86C', '#A08C5A'][index] : colors[index],
  })).filter(stone => stone.weight > 0).sort((a, b) => b.weight - a.weight);
  if (!stones.length) {
    return '<svg viewBox="0 0 100 100" aria-hidden="true"><ellipse class="base-ring" cx="50" cy="91" rx="32" ry="5" fill="none" stroke="#404147" stroke-dasharray="3 3"/></svg>';
  }
  let y = 97;
  let lastHeight = 0;
  const shapes = stones.map(({ weight, color }, index) => {
    const rx = (10 + 36 * (weight / stones[0].weight) ** .75) * (1 - .06 * index);
    const ry = rx * .42;
    y -= index ? (lastHeight + ry) * .78 : ry;
    lastHeight = ry;
    const x = 50 + offsets[index] * rx / 30;
    const geometry = 'cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" rx="' + rx.toFixed(1) +
      '" ry="' + ry.toFixed(1) + '" transform="rotate(' + rotations[index] + ' ' + x.toFixed(1) + ' ' + y.toFixed(1) + ')"';
    return '<g class="stone" style="--i:' + index + '"><ellipse ' + geometry + ' fill="' + color + '" stroke="#151418" stroke-width=".6"/><ellipse ' +
      geometry + ' fill="url(#stone-gloss)"/></g>';
  }).join('');
  const scale = Math.min(1, 94 / (97 - y + lastHeight));
  return '<svg viewBox="0 0 100 100" aria-hidden="true"' + (animate ? ' class="drop"' : '') +
    '><ellipse cx="50" cy="97" rx="42" ry="4" fill="url(#stone-shadow)"/>' +
    '<g transform="translate(50 97) scale(' + scale.toFixed(3) + ') translate(-50 -97)">' + shapes + '</g></svg>';
}
