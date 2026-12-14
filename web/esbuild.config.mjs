import { createHash } from 'node:crypto';
import { checkOutput } from './quality-output.mjs';
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { buildCredits } from './credits.mjs';

const qualityVersion = createHash('sha256').update(readFileSync('quality-output.mjs')).update(readFileSync('.eslintrc-quality.json')).update(readFileSync('package-lock.json')).digest('hex').slice(0, 10);

// dist/ is the release bundle: start clean so no stale chunk ships.
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

// Code splitting: play.js is the lobby entry; the board (WebGL, gestures,
// overlays) is a lazy chunk under chunks/ reached only through
// app/loadBoard.ts's dynamic import. Shared modules land in common chunks.
const result = await build({
  entryPoints: { play: 'src/index.ts' },
  outdir: 'dist',
  chunkNames: `chunks/[name]-[hash]-${qualityVersion}`,
  splitting: true,
  bundle: true,
  format: 'esm',
  target: 'es2022',
  // Keep source control flow intact for output linting. Binding names may be shortened.
  minifyWhitespace: true,
  minifyIdentifiers: true,
  minifySyntax: false,
  sourcemap: false,
  legalComments: 'inline',
  logLevel: 'info',
  metafile: true,
});

await checkOutput(Object.keys(result.metafile.outputs).filter((p) => p.endsWith('.js')));

// The core wasm ships next to play.js; the app loads it from `assetBase`.
copyFileSync('wasm/pieceoff_web_wasm_bg.wasm', 'dist/pieceoff_web_wasm_bg.wasm');

// The catalog's credits for the site's own credits page (and the in-room About panel's data).
writeFileSync(
  'dist/credits.json',
  JSON.stringify(buildCredits(JSON.parse(readFileSync('public/catalog.json', 'utf8'))), null, 2) + '\n',
);

// For scripts/web-check.sh: which outputs the entry pulls in up front.
mkdirSync('build', { recursive: true });
writeFileSync('build/meta.json', JSON.stringify(result.metafile));
