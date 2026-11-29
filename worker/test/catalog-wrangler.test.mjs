// The curated catalog through a real `wrangler dev --local`: local R2 seeded
// with the smallest catalog entries, Range over HTTP, CORS for the site, and
// rooms created from catalog entries (listed, with the catalog's numbers).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { catalogEntriesOnDisk, connect, createRoom, freePort, joinMessage, ofType, rawRequest, seedCatalog, startServer } from "./helpers.mjs";

const SITE = "https://pieceoff.app";
let port;
let dir;
let server;
const entries = catalogEntriesOnDisk().slice(0, 2);

before(async () => {
  assert.ok(entries.length > 0, "no catalog fixture files on disk");
  dir = await mkdtemp(path.join(os.tmpdir(), "pieceoff-catalog-"));
  await seedCatalog(dir, entries);
  port = await freePort();
  server = await startServer(port, dir, { SITE_ORIGIN: SITE });
});
after(async () => {
  await server?.stop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("catalog over wrangler dev", () => {
  it("serves the manifest the core compiled in", async () => {
    const r = await rawRequest(port, "GET", "/api/catalog.json", { origin: SITE });
    assert.equal(r.status, 200);
    assert.equal(r.headers["access-control-allow-origin"], SITE);
    const catalog = JSON.parse(r.text);
    const committed = JSON.parse(readFileSync(new URL("../../catalog/catalog.json", import.meta.url), "utf8"));
    assert.deepEqual(catalog, committed);
  });

  it("streams a published file with Range, CORS and an immutable cache", async () => {
    const e = entries[0];
    const bytes = readFileSync(e.mp4Path);
    const url = `/api/catalog/${e.mp4}`;
    const head = await rawRequest(port, "HEAD", url, { origin: SITE });
    assert.equal(head.status, 200);
    assert.equal(head.headers["content-length"], String(bytes.length));
    assert.equal(head.headers["accept-ranges"], "bytes");
    assert.match(head.headers["access-control-expose-headers"], /Content-Range/);
    assert.match(head.headers["cache-control"], /immutable/);
    const part = await fetch(`http://127.0.0.1:${port}${url}`, { headers: { range: "bytes=100-199" } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), `bytes 100-199/${bytes.length}`);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(100, 200));
    const tail = await fetch(`http://127.0.0.1:${port}${url}`, { headers: { range: "bytes=-50" } });
    assert.deepEqual(Buffer.from(await tail.arrayBuffer()), bytes.subarray(bytes.length - 50));
    const past = await fetch(`http://127.0.0.1:${port}${url}`, { headers: { range: `bytes=${bytes.length + 5}-` } });
    assert.equal(past.status, 416);
    const poster = await fetch(`http://127.0.0.1:${port}/api/catalog/${e.poster}`);
    assert.equal(poster.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(Buffer.from(await poster.arrayBuffer()), readFileSync(e.posterPath));
  });

  it("404s for unknown or unlisted hashes and refuses foreign origins", async () => {
    assert.equal((await rawRequest(port, "GET", `/api/catalog/${"0".repeat(64)}.mp4`)).status, 404);
    const e = entries[0];
    assert.equal((await rawRequest(port, "GET", `/api/catalog/${e.mp4}`, { origin: "https://evil.example" })).status, 403);
  });

  it("creates a listed room from a catalog entry with the catalog's numbers and shows its title in the lobby", async () => {
    const e = entries[0];
    const made = await createRoom(port, {
      media_sha256: e.sha256,
      media_extension: "webm",
      title: "Whatever the host typed",
      width: e.width,
      height: e.height,
      duration_ms: 1,
      listed: true,
    });
    const ws = await connect(port, made.code);
    ws.send({ ...joinMessage(made.code, "Host", made.resume_token, e.sha256), media_extension: "mp4" });
    const welcome = await ws.next(ofType("welcome"), "welcome");
    const snapshot = welcome.snapshot;
    assert.equal(snapshot.media_available, true);
    assert.equal(snapshot.media_extension, "mp4");
    assert.equal(snapshot.queue[0].duration_ms, e.duration_ms);
    assert.equal(snapshot.queue[0].source, "curated");
    const lobby = JSON.parse((await rawRequest(port, "GET", "/api/lobby")).text).rooms;
    assert.equal(lobby.find((room) => room.code === made.code)?.title, e.title);
    ws.close();
  });

  it("refuses a catalog room whose picture size is not the catalog's", async () => {
    const e = entries[0];
    const response = await fetch(`http://127.0.0.1:${port}/api/rooms`, {
      method: "POST",
      body: JSON.stringify({
        type: "create_room", name: "Host", title: "x", media_sha256: e.sha256, media_extension: "mp4",
        width: e.width + 2, height: e.height, rows: 3, columns: 4, duration_ms: 5000,
      }),
    });
    assert.equal(response.status, 400);
  });
});
