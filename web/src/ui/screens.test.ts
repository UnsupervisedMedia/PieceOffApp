import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initWasm } from '../test-wasm';
import type { LobbyRoom } from '../app/lobby';
import { LobbyError } from '../app/lobby';
import { BUILTIN_MEDIA, PIECE_PRESETS } from '../app/create';
import { CatalogStore, type CatalogEntry } from '../media/catalog';
import type { FatalReason } from '../net/socket';
import { Banner } from './banner';
import { CreateForm } from './createForm';
import { END_COPY, renderEnd, type EndState } from './fatal';
import { LandingScreen } from './landing';
import { renderNamePrompt } from './namePrompt';

beforeAll(async () => {
  await initWasm();
});
afterEach(() => {
  document.body.replaceChildren();
});

const EVIL = '<img src=x onerror="window.__pwned=1">';
const room = (over: Partial<LobbyRoom> = {}): LobbyRoom => ({
  code: 'ABCD2345',
  title: 'Tidal Glass',
  host_name: 'Ann',
  players: 2,
  max_players: 8,
  spectators: 1,
  pieces: 48,
  placed: 12,
  cut_style: 'hexagon',
  created_at: 1,
  ...over,
});

const handlers = () => ({
  quickMatch: vi.fn(),
  create: vi.fn(),
  enterCode: vi.fn(),
  join: vi.fn(),
  refresh: vi.fn(),
});

describe('screens', () => {
  it('lobby_rows_show_progress_and_never_parse_markup', () => {
    const on = handlers();
    const s = new LandingScreen(on);
    document.body.append(s.el);
    s.setRooms([room({ title: EVIL, host_name: EVIL }), room({ code: 'WXYZ6789', players: 8 })]);
    const rows = s.el.querySelectorAll('li.room');
    expect(rows).toHaveLength(2);
    expect(s.el.querySelector('img')).toBeNull();
    expect(rows[0]!.textContent).toContain(EVIL);
    expect(rows[0]!.textContent).toContain('2/8');
    expect(rows[0]!.textContent).toContain('12/48');
    expect(rows[0]!.textContent).toContain('Hexagons');
    expect(rows[0]!.querySelector('[role=progressbar]')!.getAttribute('aria-valuenow')).toBe('25');
    // A full room offers only Watch.
    const fullButtons = [...rows[1]!.querySelectorAll('button')].map((b) => b.textContent);
    expect(fullButtons).toEqual(['Watch']);
    const openButtons = [...rows[0]!.querySelectorAll('button')].map((b) => b.textContent);
    expect(openButtons).toEqual(['Join', 'Watch']);
    (rows[1]!.querySelector('button') as HTMLButtonElement).click();
    expect(on.join).toHaveBeenCalledWith(expect.objectContaining({ code: 'WXYZ6789' }), true);
  });

  it('lobby_status_reports_errors_and_keeps_the_last_list', () => {
    const s = new LandingScreen(handlers());
    s.setError(new LobbyError('network', null));
    expect(s.el.textContent).toContain('Could not reach PieceOff Online');
    s.setRooms([room()]);
    s.setError(new LobbyError('rate-limited', 429));
    expect(s.el.textContent).toContain('Showing the last list');
    expect(s.el.querySelectorAll('li.room')).toHaveLength(1);
  });

  it('code_entry_submits_raw_text', () => {
    const on = handlers();
    const s = new LandingScreen(on);
    document.body.append(s.el);
    const input = s.el.querySelector('input')!;
    input.value = 'abcd 2345';
    s.el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(on.enterCode).toHaveBeenCalledWith('abcd 2345');
    s.setCodeError('bad');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('name_prompt_shows_refusal_verbatim_and_needs_a_name', () => {
    const submit = vi.fn();
    const el = renderNamePrompt({ code: 'ABCD2345', spectator: false, value: 'Ann', problem: EVIL, submit, back: vi.fn() });
    document.body.append(el);
    expect(el.querySelector('[role=alert]')!.textContent).toBe(EVIL);
    expect(el.querySelector('img')).toBeNull();
    const input = el.querySelector('input')!;
    expect(input.labels?.[0]?.textContent).toBe('Your name');
    input.value = '   ';
    el.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(submit).not.toHaveBeenCalled();
    input.value = 'Bob';
    el.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(submit).toHaveBeenCalledWith('Bob');
  });

  it('every_end_state_has_a_way_out', () => {
    const reasons: EndState[] = [
      'update-client',
      'update-server',
      'kicked',
      'banned',
      'room-gone',
      'paused',
      'rate-limited',
      'opened-elsewhere',
      'name-taken',
      'room-not-found',
      'invalid-code',
      'board-failed',
    ] satisfies Array<FatalReason | 'room-not-found' | 'invalid-code' | 'board-failed'>;
    expect(Object.keys(END_COPY).sort()).toEqual([...reasons].sort());
    const titles = new Set<string>();
    for (const r of reasons) {
      const a = { reload: vi.fn(), retry: vi.fn(), lobby: vi.fn() };
      const el = renderEnd(r, a, 'ABCD2345');
      const buttons = [...el.querySelectorAll('button')];
      expect(buttons.length, r).toBeGreaterThan(0);
      expect(buttons.some((b) => b.textContent === 'Back to the lobby'), r).toBe(true);
      titles.add(el.querySelector('h1')!.textContent!);
      buttons[0]!.click();
      const called = a.reload.mock.calls.length + a.retry.mock.calls.length + a.lobby.mock.calls.length;
      expect(called, r).toBe(1);
    }
    expect(titles.size).toBe(reasons.length);
    const a = { reload: vi.fn(), retry: vi.fn(), lobby: vi.fn() };
    const upd = renderEnd('update-client', a);
    expect(upd.querySelector('button')!.textContent).toBe('Reload to update');
    upd.querySelector('button')!.click();
    expect(a.reload).toHaveBeenCalled();
  });

  const curated = (c: string, o: Partial<CatalogEntry> = {}): CatalogEntry => ({
    id: `item-${c}`, sha256: c.repeat(64), title: `Item ${c}`, kind: 'film', duration_ms: 600_000, width: 1280, height: 720, bytes: 1,
    mp4: `${c.repeat(64)}.mp4`, poster: `${c.repeat(64)}.jpg`, license: 'CC-BY-4.0', attribution: 'Jane Doe', source_url: 'https://example.org/a',
    tags: [], puzzle_notes: '', recommended: false, ...o,
  });
  const catalogOf = (...entries: CatalogEntry[]) =>
    new CatalogStore({ api: 'https://rooms.example', assetBase: '/play-app/', builtin: BUILTIN_MEDIA, bundled: entries });

  it('create_form_browses_the_catalog_with_posters_filters_and_credits', () => {
    const submit = vi.fn();
    const f = new CreateForm({
      catalog: catalogOf(curated('a', { title: 'Alpha Film', recommended: true }), curated('b', { title: 'Beta Loop', kind: 'loop', duration_ms: 8000 })),
      name: 'Ann', listed: true, submit, back: vi.fn(),
    });
    document.body.append(f.el);
    const puzzles = () => [...f.el.querySelectorAll<HTMLInputElement>('input[name=puzzle]')];
    expect(puzzles()).toHaveLength(10);
    // Recommended first, selected by default.
    expect(puzzles()[0]!.value).toBe('a'.repeat(64));
    expect(puzzles()[0]!.checked).toBe(true);
    const imgs = [...f.el.querySelectorAll('img')];
    expect(imgs).toHaveLength(10);
    expect(imgs[0]!.getAttribute('src')).toBe(`https://rooms.example/api/catalog/${'a'.repeat(64)}.jpg`);
    expect(imgs[0]!.getAttribute('loading')).toBe('lazy');
    expect(imgs.at(-1)!.getAttribute('src')).toMatch(/^\/play-app\/builtin\/[0-9a-f]{64}\.jpg$/);
    expect(f.el.querySelector('.po-card')!.textContent).toContain('Film · 10:00 · sound');
    const credit = f.el.querySelector<HTMLAnchorElement>('.po-card-credit a')!;
    expect(credit.textContent).toBe('Jane Doe');
    expect(credit.rel).toBe('noopener noreferrer');
    // The picture moves: the form says so.
    expect(f.el.querySelector('.po-moving-note')!.textContent).toContain('film');

    // Filter chips.
    const kind = (v: string) => {
      const r = f.el.querySelector<HTMLInputElement>(`input[name=kind][value=${v}]`)!;
      r.checked = true;
      r.dispatchEvent(new Event('change', { bubbles: true }));
    };
    kind('film');
    expect(puzzles().map((i) => i.value)).toEqual(['a'.repeat(64)]);
    kind('loop');
    expect(puzzles()).toHaveLength(9);
    kind('all');
    const search = f.el.querySelector<HTMLInputElement>('input[type=search]')!;
    search.value = 'beta';
    search.dispatchEvent(new Event('input'));
    expect(puzzles().map((i) => i.value)).toEqual(['b'.repeat(64)]);
    search.value = 'zzzz';
    search.dispatchEvent(new Event('input'));
    expect(f.el.querySelector('.po-catalog')!.textContent).toContain('No pictures match');
    search.value = '';
    search.dispatchEvent(new Event('input'));

    // Piece count follows the picture until the player chooses one.
    const checkedPieces = () => f.el.querySelector<HTMLInputElement>('input[name=pieces]:checked')!.value;
    expect(checkedPieces()).toBe('48');
    const pick = (sha: string) => {
      const r = puzzles().find((i) => i.value === sha)!;
      r.checked = true;
      r.dispatchEvent(new Event('change', { bubbles: true }));
    };
    pick('b'.repeat(64));
    expect(checkedPieces()).toBe('108');
    expect(f.el.querySelector('.po-moving-note')!.textContent).toContain('loop');
    pick('a'.repeat(64));
    expect(checkedPieces()).toBe('48');
    const hard = f.el.querySelector<HTMLInputElement>('input[name=pieces][value="192"]')!;
    hard.checked = true;
    hard.dispatchEvent(new Event('change', { bubbles: true }));
    pick('b'.repeat(64));
    expect(checkedPieces()).toBe('192');

    const counts = [...f.el.querySelectorAll<HTMLInputElement>('input[name=pieces]')].map((i) => Number(i.value));
    expect(counts).toEqual(PIECE_PRESETS.map((p) => p.count));
    expect(Math.max(...counts)).toBe(1000);
    expect(f.el.querySelectorAll('input[name=cut]')).toHaveLength(3);

    // No token, no create.
    const btn = f.el.querySelector<HTMLButtonElement>('button[type=submit]')!;
    expect(btn.disabled).toBe(true);
    f.el.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(submit).not.toHaveBeenCalled();
    f.setToken('tok');
    expect(btn.disabled).toBe(false);
    pick(BUILTIN_MEDIA[3]!.sha256);
    f.el.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        sha: BUILTIN_MEDIA[3]!.sha256,
        title: 'Dune Light',
        pieces: 192,
        cutStyle: 'jigsaw',
        difficulty: { rotation: false, no_hints: false },
        listed: true,
        name: 'Ann',
      }),
    );
    // The desktop's "Harder" options.
    f.el.querySelector<HTMLInputElement>('input[name=rotation]')!.checked = true;
    f.el.querySelector<HTMLInputElement>('input[name=no_hints]')!.checked = true;
    f.el.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ difficulty: { rotation: true, no_hints: true } }));
    // Over 400 pieces: the large-board note shows.
    const note = [...f.el.querySelectorAll('p')].find((p) => p.textContent?.startsWith('Large boards'))!;
    const mega = f.el.querySelector<HTMLInputElement>('input[name=pieces][value="1000"]')!;
    mega.checked = true;
    mega.dispatchEvent(new Event('change', { bubbles: true }));
    expect(note.hidden).toBe(false);
    f.setBusy(true);
    expect(btn.disabled).toBe(true);
    f.setBusy(false);
    f.cooldown(60_000);
    expect(btn.disabled).toBe(true);
    f.destroy();
  });

  it('create_form_picks_up_a_list_the_worker_sends_later', async () => {
    const store = new CatalogStore({
      api: 'https://rooms.example', assetBase: '/play-app/', builtin: BUILTIN_MEDIA, bundled: [],
      fetch: (async () => new Response(JSON.stringify([curated('c', { title: 'Late Film' })]))) as unknown as typeof fetch,
    });
    const f = new CreateForm({ catalog: store, name: 'Ann', listed: false, submit: vi.fn(), back: vi.fn() });
    expect(f.el.querySelectorAll('input[name=puzzle]')).toHaveLength(8);
    await store.refresh();
    expect(f.el.querySelectorAll('input[name=puzzle]')).toHaveLength(9);
    f.destroy();
  });

  it('banner_shows_text_not_markup', () => {
    const b = new Banner();
    document.body.append(b.el);
    expect(b.el.hidden).toBe(true);
    b.show(EVIL, 'error');
    expect(b.el.hidden).toBe(false);
    expect(b.el.querySelector('img')).toBeNull();
    expect(b.message).toBe(EVIL);
    b.el.querySelector('button')!.click();
    expect(b.el.hidden).toBe(true);
  });
});
