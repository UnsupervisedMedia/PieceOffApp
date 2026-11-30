import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { protocol_version } from '../../wasm/pieceoff_web_wasm.js';
import { Camera } from '../gl/camera';
import type { Mesh } from '../gl/mesh';
import { FLAG_HELD, FLAG_SELECTED } from '../gl/shaders';
import { RoomState } from '../net/roomState';
import { snapshot as baseSnapshot, welcome } from '../net/testkit';
import type { ClientMessage, Piece, RoomSnapshot, ServerMessage } from '../protocol';
import { initWasm } from '../test-wasm';
import { formatClock, mountBoard, type BoardDeps, type BoardHandle, type RendererLike } from './board';
import { BUILTIN_MEDIA } from './create';

let V: number;
beforeAll(async () => {
  await initWasm();
  V = protocol_version();
});

// ---- fakes -------------------------------------------------------------------

class FakeRenderer implements RendererLike {
  readonly camera: Camera;
  readonly calls: [number, number, number, number, number][] = [];
  puzzles = 0;
  renders = 0;
  disposed = false;
  contextLost = false;
  private cbs: ((lost: boolean) => void)[] = [];
  constructor(camera: Camera) {
    this.camera = camera;
  }
  setPuzzle(_m: Mesh, _s: RoomSnapshot): void {
    this.puzzles++;
  }
  setPiece(id: number, x: number, y: number, rot: number, flags: number): void {
    this.calls.push([id, x, y, rot, flags]);
  }
  pieceDepth(id: number): number {
    return id / 1000;
  }
  requestRender(): void {
    this.renders++;
  }
  onContextLost(cb: (lost: boolean) => void): void {
    this.cbs.push(cb);
  }
  resize(): void {}
  dispose(): void {
    this.disposed = true;
  }
  lose(lost: boolean): void {
    this.contextLost = lost;
    for (const cb of this.cbs) cb(lost);
  }
  last(id: number) {
    const all = this.calls.filter((c) => c[0] === id);
    return all[all.length - 1];
  }
}

function clock() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const frames = new Map<number, FrameRequestCallback>();
  const c = {
    get now() {
      return now;
    },
    pending,
    frames,
    timers: {
      set(fn: () => void, ms: number) {
        const h = next++;
        pending.set(h, { at: now + ms, fn });
        return h;
      },
      clear(h: unknown) {
        pending.delete(h as number);
      },
    },
    raf: (cb: FrameRequestCallback) => {
      const h = next++;
      frames.set(h, cb);
      return h;
    },
    caf: (h: number) => void frames.delete(h),
    flushFrames() {
      const l = [...frames.values()];
      frames.clear();
      for (const cb of l) cb(now);
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        let best: [number, { at: number; fn: () => void }] | null = null;
        for (const e of pending) if (e[1].at <= end && (!best || e[1].at < best[1].at)) best = e;
        if (!best) break;
        pending.delete(best[0]);
        now = best[1].at;
        best[1].fn();
      }
      now = end;
      c.flushFrames();
    },
  };
  return c;
}

function ctx2d() {
  const calls: [string, unknown[]][] = [];
  const target: Record<string, unknown> = {};
  const ctx = new Proxy(target, {
    get(t, k) {
      if (typeof k !== 'string') return undefined;
      if (k in t) return t[k];
      if (k === 'measureText') return (s: string) => ({ width: s.length * 6 });
      return (...a: unknown[]) => void calls.push([k, a]);
    },
    set(t, k, v) {
      t[k as string] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls, texts: () => calls.filter((x) => x[0] === 'fillText').map((x) => x[1][0] as string) };
}

/** Four loose pieces well apart (no overlap), in snapshot order. */
function spreadPieces(): Piece[] {
  return Array.from({ length: 4 }, (_, id) => ({
    id, group_id: id, row: Math.floor(id / 2), column: id % 2,
    x: 600 + id * 400, y: 100, placed: false, held_by: null, rotation: 0,
  }));
}

interface Setup {
  h: BoardHandle;
  r: FakeRenderer;
  sent: ClientMessage[];
  state: RoomState;
  c: ReturnType<typeof clock>;
  root: HTMLElement;
  over: ReturnType<typeof ctx2d>;
  under: ReturnType<typeof ctx2d>;
  gl: HTMLCanvasElement;
  snap: RoomSnapshot;
  receive(m: ServerMessage): void;
  /** Screen point of a piece's cell centre. */
  at(id: number): [number, number];
  pointer(type: string, id: number, x: number, y: number, o?: Partial<PointerEventInit>): void;
  drags(): ClientMessage[];
  setSocketState(st: 'open' | 'reconnecting'): void;
}

const DRAG_TYPES = new Set(['drag_start', 'drag_start_selection', 'move_piece', 'move_selection', 'drag_end', 'drag_end_selection', 'rotate_selection']);

let mounted: BoardHandle | null = null;

function setup(o: { snap?: Partial<RoomSnapshot>; spectator?: boolean; welcomeOver?: Record<string, unknown>; media?: BoardDeps['media'] } = {}): Setup {
  const c = clock();
  const sent: ClientMessage[] = [];
  const state = new RoomState({ now: () => c.now });
  const snap = baseSnapshot(V, { pieces: spreadPieces(), media_sha256: BUILTIN_MEDIA[0]!.sha256, media_extension: 'mp4', ...o.snap });
  state.applyServer(welcome(V, { snapshot: snap, spectator: o.spectator ?? false, ...o.welcomeOver }));
  const root = document.createElement('div');
  document.body.append(root);
  let renderer: FakeRenderer | null = null;
  const under = ctx2d();
  const over = ctx2d();
  const stateCbs: ((s: 'open') => void)[] = [];
  const h = mountBoard(root, {
    socket: {
      send: (m) => (sent.push(m), true),
      onState: (cb) => {
        stateCbs.push(cb as (s: 'open') => void);
        return () => void stateCbs.splice(stateCbs.indexOf(cb as (s: 'open') => void), 1);
      },
    },
    state,
    media: o.media ?? { assetBase: '/play-app/' },
    camera: new Camera(800, 600),
    createRenderer: (_canvas, _media, camera) => (renderer = new FakeRenderer(camera)),
    now: () => c.now,
    timers: c.timers,
    raf: c.raf,
    caf: c.caf,
    matchMedia: null,
    context2d: (cv) => (cv.classList.contains('po-board-under') ? under.ctx : over.ctx),
  });
  mounted = h;
  const gl = root.querySelector<HTMLCanvasElement>('canvas.po-board-gl')!;
  const cw = snap.width / snap.columns;
  const ch = snap.height / snap.rows;
  const s: Setup = {
    h, r: renderer!, sent, state, c, root, over, under, gl, snap,
    receive: (m) => state.applyServer(m),
    at(id) {
      const p = state.pieces().find((q) => q.id === id)!;
      return h.camera.toScreen(p.x + cw / 2, p.y + ch / 2);
    },
    pointer(type, id, x, y, extra = {}) {
      gl.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: id, pointerType: 'mouse', clientX: x, clientY: y,
        buttons: type === 'pointerup' ? 0 : 1, ...extra,
      }));
    },
    drags: () => sent.filter((m) => DRAG_TYPES.has(m.type)),
    setSocketState: (st) => {
      for (const cb of [...stateCbs]) cb(st as 'open');
    },
  };
  return s;
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});

afterEach(() => {
  mounted?.destroy();
  mounted = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

// ---- tests --------------------------------------------------------------------

describe('board', () => {
  it('drag_sends_start_moves_end_in_order', () => {
    const s = setup();
    const [x, y] = s.at(1);
    const scale = s.h.camera.scale;
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 20, y);
    s.pointer('pointermove', 1, x + 40, y + 10);
    s.pointer('pointerup', 1, x + 40, y + 10);
    const d = s.drags();
    expect(d.map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'move_piece', 'drag_end']);
    expect(d[0]).toEqual({ type: 'drag_start', piece_id: 1 });
    const end = d[3] as Extract<ClientMessage, { type: 'drag_end' }>;
    expect(end.piece_id).toBe(1);
    expect(end.x).toBeCloseTo(1000 + 40 / scale, 3);
    expect(end.y).toBeCloseTo(100 + 10 / scale, 3);
    // The local piece followed the pointer and is drawn held.
    const last = s.r.last(1);
    expect(last[1]).toBeCloseTo(end.x, 3);
    expect(last[4] & FLAG_HELD).toBe(FLAG_HELD);
  });

  it('server_refusal_reverts_local_piece', () => {
    const s = setup();
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 50, y);
    expect(s.r.last(0)[1]).toBeGreaterThan(600);
    s.receive({ type: 'error', message: "That piece is in Bo's holder." });
    const back = s.r.last(0);
    expect([back[1], back[2]]).toEqual([600, 100]);
    expect(back[4] & FLAG_HELD).toBe(0);
    // No more moves for a refused (paused) drag, but the release still drops:
    // errors carry no id, so the client cannot know it was this drag's refusal.
    const before = s.drags().length;
    s.pointer('pointermove', 1, x + 80, y);
    expect(s.drags().length).toBe(before);
    s.pointer('pointerup', 1, x + 80, y);
    const after = s.drags().slice(before);
    expect(after.map((m) => m.type)).toEqual(['drag_end']);
    // The refusal is shown verbatim; the server's answer to the drop is not toasted over it.
    s.receive({ type: 'error', message: 'You do not hold that piece group' });
    const toast = s.root.querySelector('.po-board-toast')!;
    expect(toast.textContent).toBe("That piece is in Bo's holder.");
  });

  it('a_stray_error_before_the_grant_does_not_leak_the_lease', () => {
    const s = setup();
    const [x, y] = s.at(1);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 20, y);
    s.receive({ type: 'error', message: 'You are sending chat messages too quickly. Wait a moment.' });
    s.pointer('pointermove', 1, x + 30, y);
    // The grant arrives after all: back to a normal drag.
    s.receive({ type: 'pieces_changed', revision: 2, pieces: [{ ...s.snap.pieces[1], held_by: 'me' }] });
    expect(s.state.localDrag()?.anchorId).toBe(1);
    s.pointer('pointermove', 1, x + 40, y);
    s.pointer('pointerup', 1, x + 40, y);
    const d = s.drags();
    expect(d[d.length - 1].type).toBe('drag_end');
    const end = d[d.length - 1] as Extract<ClientMessage, { type: 'drag_end' }>;
    expect(end.x).toBeCloseTo(1000 + 40 / s.h.camera.scale, 3);
    expect(s.r.last(1)[1]).toBeCloseTo(end.x, 3);
  });

  it('a_refused_pickup_sends_exactly_one_drop_and_one_toast', () => {
    const s = setup();
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 20, y);
    s.receive({ type: 'error', message: "That piece is in Bo's holder." });
    for (let k = 0; k < 5; k++) s.pointer('pointermove', 1, x + 30 + k, y);
    s.pointer('pointerup', 1, x + 40, y);
    s.receive({ type: 'error', message: 'You do not hold that piece group' });
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'drag_end']);
    expect(s.root.querySelector('.po-board-toast')!.textContent).toBe("That piece is in Bo's holder.");
    // A real "do not hold" later (nothing expected any more) is shown.
    s.receive({ type: 'error', message: 'You do not hold that piece group' });
    expect(s.root.querySelector('.po-board-toast')!.textContent).toBe('You do not hold that piece group');
  });

  it('a_drag_right_after_a_refused_flick_survives_the_trailing_error', () => {
    const s = setup();
    const [x0, y0] = s.at(0);
    s.pointer('pointerdown', 1, x0, y0);
    s.pointer('pointermove', 1, x0 + 20, y0);
    s.receive({ type: 'error', message: "That piece is in Bo's holder." });
    s.pointer('pointerup', 1, x0 + 20, y0);
    // Next drag starts before the drop's reply comes back.
    const [x, y] = s.at(1);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 20, y);
    s.receive({ type: 'error', message: 'You do not hold that piece group' });
    expect(s.state.localDrag()?.anchorId).toBe(1);
    s.pointer('pointermove', 1, x + 40, y);
    s.receive({ type: 'pieces_changed', revision: 2, pieces: [{ ...s.snap.pieces[1], held_by: 'me' }] });
    s.pointer('pointerup', 1, x + 40, y);
    const second = s.drags().slice(3);
    expect(second.map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'move_piece', 'drag_end']);
    expect(s.root.querySelector('.po-board-toast')!.textContent).toBe("That piece is in Bo's holder.");
  });

  it('group_drag_sends_selection_variants', () => {
    const s = setup({ snap: { pieces: spreadPieces().map((p) => (p.id === 2 ? { ...p, group_id: 1 } : p)) } });
    // ctrl-click pieces 0 and 1 (1's group includes 2).
    for (const id of [0, 1]) {
      const [x, y] = s.at(id);
      s.pointer('pointerdown', 1, x, y, { ctrlKey: true });
      s.pointer('pointerup', 1, x, y, { ctrlKey: true });
    }
    expect([...s.h.selection].sort()).toEqual([0, 1]);
    expect(s.r.last(0)[4] & FLAG_SELECTED).toBe(FLAG_SELECTED);
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 30, y);
    s.pointer('pointerup', 1, x + 30, y);
    const d = s.drags();
    expect(d.map((m) => m.type)).toEqual(['drag_start_selection', 'move_selection', 'drag_end_selection']);
    expect(d[0]).toEqual({ type: 'drag_start_selection', piece_ids: [0, 1] });
    expect((d[2] as { anchor_piece_id: number }).anchor_piece_id).toBe(0);
    // The local prediction moves the whole groups: 0, 1 and 2 (joined to 1), not 3.
    const dx = 30 / s.h.camera.scale;
    expect(s.r.last(2)[1]).toBeCloseTo(1400 + dx, 3);
    expect(s.r.last(3)[1]).toBe(1800);
  });

  it('clicking_an_unselected_piece_drags_it_alone_and_clears_the_selection', () => {
    const s = setup();
    const [x0, y0] = s.at(0);
    s.pointer('pointerdown', 1, x0, y0, { ctrlKey: true });
    s.pointer('pointerup', 1, x0, y0, { ctrlKey: true });
    const [x, y] = s.at(3);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 30, y);
    s.pointer('pointerup', 1, x + 30, y);
    expect(s.drags()[0]).toEqual({ type: 'drag_start', piece_id: 3 });
    expect(s.h.selection.size).toBe(0);
  });

  it('second_finger_cancel_drops_the_piece_back_with_drag_end_at_its_origin', () => {
    const s = setup();
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y, { pointerType: 'touch' });
    s.pointer('pointermove', 1, x + 40, y, { pointerType: 'touch' });
    s.pointer('pointerdown', 2, x + 200, y, { pointerType: 'touch' });
    const d = s.drags();
    expect(d.map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'drag_end']);
    // The lease is released by a drop where the piece started.
    expect(d[2]).toEqual({ type: 'drag_end', piece_id: 0, x: 600, y: 100 });
    expect(s.state.localDrag()?.ended).toBe(true);
    expect([s.r.last(0)[1], s.r.last(0)[2]]).toEqual([600, 100]);
  });

  it('window_blur_mid_drag_drops_the_piece_back_once', () => {
    const s = setup();
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 40, y);
    window.dispatchEvent(new FocusEvent('blur'));
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'drag_end']);
    expect(s.drags()[2]).toEqual({ type: 'drag_end', piece_id: 0, x: 600, y: 100 });
    expect(s.state.localDrag()?.ended ?? true).toBe(true);
    // The button coming up later (or more moves) sends nothing more.
    s.pointer('pointermove', 1, x + 80, y);
    s.pointer('pointerup', 1, x + 80, y);
    window.dispatchEvent(new FocusEvent('blur'));
    expect(s.drags()).toHaveLength(3);
  });

  it('page_hidden_mid_drag_drops_the_piece_back_once', () => {
    const s = setup();
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y, { pointerType: 'touch' });
    s.pointer('pointermove', 1, x + 40, y, { pointerType: 'touch' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'drag_end']);
    expect(s.drags()[2]).toEqual({ type: 'drag_end', piece_id: 0, x: 600, y: 100 });
    expect(s.state.localDrag()?.ended ?? true).toBe(true);
    s.pointer('pointerup', 1, x + 40, y, { pointerType: 'touch' });
    expect(s.drags()).toHaveLength(3);
    vis.mockRestore();
  });

  it('page_shown_again_or_blur_without_a_drag_sends_nothing', () => {
    const s = setup();
    window.dispatchEvent(new FocusEvent('blur'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(s.drags()).toEqual([]);
    // visible: a live drag goes on
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 40, y);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece']);
    s.pointer('pointerup', 1, x + 40, y);
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'drag_end']);
  });

  it('an_input_losing_focus_mid_drag_does_not_end_it', () => {
    const s = setup();
    const input = document.createElement('input');
    s.root.append(input);
    input.focus();
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 40, y);
    input.blur();
    // A blur event aimed at an element, even one that reaches window listeners.
    input.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece']);
    expect(s.state.localDrag()).not.toBeNull();
  });

  it('destroy_removes_the_blur_and_visibility_listeners', () => {
    const removeWin = vi.spyOn(window, 'removeEventListener');
    const removeDoc = vi.spyOn(document, 'removeEventListener');
    const s = setup();
    s.h.destroy();
    mounted = null;
    expect(removeWin.mock.calls.filter(([t]) => t === 'blur').length).toBeGreaterThanOrEqual(1);
    expect(removeDoc.mock.calls.some(([t]) => t === 'visibilitychange')).toBe(true);
    // After destroy, nothing reacts.
    const before = s.sent.length;
    window.dispatchEvent(new FocusEvent('blur'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(s.sent.length).toBe(before);
  });

  it('a_held_piece_is_always_dropped_unless_the_pickup_was_refused', () => {
    const s = setup();
    const [x, y] = s.at(1);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 20, y);
    // The server confirms the lease; then the local overlay goes away for some
    // other reason. The lease must still be released by a drop.
    s.receive({ type: 'pieces_changed', revision: 2, pieces: [{ ...s.snap.pieces[1], held_by: 'me' }] });
    s.receive({ type: 'error', message: 'You are sending chat messages too quickly. Wait a moment.' });
    s.state.cancelDrag();
    s.pointer('pointermove', 1, x + 40, y);
    s.pointer('pointerup', 1, x + 40, y);
    const d = s.drags();
    expect(d[d.length - 1].type).toBe('drag_end');
  });

  it('a_dropped_connection_ends_the_drag_without_sending', () => {
    const s = setup();
    const [x, y] = s.at(1);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 20, y);
    s.state.connectionLost();
    s.setSocketState('reconnecting');
    s.pointer('pointermove', 1, x + 40, y);
    s.pointer('pointerup', 1, x + 40, y);
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece']);
    // Nothing stuck: after the resume the next drag is a normal one.
    s.receive(welcome(V, { snapshot: { ...s.snap, revision: 5 } }));
    s.setSocketState('open');
    expect(s.state.localDrag()).toBeNull();
    const [x2, y2] = s.at(2);
    s.pointer('pointerdown', 1, x2, y2);
    s.pointer('pointermove', 1, x2 + 20, y2);
    s.pointer('pointerup', 1, x2 + 20, y2);
    expect(s.drags().slice(2).map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'drag_end']);
  });

  it('a_room_snapshot_mid_drag_keeps_the_drag_and_its_single_drop', () => {
    // A peer joining sends everyone a full snapshot; it replaces RoomState.
    const s = setup();
    const me = s.state.clientId!;
    const [x, y] = s.at(1);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 20, y);
    const held = s.snap.pieces.map((p) => (p.id === 1 ? { ...p, held_by: me } : p));
    s.receive({ type: 'pieces_changed', revision: 5, pieces: [held[1]!] });
    s.receive({ type: 'snapshot', snapshot: { ...s.snap, revision: 6, pieces: held } });
    expect(s.state.localDrag()?.anchorId).toBe(1); // the overlay is back at once
    s.pointer('pointermove', 1, x + 60, y);
    expect(s.state.pieces().find((p) => p.id === 1)!.x).toBeCloseTo(s.snap.pieces[1]!.x + 60 / s.h.camera.scale, 3);
    s.receive({ type: 'pieces_changed', revision: 7, pieces: [held[1]!] });
    expect(s.state.localDrag()?.anchorId).toBe(1);
    s.pointer('pointerup', 1, x + 60, y);
    expect(s.drags().filter((m) => m.type === 'drag_end')).toHaveLength(1);
  });

  it('a_room_snapshot_before_the_grant_then_the_grant_revives_the_drag', () => {
    const s = setup();
    const me = s.state.clientId!;
    const [x, y] = s.at(1);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 20, y);
    s.receive({ type: 'snapshot', snapshot: { ...s.snap, revision: 6 } }); // before our drag_start landed
    expect(s.state.localDrag()).toBeNull();
    s.receive({ type: 'pieces_changed', revision: 7, pieces: [{ ...s.snap.pieces[1]!, held_by: me }] });
    expect(s.state.localDrag()?.anchorId).toBe(1);
    s.pointer('pointerup', 1, x + 30, y);
    expect(s.drags().filter((m) => m.type === 'drag_end')).toEqual([expect.objectContaining({ type: 'drag_end', piece_id: 1 })]);
  });

  it('a_reconnect_welcome_mid_drag_ends_it_without_a_drop', () => {
    const s = setup();
    const [x, y] = s.at(1);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 20, y);
    s.receive(welcome(V, { snapshot: { ...s.snap, revision: 5 } }));
    s.pointer('pointermove', 1, x + 40, y);
    s.pointer('pointerup', 1, x + 40, y);
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece']);
    expect(s.state.localDrag()).toBeNull();
  });

  it('renderer_context_loss_keeps_state_and_input_alive', () => {
    const s = setup();
    const lostNote = s.root.querySelector<HTMLElement>('.po-board-lost')!;
    expect(lostNote.hidden).toBe(true);
    s.r.lose(true);
    expect(lostNote.hidden).toBe(false);
    // Input still drives the room while lost.
    const [x, y] = s.at(2);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 30, y);
    s.pointer('pointerup', 1, x + 30, y);
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'drag_end']);
    // Server state keeps flowing into the renderer's CPU copy.
    s.receive({ type: 'pieces_changed', revision: 5, pieces: [{ ...s.snap.pieces[3], x: 42, y: 43 }] });
    expect(s.r.last(3).slice(1, 3)).toEqual([42, 43]);
    s.r.lose(false);
    expect(lostNote.hidden).toBe(true);
    expect(s.state.piece(3)?.x).toBe(42);
  });

  it('remote_cursor_expires_after_3s', () => {
    const s = setup();
    s.receive({ type: 'cursor', client_id: 'c2', name: 'Bo', x: 700, y: 150 });
    s.c.flushFrames();
    expect(s.over.texts()).toContain('Bo');
    s.over.calls.length = 0;
    s.c.advance(2999);
    expect(s.over.texts()).toContain('Bo');
    s.over.calls.length = 0;
    s.c.advance(2);
    s.c.flushFrames();
    expect(s.over.texts()).not.toContain('Bo');
    expect(s.state.cursors.size).toBe(0);
    // Nothing alive: the overlay stops asking for frames.
    s.c.flushFrames();
    expect(s.c.frames.size).toBe(0);
  });

  it('sends_cursor_on_hover_and_cursor_hidden_on_leave', () => {
    const s = setup();
    s.gl.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 300, clientY: 200 }));
    const [tx, ty] = s.h.camera.toTable(300, 200);
    expect(s.sent.filter((m) => m.type === 'cursor')).toEqual([{ type: 'cursor', x: tx, y: ty }]);
    s.gl.dispatchEvent(new PointerEvent('pointerleave', { pointerId: 1, pointerType: 'mouse' }));
    expect(s.sent[s.sent.length - 1]).toEqual({ type: 'cursor_hidden' });
  });

  it('ping_shows_3s', () => {
    const s = setup();
    // Double-tap on empty table sends a ping there.
    const tap = (id: number) => {
      s.pointer('pointerdown', id, 5, 5, { pointerType: 'touch' });
      s.pointer('pointerup', id, 5, 5, { pointerType: 'touch' });
    };
    tap(1);
    tap(2);
    const [tx, ty] = s.h.camera.toTable(5, 5);
    expect(s.sent.filter((m) => m.type === 'ping')).toEqual([{ type: 'ping', x: tx, y: ty }]);
    // The server relays it to everyone, the sender included.
    s.receive({ type: 'ping', client_id: 'me', name: 'Ann', x: tx, y: ty });
    s.over.calls.length = 0;
    s.c.flushFrames();
    expect(s.over.calls.some((c) => c[0] === 'arc')).toBe(true);
    s.c.advance(2999);
    s.over.calls.length = 0;
    s.c.flushFrames();
    expect(s.over.calls.some((c) => c[0] === 'arc')).toBe(true);
    s.c.advance(2);
    s.over.calls.length = 0;
    s.c.flushFrames();
    expect(s.over.calls.some((c) => c[0] === 'arc')).toBe(false);
  });

  it('draws_tray_area_and_holders_from_the_snapshot', () => {
    const s = setup({ snap: { holders: [{ id: 1, owner: 'Bo', label: 'edges', x: -400, y: 0, width: 200, height: 200 }] } });
    s.c.flushFrames();
    expect(s.under.texts()).toContain('edges · Bo');
    s.under.calls.length = 0;
    s.receive({ type: 'pieces_changed', revision: 9, pieces: [], holders: [] });
    s.c.flushFrames();
    expect(s.under.texts()).not.toContain('edges · Bo');
  });

  it('clock_ticks_locally_from_stats_and_the_server_clock', () => {
    const s = setup({
      welcomeOver: { server_now_ms: 1_000_000 },
      snap: { stats: { elapsed_ms: 60_000, running_since_ms: 1_000_000 - 5_000, started: true, finished: false, players: [] } },
    });
    const el = s.root.querySelector<HTMLElement>('.po-board-clock')!;
    expect(el.textContent).toBe('1:05');
    s.c.advance(1000);
    expect(el.textContent).toBe('1:06');
    // Stopped: the clock holds still.
    s.receive({ type: 'pieces_changed', revision: 9, pieces: [], stats: { elapsed_ms: 70_000, running_since_ms: null, started: true, finished: true, players: [] } });
    expect(el.textContent).toBe('\u2713 1:10');
    s.c.advance(5000);
    expect(el.textContent).toBe('\u2713 1:10');
    expect(formatClock(3_725_000)).toBe('1:02:05');
  });

  it('finishing_the_puzzle_shows_a_congratulations_card_with_credits', () => {
    const s = setup({
      welcomeOver: { server_now_ms: 1_000_000 },
      snap: { stats: { elapsed_ms: 60_000, running_since_ms: 1_000_000 - 5_000, started: true, finished: false, players: [] } },
    });
    const card = s.root.querySelector<HTMLElement>('.po-solved')!;
    expect(card.hidden).toBe(true);
    s.receive({
      type: 'pieces_changed',
      revision: 9,
      pieces: [],
      stats: { elapsed_ms: 70_000, running_since_ms: null, started: true, finished: true, players: [{ name: 'Ada', pieces: 3 }, { name: 'Bo', pieces: 7 }] },
    });
    expect(card.hidden).toBe(false);
    expect(card.textContent).toContain('Puzzle complete!');
    expect(card.textContent).toContain('Solved in 1:10');
    expect(card.textContent!.indexOf('Bo')).toBeLessThan(card.textContent!.indexOf('Ada'));
    expect(s.root.querySelector('.po-board-clock')!.classList.contains('is-solved')).toBe(true);
    // Dismissed, and it stays dismissed on later updates.
    card.querySelector<HTMLButtonElement>('[data-act="solved-dismiss"]')!.click();
    expect(card.hidden).toBe(true);
    s.receive({ type: 'pieces_changed', revision: 10, pieces: [], stats: { elapsed_ms: 70_000, running_since_ms: null, started: true, finished: true, players: [] } });
    expect(card.hidden).toBe(true);
  });

  it('joining_an_already_finished_room_shows_solved_but_no_card', () => {
    const s = setup({ snap: { stats: { elapsed_ms: 90_000, running_since_ms: null, started: true, finished: true, players: [] } } });
    expect(s.root.querySelector<HTMLElement>('.po-solved')!.hidden).toBe(true);
    expect(s.root.querySelector('.po-board-clock')!.textContent).toBe('\u2713 1:30');
  });

  it('restarting_hides_the_card_and_a_second_finish_shows_it_again', () => {
    const s = setup({ snap: { stats: { elapsed_ms: 0, running_since_ms: 1, started: true, finished: false, players: [] } } });
    const card = s.root.querySelector<HTMLElement>('.po-solved')!;
    const fin = (finished: boolean) => ({ elapsed_ms: 5000, running_since_ms: null, started: true, finished, players: [] });
    s.receive({ type: 'pieces_changed', revision: 2, pieces: [], stats: fin(true) });
    expect(card.hidden).toBe(false);
    s.receive({ type: 'pieces_changed', revision: 3, pieces: [], stats: fin(false) });
    expect(card.hidden).toBe(true);
    s.receive({ type: 'pieces_changed', revision: 4, pieces: [], stats: fin(true) });
    expect(card.hidden).toBe(false);
  });

  it('media_is_the_current_items_builtin_loop_with_poster', () => {
    const second = BUILTIN_MEDIA[1]!;
    const s = setup({
      snap: {
        queue: [
          { sha256: BUILTIN_MEDIA[0]!.sha256, extension: 'mp4', title: 'a', width: 480, height: 320, duration_ms: 8000, available: true, position_ms: 0, loop_start_ms: 0, loop_end_ms: 0, seed_sha256: '', still_sha256: '', owner: '', source: 'host_upload', auto_released: false },
          { sha256: second.sha256, extension: 'mp4', title: 'b', width: 480, height: 320, duration_ms: 8000, available: true, position_ms: 0, loop_start_ms: 0, loop_end_ms: 0, seed_sha256: '', still_sha256: '', owner: '', source: 'host_upload', auto_released: false },
        ],
        current: 1,
      },
    });
    const video = s.root.querySelector('video')!;
    const poster = s.root.querySelector<HTMLImageElement>('img.po-board-poster')!;
    expect(video.muted).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.hasAttribute('playsinline')).toBe(true);
    expect(video.getAttribute('src')).toMatch(new RegExp(`^/play-app/builtin/${second.sha256}\\.mp4$`));
    expect(poster.getAttribute('src')).toMatch(new RegExp(`^/play-app/builtin/${second.sha256}\\.jpg$`));
  });

  describe('streamed films', () => {
    const FILM = 'd'.repeat(64);
    const catalog = {
      resolve: (sha: string) =>
        sha === FILM
          ? {
              sha256: FILM, title: 'A Film', kind: 'film' as const, builtin: false, extension: 'mp4' as const,
              mp4: `https://rooms.example/api/catalog/${FILM}.mp4`, poster: `https://rooms.example/api/catalog/${FILM}.jpg`,
              durationMs: 600_000, width: 640, height: 360, recommended: false, tags: [],
              credit: { attribution: 'Jane Doe', license: 'CC-BY-4.0', sourceUrl: 'https://example.org/film' }, entry: null,
            }
          : null,
    };
    const film = (extra: Parameters<typeof setup>[0] = {}) =>
      setup({ snap: { media_sha256: FILM, media_extension: 'mp4', playback: { playing: true, position_ms: 0, rate: 1, loop_start_ms: 0, loop_end_ms: 0, changed_at_ms: 0 } }, media: { assetBase: '/play-app/', catalog, storage: null }, ...extra });
    const fake = (video: HTMLVideoElement, o: { readyState: number }) => {
      Object.defineProperty(video, 'readyState', { value: o.readyState, configurable: true });
      Object.defineProperty(video, 'duration', { value: 600, configurable: true });
      Object.defineProperty(video, 'seeking', { value: false, configurable: true });
      let t = 0;
      Object.defineProperty(video, 'currentTime', { get: () => t, set: (v: number) => void (t = v), configurable: true });
    };

    it('streams_from_the_rooms_service_with_metadata_preload_and_cors', () => {
      const s = film();
      const video = s.root.querySelector('video')!;
      expect(video.getAttribute('src')).toBe(`https://rooms.example/api/catalog/${FILM}.mp4`);
      expect(video.crossOrigin).toBe('anonymous');
      expect(video.preload).toBe('metadata');
      expect(video.poster).toContain(`${FILM}.jpg`);
      expect(video.muted).toBe(true);
    });

    it('offers_sound_off_by_default_for_films_but_not_loops', () => {
      const s = film();
      const sound = s.root.querySelector<HTMLElement>('.po-sound')!;
      expect(sound.hidden).toBe(false);
      expect(s.root.querySelector<HTMLButtonElement>('.po-sound-toggle')!.textContent).toBe('Sound off');
      expect(s.root.querySelector('video')!.muted).toBe(true);
      s.h.destroy();
      const loop = setup();
      expect(loop.root.querySelector<HTMLElement>('.po-sound')!.hidden).toBe(true);
    });

    it('shows_buffering_without_blocking_drags_and_clears_it_when_data_arrives', () => {
      const s = film();
      const video = s.root.querySelector('video')!;
      const note = s.root.querySelector<HTMLElement>('.po-board-buffering')!;
      expect(note.hidden).toBe(true);
      fake(video, { readyState: 2 });
      Object.defineProperty(video, 'paused', { value: false, configurable: true });
      video.dispatchEvent(new Event('waiting'));
      expect(note.hidden).toBe(false);
      const [x, y] = s.at(0);
      s.pointer('pointerdown', 1, x, y);
      s.pointer('pointermove', 1, x + 30, y + 10);
      s.pointer('pointerup', 1, x + 30, y + 10);
      expect(s.drags().map((m) => m.type)).toContain('drag_start');
      Object.defineProperty(video, 'readyState', { value: 4, configurable: true });
      video.dispatchEvent(new Event('canplay'));
      expect(note.hidden).toBe(true);
    });

    it('credits_the_film_in_an_about_panel_with_safe_links', () => {
      const s = film();
      const btn = s.root.querySelector<HTMLButtonElement>('.po-board-about')!;
      expect(btn.hidden).toBe(false);
      btn.click();
      const panel = s.root.querySelector<HTMLElement>('.po-board-credits')!;
      expect(panel.textContent).toContain('A Film');
      expect(panel.textContent).toContain('Jane Doe');
      expect(panel.textContent).toContain('CC-BY-4.0');
      const links = [...panel.querySelectorAll('a')];
      expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://creativecommons.org/licenses/by/4.0/', 'https://example.org/film']);
      for (const a of links) expect(a.getAttribute('rel')).toBe('noopener noreferrer');
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(s.root.querySelector('.po-board-credits')).toBeNull();
    });

    it('the_host_starts_a_never_started_room_once_and_nobody_else_does', () => {
      const started = { playing: false, position_ms: 0, rate: 1, loop_start_ms: 0, loop_end_ms: 0, changed_at_ms: 0 };
      const host = film({ snap: { host_id: 'me', media_sha256: FILM, playback: started, queue: [{ sha256: FILM, extension: 'mp4', title: 'f', width: 640, height: 360, duration_ms: 600_000, available: true, position_ms: 0, loop_start_ms: 0, loop_end_ms: 0, seed_sha256: '', still_sha256: '', owner: '', source: 'curated', auto_released: false }] } });
      expect(host.sent.filter((m) => m.type === 'set_playback')).toEqual([
        { type: 'set_playback', playing: true, position_ms: 0, rate: 1, loop_start_ms: 0, loop_end_ms: 0 },
      ]);
      // A later snapshot of the same never-started room does not send it again.
      host.receive({ type: 'snapshot', snapshot: host.state.snapshot()! });
      expect(host.sent.filter((m) => m.type === 'set_playback')).toHaveLength(1);
      host.h.destroy();
      const guest = film({ snap: { host_id: 'someone-else', playback: started } });
      expect(guest.sent.filter((m) => m.type === 'set_playback')).toEqual([]);
      guest.h.destroy();
      const paused = film({ snap: { host_id: 'me', playback: { ...started, changed_at_ms: 5 } } });
      expect(paused.sent.filter((m) => m.type === 'set_playback')).toEqual([]);
    });

    it('a_hidden_tab_pauses_the_film', () => {
      const s = film();
      const video = s.root.querySelector('video')!;
      let paused = 0;
      Object.defineProperty(video, 'paused', { value: false, configurable: true });
      video.pause = () => void paused++;
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      expect(paused).toBe(1);
      document.dispatchEvent(new Event('visibilitychange'));
    });

    it('an_unknown_picture_toasts_and_hides_the_controls', () => {
      const s = setup({ snap: { media_sha256: 'e'.repeat(64) }, media: { assetBase: '/play-app/', catalog, storage: null } });
      expect(s.root.querySelector<HTMLElement>('.po-board-about')!.hidden).toBe(true);
      expect(s.root.querySelector('.po-board-toast')!.textContent).toContain('not in the catalog');
    });
  });

  it('media_resyncs_when_the_video_drifts', () => {
    const s = setup({ welcomeOver: { server_now_ms: 10_000 }, snap: { playback: { playing: true, position_ms: 0, rate: 1, loop_start_ms: 0, loop_end_ms: 0, changed_at_ms: 10_000 } } });
    const video = s.root.querySelector('video')!;
    Object.defineProperty(video, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(video, 'duration', { value: 8, configurable: true });
    Object.defineProperty(video, 'seeking', { value: false, configurable: true });
    let t = 0;
    Object.defineProperty(video, 'currentTime', { get: () => t, set: (v: number) => void (t = v), configurable: true });
    s.c.advance(2000); // room at 2 s, video stuck at 0
    expect(video.currentTime).toBeCloseTo(2, 1);
  });

  it('select_toggle_makes_touch_taps_select', () => {
    const changes: boolean[] = [];
    const s = setup();
    s.h.onSelectModeChange((on) => changes.push(on));
    const btn = s.root.querySelector<HTMLButtonElement>('.po-board-select')!;
    btn.click();
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(changes).toEqual([true]);
    const [x, y] = s.at(2);
    s.pointer('pointerdown', 1, x, y, { pointerType: 'touch' });
    s.pointer('pointerup', 1, x, y, { pointerType: 'touch' });
    expect([...s.h.selection]).toEqual([2]);
    s.h.setSelectMode(false);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(changes).toEqual([true, false]);
  });

  it('spectators_neither_drag_nor_ping', () => {
    const s = setup({ spectator: true });
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 30, y);
    s.pointer('pointerup', 1, x + 30, y);
    expect(s.drags()).toEqual([]);
    expect(s.sent.filter((m) => m.type === 'cursor')).toEqual([]);
  });

  it('turn_buttons_are_hidden_without_rotation', () => {
    const s = setup();
    const turns = [...s.root.querySelectorAll<HTMLButtonElement>('.po-board-turn')];
    expect(turns).toHaveLength(2);
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 30, y);
    expect(turns.every((b) => b.hidden)).toBe(true); // this room does not turn its pieces
  });

  describe('turned pieces (rotation rooms, protocol v16)', () => {
    const ROT = { difficulty: { rotation: true, no_hints: false } };
    /** Pick up piece 0 (and its group-mate 1) and let the server grant it. */
    const holdGroup = (s: Setup, pointerType = 'mouse') => {
      const [x, y] = s.at(0);
      s.pointer('pointerdown', 1, x, y, { pointerType });
      s.pointer('pointermove', 1, x + 30, y, { pointerType });
      const me = s.state.clientId!;
      s.receive({ type: 'pieces_changed', revision: 5, pieces: s.snap.pieces.slice(0, 2).map((p) => ({ ...p, held_by: me })) });
      return [x + 30, y] as const;
    };
    const grouped = (): Partial<RoomSnapshot> => {
      const p = spreadPieces();
      p[1] = { ...p[1]!, group_id: 0, x: p[0]!.x + 240, y: p[0]!.y };
      return { ...ROT, pieces: p };
    };
    const rotations = (s: Setup) => s.drags().filter((m) => m.type === 'rotate_selection');

    it('turn_buttons_show_once_the_server_grants_the_piece', () => {
      const s = setup({ snap: ROT });
      const [x, y] = s.at(0);
      s.pointer('pointerdown', 1, x, y, { pointerType: 'touch' });
      s.pointer('pointermove', 1, x + 30, y, { pointerType: 'touch' });
      const right = s.root.querySelector<HTMLButtonElement>('.po-board-turn[data-turn="1"]')!;
      // Not before the grant: a refused pickup would answer the turn with "You do not hold ...".
      expect(right.hidden).toBe(true);
      right.click();
      expect(rotations(s)).toEqual([]);
      s.receive({ type: 'pieces_changed', revision: 5, pieces: [{ ...s.snap.pieces[0]!, held_by: s.state.clientId }] });
      expect(right.hidden).toBe(false);
      right.click();
      expect(rotations(s)).toEqual([{ type: 'rotate_selection', anchor_piece_id: 0, quarter_turns: 1 }]);
      s.pointer('pointerup', 1, x + 30, y, { pointerType: 'touch' });
      expect(right.hidden).toBe(true);
    });

    it('a_turn_draws_the_held_group_turned_at_once', () => {
      const s = setup({ snap: grouped() });
      holdGroup(s);
      s.root.querySelector<HTMLButtonElement>('.po-board-turn[data-turn="1"]')!.click();
      const a = s.r.last(0);
      const b = s.r.last(1);
      expect(a[3]).toBe(1);
      expect(b[3]).toBe(1);
      // Piece 1 was one cell (240) to the right of the anchor; clockwise it is one cell below.
      expect(b[1]).toBeCloseTo(a[1], 3);
      expect(b[2]).toBeCloseTo(a[2] + 240, 3);
      // Left turns back.
      s.root.querySelector<HTMLButtonElement>('.po-board-turn[data-turn="-1"]')!.click();
      expect(s.r.last(1)[2]).toBeCloseTo(s.r.last(0)[2], 3);
      expect(rotations(s).map((m) => (m as { quarter_turns: number }).quarter_turns)).toEqual([1, -1]);
    });

    it('keys_E_and_Q_turn_the_held_piece_like_the_desktop', () => {
      const s = setup({ snap: ROT });
      const key = (k: string, target: EventTarget = window) =>
        target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      key('e');
      expect(rotations(s)).toEqual([]); // nothing held
      holdGroup(s);
      key('e');
      key('Q');
      const input = document.createElement('input');
      document.body.append(input);
      key('e', input); // typing in chat does not turn
      expect(rotations(s).map((m) => (m as { quarter_turns: number }).quarter_turns)).toEqual([1, -1]);
    });

    it('the_wheel_turns_a_held_piece_instead_of_zooming', () => {
      const s = setup({ snap: ROT });
      const wheel = (deltaY: number) =>
        s.gl.dispatchEvent(new WheelEvent('wheel', { deltaY, deltaMode: 0, bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
      holdGroup(s);
      const scale = s.h.camera.scale;
      wheel(100); // one notch toward the user: clockwise
      wheel(20);
      wheel(-20); // a trackpad's small deltas add up
      wheel(-60);
      expect(rotations(s).map((m) => (m as { quarter_turns: number }).quarter_turns)).toEqual([1, -1]);
      expect(s.h.camera.scale).toBe(scale);
      // Not holding: the wheel zooms again.
      const [x, y] = s.at(0);
      s.pointer('pointerup', 1, x, y);
      wheel(100);
      expect(s.h.camera.scale).not.toBe(scale);
      expect(rotations(s)).toHaveLength(2);
    });

    it('no_turning_where_the_room_does_not_turn_pieces', () => {
      const s = setup();
      holdGroup(s);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
      expect(rotations(s)).toEqual([]);
    });
  });

  it('destroy_cleans_everything', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const observers: { disconnected: boolean }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      disconnected = false;
      constructor(_cb: ResizeObserverCallback) {
        observers.push(this);
      }
      observe() {}
      disconnect() {
        this.disconnected = true;
      }
    });
    const s = setup({ snap: { stats: { elapsed_ms: 0, running_since_ms: 1, started: true, finished: false, players: [] } } });
    // A live drag, a cursor and a ping in flight.
    const [x, y] = s.at(0);
    s.pointer('pointerdown', 1, x, y);
    s.pointer('pointermove', 1, x + 30, y);
    s.receive({ type: 'cursor', client_id: 'c2', name: 'Bo', x: 700, y: 150 });
    expect(s.c.pending.size).toBeGreaterThan(0);
    s.h.destroy();
    mounted = null;
    // The held piece is let go (drag_end at its origin), the room hears we left the table.
    expect(s.drags().map((m) => m.type)).toEqual(['drag_start', 'move_piece', 'drag_end']);
    expect(s.sent[s.sent.length - 1]).toEqual({ type: 'cursor_hidden' });
    expect(s.r.disposed).toBe(true);
    expect(s.c.pending.size).toBe(0);
    expect(s.c.frames.size).toBe(0);
    expect(observers.length).toBeGreaterThan(0);
    expect(observers.every((o) => o.disconnected)).toBe(true);
    expect(s.root.children).toHaveLength(0);
    const count = (spy: typeof add) => spy.mock.calls.map((c) => c[0]).sort();
    expect(count(remove)).toEqual(expect.arrayContaining(count(add)));
    // No more reactions to the room.
    const n = s.r.calls.length;
    s.receive({ type: 'pieces_changed', revision: 9, pieces: [{ ...s.snap.pieces[1], x: 1, y: 1 }] });
    s.receive({ type: 'ping', client_id: 'x', name: 'Bo', x: 1, y: 1 });
    expect(s.r.calls.length).toBe(n);
    expect(s.c.frames.size).toBe(0);
    vi.unstubAllGlobals();
  });
});
