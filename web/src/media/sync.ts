// Keeps the board's <video> on the room's playback clock.
//
// The room publishes `PlaybackState` stamped with the server clock
// (`changed_at_ms`); every client derives the position from it the way core
// `PlaybackState::position_at` and the desktop's `estimated_position_at` do,
// using the server clock learned from `welcome.server_now_ms`. The desktop
// paces its own decoder against that clock; a browser <video> paces itself,
// so for the short built-in loops a coarse correction is enough: let the
// element play (natively looping), compare it with the room position every
// CHECK_MS, and seek only when it is more than DRIFT_RESYNC_MS away (measured
// the short way round the loop), or outside the loop in/out window. Rate and
// play/pause are applied directly.
//
// Films (catalog items streamed over HTTP, minutes long, with sound) differ:
// a seek costs a network round trip, so a seek that lands behind the room
// clock must not trigger another seek at once. In `film` mode: the first
// correction after joining seeks (at DRIFT_RESYNC_MS, the shared position),
// later drift is trimmed with a +-5% playback rate between FILM_SOFT_MS and
// FILM_RESYNC_MS, seeks happen only past FILM_RESYNC_MS and at most once per
// FILM_SEEK_COOLDOWN_MS, and nothing is corrected while the element is
// buffering (it cannot play yet; it catches up with one seek when data
// arrives). A hidden tab pauses the element (no decoding, no sound, no
// bandwidth) and rejoins the room clock when shown again.
import type { PlaybackState } from '../protocol';

/** Seek when the video is further than this from the room position. */
export const DRIFT_RESYNC_MS = 300;
/** How often the drift is checked (also bounds how far past loop out the video runs). */
export const CHECK_MS = 250;

/** The part of HTMLVideoElement this needs. */
export interface VideoLike {
  currentTime: number;
  duration: number;
  paused: boolean;
  seeking: boolean;
  playbackRate: number;
  readyState: number;
  play(): Promise<void> | void;
  pause(): void;
  /** Reload the source (error recovery); optional so test doubles stay small. */
  load?(): void;
}

/** Film mode thresholds (see above). */
export const FILM_SOFT_MS = 250;
export const FILM_SOFT_RELEASE_MS = 100;
export const FILM_RESYNC_MS = 1500;
export const FILM_SEEK_COOLDOWN_MS = 4000;
export const FILM_RATE_TRIM = 0.05;
/** readyState >= HAVE_FUTURE_DATA: enough buffered to keep playing. */
const HAVE_FUTURE_DATA = 3;

export interface SyncOptions {
  serverNow: () => number;
  timers?: SyncTimers | null;
  /** `film` for streamed catalog films; `loop` (default) for the bundled loops. */
  kind?: 'loop' | 'film';
  /** Called when the element starts or stops waiting for data while the room is playing. */
  onBuffering?: (buffering: boolean) => void;
  /** Wall clock in ms (tests). */
  now?: () => number;
}

export interface SyncTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** Loop window [start, end) in ms: loop in/out when set, else the whole clip. */
function loopWindow(p: PlaybackState, durationMs: number): [number, number] {
  if (p.loop_end_ms > p.loop_start_ms) { return [p.loop_start_ms, p.loop_end_ms]; }
  return [0, durationMs];
}

/** Where the room's playback is at server time `serverNowMs`, wrapped into the loop. */
export function targetPositionMs(p: PlaybackState, serverNowMs: number, durationMs: number): number {
  let pos = p.position_ms;
  if (p.playing) { pos += Math.max(0, serverNowMs - p.changed_at_ms) * p.rate; }
  const [start, end] = loopWindow(p, durationMs);
  const span = end - start;
  if (span > 0 && pos >= end) { pos = start + ((pos - start) % span); }
  return pos;
}

/** `current - target`, the short way round a loop of [start, end). */
export function loopDriftMs(currentMs: number, targetMs: number, start: number, end: number): number {
  const span = end - start;
  let d = currentMs - targetMs;
  if (span > 0) {
    d = ((d % span) + span) % span;
    if (d > span / 2) { d -= span; }
  }
  return d;
}

export class MediaSync {
  private playback: PlaybackState | null = null;
  private timer: unknown = null;
  private disposed = false;
  private hidden = false;
  private buffering = false;
  private joined = false;
  private lastSeekAt = Number.NEGATIVE_INFINITY;
  private trimmed = false;
  private errors = 0;
  private retryTimer: unknown = null;
  private readonly serverNow: () => number;
  private readonly timers: SyncTimers | null;
  private readonly film: boolean;
  private readonly onBuffering: ((b: boolean) => void) | undefined;
  private readonly now: () => number;

  constructor(
    private readonly video: VideoLike,
    o: SyncOptions,
  ) {
    this.serverNow = o.serverNow;
    this.film = o.kind === 'film';
    this.onBuffering = o.onBuffering;
    this.now = o.now ?? (() => Date.now());
    this.timers =
      o.timers === undefined
        ? { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) }
        : o.timers;
  }

  /** The room's playback changed (welcome, snapshot, playback_changed). */
  apply(p: PlaybackState): void {
    if (this.disposed) { return; }
    this.playback = p;
    this.baseRate = Math.min(2, Math.max(0.25, Number.isFinite(p.rate) ? p.rate : 1));
    this.trimmed = false;
    if (this.video.playbackRate !== this.baseRate) { this.video.playbackRate = this.baseRate; }
    // A pause, resume, seek or rate change from the room is a fresh position: correct it at once.
    this.lastSeekAt = Number.NEGATIVE_INFINITY;
    this.check();
    this.arm();
  }

  private baseRate = 1;

  /** The tab was hidden or shown: a hidden tab stops decoding, sound and downloading. */
  setHidden(hidden: boolean): void {
    if (this.disposed || this.hidden === hidden) { return; }
    this.hidden = hidden;
    if (hidden) {
      if (!this.video.paused) { this.video.pause(); }
      this.setBuffering(false);
    } else {
      this.lastSeekAt = Number.NEGATIVE_INFINITY;
      this.check();
    }
  }

  /** Compare with the room clock now; seek if too far off; match play/pause. */
  check(): void {
    const p = this.playback;
    const v = this.video;
    if (!p || this.disposed || this.hidden) { return; }
    this.matchPlaying(p.playing);
    const duration = v.duration * 1000;
    if (!this.readyForCorrection(duration)) {
      this.setBuffering(p.playing && v.readyState < 1 && !v.paused);
      return;
    }
    const waiting = v.readyState < HAVE_FUTURE_DATA;
    this.setBuffering(p.playing && (waiting || v.seeking));
    const target = targetPositionMs(p, this.serverNow(), duration);
    const [start, end] = loopWindow(p, duration);
    const current = v.currentTime * 1000;
    const outside = current < start || current >= end;
    const drift = loopDriftMs(current, target, start, end);
    if (!this.film) {
      if (outside || Math.abs(drift) > DRIFT_RESYNC_MS) { v.currentTime = target / 1000; }
      return;
    }
    this.correctFilm(p, { waiting, target, outside, drift });
  }

  private matchPlaying(playing: boolean): void {
    if (playing && this.video.paused) { this.play(); }
    else if (!playing && !this.video.paused) { this.video.pause(); }
  }

  private readyForCorrection(duration: number): boolean {
    return this.video.readyState >= 1 && Number.isFinite(duration) && duration > 0 && !this.video.seeking;
  }

  private correctFilm(p: PlaybackState, correction: { waiting: boolean; target: number; outside: boolean; drift: number }): void {
    const v = this.video;
    const { waiting, target, outside, drift } = correction;
    // Film: a stalled element catches up with one seek when data arrives.
    if (waiting && this.joined) { return; }
    const now = this.now();
    const cooled = now - this.lastSeekAt >= FILM_SEEK_COOLDOWN_MS;
    const abs = Math.abs(drift);
    if (outside || (!this.joined && abs > DRIFT_RESYNC_MS) || (this.joined && abs > FILM_RESYNC_MS && cooled)) {
      this.joined = true;
      this.lastSeekAt = now;
      this.restoreRate();
      v.currentTime = target / 1000;
      return;
    }
    this.joined = true;
    if (!p.playing) { return; }
    this.trimRate(drift, abs);
  }

  private trimRate(drift: number, abs: number): void {
    const v = this.video;
    if (abs > FILM_SOFT_MS) {
      // Ahead: slow down; behind: speed up. Trimmed until back inside the release band.
      const rate = this.baseRate * (drift > 0 ? 1 - FILM_RATE_TRIM : 1 + FILM_RATE_TRIM);
      if (v.playbackRate !== rate) { v.playbackRate = rate; }
      this.trimmed = true;
    } else if (this.trimmed && abs < FILM_SOFT_RELEASE_MS) {
      this.restoreRate();
    }
  }

  private restoreRate(): void {
    if (this.trimmed || this.video.playbackRate !== this.baseRate) { this.video.playbackRate = this.baseRate; }
    this.trimmed = false;
  }

  private setBuffering(b: boolean): void {
    if (this.buffering === b) { return; }
    this.buffering = b;
    this.onBuffering?.(b);
  }

  /** A user gesture: retry a play() the browser refused earlier. */
  nudge(): void {
    if (this.playback?.playing && this.video.paused && !this.hidden) { this.play(); }
  }

  /** The element reported an error: reload after a pause, a few times, then give up (the poster stays). */
  recover(): boolean {
    if (this.disposed || this.errors >= MAX_RECOVERIES || !this.timers || this.retryTimer !== null) { return false; }
    this.errors++;
    this.retryTimer = this.timers.set(() => {
      this.retryTimer = null;
      if (this.disposed) { return; }
      this.joined = false;
      try {
        this.video.load?.();
      } catch { /* @preserve not reloadable */ }
      this.check();
    }, RECOVER_DELAY_MS * this.errors);
    return true;
  }

  /** The element is playing again: forget earlier errors. */
  recovered(): void {
    this.errors = 0;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) { this.timers?.clear(this.timer); }
    if (this.retryTimer !== null) { this.timers?.clear(this.retryTimer); }
    this.timer = null;
    this.retryTimer = null;
  }

  private play(): void {
    try {
      const r = this.video.play();
      if (r && typeof r.catch === 'function') { r.catch(() => undefined); } // autoplay refused: nudge() retries
    } catch { /* @preserve not playable (yet) */ }
  }

  private arm(): void {
    if (!this.timers || this.timer !== null || this.disposed) { return; }
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.check();
      this.arm();
    }, CHECK_MS);
  }
}

const MAX_RECOVERIES = 3;
const RECOVER_DELAY_MS = 2000;
