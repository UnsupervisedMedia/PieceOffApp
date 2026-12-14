// Per-device sound for films: a mute button and a volume slider next to the
// board. Every page load starts muted (browsers refuse unmuted autoplay, and
// iOS only autoplays `muted playsinline`); the player unmutes with the button,
// a user gesture. The volume is remembered on this device. iOS ignores
// `volume` (it is always 1), so the slider is hidden there.
import { h } from './dom';

export const VOLUME_KEY = 'pieceoff.volume';
const DEFAULT_VOLUME = 0.8;

function savedVolume(store: Storage | null): number {
  try {
    const n = Number(store?.getItem(VOLUME_KEY));
    if (store?.getItem(VOLUME_KEY) == null || !Number.isFinite(n)) { return DEFAULT_VOLUME; }
    return Math.min(1, Math.max(0, n));
  } catch {
    return DEFAULT_VOLUME;
  }
}

export class SoundControl {
  readonly el: HTMLElement;
  readonly toggle: HTMLButtonElement;
  readonly slider: HTMLInputElement;
  private hasSound = false;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly store: Storage | null,
  ) {
    this.toggle = h('button', { type: 'button', class: 'btn po-sound-toggle', 'aria-pressed': 'false' }, 'Sound off');
    this.slider = h('input', {
      type: 'range',
      class: 'po-sound-volume',
      min: 0,
      max: 1,
      step: 0.05,
      'aria-label': 'Volume',
    });
    this.slider.value = String(savedVolume(store));
    this.el = h('div', { class: 'po-sound', role: 'group', 'aria-label': 'Sound' }, this.toggle, this.slider);
    this.el.hidden = true;
    this.slider.hidden = !this.volumeSettable();
    this.toggle.addEventListener('click', () => this.setMuted(!this.video.muted));
    this.slider.addEventListener('input', () => {
      const v = Math.min(1, Math.max(0, Number(this.slider.value)));
      this.applyVolume(v);
      try {
        this.store?.setItem(VOLUME_KEY, String(v));
      } catch { /* @preserve storage refused: the volume lasts for this page */ }
      if (v > 0 && this.video.muted) { this.setMuted(false); }
    });
  }

  /** A film has sound; a loop does not, and stays muted and hidden. */
  setHasSound(has: boolean): void {
    this.hasSound = has;
    this.el.hidden = !has;
    if (!has) { this.setMuted(true); }
  }

  private setMuted(muted: boolean): void {
    if (!this.hasSound && !muted) { return; }
    this.video.muted = muted;
    if (!muted) { this.applyVolume(Number(this.slider.value)); }
    this.toggle.setAttribute('aria-pressed', String(!muted));
    this.toggle.textContent = muted ? 'Sound off' : 'Sound on';
  }

  private applyVolume(v: number): void {
    try {
      this.video.volume = v;
    } catch { /* @preserve iOS and some embedded views refuse */ }
  }

  /** Whether this element honours `volume` (iOS Safari pins it to 1). */
  private volumeSettable(): boolean {
    try {
      const before = this.video.volume;
      this.video.volume = before === 0.5 ? 0.25 : 0.5;
      const ok = this.video.volume !== before;
      this.video.volume = before;
      return ok;
    } catch {
      return false;
    }
  }
}
