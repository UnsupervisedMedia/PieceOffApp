// Create a room: a picture from the catalog (curated films and HD loops, plus
// the eight bundled loops; filter, poster thumbnails, duration, credit), a
// piece count, a cut style, the v16 difficulty options (turned pieces, no
// hints), listed or invite-only, the host's name, and the Turnstile check.
import { CUT_STYLES, LARGE_BOARD, PIECE_PRESETS, defaultPieceCount } from '../app/create';
import { MAX_NAME_CHARS } from '../app/names';
import { filterCatalog, formatDuration, type CatalogFilter, type Playable } from '../media/catalog';
import type { CutStyle, Difficulty } from '../protocol';
import { button, h, uid } from './dom';

export interface CreateValues {
  sha: string;
  title: string;
  pieces: number;
  cutStyle: CutStyle;
  difficulty: Difficulty;
  listed: boolean;
  name: string;
}

/** The part of the picture catalog the form reads. */
export interface PictureCatalog {
  items(): Playable[];
  onChange(fn: () => void): () => void;
}

export interface CreateFormOptions {
  catalog: PictureCatalog;
  name: string;
  listed: boolean;
  /** Preselect this puzzle (Quick match with no open rooms picks one at random). */
  sha?: string;
  note?: string;
  submit(v: CreateValues): void;
  back(): void;
}

export class CreateForm {
  readonly el: HTMLFormElement;
  /** Where the Turnstile widget renders. */
  readonly turnstileHost: HTMLElement;
  private readonly submitBtn: HTMLButtonElement;
  private readonly error: HTMLElement;
  private readonly checkNote: HTMLElement;
  private token: string | null = null;
  private busy = false;
  private cooldownUntil = 0;
  private cooldownTimer: ReturnType<typeof setTimeout> | null = null;
  private selected = '';
  private filter: CatalogFilter = 'all';
  private query = '';
  private piecesTouched = false;
  private readonly cards: HTMLElement;
  private readonly movingNote: HTMLElement;
  private readonly unsubscribe: () => void;

  constructor(private readonly o: CreateFormOptions) {
    const items = o.catalog.items();
    this.selected = (o.sha && items.some((m) => m.sha256 === o.sha) ? o.sha : (items.find((m) => m.recommended) ?? items[0])?.sha256) ?? '';
    const puzzles = h('fieldset', { class: 'puzzles' }, h('legend', {}, 'Picture'));
    const filters = h('div', { class: 'chips po-kind-filter', role: 'group', 'aria-label': 'Show' });
    for (const [value, label] of [['all', 'All'], ['film', 'Films'], ['loop', 'Loops']] as const) {
      const id = uid('kind');
      const radio = h('input', { type: 'radio', name: 'kind', id, value, checked: value === 'all', class: 'visually-hidden' });
      radio.addEventListener('change', () => {
        this.filter = value;
        this.renderCards();
      });
      filters.append(h('span', { class: 'chip' }, radio, h('label', { for: id }, label)));
    }
    const searchId = uid('search');
    const search = h('input', {
      id: searchId,
      type: 'search',
      class: 'input po-catalog-search',
      placeholder: 'Search pictures',
      'aria-label': 'Search pictures',
      autocomplete: 'off',
      maxlength: 40,
    });
    search.addEventListener('input', () => {
      this.query = search.value;
      this.renderCards();
    });
    this.cards = h('div', { class: 'po-catalog', role: 'radiogroup', 'aria-label': 'Pictures' });
    this.cards.addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.name !== 'puzzle') { return; }
      this.select(t.value);
    });
    this.movingNote = h('p', { class: 'muted po-moving-note', role: 'status', 'aria-live': 'polite' });
    puzzles.append(h('div', { class: 'po-catalog-bar' }, filters, search), this.cards, this.movingNote);

    const pieces = h('fieldset', { class: 'chips' }, h('legend', {}, 'Pieces'));
    for (const p of PIECE_PRESETS) {
      const id = uid('pieces');
      pieces.append(
        h(
          'span',
          { class: 'chip' },
          h('input', { type: 'radio', name: 'pieces', id, value: p.count, checked: p.count === this.pieceDefault(), class: 'visually-hidden' }),
          h('label', { for: id }, `${p.label} · ${p.count}`),
        ),
      );
    }

    const cuts = h('fieldset', { class: 'chips' }, h('legend', {}, 'Cut'));
    for (const c of CUT_STYLES) {
      const id = uid('cut');
      cuts.append(
        h(
          'span',
          { class: 'chip' },
          h('input', { type: 'radio', name: 'cut', id, value: c.value, checked: c.value === 'jigsaw', class: 'visually-hidden' }),
          h('label', { for: id, title: c.hint }, c.label),
        ),
      );
    }

    // The desktop's "Harder" options (ui.rs), same labels and hover text.
    const check = (name: string, label: string, hint: string) => {
      const id = uid(name);
      return h(
        'div',
        { class: 'check' },
        h('input', { type: 'checkbox', id, name }),
        h('label', { for: id, title: hint }, label),
      );
    };
    const harder = h(
      'fieldset',
      { class: 'harder' },
      h('legend', {}, 'Harder'),
      check('rotation', 'Rotate pieces', 'Pieces start turned. Turn them upright (E / Q) before they fit. Players on older versions cannot join.'),
      check(
        'no_hints',
        'No hints',
        'No reference image, board ghost, still-frame assist, edge filter or edges-first tidy. Played on trust: a modified client could still show them.',
      ),
    );
    const largeNote = h('p', { class: 'muted', hidden: true }, 'Large boards need a fast device, and are slower to join.');
    const syncLarge = () => {
      largeNote.hidden = Number(new FormData(this.el).get('pieces')) <= LARGE_BOARD;
    };

    const listedId = uid('listed');
    const listed = h(
      'div',
      { class: 'check' },
      h('input', { type: 'checkbox', id: listedId, name: 'listed', checked: o.listed }),
      h('label', { for: listedId }, 'List in the public lobby (strangers can join; chat starts off)'),
    );

    const nameId = uid('host-name');
    const nameInput = h('input', {
      id: nameId,
      name: 'name',
      type: 'text',
      class: 'input',
      autocomplete: 'nickname',
      autocapitalize: 'words',
      spellcheck: 'false',
      maxlength: MAX_NAME_CHARS,
      required: true,
    });
    nameInput.value = o.name;

    this.turnstileHost = h('div', { class: 'turnstile' });
    this.checkNote = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' }, 'Loading the human check…');
    this.error = h('p', { class: 'field-error', role: 'alert' });
    this.submitBtn = h('button', { type: 'submit', class: 'btn btn--primary', disabled: true }, 'Create room');

    this.el = h(
      'form',
      { class: 'screen screen--create', 'aria-labelledby': 'po-create-title', novalidate: true },
      h('h1', { id: 'po-create-title' }, 'Create a room'),
      o.note ? h('p', {}, o.note) : null,
      puzzles,
      pieces,
      largeNote,
      cuts,
      harder,
      listed,
      h('label', { for: nameId }, 'Your name'),
      nameInput,
      this.turnstileHost,
      this.checkNote,
      this.error,
      h('div', { class: 'actions' }, this.submitBtn, button('Back', o.back)),
    );

    this.el.addEventListener('change', (e) => {
      if ((e.target as HTMLInputElement).name === 'pieces') { this.piecesTouched = true; }
      syncLarge();
    });
    this.renderCards();
    this.unsubscribe = o.catalog.onChange(() => this.renderCards());

    this.el.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!this.ready()) { return; }
      const data = new FormData(this.el);
      const sha = this.selected;
      const name = nameInput.value;
      if (name.trim() === '') {
        this.setError('Type a name first.');
        nameInput.focus();
        return;
      }
      this.o.submit({
        sha,
        title: o.catalog.items().find((m) => m.sha256 === sha)?.title ?? '',
        pieces: Number(data.get('pieces')),
        cutStyle: (String(data.get('cut')) as CutStyle) || 'jigsaw',
        difficulty: { rotation: data.get('rotation') !== null, no_hints: data.get('no_hints') !== null },
        listed: data.get('listed') !== null,
        name,
      });
    });
  }

  get currentToken(): string | null {
    return this.token;
  }

  setToken(t: string | null): void {
    this.token = t;
    this.checkNote.textContent = t ? '' : 'Complete the human check to create a room.';
    this.sync();
  }

  setCheckProblem(message: string): void {
    this.token = null;
    this.checkNote.textContent = message;
    this.sync();
  }

  setBusy(b: boolean): void {
    this.busy = b;
    this.submitBtn.textContent = b ? 'Creating…' : 'Create room';
    this.sync();
  }

  setError(message: string): void {
    this.error.textContent = message;
  }

  /** Keep Create disabled for a while (after a 429), so a refused click cannot be hammered. */
  cooldown(ms: number): void {
    this.cooldownUntil = Date.now() + ms;
    if (this.cooldownTimer) { clearTimeout(this.cooldownTimer); }
    this.cooldownTimer = setTimeout(() => {
      this.cooldownTimer = null;
      this.sync();
    }, ms);
    this.sync();
  }

  destroy(): void {
    if (this.cooldownTimer) { clearTimeout(this.cooldownTimer); }
    this.unsubscribe();
  }

  private current(): Playable | undefined {
    return this.o.catalog.items().find((m) => m.sha256 === this.selected);
  }

  private pieceDefault(): number {
    const p = this.current();
    return p ? defaultPieceCount(p) : 48;
  }

  /** Picking a picture: tell the player it moves (and sounds), and start the piece count at its default until they choose. */
  private select(sha: string): void {
    this.selected = sha;
    const p = this.current();
    if (p && !this.piecesTouched) {
      const radio = this.el.querySelector<HTMLInputElement>(`input[name=pieces][value="${defaultPieceCount(p)}"]`);
      if (radio) { radio.checked = true; }
    }
    this.el.dispatchEvent(new Event('change'));
    this.note();
  }

  private note(): void {
    const p = this.current();
    if (!p) { this.movingNote.textContent = ''; return; }
    this.movingNote.textContent = p.kind === 'film'
      ? 'The picture is a film: it plays while you solve, and has sound (it starts muted).'
      : 'The picture is a moving loop: it plays while you solve.';
  }

  private renderCards(): void {
    const items = this.o.catalog.items();
    if (!items.some((m) => m.sha256 === this.selected)) { this.selected = items[0]?.sha256 ?? ''; }
    const shown = filterCatalog(items, this.filter, this.query);
    this.cards.replaceChildren();
    if (shown.length === 0) { this.cards.append(h('p', { class: 'muted' }, 'No pictures match.')); }
    for (const m of shown) {
      const id = uid('puzzle');
      const length = formatDuration(m.durationMs);
      const meta = `${m.kind === 'film' ? 'Film' : 'Loop'}${length ? ` · ${length}` : ''}${m.kind === 'film' ? ' · sound' : ''}`;
      this.cards.append(
        h(
          'div',
          { class: `puzzle po-card po-card--${m.kind}` },
          h('input', { type: 'radio', name: 'puzzle', id, value: m.sha256, checked: m.sha256 === this.selected, class: 'visually-hidden' }),
          h(
            'label',
            { for: id },
            h('img', { src: m.poster, alt: '', width: 160, height: Math.round((160 * m.height) / m.width), loading: 'lazy', decoding: 'async' }),
            h('span', { class: 'po-card-title' }, m.title),
            h('span', { class: 'po-card-meta muted' }, meta),
          ),
          m.credit?.attribution
            ? h(
              'span',
              { class: 'po-card-credit muted' },
              m.credit.sourceUrl
                ? h('a', { href: m.credit.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, m.credit.attribution)
                : m.credit.attribution,
            )
            : null,
        ),
      );
    }
    this.note();
  }

  private ready(): boolean {
    return !this.busy && this.token !== null && Date.now() >= this.cooldownUntil;
  }

  private sync(): void {
    this.submitBtn.disabled = !this.ready();
  }
}
