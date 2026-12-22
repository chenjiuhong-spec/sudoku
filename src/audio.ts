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
}
