// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  CatalogStore,
  fetchCatalog,
  filterCatalog,
  formatDuration,
  parseCatalog,
  type BuiltinEntry,
  type CatalogEntry,
} from './catalog';

const sha = (c: string) => c.repeat(64);
const entry = (c: string, over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id: `item-${c}`,
  sha256: sha(c),
  title: `Item ${c}`,
  kind: 'film',
  duration_ms: 600_000,
  width: 1280,
  height: 720,
  bytes: 1000,
  mp4: `${sha(c)}.mp4`,
  poster: `${sha(c)}.jpg`,
  license: 'CC-BY-4.0',
  attribution: 'Someone',
  source_url: 'https://example.org/x',
  tags: ['nature'],
  puzzle_notes: '',
  recommended: false,
  ...over,
});
const builtin: BuiltinEntry[] = [{ sha256: sha('1'), title: 'Slow Orbit', width: 480, height: 320, durationMs: 5999 }];
const API = 'https://rooms.example';
const store = (bundled: CatalogEntry[], f?: typeof fetch) =>
  new CatalogStore({ api: API, assetBase: '/play-app/', builtin, bundled, fetch: f });

describe('parseCatalog', () => {
  it('keeps good entries, lowercases hashes and drops malformed ones', () => {
    const good = entry('a');
    const out = parseCatalog([
      { ...good, sha256: good.sha256.toUpperCase(), mp4: good.mp4.toUpperCase() },
      { ...entry('b'), kind: 'series' },
      { ...entry('c'), sha256: 'xyz' },
      { ...entry('d'), width: 0 },
      { ...entry('e'), title: '' },
      { ...entry('f'), tags: 'nope' },
      null,
      'str',
    ]);
    expect(out.map((e) => e.id)).toEqual(['item-a']);
    expect(out[0]!.sha256).toBe(good.sha256);
    expect(out[0]!.mp4).toBe(`${good.sha256}.mp4`);
  });

  it('refuses anything that is not an array and unsafe source links', () => {
    expect(parseCatalog({})).toEqual([]);
    expect(parseCatalog(null)).toEqual([]);
    expect(parseCatalog([entry('a', { source_url: 'javascript:alert(1)' })])[0]!.source_url).toBe('');
  });
});

describe('fetchCatalog', () => {
  it('requests the manifest without credentials and parses it', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify([entry('a')]), { status: 200 }));
    const out = await fetchCatalog(API, { fetch: f as unknown as typeof fetch });
    expect(out).toHaveLength(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API}/api/catalog.json`);
    expect(init.credentials).toBe('omit');
  });

  it('rejects on HTTP errors, junk and timeouts', async () => {
    await expect(fetchCatalog(API, { fetch: (async () => new Response('x', { status: 503 })) as typeof fetch })).rejects.toThrow();
    await expect(fetchCatalog(API, { fetch: (async () => new Response('not json')) as typeof fetch })).rejects.toThrow();
    const hang = ((_u: string, init: RequestInit) =>
      new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch;
    await expect(fetchCatalog(API, { fetch: hang, timeoutMs: 20 })).rejects.toThrow();
  });
});

describe('CatalogStore', () => {
  it('resolves built-in loops to bundled files and curated items to the rooms service', () => {
    const s = store([entry('a')]);
    const loop = s.resolve(sha('1'))!;
    expect(loop).toMatchObject({ title: 'Slow Orbit', kind: 'loop', builtin: true, extension: 'webp', mp4: `/play-app/builtin/${sha('1')}.mp4` });
    const film = s.resolve(sha('a').toUpperCase())!;
    expect(film).toMatchObject({
      kind: 'film',
      builtin: false,
      extension: 'mp4',
      durationMs: 600_000,
      width: 1280,
      height: 720,
      mp4: `${API}/api/catalog/${sha('a')}.mp4`,
      poster: `${API}/api/catalog/${sha('a')}.jpg`,
    });
    expect(s.resolve(sha('9'))).toBeNull();
    expect(s.resolve('nonsense')).toBeNull();
  });

  it('lists built-ins and curated items together, recommended first', () => {
    const s = store([entry('b', { title: 'Beta' }), entry('c', { title: 'Alpha', recommended: true })]);
    expect(s.items().map((i) => i.title)).toEqual(['Alpha', 'Beta', 'Slow Orbit']);
  });

  it('falls back to the bundled list when the Worker cannot be reached', async () => {
    const s = store([entry('a')], (async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch);
    await expect(s.refresh()).resolves.toBe(false);
    expect(s.resolve(sha('a'))).not.toBeNull();
    expect(s.source()).toBe('bundled');
  });

  it('prefers the Worker list once fetched and tells listeners', async () => {
    const f = (async () => new Response(JSON.stringify([entry('e', { title: 'Zed' })]))) as unknown as typeof fetch;
    const s = store([entry('a')], f);
    const changed = vi.fn();
    s.onChange(changed);
    await expect(s.refresh()).resolves.toBe(true);
    expect(s.resolve(sha('e'))?.title).toBe('Zed');
    expect(s.resolve(sha('a'))).toBeNull();
    expect(s.source()).toBe('worker');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('never lets a fetched list hide the built-in loops', async () => {
    const f = (async () => new Response('[]')) as unknown as typeof fetch;
    const s = store([entry('a')], f);
    await s.refresh();
    expect(s.resolve(sha('1'))).not.toBeNull();
  });
});

describe('filterCatalog', () => {
  const s = store([
    entry('a', { title: 'Forest Walk', tags: ['forest', 'green'] }),
    entry('b', { title: 'Wave Loop', kind: 'loop', duration_ms: 8000 }),
  ]);
  it('filters by kind; built-in loops count as loops', () => {
    expect(filterCatalog(s.items(), 'all')).toHaveLength(3);
    expect(filterCatalog(s.items(), 'film').map((i) => i.title)).toEqual(['Forest Walk']);
    expect(filterCatalog(s.items(), 'loop').map((i) => i.title)).toEqual(['Wave Loop', 'Slow Orbit']);
  });
  it('matches the search text against titles and tags, case-insensitively', () => {
    expect(filterCatalog(s.items(), 'all', 'GREEN').map((i) => i.title)).toEqual(['Forest Walk']);
    expect(filterCatalog(s.items(), 'all', 'wave').map((i) => i.title)).toEqual(['Wave Loop']);
    expect(filterCatalog(s.items(), 'all', 'zzz')).toEqual([]);
  });
});

describe('formatDuration', () => {
  it('formats short, minute and hour lengths', () => {
    expect(formatDuration(5999)).toBe('0:06');
    expect(formatDuration(300_000)).toBe('5:00');
    expect(formatDuration(3_723_000)).toBe('1:02:03');
    expect(formatDuration(0)).toBe('');
    expect(formatDuration(Number.NaN)).toBe('');
  });
});
