import { createAudio, type AudioManager } from '@pillowfort/web-kit/audio';
import { GameSettings } from './types';

export type SfxName =
  | 'tap'
  | 'btn'
  | 'place'
  | 'note'
  | 'erase'
  | 'mistake'
  | 'hint'
  | 'complete';

export class SudokuAudio {
  private mgr: AudioManager;
  private loaded = false;
  private loadingPromise: Promise<void> | null = null;
  private musicEnabled = true;
  private sfxEnabled = true;
  private bgmStarted = false;

  constructor() {
    this.mgr = createAudio({
      bgmVolume: 0.24,
      sfxVolume: 0.65,
      defaultSfxMinGapMs: 35,
    });
  }

  public applySettings(settings: GameSettings): void {
    this.musicEnabled = settings.musicEnabled;
    this.sfxEnabled = settings.sfxEnabled;
    if (!this.musicEnabled) {
      this.mgr.stopBgm(200);
      this.bgmStarted = false;
    } else if (this.loaded && this.mgr.context && !this.bgmStarted) {
      this.startBgm();
    }
  }

  public unlockAndLoad(): void {
    void this.mgr.unlock();
    if (!this.loadingPromise) {
      this.loadingPromise = this.mgr
        .load({
          bgm: 'assets/audio/bgm_calm.mp3',
          tap: 'assets/audio/tap.wav',
          btn: 'assets/audio/btn.wav',
          place: 'assets/audio/place.wav',
          note: 'assets/audio/note.wav',
          erase: 'assets/audio/erase.wav',
          mistake: 'assets/audio/mistake.wav',
          hint: 'assets/audio/hint.wav',
          complete: 'assets/audio/complete.wav',
        })
        .then(() => {
          this.loaded = true;
          if (this.musicEnabled && !this.bgmStarted) {
            this.startBgm();
          }
        })
        .catch(() => {
          // Audio load failure should never block gameplay
        });
    } else if (this.loaded && this.musicEnabled && !this.bgmStarted) {
      this.startBgm();
    }
  }

  private startBgm(): void {
    if (!this.musicEnabled || !this.loaded) return;
    this.bgmStarted = true;
    this.mgr.playBgm('bgm', { loop: true, volume: 0.24, fadeMs: 500 });
  }

  public play(name: SfxName): void {
    if (!this.sfxEnabled) return;
    if (!this.loaded) {
      this.unlockAndLoad();
      return;
    }
    const jitter = name === 'tap' || name === 'note' ? 0.04 : 0.015;
    this.mgr.playSfx(name, { jitter });
  }

  private lastPopAt = 0;

  private ensureSynthBus(): { ctx: AudioContext; bus: AudioNode } | null {
    if (!this.sfxEnabled) return null;
    if (!this.mgr.context || !this.mgr.sfxGain) {
      this.unlockAndLoad();
    }
    const ctx = this.mgr.context;
    const bus = this.mgr.sfxGain;
    if (!ctx || !bus) return null;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    return { ctx, bus };
  }

  private scheduleChimeNote(
    ctx: AudioContext,
    bus: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number
  ): void {
    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const gain = ctx.createGain();
    const overGain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, startTime);

    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(freq * 2, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    overGain.gain.setValueAtTime(0.0001, startTime);
    overGain.gain.linearRampToValueAtTime(peakGain * 0.28, startTime + 0.008);
    overGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration * 0.65);

    osc.connect(gain);
    overtone.connect(overGain);
    overGain.connect(gain);
    gain.connect(bus);

    osc.start(startTime);
    overtone.start(startTime);
    osc.stop(startTime + duration + 0.03);
    overtone.stop(startTime + duration + 0.03);
  }

  public playVictoryFanfare(): void {
    if (!this.sfxEnabled) return;
    const synth = this.ensureSynthBus();
    if (!synth) {
      this.play('complete');
      return;
    }

    const { ctx, bus } = synth;
    const now = ctx.currentTime + 0.015;

    // Bright C-major ascending celebratory fanfare (C5 -> E5 -> G5 -> C6 -> G5 -> C6 chord)
    const melody: Array<{ f: number; t: number; d: number; g: number }> = [
      { f: 523.25, t: 0.0, d: 0.24, g: 0.22 }, // C5
      { f: 659.25, t: 0.09, d: 0.24, g: 0.23 }, // E5
      { f: 783.99, t: 0.18, d: 0.26, g: 0.24 }, // G5
      { f: 1046.5, t: 0.28, d: 0.42, g: 0.28 }, // C6
      { f: 783.99, t: 0.43, d: 0.22, g: 0.19 }, // G5
      // Final triumphant shimmer chord (C5 + E5 + G5 + C6 + E6)
      { f: 523.25, t: 0.54, d: 0.95, g: 0.16 },
      { f: 659.25, t: 0.55, d: 0.95, g: 0.15 },
      { f: 783.99, t: 0.56, d: 0.95, g: 0.16 },
      { f: 1046.5, t: 0.57, d: 1.05, g: 0.24 },
      { f: 1318.51, t: 0.60, d: 0.85, g: 0.14 },
    ];

    for (const n of melody) {
      this.scheduleChimeNote(ctx, bus, n.f, now + n.t, n.d, n.g);
    }

    // Subtle celebratory sparkle shimmer at chord peak
    this.scheduleSparkleWash(ctx, bus, now + 0.54, 0.45, 0.07);
  }

  private scheduleSparkleWash(
    ctx: AudioContext,
    bus: AudioNode,
    startTime: number,
    duration: number,
    peakGain: number
  ): void {
    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / sampleCount, 1.5);
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(5200, startTime);
    filter.Q.setValueAtTime(1.8, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(bus);
    src.start(startTime);
    src.stop(startTime + duration + 0.02);
  }

  public playFireworkPop(intensity = 1): void {
    if (!this.sfxEnabled) return;
    const perfNow = performance.now();
    if (perfNow - this.lastPopAt < 140) return;
    this.lastPopAt = perfNow;

    const synth = this.ensureSynthBus();
    if (!synth) return;

    const { ctx, bus } = synth;
    const now = ctx.currentTime + 0.005;
    const scale = Math.max(0.6, Math.min(1.25, intensity));

    // Soft resonant aerial pop thump
    const thump = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(170 * (0.9 + Math.random() * 0.2), now);
    thump.frequency.exponentialRampToValueAtTime(46, now + 0.11);
    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.linearRampToValueAtTime(0.11 * scale, now + 0.006);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    thump.connect(thumpGain);
    thumpGain.connect(bus);
    thump.start(now);
    thump.stop(now + 0.13);

    // Crisp high-sparkle crackle tail
    const dur = 0.18;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, 2.2);
      const crackle = Math.random() < 0.28 ? 1 : 0.25;
      ch[i] = (Math.random() * 2 - 1) * env * crackle;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(2800 + Math.random() * 1400, now);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.linearRampToValueAtTime(0.08 * scale, now + 0.008);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    noise.connect(hp);
    hp.connect(nGain);
    nGain.connect(bus);
    noise.start(now);
    noise.stop(now + dur + 0.02);
  }
}
