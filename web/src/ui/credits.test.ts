// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { licenseUrl } from './credits';
// @ts-ignore plain JS module used by the build (esbuild.config.mjs)
import { buildCredits, licenseUrl as buildLicenseUrl } from '../../credits.mjs';

const CASES = ['CC-BY-4.0', 'CC-BY-SA-3.0', 'cc-by-nc-nd-2.0', 'CC0-1.0', 'CC0', 'Public Domain', 'All rights reserved', ''];

describe('credits', () => {
  it('the panel and credits.json agree on licence links', () => {
    for (const l of CASES) expect(buildLicenseUrl(l), l).toBe(licenseUrl(l));
    expect(licenseUrl('CC-BY-4.0')).toBe('https://creativecommons.org/licenses/by/4.0/');
    expect(licenseUrl('CC-BY-NC-SA-4.0')).toBe('https://creativecommons.org/licenses/by-nc-sa/4.0/');
    expect(licenseUrl('CC0-1.0')).toBe('https://creativecommons.org/publicdomain/zero/1.0/');
    expect(licenseUrl('Public Domain')).toBeNull();
  });

  it('credits.json lists every catalog item with attribution, licence and source', () => {
    const catalog = JSON.parse(readFileSync(new URL('../../public/catalog.json', import.meta.url), 'utf8'));
    const out = buildCredits(catalog);
    expect(out.items).toHaveLength(catalog.length);
    for (const e of out.items) {
      expect(e.attribution, e.id).not.toBe('');
      expect(e.license, e.id).not.toBe('');
      expect(e.source_url, e.id).toMatch(/^https?:\/\//);
      expect(e).not.toHaveProperty('puzzle_notes');
    }
  });
});
