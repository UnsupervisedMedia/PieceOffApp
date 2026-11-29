// Shared helpers for the worker integration tests (local `wrangler dev`).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WORKER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SHA = "a".repeat(64);

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Where catalog fixture bytes live: the repo's committed fixtures, then the catalog producer's output. */
const REPO = path.resolve(WORKER_DIR, "..");
export const CATALOG_FILE_DIRS = [
  path.join(REPO, "catalog", "fixtures"),
  process.env.PIECEOFF_CATALOG_OUT || "/mnt/encrypted/projects/pieceoff-catalog/ship",
];

/** The committed catalog entries whose bytes are on disk, smallest first, with their file paths. */
export function catalogEntriesOnDisk() {
  const entries = JSON.parse(readFileSync(path.join(REPO, "catalog", "catalog.json"), "utf8"));
  const found = [];
  for (const entry of entries) {
    const dir = CATALOG_FILE_DIRS.find((d) => existsSync(path.join(d, entry.mp4)) && existsSync(path.join(d, entry.poster)));
    if (dir) found.push({ ...entry, mp4Path: path.join(dir, entry.mp4), posterPath: path.join(dir, entry.poster) });
  }
  return found.sort((a, b) => a.bytes - b.bytes);
}

/** Put catalog files into the local R2 that `startServer(.., persistDir)` will use (wrangler r2 object put --local). */
export async function seedCatalog(persistDir, entries) {
  const put = (key, file, type) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        "npx",
        ["wrangler", "r2", "object", "put", `pieceoff-media/${key}`, "--file", file, "--content-type", type, "--local", "--persist-to", persistDir],
        { cwd: WORKER_DIR, stdio: process.env.DEBUG_WRANGLER ? "inherit" : "ignore", env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } },
      );
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`wrangler r2 put ${key} exited ${code}`))));
    });
  for (const entry of entries) {
    await put(`catalog/${entry.mp4}`, entry.mp4Path, "video/mp4");
    await put(`catalog/${entry.poster}`, entry.posterPath, "image/jpeg");
  }
}

export async function startServer(port, persistDir, vars = {}) {
  const varArgs = Object.entries({ FLUSH_MS: 500, DEV_ALLOW_UNVERIFIED_CREATE: 1, MEDIA_UPLOADS_ENABLED: 1, LOBBY_CACHE_SECONDS: 0, ...vars }).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
  const child = spawn(
    "npx",
    ["wrangler", "dev", "--local", "--port", String(port), "--inspector-port", "0", "--persist-to", persistDir, ...varArgs],
    {
      cwd: WORKER_DIR,
      detached: true,
      stdio: process.env.DEBUG_WRANGLER ? "inherit" : "ignore",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
    },
  );
  const stop = async () => {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // already gone
    }
    await delay(500);
  };
  for (let attempt = 0; attempt < 240; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return { stop };
    } catch {
      // not up yet
    }
    await delay(250);
  }
  await stop();
  throw new Error("wrangler dev did not become healthy");
}

/** A WebSocket with an inbox, so tests can wait for specific frames. */
export async function connect(port, code, query = "", origin = null) {
  const url = `ws://127.0.0.1:${port}/ws?code=${code}${query}`;
  // undici's WebSocket takes extra headers (a browser always sends Origin).
  const ws = origin === null ? new WebSocket(url) : new WebSocket(url, { headers: { origin } });
  const inbox = [];
  const waiters = [];
  let closed = false;
  let closeInfo = null;
  const pump = () => {
    for (const waiter of [...waiters]) {
      const index = inbox.findIndex(waiter.predicate);
      if (index >= 0) {
        const [frame] = inbox.splice(index, 1);
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(frame);
      }
    }
  };
  ws.addEventListener("message", (event) => {
    if (event.data === "pong") return;
    inbox.push(JSON.parse(event.data));
    pump();
  });
  ws.addEventListener("close", (event) => {
    closed = true;
    closeInfo = { code: event.code, reason: event.reason };
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error("socket error")), { once: true });
  });
  return {
    send: (message) => ws.send(typeof message === "string" ? message : JSON.stringify(message)),
    next: (predicate, label = "frame", ms = 8000) =>
      new Promise((resolve, reject) => {
        const waiter = { predicate, resolve };
        waiters.push(waiter);
        pump();
        setTimeout(() => {
          if (waiters.includes(waiter)) {
            waiters.splice(waiters.indexOf(waiter), 1);
            reject(new Error(`timed out waiting for ${label}; inbox: ${JSON.stringify(inbox)}`));
          }
        }, ms);
      }),
    pending: () => inbox.length,
    // Locally, wrangler's proxy can leave a server-closed socket in CLOSING
    // until the process exits, so a received close frame counts as closed.
    isClosed: () => closed || ws.readyState >= WebSocket.CLOSING,
    close: () => ws.close(),
    /** The close frame's code and reason once the socket closed, else null. */
    closeInfo: () => closeInfo,
    waitClosed: async () => {
      for (let i = 0; i < 80 && !(closed || ws.readyState >= WebSocket.CLOSING); i++) await delay(100);
      return closed || ws.readyState >= WebSocket.CLOSING;
    },
  };
}

export const ofType = (type) => (frame) => frame.type === type;

export async function createRoom(port, overrides = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/api/rooms`, {
    method: "POST",
    body: JSON.stringify({
      type: "create_room",
      name: "Host",
      title: "Puzzle",
      media_sha256: SHA,
      media_extension: "mp4",
      width: 640,
      height: 360,
      rows: 3,
      columns: 4,
      duration_ms: 5000,
      ...overrides,
    }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

export const joinMessage = (code, name, resumeToken, sha = SHA) => ({
  type: "join_room",
  invite_code: code,
  name,
  media_sha256: sha,
  media_extension: "mp4",
  ...(resumeToken ? { resume_token: resumeToken } : {}),
});


/** Plain HTTP request with full control of headers (fetch forbids `Origin`). */
export function rawRequest(port, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: "127.0.0.1", port, method, path: urlPath, headers },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    request.on("error", reject);
    if (body !== null) request.write(body);
    request.end();
  });
}

export const createBody = JSON.stringify({
  type: "create_room",
  name: "Host",
  title: "Puzzle",
  media_sha256: SHA,
  media_extension: "mp4",
  width: 640,
  height: 360,
  rows: 3,
  columns: 4,
  duration_ms: 5000,
});

/**
 * Stand-in for Turnstile siteverify on a loopback port: token "good-<action>"
 * (dashes for underscores, e.g. "good-link-device") passes for that action
 * on hostname pieceoff.app; anything else fails.
 */
export async function fakeTurnstile() {
  const port = await freePort();
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const token = new URLSearchParams(data).get("response") ?? "";
      const action = token.startsWith("good-") ? token.slice(5).replace("-", "_") : "";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ success: action !== "", hostname: "pieceoff.app", action }));
    });
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${port}/verify`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
