/**
 * Browser audio engine (Web Audio API).
 *
 *  - Browsers block autoplay: each device must press "Enable sound", which
 *    creates/resumes the AudioContext inside that user gesture. Permission does
 *    not transfer between devices.
 *  - The projector is the main audio device; phones and the admin console start
 *    muted (per-device preference, persisted locally).
 *  - Server-driven effects (bid slap, SOLD, UNSOLD, intro sting) are played only
 *    for fresh, committed events (see shared/sync.ts). Snapshots are silent.
 *  - Music ducks under stings; overlapping effects are capped; stopAll() silences.
 *  - Background music is not sample-synchronised across devices (documented).
 */
import { useSyncExternalStore } from 'react';
import { DEFAULT_AUDIO_FILES } from '@shared/audio';
import type { AudioSettings, AudioSlot, AudioSlotState } from '@shared/types';
import { AUDIO_SLOTS, DEFAULT_AUDIO } from '@shared/types';
import { getPrefs, setPrefs } from './prefs';

/** Record of sounds actually started on this device (read by browser tests; contains no data). */
const playLog: Array<{ slot: string; at: number }> = [];
if (typeof window !== 'undefined') (window as unknown as { __tsaAudioLog: typeof playLog }).__tsaAudioLog = playLog;

const DUCK_SLOTS: AudioSlot[] = ['PLAYER_INTRO', 'SOLD', 'UNSOLD'];
const MAX_OVERLAP = 4;

function defaultSlots(): Record<AudioSlot, AudioSlotState> {
  return Object.fromEntries(AUDIO_SLOTS.map((s) => [s, { slot: s, url: DEFAULT_AUDIO_FILES[s], isDefault: true, enabled: true, volume: 80 }])) as Record<AudioSlot, AudioSlotState>;
}

export interface AudioUiState {
  unlocked: boolean;
  blocked: boolean;
  muted: boolean;
  volume: number;
  musicPlaying: boolean;
  musicWanted: boolean;
  scope: string;
}

class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private fxGain: GainNode | null = null;
  private buffers = new Map<string, Promise<AudioBuffer | null>>();
  private musicSource: AudioBufferSourceNode | null = null;
  private activeFx: AudioBufferSourceNode[] = [];
  private lastPlay = new Map<AudioSlot, number>();
  private duckUntil = 0;
  private listeners = new Set<() => void>();
  private snapshotState: AudioUiState;
  private slots = defaultSlots();
  private settings: AudioSettings = DEFAULT_AUDIO;
  private scope = 'admin';
  private unlocked = false;
  private blocked = false;
  private musicWanted = false;

  constructor() {
    this.snapshotState = this.computeState();
  }

  private computeState(): AudioUiState {
    const p = getPrefs(this.scope);
    return {
      unlocked: this.unlocked,
      blocked: this.blocked,
      muted: p.muted,
      volume: p.volume,
      musicPlaying: !!this.musicSource,
      musicWanted: this.musicWanted,
      scope: this.scope,
    };
  }

  private notify() {
    this.snapshotState = this.computeState();
    this.listeners.forEach((l) => l());
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getState = () => this.snapshotState;

  setScope(scope: string) {
    if (this.scope === scope) return;
    this.scope = scope;
    this.applyVolumes();
    this.notify();
  }

  configure(audio: AudioSettings & { slots: AudioSlotState[] }) {
    this.settings = { masterVolume: audio.masterVolume, musicVolume: audio.musicVolume, effectsVolume: audio.effectsVolume, duckMusic: audio.duckMusic };
    const prevMusic = this.slots.INTRO_MUSIC.url;
    for (const s of audio.slots) this.slots[s.slot] = s;
    if (this.unlocked) this.preload();
    if (this.musicSource && (prevMusic !== this.slots.INTRO_MUSIC.url || !this.slots.INTRO_MUSIC.enabled)) {
      this.stopMusic();
      if (this.musicWanted) void this.startMusic();
    }
    this.applyVolumes();
  }

  /** Must be called from a user gesture (click/tap). */
  async unlock(): Promise<boolean> {
    try {
      if (!this.ctx) {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.ctx = new Ctx();
        this.master = this.ctx.createGain();
        this.musicGain = this.ctx.createGain();
        this.fxGain = this.ctx.createGain();
        this.musicGain.connect(this.master);
        this.fxGain.connect(this.master);
        this.master.connect(this.ctx.destination);
      }
      await this.ctx.resume();
      // Play one silent frame inside the gesture (needed on iOS Safari).
      const silent = this.ctx.createBuffer(1, 1, 22050);
      const src = this.ctx.createBufferSource();
      src.buffer = silent;
      src.connect(this.ctx.destination);
      src.start(0);
      this.unlocked = this.ctx.state === 'running';
      this.blocked = !this.unlocked;
    } catch {
      this.unlocked = false;
      this.blocked = true;
    }
    if (this.unlocked) {
      if (getPrefs(this.scope).muted) setPrefs(this.scope, { muted: false });
      this.applyVolumes();
      this.preload();
      if (this.musicWanted) void this.startMusic();
    }
    this.notify();
    return this.unlocked;
  }

  private preload() {
    for (const s of Object.values(this.slots)) if (s.enabled) void this.load(s.url);
  }

  private load(url: string): Promise<AudioBuffer | null> {
    if (!this.ctx) return Promise.resolve(null);
    let p = this.buffers.get(url);
    if (!p) {
      const ctx = this.ctx;
      p = fetch(url, { credentials: 'same-origin' })
        .then((r) => {
          if (!r.ok) throw new Error(String(r.status));
          return r.arrayBuffer();
        })
        .then((buf) => ctx.decodeAudioData(buf))
        .catch(() => {
          this.buffers.delete(url);
          return null;
        });
      this.buffers.set(url, p);
    }
    return p;
  }

  private canPlay() {
    return this.unlocked && !!this.ctx && !getPrefs(this.scope).muted && this.ctx.state === 'running';
  }

  private applyVolumes() {
    if (!this.ctx || !this.master || !this.musicGain || !this.fxGain) return;
    const p = getPrefs(this.scope);
    const now = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(p.muted ? 0 : (this.settings.masterVolume / 100) * (p.volume / 100), now, 0.02);
    const ducked = this.settings.duckMusic && performance.now() < this.duckUntil;
    const musicSlot = this.slots.INTRO_MUSIC.volume / 100;
    this.musicGain.gain.setTargetAtTime((this.settings.musicVolume / 100) * musicSlot * (ducked ? 0.25 : 1), now, ducked ? 0.05 : 0.4);
    this.fxGain.gain.setTargetAtTime(this.settings.effectsVolume / 100, now, 0.02);
  }

  private duck(seconds: number) {
    if (!this.settings.duckMusic) return;
    this.duckUntil = performance.now() + seconds * 1000;
    this.applyVolumes();
    setTimeout(() => this.applyVolumes(), seconds * 1000 + 30);
  }

  /** Play an effect slot. Returns false if this device cannot/should not play. */
  play(slot: AudioSlot): boolean {
    const s = this.slots[slot];
    if (!s?.enabled || !this.canPlay() || slot === 'INTRO_MUSIC') return false;
    const now = performance.now();
    if (now - (this.lastPlay.get(slot) ?? 0) < 80) return false;
    this.lastPlay.set(slot, now);
    void this.load(s.url).then((buffer) => {
      if (!buffer || !this.ctx || !this.fxGain) return;
      while (this.activeFx.length >= MAX_OVERLAP) {
        try {
          this.activeFx.shift()?.stop();
        } catch {
          /* already stopped */
        }
      }
      const src = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      gain.gain.value = s.volume / 100;
      src.buffer = buffer;
      src.connect(gain).connect(this.fxGain);
      src.onended = () => {
        this.activeFx = this.activeFx.filter((x) => x !== src);
      };
      this.activeFx.push(src);
      src.start();
      playLog.push({ slot, at: Date.now() });
      if (DUCK_SLOTS.includes(slot)) this.duck(Math.min(buffer.duration, 4));
    });
    return true;
  }

  click() {
    this.play('CLICK');
  }

  setMusicWanted(wanted: boolean) {
    if (this.musicWanted === wanted) return;
    this.musicWanted = wanted;
    if (wanted) void this.startMusic();
    else this.stopMusic();
    this.notify();
  }

  private async startMusic() {
    if (!this.canPlay() || this.musicSource || !this.slots.INTRO_MUSIC.enabled) return;
    const buffer = await this.load(this.slots.INTRO_MUSIC.url);
    if (!buffer || !this.ctx || !this.musicGain || this.musicSource || !this.musicWanted || !this.canPlay()) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(this.musicGain);
    src.start();
    playLog.push({ slot: 'INTRO_MUSIC', at: Date.now() });
    this.musicSource = src;
    this.applyVolumes();
    this.notify();
  }

  private stopMusic() {
    if (this.musicSource) {
      try {
        this.musicSource.stop();
      } catch {
        /* ignore */
      }
      this.musicSource = null;
      this.notify();
    }
  }

  stopAll() {
    this.stopMusic();
    this.musicWanted = false;
    for (const s of this.activeFx) {
      try {
        s.stop();
      } catch {
        /* ignore */
      }
    }
    this.activeFx = [];
    this.notify();
  }

  setMuted(muted: boolean) {
    setPrefs(this.scope, { muted });
    this.applyVolumes();
    if (muted) this.stopMusic();
    else if (this.musicWanted) void this.startMusic();
    this.notify();
  }

  setVolume(volume: number) {
    setPrefs(this.scope, { volume: Math.max(0, Math.min(100, volume)) });
    this.applyVolumes();
    this.notify();
  }

  /** Preview any audio URL (Sound Studio). Unlocks inside the click if needed. */
  async preview(url: string, volume = 80): Promise<boolean> {
    if (!this.unlocked) await this.unlock();
    if (!this.ctx || !this.fxGain || !this.unlocked) return false;
    this.buffers.delete(url);
    const buffer = await this.load(url);
    if (!buffer) return false;
    const src = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    gain.gain.value = volume / 100;
    src.buffer = buffer;
    src.connect(gain).connect(this.ctx.destination);
    src.start();
    setTimeout(() => {
      try {
        src.stop();
      } catch {
        /* ended */
      }
    }, Math.min(buffer.duration, 12) * 1000);
    return true;
  }
}

export const audio = new AudioEngine();

export function useAudioState(): AudioUiState {
  return useSyncExternalStore(audio.subscribe, audio.getState);
}
