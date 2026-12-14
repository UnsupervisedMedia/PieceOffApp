// The room's About panel: what the picture is and who made it. CC-BY and
// similar licences require the credit to be shown, so every curated item's
// attribution, licence and source link are here (and in credits.json, which
// the build emits for the site's own credits page).
import type { BuiltinAssets } from '../media/builtin';
import { formatDuration } from '../media/catalog';
import { button, h } from './dom';

/** Licence page for the common Creative Commons identifiers, else null. */
export function licenseUrl(license: string): string | null {
  const m = /^CC-(BY(?:-SA|-NC|-ND|-NC-SA|-NC-ND)?)-(\d\.\d)$/i.exec(license.trim());
  if (m) { return `https://creativecommons.org/licenses/${m[1]!.toLowerCase().replace(/^by/, 'by')}/${m[2]}/`; }
  if (/^CC0(-1\.0)?$/i.test(license.trim())) { return 'https://creativecommons.org/publicdomain/zero/1.0/'; }
  return null;
}

function link(href: string, text: string): HTMLAnchorElement {
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
}

export function creditsPanel(media: BuiltinAssets, close: () => void): HTMLElement {
  const kind = media.kind === 'film' ? 'Film' : 'Loop';
  const length = formatDuration(media.durationMs ?? 0);
  const rows: HTMLElement[] = [];
  const row = (label: string, ...value: (Node | string)[]) =>
    rows.push(h('div', { class: 'po-credits-row' }, h('dt', {}, label), h('dd', {}, ...value)));
  row('Picture', `${kind}${length ? `, ${length}` : ''}`);
  if (media.credit) {
    if (media.credit.attribution) { row('Credit', media.credit.attribution); }
    if (media.credit.license) {
      const url = licenseUrl(media.credit.license);
      row('Licence', url ? link(url, media.credit.license) : media.credit.license);
    }
    if (media.credit.sourceUrl) { row('Source', link(media.credit.sourceUrl, media.credit.sourceUrl.replace(/^https?:\/\//, ''))); }
  } else {
    row('Credit', 'Made for PieceOff.');
  }
  const panel = h(
    'div',
    { class: 'po-board-credits', role: 'dialog', 'aria-label': 'About this picture', tabindex: -1 },
    h('h2', {}, media.title),
    h('dl', {}, ...rows),
    button('Close', close, { class: 'btn' }),
  );
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  });
  return panel;
}
