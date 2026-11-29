// The curated catalog routes, against an in-memory R2 and rate limiter (no wrangler).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleCatalog, isCatalogPath } from "../src/catalog.ts";

const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);
const SITE = "https://pieceoff.app";
const BYTES = Uint8Array.from({ length: 100 }, (_, i) => i);
const CATALOG = JSON.stringify([{ sha256: SHA, title: "Film" }]);

function fakeEnv({ allow = true, published = true } = {}) {
  const calls = { head: 0, get: 0 };
  const object = (key) => ({
    size: BYTES.length,
    httpEtag: '"etag-1"',
    key,
  });
  return {
    calls,
    env: {
      SITE_ORIGIN: SITE,
      ALLOWED_ORIGINS: "http://localhost:8080",
      CATALOG_LIMITER: { limit: async () => ({ success: allow }) },
      MEDIA: {
        head: async (key) => {
          calls.head++;
          return published && key.startsWith("catalog/") ? object(key) : null;
        },
        get: async (key, options) => {
          calls.get++;
          if (!published) return null;
          const { offset, length } = options?.range ?? { offset: 0, length: BYTES.length };
          return { ...object(key), body: BYTES.slice(offset, offset + length) };
        },
      },
    },
  };
}

const ask = (path, { method = "GET", headers = {}, env = fakeEnv().env } = {}) =>
  handleCatalog(new Request(`https://rooms.pieceoff.app${path}`, { method, headers }), env, {
    catalogJson: CATALOG,
    key: "1.2.3.4",
  });
const bytesOf = async (response) => new Uint8Array(await response.arrayBuffer());

describe("catalog routes", () => {
  it("recognises only its own paths", () => {
    assert.equal(isCatalogPath("/api/catalog.json"), true);
    assert.equal(isCatalogPath(`/api/catalog/${SHA}.mp4`), true);
    assert.equal(isCatalogPath(`/api/catalog/${SHA}.jpg`), true);
    assert.equal(isCatalogPath(`/api/catalog/${SHA}.png`), false);
    assert.equal(isCatalogPath(`/api/catalog/${SHA.toUpperCase()}.mp4`), false);
    assert.equal(isCatalogPath("/api/catalog/../x.mp4"), false);
  });

  it("serves the whole file with range, cache and type headers", async () => {
    const r = await ask(`/api/catalog/${SHA}.mp4`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("accept-ranges"), "bytes");
    assert.equal(r.headers.get("content-type"), "video/mp4");
    assert.equal(r.headers.get("content-length"), "100");
    assert.equal(r.headers.get("etag"), '"etag-1"');
    assert.match(r.headers.get("cache-control"), /immutable/);
    assert.match(r.headers.get("cache-control"), /max-age=31536000/);
    assert.equal((await bytesOf(r)).length, 100);
  });

  it("answers a Range with 206 and the exact bytes", async () => {
    const r = await ask(`/api/catalog/${SHA}.mp4`, { headers: { range: "bytes=10-19" } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get("content-range"), "bytes 10-19/100");
    assert.equal(r.headers.get("content-length"), "10");
    assert.deepEqual([...(await bytesOf(r))], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    const tail = await ask(`/api/catalog/${SHA}.mp4`, { headers: { range: "bytes=-5" } });
    assert.equal(tail.headers.get("content-range"), "bytes 95-99/100");
    const open = await ask(`/api/catalog/${SHA}.mp4`, { headers: { range: "bytes=90-" } });
    assert.equal(open.headers.get("content-range"), "bytes 90-99/100");
  });

  it("answers an unsatisfiable Range with 416 and the size", async () => {
    const r = await ask(`/api/catalog/${SHA}.mp4`, { headers: { range: "bytes=500-600" } });
    assert.equal(r.status, 416);
    assert.equal(r.headers.get("content-range"), "bytes */100");
  });

  it("HEAD returns the headers without a body or an object read", async () => {
    const { env, calls } = fakeEnv();
    const r = await ask(`/api/catalog/${SHA}.jpg`, { method: "HEAD", env });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/jpeg");
    assert.equal(r.headers.get("content-length"), "100");
    assert.equal((await bytesOf(r)).length, 0);
    assert.equal(calls.get, 0);
    const ranged = await ask(`/api/catalog/${SHA}.mp4`, { method: "HEAD", headers: { range: "bytes=0-9" }, env });
    assert.equal(ranged.status, 206);
    assert.equal(calls.get, 0);
  });

  it("revalidates with If-None-Match", async () => {
    const r = await ask(`/api/catalog/${SHA}.mp4`, { headers: { "if-none-match": '"etag-1"' } });
    assert.equal(r.status, 304);
  });

  it("404s for a sha that is not in the catalog without touching R2", async () => {
    const { env, calls } = fakeEnv();
    const r = await ask(`/api/catalog/${OTHER}.mp4`, { env });
    assert.equal(r.status, 404);
    assert.equal(calls.head + calls.get, 0);
  });

  it("404s for a listed sha that is not published", async () => {
    const r = await ask(`/api/catalog/${SHA}.mp4`, { env: fakeEnv({ published: false }).env });
    assert.equal(r.status, 404);
  });

  it("sets CORS and exposes Content-Range for the site and listed origins, echoing the origin", async () => {
    for (const origin of [SITE, "http://localhost:8080"]) {
      const r = await ask(`/api/catalog/${SHA}.mp4`, { headers: { origin, range: "bytes=0-9" } });
      assert.equal(r.headers.get("access-control-allow-origin"), origin);
      assert.match(r.headers.get("access-control-expose-headers"), /Content-Range/);
      assert.match(r.headers.get("access-control-expose-headers"), /Accept-Ranges/);
      assert.equal(r.headers.get("vary"), "Origin");
      assert.equal(r.headers.get("cross-origin-resource-policy"), "cross-origin");
    }
    const none = await ask(`/api/catalog/${SHA}.mp4`);
    assert.equal(none.headers.get("access-control-allow-origin"), null);
  });

  it("refuses other browser origins, on errors too", async () => {
    const r = await ask(`/api/catalog/${SHA}.mp4`, { headers: { origin: "https://evil.example" } });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
  });

  it("answers the preflight", async () => {
    const r = await ask(`/api/catalog/${SHA}.mp4`, { method: "OPTIONS", headers: { origin: SITE } });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get("access-control-allow-origin"), SITE);
    assert.match(r.headers.get("access-control-allow-headers"), /range/);
  });

  it("serves the manifest with an etag and short cache, and rejects other methods", async () => {
    const r = await ask("/api/catalog.json", { headers: { origin: SITE } });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(await r.text()), JSON.parse(CATALOG));
    assert.equal(r.headers.get("access-control-allow-origin"), SITE);
    const again = await ask("/api/catalog.json", { headers: { "if-none-match": r.headers.get("etag") } });
    assert.equal(again.status, 304);
    assert.equal((await ask("/api/catalog.json", { method: "POST" })).status, 405);
  });

  it("rate limits with 429 and Retry-After", async () => {
    const r = await ask(`/api/catalog/${SHA}.mp4`, { env: fakeEnv({ allow: false }).env });
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("retry-after"), "60");
  });
});
