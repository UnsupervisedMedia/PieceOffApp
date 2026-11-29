// The page's one picture catalog: the eight bundled loops plus the curated
// list compiled into this build (the wasm), refreshed from the rooms
// service. Shared by the lobby (create form) and the lazy board chunk.
import { curated_catalog_json } from '../../wasm/pieceoff_web_wasm.js';
import { BUILTIN_MEDIA } from '../app/create';
import { CatalogStore, parseCatalog, type CatalogEntry } from './catalog';

/** The curated list this build's core knows (always valid for this build). */
export function bundledCatalog(): CatalogEntry[] {
  try {
    return parseCatalog(JSON.parse(curated_catalog_json()));
  } catch {
    return [];
  }
}

let store: { key: string; catalog: CatalogStore } | null = null;

export function catalogFor(config: { api: string; assetBase: string }): CatalogStore {
  const key = `${config.api}|${config.assetBase}`;
  if (store?.key !== key) {
    store = {
      key,
      catalog: new CatalogStore({ api: config.api, assetBase: config.assetBase, builtin: BUILTIN_MEDIA, bundled: bundledCatalog() }),
    };
  }
  return store.catalog;
}
