/**
 * The curated catalog routes (public, no auth):
 *   GET /api/catalog.json              the catalog the core compiled in
 *   GET|HEAD /api/catalog/<sha>.mp4    the film or loop, Range (206) supported
 *   GET|HEAD /api/catalog/<sha>.jpg    its poster
 * Bytes live in the MEDIA bucket under `catalog/<sha256>.<ext>` (uploaded by
 * scripts/publish-catalog.sh), shared by every room. Only fingerprints the
 * core lists are served, so the route cannot be used to probe the bucket.
 * Files are immutable (the name is the hash), so they are cached for a year.
 * The web client plays them in a <video crossorigin="anonymous"> that feeds
 * a WebGL texture, so a cross-origin answer must carry CORS headers (and
 * expose Content-Range / Accept-Ranges) or the texture is tainted.
 * Pure of the wasm core: the caller passes the catalog in.
 */
import type { Env } from "./env";
import { originAllowed } from "./security.ts";
import { parseRange } from "./range.ts";

export const CATALOG_JSON_PATH = "/api/catalog.json";
const FILE_RE = /^\/api\/catalog\/([0-9a-f]{64})\.(mp4|jpg)$/;
const TYPES: Record<string, string> = { mp4: "video/mp4", jpg: "image/jpeg" };
const IMMUTABLE = "public, max-age=31536000, immutable";
const EXPOSE = "Content-Range, Accept-Ranges, Content-Length, ETag";

export interface CatalogDeps {
  /** The core's curated catalog, as the JSON array text. */
  catalogJson: string;
  /** Rate-limit key for the caller (the address). */
  key: string;
}

/** True for the paths this module answers. */
export function isCatalogPath(path: string): boolean {
  return path === CATALOG_JSON_PATH || FILE_RE.test(path);
}

function corsHeaders(request: Request, env: Env): Record<string, string> | null {
  const origin = request.headers.get("origin");
  if (origin === null) return {};
  const host = new URL(request.url).host;
  const allowed = [env.SITE_ORIGIN, env.ALLOWED_ORIGINS].filter(Boolean).join(",");
  if (!originAllowed(origin, host, allowed)) return null;
  return {
    "access-control-allow-origin": origin,
    "access-control-expose-headers": EXPOSE,
    "cross-origin-resource-policy": "cross-origin",
    vary: "Origin",
  };
}

function plain(status: number, body: string, headers: Record<string, string>): Response {
  return new Response(body, { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
}

let listedCache: { json: string; shas: Set<string> } | null = null;
function listedShas(json: string): Set<string> {
  if (listedCache?.json !== json) {
    listedCache = { json, shas: new Set((JSON.parse(json) as { sha256: string }[]).map((e) => e.sha256)) };
  }
  return listedCache.shas;
}

let catalogEtag: { json: string; tag: Promise<string> } | null = null;
function etagOf(json: string): Promise<string> {
  if (catalogEtag?.json !== json) {
    catalogEtag = {
      json,
      tag: crypto.subtle
        .digest("SHA-256", new TextEncoder().encode(json))
        .then((d) => `"${Array.from(new Uint8Array(d).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("")}"`),
    };
  }
  return catalogEtag.tag;
}

export async function handleCatalog(request: Request, env: Env, deps: CatalogDeps): Promise<Response> {
  const cors = corsHeaders(request, env);
  if (cors === null) return plain(403, '{"error":"Origin not allowed"}', { vary: "Origin" });
  const url = new URL(request.url);
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        "access-control-allow-methods": "GET, HEAD",
        "access-control-allow-headers": "range, if-none-match, if-range",
        "access-control-max-age": "86400",
        vary: "Origin",
      },
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return plain(405, '{"error":"Method not allowed"}', { ...cors, allow: "GET, HEAD, OPTIONS" });
  }
  const { success } = await env.CATALOG_LIMITER.limit({ key: deps.key });
  if (!success) return plain(429, '{"error":"Too many requests. Try again in a minute."}', { ...cors, "retry-after": "60" });

  if (url.pathname === CATALOG_JSON_PATH) {
    const etag = await etagOf(deps.catalogJson);
    const headers = {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
      etag,
    };
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(request.method === "HEAD" ? null : deps.catalogJson, { status: 200, headers });
  }

  const match = FILE_RE.exec(url.pathname);
  const sha = match?.[1];
  const ext = match?.[2];
  const listed = sha !== undefined && listedShas(deps.catalogJson).has(sha);
  if (!sha || !ext || !listed) return plain(404, '{"error":"Not found"}', cors);

  const key = `catalog/${sha}.${ext}`;
  const head = await env.MEDIA.head(key);
  if (head === null) return plain(404, '{"error":"Not published yet"}', cors);
  const size = head.size;
  const base: Record<string, string> = {
    ...cors,
    "content-type": TYPES[ext]!,
    "accept-ranges": "bytes",
    "cache-control": IMMUTABLE,
    etag: head.httpEtag,
    "x-content-type-options": "nosniff",
  };
  if (request.headers.get("if-none-match") === head.httpEtag) return new Response(null, { status: 304, headers: base });
  const decision = parseRange(request.headers.get("range"), size);
  if (decision.kind === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${size}`, "cache-control": "no-store" } });
  }
  const length = decision.kind === "range" ? decision.end - decision.start + 1 : size;
  const headers: Record<string, string> = { ...base, "content-length": String(length) };
  if (decision.kind === "range") headers["content-range"] = `bytes ${decision.start}-${decision.end}/${size}`;
  const status = decision.kind === "range" ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });
  const object =
    decision.kind === "range"
      ? await env.MEDIA.get(key, { range: { offset: decision.start, length } })
      : await env.MEDIA.get(key);
  if (object === null) return plain(404, '{"error":"Not published yet"}', cors);
  return new Response(object.body, { status, headers });
}
