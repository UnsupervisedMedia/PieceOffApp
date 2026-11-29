import { describe, expect, it } from 'vitest';
import { memoryStorage } from '../app/names';
import { SoundControl, VOLUME_KEY } from './sound';

function video(): HTMLVideoElement {
  const v = document.createElement('video');
  v.muted = true;
  return v;
}

describe('sound control', () => {
  it('starts muted (autoplay policy) and hidden until the picture has sound', () => {
    const v = video();
    const c = new SoundControl(v, memoryStorage());
    expect(v.muted).toBe(true);
    expect(c.el.hidden).toBe(true);
    c.setHasSound(true);
    expect(c.el.hidden).toBe(false);
    expect(c.toggle.getAttribute('aria-pressed')).toBe('false');
    expect(c.toggle.textContent).toBe('Sound off');
  });

  it('unmutes on the button with the saved volume, and mutes again', () => {
    const v = video();
    const store = memoryStorage();
    store.setItem(VOLUME_KEY, '0.4');
    const c = new SoundControl(v, store);
    c.setHasSound(true);
    c.toggle.click();
    expect(v.muted).toBe(false);
    expect(v.volume).toBeCloseTo(0.4);
    expect(c.toggle.getAttribute('aria-pressed')).toBe('true');
    expect(c.toggle.textContent).toBe('Sound on');
    c.toggle.click();
    expect(v.muted).toBe(true);
  });

  it('keeps the volume per device, clamps junk, and the slider unmutes', () => {
    const v = video();
    const store = memoryStorage();
    const c = new SoundControl(v, store);
    c.setHasSound(true);
    c.slider.value = '0.25';
    c.slider.dispatchEvent(new Event('input'));
    expect(v.volume).toBeCloseTo(0.25);
    expect(v.muted).toBe(false);
    expect(store.getItem(VOLUME_KEY)).toBe('0.25');
    store.setItem(VOLUME_KEY, 'loud');
    expect(new SoundControl(video(), store).slider.value).toBe('0.8');
    store.setItem(VOLUME_KEY, '7');
    expect(new SoundControl(video(), store).slider.value).toBe('1');
  });

  it('a muted loop never shows the control and always stays muted', () => {
    const v = video();
    const c = new SoundControl(v, memoryStorage());
    c.setHasSound(true);
    c.toggle.click();
    c.setHasSound(false);
    expect(c.el.hidden).toBe(true);
    expect(v.muted).toBe(true);
  });

  it('hides the slider where the volume cannot be set (iOS) and still toggles mute', () => {
    const v = video();
    Object.defineProperty(v, 'volume', { get: () => 1, set: () => undefined });
    const c = new SoundControl(v, memoryStorage());
    c.setHasSound(true);
    expect(c.slider.hidden).toBe(true);
    c.toggle.click();
    expect(v.muted).toBe(false);
  });

  it('survives storage that refuses to answer', () => {
    const bad = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } } as unknown as Storage;
    const c = new SoundControl(video(), bad);
    c.setHasSound(true);
    c.slider.value = '0.3';
    expect(() => c.slider.dispatchEvent(new Event('input'))).not.toThrow();
  });
});
