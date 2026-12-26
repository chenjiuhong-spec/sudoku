(() => {
  // ../opt/pillowfort/web-kit/platform.ts
  var HOST_STORAGE_TIMEOUT_MS = 2e3;
  var timedOutStorages = /* @__PURE__ */ new WeakSet();
  function getPillowfort() {
    return globalThis.pillowfort;
  }
  function callHostStorage(storage, fn) {
    if (timedOutStorages.has(storage)) {
      return Promise.reject(new Error("Host storage timed out"));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        timedOutStorages.add(storage);
        console.warn(
          "[web-kit] host storage timed out; falling back to localStorage for this session."
        );
        reject(new Error("Host storage timed out"));
      }, HOST_STORAGE_TIMEOUT_MS);
      Promise.resolve().then(fn).then(
        (value) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve(value);
          }
        },
        (err) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(err);
          }
        }
      );
    });
  }
  function readLocalStorage(key, defaultValue) {
    try {
      const raw = globalThis.localStorage?.getItem(key);
      if (raw === null || raw === void 0) return defaultValue;
      return JSON.parse(raw);
    } catch {
      return defaultValue;
    }
  }
  function writeLocalStorage(key, value) {
    try {
      if (value === void 0) {
        globalThis.localStorage?.removeItem(key);
        return;
      }
      const serialized = JSON.stringify(value);
      if (serialized !== void 0) {
        globalThis.localStorage?.setItem(key, serialized);
      }
    } catch {
    }
  }
  async function loadState(key, defaultValue) {
    const storage = getPillowfort()?.storage;
    if (storage?.get) {
      try {
        const value = await callHostStorage(
          storage,
          () => storage.get(key, defaultValue)
        );
        return value === null || value === void 0 ? defaultValue : value;
      } catch {
      }
    }
    return readLocalStorage(key, defaultValue);
  }
  async function saveState(key, value) {
    const storage = getPillowfort()?.storage;
    if (storage?.set) {
      try {
        return await callHostStorage(storage, () => storage.set(key, value));
      } catch {
      }
    }
    writeLocalStorage(key, value);
    return value;
  }

  // ../opt/pillowfort/web-kit/audio.ts
  function clamp01(v) {
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
  }
  async function readSavedMute(key) {
    const val = await loadState(key, null);
    return typeof val === "boolean" ? val : null;
  }
  function writeSavedMute(key, muted) {
    void saveState(key, muted);
  }
  function createAudio(options = {}) {
    let bgmVolume = clamp01(options.bgmVolume ?? 0.5);
    let sfxVolume = clamp01(options.sfxVolume ?? 0.8);
    let muted = Boolean(options.muted ?? false);
    const muteStorageKey = options.muteStorageKey;
    const defaultSfxMinGapMs = Math.max(0, options.defaultSfxMinGapMs ?? 40);
    const now = options.now ?? (() => performance.now());
    let ctx = null;
    let masterGain = null;
    let bgmGain = null;
    let sfxGain = null;
    let disposed = false;
    let muteExplicitlySet = false;
    const rawBytes = /* @__PURE__ */ new Map();
    const decoded = /* @__PURE__ */ new Map();
    const pendingLoads = /* @__PURE__ */ new Map();
    const registeredKeys = /* @__PURE__ */ new Set();
    const pendingDecodes = /* @__PURE__ */ new Map();
    const lastSfxAt = /* @__PURE__ */ new Map();
    let currentBgm = null;
    let pendingBgm = null;
    let loadingBgmKey = null;
    let bgmGeneration = 0;
    if (muteStorageKey) {
      void readSavedMute(muteStorageKey).then((saved) => {
        if (!disposed && !muteExplicitlySet && saved !== null) {
          muted = saved;
          syncGains();
        }
      });
    }
    function syncGains() {
      if (masterGain) masterGain.gain.value = muted ? 0 : 1;
      if (bgmGain) bgmGain.gain.value = bgmVolume;
      if (sfxGain) sfxGain.gain.value = sfxVolume;
    }
    function ensureContext() {
      if (disposed) return null;
      if (ctx) return ctx;
      const ctor = options.createContext ?? (() => {
        const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
        if (!AudioCtx) throw new Error("AudioContext unavailable");
        return new AudioCtx();
      });
      try {
        ctx = ctor();
        masterGain = ctx.createGain();
        bgmGain = ctx.createGain();
        sfxGain = ctx.createGain();
        bgmGain.connect(masterGain);
        sfxGain.connect(masterGain);
        masterGain.connect(ctx.destination);
        syncGains();
        return ctx;
      } catch {
        ctx = null;
        return null;
      }
    }
    async function fetchBytes(url) {
      try {
        const res = await fetch(String(url));
        if (!res.ok) return null;
        return await res.arrayBuffer();
      } catch {
        return null;
      }
    }
    async function resolveBuffer(keyOrUrl) {
      if (disposed) return null;
      const cached = decoded.get(keyOrUrl);
      if (cached) return cached;
      const inflight = pendingDecodes.get(keyOrUrl);
      if (inflight) return inflight;
      const task = (async () => {
        try {
          const pendingLoad = pendingLoads.get(keyOrUrl);
          if (pendingLoad) {
            await pendingLoad;
            if (disposed) return null;
            const afterLoad = decoded.get(keyOrUrl);
            if (afterLoad) return afterLoad;
          }
          const audioCtx = ensureContext();
          if (!audioCtx) return null;
          let bytes = rawBytes.get(keyOrUrl);
          if (!bytes) {
            if (registeredKeys.has(keyOrUrl)) return null;
            const fetched = await fetchBytes(keyOrUrl);
            if (!fetched || disposed) return null;
            bytes = fetched;
          }
          const buf = await audioCtx.decodeAudioData(bytes.slice(0));
          if (disposed) return null;
          rawBytes.delete(keyOrUrl);
          decoded.set(keyOrUrl, buf);
          return buf;
        } catch {
          rawBytes.delete(keyOrUrl);
          return null;
        } finally {
          pendingDecodes.delete(keyOrUrl);
        }
      })();
      pendingDecodes.set(keyOrUrl, task);
      return task;
    }
    function stopBgm(fadeMs = 0) {
      bgmGeneration++;
      pendingBgm = null;
      loadingBgmKey = null;
      if (!currentBgm) return;
      const active = currentBgm;
      currentBgm = null;
      try {
        if (fadeMs > 0 && ctx && active.gain.gain.linearRampToValueAtTime) {
          const t = ctx.currentTime;
          active.gain.gain.cancelScheduledValues?.(t);
          active.gain.gain.setValueAtTime?.(active.gain.gain.value, t);
          active.gain.gain.linearRampToValueAtTime(0, t + fadeMs / 1e3);
          active.source.stop(t + fadeMs / 1e3);
        } else {
          active.source.stop();
        }
      } catch {
      }
    }
    function startBgmNow(key, opts, gen) {
      loadingBgmKey = key;
      void resolveBuffer(key).then((buffer) => {
        if (gen === bgmGeneration && loadingBgmKey === key) {
          loadingBgmKey = null;
        }
        if (disposed || gen !== bgmGeneration || !buffer || !ctx || !bgmGain) {
          return;
        }
        if (ctx.state === "suspended") {
          pendingBgm = { key, opts };
          return;
        }
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        const targetVol = clamp01(opts.volume ?? 1);
        source.buffer = buffer;
        source.loop = opts.loop ?? true;
        source.connect(gain);
        gain.connect(bgmGain);
        const fadeMs = Math.max(0, opts.fadeMs ?? 0);
        if (fadeMs > 0 && gain.gain.linearRampToValueAtTime) {
          const t = ctx.currentTime;
          gain.gain.setValueAtTime?.(0, t);
          gain.gain.linearRampToValueAtTime(targetVol, t + fadeMs / 1e3);
        } else {
          gain.gain.value = targetVol;
        }
        source.onended = () => {
          if (currentBgm?.source === source) {
            currentBgm = null;
          }
        };
        source.start();
        currentBgm = { key, source, gain };
      });
    }
    function playBgm(keyOrUrl, opts = {}) {
      if (disposed) return;
      if (currentBgm?.key === keyOrUrl || loadingBgmKey === keyOrUrl) return;
      stopBgm(opts.fadeMs ?? 0);
      const gen = ++bgmGeneration;
      const audioCtx = ensureContext();
      if (!audioCtx || audioCtx.state === "suspended") {
        pendingBgm = { key: keyOrUrl, opts };
        return;
      }
      startBgmNow(keyOrUrl, opts, gen);
    }
    async function unlock() {
      if (disposed) return;
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      if (audioCtx.state === "suspended") {
        try {
          await audioCtx.resume();
        } catch {
          return;
        }
      }
      if (audioCtx.state === "running") {
        abort.abort();
        if (pendingBgm && !disposed) {
          const { key, opts } = pendingBgm;
          pendingBgm = null;
          startBgmNow(key, opts, bgmGeneration);
        }
      }
    }
    const abort = new AbortController();
    const win = globalThis.window;
    if (win?.addEventListener) {
      const onGesture = () => {
        void unlock();
      };
      win.addEventListener("pointerdown", onGesture, { signal: abort.signal });
      win.addEventListener("keydown", onGesture, { signal: abort.signal });
    }
    return {
      get context() {
        return ctx;
      },
      get bgmGain() {
        return bgmGain;
      },
      get sfxGain() {
        return sfxGain;
      },
      unlock,
      async load(tracks) {
        if (disposed) return { loaded: [], failed: Object.keys(tracks) };
        const loaded = [];
        const failed = [];
        await Promise.all(
          Object.entries(tracks).map(([key, url]) => {
            registeredKeys.add(key);
            const task = (async () => {
              const bytes = await fetchBytes(url);
              if (!bytes || disposed) {
                failed.push(key);
                return;
              }
              if (ctx) {
                try {
                  const buf = await ctx.decodeAudioData(bytes.slice(0));
                  if (disposed) {
                    failed.push(key);
                    return;
                  }
                  decoded.set(key, buf);
                  loaded.push(key);
                  return;
                } catch {
                  failed.push(key);
                  return;
                }
              }
              rawBytes.set(key, bytes);
              loaded.push(key);
            })();
            const tracked = task.finally(() => {
              if (pendingLoads.get(key) === tracked) {
                pendingLoads.delete(key);
              }
            });
            pendingLoads.set(key, tracked);
            return tracked;
          })
        );
        return { loaded, failed };
      },
      playBgm,
      stopBgm,
      playSfx(keyOrUrl, opts = {}) {
        if (disposed || muted) return;
        const audioCtx = ensureContext();
        if (!audioCtx || audioCtx.state === "suspended" || !sfxGain) return;
        const minGap = opts.minGapMs ?? defaultSfxMinGapMs;
        const t = now();
        const prev = lastSfxAt.get(keyOrUrl);
        if (minGap > 0 && prev !== void 0 && t - prev < minGap) return;
        lastSfxAt.set(keyOrUrl, t);
        void resolveBuffer(keyOrUrl).then((buffer) => {
          if (disposed || muted || !buffer || !ctx || !sfxGain) return;
          const source = ctx.createBufferSource();
          const gain = ctx.createGain();
          source.buffer = buffer;
          const baseRate = opts.rate ?? 1;
          const jitter = opts.jitter ?? 0;
          if (source.playbackRate) {
            source.playbackRate.value = jitter > 0 ? Math.max(0.25, baseRate + (Math.random() * 2 - 1) * jitter) : baseRate;
          }
          gain.gain.value = clamp01(opts.volume ?? 1);
          source.connect(gain);
          gain.connect(sfxGain);
          source.start();
        });
      },
      setMuted(next) {
        muteExplicitlySet = true;
        muted = Boolean(next);
        syncGains();
        if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
      },
      toggleMute() {
        muteExplicitlySet = true;
        muted = !muted;
        syncGains();
        if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
        return muted;
      },
      isMuted: () => muted,
      setBgmVolume(volume) {
        bgmVolume = clamp01(volume);
        syncGains();
      },
      setSfxVolume(volume) {
        sfxVolume = clamp01(volume);
        syncGains();
      },
      dispose() {
        disposed = true;
        stopBgm();
        abort.abort();
        const toClose = ctx;
        ctx = null;
        masterGain = null;
        bgmGain = null;
        sfxGain = null;
        void toClose?.close?.().catch(() => {
        });
      }
    };
  }

  // src/audio.ts
  var SudokuAudio = class {
    mgr;
    loaded = false;
    loadingPromise = null;
    musicEnabled = true;
    sfxEnabled = true;
    bgmStarted = false;
    constructor() {
      this.mgr = createAudio({
        bgmVolume: 0.24,
        sfxVolume: 0.65,
        defaultSfxMinGapMs: 35
      });
    }
    applySettings(settings) {
      this.musicEnabled = settings.musicEnabled;
      this.sfxEnabled = settings.sfxEnabled;
      if (!this.musicEnabled) {
        this.mgr.stopBgm(200);
        this.bgmStarted = false;
      } else if (this.loaded && this.mgr.context && !this.bgmStarted) {
        this.startBgm();
      }
    }
    unlockAndLoad() {
      void this.mgr.unlock();
      if (!this.loadingPromise) {
        this.loadingPromise = this.mgr.load({
          bgm: "assets/audio/bgm_calm.mp3",
          tap: "assets/audio/tap.wav",
          btn: "assets/audio/btn.wav",
          place: "assets/audio/place.wav",
          note: "assets/audio/note.wav",
          erase: "assets/audio/erase.wav",
          mistake: "assets/audio/mistake.wav",
          hint: "assets/audio/hint.wav",
          complete: "assets/audio/complete.wav"
        }).then(() => {
          this.loaded = true;
          if (this.musicEnabled && !this.bgmStarted) {
            this.startBgm();
          }
        }).catch(() => {
        });
      } else if (this.loaded && this.musicEnabled && !this.bgmStarted) {
        this.startBgm();
      }
    }
    startBgm() {
      if (!this.musicEnabled || !this.loaded) return;
      this.bgmStarted = true;
      this.mgr.playBgm("bgm", { loop: true, volume: 0.24, fadeMs: 500 });
    }
    play(name) {
      if (!this.sfxEnabled) return;
      if (!this.loaded) {
        this.unlockAndLoad();
        return;
      }
      const jitter = name === "tap" || name === "note" ? 0.04 : 0.015;
      this.mgr.playSfx(name, { jitter });
    }
    lastPopAt = 0;
    ensureSynthBus() {
      if (!this.sfxEnabled) return null;
      if (!this.mgr.context || !this.mgr.sfxGain) {
        this.unlockAndLoad();
      }
      const ctx = this.mgr.context;
      const bus = this.mgr.sfxGain;
      if (!ctx || !bus) return null;
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {
        });
      }
      return { ctx, bus };
    }
    scheduleChimeNote(ctx, bus, freq, startTime, duration, peakGain) {
      const osc = ctx.createOscillator();
      const overtone = ctx.createOscillator();
      const gain = ctx.createGain();
      const overGain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, startTime);
      overtone.type = "sine";
      overtone.frequency.setValueAtTime(freq * 2, startTime);
      gain.gain.setValueAtTime(1e-4, startTime);
      gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
      gain.gain.exponentialRampToValueAtTime(1e-4, startTime + duration);
      overGain.gain.setValueAtTime(1e-4, startTime);
      overGain.gain.linearRampToValueAtTime(peakGain * 0.28, startTime + 8e-3);
      overGain.gain.exponentialRampToValueAtTime(1e-4, startTime + duration * 0.65);
      osc.connect(gain);
      overtone.connect(overGain);
      overGain.connect(gain);
      gain.connect(bus);
      osc.start(startTime);
      overtone.start(startTime);
      osc.stop(startTime + duration + 0.03);
      overtone.stop(startTime + duration + 0.03);
    }
    playVictoryFanfare() {
      if (!this.sfxEnabled) return;
      const synth = this.ensureSynthBus();
      if (!synth) {
        this.play("complete");
        return;
      }
      const { ctx, bus } = synth;
      const now = ctx.currentTime + 0.015;
      const melody = [
        { f: 523.25, t: 0, d: 0.24, g: 0.22 },
        // C5
        { f: 659.25, t: 0.09, d: 0.24, g: 0.23 },
        // E5
        { f: 783.99, t: 0.18, d: 0.26, g: 0.24 },
        // G5
        { f: 1046.5, t: 0.28, d: 0.42, g: 0.28 },
        // C6
        { f: 783.99, t: 0.43, d: 0.22, g: 0.19 },
        // G5
        // Final triumphant shimmer chord (C5 + E5 + G5 + C6 + E6)
        { f: 523.25, t: 0.54, d: 0.95, g: 0.16 },
        { f: 659.25, t: 0.55, d: 0.95, g: 0.15 },
        { f: 783.99, t: 0.56, d: 0.95, g: 0.16 },
        { f: 1046.5, t: 0.57, d: 1.05, g: 0.24 },
        { f: 1318.51, t: 0.6, d: 0.85, g: 0.14 }
      ];
      for (const n of melody) {
        this.scheduleChimeNote(ctx, bus, n.f, now + n.t, n.d, n.g);
      }
      this.scheduleSparkleWash(ctx, bus, now + 0.54, 0.45, 0.07);
    }
    scheduleSparkleWash(ctx, bus, startTime, duration, peakGain) {
      const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
      const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / sampleCount, 1.5);
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(5200, startTime);
      filter.Q.setValueAtTime(1.8, startTime);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(1e-4, startTime);
      gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.04);
      gain.gain.exponentialRampToValueAtTime(1e-4, startTime + duration);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(bus);
      src.start(startTime);
      src.stop(startTime + duration + 0.02);
    }
    playFireworkPop(intensity = 1) {
      if (!this.sfxEnabled) return;
      const perfNow = performance.now();
      if (perfNow - this.lastPopAt < 140) return;
      this.lastPopAt = perfNow;
      const synth = this.ensureSynthBus();
      if (!synth) return;
      const { ctx, bus } = synth;
      const now = ctx.currentTime + 5e-3;
      const scale = Math.max(0.6, Math.min(1.25, intensity));
      const thump = ctx.createOscillator();
      const thumpGain = ctx.createGain();
      thump.type = "sine";
      thump.frequency.setValueAtTime(170 * (0.9 + Math.random() * 0.2), now);
      thump.frequency.exponentialRampToValueAtTime(46, now + 0.11);
      thumpGain.gain.setValueAtTime(1e-4, now);
      thumpGain.gain.linearRampToValueAtTime(0.11 * scale, now + 6e-3);
      thumpGain.gain.exponentialRampToValueAtTime(1e-4, now + 0.12);
      thump.connect(thumpGain);
      thumpGain.connect(bus);
      thump.start(now);
      thump.stop(now + 0.13);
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
      hp.type = "highpass";
      hp.frequency.setValueAtTime(2800 + Math.random() * 1400, now);
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(1e-4, now);
      nGain.gain.linearRampToValueAtTime(0.08 * scale, now + 8e-3);
      nGain.gain.exponentialRampToValueAtTime(1e-4, now + dur);
      noise.connect(hp);
      hp.connect(nGain);
      nGain.connect(bus);
      noise.start(now);
      noise.stop(now + dur + 0.02);
    }
  };

  // src/types.ts
  var VARIANTS = [
    {
      id: "classic",
      name: "Classic Sudoku",
      shortName: "Classic",
      tagline: "4\xD74 to 16\xD716 grids",
      ruleSummary: "Every row, column, and box contains each symbol once.",
      supportsSizes: true,
      defaultSize: 9,
      scoreMultiplier: 1
    },
    {
      id: "killer",
      name: "Killer Sudoku",
      shortName: "Killer",
      tagline: "9\xD79 Sum Cages",
      ruleSummary: "Digits inside each dashed cage cannot repeat and must sum to the corner clue.",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 1.45
    },
    {
      id: "jigsaw",
      name: "Jigsaw Sudoku",
      shortName: "Jigsaw",
      tagline: "9\xD79 Irregular Regions",
      ruleSummary: "Standard 3\xD73 boxes are replaced by 9 irregular connected regions.",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 1.35
    },
    {
      id: "consecutive",
      name: "Consecutive Sudoku",
      shortName: "Consecutive",
      tagline: "9\xD79 Adjacent \xB11 Bars",
      ruleSummary: "Bars mark all orthogonally adjacent cells whose digits differ by 1.",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 1.35
    },
    {
      id: "nonconsecutive",
      name: "Non-Consecutive",
      shortName: "Non-Consec",
      tagline: "9\xD79 No Adjacent \xB11",
      ruleSummary: "No two orthogonally adjacent cells may contain consecutive digits.",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 1.4
    },
    {
      id: "window",
      name: "Window (Hyper)",
      shortName: "Window",
      tagline: "9\xD79 + 4 Inner Windows",
      ruleSummary: "The 4 shaded overlapping 3\xD73 inner windows must also contain 1\u20139.",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 1.35
    },
    {
      id: "skyscraper",
      name: "Skyscraper Sudoku",
      shortName: "Skyscraper",
      tagline: "6\xD76 Visibility Clues",
      ruleSummary: "Outer numbers tell how many taller digits are visible from that edge.",
      supportsSizes: false,
      defaultSize: 6,
      scoreMultiplier: 1.3
    },
    {
      id: "arrow",
      name: "Arrow Sudoku",
      shortName: "Arrow",
      tagline: "9\xD79 Sum Arrows",
      ruleSummary: "Digits along each arrow shaft must add up to the digit in its circle.",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 1.4
    },
    {
      id: "diagonal",
      name: "Diagonal (X-Sudoku)",
      shortName: "Diagonal",
      tagline: "9\xD79 + Both Diagonals",
      ruleSummary: "Both main X-diagonals must also contain digits 1\u20139.",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 1.25
    },
    {
      id: "oddeven",
      name: "Odd-Even Sudoku",
      shortName: "Odd-Even",
      tagline: "9\xD79 Parity Markers",
      ruleSummary: "Circles hold odd digits (1,3,5,7,9); squares hold even (2,4,6,8).",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 1.2
    },
    {
      id: "samurai",
      name: "Samurai Sudoku",
      shortName: "Samurai",
      tagline: "5 Overlapping 9\xD79 Grids",
      ruleSummary: "Five 9\xD79 grids share four 3\xD73 corner boxes. Pinch/buttons to zoom.",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 2.2
    },
    {
      id: "cubenet",
      name: "Cube Net 3D Sudoku",
      shortName: "Cube Net",
      tagline: "6-Face Unfolded Cube",
      ruleSummary: "Each 3\xD73 face holds 1\u20139; rows and columns wrap across adjacent faces.",
      supportsSizes: false,
      defaultSize: 9,
      scoreMultiplier: 1.6
    }
  ];
  var GRID_SIZES = [
    {
      size: 4,
      label: "4\xD74 Mini",
      boxRows: 2,
      boxCols: 2,
      symbolsDesc: "1 \u2013 4",
      scoreMultiplier: 0.6,
      parSeconds: { easy: 45, medium: 75, hard: 110, expert: 150 }
    },
    {
      size: 6,
      label: "6\xD76 Swift",
      boxRows: 2,
      boxCols: 3,
      symbolsDesc: "1 \u2013 6",
      scoreMultiplier: 0.85,
      parSeconds: { easy: 120, medium: 180, hard: 260, expert: 360 }
    },
    {
      size: 9,
      label: "9\xD79 Standard",
      boxRows: 3,
      boxCols: 3,
      symbolsDesc: "1 \u2013 9",
      scoreMultiplier: 1,
      parSeconds: { easy: 300, medium: 480, hard: 720, expert: 1020 }
    },
    {
      size: 12,
      label: "12\xD712 Grand",
      boxRows: 3,
      boxCols: 4,
      symbolsDesc: "1\u20139, A\u2013C",
      scoreMultiplier: 1.6,
      parSeconds: { easy: 600, medium: 900, hard: 1200, expert: 1650 }
    },
    {
      size: 16,
      label: "16\xD716 Master",
      boxRows: 4,
      boxCols: 4,
      symbolsDesc: "1\u20139, A\u2013G",
      scoreMultiplier: 2.4,
      parSeconds: { easy: 960, medium: 1400, hard: 1800, expert: 2400 }
    }
  ];
  var DIFFICULTIES = [
    {
      id: "easy",
      name: "Easy",
      multiplier: 1,
      tagline: "Relaxed logic \xB7 Generous clues",
      clueRatio: 0.56
    },
    {
      id: "medium",
      name: "Medium",
      multiplier: 2,
      tagline: "Balanced challenge \xB7 2\xD7 Score",
      clueRatio: 0.44
    },
    {
      id: "hard",
      name: "Hard",
      multiplier: 3,
      tagline: "Deep deduction \xB7 3\xD7 Score",
      clueRatio: 0.34
    },
    {
      id: "expert",
      name: "Expert",
      multiplier: 5,
      tagline: "Extreme deduction \xB7 5\xD7 Score",
      clueRatio: 0.25
    }
  ];
  var SYMBOLS = "123456789ABCDEFG";
  function digitToSymbol(val) {
    if (val < 1 || val > SYMBOLS.length) return "";
    return SYMBOLS[val - 1];
  }
  function getVariantConfig(id) {
    return VARIANTS.find((v) => v.id === id) ?? VARIANTS[0];
  }
  function getGridSizeConfig(size) {
    return GRID_SIZES.find((g) => g.size === size) ?? GRID_SIZES[2];
  }
  function getDifficultyConfig(id) {
    return DIFFICULTIES.find((d) => d.id === id) ?? DIFFICULTIES[0];
  }
  function formatTime(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  // src/i18n.ts
  var TRANSLATIONS = {
    en: {
      appTitle: "Sudoku Logic Arena",
      appSubtitle: "Choose a puzzle mode or jump right in",
      leaderboard: "Leaderboard",
      toggleSound: "Toggle Sound",
      featuredMode: "FEATURED MODE",
      featuredDesc: "Classic 9\xD79 \xB7 Easy",
      startGame: "Start Game",
      selectVariantHeading: "Select Sudoku Variant",
      bestPrefix: "Best:",
      variantsBack: "Variants",
      gridSizeBack: "Grid Size",
      back: "Back",
      step2of3: "Step 2 of 3",
      step3of3: "Step 3 of 3",
      step2of2: "Step 2 of 2",
      selectGridSize: "Select Grid Size",
      selectGridSizeDesc: "Classic Sudoku \xB7 Larger grids award higher score multipliers",
      selectDifficulty: "Select Difficulty",
      best: "Best",
      score: "Score",
      mistakes: "Mistakes",
      undo: "Undo",
      erase: "Erase",
      notes: "Notes",
      notesOn: "ON",
      notesOff: "OFF",
      hint: "Hint",
      pausedOverlay: "PAUSED",
      localArena: "Local Arena",
      globalArena: "Global Arena",
      lbTabGlobal: "Global",
      lbTabLocal: "Local",
      lbSubtitle: "Accumulated scores per variant \xB7 All difficulties combined",
      lbGlobalSubtitle: "Top 50 global players per variant \xB7 Cumulative score",
      allModes: "All Modes",
      allDifficulties: "All Difficulties",
      lbEmpty: "No scores recorded for this variant yet. Solve a puzzle to claim #1!",
      lbGlobalEmpty: "No global scores for this variant yet. Solve a puzzle to claim #1!",
      lbLoading: "Loading global rankings...",
      lbOfflineTitle: "Global leaderboard unavailable",
      lbOfflineDesc: "Unable to reach the server right now. Check your connection or view local rankings.",
      lbCspTitle: "Blocked by preview security policy (CSP)",
      lbCspDesc: "This sandboxed preview blocks outbound requests to external servers. Global rankings will connect automatically when hosted standalone; view local rankings here.",
      lbRetry: "Retry",
      lbSwitchLocal: "View Local Rankings",
      lbYouBadge: "YOU",
      lbGlobalSyncedSuffix: "\xB7 Synced globally",
      gamePaused: "Game Paused",
      resume: "Resume",
      restartPuzzle: "Restart Puzzle",
      changeMode: "Change Mode",
      settings: "Settings",
      playerNameLabel: "Player Name",
      playerNamePlaceholder: "Player-XXXX",
      languageLabel: "Language",
      bgMusic: "Background Music",
      sfx: "Sound Effects",
      autoClearNotes: "Auto-Clear Notes",
      highlightSame: "Highlight Matching Digits",
      done: "Done",
      puzzleSolved: "Puzzle Solved!",
      mistakeLimit: "Mistake Limit Reached",
      basePlacement: "Base Score",
      timeBonus: "Time Bonus",
      accuracyBonus: "Accuracy Bonus",
      diffMultiplier: "Difficulty Multiplier",
      finalScore: "Final Score",
      progress: "Progress",
      scoreSoFar: "Score So Far",
      arcadeNickname: "Arcade Nickname",
      nicknamePlaceholder: "Player-XXXX",
      save: "Save",
      saved: "Saved",
      savedToLb: "Saved to Leaderboard!",
      secondChance: "Second Chance (+1 Life)",
      newPuzzle: "New Puzzle",
      viewLeaderboard: "View Leaderboard",
      mainMenu: "Main Menu",
      zoomFit: "Fit",
      samuraiHint: "Drag to pan \xB7 Use +/- to zoom",
      cubeFaces: { U: "TOP", L: "LEFT", F: "FRONT", R: "RIGHT", B: "BACK", D: "BOT" },
      variants: {
        classic: {
          name: "Classic Sudoku",
          shortName: "Classic",
          tagline: "4\xD74 to 16\xD716 grids",
          ruleSummary: "Every row, column, and box contains each symbol once.",
          legendHtml: "",
          sizeTag: "9\xD79"
        },
        killer: {
          name: "Killer Sudoku",
          shortName: "Killer",
          tagline: "9\xD79 Sum Cages",
          ruleSummary: "Digits inside each dashed cage cannot repeat and must sum to the corner clue.",
          legendHtml: "<span><strong>Killer:</strong> Dashed cages must sum to corner totals with no repeats</span>",
          sizeTag: "9\xD79"
        },
        jigsaw: {
          name: "Jigsaw Sudoku",
          shortName: "Jigsaw",
          tagline: "9\xD79 Irregular Regions",
          ruleSummary: "Standard 3\xD73 boxes are replaced by 9 irregular connected 9-cell regions.",
          legendHtml: "<span><strong>Jigsaw:</strong> Each bold colored region must contain digits 1\u20139</span>",
          sizeTag: "9\xD79"
        },
        consecutive: {
          name: "Consecutive Sudoku",
          shortName: "Consecutive",
          tagline: "9\xD79 Adjacent \xB11 Bars",
          ruleSummary: "White bars mark all adjacent pairs that differ by 1; unmarked pairs cannot.",
          legendHtml: '<span><span class="legend-swatch legend-bar"></span>Bar = adjacent digits differ by 1</span>',
          sizeTag: "9\xD79"
        },
        nonconsecutive: {
          name: "Non-Consecutive",
          shortName: "Non-Consec",
          tagline: "9\xD79 No Adjacent \xB11",
          ruleSummary: "No two orthogonally adjacent cells may contain consecutive digits (difference \u2260 1).",
          legendHtml: "<span><strong>Non-Consecutive:</strong> Orthogonally adjacent cells can never differ by 1</span>",
          sizeTag: "9\xD79"
        },
        window: {
          name: "Window (Hyper)",
          shortName: "Window",
          tagline: "9\xD79 + 4 Inner Windows",
          ruleSummary: "The 4 shaded overlapping 3\xD73 inner windows must also contain digits 1\u20139.",
          legendHtml: '<span><span class="legend-swatch legend-window"></span>Each shaded 3\xD73 window also uses 1\u20139</span>',
          sizeTag: "9\xD79"
        },
        skyscraper: {
          name: "Skyscraper Sudoku",
          shortName: "Skyscraper",
          tagline: "6\xD76 Visibility Clues",
          ruleSummary: 'Outer clues count how many taller "skyscrapers" are visible from that side.',
          legendHtml: "<span><strong>Skyscraper:</strong> Outer numbers count visible taller digits along each line</span>",
          sizeTag: "6\xD76"
        },
        arrow: {
          name: "Arrow Sudoku",
          shortName: "Arrow",
          tagline: "9\xD79 Sum Arrows",
          ruleSummary: "Digits along each arrow shaft must sum to the digit in its connected circle.",
          legendHtml: "<span><strong>Arrow:</strong> Digits along each arrow shaft sum to its circle</span>",
          sizeTag: "9\xD79"
        },
        diagonal: {
          name: "Diagonal (X-Sudoku)",
          shortName: "Diagonal",
          tagline: "9\xD79 + Both Diagonals",
          ruleSummary: "Both main X-diagonals must also contain digits 1\u20139.",
          legendHtml: "<span><strong>X-Sudoku:</strong> Both shaded diagonals also use 1\u20139</span>",
          sizeTag: "9\xD79"
        },
        oddeven: {
          name: "Odd-Even Sudoku",
          shortName: "Odd-Even",
          tagline: "9\xD79 Parity Markers",
          ruleSummary: "Circles hold odd digits (1,3,5,7,9); squares hold even (2,4,6,8).",
          legendHtml: '<span><span class="legend-swatch legend-circle"></span>Odd (1,3,5,7,9)</span><span><span class="legend-swatch legend-square"></span>Even (2,4,6,8)</span>',
          sizeTag: "9\xD79"
        },
        samurai: {
          name: "Samurai Sudoku",
          shortName: "Samurai",
          tagline: "5 Overlapping 9\xD79 Grids",
          ruleSummary: "Five 9\xD79 grids share four 3\xD73 corner boxes. Overlap boxes obey both grids.",
          legendHtml: "<span><strong>Samurai:</strong> 5 linked 9\xD79 grids \xB7 Drag to pan, +/- to zoom</span>",
          sizeTag: "5\xD79\xD79"
        },
        cubenet: {
          name: "Cube Net 3D Sudoku",
          shortName: "Cube Net",
          tagline: "6-Face Unfolded Cube",
          ruleSummary: "Each 3\xD73 face holds 1\u20139; rows & columns wrap onto adjacent faces with no repeats.",
          legendHtml: "<span><strong>Cube Net:</strong> Each 3\xD73 face has 1\u20139 \xB7 Colored edges fold together in 3D</span>",
          sizeTag: "6\xD73\xD73"
        }
      },
      sizes: {
        4: { label: "4\xD74 Mini", sub: "2\xD72 boxes \xB7 1 \u2013 4" },
        6: { label: "6\xD76 Swift", sub: "2\xD73 boxes \xB7 1 \u2013 6" },
        9: { label: "9\xD79 Standard", sub: "3\xD73 boxes \xB7 1 \u2013 9" },
        12: { label: "12\xD712 Grand", sub: "3\xD74 boxes \xB7 1\u20139, A\u2013C" },
        16: { label: "16\xD716 Master", sub: "4\xD74 boxes \xB7 1\u20139, A\u2013G" }
      },
      difficulties: {
        easy: { name: "Easy", tagline: "Relaxed logic \xB7 Generous clues", pointsBadge: "1\xD7 Points" },
        medium: { name: "Medium", tagline: "Balanced challenge \xB7 2\xD7 Score", pointsBadge: "2\xD7 Points" },
        hard: { name: "Hard", tagline: "Deep deduction \xB7 3\xD7 Score", pointsBadge: "3\xD7 Points" },
        expert: { name: "Expert", tagline: "Extreme deduction \xB7 5\xD7 Score", pointsBadge: "5\xD7 Points" }
      }
    },
    zh: {
      appTitle: "\u6570\u72EC\u903B\u8F91\u7ADE\u6280\u573A",
      appSubtitle: "\u9009\u62E9\u4E00\u79CD\u6570\u72EC\u73A9\u6CD5\uFF0C\u6216\u7ACB\u5373\u5F00\u59CB\u6311\u6218",
      leaderboard: "\u6392\u884C\u699C",
      toggleSound: "\u5207\u6362\u97F3\u6548",
      featuredMode: "\u7CBE\u9009\u6A21\u5F0F",
      featuredDesc: "\u7ECF\u5178 9\xD79 \xB7 \u7B80\u5355",
      startGame: "\u5F00\u59CB\u6E38\u620F",
      selectVariantHeading: "\u9009\u62E9\u6570\u72EC\u73A9\u6CD5",
      bestPrefix: "\u6700\u9AD8\u5206\uFF1A",
      variantsBack: "\u73A9\u6CD5\u5217\u8868",
      gridSizeBack: "\u76D8\u9762\u5C3A\u5BF8",
      back: "\u8FD4\u56DE",
      step2of3: "\u7B2C 2 / 3 \u6B65",
      step3of3: "\u7B2C 3 / 3 \u6B65",
      step2of2: "\u7B2C 2 / 2 \u6B65",
      selectGridSize: "\u9009\u62E9\u76D8\u9762\u5C3A\u5BF8",
      selectGridSizeDesc: "\u7ECF\u5178\u6570\u72EC \xB7 \u66F4\u5927\u7684\u76D8\u9762\u5C06\u83B7\u5F97\u66F4\u9AD8\u7684\u79EF\u5206\u500D\u7387",
      selectDifficulty: "\u9009\u62E9\u96BE\u5EA6",
      best: "\u6700\u9AD8\u5206",
      score: "\u5F97\u5206",
      mistakes: "\u5931\u8BEF",
      undo: "\u64A4\u9500",
      erase: "\u64E6\u9664",
      notes: "\u7B14\u8BB0",
      notesOn: "\u5F00",
      notesOff: "\u5173",
      hint: "\u63D0\u793A",
      pausedOverlay: "\u5DF2\u6682\u505C",
      localArena: "\u672C\u5730\u6392\u884C",
      globalArena: "\u5168\u7403\u7ADE\u6280\u573A",
      lbTabGlobal: "\u5168\u7403\u699C",
      lbTabLocal: "\u672C\u5730\u699C",
      lbSubtitle: "\u6309\u73A9\u6CD5\u7D2F\u8BA1\u603B\u5206 \xB7 \u540C\u73A9\u6CD5\u5404\u96BE\u5EA6\u5206\u6570\u81EA\u52A8\u7D2F\u52A0",
      lbGlobalSubtitle: "\u5404\u73A9\u6CD5\u5168\u7403\u524D 50 \u540D \xB7 \u7D2F\u8BA1\u603B\u5206\u6392\u884C",
      allModes: "\u5168\u90E8\u73A9\u6CD5",
      allDifficulties: "\u5168\u90E8\u96BE\u5EA6",
      lbEmpty: "\u8BE5\u73A9\u6CD5\u6682\u65E0\u8BB0\u5F55\uFF0C\u5B8C\u6210\u4E00\u5C40\u5373\u53EF\u767B\u4E0A\u699C\u9996\uFF01",
      lbGlobalEmpty: "\u8BE5\u73A9\u6CD5\u6682\u65E0\u5168\u7403\u8BB0\u5F55\uFF0C\u5B8C\u6210\u4E00\u5C40\u5373\u53EF\u767B\u4E0A\u699C\u9996\uFF01",
      lbLoading: "\u6B63\u5728\u52A0\u8F7D\u5168\u7403\u6392\u884C\u699C...",
      lbOfflineTitle: "\u6682\u65F6\u65E0\u6CD5\u8FDE\u63A5\u5168\u7403\u6392\u884C\u699C",
      lbOfflineDesc: "\u5F53\u524D\u5904\u4E8E\u79BB\u7EBF\u72B6\u6001\u6216\u670D\u52A1\u5668\u6682\u65F6\u65E0\u6CD5\u8BBF\u95EE\uFF0C\u60A8\u53EF\u4EE5\u91CD\u8BD5\u6216\u67E5\u770B\u672C\u5730\u6392\u884C\u699C\u3002",
      lbCspTitle: "\u5F53\u524D\u9884\u89C8\u73AF\u5883\u9650\u5236\u8BBF\u95EE\u5916\u90E8\u670D\u52A1\u5668",
      lbCspDesc: "\u5E73\u53F0\u5B89\u5168\u7B56\u7565\uFF08CSP\uFF09\u62E6\u622A\u4E86\u5411\u5916\u90E8\u6392\u884C\u699C\u670D\u52A1\u5668\u53D1\u8D77\u7684\u7F51\u7EDC\u8BF7\u6C42\u3002\u72EC\u7ACB\u90E8\u7F72\u540E\u5373\u53EF\u81EA\u52A8\u8FDE\u63A5\u5168\u7403\u699C\uFF0C\u5F53\u524D\u53EF\u5148\u67E5\u770B\u672C\u5730\u699C\u3002",
      lbRetry: "\u91CD\u8BD5",
      lbSwitchLocal: "\u67E5\u770B\u672C\u5730\u699C",
      lbYouBadge: "\u6211",
      lbGlobalSyncedSuffix: "\xB7 \u5DF2\u540C\u6B65\u5168\u7403\u699C",
      gamePaused: "\u6E38\u620F\u6682\u505C",
      resume: "\u7EE7\u7EED\u6E38\u620F",
      restartPuzzle: "\u91CD\u65B0\u5F00\u59CB",
      changeMode: "\u5207\u6362\u73A9\u6CD5",
      settings: "\u8BBE\u7F6E",
      playerNameLabel: "\u73A9\u5BB6\u540D\u79F0",
      playerNamePlaceholder: "Player-XXXX",
      languageLabel: "\u754C\u9762\u8BED\u8A00",
      bgMusic: "\u80CC\u666F\u97F3\u4E50",
      sfx: "\u97F3\u6548\u53CD\u9988",
      autoClearNotes: "\u81EA\u52A8\u6E05\u9664\u7B14\u8BB0",
      highlightSame: "\u9AD8\u4EAE\u76F8\u540C\u6570\u5B57",
      done: "\u5B8C\u6210",
      puzzleSolved: "\u89E3\u8C1C\u6210\u529F\uFF01",
      mistakeLimit: "\u5931\u8BEF\u6B21\u6570\u5DF2\u8FBE\u4E0A\u9650",
      basePlacement: "\u57FA\u7840\u5F97\u5206",
      timeBonus: "\u901F\u5EA6\u5956\u52B1",
      accuracyBonus: "\u7CBE\u51C6\u5956\u52B1",
      diffMultiplier: "\u96BE\u5EA6\u500D\u7387",
      finalScore: "\u6700\u7EC8\u5F97\u5206",
      progress: "\u5B8C\u6210\u8FDB\u5EA6",
      scoreSoFar: "\u5F53\u524D\u5F97\u5206",
      arcadeNickname: "\u73A9\u5BB6\u6635\u79F0",
      nicknamePlaceholder: "Player-XXXX",
      save: "\u4FDD\u5B58",
      saved: "\u5DF2\u4FDD\u5B58",
      savedToLb: "\u5DF2\u4FDD\u5B58\u81F3\u672C\u5730\u6392\u884C\u699C\uFF01",
      secondChance: "\u518D\u6765\u4E00\u6B21\uFF08+1 \u5BB9\u9519\uFF09",
      newPuzzle: "\u65B0\u7684\u4E00\u5C40",
      viewLeaderboard: "\u67E5\u770B\u6392\u884C\u699C",
      mainMenu: "\u8FD4\u56DE\u4E3B\u83DC\u5355",
      zoomFit: "\u9002\u5E94",
      samuraiHint: "\u62D6\u52A8\u5E73\u79FB \xB7 \u70B9\u51FB +/- \u7F29\u653E",
      cubeFaces: { U: "\u9876\u9762", L: "\u5DE6\u9762", F: "\u6B63\u9762", R: "\u53F3\u9762", B: "\u80CC\u9762", D: "\u5E95\u9762" },
      variants: {
        classic: {
          name: "\u7ECF\u5178\u6570\u72EC",
          shortName: "\u7ECF\u5178",
          tagline: "4\xD74 \u81F3 16\xD716 \u76D8\u9762",
          ruleSummary: "\u6BCF\u884C\u3001\u6BCF\u5217\u3001\u6BCF\u5BAB\u5185\u5747\u5305\u542B\u6240\u6709\u6570\u5B57\u4E14\u4E0D\u91CD\u590D\u3002",
          legendHtml: "",
          sizeTag: "9\xD79"
        },
        killer: {
          name: "\u6740\u624B\u6570\u72EC",
          shortName: "\u6740\u624B",
          tagline: "9\xD79 \u865A\u7EBF\u7B3C\u5B50\u6C42\u548C",
          ruleSummary: "\u865A\u7EBF\u7B3C\u5B50\u5185\u6570\u5B57\u4E0D\u80FD\u91CD\u590D\uFF0C\u4E14\u4E4B\u548C\u7B49\u4E8E\u5DE6\u4E0A\u89D2\u63D0\u793A\u6570\u3002",
          legendHtml: "<span><strong>\u6740\u624B\u6570\u72EC\uFF1A</strong>\u865A\u7EBF\u7B3C\u5185\u6570\u5B57\u4E0D\u91CD\u590D\uFF0C\u4E14\u603B\u548C\u7B49\u4E8E\u89D2\u843D\u6570\u5B57</span>",
          sizeTag: "9\xD79"
        },
        jigsaw: {
          name: "\u952F\u9F7F\u6570\u72EC",
          shortName: "\u952F\u9F7F",
          tagline: "9\xD79 \u4E0D\u89C4\u5219\u8FDE\u901A\u5BAB",
          ruleSummary: "\u53D6\u6D88\u89C4\u5219 3\xD73 \u5BAB\uFF0C\u6539\u4E3A 9 \u4E2A\u4E0D\u89C4\u5219\u8FDE\u901A\u7684 9 \u683C\u533A\u57DF\u3002",
          legendHtml: "<span><strong>\u952F\u9F7F\u6570\u72EC\uFF1A</strong>\u6BCF\u4E2A\u7C97\u6846\u5F69\u8272\u4E0D\u89C4\u5219\u533A\u57DF\u5747\u542B 1\u20139</span>",
          sizeTag: "9\xD79"
        },
        consecutive: {
          name: "\u8FDE\u7EED\u6570\u72EC",
          shortName: "\u8FDE\u7EED",
          tagline: "9\xD79 \u76F8\u90BB\u5DEE 1 \u6807\u8BB0",
          ruleSummary: "\u767D\u6761\u6807\u51FA\u6240\u6709\u76F8\u5DEE 1 \u7684\u76F8\u90BB\u683C\uFF1B\u65E0\u6807\u8BB0\u5219\u4E0D\u80FD\u76F8\u5DEE 1\u3002",
          legendHtml: '<span><span class="legend-swatch legend-bar"></span>\u767D\u6761\u8868\u793A\u76F8\u90BB\u4E24\u683C\u6570\u5B57\u76F8\u5DEE 1</span>',
          sizeTag: "9\xD79"
        },
        nonconsecutive: {
          name: "\u4E0D\u8FDE\u7EED\u6570\u72EC",
          shortName: "\u4E0D\u8FDE\u7EED",
          tagline: "9\xD79 \u7981\u6B62\u76F8\u90BB\u5DEE 1",
          ruleSummary: "\u4EFB\u610F\u4E0A\u4E0B\u5DE6\u53F3\u76F8\u90BB\u7684\u4E24\u683C\u6570\u5B57\u90FD\u7981\u6B62\u76F8\u5DEE 1\u3002",
          legendHtml: "<span><strong>\u4E0D\u8FDE\u7EED\u6570\u72EC\uFF1A</strong>\u4EFB\u610F\u4E0A\u4E0B\u5DE6\u53F3\u76F8\u90BB\u4E24\u683C\u7684\u6570\u5B57\u5747\u4E0D\u80FD\u76F8\u5DEE 1</span>",
          sizeTag: "9\xD79"
        },
        window: {
          name: "\u7A97\u53E3\u6570\u72EC",
          shortName: "\u7A97\u53E3",
          tagline: "9\xD79 + 4 \u4E2A\u91CD\u53E0\u7A97\u53E3",
          ruleSummary: "\u9664\u6807\u51C6\u89C4\u5219\u5916\uFF0C\u76D8\u5185 4 \u4E2A\u9634\u5F71 3\xD73 \u7A97\u53E3\u4E5F\u5FC5\u987B\u5305\u542B 1\u20139\u3002",
          legendHtml: '<span><span class="legend-swatch legend-window"></span>4 \u4E2A\u9634\u5F71 3\xD73 \u7A97\u53E3\u4E5F\u5FC5\u987B\u5404\u542B 1\u20139</span>',
          sizeTag: "9\xD79"
        },
        skyscraper: {
          name: "\u6469\u5929\u697C\u6570\u72EC",
          shortName: "\u6469\u5929\u697C",
          tagline: "6\xD76 \u5916\u56F4\u53EF\u89C1\u6570\u63D0\u793A",
          ruleSummary: "\u5916\u56F4\u6570\u5B57\u8868\u793A\u4ECE\u8BE5\u65B9\u5411\u671B\u53BB\u80FD\u770B\u5230\u591A\u5C11\u680B\u66F4\u9AD8\u7684\u201C\u697C\u623F\u201D\u3002",
          legendHtml: "<span><strong>\u6469\u5929\u697C\u6570\u72EC\uFF1A</strong>\u5916\u56F4\u6570\u5B57\u4EE3\u8868\u8BE5\u65B9\u5411\u53EF\u89C1\u7684\u9012\u589E\u6570\u5B57\u4E2A\u6570</span>",
          sizeTag: "6\xD76"
        },
        arrow: {
          name: "\u7BAD\u5934\u6570\u72EC",
          shortName: "\u7BAD\u5934",
          tagline: "9\xD79 \u7BAD\u8EAB\u6C42\u548C\u7B49\u4E8E\u5706\u5708",
          ruleSummary: "\u6BCF\u652F\u7BAD\u8EAB\u7ECF\u8FC7\u7684\u683C\u5B50\u6570\u5B57\u4E4B\u548C\uFF0C\u7B49\u4E8E\u5706\u5708\u683C\u5185\u7684\u6570\u5B57\u3002",
          legendHtml: "<span><strong>\u7BAD\u5934\u6570\u72EC\uFF1A</strong>\u7BAD\u8EAB\u6240\u7ECF\u683C\u5B50\u7684\u6570\u5B57\u4E4B\u548C\u7B49\u4E8E\u5706\u5708\u5185\u6570\u5B57</span>",
          sizeTag: "9\xD79"
        },
        diagonal: {
          name: "\u5BF9\u89D2\u7EBF\u6570\u72EC",
          shortName: "\u5BF9\u89D2\u7EBF",
          tagline: "9\xD79 + \u4E24\u6761\u4E3B\u5BF9\u89D2\u7EBF",
          ruleSummary: "\u4E24\u6761 X \u5F62\u4E3B\u5BF9\u89D2\u7EBF\u540C\u6837\u5FC5\u987B\u5305\u542B\u6570\u5B57 1\u20139\u3002",
          legendHtml: "<span><strong>\u5BF9\u89D2\u7EBF\u6570\u72EC\uFF1A</strong>\u4E24\u6761\u9634\u5F71\u5BF9\u89D2\u7EBF\u540C\u6837\u5305\u542B 1\u20139</span>",
          sizeTag: "9\xD79"
        },
        oddeven: {
          name: "\u5947\u5076\u6570\u72EC",
          shortName: "\u5947\u5076",
          tagline: "9\xD79 \u5947\u5076\u5F62\u72B6\u6807\u8BB0",
          ruleSummary: "\u5706\u5F62\u683C\u586B\u5947\u6570\uFF081,3,5,7,9\uFF09\uFF0C\u65B9\u5F62\u683C\u586B\u5076\u6570\uFF082,4,6,8\uFF09\u3002",
          legendHtml: '<span><span class="legend-swatch legend-circle"></span>\u5947\u6570 (1,3,5,7,9)</span><span><span class="legend-swatch legend-square"></span>\u5076\u6570 (2,4,6,8)</span>',
          sizeTag: "9\xD79"
        },
        samurai: {
          name: "\u8FDE\u4F53\u6570\u72EC",
          shortName: "\u8FDE\u4F53",
          tagline: "5 \u4E2A 9\xD79 \u5341\u5B57\u91CD\u53E0\u76D8\u9762",
          ruleSummary: "\u4E94\u4E2A 9\xD79 \u76D8\u9762\u5728\u56DB\u89D2\u5171\u4EAB 3\xD73 \u5BAB\uFF0C\u91CD\u53E0\u533A\u540C\u65F6\u53D7\u4E24\u76D8\u7EA6\u675F\u3002",
          legendHtml: "<span><strong>\u8FDE\u4F53\u6570\u72EC\uFF1A</strong>5 \u76D8\u8054\u52A8 \xB7 \u62D6\u52A8\u5E73\u79FB\uFF0C\u70B9\u51FB +/- \u7F29\u653E</span>",
          sizeTag: "5\xD79\xD79"
        },
        cubenet: {
          name: "\u7ACB\u4F53\u5C55\u5F00\u6570\u72EC",
          shortName: "\u7ACB\u4F53",
          tagline: "6 \u9762\u7ACB\u65B9\u4F53\u5C55\u5F00\u56FE",
          ruleSummary: "\u6BCF\u4E2A 3\xD73 \u9762\u542B 1\u20139\uFF0C\u884C\u5217\u6CBF\u6298\u53E0\u8FB9\u8DE8\u76F8\u90BB\u9762\u5EF6\u4F38\u4E14\u4E0D\u91CD\u590D\u3002",
          legendHtml: "<span><strong>\u7ACB\u4F53\u5C55\u5F00\u6570\u72EC\uFF1A</strong>\u6BCF\u9762\u542B 1\u20139 \xB7 \u540C\u8272\u5916\u8FB9\u5728\u4E09\u7EF4\u7A7A\u95F4\u6298\u53E0\u76F8\u8FDE</span>",
          sizeTag: "6\xD73\xD73"
        }
      },
      sizes: {
        4: { label: "4\xD74 \u8FF7\u4F60", sub: "2\xD72 \u5BAB \xB7 \u6570\u5B57 1 \u2013 4" },
        6: { label: "6\xD76 \u901F\u89E3", sub: "2\xD73 \u5BAB \xB7 \u6570\u5B57 1 \u2013 6" },
        9: { label: "9\xD79 \u6807\u51C6", sub: "3\xD73 \u5BAB \xB7 \u6570\u5B57 1 \u2013 9" },
        12: { label: "12\xD712 \u8FDB\u9636", sub: "3\xD74 \u5BAB \xB7 1\u20139, A\u2013C" },
        16: { label: "16\xD716 \u5927\u5E08", sub: "4\xD74 \u5BAB \xB7 1\u20139, A\u2013G" }
      },
      difficulties: {
        easy: { name: "\u7B80\u5355", tagline: "\u8F7B\u677E\u63A8\u7406 \xB7 \u63D0\u793A\u5145\u8DB3", pointsBadge: "1\xD7 \u79EF\u5206" },
        medium: { name: "\u4E2D\u7B49", tagline: "\u5747\u8861\u6311\u6218 \xB7 2\xD7 \u79EF\u5206", pointsBadge: "2\xD7 \u79EF\u5206" },
        hard: { name: "\u56F0\u96BE", tagline: "\u6DF1\u5EA6\u6F14\u7ECE \xB7 3\xD7 \u79EF\u5206", pointsBadge: "3\xD7 \u79EF\u5206" },
        expert: { name: "\u4E13\u5BB6", tagline: "\u6781\u9650\u63A8\u7406 \xB7 5\xD7 \u79EF\u5206", pointsBadge: "5\xD7 \u79EF\u5206" }
      }
    }
  };
  function getBundle(lang) {
    return TRANSLATIONS[lang] ?? TRANSLATIONS.en;
  }
  function formatStage(lang, stage) {
    const s = Math.max(1, Math.floor(stage));
    return lang === "zh" ? `\u7B2C ${s} \u5173` : `Stage ${s}`;
  }
  function formatStageCompact(lang, stage) {
    const s = Math.max(1, Math.floor(stage));
    return lang === "zh" ? `#${s}` : `#${s}`;
  }
  function formatVariantModeTag(lang, variant, size) {
    const b = getBundle(lang);
    const v = b.variants[variant];
    if (variant === "classic") {
      return `${v.shortName} ${size}\xD7${size}`;
    }
    return `${v.shortName} ${v.sizeTag}`;
  }
  function formatFeaturedModeDesc(lang, variant, size, difficulty) {
    const b = getBundle(lang);
    const modeTag = formatVariantModeTag(lang, variant, size);
    const diffName = b.difficulties[difficulty].name;
    return `${modeTag} \xB7 ${diffName}`;
  }
  function formatGamesCount(lang, count) {
    const n = Math.max(1, Math.floor(count));
    if (lang === "zh") {
      return `${n} \u5C40`;
    }
    return n === 1 ? "1 Game" : `${n} Games`;
  }
  function formatGamesCleared(lang, count) {
    const n = Math.max(0, Math.floor(count));
    if (lang === "zh") {
      return `\u5DF2\u901A\u5173 ${n} \u5C40`;
    }
    return n === 1 ? "1 Cleared" : `${n} Cleared`;
  }
  function formatAutoSaved(lang, nickname, variant, addedScore, totalVariantScore) {
    const variantShort = getBundle(lang).variants[variant].shortName;
    if (lang === "zh") {
      return `\u5DF2\u7D2F\u52A0 +${addedScore} \u81F3${variantShort}\u603B\u5206\uFF1A${totalVariantScore.toLocaleString()}\uFF08${nickname}\uFF09`;
    }
    return `Added +${addedScore} to ${variantShort} total: ${totalVariantScore.toLocaleString()} (${nickname})`;
  }

  // src/sudoku/rules.ts
  var WINDOW_BOXES = [
    { r0: 1, c0: 1 },
    { r0: 1, c0: 5 },
    { r0: 5, c0: 1 },
    { r0: 5, c0: 5 }
  ];
  var SAMURAI_SUBGRIDS = [
    { id: 0, r0: 0, c0: 0 },
    // Top-Left
    { id: 1, r0: 0, c0: 12 },
    // Top-Right
    { id: 2, r0: 6, c0: 6 },
    // Center
    { id: 3, r0: 12, c0: 0 },
    // Bottom-Left
    { id: 4, r0: 12, c0: 12 }
    // Bottom-Right
  ];
  var CUBE_FACES = [
    { id: "U", r0: 0, c0: 3 },
    { id: "L", r0: 3, c0: 0 },
    { id: "F", r0: 3, c0: 3 },
    { id: "R", r0: 3, c0: 6 },
    { id: "B", r0: 3, c0: 9 },
    { id: "D", r0: 6, c0: 3 }
  ];
  function isActiveCell(puzzle, r, c) {
    if (r < 0 || r >= puzzle.rows || c < 0 || c >= puzzle.cols) return false;
    if (!puzzle.activeMask) return true;
    return puzzle.activeMask[r][c];
  }
  function buildSamuraiActiveMask() {
    const mask = Array.from({ length: 21 }, () => new Array(21).fill(false));
    for (const sg of SAMURAI_SUBGRIDS) {
      for (let r = sg.r0; r < sg.r0 + 9; r++) {
        for (let c = sg.c0; c < sg.c0 + 9; c++) {
          mask[r][c] = true;
        }
      }
    }
    return mask;
  }
  function buildCubeNetActiveMask() {
    const mask = Array.from({ length: 9 }, () => new Array(12).fill(false));
    for (const f of CUBE_FACES) {
      for (let r = f.r0; r < f.r0 + 3; r++) {
        for (let c = f.c0; c < f.c0 + 3; c++) {
          mask[r][c] = true;
        }
      }
    }
    return mask;
  }
  function isSamuraiOverlapCell(r, c) {
    let count = 0;
    for (const sg of SAMURAI_SUBGRIDS) {
      if (r >= sg.r0 && r < sg.r0 + 9 && c >= sg.c0 && c < sg.c0 + 9) count++;
    }
    return count > 1;
  }
  function getWindowIndex(r, c) {
    for (let i = 0; i < WINDOW_BOXES.length; i++) {
      const w = WINDOW_BOXES[i];
      if (r >= w.r0 && r < w.r0 + 3 && c >= w.c0 && c < w.c0 + 3) {
        return i;
      }
    }
    return -1;
  }
  var cachedCubeRings = null;
  function getCubeRings() {
    if (cachedCubeRings) return cachedCubeRings;
    const rings = [];
    for (let k = 0; k < 3; k++) {
      rings.push({
        id: `eq-${k}`,
        segments: [
          [[3 + k, 0], [3 + k, 1], [3 + k, 2]],
          // L row k
          [[3 + k, 3], [3 + k, 4], [3 + k, 5]],
          // F row k
          [[3 + k, 6], [3 + k, 7], [3 + k, 8]],
          // R row k
          [[3 + k, 9], [3 + k, 10], [3 + k, 11]]
          // B row k
        ]
      });
    }
    for (let k = 0; k < 3; k++) {
      const bk = 2 - k;
      rings.push({
        id: `fb-${k}`,
        segments: [
          [[0, 3 + k], [1, 3 + k], [2, 3 + k]],
          // U col k
          [[3, 3 + k], [4, 3 + k], [5, 3 + k]],
          // F col k
          [[6, 3 + k], [7, 3 + k], [8, 3 + k]],
          // D col k
          [[5, 9 + bk], [4, 9 + bk], [3, 9 + bk]]
          // B col 2-k (bottom to top)
        ]
      });
    }
    for (let k = 0; k < 3; k++) {
      const rk = 2 - k;
      rings.push({
        id: `lr-${k}`,
        segments: [
          [[k, 3], [k, 4], [k, 5]],
          // U row k
          [[3, 6 + rk], [4, 6 + rk], [5, 6 + rk]],
          // R col 2-k
          [[6 + rk, 5], [6 + rk, 4], [6 + rk, 3]],
          // D row 2-k
          [[5, k], [4, k], [3, k]]
          // L col k
        ]
      });
    }
    cachedCubeRings = rings;
    return rings;
  }
  var cachedCubePeers = null;
  function getCubeNetPeers(r, c) {
    if (!cachedCubePeers) {
      cachedCubePeers = /* @__PURE__ */ new Map();
      const rings = getCubeRings();
      for (const face of CUBE_FACES) {
        for (let rr = face.r0; rr < face.r0 + 3; rr++) {
          for (let cc = face.c0; cc < face.c0 + 3; cc++) {
            const peerSet = /* @__PURE__ */ new Set();
            for (let fr = face.r0; fr < face.r0 + 3; fr++) {
              for (let fc = face.c0; fc < face.c0 + 3; fc++) {
                if (fr !== rr || fc !== cc) peerSet.add(`${fr},${fc}`);
              }
            }
            for (const ring of rings) {
              const segIdx = ring.segments.findIndex(
                (seg) => seg.some(([sr, sc]) => sr === rr && sc === cc)
              );
              if (segIdx !== -1) {
                const prevSeg = ring.segments[(segIdx + 3) % 4];
                const nextSeg = ring.segments[(segIdx + 1) % 4];
                for (const [pr, pc] of prevSeg) peerSet.add(`${pr},${pc}`);
                for (const [nr, nc] of nextSeg) peerSet.add(`${nr},${nc}`);
              }
            }
            const arr = [];
            peerSet.forEach((key) => {
              const [pr, pc] = key.split(",").map(Number);
              arr.push([pr, pc]);
            });
            cachedCubePeers.set(`${rr},${cc}`, arr);
          }
        }
      }
    }
    return cachedCubePeers.get(`${r},${c}`) ?? [];
  }
  function getPeers(puzzle, r, c) {
    if (!isActiveCell(puzzle, r, c)) return [];
    if (puzzle.variant === "cubenet") {
      return getCubeNetPeers(r, c);
    }
    const peerSet = /* @__PURE__ */ new Set();
    const add = (rr, cc) => {
      if (rr === r && cc === c) return;
      peerSet.add(`${rr},${cc}`);
    };
    if (puzzle.variant === "samurai") {
      for (const sg of SAMURAI_SUBGRIDS) {
        if (r >= sg.r0 && r < sg.r0 + 9 && c >= sg.c0 && c < sg.c0 + 9) {
          for (let i = 0; i < 9; i++) {
            add(r, sg.c0 + i);
            add(sg.r0 + i, c);
          }
          const br0 = sg.r0 + Math.floor((r - sg.r0) / 3) * 3;
          const bc0 = sg.c0 + Math.floor((c - sg.c0) / 3) * 3;
          for (let rr = br0; rr < br0 + 3; rr++) {
            for (let cc = bc0; cc < bc0 + 3; cc++) add(rr, cc);
          }
        }
      }
    } else {
      const { size, boxRows, boxCols, variant } = puzzle;
      for (let i = 0; i < size; i++) {
        add(r, i);
        add(i, c);
      }
      if (variant === "jigsaw" && puzzle.regionMap) {
        const reg = puzzle.regionMap[r][c];
        for (let rr = 0; rr < size; rr++) {
          for (let cc = 0; cc < size; cc++) {
            if (puzzle.regionMap[rr][cc] === reg) add(rr, cc);
          }
        }
      } else {
        const br0 = Math.floor(r / boxRows) * boxRows;
        const bc0 = Math.floor(c / boxCols) * boxCols;
        for (let rr = br0; rr < br0 + boxRows; rr++) {
          for (let cc = bc0; cc < bc0 + boxCols; cc++) add(rr, cc);
        }
      }
      if (variant === "diagonal") {
        if (r === c) {
          for (let i = 0; i < size; i++) add(i, i);
        }
        if (r + c === size - 1) {
          for (let i = 0; i < size; i++) add(i, size - 1 - i);
        }
      }
      if (variant === "window") {
        const wIdx = getWindowIndex(r, c);
        if (wIdx !== -1) {
          const w = WINDOW_BOXES[wIdx];
          for (let rr = w.r0; rr < w.r0 + 3; rr++) {
            for (let cc = w.c0; cc < w.c0 + 3; cc++) add(rr, cc);
          }
        }
      }
      if (variant === "killer" && puzzle.cages) {
        const cage = puzzle.cages.find(
          (cg) => cg.cells.some(([cr, cc]) => cr === r && cc === c)
        );
        if (cage) {
          for (const [cr, cc] of cage.cells) add(cr, cc);
        }
      }
    }
    const out = [];
    peerSet.forEach((key) => {
      const [pr, pc] = key.split(",").map(Number);
      out.push([pr, pc]);
    });
    return out;
  }
  var JIGSAW_TEMPLATES = [
    // Template 0: Sweeping stepped waves
    [
      [0, 0, 0, 0, 1, 1, 1, 2, 2],
      [0, 0, 0, 1, 1, 1, 2, 2, 2],
      [0, 0, 3, 1, 1, 2, 2, 2, 5],
      [3, 3, 3, 1, 4, 4, 2, 5, 5],
      [3, 3, 3, 4, 4, 4, 5, 5, 5],
      [3, 3, 6, 4, 4, 7, 5, 5, 5],
      [6, 6, 6, 4, 4, 7, 7, 8, 8],
      [6, 6, 6, 7, 7, 7, 8, 8, 8],
      [6, 6, 7, 7, 7, 8, 8, 8, 8]
    ],
    // Template 1: Pinwheel symmetry
    [
      [0, 0, 0, 0, 0, 1, 1, 1, 1],
      [0, 0, 2, 2, 0, 1, 1, 1, 1],
      [0, 2, 2, 2, 2, 2, 1, 3, 3],
      [4, 2, 2, 5, 5, 5, 3, 3, 3],
      [4, 4, 5, 5, 5, 5, 5, 3, 3],
      [4, 4, 4, 5, 6, 6, 6, 3, 3],
      [4, 4, 7, 6, 6, 6, 6, 6, 8],
      [4, 7, 7, 7, 7, 8, 6, 8, 8],
      [7, 7, 7, 7, 8, 8, 8, 8, 8]
    ],
    // Template 2: Interlocking L-blocks & center cross
    [
      [0, 0, 0, 0, 1, 1, 1, 1, 2],
      [0, 0, 0, 1, 1, 1, 2, 2, 2],
      [0, 0, 3, 3, 1, 1, 2, 2, 2],
      [3, 3, 3, 3, 4, 2, 2, 5, 5],
      [3, 3, 3, 4, 4, 4, 5, 5, 5],
      [6, 6, 4, 4, 4, 4, 4, 5, 8],
      [6, 6, 6, 7, 7, 5, 5, 5, 8],
      [6, 6, 6, 7, 7, 7, 8, 8, 8],
      [6, 7, 7, 7, 7, 8, 8, 8, 8]
    ]
  ];

  // src/boardCanvas.ts
  var JIGSAW_PALETTE = [
    "rgba(254, 243, 199, 0.55)",
    "rgba(219, 234, 254, 0.50)",
    "rgba(220, 252, 231, 0.55)",
    "rgba(252, 231, 243, 0.52)",
    "rgba(237, 233, 254, 0.55)",
    "rgba(255, 237, 213, 0.55)",
    "rgba(207, 250, 254, 0.55)",
    "rgba(241, 245, 249, 0.72)",
    "rgba(236, 252, 203, 0.55)"
  ];
  var BoardCanvas = class {
    canvas;
    ctx;
    onSelectCell;
    onZoomChange;
    cssWidth = 360;
    cssHeight = 360;
    dpr = 1;
    pulses = [];
    sparkles = [];
    cageIdGrid = null;
    lastPuzzleRef = null;
    // Pan & zoom (used primarily for Samurai 21x21)
    zoom = 1;
    panX = 0;
    panY = 0;
    dragging = false;
    dragMoved = false;
    dragStartX = 0;
    dragStartY = 0;
    panStartX = 0;
    panStartY = 0;
    constructor(canvas, onSelectCell, onZoomChange) {
      this.canvas = canvas;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not initialize 2D context");
      this.ctx = ctx;
      this.onSelectCell = onSelectCell;
      this.onZoomChange = onZoomChange;
      this.canvas.addEventListener("pointerdown", this.handlePointerDown);
      this.canvas.addEventListener("pointermove", this.handlePointerMove);
      this.canvas.addEventListener("pointerup", this.handlePointerUp);
      this.canvas.addEventListener("pointercancel", this.handlePointerUp);
      this.canvas.addEventListener("wheel", this.handleWheel, { passive: false });
    }
    destroy() {
      this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
      this.canvas.removeEventListener("pointermove", this.handlePointerMove);
      this.canvas.removeEventListener("pointerup", this.handlePointerUp);
      this.canvas.removeEventListener("pointercancel", this.handlePointerUp);
      this.canvas.removeEventListener("wheel", this.handleWheel);
    }
    resize(targetW, targetH) {
      const w = Math.max(200, Math.floor(targetW));
      const h = Math.max(180, Math.floor(targetH));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (this.cssWidth === w && this.cssHeight === h && this.dpr === dpr) return;
      this.cssWidth = w;
      this.cssHeight = h;
      this.dpr = dpr;
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.clampPan();
    }
    resetView() {
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
      this.onZoomChange?.(this.zoom);
    }
    setZoom(nextZoom) {
      const clamped = Math.max(1, Math.min(2.6, Math.round(nextZoom * 100) / 100));
      if (clamped === this.zoom) return;
      this.zoom = clamped;
      this.clampPan();
      this.onZoomChange?.(this.zoom);
    }
    zoomIn() {
      this.setZoom(this.zoom + 0.4);
    }
    zoomOut() {
      this.setZoom(this.zoom - 0.4);
    }
    getZoom() {
      return this.zoom;
    }
    clampPan() {
      if (this.zoom <= 1.001) {
        this.panX = 0;
        this.panY = 0;
        return;
      }
      const maxPanX = this.cssWidth * (this.zoom - 1) / 2;
      const maxPanY = this.cssHeight * (this.zoom - 1) / 2;
      this.panX = Math.max(-maxPanX, Math.min(maxPanX, this.panX));
      this.panY = Math.max(-maxPanY, Math.min(maxPanY, this.panY));
    }
    triggerPulse(row, col, kind) {
      this.pulses.push({ row, col, t: 0, kind });
    }
    triggerVictoryBurst() {
      const colors = ["#2E58B8", "#3B82F6", "#60A5FA", "#10B981", "#F59E0B"];
      for (let i = 0; i < 42; i++) {
        const angle = Math.PI * 2 * i / 42 + Math.random() * 0.25;
        const speed = 70 + Math.random() * 160;
        this.sparkles.push({
          x: this.cssWidth * 0.5,
          y: this.cssHeight * 0.5,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 40,
          size: 3 + Math.random() * 4,
          color: colors[i % colors.length],
          life: 0,
          maxLife: 0.75 + Math.random() * 0.5
        });
      }
    }
    clearAnimations() {
      this.pulses = [];
      this.sparkles = [];
    }
    update(dt) {
      for (let i = this.pulses.length - 1; i >= 0; i--) {
        const p = this.pulses[i];
        const speed = p.kind === "unit" ? 2.4 : 3.2;
        p.t += dt * speed;
        if (p.t >= 1) this.pulses.splice(i, 1);
      }
      for (let i = this.sparkles.length - 1; i >= 0; i--) {
        const s = this.sparkles[i];
        s.life += dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.vy += 260 * dt;
        if (s.life >= s.maxLife) this.sparkles.splice(i, 1);
      }
    }
    computeLayout(puzzle) {
      const isSky = puzzle.variant === "skyscraper";
      const isCube = puzzle.variant === "cubenet";
      const marginCells = isSky ? 0.92 : isCube ? 0.52 : 0;
      const pad = 4;
      const effCols = puzzle.cols + marginCells * 2;
      const effRows = puzzle.rows + marginCells * 2;
      const cell = Math.min(
        (this.cssWidth - pad * 2) / effCols,
        (this.cssHeight - pad * 2) / effRows
      );
      const boardW = cell * puzzle.cols;
      const boardH = cell * puzzle.rows;
      const originX = (this.cssWidth - boardW) / 2;
      const originY = (this.cssHeight - boardH) / 2;
      return { originX, originY, cell, boardW, boardH };
    }
    screenToBoard(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const cx = this.cssWidth / 2;
      const cy = this.cssHeight / 2;
      const bx = (sx - cx - this.panX) / this.zoom + cx;
      const by = (sy - cy - this.panY) / this.zoom + cy;
      return { x: bx, y: by };
    }
    handlePointerDown = (ev) => {
      if (!this.lastPuzzleRef) return;
      if (this.lastPuzzleRef.variant === "samurai" && this.zoom > 1.01) {
        this.dragging = true;
        this.dragMoved = false;
        this.dragStartX = ev.clientX;
        this.dragStartY = ev.clientY;
        this.panStartX = this.panX;
        this.panStartY = this.panY;
        try {
          this.canvas.setPointerCapture(ev.pointerId);
        } catch {
        }
        return;
      }
      this.selectCellAtPointer(ev.clientX, ev.clientY);
    };
    handlePointerMove = (ev) => {
      if (!this.dragging) return;
      const dx = ev.clientX - this.dragStartX;
      const dy = ev.clientY - this.dragStartY;
      if (Math.hypot(dx, dy) > 6) {
        this.dragMoved = true;
      }
      if (this.dragMoved) {
        this.panX = this.panStartX + dx;
        this.panY = this.panStartY + dy;
        this.clampPan();
      }
    };
    handlePointerUp = (ev) => {
      if (!this.dragging) return;
      const wasTap = !this.dragMoved;
      this.dragging = false;
      this.dragMoved = false;
      try {
        this.canvas.releasePointerCapture(ev.pointerId);
      } catch {
      }
      if (wasTap) {
        this.selectCellAtPointer(ev.clientX, ev.clientY);
      }
    };
    handleWheel = (ev) => {
      if (!this.lastPuzzleRef || this.lastPuzzleRef.variant !== "samurai") return;
      ev.preventDefault();
      const delta = ev.deltaY < 0 ? 0.25 : -0.25;
      this.setZoom(this.zoom + delta);
    };
    selectCellAtPointer(clientX, clientY) {
      const puzzle = this.lastPuzzleRef;
      if (!puzzle) return;
      const { x, y } = this.screenToBoard(clientX, clientY);
      const { originX, originY, cell } = this.computeLayout(puzzle);
      const col = Math.floor((x - originX) / cell);
      const row = Math.floor((y - originY) / cell);
      if (isActiveCell(puzzle, row, col)) {
        this.onSelectCell(row, col);
      }
    }
    ensureCageLookup(puzzle) {
      if (this.lastPuzzleRef === puzzle) return;
      this.lastPuzzleRef = puzzle;
      if (puzzle.variant !== "samurai") {
        this.zoom = 1;
        this.panX = 0;
        this.panY = 0;
      }
      if (puzzle.variant === "killer" && puzzle.cages) {
        const grid = Array.from(
          { length: puzzle.rows },
          () => new Array(puzzle.cols).fill(-1)
        );
        for (const cage of puzzle.cages) {
          for (const [r, c] of cage.cells) {
            grid[r][c] = cage.id;
          }
        }
        this.cageIdGrid = grid;
      } else {
        this.cageIdGrid = null;
      }
    }
    render(state) {
      const { puzzle, values, notes, wrongMask, selectedRow, selectedCol, language } = state;
      this.ensureCageLookup(puzzle);
      const ctx = this.ctx;
      const bundle = getBundle(language);
      const { originX, originY, cell, boardW, boardH } = this.computeLayout(puzzle);
      ctx.save();
      ctx.scale(this.dpr, this.dpr);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);
      if (state.paused) {
        ctx.fillStyle = "#F8FAFC";
        ctx.fillRect(4, 4, this.cssWidth - 8, this.cssHeight - 8);
        ctx.strokeStyle = "#334155";
        ctx.lineWidth = 2;
        ctx.strokeRect(4, 4, this.cssWidth - 8, this.cssHeight - 8);
        ctx.fillStyle = "#64748B";
        ctx.font = `600 ${Math.round(Math.min(this.cssWidth, this.cssHeight) * 0.065)}px "VarelaRound", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(bundle.pausedOverlay, this.cssWidth / 2, this.cssHeight / 2);
        ctx.restore();
        return;
      }
      ctx.save();
      if (this.zoom !== 1 || this.panX !== 0 || this.panY !== 0) {
        ctx.translate(this.cssWidth / 2 + this.panX, this.cssHeight / 2 + this.panY);
        ctx.scale(this.zoom, this.zoom);
        ctx.translate(-this.cssWidth / 2, -this.cssHeight / 2);
      }
      const peerKeys = /* @__PURE__ */ new Set();
      if (selectedRow >= 0 && selectedCol >= 0 && isActiveCell(puzzle, selectedRow, selectedCol)) {
        for (const [pr, pc] of getPeers(puzzle, selectedRow, selectedCol)) {
          peerKeys.add(`${pr},${pc}`);
        }
      }
      const selVal = selectedRow >= 0 && selectedCol >= 0 && isActiveCell(puzzle, selectedRow, selectedCol) ? values[selectedRow][selectedCol] : 0;
      for (let r = 0; r < puzzle.rows; r++) {
        for (let c = 0; c < puzzle.cols; c++) {
          if (!isActiveCell(puzzle, r, c)) continue;
          const x = originX + c * cell;
          const y = originY + r * cell;
          if (puzzle.variant === "jigsaw" && puzzle.regionMap) {
            ctx.fillStyle = JIGSAW_PALETTE[puzzle.regionMap[r][c] % JIGSAW_PALETTE.length];
            ctx.fillRect(x, y, cell, cell);
          } else if (puzzle.variant === "diagonal" && (r === c || r + c === puzzle.size - 1)) {
            ctx.fillStyle = "#F2F6FF";
            ctx.fillRect(x, y, cell, cell);
          } else if (puzzle.variant === "samurai" && isSamuraiOverlapCell(r, c)) {
            ctx.fillStyle = "#FFFBEB";
            ctx.fillRect(x, y, cell, cell);
          } else if (puzzle.variant === "cubenet") {
            ctx.fillStyle = "#F8FAFC";
            ctx.fillRect(x, y, cell, cell);
          }
          if (puzzle.variant === "window") {
            const inWin = WINDOW_BOXES.some(
              (w) => r >= w.r0 && r < w.r0 + 3 && c >= w.c0 && c < w.c0 + 3
            );
            if (inWin) {
              ctx.fillStyle = "#EEF2FF";
              ctx.fillRect(x, y, cell, cell);
            }
          }
          const isSelected = r === selectedRow && c === selectedCol;
          const isPeer = peerKeys.has(`${r},${c}`);
          const isSameDigit = state.highlightSameDigits && selVal > 0 && values[r][c] === selVal && !isSelected;
          const isWrong = wrongMask[r][c];
          if (isPeer) {
            ctx.fillStyle = "rgba(219, 234, 254, 0.72)";
            ctx.fillRect(x, y, cell, cell);
          }
          if (isSameDigit) {
            ctx.fillStyle = "#C7E0FC";
            ctx.fillRect(x, y, cell, cell);
          }
          if (isSelected) {
            ctx.fillStyle = "#A9D6FF";
            ctx.fillRect(x, y, cell, cell);
          }
          if (isWrong) {
            ctx.fillStyle = isSelected ? "#FCA5A5" : "#FEE2E2";
            ctx.fillRect(x, y, cell, cell);
          }
        }
      }
      for (const p of this.pulses) {
        if (!isActiveCell(puzzle, p.row, p.col)) continue;
        const x = originX + p.col * cell;
        const y = originY + p.row * cell;
        const alpha = (1 - p.t) * (p.kind === "unit" ? 0.35 : 0.45);
        if (p.kind === "mistake") {
          ctx.fillStyle = `rgba(239, 68, 68, ${alpha})`;
        } else if (p.kind === "hint") {
          ctx.fillStyle = `rgba(16, 185, 129, ${alpha})`;
        } else {
          ctx.fillStyle = `rgba(59, 130, 246, ${alpha})`;
        }
        ctx.fillRect(x, y, cell, cell);
      }
      if (puzzle.variant === "oddeven" && puzzle.oddEvenMap) {
        this.renderOddEvenMarkers(ctx, puzzle, originX, originY, cell);
      }
      if (puzzle.variant === "diagonal") {
        ctx.save();
        ctx.strokeStyle = "rgba(46, 88, 184, 0.18)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(originX + 4, originY + 4);
        ctx.lineTo(originX + boardW - 4, originY + boardH - 4);
        ctx.moveTo(originX + boardW - 4, originY + 4);
        ctx.lineTo(originX + 4, originY + boardH - 4);
        ctx.stroke();
        ctx.restore();
      }
      if (puzzle.variant === "window") {
        ctx.save();
        ctx.strokeStyle = "rgba(99, 102, 241, 0.55)";
        ctx.lineWidth = 1.6;
        for (const w of WINDOW_BOXES) {
          ctx.strokeRect(
            originX + w.c0 * cell + 1.5,
            originY + w.r0 * cell + 1.5,
            cell * 3 - 3,
            cell * 3 - 3
          );
        }
        ctx.restore();
      }
      if (puzzle.variant === "arrow" && puzzle.arrows) {
        this.renderArrows(ctx, puzzle, originX, originY, cell);
      }
      if (puzzle.variant === "jigsaw" && puzzle.regionMap) {
        this.renderJigsawGrid(ctx, puzzle, originX, originY, cell, boardW, boardH);
      } else if (puzzle.variant === "samurai") {
        this.renderSamuraiGrid(ctx, originX, originY, cell);
      } else if (puzzle.variant === "cubenet") {
        this.renderCubeNetGrid(ctx, originX, originY, cell, bundle.cubeFaces);
      } else {
        this.renderStandardGrid(ctx, puzzle, originX, originY, cell, boardW, boardH);
      }
      if (puzzle.variant === "killer" && puzzle.cages && this.cageIdGrid) {
        this.renderKillerCages(ctx, puzzle, values, originX, originY, cell);
      }
      if (puzzle.variant === "consecutive" && puzzle.consecutiveH && puzzle.consecutiveV) {
        this.renderConsecutiveBars(ctx, puzzle, originX, originY, cell);
      }
      if (puzzle.variant === "skyscraper" && puzzle.skyscrapers) {
        this.renderSkyscraperClues(ctx, puzzle, values, originX, originY, cell);
      }
      const isKiller = puzzle.variant === "killer";
      const sizeScale = isKiller ? 0.53 : puzzle.variant === "samurai" ? 0.62 : puzzle.maxDigit <= 6 ? 0.62 : puzzle.maxDigit === 9 ? 0.6 : puzzle.maxDigit === 12 ? 0.58 : 0.56;
      const digitFontPx = Math.max(8, Math.round(cell * sizeScale));
      const killerOffsetY = isKiller ? cell * 0.13 : 0;
      for (let r = 0; r < puzzle.rows; r++) {
        for (let c = 0; c < puzzle.cols; c++) {
          if (!isActiveCell(puzzle, r, c)) continue;
          const val = values[r][c];
          const cx = originX + (c + 0.5) * cell;
          const cy = originY + (r + 0.5) * cell + killerOffsetY;
          if (val > 0) {
            const isGiven = puzzle.givens[r][c] > 0;
            const isWrong = wrongMask[r][c];
            let shakeX = 0;
            let scale = 1;
            for (const p of this.pulses) {
              if (p.row === r && p.col === c) {
                if (p.kind === "mistake") {
                  shakeX = Math.sin(p.t * Math.PI * 5) * (1 - p.t) * 4;
                } else if (p.kind === "place" || p.kind === "hint") {
                  scale = 1 + Math.sin(p.t * Math.PI) * 0.16;
                }
              }
            }
            ctx.save();
            ctx.translate(cx + shakeX, cy);
            if (scale !== 1) ctx.scale(scale, scale);
            ctx.font = `${isGiven ? "600" : "500"} ${digitFontPx}px "VarelaRound", -apple-system, sans-serif`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillStyle = isWrong ? "#DC2626" : isGiven ? "#111827" : "#2E58B8";
            ctx.fillText(digitToSymbol(val), 0, 1);
            ctx.restore();
          } else if (notes[r][c].size > 0) {
            this.renderCellNotes(
              ctx,
              notes[r][c],
              originX + c * cell,
              originY + r * cell,
              cell,
              puzzle.maxDigit,
              isKiller
            );
          }
        }
      }
      ctx.restore();
      for (const s of this.sparkles) {
        const alpha = Math.max(0, 1 - s.life / s.maxLife);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }
    renderStandardGrid(ctx, puzzle, originX, originY, cell, boardW, boardH) {
      const size = puzzle.size;
      ctx.strokeStyle = "#CBD5E1";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < size; i++) {
        if (i % puzzle.boxCols !== 0) {
          const x = Math.round(originX + i * cell) + 0.5;
          ctx.moveTo(x, originY);
          ctx.lineTo(x, originY + boardH);
        }
        if (i % puzzle.boxRows !== 0) {
          const y = Math.round(originY + i * cell) + 0.5;
          ctx.moveTo(originX, y);
          ctx.lineTo(originX + boardW, y);
        }
      }
      ctx.stroke();
      ctx.strokeStyle = "#334155";
      ctx.lineWidth = size >= 12 ? 1.8 : 2.1;
      ctx.beginPath();
      for (let c = puzzle.boxCols; c < size; c += puzzle.boxCols) {
        const x = Math.round(originX + c * cell);
        ctx.moveTo(x, originY);
        ctx.lineTo(x, originY + boardH);
      }
      for (let r = puzzle.boxRows; r < size; r += puzzle.boxRows) {
        const y = Math.round(originY + r * cell);
        ctx.moveTo(originX, y);
        ctx.lineTo(originX + boardW, y);
      }
      ctx.stroke();
      ctx.strokeStyle = puzzle.variant === "nonconsecutive" ? "#4338CA" : "#1E293B";
      ctx.lineWidth = 2.4;
      ctx.strokeRect(originX, originY, boardW, boardH);
    }
    renderJigsawGrid(ctx, puzzle, originX, originY, cell, boardW, boardH) {
      const reg = puzzle.regionMap;
      const n = puzzle.size;
      ctx.strokeStyle = "#CBD5E1";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          const x = originX + c * cell;
          const y = originY + r * cell;
          if (c < n - 1 && reg[r][c] === reg[r][c + 1]) {
            const lx = Math.round(x + cell) + 0.5;
            ctx.moveTo(lx, y);
            ctx.lineTo(lx, y + cell);
          }
          if (r < n - 1 && reg[r][c] === reg[r + 1][c]) {
            const ly = Math.round(y + cell) + 0.5;
            ctx.moveTo(x, ly);
            ctx.lineTo(x + cell, ly);
          }
        }
      }
      ctx.stroke();
      ctx.strokeStyle = "#1E293B";
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          const x = originX + c * cell;
          const y = originY + r * cell;
          if (c < n - 1 && reg[r][c] !== reg[r][c + 1]) {
            const lx = Math.round(x + cell);
            ctx.moveTo(lx, y);
            ctx.lineTo(lx, y + cell);
          }
          if (r < n - 1 && reg[r][c] !== reg[r + 1][c]) {
            const ly = Math.round(y + cell);
            ctx.moveTo(x, ly);
            ctx.lineTo(x + cell, ly);
          }
        }
      }
      ctx.stroke();
      ctx.strokeStyle = "#1E293B";
      ctx.lineWidth = 2.6;
      ctx.strokeRect(originX, originY, boardW, boardH);
    }
    renderSamuraiGrid(ctx, originX, originY, cell) {
      for (const sg of SAMURAI_SUBGRIDS) {
        const gx = originX + sg.c0 * cell;
        const gy = originY + sg.r0 * cell;
        const gw = cell * 9;
        const gh = cell * 9;
        ctx.strokeStyle = "#CBD5E1";
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        for (let i = 1; i < 9; i++) {
          if (i % 3 !== 0) {
            const x = gx + i * cell;
            ctx.moveTo(x, gy);
            ctx.lineTo(x, gy + gh);
            const y = gy + i * cell;
            ctx.moveTo(gx, y);
            ctx.lineTo(gx + gw, y);
          }
        }
        ctx.stroke();
        ctx.strokeStyle = "#475569";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 3; i < 9; i += 3) {
          const x = gx + i * cell;
          ctx.moveTo(x, gy);
          ctx.lineTo(x, gy + gh);
          const y = gy + i * cell;
          ctx.moveTo(gx, y);
          ctx.lineTo(gx + gw, y);
        }
        ctx.stroke();
        ctx.strokeStyle = "#1E293B";
        ctx.lineWidth = 2.1;
        ctx.strokeRect(gx, gy, gw, gh);
      }
    }
    renderCubeNetGrid(ctx, originX, originY, cell, faceLabels) {
      for (const f of CUBE_FACES) {
        const fx = originX + f.c0 * cell;
        const fy = originY + f.r0 * cell;
        const fw = cell * 3;
        const fh = cell * 3;
        ctx.strokeStyle = "#CBD5E1";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 1; i < 3; i++) {
          ctx.moveTo(fx + i * cell, fy);
          ctx.lineTo(fx + i * cell, fy + fh);
          ctx.moveTo(fx, fy + i * cell);
          ctx.lineTo(fx + fw, fy + i * cell);
        }
        ctx.stroke();
        ctx.strokeStyle = "#1E293B";
        ctx.lineWidth = 2.2;
        ctx.strokeRect(fx, fy, fw, fh);
        const tagPx = Math.max(7, Math.round(cell * 0.24));
        ctx.save();
        ctx.font = `700 ${tagPx}px "VarelaRound", sans-serif`;
        ctx.fillStyle = "rgba(100, 116, 139, 0.55)";
        ctx.textAlign = "right";
        ctx.textBaseline = "top";
        ctx.fillText(faceLabels[f.id], fx + fw - 3, fy + 2);
        ctx.restore();
      }
      const edges = [
        // A: U top <-> B top
        { x1: 3, y1: 0, x2: 6, y2: 0, lx: 4.5, ly: -0.26, color: "#8B5CF6", tag: "A" },
        { x1: 9, y1: 3, x2: 12, y2: 3, lx: 10.5, ly: 2.74, color: "#8B5CF6", tag: "A" },
        // B: U left <-> L top
        { x1: 3, y1: 0, x2: 3, y2: 3, lx: 2.72, ly: 1.5, color: "#10B981", tag: "B" },
        { x1: 0, y1: 3, x2: 3, y2: 3, lx: 1.5, ly: 2.74, color: "#10B981", tag: "B" },
        // C: U right <-> R top
        { x1: 6, y1: 0, x2: 6, y2: 3, lx: 6.28, ly: 1.5, color: "#F59E0B", tag: "C" },
        { x1: 6, y1: 3, x2: 9, y2: 3, lx: 7.5, ly: 2.74, color: "#F59E0B", tag: "C" },
        // D: D bottom <-> B bottom
        { x1: 3, y1: 9, x2: 6, y2: 9, lx: 4.5, ly: 9.28, color: "#F43F5E", tag: "D" },
        { x1: 9, y1: 6, x2: 12, y2: 6, lx: 10.5, ly: 6.28, color: "#F43F5E", tag: "D" },
        // E: D left <-> L bottom
        { x1: 3, y1: 6, x2: 3, y2: 9, lx: 2.72, ly: 7.5, color: "#06B6D4", tag: "E" },
        { x1: 0, y1: 6, x2: 3, y2: 6, lx: 1.5, ly: 6.28, color: "#06B6D4", tag: "E" },
        // F: D right <-> R bottom
        { x1: 6, y1: 6, x2: 6, y2: 9, lx: 6.28, ly: 7.5, color: "#F97316", tag: "F" },
        { x1: 6, y1: 6, x2: 9, y2: 6, lx: 7.5, ly: 6.28, color: "#F97316", tag: "F" },
        // G: L left <-> B right
        { x1: 0, y1: 3, x2: 0, y2: 6, lx: -0.26, ly: 4.5, color: "#2563EB", tag: "G" },
        { x1: 12, y1: 3, x2: 12, y2: 6, lx: 12.26, ly: 4.5, color: "#2563EB", tag: "G" }
      ];
      const badgeFont = Math.max(8, Math.round(cell * 0.3));
      ctx.save();
      ctx.lineCap = "round";
      ctx.font = `700 ${badgeFont}px "SpaceMono", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const e of edges) {
        ctx.strokeStyle = e.color;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(originX + e.x1 * cell, originY + e.y1 * cell);
        ctx.lineTo(originX + e.x2 * cell, originY + e.y2 * cell);
        ctx.stroke();
        const bx = originX + e.lx * cell;
        const by = originY + e.ly * cell;
        ctx.fillStyle = e.color;
        ctx.fillText(e.tag, bx, by);
      }
      ctx.restore();
    }
    renderOddEvenMarkers(ctx, puzzle, originX, originY, cell) {
      const map = puzzle.oddEvenMap;
      for (let r = 0; r < puzzle.rows; r++) {
        for (let c = 0; c < puzzle.cols; c++) {
          const marker = map[r][c];
          if (marker === 0) continue;
          const cx = originX + (c + 0.5) * cell;
          const cy = originY + (r + 0.5) * cell;
          if (marker === 1) {
            ctx.beginPath();
            ctx.arc(cx, cy, cell * 0.37, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(79, 70, 229, 0.13)";
            ctx.fill();
            ctx.strokeStyle = "rgba(79, 70, 229, 0.32)";
            ctx.lineWidth = 1.25;
            ctx.stroke();
          } else {
            const s = cell * 0.68;
            this.roundRectPath(ctx, cx - s / 2, cy - s / 2, s, s, cell * 0.12);
            ctx.fillStyle = "rgba(217, 119, 6, 0.13)";
            ctx.fill();
            ctx.strokeStyle = "rgba(217, 119, 6, 0.32)";
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }
        }
      }
    }
    renderConsecutiveBars(ctx, puzzle, originX, originY, cell) {
      const cH = puzzle.consecutiveH;
      const cV = puzzle.consecutiveV;
      const n = puzzle.size;
      const barLong = cell * 0.34;
      const barThick = Math.max(5, cell * 0.14);
      ctx.save();
      ctx.fillStyle = "#FFFFFF";
      ctx.strokeStyle = "#1E293B";
      ctx.lineWidth = 1.6;
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n - 1; c++) {
          if (!cH[r][c]) continue;
          const ex = originX + (c + 1) * cell;
          const ey = originY + (r + 0.5) * cell;
          this.roundRectPath(
            ctx,
            ex - barThick / 2,
            ey - barLong / 2,
            barThick,
            barLong,
            barThick / 2
          );
          ctx.fill();
          ctx.stroke();
        }
      }
      for (let r = 0; r < n - 1; r++) {
        for (let c = 0; c < n; c++) {
          if (!cV[r][c]) continue;
          const ex = originX + (c + 0.5) * cell;
          const ey = originY + (r + 1) * cell;
          this.roundRectPath(
            ctx,
            ex - barLong / 2,
            ey - barThick / 2,
            barLong,
            barThick,
            barThick / 2
          );
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    renderSkyscraperClues(ctx, puzzle, values, originX, originY, cell) {
      const sky = puzzle.skyscrapers;
      const n = puzzle.size;
      const fontPx = Math.max(11, Math.round(cell * 0.38));
      ctx.save();
      ctx.font = `700 ${fontPx}px "SpaceMono", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const colSolved = (c) => {
        for (let r = 0; r < n; r++) {
          if (values[r][c] !== puzzle.solution[r][c]) return false;
        }
        return true;
      };
      const rowSolved = (r) => {
        for (let c = 0; c < n; c++) {
          if (values[r][c] !== puzzle.solution[r][c]) return false;
        }
        return true;
      };
      for (let c = 0; c < n; c++) {
        const done = colSolved(c);
        const cx = originX + (c + 0.5) * cell;
        if (sky.top[c] > 0) {
          ctx.fillStyle = done ? "#059669" : "#2E58B8";
          ctx.fillText(String(sky.top[c]), cx, originY - cell * 0.44);
        }
        if (sky.bottom[c] > 0) {
          ctx.fillStyle = done ? "#059669" : "#2E58B8";
          ctx.fillText(String(sky.bottom[c]), cx, originY + n * cell + cell * 0.44);
        }
      }
      for (let r = 0; r < n; r++) {
        const done = rowSolved(r);
        const cy = originY + (r + 0.5) * cell;
        if (sky.left[r] > 0) {
          ctx.fillStyle = done ? "#059669" : "#2E58B8";
          ctx.fillText(String(sky.left[r]), originX - cell * 0.44, cy);
        }
        if (sky.right[r] > 0) {
          ctx.fillStyle = done ? "#059669" : "#2E58B8";
          ctx.fillText(String(sky.right[r]), originX + n * cell + cell * 0.44, cy);
        }
      }
      ctx.restore();
    }
    renderArrows(ctx, puzzle, originX, originY, cell) {
      const arrows = puzzle.arrows;
      const bulbR = cell * 0.37;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const arrow of arrows) {
        const [br, bc] = arrow.bulb;
        const bx = originX + (bc + 0.5) * cell;
        const by = originY + (br + 0.5) * cell;
        ctx.beginPath();
        ctx.arc(bx, by, bulbR, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(14, 116, 144, 0.11)";
        ctx.fill();
        ctx.strokeStyle = "rgba(14, 116, 144, 0.55)";
        ctx.lineWidth = 2;
        ctx.stroke();
        if (arrow.shaft.length === 0) continue;
        const pts = arrow.shaft.map(([sr, sc]) => ({
          x: originX + (sc + 0.5) * cell,
          y: originY + (sr + 0.5) * cell
        }));
        const dx0 = pts[0].x - bx;
        const dy0 = pts[0].y - by;
        const len0 = Math.hypot(dx0, dy0) || 1;
        const startX = bx + dx0 / len0 * bulbR;
        const startY = by + dy0 / len0 * bulbR;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        for (const pt of pts) {
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.strokeStyle = "rgba(14, 116, 144, 0.48)";
        ctx.lineWidth = Math.max(2.2, cell * 0.08);
        ctx.stroke();
        const tip = pts[pts.length - 1];
        const prev = pts.length >= 2 ? pts[pts.length - 2] : { x: bx, y: by };
        const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
        const headLen = cell * 0.24;
        ctx.beginPath();
        ctx.moveTo(
          tip.x - Math.cos(ang - 0.55) * headLen,
          tip.y - Math.sin(ang - 0.55) * headLen
        );
        ctx.lineTo(tip.x, tip.y);
        ctx.lineTo(
          tip.x - Math.cos(ang + 0.55) * headLen,
          tip.y - Math.sin(ang + 0.55) * headLen
        );
        ctx.strokeStyle = "rgba(14, 116, 144, 0.65)";
        ctx.lineWidth = Math.max(2.2, cell * 0.08);
        ctx.stroke();
      }
      ctx.restore();
    }
    renderCellNotes(ctx, cellNotes, x, y, cell, maxDigit, isKiller) {
      const cols = maxDigit === 4 ? 2 : maxDigit === 6 ? 3 : maxDigit === 9 ? 3 : 4;
      const rows = Math.ceil(maxDigit / cols);
      const topInset = isKiller ? cell * 0.24 : cell * 0.08;
      const padX = cell * 0.08;
      const padB = cell * 0.06;
      const availW = cell - padX * 2;
      const availH = cell - topInset - padB;
      const subW = availW / cols;
      const subH = availH / rows;
      const fontPx = Math.max(6, Math.floor(Math.min(subW, subH) * 0.84));
      ctx.save();
      ctx.font = `600 ${fontPx}px "VarelaRound", sans-serif`;
      ctx.fillStyle = "#64748B";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      cellNotes.forEach((d) => {
        const idx = d - 1;
        const nr = Math.floor(idx / cols);
        const nc = idx % cols;
        const nx = x + padX + (nc + 0.5) * subW;
        const ny = y + topInset + (nr + 0.5) * subH;
        ctx.fillText(digitToSymbol(d), nx, ny);
      });
      ctx.restore();
    }
    renderKillerCages(ctx, puzzle, values, originX, originY, cell) {
      const cages = puzzle.cages;
      const idGrid = this.cageIdGrid;
      if (!cages || !idGrid) return;
      const inset = Math.max(2.5, cell * 0.085);
      const size = puzzle.size;
      ctx.save();
      ctx.strokeStyle = "#64748B";
      ctx.lineWidth = 1.1;
      ctx.setLineDash([3.5, 2.5]);
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          const cid = idGrid[r][c];
          if (cid === -1) continue;
          const x = originX + c * cell;
          const y = originY + r * cell;
          const sameTop = r > 0 && idGrid[r - 1][c] === cid;
          const sameBottom = r < size - 1 && idGrid[r + 1][c] === cid;
          const sameLeft = c > 0 && idGrid[r][c - 1] === cid;
          const sameRight = c < size - 1 && idGrid[r][c + 1] === cid;
          ctx.beginPath();
          if (!sameTop) {
            ctx.moveTo(sameLeft ? x : x + inset, y + inset);
            ctx.lineTo(sameRight ? x + cell : x + cell - inset, y + inset);
          }
          if (!sameBottom) {
            ctx.moveTo(sameLeft ? x : x + inset, y + cell - inset);
            ctx.lineTo(sameRight ? x + cell : x + cell - inset, y + cell - inset);
          }
          if (!sameLeft) {
            ctx.moveTo(x + inset, sameTop ? y : y + inset);
            ctx.lineTo(x + inset, sameBottom ? y + cell : y + cell - inset);
          }
          if (!sameRight) {
            ctx.moveTo(x + cell - inset, sameTop ? y : y + inset);
            ctx.lineTo(x + cell - inset, sameBottom ? y + cell : y + cell - inset);
          }
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      const badgeFont = Math.max(8, Math.round(cell * 0.25));
      ctx.font = `700 ${badgeFont}px "SpaceMono", monospace`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      for (const cage of cages) {
        const [ar, ac] = cage.anchor;
        const x = originX + ac * cell + 2.5;
        const y = originY + ar * cell + 2;
        let allFilled = true;
        let currentSum = 0;
        for (const [cr, cc] of cage.cells) {
          if (values[cr][cc] === 0) {
            allFilled = false;
          } else {
            currentSum += values[cr][cc];
          }
        }
        const sumWrong = allFilled && currentSum !== cage.sum;
        const label = String(cage.sum);
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
        ctx.fillRect(x - 1, y - 0.5, tw + 2.5, badgeFont + 1);
        ctx.fillStyle = sumWrong ? "#DC2626" : "#334155";
        ctx.fillText(label, x, y);
      }
      ctx.restore();
    }
    roundRectPath(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }
  };

  // src/fireworks.ts
  var FIREWORK_PALETTES = [
    ["#60A5FA", "#FEF08A"],
    // Sky blue + warm gold
    ["#F59E0B", "#FDE68A"],
    // Amber gold + champagne
    ["#F43F5E", "#FDA4AF"],
    // Rose crimson + blush pink
    ["#34D399", "#A7F3D0"],
    // Emerald + mint
    ["#A78BFA", "#F472B6"],
    // Violet + magenta
    ["#38BDF8", "#FFFFFF"]
    // Cyan + bright starlight
  ];
  var CONFETTI_COLORS = [
    "#3B82F6",
    "#F59E0B",
    "#10B981",
    "#F43F5E",
    "#8B5CF6",
    "#06B6D4",
    "#FBBF24",
    "#EC4899"
  ];
  var MAX_SPARKS = 340;
  var MAX_CONFETTI = 90;
  var FireworksOverlay = class {
    canvas;
    ctx;
    container;
    onBurst;
    width = 360;
    height = 640;
    dpr = 1;
    active = false;
    elapsed = 0;
    nextAmbientBurst = 0;
    queue = [];
    rockets = [];
    sparks = [];
    confetti = [];
    flashes = [];
    constructor(canvas, container, options) {
      this.canvas = canvas;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not initialize fireworks 2D context");
      this.ctx = ctx;
      this.container = container;
      this.onBurst = options?.onBurst;
    }
    isActive() {
      return this.active || this.rockets.length > 0 || this.sparks.length > 0 || this.confetti.length > 0 || this.flashes.length > 0;
    }
    resize() {
      const rect = this.container.getBoundingClientRect();
      const w = Math.max(200, Math.round(rect.width || window.innerWidth));
      const h = Math.max(300, Math.round(rect.height || window.innerHeight));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (this.width === w && this.height === h && this.dpr === dpr) return;
      this.width = w;
      this.height = h;
      this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
    start() {
      this.resize();
      this.active = true;
      this.elapsed = 0;
      this.rockets = [];
      this.sparks = [];
      this.confetti = [];
      this.flashes = [];
      this.canvas.classList.remove("hidden");
      this.detonate(
        this.width * 0.5,
        this.height * 0.1,
        FIREWORK_PALETTES[1][0],
        FIREWORK_PALETTES[1][1],
        "chrysanthemum",
        1.15
      );
      this.detonate(
        this.width * 0.22,
        this.height * 0.12,
        FIREWORK_PALETTES[0][0],
        FIREWORK_PALETTES[0][1],
        "peony",
        0.95
      );
      this.spawnConfettiWave(38);
      this.queue = [
        { delay: 0.12, fromX: 0.84, targetX: 0.78, targetY: 0.11, style: "ring", intensity: 1.05, paletteIndex: 2 },
        { delay: 0.34, fromX: 0.18, targetX: 0.24, targetY: 0.9, style: "peony", intensity: 0.95, paletteIndex: 3 },
        { delay: 0.55, fromX: 0.5, targetX: 0.52, targetY: 0.09, style: "willow", intensity: 1.2, paletteIndex: 1 },
        { delay: 0.85, fromX: 0.82, targetX: 0.76, targetY: 0.9, style: "chrysanthemum", intensity: 0.95, paletteIndex: 4 },
        { delay: 1.15, fromX: 0.16, targetX: 0.22, targetY: 0.1, style: "chrysanthemum", intensity: 1.05, paletteIndex: 0 },
        { delay: 1.5, fromX: 0.78, targetX: 0.8, targetY: 0.1, style: "peony", intensity: 1.05, paletteIndex: 5 },
        { delay: 1.95, fromX: 0.38, targetX: 0.44, targetY: 0.11, style: "ring", intensity: 1.1, paletteIndex: 2 },
        { delay: 2.4, fromX: 0.68, targetX: 0.72, targetY: 0.89, style: "willow", intensity: 1, paletteIndex: 1 },
        { delay: 2.85, fromX: 0.26, targetX: 0.28, targetY: 0.09, style: "chrysanthemum", intensity: 1.05, paletteIndex: 3 }
      ];
      this.nextAmbientBurst = 3.6;
    }
    stop() {
      this.active = false;
      this.elapsed = 0;
      this.queue = [];
      this.rockets = [];
      this.sparks = [];
      this.confetti = [];
      this.flashes = [];
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.canvas.classList.add("hidden");
    }
    launchRocket(spec) {
      const startX = this.width * spec.fromX;
      const startY = this.height * 0.99;
      const tx = this.width * spec.targetX;
      const ty = this.height * spec.targetY;
      const flightTime = spec.targetY > 0.6 ? 0.22 : 0.46 + Math.random() * 0.12;
      const gravity = 280;
      const vx = (tx - startX) / flightTime;
      const vy = (ty - startY - 0.5 * gravity * flightTime * flightTime) / flightTime;
      const [primary, secondary] = FIREWORK_PALETTES[spec.paletteIndex % FIREWORK_PALETTES.length];
      this.rockets.push({
        x: startX,
        y: startY,
        vx,
        vy,
        targetY: ty,
        color: primary,
        secondaryColor: secondary,
        style: spec.style,
        intensity: spec.intensity,
        trail: [{ x: startX, y: startY }]
      });
    }
    detonate(x, y, primary, secondary, style, intensity) {
      this.onBurst?.(intensity);
      this.flashes.push({
        x,
        y,
        radius: (58 + Math.random() * 20) * intensity,
        color: secondary,
        life: 0,
        maxLife: 0.34
      });
      const baseCount = style === "chrysanthemum" ? 50 : style === "willow" ? 44 : style === "ring" ? 36 : 42;
      const room = Math.max(0, MAX_SPARKS - this.sparks.length);
      const count = Math.min(baseCount, room);
      for (let i = 0; i < count; i++) {
        const frac = i / Math.max(1, count);
        const angle = frac * Math.PI * 2 + (Math.random() - 0.5) * (style === "ring" ? 0.05 : 0.2);
        let speed;
        if (style === "ring") {
          speed = (145 + Math.random() * 18) * intensity;
        } else if (style === "chrysanthemum") {
          const inner = i % 3 === 0;
          speed = (inner ? 70 + Math.random() * 38 : 135 + Math.random() * 75) * intensity;
        } else if (style === "willow") {
          speed = (90 + Math.random() * 95) * intensity;
        } else {
          speed = (80 + Math.random() * 125) * intensity;
        }
        const useSecondary = style === "chrysanthemum" ? i % 3 === 0 : Math.random() < 0.35;
        const color = useSecondary ? secondary : primary;
        const maxLife = style === "willow" ? 1.15 + Math.random() * 0.45 : 0.72 + Math.random() * 0.45;
        this.sparks.push({
          x,
          y,
          prevX: x,
          prevY: y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          color,
          size: style === "willow" ? 2.4 + Math.random() * 1.4 : 2.6 + Math.random() * 1.8,
          life: 0,
          maxLife,
          drag: style === "willow" ? 0.948 : 0.954,
          gravity: style === "willow" ? 185 : 125,
          twinkle: Math.random() < 0.55,
          twinklePhase: Math.random() * Math.PI * 2
        });
      }
      const glints = Math.min(10, Math.max(0, MAX_SPARKS - this.sparks.length));
      for (let i = 0; i < glints; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = (24 + Math.random() * 44) * intensity;
        this.sparks.push({
          x,
          y,
          prevX: x,
          prevY: y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          color: "#FFFFFF",
          size: 1.8 + Math.random() * 1.2,
          life: 0,
          maxLife: 0.35 + Math.random() * 0.25,
          drag: 0.93,
          gravity: 65,
          twinkle: true,
          twinklePhase: Math.random() * Math.PI * 2
        });
      }
    }
    spawnConfettiWave(count) {
      const room = Math.max(0, MAX_CONFETTI - this.confetti.length);
      const n = Math.min(count, room);
      for (let i = 0; i < n; i++) {
        const fromLeft = i % 2 === 0;
        const x = fromLeft ? this.width * (0.04 + Math.random() * 0.34) : this.width * (0.62 + Math.random() * 0.34);
        const y = -12 - Math.random() * 48;
        this.confetti.push({
          x,
          y,
          vx: (fromLeft ? 1 : -1) * (18 + Math.random() * 52) + (Math.random() - 0.5) * 30,
          vy: 55 + Math.random() * 85,
          w: 5.5 + Math.random() * 4.5,
          h: 3.5 + Math.random() * 3.5,
          color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
          angle: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 7.5,
          flipPhase: Math.random() * Math.PI * 2,
          flipSpeed: 4 + Math.random() * 6,
          swayPhase: Math.random() * Math.PI * 2,
          swayAmp: 18 + Math.random() * 28,
          life: 0,
          maxLife: 3.2 + Math.random() * 2
        });
      }
    }
    update(dt) {
      if (!this.isActive()) return;
      const clampedDt = Math.min(0.05, Math.max(0, dt));
      if (clampedDt <= 0) return;
      if (this.active) {
        this.elapsed += clampedDt;
        for (let i = this.queue.length - 1; i >= 0; i--) {
          if (this.elapsed >= this.queue[i].delay) {
            this.launchRocket(this.queue[i]);
            this.queue.splice(i, 1);
          }
        }
        if (this.elapsed >= 1.15 && this.elapsed - clampedDt < 1.15) {
          this.spawnConfettiWave(26);
        }
        if (this.elapsed >= this.nextAmbientBurst && this.elapsed < 18) {
          const styles = ["peony", "willow", "ring", "chrysanthemum"];
          const isLeft = Math.random() < 0.5;
          this.launchRocket({
            delay: 0,
            fromX: isLeft ? 0.14 + Math.random() * 0.16 : 0.7 + Math.random() * 0.16,
            targetX: isLeft ? 0.18 + Math.random() * 0.24 : 0.58 + Math.random() * 0.24,
            targetY: 0.08 + Math.random() * 0.05,
            style: styles[Math.floor(Math.random() * styles.length)],
            intensity: 0.95 + Math.random() * 0.2,
            paletteIndex: Math.floor(Math.random() * FIREWORK_PALETTES.length)
          });
          if (this.confetti.length < 28) {
            this.spawnConfettiWave(12);
          }
          this.nextAmbientBurst = this.elapsed + 1.35 + Math.random() * 0.95;
        }
      }
      const rocketGravity = 280;
      for (let i = this.rockets.length - 1; i >= 0; i--) {
        const r = this.rockets[i];
        r.x += r.vx * clampedDt;
        r.y += r.vy * clampedDt;
        r.vy += rocketGravity * clampedDt;
        r.trail.push({ x: r.x, y: r.y });
        if (r.trail.length > 9) r.trail.shift();
        if (r.vy >= -25 || r.y <= r.targetY) {
          this.detonate(
            r.x,
            r.y,
            r.color,
            r.secondaryColor,
            r.style,
            r.intensity
          );
          this.rockets.splice(i, 1);
        }
      }
      for (let i = this.flashes.length - 1; i >= 0; i--) {
        const f = this.flashes[i];
        f.life += clampedDt;
        if (f.life >= f.maxLife) this.flashes.splice(i, 1);
      }
      const dragStep = clampedDt * 60;
      for (let i = this.sparks.length - 1; i >= 0; i--) {
        const s = this.sparks[i];
        s.prevX = s.x;
        s.prevY = s.y;
        const damp = Math.pow(s.drag, dragStep);
        s.vx *= damp;
        s.vy = s.vy * damp + s.gravity * clampedDt;
        s.x += s.vx * clampedDt;
        s.y += s.vy * clampedDt;
        s.life += clampedDt;
        s.twinklePhase += clampedDt * 24;
        if (s.life >= s.maxLife) this.sparks.splice(i, 1);
      }
      for (let i = this.confetti.length - 1; i >= 0; i--) {
        const c = this.confetti[i];
        c.life += clampedDt;
        c.vx *= Math.pow(0.985, dragStep);
        c.vy = Math.min(145, c.vy + 45 * clampedDt);
        c.swayPhase += clampedDt * 3.1;
        c.x += (c.vx + Math.sin(c.swayPhase) * c.swayAmp) * clampedDt;
        c.y += c.vy * clampedDt;
        c.angle += c.spin * clampedDt;
        c.flipPhase += c.flipSpeed * clampedDt;
        if (c.life >= c.maxLife || c.y > this.height + 24) {
          this.confetti.splice(i, 1);
        }
      }
    }
    render() {
      if (!this.isActive()) return;
      const ctx = this.ctx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.width, this.height);
      ctx.save();
      for (const c of this.confetti) {
        const fadeStart = c.maxLife * 0.72;
        const alpha = c.life < fadeStart ? 0.92 : Math.max(0, 0.92 * (1 - (c.life - fadeStart) / (c.maxLife - fadeStart)));
        if (alpha <= 0.01) continue;
        const scaleX = Math.max(0.18, Math.abs(Math.cos(c.flipPhase)));
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.angle);
        ctx.scale(scaleX, 1);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = c.color;
        ctx.fillRect(-c.w * 0.5, -c.h * 0.5, c.w, c.h);
        ctx.restore();
      }
      ctx.restore();
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (const f of this.flashes) {
        const p = f.life / f.maxLife;
        const alpha = (1 - p) * (1 - p) * 0.65;
        const rad = f.radius * (0.45 + p * 0.9);
        const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);
        grad.addColorStop(0, "#FFFFFF");
        grad.addColorStop(0.35, f.color);
        grad.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = alpha;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(f.x, f.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.lineCap = "round";
      for (const r of this.rockets) {
        for (let i = 1; i < r.trail.length; i++) {
          const tFrac = i / r.trail.length;
          ctx.globalAlpha = tFrac * 0.85;
          ctx.strokeStyle = i === r.trail.length - 1 ? "#FFFFFF" : r.secondaryColor;
          ctx.lineWidth = 1.4 + tFrac * 2.4;
          ctx.beginPath();
          ctx.moveTo(r.trail[i - 1].x, r.trail[i - 1].y);
          ctx.lineTo(r.trail[i].x, r.trail[i].y);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.arc(r.x, r.y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      for (const s of this.sparks) {
        const p = s.life / s.maxLife;
        let alpha = 1 - p * p;
        if (s.twinkle && p > 0.35) {
          alpha *= 0.55 + 0.45 * Math.sin(s.twinklePhase);
        }
        if (alpha <= 0.02) continue;
        const tailX = s.x - s.vx * 0.068;
        const tailY = s.y - s.vy * 0.068;
        ctx.globalAlpha = alpha * 0.38;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = Math.max(2.2, s.size * 1.9 * (1 - p * 0.35));
        ctx.beginPath();
        ctx.moveTo(tailX, tailY);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();
        ctx.globalAlpha = alpha * 0.92;
        ctx.strokeStyle = p < 0.22 ? "#FFFFFF" : s.color;
        ctx.lineWidth = Math.max(1.1, s.size * 0.85 * (1 - p * 0.4));
        ctx.beginPath();
        ctx.moveTo(tailX, tailY);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p < 0.3 ? "#FFFFFF" : s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, Math.max(1.1, s.size * 0.65 * (1 - p * 0.35)), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  };

  // src/globalLeaderboard.ts
  var WORKER_BASE_URL = "https://sudoku-score.aishiping.workers.dev";
  var SUBMIT_TIMEOUT_MS = 1e4;
  var FETCH_TIMEOUT_MS = 12e3;
  var lastCspViolationAt = 0;
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("securitypolicyviolation", (ev) => {
      const uri = ev.blockedURI || "";
      const directive = ev.effectiveDirective || ev.violatedDirective || "";
      if (uri.includes("sudoku-score.aishiping.workers.dev") || directive.startsWith("connect-src")) {
        lastCspViolationAt = Date.now();
      }
    });
  }
  function buildWorkerUrl(path) {
    const base = WORKER_BASE_URL.replace(/\/+$/, "");
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    return `${base}${cleanPath}`;
  }
  function classifyFetchError(err, startedAt) {
    if (lastCspViolationAt >= startedAt - 50 && Date.now() - lastCspViolationAt < 2e3) {
      return {
        reason: "csp",
        error: "Blocked by Content Security Policy (connect-src)"
      };
    }
    if (err instanceof Error && err.name === "AbortError") {
      return { reason: "timeout", error: "Request timed out" };
    }
    return {
      reason: "network",
      error: err instanceof Error ? err.message : "Network error"
    };
  }
  async function fetchWithTimeout(url, init, timeoutMs) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : 0;
    try {
      return await fetch(url, {
        mode: "cors",
        credentials: "omit",
        ...init,
        signal: controller ? controller.signal : void 0
      });
    } finally {
      if (timer) window.clearTimeout(timer);
    }
  }
  async function submitGlobalScore(payload) {
    const startedAt = Date.now();
    try {
      const res = await fetchWithTimeout(
        buildWorkerUrl("/api/score"),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            player_id: payload.player_id,
            player_name: payload.player_name,
            mode: payload.mode,
            score_delta: Math.max(0, Math.round(payload.score_delta))
          })
        },
        SUBMIT_TIMEOUT_MS
      );
      if (!res.ok) {
        return { ok: false, reason: "http", error: `HTTP ${res.status}` };
      }
      try {
        const data = await res.json();
        const totalScore = typeof data.total_score === "number" ? data.total_score : typeof data.totalScore === "number" ? data.totalScore : void 0;
        const gamesCleared = typeof data.games_cleared === "number" ? data.games_cleared : typeof data.gamesCleared === "number" ? data.gamesCleared : void 0;
        return { ok: true, totalScore, gamesCleared };
      } catch {
        return { ok: true };
      }
    } catch (err) {
      const classified = classifyFetchError(err, startedAt);
      return {
        ok: false,
        reason: classified.reason,
        error: classified.error
      };
    }
  }
  function extractRawRows(json) {
    if (Array.isArray(json)) return json;
    if (!json || typeof json !== "object") return null;
    const obj = json;
    for (const key of ["leaderboard", "results", "data", "rows", "items", "entries"]) {
      if (Array.isArray(obj[key])) {
        return obj[key];
      }
    }
    return null;
  }
  function parseNumber(val, fallback = 0) {
    if (typeof val === "number" && Number.isFinite(val)) return val;
    if (typeof val === "string" && val.trim() !== "") {
      const n = Number(val);
      if (Number.isFinite(n)) return n;
    }
    return fallback;
  }
  async function fetchGlobalLeaderboard(mode, limit = 50) {
    const startedAt = Date.now();
    try {
      const clampedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
      const url = buildWorkerUrl(
        `/api/leaderboard?mode=${encodeURIComponent(mode)}&limit=${clampedLimit}`
      );
      const res = await fetchWithTimeout(
        url,
        {
          method: "GET",
          cache: "no-store"
        },
        FETCH_TIMEOUT_MS
      );
      if (!res.ok) {
        return { ok: false, entries: [], reason: "http", error: `HTTP ${res.status}` };
      }
      const json = await res.json();
      const rawRows = extractRawRows(json);
      if (!rawRows) {
        return {
          ok: false,
          entries: [],
          reason: "parse",
          error: "Unexpected response format"
        };
      }
      const entries = [];
      for (let i = 0; i < rawRows.length; i++) {
        const item = rawRows[i];
        if (!item || typeof item !== "object") continue;
        const rec = item;
        const playerId = String(rec.player_id ?? rec.playerId ?? "");
        const playerName = String(rec.player_name ?? rec.playerName ?? rec.nickname ?? "Player").trim() || "Player";
        const totalScore = Math.max(
          0,
          Math.round(parseNumber(rec.total_score ?? rec.totalScore ?? rec.score, 0))
        );
        const gamesCleared = Math.max(
          0,
          Math.floor(
            parseNumber(
              rec.games_cleared ?? rec.gamesCleared ?? rec.games_played ?? rec.gamesPlayed,
              0
            )
          )
        );
        const rank = Math.max(1, Math.floor(parseNumber(rec.rank, i + 1)));
        entries.push({
          rank,
          player_id: playerId,
          player_name: playerName,
          mode,
          total_score: totalScore,
          games_cleared: gamesCleared
        });
      }
      return { ok: true, entries };
    } catch (err) {
      const classified = classifyFetchError(err, startedAt);
      return {
        ok: false,
        entries: [],
        reason: classified.reason,
        error: classified.error
      };
    }
  }

  // src/storage.ts
  var KEY_SETTINGS = "sudoku_settings_v1";
  var KEY_LEADERBOARD = "sudoku_leaderboard_v2";
  var KEY_NICKNAME = "sudoku_nickname_v1";
  var KEY_BEST_SCORE = "sudoku_best_score_v2";
  var KEY_PROGRESSION = "sudoku_progression_v1";
  var KEY_FEATURED_MODE = "sudoku_featured_mode_v1";
  var LOCAL_LANG_KEY = "sudoku_lang_v1";
  var LOCAL_PROGRESSION_KEY = "sudoku_progression_v1";
  var LOCAL_FEATURED_MODE_KEY = "sudoku_featured_mode";
  var DEFAULT_FEATURED_MODE = {
    variant: "classic",
    size: 9,
    difficulty: "easy"
  };
  var VALID_VARIANT_IDS = new Set(VARIANTS.map((v) => v.id));
  var VALID_GRID_SIZES = new Set(GRID_SIZES.map((g) => g.size));
  var VALID_DIFFICULTY_IDS = new Set(DIFFICULTIES.map((d) => d.id));
  function sanitizeFeaturedMode(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const obj = raw;
    if (typeof obj.variant !== "string" || !VALID_VARIANT_IDS.has(obj.variant)) {
      return null;
    }
    if (typeof obj.difficulty !== "string" || !VALID_DIFFICULTY_IDS.has(obj.difficulty)) {
      return null;
    }
    const variant = obj.variant;
    const difficulty = obj.difficulty;
    const vCfg = getVariantConfig(variant);
    const size = vCfg.supportsSizes && typeof obj.size === "number" && VALID_GRID_SIZES.has(obj.size) ? obj.size : vCfg.defaultSize;
    return { variant, size, difficulty };
  }
  function readRawCachedFeaturedMode() {
    try {
      const raw = window.localStorage.getItem(LOCAL_FEATURED_MODE_KEY);
      if (!raw) return null;
      return sanitizeFeaturedMode(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  function readCachedFeaturedMode() {
    return readRawCachedFeaturedMode() ?? { ...DEFAULT_FEATURED_MODE };
  }
  function writeCachedFeaturedMode(mode) {
    const clean = sanitizeFeaturedMode(mode) ?? DEFAULT_FEATURED_MODE;
    try {
      window.localStorage.setItem(LOCAL_FEATURED_MODE_KEY, JSON.stringify(clean));
    } catch {
    }
  }
  async function loadFeaturedMode() {
    const local = readRawCachedFeaturedMode();
    const remote = sanitizeFeaturedMode(
      await loadState(KEY_FEATURED_MODE, null)
    );
    if (local) {
      return local;
    }
    if (remote) {
      writeCachedFeaturedMode(remote);
      return remote;
    }
    return { ...DEFAULT_FEATURED_MODE };
  }
  async function saveFeaturedMode(mode) {
    const clean = sanitizeFeaturedMode(mode) ?? { ...DEFAULT_FEATURED_MODE };
    writeCachedFeaturedMode(clean);
    await saveState(KEY_FEATURED_MODE, clean);
    return clean;
  }
  function makeProgressionKey(variant, size, difficulty) {
    return `${variant}:${size}:${difficulty}`;
  }
  function readCachedProgression() {
    try {
      const raw = window.localStorage.getItem(LOCAL_PROGRESSION_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const clean = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
            clean[k] = Math.floor(v);
          }
        }
        return clean;
      }
    } catch {
    }
    return {};
  }
  function writeCachedProgression(prog) {
    try {
      window.localStorage.setItem(LOCAL_PROGRESSION_KEY, JSON.stringify(prog));
    } catch {
    }
  }
  async function loadProgression() {
    const local = readCachedProgression();
    const remote = await loadState(KEY_PROGRESSION, null);
    const merged = { ...local };
    if (remote && typeof remote === "object" && !Array.isArray(remote)) {
      for (const [k, v] of Object.entries(remote)) {
        if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
          merged[k] = Math.max(merged[k] ?? 0, Math.floor(v));
        }
      }
    }
    writeCachedProgression(merged);
    return merged;
  }
  async function saveProgression(prog) {
    writeCachedProgression(prog);
    await saveState(KEY_PROGRESSION, prog);
  }
  function readCachedLanguage() {
    try {
      const val = window.localStorage.getItem(LOCAL_LANG_KEY);
      if (val === "zh" || val === "en") return val;
    } catch {
    }
    return "en";
  }
  function writeCachedLanguage(lang) {
    try {
      window.localStorage.setItem(LOCAL_LANG_KEY, lang);
    } catch {
    }
  }
  var DEFAULT_SETTINGS = {
    language: "en",
    musicEnabled: true,
    sfxEnabled: true,
    autoClearNotes: true,
    highlightSameDigits: true
  };
  var LEGACY_SEED_IDS = /* @__PURE__ */ new Set([
    "seed-expert",
    "seed-samurai",
    "seed-1",
    "seed-2",
    "seed-cube",
    "seed-jigsaw",
    "seed-4",
    "seed-sky",
    "seed-6"
  ]);
  function isSeededEntry(entry) {
    if (!entry) return true;
    if (entry.isSeed === true) return true;
    if (typeof entry.id === "string" && (entry.id.startsWith("seed-") || LEGACY_SEED_IDS.has(entry.id))) {
      return true;
    }
    return false;
  }
  async function loadSettings() {
    const cachedLang = readCachedLanguage();
    const raw = await loadState(KEY_SETTINGS, null);
    if (!raw || typeof raw !== "object") {
      return { ...DEFAULT_SETTINGS, language: cachedLang };
    }
    const language = raw.language === "zh" || raw.language === "en" ? raw.language : cachedLang;
    writeCachedLanguage(language);
    return {
      language,
      musicEnabled: typeof raw.musicEnabled === "boolean" ? raw.musicEnabled : DEFAULT_SETTINGS.musicEnabled,
      sfxEnabled: typeof raw.sfxEnabled === "boolean" ? raw.sfxEnabled : DEFAULT_SETTINGS.sfxEnabled,
      autoClearNotes: typeof raw.autoClearNotes === "boolean" ? raw.autoClearNotes : DEFAULT_SETTINGS.autoClearNotes,
      highlightSameDigits: typeof raw.highlightSameDigits === "boolean" ? raw.highlightSameDigits : DEFAULT_SETTINGS.highlightSameDigits
    };
  }
  async function saveSettings(settings) {
    writeCachedLanguage(settings.language);
    await saveState(KEY_SETTINGS, settings);
  }
  var LOCAL_NICKNAME_KEY = "sudoku_nickname_v1";
  var LOCAL_DEVICE_DEFAULT_NAME_KEY = "sudoku_device_default_name_v1";
  var LOCAL_PLAYER_ID_KEY = "sudoku_player_id_v1";
  var LEGACY_DEFAULT_NAME = "PLAYER 1";
  var DEFAULT_NAME_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  var memoryDeviceDefaultName = null;
  var memoryPlayerId = null;
  function generatePlayerId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    bytes[6] = bytes[6] & 15 | 64;
    bytes[8] = bytes[8] & 63 | 128;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function getOrCreatePlayerId() {
    if (memoryPlayerId) {
      return memoryPlayerId;
    }
    try {
      const stored = window.localStorage.getItem(LOCAL_PLAYER_ID_KEY);
      if (typeof stored === "string" && stored.trim().length >= 8) {
        memoryPlayerId = stored.trim();
        return memoryPlayerId;
      }
    } catch {
    }
    const generated = generatePlayerId();
    memoryPlayerId = generated;
    try {
      window.localStorage.setItem(LOCAL_PLAYER_ID_KEY, generated);
    } catch {
    }
    return generated;
  }
  function generateUniqueDefaultNickname() {
    const bytes = new Uint8Array(4);
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    let suffix = "";
    for (let i = 0; i < bytes.length; i++) {
      suffix += DEFAULT_NAME_ALPHABET[bytes[i] % DEFAULT_NAME_ALPHABET.length];
    }
    return `Player-${suffix}`;
  }
  function getOrCreateDefaultNickname() {
    if (memoryDeviceDefaultName) {
      return memoryDeviceDefaultName;
    }
    try {
      const stored = window.localStorage.getItem(LOCAL_DEVICE_DEFAULT_NAME_KEY);
      if (typeof stored === "string" && stored.trim()) {
        const clean = stored.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 16);
        if (clean && clean.toUpperCase() !== LEGACY_DEFAULT_NAME) {
          memoryDeviceDefaultName = clean;
          return clean;
        }
      }
    } catch {
    }
    const generated = generateUniqueDefaultNickname();
    memoryDeviceDefaultName = generated;
    try {
      window.localStorage.setItem(LOCAL_DEVICE_DEFAULT_NAME_KEY, generated);
    } catch {
    }
    return generated;
  }
  function isLegacyDefaultName(name) {
    return name.trim().toUpperCase() === LEGACY_DEFAULT_NAME;
  }
  function readCachedNickname() {
    try {
      const val = window.localStorage.getItem(LOCAL_NICKNAME_KEY);
      if (typeof val === "string" && val.trim() && !isLegacyDefaultName(val)) {
        return sanitizeNickname(val);
      }
    } catch {
    }
    const def = getOrCreateDefaultNickname();
    writeCachedNickname(def);
    return def;
  }
  function writeCachedNickname(name) {
    try {
      window.localStorage.setItem(LOCAL_NICKNAME_KEY, sanitizeNickname(name));
    } catch {
    }
  }
  async function loadNickname() {
    const cached = readCachedNickname();
    const raw = await loadState(KEY_NICKNAME, null);
    if (typeof raw === "string" && raw.trim() && !isLegacyDefaultName(raw)) {
      const clean = sanitizeNickname(raw);
      writeCachedNickname(clean);
      return clean;
    }
    await saveState(KEY_NICKNAME, cached);
    return cached;
  }
  async function saveNickname(name) {
    const clean = sanitizeNickname(name);
    writeCachedNickname(clean);
    await saveState(KEY_NICKNAME, clean);
    return clean;
  }
  function sanitizeNickname(raw) {
    const cleaned = raw.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 16);
    return cleaned || getOrCreateDefaultNickname();
  }
  function makeLeaderboardVariantKey(entry) {
    return `${entry.nickname.trim().toLowerCase()}|${entry.variant}`;
  }
  function mergeLeaderboardByVariant(entries) {
    const byKey = /* @__PURE__ */ new Map();
    for (const entry of entries) {
      const key = makeLeaderboardVariantKey(entry);
      const prev = byKey.get(key);
      const entryGames = typeof entry.gamesPlayed === "number" && Number.isFinite(entry.gamesPlayed) && entry.gamesPlayed > 0 ? Math.floor(entry.gamesPlayed) : 1;
      if (!prev) {
        byKey.set(key, {
          ...entry,
          gamesPlayed: entryGames
        });
      } else {
        const prevGames = prev.gamesPlayed ?? 1;
        const newer = entry.createdAt >= prev.createdAt ? entry : prev;
        byKey.set(key, {
          ...newer,
          score: prev.score + entry.score,
          timeSeconds: prev.timeSeconds + entry.timeSeconds,
          mistakes: prev.mistakes + entry.mistakes,
          gamesPlayed: prevGames + entryGames,
          isSeed: Boolean(prev.isSeed && entry.isSeed)
        });
      }
    }
    return Array.from(byKey.values()).sort(
      (a, b) => b.score - a.score || a.timeSeconds - b.timeSeconds || b.createdAt - a.createdAt
    );
  }
  async function loadLeaderboard() {
    const raw = await loadState(KEY_LEADERBOARD, null);
    if (!Array.isArray(raw) || raw.length === 0) {
      return [];
    }
    let removedSeed = false;
    const valid = raw.filter((e) => {
      if (isSeededEntry(e)) {
        removedSeed = true;
        return false;
      }
      return typeof e.nickname === "string" && Number.isFinite(e.score) && Number.isFinite(e.timeSeconds);
    });
    const cleaned = mergeLeaderboardByVariant(valid).slice(0, 120);
    if (removedSeed) {
      await saveState(KEY_LEADERBOARD, cleaned);
      const topScore = cleaned.reduce((m, e) => Math.max(m, e.score), 0);
      await saveState(KEY_BEST_SCORE, topScore);
    }
    return cleaned;
  }
  async function addLeaderboardEntry(entry) {
    const list = await loadLeaderboard();
    const cleanName = sanitizeNickname(entry.nickname);
    const fullEntry = {
      ...entry,
      nickname: cleanName,
      gamesPlayed: 1,
      id: `run-${Date.now()}-${Math.floor(Math.random() * 1e4)}`,
      createdAt: Date.now(),
      isSeed: false
    };
    const key = makeLeaderboardVariantKey(fullEntry);
    const existingIdx = list.findIndex((e) => makeLeaderboardVariantKey(e) === key);
    let totalVariantScore = fullEntry.score;
    let gamesPlayed = 1;
    if (existingIdx >= 0) {
      const existing = list[existingIdx];
      totalVariantScore = existing.score + fullEntry.score;
      gamesPlayed = (existing.gamesPlayed ?? 1) + 1;
      list[existingIdx] = {
        ...existing,
        nickname: cleanName,
        size: fullEntry.size,
        difficulty: fullEntry.difficulty,
        score: totalVariantScore,
        timeSeconds: existing.timeSeconds + fullEntry.timeSeconds,
        mistakes: existing.mistakes + fullEntry.mistakes,
        gamesPlayed,
        createdAt: fullEntry.createdAt,
        isSeed: false
      };
    } else {
      list.push(fullEntry);
    }
    const trimmed = mergeLeaderboardByVariant(list).slice(0, 120);
    await saveState(KEY_LEADERBOARD, trimmed);
    const topScore = trimmed.reduce((m, e) => Math.max(m, e.score), 0);
    await saveState(KEY_BEST_SCORE, topScore);
    return { entries: trimmed, totalVariantScore, gamesPlayed };
  }
  function computeBasePoints(variant, size) {
    const variantCfg = getVariantConfig(variant);
    const sizeCfg = getGridSizeConfig(size);
    return Math.max(1, Math.round(14 * variantCfg.scoreMultiplier * sizeCfg.scoreMultiplier));
  }
  function computeLiveScore(params) {
    if (params.totalBlanks <= 0 || params.filledCount <= 0) return 0;
    const basePoints = computeBasePoints(params.variant, params.size);
    const diffCfg = getDifficultyConfig(params.difficulty);
    const progress = Math.min(1, Math.max(0, params.filledCount / params.totalBlanks));
    return Math.round(basePoints * diffCfg.multiplier * progress);
  }
  function computeCompletionScore(params) {
    const variantCfg = getVariantConfig(params.variant);
    const sizeCfg = getGridSizeConfig(params.size);
    const diffCfg = getDifficultyConfig(params.difficulty);
    const basePoints = computeBasePoints(params.variant, params.size);
    const par = params.variant === "samurai" ? sizeCfg.parSeconds[params.difficulty] * 3.2 : sizeCfg.parSeconds[params.difficulty];
    const speedRatio = Math.max(0, Math.min(1, (par - params.elapsedSeconds) / par));
    const timeBonus = Math.round(4 * speedRatio * sizeCfg.scoreMultiplier * variantCfg.scoreMultiplier);
    const mistakePenalty = params.mistakes * 1;
    const hintPenalty = params.hintsUsed * 1;
    const accuracyBonus = Math.max(0, 2 - mistakePenalty - hintPenalty);
    const totalScore = Math.max(
      1,
      Math.round((basePoints + timeBonus + accuracyBonus) * diffCfg.multiplier)
    );
    return {
      basePoints,
      timeBonus,
      accuracyBonus,
      difficultyMultiplier: diffCfg.multiplier,
      totalScore
    };
  }

  // src/sudoku/generator.ts
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }
  function makeEmptyGrid(rows, cols = rows) {
    return Array.from({ length: rows }, () => new Array(cols).fill(0));
  }
  function cloneGrid(grid) {
    return grid.map((row) => row.slice());
  }
  function generateBaseLatinBoxSolution(size, boxRows, boxCols) {
    const grid = makeEmptyGrid(size);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        grid[r][c] = (r % boxRows * boxCols + Math.floor(r / boxRows) + c) % size + 1;
      }
    }
    const digits = shuffle(Array.from({ length: size }, (_, i) => i + 1));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        grid[r][c] = digits[grid[r][c] - 1];
      }
    }
    const numBands = size / boxRows;
    const bandOrder = shuffle(Array.from({ length: numBands }, (_, i) => i));
    const rowOrder = [];
    for (const b of bandOrder) {
      const rowsInBand = shuffle(
        Array.from({ length: boxRows }, (_, i) => b * boxRows + i)
      );
      rowOrder.push(...rowsInBand);
    }
    const rowPermuted = rowOrder.map((r) => grid[r].slice());
    const numStacks = size / boxCols;
    const stackOrder = shuffle(Array.from({ length: numStacks }, (_, i) => i));
    const colOrder = [];
    for (const s of stackOrder) {
      const colsInStack = shuffle(
        Array.from({ length: boxCols }, (_, i) => s * boxCols + i)
      );
      colOrder.push(...colsInStack);
    }
    const finalGrid = makeEmptyGrid(size);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        finalGrid[r][c] = rowPermuted[r][colOrder[c]];
      }
    }
    if (boxRows === boxCols && Math.random() < 0.5) {
      const transposed = makeEmptyGrid(size);
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          transposed[r][c] = finalGrid[c][r];
        }
      }
      return transposed;
    }
    return finalGrid;
  }
  var DIAGONAL_FALLBACK_9X9 = [
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    [4, 5, 6, 7, 8, 9, 1, 2, 3],
    [7, 8, 9, 1, 2, 3, 4, 5, 6],
    [2, 3, 1, 5, 6, 4, 8, 9, 7],
    [5, 6, 4, 8, 9, 7, 2, 3, 1],
    [8, 9, 7, 2, 3, 1, 5, 6, 4],
    [3, 1, 2, 6, 4, 5, 9, 7, 8],
    [6, 4, 5, 9, 7, 8, 3, 1, 2],
    [9, 7, 8, 3, 1, 2, 6, 4, 5]
  ];
  var NONCONSEC_FALLBACK_9X9 = [
    [1, 3, 5, 2, 7, 9, 4, 6, 8],
    [4, 6, 8, 5, 1, 3, 7, 9, 2],
    [7, 9, 2, 8, 4, 6, 1, 3, 5],
    [2, 4, 6, 3, 8, 1, 5, 7, 9],
    [5, 7, 9, 6, 2, 4, 8, 1, 3],
    [8, 1, 3, 9, 5, 7, 2, 4, 6],
    [3, 5, 1, 7, 9, 2, 6, 8, 4],
    [6, 8, 4, 1, 3, 5, 9, 2, 7],
    [9, 2, 7, 4, 6, 8, 3, 5, 1]
  ];
  function applySquareSymmetry(grid) {
    const n = grid.length;
    let cur = cloneGrid(grid);
    const rot = Math.floor(Math.random() * 4);
    for (let k = 0; k < rot; k++) {
      const next = makeEmptyGrid(n);
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) next[c][n - 1 - r] = cur[r][c];
      }
      cur = next;
    }
    if (Math.random() < 0.5) {
      cur.reverse();
    }
    if (Math.random() < 0.5) {
      for (let r = 0; r < n; r++) cur[r].reverse();
    }
    return cur;
  }
  function generateDiagonal9x9Solution() {
    const size = 9;
    const grid = makeEmptyGrid(size);
    const rowMask = new Int32Array(size);
    const colMask = new Int32Array(size);
    const boxMask = new Int32Array(size);
    let mainDiagMask = 0;
    let antiDiagMask = 0;
    const fullMask = (1 << size) - 1;
    let steps = 0;
    function solve() {
      if (++steps > 25e3) return false;
      let bestR = -1;
      let bestC = -1;
      let bestCandidates = 0;
      let bestCount = 10;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (grid[r][c] !== 0) continue;
          const b2 = Math.floor(r / 3) * 3 + Math.floor(c / 3);
          let used = rowMask[r] | colMask[c] | boxMask[b2];
          if (r === c) used |= mainDiagMask;
          if (r + c === size - 1) used |= antiDiagMask;
          const avail = fullMask & ~used;
          if (avail === 0) return false;
          let cnt = 0;
          let tmp = avail;
          while (tmp) {
            tmp &= tmp - 1;
            cnt++;
          }
          if (cnt < bestCount) {
            bestCount = cnt;
            bestR = r;
            bestC = c;
            bestCandidates = avail;
            if (cnt === 1) break;
          }
        }
        if (bestCount === 1) break;
      }
      if (bestR === -1) return true;
      const digits2 = [];
      for (let d = 0; d < size; d++) {
        if (bestCandidates & 1 << d) digits2.push(d);
      }
      shuffle(digits2);
      const b = Math.floor(bestR / 3) * 3 + Math.floor(bestC / 3);
      const onMain = bestR === bestC;
      const onAnti = bestR + bestC === size - 1;
      for (const d of digits2) {
        const bit = 1 << d;
        grid[bestR][bestC] = d + 1;
        rowMask[bestR] |= bit;
        colMask[bestC] |= bit;
        boxMask[b] |= bit;
        if (onMain) mainDiagMask |= bit;
        if (onAnti) antiDiagMask |= bit;
        if (solve()) return true;
        grid[bestR][bestC] = 0;
        rowMask[bestR] &= ~bit;
        colMask[bestC] &= ~bit;
        boxMask[b] &= ~bit;
        if (onMain) mainDiagMask &= ~bit;
        if (onAnti) antiDiagMask &= ~bit;
      }
      return false;
    }
    if (solve()) return grid;
    const digits = shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const fallback = DIAGONAL_FALLBACK_9X9.map((row) => row.map((v) => digits[v - 1]));
    return applySquareSymmetry(fallback);
  }
  function generateWindow9x9Solution() {
    const size = 9;
    const grid = makeEmptyGrid(size);
    const rowMask = new Int32Array(size);
    const colMask = new Int32Array(size);
    const boxMask = new Int32Array(size);
    const winMask = new Int32Array(4);
    const fullMask = (1 << size) - 1;
    let steps = 0;
    function solve() {
      if (++steps > 3e4) return false;
      let bestR = -1;
      let bestC = -1;
      let bestAvail = 0;
      let bestCount = 10;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (grid[r][c] !== 0) continue;
          const b2 = Math.floor(r / 3) * 3 + Math.floor(c / 3);
          const w2 = getWindowIndex(r, c);
          let used = rowMask[r] | colMask[c] | boxMask[b2];
          if (w2 !== -1) used |= winMask[w2];
          const avail = fullMask & ~used;
          if (avail === 0) return false;
          let cnt = 0;
          let tmp = avail;
          while (tmp) {
            tmp &= tmp - 1;
            cnt++;
          }
          if (cnt < bestCount) {
            bestCount = cnt;
            bestR = r;
            bestC = c;
            bestAvail = avail;
            if (cnt === 1) break;
          }
        }
        if (bestCount === 1) break;
      }
      if (bestR === -1) return true;
      const digits2 = [];
      for (let d = 0; d < size; d++) {
        if (bestAvail & 1 << d) digits2.push(d);
      }
      shuffle(digits2);
      const b = Math.floor(bestR / 3) * 3 + Math.floor(bestC / 3);
      const w = getWindowIndex(bestR, bestC);
      for (const d of digits2) {
        const bit = 1 << d;
        grid[bestR][bestC] = d + 1;
        rowMask[bestR] |= bit;
        colMask[bestC] |= bit;
        boxMask[b] |= bit;
        if (w !== -1) winMask[w] |= bit;
        if (solve()) return true;
        grid[bestR][bestC] = 0;
        rowMask[bestR] &= ~bit;
        colMask[bestC] &= ~bit;
        boxMask[b] &= ~bit;
        if (w !== -1) winMask[w] &= ~bit;
      }
      return false;
    }
    if (solve()) return grid;
    steps = 0;
    for (let r = 0; r < size; r++) {
      grid[r].fill(0);
      rowMask[r] = 0;
      colMask[r] = 0;
      boxMask[r] = 0;
    }
    winMask.fill(0);
    if (solve()) return grid;
    const fallback = [
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
      [4, 5, 6, 7, 8, 9, 1, 2, 3],
      [7, 8, 9, 1, 2, 3, 4, 5, 6],
      [2, 3, 1, 6, 4, 5, 9, 7, 8],
      [5, 6, 4, 9, 7, 8, 3, 1, 2],
      [8, 9, 7, 3, 1, 2, 6, 4, 5],
      [3, 1, 2, 5, 6, 4, 8, 9, 7],
      [6, 4, 5, 8, 9, 7, 2, 3, 1],
      [9, 7, 8, 2, 3, 1, 5, 6, 4]
    ];
    const digits = shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    return applySquareSymmetry(fallback.map((row) => row.map((v) => digits[v - 1])));
  }
  function generateNonConsecutive9x9Solution() {
    const size = 9;
    const grid = makeEmptyGrid(size);
    const rowMask = new Int32Array(size);
    const colMask = new Int32Array(size);
    const boxMask = new Int32Array(size);
    const fullMask = (1 << size) - 1;
    let steps = 0;
    function solve() {
      if (++steps > 35e3) return false;
      let bestR = -1;
      let bestC = -1;
      let bestAvail = 0;
      let bestCount = 10;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (grid[r][c] !== 0) continue;
          const b2 = Math.floor(r / 3) * 3 + Math.floor(c / 3);
          let used = rowMask[r] | colMask[c] | boxMask[b2];
          if (r > 0 && grid[r - 1][c]) {
            const v = grid[r - 1][c];
            if (v > 1) used |= 1 << v - 2;
            if (v < 9) used |= 1 << v;
          }
          if (r < 8 && grid[r + 1][c]) {
            const v = grid[r + 1][c];
            if (v > 1) used |= 1 << v - 2;
            if (v < 9) used |= 1 << v;
          }
          if (c > 0 && grid[r][c - 1]) {
            const v = grid[r][c - 1];
            if (v > 1) used |= 1 << v - 2;
            if (v < 9) used |= 1 << v;
          }
          if (c < 8 && grid[r][c + 1]) {
            const v = grid[r][c + 1];
            if (v > 1) used |= 1 << v - 2;
            if (v < 9) used |= 1 << v;
          }
          const avail = fullMask & ~used;
          if (avail === 0) return false;
          let cnt = 0;
          let tmp = avail;
          while (tmp) {
            tmp &= tmp - 1;
            cnt++;
          }
          if (cnt < bestCount) {
            bestCount = cnt;
            bestR = r;
            bestC = c;
            bestAvail = avail;
            if (cnt === 1) break;
          }
        }
        if (bestCount === 1) break;
      }
      if (bestR === -1) return true;
      const digits = [];
      for (let d = 0; d < size; d++) {
        if (bestAvail & 1 << d) digits.push(d);
      }
      shuffle(digits);
      const b = Math.floor(bestR / 3) * 3 + Math.floor(bestC / 3);
      for (const d of digits) {
        const bit = 1 << d;
        grid[bestR][bestC] = d + 1;
        rowMask[bestR] |= bit;
        colMask[bestC] |= bit;
        boxMask[b] |= bit;
        if (solve()) return true;
        grid[bestR][bestC] = 0;
        rowMask[bestR] &= ~bit;
        colMask[bestC] &= ~bit;
        boxMask[b] &= ~bit;
      }
      return false;
    }
    if (solve()) return grid;
    let fb = applySquareSymmetry(NONCONSEC_FALLBACK_9X9);
    if (Math.random() < 0.5) {
      fb = fb.map((row) => row.map((v) => 10 - v));
    }
    return fb;
  }
  function generateJigsaw9x9() {
    const baseTemplate = JIGSAW_TEMPLATES[Math.floor(Math.random() * JIGSAW_TEMPLATES.length)];
    const transformed = applySquareSymmetry(baseTemplate);
    const perm = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    const regionMap = transformed.map((row) => row.map((id) => perm[id]));
    const size = 9;
    const grid = makeEmptyGrid(size);
    const rowMask = new Int32Array(size);
    const colMask = new Int32Array(size);
    const regMask = new Int32Array(size);
    const fullMask = (1 << size) - 1;
    let steps = 0;
    function solve() {
      if (++steps > 4e4) return false;
      let bestR = -1;
      let bestC = -1;
      let bestAvail = 0;
      let bestCount = 10;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (grid[r][c] !== 0) continue;
          const reg2 = regionMap[r][c];
          const avail = fullMask & ~(rowMask[r] | colMask[c] | regMask[reg2]);
          if (avail === 0) return false;
          let cnt = 0;
          let tmp = avail;
          while (tmp) {
            tmp &= tmp - 1;
            cnt++;
          }
          if (cnt < bestCount) {
            bestCount = cnt;
            bestR = r;
            bestC = c;
            bestAvail = avail;
            if (cnt === 1) break;
          }
        }
        if (bestCount === 1) break;
      }
      if (bestR === -1) return true;
      const digits = [];
      for (let d = 0; d < size; d++) {
        if (bestAvail & 1 << d) digits.push(d);
      }
      shuffle(digits);
      const reg = regionMap[bestR][bestC];
      for (const d of digits) {
        const bit = 1 << d;
        grid[bestR][bestC] = d + 1;
        rowMask[bestR] |= bit;
        colMask[bestC] |= bit;
        regMask[reg] |= bit;
        if (solve()) return true;
        grid[bestR][bestC] = 0;
        rowMask[bestR] &= ~bit;
        colMask[bestC] &= ~bit;
        regMask[reg] &= ~bit;
      }
      return false;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      steps = 0;
      for (let r = 0; r < size; r++) {
        grid[r].fill(0);
        rowMask[r] = 0;
        colMask[r] = 0;
        regMask[r] = 0;
      }
      if (solve()) {
        return { regionMap, solution: grid };
      }
    }
    const fbMap = cloneGrid(JIGSAW_TEMPLATES[0]);
    steps = 0;
    for (let r = 0; r < size; r++) {
      grid[r].fill(0);
      rowMask[r] = 0;
      colMask[r] = 0;
      regMask[r] = 0;
    }
    const savedRegionMap = regionMap;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) savedRegionMap[r][c] = fbMap[r][c];
    }
    solve();
    return { regionMap: savedRegionMap, solution: grid };
  }
  function solvePartial9x9(prefilled) {
    const grid = cloneGrid(prefilled);
    const rowMask = new Int32Array(9);
    const colMask = new Int32Array(9);
    const boxMask = new Int32Array(9);
    const fullMask = 511;
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        const v = grid[r][c];
        if (v === 0) continue;
        const bit = 1 << v - 1;
        const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
        if (rowMask[r] & bit || colMask[c] & bit || boxMask[b] & bit) return null;
        rowMask[r] |= bit;
        colMask[c] |= bit;
        boxMask[b] |= bit;
      }
    }
    let steps = 0;
    function dfs() {
      if (++steps > 2e4) return false;
      let br = -1;
      let bc = -1;
      let ba = 0;
      let best = 10;
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
          if (grid[r][c] !== 0) continue;
          const b2 = Math.floor(r / 3) * 3 + Math.floor(c / 3);
          const av = fullMask & ~(rowMask[r] | colMask[c] | boxMask[b2]);
          if (av === 0) return false;
          let cnt = 0;
          let tmp = av;
          while (tmp) {
            tmp &= tmp - 1;
            cnt++;
          }
          if (cnt < best) {
            best = cnt;
            br = r;
            bc = c;
            ba = av;
            if (cnt === 1) break;
          }
        }
        if (best === 1) break;
      }
      if (br === -1) return true;
      const digits = [];
      for (let d = 0; d < 9; d++) {
        if (ba & 1 << d) digits.push(d);
      }
      shuffle(digits);
      const b = Math.floor(br / 3) * 3 + Math.floor(bc / 3);
      for (const d of digits) {
        const bit = 1 << d;
        grid[br][bc] = d + 1;
        rowMask[br] |= bit;
        colMask[bc] |= bit;
        boxMask[b] |= bit;
        if (dfs()) return true;
        grid[br][bc] = 0;
        rowMask[br] &= ~bit;
        colMask[bc] &= ~bit;
        boxMask[b] &= ~bit;
      }
      return false;
    }
    return dfs() ? grid : null;
  }
  function computeStageProgress(stage) {
    const s = Math.max(1, Math.floor(stage));
    return 1 - Math.exp(-(s - 1) / 5.5);
  }
  function lerpBand(start, end, stage) {
    const t = computeStageProgress(stage);
    return start + (end - start) * t;
  }
  function generateSamuraiPuzzle(difficulty, stage) {
    const activeMask = buildSamuraiActiveMask();
    const solution = makeEmptyGrid(21, 21);
    const center = generateBaseLatinBoxSolution(9, 3, 3);
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        solution[6 + r][6 + c] = center[r][c];
      }
    }
    const cornerDefs = [
      { r0: 0, c0: 0, overlapR: 6, overlapC: 6, centerR: 0, centerC: 0 },
      { r0: 0, c0: 12, overlapR: 6, overlapC: 0, centerR: 0, centerC: 6 },
      { r0: 12, c0: 0, overlapR: 0, overlapC: 6, centerR: 6, centerC: 0 },
      { r0: 12, c0: 12, overlapR: 0, overlapC: 0, centerR: 6, centerC: 6 }
    ];
    for (const cd of cornerDefs) {
      const pre = makeEmptyGrid(9, 9);
      for (let dr = 0; dr < 3; dr++) {
        for (let dc = 0; dc < 3; dc++) {
          pre[cd.overlapR + dr][cd.overlapC + dc] = center[cd.centerR + dr][cd.centerC + dc];
        }
      }
      const solved = solvePartial9x9(pre) ?? generateBaseLatinBoxSolution(9, 3, 3);
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
          solution[cd.r0 + r][cd.c0 + c] = solved[r][c];
        }
      }
    }
    const givens = cloneGrid(solution);
    const ratioBands = {
      easy: [0.58, 0.5],
      medium: [0.47, 0.4],
      hard: [0.38, 0.32],
      expert: [0.3, 0.25]
    };
    const [startR, endR] = ratioBands[difficulty];
    const ratio = lerpBand(startR, endR, stage);
    const subBudget = difficulty === "expert" ? 1400 : difficulty === "hard" ? 1e3 : 700;
    for (const sg of SAMURAI_SUBGRIDS) {
      const sub = makeEmptyGrid(9, 9);
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) sub[r][c] = givens[sg.r0 + r][sg.c0 + c];
      }
      const coords = [];
      let currentBlanks = 0;
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
          if (sub[r][c] === 0) currentBlanks++;
          else coords.push([r, c]);
        }
      }
      shuffle(coords);
      const targetBlanks = Math.round(81 * (1 - ratio));
      for (const [r, c] of coords) {
        if (currentBlanks >= targetBlanks) break;
        const backup = sub[r][c];
        sub[r][c] = 0;
        const count = countSolutionsBounded(cloneGrid(sub), {
          size: 9,
          boxRows: 3,
          boxCols: 3,
          limit: 2,
          nodeBudget: subBudget
        });
        if (count === 1) {
          givens[sg.r0 + r][sg.c0 + c] = 0;
          currentBlanks++;
        } else {
          sub[r][c] = backup;
        }
      }
    }
    let totalBlanks = 0;
    for (let r = 0; r < 21; r++) {
      for (let c = 0; c < 21; c++) {
        if (activeMask[r][c] && givens[r][c] === 0) totalBlanks++;
      }
    }
    const difficultyRating = Math.round(totalBlanks * 2 + computeStageProgress(stage) * 40);
    return {
      variant: "samurai",
      size: 9,
      rows: 21,
      cols: 21,
      maxDigit: 9,
      boxRows: 3,
      boxCols: 3,
      difficulty,
      solution,
      givens,
      activeMask,
      totalBlanks,
      stage: Math.max(1, Math.floor(stage)),
      difficultyRating
    };
  }
  function generateCubeNetPuzzle(difficulty, stage) {
    const activeMask = buildCubeNetActiveMask();
    const solution = makeEmptyGrid(9, 12);
    const cells = [];
    for (const f of CUBE_FACES) {
      for (let r = f.r0; r < f.r0 + 3; r++) {
        for (let c = f.c0; c < f.c0 + 3; c++) {
          cells.push([r, c]);
        }
      }
    }
    const fullMask = 511;
    let steps = 0;
    function solveCube() {
      if (++steps > 35e3) return false;
      let bestIdx = -1;
      let bestAvail = 0;
      let bestCount = 10;
      for (let i = 0; i < cells.length; i++) {
        const [r2, c2] = cells[i];
        if (solution[r2][c2] !== 0) continue;
        let used = 0;
        for (const [pr, pc] of getCubeNetPeers(r2, c2)) {
          const pv = solution[pr][pc];
          if (pv > 0) used |= 1 << pv - 1;
        }
        const avail = fullMask & ~used;
        if (avail === 0) return false;
        let cnt = 0;
        let tmp = avail;
        while (tmp) {
          tmp &= tmp - 1;
          cnt++;
        }
        if (cnt < bestCount) {
          bestCount = cnt;
          bestIdx = i;
          bestAvail = avail;
          if (cnt === 1) break;
        }
      }
      if (bestIdx === -1) return true;
      const [r, c] = cells[bestIdx];
      const digits = [];
      for (let d = 0; d < 9; d++) {
        if (bestAvail & 1 << d) digits.push(d + 1);
      }
      shuffle(digits);
      for (const d of digits) {
        solution[r][c] = d;
        if (solveCube()) return true;
        solution[r][c] = 0;
      }
      return false;
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      steps = 0;
      for (let r = 0; r < 9; r++) solution[r].fill(0);
      if (solveCube()) break;
    }
    const ratioBands = {
      easy: [0.58, 0.5],
      medium: [0.46, 0.38],
      hard: [0.36, 0.3],
      expert: [0.28, 0.22]
    };
    const [startR, endR] = ratioBands[difficulty];
    const ratio = lerpBand(startR, endR, stage);
    const targetBlanks = Math.round(cells.length * (1 - ratio));
    const cubeBudget = difficulty === "expert" ? 2400 : difficulty === "hard" ? 1600 : 1200;
    function countCubeSolutions(board, nodeBudget) {
      let sols = 0;
      let nodes = 0;
      let timedOut = false;
      function dfs() {
        if (sols >= 2 || timedOut) return;
        if (++nodes > nodeBudget) {
          timedOut = true;
          return;
        }
        let br = -1;
        let bc = -1;
        let ba = 0;
        let best = 10;
        for (const [r, c] of cells) {
          if (board[r][c] !== 0) continue;
          let used = 0;
          for (const [pr, pc] of getCubeNetPeers(r, c)) {
            const pv = board[pr][pc];
            if (pv > 0) used |= 1 << pv - 1;
          }
          const avail = fullMask & ~used;
          if (avail === 0) return;
          let cnt = 0;
          let tmp = avail;
          while (tmp) {
            tmp &= tmp - 1;
            cnt++;
          }
          if (cnt < best) {
            best = cnt;
            br = r;
            bc = c;
            ba = avail;
            if (cnt === 1) break;
          }
        }
        if (br === -1) {
          sols++;
          return;
        }
        let mask = ba;
        while (mask && sols < 2 && !timedOut) {
          const bit = mask & -mask;
          mask ^= bit;
          const digit = (Math.clz32(bit) ^ 31) + 1;
          board[br][bc] = digit;
          dfs();
          board[br][bc] = 0;
        }
      }
      dfs();
      return timedOut ? -1 : sols;
    }
    let bestGivens = cloneGrid(solution);
    let bestBlanks = 0;
    const attempts = difficulty === "expert" ? 4 : difficulty === "hard" ? 2 : 1;
    for (let a = 0; a < attempts; a++) {
      const givens = cloneGrid(solution);
      const order = shuffle(cells.slice());
      let blanks = 0;
      for (const [r, c] of order) {
        if (blanks >= targetBlanks) break;
        const backup = givens[r][c];
        givens[r][c] = 0;
        if (countCubeSolutions(cloneGrid(givens), cubeBudget) === 1) {
          blanks++;
        } else {
          givens[r][c] = backup;
        }
      }
      if (blanks > bestBlanks) {
        bestBlanks = blanks;
        bestGivens = givens;
      }
      if (bestBlanks >= targetBlanks) break;
    }
    const difficultyRating = Math.round(bestBlanks * 4 + computeStageProgress(stage) * 35);
    return {
      variant: "cubenet",
      size: 9,
      rows: 9,
      cols: 12,
      maxDigit: 9,
      boxRows: 3,
      boxCols: 3,
      difficulty,
      solution,
      givens: bestGivens,
      activeMask,
      totalBlanks: bestBlanks,
      stage: Math.max(1, Math.floor(stage)),
      difficultyRating
    };
  }
  function countSolutionsBounded(board, opts) {
    const { size, boxRows, boxCols, diagonal, window: isWindow, nonConsecutive, regionMap, consecutiveH, consecutiveV, limit, nodeBudget } = opts;
    const rowMask = new Int32Array(size);
    const colMask = new Int32Array(size);
    const boxMask = new Int32Array(size);
    const winMask = isWindow ? new Int32Array(4) : null;
    let mainDiagMask = 0;
    let antiDiagMask = 0;
    const fullMask = (1 << size) - 1;
    const stacksPerRow = size / boxCols;
    const boxOf = (r, c) => regionMap ? regionMap[r][c] : Math.floor(r / boxRows) * stacksPerRow + Math.floor(c / boxCols);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const v = board[r][c];
        if (v === 0) continue;
        const bit = 1 << v - 1;
        const b = boxOf(r, c);
        const w = isWindow ? getWindowIndex(r, c) : -1;
        if (rowMask[r] & bit || colMask[c] & bit || boxMask[b] & bit || w !== -1 && winMask && winMask[w] & bit || diagonal && r === c && mainDiagMask & bit || diagonal && r + c === size - 1 && antiDiagMask & bit) {
          return 0;
        }
        rowMask[r] |= bit;
        colMask[c] |= bit;
        boxMask[b] |= bit;
        if (w !== -1 && winMask) winMask[w] |= bit;
        if (diagonal && r === c) mainDiagMask |= bit;
        if (diagonal && r + c === size - 1) antiDiagMask |= bit;
      }
    }
    let solutions = 0;
    let nodes = 0;
    let timedOut = false;
    function neighborMaskFor(r, c) {
      let allowed = fullMask;
      if (nonConsecutive) {
        let forbid = 0;
        if (r > 0 && board[r - 1][c]) {
          const v = board[r - 1][c];
          if (v > 1) forbid |= 1 << v - 2;
          if (v < size) forbid |= 1 << v;
        }
        if (r < size - 1 && board[r + 1][c]) {
          const v = board[r + 1][c];
          if (v > 1) forbid |= 1 << v - 2;
          if (v < size) forbid |= 1 << v;
        }
        if (c > 0 && board[r][c - 1]) {
          const v = board[r][c - 1];
          if (v > 1) forbid |= 1 << v - 2;
          if (v < size) forbid |= 1 << v;
        }
        if (c < size - 1 && board[r][c + 1]) {
          const v = board[r][c + 1];
          if (v > 1) forbid |= 1 << v - 2;
          if (v < size) forbid |= 1 << v;
        }
        allowed &= ~forbid;
      }
      if (consecutiveH && consecutiveV) {
        const checkPair = (nv, mustConsec) => {
          if (nv === 0) return;
          let adjBits = 0;
          if (nv > 1) adjBits |= 1 << nv - 2;
          if (nv < size) adjBits |= 1 << nv;
          if (mustConsec) {
            allowed &= adjBits;
          } else {
            allowed &= ~adjBits;
          }
        };
        if (c > 0) checkPair(board[r][c - 1], consecutiveH[r][c - 1]);
        if (c < size - 1) checkPair(board[r][c + 1], consecutiveH[r][c]);
        if (r > 0) checkPair(board[r - 1][c], consecutiveV[r - 1][c]);
        if (r < size - 1) checkPair(board[r + 1][c], consecutiveV[r][c]);
      }
      return allowed;
    }
    function dfs() {
      if (solutions >= limit || timedOut) return;
      if (++nodes > nodeBudget) {
        timedOut = true;
        return;
      }
      let bestR = -1;
      let bestC = -1;
      let bestAvail = 0;
      let bestCount = size + 1;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (board[r][c] !== 0) continue;
          const b2 = boxOf(r, c);
          const w2 = isWindow ? getWindowIndex(r, c) : -1;
          let used = rowMask[r] | colMask[c] | boxMask[b2];
          if (w2 !== -1 && winMask) used |= winMask[w2];
          if (diagonal) {
            if (r === c) used |= mainDiagMask;
            if (r + c === size - 1) used |= antiDiagMask;
          }
          let avail = fullMask & ~used;
          if (nonConsecutive || consecutiveH && consecutiveV) {
            avail &= neighborMaskFor(r, c);
          }
          if (avail === 0) return;
          let cnt = 0;
          let tmp = avail;
          while (tmp) {
            tmp &= tmp - 1;
            cnt++;
          }
          if (cnt < bestCount) {
            bestCount = cnt;
            bestR = r;
            bestC = c;
            bestAvail = avail;
            if (cnt === 1) break;
          }
        }
        if (bestCount === 1) break;
      }
      if (bestR === -1) {
        solutions++;
        return;
      }
      const b = boxOf(bestR, bestC);
      const w = isWindow ? getWindowIndex(bestR, bestC) : -1;
      const onMain = diagonal && bestR === bestC;
      const onAnti = diagonal && bestR + bestC === size - 1;
      let mask = bestAvail;
      while (mask && solutions < limit && !timedOut) {
        const bit = mask & -mask;
        mask ^= bit;
        const digit = Math.clz32(bit) ^ 31;
        board[bestR][bestC] = digit + 1;
        rowMask[bestR] |= bit;
        colMask[bestC] |= bit;
        boxMask[b] |= bit;
        if (w !== -1 && winMask) winMask[w] |= bit;
        if (onMain) mainDiagMask |= bit;
        if (onAnti) antiDiagMask |= bit;
        dfs();
        board[bestR][bestC] = 0;
        rowMask[bestR] &= ~bit;
        colMask[bestC] &= ~bit;
        boxMask[b] &= ~bit;
        if (w !== -1 && winMask) winMask[w] &= ~bit;
        if (onMain) mainDiagMask &= ~bit;
        if (onAnti) antiDiagMask &= ~bit;
      }
    }
    dfs();
    return timedOut ? -1 : solutions;
  }
  function rateBoardDifficulty(givens, opts) {
    const { size, boxRows, boxCols, diagonal, window: isWindow, nonConsecutive, regionMap, consecutiveH, consecutiveV } = opts;
    const board = cloneGrid(givens);
    const fullMask = (1 << size) - 1;
    const stacksPerRow = size / boxCols;
    const boxOf = (r, c) => regionMap ? regionMap[r][c] : Math.floor(r / boxRows) * stacksPerRow + Math.floor(c / boxCols);
    const rowMask = new Int32Array(size);
    const colMask = new Int32Array(size);
    const boxMask = new Int32Array(size);
    const winMask = isWindow ? new Int32Array(4) : null;
    let mainDiagMask = 0;
    let antiDiagMask = 0;
    let blanks = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const v = board[r][c];
        if (v === 0) {
          blanks++;
          continue;
        }
        const bit = 1 << v - 1;
        const b = boxOf(r, c);
        const w = isWindow ? getWindowIndex(r, c) : -1;
        rowMask[r] |= bit;
        colMask[c] |= bit;
        boxMask[b] |= bit;
        if (w !== -1 && winMask) winMask[w] |= bit;
        if (diagonal && r === c) mainDiagMask |= bit;
        if (diagonal && r + c === size - 1) antiDiagMask |= bit;
      }
    }
    const getCandidates = (r, c) => {
      const b = boxOf(r, c);
      const w = isWindow ? getWindowIndex(r, c) : -1;
      let used = rowMask[r] | colMask[c] | boxMask[b];
      if (w !== -1 && winMask) used |= winMask[w];
      if (diagonal) {
        if (r === c) used |= mainDiagMask;
        if (r + c === size - 1) used |= antiDiagMask;
      }
      let avail = fullMask & ~used;
      if (nonConsecutive) {
        let forbid = 0;
        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (const [dr, dc] of dirs) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= 0 && nr < size && nc >= 0 && nc < size && board[nr][nc]) {
            const v = board[nr][nc];
            if (v > 1) forbid |= 1 << v - 2;
            if (v < size) forbid |= 1 << v;
          }
        }
        avail &= ~forbid;
      }
      if (consecutiveH && consecutiveV) {
        const checkPair = (nv, mustConsec) => {
          if (nv === 0) return;
          let adjBits = 0;
          if (nv > 1) adjBits |= 1 << nv - 2;
          if (nv < size) adjBits |= 1 << nv;
          avail &= mustConsec ? adjBits : ~adjBits;
        };
        if (c > 0) checkPair(board[r][c - 1], consecutiveH[r][c - 1]);
        if (c < size - 1) checkPair(board[r][c + 1], consecutiveH[r][c]);
        if (r > 0) checkPair(board[r - 1][c], consecutiveV[r - 1][c]);
        if (r < size - 1) checkPair(board[r + 1][c], consecutiveV[r][c]);
      }
      return avail;
    };
    const place = (r, c, bit) => {
      const digit = (Math.clz32(bit) ^ 31) + 1;
      board[r][c] = digit;
      rowMask[r] |= bit;
      colMask[c] |= bit;
      boxMask[boxOf(r, c)] |= bit;
      const w = isWindow ? getWindowIndex(r, c) : -1;
      if (w !== -1 && winMask) winMask[w] |= bit;
      if (diagonal && r === c) mainDiagMask |= bit;
      if (diagonal && r + c === size - 1) antiDiagMask |= bit;
    };
    const boxCells = Array.from({ length: size }, () => []);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        boxCells[boxOf(r, c)].push([r, c]);
      }
    }
    let hiddenSingles = 0;
    let remaining = blanks;
    while (remaining > 0) {
      let progress = false;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (board[r][c] !== 0) continue;
          const avail = getCandidates(r, c);
          if (avail !== 0 && (avail & avail - 1) === 0) {
            place(r, c, avail);
            remaining--;
            progress = true;
          }
        }
      }
      if (progress) continue;
      for (let r = 0; r < size && !progress; r++) {
        for (let d = 0; d < size; d++) {
          const bit = 1 << d;
          if (rowMask[r] & bit) continue;
          let onlyC = -1;
          let count = 0;
          for (let c = 0; c < size; c++) {
            if (board[r][c] === 0 && getCandidates(r, c) & bit) {
              onlyC = c;
              if (++count > 1) break;
            }
          }
          if (count === 1 && onlyC !== -1) {
            place(r, onlyC, bit);
            remaining--;
            hiddenSingles++;
            progress = true;
            break;
          }
        }
      }
      if (progress) continue;
      for (let c = 0; c < size && !progress; c++) {
        for (let d = 0; d < size; d++) {
          const bit = 1 << d;
          if (colMask[c] & bit) continue;
          let onlyR = -1;
          let count = 0;
          for (let r = 0; r < size; r++) {
            if (board[r][c] === 0 && getCandidates(r, c) & bit) {
              onlyR = r;
              if (++count > 1) break;
            }
          }
          if (count === 1 && onlyR !== -1) {
            place(onlyR, c, bit);
            remaining--;
            hiddenSingles++;
            progress = true;
            break;
          }
        }
      }
      if (progress) continue;
      for (let b = 0; b < size && !progress; b++) {
        for (let d = 0; d < size; d++) {
          const bit = 1 << d;
          if (boxMask[b] & bit) continue;
          let onlyCell = null;
          let count = 0;
          for (const [r, c] of boxCells[b]) {
            if (board[r][c] === 0 && getCandidates(r, c) & bit) {
              onlyCell = [r, c];
              if (++count > 1) break;
            }
          }
          if (count === 1 && onlyCell) {
            place(onlyCell[0], onlyCell[1], bit);
            remaining--;
            hiddenSingles++;
            progress = true;
            break;
          }
        }
      }
      if (!progress) break;
    }
    let branchNodes = 0;
    if (remaining > 0) {
      let countBranchDfs = function() {
        if (++nodes > maxNodes) return true;
        let br = -1;
        let bc = -1;
        let ba = 0;
        let best = size + 1;
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            if (board[r][c] !== 0) continue;
            const av = getCandidates(r, c);
            if (av === 0) return false;
            let cnt = 0;
            let tmp = av;
            while (tmp) {
              tmp &= tmp - 1;
              cnt++;
            }
            if (cnt < best) {
              best = cnt;
              br = r;
              bc = c;
              ba = av;
              if (cnt === 1) break;
            }
          }
          if (best === 1) break;
        }
        if (br === -1) return true;
        if (best > 1) branchNodes += best - 1;
        const b = boxOf(br, bc);
        const w = isWindow ? getWindowIndex(br, bc) : -1;
        const onMain = diagonal && br === bc;
        const onAnti = diagonal && br + bc === size - 1;
        let mask = ba;
        while (mask) {
          const bit = mask & -mask;
          mask ^= bit;
          const digit = (Math.clz32(bit) ^ 31) + 1;
          board[br][bc] = digit;
          rowMask[br] |= bit;
          colMask[bc] |= bit;
          boxMask[b] |= bit;
          if (w !== -1 && winMask) winMask[w] |= bit;
          if (onMain) mainDiagMask |= bit;
          if (onAnti) antiDiagMask |= bit;
          if (countBranchDfs()) return true;
          board[br][bc] = 0;
          rowMask[br] &= ~bit;
          colMask[bc] &= ~bit;
          boxMask[b] &= ~bit;
          if (w !== -1 && winMask) winMask[w] &= ~bit;
          if (onMain) mainDiagMask &= ~bit;
          if (onAnti) antiDiagMask &= ~bit;
        }
        return false;
      };
      let nodes = 0;
      const maxNodes = 800;
      countBranchDfs();
    }
    const rating = Math.round(
      blanks * 2 + hiddenSingles * 3 + remaining * 8 + Math.min(branchNodes, 200) * 2
    );
    return {
      blanks,
      hiddenSingles,
      unsolvedAfterSingles: remaining,
      branchNodes,
      rating
    };
  }
  function generateKillerCages(solution, difficulty, stage) {
    const size = solution.length;
    const assigned = Array.from({ length: size }, () => new Int32Array(size).fill(-1));
    const cages = [];
    const dirs = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1]
    ];
    const coords = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) coords.push([r, c]);
    }
    shuffle(coords);
    const t = computeStageProgress(stage);
    const twoCellProb = difficulty === "easy" ? 0.52 - 0.08 * t : difficulty === "medium" ? 0.42 - 0.08 * t : difficulty === "hard" ? 0.3 - 0.08 * t : 0.18 - 0.08 * t;
    const maxCageLen = difficulty === "expert" ? 5 : 4;
    for (const [sr, sc] of coords) {
      if (assigned[sr][sc] !== -1) continue;
      const cageId = cages.length;
      const roll = Math.random();
      const targetLen = roll < twoCellProb ? 2 : roll < twoCellProb + 0.38 ? 3 : difficulty === "expert" && Math.random() < 0.35 + 0.25 * t ? 5 : 4;
      const cells = [[sr, sc]];
      const usedVals = /* @__PURE__ */ new Set([solution[sr][sc]]);
      assigned[sr][sc] = cageId;
      while (cells.length < targetLen) {
        const frontier = [];
        for (const [cr, cc] of cells) {
          for (const [dr, dc] of dirs) {
            const nr2 = cr + dr;
            const nc2 = cc + dc;
            if (nr2 >= 0 && nr2 < size && nc2 >= 0 && nc2 < size && assigned[nr2][nc2] === -1 && !usedVals.has(solution[nr2][nc2])) {
              frontier.push([nr2, nc2]);
            }
          }
        }
        if (frontier.length === 0) break;
        const [nr, nc] = frontier[Math.floor(Math.random() * frontier.length)];
        assigned[nr][nc] = cageId;
        usedVals.add(solution[nr][nc]);
        cells.push([nr, nc]);
      }
      if (cells.length === 1) {
        const val = solution[sr][sc];
        let merged = false;
        for (const [dr, dc] of shuffle(dirs.slice())) {
          const nr = sr + dr;
          const nc = sc + dc;
          if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
          const neighborId = assigned[nr][nc];
          if (neighborId !== -1 && neighborId < cages.length) {
            const neighborCage = cages[neighborId];
            if (neighborCage.cells.length < maxCageLen && !neighborCage.cells.some(([r, c]) => solution[r][c] === val)) {
              neighborCage.cells.push([sr, sc]);
              neighborCage.sum += val;
              neighborCage.anchor = pickAnchorCell(neighborCage.cells);
              assigned[sr][sc] = neighborId;
              merged = true;
              break;
            }
          }
        }
        if (merged) continue;
      }
      const sum = cells.reduce((acc, [r, c]) => acc + solution[r][c], 0);
      cages.push({
        id: cageId,
        cells,
        sum,
        anchor: pickAnchorCell(cells)
      });
    }
    return cages;
  }
  function pickAnchorCell(cells) {
    let best = cells[0];
    for (const cell of cells) {
      if (cell[0] < best[0] || cell[0] === best[0] && cell[1] < best[1]) {
        best = cell;
      }
    }
    return best;
  }
  function generateOddEvenMap(solution, givens, difficulty, stage) {
    const size = solution.length;
    const map = makeEmptyGrid(size);
    const blanks = [];
    const filled = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (givens[r][c] === 0) blanks.push([r, c]);
        else filled.push([r, c]);
      }
    }
    shuffle(blanks);
    shuffle(filled);
    const markerBands = {
      easy: [29, 25],
      medium: [24, 20],
      hard: [19, 15],
      expert: [14, 9]
    };
    const [startM, endM] = markerBands[difficulty];
    const blankTarget = Math.round(lerpBand(startM, endM, stage));
    const givenTarget = difficulty === "expert" ? 4 : 8;
    for (let i = 0; i < Math.min(blankTarget, blanks.length); i++) {
      const [r, c] = blanks[i];
      map[r][c] = solution[r][c] % 2 === 1 ? 1 : 2;
    }
    for (let i = 0; i < Math.min(givenTarget, filled.length); i++) {
      const [r, c] = filled[i];
      map[r][c] = solution[r][c] % 2 === 1 ? 1 : 2;
    }
    return map;
  }
  function buildConsecutiveMarkers(solution) {
    const n = solution.length;
    const consecutiveH = Array.from(
      { length: n },
      (_, r) => Array.from({ length: n - 1 }, (_2, c) => Math.abs(solution[r][c] - solution[r][c + 1]) === 1)
    );
    const consecutiveV = Array.from(
      { length: n - 1 },
      (_, r) => Array.from({ length: n }, (_2, c) => Math.abs(solution[r][c] - solution[r + 1][c]) === 1)
    );
    return { consecutiveH, consecutiveV };
  }
  function countVisibleSkyscrapers(line) {
    let maxH = 0;
    let count = 0;
    for (const h of line) {
      if (h > maxH) {
        maxH = h;
        count++;
      }
    }
    return count;
  }
  function buildSkyscraperClues(solution, difficulty, stage) {
    const n = solution.length;
    const top = [];
    const bottom = [];
    const left = [];
    const right = [];
    for (let c = 0; c < n; c++) {
      const col = Array.from({ length: n }, (_, r) => solution[r][c]);
      top.push(countVisibleSkyscrapers(col));
      bottom.push(countVisibleSkyscrapers(col.slice().reverse()));
    }
    for (let r = 0; r < n; r++) {
      const row = solution[r];
      left.push(countVisibleSkyscrapers(row));
      right.push(countVisibleSkyscrapers(row.slice().reverse()));
    }
    const hideBands = {
      easy: [0, 2],
      medium: [3, 5],
      hard: [6, 8],
      expert: [9, 12]
    };
    const [startH, endH] = hideBands[difficulty];
    const hideCount = Math.round(lerpBand(startH, endH, stage));
    const slots = [];
    for (let i = 0; i < n; i++) {
      slots.push({ arr: top, idx: i }, { arr: bottom, idx: i }, { arr: left, idx: i }, { arr: right, idx: i });
    }
    shuffle(slots);
    for (let i = 0; i < Math.min(hideCount, slots.length); i++) {
      slots[i].arr[slots[i].idx] = 0;
    }
    return { top, bottom, left, right };
  }
  function generateArrowClues(solution) {
    const n = solution.length;
    const used = Array.from({ length: n }, () => new Array(n).fill(false));
    const arrows = [];
    const dirs8 = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1]
    ];
    const bulbs = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (solution[r][c] >= 4) bulbs.push([r, c]);
      }
    }
    shuffle(bulbs);
    for (const [br, bc] of bulbs) {
      if (arrows.length >= 8) break;
      if (used[br][bc]) continue;
      const target = solution[br][bc];
      let bestShaft = null;
      const d1 = shuffle(dirs8.slice());
      outer: for (const [dr1, dc1] of d1) {
        const r1 = br + dr1;
        const c1 = bc + dc1;
        if (r1 < 0 || r1 >= n || c1 < 0 || c1 >= n || used[r1][c1]) continue;
        const v1 = solution[r1][c1];
        if (v1 >= target) continue;
        const d2 = shuffle(dirs8.slice());
        for (const [dr2, dc2] of d2) {
          const r2 = r1 + dr2;
          const c2 = c1 + dc2;
          if (r2 < 0 || r2 >= n || c2 < 0 || c2 >= n || used[r2][c2] || r2 === br && c2 === bc) continue;
          const v2 = solution[r2][c2];
          if (v1 + v2 === target) {
            bestShaft = [[r1, c1], [r2, c2]];
            break outer;
          }
          if (v1 + v2 < target) {
            for (const [dr3, dc3] of dirs8) {
              const r3 = r2 + dr3;
              const c3 = c2 + dc3;
              if (r3 < 0 || r3 >= n || c3 < 0 || c3 >= n || used[r3][c3] || r3 === br && c3 === bc || r3 === r1 && c3 === c1) continue;
              if (v1 + v2 + solution[r3][c3] === target) {
                bestShaft = [[r1, c1], [r2, c2], [r3, c3]];
                break outer;
              }
            }
          }
        }
      }
      if (bestShaft) {
        used[br][bc] = true;
        for (const [sr, sc] of bestShaft) used[sr][sc] = true;
        arrows.push({ bulb: [br, bc], shaft: bestShaft });
      }
    }
    return arrows;
  }
  function getClueRatioBand(size, variant, difficulty) {
    if (size === 4) {
      const bands2 = {
        easy: [0.625, 0.52],
        medium: [0.49, 0.41],
        hard: [0.38, 0.31],
        expert: [0.29, 0.25]
      };
      return bands2[difficulty];
    }
    if (size === 6) {
      if (variant === "skyscraper") {
        const bands3 = {
          easy: [0.46, 0.38],
          medium: [0.35, 0.28],
          hard: [0.26, 0.19],
          expert: [0.17, 0.11]
        };
        return bands3[difficulty];
      }
      const bands2 = {
        easy: [0.58, 0.5],
        medium: [0.47, 0.39],
        hard: [0.36, 0.3],
        expert: [0.27, 0.22]
      };
      return bands2[difficulty];
    }
    if (size === 12) {
      const bands2 = {
        easy: [0.64, 0.56],
        medium: [0.54, 0.46],
        hard: [0.44, 0.38],
        expert: [0.35, 0.29]
      };
      return bands2[difficulty];
    }
    if (size === 16) {
      const bands2 = {
        easy: [0.68, 0.6],
        medium: [0.58, 0.51],
        hard: [0.49, 0.42],
        expert: [0.4, 0.34]
      };
      return bands2[difficulty];
    }
    if (variant === "killer") {
      const bands2 = {
        easy: [0.36, 0.28],
        medium: [0.24, 0.16],
        hard: [0.14, 0.08],
        expert: [0.06, 0]
      };
      return bands2[difficulty];
    }
    if (variant === "consecutive") {
      const bands2 = {
        easy: [0.46, 0.38],
        medium: [0.35, 0.28],
        hard: [0.26, 0.2],
        expert: [0.18, 0.12]
      };
      return bands2[difficulty];
    }
    if (variant === "nonconsecutive" || variant === "window") {
      const bands2 = {
        easy: [0.48, 0.4],
        medium: [0.38, 0.31],
        hard: [0.29, 0.23],
        expert: [0.21, 0.15]
      };
      return bands2[difficulty];
    }
    if (variant === "arrow") {
      const bands2 = {
        easy: [0.5, 0.42],
        medium: [0.4, 0.33],
        hard: [0.31, 0.25],
        expert: [0.23, 0.17]
      };
      return bands2[difficulty];
    }
    if (variant === "oddeven") {
      const bands2 = {
        easy: [0.52, 0.44],
        medium: [0.42, 0.35],
        hard: [0.33, 0.27],
        expert: [0.25, 0.19]
      };
      return bands2[difficulty];
    }
    const bands = {
      easy: [0.58, 0.48],
      medium: [0.46, 0.38],
      hard: [0.36, 0.3],
      expert: [0.28, 0.22]
    };
    return bands[difficulty];
  }
  function carveClues(solution, size, boxRows, boxCols, variant, difficulty, stage, extra = {}) {
    const totalCells = size * size;
    const [startRatio, endRatio] = getClueRatioBand(size, variant, difficulty);
    const progress = computeStageProgress(stage);
    const ratio = startRatio + (endRatio - startRatio) * progress;
    const minClues = variant === "killer" ? difficulty === "expert" ? 0 : 6 : size;
    const targetClues = Math.max(minClues, Math.round(totalCells * ratio));
    const targetBlanks = totalCells - targetClues;
    if (size > 9) {
      const givens = cloneGrid(solution);
      const coords = [];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) coords.push([r, c]);
      }
      shuffle(coords);
      const rowClues = new Int32Array(size).fill(size);
      const colClues = new Int32Array(size).fill(size);
      const boxClues = new Int32Array(size).fill(size);
      const stacksPerRow = size / boxCols;
      const minFactor = difficulty === "expert" ? 0.5 : 0.65;
      const minPerUnit = Math.max(2, Math.floor(size * ratio * minFactor));
      let blanks = 0;
      for (const [r, c] of coords) {
        if (blanks >= targetBlanks) break;
        const b = Math.floor(r / boxRows) * stacksPerRow + Math.floor(c / boxCols);
        if (rowClues[r] <= minPerUnit || colClues[c] <= minPerUnit || boxClues[b] <= minPerUnit) {
          continue;
        }
        givens[r][c] = 0;
        rowClues[r]--;
        colClues[c]--;
        boxClues[b]--;
        blanks++;
      }
      const rating = Math.round(blanks * 2 + progress * 50);
      return { givens, rating };
    }
    if (variant === "killer") {
      const givens = cloneGrid(solution);
      const coords = [];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) coords.push([r, c]);
      }
      shuffle(coords);
      for (let i = 0; i < Math.min(targetBlanks, coords.length); i++) {
        const [r, c] = coords[i];
        givens[r][c] = 0;
      }
      const rating = Math.round(targetBlanks * 4 + (difficulty === "expert" ? 120 : 0) + progress * 45);
      return { givens, rating };
    }
    const solverBaseOpts = {
      size,
      boxRows,
      boxCols,
      diagonal: variant === "diagonal",
      window: variant === "window",
      nonConsecutive: variant === "nonconsecutive",
      regionMap: extra.regionMap,
      consecutiveH: extra.consecutiveH,
      consecutiveV: extra.consecutiveV
    };
    const nodeBudget = size === 9 ? difficulty === "expert" ? 4e3 : difficulty === "hard" ? 2400 : difficulty === "medium" ? 1600 : 1200 : difficulty === "expert" ? 1600 : 900;
    const sizeScale = totalCells / 81;
    const ratingBands = {
      easy: [75 * sizeScale, 118 * sizeScale],
      medium: [130 * sizeScale, 200 * sizeScale],
      hard: [215 * sizeScale, 340 * sizeScale],
      expert: [380 * sizeScale, 680 * sizeScale]
    };
    const [minRating, maxRating] = ratingBands[difficulty];
    const targetRating = minRating + (maxRating - minRating) * progress;
    const maxAttempts = difficulty === "expert" ? 6 : difficulty === "hard" ? 3 : difficulty === "medium" ? 2 : 2;
    const timeBudgetMs = difficulty === "expert" ? 90 : difficulty === "hard" ? 45 : 25;
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    let bestGivens = null;
    let bestMetrics = null;
    let bestScore = -Infinity;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (attempt > 0) {
        const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
        if (elapsed > timeBudgetMs) break;
      }
      const givens = cloneGrid(solution);
      const coords = [];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) coords.push([r, c]);
      }
      shuffle(coords);
      let blanks = 0;
      for (const [r, c] of coords) {
        if (blanks >= targetBlanks) break;
        const backup = givens[r][c];
        givens[r][c] = 0;
        const count = countSolutionsBounded(cloneGrid(givens), {
          ...solverBaseOpts,
          limit: 2,
          nodeBudget
        });
        if (count === 1) {
          blanks++;
        } else {
          givens[r][c] = backup;
        }
      }
      const metrics = rateBoardDifficulty(givens, solverBaseOpts);
      let candidateScore;
      if (difficulty === "expert") {
        const advancedBonus = metrics.unsolvedAfterSingles > 0 ? 500 : 0;
        const blankScore = metrics.blanks * 12;
        const ratingFit = -Math.abs(metrics.rating - targetRating) * 0.6 + Math.min(metrics.rating, maxRating * 1.4) * 0.5;
        candidateScore = advancedBonus + blankScore + ratingFit;
      } else {
        const bandPenalty = metrics.rating < minRating * 0.85 ? (minRating * 0.85 - metrics.rating) * 2 : metrics.rating > maxRating * 1.15 ? (metrics.rating - maxRating * 1.15) * 2.5 : 0;
        const blankDiff = Math.abs(metrics.blanks - targetBlanks) * 10;
        const ratingDiff = Math.abs(metrics.rating - targetRating);
        candidateScore = -bandPenalty - blankDiff - ratingDiff;
      }
      if (candidateScore > bestScore) {
        bestScore = candidateScore;
        bestGivens = givens;
        bestMetrics = metrics;
      }
    }
    return {
      givens: bestGivens ?? cloneGrid(solution),
      rating: bestMetrics?.rating ?? Math.round(targetRating)
    };
  }
  function generatePuzzle(variant, requestedSize, difficulty, stage = 1) {
    const safeStage = Math.max(1, Math.floor(stage));
    if (variant === "samurai") {
      return generateSamuraiPuzzle(difficulty, safeStage);
    }
    if (variant === "cubenet") {
      return generateCubeNetPuzzle(difficulty, safeStage);
    }
    const size = variant === "classic" ? requestedSize : variant === "skyscraper" ? 6 : 9;
    const sizeCfg = getGridSizeConfig(size);
    const { boxRows, boxCols } = sizeCfg;
    let solution;
    let regionMap;
    let consecutiveH;
    let consecutiveV;
    if (variant === "diagonal") {
      solution = generateDiagonal9x9Solution();
    } else if (variant === "window") {
      solution = generateWindow9x9Solution();
    } else if (variant === "nonconsecutive") {
      solution = generateNonConsecutive9x9Solution();
    } else if (variant === "jigsaw") {
      const res = generateJigsaw9x9();
      regionMap = res.regionMap;
      solution = res.solution;
    } else {
      solution = generateBaseLatinBoxSolution(size, boxRows, boxCols);
    }
    if (variant === "consecutive") {
      const markers = buildConsecutiveMarkers(solution);
      consecutiveH = markers.consecutiveH;
      consecutiveV = markers.consecutiveV;
    }
    const { givens, rating } = carveClues(
      solution,
      size,
      boxRows,
      boxCols,
      variant,
      difficulty,
      safeStage,
      { regionMap, consecutiveH, consecutiveV }
    );
    let totalBlanks = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (givens[r][c] === 0) totalBlanks++;
      }
    }
    const puzzle = {
      variant,
      size,
      rows: size,
      cols: size,
      maxDigit: size,
      boxRows,
      boxCols,
      difficulty,
      solution,
      givens,
      totalBlanks,
      stage: safeStage,
      difficultyRating: rating
    };
    if (variant === "oddeven") {
      puzzle.oddEvenMap = generateOddEvenMap(solution, givens, difficulty, safeStage);
    } else if (variant === "killer") {
      puzzle.cages = generateKillerCages(solution, difficulty, safeStage);
    } else if (variant === "jigsaw" && regionMap) {
      puzzle.regionMap = regionMap;
    } else if (variant === "consecutive" && consecutiveH && consecutiveV) {
      puzzle.consecutiveH = consecutiveH;
      puzzle.consecutiveV = consecutiveV;
    } else if (variant === "skyscraper") {
      puzzle.skyscrapers = buildSkyscraperClues(solution, difficulty, safeStage);
    } else if (variant === "arrow") {
      puzzle.arrows = generateArrowClues(solution);
    }
    return puzzle;
  }

  // src/main.ts
  function byId(id) {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Missing element #${id}`);
    return el;
  }
  function escapeHtml(raw) {
    return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  var SudokuApp = class {
    audio = new SudokuAudio();
    boardCanvas;
    fireworks;
    // Persistent state
    settings = {
      ...DEFAULT_SETTINGS,
      language: readCachedLanguage()
    };
    leaderboard = [];
    bestScore = 0;
    playerId = getOrCreatePlayerId();
    nickname = readCachedNickname();
    progression = readCachedProgression();
    featuredMode = readCachedFeaturedMode();
    featuredModeTouched = false;
    // Navigation state
    currentScreen = "title";
    previousScreen = "title";
    selectedVariant = this.featuredMode.variant;
    selectedSize = this.featuredMode.size;
    selectedDifficulty = this.featuredMode.difficulty;
    // Leaderboard state (Global Workers + D1 & Local fallback)
    lbTab = "global";
    lbFilterVariant = "all";
    lbGlobalVariant = this.featuredMode.variant;
    globalEntries = [];
    globalLoading = false;
    globalError = false;
    globalErrorReason = null;
    globalErrorDetail = "";
    globalFetchSeq = 0;
    globalSyncedForRun = false;
    // Active puzzle state
    puzzle = null;
    values = [];
    notes = [];
    wrongMask = [];
    history = [];
    selectedRow = 0;
    selectedCol = 0;
    notesMode = false;
    hintsLeft = 3;
    hintsUsed = 0;
    mistakes = 0;
    maxMistakes = 3;
    liveScore = 0;
    finalBreakdown = null;
    scoreSavedForRun = false;
    lastSavedVariantTotal = 0;
    elapsedSeconds = 0;
    filledCount = 0;
    paused = false;
    won = false;
    gameOver = false;
    completedUnits = /* @__PURE__ */ new Set();
    // Loop & DOM refs
    lastTs = 0;
    rafId = 0;
    gamepadCooldown = 0;
    screens;
    modalPause;
    modalSettings;
    modalResult;
    boardWrap;
    constructor() {
      this.screens = {
        title: byId("screen-title"),
        size: byId("screen-size"),
        difficulty: byId("screen-difficulty"),
        playing: byId("screen-playing"),
        gameover: byId("screen-playing"),
        leaderboard: byId("screen-leaderboard")
      };
      this.modalPause = byId("modal-pause");
      this.modalSettings = byId("modal-settings");
      this.modalResult = byId("modal-result");
      this.boardWrap = byId("board-wrap");
      const canvas = byId("sudoku-canvas");
      this.boardCanvas = new BoardCanvas(
        canvas,
        (r, c) => this.selectCell(r, c),
        (z) => this.syncZoomLabel(z)
      );
      const fxCanvas = byId("victory-fx-canvas");
      this.fireworks = new FireworksOverlay(fxCanvas, byId("app"), {
        onBurst: (intensity) => this.audio.playFireworkPop(intensity)
      });
      this.applyLanguage();
      this.bindEvents();
      this.registerWindowHandle();
      void this.hydrate();
      this.startLoop();
    }
    async hydrate() {
      const [settings, lb, nick, prog, featured] = await Promise.all([
        loadSettings(),
        loadLeaderboard(),
        loadNickname(),
        loadProgression(),
        loadFeaturedMode()
      ]);
      this.settings = settings;
      this.leaderboard = lb;
      this.bestScore = lb.reduce((m, e) => Math.max(m, e.score), 0);
      this.nickname = nick;
      for (const [k, v] of Object.entries(prog)) {
        this.progression[k] = Math.max(this.progression[k] ?? 0, v);
      }
      if (!this.featuredModeTouched) {
        this.featuredMode = featured;
      }
      this.audio.applySettings(this.settings);
      this.applyLanguage();
      this.syncSettingsUI();
      this.renderLeaderboard();
      this.syncWindowState();
    }
    syncFeaturedBanner() {
      byId("quick-desc").textContent = formatFeaturedModeDesc(
        this.settings.language,
        this.featuredMode.variant,
        this.featuredMode.size,
        this.featuredMode.difficulty
      );
    }
    setLanguage(lang) {
      if (this.settings.language === lang) return;
      this.settings.language = lang;
      void saveSettings(this.settings);
      this.applyLanguage();
      this.syncSettingsUI();
      this.syncWindowState();
    }
    toggleLanguage() {
      this.unlockAudio();
      this.audio.play("btn");
      this.setLanguage(this.settings.language === "en" ? "zh" : "en");
    }
    applyLanguage() {
      const lang = this.settings.language;
      const b = getBundle(lang);
      document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
      document.title = b.appTitle;
      byId("brand-title").textContent = b.appTitle;
      byId("brand-sub").textContent = b.appSubtitle;
      byId("btn-home-lb-label").textContent = b.leaderboard;
      byId("btn-home-sound").title = b.toggleSound;
      byId("btn-home-settings").title = b.settings;
      byId("btn-home-settings").setAttribute("aria-label", b.settings);
      byId("btn-home-lang").textContent = lang === "en" ? "\u4E2D\u6587" : "EN";
      byId("btn-play-lang").textContent = lang === "en" ? "\u4E2D\u6587" : "EN";
      byId("quick-badge").textContent = b.featuredMode;
      this.syncFeaturedBanner();
      byId("btn-quick-play").textContent = b.startGame;
      byId("variant-heading").textContent = b.selectVariantHeading;
      byId("size-back-label").textContent = b.variantsBack;
      byId("size-step-pill").textContent = b.step2of3;
      byId("size-title").textContent = b.selectGridSize;
      byId("size-desc").textContent = b.selectGridSizeDesc;
      byId("diff-title").textContent = b.selectDifficulty;
      byId("lbl-best").textContent = b.best;
      byId("lbl-score").textContent = b.score;
      byId("lbl-mistakes").textContent = b.mistakes;
      byId("lbl-undo").textContent = b.undo;
      byId("lbl-erase").textContent = b.erase;
      byId("lbl-notes").textContent = b.notes;
      byId("lbl-hint").textContent = b.hint;
      byId("btn-zoom-fit").textContent = b.zoomFit;
      this.syncNotesButton();
      byId("lb-back-label").textContent = b.back;
      byId("lb-title").textContent = b.leaderboard;
      this.syncLeaderboardHeader();
      byId("pause-title").textContent = b.gamePaused;
      byId("btn-pause-resume").textContent = b.resume;
      byId("btn-pause-restart").textContent = b.restartPuzzle;
      byId("btn-pause-menu").textContent = b.changeMode;
      byId("settings-title").textContent = b.settings;
      byId("lbl-set-player-name").textContent = b.playerNameLabel;
      byId("input-player-name").placeholder = getOrCreateDefaultNickname();
      byId("lbl-set-lang").textContent = b.languageLabel;
      byId("lbl-set-music").textContent = b.bgMusic;
      byId("lbl-set-sfx").textContent = b.sfx;
      byId("lbl-set-autoclear").textContent = b.autoClearNotes;
      byId("lbl-set-highlight").textContent = b.highlightSame;
      byId("btn-settings-done").textContent = b.done;
      byId("btn-lang-en").classList.toggle("active", lang === "en");
      byId("btn-lang-zh").classList.toggle("active", lang === "zh");
      byId("btn-result-continue").textContent = b.secondChance;
      byId("btn-result-again").textContent = b.newPuzzle;
      byId("btn-result-lb").textContent = b.viewLeaderboard;
      byId("btn-result-menu").textContent = b.mainMenu;
      this.buildStaticMenus();
      this.updateDifficultyHeader();
      this.renderLeaderboard();
      if (this.puzzle) {
        this.syncVariantLegend();
        this.syncPlayingHUD();
        if (this.paused) {
          const dCfg = b.difficulties[this.puzzle.difficulty];
          byId("pause-summary").textContent = `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} \xB7 ${dCfg.name} ${formatStageCompact(lang, this.puzzle.stage)}`;
        }
        if (this.gameOver) {
          this.showResultModal(this.won);
        }
      }
    }
    buildStaticMenus() {
      const b = getBundle(this.settings.language);
      const variantGrid = byId("variant-grid");
      variantGrid.innerHTML = "";
      for (const v of VARIANTS) {
        const vt = b.variants[v.id];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "select-card";
        btn.dataset.variant = v.id;
        btn.innerHTML = `
        <div class="card-icon-box" aria-hidden="true">${this.getVariantSvg(v.id)}</div>
        <div class="card-body">
          <div class="card-title-row">
            <span class="card-title">${vt.name}</span>
            <span class="card-badge">${v.scoreMultiplier.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1")}\xD7</span>
          </div>
          <div class="card-sub">${vt.tagline}</div>
        </div>
        <svg class="card-chevron" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
      `;
        btn.addEventListener("click", () => {
          this.unlockAudio();
          this.audio.play("btn");
          this.selectedVariant = v.id;
          if (v.supportsSizes) {
            this.showScreen("size");
          } else {
            this.selectedSize = v.defaultSize;
            this.updateDifficultyHeader();
            this.showScreen("difficulty");
          }
        });
        variantGrid.appendChild(btn);
      }
      const sizeGrid = byId("size-grid");
      sizeGrid.innerHTML = "";
      for (const g of GRID_SIZES) {
        const st = b.sizes[g.size];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "select-card";
        btn.dataset.size = String(g.size);
        btn.innerHTML = `
        <div class="card-icon-box" aria-hidden="true">
          <strong style="font-family:'SpaceMono',monospace;font-size:15px;">${g.size}\xD7${g.size}</strong>
        </div>
        <div class="card-body">
          <div class="card-title-row">
            <span class="card-title">${st.label}</span>
            <span class="card-badge">${g.scoreMultiplier}\xD7</span>
          </div>
          <div class="card-sub">${st.sub}</div>
        </div>
      `;
        btn.addEventListener("click", () => {
          this.unlockAudio();
          this.audio.play("btn");
          this.selectedSize = g.size;
          this.updateDifficultyHeader();
          this.showScreen("difficulty");
        });
        sizeGrid.appendChild(btn);
      }
      this.renderDifficultyCards();
      this.buildLeaderboardFilters();
    }
    renderDifficultyCards() {
      const lang = this.settings.language;
      const b = getBundle(lang);
      const vCfg = getVariantConfig(this.selectedVariant);
      const activeSize = vCfg.supportsSizes ? this.selectedSize : vCfg.defaultSize;
      const diffGrid = byId("difficulty-grid");
      diffGrid.innerHTML = "";
      for (const d of DIFFICULTIES) {
        const dt = b.difficulties[d.id];
        const progKey = makeProgressionKey(this.selectedVariant, activeSize, d.id);
        const nextStage = (this.progression[progKey] ?? 0) + 1;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "select-card";
        btn.dataset.difficulty = d.id;
        btn.innerHTML = `
        <div class="card-icon-box${d.id === "expert" ? " icon-expert" : ""}" aria-hidden="true">
          <strong style="font-family:'SpaceMono',monospace;font-size:17px;">${d.multiplier}\xD7</strong>
        </div>
        <div class="card-body">
          <div class="card-title-row">
            <span class="card-title">${dt.name}</span>
            <span class="card-badge-group">
              <span class="stage-pill">${formatStage(lang, nextStage)}</span>
              <span class="card-badge badge-${d.id}">${dt.pointsBadge}</span>
            </span>
          </div>
          <div class="card-sub">${dt.tagline}</div>
        </div>
        <svg class="card-chevron" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
      `;
        btn.addEventListener("click", () => {
          this.unlockAudio();
          this.audio.play("btn");
          this.selectedDifficulty = d.id;
          this.startNewGame(this.selectedVariant, this.selectedSize, this.selectedDifficulty);
        });
        diffGrid.appendChild(btn);
      }
    }
    getVariantSvg(id) {
      switch (id) {
        case "classic":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <line x1="10.3" y1="3" x2="10.3" y2="25"/><line x1="17.7" y1="3" x2="17.7" y2="25"/>
          <line x1="3" y1="10.3" x2="25" y2="10.3"/><line x1="3" y1="17.7" x2="25" y2="17.7"/>
        </svg>`;
        case "killer":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <rect x="6" y="6" width="16" height="9" rx="1.5" stroke-dasharray="3 2"/>
          <text x="8" y="12.5" font-size="6.5" fill="currentColor" stroke="none" font-family="SpaceMono,monospace" font-weight="700">14</text>
        </svg>`;
        case "jigsaw":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <path d="M3 12 H12 V8 H18 V16 H25" stroke-linejoin="round"/>
          <path d="M12 12 V20 H18 V25" stroke-linejoin="round"/>
        </svg>`;
        case "consecutive":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <line x1="14" y1="3" x2="14" y2="25" stroke-opacity="0.4"/>
          <line x1="3" y1="14" x2="25" y2="14" stroke-opacity="0.4"/>
          <rect x="12" y="6" width="4" height="6" rx="2" fill="#FFFFFF"/>
          <rect x="16.5" y="12" width="6" height="4" rx="2" fill="#FFFFFF"/>
        </svg>`;
        case "nonconsecutive":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <text x="6.5" y="16.5" font-size="8.5" fill="currentColor" stroke="none" font-family="SpaceMono,monospace" font-weight="700">\u22601</text>
          <line x1="21" y1="7" x2="7" y2="21" stroke-opacity="0.25"/>
        </svg>`;
        case "window":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <rect x="6" y="6" width="6.5" height="6.5" rx="1" fill="rgba(46,88,184,0.22)"/>
          <rect x="15.5" y="6" width="6.5" height="6.5" rx="1" fill="rgba(46,88,184,0.22)"/>
          <rect x="6" y="15.5" width="6.5" height="6.5" rx="1" fill="rgba(46,88,184,0.22)"/>
          <rect x="15.5" y="15.5" width="6.5" height="6.5" rx="1" fill="rgba(46,88,184,0.22)"/>
        </svg>`;
        case "skyscraper":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="4" y="15" width="5" height="9" rx="1" fill="rgba(46,88,184,0.18)"/>
          <rect x="11.5" y="6" width="5" height="18" rx="1" fill="rgba(46,88,184,0.3)"/>
          <rect x="19" y="11" width="5" height="13" rx="1" fill="rgba(46,88,184,0.18)"/>
        </svg>`;
        case "arrow":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="8" cy="20" r="4" fill="rgba(14,116,144,0.18)"/>
          <path d="M11 17 L21 7"/>
          <polyline points="15 7 21 7 21 13"/>
        </svg>`;
        case "diagonal":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <line x1="4" y1="4" x2="24" y2="24" stroke-dasharray="3 2"/>
          <line x1="24" y1="4" x2="4" y2="24" stroke-dasharray="3 2"/>
        </svg>`;
        case "oddeven":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <circle cx="9.5" cy="9.5" r="3.5" fill="rgba(79,70,229,0.2)"/>
          <rect x="15" y="15" width="7" height="7" rx="1.5" fill="rgba(217,119,6,0.22)"/>
        </svg>`;
        case "samurai":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6">
          <rect x="3" y="3" width="10" height="10" rx="1"/>
          <rect x="15" y="3" width="10" height="10" rx="1"/>
          <rect x="3" y="15" width="10" height="10" rx="1"/>
          <rect x="15" y="15" width="10" height="10" rx="1"/>
          <rect x="9" y="9" width="10" height="10" rx="1" fill="rgba(46,88,184,0.16)"/>
        </svg>`;
        case "cubenet":
          return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6">
          <rect x="8.5" y="4" width="5.5" height="5.5" rx="0.8"/>
          <rect x="3" y="9.5" width="5.5" height="5.5" rx="0.8"/>
          <rect x="8.5" y="9.5" width="5.5" height="5.5" rx="0.8" fill="rgba(46,88,184,0.22)"/>
          <rect x="14" y="9.5" width="5.5" height="5.5" rx="0.8"/>
          <rect x="19.5" y="9.5" width="5.5" height="5.5" rx="0.8"/>
          <rect x="8.5" y="15" width="5.5" height="5.5" rx="0.8"/>
        </svg>`;
      }
    }
    syncLeaderboardHeader() {
      const b = getBundle(this.settings.language);
      const isGlobal = this.lbTab === "global";
      byId("lb-arena-pill").textContent = isGlobal ? b.globalArena : b.localArena;
      byId("lb-subtitle").textContent = isGlobal ? b.lbGlobalSubtitle : b.lbSubtitle;
      const globalBtn = byId("btn-lb-tab-global");
      const localBtn = byId("btn-lb-tab-local");
      globalBtn.textContent = b.lbTabGlobal;
      localBtn.textContent = b.lbTabLocal;
      globalBtn.classList.toggle("active", isGlobal);
      localBtn.classList.toggle("active", !isGlobal);
      globalBtn.setAttribute("aria-selected", String(isGlobal));
      localBtn.setAttribute("aria-selected", String(!isGlobal));
    }
    setLeaderboardTab(tab) {
      if (this.lbTab === tab) {
        if (tab === "global" && (this.globalError || this.globalEntries.length === 0)) {
          void this.loadGlobalLeaderboard();
        }
        return;
      }
      this.lbTab = tab;
      this.syncLeaderboardHeader();
      this.buildLeaderboardFilters();
      if (tab === "global") {
        void this.loadGlobalLeaderboard();
      } else {
        this.renderLeaderboard();
      }
    }
    buildLeaderboardFilters() {
      const b = getBundle(this.settings.language);
      const varRow = byId("lb-variant-filters");
      varRow.innerHTML = "";
      if (this.lbTab === "global") {
        for (const v of VARIANTS) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = `filter-chip${v.id === this.lbGlobalVariant ? " active" : ""}`;
          chip.textContent = b.variants[v.id].shortName;
          chip.addEventListener("click", () => {
            this.audio.play("btn");
            if (this.lbGlobalVariant === v.id && !this.globalError) return;
            this.lbGlobalVariant = v.id;
            this.buildLeaderboardFilters();
            void this.loadGlobalLeaderboard();
          });
          varRow.appendChild(chip);
        }
        return;
      }
      const varItems = [
        { id: "all", label: b.allModes },
        ...VARIANTS.map((v) => ({ id: v.id, label: b.variants[v.id].shortName }))
      ];
      for (const item of varItems) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `filter-chip${item.id === this.lbFilterVariant ? " active" : ""}`;
        chip.textContent = item.label;
        chip.addEventListener("click", () => {
          this.audio.play("btn");
          this.lbFilterVariant = item.id;
          this.buildLeaderboardFilters();
          this.renderLeaderboard();
        });
        varRow.appendChild(chip);
      }
    }
    bindEvents() {
      const onFirstGesture = () => {
        this.unlockAudio();
      };
      window.addEventListener("pointerdown", onFirstGesture, { once: true });
      window.addEventListener("keydown", onFirstGesture, { once: true });
      byId("btn-home-lang").addEventListener("click", () => this.toggleLanguage());
      byId("btn-play-lang").addEventListener("click", () => this.toggleLanguage());
      byId("btn-lang-en").addEventListener("click", () => {
        this.audio.play("btn");
        this.setLanguage("en");
      });
      byId("btn-lang-zh").addEventListener("click", () => {
        this.audio.play("btn");
        this.setLanguage("zh");
      });
      const launchQuickPlay = () => {
        this.unlockAudio();
        this.audio.play("btn");
        const { variant, size, difficulty } = this.featuredMode;
        this.selectedVariant = variant;
        this.selectedSize = size;
        this.selectedDifficulty = difficulty;
        this.startNewGame(variant, size, difficulty);
      };
      byId("btn-quick-play").addEventListener("click", (e) => {
        e.stopPropagation();
        launchQuickPlay();
      });
      byId("quick-play-banner").addEventListener("click", launchQuickPlay);
      byId("btn-home-leaderboard").addEventListener("click", () => {
        this.unlockAudio();
        this.audio.play("btn");
        this.openLeaderboard("title");
      });
      byId("btn-home-settings").addEventListener("click", () => {
        this.unlockAudio();
        this.audio.play("btn");
        this.openSettings();
      });
      byId("btn-home-sound").addEventListener("click", () => {
        this.unlockAudio();
        const anyOn = this.settings.musicEnabled || this.settings.sfxEnabled;
        this.settings.musicEnabled = !anyOn;
        this.settings.sfxEnabled = !anyOn;
        this.audio.applySettings(this.settings);
        void saveSettings(this.settings);
        this.syncSettingsUI();
        if (!anyOn) this.audio.play("btn");
      });
      byId("btn-size-back").addEventListener("click", () => {
        this.audio.play("btn");
        this.showScreen("title");
      });
      byId("btn-diff-back").addEventListener("click", () => {
        this.audio.play("btn");
        if (getVariantConfig(this.selectedVariant).supportsSizes) {
          this.showScreen("size");
        } else {
          this.showScreen("title");
        }
      });
      byId("btn-lb-back").addEventListener("click", () => {
        this.audio.play("btn");
        this.showScreen(this.previousScreen === "leaderboard" ? "title" : this.previousScreen);
      });
      byId("btn-lb-tab-global").addEventListener("click", () => {
        this.audio.play("btn");
        this.setLeaderboardTab("global");
      });
      byId("btn-lb-tab-local").addEventListener("click", () => {
        this.audio.play("btn");
        this.setLeaderboardTab("local");
      });
      byId("btn-play-back").addEventListener("click", () => {
        this.audio.play("btn");
        this.closeAllModals();
        this.paused = false;
        this.showScreen("title");
      });
      byId("btn-play-restart").addEventListener("click", () => {
        this.audio.play("btn");
        this.restartCurrentPuzzle();
      });
      byId("btn-play-pause").addEventListener("click", () => {
        this.audio.play("btn");
        this.togglePause();
      });
      byId("btn-play-settings").addEventListener("click", () => {
        this.audio.play("btn");
        this.openSettings();
      });
      byId("btn-zoom-in").addEventListener("click", () => {
        this.audio.play("btn");
        this.boardCanvas.zoomIn();
      });
      byId("btn-zoom-out").addEventListener("click", () => {
        this.audio.play("btn");
        this.boardCanvas.zoomOut();
      });
      byId("btn-zoom-fit").addEventListener("click", () => {
        this.audio.play("btn");
        this.boardCanvas.resetView();
      });
      byId("btn-undo").addEventListener("click", () => this.undoMove());
      byId("btn-erase").addEventListener("click", () => this.eraseSelected());
      byId("btn-notes").addEventListener("click", () => this.toggleNotesMode());
      byId("btn-hint").addEventListener("click", () => this.useHint());
      byId("btn-pause-resume").addEventListener("click", () => {
        this.audio.play("btn");
        this.resumeGame();
      });
      byId("btn-pause-restart").addEventListener("click", () => {
        this.audio.play("btn");
        this.closeAllModals();
        this.restartCurrentPuzzle();
      });
      byId("btn-pause-menu").addEventListener("click", () => {
        this.audio.play("btn");
        this.closeAllModals();
        this.paused = false;
        this.showScreen("title");
      });
      const playerNameInput = byId("input-player-name");
      const commitPlayerName = (normalizeInput) => {
        const cleaned = sanitizeNickname(playerNameInput.value);
        this.nickname = cleaned;
        if (normalizeInput) {
          playerNameInput.value = cleaned;
        }
        void saveNickname(cleaned);
        this.syncWindowState();
      };
      playerNameInput.addEventListener("input", () => {
        if (playerNameInput.value.trim()) {
          commitPlayerName(false);
        }
      });
      playerNameInput.addEventListener("change", () => commitPlayerName(true));
      playerNameInput.addEventListener("blur", () => commitPlayerName(true));
      playerNameInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          playerNameInput.blur();
        }
      });
      const closeSettings = () => {
        commitPlayerName(true);
        this.audio.play("btn");
        this.modalSettings.classList.add("hidden");
        if (this.currentScreen === "playing" && !this.gameOver) {
          this.paused = false;
        }
      };
      byId("btn-settings-close").addEventListener("click", closeSettings);
      byId("btn-settings-done").addEventListener("click", closeSettings);
      byId("toggle-music").addEventListener("change", (e) => {
        this.settings.musicEnabled = e.target.checked;
        this.audio.applySettings(this.settings);
        void saveSettings(this.settings);
        this.syncSettingsUI();
      });
      byId("toggle-sfx").addEventListener("change", (e) => {
        this.settings.sfxEnabled = e.target.checked;
        this.audio.applySettings(this.settings);
        void saveSettings(this.settings);
        this.syncSettingsUI();
        if (this.settings.sfxEnabled) this.audio.play("btn");
      });
      byId("toggle-autoclear").addEventListener("change", (e) => {
        this.settings.autoClearNotes = e.target.checked;
        void saveSettings(this.settings);
      });
      byId("toggle-highlight").addEventListener("change", (e) => {
        this.settings.highlightSameDigits = e.target.checked;
        void saveSettings(this.settings);
      });
      byId("btn-result-continue").addEventListener("click", () => {
        this.audio.play("btn");
        this.maxMistakes += 1;
        this.gameOver = false;
        this.paused = false;
        this.modalResult.classList.add("hidden");
        this.syncPlayingHUD();
      });
      byId("btn-result-again").addEventListener("click", () => {
        this.audio.play("btn");
        this.closeAllModals();
        this.startNewGame(this.selectedVariant, this.selectedSize, this.selectedDifficulty);
      });
      byId("btn-result-lb").addEventListener("click", () => {
        this.audio.play("btn");
        this.closeAllModals();
        this.openLeaderboard("title");
      });
      byId("btn-result-menu").addEventListener("click", () => {
        this.audio.play("btn");
        this.closeAllModals();
        this.showScreen("title");
      });
      window.addEventListener("keydown", (ev) => this.handleKeyDown(ev));
      window.addEventListener("resize", () => {
        this.resizeBoard();
        this.fireworks.resize();
      });
      if (typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(() => this.resizeBoard());
        ro.observe(this.boardWrap);
      }
    }
    unlockAudio() {
      this.audio.unlockAndLoad();
    }
    showScreen(screen) {
      this.currentScreen = screen;
      for (const key of Object.keys(this.screens)) {
        if (key === "gameover") continue;
        this.screens[key].classList.toggle("active", key === screen);
      }
      if (screen === "playing") {
        requestAnimationFrame(() => this.resizeBoard());
      }
      this.syncWindowState();
    }
    openLeaderboard(returnTo) {
      this.previousScreen = returnTo;
      if (this.puzzle) {
        this.lbGlobalVariant = this.puzzle.variant;
      } else if (this.featuredMode) {
        this.lbGlobalVariant = this.featuredMode.variant;
      }
      this.syncLeaderboardHeader();
      this.buildLeaderboardFilters();
      this.showScreen("leaderboard");
      if (this.lbTab === "global") {
        void this.loadGlobalLeaderboard();
      } else {
        this.renderLeaderboard();
      }
    }
    async loadGlobalLeaderboard() {
      const seq = ++this.globalFetchSeq;
      const mode = this.lbGlobalVariant;
      this.globalLoading = true;
      this.globalError = false;
      this.globalErrorReason = null;
      this.globalErrorDetail = "";
      this.renderLeaderboard();
      const result = await fetchGlobalLeaderboard(mode, 50);
      if (seq !== this.globalFetchSeq) return;
      this.globalLoading = false;
      if (result.ok) {
        this.globalEntries = result.entries;
        this.globalError = false;
        this.globalErrorReason = null;
        this.globalErrorDetail = "";
      } else {
        this.globalEntries = [];
        this.globalError = true;
        this.globalErrorReason = result.reason ?? "network";
        this.globalErrorDetail = result.error ?? "";
      }
      this.renderLeaderboard();
    }
    updateDifficultyHeader() {
      const b = getBundle(this.settings.language);
      const vCfg = getVariantConfig(this.selectedVariant);
      const vt = b.variants[this.selectedVariant];
      const backLabel = byId("diff-back-label");
      const stepPill = byId("diff-step-pill");
      const selPill = byId("diff-selection-pill");
      const ruleEl = byId("diff-rule-summary");
      if (vCfg.supportsSizes) {
        backLabel.textContent = b.gridSizeBack;
        stepPill.textContent = b.step3of3;
        selPill.textContent = `${vt.shortName} \xB7 ${this.selectedSize}\xD7${this.selectedSize}`;
      } else {
        backLabel.textContent = b.variantsBack;
        stepPill.textContent = b.step2of2;
        selPill.textContent = `${vt.name} \xB7 ${vt.sizeTag}`;
      }
      ruleEl.textContent = vt.ruleSummary;
      this.renderDifficultyCards();
    }
    startNewGame(variant, size, difficulty) {
      const vCfg = getVariantConfig(variant);
      this.selectedVariant = variant;
      this.selectedSize = vCfg.supportsSizes ? size : vCfg.defaultSize;
      this.selectedDifficulty = difficulty;
      this.featuredMode = {
        variant: this.selectedVariant,
        size: this.selectedSize,
        difficulty: this.selectedDifficulty
      };
      this.featuredModeTouched = true;
      void saveFeaturedMode(this.featuredMode);
      this.syncFeaturedBanner();
      const progKey = makeProgressionKey(
        this.selectedVariant,
        this.selectedSize,
        this.selectedDifficulty
      );
      const nextStage = (this.progression[progKey] ?? 0) + 1;
      this.progression[progKey] = nextStage;
      void saveProgression(this.progression);
      this.puzzle = generatePuzzle(
        this.selectedVariant,
        this.selectedSize,
        this.selectedDifficulty,
        nextStage
      );
      this.renderDifficultyCards();
      this.resetBoardFromPuzzle();
      this.boardCanvas.resetView();
      this.closeAllModals();
      this.showScreen("playing");
      this.buildNumpad();
      this.syncVariantLegend();
      this.syncPlayingHUD();
      this.resizeBoard();
    }
    restartCurrentPuzzle() {
      if (!this.puzzle) return;
      this.resetBoardFromPuzzle();
      this.syncPlayingHUD();
    }
    resetBoardFromPuzzle() {
      if (!this.puzzle) return;
      const { rows, cols } = this.puzzle;
      this.values = this.puzzle.givens.map((row) => row.slice());
      this.notes = Array.from(
        { length: rows },
        () => Array.from({ length: cols }, () => /* @__PURE__ */ new Set())
      );
      this.wrongMask = Array.from(
        { length: rows },
        () => new Array(cols).fill(false)
      );
      this.history = [];
      this.notesMode = false;
      this.hintsLeft = this.puzzle.variant === "samurai" ? 5 : 3;
      this.hintsUsed = 0;
      this.mistakes = 0;
      this.maxMistakes = this.puzzle.variant === "samurai" ? 5 : 3;
      this.liveScore = 0;
      this.finalBreakdown = null;
      this.scoreSavedForRun = false;
      this.globalSyncedForRun = false;
      this.elapsedSeconds = 0;
      this.filledCount = 0;
      this.paused = false;
      this.won = false;
      this.gameOver = false;
      this.completedUnits.clear();
      this.boardCanvas.clearAnimations();
      this.fireworks.stop();
      this.selectedRow = 0;
      this.selectedCol = 0;
      outer: for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (isActiveCell(this.puzzle, r, c) && this.puzzle.givens[r][c] === 0) {
            this.selectedRow = r;
            this.selectedCol = c;
            break outer;
          }
        }
      }
      this.syncNotesButton();
    }
    buildNumpad() {
      if (!this.puzzle) return;
      const maxDigit = this.puzzle.maxDigit;
      const pad = byId("numpad");
      pad.innerHTML = "";
      pad.className = "numpad";
      if (maxDigit === 4) pad.classList.add("cols-4");
      else if (maxDigit === 6) pad.classList.add("cols-6");
      else if (maxDigit === 9) pad.classList.add("cols-9");
      else if (maxDigit === 12) pad.classList.add("cols-6-2row");
      else pad.classList.add("cols-8-2row");
      for (let d = 1; d <= maxDigit; d++) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "num-btn";
        btn.dataset.digit = String(d);
        btn.innerHTML = `<span class="num-digit">${digitToSymbol(d)}</span><span class="num-rem" id="num-rem-${d}"></span>`;
        btn.addEventListener("click", () => {
          this.unlockAudio();
          this.enterDigit(d);
        });
        pad.appendChild(btn);
      }
      this.updateNumpadCounts();
    }
    updateNumpadCounts() {
      if (!this.puzzle) return;
      const { rows, cols, maxDigit } = this.puzzle;
      const totalNeeded = new Int32Array(maxDigit + 1);
      const placed = new Int32Array(maxDigit + 1);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (!isActiveCell(this.puzzle, r, c)) continue;
          const sol = this.puzzle.solution[r][c];
          if (sol >= 1 && sol <= maxDigit) totalNeeded[sol]++;
          const v = this.values[r][c];
          if (v >= 1 && v <= maxDigit && !this.wrongMask[r][c]) {
            placed[v]++;
          }
        }
      }
      const pad = byId("numpad");
      for (let d = 1; d <= maxDigit; d++) {
        const rem = Math.max(0, totalNeeded[d] - placed[d]);
        const btn = pad.querySelector(`[data-digit="${d}"]`);
        if (!btn) continue;
        btn.classList.toggle("completed", rem === 0);
        const remEl = btn.querySelector(".num-rem");
        if (remEl) remEl.textContent = rem > 0 ? String(rem) : "";
      }
    }
    syncVariantLegend() {
      const el = byId("variant-legend");
      const zoomBar = byId("zoom-bar");
      if (!this.puzzle) {
        el.classList.add("hidden");
        zoomBar.classList.add("hidden");
        return;
      }
      const isSamurai = this.puzzle.variant === "samurai";
      zoomBar.classList.toggle("hidden", !isSamurai);
      this.syncZoomLabel(this.boardCanvas.getZoom());
      const legendHtml = getBundle(this.settings.language).variants[this.puzzle.variant].legendHtml;
      if (!legendHtml) {
        el.classList.add("hidden");
        return;
      }
      el.classList.remove("hidden");
      el.innerHTML = legendHtml;
    }
    syncZoomLabel(z) {
      const label = document.getElementById("zoom-label");
      if (label) label.textContent = `${Math.round(z * 100)}%`;
    }
    selectCell(row, col) {
      if (!this.puzzle || this.paused || this.gameOver) return;
      if (!isActiveCell(this.puzzle, row, col)) return;
      this.selectedRow = row;
      this.selectedCol = col;
      this.audio.play("tap");
      this.syncWindowState();
    }
    enterDigit(digit) {
      if (!this.puzzle || this.paused || this.gameOver) return;
      if (digit < 1 || digit > this.puzzle.maxDigit) return;
      const r = this.selectedRow;
      const c = this.selectedCol;
      if (!isActiveCell(this.puzzle, r, c)) return;
      if (this.puzzle.givens[r][c] > 0) return;
      if (this.values[r][c] === this.puzzle.solution[r][c] && !this.wrongMask[r][c]) {
        return;
      }
      const prevValue = this.values[r][c];
      const prevNotes = Array.from(this.notes[r][c]);
      if (this.notesMode) {
        if (prevValue > 0) {
          this.values[r][c] = 0;
          this.wrongMask[r][c] = false;
        }
        if (this.notes[r][c].has(digit)) {
          this.notes[r][c].delete(digit);
        } else {
          this.notes[r][c].add(digit);
        }
        this.history.push({
          row: r,
          col: c,
          prevValue,
          prevNotes,
          newValue: 0,
          newNotes: Array.from(this.notes[r][c]),
          wasCorrect: false,
          clearedPeerNotes: []
        });
        this.audio.play("note");
        this.syncPlayingHUD();
        return;
      }
      const isCorrect = this.puzzle.solution[r][c] === digit;
      this.values[r][c] = digit;
      this.notes[r][c].clear();
      this.wrongMask[r][c] = !isCorrect;
      const clearedPeerNotes = [];
      if (isCorrect) {
        this.filledCount = this.countCorrectFilled();
        this.refreshLiveScore();
        if (this.settings.autoClearNotes) {
          this.clearPeerNotes(r, c, digit, clearedPeerNotes);
        }
        this.boardCanvas.triggerPulse(r, c, "place");
        this.checkNewlyCompletedUnits(r, c);
        this.audio.play("place");
        navigator.vibrate?.(12);
      } else {
        this.mistakes++;
        this.boardCanvas.triggerPulse(r, c, "mistake");
        this.audio.play("mistake");
        navigator.vibrate?.([20, 30, 20]);
      }
      this.history.push({
        row: r,
        col: c,
        prevValue,
        prevNotes,
        newValue: digit,
        newNotes: [],
        wasCorrect: isCorrect,
        clearedPeerNotes
      });
      this.syncPlayingHUD();
      if (isCorrect && this.filledCount >= this.puzzle.totalBlanks) {
        this.handleVictory();
      } else if (!isCorrect && this.mistakes >= this.maxMistakes) {
        this.handleMistakeLimit();
      }
    }
    refreshLiveScore() {
      if (!this.puzzle) {
        this.liveScore = 0;
        return;
      }
      this.liveScore = computeLiveScore({
        variant: this.puzzle.variant,
        size: this.puzzle.size,
        difficulty: this.puzzle.difficulty,
        filledCount: this.filledCount,
        totalBlanks: this.puzzle.totalBlanks
      });
    }
    clearPeerNotes(r, c, digit, out) {
      if (!this.puzzle) return;
      for (const [pr, pc] of getPeers(this.puzzle, r, c)) {
        if (this.notes[pr][pc].has(digit)) {
          this.notes[pr][pc].delete(digit);
          out.push({ row: pr, col: pc, digit });
        }
      }
    }
    checkUnitCells(key, cells) {
      if (!this.puzzle || this.completedUnits.has(key)) return;
      for (const [rr, cc] of cells) {
        if (this.values[rr][cc] !== this.puzzle.solution[rr][cc]) return;
      }
      this.completedUnits.add(key);
      for (const [rr, cc] of cells) {
        this.boardCanvas.triggerPulse(rr, cc, "unit");
      }
    }
    checkNewlyCompletedUnits(r, c) {
      if (!this.puzzle) return;
      const { variant, size, boxRows, boxCols } = this.puzzle;
      if (variant === "cubenet") {
        for (const f of CUBE_FACES) {
          if (r >= f.r0 && r < f.r0 + 3 && c >= f.c0 && c < f.c0 + 3) {
            const cells = [];
            for (let rr = f.r0; rr < f.r0 + 3; rr++) {
              for (let cc = f.c0; cc < f.c0 + 3; cc++) cells.push([rr, cc]);
            }
            this.checkUnitCells(`face-${f.id}`, cells);
          }
        }
        return;
      }
      if (variant === "samurai") {
        for (const sg of SAMURAI_SUBGRIDS) {
          if (r >= sg.r0 && r < sg.r0 + 9 && c >= sg.c0 && c < sg.c0 + 9) {
            const rowCells2 = [];
            const colCells2 = [];
            for (let i = 0; i < 9; i++) {
              rowCells2.push([r, sg.c0 + i]);
              colCells2.push([sg.r0 + i, c]);
            }
            this.checkUnitCells(`s${sg.id}-r${r}`, rowCells2);
            this.checkUnitCells(`s${sg.id}-c${c}`, colCells2);
            const br0 = sg.r0 + Math.floor((r - sg.r0) / 3) * 3;
            const bc0 = sg.c0 + Math.floor((c - sg.c0) / 3) * 3;
            const boxCells = [];
            for (let rr = br0; rr < br0 + 3; rr++) {
              for (let cc = bc0; cc < bc0 + 3; cc++) boxCells.push([rr, cc]);
            }
            this.checkUnitCells(`s-box-${br0}-${bc0}`, boxCells);
          }
        }
        return;
      }
      const rowCells = [];
      const colCells = [];
      for (let i = 0; i < size; i++) {
        rowCells.push([r, i]);
        colCells.push([i, c]);
      }
      this.checkUnitCells(`r-${r}`, rowCells);
      this.checkUnitCells(`c-${c}`, colCells);
      if (variant === "jigsaw" && this.puzzle.regionMap) {
        const reg = this.puzzle.regionMap[r][c];
        const regCells = [];
        for (let rr = 0; rr < size; rr++) {
          for (let cc = 0; cc < size; cc++) {
            if (this.puzzle.regionMap[rr][cc] === reg) regCells.push([rr, cc]);
          }
        }
        this.checkUnitCells(`reg-${reg}`, regCells);
      } else {
        const br = Math.floor(r / boxRows);
        const bc = Math.floor(c / boxCols);
        const boxCells = [];
        for (let rr = br * boxRows; rr < (br + 1) * boxRows; rr++) {
          for (let cc = bc * boxCols; cc < (bc + 1) * boxCols; cc++) {
            boxCells.push([rr, cc]);
          }
        }
        this.checkUnitCells(`b-${br}-${bc}`, boxCells);
      }
      if (variant === "window") {
        const wIdx = getWindowIndex(r, c);
        if (wIdx !== -1) {
          const w = WINDOW_BOXES[wIdx];
          const wCells = [];
          for (let rr = w.r0; rr < w.r0 + 3; rr++) {
            for (let cc = w.c0; cc < w.c0 + 3; cc++) wCells.push([rr, cc]);
          }
          this.checkUnitCells(`win-${wIdx}`, wCells);
        }
      }
    }
    countCorrectFilled() {
      if (!this.puzzle) return 0;
      let count = 0;
      for (let r = 0; r < this.puzzle.rows; r++) {
        for (let c = 0; c < this.puzzle.cols; c++) {
          if (isActiveCell(this.puzzle, r, c) && this.puzzle.givens[r][c] === 0 && this.values[r][c] === this.puzzle.solution[r][c] && !this.wrongMask[r][c]) {
            count++;
          }
        }
      }
      return count;
    }
    undoMove() {
      if (!this.puzzle || this.paused || this.gameOver) return;
      const last = this.history.pop();
      if (!last) return;
      this.values[last.row][last.col] = last.prevValue;
      this.notes[last.row][last.col] = new Set(last.prevNotes);
      this.wrongMask[last.row][last.col] = last.prevValue > 0 && last.prevValue !== this.puzzle.solution[last.row][last.col];
      for (const item of last.clearedPeerNotes) {
        this.notes[item.row][item.col].add(item.digit);
      }
      this.selectedRow = last.row;
      this.selectedCol = last.col;
      this.filledCount = this.countCorrectFilled();
      this.refreshLiveScore();
      this.audio.play("erase");
      this.syncPlayingHUD();
    }
    eraseSelected() {
      if (!this.puzzle || this.paused || this.gameOver) return;
      const r = this.selectedRow;
      const c = this.selectedCol;
      if (!isActiveCell(this.puzzle, r, c) || this.puzzle.givens[r][c] > 0) return;
      const prevValue = this.values[r][c];
      const prevNotes = Array.from(this.notes[r][c]);
      if (prevValue === 0 && prevNotes.length === 0) return;
      this.values[r][c] = 0;
      this.wrongMask[r][c] = false;
      this.notes[r][c].clear();
      this.history.push({
        row: r,
        col: c,
        prevValue,
        prevNotes,
        newValue: 0,
        newNotes: [],
        wasCorrect: false,
        clearedPeerNotes: []
      });
      this.filledCount = this.countCorrectFilled();
      this.refreshLiveScore();
      this.audio.play("erase");
      this.syncPlayingHUD();
    }
    toggleNotesMode() {
      if (this.paused || this.gameOver) return;
      this.notesMode = !this.notesMode;
      this.audio.play("btn");
      this.syncNotesButton();
      this.syncWindowState();
    }
    syncNotesButton() {
      const b = getBundle(this.settings.language);
      const btn = byId("btn-notes");
      const badge = byId("notes-badge");
      btn.classList.toggle("active", this.notesMode);
      btn.setAttribute("aria-pressed", String(this.notesMode));
      badge.textContent = this.notesMode ? b.notesOn : b.notesOff;
    }
    useHint() {
      if (!this.puzzle || this.paused || this.gameOver) return;
      if (this.hintsLeft <= 0) {
        this.audio.play("mistake");
        return;
      }
      let targetR = this.selectedRow;
      let targetC = this.selectedCol;
      const isUnsolved = (r, c) => isActiveCell(this.puzzle, r, c) && this.puzzle.givens[r][c] === 0 && (this.values[r][c] !== this.puzzle.solution[r][c] || this.wrongMask[r][c]);
      if (!isUnsolved(targetR, targetC)) {
        let found = false;
        for (let r = 0; r < this.puzzle.rows && !found; r++) {
          for (let c = 0; c < this.puzzle.cols; c++) {
            if (isUnsolved(r, c)) {
              targetR = r;
              targetC = c;
              found = true;
              break;
            }
          }
        }
        if (!found) return;
      }
      this.hintsLeft--;
      this.hintsUsed++;
      this.selectedRow = targetR;
      this.selectedCol = targetC;
      const correctDigit = this.puzzle.solution[targetR][targetC];
      this.values[targetR][targetC] = correctDigit;
      this.wrongMask[targetR][targetC] = false;
      this.notes[targetR][targetC].clear();
      if (this.settings.autoClearNotes) {
        this.clearPeerNotes(targetR, targetC, correctDigit, []);
      }
      this.filledCount = this.countCorrectFilled();
      this.refreshLiveScore();
      this.boardCanvas.triggerPulse(targetR, targetC, "hint");
      this.audio.play("hint");
      this.syncPlayingHUD();
      if (this.filledCount >= this.puzzle.totalBlanks) {
        this.handleVictory();
      }
    }
    getPlayerVariantTotal(variant) {
      const keyName = sanitizeNickname(this.nickname).trim().toLowerCase();
      const existing = this.leaderboard.find(
        (e) => e.variant === variant && e.nickname.trim().toLowerCase() === keyName
      );
      return existing ? existing.score : 0;
    }
    getVariantTopScore(variant) {
      let top = 0;
      for (const e of this.leaderboard) {
        if (e.variant === variant && e.score > top) {
          top = e.score;
        }
      }
      return top;
    }
    handleVictory() {
      if (!this.puzzle) return;
      this.won = true;
      this.gameOver = true;
      this.paused = false;
      this.audio.playVictoryFanfare();
      this.boardCanvas.triggerVictoryBurst();
      navigator.vibrate?.([15, 40, 25, 40, 45]);
      const breakdown = computeCompletionScore({
        variant: this.puzzle.variant,
        size: this.puzzle.size,
        difficulty: this.puzzle.difficulty,
        elapsedSeconds: this.elapsedSeconds,
        mistakes: this.mistakes,
        hintsUsed: this.hintsUsed,
        liveScore: this.liveScore
      });
      this.finalBreakdown = breakdown;
      this.liveScore = breakdown.totalScore;
      this.lastSavedVariantTotal = this.getPlayerVariantTotal(this.puzzle.variant) + breakdown.totalScore;
      if (this.lastSavedVariantTotal > this.bestScore) {
        this.bestScore = this.lastSavedVariantTotal;
      }
      this.showResultModal(true);
      this.fireworks.start();
      this.syncPlayingHUD();
      void this.autoSaveVictoryScore();
    }
    handleMistakeLimit() {
      this.won = false;
      this.gameOver = true;
      this.paused = false;
      this.fireworks.stop();
      this.showResultModal(false);
      this.syncPlayingHUD();
    }
    showResultModal(isWin) {
      if (!this.puzzle) return;
      const lang = this.settings.language;
      const b = getBundle(lang);
      const dName = b.difficulties[this.puzzle.difficulty].name;
      const icon = byId("result-icon");
      const title = byId("result-title");
      const subtitle = byId("result-subtitle");
      const breakdownEl = byId("result-breakdown");
      const autosaveBanner = byId("autosave-banner");
      const autosaveText = byId("autosave-text");
      const continueBtn = byId("btn-result-continue");
      subtitle.textContent = `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} \xB7 ${dName} ${formatStageCompact(lang, this.puzzle.stage)} \xB7 ${formatTime(this.elapsedSeconds)}`;
      this.modalResult.classList.toggle("victory-mode", isWin);
      if (isWin && this.finalBreakdown) {
        icon.textContent = "\u2605";
        icon.className = "result-icon victory";
        title.textContent = b.puzzleSolved;
        const bd = this.finalBreakdown;
        breakdownEl.innerHTML = `
        <div class="score-line"><span>${b.basePlacement}</span><strong>+${bd.basePoints.toLocaleString()}</strong></div>
        <div class="score-line"><span>${b.timeBonus}</span><strong>+${bd.timeBonus.toLocaleString()}</strong></div>
        <div class="score-line"><span>${b.accuracyBonus}</span><strong>+${bd.accuracyBonus.toLocaleString()}</strong></div>
        <div class="score-line"><span>${b.diffMultiplier}</span><strong>\xD7${bd.difficultyMultiplier}</strong></div>
        <div class="score-line total"><span>${b.finalScore}</span><strong>${bd.totalScore.toLocaleString()}</strong></div>
      `;
        autosaveText.textContent = formatAutoSaved(
          lang,
          this.nickname,
          this.puzzle.variant,
          bd.totalScore,
          this.lastSavedVariantTotal
        ) + (this.globalSyncedForRun ? ` ${b.lbGlobalSyncedSuffix}` : "");
        autosaveBanner.classList.remove("hidden");
        continueBtn.classList.add("hidden");
      } else {
        icon.textContent = "!";
        icon.className = "result-icon loss";
        title.textContent = b.mistakeLimit;
        breakdownEl.innerHTML = `
        <div class="score-line"><span>${b.progress}</span><strong>${this.filledCount}/${this.puzzle.totalBlanks}</strong></div>
        <div class="score-line"><span>${b.mistakes}</span><strong>${this.mistakes}/${this.maxMistakes}</strong></div>
        <div class="score-line"><span>${b.scoreSoFar}</span><strong>${this.liveScore.toLocaleString()}</strong></div>
      `;
        autosaveBanner.classList.add("hidden");
        continueBtn.classList.remove("hidden");
      }
      this.modalResult.classList.remove("hidden");
      this.syncWindowState();
    }
    async autoSaveVictoryScore() {
      if (!this.puzzle || !this.finalBreakdown || this.scoreSavedForRun) return;
      this.scoreSavedForRun = true;
      const puzzleVariant = this.puzzle.variant;
      const puzzleSize = this.puzzle.size;
      const puzzleDifficulty = this.puzzle.difficulty;
      const scoreDelta = this.finalBreakdown.totalScore;
      const cleaned = sanitizeNickname(this.nickname);
      this.nickname = cleaned;
      const result = await addLeaderboardEntry({
        nickname: cleaned,
        variant: puzzleVariant,
        size: puzzleSize,
        difficulty: puzzleDifficulty,
        score: scoreDelta,
        timeSeconds: Math.round(this.elapsedSeconds),
        mistakes: this.mistakes
      });
      this.leaderboard = result.entries;
      this.lastSavedVariantTotal = result.totalVariantScore;
      this.bestScore = Math.max(this.bestScore, result.totalVariantScore);
      if (this.lbTab === "local") {
        this.renderLeaderboard();
      }
      this.syncPlayingHUD();
      const updateVictoryBanner = () => {
        if (this.won && this.gameOver && this.puzzle && this.finalBreakdown) {
          const b = getBundle(this.settings.language);
          byId("autosave-text").textContent = formatAutoSaved(
            this.settings.language,
            this.nickname,
            this.puzzle.variant,
            this.finalBreakdown.totalScore,
            this.lastSavedVariantTotal
          ) + (this.globalSyncedForRun ? ` ${b.lbGlobalSyncedSuffix}` : "");
        }
      };
      updateVictoryBanner();
      const remoteRes = await submitGlobalScore({
        player_id: this.playerId,
        player_name: cleaned,
        mode: puzzleVariant,
        score_delta: scoreDelta
      });
      if (remoteRes.ok) {
        this.globalSyncedForRun = true;
        updateVictoryBanner();
      }
    }
    renderLeaderboard() {
      const lang = this.settings.language;
      const b = getBundle(lang);
      const listEl = byId("lb-list");
      listEl.innerHTML = "";
      if (this.lbTab === "global") {
        if (this.globalLoading) {
          listEl.innerHTML = `
          <div class="lb-state-box">
            <div class="lb-spinner" aria-hidden="true"></div>
            <div class="lb-state-desc">${b.lbLoading}</div>
          </div>
        `;
          return;
        }
        if (this.globalError) {
          const isCsp = this.globalErrorReason === "csp";
          const titleText = isCsp ? b.lbCspTitle : b.lbOfflineTitle;
          const descText = isCsp ? b.lbCspDesc : b.lbOfflineDesc;
          const detailHtml = !isCsp && this.globalErrorDetail ? `<div class="lb-state-detail">${escapeHtml(this.globalErrorDetail)}</div>` : "";
          const box = document.createElement("div");
          box.className = "lb-state-box";
          box.innerHTML = `
          <div class="lb-state-title">${titleText}</div>
          <div class="lb-state-desc">${descText}</div>
          ${detailHtml}
          <div class="lb-state-actions">
            <button id="btn-lb-retry" class="primary-cta" type="button">${b.lbRetry}</button>
            <button id="btn-lb-fallback-local" class="secondary-cta" type="button">${b.lbSwitchLocal}</button>
          </div>
        `;
          listEl.appendChild(box);
          box.querySelector("#btn-lb-retry")?.addEventListener("click", () => {
            this.audio.play("btn");
            void this.loadGlobalLeaderboard();
          });
          box.querySelector("#btn-lb-fallback-local")?.addEventListener("click", () => {
            this.audio.play("btn");
            this.setLeaderboardTab("local");
          });
          return;
        }
        if (this.globalEntries.length === 0) {
          listEl.innerHTML = `<div class="lb-empty">${b.lbGlobalEmpty}</div>`;
          return;
        }
        const variantName = b.variants[this.lbGlobalVariant]?.shortName ?? this.lbGlobalVariant;
        this.globalEntries.forEach((entry, idx) => {
          const rank = entry.rank || idx + 1;
          const isMe = entry.player_id !== "" && entry.player_id === this.playerId;
          const row = document.createElement("div");
          row.className = `lb-row${rank === 1 ? " top-1" : ""}${isMe ? " is-me" : ""}`;
          const clearedTag = formatGamesCleared(lang, entry.games_cleared);
          const safeName = escapeHtml(entry.player_name);
          row.innerHTML = `
          <div class="lb-rank">#${rank}</div>
          <div class="lb-main">
            <div class="lb-name-row">
              <div class="lb-name">${safeName}</div>
              ${isMe ? `<span class="lb-you-badge">${b.lbYouBadge}</span>` : ""}
            </div>
            <div class="lb-tags">${variantName} \xB7 ${clearedTag}</div>
          </div>
          <div class="lb-score-col">
            <div class="lb-score">${entry.total_score.toLocaleString()}</div>
          </div>
        `;
          listEl.appendChild(row);
        });
        return;
      }
      const filtered = this.leaderboard.filter((entry) => {
        if (this.lbFilterVariant !== "all" && entry.variant !== this.lbFilterVariant) {
          return false;
        }
        return true;
      });
      if (filtered.length === 0) {
        listEl.innerHTML = `<div class="lb-empty">${b.lbEmpty}</div>`;
        return;
      }
      filtered.forEach((entry, idx) => {
        const row = document.createElement("div");
        row.className = `lb-row${idx === 0 ? " top-1" : ""}`;
        const variantName = b.variants[entry.variant]?.name ?? entry.variant;
        const gamesTag = formatGamesCount(lang, entry.gamesPlayed ?? 1);
        const safeName = escapeHtml(entry.nickname);
        row.innerHTML = `
        <div class="lb-rank">#${idx + 1}</div>
        <div class="lb-main">
          <div class="lb-name-row">
            <div class="lb-name">${safeName}</div>
          </div>
          <div class="lb-tags">${variantName} \xB7 ${gamesTag}</div>
        </div>
        <div class="lb-score-col">
          <div class="lb-score">${entry.score.toLocaleString()}</div>
          <div class="lb-time">${formatTime(entry.timeSeconds)}</div>
        </div>
      `;
        listEl.appendChild(row);
      });
    }
    togglePause() {
      if (this.gameOver || !this.puzzle) return;
      if (this.paused) {
        this.resumeGame();
      } else {
        this.pauseGame();
      }
    }
    pauseGame() {
      if (!this.puzzle || this.gameOver) return;
      this.paused = true;
      const lang = this.settings.language;
      const dName = getBundle(lang).difficulties[this.puzzle.difficulty].name;
      byId("pause-summary").textContent = `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} \xB7 ${dName} ${formatStageCompact(lang, this.puzzle.stage)}`;
      this.modalPause.classList.remove("hidden");
      this.syncWindowState();
    }
    resumeGame() {
      this.paused = false;
      this.modalPause.classList.add("hidden");
      this.syncWindowState();
    }
    openSettings() {
      if (this.currentScreen === "playing" && !this.gameOver) {
        this.paused = true;
      }
      this.syncSettingsUI();
      this.modalSettings.classList.remove("hidden");
    }
    closeAllModals() {
      this.modalPause.classList.add("hidden");
      this.modalSettings.classList.add("hidden");
      this.modalResult.classList.add("hidden");
      this.modalResult.classList.remove("victory-mode");
      this.fireworks.stop();
    }
    syncSettingsUI() {
      const nameInput = byId("input-player-name");
      if (document.activeElement !== nameInput) {
        nameInput.value = this.nickname;
      }
      byId("toggle-music").checked = this.settings.musicEnabled;
      byId("toggle-sfx").checked = this.settings.sfxEnabled;
      byId("toggle-autoclear").checked = this.settings.autoClearNotes;
      byId("toggle-highlight").checked = this.settings.highlightSameDigits;
      byId("btn-lang-en").classList.toggle("active", this.settings.language === "en");
      byId("btn-lang-zh").classList.toggle("active", this.settings.language === "zh");
      const homeSound = byId("btn-home-sound");
      homeSound.classList.toggle(
        "muted",
        !this.settings.musicEnabled && !this.settings.sfxEnabled
      );
    }
    syncPlayingHUD() {
      if (!this.puzzle) return;
      const lang = this.settings.language;
      const b = getBundle(lang);
      byId("hud-progress").textContent = `${this.filledCount}/${this.puzzle.totalBlanks}`;
      byId("hud-timer").textContent = formatTime(this.elapsedSeconds);
      byId("hud-best").textContent = this.getVariantTopScore(this.puzzle.variant).toLocaleString();
      byId("hud-variant-label").textContent = formatVariantModeTag(
        lang,
        this.puzzle.variant,
        this.puzzle.size
      );
      const diffEl = byId("hud-diff");
      diffEl.textContent = `${b.difficulties[this.puzzle.difficulty].name} ${formatStageCompact(lang, this.puzzle.stage)}`;
      diffEl.classList.toggle("diff-expert", this.puzzle.difficulty === "expert");
      byId("hud-score").textContent = this.liveScore.toLocaleString();
      const mEl = byId("hud-mistakes");
      mEl.textContent = `${this.mistakes}/${this.maxMistakes}`;
      mEl.classList.toggle("danger", this.mistakes > 0);
      byId("hint-badge").textContent = String(this.hintsLeft);
      this.updateNumpadCounts();
      this.syncWindowState();
    }
    moveSelection(dr, dc) {
      if (!this.puzzle) return;
      let r = this.selectedRow;
      let c = this.selectedCol;
      const { rows, cols } = this.puzzle;
      for (let step = 0; step < Math.max(rows, cols); step++) {
        r = (r + dr + rows) % rows;
        c = (c + dc + cols) % cols;
        if (isActiveCell(this.puzzle, r, c)) {
          this.selectCell(r, c);
          return;
        }
      }
    }
    handleKeyDown(ev) {
      if (this.currentScreen !== "playing" || !this.puzzle) return;
      if (document.activeElement && document.activeElement.tagName === "INPUT") {
        return;
      }
      if (ev.key === "Escape" || ev.key === "p" || ev.key === "P") {
        ev.preventDefault();
        this.togglePause();
        return;
      }
      if (this.paused || this.gameOver) return;
      if (ev.key === "ArrowUp" || ev.key === "w" || ev.key === "W") {
        ev.preventDefault();
        this.moveSelection(-1, 0);
      } else if (ev.key === "ArrowDown" || ev.key === "s" || ev.key === "S") {
        ev.preventDefault();
        this.moveSelection(1, 0);
      } else if (ev.key === "ArrowLeft" || ev.key === "a" || ev.key === "A") {
        ev.preventDefault();
        this.moveSelection(0, -1);
      } else if (ev.key === "ArrowRight" || ev.key === "d" || ev.key === "D") {
        ev.preventDefault();
        this.moveSelection(0, 1);
      } else if (ev.key === "Backspace" || ev.key === "Delete" || ev.key === "0") {
        ev.preventDefault();
        this.eraseSelected();
      } else if (ev.key === "n" || ev.key === "N") {
        ev.preventDefault();
        this.toggleNotesMode();
      } else if (ev.key === "z" || ev.key === "Z") {
        ev.preventDefault();
        this.undoMove();
      } else if (ev.key === "h" || ev.key === "H") {
        ev.preventDefault();
        this.useHint();
      } else if (this.puzzle.variant === "samurai" && (ev.key === "+" || ev.key === "=")) {
        ev.preventDefault();
        this.boardCanvas.zoomIn();
      } else if (this.puzzle.variant === "samurai" && ev.key === "-") {
        ev.preventDefault();
        this.boardCanvas.zoomOut();
      } else {
        const upper = ev.key.toUpperCase();
        if (upper.length === 1) {
          const idx = "123456789ABCDEFG".indexOf(upper);
          if (idx >= 0 && idx < this.puzzle.maxDigit) {
            ev.preventDefault();
            this.enterDigit(idx + 1);
          }
        }
      }
    }
    pollHardwareGamepad(dt) {
      if (this.currentScreen !== "playing" || !this.puzzle || this.paused || this.gameOver) {
        return;
      }
      if (!navigator.getGamepads) return;
      this.gamepadCooldown = Math.max(0, this.gamepadCooldown - dt);
      if (this.gamepadCooldown > 0) return;
      const pads = navigator.getGamepads();
      const gp = pads[0];
      if (!gp) return;
      const axX = gp.axes[0] ?? 0;
      const axY = gp.axes[1] ?? 0;
      const up = gp.buttons[12]?.pressed || axY < -0.5;
      const down = gp.buttons[13]?.pressed || axY > 0.5;
      const left = gp.buttons[14]?.pressed || axX < -0.5;
      const right = gp.buttons[15]?.pressed || axX > 0.5;
      if (up) {
        this.moveSelection(-1, 0);
        this.gamepadCooldown = 0.16;
      } else if (down) {
        this.moveSelection(1, 0);
        this.gamepadCooldown = 0.16;
      } else if (left) {
        this.moveSelection(0, -1);
        this.gamepadCooldown = 0.16;
      } else if (right) {
        this.moveSelection(0, 1);
        this.gamepadCooldown = 0.16;
      }
    }
    resizeBoard() {
      if (this.currentScreen !== "playing") return;
      const rect = this.boardWrap.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (this.puzzle?.variant === "cubenet") {
        const maxW = Math.min(rect.width, 580);
        const maxH = Math.min(rect.height, 480);
        const ratio = 13 / 10;
        let w = maxW;
        let h = Math.floor(w / ratio);
        if (h > maxH) {
          h = maxH;
          w = Math.floor(h * ratio);
        }
        if (w >= 140 && h >= 110) {
          this.boardCanvas.resize(w, h);
        }
        return;
      }
      const target = Math.floor(Math.min(rect.width, rect.height, 560));
      if (target >= 140) {
        this.boardCanvas.resize(target, target);
      }
    }
    stepSimulation(dt) {
      if (this.currentScreen === "playing" && this.puzzle) {
        if (!this.paused && !this.gameOver) {
          const prevSec = Math.floor(this.elapsedSeconds);
          this.elapsedSeconds += dt;
          if (Math.floor(this.elapsedSeconds) !== prevSec) {
            byId("hud-timer").textContent = formatTime(this.elapsedSeconds);
          }
        }
        this.pollHardwareGamepad(dt);
        this.boardCanvas.update(dt);
        this.boardCanvas.render({
          puzzle: this.puzzle,
          values: this.values,
          notes: this.notes,
          wrongMask: this.wrongMask,
          selectedRow: this.selectedRow,
          selectedCol: this.selectedCol,
          highlightSameDigits: this.settings.highlightSameDigits,
          paused: this.paused,
          language: this.settings.language
        });
      }
      if (this.fireworks.isActive()) {
        this.fireworks.update(dt);
        this.fireworks.render();
      }
      this.syncWindowState();
    }
    startLoop() {
      const tick = (ts) => {
        if (this.lastTs === 0) this.lastTs = ts;
        const dt = Math.min(0.1, Math.max(0, (ts - this.lastTs) / 1e3));
        this.lastTs = ts;
        this.stepSimulation(dt);
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }
    solveNextCell() {
      if (!this.puzzle || this.paused || this.gameOver) return false;
      for (let r = 0; r < this.puzzle.rows; r++) {
        for (let c = 0; c < this.puzzle.cols; c++) {
          if (isActiveCell(this.puzzle, r, c) && this.puzzle.givens[r][c] === 0 && (this.values[r][c] !== this.puzzle.solution[r][c] || this.wrongMask[r][c])) {
            this.selectedRow = r;
            this.selectedCol = c;
            this.notesMode = false;
            this.enterDigit(this.puzzle.solution[r][c]);
            return true;
          }
        }
      }
      return false;
    }
    registerWindowHandle() {
      window.game = {
        state: {
          screen: "title",
          subScreen: "title",
          language: this.settings.language,
          score: 0,
          lives: 3,
          mistakes: 0,
          maxMistakes: 3,
          variant: this.selectedVariant,
          size: this.selectedSize,
          difficulty: this.selectedDifficulty,
          featuredMode: { ...this.featuredMode },
          puzzleStage: 1,
          difficultyRating: 0,
          elapsedSeconds: 0,
          filledCount: 0,
          totalBlanks: 0,
          hintsLeft: 3,
          notesMode: false,
          paused: false,
          won: false,
          playerId: this.playerId,
          playerName: this.nickname,
          player: { row: 0, col: 0 }
        },
        sim: (seconds) => {
          const steps = Math.max(1, Math.round(seconds * 60));
          const dt = seconds / steps;
          for (let i = 0; i < steps; i++) {
            this.stepSimulation(dt);
          }
        },
        pause: () => this.pauseGame(),
        resume: () => this.resumeGame(),
        setLanguage: (lang) => this.setLanguage(lang),
        startQuickGame: (variant = this.featuredMode.variant, size = this.featuredMode.size, difficulty = this.featuredMode.difficulty) => {
          this.startNewGame(variant, size, difficulty);
        },
        selectCell: (row, col) => this.selectCell(row, col),
        enterDigit: (digit) => this.enterDigit(digit),
        solveNextCell: () => this.solveNextCell(),
        getLeaderboard: () => this.leaderboard.slice()
      };
      this.syncWindowState();
    }
    syncWindowState() {
      if (!window.game) return;
      const s = window.game.state;
      s.screen = this.currentScreen === "playing" ? this.gameOver ? "gameover" : "playing" : "title";
      s.subScreen = this.currentScreen;
      s.language = this.settings.language;
      s.score = this.liveScore;
      s.lives = Math.max(0, this.maxMistakes - this.mistakes);
      s.mistakes = this.mistakes;
      s.maxMistakes = this.maxMistakes;
      s.variant = this.selectedVariant;
      s.size = this.selectedSize;
      s.difficulty = this.selectedDifficulty;
      s.featuredMode = { ...this.featuredMode };
      s.puzzleStage = this.puzzle?.stage ?? 1;
      s.difficultyRating = this.puzzle?.difficultyRating ?? 0;
      s.elapsedSeconds = Math.round(this.elapsedSeconds * 100) / 100;
      s.filledCount = this.filledCount;
      s.totalBlanks = this.puzzle?.totalBlanks ?? 0;
      s.hintsLeft = this.hintsLeft;
      s.notesMode = this.notesMode;
      s.paused = this.paused;
      s.won = this.won;
      s.playerId = this.playerId;
      s.playerName = this.nickname;
      s.player = { row: this.selectedRow, col: this.selectedCol };
    }
  };
  document.addEventListener("DOMContentLoaded", () => {
    void document.fonts?.ready.then(() => {
      window.dispatchEvent(new Event("resize"));
    });
    new SudokuApp();
  });
})();
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vLi4vb3B0L3BpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybS50cyIsICIuLi8uLi9vcHQvcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvLnRzIiwgIi4uL3NyYy9hdWRpby50cyIsICIuLi9zcmMvdHlwZXMudHMiLCAiLi4vc3JjL2kxOG4udHMiLCAiLi4vc3JjL3N1ZG9rdS9ydWxlcy50cyIsICIuLi9zcmMvYm9hcmRDYW52YXMudHMiLCAiLi4vc3JjL2ZpcmV3b3Jrcy50cyIsICIuLi9zcmMvZ2xvYmFsTGVhZGVyYm9hcmQudHMiLCAiLi4vc3JjL3N0b3JhZ2UudHMiLCAiLi4vc3JjL3N1ZG9rdS9nZW5lcmF0b3IudHMiLCAiLi4vc3JjL21haW4udHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8qKlxuICogQGZpbGVvdmVydmlldyBQbGF0Zm9ybSBzdG9yYWdlLCBhdXRvLXNhdmUsIGFuZCB0b3VjaC1nYW1lcGFkIGhlbHBlcnMgZm9yXG4gKiBQaWxsb3dmb3J0IFdlYiBnYW1lcy5cbiAqXG4gKiBXcmFwcyBgd2luZG93LnBpbGxvd2ZvcnQ/LnN0b3JhZ2VgICh3aXRoIGEgc2FmZSBgbG9jYWxTdG9yYWdlYCBmYWxsYmFjayBmb3JcbiAqIGxvY2FsIHBsYXl0ZXN0cyBhbmQgc3RhbmRhbG9uZSBwcmV2aWV3cykgYW5kIGB3aW5kb3cucGlsbG93Zm9ydD8uZ2FtZXBhZGBcbiAqIHNvIGdhbWVzIGRvIG5vdCBuZWVkIHRvIHJlLWltcGxlbWVudCBwZXJzaXN0ZW5jZSBwbHVtYmluZyBvciByZWFkIFNESyBgLmQudHNgXG4gKiBmaWxlcyBvbiBldmVyeSBidWlsZC5cbiAqL1xuXG4vKiogQSB0b3VjaC1nYW1lcGFkIGJ1dHRvbiBzcGVjIG1hdGNoaW5nIGBwaWxsb3dmb3J0L2dhbWVwYWQuZC50c2AuICovXG5leHBvcnQgdHlwZSBHYW1lcGFkQnV0dG9uID0gdHJ1ZSB8IHN0cmluZyB8IHtsYWJlbDogc3RyaW5nOyBrZXk6IHN0cmluZ307XG5cbi8qKiBUb3VjaC1nYW1lcGFkIGNvbnRyb2wgbGF5b3V0IG1hdGNoaW5nIGBwaWxsb3dmb3J0L2dhbWVwYWQuZC50c2AuICovXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVwYWRDb250cm9scyB7XG4gIGRwYWQ/OiB0cnVlIHwgJ2Fycm93cycgfCAnd2FzZCc7XG4gIGE/OiBHYW1lcGFkQnV0dG9uO1xuICBiPzogR2FtZXBhZEJ1dHRvbjtcbiAgeD86IEdhbWVwYWRCdXR0b247XG4gIHk/OiBHYW1lcGFkQnV0dG9uO1xuICBsb29rPzogKGR4OiBudW1iZXIsIGR5OiBudW1iZXIpID0+IHZvaWQ7XG4gIHpvb20/OiB0cnVlO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcmVnaXN0ZXJBdXRvU2F2ZSgpLCBtYXRjaGluZyBgcGlsbG93Zm9ydC9zdG9yYWdlLmQudHNgLiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdXRvU2F2ZU9wdGlvbnMge1xuICAvKiogUGVyaW9kaWMgc2F2ZSBpbnRlcnZhbCBpbiBtcyAoZGVmYXVsdCAxMDAwMCwgbWluIDEwMDA7IDAgZGlzYWJsZXMpLiAqL1xuICBpbnRlcnZhbE1zPzogbnVtYmVyO1xuICAvKiogV2hlbiBzZXQsIHBlcnNpc3RzIHRoZSBjYWxsYmFjaydzIHJldHVybiB2YWx1ZSB1bmRlciB0aGlzIHNpbmdsZSBrZXkuICovXG4gIGtleT86IHN0cmluZztcbn1cblxuLyoqIENhbGxiYWNrIHBhc3NlZCB0byByZWdpc3RlckF1dG9TYXZlKCkuICovXG5leHBvcnQgdHlwZSBBdXRvU2F2ZUNhbGxiYWNrID0gKFxuICByZWFzb246IHN0cmluZyxcbikgPT5cbiAgfCBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICB8IHVua25vd25cbiAgfCB2b2lkXG4gIHwgUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IHVua25vd24gfCB2b2lkPjtcblxuaW50ZXJmYWNlIFBpbGxvd2ZvcnRTdG9yYWdlIHtcbiAgZ2V0PFQgPSB1bmtub3duPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlPzogVCk6IFByb21pc2U8VCB8IG51bGw+O1xuICBzZXQ8VD4oa2V5OiBzdHJpbmcsIHZhbHVlOiBUKTogUHJvbWlzZTxUPjtcbiAgZGVsZXRlKGtleTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPjtcbiAgb25BdXRvU2F2ZShjYWxsYmFjazogQXV0b1NhdmVDYWxsYmFjaywgb3B0aW9ucz86IEF1dG9TYXZlT3B0aW9ucyk6ICgpID0+IHZvaWQ7XG59XG5cbmludGVyZmFjZSBQaWxsb3dmb3J0R2xvYmFsIHtcbiAgc3RvcmFnZT86IFBpbGxvd2ZvcnRTdG9yYWdlO1xuICBnYW1lcGFkPzoge1xuICAgIHNldENvbnRyb2xzKGNvbnRyb2xzOiBHYW1lcGFkQ29udHJvbHMgfCBudWxsKTogdm9pZDtcbiAgfTtcbn1cblxuLyoqXG4gKiBNYXggdGltZSAobXMpIHRvIHdhaXQgZm9yIHRoZSBwYXJlbnQtZnJhbWUgc3RvcmFnZSBicmlkZ2UgYmVmb3JlIGZhbGxpbmcgYmFja1xuICogdG8gYGxvY2FsU3RvcmFnZWAuIFByZXZlbnRzIDE1cyBmcmVlemVzIHdoZW4gYSBnYW1lIGlzIGVtYmVkZGVkIGluIGFuIGlmcmFtZVxuICogd2l0aG91dCBQaWxsb3dmb3J0J3Mgc3RvcmFnZSBob3N0IChlLmcuIFppcGxpbmUgU3hTIG9yIENyb3dkUGl4KS5cbiAqL1xuY29uc3QgSE9TVF9TVE9SQUdFX1RJTUVPVVRfTVMgPSAyMDAwO1xuXG4vKiogU3RvcmFnZSBpbnN0YW5jZXMgdGhhdCB0aW1lZCBvdXQgd2l0aCBubyBob3N0IHJlc3BvbmRlciAoY2lyY3VpdCBicmVha2VyKS4gKi9cbmNvbnN0IHRpbWVkT3V0U3RvcmFnZXMgPSBuZXcgV2Vha1NldDxQaWxsb3dmb3J0U3RvcmFnZT4oKTtcblxuZnVuY3Rpb24gZ2V0UGlsbG93Zm9ydCgpOiBQaWxsb3dmb3J0R2xvYmFsIHwgdW5kZWZpbmVkIHtcbiAgcmV0dXJuIChnbG9iYWxUaGlzIGFzIHtwaWxsb3dmb3J0PzogUGlsbG93Zm9ydEdsb2JhbH0pLnBpbGxvd2ZvcnQ7XG59XG5cbmZ1bmN0aW9uIGNhbGxIb3N0U3RvcmFnZTxUPihcbiAgc3RvcmFnZTogUGlsbG93Zm9ydFN0b3JhZ2UsXG4gIGZuOiAoKSA9PiBQcm9taXNlPFQ+LFxuKTogUHJvbWlzZTxUPiB7XG4gIGlmICh0aW1lZE91dFN0b3JhZ2VzLmhhcyhzdG9yYWdlKSkge1xuICAgIHJldHVybiBQcm9taXNlLnJlamVjdChuZXcgRXJyb3IoJ0hvc3Qgc3RvcmFnZSB0aW1lZCBvdXQnKSk7XG4gIH1cbiAgcmV0dXJuIG5ldyBQcm9taXNlPFQ+KChyZXNvbHZlLCByZWplY3QpID0+IHtcbiAgICBsZXQgc2V0dGxlZCA9IGZhbHNlO1xuICAgIGNvbnN0IHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuO1xuICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICB0aW1lZE91dFN0b3JhZ2VzLmFkZChzdG9yYWdlKTtcbiAgICAgIGNvbnNvbGUud2FybihcbiAgICAgICAgJ1t3ZWIta2l0XSBob3N0IHN0b3JhZ2UgdGltZWQgb3V0OyBmYWxsaW5nIGJhY2sgdG8gbG9jYWxTdG9yYWdlIGZvciB0aGlzIHNlc3Npb24uJyxcbiAgICAgICk7XG4gICAgICByZWplY3QobmV3IEVycm9yKCdIb3N0IHN0b3JhZ2UgdGltZWQgb3V0JykpO1xuICAgIH0sIEhPU1RfU1RPUkFHRV9USU1FT1VUX01TKTtcblxuICAgIFByb21pc2UucmVzb2x2ZSgpXG4gICAgICAudGhlbihmbilcbiAgICAgIC50aGVuKFxuICAgICAgICAodmFsdWUpID0+IHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgICAgIGlmICghc2V0dGxlZCkge1xuICAgICAgICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICAgICAgICByZXNvbHZlKHZhbHVlKTtcbiAgICAgICAgICB9XG4gICAgICAgIH0sXG4gICAgICAgIChlcnIpID0+IHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgICAgIGlmICghc2V0dGxlZCkge1xuICAgICAgICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICAgICAgICByZWplY3QoZXJyKTtcbiAgICAgICAgICB9XG4gICAgICAgIH0sXG4gICAgICApO1xuICB9KTtcbn1cblxuZnVuY3Rpb24gcmVhZExvY2FsU3RvcmFnZTxUPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlOiBUKTogVCB7XG4gIHRyeSB7XG4gICAgY29uc3QgcmF3ID0gZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LmdldEl0ZW0oa2V5KTtcbiAgICBpZiAocmF3ID09PSBudWxsIHx8IHJhdyA9PT0gdW5kZWZpbmVkKSByZXR1cm4gZGVmYXVsdFZhbHVlO1xuICAgIHJldHVybiBKU09OLnBhcnNlKHJhdykgYXMgVDtcbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIGRlZmF1bHRWYWx1ZTtcbiAgfVxufVxuXG5mdW5jdGlvbiB3cml0ZUxvY2FsU3RvcmFnZShrZXk6IHN0cmluZywgdmFsdWU6IHVua25vd24pOiB2b2lkIHtcbiAgdHJ5IHtcbiAgICBpZiAodmFsdWUgPT09IHVuZGVmaW5lZCkge1xuICAgICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnJlbW92ZUl0ZW0oa2V5KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgY29uc3Qgc2VyaWFsaXplZCA9IEpTT04uc3RyaW5naWZ5KHZhbHVlKTtcbiAgICBpZiAoc2VyaWFsaXplZCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8uc2V0SXRlbShrZXksIHNlcmlhbGl6ZWQpO1xuICAgIH1cbiAgfSBjYXRjaCB7XG4gICAgLy8gT3BhcXVlIGJsb2I6IGlmcmFtZXMgYW5kIHF1b3RhIGVycm9ycyB0aHJvdzsgaWdub3JlIHNhZmVseS5cbiAgfVxufVxuXG4vKipcbiAqIFJlYWRzIHBlcnNpc3RlZCBKU09OIGZvciBga2V5YCwgZmFsbGluZyBiYWNrIHRvIGBsb2NhbFN0b3JhZ2VgIGFuZCB0aGVuXG4gKiBgZGVmYXVsdFZhbHVlYCB3aGVuIG1pc3Npbmcgb3IgdW5yZWFkYWJsZS5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWRTdGF0ZTxUPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlOiBUKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5nZXQpIHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgdmFsdWUgPSBhd2FpdCBjYWxsSG9zdFN0b3JhZ2Uoc3RvcmFnZSwgKCkgPT5cbiAgICAgICAgc3RvcmFnZS5nZXQ8VD4oa2V5LCBkZWZhdWx0VmFsdWUpLFxuICAgICAgKTtcbiAgICAgIHJldHVybiB2YWx1ZSA9PT0gbnVsbCB8fCB2YWx1ZSA9PT0gdW5kZWZpbmVkID8gZGVmYXVsdFZhbHVlIDogdmFsdWU7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICByZXR1cm4gcmVhZExvY2FsU3RvcmFnZShrZXksIGRlZmF1bHRWYWx1ZSk7XG59XG5cbi8qKlxuICogUGVyc2lzdHMgSlNPTi1zZXJpYWxpemFibGUgYHZhbHVlYCB1bmRlciBga2V5YCB2aWEgcGxhdGZvcm0gc3RvcmFnZSwgZmFsbGluZ1xuICogYmFjayB0byBgbG9jYWxTdG9yYWdlYC4gTmV2ZXIgdGhyb3dzIG9uIHN0b3JhZ2UgdW5hdmFpbGFiaWxpdHkuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBzYXZlU3RhdGU8VD4oa2V5OiBzdHJpbmcsIHZhbHVlOiBUKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5zZXQpIHtcbiAgICB0cnkge1xuICAgICAgcmV0dXJuIGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PiBzdG9yYWdlLnNldChrZXksIHZhbHVlKSk7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICB3cml0ZUxvY2FsU3RvcmFnZShrZXksIHZhbHVlKTtcbiAgcmV0dXJuIHZhbHVlO1xufVxuXG4vKiogRGVsZXRlcyBga2V5YCBmcm9tIHBsYXRmb3JtIHN0b3JhZ2UgKG9yIGBsb2NhbFN0b3JhZ2VgIGZhbGxiYWNrKS4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBkZWxldGVTdGF0ZShrZXk6IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8uZGVsZXRlKSB7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PiBzdG9yYWdlLmRlbGV0ZShrZXkpKTtcbiAgICAgIHJldHVybjtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHRyeSB7XG4gICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnJlbW92ZUl0ZW0oa2V5KTtcbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIGluIG9wYXF1ZSBpZnJhbWVzLlxuICB9XG59XG5cbmZ1bmN0aW9uIG1pcnJvckF1dG9TYXZlVG9Mb2NhbFN0b3JhZ2UoXG4gIGRhdGE6IHVua25vd24sXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyxcbik6IHZvaWQge1xuICBpZiAoZGF0YSA9PT0gdW5kZWZpbmVkIHx8IGRhdGEgPT09IG51bGwpIHJldHVybjtcbiAgaWYgKG9wdGlvbnMua2V5KSB7XG4gICAgd3JpdGVMb2NhbFN0b3JhZ2Uob3B0aW9ucy5rZXksIGRhdGEpO1xuICB9IGVsc2UgaWYgKHR5cGVvZiBkYXRhID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShkYXRhKSkge1xuICAgIGZvciAoY29uc3QgW2ssIHZdIG9mIE9iamVjdC5lbnRyaWVzKGRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pKSB7XG4gICAgICBpZiAodiAhPT0gdW5kZWZpbmVkKSB3cml0ZUxvY2FsU3RvcmFnZShrLCB2KTtcbiAgICB9XG4gIH1cbn1cblxuYXN5bmMgZnVuY3Rpb24gcGVyc2lzdEF1dG9TYXZlUmVzdWx0KFxuICBkYXRhOiB1bmtub3duLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMsXG4pOiBQcm9taXNlPHZvaWQ+IHtcbiAgaWYgKGRhdGEgPT09IHVuZGVmaW5lZCB8fCBkYXRhID09PSBudWxsKSByZXR1cm47XG4gIGlmIChvcHRpb25zLmtleSkge1xuICAgIGF3YWl0IHNhdmVTdGF0ZShvcHRpb25zLmtleSwgZGF0YSk7XG4gIH0gZWxzZSBpZiAodHlwZW9mIGRhdGEgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KGRhdGEpKSB7XG4gICAgYXdhaXQgUHJvbWlzZS5hbGwoXG4gICAgICBPYmplY3QuZW50cmllcyhkYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVxuICAgICAgICAuZmlsdGVyKChbLCB2XSkgPT4gdiAhPT0gdW5kZWZpbmVkKVxuICAgICAgICAubWFwKChbaywgdl0pID0+IHNhdmVTdGF0ZShrLCB2KSksXG4gICAgKTtcbiAgfVxufVxuXG4vKipcbiAqIFJlZ2lzdGVycyBhbiBhdXRvLXNhdmUgY2FsbGJhY2sgdXNpbmcgYHBpbGxvd2ZvcnQuc3RvcmFnZS5vbkF1dG9TYXZlYCB3aGVuXG4gKiBhdmFpbGFibGUsIG9yIGZhbGxzIGJhY2sgdG8gYHZpc2liaWxpdHljaGFuZ2VgLCBgcGFnZWhpZGVgLCBhbmQgYSBwZXJpb2RpY1xuICogdGltZXIgd3JpdGluZyB0aHJvdWdoIGBzYXZlU3RhdGVgLiBSZXR1cm5zIGB1bnN1YnNjcmliZSgpYC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyQXV0b1NhdmUoXG4gIGNhbGxiYWNrOiBBdXRvU2F2ZUNhbGxiYWNrLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMgPSB7fSxcbik6ICgpID0+IHZvaWQge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8ub25BdXRvU2F2ZSAmJiAhdGltZWRPdXRTdG9yYWdlcy5oYXMoc3RvcmFnZSkpIHtcbiAgICByZXR1cm4gc3RvcmFnZS5vbkF1dG9TYXZlKGFzeW5jIChyZWFzb24pID0+IHtcbiAgICAgIGNvbnN0IGRhdGEgPSBhd2FpdCBjYWxsYmFjayhyZWFzb24pO1xuICAgICAgaWYgKHRpbWVkT3V0U3RvcmFnZXMuaGFzKHN0b3JhZ2UpKSB7XG4gICAgICAgIGF3YWl0IHBlcnNpc3RBdXRvU2F2ZVJlc3VsdChkYXRhLCBvcHRpb25zKTtcbiAgICAgICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICAgIH1cbiAgICAgIC8vIE1pcnJvciB0byBsb2NhbFN0b3JhZ2UgKGNhdWdodCBuby1vcCBpbiByZWFsIFBpbGxvd2ZvcnQgZ2FtZSBpZnJhbWVzKVxuICAgICAgLy8gc28gaG9zdGxlc3MgaWZyYW1lcyBzdGlsbCBwZXJzaXN0IGlmIG5vIGVhcmxpZXIgcmVhZCB0aW1lZCBvdXQsIHdoaWxlXG4gICAgICAvLyByZXR1cm5pbmcgYGRhdGFgIHByZXNlcnZlcyBzdG9yYWdlLmpzJ3Mgc2V0QmF0Y2ggKyBmbHVzaEltbWVkaWF0ZS5cbiAgICAgIG1pcnJvckF1dG9TYXZlVG9Mb2NhbFN0b3JhZ2UoZGF0YSwgb3B0aW9ucyk7XG4gICAgICByZXR1cm4gZGF0YTtcbiAgICB9LCBvcHRpb25zKTtcbiAgfVxuXG4gIGxldCBkaXNwb3NlZCA9IGZhbHNlO1xuICBjb25zdCBydW4gPSBhc3luYyAocmVhc29uOiBzdHJpbmcpID0+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICB0cnkge1xuICAgICAgY29uc3QgZGF0YSA9IGF3YWl0IGNhbGxiYWNrKHJlYXNvbik7XG4gICAgICBhd2FpdCBwZXJzaXN0QXV0b1NhdmVSZXN1bHQoZGF0YSwgb3B0aW9ucyk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnNvbGUuZXJyb3IoJ1t3ZWIta2l0XSBhdXRvLXNhdmU6JywgZXJyb3IpO1xuICAgIH1cbiAgfTtcblxuICBjb25zdCBhYm9ydCA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgY29uc3QgbGlzdGVuZXJPcHRzID0ge3NpZ25hbDogYWJvcnQuc2lnbmFsfTtcbiAgY29uc3QgZG9jID0gKGdsb2JhbFRoaXMgYXMge2RvY3VtZW50PzogRG9jdW1lbnR9KS5kb2N1bWVudDtcbiAgY29uc3Qgd2luID0gKGdsb2JhbFRoaXMgYXMge3dpbmRvdz86IFdpbmRvd30pLndpbmRvdztcbiAgZG9jPy5hZGRFdmVudExpc3RlbmVyKFxuICAgICd2aXNpYmlsaXR5Y2hhbmdlJyxcbiAgICAoKSA9PiB7XG4gICAgICBpZiAoZG9jPy52aXNpYmlsaXR5U3RhdGUgPT09ICdoaWRkZW4nKSB2b2lkIHJ1bigndmlzaWJpbGl0eWNoYW5nZScpO1xuICAgIH0sXG4gICAgbGlzdGVuZXJPcHRzLFxuICApO1xuICB3aW4/LmFkZEV2ZW50TGlzdGVuZXIoJ3BhZ2VoaWRlJywgKCkgPT4gdm9pZCBydW4oJ3BhZ2VoaWRlJyksIGxpc3RlbmVyT3B0cyk7XG5cbiAgY29uc3QgcmF3SW50ZXJ2YWwgPSBvcHRpb25zLmludGVydmFsTXMgPz8gMTAwMDA7XG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0SW50ZXJ2YWw+IHwgbnVsbCA9IG51bGw7XG4gIGlmIChOdW1iZXIuaXNGaW5pdGUocmF3SW50ZXJ2YWwpICYmIHJhd0ludGVydmFsID4gMCkge1xuICAgIGNvbnN0IGNsYW1wZWRNcyA9IE1hdGgubWF4KDEwMDAsIHJhd0ludGVydmFsKTtcbiAgICB0aW1lciA9IHNldEludGVydmFsKCgpID0+IHZvaWQgcnVuKCdpbnRlcnZhbCcpLCBjbGFtcGVkTXMpO1xuICB9XG5cbiAgcmV0dXJuICgpID0+IHtcbiAgICBkaXNwb3NlZCA9IHRydWU7XG4gICAgYWJvcnQuYWJvcnQoKTtcbiAgICBpZiAodGltZXIgIT09IG51bGwpIGNsZWFySW50ZXJ2YWwodGltZXIpO1xuICB9O1xufVxuXG4vKipcbiAqIFNob3dzIG9yIHVwZGF0ZXMgdG91Y2ggY29udHJvbHMgb24gcGhvbmVzLCBvciBoaWRlcyB0aGVtIHdoZW4gYG51bGxgLlxuICogU2FmZSBuby1vcCB3aGVuIHRoZSB0b3VjaC1nYW1lcGFkIHNjcmlwdCBpcyBub3QgbG9hZGVkLlxuICovXG5leHBvcnQgZnVuY3Rpb24gc2V0VG91Y2hDb250cm9scyhjb250cm9sczogR2FtZXBhZENvbnRyb2xzIHwgbnVsbCk6IHZvaWQge1xuICB0cnkge1xuICAgIChcbiAgICAgIGdsb2JhbFRoaXMgYXMge3BpbGxvd2ZvcnQ/OiBQaWxsb3dmb3J0R2xvYmFsfVxuICAgICkucGlsbG93Zm9ydD8uZ2FtZXBhZD8uc2V0Q29udHJvbHMoY29udHJvbHMpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgaWYgdG91Y2gtZ2FtZXBhZCBob3N0IHNjcmlwdCBpcyB1bmF2YWlsYWJsZS5cbiAgfVxufVxuIiwgIi8qKlxuICogQGZpbGVvdmVydmlldyBFbmdpbmUtYWdub3N0aWMgV2ViIEF1ZGlvIHBsdW1iaW5nIGZvciBQaWxsb3dmb3J0IFdlYiBnYW1lcy5cbiAqXG4gKiBIYW5kbGVzIGZpcnN0LWdlc3R1cmUgQXVkaW9Db250ZXh0IHVubG9jaywgaWZyYW1lLXNhZmUgYGZldGNoKHN0cmluZylgIGF1ZGlvXG4gKiBsb2FkaW5nLCBsb29waW5nIEJHTSB3aXRoIGNyb3NzZmFkZS9zdG9wLCByYXRlLWxpbWl0ZWQgb25lLXNob3QgU0ZYLCB2b2x1bWVcbiAqIGJ1c2VzLCBhbmQgb3B0aW9uYWwgbXV0ZSBwZXJzaXN0ZW5jZS4gQ29udGFpbnMgbm8gcHJlc2V0IHNvdW5kczsgZXhwb3Nlc1xuICogYGNvbnRleHRgIGFuZCBgc2Z4R2FpbmAvYGJnbUdhaW5gIHNvIGdhbWVzIHdpdGggY3VzdG9tIFdlYiBBdWRpbyBzeW50aHMgY2FuXG4gKiBjb25uZWN0IGludG8gdGhlIHNhbWUgdW5sb2NrZWQsIG11dGUtYXdhcmUgYnVzLlxuICovXG5cbmltcG9ydCB7bG9hZFN0YXRlLCBzYXZlU3RhdGV9IGZyb20gJ0BwaWxsb3dmb3J0L3dlYi1raXQvcGxhdGZvcm0nO1xuXG4vKiogT3B0aW9ucyBmb3IgY3JlYXRlQXVkaW8oKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQXVkaW9PcHRpb25zIHtcbiAgLyoqIEluaXRpYWwgQkdNIGJ1cyBnYWluIGluIFswLCAxXS4gRGVmYXVsdCAwLjUuICovXG4gIGJnbVZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEluaXRpYWwgU0ZYIGJ1cyBnYWluIGluIFswLCAxXS4gRGVmYXVsdCAwLjguICovXG4gIHNmeFZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEluaXRpYWwgbXV0ZSBzdGF0ZSAob3ZlcnJpZGRlbiBpZiBgbXV0ZVN0b3JhZ2VLZXlgIGhhcyBhIHNhdmVkIHZhbHVlKS4gKi9cbiAgbXV0ZWQ/OiBib29sZWFuO1xuICAvKiogV2hlbiBzZXQsIGxvYWRzIGFuZCBwZXJzaXN0cyB0aGUgbXV0ZSBib29sZWFuIHVuZGVyIHRoaXMgc3RvcmFnZSBrZXkuICovXG4gIG11dGVTdG9yYWdlS2V5Pzogc3RyaW5nO1xuICAvKiogRGVmYXVsdCBtaW5pbXVtIG1zIGJldHdlZW4gaWRlbnRpY2FsIFNGWCBwbGF5cy4gRGVmYXVsdCA0MC4gKi9cbiAgZGVmYXVsdFNmeE1pbkdhcE1zPzogbnVtYmVyO1xuICAvKiogVGVzdCBob29rIGZvciBzdXBwbHlpbmcgYSBmYWtlIEF1ZGlvQ29udGV4dC4gKi9cbiAgY3JlYXRlQ29udGV4dD86ICgpID0+IEF1ZGlvQ29udGV4dDtcbiAgLyoqIFRlc3QgaG9vayBmb3IgdGhlIG1vbm90b25pYyBjbG9jayAobXMpLiBEZWZhdWx0cyB0byBgcGVyZm9ybWFuY2Uubm93YC4gKi9cbiAgbm93PzogKCkgPT4gbnVtYmVyO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcGxheUJnbSgpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBCZ21QbGF5T3B0aW9ucyB7XG4gIGxvb3A/OiBib29sZWFuO1xuICAvKiogUGVyLXRyYWNrIGdhaW4gbXVsdGlwbGllciBpbiBbMCwgMV0uIERlZmF1bHQgMS4gKi9cbiAgdm9sdW1lPzogbnVtYmVyO1xuICAvKiogT3B0aW9uYWwgZmFkZS1pbi9vdXQgZHVyYXRpb24gaW4gbXMuIERlZmF1bHQgMC4gKi9cbiAgZmFkZU1zPzogbnVtYmVyO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcGxheVNmeCgpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBTZnhQbGF5T3B0aW9ucyB7XG4gIC8qKiBQZXItcGxheSBnYWluIG11bHRpcGxpZXIgaW4gWzAsIDFdLiBEZWZhdWx0IDEuICovXG4gIHZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEJhc2UgcGxheWJhY2sgcmF0ZS4gRGVmYXVsdCAxLiAqL1xuICByYXRlPzogbnVtYmVyO1xuICAvKiogUmFuZG9tIFx1MDBCMSBwbGF5YmFjayByYXRlIHNwcmVhZCAoZS5nLiAwLjA4IFx1MjE5MiBbcmF0ZS0wLjA4LCByYXRlKzAuMDhdKS4gKi9cbiAgaml0dGVyPzogbnVtYmVyO1xuICAvKiogTWluaW11bSBtcyBiZXR3ZWVuIHBsYXlzIG9mIHRoZSBzYW1lIGtleS4gRGVmYXVsdHMgdG8gYGRlZmF1bHRTZnhNaW5HYXBNc2AuICovXG4gIG1pbkdhcE1zPzogbnVtYmVyO1xufVxuXG4vKiogSGFuZGxlIHJldHVybmVkIGJ5IGNyZWF0ZUF1ZGlvKCkuICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGlvTWFuYWdlciB7XG4gIC8qKiBVbmxvY2tlZCBBdWRpb0NvbnRleHQgKG51bGwgYmVmb3JlIGZpcnN0IHVubG9jayBvciB3aGVuIHVuc3VwcG9ydGVkKS4gKi9cbiAgcmVhZG9ubHkgY29udGV4dDogQXVkaW9Db250ZXh0IHwgbnVsbDtcbiAgLyoqIEJHTSBnYWluIGJ1cyBmb3IgY3VzdG9tIHJvdXRpbmcuICovXG4gIHJlYWRvbmx5IGJnbUdhaW46IEdhaW5Ob2RlIHwgbnVsbDtcbiAgLyoqIFNGWCBnYWluIGJ1cyBmb3IgY3VzdG9tIFdlYiBBdWRpbyBzeW50aHMuICovXG4gIHJlYWRvbmx5IHNmeEdhaW46IEdhaW5Ob2RlIHwgbnVsbDtcbiAgLyoqIExhemlseSBjcmVhdGVzIGFuZCByZXN1bWVzIHRoZSBBdWRpb0NvbnRleHQ7IHNhZmUgdG8gY2FsbCByZXBlYXRlZGx5LiAqL1xuICB1bmxvY2soKTogUHJvbWlzZTx2b2lkPjtcbiAgLyoqIFByZWxvYWRzIG5hbWVkIGF1ZGlvIFVSTHMgaW4gcGFyYWxsZWw7IG5ldmVyIHJlamVjdHMgb24gbWlzc2luZyBmaWxlcy4gKi9cbiAgbG9hZChcbiAgICB0cmFja3M6IFJlY29yZDxzdHJpbmcsIHN0cmluZyB8IFVSTD4sXG4gICk6IFByb21pc2U8e2xvYWRlZDogc3RyaW5nW107IGZhaWxlZDogc3RyaW5nW119PjtcbiAgLyoqIFBsYXlzIGEgcHJlbG9hZGVkIGtleSBvciBVUkwgYXMgbG9vcGluZyBCR00uICovXG4gIHBsYXlCZ20oa2V5T3JVcmw6IHN0cmluZywgb3B0aW9ucz86IEJnbVBsYXlPcHRpb25zKTogdm9pZDtcbiAgLyoqIFN0b3BzIGFjdGl2ZSBCR00gKHdpdGggb3B0aW9uYWwgZmFkZS1vdXQgaW4gbXMpLiAqL1xuICBzdG9wQmdtKGZhZGVNcz86IG51bWJlcik6IHZvaWQ7XG4gIC8qKiBQbGF5cyBhIHByZWxvYWRlZCBrZXkgb3IgVVJMIGFzIGEgb25lLXNob3QgU0ZYLiAqL1xuICBwbGF5U2Z4KGtleU9yVXJsOiBzdHJpbmcsIG9wdGlvbnM/OiBTZnhQbGF5T3B0aW9ucyk6IHZvaWQ7XG4gIHNldE11dGVkKG11dGVkOiBib29sZWFuKTogdm9pZDtcbiAgdG9nZ2xlTXV0ZSgpOiBib29sZWFuO1xuICBpc011dGVkKCk6IGJvb2xlYW47XG4gIHNldEJnbVZvbHVtZSh2b2x1bWU6IG51bWJlcik6IHZvaWQ7XG4gIHNldFNmeFZvbHVtZSh2b2x1bWU6IG51bWJlcik6IHZvaWQ7XG4gIC8qKiBTdG9wcyBhdWRpbywgcmVtb3ZlcyBnZXN0dXJlIGxpc3RlbmVycywgYW5kIGNsb3NlcyB0aGUgQXVkaW9Db250ZXh0LiAqL1xuICBkaXNwb3NlKCk6IHZvaWQ7XG59XG5cbmZ1bmN0aW9uIGNsYW1wMDEodjogbnVtYmVyKTogbnVtYmVyIHtcbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZSh2KSA/IE1hdGgubWluKDEsIE1hdGgubWF4KDAsIHYpKSA6IDA7XG59XG5cbmFzeW5jIGZ1bmN0aW9uIHJlYWRTYXZlZE11dGUoa2V5OiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4gfCBudWxsPiB7XG4gIGNvbnN0IHZhbCA9IGF3YWl0IGxvYWRTdGF0ZTxib29sZWFuIHwgbnVsbD4oa2V5LCBudWxsKTtcbiAgcmV0dXJuIHR5cGVvZiB2YWwgPT09ICdib29sZWFuJyA/IHZhbCA6IG51bGw7XG59XG5cbmZ1bmN0aW9uIHdyaXRlU2F2ZWRNdXRlKGtleTogc3RyaW5nLCBtdXRlZDogYm9vbGVhbik6IHZvaWQge1xuICB2b2lkIHNhdmVTdGF0ZShrZXksIG11dGVkKTtcbn1cblxuLyoqIENyZWF0ZXMgYW4gZW5naW5lLWFnbm9zdGljIFdlYiBBdWRpbyBtYW5hZ2VyIHdpdGggYXV0b21hdGljIGdlc3R1cmUgdW5sb2NrLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUF1ZGlvKG9wdGlvbnM6IEF1ZGlvT3B0aW9ucyA9IHt9KTogQXVkaW9NYW5hZ2VyIHtcbiAgbGV0IGJnbVZvbHVtZSA9IGNsYW1wMDEob3B0aW9ucy5iZ21Wb2x1bWUgPz8gMC41KTtcbiAgbGV0IHNmeFZvbHVtZSA9IGNsYW1wMDEob3B0aW9ucy5zZnhWb2x1bWUgPz8gMC44KTtcbiAgbGV0IG11dGVkID0gQm9vbGVhbihvcHRpb25zLm11dGVkID8/IGZhbHNlKTtcbiAgY29uc3QgbXV0ZVN0b3JhZ2VLZXkgPSBvcHRpb25zLm11dGVTdG9yYWdlS2V5O1xuICBjb25zdCBkZWZhdWx0U2Z4TWluR2FwTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLmRlZmF1bHRTZnhNaW5HYXBNcyA/PyA0MCk7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/ICgoKSA9PiBwZXJmb3JtYW5jZS5ub3coKSk7XG5cbiAgbGV0IGN0eDogQXVkaW9Db250ZXh0IHwgbnVsbCA9IG51bGw7XG4gIGxldCBtYXN0ZXJHYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBsZXQgYmdtR2FpbjogR2Fpbk5vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IHNmeEdhaW46IEdhaW5Ob2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBkaXNwb3NlZCA9IGZhbHNlO1xuICBsZXQgbXV0ZUV4cGxpY2l0bHlTZXQgPSBmYWxzZTtcblxuICBjb25zdCByYXdCeXRlcyA9IG5ldyBNYXA8c3RyaW5nLCBBcnJheUJ1ZmZlcj4oKTtcbiAgY29uc3QgZGVjb2RlZCA9IG5ldyBNYXA8c3RyaW5nLCBBdWRpb0J1ZmZlcj4oKTtcbiAgY29uc3QgcGVuZGluZ0xvYWRzID0gbmV3IE1hcDxzdHJpbmcsIFByb21pc2U8dm9pZD4+KCk7XG4gIGNvbnN0IHJlZ2lzdGVyZWRLZXlzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGNvbnN0IHBlbmRpbmdEZWNvZGVzID0gbmV3IE1hcDxzdHJpbmcsIFByb21pc2U8QXVkaW9CdWZmZXIgfCBudWxsPj4oKTtcbiAgY29uc3QgbGFzdFNmeEF0ID0gbmV3IE1hcDxzdHJpbmcsIG51bWJlcj4oKTtcblxuICBsZXQgY3VycmVudEJnbToge1xuICAgIGtleTogc3RyaW5nO1xuICAgIHNvdXJjZTogQXVkaW9CdWZmZXJTb3VyY2VOb2RlO1xuICAgIGdhaW46IEdhaW5Ob2RlO1xuICB9IHwgbnVsbCA9IG51bGw7XG4gIGxldCBwZW5kaW5nQmdtOiB7a2V5OiBzdHJpbmc7IG9wdHM6IEJnbVBsYXlPcHRpb25zfSB8IG51bGwgPSBudWxsO1xuICBsZXQgbG9hZGluZ0JnbUtleTogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gIGxldCBiZ21HZW5lcmF0aW9uID0gMDtcblxuICBpZiAobXV0ZVN0b3JhZ2VLZXkpIHtcbiAgICB2b2lkIHJlYWRTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXkpLnRoZW4oKHNhdmVkKSA9PiB7XG4gICAgICBpZiAoIWRpc3Bvc2VkICYmICFtdXRlRXhwbGljaXRseVNldCAmJiBzYXZlZCAhPT0gbnVsbCkge1xuICAgICAgICBtdXRlZCA9IHNhdmVkO1xuICAgICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIH1cbiAgICB9KTtcbiAgfVxuXG4gIGZ1bmN0aW9uIHN5bmNHYWlucygpOiB2b2lkIHtcbiAgICBpZiAobWFzdGVyR2FpbikgbWFzdGVyR2Fpbi5nYWluLnZhbHVlID0gbXV0ZWQgPyAwIDogMTtcbiAgICBpZiAoYmdtR2FpbikgYmdtR2Fpbi5nYWluLnZhbHVlID0gYmdtVm9sdW1lO1xuICAgIGlmIChzZnhHYWluKSBzZnhHYWluLmdhaW4udmFsdWUgPSBzZnhWb2x1bWU7XG4gIH1cblxuICBmdW5jdGlvbiBlbnN1cmVDb250ZXh0KCk6IEF1ZGlvQ29udGV4dCB8IG51bGwge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgaWYgKGN0eCkgcmV0dXJuIGN0eDtcbiAgICBjb25zdCBjdG9yID1cbiAgICAgIG9wdGlvbnMuY3JlYXRlQ29udGV4dCA/P1xuICAgICAgKCgpID0+IHtcbiAgICAgICAgY29uc3QgQXVkaW9DdHggPVxuICAgICAgICAgIGdsb2JhbFRoaXMuQXVkaW9Db250ZXh0ID8/XG4gICAgICAgICAgKGdsb2JhbFRoaXMgYXMge3dlYmtpdEF1ZGlvQ29udGV4dD86IHR5cGVvZiBBdWRpb0NvbnRleHR9KVxuICAgICAgICAgICAgLndlYmtpdEF1ZGlvQ29udGV4dDtcbiAgICAgICAgaWYgKCFBdWRpb0N0eCkgdGhyb3cgbmV3IEVycm9yKCdBdWRpb0NvbnRleHQgdW5hdmFpbGFibGUnKTtcbiAgICAgICAgcmV0dXJuIG5ldyBBdWRpb0N0eCgpO1xuICAgICAgfSk7XG4gICAgdHJ5IHtcbiAgICAgIGN0eCA9IGN0b3IoKTtcbiAgICAgIG1hc3RlckdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgYmdtR2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBzZnhHYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGJnbUdhaW4uY29ubmVjdChtYXN0ZXJHYWluKTtcbiAgICAgIHNmeEdhaW4uY29ubmVjdChtYXN0ZXJHYWluKTtcbiAgICAgIG1hc3RlckdhaW4uY29ubmVjdChjdHguZGVzdGluYXRpb24pO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgICByZXR1cm4gY3R4O1xuICAgIH0gY2F0Y2gge1xuICAgICAgY3R4ID0gbnVsbDtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIGZldGNoQnl0ZXModXJsOiBzdHJpbmcgfCBVUkwpOiBQcm9taXNlPEFycmF5QnVmZmVyIHwgbnVsbD4ge1xuICAgIHRyeSB7XG4gICAgICAvLyBQbGFpbiBzdHJpbmcgZmV0Y2goKSB3b3JrcyBpbnNpZGUgdGhlIGJsb2I6IHByZXZpZXcgaWZyYW1lIGJyaWRnZS5cbiAgICAgIGNvbnN0IHJlcyA9IGF3YWl0IGZldGNoKFN0cmluZyh1cmwpKTtcbiAgICAgIGlmICghcmVzLm9rKSByZXR1cm4gbnVsbDtcbiAgICAgIHJldHVybiBhd2FpdCByZXMuYXJyYXlCdWZmZXIoKTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIHJlc29sdmVCdWZmZXIoa2V5T3JVcmw6IHN0cmluZyk6IFByb21pc2U8QXVkaW9CdWZmZXIgfCBudWxsPiB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICBjb25zdCBjYWNoZWQgPSBkZWNvZGVkLmdldChrZXlPclVybCk7XG4gICAgaWYgKGNhY2hlZCkgcmV0dXJuIGNhY2hlZDtcbiAgICBjb25zdCBpbmZsaWdodCA9IHBlbmRpbmdEZWNvZGVzLmdldChrZXlPclVybCk7XG4gICAgaWYgKGluZmxpZ2h0KSByZXR1cm4gaW5mbGlnaHQ7XG5cbiAgICBjb25zdCB0YXNrID0gKGFzeW5jICgpID0+IHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHBlbmRpbmdMb2FkID0gcGVuZGluZ0xvYWRzLmdldChrZXlPclVybCk7XG4gICAgICAgIGlmIChwZW5kaW5nTG9hZCkge1xuICAgICAgICAgIGF3YWl0IHBlbmRpbmdMb2FkO1xuICAgICAgICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgY29uc3QgYWZ0ZXJMb2FkID0gZGVjb2RlZC5nZXQoa2V5T3JVcmwpO1xuICAgICAgICAgIGlmIChhZnRlckxvYWQpIHJldHVybiBhZnRlckxvYWQ7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgICAgIGlmICghYXVkaW9DdHgpIHJldHVybiBudWxsO1xuICAgICAgICBsZXQgYnl0ZXMgPSByYXdCeXRlcy5nZXQoa2V5T3JVcmwpO1xuICAgICAgICBpZiAoIWJ5dGVzKSB7XG4gICAgICAgICAgaWYgKHJlZ2lzdGVyZWRLZXlzLmhhcyhrZXlPclVybCkpIHJldHVybiBudWxsO1xuICAgICAgICAgIGNvbnN0IGZldGNoZWQgPSBhd2FpdCBmZXRjaEJ5dGVzKGtleU9yVXJsKTtcbiAgICAgICAgICBpZiAoIWZldGNoZWQgfHwgZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgICAgICAgIGJ5dGVzID0gZmV0Y2hlZDtcbiAgICAgICAgfVxuICAgICAgICAvLyBTbGljZSBzbyBkZWNvZGVBdWRpb0RhdGEgZGV0YWNoaW5nIHRoZSBidWZmZXIgZG9lcyBub3QgY29ycnVwdCBjYWNoZS5cbiAgICAgICAgY29uc3QgYnVmID0gYXdhaXQgYXVkaW9DdHguZGVjb2RlQXVkaW9EYXRhKGJ5dGVzLnNsaWNlKDApKTtcbiAgICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgcmF3Qnl0ZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgICAgZGVjb2RlZC5zZXQoa2V5T3JVcmwsIGJ1Zik7XG4gICAgICAgIHJldHVybiBidWY7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmF3Qnl0ZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgICAgcmV0dXJuIG51bGw7XG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICBwZW5kaW5nRGVjb2Rlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgfVxuICAgIH0pKCk7XG4gICAgcGVuZGluZ0RlY29kZXMuc2V0KGtleU9yVXJsLCB0YXNrKTtcbiAgICByZXR1cm4gdGFzaztcbiAgfVxuXG4gIGZ1bmN0aW9uIHN0b3BCZ20oZmFkZU1zID0gMCk6IHZvaWQge1xuICAgIGJnbUdlbmVyYXRpb24rKztcbiAgICBwZW5kaW5nQmdtID0gbnVsbDtcbiAgICBsb2FkaW5nQmdtS2V5ID0gbnVsbDtcbiAgICBpZiAoIWN1cnJlbnRCZ20pIHJldHVybjtcbiAgICBjb25zdCBhY3RpdmUgPSBjdXJyZW50QmdtO1xuICAgIGN1cnJlbnRCZ20gPSBudWxsO1xuICAgIHRyeSB7XG4gICAgICBpZiAoZmFkZU1zID4gMCAmJiBjdHggJiYgYWN0aXZlLmdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSkge1xuICAgICAgICBjb25zdCB0ID0gY3R4LmN1cnJlbnRUaW1lO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLmNhbmNlbFNjaGVkdWxlZFZhbHVlcz8uKHQpO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lPy4oYWN0aXZlLmdhaW4uZ2Fpbi52YWx1ZSwgdCk7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUoMCwgdCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgICBhY3RpdmUuc291cmNlLnN0b3AodCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgYWN0aXZlLnNvdXJjZS5zdG9wKCk7XG4gICAgICB9XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBTb3VyY2UgbWF5IGFscmVhZHkgaGF2ZSBlbmRlZC5cbiAgICB9XG4gIH1cblxuICBmdW5jdGlvbiBzdGFydEJnbU5vdyhrZXk6IHN0cmluZywgb3B0czogQmdtUGxheU9wdGlvbnMsIGdlbjogbnVtYmVyKTogdm9pZCB7XG4gICAgbG9hZGluZ0JnbUtleSA9IGtleTtcbiAgICB2b2lkIHJlc29sdmVCdWZmZXIoa2V5KS50aGVuKChidWZmZXIpID0+IHtcbiAgICAgIGlmIChnZW4gPT09IGJnbUdlbmVyYXRpb24gJiYgbG9hZGluZ0JnbUtleSA9PT0ga2V5KSB7XG4gICAgICAgIGxvYWRpbmdCZ21LZXkgPSBudWxsO1xuICAgICAgfVxuICAgICAgaWYgKGRpc3Bvc2VkIHx8IGdlbiAhPT0gYmdtR2VuZXJhdGlvbiB8fCAhYnVmZmVyIHx8ICFjdHggfHwgIWJnbUdhaW4pIHtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKGN0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgICAgcGVuZGluZ0JnbSA9IHtrZXksIG9wdHN9O1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBjb25zdCBzb3VyY2UgPSBjdHguY3JlYXRlQnVmZmVyU291cmNlKCk7XG4gICAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGNvbnN0IHRhcmdldFZvbCA9IGNsYW1wMDEob3B0cy52b2x1bWUgPz8gMSk7XG4gICAgICBzb3VyY2UuYnVmZmVyID0gYnVmZmVyO1xuICAgICAgc291cmNlLmxvb3AgPSBvcHRzLmxvb3AgPz8gdHJ1ZTtcbiAgICAgIHNvdXJjZS5jb25uZWN0KGdhaW4pO1xuICAgICAgZ2Fpbi5jb25uZWN0KGJnbUdhaW4pO1xuICAgICAgY29uc3QgZmFkZU1zID0gTWF0aC5tYXgoMCwgb3B0cy5mYWRlTXMgPz8gMCk7XG4gICAgICBpZiAoZmFkZU1zID4gMCAmJiBnYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUpIHtcbiAgICAgICAgY29uc3QgdCA9IGN0eC5jdXJyZW50VGltZTtcbiAgICAgICAgZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lPy4oMCwgdCk7XG4gICAgICAgIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSh0YXJnZXRWb2wsIHQgKyBmYWRlTXMgLyAxMDAwKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGdhaW4uZ2Fpbi52YWx1ZSA9IHRhcmdldFZvbDtcbiAgICAgIH1cbiAgICAgIHNvdXJjZS5vbmVuZGVkID0gKCkgPT4ge1xuICAgICAgICBpZiAoY3VycmVudEJnbT8uc291cmNlID09PSBzb3VyY2UpIHtcbiAgICAgICAgICBjdXJyZW50QmdtID0gbnVsbDtcbiAgICAgICAgfVxuICAgICAgfTtcbiAgICAgIHNvdXJjZS5zdGFydCgpO1xuICAgICAgY3VycmVudEJnbSA9IHtrZXksIHNvdXJjZSwgZ2Fpbn07XG4gICAgfSk7XG4gIH1cblxuICBmdW5jdGlvbiBwbGF5QmdtKGtleU9yVXJsOiBzdHJpbmcsIG9wdHM6IEJnbVBsYXlPcHRpb25zID0ge30pOiB2b2lkIHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICBpZiAoY3VycmVudEJnbT8ua2V5ID09PSBrZXlPclVybCB8fCBsb2FkaW5nQmdtS2V5ID09PSBrZXlPclVybCkgcmV0dXJuO1xuICAgIHN0b3BCZ20ob3B0cy5mYWRlTXMgPz8gMCk7XG4gICAgY29uc3QgZ2VuID0gKytiZ21HZW5lcmF0aW9uO1xuICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgIGlmICghYXVkaW9DdHggfHwgYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnKSB7XG4gICAgICBwZW5kaW5nQmdtID0ge2tleToga2V5T3JVcmwsIG9wdHN9O1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBzdGFydEJnbU5vdyhrZXlPclVybCwgb3B0cywgZ2VuKTtcbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIHVubG9jaygpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICBpZiAoIWF1ZGlvQ3R4KSByZXR1cm47XG4gICAgaWYgKGF1ZGlvQ3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgYXVkaW9DdHgucmVzdW1lKCk7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgIH1cbiAgICBpZiAoYXVkaW9DdHguc3RhdGUgPT09ICdydW5uaW5nJykge1xuICAgICAgYWJvcnQuYWJvcnQoKTtcbiAgICAgIGlmIChwZW5kaW5nQmdtICYmICFkaXNwb3NlZCkge1xuICAgICAgICBjb25zdCB7a2V5LCBvcHRzfSA9IHBlbmRpbmdCZ207XG4gICAgICAgIHBlbmRpbmdCZ20gPSBudWxsO1xuICAgICAgICBzdGFydEJnbU5vdyhrZXksIG9wdHMsIGJnbUdlbmVyYXRpb24pO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGNvbnN0IGFib3J0ID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICBjb25zdCB3aW4gPSAoZ2xvYmFsVGhpcyBhcyB7d2luZG93PzogV2luZG93fSkud2luZG93O1xuICBpZiAod2luPy5hZGRFdmVudExpc3RlbmVyKSB7XG4gICAgY29uc3Qgb25HZXN0dXJlID0gKCkgPT4ge1xuICAgICAgdm9pZCB1bmxvY2soKTtcbiAgICB9O1xuICAgIHdpbi5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIG9uR2VzdHVyZSwge3NpZ25hbDogYWJvcnQuc2lnbmFsfSk7XG4gICAgd2luLmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCBvbkdlc3R1cmUsIHtzaWduYWw6IGFib3J0LnNpZ25hbH0pO1xuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBnZXQgY29udGV4dCgpIHtcbiAgICAgIHJldHVybiBjdHg7XG4gICAgfSxcbiAgICBnZXQgYmdtR2FpbigpIHtcbiAgICAgIHJldHVybiBiZ21HYWluO1xuICAgIH0sXG4gICAgZ2V0IHNmeEdhaW4oKSB7XG4gICAgICByZXR1cm4gc2Z4R2FpbjtcbiAgICB9LFxuICAgIHVubG9jayxcbiAgICBhc3luYyBsb2FkKHRyYWNrcykge1xuICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4ge2xvYWRlZDogW10sIGZhaWxlZDogT2JqZWN0LmtleXModHJhY2tzKX07XG4gICAgICBjb25zdCBsb2FkZWQ6IHN0cmluZ1tdID0gW107XG4gICAgICBjb25zdCBmYWlsZWQ6IHN0cmluZ1tdID0gW107XG4gICAgICBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgICAgT2JqZWN0LmVudHJpZXModHJhY2tzKS5tYXAoKFtrZXksIHVybF0pID0+IHtcbiAgICAgICAgICByZWdpc3RlcmVkS2V5cy5hZGQoa2V5KTtcbiAgICAgICAgICBjb25zdCB0YXNrID0gKGFzeW5jICgpID0+IHtcbiAgICAgICAgICAgIGNvbnN0IGJ5dGVzID0gYXdhaXQgZmV0Y2hCeXRlcyh1cmwpO1xuICAgICAgICAgICAgaWYgKCFieXRlcyB8fCBkaXNwb3NlZCkge1xuICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBpZiAoY3R4KSB7XG4gICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgY29uc3QgYnVmID0gYXdhaXQgY3R4LmRlY29kZUF1ZGlvRGF0YShieXRlcy5zbGljZSgwKSk7XG4gICAgICAgICAgICAgICAgaWYgKGRpc3Bvc2VkKSB7XG4gICAgICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBkZWNvZGVkLnNldChrZXksIGJ1Zik7XG4gICAgICAgICAgICAgICAgbG9hZGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICByYXdCeXRlcy5zZXQoa2V5LCBieXRlcyk7XG4gICAgICAgICAgICBsb2FkZWQucHVzaChrZXkpO1xuICAgICAgICAgIH0pKCk7XG4gICAgICAgICAgY29uc3QgdHJhY2tlZCA9IHRhc2suZmluYWxseSgoKSA9PiB7XG4gICAgICAgICAgICBpZiAocGVuZGluZ0xvYWRzLmdldChrZXkpID09PSB0cmFja2VkKSB7XG4gICAgICAgICAgICAgIHBlbmRpbmdMb2Fkcy5kZWxldGUoa2V5KTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9KTtcbiAgICAgICAgICBwZW5kaW5nTG9hZHMuc2V0KGtleSwgdHJhY2tlZCk7XG4gICAgICAgICAgcmV0dXJuIHRyYWNrZWQ7XG4gICAgICAgIH0pLFxuICAgICAgKTtcbiAgICAgIHJldHVybiB7bG9hZGVkLCBmYWlsZWR9O1xuICAgIH0sXG4gICAgcGxheUJnbSxcbiAgICBzdG9wQmdtLFxuICAgIHBsYXlTZngoa2V5T3JVcmwsIG9wdHMgPSB7fSkge1xuICAgICAgaWYgKGRpc3Bvc2VkIHx8IG11dGVkKSByZXR1cm47XG4gICAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICAgIGlmICghYXVkaW9DdHggfHwgYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnIHx8ICFzZnhHYWluKSByZXR1cm47XG4gICAgICBjb25zdCBtaW5HYXAgPSBvcHRzLm1pbkdhcE1zID8/IGRlZmF1bHRTZnhNaW5HYXBNcztcbiAgICAgIGNvbnN0IHQgPSBub3coKTtcbiAgICAgIGNvbnN0IHByZXYgPSBsYXN0U2Z4QXQuZ2V0KGtleU9yVXJsKTtcbiAgICAgIGlmIChtaW5HYXAgPiAwICYmIHByZXYgIT09IHVuZGVmaW5lZCAmJiB0IC0gcHJldiA8IG1pbkdhcCkgcmV0dXJuO1xuICAgICAgbGFzdFNmeEF0LnNldChrZXlPclVybCwgdCk7XG5cbiAgICAgIHZvaWQgcmVzb2x2ZUJ1ZmZlcihrZXlPclVybCkudGhlbigoYnVmZmVyKSA9PiB7XG4gICAgICAgIGlmIChkaXNwb3NlZCB8fCBtdXRlZCB8fCAhYnVmZmVyIHx8ICFjdHggfHwgIXNmeEdhaW4pIHJldHVybjtcbiAgICAgICAgY29uc3Qgc291cmNlID0gY3R4LmNyZWF0ZUJ1ZmZlclNvdXJjZSgpO1xuICAgICAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgICAgc291cmNlLmJ1ZmZlciA9IGJ1ZmZlcjtcbiAgICAgICAgY29uc3QgYmFzZVJhdGUgPSBvcHRzLnJhdGUgPz8gMTtcbiAgICAgICAgY29uc3Qgaml0dGVyID0gb3B0cy5qaXR0ZXIgPz8gMDtcbiAgICAgICAgaWYgKHNvdXJjZS5wbGF5YmFja1JhdGUpIHtcbiAgICAgICAgICBzb3VyY2UucGxheWJhY2tSYXRlLnZhbHVlID1cbiAgICAgICAgICAgIGppdHRlciA+IDBcbiAgICAgICAgICAgICAgPyBNYXRoLm1heCgwLjI1LCBiYXNlUmF0ZSArIChNYXRoLnJhbmRvbSgpICogMiAtIDEpICogaml0dGVyKVxuICAgICAgICAgICAgICA6IGJhc2VSYXRlO1xuICAgICAgICB9XG4gICAgICAgIGdhaW4uZ2Fpbi52YWx1ZSA9IGNsYW1wMDEob3B0cy52b2x1bWUgPz8gMSk7XG4gICAgICAgIHNvdXJjZS5jb25uZWN0KGdhaW4pO1xuICAgICAgICBnYWluLmNvbm5lY3Qoc2Z4R2Fpbik7XG4gICAgICAgIHNvdXJjZS5zdGFydCgpO1xuICAgICAgfSk7XG4gICAgfSxcbiAgICBzZXRNdXRlZChuZXh0KSB7XG4gICAgICBtdXRlRXhwbGljaXRseVNldCA9IHRydWU7XG4gICAgICBtdXRlZCA9IEJvb2xlYW4obmV4dCk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIGlmIChtdXRlU3RvcmFnZUtleSkgd3JpdGVTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXksIG11dGVkKTtcbiAgICB9LFxuICAgIHRvZ2dsZU11dGUoKSB7XG4gICAgICBtdXRlRXhwbGljaXRseVNldCA9IHRydWU7XG4gICAgICBtdXRlZCA9ICFtdXRlZDtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgICAgaWYgKG11dGVTdG9yYWdlS2V5KSB3cml0ZVNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSwgbXV0ZWQpO1xuICAgICAgcmV0dXJuIG11dGVkO1xuICAgIH0sXG4gICAgaXNNdXRlZDogKCkgPT4gbXV0ZWQsXG4gICAgc2V0QmdtVm9sdW1lKHZvbHVtZSkge1xuICAgICAgYmdtVm9sdW1lID0gY2xhbXAwMSh2b2x1bWUpO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgfSxcbiAgICBzZXRTZnhWb2x1bWUodm9sdW1lKSB7XG4gICAgICBzZnhWb2x1bWUgPSBjbGFtcDAxKHZvbHVtZSk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICB9LFxuICAgIGRpc3Bvc2UoKSB7XG4gICAgICBkaXNwb3NlZCA9IHRydWU7XG4gICAgICBzdG9wQmdtKCk7XG4gICAgICBhYm9ydC5hYm9ydCgpO1xuICAgICAgY29uc3QgdG9DbG9zZSA9IGN0eDtcbiAgICAgIGN0eCA9IG51bGw7XG4gICAgICBtYXN0ZXJHYWluID0gbnVsbDtcbiAgICAgIGJnbUdhaW4gPSBudWxsO1xuICAgICAgc2Z4R2FpbiA9IG51bGw7XG4gICAgICB2b2lkIHRvQ2xvc2U/LmNsb3NlPy4oKS5jYXRjaCgoKSA9PiB7fSk7XG4gICAgfSxcbiAgfTtcbn1cbiIsICJpbXBvcnQgeyBjcmVhdGVBdWRpbywgdHlwZSBBdWRpb01hbmFnZXIgfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvJztcbmltcG9ydCB7IEdhbWVTZXR0aW5ncyB9IGZyb20gJy4vdHlwZXMnO1xuXG5leHBvcnQgdHlwZSBTZnhOYW1lID1cbiAgfCAndGFwJ1xuICB8ICdidG4nXG4gIHwgJ3BsYWNlJ1xuICB8ICdub3RlJ1xuICB8ICdlcmFzZSdcbiAgfCAnbWlzdGFrZSdcbiAgfCAnaGludCdcbiAgfCAnY29tcGxldGUnO1xuXG5leHBvcnQgY2xhc3MgU3Vkb2t1QXVkaW8ge1xuICBwcml2YXRlIG1ncjogQXVkaW9NYW5hZ2VyO1xuICBwcml2YXRlIGxvYWRlZCA9IGZhbHNlO1xuICBwcml2YXRlIGxvYWRpbmdQcm9taXNlOiBQcm9taXNlPHZvaWQ+IHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgbXVzaWNFbmFibGVkID0gdHJ1ZTtcbiAgcHJpdmF0ZSBzZnhFbmFibGVkID0gdHJ1ZTtcbiAgcHJpdmF0ZSBiZ21TdGFydGVkID0gZmFsc2U7XG5cbiAgY29uc3RydWN0b3IoKSB7XG4gICAgdGhpcy5tZ3IgPSBjcmVhdGVBdWRpbyh7XG4gICAgICBiZ21Wb2x1bWU6IDAuMjQsXG4gICAgICBzZnhWb2x1bWU6IDAuNjUsXG4gICAgICBkZWZhdWx0U2Z4TWluR2FwTXM6IDM1LFxuICAgIH0pO1xuICB9XG5cbiAgcHVibGljIGFwcGx5U2V0dGluZ3Moc2V0dGluZ3M6IEdhbWVTZXR0aW5ncyk6IHZvaWQge1xuICAgIHRoaXMubXVzaWNFbmFibGVkID0gc2V0dGluZ3MubXVzaWNFbmFibGVkO1xuICAgIHRoaXMuc2Z4RW5hYmxlZCA9IHNldHRpbmdzLnNmeEVuYWJsZWQ7XG4gICAgaWYgKCF0aGlzLm11c2ljRW5hYmxlZCkge1xuICAgICAgdGhpcy5tZ3Iuc3RvcEJnbSgyMDApO1xuICAgICAgdGhpcy5iZ21TdGFydGVkID0gZmFsc2U7XG4gICAgfSBlbHNlIGlmICh0aGlzLmxvYWRlZCAmJiB0aGlzLm1nci5jb250ZXh0ICYmICF0aGlzLmJnbVN0YXJ0ZWQpIHtcbiAgICAgIHRoaXMuc3RhcnRCZ20oKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgdW5sb2NrQW5kTG9hZCgpOiB2b2lkIHtcbiAgICB2b2lkIHRoaXMubWdyLnVubG9jaygpO1xuICAgIGlmICghdGhpcy5sb2FkaW5nUHJvbWlzZSkge1xuICAgICAgdGhpcy5sb2FkaW5nUHJvbWlzZSA9IHRoaXMubWdyXG4gICAgICAgIC5sb2FkKHtcbiAgICAgICAgICBiZ206ICdhc3NldHMvYXVkaW8vYmdtX2NhbG0ubXAzJyxcbiAgICAgICAgICB0YXA6ICdhc3NldHMvYXVkaW8vdGFwLndhdicsXG4gICAgICAgICAgYnRuOiAnYXNzZXRzL2F1ZGlvL2J0bi53YXYnLFxuICAgICAgICAgIHBsYWNlOiAnYXNzZXRzL2F1ZGlvL3BsYWNlLndhdicsXG4gICAgICAgICAgbm90ZTogJ2Fzc2V0cy9hdWRpby9ub3RlLndhdicsXG4gICAgICAgICAgZXJhc2U6ICdhc3NldHMvYXVkaW8vZXJhc2Uud2F2JyxcbiAgICAgICAgICBtaXN0YWtlOiAnYXNzZXRzL2F1ZGlvL21pc3Rha2Uud2F2JyxcbiAgICAgICAgICBoaW50OiAnYXNzZXRzL2F1ZGlvL2hpbnQud2F2JyxcbiAgICAgICAgICBjb21wbGV0ZTogJ2Fzc2V0cy9hdWRpby9jb21wbGV0ZS53YXYnLFxuICAgICAgICB9KVxuICAgICAgICAudGhlbigoKSA9PiB7XG4gICAgICAgICAgdGhpcy5sb2FkZWQgPSB0cnVlO1xuICAgICAgICAgIGlmICh0aGlzLm11c2ljRW5hYmxlZCAmJiAhdGhpcy5iZ21TdGFydGVkKSB7XG4gICAgICAgICAgICB0aGlzLnN0YXJ0QmdtKCk7XG4gICAgICAgICAgfVxuICAgICAgICB9KVxuICAgICAgICAuY2F0Y2goKCkgPT4ge1xuICAgICAgICAgIC8vIEF1ZGlvIGxvYWQgZmFpbHVyZSBzaG91bGQgbmV2ZXIgYmxvY2sgZ2FtZXBsYXlcbiAgICAgICAgfSk7XG4gICAgfSBlbHNlIGlmICh0aGlzLmxvYWRlZCAmJiB0aGlzLm11c2ljRW5hYmxlZCAmJiAhdGhpcy5iZ21TdGFydGVkKSB7XG4gICAgICB0aGlzLnN0YXJ0QmdtKCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzdGFydEJnbSgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMubXVzaWNFbmFibGVkIHx8ICF0aGlzLmxvYWRlZCkgcmV0dXJuO1xuICAgIHRoaXMuYmdtU3RhcnRlZCA9IHRydWU7XG4gICAgdGhpcy5tZ3IucGxheUJnbSgnYmdtJywgeyBsb29wOiB0cnVlLCB2b2x1bWU6IDAuMjQsIGZhZGVNczogNTAwIH0pO1xuICB9XG5cbiAgcHVibGljIHBsYXkobmFtZTogU2Z4TmFtZSk6IHZvaWQge1xuICAgIGlmICghdGhpcy5zZnhFbmFibGVkKSByZXR1cm47XG4gICAgaWYgKCF0aGlzLmxvYWRlZCkge1xuICAgICAgdGhpcy51bmxvY2tBbmRMb2FkKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IGppdHRlciA9IG5hbWUgPT09ICd0YXAnIHx8IG5hbWUgPT09ICdub3RlJyA/IDAuMDQgOiAwLjAxNTtcbiAgICB0aGlzLm1nci5wbGF5U2Z4KG5hbWUsIHsgaml0dGVyIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSBsYXN0UG9wQXQgPSAwO1xuXG4gIHByaXZhdGUgZW5zdXJlU3ludGhCdXMoKTogeyBjdHg6IEF1ZGlvQ29udGV4dDsgYnVzOiBBdWRpb05vZGUgfSB8IG51bGwge1xuICAgIGlmICghdGhpcy5zZnhFbmFibGVkKSByZXR1cm4gbnVsbDtcbiAgICBpZiAoIXRoaXMubWdyLmNvbnRleHQgfHwgIXRoaXMubWdyLnNmeEdhaW4pIHtcbiAgICAgIHRoaXMudW5sb2NrQW5kTG9hZCgpO1xuICAgIH1cbiAgICBjb25zdCBjdHggPSB0aGlzLm1nci5jb250ZXh0O1xuICAgIGNvbnN0IGJ1cyA9IHRoaXMubWdyLnNmeEdhaW47XG4gICAgaWYgKCFjdHggfHwgIWJ1cykgcmV0dXJuIG51bGw7XG4gICAgaWYgKGN0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgIHZvaWQgY3R4LnJlc3VtZSgpLmNhdGNoKCgpID0+IHt9KTtcbiAgICB9XG4gICAgcmV0dXJuIHsgY3R4LCBidXMgfTtcbiAgfVxuXG4gIHByaXZhdGUgc2NoZWR1bGVDaGltZU5vdGUoXG4gICAgY3R4OiBBdWRpb0NvbnRleHQsXG4gICAgYnVzOiBBdWRpb05vZGUsXG4gICAgZnJlcTogbnVtYmVyLFxuICAgIHN0YXJ0VGltZTogbnVtYmVyLFxuICAgIGR1cmF0aW9uOiBudW1iZXIsXG4gICAgcGVha0dhaW46IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBvc2MgPSBjdHguY3JlYXRlT3NjaWxsYXRvcigpO1xuICAgIGNvbnN0IG92ZXJ0b25lID0gY3R4LmNyZWF0ZU9zY2lsbGF0b3IoKTtcbiAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICBjb25zdCBvdmVyR2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG5cbiAgICBvc2MudHlwZSA9ICd0cmlhbmdsZSc7XG4gICAgb3NjLmZyZXF1ZW5jeS5zZXRWYWx1ZUF0VGltZShmcmVxLCBzdGFydFRpbWUpO1xuXG4gICAgb3ZlcnRvbmUudHlwZSA9ICdzaW5lJztcbiAgICBvdmVydG9uZS5mcmVxdWVuY3kuc2V0VmFsdWVBdFRpbWUoZnJlcSAqIDIsIHN0YXJ0VGltZSk7XG5cbiAgICBnYWluLmdhaW4uc2V0VmFsdWVBdFRpbWUoMC4wMDAxLCBzdGFydFRpbWUpO1xuICAgIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZShwZWFrR2Fpbiwgc3RhcnRUaW1lICsgMC4wMTIpO1xuICAgIGdhaW4uZ2Fpbi5leHBvbmVudGlhbFJhbXBUb1ZhbHVlQXRUaW1lKDAuMDAwMSwgc3RhcnRUaW1lICsgZHVyYXRpb24pO1xuXG4gICAgb3ZlckdhaW4uZ2Fpbi5zZXRWYWx1ZUF0VGltZSgwLjAwMDEsIHN0YXJ0VGltZSk7XG4gICAgb3ZlckdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZShwZWFrR2FpbiAqIDAuMjgsIHN0YXJ0VGltZSArIDAuMDA4KTtcbiAgICBvdmVyR2Fpbi5nYWluLmV4cG9uZW50aWFsUmFtcFRvVmFsdWVBdFRpbWUoMC4wMDAxLCBzdGFydFRpbWUgKyBkdXJhdGlvbiAqIDAuNjUpO1xuXG4gICAgb3NjLmNvbm5lY3QoZ2Fpbik7XG4gICAgb3ZlcnRvbmUuY29ubmVjdChvdmVyR2Fpbik7XG4gICAgb3ZlckdhaW4uY29ubmVjdChnYWluKTtcbiAgICBnYWluLmNvbm5lY3QoYnVzKTtcblxuICAgIG9zYy5zdGFydChzdGFydFRpbWUpO1xuICAgIG92ZXJ0b25lLnN0YXJ0KHN0YXJ0VGltZSk7XG4gICAgb3NjLnN0b3Aoc3RhcnRUaW1lICsgZHVyYXRpb24gKyAwLjAzKTtcbiAgICBvdmVydG9uZS5zdG9wKHN0YXJ0VGltZSArIGR1cmF0aW9uICsgMC4wMyk7XG4gIH1cblxuICBwdWJsaWMgcGxheVZpY3RvcnlGYW5mYXJlKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5zZnhFbmFibGVkKSByZXR1cm47XG4gICAgY29uc3Qgc3ludGggPSB0aGlzLmVuc3VyZVN5bnRoQnVzKCk7XG4gICAgaWYgKCFzeW50aCkge1xuICAgICAgdGhpcy5wbGF5KCdjb21wbGV0ZScpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IHsgY3R4LCBidXMgfSA9IHN5bnRoO1xuICAgIGNvbnN0IG5vdyA9IGN0eC5jdXJyZW50VGltZSArIDAuMDE1O1xuXG4gICAgLy8gQnJpZ2h0IEMtbWFqb3IgYXNjZW5kaW5nIGNlbGVicmF0b3J5IGZhbmZhcmUgKEM1IC0+IEU1IC0+IEc1IC0+IEM2IC0+IEc1IC0+IEM2IGNob3JkKVxuICAgIGNvbnN0IG1lbG9keTogQXJyYXk8eyBmOiBudW1iZXI7IHQ6IG51bWJlcjsgZDogbnVtYmVyOyBnOiBudW1iZXIgfT4gPSBbXG4gICAgICB7IGY6IDUyMy4yNSwgdDogMC4wLCBkOiAwLjI0LCBnOiAwLjIyIH0sIC8vIEM1XG4gICAgICB7IGY6IDY1OS4yNSwgdDogMC4wOSwgZDogMC4yNCwgZzogMC4yMyB9LCAvLyBFNVxuICAgICAgeyBmOiA3ODMuOTksIHQ6IDAuMTgsIGQ6IDAuMjYsIGc6IDAuMjQgfSwgLy8gRzVcbiAgICAgIHsgZjogMTA0Ni41LCB0OiAwLjI4LCBkOiAwLjQyLCBnOiAwLjI4IH0sIC8vIEM2XG4gICAgICB7IGY6IDc4My45OSwgdDogMC40MywgZDogMC4yMiwgZzogMC4xOSB9LCAvLyBHNVxuICAgICAgLy8gRmluYWwgdHJpdW1waGFudCBzaGltbWVyIGNob3JkIChDNSArIEU1ICsgRzUgKyBDNiArIEU2KVxuICAgICAgeyBmOiA1MjMuMjUsIHQ6IDAuNTQsIGQ6IDAuOTUsIGc6IDAuMTYgfSxcbiAgICAgIHsgZjogNjU5LjI1LCB0OiAwLjU1LCBkOiAwLjk1LCBnOiAwLjE1IH0sXG4gICAgICB7IGY6IDc4My45OSwgdDogMC41NiwgZDogMC45NSwgZzogMC4xNiB9LFxuICAgICAgeyBmOiAxMDQ2LjUsIHQ6IDAuNTcsIGQ6IDEuMDUsIGc6IDAuMjQgfSxcbiAgICAgIHsgZjogMTMxOC41MSwgdDogMC42MCwgZDogMC44NSwgZzogMC4xNCB9LFxuICAgIF07XG5cbiAgICBmb3IgKGNvbnN0IG4gb2YgbWVsb2R5KSB7XG4gICAgICB0aGlzLnNjaGVkdWxlQ2hpbWVOb3RlKGN0eCwgYnVzLCBuLmYsIG5vdyArIG4udCwgbi5kLCBuLmcpO1xuICAgIH1cblxuICAgIC8vIFN1YnRsZSBjZWxlYnJhdG9yeSBzcGFya2xlIHNoaW1tZXIgYXQgY2hvcmQgcGVha1xuICAgIHRoaXMuc2NoZWR1bGVTcGFya2xlV2FzaChjdHgsIGJ1cywgbm93ICsgMC41NCwgMC40NSwgMC4wNyk7XG4gIH1cblxuICBwcml2YXRlIHNjaGVkdWxlU3BhcmtsZVdhc2goXG4gICAgY3R4OiBBdWRpb0NvbnRleHQsXG4gICAgYnVzOiBBdWRpb05vZGUsXG4gICAgc3RhcnRUaW1lOiBudW1iZXIsXG4gICAgZHVyYXRpb246IG51bWJlcixcbiAgICBwZWFrR2FpbjogbnVtYmVyXG4gICk6IHZvaWQge1xuICAgIGNvbnN0IHNhbXBsZUNvdW50ID0gTWF0aC5tYXgoMSwgTWF0aC5mbG9vcihjdHguc2FtcGxlUmF0ZSAqIGR1cmF0aW9uKSk7XG4gICAgY29uc3QgYnVmZmVyID0gY3R4LmNyZWF0ZUJ1ZmZlcigxLCBzYW1wbGVDb3VudCwgY3R4LnNhbXBsZVJhdGUpO1xuICAgIGNvbnN0IGRhdGEgPSBidWZmZXIuZ2V0Q2hhbm5lbERhdGEoMCk7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBzYW1wbGVDb3VudDsgaSsrKSB7XG4gICAgICBkYXRhW2ldID0gKE1hdGgucmFuZG9tKCkgKiAyIC0gMSkgKiBNYXRoLnBvdygxIC0gaSAvIHNhbXBsZUNvdW50LCAxLjUpO1xuICAgIH1cblxuICAgIGNvbnN0IHNyYyA9IGN0eC5jcmVhdGVCdWZmZXJTb3VyY2UoKTtcbiAgICBzcmMuYnVmZmVyID0gYnVmZmVyO1xuXG4gICAgY29uc3QgZmlsdGVyID0gY3R4LmNyZWF0ZUJpcXVhZEZpbHRlcigpO1xuICAgIGZpbHRlci50eXBlID0gJ2JhbmRwYXNzJztcbiAgICBmaWx0ZXIuZnJlcXVlbmN5LnNldFZhbHVlQXRUaW1lKDUyMDAsIHN0YXJ0VGltZSk7XG4gICAgZmlsdGVyLlEuc2V0VmFsdWVBdFRpbWUoMS44LCBzdGFydFRpbWUpO1xuXG4gICAgY29uc3QgZ2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lKDAuMDAwMSwgc3RhcnRUaW1lKTtcbiAgICBnYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUocGVha0dhaW4sIHN0YXJ0VGltZSArIDAuMDQpO1xuICAgIGdhaW4uZ2Fpbi5leHBvbmVudGlhbFJhbXBUb1ZhbHVlQXRUaW1lKDAuMDAwMSwgc3RhcnRUaW1lICsgZHVyYXRpb24pO1xuXG4gICAgc3JjLmNvbm5lY3QoZmlsdGVyKTtcbiAgICBmaWx0ZXIuY29ubmVjdChnYWluKTtcbiAgICBnYWluLmNvbm5lY3QoYnVzKTtcbiAgICBzcmMuc3RhcnQoc3RhcnRUaW1lKTtcbiAgICBzcmMuc3RvcChzdGFydFRpbWUgKyBkdXJhdGlvbiArIDAuMDIpO1xuICB9XG5cbiAgcHVibGljIHBsYXlGaXJld29ya1BvcChpbnRlbnNpdHkgPSAxKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnNmeEVuYWJsZWQpIHJldHVybjtcbiAgICBjb25zdCBwZXJmTm93ID0gcGVyZm9ybWFuY2Uubm93KCk7XG4gICAgaWYgKHBlcmZOb3cgLSB0aGlzLmxhc3RQb3BBdCA8IDE0MCkgcmV0dXJuO1xuICAgIHRoaXMubGFzdFBvcEF0ID0gcGVyZk5vdztcblxuICAgIGNvbnN0IHN5bnRoID0gdGhpcy5lbnN1cmVTeW50aEJ1cygpO1xuICAgIGlmICghc3ludGgpIHJldHVybjtcblxuICAgIGNvbnN0IHsgY3R4LCBidXMgfSA9IHN5bnRoO1xuICAgIGNvbnN0IG5vdyA9IGN0eC5jdXJyZW50VGltZSArIDAuMDA1O1xuICAgIGNvbnN0IHNjYWxlID0gTWF0aC5tYXgoMC42LCBNYXRoLm1pbigxLjI1LCBpbnRlbnNpdHkpKTtcblxuICAgIC8vIFNvZnQgcmVzb25hbnQgYWVyaWFsIHBvcCB0aHVtcFxuICAgIGNvbnN0IHRodW1wID0gY3R4LmNyZWF0ZU9zY2lsbGF0b3IoKTtcbiAgICBjb25zdCB0aHVtcEdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgIHRodW1wLnR5cGUgPSAnc2luZSc7XG4gICAgdGh1bXAuZnJlcXVlbmN5LnNldFZhbHVlQXRUaW1lKDE3MCAqICgwLjkgKyBNYXRoLnJhbmRvbSgpICogMC4yKSwgbm93KTtcbiAgICB0aHVtcC5mcmVxdWVuY3kuZXhwb25lbnRpYWxSYW1wVG9WYWx1ZUF0VGltZSg0Niwgbm93ICsgMC4xMSk7XG4gICAgdGh1bXBHYWluLmdhaW4uc2V0VmFsdWVBdFRpbWUoMC4wMDAxLCBub3cpO1xuICAgIHRodW1wR2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKDAuMTEgKiBzY2FsZSwgbm93ICsgMC4wMDYpO1xuICAgIHRodW1wR2Fpbi5nYWluLmV4cG9uZW50aWFsUmFtcFRvVmFsdWVBdFRpbWUoMC4wMDAxLCBub3cgKyAwLjEyKTtcbiAgICB0aHVtcC5jb25uZWN0KHRodW1wR2Fpbik7XG4gICAgdGh1bXBHYWluLmNvbm5lY3QoYnVzKTtcbiAgICB0aHVtcC5zdGFydChub3cpO1xuICAgIHRodW1wLnN0b3Aobm93ICsgMC4xMyk7XG5cbiAgICAvLyBDcmlzcCBoaWdoLXNwYXJrbGUgY3JhY2tsZSB0YWlsXG4gICAgY29uc3QgZHVyID0gMC4xODtcbiAgICBjb25zdCBsZW4gPSBNYXRoLm1heCgxLCBNYXRoLmZsb29yKGN0eC5zYW1wbGVSYXRlICogZHVyKSk7XG4gICAgY29uc3QgYnVmID0gY3R4LmNyZWF0ZUJ1ZmZlcigxLCBsZW4sIGN0eC5zYW1wbGVSYXRlKTtcbiAgICBjb25zdCBjaCA9IGJ1Zi5nZXRDaGFubmVsRGF0YSgwKTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGxlbjsgaSsrKSB7XG4gICAgICBjb25zdCBlbnYgPSBNYXRoLnBvdygxIC0gaSAvIGxlbiwgMi4yKTtcbiAgICAgIGNvbnN0IGNyYWNrbGUgPSBNYXRoLnJhbmRvbSgpIDwgMC4yOCA/IDEgOiAwLjI1O1xuICAgICAgY2hbaV0gPSAoTWF0aC5yYW5kb20oKSAqIDIgLSAxKSAqIGVudiAqIGNyYWNrbGU7XG4gICAgfVxuXG4gICAgY29uc3Qgbm9pc2UgPSBjdHguY3JlYXRlQnVmZmVyU291cmNlKCk7XG4gICAgbm9pc2UuYnVmZmVyID0gYnVmO1xuICAgIGNvbnN0IGhwID0gY3R4LmNyZWF0ZUJpcXVhZEZpbHRlcigpO1xuICAgIGhwLnR5cGUgPSAnaGlnaHBhc3MnO1xuICAgIGhwLmZyZXF1ZW5jeS5zZXRWYWx1ZUF0VGltZSgyODAwICsgTWF0aC5yYW5kb20oKSAqIDE0MDAsIG5vdyk7XG5cbiAgICBjb25zdCBuR2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgbkdhaW4uZ2Fpbi5zZXRWYWx1ZUF0VGltZSgwLjAwMDEsIG5vdyk7XG4gICAgbkdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSgwLjA4ICogc2NhbGUsIG5vdyArIDAuMDA4KTtcbiAgICBuR2Fpbi5nYWluLmV4cG9uZW50aWFsUmFtcFRvVmFsdWVBdFRpbWUoMC4wMDAxLCBub3cgKyBkdXIpO1xuXG4gICAgbm9pc2UuY29ubmVjdChocCk7XG4gICAgaHAuY29ubmVjdChuR2Fpbik7XG4gICAgbkdhaW4uY29ubmVjdChidXMpO1xuICAgIG5vaXNlLnN0YXJ0KG5vdyk7XG4gICAgbm9pc2Uuc3RvcChub3cgKyBkdXIgKyAwLjAyKTtcbiAgfVxufVxuIiwgImV4cG9ydCB0eXBlIExhbmd1YWdlID0gJ2VuJyB8ICd6aCc7XG5cbmV4cG9ydCB0eXBlIFZhcmlhbnRJZCA9XG4gIHwgJ2NsYXNzaWMnXG4gIHwgJ2tpbGxlcidcbiAgfCAnamlnc2F3J1xuICB8ICdjb25zZWN1dGl2ZSdcbiAgfCAnbm9uY29uc2VjdXRpdmUnXG4gIHwgJ3dpbmRvdydcbiAgfCAnc2t5c2NyYXBlcidcbiAgfCAnYXJyb3cnXG4gIHwgJ2RpYWdvbmFsJ1xuICB8ICdvZGRldmVuJ1xuICB8ICdzYW11cmFpJ1xuICB8ICdjdWJlbmV0JztcblxuZXhwb3J0IHR5cGUgR3JpZFNpemUgPSA0IHwgNiB8IDkgfCAxMiB8IDE2O1xuZXhwb3J0IHR5cGUgRGlmZmljdWx0eUlkID0gJ2Vhc3knIHwgJ21lZGl1bScgfCAnaGFyZCcgfCAnZXhwZXJ0JztcbmV4cG9ydCB0eXBlIFNjcmVlbklkID1cbiAgfCAndGl0bGUnXG4gIHwgJ3NpemUnXG4gIHwgJ2RpZmZpY3VsdHknXG4gIHwgJ3BsYXlpbmcnXG4gIHwgJ2dhbWVvdmVyJ1xuICB8ICdsZWFkZXJib2FyZCc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgVmFyaWFudENvbmZpZyB7XG4gIGlkOiBWYXJpYW50SWQ7XG4gIG5hbWU6IHN0cmluZztcbiAgc2hvcnROYW1lOiBzdHJpbmc7XG4gIHRhZ2xpbmU6IHN0cmluZztcbiAgcnVsZVN1bW1hcnk6IHN0cmluZztcbiAgc3VwcG9ydHNTaXplczogYm9vbGVhbjtcbiAgZGVmYXVsdFNpemU6IEdyaWRTaXplO1xuICBzY29yZU11bHRpcGxpZXI6IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBHcmlkU2l6ZUNvbmZpZyB7XG4gIHNpemU6IEdyaWRTaXplO1xuICBsYWJlbDogc3RyaW5nO1xuICBib3hSb3dzOiBudW1iZXI7XG4gIGJveENvbHM6IG51bWJlcjtcbiAgc3ltYm9sc0Rlc2M6IHN0cmluZztcbiAgc2NvcmVNdWx0aXBsaWVyOiBudW1iZXI7XG4gIHBhclNlY29uZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIG51bWJlcj47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgRGlmZmljdWx0eUNvbmZpZyB7XG4gIGlkOiBEaWZmaWN1bHR5SWQ7XG4gIG5hbWU6IHN0cmluZztcbiAgbXVsdGlwbGllcjogbnVtYmVyO1xuICB0YWdsaW5lOiBzdHJpbmc7XG4gIGNsdWVSYXRpbzogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEtpbGxlckNhZ2Uge1xuICBpZDogbnVtYmVyO1xuICBjZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT47XG4gIHN1bTogbnVtYmVyO1xuICBhbmNob3I6IFtudW1iZXIsIG51bWJlcl07XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgQXJyb3dDbHVlIHtcbiAgYnVsYjogW251bWJlciwgbnVtYmVyXTtcbiAgc2hhZnQ6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+O1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFNreXNjcmFwZXJDbHVlcyB7XG4gIHRvcDogbnVtYmVyW107XG4gIGJvdHRvbTogbnVtYmVyW107XG4gIGxlZnQ6IG51bWJlcltdO1xuICByaWdodDogbnVtYmVyW107XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgUHV6emxlRGF0YSB7XG4gIHZhcmlhbnQ6IFZhcmlhbnRJZDtcbiAgLyoqIFByaW1hcnkgc3ltYm9sIHNpemUgLyBub21pbmFsIHNpemUgKGUuZy4gOSBmb3IgOXg5LCBTYW11cmFpLCBDdWJlTmV0OyA2IGZvciBTa3lzY3JhcGVyKSAqL1xuICBzaXplOiBHcmlkU2l6ZTtcbiAgLyoqIEFjdHVhbCBncmlkIGRpbWVuc2lvbnMgKHJvd3MgeCBjb2xzKS4gRXF1YWxzIHNpemUgeCBzaXplIGZvciBzdGFuZGFyZCBib2FyZHM7IDIxeDIxIGZvciBTYW11cmFpOyA5eDEyIGZvciBDdWJlTmV0ICovXG4gIHJvd3M6IG51bWJlcjtcbiAgY29sczogbnVtYmVyO1xuICAvKiogSGlnaGVzdCBkaWdpdCAoMS4ubWF4RGlnaXQpICovXG4gIG1heERpZ2l0OiBudW1iZXI7XG4gIGJveFJvd3M6IG51bWJlcjtcbiAgYm94Q29sczogbnVtYmVyO1xuICBkaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWQ7XG4gIHNvbHV0aW9uOiBudW1iZXJbXVtdO1xuICBnaXZlbnM6IG51bWJlcltdW107XG4gIC8qKiBPcHRpb25hbCBtYXNrIG9mIHBsYXlhYmxlIGNlbGxzIGZvciBub24tcmVjdGFuZ3VsYXIgYm9hcmRzIChTYW11cmFpLCBDdWJlTmV0KSAqL1xuICBhY3RpdmVNYXNrPzogYm9vbGVhbltdW107XG4gIC8qKiBGb3Igb2RkLWV2ZW4gdmFyaWFudDogMCA9IHVubWFya2VkLCAxID0gb2RkIChjaXJjbGUpLCAyID0gZXZlbiAoc3F1YXJlKSAqL1xuICBvZGRFdmVuTWFwPzogbnVtYmVyW11bXTtcbiAgLyoqIEZvciBraWxsZXIgdmFyaWFudCAqL1xuICBjYWdlcz86IEtpbGxlckNhZ2VbXTtcbiAgLyoqIEZvciBqaWdzYXcgdmFyaWFudDogcmVnaW9uIGlkIDAuLjggcGVyIGNlbGwgKi9cbiAgcmVnaW9uTWFwPzogbnVtYmVyW11bXTtcbiAgLyoqIEZvciBjb25zZWN1dGl2ZSB2YXJpYW50OiBob3Jpem9udGFsIG1hcmtlcnMgYmV0d2VlbiAocixjKSBhbmQgKHIsYysxKSAqL1xuICBjb25zZWN1dGl2ZUg/OiBib29sZWFuW11bXTtcbiAgLyoqIEZvciBjb25zZWN1dGl2ZSB2YXJpYW50OiB2ZXJ0aWNhbCBtYXJrZXJzIGJldHdlZW4gKHIsYykgYW5kIChyKzEsYykgKi9cbiAgY29uc2VjdXRpdmVWPzogYm9vbGVhbltdW107XG4gIC8qKiBGb3Igc2t5c2NyYXBlciB2YXJpYW50OiBvdXRlciB2aXNpYmlsaXR5IGNsdWVzICgwID0gaGlkZGVuKSAqL1xuICBza3lzY3JhcGVycz86IFNreXNjcmFwZXJDbHVlcztcbiAgLyoqIEZvciBhcnJvdyB2YXJpYW50ICovXG4gIGFycm93cz86IEFycm93Q2x1ZVtdO1xuICB0b3RhbEJsYW5rczogbnVtYmVyO1xuICAvKiogMS1pbmRleGVkIHByb2dyZXNzaXZlIHB1enpsZSBzdGFnZSB3aXRoaW4gdGhpcyAodmFyaWFudCwgc2l6ZSwgZGlmZmljdWx0eSkgKi9cbiAgc3RhZ2U6IG51bWJlcjtcbiAgLyoqIEVzdGltYXRlZCBsb2dpY2FsIGRlZHVjdGlvbiBkaWZmaWN1bHR5IHJhdGluZyAqL1xuICBkaWZmaWN1bHR5UmF0aW5nOiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgTW92ZVJlY29yZCB7XG4gIHJvdzogbnVtYmVyO1xuICBjb2w6IG51bWJlcjtcbiAgcHJldlZhbHVlOiBudW1iZXI7XG4gIHByZXZOb3RlczogbnVtYmVyW107XG4gIG5ld1ZhbHVlOiBudW1iZXI7XG4gIG5ld05vdGVzOiBudW1iZXJbXTtcbiAgd2FzQ29ycmVjdDogYm9vbGVhbjtcbiAgLyoqIE5vdGVzIGNsZWFyZWQgZnJvbSBwZWVyIGNlbGxzIHdoZW4gYSBjb3JyZWN0IGRpZ2l0IHdhcyBwbGFjZWQgKi9cbiAgY2xlYXJlZFBlZXJOb3RlczogQXJyYXk8eyByb3c6IG51bWJlcjsgY29sOiBudW1iZXI7IGRpZ2l0OiBudW1iZXIgfT47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgTGVhZGVyYm9hcmRFbnRyeSB7XG4gIGlkOiBzdHJpbmc7XG4gIG5pY2tuYW1lOiBzdHJpbmc7XG4gIHZhcmlhbnQ6IFZhcmlhbnRJZDtcbiAgc2l6ZTogR3JpZFNpemU7XG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZDtcbiAgc2NvcmU6IG51bWJlcjtcbiAgdGltZVNlY29uZHM6IG51bWJlcjtcbiAgbWlzdGFrZXM6IG51bWJlcjtcbiAgZ2FtZXNQbGF5ZWQ/OiBudW1iZXI7XG4gIGNyZWF0ZWRBdDogbnVtYmVyO1xuICBpc1NlZWQ/OiBib29sZWFuO1xufVxuXG5leHBvcnQgdHlwZSBMZWFkZXJib2FyZFRhYiA9ICdnbG9iYWwnIHwgJ2xvY2FsJztcblxuZXhwb3J0IGludGVyZmFjZSBHbG9iYWxMZWFkZXJib2FyZEVudHJ5IHtcbiAgcmFuazogbnVtYmVyO1xuICBwbGF5ZXJfaWQ6IHN0cmluZztcbiAgcGxheWVyX25hbWU6IHN0cmluZztcbiAgbW9kZTogVmFyaWFudElkO1xuICB0b3RhbF9zY29yZTogbnVtYmVyO1xuICBnYW1lc19jbGVhcmVkOiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgR2FtZVNldHRpbmdzIHtcbiAgbGFuZ3VhZ2U6IExhbmd1YWdlO1xuICBtdXNpY0VuYWJsZWQ6IGJvb2xlYW47XG4gIHNmeEVuYWJsZWQ6IGJvb2xlYW47XG4gIGF1dG9DbGVhck5vdGVzOiBib29sZWFuO1xuICBoaWdobGlnaHRTYW1lRGlnaXRzOiBib29sZWFuO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEZlYXR1cmVkTW9kZSB7XG4gIHZhcmlhbnQ6IFZhcmlhbnRJZDtcbiAgc2l6ZTogR3JpZFNpemU7XG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZDtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBTY29yZUJyZWFrZG93biB7XG4gIGJhc2VQb2ludHM6IG51bWJlcjtcbiAgdGltZUJvbnVzOiBudW1iZXI7XG4gIGFjY3VyYWN5Qm9udXM6IG51bWJlcjtcbiAgZGlmZmljdWx0eU11bHRpcGxpZXI6IG51bWJlcjtcbiAgdG90YWxTY29yZTogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVIYW5kbGUge1xuICBzdGF0ZToge1xuICAgIHNjcmVlbjogJ3RpdGxlJyB8ICdwbGF5aW5nJyB8ICdnYW1lb3Zlcic7XG4gICAgc3ViU2NyZWVuOiBTY3JlZW5JZDtcbiAgICBsYW5ndWFnZTogTGFuZ3VhZ2U7XG4gICAgc2NvcmU6IG51bWJlcjtcbiAgICBsaXZlczogbnVtYmVyO1xuICAgIG1pc3Rha2VzOiBudW1iZXI7XG4gICAgbWF4TWlzdGFrZXM6IG51bWJlcjtcbiAgICB2YXJpYW50OiBWYXJpYW50SWQ7XG4gICAgc2l6ZTogR3JpZFNpemU7XG4gICAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkO1xuICAgIGZlYXR1cmVkTW9kZTogRmVhdHVyZWRNb2RlO1xuICAgIHB1enpsZVN0YWdlOiBudW1iZXI7XG4gICAgZGlmZmljdWx0eVJhdGluZzogbnVtYmVyO1xuICAgIGVsYXBzZWRTZWNvbmRzOiBudW1iZXI7XG4gICAgZmlsbGVkQ291bnQ6IG51bWJlcjtcbiAgICB0b3RhbEJsYW5rczogbnVtYmVyO1xuICAgIGhpbnRzTGVmdDogbnVtYmVyO1xuICAgIG5vdGVzTW9kZTogYm9vbGVhbjtcbiAgICBwYXVzZWQ6IGJvb2xlYW47XG4gICAgd29uOiBib29sZWFuO1xuICAgIHBsYXllcklkOiBzdHJpbmc7XG4gICAgcGxheWVyTmFtZTogc3RyaW5nO1xuICAgIHBsYXllcjogeyByb3c6IG51bWJlcjsgY29sOiBudW1iZXIgfTtcbiAgfTtcbiAgc2ltKHNlY29uZHM6IG51bWJlcik6IHZvaWQ7XG4gIHBhdXNlKCk6IHZvaWQ7XG4gIHJlc3VtZSgpOiB2b2lkO1xuICBzZXRMYW5ndWFnZShsYW5nOiBMYW5ndWFnZSk6IHZvaWQ7XG4gIHN0YXJ0UXVpY2tHYW1lKHZhcmlhbnQ/OiBWYXJpYW50SWQsIHNpemU/OiBHcmlkU2l6ZSwgZGlmZmljdWx0eT86IERpZmZpY3VsdHlJZCk6IHZvaWQ7XG4gIHNlbGVjdENlbGwocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKTogdm9pZDtcbiAgZW50ZXJEaWdpdChkaWdpdDogbnVtYmVyKTogdm9pZDtcbiAgc29sdmVOZXh0Q2VsbCgpOiBib29sZWFuO1xuICBnZXRMZWFkZXJib2FyZCgpOiBMZWFkZXJib2FyZEVudHJ5W107XG59XG5cbmRlY2xhcmUgZ2xvYmFsIHtcbiAgaW50ZXJmYWNlIFdpbmRvdyB7XG4gICAgZ2FtZT86IEdhbWVIYW5kbGU7XG4gIH1cbn1cblxuZXhwb3J0IGNvbnN0IFZBUklBTlRTOiBWYXJpYW50Q29uZmlnW10gPSBbXG4gIHtcbiAgICBpZDogJ2NsYXNzaWMnLFxuICAgIG5hbWU6ICdDbGFzc2ljIFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnQ2xhc3NpYycsXG4gICAgdGFnbGluZTogJzRcdTAwRDc0IHRvIDE2XHUwMEQ3MTYgZ3JpZHMnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnRXZlcnkgcm93LCBjb2x1bW4sIGFuZCBib3ggY29udGFpbnMgZWFjaCBzeW1ib2wgb25jZS4nLFxuICAgIHN1cHBvcnRzU2l6ZXM6IHRydWUsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjAsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2tpbGxlcicsXG4gICAgbmFtZTogJ0tpbGxlciBTdWRva3UnLFxuICAgIHNob3J0TmFtZTogJ0tpbGxlcicsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5IFN1bSBDYWdlcycsXG4gICAgcnVsZVN1bW1hcnk6ICdEaWdpdHMgaW5zaWRlIGVhY2ggZGFzaGVkIGNhZ2UgY2Fubm90IHJlcGVhdCBhbmQgbXVzdCBzdW0gdG8gdGhlIGNvcm5lciBjbHVlLicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjQ1LFxuICB9LFxuICB7XG4gICAgaWQ6ICdqaWdzYXcnLFxuICAgIG5hbWU6ICdKaWdzYXcgU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdKaWdzYXcnLFxuICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBJcnJlZ3VsYXIgUmVnaW9ucycsXG4gICAgcnVsZVN1bW1hcnk6ICdTdGFuZGFyZCAzXHUwMEQ3MyBib3hlcyBhcmUgcmVwbGFjZWQgYnkgOSBpcnJlZ3VsYXIgY29ubmVjdGVkIHJlZ2lvbnMuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMzUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2NvbnNlY3V0aXZlJyxcbiAgICBuYW1lOiAnQ29uc2VjdXRpdmUgU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdDb25zZWN1dGl2ZScsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5IEFkamFjZW50IFx1MDBCMTEgQmFycycsXG4gICAgcnVsZVN1bW1hcnk6ICdCYXJzIG1hcmsgYWxsIG9ydGhvZ29uYWxseSBhZGphY2VudCBjZWxscyB3aG9zZSBkaWdpdHMgZGlmZmVyIGJ5IDEuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMzUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ25vbmNvbnNlY3V0aXZlJyxcbiAgICBuYW1lOiAnTm9uLUNvbnNlY3V0aXZlJyxcbiAgICBzaG9ydE5hbWU6ICdOb24tQ29uc2VjJyxcbiAgICB0YWdsaW5lOiAnOVx1MDBENzkgTm8gQWRqYWNlbnQgXHUwMEIxMScsXG4gICAgcnVsZVN1bW1hcnk6ICdObyB0d28gb3J0aG9nb25hbGx5IGFkamFjZW50IGNlbGxzIG1heSBjb250YWluIGNvbnNlY3V0aXZlIGRpZ2l0cy4nLFxuICAgIHN1cHBvcnRzU2l6ZXM6IGZhbHNlLFxuICAgIGRlZmF1bHRTaXplOiA5LFxuICAgIHNjb3JlTXVsdGlwbGllcjogMS40LFxuICB9LFxuICB7XG4gICAgaWQ6ICd3aW5kb3cnLFxuICAgIG5hbWU6ICdXaW5kb3cgKEh5cGVyKScsXG4gICAgc2hvcnROYW1lOiAnV2luZG93JyxcbiAgICB0YWdsaW5lOiAnOVx1MDBENzkgKyA0IElubmVyIFdpbmRvd3MnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnVGhlIDQgc2hhZGVkIG92ZXJsYXBwaW5nIDNcdTAwRDczIGlubmVyIHdpbmRvd3MgbXVzdCBhbHNvIGNvbnRhaW4gMVx1MjAxMzkuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMzUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NreXNjcmFwZXInLFxuICAgIG5hbWU6ICdTa3lzY3JhcGVyIFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnU2t5c2NyYXBlcicsXG4gICAgdGFnbGluZTogJzZcdTAwRDc2IFZpc2liaWxpdHkgQ2x1ZXMnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnT3V0ZXIgbnVtYmVycyB0ZWxsIGhvdyBtYW55IHRhbGxlciBkaWdpdHMgYXJlIHZpc2libGUgZnJvbSB0aGF0IGVkZ2UuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogNixcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMyxcbiAgfSxcbiAge1xuICAgIGlkOiAnYXJyb3cnLFxuICAgIG5hbWU6ICdBcnJvdyBTdWRva3UnLFxuICAgIHNob3J0TmFtZTogJ0Fycm93JyxcbiAgICB0YWdsaW5lOiAnOVx1MDBENzkgU3VtIEFycm93cycsXG4gICAgcnVsZVN1bW1hcnk6ICdEaWdpdHMgYWxvbmcgZWFjaCBhcnJvdyBzaGFmdCBtdXN0IGFkZCB1cCB0byB0aGUgZGlnaXQgaW4gaXRzIGNpcmNsZS4nLFxuICAgIHN1cHBvcnRzU2l6ZXM6IGZhbHNlLFxuICAgIGRlZmF1bHRTaXplOiA5LFxuICAgIHNjb3JlTXVsdGlwbGllcjogMS40LFxuICB9LFxuICB7XG4gICAgaWQ6ICdkaWFnb25hbCcsXG4gICAgbmFtZTogJ0RpYWdvbmFsIChYLVN1ZG9rdSknLFxuICAgIHNob3J0TmFtZTogJ0RpYWdvbmFsJyxcbiAgICB0YWdsaW5lOiAnOVx1MDBENzkgKyBCb3RoIERpYWdvbmFscycsXG4gICAgcnVsZVN1bW1hcnk6ICdCb3RoIG1haW4gWC1kaWFnb25hbHMgbXVzdCBhbHNvIGNvbnRhaW4gZGlnaXRzIDFcdTIwMTM5LicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjI1LFxuICB9LFxuICB7XG4gICAgaWQ6ICdvZGRldmVuJyxcbiAgICBuYW1lOiAnT2RkLUV2ZW4gU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdPZGQtRXZlbicsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5IFBhcml0eSBNYXJrZXJzJyxcbiAgICBydWxlU3VtbWFyeTogJ0NpcmNsZXMgaG9sZCBvZGQgZGlnaXRzICgxLDMsNSw3LDkpOyBzcXVhcmVzIGhvbGQgZXZlbiAoMiw0LDYsOCkuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMixcbiAgfSxcbiAge1xuICAgIGlkOiAnc2FtdXJhaScsXG4gICAgbmFtZTogJ1NhbXVyYWkgU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdTYW11cmFpJyxcbiAgICB0YWdsaW5lOiAnNSBPdmVybGFwcGluZyA5XHUwMEQ3OSBHcmlkcycsXG4gICAgcnVsZVN1bW1hcnk6ICdGaXZlIDlcdTAwRDc5IGdyaWRzIHNoYXJlIGZvdXIgM1x1MDBENzMgY29ybmVyIGJveGVzLiBQaW5jaC9idXR0b25zIHRvIHpvb20uJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDIuMixcbiAgfSxcbiAge1xuICAgIGlkOiAnY3ViZW5ldCcsXG4gICAgbmFtZTogJ0N1YmUgTmV0IDNEIFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnQ3ViZSBOZXQnLFxuICAgIHRhZ2xpbmU6ICc2LUZhY2UgVW5mb2xkZWQgQ3ViZScsXG4gICAgcnVsZVN1bW1hcnk6ICdFYWNoIDNcdTAwRDczIGZhY2UgaG9sZHMgMVx1MjAxMzk7IHJvd3MgYW5kIGNvbHVtbnMgd3JhcCBhY3Jvc3MgYWRqYWNlbnQgZmFjZXMuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuNixcbiAgfSxcbl07XG5cbmV4cG9ydCBjb25zdCBHUklEX1NJWkVTOiBHcmlkU2l6ZUNvbmZpZ1tdID0gW1xuICB7XG4gICAgc2l6ZTogNCxcbiAgICBsYWJlbDogJzRcdTAwRDc0IE1pbmknLFxuICAgIGJveFJvd3M6IDIsXG4gICAgYm94Q29sczogMixcbiAgICBzeW1ib2xzRGVzYzogJzEgXHUyMDEzIDQnLFxuICAgIHNjb3JlTXVsdGlwbGllcjogMC42LFxuICAgIHBhclNlY29uZHM6IHsgZWFzeTogNDUsIG1lZGl1bTogNzUsIGhhcmQ6IDExMCwgZXhwZXJ0OiAxNTAgfSxcbiAgfSxcbiAge1xuICAgIHNpemU6IDYsXG4gICAgbGFiZWw6ICc2XHUwMEQ3NiBTd2lmdCcsXG4gICAgYm94Um93czogMixcbiAgICBib3hDb2xzOiAzLFxuICAgIHN5bWJvbHNEZXNjOiAnMSBcdTIwMTMgNicsXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAwLjg1LFxuICAgIHBhclNlY29uZHM6IHsgZWFzeTogMTIwLCBtZWRpdW06IDE4MCwgaGFyZDogMjYwLCBleHBlcnQ6IDM2MCB9LFxuICB9LFxuICB7XG4gICAgc2l6ZTogOSxcbiAgICBsYWJlbDogJzlcdTAwRDc5IFN0YW5kYXJkJyxcbiAgICBib3hSb3dzOiAzLFxuICAgIGJveENvbHM6IDMsXG4gICAgc3ltYm9sc0Rlc2M6ICcxIFx1MjAxMyA5JyxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMCxcbiAgICBwYXJTZWNvbmRzOiB7IGVhc3k6IDMwMCwgbWVkaXVtOiA0ODAsIGhhcmQ6IDcyMCwgZXhwZXJ0OiAxMDIwIH0sXG4gIH0sXG4gIHtcbiAgICBzaXplOiAxMixcbiAgICBsYWJlbDogJzEyXHUwMEQ3MTIgR3JhbmQnLFxuICAgIGJveFJvd3M6IDMsXG4gICAgYm94Q29sczogNCxcbiAgICBzeW1ib2xzRGVzYzogJzFcdTIwMTM5LCBBXHUyMDEzQycsXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjYsXG4gICAgcGFyU2Vjb25kczogeyBlYXN5OiA2MDAsIG1lZGl1bTogOTAwLCBoYXJkOiAxMjAwLCBleHBlcnQ6IDE2NTAgfSxcbiAgfSxcbiAge1xuICAgIHNpemU6IDE2LFxuICAgIGxhYmVsOiAnMTZcdTAwRDcxNiBNYXN0ZXInLFxuICAgIGJveFJvd3M6IDQsXG4gICAgYm94Q29sczogNCxcbiAgICBzeW1ib2xzRGVzYzogJzFcdTIwMTM5LCBBXHUyMDEzRycsXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAyLjQsXG4gICAgcGFyU2Vjb25kczogeyBlYXN5OiA5NjAsIG1lZGl1bTogMTQwMCwgaGFyZDogMTgwMCwgZXhwZXJ0OiAyNDAwIH0sXG4gIH0sXG5dO1xuXG5leHBvcnQgY29uc3QgRElGRklDVUxUSUVTOiBEaWZmaWN1bHR5Q29uZmlnW10gPSBbXG4gIHtcbiAgICBpZDogJ2Vhc3knLFxuICAgIG5hbWU6ICdFYXN5JyxcbiAgICBtdWx0aXBsaWVyOiAxLFxuICAgIHRhZ2xpbmU6ICdSZWxheGVkIGxvZ2ljIFx1MDBCNyBHZW5lcm91cyBjbHVlcycsXG4gICAgY2x1ZVJhdGlvOiAwLjU2LFxuICB9LFxuICB7XG4gICAgaWQ6ICdtZWRpdW0nLFxuICAgIG5hbWU6ICdNZWRpdW0nLFxuICAgIG11bHRpcGxpZXI6IDIsXG4gICAgdGFnbGluZTogJ0JhbGFuY2VkIGNoYWxsZW5nZSBcdTAwQjcgMlx1MDBENyBTY29yZScsXG4gICAgY2x1ZVJhdGlvOiAwLjQ0LFxuICB9LFxuICB7XG4gICAgaWQ6ICdoYXJkJyxcbiAgICBuYW1lOiAnSGFyZCcsXG4gICAgbXVsdGlwbGllcjogMyxcbiAgICB0YWdsaW5lOiAnRGVlcCBkZWR1Y3Rpb24gXHUwMEI3IDNcdTAwRDcgU2NvcmUnLFxuICAgIGNsdWVSYXRpbzogMC4zNCxcbiAgfSxcbiAge1xuICAgIGlkOiAnZXhwZXJ0JyxcbiAgICBuYW1lOiAnRXhwZXJ0JyxcbiAgICBtdWx0aXBsaWVyOiA1LFxuICAgIHRhZ2xpbmU6ICdFeHRyZW1lIGRlZHVjdGlvbiBcdTAwQjcgNVx1MDBENyBTY29yZScsXG4gICAgY2x1ZVJhdGlvOiAwLjI1LFxuICB9LFxuXTtcblxuY29uc3QgU1lNQk9MUyA9ICcxMjM0NTY3ODlBQkNERUZHJztcblxuZXhwb3J0IGZ1bmN0aW9uIGRpZ2l0VG9TeW1ib2wodmFsOiBudW1iZXIpOiBzdHJpbmcge1xuICBpZiAodmFsIDwgMSB8fCB2YWwgPiBTWU1CT0xTLmxlbmd0aCkgcmV0dXJuICcnO1xuICByZXR1cm4gU1lNQk9MU1t2YWwgLSAxXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldFZhcmlhbnRDb25maWcoaWQ6IFZhcmlhbnRJZCk6IFZhcmlhbnRDb25maWcge1xuICByZXR1cm4gVkFSSUFOVFMuZmluZCgodikgPT4gdi5pZCA9PT0gaWQpID8/IFZBUklBTlRTWzBdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2V0R3JpZFNpemVDb25maWcoc2l6ZTogR3JpZFNpemUpOiBHcmlkU2l6ZUNvbmZpZyB7XG4gIHJldHVybiBHUklEX1NJWkVTLmZpbmQoKGcpID0+IGcuc2l6ZSA9PT0gc2l6ZSkgPz8gR1JJRF9TSVpFU1syXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldERpZmZpY3VsdHlDb25maWcoaWQ6IERpZmZpY3VsdHlJZCk6IERpZmZpY3VsdHlDb25maWcge1xuICByZXR1cm4gRElGRklDVUxUSUVTLmZpbmQoKGQpID0+IGQuaWQgPT09IGlkKSA/PyBESUZGSUNVTFRJRVNbMF07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBmb3JtYXRUaW1lKHRvdGFsU2Vjb25kczogbnVtYmVyKTogc3RyaW5nIHtcbiAgY29uc3QgcyA9IE1hdGgubWF4KDAsIE1hdGguZmxvb3IodG90YWxTZWNvbmRzKSk7XG4gIGNvbnN0IG1pbnMgPSBNYXRoLmZsb29yKHMgLyA2MCk7XG4gIGNvbnN0IHNlY3MgPSBzICUgNjA7XG4gIHJldHVybiBgJHtTdHJpbmcobWlucykucGFkU3RhcnQoMiwgJzAnKX06JHtTdHJpbmcoc2VjcykucGFkU3RhcnQoMiwgJzAnKX1gO1xufVxuIiwgImltcG9ydCB7IERpZmZpY3VsdHlJZCwgR3JpZFNpemUsIExhbmd1YWdlLCBWYXJpYW50SWQgfSBmcm9tICcuL3R5cGVzJztcblxuZXhwb3J0IGludGVyZmFjZSBWYXJpYW50VGV4dCB7XG4gIG5hbWU6IHN0cmluZztcbiAgc2hvcnROYW1lOiBzdHJpbmc7XG4gIHRhZ2xpbmU6IHN0cmluZztcbiAgcnVsZVN1bW1hcnk6IHN0cmluZztcbiAgbGVnZW5kSHRtbDogc3RyaW5nO1xuICBzaXplVGFnOiBzdHJpbmc7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgU2l6ZVRleHQge1xuICBsYWJlbDogc3RyaW5nO1xuICBzdWI6IHN0cmluZztcbn1cblxuZXhwb3J0IGludGVyZmFjZSBEaWZmVGV4dCB7XG4gIG5hbWU6IHN0cmluZztcbiAgdGFnbGluZTogc3RyaW5nO1xuICBwb2ludHNCYWRnZTogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFRyYW5zbGF0aW9uQnVuZGxlIHtcbiAgYXBwVGl0bGU6IHN0cmluZztcbiAgYXBwU3VidGl0bGU6IHN0cmluZztcbiAgbGVhZGVyYm9hcmQ6IHN0cmluZztcbiAgdG9nZ2xlU291bmQ6IHN0cmluZztcbiAgZmVhdHVyZWRNb2RlOiBzdHJpbmc7XG4gIGZlYXR1cmVkRGVzYzogc3RyaW5nO1xuICBzdGFydEdhbWU6IHN0cmluZztcbiAgc2VsZWN0VmFyaWFudEhlYWRpbmc6IHN0cmluZztcbiAgYmVzdFByZWZpeDogc3RyaW5nO1xuICB2YXJpYW50c0JhY2s6IHN0cmluZztcbiAgZ3JpZFNpemVCYWNrOiBzdHJpbmc7XG4gIGJhY2s6IHN0cmluZztcbiAgc3RlcDJvZjM6IHN0cmluZztcbiAgc3RlcDNvZjM6IHN0cmluZztcbiAgc3RlcDJvZjI6IHN0cmluZztcbiAgc2VsZWN0R3JpZFNpemU6IHN0cmluZztcbiAgc2VsZWN0R3JpZFNpemVEZXNjOiBzdHJpbmc7XG4gIHNlbGVjdERpZmZpY3VsdHk6IHN0cmluZztcbiAgYmVzdDogc3RyaW5nO1xuICBzY29yZTogc3RyaW5nO1xuICBtaXN0YWtlczogc3RyaW5nO1xuICB1bmRvOiBzdHJpbmc7XG4gIGVyYXNlOiBzdHJpbmc7XG4gIG5vdGVzOiBzdHJpbmc7XG4gIG5vdGVzT246IHN0cmluZztcbiAgbm90ZXNPZmY6IHN0cmluZztcbiAgaGludDogc3RyaW5nO1xuICBwYXVzZWRPdmVybGF5OiBzdHJpbmc7XG4gIGxvY2FsQXJlbmE6IHN0cmluZztcbiAgZ2xvYmFsQXJlbmE6IHN0cmluZztcbiAgbGJUYWJHbG9iYWw6IHN0cmluZztcbiAgbGJUYWJMb2NhbDogc3RyaW5nO1xuICBsYlN1YnRpdGxlOiBzdHJpbmc7XG4gIGxiR2xvYmFsU3VidGl0bGU6IHN0cmluZztcbiAgYWxsTW9kZXM6IHN0cmluZztcbiAgYWxsRGlmZmljdWx0aWVzOiBzdHJpbmc7XG4gIGxiRW1wdHk6IHN0cmluZztcbiAgbGJHbG9iYWxFbXB0eTogc3RyaW5nO1xuICBsYkxvYWRpbmc6IHN0cmluZztcbiAgbGJPZmZsaW5lVGl0bGU6IHN0cmluZztcbiAgbGJPZmZsaW5lRGVzYzogc3RyaW5nO1xuICBsYkNzcFRpdGxlOiBzdHJpbmc7XG4gIGxiQ3NwRGVzYzogc3RyaW5nO1xuICBsYlJldHJ5OiBzdHJpbmc7XG4gIGxiU3dpdGNoTG9jYWw6IHN0cmluZztcbiAgbGJZb3VCYWRnZTogc3RyaW5nO1xuICBsYkdsb2JhbFN5bmNlZFN1ZmZpeDogc3RyaW5nO1xuICBnYW1lUGF1c2VkOiBzdHJpbmc7XG4gIHJlc3VtZTogc3RyaW5nO1xuICByZXN0YXJ0UHV6emxlOiBzdHJpbmc7XG4gIGNoYW5nZU1vZGU6IHN0cmluZztcbiAgc2V0dGluZ3M6IHN0cmluZztcbiAgcGxheWVyTmFtZUxhYmVsOiBzdHJpbmc7XG4gIHBsYXllck5hbWVQbGFjZWhvbGRlcjogc3RyaW5nO1xuICBsYW5ndWFnZUxhYmVsOiBzdHJpbmc7XG4gIGJnTXVzaWM6IHN0cmluZztcbiAgc2Z4OiBzdHJpbmc7XG4gIGF1dG9DbGVhck5vdGVzOiBzdHJpbmc7XG4gIGhpZ2hsaWdodFNhbWU6IHN0cmluZztcbiAgZG9uZTogc3RyaW5nO1xuICBwdXp6bGVTb2x2ZWQ6IHN0cmluZztcbiAgbWlzdGFrZUxpbWl0OiBzdHJpbmc7XG4gIGJhc2VQbGFjZW1lbnQ6IHN0cmluZztcbiAgdGltZUJvbnVzOiBzdHJpbmc7XG4gIGFjY3VyYWN5Qm9udXM6IHN0cmluZztcbiAgZGlmZk11bHRpcGxpZXI6IHN0cmluZztcbiAgZmluYWxTY29yZTogc3RyaW5nO1xuICBwcm9ncmVzczogc3RyaW5nO1xuICBzY29yZVNvRmFyOiBzdHJpbmc7XG4gIGFyY2FkZU5pY2tuYW1lOiBzdHJpbmc7XG4gIG5pY2tuYW1lUGxhY2Vob2xkZXI6IHN0cmluZztcbiAgc2F2ZTogc3RyaW5nO1xuICBzYXZlZDogc3RyaW5nO1xuICBzYXZlZFRvTGI6IHN0cmluZztcbiAgc2Vjb25kQ2hhbmNlOiBzdHJpbmc7XG4gIG5ld1B1enpsZTogc3RyaW5nO1xuICB2aWV3TGVhZGVyYm9hcmQ6IHN0cmluZztcbiAgbWFpbk1lbnU6IHN0cmluZztcbiAgem9vbUZpdDogc3RyaW5nO1xuICBzYW11cmFpSGludDogc3RyaW5nO1xuICBjdWJlRmFjZXM6IHsgVTogc3RyaW5nOyBMOiBzdHJpbmc7IEY6IHN0cmluZzsgUjogc3RyaW5nOyBCOiBzdHJpbmc7IEQ6IHN0cmluZyB9O1xuICB2YXJpYW50czogUmVjb3JkPFZhcmlhbnRJZCwgVmFyaWFudFRleHQ+O1xuICBzaXplczogUmVjb3JkPEdyaWRTaXplLCBTaXplVGV4dD47XG4gIGRpZmZpY3VsdGllczogUmVjb3JkPERpZmZpY3VsdHlJZCwgRGlmZlRleHQ+O1xufVxuXG5leHBvcnQgY29uc3QgVFJBTlNMQVRJT05TOiBSZWNvcmQ8TGFuZ3VhZ2UsIFRyYW5zbGF0aW9uQnVuZGxlPiA9IHtcbiAgZW46IHtcbiAgICBhcHBUaXRsZTogJ1N1ZG9rdSBMb2dpYyBBcmVuYScsXG4gICAgYXBwU3VidGl0bGU6ICdDaG9vc2UgYSBwdXp6bGUgbW9kZSBvciBqdW1wIHJpZ2h0IGluJyxcbiAgICBsZWFkZXJib2FyZDogJ0xlYWRlcmJvYXJkJyxcbiAgICB0b2dnbGVTb3VuZDogJ1RvZ2dsZSBTb3VuZCcsXG4gICAgZmVhdHVyZWRNb2RlOiAnRkVBVFVSRUQgTU9ERScsXG4gICAgZmVhdHVyZWREZXNjOiAnQ2xhc3NpYyA5XHUwMEQ3OSBcdTAwQjcgRWFzeScsXG4gICAgc3RhcnRHYW1lOiAnU3RhcnQgR2FtZScsXG4gICAgc2VsZWN0VmFyaWFudEhlYWRpbmc6ICdTZWxlY3QgU3Vkb2t1IFZhcmlhbnQnLFxuICAgIGJlc3RQcmVmaXg6ICdCZXN0OicsXG4gICAgdmFyaWFudHNCYWNrOiAnVmFyaWFudHMnLFxuICAgIGdyaWRTaXplQmFjazogJ0dyaWQgU2l6ZScsXG4gICAgYmFjazogJ0JhY2snLFxuICAgIHN0ZXAyb2YzOiAnU3RlcCAyIG9mIDMnLFxuICAgIHN0ZXAzb2YzOiAnU3RlcCAzIG9mIDMnLFxuICAgIHN0ZXAyb2YyOiAnU3RlcCAyIG9mIDInLFxuICAgIHNlbGVjdEdyaWRTaXplOiAnU2VsZWN0IEdyaWQgU2l6ZScsXG4gICAgc2VsZWN0R3JpZFNpemVEZXNjOiAnQ2xhc3NpYyBTdWRva3UgXHUwMEI3IExhcmdlciBncmlkcyBhd2FyZCBoaWdoZXIgc2NvcmUgbXVsdGlwbGllcnMnLFxuICAgIHNlbGVjdERpZmZpY3VsdHk6ICdTZWxlY3QgRGlmZmljdWx0eScsXG4gICAgYmVzdDogJ0Jlc3QnLFxuICAgIHNjb3JlOiAnU2NvcmUnLFxuICAgIG1pc3Rha2VzOiAnTWlzdGFrZXMnLFxuICAgIHVuZG86ICdVbmRvJyxcbiAgICBlcmFzZTogJ0VyYXNlJyxcbiAgICBub3RlczogJ05vdGVzJyxcbiAgICBub3Rlc09uOiAnT04nLFxuICAgIG5vdGVzT2ZmOiAnT0ZGJyxcbiAgICBoaW50OiAnSGludCcsXG4gICAgcGF1c2VkT3ZlcmxheTogJ1BBVVNFRCcsXG4gICAgbG9jYWxBcmVuYTogJ0xvY2FsIEFyZW5hJyxcbiAgICBnbG9iYWxBcmVuYTogJ0dsb2JhbCBBcmVuYScsXG4gICAgbGJUYWJHbG9iYWw6ICdHbG9iYWwnLFxuICAgIGxiVGFiTG9jYWw6ICdMb2NhbCcsXG4gICAgbGJTdWJ0aXRsZTogJ0FjY3VtdWxhdGVkIHNjb3JlcyBwZXIgdmFyaWFudCBcdTAwQjcgQWxsIGRpZmZpY3VsdGllcyBjb21iaW5lZCcsXG4gICAgbGJHbG9iYWxTdWJ0aXRsZTogJ1RvcCA1MCBnbG9iYWwgcGxheWVycyBwZXIgdmFyaWFudCBcdTAwQjcgQ3VtdWxhdGl2ZSBzY29yZScsXG4gICAgYWxsTW9kZXM6ICdBbGwgTW9kZXMnLFxuICAgIGFsbERpZmZpY3VsdGllczogJ0FsbCBEaWZmaWN1bHRpZXMnLFxuICAgIGxiRW1wdHk6ICdObyBzY29yZXMgcmVjb3JkZWQgZm9yIHRoaXMgdmFyaWFudCB5ZXQuIFNvbHZlIGEgcHV6emxlIHRvIGNsYWltICMxIScsXG4gICAgbGJHbG9iYWxFbXB0eTogJ05vIGdsb2JhbCBzY29yZXMgZm9yIHRoaXMgdmFyaWFudCB5ZXQuIFNvbHZlIGEgcHV6emxlIHRvIGNsYWltICMxIScsXG4gICAgbGJMb2FkaW5nOiAnTG9hZGluZyBnbG9iYWwgcmFua2luZ3MuLi4nLFxuICAgIGxiT2ZmbGluZVRpdGxlOiAnR2xvYmFsIGxlYWRlcmJvYXJkIHVuYXZhaWxhYmxlJyxcbiAgICBsYk9mZmxpbmVEZXNjOiAnVW5hYmxlIHRvIHJlYWNoIHRoZSBzZXJ2ZXIgcmlnaHQgbm93LiBDaGVjayB5b3VyIGNvbm5lY3Rpb24gb3IgdmlldyBsb2NhbCByYW5raW5ncy4nLFxuICAgIGxiQ3NwVGl0bGU6ICdCbG9ja2VkIGJ5IHByZXZpZXcgc2VjdXJpdHkgcG9saWN5IChDU1ApJyxcbiAgICBsYkNzcERlc2M6ICdUaGlzIHNhbmRib3hlZCBwcmV2aWV3IGJsb2NrcyBvdXRib3VuZCByZXF1ZXN0cyB0byBleHRlcm5hbCBzZXJ2ZXJzLiBHbG9iYWwgcmFua2luZ3Mgd2lsbCBjb25uZWN0IGF1dG9tYXRpY2FsbHkgd2hlbiBob3N0ZWQgc3RhbmRhbG9uZTsgdmlldyBsb2NhbCByYW5raW5ncyBoZXJlLicsXG4gICAgbGJSZXRyeTogJ1JldHJ5JyxcbiAgICBsYlN3aXRjaExvY2FsOiAnVmlldyBMb2NhbCBSYW5raW5ncycsXG4gICAgbGJZb3VCYWRnZTogJ1lPVScsXG4gICAgbGJHbG9iYWxTeW5jZWRTdWZmaXg6ICdcdTAwQjcgU3luY2VkIGdsb2JhbGx5JyxcbiAgICBnYW1lUGF1c2VkOiAnR2FtZSBQYXVzZWQnLFxuICAgIHJlc3VtZTogJ1Jlc3VtZScsXG4gICAgcmVzdGFydFB1enpsZTogJ1Jlc3RhcnQgUHV6emxlJyxcbiAgICBjaGFuZ2VNb2RlOiAnQ2hhbmdlIE1vZGUnLFxuICAgIHNldHRpbmdzOiAnU2V0dGluZ3MnLFxuICAgIHBsYXllck5hbWVMYWJlbDogJ1BsYXllciBOYW1lJyxcbiAgICBwbGF5ZXJOYW1lUGxhY2Vob2xkZXI6ICdQbGF5ZXItWFhYWCcsXG4gICAgbGFuZ3VhZ2VMYWJlbDogJ0xhbmd1YWdlJyxcbiAgICBiZ011c2ljOiAnQmFja2dyb3VuZCBNdXNpYycsXG4gICAgc2Z4OiAnU291bmQgRWZmZWN0cycsXG4gICAgYXV0b0NsZWFyTm90ZXM6ICdBdXRvLUNsZWFyIE5vdGVzJyxcbiAgICBoaWdobGlnaHRTYW1lOiAnSGlnaGxpZ2h0IE1hdGNoaW5nIERpZ2l0cycsXG4gICAgZG9uZTogJ0RvbmUnLFxuICAgIHB1enpsZVNvbHZlZDogJ1B1enpsZSBTb2x2ZWQhJyxcbiAgICBtaXN0YWtlTGltaXQ6ICdNaXN0YWtlIExpbWl0IFJlYWNoZWQnLFxuICAgIGJhc2VQbGFjZW1lbnQ6ICdCYXNlIFNjb3JlJyxcbiAgICB0aW1lQm9udXM6ICdUaW1lIEJvbnVzJyxcbiAgICBhY2N1cmFjeUJvbnVzOiAnQWNjdXJhY3kgQm9udXMnLFxuICAgIGRpZmZNdWx0aXBsaWVyOiAnRGlmZmljdWx0eSBNdWx0aXBsaWVyJyxcbiAgICBmaW5hbFNjb3JlOiAnRmluYWwgU2NvcmUnLFxuICAgIHByb2dyZXNzOiAnUHJvZ3Jlc3MnLFxuICAgIHNjb3JlU29GYXI6ICdTY29yZSBTbyBGYXInLFxuICAgIGFyY2FkZU5pY2tuYW1lOiAnQXJjYWRlIE5pY2tuYW1lJyxcbiAgICBuaWNrbmFtZVBsYWNlaG9sZGVyOiAnUGxheWVyLVhYWFgnLFxuICAgIHNhdmU6ICdTYXZlJyxcbiAgICBzYXZlZDogJ1NhdmVkJyxcbiAgICBzYXZlZFRvTGI6ICdTYXZlZCB0byBMZWFkZXJib2FyZCEnLFxuICAgIHNlY29uZENoYW5jZTogJ1NlY29uZCBDaGFuY2UgKCsxIExpZmUpJyxcbiAgICBuZXdQdXp6bGU6ICdOZXcgUHV6emxlJyxcbiAgICB2aWV3TGVhZGVyYm9hcmQ6ICdWaWV3IExlYWRlcmJvYXJkJyxcbiAgICBtYWluTWVudTogJ01haW4gTWVudScsXG4gICAgem9vbUZpdDogJ0ZpdCcsXG4gICAgc2FtdXJhaUhpbnQ6ICdEcmFnIHRvIHBhbiBcdTAwQjcgVXNlICsvLSB0byB6b29tJyxcbiAgICBjdWJlRmFjZXM6IHsgVTogJ1RPUCcsIEw6ICdMRUZUJywgRjogJ0ZST05UJywgUjogJ1JJR0hUJywgQjogJ0JBQ0snLCBEOiAnQk9UJyB9LFxuICAgIHZhcmlhbnRzOiB7XG4gICAgICBjbGFzc2ljOiB7XG4gICAgICAgIG5hbWU6ICdDbGFzc2ljIFN1ZG9rdScsXG4gICAgICAgIHNob3J0TmFtZTogJ0NsYXNzaWMnLFxuICAgICAgICB0YWdsaW5lOiAnNFx1MDBENzQgdG8gMTZcdTAwRDcxNiBncmlkcycsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnRXZlcnkgcm93LCBjb2x1bW4sIGFuZCBib3ggY29udGFpbnMgZWFjaCBzeW1ib2wgb25jZS4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnJyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBraWxsZXI6IHtcbiAgICAgICAgbmFtZTogJ0tpbGxlciBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdLaWxsZXInLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgU3VtIENhZ2VzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdEaWdpdHMgaW5zaWRlIGVhY2ggZGFzaGVkIGNhZ2UgY2Fubm90IHJlcGVhdCBhbmQgbXVzdCBzdW0gdG8gdGhlIGNvcm5lciBjbHVlLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPktpbGxlcjo8L3N0cm9uZz4gRGFzaGVkIGNhZ2VzIG11c3Qgc3VtIHRvIGNvcm5lciB0b3RhbHMgd2l0aCBubyByZXBlYXRzPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgamlnc2F3OiB7XG4gICAgICAgIG5hbWU6ICdKaWdzYXcgU3Vkb2t1JyxcbiAgICAgICAgc2hvcnROYW1lOiAnSmlnc2F3JyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IElycmVndWxhciBSZWdpb25zJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdTdGFuZGFyZCAzXHUwMEQ3MyBib3hlcyBhcmUgcmVwbGFjZWQgYnkgOSBpcnJlZ3VsYXIgY29ubmVjdGVkIDktY2VsbCByZWdpb25zLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPkppZ3Nhdzo8L3N0cm9uZz4gRWFjaCBib2xkIGNvbG9yZWQgcmVnaW9uIG11c3QgY29udGFpbiBkaWdpdHMgMVx1MjAxMzk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBjb25zZWN1dGl2ZToge1xuICAgICAgICBuYW1lOiAnQ29uc2VjdXRpdmUgU3Vkb2t1JyxcbiAgICAgICAgc2hvcnROYW1lOiAnQ29uc2VjdXRpdmUnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgQWRqYWNlbnQgXHUwMEIxMSBCYXJzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdXaGl0ZSBiYXJzIG1hcmsgYWxsIGFkamFjZW50IHBhaXJzIHRoYXQgZGlmZmVyIGJ5IDE7IHVubWFya2VkIHBhaXJzIGNhbm5vdC4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC1iYXJcIj48L3NwYW4+QmFyID0gYWRqYWNlbnQgZGlnaXRzIGRpZmZlciBieSAxPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgbm9uY29uc2VjdXRpdmU6IHtcbiAgICAgICAgbmFtZTogJ05vbi1Db25zZWN1dGl2ZScsXG4gICAgICAgIHNob3J0TmFtZTogJ05vbi1Db25zZWMnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgTm8gQWRqYWNlbnQgXHUwMEIxMScsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnTm8gdHdvIG9ydGhvZ29uYWxseSBhZGphY2VudCBjZWxscyBtYXkgY29udGFpbiBjb25zZWN1dGl2ZSBkaWdpdHMgKGRpZmZlcmVuY2UgXHUyMjYwIDEpLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPk5vbi1Db25zZWN1dGl2ZTo8L3N0cm9uZz4gT3J0aG9nb25hbGx5IGFkamFjZW50IGNlbGxzIGNhbiBuZXZlciBkaWZmZXIgYnkgMTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIHdpbmRvdzoge1xuICAgICAgICBuYW1lOiAnV2luZG93IChIeXBlciknLFxuICAgICAgICBzaG9ydE5hbWU6ICdXaW5kb3cnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgKyA0IElubmVyIFdpbmRvd3MnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1RoZSA0IHNoYWRlZCBvdmVybGFwcGluZyAzXHUwMEQ3MyBpbm5lciB3aW5kb3dzIG11c3QgYWxzbyBjb250YWluIGRpZ2l0cyAxXHUyMDEzOS4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC13aW5kb3dcIj48L3NwYW4+RWFjaCBzaGFkZWQgM1x1MDBENzMgd2luZG93IGFsc28gdXNlcyAxXHUyMDEzOTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIHNreXNjcmFwZXI6IHtcbiAgICAgICAgbmFtZTogJ1NreXNjcmFwZXIgU3Vkb2t1JyxcbiAgICAgICAgc2hvcnROYW1lOiAnU2t5c2NyYXBlcicsXG4gICAgICAgIHRhZ2xpbmU6ICc2XHUwMEQ3NiBWaXNpYmlsaXR5IENsdWVzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdPdXRlciBjbHVlcyBjb3VudCBob3cgbWFueSB0YWxsZXIgXCJza3lzY3JhcGVyc1wiIGFyZSB2aXNpYmxlIGZyb20gdGhhdCBzaWRlLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlNreXNjcmFwZXI6PC9zdHJvbmc+IE91dGVyIG51bWJlcnMgY291bnQgdmlzaWJsZSB0YWxsZXIgZGlnaXRzIGFsb25nIGVhY2ggbGluZTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnNlx1MDBENzYnLFxuICAgICAgfSxcbiAgICAgIGFycm93OiB7XG4gICAgICAgIG5hbWU6ICdBcnJvdyBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdBcnJvdycsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBTdW0gQXJyb3dzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdEaWdpdHMgYWxvbmcgZWFjaCBhcnJvdyBzaGFmdCBtdXN0IHN1bSB0byB0aGUgZGlnaXQgaW4gaXRzIGNvbm5lY3RlZCBjaXJjbGUuJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+QXJyb3c6PC9zdHJvbmc+IERpZ2l0cyBhbG9uZyBlYWNoIGFycm93IHNoYWZ0IHN1bSB0byBpdHMgY2lyY2xlPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgZGlhZ29uYWw6IHtcbiAgICAgICAgbmFtZTogJ0RpYWdvbmFsIChYLVN1ZG9rdSknLFxuICAgICAgICBzaG9ydE5hbWU6ICdEaWFnb25hbCcsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSArIEJvdGggRGlhZ29uYWxzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdCb3RoIG1haW4gWC1kaWFnb25hbHMgbXVzdCBhbHNvIGNvbnRhaW4gZGlnaXRzIDFcdTIwMTM5LicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlgtU3Vkb2t1Ojwvc3Ryb25nPiBCb3RoIHNoYWRlZCBkaWFnb25hbHMgYWxzbyB1c2UgMVx1MjAxMzk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBvZGRldmVuOiB7XG4gICAgICAgIG5hbWU6ICdPZGQtRXZlbiBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdPZGQtRXZlbicsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBQYXJpdHkgTWFya2VycycsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnQ2lyY2xlcyBob2xkIG9kZCBkaWdpdHMgKDEsMyw1LDcsOSk7IHNxdWFyZXMgaG9sZCBldmVuICgyLDQsNiw4KS4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC1jaXJjbGVcIj48L3NwYW4+T2RkICgxLDMsNSw3LDkpPC9zcGFuPjxzcGFuPjxzcGFuIGNsYXNzPVwibGVnZW5kLXN3YXRjaCBsZWdlbmQtc3F1YXJlXCI+PC9zcGFuPkV2ZW4gKDIsNCw2LDgpPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgc2FtdXJhaToge1xuICAgICAgICBuYW1lOiAnU2FtdXJhaSBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdTYW11cmFpJyxcbiAgICAgICAgdGFnbGluZTogJzUgT3ZlcmxhcHBpbmcgOVx1MDBENzkgR3JpZHMnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ0ZpdmUgOVx1MDBENzkgZ3JpZHMgc2hhcmUgZm91ciAzXHUwMEQ3MyBjb3JuZXIgYm94ZXMuIE92ZXJsYXAgYm94ZXMgb2JleSBib3RoIGdyaWRzLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlNhbXVyYWk6PC9zdHJvbmc+IDUgbGlua2VkIDlcdTAwRDc5IGdyaWRzIFx1MDBCNyBEcmFnIHRvIHBhbiwgKy8tIHRvIHpvb208L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzVcdTAwRDc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgY3ViZW5ldDoge1xuICAgICAgICBuYW1lOiAnQ3ViZSBOZXQgM0QgU3Vkb2t1JyxcbiAgICAgICAgc2hvcnROYW1lOiAnQ3ViZSBOZXQnLFxuICAgICAgICB0YWdsaW5lOiAnNi1GYWNlIFVuZm9sZGVkIEN1YmUnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ0VhY2ggM1x1MDBENzMgZmFjZSBob2xkcyAxXHUyMDEzOTsgcm93cyAmIGNvbHVtbnMgd3JhcCBvbnRvIGFkamFjZW50IGZhY2VzIHdpdGggbm8gcmVwZWF0cy4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5DdWJlIE5ldDo8L3N0cm9uZz4gRWFjaCAzXHUwMEQ3MyBmYWNlIGhhcyAxXHUyMDEzOSBcdTAwQjcgQ29sb3JlZCBlZGdlcyBmb2xkIHRvZ2V0aGVyIGluIDNEPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc2XHUwMEQ3M1x1MDBENzMnLFxuICAgICAgfSxcbiAgICB9LFxuICAgIHNpemVzOiB7XG4gICAgICA0OiB7IGxhYmVsOiAnNFx1MDBENzQgTWluaScsIHN1YjogJzJcdTAwRDcyIGJveGVzIFx1MDBCNyAxIFx1MjAxMyA0JyB9LFxuICAgICAgNjogeyBsYWJlbDogJzZcdTAwRDc2IFN3aWZ0Jywgc3ViOiAnMlx1MDBENzMgYm94ZXMgXHUwMEI3IDEgXHUyMDEzIDYnIH0sXG4gICAgICA5OiB7IGxhYmVsOiAnOVx1MDBENzkgU3RhbmRhcmQnLCBzdWI6ICczXHUwMEQ3MyBib3hlcyBcdTAwQjcgMSBcdTIwMTMgOScgfSxcbiAgICAgIDEyOiB7IGxhYmVsOiAnMTJcdTAwRDcxMiBHcmFuZCcsIHN1YjogJzNcdTAwRDc0IGJveGVzIFx1MDBCNyAxXHUyMDEzOSwgQVx1MjAxM0MnIH0sXG4gICAgICAxNjogeyBsYWJlbDogJzE2XHUwMEQ3MTYgTWFzdGVyJywgc3ViOiAnNFx1MDBENzQgYm94ZXMgXHUwMEI3IDFcdTIwMTM5LCBBXHUyMDEzRycgfSxcbiAgICB9LFxuICAgIGRpZmZpY3VsdGllczoge1xuICAgICAgZWFzeTogeyBuYW1lOiAnRWFzeScsIHRhZ2xpbmU6ICdSZWxheGVkIGxvZ2ljIFx1MDBCNyBHZW5lcm91cyBjbHVlcycsIHBvaW50c0JhZGdlOiAnMVx1MDBENyBQb2ludHMnIH0sXG4gICAgICBtZWRpdW06IHsgbmFtZTogJ01lZGl1bScsIHRhZ2xpbmU6ICdCYWxhbmNlZCBjaGFsbGVuZ2UgXHUwMEI3IDJcdTAwRDcgU2NvcmUnLCBwb2ludHNCYWRnZTogJzJcdTAwRDcgUG9pbnRzJyB9LFxuICAgICAgaGFyZDogeyBuYW1lOiAnSGFyZCcsIHRhZ2xpbmU6ICdEZWVwIGRlZHVjdGlvbiBcdTAwQjcgM1x1MDBENyBTY29yZScsIHBvaW50c0JhZGdlOiAnM1x1MDBENyBQb2ludHMnIH0sXG4gICAgICBleHBlcnQ6IHsgbmFtZTogJ0V4cGVydCcsIHRhZ2xpbmU6ICdFeHRyZW1lIGRlZHVjdGlvbiBcdTAwQjcgNVx1MDBENyBTY29yZScsIHBvaW50c0JhZGdlOiAnNVx1MDBENyBQb2ludHMnIH0sXG4gICAgfSxcbiAgfSxcbiAgemg6IHtcbiAgICBhcHBUaXRsZTogJ1x1NjU3MFx1NzJFQ1x1OTAzQlx1OEY5MVx1N0FERVx1NjI4MFx1NTczQScsXG4gICAgYXBwU3VidGl0bGU6ICdcdTkwMDlcdTYyRTlcdTRFMDBcdTc5Q0RcdTY1NzBcdTcyRUNcdTczQTlcdTZDRDVcdUZGMENcdTYyMTZcdTdBQ0JcdTUzNzNcdTVGMDBcdTU5Q0JcdTYzMTFcdTYyMTgnLFxuICAgIGxlYWRlcmJvYXJkOiAnXHU2MzkyXHU4ODRDXHU2OTlDJyxcbiAgICB0b2dnbGVTb3VuZDogJ1x1NTIwN1x1NjM2Mlx1OTdGM1x1NjU0OCcsXG4gICAgZmVhdHVyZWRNb2RlOiAnXHU3Q0JFXHU5MDA5XHU2QTIxXHU1RjBGJyxcbiAgICBmZWF0dXJlZERlc2M6ICdcdTdFQ0ZcdTUxNzggOVx1MDBENzkgXHUwMEI3IFx1N0I4MFx1NTM1NScsXG4gICAgc3RhcnRHYW1lOiAnXHU1RjAwXHU1OUNCXHU2RTM4XHU2MjBGJyxcbiAgICBzZWxlY3RWYXJpYW50SGVhZGluZzogJ1x1OTAwOVx1NjJFOVx1NjU3MFx1NzJFQ1x1NzNBOVx1NkNENScsXG4gICAgYmVzdFByZWZpeDogJ1x1NjcwMFx1OUFEOFx1NTIwNlx1RkYxQScsXG4gICAgdmFyaWFudHNCYWNrOiAnXHU3M0E5XHU2Q0Q1XHU1MjE3XHU4ODY4JyxcbiAgICBncmlkU2l6ZUJhY2s6ICdcdTc2RDhcdTk3NjJcdTVDM0FcdTVCRjgnLFxuICAgIGJhY2s6ICdcdThGRDRcdTU2REUnLFxuICAgIHN0ZXAyb2YzOiAnXHU3QjJDIDIgLyAzIFx1NkI2NScsXG4gICAgc3RlcDNvZjM6ICdcdTdCMkMgMyAvIDMgXHU2QjY1JyxcbiAgICBzdGVwMm9mMjogJ1x1N0IyQyAyIC8gMiBcdTZCNjUnLFxuICAgIHNlbGVjdEdyaWRTaXplOiAnXHU5MDA5XHU2MkU5XHU3NkQ4XHU5NzYyXHU1QzNBXHU1QkY4JyxcbiAgICBzZWxlY3RHcmlkU2l6ZURlc2M6ICdcdTdFQ0ZcdTUxNzhcdTY1NzBcdTcyRUMgXHUwMEI3IFx1NjZGNFx1NTkyN1x1NzY4NFx1NzZEOFx1OTc2Mlx1NUMwNlx1ODNCN1x1NUY5N1x1NjZGNFx1OUFEOFx1NzY4NFx1NzlFRlx1NTIwNlx1NTAwRFx1NzM4NycsXG4gICAgc2VsZWN0RGlmZmljdWx0eTogJ1x1OTAwOVx1NjJFOVx1OTZCRVx1NUVBNicsXG4gICAgYmVzdDogJ1x1NjcwMFx1OUFEOFx1NTIwNicsXG4gICAgc2NvcmU6ICdcdTVGOTdcdTUyMDYnLFxuICAgIG1pc3Rha2VzOiAnXHU1OTMxXHU4QkVGJyxcbiAgICB1bmRvOiAnXHU2NEE0XHU5NTAwJyxcbiAgICBlcmFzZTogJ1x1NjRFNlx1OTY2NCcsXG4gICAgbm90ZXM6ICdcdTdCMTRcdThCQjAnLFxuICAgIG5vdGVzT246ICdcdTVGMDAnLFxuICAgIG5vdGVzT2ZmOiAnXHU1MTczJyxcbiAgICBoaW50OiAnXHU2M0QwXHU3OTNBJyxcbiAgICBwYXVzZWRPdmVybGF5OiAnXHU1REYyXHU2NjgyXHU1MDVDJyxcbiAgICBsb2NhbEFyZW5hOiAnXHU2NzJDXHU1NzMwXHU2MzkyXHU4ODRDJyxcbiAgICBnbG9iYWxBcmVuYTogJ1x1NTE2OFx1NzQwM1x1N0FERVx1NjI4MFx1NTczQScsXG4gICAgbGJUYWJHbG9iYWw6ICdcdTUxNjhcdTc0MDNcdTY5OUMnLFxuICAgIGxiVGFiTG9jYWw6ICdcdTY3MkNcdTU3MzBcdTY5OUMnLFxuICAgIGxiU3VidGl0bGU6ICdcdTYzMDlcdTczQTlcdTZDRDVcdTdEMkZcdThCQTFcdTYwM0JcdTUyMDYgXHUwMEI3IFx1NTQwQ1x1NzNBOVx1NkNENVx1NTQwNFx1OTZCRVx1NUVBNlx1NTIwNlx1NjU3MFx1ODFFQVx1NTJBOFx1N0QyRlx1NTJBMCcsXG4gICAgbGJHbG9iYWxTdWJ0aXRsZTogJ1x1NTQwNFx1NzNBOVx1NkNENVx1NTE2OFx1NzQwM1x1NTI0RCA1MCBcdTU0MEQgXHUwMEI3IFx1N0QyRlx1OEJBMVx1NjAzQlx1NTIwNlx1NjM5Mlx1ODg0QycsXG4gICAgYWxsTW9kZXM6ICdcdTUxNjhcdTkwRThcdTczQTlcdTZDRDUnLFxuICAgIGFsbERpZmZpY3VsdGllczogJ1x1NTE2OFx1OTBFOFx1OTZCRVx1NUVBNicsXG4gICAgbGJFbXB0eTogJ1x1OEJFNVx1NzNBOVx1NkNENVx1NjY4Mlx1NjVFMFx1OEJCMFx1NUY1NVx1RkYwQ1x1NUI4Q1x1NjIxMFx1NEUwMFx1NUM0MFx1NTM3M1x1NTNFRlx1NzY3Qlx1NEUwQVx1Njk5Q1x1OTk5Nlx1RkYwMScsXG4gICAgbGJHbG9iYWxFbXB0eTogJ1x1OEJFNVx1NzNBOVx1NkNENVx1NjY4Mlx1NjVFMFx1NTE2OFx1NzQwM1x1OEJCMFx1NUY1NVx1RkYwQ1x1NUI4Q1x1NjIxMFx1NEUwMFx1NUM0MFx1NTM3M1x1NTNFRlx1NzY3Qlx1NEUwQVx1Njk5Q1x1OTk5Nlx1RkYwMScsXG4gICAgbGJMb2FkaW5nOiAnXHU2QjYzXHU1NzI4XHU1MkEwXHU4RjdEXHU1MTY4XHU3NDAzXHU2MzkyXHU4ODRDXHU2OTlDLi4uJyxcbiAgICBsYk9mZmxpbmVUaXRsZTogJ1x1NjY4Mlx1NjVGNlx1NjVFMFx1NkNENVx1OEZERVx1NjNBNVx1NTE2OFx1NzQwM1x1NjM5Mlx1ODg0Q1x1Njk5QycsXG4gICAgbGJPZmZsaW5lRGVzYzogJ1x1NUY1M1x1NTI0RFx1NTkwNFx1NEU4RVx1NzlCQlx1N0VCRlx1NzJCNlx1NjAwMVx1NjIxNlx1NjcwRFx1NTJBMVx1NTY2OFx1NjY4Mlx1NjVGNlx1NjVFMFx1NkNENVx1OEJCRlx1OTVFRVx1RkYwQ1x1NjBBOFx1NTNFRlx1NEVFNVx1OTFDRFx1OEJENVx1NjIxNlx1NjdFNVx1NzcwQlx1NjcyQ1x1NTczMFx1NjM5Mlx1ODg0Q1x1Njk5Q1x1MzAwMicsXG4gICAgbGJDc3BUaXRsZTogJ1x1NUY1M1x1NTI0RFx1OTg4NFx1ODlDOFx1NzNBRlx1NTg4M1x1OTY1MFx1NTIzNlx1OEJCRlx1OTVFRVx1NTkxNlx1OTBFOFx1NjcwRFx1NTJBMVx1NTY2OCcsXG4gICAgbGJDc3BEZXNjOiAnXHU1RTczXHU1M0YwXHU1Qjg5XHU1MTY4XHU3QjU2XHU3NTY1XHVGRjA4Q1NQXHVGRjA5XHU2MkU2XHU2MjJBXHU0RTg2XHU1NDExXHU1OTE2XHU5MEU4XHU2MzkyXHU4ODRDXHU2OTlDXHU2NzBEXHU1MkExXHU1NjY4XHU1M0QxXHU4RDc3XHU3Njg0XHU3RjUxXHU3RURDXHU4QkY3XHU2QzQyXHUzMDAyXHU3MkVDXHU3QUNCXHU5MEU4XHU3RjcyXHU1NDBFXHU1MzczXHU1M0VGXHU4MUVBXHU1MkE4XHU4RkRFXHU2M0E1XHU1MTY4XHU3NDAzXHU2OTlDXHVGRjBDXHU1RjUzXHU1MjREXHU1M0VGXHU1MTQ4XHU2N0U1XHU3NzBCXHU2NzJDXHU1NzMwXHU2OTlDXHUzMDAyJyxcbiAgICBsYlJldHJ5OiAnXHU5MUNEXHU4QkQ1JyxcbiAgICBsYlN3aXRjaExvY2FsOiAnXHU2N0U1XHU3NzBCXHU2NzJDXHU1NzMwXHU2OTlDJyxcbiAgICBsYllvdUJhZGdlOiAnXHU2MjExJyxcbiAgICBsYkdsb2JhbFN5bmNlZFN1ZmZpeDogJ1x1MDBCNyBcdTVERjJcdTU0MENcdTZCNjVcdTUxNjhcdTc0MDNcdTY5OUMnLFxuICAgIGdhbWVQYXVzZWQ6ICdcdTZFMzhcdTYyMEZcdTY2ODJcdTUwNUMnLFxuICAgIHJlc3VtZTogJ1x1N0VFN1x1N0VFRFx1NkUzOFx1NjIwRicsXG4gICAgcmVzdGFydFB1enpsZTogJ1x1OTFDRFx1NjVCMFx1NUYwMFx1NTlDQicsXG4gICAgY2hhbmdlTW9kZTogJ1x1NTIwN1x1NjM2Mlx1NzNBOVx1NkNENScsXG4gICAgc2V0dGluZ3M6ICdcdThCQkVcdTdGNkUnLFxuICAgIHBsYXllck5hbWVMYWJlbDogJ1x1NzNBOVx1NUJCNlx1NTQwRFx1NzlGMCcsXG4gICAgcGxheWVyTmFtZVBsYWNlaG9sZGVyOiAnUGxheWVyLVhYWFgnLFxuICAgIGxhbmd1YWdlTGFiZWw6ICdcdTc1NENcdTk3NjJcdThCRURcdThBMDAnLFxuICAgIGJnTXVzaWM6ICdcdTgwQ0NcdTY2NkZcdTk3RjNcdTRFNTAnLFxuICAgIHNmeDogJ1x1OTdGM1x1NjU0OFx1NTNDRFx1OTk4OCcsXG4gICAgYXV0b0NsZWFyTm90ZXM6ICdcdTgxRUFcdTUyQThcdTZFMDVcdTk2NjRcdTdCMTRcdThCQjAnLFxuICAgIGhpZ2hsaWdodFNhbWU6ICdcdTlBRDhcdTRFQUVcdTc2RjhcdTU0MENcdTY1NzBcdTVCNTcnLFxuICAgIGRvbmU6ICdcdTVCOENcdTYyMTAnLFxuICAgIHB1enpsZVNvbHZlZDogJ1x1ODlFM1x1OEMxQ1x1NjIxMFx1NTI5Rlx1RkYwMScsXG4gICAgbWlzdGFrZUxpbWl0OiAnXHU1OTMxXHU4QkVGXHU2QjIxXHU2NTcwXHU1REYyXHU4RkJFXHU0RTBBXHU5NjUwJyxcbiAgICBiYXNlUGxhY2VtZW50OiAnXHU1N0ZBXHU3ODQwXHU1Rjk3XHU1MjA2JyxcbiAgICB0aW1lQm9udXM6ICdcdTkwMUZcdTVFQTZcdTU5NTZcdTUyQjEnLFxuICAgIGFjY3VyYWN5Qm9udXM6ICdcdTdDQkVcdTUxQzZcdTU5NTZcdTUyQjEnLFxuICAgIGRpZmZNdWx0aXBsaWVyOiAnXHU5NkJFXHU1RUE2XHU1MDBEXHU3Mzg3JyxcbiAgICBmaW5hbFNjb3JlOiAnXHU2NzAwXHU3RUM4XHU1Rjk3XHU1MjA2JyxcbiAgICBwcm9ncmVzczogJ1x1NUI4Q1x1NjIxMFx1OEZEQlx1NUVBNicsXG4gICAgc2NvcmVTb0ZhcjogJ1x1NUY1M1x1NTI0RFx1NUY5N1x1NTIwNicsXG4gICAgYXJjYWRlTmlja25hbWU6ICdcdTczQTlcdTVCQjZcdTY2MzVcdTc5RjAnLFxuICAgIG5pY2tuYW1lUGxhY2Vob2xkZXI6ICdQbGF5ZXItWFhYWCcsXG4gICAgc2F2ZTogJ1x1NEZERFx1NUI1OCcsXG4gICAgc2F2ZWQ6ICdcdTVERjJcdTRGRERcdTVCNTgnLFxuICAgIHNhdmVkVG9MYjogJ1x1NURGMlx1NEZERFx1NUI1OFx1ODFGM1x1NjcyQ1x1NTczMFx1NjM5Mlx1ODg0Q1x1Njk5Q1x1RkYwMScsXG4gICAgc2Vjb25kQ2hhbmNlOiAnXHU1MThEXHU2NzY1XHU0RTAwXHU2QjIxXHVGRjA4KzEgXHU1QkI5XHU5NTE5XHVGRjA5JyxcbiAgICBuZXdQdXp6bGU6ICdcdTY1QjBcdTc2ODRcdTRFMDBcdTVDNDAnLFxuICAgIHZpZXdMZWFkZXJib2FyZDogJ1x1NjdFNVx1NzcwQlx1NjM5Mlx1ODg0Q1x1Njk5QycsXG4gICAgbWFpbk1lbnU6ICdcdThGRDRcdTU2REVcdTRFM0JcdTgzRENcdTUzNTUnLFxuICAgIHpvb21GaXQ6ICdcdTkwMDJcdTVFOTQnLFxuICAgIHNhbXVyYWlIaW50OiAnXHU2MkQ2XHU1MkE4XHU1RTczXHU3OUZCIFx1MDBCNyBcdTcwQjlcdTUxRkIgKy8tIFx1N0YyOVx1NjUzRScsXG4gICAgY3ViZUZhY2VzOiB7IFU6ICdcdTk4NzZcdTk3NjInLCBMOiAnXHU1REU2XHU5NzYyJywgRjogJ1x1NkI2M1x1OTc2MicsIFI6ICdcdTUzRjNcdTk3NjInLCBCOiAnXHU4MENDXHU5NzYyJywgRDogJ1x1NUU5NVx1OTc2MicgfSxcbiAgICB2YXJpYW50czoge1xuICAgICAgY2xhc3NpYzoge1xuICAgICAgICBuYW1lOiAnXHU3RUNGXHU1MTc4XHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU3RUNGXHU1MTc4JyxcbiAgICAgICAgdGFnbGluZTogJzRcdTAwRDc0IFx1ODFGMyAxNlx1MDBENzE2IFx1NzZEOFx1OTc2MicsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU2QkNGXHU4ODRDXHUzMDAxXHU2QkNGXHU1MjE3XHUzMDAxXHU2QkNGXHU1QkFCXHU1MTg1XHU1NzQ3XHU1MzA1XHU1NDJCXHU2MjQwXHU2NzA5XHU2NTcwXHU1QjU3XHU0RTE0XHU0RTBEXHU5MUNEXHU1OTBEXHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJycsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAga2lsbGVyOiB7XG4gICAgICAgIG5hbWU6ICdcdTY3NDBcdTYyNEJcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTY3NDBcdTYyNEInLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgXHU4NjVBXHU3RUJGXHU3QjNDXHU1QjUwXHU2QzQyXHU1NDhDJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTg2NUFcdTdFQkZcdTdCM0NcdTVCNTBcdTUxODVcdTY1NzBcdTVCNTdcdTRFMERcdTgwRkRcdTkxQ0RcdTU5MERcdUZGMENcdTRFMTRcdTRFNEJcdTU0OENcdTdCNDlcdTRFOEVcdTVERTZcdTRFMEFcdTg5RDJcdTYzRDBcdTc5M0FcdTY1NzBcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5cdTY3NDBcdTYyNEJcdTY1NzBcdTcyRUNcdUZGMUE8L3N0cm9uZz5cdTg2NUFcdTdFQkZcdTdCM0NcdTUxODVcdTY1NzBcdTVCNTdcdTRFMERcdTkxQ0RcdTU5MERcdUZGMENcdTRFMTRcdTYwM0JcdTU0OENcdTdCNDlcdTRFOEVcdTg5RDJcdTg0M0RcdTY1NzBcdTVCNTc8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBqaWdzYXc6IHtcbiAgICAgICAgbmFtZTogJ1x1OTUyRlx1OUY3Rlx1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1OTUyRlx1OUY3RicsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBcdTRFMERcdTg5QzRcdTUyMTlcdThGREVcdTkwMUFcdTVCQUInLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1x1NTNENlx1NkQ4OFx1ODlDNFx1NTIxOSAzXHUwMEQ3MyBcdTVCQUJcdUZGMENcdTY1MzlcdTRFM0EgOSBcdTRFMkFcdTRFMERcdTg5QzRcdTUyMTlcdThGREVcdTkwMUFcdTc2ODQgOSBcdTY4M0NcdTUzM0FcdTU3REZcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5cdTk1MkZcdTlGN0ZcdTY1NzBcdTcyRUNcdUZGMUE8L3N0cm9uZz5cdTZCQ0ZcdTRFMkFcdTdDOTdcdTY4NDZcdTVGNjlcdTgyNzJcdTRFMERcdTg5QzRcdTUyMTlcdTUzM0FcdTU3REZcdTU3NDdcdTU0MkIgMVx1MjAxMzk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBjb25zZWN1dGl2ZToge1xuICAgICAgICBuYW1lOiAnXHU4RkRFXHU3RUVEXHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU4RkRFXHU3RUVEJyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFx1NzZGOFx1OTBCQlx1NURFRSAxIFx1NjgwN1x1OEJCMCcsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU3NjdEXHU2NzYxXHU2ODA3XHU1MUZBXHU2MjQwXHU2NzA5XHU3NkY4XHU1REVFIDEgXHU3Njg0XHU3NkY4XHU5MEJCXHU2ODNDXHVGRjFCXHU2NUUwXHU2ODA3XHU4QkIwXHU1MjE5XHU0RTBEXHU4MEZEXHU3NkY4XHU1REVFIDFcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC1iYXJcIj48L3NwYW4+XHU3NjdEXHU2NzYxXHU4ODY4XHU3OTNBXHU3NkY4XHU5MEJCXHU0RTI0XHU2ODNDXHU2NTcwXHU1QjU3XHU3NkY4XHU1REVFIDE8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBub25jb25zZWN1dGl2ZToge1xuICAgICAgICBuYW1lOiAnXHU0RTBEXHU4RkRFXHU3RUVEXHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU0RTBEXHU4RkRFXHU3RUVEJyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFx1Nzk4MVx1NkI2Mlx1NzZGOFx1OTBCQlx1NURFRSAxJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTRFRkJcdTYxMEZcdTRFMEFcdTRFMEJcdTVERTZcdTUzRjNcdTc2RjhcdTkwQkJcdTc2ODRcdTRFMjRcdTY4M0NcdTY1NzBcdTVCNTdcdTkwRkRcdTc5ODFcdTZCNjJcdTc2RjhcdTVERUUgMVx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlx1NEUwRFx1OEZERVx1N0VFRFx1NjU3MFx1NzJFQ1x1RkYxQTwvc3Ryb25nPlx1NEVGQlx1NjEwRlx1NEUwQVx1NEUwQlx1NURFNlx1NTNGM1x1NzZGOFx1OTBCQlx1NEUyNFx1NjgzQ1x1NzY4NFx1NjU3MFx1NUI1N1x1NTc0N1x1NEUwRFx1ODBGRFx1NzZGOFx1NURFRSAxPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgd2luZG93OiB7XG4gICAgICAgIG5hbWU6ICdcdTdBOTdcdTUzRTNcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTdBOTdcdTUzRTMnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgKyA0IFx1NEUyQVx1OTFDRFx1NTNFMFx1N0E5N1x1NTNFMycsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU5NjY0XHU2ODA3XHU1MUM2XHU4OUM0XHU1MjE5XHU1OTE2XHVGRjBDXHU3NkQ4XHU1MTg1IDQgXHU0RTJBXHU5NjM0XHU1RjcxIDNcdTAwRDczIFx1N0E5N1x1NTNFM1x1NEU1Rlx1NUZDNVx1OTg3Qlx1NTMwNVx1NTQyQiAxXHUyMDEzOVx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3BhbiBjbGFzcz1cImxlZ2VuZC1zd2F0Y2ggbGVnZW5kLXdpbmRvd1wiPjwvc3Bhbj40IFx1NEUyQVx1OTYzNFx1NUY3MSAzXHUwMEQ3MyBcdTdBOTdcdTUzRTNcdTRFNUZcdTVGQzVcdTk4N0JcdTU0MDRcdTU0MkIgMVx1MjAxMzk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBza3lzY3JhcGVyOiB7XG4gICAgICAgIG5hbWU6ICdcdTY0NjlcdTU5MjlcdTY5N0NcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTY0NjlcdTU5MjlcdTY5N0MnLFxuICAgICAgICB0YWdsaW5lOiAnNlx1MDBENzYgXHU1OTE2XHU1NkY0XHU1M0VGXHU4OUMxXHU2NTcwXHU2M0QwXHU3OTNBJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTU5MTZcdTU2RjRcdTY1NzBcdTVCNTdcdTg4NjhcdTc5M0FcdTRFQ0VcdThCRTVcdTY1QjlcdTU0MTFcdTY3MUJcdTUzQkJcdTgwRkRcdTc3MEJcdTUyMzBcdTU5MUFcdTVDMTFcdTY4MEJcdTY2RjRcdTlBRDhcdTc2ODRcdTIwMUNcdTY5N0NcdTYyM0ZcdTIwMURcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5cdTY0NjlcdTU5MjlcdTY5N0NcdTY1NzBcdTcyRUNcdUZGMUE8L3N0cm9uZz5cdTU5MTZcdTU2RjRcdTY1NzBcdTVCNTdcdTRFRTNcdTg4NjhcdThCRTVcdTY1QjlcdTU0MTFcdTUzRUZcdTg5QzFcdTc2ODRcdTkwMTJcdTU4OUVcdTY1NzBcdTVCNTdcdTRFMkFcdTY1NzA8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzZcdTAwRDc2JyxcbiAgICAgIH0sXG4gICAgICBhcnJvdzoge1xuICAgICAgICBuYW1lOiAnXHU3QkFEXHU1OTM0XHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU3QkFEXHU1OTM0JyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFx1N0JBRFx1OEVBQlx1NkM0Mlx1NTQ4Q1x1N0I0OVx1NEU4RVx1NTcwNlx1NTcwOCcsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU2QkNGXHU2NTJGXHU3QkFEXHU4RUFCXHU3RUNGXHU4RkM3XHU3Njg0XHU2ODNDXHU1QjUwXHU2NTcwXHU1QjU3XHU0RTRCXHU1NDhDXHVGRjBDXHU3QjQ5XHU0RThFXHU1NzA2XHU1NzA4XHU2ODNDXHU1MTg1XHU3Njg0XHU2NTcwXHU1QjU3XHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+XHU3QkFEXHU1OTM0XHU2NTcwXHU3MkVDXHVGRjFBPC9zdHJvbmc+XHU3QkFEXHU4RUFCXHU2MjQwXHU3RUNGXHU2ODNDXHU1QjUwXHU3Njg0XHU2NTcwXHU1QjU3XHU0RTRCXHU1NDhDXHU3QjQ5XHU0RThFXHU1NzA2XHU1NzA4XHU1MTg1XHU2NTcwXHU1QjU3PC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgZGlhZ29uYWw6IHtcbiAgICAgICAgbmFtZTogJ1x1NUJGOVx1ODlEMlx1N0VCRlx1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1NUJGOVx1ODlEMlx1N0VCRicsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSArIFx1NEUyNFx1Njc2MVx1NEUzQlx1NUJGOVx1ODlEMlx1N0VCRicsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU0RTI0XHU2NzYxIFggXHU1RjYyXHU0RTNCXHU1QkY5XHU4OUQyXHU3RUJGXHU1NDBDXHU2ODM3XHU1RkM1XHU5ODdCXHU1MzA1XHU1NDJCXHU2NTcwXHU1QjU3IDFcdTIwMTM5XHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+XHU1QkY5XHU4OUQyXHU3RUJGXHU2NTcwXHU3MkVDXHVGRjFBPC9zdHJvbmc+XHU0RTI0XHU2NzYxXHU5NjM0XHU1RjcxXHU1QkY5XHU4OUQyXHU3RUJGXHU1NDBDXHU2ODM3XHU1MzA1XHU1NDJCIDFcdTIwMTM5PC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgb2RkZXZlbjoge1xuICAgICAgICBuYW1lOiAnXHU1OTQ3XHU1MDc2XHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU1OTQ3XHU1MDc2JyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFx1NTk0N1x1NTA3Nlx1NUY2Mlx1NzJCNlx1NjgwN1x1OEJCMCcsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU1NzA2XHU1RjYyXHU2ODNDXHU1ODZCXHU1OTQ3XHU2NTcwXHVGRjA4MSwzLDUsNyw5XHVGRjA5XHVGRjBDXHU2NUI5XHU1RjYyXHU2ODNDXHU1ODZCXHU1MDc2XHU2NTcwXHVGRjA4Miw0LDYsOFx1RkYwOVx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3BhbiBjbGFzcz1cImxlZ2VuZC1zd2F0Y2ggbGVnZW5kLWNpcmNsZVwiPjwvc3Bhbj5cdTU5NDdcdTY1NzAgKDEsMyw1LDcsOSk8L3NwYW4+PHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC1zcXVhcmVcIj48L3NwYW4+XHU1MDc2XHU2NTcwICgyLDQsNiw4KTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIHNhbXVyYWk6IHtcbiAgICAgICAgbmFtZTogJ1x1OEZERVx1NEY1M1x1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1OEZERVx1NEY1MycsXG4gICAgICAgIHRhZ2xpbmU6ICc1IFx1NEUyQSA5XHUwMEQ3OSBcdTUzNDFcdTVCNTdcdTkxQ0RcdTUzRTBcdTc2RDhcdTk3NjInLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1x1NEU5NFx1NEUyQSA5XHUwMEQ3OSBcdTc2RDhcdTk3NjJcdTU3MjhcdTU2REJcdTg5RDJcdTUxNzFcdTRFQUIgM1x1MDBENzMgXHU1QkFCXHVGRjBDXHU5MUNEXHU1M0UwXHU1MzNBXHU1NDBDXHU2NUY2XHU1M0Q3XHU0RTI0XHU3NkQ4XHU3RUE2XHU2NzVGXHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+XHU4RkRFXHU0RjUzXHU2NTcwXHU3MkVDXHVGRjFBPC9zdHJvbmc+NSBcdTc2RDhcdTgwNTRcdTUyQTggXHUwMEI3IFx1NjJENlx1NTJBOFx1NUU3M1x1NzlGQlx1RkYwQ1x1NzBCOVx1NTFGQiArLy0gXHU3RjI5XHU2NTNFPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc1XHUwMEQ3OVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIGN1YmVuZXQ6IHtcbiAgICAgICAgbmFtZTogJ1x1N0FDQlx1NEY1M1x1NUM1NVx1NUYwMFx1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1N0FDQlx1NEY1MycsXG4gICAgICAgIHRhZ2xpbmU6ICc2IFx1OTc2Mlx1N0FDQlx1NjVCOVx1NEY1M1x1NUM1NVx1NUYwMFx1NTZGRScsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU2QkNGXHU0RTJBIDNcdTAwRDczIFx1OTc2Mlx1NTQyQiAxXHUyMDEzOVx1RkYwQ1x1ODg0Q1x1NTIxN1x1NkNCRlx1NjI5OFx1NTNFMFx1OEZCOVx1OERFOFx1NzZGOFx1OTBCQlx1OTc2Mlx1NUVGNlx1NEYzOFx1NEUxNFx1NEUwRFx1OTFDRFx1NTkwRFx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlx1N0FDQlx1NEY1M1x1NUM1NVx1NUYwMFx1NjU3MFx1NzJFQ1x1RkYxQTwvc3Ryb25nPlx1NkJDRlx1OTc2Mlx1NTQyQiAxXHUyMDEzOSBcdTAwQjcgXHU1NDBDXHU4MjcyXHU1OTE2XHU4RkI5XHU1NzI4XHU0RTA5XHU3RUY0XHU3QTdBXHU5NUY0XHU2Mjk4XHU1M0UwXHU3NkY4XHU4RkRFPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc2XHUwMEQ3M1x1MDBENzMnLFxuICAgICAgfSxcbiAgICB9LFxuICAgIHNpemVzOiB7XG4gICAgICA0OiB7IGxhYmVsOiAnNFx1MDBENzQgXHU4RkY3XHU0RjYwJywgc3ViOiAnMlx1MDBENzIgXHU1QkFCIFx1MDBCNyBcdTY1NzBcdTVCNTcgMSBcdTIwMTMgNCcgfSxcbiAgICAgIDY6IHsgbGFiZWw6ICc2XHUwMEQ3NiBcdTkwMUZcdTg5RTMnLCBzdWI6ICcyXHUwMEQ3MyBcdTVCQUIgXHUwMEI3IFx1NjU3MFx1NUI1NyAxIFx1MjAxMyA2JyB9LFxuICAgICAgOTogeyBsYWJlbDogJzlcdTAwRDc5IFx1NjgwN1x1NTFDNicsIHN1YjogJzNcdTAwRDczIFx1NUJBQiBcdTAwQjcgXHU2NTcwXHU1QjU3IDEgXHUyMDEzIDknIH0sXG4gICAgICAxMjogeyBsYWJlbDogJzEyXHUwMEQ3MTIgXHU4RkRCXHU5NjM2Jywgc3ViOiAnM1x1MDBENzQgXHU1QkFCIFx1MDBCNyAxXHUyMDEzOSwgQVx1MjAxM0MnIH0sXG4gICAgICAxNjogeyBsYWJlbDogJzE2XHUwMEQ3MTYgXHU1OTI3XHU1RTA4Jywgc3ViOiAnNFx1MDBENzQgXHU1QkFCIFx1MDBCNyAxXHUyMDEzOSwgQVx1MjAxM0cnIH0sXG4gICAgfSxcbiAgICBkaWZmaWN1bHRpZXM6IHtcbiAgICAgIGVhc3k6IHsgbmFtZTogJ1x1N0I4MFx1NTM1NScsIHRhZ2xpbmU6ICdcdThGN0JcdTY3N0VcdTYzQThcdTc0MDYgXHUwMEI3IFx1NjNEMFx1NzkzQVx1NTE0NVx1OERCMycsIHBvaW50c0JhZGdlOiAnMVx1MDBENyBcdTc5RUZcdTUyMDYnIH0sXG4gICAgICBtZWRpdW06IHsgbmFtZTogJ1x1NEUyRFx1N0I0OScsIHRhZ2xpbmU6ICdcdTU3NDdcdTg4NjFcdTYzMTFcdTYyMTggXHUwMEI3IDJcdTAwRDcgXHU3OUVGXHU1MjA2JywgcG9pbnRzQmFkZ2U6ICcyXHUwMEQ3IFx1NzlFRlx1NTIwNicgfSxcbiAgICAgIGhhcmQ6IHsgbmFtZTogJ1x1NTZGMFx1OTZCRScsIHRhZ2xpbmU6ICdcdTZERjFcdTVFQTZcdTZGMTRcdTdFQ0UgXHUwMEI3IDNcdTAwRDcgXHU3OUVGXHU1MjA2JywgcG9pbnRzQmFkZ2U6ICczXHUwMEQ3IFx1NzlFRlx1NTIwNicgfSxcbiAgICAgIGV4cGVydDogeyBuYW1lOiAnXHU0RTEzXHU1QkI2JywgdGFnbGluZTogJ1x1Njc4MVx1OTY1MFx1NjNBOFx1NzQwNiBcdTAwQjcgNVx1MDBENyBcdTc5RUZcdTUyMDYnLCBwb2ludHNCYWRnZTogJzVcdTAwRDcgXHU3OUVGXHU1MjA2JyB9LFxuICAgIH0sXG4gIH0sXG59O1xuXG5leHBvcnQgZnVuY3Rpb24gZ2V0QnVuZGxlKGxhbmc6IExhbmd1YWdlKTogVHJhbnNsYXRpb25CdW5kbGUge1xuICByZXR1cm4gVFJBTlNMQVRJT05TW2xhbmddID8/IFRSQU5TTEFUSU9OUy5lbjtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZvcm1hdFN0YWdlKGxhbmc6IExhbmd1YWdlLCBzdGFnZTogbnVtYmVyKTogc3RyaW5nIHtcbiAgY29uc3QgcyA9IE1hdGgubWF4KDEsIE1hdGguZmxvb3Ioc3RhZ2UpKTtcbiAgcmV0dXJuIGxhbmcgPT09ICd6aCcgPyBgXHU3QjJDICR7c30gXHU1MTczYCA6IGBTdGFnZSAke3N9YDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZvcm1hdFN0YWdlQ29tcGFjdChsYW5nOiBMYW5ndWFnZSwgc3RhZ2U6IG51bWJlcik6IHN0cmluZyB7XG4gIGNvbnN0IHMgPSBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHN0YWdlKSk7XG4gIHJldHVybiBsYW5nID09PSAnemgnID8gYCMke3N9YCA6IGAjJHtzfWA7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBmb3JtYXRWYXJpYW50TW9kZVRhZyhcbiAgbGFuZzogTGFuZ3VhZ2UsXG4gIHZhcmlhbnQ6IFZhcmlhbnRJZCxcbiAgc2l6ZTogR3JpZFNpemVcbik6IHN0cmluZyB7XG4gIGNvbnN0IGIgPSBnZXRCdW5kbGUobGFuZyk7XG4gIGNvbnN0IHYgPSBiLnZhcmlhbnRzW3ZhcmlhbnRdO1xuICBpZiAodmFyaWFudCA9PT0gJ2NsYXNzaWMnKSB7XG4gICAgcmV0dXJuIGAke3Yuc2hvcnROYW1lfSAke3NpemV9XHUwMEQ3JHtzaXplfWA7XG4gIH1cbiAgcmV0dXJuIGAke3Yuc2hvcnROYW1lfSAke3Yuc2l6ZVRhZ31gO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZm9ybWF0RmVhdHVyZWRNb2RlRGVzYyhcbiAgbGFuZzogTGFuZ3VhZ2UsXG4gIHZhcmlhbnQ6IFZhcmlhbnRJZCxcbiAgc2l6ZTogR3JpZFNpemUsXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZFxuKTogc3RyaW5nIHtcbiAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcbiAgY29uc3QgbW9kZVRhZyA9IGZvcm1hdFZhcmlhbnRNb2RlVGFnKGxhbmcsIHZhcmlhbnQsIHNpemUpO1xuICBjb25zdCBkaWZmTmFtZSA9IGIuZGlmZmljdWx0aWVzW2RpZmZpY3VsdHldLm5hbWU7XG4gIHJldHVybiBgJHttb2RlVGFnfSBcdTAwQjcgJHtkaWZmTmFtZX1gO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZm9ybWF0R2FtZXNDb3VudChsYW5nOiBMYW5ndWFnZSwgY291bnQ6IG51bWJlcik6IHN0cmluZyB7XG4gIGNvbnN0IG4gPSBNYXRoLm1heCgxLCBNYXRoLmZsb29yKGNvdW50KSk7XG4gIGlmIChsYW5nID09PSAnemgnKSB7XG4gICAgcmV0dXJuIGAke259IFx1NUM0MGA7XG4gIH1cbiAgcmV0dXJuIG4gPT09IDEgPyAnMSBHYW1lJyA6IGAke259IEdhbWVzYDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZvcm1hdEdhbWVzQ2xlYXJlZChsYW5nOiBMYW5ndWFnZSwgY291bnQ6IG51bWJlcik6IHN0cmluZyB7XG4gIGNvbnN0IG4gPSBNYXRoLm1heCgwLCBNYXRoLmZsb29yKGNvdW50KSk7XG4gIGlmIChsYW5nID09PSAnemgnKSB7XG4gICAgcmV0dXJuIGBcdTVERjJcdTkwMUFcdTUxNzMgJHtufSBcdTVDNDBgO1xuICB9XG4gIHJldHVybiBuID09PSAxID8gJzEgQ2xlYXJlZCcgOiBgJHtufSBDbGVhcmVkYDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZvcm1hdEF1dG9TYXZlZChcbiAgbGFuZzogTGFuZ3VhZ2UsXG4gIG5pY2tuYW1lOiBzdHJpbmcsXG4gIHZhcmlhbnQ6IFZhcmlhbnRJZCxcbiAgYWRkZWRTY29yZTogbnVtYmVyLFxuICB0b3RhbFZhcmlhbnRTY29yZTogbnVtYmVyXG4pOiBzdHJpbmcge1xuICBjb25zdCB2YXJpYW50U2hvcnQgPSBnZXRCdW5kbGUobGFuZykudmFyaWFudHNbdmFyaWFudF0uc2hvcnROYW1lO1xuICBpZiAobGFuZyA9PT0gJ3poJykge1xuICAgIHJldHVybiBgXHU1REYyXHU3RDJGXHU1MkEwICske2FkZGVkU2NvcmV9IFx1ODFGMyR7dmFyaWFudFNob3J0fVx1NjAzQlx1NTIwNlx1RkYxQSR7dG90YWxWYXJpYW50U2NvcmUudG9Mb2NhbGVTdHJpbmcoKX1cdUZGMDgke25pY2tuYW1lfVx1RkYwOWA7XG4gIH1cbiAgcmV0dXJuIGBBZGRlZCArJHthZGRlZFNjb3JlfSB0byAke3ZhcmlhbnRTaG9ydH0gdG90YWw6ICR7dG90YWxWYXJpYW50U2NvcmUudG9Mb2NhbGVTdHJpbmcoKX0gKCR7bmlja25hbWV9KWA7XG59XG4iLCAiaW1wb3J0IHsgUHV6emxlRGF0YSB9IGZyb20gJy4uL3R5cGVzJztcblxuLyoqIDQgb3ZlcmxhcHBpbmcgM3gzIGlubmVyIHdpbmRvd3MgZm9yIFdpbmRvdyAoSHlwZXIpIFN1ZG9rdSAqL1xuZXhwb3J0IGNvbnN0IFdJTkRPV19CT1hFUzogQXJyYXk8eyByMDogbnVtYmVyOyBjMDogbnVtYmVyIH0+ID0gW1xuICB7IHIwOiAxLCBjMDogMSB9LFxuICB7IHIwOiAxLCBjMDogNSB9LFxuICB7IHIwOiA1LCBjMDogMSB9LFxuICB7IHIwOiA1LCBjMDogNSB9LFxuXTtcblxuLyoqIDUgb3ZlcmxhcHBpbmcgOXg5IHN1YmdyaWRzIGZvciBTYW11cmFpIFN1ZG9rdSBvbiBhIDIxeDIxIGNvb3JkaW5hdGUgc3BhY2UgKi9cbmV4cG9ydCBjb25zdCBTQU1VUkFJX1NVQkdSSURTOiBBcnJheTx7IGlkOiBudW1iZXI7IHIwOiBudW1iZXI7IGMwOiBudW1iZXIgfT4gPSBbXG4gIHsgaWQ6IDAsIHIwOiAwLCBjMDogMCB9LCAgIC8vIFRvcC1MZWZ0XG4gIHsgaWQ6IDEsIHIwOiAwLCBjMDogMTIgfSwgIC8vIFRvcC1SaWdodFxuICB7IGlkOiAyLCByMDogNiwgYzA6IDYgfSwgICAvLyBDZW50ZXJcbiAgeyBpZDogMywgcjA6IDEyLCBjMDogMCB9LCAgLy8gQm90dG9tLUxlZnRcbiAgeyBpZDogNCwgcjA6IDEyLCBjMDogMTIgfSwgLy8gQm90dG9tLVJpZ2h0XG5dO1xuXG5leHBvcnQgdHlwZSBDdWJlRmFjZUlkID0gJ1UnIHwgJ0wnIHwgJ0YnIHwgJ1InIHwgJ0InIHwgJ0QnO1xuXG5leHBvcnQgaW50ZXJmYWNlIEN1YmVGYWNlRGVmIHtcbiAgaWQ6IEN1YmVGYWNlSWQ7XG4gIHIwOiBudW1iZXI7XG4gIGMwOiBudW1iZXI7XG59XG5cbi8qKiA2IGZhY2VzIG9mIGFuIHVuZm9sZGVkIDN4My1wZXItZmFjZSBjdWJlIG5ldCBvbiBhIDl4MTIgZ3JpZCAqL1xuZXhwb3J0IGNvbnN0IENVQkVfRkFDRVM6IEN1YmVGYWNlRGVmW10gPSBbXG4gIHsgaWQ6ICdVJywgcjA6IDAsIGMwOiAzIH0sXG4gIHsgaWQ6ICdMJywgcjA6IDMsIGMwOiAwIH0sXG4gIHsgaWQ6ICdGJywgcjA6IDMsIGMwOiAzIH0sXG4gIHsgaWQ6ICdSJywgcjA6IDMsIGMwOiA2IH0sXG4gIHsgaWQ6ICdCJywgcjA6IDMsIGMwOiA5IH0sXG4gIHsgaWQ6ICdEJywgcjA6IDYsIGMwOiAzIH0sXG5dO1xuXG5leHBvcnQgZnVuY3Rpb24gaXNBY3RpdmVDZWxsKHB1enpsZTogUHV6emxlRGF0YSwgcjogbnVtYmVyLCBjOiBudW1iZXIpOiBib29sZWFuIHtcbiAgaWYgKHIgPCAwIHx8IHIgPj0gcHV6emxlLnJvd3MgfHwgYyA8IDAgfHwgYyA+PSBwdXp6bGUuY29scykgcmV0dXJuIGZhbHNlO1xuICBpZiAoIXB1enpsZS5hY3RpdmVNYXNrKSByZXR1cm4gdHJ1ZTtcbiAgcmV0dXJuIHB1enpsZS5hY3RpdmVNYXNrW3JdW2NdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gYnVpbGRTYW11cmFpQWN0aXZlTWFzaygpOiBib29sZWFuW11bXSB7XG4gIGNvbnN0IG1hc2sgPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiAyMSB9LCAoKSA9PiBuZXcgQXJyYXk8Ym9vbGVhbj4oMjEpLmZpbGwoZmFsc2UpKTtcbiAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgZm9yIChsZXQgciA9IHNnLnIwOyByIDwgc2cucjAgKyA5OyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSBzZy5jMDsgYyA8IHNnLmMwICsgOTsgYysrKSB7XG4gICAgICAgIG1hc2tbcl1bY10gPSB0cnVlO1xuICAgICAgfVxuICAgIH1cbiAgfVxuICByZXR1cm4gbWFzaztcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGJ1aWxkQ3ViZU5ldEFjdGl2ZU1hc2soKTogYm9vbGVhbltdW10ge1xuICBjb25zdCBtYXNrID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogOSB9LCAoKSA9PiBuZXcgQXJyYXk8Ym9vbGVhbj4oMTIpLmZpbGwoZmFsc2UpKTtcbiAgZm9yIChjb25zdCBmIG9mIENVQkVfRkFDRVMpIHtcbiAgICBmb3IgKGxldCByID0gZi5yMDsgciA8IGYucjAgKyAzOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSBmLmMwOyBjIDwgZi5jMCArIDM7IGMrKykge1xuICAgICAgICBtYXNrW3JdW2NdID0gdHJ1ZTtcbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgcmV0dXJuIG1hc2s7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBpc1NhbXVyYWlPdmVybGFwQ2VsbChyOiBudW1iZXIsIGM6IG51bWJlcik6IGJvb2xlYW4ge1xuICBsZXQgY291bnQgPSAwO1xuICBmb3IgKGNvbnN0IHNnIG9mIFNBTVVSQUlfU1VCR1JJRFMpIHtcbiAgICBpZiAociA+PSBzZy5yMCAmJiByIDwgc2cucjAgKyA5ICYmIGMgPj0gc2cuYzAgJiYgYyA8IHNnLmMwICsgOSkgY291bnQrKztcbiAgfVxuICByZXR1cm4gY291bnQgPiAxO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2V0V2luZG93SW5kZXgocjogbnVtYmVyLCBjOiBudW1iZXIpOiBudW1iZXIge1xuICBmb3IgKGxldCBpID0gMDsgaSA8IFdJTkRPV19CT1hFUy5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IHcgPSBXSU5ET1dfQk9YRVNbaV07XG4gICAgaWYgKHIgPj0gdy5yMCAmJiByIDwgdy5yMCArIDMgJiYgYyA+PSB3LmMwICYmIGMgPCB3LmMwICsgMykge1xuICAgICAgcmV0dXJuIGk7XG4gICAgfVxuICB9XG4gIHJldHVybiAtMTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldEN1YmVGYWNlQXQocjogbnVtYmVyLCBjOiBudW1iZXIpOiBDdWJlRmFjZURlZiB8IG51bGwge1xuICBmb3IgKGNvbnN0IGYgb2YgQ1VCRV9GQUNFUykge1xuICAgIGlmIChyID49IGYucjAgJiYgciA8IGYucjAgKyAzICYmIGMgPj0gZi5jMCAmJiBjIDwgZi5jMCArIDMpIHtcbiAgICAgIHJldHVybiBmO1xuICAgIH1cbiAgfVxuICByZXR1cm4gbnVsbDtcbn1cblxuLyoqXG4gKiBBIDNEIGN1YmUgcmluZyBzbGljZSBpcyBhbiBvcmRlcmVkIGN5Y2xlIG9mIDQgZmFjZS1zZWdtZW50cyAoZWFjaCAzIGNlbGxzKS5cbiAqIEFkamFjZW50IHNlZ21lbnRzIGluIHRoZSBjeWNsZSBzaGFyZSBhIGZvbGRlZCBjdWJlIGVkZ2UgYW5kIGNhbm5vdCByZXBlYXQgZGlnaXRzLlxuICovXG5leHBvcnQgaW50ZXJmYWNlIEN1YmVSaW5nU2xpY2Uge1xuICBpZDogc3RyaW5nO1xuICAvKiogNCBzZWdtZW50cyBpbiBjeWNsaWMgb3JkZXIgYXJvdW5kIHRoZSBjdWJlLCBlYWNoIGNvbnRhaW5pbmcgMyBbciwgY10gY2VsbHMgKi9cbiAgc2VnbWVudHM6IEFycmF5PEFycmF5PFtudW1iZXIsIG51bWJlcl0+Pjtcbn1cblxubGV0IGNhY2hlZEN1YmVSaW5nczogQ3ViZVJpbmdTbGljZVtdIHwgbnVsbCA9IG51bGw7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZXRDdWJlUmluZ3MoKTogQ3ViZVJpbmdTbGljZVtdIHtcbiAgaWYgKGNhY2hlZEN1YmVSaW5ncykgcmV0dXJuIGNhY2hlZEN1YmVSaW5ncztcbiAgY29uc3QgcmluZ3M6IEN1YmVSaW5nU2xpY2VbXSA9IFtdO1xuXG4gIC8vIDEuIEVxdWF0b3JpYWwgcmluZ3MgKEwgLT4gRiAtPiBSIC0+IEIpLCBrID0gMCwxLDJcbiAgZm9yIChsZXQgayA9IDA7IGsgPCAzOyBrKyspIHtcbiAgICByaW5ncy5wdXNoKHtcbiAgICAgIGlkOiBgZXEtJHtrfWAsXG4gICAgICBzZWdtZW50czogW1xuICAgICAgICBbWzMgKyBrLCAwXSwgWzMgKyBrLCAxXSwgWzMgKyBrLCAyXV0sICAgICAvLyBMIHJvdyBrXG4gICAgICAgIFtbMyArIGssIDNdLCBbMyArIGssIDRdLCBbMyArIGssIDVdXSwgICAgIC8vIEYgcm93IGtcbiAgICAgICAgW1szICsgaywgNl0sIFszICsgaywgN10sIFszICsgaywgOF1dLCAgICAgLy8gUiByb3cga1xuICAgICAgICBbWzMgKyBrLCA5XSwgWzMgKyBrLCAxMF0sIFszICsgaywgMTFdXSwgICAvLyBCIHJvdyBrXG4gICAgICBdLFxuICAgIH0pO1xuICB9XG5cbiAgLy8gMi4gRnJvbnQtQmFjayBtZXJpZGlhbiByaW5ncyAoVSAtPiBGIC0+IEQgLT4gQiksIGsgPSAwLDEsMlxuICBmb3IgKGxldCBrID0gMDsgayA8IDM7IGsrKykge1xuICAgIGNvbnN0IGJrID0gMiAtIGs7XG4gICAgcmluZ3MucHVzaCh7XG4gICAgICBpZDogYGZiLSR7a31gLFxuICAgICAgc2VnbWVudHM6IFtcbiAgICAgICAgW1swLCAzICsga10sIFsxLCAzICsga10sIFsyLCAzICsga11dLCAgICAgICAvLyBVIGNvbCBrXG4gICAgICAgIFtbMywgMyArIGtdLCBbNCwgMyArIGtdLCBbNSwgMyArIGtdXSwgICAgICAgLy8gRiBjb2wga1xuICAgICAgICBbWzYsIDMgKyBrXSwgWzcsIDMgKyBrXSwgWzgsIDMgKyBrXV0sICAgICAgIC8vIEQgY29sIGtcbiAgICAgICAgW1s1LCA5ICsgYmtdLCBbNCwgOSArIGJrXSwgWzMsIDkgKyBia11dLCAgICAvLyBCIGNvbCAyLWsgKGJvdHRvbSB0byB0b3ApXG4gICAgICBdLFxuICAgIH0pO1xuICB9XG5cbiAgLy8gMy4gTGVmdC1SaWdodCBtZXJpZGlhbiByaW5ncyAoVSAtPiBSIC0+IEQgLT4gTCksIGsgPSAwLDEsMlxuICBmb3IgKGxldCBrID0gMDsgayA8IDM7IGsrKykge1xuICAgIGNvbnN0IHJrID0gMiAtIGs7XG4gICAgcmluZ3MucHVzaCh7XG4gICAgICBpZDogYGxyLSR7a31gLFxuICAgICAgc2VnbWVudHM6IFtcbiAgICAgICAgW1trLCAzXSwgW2ssIDRdLCBbaywgNV1dLCAgICAgICAgICAgICAgICAgICAvLyBVIHJvdyBrXG4gICAgICAgIFtbMywgNiArIHJrXSwgWzQsIDYgKyBya10sIFs1LCA2ICsgcmtdXSwgICAgLy8gUiBjb2wgMi1rXG4gICAgICAgIFtbNiArIHJrLCA1XSwgWzYgKyByaywgNF0sIFs2ICsgcmssIDNdXSwgICAgLy8gRCByb3cgMi1rXG4gICAgICAgIFtbNSwga10sIFs0LCBrXSwgWzMsIGtdXSwgICAgICAgICAgICAgICAgICAgLy8gTCBjb2wga1xuICAgICAgXSxcbiAgICB9KTtcbiAgfVxuXG4gIGNhY2hlZEN1YmVSaW5ncyA9IHJpbmdzO1xuICByZXR1cm4gcmluZ3M7XG59XG5cbi8qKlxuICogUHJlY29tcHV0ZWQgcGVlciBtYXAgZm9yIHRoZSA1NCBjZWxscyBvZiB0aGUgM3gzLXBlci1mYWNlIEN1YmUgTmV0LlxuICogRXZlcnkgY2VsbCBoYXMgZXhhY3RseSAyMCBwZWVyczogOCBvbiBpdHMgb3duIDN4MyBmYWNlICsgNiBvbiBlYWNoIG9mIGl0cyAyIHdyYXBwaW5nIHJpbmdzXG4gKiAodGhlIDIgYWRqYWNlbnQgZmFjZXMgYWxvbmcgZWFjaCByaW5nKS5cbiAqL1xubGV0IGNhY2hlZEN1YmVQZWVyczogTWFwPHN0cmluZywgQXJyYXk8W251bWJlciwgbnVtYmVyXT4+IHwgbnVsbCA9IG51bGw7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZXRDdWJlTmV0UGVlcnMocjogbnVtYmVyLCBjOiBudW1iZXIpOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiB7XG4gIGlmICghY2FjaGVkQ3ViZVBlZXJzKSB7XG4gICAgY2FjaGVkQ3ViZVBlZXJzID0gbmV3IE1hcCgpO1xuICAgIGNvbnN0IHJpbmdzID0gZ2V0Q3ViZVJpbmdzKCk7XG4gICAgZm9yIChjb25zdCBmYWNlIG9mIENVQkVfRkFDRVMpIHtcbiAgICAgIGZvciAobGV0IHJyID0gZmFjZS5yMDsgcnIgPCBmYWNlLnIwICsgMzsgcnIrKykge1xuICAgICAgICBmb3IgKGxldCBjYyA9IGZhY2UuYzA7IGNjIDwgZmFjZS5jMCArIDM7IGNjKyspIHtcbiAgICAgICAgICBjb25zdCBwZWVyU2V0ID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gICAgICAgICAgLy8gU2FtZSAzeDMgZmFjZVxuICAgICAgICAgIGZvciAobGV0IGZyID0gZmFjZS5yMDsgZnIgPCBmYWNlLnIwICsgMzsgZnIrKykge1xuICAgICAgICAgICAgZm9yIChsZXQgZmMgPSBmYWNlLmMwOyBmYyA8IGZhY2UuYzAgKyAzOyBmYysrKSB7XG4gICAgICAgICAgICAgIGlmIChmciAhPT0gcnIgfHwgZmMgIT09IGNjKSBwZWVyU2V0LmFkZChgJHtmcn0sJHtmY31gKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9XG4gICAgICAgICAgLy8gQWRqYWNlbnQgc2VnbWVudHMgb24gZWFjaCByaW5nIGNvbnRhaW5pbmcgKHJyLCBjYylcbiAgICAgICAgICBmb3IgKGNvbnN0IHJpbmcgb2YgcmluZ3MpIHtcbiAgICAgICAgICAgIGNvbnN0IHNlZ0lkeCA9IHJpbmcuc2VnbWVudHMuZmluZEluZGV4KChzZWcpID0+XG4gICAgICAgICAgICAgIHNlZy5zb21lKChbc3IsIHNjXSkgPT4gc3IgPT09IHJyICYmIHNjID09PSBjYylcbiAgICAgICAgICAgICk7XG4gICAgICAgICAgICBpZiAoc2VnSWR4ICE9PSAtMSkge1xuICAgICAgICAgICAgICBjb25zdCBwcmV2U2VnID0gcmluZy5zZWdtZW50c1soc2VnSWR4ICsgMykgJSA0XTtcbiAgICAgICAgICAgICAgY29uc3QgbmV4dFNlZyA9IHJpbmcuc2VnbWVudHNbKHNlZ0lkeCArIDEpICUgNF07XG4gICAgICAgICAgICAgIGZvciAoY29uc3QgW3ByLCBwY10gb2YgcHJldlNlZykgcGVlclNldC5hZGQoYCR7cHJ9LCR7cGN9YCk7XG4gICAgICAgICAgICAgIGZvciAoY29uc3QgW25yLCBuY10gb2YgbmV4dFNlZykgcGVlclNldC5hZGQoYCR7bnJ9LCR7bmN9YCk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfVxuICAgICAgICAgIGNvbnN0IGFycjogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgICAgICBwZWVyU2V0LmZvckVhY2goKGtleSkgPT4ge1xuICAgICAgICAgICAgY29uc3QgW3ByLCBwY10gPSBrZXkuc3BsaXQoJywnKS5tYXAoTnVtYmVyKTtcbiAgICAgICAgICAgIGFyci5wdXNoKFtwciwgcGNdKTtcbiAgICAgICAgICB9KTtcbiAgICAgICAgICBjYWNoZWRDdWJlUGVlcnMuc2V0KGAke3JyfSwke2NjfWAsIGFycik7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgcmV0dXJuIGNhY2hlZEN1YmVQZWVycy5nZXQoYCR7cn0sJHtjfWApID8/IFtdO1xufVxuXG4vKipcbiAqIFJldHVybnMgYWxsIGNvbnN0cmFpbnQgcGVlciBjZWxscyBvZiAociwgYykgZm9yIGFueSBTdWRva3UgdmFyaWFudC5cbiAqIFVzZWQgY29uc2lzdGVudGx5IGJ5IGJvYXJkIGhpZ2hsaWdodGluZywgYXV0by1jbGVhciBub3RlcywgYW5kIHZhbGlkYXRpb24uXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBnZXRQZWVycyhcbiAgcHV6emxlOiBQdXp6bGVEYXRhLFxuICByOiBudW1iZXIsXG4gIGM6IG51bWJlclxuKTogQXJyYXk8W251bWJlciwgbnVtYmVyXT4ge1xuICBpZiAoIWlzQWN0aXZlQ2VsbChwdXp6bGUsIHIsIGMpKSByZXR1cm4gW107XG5cbiAgaWYgKHB1enpsZS52YXJpYW50ID09PSAnY3ViZW5ldCcpIHtcbiAgICByZXR1cm4gZ2V0Q3ViZU5ldFBlZXJzKHIsIGMpO1xuICB9XG5cbiAgY29uc3QgcGVlclNldCA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBjb25zdCBhZGQgPSAocnI6IG51bWJlciwgY2M6IG51bWJlcikgPT4ge1xuICAgIGlmIChyciA9PT0gciAmJiBjYyA9PT0gYykgcmV0dXJuO1xuICAgIHBlZXJTZXQuYWRkKGAke3JyfSwke2NjfWApO1xuICB9O1xuXG4gIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgICBpZiAociA+PSBzZy5yMCAmJiByIDwgc2cucjAgKyA5ICYmIGMgPj0gc2cuYzAgJiYgYyA8IHNnLmMwICsgOSkge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDk7IGkrKykge1xuICAgICAgICAgIGFkZChyLCBzZy5jMCArIGkpO1xuICAgICAgICAgIGFkZChzZy5yMCArIGksIGMpO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGJyMCA9IHNnLnIwICsgTWF0aC5mbG9vcigociAtIHNnLnIwKSAvIDMpICogMztcbiAgICAgICAgY29uc3QgYmMwID0gc2cuYzAgKyBNYXRoLmZsb29yKChjIC0gc2cuYzApIC8gMykgKiAzO1xuICAgICAgICBmb3IgKGxldCByciA9IGJyMDsgcnIgPCBicjAgKyAzOyBycisrKSB7XG4gICAgICAgICAgZm9yIChsZXQgY2MgPSBiYzA7IGNjIDwgYmMwICsgMzsgY2MrKykgYWRkKHJyLCBjYyk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH0gZWxzZSB7XG4gICAgY29uc3QgeyBzaXplLCBib3hSb3dzLCBib3hDb2xzLCB2YXJpYW50IH0gPSBwdXp6bGU7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBzaXplOyBpKyspIHtcbiAgICAgIGFkZChyLCBpKTtcbiAgICAgIGFkZChpLCBjKTtcbiAgICB9XG5cbiAgICBpZiAodmFyaWFudCA9PT0gJ2ppZ3NhdycgJiYgcHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgY29uc3QgcmVnID0gcHV6emxlLnJlZ2lvbk1hcFtyXVtjXTtcbiAgICAgIGZvciAobGV0IHJyID0gMDsgcnIgPCBzaXplOyBycisrKSB7XG4gICAgICAgIGZvciAobGV0IGNjID0gMDsgY2MgPCBzaXplOyBjYysrKSB7XG4gICAgICAgICAgaWYgKHB1enpsZS5yZWdpb25NYXBbcnJdW2NjXSA9PT0gcmVnKSBhZGQocnIsIGNjKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICBjb25zdCBicjAgPSBNYXRoLmZsb29yKHIgLyBib3hSb3dzKSAqIGJveFJvd3M7XG4gICAgICBjb25zdCBiYzAgPSBNYXRoLmZsb29yKGMgLyBib3hDb2xzKSAqIGJveENvbHM7XG4gICAgICBmb3IgKGxldCByciA9IGJyMDsgcnIgPCBicjAgKyBib3hSb3dzOyBycisrKSB7XG4gICAgICAgIGZvciAobGV0IGNjID0gYmMwOyBjYyA8IGJjMCArIGJveENvbHM7IGNjKyspIGFkZChyciwgY2MpO1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh2YXJpYW50ID09PSAnZGlhZ29uYWwnKSB7XG4gICAgICBpZiAociA9PT0gYykge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHNpemU7IGkrKykgYWRkKGksIGkpO1xuICAgICAgfVxuICAgICAgaWYgKHIgKyBjID09PSBzaXplIC0gMSkge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHNpemU7IGkrKykgYWRkKGksIHNpemUgLSAxIC0gaSk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKHZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgICBjb25zdCB3SWR4ID0gZ2V0V2luZG93SW5kZXgociwgYyk7XG4gICAgICBpZiAod0lkeCAhPT0gLTEpIHtcbiAgICAgICAgY29uc3QgdyA9IFdJTkRPV19CT1hFU1t3SWR4XTtcbiAgICAgICAgZm9yIChsZXQgcnIgPSB3LnIwOyByciA8IHcucjAgKyAzOyBycisrKSB7XG4gICAgICAgICAgZm9yIChsZXQgY2MgPSB3LmMwOyBjYyA8IHcuYzAgKyAzOyBjYysrKSBhZGQocnIsIGNjKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh2YXJpYW50ID09PSAna2lsbGVyJyAmJiBwdXp6bGUuY2FnZXMpIHtcbiAgICAgIGNvbnN0IGNhZ2UgPSBwdXp6bGUuY2FnZXMuZmluZCgoY2cpID0+XG4gICAgICAgIGNnLmNlbGxzLnNvbWUoKFtjciwgY2NdKSA9PiBjciA9PT0gciAmJiBjYyA9PT0gYylcbiAgICAgICk7XG4gICAgICBpZiAoY2FnZSkge1xuICAgICAgICBmb3IgKGNvbnN0IFtjciwgY2NdIG9mIGNhZ2UuY2VsbHMpIGFkZChjciwgY2MpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGNvbnN0IG91dDogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgcGVlclNldC5mb3JFYWNoKChrZXkpID0+IHtcbiAgICBjb25zdCBbcHIsIHBjXSA9IGtleS5zcGxpdCgnLCcpLm1hcChOdW1iZXIpO1xuICAgIG91dC5wdXNoKFtwciwgcGNdKTtcbiAgfSk7XG4gIHJldHVybiBvdXQ7XG59XG5cbi8qKlxuICogQ3VyYXRlZCA5eDkgSmlnc2F3IChJcnJlZ3VsYXIpIHJlZ2lvbiB0ZW1wbGF0ZXMuXG4gKiBFYWNoIHRlbXBsYXRlIGhhcyA5IG9ydGhvZ29uYWxseSBjb25uZWN0ZWQgcmVnaW9ucyBvZiBleGFjdGx5IDkgY2VsbHMgZWFjaCxcbiAqIGFuZCBpcyByYW5kb21seSByb3RhdGVkL2ZsaXBwZWQvcmVsYWJlbGVkIG9uIGV2ZXJ5IHB1enpsZSBnZW5lcmF0aW9uLlxuICovXG5leHBvcnQgY29uc3QgSklHU0FXX1RFTVBMQVRFUzogbnVtYmVyW11bXVtdID0gW1xuICAvLyBUZW1wbGF0ZSAwOiBTd2VlcGluZyBzdGVwcGVkIHdhdmVzXG4gIFtcbiAgICBbMCwgMCwgMCwgMCwgMSwgMSwgMSwgMiwgMl0sXG4gICAgWzAsIDAsIDAsIDEsIDEsIDEsIDIsIDIsIDJdLFxuICAgIFswLCAwLCAzLCAxLCAxLCAyLCAyLCAyLCA1XSxcbiAgICBbMywgMywgMywgMSwgNCwgNCwgMiwgNSwgNV0sXG4gICAgWzMsIDMsIDMsIDQsIDQsIDQsIDUsIDUsIDVdLFxuICAgIFszLCAzLCA2LCA0LCA0LCA3LCA1LCA1LCA1XSxcbiAgICBbNiwgNiwgNiwgNCwgNCwgNywgNywgOCwgOF0sXG4gICAgWzYsIDYsIDYsIDcsIDcsIDcsIDgsIDgsIDhdLFxuICAgIFs2LCA2LCA3LCA3LCA3LCA4LCA4LCA4LCA4XSxcbiAgXSxcbiAgLy8gVGVtcGxhdGUgMTogUGlud2hlZWwgc3ltbWV0cnlcbiAgW1xuICAgIFswLCAwLCAwLCAwLCAwLCAxLCAxLCAxLCAxXSxcbiAgICBbMCwgMCwgMiwgMiwgMCwgMSwgMSwgMSwgMV0sXG4gICAgWzAsIDIsIDIsIDIsIDIsIDIsIDEsIDMsIDNdLFxuICAgIFs0LCAyLCAyLCA1LCA1LCA1LCAzLCAzLCAzXSxcbiAgICBbNCwgNCwgNSwgNSwgNSwgNSwgNSwgMywgM10sXG4gICAgWzQsIDQsIDQsIDUsIDYsIDYsIDYsIDMsIDNdLFxuICAgIFs0LCA0LCA3LCA2LCA2LCA2LCA2LCA2LCA4XSxcbiAgICBbNCwgNywgNywgNywgNywgOCwgNiwgOCwgOF0sXG4gICAgWzcsIDcsIDcsIDcsIDgsIDgsIDgsIDgsIDhdLFxuICBdLFxuICAvLyBUZW1wbGF0ZSAyOiBJbnRlcmxvY2tpbmcgTC1ibG9ja3MgJiBjZW50ZXIgY3Jvc3NcbiAgW1xuICAgIFswLCAwLCAwLCAwLCAxLCAxLCAxLCAxLCAyXSxcbiAgICBbMCwgMCwgMCwgMSwgMSwgMSwgMiwgMiwgMl0sXG4gICAgWzAsIDAsIDMsIDMsIDEsIDEsIDIsIDIsIDJdLFxuICAgIFszLCAzLCAzLCAzLCA0LCAyLCAyLCA1LCA1XSxcbiAgICBbMywgMywgMywgNCwgNCwgNCwgNSwgNSwgNV0sXG4gICAgWzYsIDYsIDQsIDQsIDQsIDQsIDQsIDUsIDhdLFxuICAgIFs2LCA2LCA2LCA3LCA3LCA1LCA1LCA1LCA4XSxcbiAgICBbNiwgNiwgNiwgNywgNywgNywgOCwgOCwgOF0sXG4gICAgWzYsIDcsIDcsIDcsIDcsIDgsIDgsIDgsIDhdLFxuICBdLFxuXTtcbiIsICJpbXBvcnQgeyBMYW5ndWFnZSwgUHV6emxlRGF0YSwgZGlnaXRUb1N5bWJvbCB9IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHsgZ2V0QnVuZGxlIH0gZnJvbSAnLi9pMThuJztcbmltcG9ydCB7XG4gIENVQkVfRkFDRVMsXG4gIFNBTVVSQUlfU1VCR1JJRFMsXG4gIFdJTkRPV19CT1hFUyxcbiAgZ2V0UGVlcnMsXG4gIGlzQWN0aXZlQ2VsbCxcbiAgaXNTYW11cmFpT3ZlcmxhcENlbGwsXG59IGZyb20gJy4vc3Vkb2t1L3J1bGVzJztcblxuZXhwb3J0IGludGVyZmFjZSBCb2FyZFJlbmRlclN0YXRlIHtcbiAgcHV6emxlOiBQdXp6bGVEYXRhO1xuICB2YWx1ZXM6IG51bWJlcltdW107XG4gIG5vdGVzOiBTZXQ8bnVtYmVyPltdW107XG4gIHdyb25nTWFzazogYm9vbGVhbltdW107XG4gIHNlbGVjdGVkUm93OiBudW1iZXI7XG4gIHNlbGVjdGVkQ29sOiBudW1iZXI7XG4gIGhpZ2hsaWdodFNhbWVEaWdpdHM6IGJvb2xlYW47XG4gIHBhdXNlZDogYm9vbGVhbjtcbiAgbGFuZ3VhZ2U6IExhbmd1YWdlO1xufVxuXG5pbnRlcmZhY2UgQ2VsbFB1bHNlIHtcbiAgcm93OiBudW1iZXI7XG4gIGNvbDogbnVtYmVyO1xuICB0OiBudW1iZXI7IC8vIDAuLjFcbiAga2luZDogJ3BsYWNlJyB8ICdtaXN0YWtlJyB8ICdoaW50JyB8ICd1bml0Jztcbn1cblxuaW50ZXJmYWNlIFNwYXJrbGUge1xuICB4OiBudW1iZXI7XG4gIHk6IG51bWJlcjtcbiAgdng6IG51bWJlcjtcbiAgdnk6IG51bWJlcjtcbiAgc2l6ZTogbnVtYmVyO1xuICBjb2xvcjogc3RyaW5nO1xuICBsaWZlOiBudW1iZXI7XG4gIG1heExpZmU6IG51bWJlcjtcbn1cblxuY29uc3QgSklHU0FXX1BBTEVUVEUgPSBbXG4gICdyZ2JhKDI1NCwgMjQzLCAxOTksIDAuNTUpJyxcbiAgJ3JnYmEoMjE5LCAyMzQsIDI1NCwgMC41MCknLFxuICAncmdiYSgyMjAsIDI1MiwgMjMxLCAwLjU1KScsXG4gICdyZ2JhKDI1MiwgMjMxLCAyNDMsIDAuNTIpJyxcbiAgJ3JnYmEoMjM3LCAyMzMsIDI1NCwgMC41NSknLFxuICAncmdiYSgyNTUsIDIzNywgMjEzLCAwLjU1KScsXG4gICdyZ2JhKDIwNywgMjUwLCAyNTQsIDAuNTUpJyxcbiAgJ3JnYmEoMjQxLCAyNDUsIDI0OSwgMC43MiknLFxuICAncmdiYSgyMzYsIDI1MiwgMjAzLCAwLjU1KScsXG5dO1xuXG5leHBvcnQgY2xhc3MgQm9hcmRDYW52YXMge1xuICBwcml2YXRlIGNhbnZhczogSFRNTENhbnZhc0VsZW1lbnQ7XG4gIHByaXZhdGUgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQ7XG4gIHByaXZhdGUgb25TZWxlY3RDZWxsOiAocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKSA9PiB2b2lkO1xuICBwcml2YXRlIG9uWm9vbUNoYW5nZT86ICh6b29tOiBudW1iZXIpID0+IHZvaWQ7XG5cbiAgcHJpdmF0ZSBjc3NXaWR0aCA9IDM2MDtcbiAgcHJpdmF0ZSBjc3NIZWlnaHQgPSAzNjA7XG4gIHByaXZhdGUgZHByID0gMTtcbiAgcHJpdmF0ZSBwdWxzZXM6IENlbGxQdWxzZVtdID0gW107XG4gIHByaXZhdGUgc3BhcmtsZXM6IFNwYXJrbGVbXSA9IFtdO1xuICBwcml2YXRlIGNhZ2VJZEdyaWQ6IG51bWJlcltdW10gfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBsYXN0UHV6emxlUmVmOiBQdXp6bGVEYXRhIHwgbnVsbCA9IG51bGw7XG5cbiAgLy8gUGFuICYgem9vbSAodXNlZCBwcmltYXJpbHkgZm9yIFNhbXVyYWkgMjF4MjEpXG4gIHByaXZhdGUgem9vbSA9IDE7XG4gIHByaXZhdGUgcGFuWCA9IDA7XG4gIHByaXZhdGUgcGFuWSA9IDA7XG4gIHByaXZhdGUgZHJhZ2dpbmcgPSBmYWxzZTtcbiAgcHJpdmF0ZSBkcmFnTW92ZWQgPSBmYWxzZTtcbiAgcHJpdmF0ZSBkcmFnU3RhcnRYID0gMDtcbiAgcHJpdmF0ZSBkcmFnU3RhcnRZID0gMDtcbiAgcHJpdmF0ZSBwYW5TdGFydFggPSAwO1xuICBwcml2YXRlIHBhblN0YXJ0WSA9IDA7XG5cbiAgY29uc3RydWN0b3IoXG4gICAgY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudCxcbiAgICBvblNlbGVjdENlbGw6IChyb3c6IG51bWJlciwgY29sOiBudW1iZXIpID0+IHZvaWQsXG4gICAgb25ab29tQ2hhbmdlPzogKHpvb206IG51bWJlcikgPT4gdm9pZFxuICApIHtcbiAgICB0aGlzLmNhbnZhcyA9IGNhbnZhcztcbiAgICBjb25zdCBjdHggPSBjYW52YXMuZ2V0Q29udGV4dCgnMmQnKTtcbiAgICBpZiAoIWN0eCkgdGhyb3cgbmV3IEVycm9yKCdDb3VsZCBub3QgaW5pdGlhbGl6ZSAyRCBjb250ZXh0Jyk7XG4gICAgdGhpcy5jdHggPSBjdHg7XG4gICAgdGhpcy5vblNlbGVjdENlbGwgPSBvblNlbGVjdENlbGw7XG4gICAgdGhpcy5vblpvb21DaGFuZ2UgPSBvblpvb21DaGFuZ2U7XG5cbiAgICB0aGlzLmNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIHRoaXMuaGFuZGxlUG9pbnRlckRvd24pO1xuICAgIHRoaXMuY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJtb3ZlJywgdGhpcy5oYW5kbGVQb2ludGVyTW92ZSk7XG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcnVwJywgdGhpcy5oYW5kbGVQb2ludGVyVXApO1xuICAgIHRoaXMuY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJjYW5jZWwnLCB0aGlzLmhhbmRsZVBvaW50ZXJVcCk7XG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcignd2hlZWwnLCB0aGlzLmhhbmRsZVdoZWVsLCB7IHBhc3NpdmU6IGZhbHNlIH0pO1xuICB9XG5cbiAgcHVibGljIGRlc3Ryb3koKTogdm9pZCB7XG4gICAgdGhpcy5jYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCB0aGlzLmhhbmRsZVBvaW50ZXJEb3duKTtcbiAgICB0aGlzLmNhbnZhcy5yZW1vdmVFdmVudExpc3RlbmVyKCdwb2ludGVybW92ZScsIHRoaXMuaGFuZGxlUG9pbnRlck1vdmUpO1xuICAgIHRoaXMuY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJ1cCcsIHRoaXMuaGFuZGxlUG9pbnRlclVwKTtcbiAgICB0aGlzLmNhbnZhcy5yZW1vdmVFdmVudExpc3RlbmVyKCdwb2ludGVyY2FuY2VsJywgdGhpcy5oYW5kbGVQb2ludGVyVXApO1xuICAgIHRoaXMuY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3doZWVsJywgdGhpcy5oYW5kbGVXaGVlbCk7XG4gIH1cblxuICBwdWJsaWMgcmVzaXplKHRhcmdldFc6IG51bWJlciwgdGFyZ2V0SDogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3QgdyA9IE1hdGgubWF4KDIwMCwgTWF0aC5mbG9vcih0YXJnZXRXKSk7XG4gICAgY29uc3QgaCA9IE1hdGgubWF4KDE4MCwgTWF0aC5mbG9vcih0YXJnZXRIKSk7XG4gICAgY29uc3QgZHByID0gTWF0aC5taW4od2luZG93LmRldmljZVBpeGVsUmF0aW8gfHwgMSwgMik7XG4gICAgaWYgKHRoaXMuY3NzV2lkdGggPT09IHcgJiYgdGhpcy5jc3NIZWlnaHQgPT09IGggJiYgdGhpcy5kcHIgPT09IGRwcikgcmV0dXJuO1xuICAgIHRoaXMuY3NzV2lkdGggPSB3O1xuICAgIHRoaXMuY3NzSGVpZ2h0ID0gaDtcbiAgICB0aGlzLmRwciA9IGRwcjtcbiAgICB0aGlzLmNhbnZhcy5zdHlsZS53aWR0aCA9IGAke3d9cHhgO1xuICAgIHRoaXMuY2FudmFzLnN0eWxlLmhlaWdodCA9IGAke2h9cHhgO1xuICAgIHRoaXMuY2FudmFzLndpZHRoID0gTWF0aC5yb3VuZCh3ICogZHByKTtcbiAgICB0aGlzLmNhbnZhcy5oZWlnaHQgPSBNYXRoLnJvdW5kKGggKiBkcHIpO1xuICAgIHRoaXMuY2xhbXBQYW4oKTtcbiAgfVxuXG4gIHB1YmxpYyByZXNldFZpZXcoKTogdm9pZCB7XG4gICAgdGhpcy56b29tID0gMTtcbiAgICB0aGlzLnBhblggPSAwO1xuICAgIHRoaXMucGFuWSA9IDA7XG4gICAgdGhpcy5vblpvb21DaGFuZ2U/Lih0aGlzLnpvb20pO1xuICB9XG5cbiAgcHVibGljIHNldFpvb20obmV4dFpvb206IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IGNsYW1wZWQgPSBNYXRoLm1heCgxLCBNYXRoLm1pbigyLjYsIE1hdGgucm91bmQobmV4dFpvb20gKiAxMDApIC8gMTAwKSk7XG4gICAgaWYgKGNsYW1wZWQgPT09IHRoaXMuem9vbSkgcmV0dXJuO1xuICAgIHRoaXMuem9vbSA9IGNsYW1wZWQ7XG4gICAgdGhpcy5jbGFtcFBhbigpO1xuICAgIHRoaXMub25ab29tQ2hhbmdlPy4odGhpcy56b29tKTtcbiAgfVxuXG4gIHB1YmxpYyB6b29tSW4oKTogdm9pZCB7XG4gICAgdGhpcy5zZXRab29tKHRoaXMuem9vbSArIDAuNCk7XG4gIH1cblxuICBwdWJsaWMgem9vbU91dCgpOiB2b2lkIHtcbiAgICB0aGlzLnNldFpvb20odGhpcy56b29tIC0gMC40KTtcbiAgfVxuXG4gIHB1YmxpYyBnZXRab29tKCk6IG51bWJlciB7XG4gICAgcmV0dXJuIHRoaXMuem9vbTtcbiAgfVxuXG4gIHByaXZhdGUgY2xhbXBQYW4oKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuem9vbSA8PSAxLjAwMSkge1xuICAgICAgdGhpcy5wYW5YID0gMDtcbiAgICAgIHRoaXMucGFuWSA9IDA7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IG1heFBhblggPSAodGhpcy5jc3NXaWR0aCAqICh0aGlzLnpvb20gLSAxKSkgLyAyO1xuICAgIGNvbnN0IG1heFBhblkgPSAodGhpcy5jc3NIZWlnaHQgKiAodGhpcy56b29tIC0gMSkpIC8gMjtcbiAgICB0aGlzLnBhblggPSBNYXRoLm1heCgtbWF4UGFuWCwgTWF0aC5taW4obWF4UGFuWCwgdGhpcy5wYW5YKSk7XG4gICAgdGhpcy5wYW5ZID0gTWF0aC5tYXgoLW1heFBhblksIE1hdGgubWluKG1heFBhblksIHRoaXMucGFuWSkpO1xuICB9XG5cbiAgcHVibGljIHRyaWdnZXJQdWxzZShcbiAgICByb3c6IG51bWJlcixcbiAgICBjb2w6IG51bWJlcixcbiAgICBraW5kOiAncGxhY2UnIHwgJ21pc3Rha2UnIHwgJ2hpbnQnIHwgJ3VuaXQnXG4gICk6IHZvaWQge1xuICAgIHRoaXMucHVsc2VzLnB1c2goeyByb3csIGNvbCwgdDogMCwga2luZCB9KTtcbiAgfVxuXG4gIHB1YmxpYyB0cmlnZ2VyVmljdG9yeUJ1cnN0KCk6IHZvaWQge1xuICAgIGNvbnN0IGNvbG9ycyA9IFsnIzJFNThCOCcsICcjM0I4MkY2JywgJyM2MEE1RkEnLCAnIzEwQjk4MScsICcjRjU5RTBCJ107XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCA0MjsgaSsrKSB7XG4gICAgICBjb25zdCBhbmdsZSA9IChNYXRoLlBJICogMiAqIGkpIC8gNDIgKyBNYXRoLnJhbmRvbSgpICogMC4yNTtcbiAgICAgIGNvbnN0IHNwZWVkID0gNzAgKyBNYXRoLnJhbmRvbSgpICogMTYwO1xuICAgICAgdGhpcy5zcGFya2xlcy5wdXNoKHtcbiAgICAgICAgeDogdGhpcy5jc3NXaWR0aCAqIDAuNSxcbiAgICAgICAgeTogdGhpcy5jc3NIZWlnaHQgKiAwLjUsXG4gICAgICAgIHZ4OiBNYXRoLmNvcyhhbmdsZSkgKiBzcGVlZCxcbiAgICAgICAgdnk6IE1hdGguc2luKGFuZ2xlKSAqIHNwZWVkIC0gNDAsXG4gICAgICAgIHNpemU6IDMgKyBNYXRoLnJhbmRvbSgpICogNCxcbiAgICAgICAgY29sb3I6IGNvbG9yc1tpICUgY29sb3JzLmxlbmd0aF0sXG4gICAgICAgIGxpZmU6IDAsXG4gICAgICAgIG1heExpZmU6IDAuNzUgKyBNYXRoLnJhbmRvbSgpICogMC41LFxuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIGNsZWFyQW5pbWF0aW9ucygpOiB2b2lkIHtcbiAgICB0aGlzLnB1bHNlcyA9IFtdO1xuICAgIHRoaXMuc3BhcmtsZXMgPSBbXTtcbiAgfVxuXG4gIHB1YmxpYyB1cGRhdGUoZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIGZvciAobGV0IGkgPSB0aGlzLnB1bHNlcy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgY29uc3QgcCA9IHRoaXMucHVsc2VzW2ldO1xuICAgICAgY29uc3Qgc3BlZWQgPSBwLmtpbmQgPT09ICd1bml0JyA/IDIuNCA6IDMuMjtcbiAgICAgIHAudCArPSBkdCAqIHNwZWVkO1xuICAgICAgaWYgKHAudCA+PSAxKSB0aGlzLnB1bHNlcy5zcGxpY2UoaSwgMSk7XG4gICAgfVxuXG4gICAgZm9yIChsZXQgaSA9IHRoaXMuc3BhcmtsZXMubGVuZ3RoIC0gMTsgaSA+PSAwOyBpLS0pIHtcbiAgICAgIGNvbnN0IHMgPSB0aGlzLnNwYXJrbGVzW2ldO1xuICAgICAgcy5saWZlICs9IGR0O1xuICAgICAgcy54ICs9IHMudnggKiBkdDtcbiAgICAgIHMueSArPSBzLnZ5ICogZHQ7XG4gICAgICBzLnZ5ICs9IDI2MCAqIGR0O1xuICAgICAgaWYgKHMubGlmZSA+PSBzLm1heExpZmUpIHRoaXMuc3BhcmtsZXMuc3BsaWNlKGksIDEpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgY29tcHV0ZUxheW91dChwdXp6bGU6IFB1enpsZURhdGEpOiB7XG4gICAgb3JpZ2luWDogbnVtYmVyO1xuICAgIG9yaWdpblk6IG51bWJlcjtcbiAgICBjZWxsOiBudW1iZXI7XG4gICAgYm9hcmRXOiBudW1iZXI7XG4gICAgYm9hcmRIOiBudW1iZXI7XG4gIH0ge1xuICAgIGNvbnN0IGlzU2t5ID0gcHV6emxlLnZhcmlhbnQgPT09ICdza3lzY3JhcGVyJztcbiAgICBjb25zdCBpc0N1YmUgPSBwdXp6bGUudmFyaWFudCA9PT0gJ2N1YmVuZXQnO1xuICAgIGNvbnN0IG1hcmdpbkNlbGxzID0gaXNTa3kgPyAwLjkyIDogaXNDdWJlID8gMC41MiA6IDA7XG4gICAgY29uc3QgcGFkID0gNDtcbiAgICBjb25zdCBlZmZDb2xzID0gcHV6emxlLmNvbHMgKyBtYXJnaW5DZWxscyAqIDI7XG4gICAgY29uc3QgZWZmUm93cyA9IHB1enpsZS5yb3dzICsgbWFyZ2luQ2VsbHMgKiAyO1xuICAgIGNvbnN0IGNlbGwgPSBNYXRoLm1pbihcbiAgICAgICh0aGlzLmNzc1dpZHRoIC0gcGFkICogMikgLyBlZmZDb2xzLFxuICAgICAgKHRoaXMuY3NzSGVpZ2h0IC0gcGFkICogMikgLyBlZmZSb3dzXG4gICAgKTtcbiAgICBjb25zdCBib2FyZFcgPSBjZWxsICogcHV6emxlLmNvbHM7XG4gICAgY29uc3QgYm9hcmRIID0gY2VsbCAqIHB1enpsZS5yb3dzO1xuICAgIGNvbnN0IG9yaWdpblggPSAodGhpcy5jc3NXaWR0aCAtIGJvYXJkVykgLyAyO1xuICAgIGNvbnN0IG9yaWdpblkgPSAodGhpcy5jc3NIZWlnaHQgLSBib2FyZEgpIC8gMjtcbiAgICByZXR1cm4geyBvcmlnaW5YLCBvcmlnaW5ZLCBjZWxsLCBib2FyZFcsIGJvYXJkSCB9O1xuICB9XG5cbiAgcHJpdmF0ZSBzY3JlZW5Ub0JvYXJkKGNsaWVudFg6IG51bWJlciwgY2xpZW50WTogbnVtYmVyKTogeyB4OiBudW1iZXI7IHk6IG51bWJlciB9IHtcbiAgICBjb25zdCByZWN0ID0gdGhpcy5jYW52YXMuZ2V0Qm91bmRpbmdDbGllbnRSZWN0KCk7XG4gICAgY29uc3Qgc3ggPSBjbGllbnRYIC0gcmVjdC5sZWZ0O1xuICAgIGNvbnN0IHN5ID0gY2xpZW50WSAtIHJlY3QudG9wO1xuICAgIGNvbnN0IGN4ID0gdGhpcy5jc3NXaWR0aCAvIDI7XG4gICAgY29uc3QgY3kgPSB0aGlzLmNzc0hlaWdodCAvIDI7XG4gICAgY29uc3QgYnggPSAoc3ggLSBjeCAtIHRoaXMucGFuWCkgLyB0aGlzLnpvb20gKyBjeDtcbiAgICBjb25zdCBieSA9IChzeSAtIGN5IC0gdGhpcy5wYW5ZKSAvIHRoaXMuem9vbSArIGN5O1xuICAgIHJldHVybiB7IHg6IGJ4LCB5OiBieSB9O1xuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVQb2ludGVyRG93biA9IChldjogUG9pbnRlckV2ZW50KTogdm9pZCA9PiB7XG4gICAgaWYgKCF0aGlzLmxhc3RQdXp6bGVSZWYpIHJldHVybjtcbiAgICBpZiAodGhpcy5sYXN0UHV6emxlUmVmLnZhcmlhbnQgPT09ICdzYW11cmFpJyAmJiB0aGlzLnpvb20gPiAxLjAxKSB7XG4gICAgICB0aGlzLmRyYWdnaW5nID0gdHJ1ZTtcbiAgICAgIHRoaXMuZHJhZ01vdmVkID0gZmFsc2U7XG4gICAgICB0aGlzLmRyYWdTdGFydFggPSBldi5jbGllbnRYO1xuICAgICAgdGhpcy5kcmFnU3RhcnRZID0gZXYuY2xpZW50WTtcbiAgICAgIHRoaXMucGFuU3RhcnRYID0gdGhpcy5wYW5YO1xuICAgICAgdGhpcy5wYW5TdGFydFkgPSB0aGlzLnBhblk7XG4gICAgICB0cnkge1xuICAgICAgICB0aGlzLmNhbnZhcy5zZXRQb2ludGVyQ2FwdHVyZShldi5wb2ludGVySWQpO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIC8vIElnbm9yZSBjYXB0dXJlIGZhaWx1cmVzXG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHRoaXMuc2VsZWN0Q2VsbEF0UG9pbnRlcihldi5jbGllbnRYLCBldi5jbGllbnRZKTtcbiAgfTtcblxuICBwcml2YXRlIGhhbmRsZVBvaW50ZXJNb3ZlID0gKGV2OiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZHJhZ2dpbmcpIHJldHVybjtcbiAgICBjb25zdCBkeCA9IGV2LmNsaWVudFggLSB0aGlzLmRyYWdTdGFydFg7XG4gICAgY29uc3QgZHkgPSBldi5jbGllbnRZIC0gdGhpcy5kcmFnU3RhcnRZO1xuICAgIGlmIChNYXRoLmh5cG90KGR4LCBkeSkgPiA2KSB7XG4gICAgICB0aGlzLmRyYWdNb3ZlZCA9IHRydWU7XG4gICAgfVxuICAgIGlmICh0aGlzLmRyYWdNb3ZlZCkge1xuICAgICAgdGhpcy5wYW5YID0gdGhpcy5wYW5TdGFydFggKyBkeDtcbiAgICAgIHRoaXMucGFuWSA9IHRoaXMucGFuU3RhcnRZICsgZHk7XG4gICAgICB0aGlzLmNsYW1wUGFuKCk7XG4gICAgfVxuICB9O1xuXG4gIHByaXZhdGUgaGFuZGxlUG9pbnRlclVwID0gKGV2OiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZHJhZ2dpbmcpIHJldHVybjtcbiAgICBjb25zdCB3YXNUYXAgPSAhdGhpcy5kcmFnTW92ZWQ7XG4gICAgdGhpcy5kcmFnZ2luZyA9IGZhbHNlO1xuICAgIHRoaXMuZHJhZ01vdmVkID0gZmFsc2U7XG4gICAgdHJ5IHtcbiAgICAgIHRoaXMuY2FudmFzLnJlbGVhc2VQb2ludGVyQ2FwdHVyZShldi5wb2ludGVySWQpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gSWdub3JlXG4gICAgfVxuICAgIGlmICh3YXNUYXApIHtcbiAgICAgIHRoaXMuc2VsZWN0Q2VsbEF0UG9pbnRlcihldi5jbGllbnRYLCBldi5jbGllbnRZKTtcbiAgICB9XG4gIH07XG5cbiAgcHJpdmF0ZSBoYW5kbGVXaGVlbCA9IChldjogV2hlZWxFdmVudCk6IHZvaWQgPT4ge1xuICAgIGlmICghdGhpcy5sYXN0UHV6emxlUmVmIHx8IHRoaXMubGFzdFB1enpsZVJlZi52YXJpYW50ICE9PSAnc2FtdXJhaScpIHJldHVybjtcbiAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgIGNvbnN0IGRlbHRhID0gZXYuZGVsdGFZIDwgMCA/IDAuMjUgOiAtMC4yNTtcbiAgICB0aGlzLnNldFpvb20odGhpcy56b29tICsgZGVsdGEpO1xuICB9O1xuXG4gIHByaXZhdGUgc2VsZWN0Q2VsbEF0UG9pbnRlcihjbGllbnRYOiBudW1iZXIsIGNsaWVudFk6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IHB1enpsZSA9IHRoaXMubGFzdFB1enpsZVJlZjtcbiAgICBpZiAoIXB1enpsZSkgcmV0dXJuO1xuICAgIGNvbnN0IHsgeCwgeSB9ID0gdGhpcy5zY3JlZW5Ub0JvYXJkKGNsaWVudFgsIGNsaWVudFkpO1xuICAgIGNvbnN0IHsgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCB9ID0gdGhpcy5jb21wdXRlTGF5b3V0KHB1enpsZSk7XG4gICAgY29uc3QgY29sID0gTWF0aC5mbG9vcigoeCAtIG9yaWdpblgpIC8gY2VsbCk7XG4gICAgY29uc3Qgcm93ID0gTWF0aC5mbG9vcigoeSAtIG9yaWdpblkpIC8gY2VsbCk7XG4gICAgaWYgKGlzQWN0aXZlQ2VsbChwdXp6bGUsIHJvdywgY29sKSkge1xuICAgICAgdGhpcy5vblNlbGVjdENlbGwocm93LCBjb2wpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgZW5zdXJlQ2FnZUxvb2t1cChwdXp6bGU6IFB1enpsZURhdGEpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5sYXN0UHV6emxlUmVmID09PSBwdXp6bGUpIHJldHVybjtcbiAgICB0aGlzLmxhc3RQdXp6bGVSZWYgPSBwdXp6bGU7XG4gICAgaWYgKHB1enpsZS52YXJpYW50ICE9PSAnc2FtdXJhaScpIHtcbiAgICAgIHRoaXMuem9vbSA9IDE7XG4gICAgICB0aGlzLnBhblggPSAwO1xuICAgICAgdGhpcy5wYW5ZID0gMDtcbiAgICB9XG4gICAgaWYgKHB1enpsZS52YXJpYW50ID09PSAna2lsbGVyJyAmJiBwdXp6bGUuY2FnZXMpIHtcbiAgICAgIGNvbnN0IGdyaWQgPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBwdXp6bGUucm93cyB9LCAoKSA9PlxuICAgICAgICBuZXcgQXJyYXk8bnVtYmVyPihwdXp6bGUuY29scykuZmlsbCgtMSlcbiAgICAgICk7XG4gICAgICBmb3IgKGNvbnN0IGNhZ2Ugb2YgcHV6emxlLmNhZ2VzKSB7XG4gICAgICAgIGZvciAoY29uc3QgW3IsIGNdIG9mIGNhZ2UuY2VsbHMpIHtcbiAgICAgICAgICBncmlkW3JdW2NdID0gY2FnZS5pZDtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgdGhpcy5jYWdlSWRHcmlkID0gZ3JpZDtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5jYWdlSWRHcmlkID0gbnVsbDtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgcmVuZGVyKHN0YXRlOiBCb2FyZFJlbmRlclN0YXRlKTogdm9pZCB7XG4gICAgY29uc3QgeyBwdXp6bGUsIHZhbHVlcywgbm90ZXMsIHdyb25nTWFzaywgc2VsZWN0ZWRSb3csIHNlbGVjdGVkQ29sLCBsYW5ndWFnZSB9ID0gc3RhdGU7XG4gICAgdGhpcy5lbnN1cmVDYWdlTG9va3VwKHB1enpsZSk7XG5cbiAgICBjb25zdCBjdHggPSB0aGlzLmN0eDtcbiAgICBjb25zdCBidW5kbGUgPSBnZXRCdW5kbGUobGFuZ3VhZ2UpO1xuICAgIGNvbnN0IHsgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCwgYm9hcmRXLCBib2FyZEggfSA9IHRoaXMuY29tcHV0ZUxheW91dChwdXp6bGUpO1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguc2NhbGUodGhpcy5kcHIsIHRoaXMuZHByKTtcblxuICAgIC8vIEJhc2UgY3Jpc3Agd2hpdGUgY2FyZCBmaWxsXG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjRkZGRkZGJztcbiAgICBjdHguZmlsbFJlY3QoMCwgMCwgdGhpcy5jc3NXaWR0aCwgdGhpcy5jc3NIZWlnaHQpO1xuXG4gICAgaWYgKHN0YXRlLnBhdXNlZCkge1xuICAgICAgY3R4LmZpbGxTdHlsZSA9ICcjRjhGQUZDJztcbiAgICAgIGN0eC5maWxsUmVjdCg0LCA0LCB0aGlzLmNzc1dpZHRoIC0gOCwgdGhpcy5jc3NIZWlnaHQgLSA4KTtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjMzM0MTU1JztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAyO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoNCwgNCwgdGhpcy5jc3NXaWR0aCAtIDgsIHRoaXMuY3NzSGVpZ2h0IC0gOCk7XG5cbiAgICAgIGN0eC5maWxsU3R5bGUgPSAnIzY0NzQ4Qic7XG4gICAgICBjdHguZm9udCA9IGA2MDAgJHtNYXRoLnJvdW5kKE1hdGgubWluKHRoaXMuY3NzV2lkdGgsIHRoaXMuY3NzSGVpZ2h0KSAqIDAuMDY1KX1weCBcIlZhcmVsYVJvdW5kXCIsIHNhbnMtc2VyaWZgO1xuICAgICAgY3R4LnRleHRBbGlnbiA9ICdjZW50ZXInO1xuICAgICAgY3R4LnRleHRCYXNlbGluZSA9ICdtaWRkbGUnO1xuICAgICAgY3R4LmZpbGxUZXh0KGJ1bmRsZS5wYXVzZWRPdmVybGF5LCB0aGlzLmNzc1dpZHRoIC8gMiwgdGhpcy5jc3NIZWlnaHQgLyAyKTtcbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgLy8gQXBwbHkgcGFuICYgem9vbSB0cmFuc2Zvcm0gYXJvdW5kIGNhbnZhcyBjZW50ZXJcbiAgICBjdHguc2F2ZSgpO1xuICAgIGlmICh0aGlzLnpvb20gIT09IDEgfHwgdGhpcy5wYW5YICE9PSAwIHx8IHRoaXMucGFuWSAhPT0gMCkge1xuICAgICAgY3R4LnRyYW5zbGF0ZSh0aGlzLmNzc1dpZHRoIC8gMiArIHRoaXMucGFuWCwgdGhpcy5jc3NIZWlnaHQgLyAyICsgdGhpcy5wYW5ZKTtcbiAgICAgIGN0eC5zY2FsZSh0aGlzLnpvb20sIHRoaXMuem9vbSk7XG4gICAgICBjdHgudHJhbnNsYXRlKC10aGlzLmNzc1dpZHRoIC8gMiwgLXRoaXMuY3NzSGVpZ2h0IC8gMik7XG4gICAgfVxuXG4gICAgLy8gQnVpbGQgcGVlciBsb29rdXAgc2V0IGZvciBzZWxlY3RlZCBjZWxsXG4gICAgY29uc3QgcGVlcktleXMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgICBpZiAoc2VsZWN0ZWRSb3cgPj0gMCAmJiBzZWxlY3RlZENvbCA+PSAwICYmIGlzQWN0aXZlQ2VsbChwdXp6bGUsIHNlbGVjdGVkUm93LCBzZWxlY3RlZENvbCkpIHtcbiAgICAgIGZvciAoY29uc3QgW3ByLCBwY10gb2YgZ2V0UGVlcnMocHV6emxlLCBzZWxlY3RlZFJvdywgc2VsZWN0ZWRDb2wpKSB7XG4gICAgICAgIHBlZXJLZXlzLmFkZChgJHtwcn0sJHtwY31gKTtcbiAgICAgIH1cbiAgICB9XG4gICAgY29uc3Qgc2VsVmFsID1cbiAgICAgIHNlbGVjdGVkUm93ID49IDAgJiYgc2VsZWN0ZWRDb2wgPj0gMCAmJiBpc0FjdGl2ZUNlbGwocHV6emxlLCBzZWxlY3RlZFJvdywgc2VsZWN0ZWRDb2wpXG4gICAgICAgID8gdmFsdWVzW3NlbGVjdGVkUm93XVtzZWxlY3RlZENvbF1cbiAgICAgICAgOiAwO1xuXG4gICAgLy8gMS4gQ2VsbCBiYWNrZ3JvdW5kIGZpbGxzXG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBwdXp6bGUucm93czsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHB1enpsZS5jb2xzOyBjKyspIHtcbiAgICAgICAgaWYgKCFpc0FjdGl2ZUNlbGwocHV6emxlLCByLCBjKSkgY29udGludWU7XG4gICAgICAgIGNvbnN0IHggPSBvcmlnaW5YICsgYyAqIGNlbGw7XG4gICAgICAgIGNvbnN0IHkgPSBvcmlnaW5ZICsgciAqIGNlbGw7XG5cbiAgICAgICAgLy8gVmFyaWFudCBiYXNlIHRpbnRzXG4gICAgICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2ppZ3NhdycgJiYgcHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSBKSUdTQVdfUEFMRVRURVtwdXp6bGUucmVnaW9uTWFwW3JdW2NdICUgSklHU0FXX1BBTEVUVEUubGVuZ3RoXTtcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH0gZWxzZSBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdkaWFnb25hbCcgJiYgKHIgPT09IGMgfHwgciArIGMgPT09IHB1enpsZS5zaXplIC0gMSkpIHtcbiAgICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNGMkY2RkYnO1xuICAgICAgICAgIGN0eC5maWxsUmVjdCh4LCB5LCBjZWxsLCBjZWxsKTtcbiAgICAgICAgfSBlbHNlIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknICYmIGlzU2FtdXJhaU92ZXJsYXBDZWxsKHIsIGMpKSB7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICcjRkZGQkVCJztcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH0gZWxzZSBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdjdWJlbmV0Jykge1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSAnI0Y4RkFGQyc7XG4gICAgICAgICAgY3R4LmZpbGxSZWN0KHgsIHksIGNlbGwsIGNlbGwpO1xuICAgICAgICB9XG5cbiAgICAgICAgLy8gV2luZG93IChIeXBlcikgNCBzaGFkZWQgM3gzIGJveGVzXG4gICAgICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3dpbmRvdycpIHtcbiAgICAgICAgICBjb25zdCBpbldpbiA9IFdJTkRPV19CT1hFUy5zb21lKFxuICAgICAgICAgICAgKHcpID0+IHIgPj0gdy5yMCAmJiByIDwgdy5yMCArIDMgJiYgYyA+PSB3LmMwICYmIGMgPCB3LmMwICsgM1xuICAgICAgICAgICk7XG4gICAgICAgICAgaWYgKGluV2luKSB7XG4gICAgICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNFRUYyRkYnO1xuICAgICAgICAgICAgY3R4LmZpbGxSZWN0KHgsIHksIGNlbGwsIGNlbGwpO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuXG4gICAgICAgIGNvbnN0IGlzU2VsZWN0ZWQgPSByID09PSBzZWxlY3RlZFJvdyAmJiBjID09PSBzZWxlY3RlZENvbDtcbiAgICAgICAgY29uc3QgaXNQZWVyID0gcGVlcktleXMuaGFzKGAke3J9LCR7Y31gKTtcbiAgICAgICAgY29uc3QgaXNTYW1lRGlnaXQgPVxuICAgICAgICAgIHN0YXRlLmhpZ2hsaWdodFNhbWVEaWdpdHMgJiZcbiAgICAgICAgICBzZWxWYWwgPiAwICYmXG4gICAgICAgICAgdmFsdWVzW3JdW2NdID09PSBzZWxWYWwgJiZcbiAgICAgICAgICAhaXNTZWxlY3RlZDtcbiAgICAgICAgY29uc3QgaXNXcm9uZyA9IHdyb25nTWFza1tyXVtjXTtcblxuICAgICAgICBpZiAoaXNQZWVyKSB7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDIxOSwgMjM0LCAyNTQsIDAuNzIpJztcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGlzU2FtZURpZ2l0KSB7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICcjQzdFMEZDJztcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGlzU2VsZWN0ZWQpIHtcbiAgICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNBOUQ2RkYnO1xuICAgICAgICAgIGN0eC5maWxsUmVjdCh4LCB5LCBjZWxsLCBjZWxsKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoaXNXcm9uZykge1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSBpc1NlbGVjdGVkID8gJyNGQ0E1QTUnIDogJyNGRUUyRTInO1xuICAgICAgICAgIGN0eC5maWxsUmVjdCh4LCB5LCBjZWxsLCBjZWxsKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIDIuIFVuaXQgJiBjZWxsIHB1bHNlIG92ZXJsYXlzXG4gICAgZm9yIChjb25zdCBwIG9mIHRoaXMucHVsc2VzKSB7XG4gICAgICBpZiAoIWlzQWN0aXZlQ2VsbChwdXp6bGUsIHAucm93LCBwLmNvbCkpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgeCA9IG9yaWdpblggKyBwLmNvbCAqIGNlbGw7XG4gICAgICBjb25zdCB5ID0gb3JpZ2luWSArIHAucm93ICogY2VsbDtcbiAgICAgIGNvbnN0IGFscGhhID0gKDEgLSBwLnQpICogKHAua2luZCA9PT0gJ3VuaXQnID8gMC4zNSA6IDAuNDUpO1xuICAgICAgaWYgKHAua2luZCA9PT0gJ21pc3Rha2UnKSB7XG4gICAgICAgIGN0eC5maWxsU3R5bGUgPSBgcmdiYSgyMzksIDY4LCA2OCwgJHthbHBoYX0pYDtcbiAgICAgIH0gZWxzZSBpZiAocC5raW5kID09PSAnaGludCcpIHtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGByZ2JhKDE2LCAxODUsIDEyOSwgJHthbHBoYX0pYDtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGN0eC5maWxsU3R5bGUgPSBgcmdiYSg1OSwgMTMwLCAyNDYsICR7YWxwaGF9KWA7XG4gICAgICB9XG4gICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgfVxuXG4gICAgLy8gMy4gVmFyaWFudCB1bmRlci1kaWdpdCBvdmVybGF5czogT2RkLUV2ZW4sIERpYWdvbmFsLCBXaW5kb3cgZnJhbWVzLCBBcnJvd3NcbiAgICBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdvZGRldmVuJyAmJiBwdXp6bGUub2RkRXZlbk1hcCkge1xuICAgICAgdGhpcy5yZW5kZXJPZGRFdmVuTWFya2VycyhjdHgsIHB1enpsZSwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2RpYWdvbmFsJykge1xuICAgICAgY3R4LnNhdmUoKTtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDQ2LCA4OCwgMTg0LCAwLjE4KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gMS41O1xuICAgICAgY3R4LnNldExpbmVEYXNoKFs1LCA1XSk7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBjdHgubW92ZVRvKG9yaWdpblggKyA0LCBvcmlnaW5ZICsgNCk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyBib2FyZFcgLSA0LCBvcmlnaW5ZICsgYm9hcmRIIC0gNCk7XG4gICAgICBjdHgubW92ZVRvKG9yaWdpblggKyBib2FyZFcgLSA0LCBvcmlnaW5ZICsgNCk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyA0LCBvcmlnaW5ZICsgYm9hcmRIIC0gNCk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG4gICAgICBjdHgucmVzdG9yZSgpO1xuICAgIH1cbiAgICBpZiAocHV6emxlLnZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgICBjdHguc2F2ZSgpO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoOTksIDEwMiwgMjQxLCAwLjU1KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gMS42O1xuICAgICAgZm9yIChjb25zdCB3IG9mIFdJTkRPV19CT1hFUykge1xuICAgICAgICBjdHguc3Ryb2tlUmVjdChcbiAgICAgICAgICBvcmlnaW5YICsgdy5jMCAqIGNlbGwgKyAxLjUsXG4gICAgICAgICAgb3JpZ2luWSArIHcucjAgKiBjZWxsICsgMS41LFxuICAgICAgICAgIGNlbGwgKiAzIC0gMyxcbiAgICAgICAgICBjZWxsICogMyAtIDNcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgfVxuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2Fycm93JyAmJiBwdXp6bGUuYXJyb3dzKSB7XG4gICAgICB0aGlzLnJlbmRlckFycm93cyhjdHgsIHB1enpsZSwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuXG4gICAgLy8gNC4gR3JpZCBsaW5lcyAmIHZhcmlhbnQgYm91bmRhcmllc1xuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2ppZ3NhdycgJiYgcHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgdGhpcy5yZW5kZXJKaWdzYXdHcmlkKGN0eCwgcHV6emxlLCBvcmlnaW5YLCBvcmlnaW5ZLCBjZWxsLCBib2FyZFcsIGJvYXJkSCk7XG4gICAgfSBlbHNlIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgICB0aGlzLnJlbmRlclNhbXVyYWlHcmlkKGN0eCwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfSBlbHNlIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2N1YmVuZXQnKSB7XG4gICAgICB0aGlzLnJlbmRlckN1YmVOZXRHcmlkKGN0eCwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCwgYnVuZGxlLmN1YmVGYWNlcyk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMucmVuZGVyU3RhbmRhcmRHcmlkKGN0eCwgcHV6emxlLCBvcmlnaW5YLCBvcmlnaW5ZLCBjZWxsLCBib2FyZFcsIGJvYXJkSCk7XG4gICAgfVxuXG4gICAgLy8gNS4gT3Zlci1ncmlkIHZhcmlhbnQgbWFya2VyczogS2lsbGVyIGNhZ2VzLCBDb25zZWN1dGl2ZSBiYXJzLCBTa3lzY3JhcGVyIG91dGVyIGNsdWVzXG4gICAgaWYgKHB1enpsZS52YXJpYW50ID09PSAna2lsbGVyJyAmJiBwdXp6bGUuY2FnZXMgJiYgdGhpcy5jYWdlSWRHcmlkKSB7XG4gICAgICB0aGlzLnJlbmRlcktpbGxlckNhZ2VzKGN0eCwgcHV6emxlLCB2YWx1ZXMsIG9yaWdpblgsIG9yaWdpblksIGNlbGwpO1xuICAgIH1cbiAgICBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScgJiYgcHV6emxlLmNvbnNlY3V0aXZlSCAmJiBwdXp6bGUuY29uc2VjdXRpdmVWKSB7XG4gICAgICB0aGlzLnJlbmRlckNvbnNlY3V0aXZlQmFycyhjdHgsIHB1enpsZSwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NreXNjcmFwZXInICYmIHB1enpsZS5za3lzY3JhcGVycykge1xuICAgICAgdGhpcy5yZW5kZXJTa3lzY3JhcGVyQ2x1ZXMoY3R4LCBwdXp6bGUsIHZhbHVlcywgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuXG4gICAgLy8gNi4gRGlnaXRzICYgUGVuY2lsIE5vdGVzXG4gICAgY29uc3QgaXNLaWxsZXIgPSBwdXp6bGUudmFyaWFudCA9PT0gJ2tpbGxlcic7XG4gICAgY29uc3Qgc2l6ZVNjYWxlID0gaXNLaWxsZXJcbiAgICAgID8gMC41M1xuICAgICAgOiBwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknXG4gICAgICAgID8gMC42MlxuICAgICAgICA6IHB1enpsZS5tYXhEaWdpdCA8PSA2XG4gICAgICAgICAgPyAwLjYyXG4gICAgICAgICAgOiBwdXp6bGUubWF4RGlnaXQgPT09IDlcbiAgICAgICAgICAgID8gMC42XG4gICAgICAgICAgICA6IHB1enpsZS5tYXhEaWdpdCA9PT0gMTJcbiAgICAgICAgICAgICAgPyAwLjU4XG4gICAgICAgICAgICAgIDogMC41NjtcbiAgICBjb25zdCBkaWdpdEZvbnRQeCA9IE1hdGgubWF4KDgsIE1hdGgucm91bmQoY2VsbCAqIHNpemVTY2FsZSkpO1xuICAgIGNvbnN0IGtpbGxlck9mZnNldFkgPSBpc0tpbGxlciA/IGNlbGwgKiAwLjEzIDogMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgcHV6emxlLnJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBwdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgIGlmICghaXNBY3RpdmVDZWxsKHB1enpsZSwgciwgYykpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCB2YWwgPSB2YWx1ZXNbcl1bY107XG4gICAgICAgIGNvbnN0IGN4ID0gb3JpZ2luWCArIChjICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGNvbnN0IGN5ID0gb3JpZ2luWSArIChyICsgMC41KSAqIGNlbGwgKyBraWxsZXJPZmZzZXRZO1xuXG4gICAgICAgIGlmICh2YWwgPiAwKSB7XG4gICAgICAgICAgY29uc3QgaXNHaXZlbiA9IHB1enpsZS5naXZlbnNbcl1bY10gPiAwO1xuICAgICAgICAgIGNvbnN0IGlzV3JvbmcgPSB3cm9uZ01hc2tbcl1bY107XG4gICAgICAgICAgbGV0IHNoYWtlWCA9IDA7XG4gICAgICAgICAgbGV0IHNjYWxlID0gMTtcbiAgICAgICAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy5wdWxzZXMpIHtcbiAgICAgICAgICAgIGlmIChwLnJvdyA9PT0gciAmJiBwLmNvbCA9PT0gYykge1xuICAgICAgICAgICAgICBpZiAocC5raW5kID09PSAnbWlzdGFrZScpIHtcbiAgICAgICAgICAgICAgICBzaGFrZVggPSBNYXRoLnNpbihwLnQgKiBNYXRoLlBJICogNSkgKiAoMSAtIHAudCkgKiA0O1xuICAgICAgICAgICAgICB9IGVsc2UgaWYgKHAua2luZCA9PT0gJ3BsYWNlJyB8fCBwLmtpbmQgPT09ICdoaW50Jykge1xuICAgICAgICAgICAgICAgIHNjYWxlID0gMSArIE1hdGguc2luKHAudCAqIE1hdGguUEkpICogMC4xNjtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfVxuICAgICAgICAgIH1cblxuICAgICAgICAgIGN0eC5zYXZlKCk7XG4gICAgICAgICAgY3R4LnRyYW5zbGF0ZShjeCArIHNoYWtlWCwgY3kpO1xuICAgICAgICAgIGlmIChzY2FsZSAhPT0gMSkgY3R4LnNjYWxlKHNjYWxlLCBzY2FsZSk7XG4gICAgICAgICAgY3R4LmZvbnQgPSBgJHtpc0dpdmVuID8gJzYwMCcgOiAnNTAwJ30gJHtkaWdpdEZvbnRQeH1weCBcIlZhcmVsYVJvdW5kXCIsIC1hcHBsZS1zeXN0ZW0sIHNhbnMtc2VyaWZgO1xuICAgICAgICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICAgICAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGlzV3JvbmdcbiAgICAgICAgICAgID8gJyNEQzI2MjYnXG4gICAgICAgICAgICA6IGlzR2l2ZW5cbiAgICAgICAgICAgICAgPyAnIzExMTgyNydcbiAgICAgICAgICAgICAgOiAnIzJFNThCOCc7XG4gICAgICAgICAgY3R4LmZpbGxUZXh0KGRpZ2l0VG9TeW1ib2wodmFsKSwgMCwgMSk7XG4gICAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgICAgfSBlbHNlIGlmIChub3Rlc1tyXVtjXS5zaXplID4gMCkge1xuICAgICAgICAgIHRoaXMucmVuZGVyQ2VsbE5vdGVzKFxuICAgICAgICAgICAgY3R4LFxuICAgICAgICAgICAgbm90ZXNbcl1bY10sXG4gICAgICAgICAgICBvcmlnaW5YICsgYyAqIGNlbGwsXG4gICAgICAgICAgICBvcmlnaW5ZICsgciAqIGNlbGwsXG4gICAgICAgICAgICBjZWxsLFxuICAgICAgICAgICAgcHV6emxlLm1heERpZ2l0LFxuICAgICAgICAgICAgaXNLaWxsZXJcbiAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgY3R4LnJlc3RvcmUoKTsgLy8gZW5kIHBhbi96b29tXG5cbiAgICAvLyA3LiBWaWN0b3J5IHNwYXJrbGVzIChzY3JlZW4gc3BhY2UpXG4gICAgZm9yIChjb25zdCBzIG9mIHRoaXMuc3BhcmtsZXMpIHtcbiAgICAgIGNvbnN0IGFscGhhID0gTWF0aC5tYXgoMCwgMSAtIHMubGlmZSAvIHMubWF4TGlmZSk7XG4gICAgICBjdHguc2F2ZSgpO1xuICAgICAgY3R4Lmdsb2JhbEFscGhhID0gYWxwaGE7XG4gICAgICBjdHguZmlsbFN0eWxlID0gcy5jb2xvcjtcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5hcmMocy54LCBzLnksIHMuc2l6ZSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgICAgY3R4LmZpbGwoKTtcbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgfVxuXG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyU3RhbmRhcmRHcmlkKFxuICAgIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJELFxuICAgIHB1enpsZTogUHV6emxlRGF0YSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlcixcbiAgICBib2FyZFc6IG51bWJlcixcbiAgICBib2FyZEg6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBzaXplID0gcHV6emxlLnNpemU7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyNDQkQ1RTEnO1xuICAgIGN0eC5saW5lV2lkdGggPSAxO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBmb3IgKGxldCBpID0gMTsgaSA8IHNpemU7IGkrKykge1xuICAgICAgaWYgKGkgJSBwdXp6bGUuYm94Q29scyAhPT0gMCkge1xuICAgICAgICBjb25zdCB4ID0gTWF0aC5yb3VuZChvcmlnaW5YICsgaSAqIGNlbGwpICsgMC41O1xuICAgICAgICBjdHgubW92ZVRvKHgsIG9yaWdpblkpO1xuICAgICAgICBjdHgubGluZVRvKHgsIG9yaWdpblkgKyBib2FyZEgpO1xuICAgICAgfVxuICAgICAgaWYgKGkgJSBwdXp6bGUuYm94Um93cyAhPT0gMCkge1xuICAgICAgICBjb25zdCB5ID0gTWF0aC5yb3VuZChvcmlnaW5ZICsgaSAqIGNlbGwpICsgMC41O1xuICAgICAgICBjdHgubW92ZVRvKG9yaWdpblgsIHkpO1xuICAgICAgICBjdHgubGluZVRvKG9yaWdpblggKyBib2FyZFcsIHkpO1xuICAgICAgfVxuICAgIH1cbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzMzNDE1NSc7XG4gICAgY3R4LmxpbmVXaWR0aCA9IHNpemUgPj0gMTIgPyAxLjggOiAyLjE7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGZvciAobGV0IGMgPSBwdXp6bGUuYm94Q29sczsgYyA8IHNpemU7IGMgKz0gcHV6emxlLmJveENvbHMpIHtcbiAgICAgIGNvbnN0IHggPSBNYXRoLnJvdW5kKG9yaWdpblggKyBjICogY2VsbCk7XG4gICAgICBjdHgubW92ZVRvKHgsIG9yaWdpblkpO1xuICAgICAgY3R4LmxpbmVUbyh4LCBvcmlnaW5ZICsgYm9hcmRIKTtcbiAgICB9XG4gICAgZm9yIChsZXQgciA9IHB1enpsZS5ib3hSb3dzOyByIDwgc2l6ZTsgciArPSBwdXp6bGUuYm94Um93cykge1xuICAgICAgY29uc3QgeSA9IE1hdGgucm91bmQob3JpZ2luWSArIHIgKiBjZWxsKTtcbiAgICAgIGN0eC5tb3ZlVG8ob3JpZ2luWCwgeSk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyBib2FyZFcsIHkpO1xuICAgIH1cbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICBjdHguc3Ryb2tlU3R5bGUgPSBwdXp6bGUudmFyaWFudCA9PT0gJ25vbmNvbnNlY3V0aXZlJyA/ICcjNDMzOENBJyA6ICcjMUUyOTNCJztcbiAgICBjdHgubGluZVdpZHRoID0gMi40O1xuICAgIGN0eC5zdHJva2VSZWN0KG9yaWdpblgsIG9yaWdpblksIGJvYXJkVywgYm9hcmRIKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVySmlnc2F3R3JpZChcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBwdXp6bGU6IFB1enpsZURhdGEsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXIsXG4gICAgYm9hcmRXOiBudW1iZXIsXG4gICAgYm9hcmRIOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgcmVnID0gcHV6emxlLnJlZ2lvbk1hcCE7XG4gICAgY29uc3QgbiA9IHB1enpsZS5zaXplO1xuXG4gICAgLy8gVGhpbiBpbm5lciBsaW5lc1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjQ0JENUUxJztcbiAgICBjdHgubGluZVdpZHRoID0gMTtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgICAgIGNvbnN0IHggPSBvcmlnaW5YICsgYyAqIGNlbGw7XG4gICAgICAgIGNvbnN0IHkgPSBvcmlnaW5ZICsgciAqIGNlbGw7XG4gICAgICAgIGlmIChjIDwgbiAtIDEgJiYgcmVnW3JdW2NdID09PSByZWdbcl1bYyArIDFdKSB7XG4gICAgICAgICAgY29uc3QgbHggPSBNYXRoLnJvdW5kKHggKyBjZWxsKSArIDAuNTtcbiAgICAgICAgICBjdHgubW92ZVRvKGx4LCB5KTtcbiAgICAgICAgICBjdHgubGluZVRvKGx4LCB5ICsgY2VsbCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHIgPCBuIC0gMSAmJiByZWdbcl1bY10gPT09IHJlZ1tyICsgMV1bY10pIHtcbiAgICAgICAgICBjb25zdCBseSA9IE1hdGgucm91bmQoeSArIGNlbGwpICsgMC41O1xuICAgICAgICAgIGN0eC5tb3ZlVG8oeCwgbHkpO1xuICAgICAgICAgIGN0eC5saW5lVG8oeCArIGNlbGwsIGx5KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAvLyBCb2xkIGlycmVndWxhciByZWdpb24gZGl2aWRlcnNcbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzFFMjkzQic7XG4gICAgY3R4LmxpbmVXaWR0aCA9IDIuNTtcbiAgICBjdHgubGluZUNhcCA9ICdyb3VuZCc7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IG47IGMrKykge1xuICAgICAgICBjb25zdCB4ID0gb3JpZ2luWCArIGMgKiBjZWxsO1xuICAgICAgICBjb25zdCB5ID0gb3JpZ2luWSArIHIgKiBjZWxsO1xuICAgICAgICBpZiAoYyA8IG4gLSAxICYmIHJlZ1tyXVtjXSAhPT0gcmVnW3JdW2MgKyAxXSkge1xuICAgICAgICAgIGNvbnN0IGx4ID0gTWF0aC5yb3VuZCh4ICsgY2VsbCk7XG4gICAgICAgICAgY3R4Lm1vdmVUbyhseCwgeSk7XG4gICAgICAgICAgY3R4LmxpbmVUbyhseCwgeSArIGNlbGwpO1xuICAgICAgICB9XG4gICAgICAgIGlmIChyIDwgbiAtIDEgJiYgcmVnW3JdW2NdICE9PSByZWdbciArIDFdW2NdKSB7XG4gICAgICAgICAgY29uc3QgbHkgPSBNYXRoLnJvdW5kKHkgKyBjZWxsKTtcbiAgICAgICAgICBjdHgubW92ZVRvKHgsIGx5KTtcbiAgICAgICAgICBjdHgubGluZVRvKHggKyBjZWxsLCBseSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyMxRTI5M0InO1xuICAgIGN0eC5saW5lV2lkdGggPSAyLjY7XG4gICAgY3R4LnN0cm9rZVJlY3Qob3JpZ2luWCwgb3JpZ2luWSwgYm9hcmRXLCBib2FyZEgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJTYW11cmFpR3JpZChcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICAvLyBEcmF3IGVhY2ggOXg5IHN1YmdyaWQgY2xlYW5seVxuICAgIGZvciAoY29uc3Qgc2cgb2YgU0FNVVJBSV9TVUJHUklEUykge1xuICAgICAgY29uc3QgZ3ggPSBvcmlnaW5YICsgc2cuYzAgKiBjZWxsO1xuICAgICAgY29uc3QgZ3kgPSBvcmlnaW5ZICsgc2cucjAgKiBjZWxsO1xuICAgICAgY29uc3QgZ3cgPSBjZWxsICogOTtcbiAgICAgIGNvbnN0IGdoID0gY2VsbCAqIDk7XG5cbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjQ0JENUUxJztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAwLjg7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBmb3IgKGxldCBpID0gMTsgaSA8IDk7IGkrKykge1xuICAgICAgICBpZiAoaSAlIDMgIT09IDApIHtcbiAgICAgICAgICBjb25zdCB4ID0gZ3ggKyBpICogY2VsbDtcbiAgICAgICAgICBjdHgubW92ZVRvKHgsIGd5KTtcbiAgICAgICAgICBjdHgubGluZVRvKHgsIGd5ICsgZ2gpO1xuICAgICAgICAgIGNvbnN0IHkgPSBneSArIGkgKiBjZWxsO1xuICAgICAgICAgIGN0eC5tb3ZlVG8oZ3gsIHkpO1xuICAgICAgICAgIGN0eC5saW5lVG8oZ3ggKyBndywgeSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJyM0NzU1NjknO1xuICAgICAgY3R4LmxpbmVXaWR0aCA9IDEuNjtcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGZvciAobGV0IGkgPSAzOyBpIDwgOTsgaSArPSAzKSB7XG4gICAgICAgIGNvbnN0IHggPSBneCArIGkgKiBjZWxsO1xuICAgICAgICBjdHgubW92ZVRvKHgsIGd5KTtcbiAgICAgICAgY3R4LmxpbmVUbyh4LCBneSArIGdoKTtcbiAgICAgICAgY29uc3QgeSA9IGd5ICsgaSAqIGNlbGw7XG4gICAgICAgIGN0eC5tb3ZlVG8oZ3gsIHkpO1xuICAgICAgICBjdHgubGluZVRvKGd4ICsgZ3csIHkpO1xuICAgICAgfVxuICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzFFMjkzQic7XG4gICAgICBjdHgubGluZVdpZHRoID0gMi4xO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoZ3gsIGd5LCBndywgZ2gpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyQ3ViZU5ldEdyaWQoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXIsXG4gICAgZmFjZUxhYmVsczogeyBVOiBzdHJpbmc7IEw6IHN0cmluZzsgRjogc3RyaW5nOyBSOiBzdHJpbmc7IEI6IHN0cmluZzsgRDogc3RyaW5nIH1cbiAgKTogdm9pZCB7XG4gICAgLy8gVGhpbiBpbm5lciBsaW5lcyAmIGJvbGQgZmFjZSBvdXRsaW5lc1xuICAgIGZvciAoY29uc3QgZiBvZiBDVUJFX0ZBQ0VTKSB7XG4gICAgICBjb25zdCBmeCA9IG9yaWdpblggKyBmLmMwICogY2VsbDtcbiAgICAgIGNvbnN0IGZ5ID0gb3JpZ2luWSArIGYucjAgKiBjZWxsO1xuICAgICAgY29uc3QgZncgPSBjZWxsICogMztcbiAgICAgIGNvbnN0IGZoID0gY2VsbCAqIDM7XG5cbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjQ0JENUUxJztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAxO1xuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgZm9yIChsZXQgaSA9IDE7IGkgPCAzOyBpKyspIHtcbiAgICAgICAgY3R4Lm1vdmVUbyhmeCArIGkgKiBjZWxsLCBmeSk7XG4gICAgICAgIGN0eC5saW5lVG8oZnggKyBpICogY2VsbCwgZnkgKyBmaCk7XG4gICAgICAgIGN0eC5tb3ZlVG8oZngsIGZ5ICsgaSAqIGNlbGwpO1xuICAgICAgICBjdHgubGluZVRvKGZ4ICsgZncsIGZ5ICsgaSAqIGNlbGwpO1xuICAgICAgfVxuICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzFFMjkzQic7XG4gICAgICBjdHgubGluZVdpZHRoID0gMi4yO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoZngsIGZ5LCBmdywgZmgpO1xuXG4gICAgICAvLyBTdWJ0bGUgd2F0ZXJtYXJrIGZhY2UgdGFnIGluIHRvcC1yaWdodCBjb3JuZXIgb2YgdGhlIGZhY2VcbiAgICAgIGNvbnN0IHRhZ1B4ID0gTWF0aC5tYXgoNywgTWF0aC5yb3VuZChjZWxsICogMC4yNCkpO1xuICAgICAgY3R4LnNhdmUoKTtcbiAgICAgIGN0eC5mb250ID0gYDcwMCAke3RhZ1B4fXB4IFwiVmFyZWxhUm91bmRcIiwgc2Fucy1zZXJpZmA7XG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMTAwLCAxMTYsIDEzOSwgMC41NSknO1xuICAgICAgY3R4LnRleHRBbGlnbiA9ICdyaWdodCc7XG4gICAgICBjdHgudGV4dEJhc2VsaW5lID0gJ3RvcCc7XG4gICAgICBjdHguZmlsbFRleHQoZmFjZUxhYmVsc1tmLmlkXSwgZnggKyBmdyAtIDMsIGZ5ICsgMik7XG4gICAgICBjdHgucmVzdG9yZSgpO1xuICAgIH1cblxuICAgIC8vIENvbG9yLWNvZGVkIDNEIHdyYXAtYXJvdW5kIGZvbGQgZWRnZSBiYXJzICsgcGFpciBsZXR0ZXJzIChBLi5HKVxuICAgIGNvbnN0IGVkZ2VzOiBBcnJheTx7XG4gICAgICB4MTogbnVtYmVyO1xuICAgICAgeTE6IG51bWJlcjtcbiAgICAgIHgyOiBudW1iZXI7XG4gICAgICB5MjogbnVtYmVyO1xuICAgICAgbHg6IG51bWJlcjtcbiAgICAgIGx5OiBudW1iZXI7XG4gICAgICBjb2xvcjogc3RyaW5nO1xuICAgICAgdGFnOiBzdHJpbmc7XG4gICAgfT4gPSBbXG4gICAgICAvLyBBOiBVIHRvcCA8LT4gQiB0b3BcbiAgICAgIHsgeDE6IDMsIHkxOiAwLCB4MjogNiwgeTI6IDAsIGx4OiA0LjUsIGx5OiAtMC4yNiwgY29sb3I6ICcjOEI1Q0Y2JywgdGFnOiAnQScgfSxcbiAgICAgIHsgeDE6IDksIHkxOiAzLCB4MjogMTIsIHkyOiAzLCBseDogMTAuNSwgbHk6IDIuNzQsIGNvbG9yOiAnIzhCNUNGNicsIHRhZzogJ0EnIH0sXG4gICAgICAvLyBCOiBVIGxlZnQgPC0+IEwgdG9wXG4gICAgICB7IHgxOiAzLCB5MTogMCwgeDI6IDMsIHkyOiAzLCBseDogMi43MiwgbHk6IDEuNSwgY29sb3I6ICcjMTBCOTgxJywgdGFnOiAnQicgfSxcbiAgICAgIHsgeDE6IDAsIHkxOiAzLCB4MjogMywgeTI6IDMsIGx4OiAxLjUsIGx5OiAyLjc0LCBjb2xvcjogJyMxMEI5ODEnLCB0YWc6ICdCJyB9LFxuICAgICAgLy8gQzogVSByaWdodCA8LT4gUiB0b3BcbiAgICAgIHsgeDE6IDYsIHkxOiAwLCB4MjogNiwgeTI6IDMsIGx4OiA2LjI4LCBseTogMS41LCBjb2xvcjogJyNGNTlFMEInLCB0YWc6ICdDJyB9LFxuICAgICAgeyB4MTogNiwgeTE6IDMsIHgyOiA5LCB5MjogMywgbHg6IDcuNSwgbHk6IDIuNzQsIGNvbG9yOiAnI0Y1OUUwQicsIHRhZzogJ0MnIH0sXG4gICAgICAvLyBEOiBEIGJvdHRvbSA8LT4gQiBib3R0b21cbiAgICAgIHsgeDE6IDMsIHkxOiA5LCB4MjogNiwgeTI6IDksIGx4OiA0LjUsIGx5OiA5LjI4LCBjb2xvcjogJyNGNDNGNUUnLCB0YWc6ICdEJyB9LFxuICAgICAgeyB4MTogOSwgeTE6IDYsIHgyOiAxMiwgeTI6IDYsIGx4OiAxMC41LCBseTogNi4yOCwgY29sb3I6ICcjRjQzRjVFJywgdGFnOiAnRCcgfSxcbiAgICAgIC8vIEU6IEQgbGVmdCA8LT4gTCBib3R0b21cbiAgICAgIHsgeDE6IDMsIHkxOiA2LCB4MjogMywgeTI6IDksIGx4OiAyLjcyLCBseTogNy41LCBjb2xvcjogJyMwNkI2RDQnLCB0YWc6ICdFJyB9LFxuICAgICAgeyB4MTogMCwgeTE6IDYsIHgyOiAzLCB5MjogNiwgbHg6IDEuNSwgbHk6IDYuMjgsIGNvbG9yOiAnIzA2QjZENCcsIHRhZzogJ0UnIH0sXG4gICAgICAvLyBGOiBEIHJpZ2h0IDwtPiBSIGJvdHRvbVxuICAgICAgeyB4MTogNiwgeTE6IDYsIHgyOiA2LCB5MjogOSwgbHg6IDYuMjgsIGx5OiA3LjUsIGNvbG9yOiAnI0Y5NzMxNicsIHRhZzogJ0YnIH0sXG4gICAgICB7IHgxOiA2LCB5MTogNiwgeDI6IDksIHkyOiA2LCBseDogNy41LCBseTogNi4yOCwgY29sb3I6ICcjRjk3MzE2JywgdGFnOiAnRicgfSxcbiAgICAgIC8vIEc6IEwgbGVmdCA8LT4gQiByaWdodFxuICAgICAgeyB4MTogMCwgeTE6IDMsIHgyOiAwLCB5MjogNiwgbHg6IC0wLjI2LCBseTogNC41LCBjb2xvcjogJyMyNTYzRUInLCB0YWc6ICdHJyB9LFxuICAgICAgeyB4MTogMTIsIHkxOiAzLCB4MjogMTIsIHkyOiA2LCBseDogMTIuMjYsIGx5OiA0LjUsIGNvbG9yOiAnIzI1NjNFQicsIHRhZzogJ0cnIH0sXG4gICAgXTtcblxuICAgIGNvbnN0IGJhZGdlRm9udCA9IE1hdGgubWF4KDgsIE1hdGgucm91bmQoY2VsbCAqIDAuMykpO1xuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LmxpbmVDYXAgPSAncm91bmQnO1xuICAgIGN0eC5mb250ID0gYDcwMCAke2JhZGdlRm9udH1weCBcIlNwYWNlTW9ub1wiLCBtb25vc3BhY2VgO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG5cbiAgICBmb3IgKGNvbnN0IGUgb2YgZWRnZXMpIHtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9IGUuY29sb3I7XG4gICAgICBjdHgubGluZVdpZHRoID0gMy4yO1xuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4Lm1vdmVUbyhvcmlnaW5YICsgZS54MSAqIGNlbGwsIG9yaWdpblkgKyBlLnkxICogY2VsbCk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyBlLngyICogY2VsbCwgb3JpZ2luWSArIGUueTIgKiBjZWxsKTtcbiAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgY29uc3QgYnggPSBvcmlnaW5YICsgZS5seCAqIGNlbGw7XG4gICAgICBjb25zdCBieSA9IG9yaWdpblkgKyBlLmx5ICogY2VsbDtcbiAgICAgIGN0eC5maWxsU3R5bGUgPSBlLmNvbG9yO1xuICAgICAgY3R4LmZpbGxUZXh0KGUudGFnLCBieCwgYnkpO1xuICAgIH1cbiAgICBjdHgucmVzdG9yZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJPZGRFdmVuTWFya2VycyhcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBwdXp6bGU6IFB1enpsZURhdGEsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgbWFwID0gcHV6emxlLm9kZEV2ZW5NYXAhO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgcHV6emxlLnJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBwdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgIGNvbnN0IG1hcmtlciA9IG1hcFtyXVtjXTtcbiAgICAgICAgaWYgKG1hcmtlciA9PT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGN4ID0gb3JpZ2luWCArIChjICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGNvbnN0IGN5ID0gb3JpZ2luWSArIChyICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGlmIChtYXJrZXIgPT09IDEpIHtcbiAgICAgICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICAgICAgY3R4LmFyYyhjeCwgY3ksIGNlbGwgKiAwLjM3LCAwLCBNYXRoLlBJICogMik7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDc5LCA3MCwgMjI5LCAwLjEzKSc7XG4gICAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgICBjdHguc3Ryb2tlU3R5bGUgPSAncmdiYSg3OSwgNzAsIDIyOSwgMC4zMiknO1xuICAgICAgICAgIGN0eC5saW5lV2lkdGggPSAxLjI1O1xuICAgICAgICAgIGN0eC5zdHJva2UoKTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBjb25zdCBzID0gY2VsbCAqIDAuNjg7XG4gICAgICAgICAgdGhpcy5yb3VuZFJlY3RQYXRoKGN0eCwgY3ggLSBzIC8gMiwgY3kgLSBzIC8gMiwgcywgcywgY2VsbCAqIDAuMTIpO1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSAncmdiYSgyMTcsIDExOSwgNiwgMC4xMyknO1xuICAgICAgICAgIGN0eC5maWxsKCk7XG4gICAgICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMjE3LCAxMTksIDYsIDAuMzIpJztcbiAgICAgICAgICBjdHgubGluZVdpZHRoID0gMS4yNTtcbiAgICAgICAgICBjdHguc3Ryb2tlKCk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHJlbmRlckNvbnNlY3V0aXZlQmFycyhcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBwdXp6bGU6IFB1enpsZURhdGEsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgY0ggPSBwdXp6bGUuY29uc2VjdXRpdmVIITtcbiAgICBjb25zdCBjViA9IHB1enpsZS5jb25zZWN1dGl2ZVYhO1xuICAgIGNvbnN0IG4gPSBwdXp6bGUuc2l6ZTtcbiAgICBjb25zdCBiYXJMb25nID0gY2VsbCAqIDAuMzQ7XG4gICAgY29uc3QgYmFyVGhpY2sgPSBNYXRoLm1heCg1LCBjZWxsICogMC4xNCk7XG5cbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5maWxsU3R5bGUgPSAnI0ZGRkZGRic7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyMxRTI5M0InO1xuICAgIGN0eC5saW5lV2lkdGggPSAxLjY7XG5cbiAgICAvLyBIb3Jpem9udGFsIG5laWdoYm9ycyAtPiB2ZXJ0aWNhbCBiYXIgb24gc2hhcmVkIHZlcnRpY2FsIGVkZ2VcbiAgICBmb3IgKGxldCByID0gMDsgciA8IG47IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBuIC0gMTsgYysrKSB7XG4gICAgICAgIGlmICghY0hbcl1bY10pIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBleCA9IG9yaWdpblggKyAoYyArIDEpICogY2VsbDtcbiAgICAgICAgY29uc3QgZXkgPSBvcmlnaW5ZICsgKHIgKyAwLjUpICogY2VsbDtcbiAgICAgICAgdGhpcy5yb3VuZFJlY3RQYXRoKFxuICAgICAgICAgIGN0eCxcbiAgICAgICAgICBleCAtIGJhclRoaWNrIC8gMixcbiAgICAgICAgICBleSAtIGJhckxvbmcgLyAyLFxuICAgICAgICAgIGJhclRoaWNrLFxuICAgICAgICAgIGJhckxvbmcsXG4gICAgICAgICAgYmFyVGhpY2sgLyAyXG4gICAgICAgICk7XG4gICAgICAgIGN0eC5maWxsKCk7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBWZXJ0aWNhbCBuZWlnaGJvcnMgLT4gaG9yaXpvbnRhbCBiYXIgb24gc2hhcmVkIGhvcml6b250YWwgZWRnZVxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbiAtIDE7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBuOyBjKyspIHtcbiAgICAgICAgaWYgKCFjVltyXVtjXSkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGV4ID0gb3JpZ2luWCArIChjICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGNvbnN0IGV5ID0gb3JpZ2luWSArIChyICsgMSkgKiBjZWxsO1xuICAgICAgICB0aGlzLnJvdW5kUmVjdFBhdGgoXG4gICAgICAgICAgY3R4LFxuICAgICAgICAgIGV4IC0gYmFyTG9uZyAvIDIsXG4gICAgICAgICAgZXkgLSBiYXJUaGljayAvIDIsXG4gICAgICAgICAgYmFyTG9uZyxcbiAgICAgICAgICBiYXJUaGljayxcbiAgICAgICAgICBiYXJUaGljayAvIDJcbiAgICAgICAgKTtcbiAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuICAgICAgfVxuICAgIH1cbiAgICBjdHgucmVzdG9yZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJTa3lzY3JhcGVyQ2x1ZXMoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgcHV6emxlOiBQdXp6bGVEYXRhLFxuICAgIHZhbHVlczogbnVtYmVyW11bXSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBza3kgPSBwdXp6bGUuc2t5c2NyYXBlcnMhO1xuICAgIGNvbnN0IG4gPSBwdXp6bGUuc2l6ZTtcbiAgICBjb25zdCBmb250UHggPSBNYXRoLm1heCgxMSwgTWF0aC5yb3VuZChjZWxsICogMC4zOCkpO1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguZm9udCA9IGA3MDAgJHtmb250UHh9cHggXCJTcGFjZU1vbm9cIiwgbW9ub3NwYWNlYDtcbiAgICBjdHgudGV4dEFsaWduID0gJ2NlbnRlcic7XG4gICAgY3R4LnRleHRCYXNlbGluZSA9ICdtaWRkbGUnO1xuXG4gICAgY29uc3QgY29sU29sdmVkID0gKGM6IG51bWJlcikgPT4ge1xuICAgICAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICAgICAgaWYgKHZhbHVlc1tyXVtjXSAhPT0gcHV6emxlLnNvbHV0aW9uW3JdW2NdKSByZXR1cm4gZmFsc2U7XG4gICAgICB9XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9O1xuICAgIGNvbnN0IHJvd1NvbHZlZCA9IChyOiBudW1iZXIpID0+IHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgICAgIGlmICh2YWx1ZXNbcl1bY10gIT09IHB1enpsZS5zb2x1dGlvbltyXVtjXSkgcmV0dXJuIGZhbHNlO1xuICAgICAgfVxuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfTtcblxuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgICBjb25zdCBkb25lID0gY29sU29sdmVkKGMpO1xuICAgICAgY29uc3QgY3ggPSBvcmlnaW5YICsgKGMgKyAwLjUpICogY2VsbDtcbiAgICAgIGlmIChza3kudG9wW2NdID4gMCkge1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gZG9uZSA/ICcjMDU5NjY5JyA6ICcjMkU1OEI4JztcbiAgICAgICAgY3R4LmZpbGxUZXh0KFN0cmluZyhza3kudG9wW2NdKSwgY3gsIG9yaWdpblkgLSBjZWxsICogMC40NCk7XG4gICAgICB9XG4gICAgICBpZiAoc2t5LmJvdHRvbVtjXSA+IDApIHtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGRvbmUgPyAnIzA1OTY2OScgOiAnIzJFNThCOCc7XG4gICAgICAgIGN0eC5maWxsVGV4dChTdHJpbmcoc2t5LmJvdHRvbVtjXSksIGN4LCBvcmlnaW5ZICsgbiAqIGNlbGwgKyBjZWxsICogMC40NCk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICAgIGNvbnN0IGRvbmUgPSByb3dTb2x2ZWQocik7XG4gICAgICBjb25zdCBjeSA9IG9yaWdpblkgKyAociArIDAuNSkgKiBjZWxsO1xuICAgICAgaWYgKHNreS5sZWZ0W3JdID4gMCkge1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gZG9uZSA/ICcjMDU5NjY5JyA6ICcjMkU1OEI4JztcbiAgICAgICAgY3R4LmZpbGxUZXh0KFN0cmluZyhza3kubGVmdFtyXSksIG9yaWdpblggLSBjZWxsICogMC40NCwgY3kpO1xuICAgICAgfVxuICAgICAgaWYgKHNreS5yaWdodFtyXSA+IDApIHtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGRvbmUgPyAnIzA1OTY2OScgOiAnIzJFNThCOCc7XG4gICAgICAgIGN0eC5maWxsVGV4dChTdHJpbmcoc2t5LnJpZ2h0W3JdKSwgb3JpZ2luWCArIG4gKiBjZWxsICsgY2VsbCAqIDAuNDQsIGN5KTtcbiAgICAgIH1cbiAgICB9XG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyQXJyb3dzKFxuICAgIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJELFxuICAgIHB1enpsZTogUHV6emxlRGF0YSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBhcnJvd3MgPSBwdXp6bGUuYXJyb3dzITtcbiAgICBjb25zdCBidWxiUiA9IGNlbGwgKiAwLjM3O1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHgubGluZUNhcCA9ICdyb3VuZCc7XG4gICAgY3R4LmxpbmVKb2luID0gJ3JvdW5kJztcblxuICAgIGZvciAoY29uc3QgYXJyb3cgb2YgYXJyb3dzKSB7XG4gICAgICBjb25zdCBbYnIsIGJjXSA9IGFycm93LmJ1bGI7XG4gICAgICBjb25zdCBieCA9IG9yaWdpblggKyAoYmMgKyAwLjUpICogY2VsbDtcbiAgICAgIGNvbnN0IGJ5ID0gb3JpZ2luWSArIChiciArIDAuNSkgKiBjZWxsO1xuXG4gICAgICAvLyBCdWxiIGNpcmNsZVxuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4LmFyYyhieCwgYnksIGJ1bGJSLCAwLCBNYXRoLlBJICogMik7XG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMTQsIDExNiwgMTQ0LCAwLjExKSc7XG4gICAgICBjdHguZmlsbCgpO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMTQsIDExNiwgMTQ0LCAwLjU1KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gMjtcbiAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgaWYgKGFycm93LnNoYWZ0Lmxlbmd0aCA9PT0gMCkgY29udGludWU7XG4gICAgICBjb25zdCBwdHMgPSBhcnJvdy5zaGFmdC5tYXAoKFtzciwgc2NdKSA9PiAoe1xuICAgICAgICB4OiBvcmlnaW5YICsgKHNjICsgMC41KSAqIGNlbGwsXG4gICAgICAgIHk6IG9yaWdpblkgKyAoc3IgKyAwLjUpICogY2VsbCxcbiAgICAgIH0pKTtcblxuICAgICAgLy8gU3RhcnQgc2hhZnQgYXQgdGhlIGNpcmN1bWZlcmVuY2Ugb2YgdGhlIGJ1bGIgY2lyY2xlXG4gICAgICBjb25zdCBkeDAgPSBwdHNbMF0ueCAtIGJ4O1xuICAgICAgY29uc3QgZHkwID0gcHRzWzBdLnkgLSBieTtcbiAgICAgIGNvbnN0IGxlbjAgPSBNYXRoLmh5cG90KGR4MCwgZHkwKSB8fCAxO1xuICAgICAgY29uc3Qgc3RhcnRYID0gYnggKyAoZHgwIC8gbGVuMCkgKiBidWxiUjtcbiAgICAgIGNvbnN0IHN0YXJ0WSA9IGJ5ICsgKGR5MCAvIGxlbjApICogYnVsYlI7XG5cbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5tb3ZlVG8oc3RhcnRYLCBzdGFydFkpO1xuICAgICAgZm9yIChjb25zdCBwdCBvZiBwdHMpIHtcbiAgICAgICAgY3R4LmxpbmVUbyhwdC54LCBwdC55KTtcbiAgICAgIH1cbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDE0LCAxMTYsIDE0NCwgMC40OCknO1xuICAgICAgY3R4LmxpbmVXaWR0aCA9IE1hdGgubWF4KDIuMiwgY2VsbCAqIDAuMDgpO1xuICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICAvLyBBcnJvd2hlYWQgYXQgdGhlIGxhc3Qgc2hhZnQgY2VsbFxuICAgICAgY29uc3QgdGlwID0gcHRzW3B0cy5sZW5ndGggLSAxXTtcbiAgICAgIGNvbnN0IHByZXYgPSBwdHMubGVuZ3RoID49IDIgPyBwdHNbcHRzLmxlbmd0aCAtIDJdIDogeyB4OiBieCwgeTogYnkgfTtcbiAgICAgIGNvbnN0IGFuZyA9IE1hdGguYXRhbjIodGlwLnkgLSBwcmV2LnksIHRpcC54IC0gcHJldi54KTtcbiAgICAgIGNvbnN0IGhlYWRMZW4gPSBjZWxsICogMC4yNDtcblxuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4Lm1vdmVUbyhcbiAgICAgICAgdGlwLnggLSBNYXRoLmNvcyhhbmcgLSAwLjU1KSAqIGhlYWRMZW4sXG4gICAgICAgIHRpcC55IC0gTWF0aC5zaW4oYW5nIC0gMC41NSkgKiBoZWFkTGVuXG4gICAgICApO1xuICAgICAgY3R4LmxpbmVUbyh0aXAueCwgdGlwLnkpO1xuICAgICAgY3R4LmxpbmVUbyhcbiAgICAgICAgdGlwLnggLSBNYXRoLmNvcyhhbmcgKyAwLjU1KSAqIGhlYWRMZW4sXG4gICAgICAgIHRpcC55IC0gTWF0aC5zaW4oYW5nICsgMC41NSkgKiBoZWFkTGVuXG4gICAgICApO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMTQsIDExNiwgMTQ0LCAwLjY1KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gTWF0aC5tYXgoMi4yLCBjZWxsICogMC4wOCk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG4gICAgfVxuXG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyQ2VsbE5vdGVzKFxuICAgIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJELFxuICAgIGNlbGxOb3RlczogU2V0PG51bWJlcj4sXG4gICAgeDogbnVtYmVyLFxuICAgIHk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXIsXG4gICAgbWF4RGlnaXQ6IG51bWJlcixcbiAgICBpc0tpbGxlcjogYm9vbGVhblxuICApOiB2b2lkIHtcbiAgICBjb25zdCBjb2xzID0gbWF4RGlnaXQgPT09IDQgPyAyIDogbWF4RGlnaXQgPT09IDYgPyAzIDogbWF4RGlnaXQgPT09IDkgPyAzIDogNDtcbiAgICBjb25zdCByb3dzID0gTWF0aC5jZWlsKG1heERpZ2l0IC8gY29scyk7XG4gICAgY29uc3QgdG9wSW5zZXQgPSBpc0tpbGxlciA/IGNlbGwgKiAwLjI0IDogY2VsbCAqIDAuMDg7XG4gICAgY29uc3QgcGFkWCA9IGNlbGwgKiAwLjA4O1xuICAgIGNvbnN0IHBhZEIgPSBjZWxsICogMC4wNjtcbiAgICBjb25zdCBhdmFpbFcgPSBjZWxsIC0gcGFkWCAqIDI7XG4gICAgY29uc3QgYXZhaWxIID0gY2VsbCAtIHRvcEluc2V0IC0gcGFkQjtcbiAgICBjb25zdCBzdWJXID0gYXZhaWxXIC8gY29scztcbiAgICBjb25zdCBzdWJIID0gYXZhaWxIIC8gcm93cztcbiAgICBjb25zdCBmb250UHggPSBNYXRoLm1heCg2LCBNYXRoLmZsb29yKE1hdGgubWluKHN1YlcsIHN1YkgpICogMC44NCkpO1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguZm9udCA9IGA2MDAgJHtmb250UHh9cHggXCJWYXJlbGFSb3VuZFwiLCBzYW5zLXNlcmlmYDtcbiAgICBjdHguZmlsbFN0eWxlID0gJyM2NDc0OEInO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG5cbiAgICBjZWxsTm90ZXMuZm9yRWFjaCgoZCkgPT4ge1xuICAgICAgY29uc3QgaWR4ID0gZCAtIDE7XG4gICAgICBjb25zdCBuciA9IE1hdGguZmxvb3IoaWR4IC8gY29scyk7XG4gICAgICBjb25zdCBuYyA9IGlkeCAlIGNvbHM7XG4gICAgICBjb25zdCBueCA9IHggKyBwYWRYICsgKG5jICsgMC41KSAqIHN1Ylc7XG4gICAgICBjb25zdCBueSA9IHkgKyB0b3BJbnNldCArIChuciArIDAuNSkgKiBzdWJIO1xuICAgICAgY3R4LmZpbGxUZXh0KGRpZ2l0VG9TeW1ib2woZCksIG54LCBueSk7XG4gICAgfSk7XG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyS2lsbGVyQ2FnZXMoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgcHV6emxlOiBQdXp6bGVEYXRhLFxuICAgIHZhbHVlczogbnVtYmVyW11bXSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBjYWdlcyA9IHB1enpsZS5jYWdlcztcbiAgICBjb25zdCBpZEdyaWQgPSB0aGlzLmNhZ2VJZEdyaWQ7XG4gICAgaWYgKCFjYWdlcyB8fCAhaWRHcmlkKSByZXR1cm47XG5cbiAgICBjb25zdCBpbnNldCA9IE1hdGgubWF4KDIuNSwgY2VsbCAqIDAuMDg1KTtcbiAgICBjb25zdCBzaXplID0gcHV6emxlLnNpemU7XG5cbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjNjQ3NDhCJztcbiAgICBjdHgubGluZVdpZHRoID0gMS4xO1xuICAgIGN0eC5zZXRMaW5lRGFzaChbMy41LCAyLjVdKTtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBjb25zdCBjaWQgPSBpZEdyaWRbcl1bY107XG4gICAgICAgIGlmIChjaWQgPT09IC0xKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgeCA9IG9yaWdpblggKyBjICogY2VsbDtcbiAgICAgICAgY29uc3QgeSA9IG9yaWdpblkgKyByICogY2VsbDtcblxuICAgICAgICBjb25zdCBzYW1lVG9wID0gciA+IDAgJiYgaWRHcmlkW3IgLSAxXVtjXSA9PT0gY2lkO1xuICAgICAgICBjb25zdCBzYW1lQm90dG9tID0gciA8IHNpemUgLSAxICYmIGlkR3JpZFtyICsgMV1bY10gPT09IGNpZDtcbiAgICAgICAgY29uc3Qgc2FtZUxlZnQgPSBjID4gMCAmJiBpZEdyaWRbcl1bYyAtIDFdID09PSBjaWQ7XG4gICAgICAgIGNvbnN0IHNhbWVSaWdodCA9IGMgPCBzaXplIC0gMSAmJiBpZEdyaWRbcl1bYyArIDFdID09PSBjaWQ7XG5cbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBpZiAoIXNhbWVUb3ApIHtcbiAgICAgICAgICBjdHgubW92ZVRvKHNhbWVMZWZ0ID8geCA6IHggKyBpbnNldCwgeSArIGluc2V0KTtcbiAgICAgICAgICBjdHgubGluZVRvKHNhbWVSaWdodCA/IHggKyBjZWxsIDogeCArIGNlbGwgLSBpbnNldCwgeSArIGluc2V0KTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoIXNhbWVCb3R0b20pIHtcbiAgICAgICAgICBjdHgubW92ZVRvKHNhbWVMZWZ0ID8geCA6IHggKyBpbnNldCwgeSArIGNlbGwgLSBpbnNldCk7XG4gICAgICAgICAgY3R4LmxpbmVUbyhzYW1lUmlnaHQgPyB4ICsgY2VsbCA6IHggKyBjZWxsIC0gaW5zZXQsIHkgKyBjZWxsIC0gaW5zZXQpO1xuICAgICAgICB9XG4gICAgICAgIGlmICghc2FtZUxlZnQpIHtcbiAgICAgICAgICBjdHgubW92ZVRvKHggKyBpbnNldCwgc2FtZVRvcCA/IHkgOiB5ICsgaW5zZXQpO1xuICAgICAgICAgIGN0eC5saW5lVG8oeCArIGluc2V0LCBzYW1lQm90dG9tID8geSArIGNlbGwgOiB5ICsgY2VsbCAtIGluc2V0KTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoIXNhbWVSaWdodCkge1xuICAgICAgICAgIGN0eC5tb3ZlVG8oeCArIGNlbGwgLSBpbnNldCwgc2FtZVRvcCA/IHkgOiB5ICsgaW5zZXQpO1xuICAgICAgICAgIGN0eC5saW5lVG8oeCArIGNlbGwgLSBpbnNldCwgc2FtZUJvdHRvbSA/IHkgKyBjZWxsIDogeSArIGNlbGwgLSBpbnNldCk7XG4gICAgICAgIH1cbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuICAgICAgfVxuICAgIH1cblxuICAgIGN0eC5zZXRMaW5lRGFzaChbXSk7XG4gICAgY29uc3QgYmFkZ2VGb250ID0gTWF0aC5tYXgoOCwgTWF0aC5yb3VuZChjZWxsICogMC4yNSkpO1xuICAgIGN0eC5mb250ID0gYDcwMCAke2JhZGdlRm9udH1weCBcIlNwYWNlTW9ub1wiLCBtb25vc3BhY2VgO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnbGVmdCc7XG4gICAgY3R4LnRleHRCYXNlbGluZSA9ICd0b3AnO1xuXG4gICAgZm9yIChjb25zdCBjYWdlIG9mIGNhZ2VzKSB7XG4gICAgICBjb25zdCBbYXIsIGFjXSA9IGNhZ2UuYW5jaG9yO1xuICAgICAgY29uc3QgeCA9IG9yaWdpblggKyBhYyAqIGNlbGwgKyAyLjU7XG4gICAgICBjb25zdCB5ID0gb3JpZ2luWSArIGFyICogY2VsbCArIDI7XG5cbiAgICAgIGxldCBhbGxGaWxsZWQgPSB0cnVlO1xuICAgICAgbGV0IGN1cnJlbnRTdW0gPSAwO1xuICAgICAgZm9yIChjb25zdCBbY3IsIGNjXSBvZiBjYWdlLmNlbGxzKSB7XG4gICAgICAgIGlmICh2YWx1ZXNbY3JdW2NjXSA9PT0gMCkge1xuICAgICAgICAgIGFsbEZpbGxlZCA9IGZhbHNlO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIGN1cnJlbnRTdW0gKz0gdmFsdWVzW2NyXVtjY107XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGNvbnN0IHN1bVdyb25nID0gYWxsRmlsbGVkICYmIGN1cnJlbnRTdW0gIT09IGNhZ2Uuc3VtO1xuICAgICAgY29uc3QgbGFiZWwgPSBTdHJpbmcoY2FnZS5zdW0pO1xuICAgICAgY29uc3QgdHcgPSBjdHgubWVhc3VyZVRleHQobGFiZWwpLndpZHRoO1xuXG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMjU1LCAyNTUsIDI1NSwgMC44OCknO1xuICAgICAgY3R4LmZpbGxSZWN0KHggLSAxLCB5IC0gMC41LCB0dyArIDIuNSwgYmFkZ2VGb250ICsgMSk7XG4gICAgICBjdHguZmlsbFN0eWxlID0gc3VtV3JvbmcgPyAnI0RDMjYyNicgOiAnIzMzNDE1NSc7XG4gICAgICBjdHguZmlsbFRleHQobGFiZWwsIHgsIHkpO1xuICAgIH1cblxuICAgIGN0eC5yZXN0b3JlKCk7XG4gIH1cblxuICBwcml2YXRlIHJvdW5kUmVjdFBhdGgoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgeDogbnVtYmVyLFxuICAgIHk6IG51bWJlcixcbiAgICB3OiBudW1iZXIsXG4gICAgaDogbnVtYmVyLFxuICAgIHI6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbyh4ICsgciwgeSk7XG4gICAgY3R4LmFyY1RvKHggKyB3LCB5LCB4ICsgdywgeSArIGgsIHIpO1xuICAgIGN0eC5hcmNUbyh4ICsgdywgeSArIGgsIHgsIHkgKyBoLCByKTtcbiAgICBjdHguYXJjVG8oeCwgeSArIGgsIHgsIHksIHIpO1xuICAgIGN0eC5hcmNUbyh4LCB5LCB4ICsgdywgeSwgcik7XG4gICAgY3R4LmNsb3NlUGF0aCgpO1xuICB9XG59XG4iLCAiZXhwb3J0IGludGVyZmFjZSBGaXJld29ya3NPcHRpb25zIHtcbiAgb25CdXJzdD86IChpbnRlbnNpdHk6IG51bWJlcikgPT4gdm9pZDtcbn1cblxudHlwZSBCdXJzdFN0eWxlID0gJ3Blb255JyB8ICd3aWxsb3cnIHwgJ3JpbmcnIHwgJ2NocnlzYW50aGVtdW0nO1xuXG5pbnRlcmZhY2UgUm9ja2V0IHtcbiAgeDogbnVtYmVyO1xuICB5OiBudW1iZXI7XG4gIHZ4OiBudW1iZXI7XG4gIHZ5OiBudW1iZXI7XG4gIHRhcmdldFk6IG51bWJlcjtcbiAgY29sb3I6IHN0cmluZztcbiAgc2Vjb25kYXJ5Q29sb3I6IHN0cmluZztcbiAgc3R5bGU6IEJ1cnN0U3R5bGU7XG4gIGludGVuc2l0eTogbnVtYmVyO1xuICB0cmFpbDogQXJyYXk8eyB4OiBudW1iZXI7IHk6IG51bWJlciB9Pjtcbn1cblxuaW50ZXJmYWNlIFNwYXJrIHtcbiAgeDogbnVtYmVyO1xuICB5OiBudW1iZXI7XG4gIHByZXZYOiBudW1iZXI7XG4gIHByZXZZOiBudW1iZXI7XG4gIHZ4OiBudW1iZXI7XG4gIHZ5OiBudW1iZXI7XG4gIGNvbG9yOiBzdHJpbmc7XG4gIHNpemU6IG51bWJlcjtcbiAgbGlmZTogbnVtYmVyO1xuICBtYXhMaWZlOiBudW1iZXI7XG4gIGRyYWc6IG51bWJlcjtcbiAgZ3Jhdml0eTogbnVtYmVyO1xuICB0d2lua2xlOiBib29sZWFuO1xuICB0d2lua2xlUGhhc2U6IG51bWJlcjtcbn1cblxuaW50ZXJmYWNlIENvbmZldHRpIHtcbiAgeDogbnVtYmVyO1xuICB5OiBudW1iZXI7XG4gIHZ4OiBudW1iZXI7XG4gIHZ5OiBudW1iZXI7XG4gIHc6IG51bWJlcjtcbiAgaDogbnVtYmVyO1xuICBjb2xvcjogc3RyaW5nO1xuICBhbmdsZTogbnVtYmVyO1xuICBzcGluOiBudW1iZXI7XG4gIGZsaXBQaGFzZTogbnVtYmVyO1xuICBmbGlwU3BlZWQ6IG51bWJlcjtcbiAgc3dheVBoYXNlOiBudW1iZXI7XG4gIHN3YXlBbXA6IG51bWJlcjtcbiAgbGlmZTogbnVtYmVyO1xuICBtYXhMaWZlOiBudW1iZXI7XG59XG5cbmludGVyZmFjZSBGbGFzaCB7XG4gIHg6IG51bWJlcjtcbiAgeTogbnVtYmVyO1xuICByYWRpdXM6IG51bWJlcjtcbiAgY29sb3I6IHN0cmluZztcbiAgbGlmZTogbnVtYmVyO1xuICBtYXhMaWZlOiBudW1iZXI7XG59XG5cbmludGVyZmFjZSBTY2hlZHVsZWRMYXVuY2gge1xuICBkZWxheTogbnVtYmVyO1xuICBmcm9tWDogbnVtYmVyOyAvLyBub3JtYWxpemVkIDAuLjFcbiAgdGFyZ2V0WDogbnVtYmVyOyAvLyBub3JtYWxpemVkIDAuLjFcbiAgdGFyZ2V0WTogbnVtYmVyOyAvLyBub3JtYWxpemVkIDAuLjFcbiAgc3R5bGU6IEJ1cnN0U3R5bGU7XG4gIGludGVuc2l0eTogbnVtYmVyO1xuICBwYWxldHRlSW5kZXg6IG51bWJlcjtcbn1cblxuY29uc3QgRklSRVdPUktfUEFMRVRURVM6IEFycmF5PFtzdHJpbmcsIHN0cmluZ10+ID0gW1xuICBbJyM2MEE1RkEnLCAnI0ZFRjA4QSddLCAvLyBTa3kgYmx1ZSArIHdhcm0gZ29sZFxuICBbJyNGNTlFMEInLCAnI0ZERTY4QSddLCAvLyBBbWJlciBnb2xkICsgY2hhbXBhZ25lXG4gIFsnI0Y0M0Y1RScsICcjRkRBNEFGJ10sIC8vIFJvc2UgY3JpbXNvbiArIGJsdXNoIHBpbmtcbiAgWycjMzREMzk5JywgJyNBN0YzRDAnXSwgLy8gRW1lcmFsZCArIG1pbnRcbiAgWycjQTc4QkZBJywgJyNGNDcyQjYnXSwgLy8gVmlvbGV0ICsgbWFnZW50YVxuICBbJyMzOEJERjgnLCAnI0ZGRkZGRiddLCAvLyBDeWFuICsgYnJpZ2h0IHN0YXJsaWdodFxuXTtcblxuY29uc3QgQ09ORkVUVElfQ09MT1JTID0gW1xuICAnIzNCODJGNicsXG4gICcjRjU5RTBCJyxcbiAgJyMxMEI5ODEnLFxuICAnI0Y0M0Y1RScsXG4gICcjOEI1Q0Y2JyxcbiAgJyMwNkI2RDQnLFxuICAnI0ZCQkYyNCcsXG4gICcjRUM0ODk5Jyxcbl07XG5cbmNvbnN0IE1BWF9TUEFSS1MgPSAzNDA7XG5jb25zdCBNQVhfQ09ORkVUVEkgPSA5MDtcblxuZXhwb3J0IGNsYXNzIEZpcmV3b3Jrc092ZXJsYXkge1xuICBwcml2YXRlIGNhbnZhczogSFRNTENhbnZhc0VsZW1lbnQ7XG4gIHByaXZhdGUgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQ7XG4gIHByaXZhdGUgY29udGFpbmVyOiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBvbkJ1cnN0PzogKGludGVuc2l0eTogbnVtYmVyKSA9PiB2b2lkO1xuXG4gIHByaXZhdGUgd2lkdGggPSAzNjA7XG4gIHByaXZhdGUgaGVpZ2h0ID0gNjQwO1xuICBwcml2YXRlIGRwciA9IDE7XG5cbiAgcHJpdmF0ZSBhY3RpdmUgPSBmYWxzZTtcbiAgcHJpdmF0ZSBlbGFwc2VkID0gMDtcbiAgcHJpdmF0ZSBuZXh0QW1iaWVudEJ1cnN0ID0gMDtcbiAgcHJpdmF0ZSBxdWV1ZTogU2NoZWR1bGVkTGF1bmNoW10gPSBbXTtcblxuICBwcml2YXRlIHJvY2tldHM6IFJvY2tldFtdID0gW107XG4gIHByaXZhdGUgc3BhcmtzOiBTcGFya1tdID0gW107XG4gIHByaXZhdGUgY29uZmV0dGk6IENvbmZldHRpW10gPSBbXTtcbiAgcHJpdmF0ZSBmbGFzaGVzOiBGbGFzaFtdID0gW107XG5cbiAgY29uc3RydWN0b3IoXG4gICAgY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudCxcbiAgICBjb250YWluZXI6IEhUTUxFbGVtZW50LFxuICAgIG9wdGlvbnM/OiBGaXJld29ya3NPcHRpb25zXG4gICkge1xuICAgIHRoaXMuY2FudmFzID0gY2FudmFzO1xuICAgIGNvbnN0IGN0eCA9IGNhbnZhcy5nZXRDb250ZXh0KCcyZCcpO1xuICAgIGlmICghY3R4KSB0aHJvdyBuZXcgRXJyb3IoJ0NvdWxkIG5vdCBpbml0aWFsaXplIGZpcmV3b3JrcyAyRCBjb250ZXh0Jyk7XG4gICAgdGhpcy5jdHggPSBjdHg7XG4gICAgdGhpcy5jb250YWluZXIgPSBjb250YWluZXI7XG4gICAgdGhpcy5vbkJ1cnN0ID0gb3B0aW9ucz8ub25CdXJzdDtcbiAgfVxuXG4gIHB1YmxpYyBpc0FjdGl2ZSgpOiBib29sZWFuIHtcbiAgICByZXR1cm4gKFxuICAgICAgdGhpcy5hY3RpdmUgfHxcbiAgICAgIHRoaXMucm9ja2V0cy5sZW5ndGggPiAwIHx8XG4gICAgICB0aGlzLnNwYXJrcy5sZW5ndGggPiAwIHx8XG4gICAgICB0aGlzLmNvbmZldHRpLmxlbmd0aCA+IDAgfHxcbiAgICAgIHRoaXMuZmxhc2hlcy5sZW5ndGggPiAwXG4gICAgKTtcbiAgfVxuXG4gIHB1YmxpYyByZXNpemUoKTogdm9pZCB7XG4gICAgY29uc3QgcmVjdCA9IHRoaXMuY29udGFpbmVyLmdldEJvdW5kaW5nQ2xpZW50UmVjdCgpO1xuICAgIGNvbnN0IHcgPSBNYXRoLm1heCgyMDAsIE1hdGgucm91bmQocmVjdC53aWR0aCB8fCB3aW5kb3cuaW5uZXJXaWR0aCkpO1xuICAgIGNvbnN0IGggPSBNYXRoLm1heCgzMDAsIE1hdGgucm91bmQocmVjdC5oZWlnaHQgfHwgd2luZG93LmlubmVySGVpZ2h0KSk7XG4gICAgY29uc3QgZHByID0gTWF0aC5taW4od2luZG93LmRldmljZVBpeGVsUmF0aW8gfHwgMSwgMik7XG4gICAgaWYgKHRoaXMud2lkdGggPT09IHcgJiYgdGhpcy5oZWlnaHQgPT09IGggJiYgdGhpcy5kcHIgPT09IGRwcikgcmV0dXJuO1xuXG4gICAgdGhpcy53aWR0aCA9IHc7XG4gICAgdGhpcy5oZWlnaHQgPSBoO1xuICAgIHRoaXMuZHByID0gZHByO1xuICAgIHRoaXMuY2FudmFzLndpZHRoID0gTWF0aC5yb3VuZCh3ICogZHByKTtcbiAgICB0aGlzLmNhbnZhcy5oZWlnaHQgPSBNYXRoLnJvdW5kKGggKiBkcHIpO1xuICAgIHRoaXMuY2FudmFzLnN0eWxlLndpZHRoID0gYCR7d31weGA7XG4gICAgdGhpcy5jYW52YXMuc3R5bGUuaGVpZ2h0ID0gYCR7aH1weGA7XG4gIH1cblxuICBwdWJsaWMgc3RhcnQoKTogdm9pZCB7XG4gICAgdGhpcy5yZXNpemUoKTtcbiAgICB0aGlzLmFjdGl2ZSA9IHRydWU7XG4gICAgdGhpcy5lbGFwc2VkID0gMDtcbiAgICB0aGlzLnJvY2tldHMgPSBbXTtcbiAgICB0aGlzLnNwYXJrcyA9IFtdO1xuICAgIHRoaXMuY29uZmV0dGkgPSBbXTtcbiAgICB0aGlzLmZsYXNoZXMgPSBbXTtcbiAgICB0aGlzLmNhbnZhcy5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcblxuICAgIC8vIEltbWVkaWF0ZSBjZWxlYnJhdG9yeSB0d2luIGJ1cnN0IGluIHVwcGVyICYgbG93ZXIgc2t5ICsgY29uZmV0dGkgc2hvd2VyXG4gICAgdGhpcy5kZXRvbmF0ZShcbiAgICAgIHRoaXMud2lkdGggKiAwLjUsXG4gICAgICB0aGlzLmhlaWdodCAqIDAuMTAsXG4gICAgICBGSVJFV09SS19QQUxFVFRFU1sxXVswXSxcbiAgICAgIEZJUkVXT1JLX1BBTEVUVEVTWzFdWzFdLFxuICAgICAgJ2NocnlzYW50aGVtdW0nLFxuICAgICAgMS4xNVxuICAgICk7XG4gICAgdGhpcy5kZXRvbmF0ZShcbiAgICAgIHRoaXMud2lkdGggKiAwLjIyLFxuICAgICAgdGhpcy5oZWlnaHQgKiAwLjEyLFxuICAgICAgRklSRVdPUktfUEFMRVRURVNbMF1bMF0sXG4gICAgICBGSVJFV09SS19QQUxFVFRFU1swXVsxXSxcbiAgICAgICdwZW9ueScsXG4gICAgICAwLjk1XG4gICAgKTtcbiAgICB0aGlzLnNwYXduQ29uZmV0dGlXYXZlKDM4KTtcblxuICAgIC8vIENob3Jlb2dyYXBoZWQgcm9ja2V0cyBhaW1lZCBpbnRvIHRoZSBvcGVuIHVwcGVyICYgbG93ZXIgc2t5IGFyb3VuZCB0aGUgcmVzdWx0IGNhcmRcbiAgICB0aGlzLnF1ZXVlID0gW1xuICAgICAgeyBkZWxheTogMC4xMiwgZnJvbVg6IDAuODQsIHRhcmdldFg6IDAuNzgsIHRhcmdldFk6IDAuMTEsIHN0eWxlOiAncmluZycsIGludGVuc2l0eTogMS4wNSwgcGFsZXR0ZUluZGV4OiAyIH0sXG4gICAgICB7IGRlbGF5OiAwLjM0LCBmcm9tWDogMC4xOCwgdGFyZ2V0WDogMC4yNCwgdGFyZ2V0WTogMC45MCwgc3R5bGU6ICdwZW9ueScsIGludGVuc2l0eTogMC45NSwgcGFsZXR0ZUluZGV4OiAzIH0sXG4gICAgICB7IGRlbGF5OiAwLjU1LCBmcm9tWDogMC41MCwgdGFyZ2V0WDogMC41MiwgdGFyZ2V0WTogMC4wOSwgc3R5bGU6ICd3aWxsb3cnLCBpbnRlbnNpdHk6IDEuMiwgcGFsZXR0ZUluZGV4OiAxIH0sXG4gICAgICB7IGRlbGF5OiAwLjg1LCBmcm9tWDogMC44MiwgdGFyZ2V0WDogMC43NiwgdGFyZ2V0WTogMC45MCwgc3R5bGU6ICdjaHJ5c2FudGhlbXVtJywgaW50ZW5zaXR5OiAwLjk1LCBwYWxldHRlSW5kZXg6IDQgfSxcbiAgICAgIHsgZGVsYXk6IDEuMTUsIGZyb21YOiAwLjE2LCB0YXJnZXRYOiAwLjIyLCB0YXJnZXRZOiAwLjEwLCBzdHlsZTogJ2NocnlzYW50aGVtdW0nLCBpbnRlbnNpdHk6IDEuMDUsIHBhbGV0dGVJbmRleDogMCB9LFxuICAgICAgeyBkZWxheTogMS41MCwgZnJvbVg6IDAuNzgsIHRhcmdldFg6IDAuODAsIHRhcmdldFk6IDAuMTAsIHN0eWxlOiAncGVvbnknLCBpbnRlbnNpdHk6IDEuMDUsIHBhbGV0dGVJbmRleDogNSB9LFxuICAgICAgeyBkZWxheTogMS45NSwgZnJvbVg6IDAuMzgsIHRhcmdldFg6IDAuNDQsIHRhcmdldFk6IDAuMTEsIHN0eWxlOiAncmluZycsIGludGVuc2l0eTogMS4xLCBwYWxldHRlSW5kZXg6IDIgfSxcbiAgICAgIHsgZGVsYXk6IDIuNDAsIGZyb21YOiAwLjY4LCB0YXJnZXRYOiAwLjcyLCB0YXJnZXRZOiAwLjg5LCBzdHlsZTogJ3dpbGxvdycsIGludGVuc2l0eTogMS4wLCBwYWxldHRlSW5kZXg6IDEgfSxcbiAgICAgIHsgZGVsYXk6IDIuODUsIGZyb21YOiAwLjI2LCB0YXJnZXRYOiAwLjI4LCB0YXJnZXRZOiAwLjA5LCBzdHlsZTogJ2NocnlzYW50aGVtdW0nLCBpbnRlbnNpdHk6IDEuMDUsIHBhbGV0dGVJbmRleDogMyB9LFxuICAgIF07XG4gICAgdGhpcy5uZXh0QW1iaWVudEJ1cnN0ID0gMy42O1xuICB9XG5cbiAgcHVibGljIHN0b3AoKTogdm9pZCB7XG4gICAgdGhpcy5hY3RpdmUgPSBmYWxzZTtcbiAgICB0aGlzLmVsYXBzZWQgPSAwO1xuICAgIHRoaXMucXVldWUgPSBbXTtcbiAgICB0aGlzLnJvY2tldHMgPSBbXTtcbiAgICB0aGlzLnNwYXJrcyA9IFtdO1xuICAgIHRoaXMuY29uZmV0dGkgPSBbXTtcbiAgICB0aGlzLmZsYXNoZXMgPSBbXTtcbiAgICB0aGlzLmN0eC5zZXRUcmFuc2Zvcm0oMSwgMCwgMCwgMSwgMCwgMCk7XG4gICAgdGhpcy5jdHguY2xlYXJSZWN0KDAsIDAsIHRoaXMuY2FudmFzLndpZHRoLCB0aGlzLmNhbnZhcy5oZWlnaHQpO1xuICAgIHRoaXMuY2FudmFzLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICB9XG5cbiAgcHJpdmF0ZSBsYXVuY2hSb2NrZXQoc3BlYzogU2NoZWR1bGVkTGF1bmNoKTogdm9pZCB7XG4gICAgY29uc3Qgc3RhcnRYID0gdGhpcy53aWR0aCAqIHNwZWMuZnJvbVg7XG4gICAgY29uc3Qgc3RhcnRZID0gdGhpcy5oZWlnaHQgKiAwLjk5O1xuICAgIGNvbnN0IHR4ID0gdGhpcy53aWR0aCAqIHNwZWMudGFyZ2V0WDtcbiAgICBjb25zdCB0eSA9IHRoaXMuaGVpZ2h0ICogc3BlYy50YXJnZXRZO1xuICAgIGNvbnN0IGZsaWdodFRpbWUgPSBzcGVjLnRhcmdldFkgPiAwLjYgPyAwLjIyIDogMC40NiArIE1hdGgucmFuZG9tKCkgKiAwLjEyO1xuICAgIGNvbnN0IGdyYXZpdHkgPSAyODA7XG4gICAgY29uc3QgdnggPSAodHggLSBzdGFydFgpIC8gZmxpZ2h0VGltZTtcbiAgICBjb25zdCB2eSA9ICh0eSAtIHN0YXJ0WSAtIDAuNSAqIGdyYXZpdHkgKiBmbGlnaHRUaW1lICogZmxpZ2h0VGltZSkgLyBmbGlnaHRUaW1lO1xuICAgIGNvbnN0IFtwcmltYXJ5LCBzZWNvbmRhcnldID1cbiAgICAgIEZJUkVXT1JLX1BBTEVUVEVTW3NwZWMucGFsZXR0ZUluZGV4ICUgRklSRVdPUktfUEFMRVRURVMubGVuZ3RoXTtcblxuICAgIHRoaXMucm9ja2V0cy5wdXNoKHtcbiAgICAgIHg6IHN0YXJ0WCxcbiAgICAgIHk6IHN0YXJ0WSxcbiAgICAgIHZ4LFxuICAgICAgdnksXG4gICAgICB0YXJnZXRZOiB0eSxcbiAgICAgIGNvbG9yOiBwcmltYXJ5LFxuICAgICAgc2Vjb25kYXJ5Q29sb3I6IHNlY29uZGFyeSxcbiAgICAgIHN0eWxlOiBzcGVjLnN0eWxlLFxuICAgICAgaW50ZW5zaXR5OiBzcGVjLmludGVuc2l0eSxcbiAgICAgIHRyYWlsOiBbeyB4OiBzdGFydFgsIHk6IHN0YXJ0WSB9XSxcbiAgICB9KTtcbiAgfVxuXG4gIHByaXZhdGUgZGV0b25hdGUoXG4gICAgeDogbnVtYmVyLFxuICAgIHk6IG51bWJlcixcbiAgICBwcmltYXJ5OiBzdHJpbmcsXG4gICAgc2Vjb25kYXJ5OiBzdHJpbmcsXG4gICAgc3R5bGU6IEJ1cnN0U3R5bGUsXG4gICAgaW50ZW5zaXR5OiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgdGhpcy5vbkJ1cnN0Py4oaW50ZW5zaXR5KTtcblxuICAgIHRoaXMuZmxhc2hlcy5wdXNoKHtcbiAgICAgIHgsXG4gICAgICB5LFxuICAgICAgcmFkaXVzOiAoNTggKyBNYXRoLnJhbmRvbSgpICogMjApICogaW50ZW5zaXR5LFxuICAgICAgY29sb3I6IHNlY29uZGFyeSxcbiAgICAgIGxpZmU6IDAsXG4gICAgICBtYXhMaWZlOiAwLjM0LFxuICAgIH0pO1xuXG4gICAgY29uc3QgYmFzZUNvdW50ID1cbiAgICAgIHN0eWxlID09PSAnY2hyeXNhbnRoZW11bScgPyA1MCA6IHN0eWxlID09PSAnd2lsbG93JyA/IDQ0IDogc3R5bGUgPT09ICdyaW5nJyA/IDM2IDogNDI7XG4gICAgY29uc3Qgcm9vbSA9IE1hdGgubWF4KDAsIE1BWF9TUEFSS1MgLSB0aGlzLnNwYXJrcy5sZW5ndGgpO1xuICAgIGNvbnN0IGNvdW50ID0gTWF0aC5taW4oYmFzZUNvdW50LCByb29tKTtcblxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgY291bnQ7IGkrKykge1xuICAgICAgY29uc3QgZnJhYyA9IGkgLyBNYXRoLm1heCgxLCBjb3VudCk7XG4gICAgICBjb25zdCBhbmdsZSA9IGZyYWMgKiBNYXRoLlBJICogMiArIChNYXRoLnJhbmRvbSgpIC0gMC41KSAqIChzdHlsZSA9PT0gJ3JpbmcnID8gMC4wNSA6IDAuMik7XG4gICAgICBsZXQgc3BlZWQ6IG51bWJlcjtcbiAgICAgIGlmIChzdHlsZSA9PT0gJ3JpbmcnKSB7XG4gICAgICAgIHNwZWVkID0gKDE0NSArIE1hdGgucmFuZG9tKCkgKiAxOCkgKiBpbnRlbnNpdHk7XG4gICAgICB9IGVsc2UgaWYgKHN0eWxlID09PSAnY2hyeXNhbnRoZW11bScpIHtcbiAgICAgICAgY29uc3QgaW5uZXIgPSBpICUgMyA9PT0gMDtcbiAgICAgICAgc3BlZWQgPSAoaW5uZXIgPyA3MCArIE1hdGgucmFuZG9tKCkgKiAzOCA6IDEzNSArIE1hdGgucmFuZG9tKCkgKiA3NSkgKiBpbnRlbnNpdHk7XG4gICAgICB9IGVsc2UgaWYgKHN0eWxlID09PSAnd2lsbG93Jykge1xuICAgICAgICBzcGVlZCA9ICg5MCArIE1hdGgucmFuZG9tKCkgKiA5NSkgKiBpbnRlbnNpdHk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBzcGVlZCA9ICg4MCArIE1hdGgucmFuZG9tKCkgKiAxMjUpICogaW50ZW5zaXR5O1xuICAgICAgfVxuXG4gICAgICBjb25zdCB1c2VTZWNvbmRhcnkgPSBzdHlsZSA9PT0gJ2NocnlzYW50aGVtdW0nID8gaSAlIDMgPT09IDAgOiBNYXRoLnJhbmRvbSgpIDwgMC4zNTtcbiAgICAgIGNvbnN0IGNvbG9yID0gdXNlU2Vjb25kYXJ5ID8gc2Vjb25kYXJ5IDogcHJpbWFyeTtcbiAgICAgIGNvbnN0IG1heExpZmUgPVxuICAgICAgICBzdHlsZSA9PT0gJ3dpbGxvdydcbiAgICAgICAgICA/IDEuMTUgKyBNYXRoLnJhbmRvbSgpICogMC40NVxuICAgICAgICAgIDogMC43MiArIE1hdGgucmFuZG9tKCkgKiAwLjQ1O1xuXG4gICAgICB0aGlzLnNwYXJrcy5wdXNoKHtcbiAgICAgICAgeCxcbiAgICAgICAgeSxcbiAgICAgICAgcHJldlg6IHgsXG4gICAgICAgIHByZXZZOiB5LFxuICAgICAgICB2eDogTWF0aC5jb3MoYW5nbGUpICogc3BlZWQsXG4gICAgICAgIHZ5OiBNYXRoLnNpbihhbmdsZSkgKiBzcGVlZCxcbiAgICAgICAgY29sb3IsXG4gICAgICAgIHNpemU6IHN0eWxlID09PSAnd2lsbG93JyA/IDIuNCArIE1hdGgucmFuZG9tKCkgKiAxLjQgOiAyLjYgKyBNYXRoLnJhbmRvbSgpICogMS44LFxuICAgICAgICBsaWZlOiAwLFxuICAgICAgICBtYXhMaWZlLFxuICAgICAgICBkcmFnOiBzdHlsZSA9PT0gJ3dpbGxvdycgPyAwLjk0OCA6IDAuOTU0LFxuICAgICAgICBncmF2aXR5OiBzdHlsZSA9PT0gJ3dpbGxvdycgPyAxODUgOiAxMjUsXG4gICAgICAgIHR3aW5rbGU6IE1hdGgucmFuZG9tKCkgPCAwLjU1LFxuICAgICAgICB0d2lua2xlUGhhc2U6IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMixcbiAgICAgIH0pO1xuICAgIH1cblxuICAgIC8vIEV4dHJhIGlubmVyIGdvbGQgZ2xpbnRzIGZvciBjcmlzcCBzcGFya2xlIHB1bmNoXG4gICAgY29uc3QgZ2xpbnRzID0gTWF0aC5taW4oMTAsIE1hdGgubWF4KDAsIE1BWF9TUEFSS1MgLSB0aGlzLnNwYXJrcy5sZW5ndGgpKTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGdsaW50czsgaSsrKSB7XG4gICAgICBjb25zdCBhID0gTWF0aC5yYW5kb20oKSAqIE1hdGguUEkgKiAyO1xuICAgICAgY29uc3Qgc3AgPSAoMjQgKyBNYXRoLnJhbmRvbSgpICogNDQpICogaW50ZW5zaXR5O1xuICAgICAgdGhpcy5zcGFya3MucHVzaCh7XG4gICAgICAgIHgsXG4gICAgICAgIHksXG4gICAgICAgIHByZXZYOiB4LFxuICAgICAgICBwcmV2WTogeSxcbiAgICAgICAgdng6IE1hdGguY29zKGEpICogc3AsXG4gICAgICAgIHZ5OiBNYXRoLnNpbihhKSAqIHNwLFxuICAgICAgICBjb2xvcjogJyNGRkZGRkYnLFxuICAgICAgICBzaXplOiAxLjggKyBNYXRoLnJhbmRvbSgpICogMS4yLFxuICAgICAgICBsaWZlOiAwLFxuICAgICAgICBtYXhMaWZlOiAwLjM1ICsgTWF0aC5yYW5kb20oKSAqIDAuMjUsXG4gICAgICAgIGRyYWc6IDAuOTMsXG4gICAgICAgIGdyYXZpdHk6IDY1LFxuICAgICAgICB0d2lua2xlOiB0cnVlLFxuICAgICAgICB0d2lua2xlUGhhc2U6IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMixcbiAgICAgIH0pO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgc3Bhd25Db25mZXR0aVdhdmUoY291bnQ6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IHJvb20gPSBNYXRoLm1heCgwLCBNQVhfQ09ORkVUVEkgLSB0aGlzLmNvbmZldHRpLmxlbmd0aCk7XG4gICAgY29uc3QgbiA9IE1hdGgubWluKGNvdW50LCByb29tKTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IG47IGkrKykge1xuICAgICAgY29uc3QgZnJvbUxlZnQgPSBpICUgMiA9PT0gMDtcbiAgICAgIGNvbnN0IHggPSBmcm9tTGVmdFxuICAgICAgICA/IHRoaXMud2lkdGggKiAoMC4wNCArIE1hdGgucmFuZG9tKCkgKiAwLjM0KVxuICAgICAgICA6IHRoaXMud2lkdGggKiAoMC42MiArIE1hdGgucmFuZG9tKCkgKiAwLjM0KTtcbiAgICAgIGNvbnN0IHkgPSAtMTIgLSBNYXRoLnJhbmRvbSgpICogNDg7XG4gICAgICB0aGlzLmNvbmZldHRpLnB1c2goe1xuICAgICAgICB4LFxuICAgICAgICB5LFxuICAgICAgICB2eDogKGZyb21MZWZ0ID8gMSA6IC0xKSAqICgxOCArIE1hdGgucmFuZG9tKCkgKiA1MikgKyAoTWF0aC5yYW5kb20oKSAtIDAuNSkgKiAzMCxcbiAgICAgICAgdnk6IDU1ICsgTWF0aC5yYW5kb20oKSAqIDg1LFxuICAgICAgICB3OiA1LjUgKyBNYXRoLnJhbmRvbSgpICogNC41LFxuICAgICAgICBoOiAzLjUgKyBNYXRoLnJhbmRvbSgpICogMy41LFxuICAgICAgICBjb2xvcjogQ09ORkVUVElfQ09MT1JTW2kgJSBDT05GRVRUSV9DT0xPUlMubGVuZ3RoXSxcbiAgICAgICAgYW5nbGU6IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMixcbiAgICAgICAgc3BpbjogKE1hdGgucmFuZG9tKCkgLSAwLjUpICogNy41LFxuICAgICAgICBmbGlwUGhhc2U6IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMixcbiAgICAgICAgZmxpcFNwZWVkOiA0ICsgTWF0aC5yYW5kb20oKSAqIDYsXG4gICAgICAgIHN3YXlQaGFzZTogTWF0aC5yYW5kb20oKSAqIE1hdGguUEkgKiAyLFxuICAgICAgICBzd2F5QW1wOiAxOCArIE1hdGgucmFuZG9tKCkgKiAyOCxcbiAgICAgICAgbGlmZTogMCxcbiAgICAgICAgbWF4TGlmZTogMy4yICsgTWF0aC5yYW5kb20oKSAqIDIuMCxcbiAgICAgIH0pO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyB1cGRhdGUoZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIGlmICghdGhpcy5pc0FjdGl2ZSgpKSByZXR1cm47XG4gICAgY29uc3QgY2xhbXBlZER0ID0gTWF0aC5taW4oMC4wNSwgTWF0aC5tYXgoMCwgZHQpKTtcbiAgICBpZiAoY2xhbXBlZER0IDw9IDApIHJldHVybjtcblxuICAgIGlmICh0aGlzLmFjdGl2ZSkge1xuICAgICAgdGhpcy5lbGFwc2VkICs9IGNsYW1wZWREdDtcblxuICAgICAgLy8gTGF1bmNoIHF1ZXVlZCByb2NrZXRzXG4gICAgICBmb3IgKGxldCBpID0gdGhpcy5xdWV1ZS5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgICBpZiAodGhpcy5lbGFwc2VkID49IHRoaXMucXVldWVbaV0uZGVsYXkpIHtcbiAgICAgICAgICB0aGlzLmxhdW5jaFJvY2tldCh0aGlzLnF1ZXVlW2ldKTtcbiAgICAgICAgICB0aGlzLnF1ZXVlLnNwbGljZShpLCAxKTtcbiAgICAgICAgfVxuICAgICAgfVxuXG4gICAgICAvLyBTZWNvbmQgY29uZmV0dGkgc2hvd2VyIG5lYXIgY2xpbWF4XG4gICAgICBpZiAodGhpcy5lbGFwc2VkID49IDEuMTUgJiYgdGhpcy5lbGFwc2VkIC0gY2xhbXBlZER0IDwgMS4xNSkge1xuICAgICAgICB0aGlzLnNwYXduQ29uZmV0dGlXYXZlKDI2KTtcbiAgICAgIH1cblxuICAgICAgLy8gR2VudGxlIG9uZ29pbmcgY2VsZWJyYXRvcnkgYnVyc3RzIHdoaWxlIHRoZSB2aWN0b3J5IG1vZGFsIHJlbWFpbnMgb3BlblxuICAgICAgaWYgKHRoaXMuZWxhcHNlZCA+PSB0aGlzLm5leHRBbWJpZW50QnVyc3QgJiYgdGhpcy5lbGFwc2VkIDwgMTgpIHtcbiAgICAgICAgY29uc3Qgc3R5bGVzOiBCdXJzdFN0eWxlW10gPSBbJ3Blb255JywgJ3dpbGxvdycsICdyaW5nJywgJ2NocnlzYW50aGVtdW0nXTtcbiAgICAgICAgY29uc3QgaXNMZWZ0ID0gTWF0aC5yYW5kb20oKSA8IDAuNTtcbiAgICAgICAgdGhpcy5sYXVuY2hSb2NrZXQoe1xuICAgICAgICAgIGRlbGF5OiAwLFxuICAgICAgICAgIGZyb21YOiBpc0xlZnQgPyAwLjE0ICsgTWF0aC5yYW5kb20oKSAqIDAuMTYgOiAwLjcgKyBNYXRoLnJhbmRvbSgpICogMC4xNixcbiAgICAgICAgICB0YXJnZXRYOiBpc0xlZnQgPyAwLjE4ICsgTWF0aC5yYW5kb20oKSAqIDAuMjQgOiAwLjU4ICsgTWF0aC5yYW5kb20oKSAqIDAuMjQsXG4gICAgICAgICAgdGFyZ2V0WTogMC4wOCArIE1hdGgucmFuZG9tKCkgKiAwLjA1LFxuICAgICAgICAgIHN0eWxlOiBzdHlsZXNbTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogc3R5bGVzLmxlbmd0aCldLFxuICAgICAgICAgIGludGVuc2l0eTogMC45NSArIE1hdGgucmFuZG9tKCkgKiAwLjIsXG4gICAgICAgICAgcGFsZXR0ZUluZGV4OiBNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiBGSVJFV09SS19QQUxFVFRFUy5sZW5ndGgpLFxuICAgICAgICB9KTtcbiAgICAgICAgaWYgKHRoaXMuY29uZmV0dGkubGVuZ3RoIDwgMjgpIHtcbiAgICAgICAgICB0aGlzLnNwYXduQ29uZmV0dGlXYXZlKDEyKTtcbiAgICAgICAgfVxuICAgICAgICB0aGlzLm5leHRBbWJpZW50QnVyc3QgPSB0aGlzLmVsYXBzZWQgKyAxLjM1ICsgTWF0aC5yYW5kb20oKSAqIDAuOTU7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gVXBkYXRlIHJvY2tldHNcbiAgICBjb25zdCByb2NrZXRHcmF2aXR5ID0gMjgwO1xuICAgIGZvciAobGV0IGkgPSB0aGlzLnJvY2tldHMubGVuZ3RoIC0gMTsgaSA+PSAwOyBpLS0pIHtcbiAgICAgIGNvbnN0IHIgPSB0aGlzLnJvY2tldHNbaV07XG4gICAgICByLnggKz0gci52eCAqIGNsYW1wZWREdDtcbiAgICAgIHIueSArPSByLnZ5ICogY2xhbXBlZER0O1xuICAgICAgci52eSArPSByb2NrZXRHcmF2aXR5ICogY2xhbXBlZER0O1xuICAgICAgci50cmFpbC5wdXNoKHsgeDogci54LCB5OiByLnkgfSk7XG4gICAgICBpZiAoci50cmFpbC5sZW5ndGggPiA5KSByLnRyYWlsLnNoaWZ0KCk7XG5cbiAgICAgIGlmIChyLnZ5ID49IC0yNSB8fCByLnkgPD0gci50YXJnZXRZKSB7XG4gICAgICAgIHRoaXMuZGV0b25hdGUoXG4gICAgICAgICAgci54LFxuICAgICAgICAgIHIueSxcbiAgICAgICAgICByLmNvbG9yLFxuICAgICAgICAgIHIuc2Vjb25kYXJ5Q29sb3IsXG4gICAgICAgICAgci5zdHlsZSxcbiAgICAgICAgICByLmludGVuc2l0eVxuICAgICAgICApO1xuICAgICAgICB0aGlzLnJvY2tldHMuc3BsaWNlKGksIDEpO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFVwZGF0ZSBmbGFzaGVzXG4gICAgZm9yIChsZXQgaSA9IHRoaXMuZmxhc2hlcy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgY29uc3QgZiA9IHRoaXMuZmxhc2hlc1tpXTtcbiAgICAgIGYubGlmZSArPSBjbGFtcGVkRHQ7XG4gICAgICBpZiAoZi5saWZlID49IGYubWF4TGlmZSkgdGhpcy5mbGFzaGVzLnNwbGljZShpLCAxKTtcbiAgICB9XG5cbiAgICAvLyBVcGRhdGUgc3BhcmtzXG4gICAgY29uc3QgZHJhZ1N0ZXAgPSBjbGFtcGVkRHQgKiA2MDtcbiAgICBmb3IgKGxldCBpID0gdGhpcy5zcGFya3MubGVuZ3RoIC0gMTsgaSA+PSAwOyBpLS0pIHtcbiAgICAgIGNvbnN0IHMgPSB0aGlzLnNwYXJrc1tpXTtcbiAgICAgIHMucHJldlggPSBzLng7XG4gICAgICBzLnByZXZZID0gcy55O1xuICAgICAgY29uc3QgZGFtcCA9IE1hdGgucG93KHMuZHJhZywgZHJhZ1N0ZXApO1xuICAgICAgcy52eCAqPSBkYW1wO1xuICAgICAgcy52eSA9IHMudnkgKiBkYW1wICsgcy5ncmF2aXR5ICogY2xhbXBlZER0O1xuICAgICAgcy54ICs9IHMudnggKiBjbGFtcGVkRHQ7XG4gICAgICBzLnkgKz0gcy52eSAqIGNsYW1wZWREdDtcbiAgICAgIHMubGlmZSArPSBjbGFtcGVkRHQ7XG4gICAgICBzLnR3aW5rbGVQaGFzZSArPSBjbGFtcGVkRHQgKiAyNDtcbiAgICAgIGlmIChzLmxpZmUgPj0gcy5tYXhMaWZlKSB0aGlzLnNwYXJrcy5zcGxpY2UoaSwgMSk7XG4gICAgfVxuXG4gICAgLy8gVXBkYXRlIGNvbmZldHRpXG4gICAgZm9yIChsZXQgaSA9IHRoaXMuY29uZmV0dGkubGVuZ3RoIC0gMTsgaSA+PSAwOyBpLS0pIHtcbiAgICAgIGNvbnN0IGMgPSB0aGlzLmNvbmZldHRpW2ldO1xuICAgICAgYy5saWZlICs9IGNsYW1wZWREdDtcbiAgICAgIGMudnggKj0gTWF0aC5wb3coMC45ODUsIGRyYWdTdGVwKTtcbiAgICAgIGMudnkgPSBNYXRoLm1pbigxNDUsIGMudnkgKyA0NSAqIGNsYW1wZWREdCk7XG4gICAgICBjLnN3YXlQaGFzZSArPSBjbGFtcGVkRHQgKiAzLjE7XG4gICAgICBjLnggKz0gKGMudnggKyBNYXRoLnNpbihjLnN3YXlQaGFzZSkgKiBjLnN3YXlBbXApICogY2xhbXBlZER0O1xuICAgICAgYy55ICs9IGMudnkgKiBjbGFtcGVkRHQ7XG4gICAgICBjLmFuZ2xlICs9IGMuc3BpbiAqIGNsYW1wZWREdDtcbiAgICAgIGMuZmxpcFBoYXNlICs9IGMuZmxpcFNwZWVkICogY2xhbXBlZER0O1xuICAgICAgaWYgKGMubGlmZSA+PSBjLm1heExpZmUgfHwgYy55ID4gdGhpcy5oZWlnaHQgKyAyNCkge1xuICAgICAgICB0aGlzLmNvbmZldHRpLnNwbGljZShpLCAxKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwdWJsaWMgcmVuZGVyKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5pc0FjdGl2ZSgpKSByZXR1cm47XG4gICAgY29uc3QgY3R4ID0gdGhpcy5jdHg7XG4gICAgY3R4LnNldFRyYW5zZm9ybSh0aGlzLmRwciwgMCwgMCwgdGhpcy5kcHIsIDAsIDApO1xuICAgIGN0eC5jbGVhclJlY3QoMCwgMCwgdGhpcy53aWR0aCwgdGhpcy5oZWlnaHQpO1xuXG4gICAgLy8gMS4gQ29uZmV0dGkgcmliYm9ucyAobm9ybWFsIGJsZW5kaW5nIGZvciBjcmlzcCB2aWJyYW50IGNvbG9yKVxuICAgIGN0eC5zYXZlKCk7XG4gICAgZm9yIChjb25zdCBjIG9mIHRoaXMuY29uZmV0dGkpIHtcbiAgICAgIGNvbnN0IGZhZGVTdGFydCA9IGMubWF4TGlmZSAqIDAuNzI7XG4gICAgICBjb25zdCBhbHBoYSA9XG4gICAgICAgIGMubGlmZSA8IGZhZGVTdGFydFxuICAgICAgICAgID8gMC45MlxuICAgICAgICAgIDogTWF0aC5tYXgoMCwgMC45MiAqICgxIC0gKGMubGlmZSAtIGZhZGVTdGFydCkgLyAoYy5tYXhMaWZlIC0gZmFkZVN0YXJ0KSkpO1xuICAgICAgaWYgKGFscGhhIDw9IDAuMDEpIGNvbnRpbnVlO1xuICAgICAgY29uc3Qgc2NhbGVYID0gTWF0aC5tYXgoMC4xOCwgTWF0aC5hYnMoTWF0aC5jb3MoYy5mbGlwUGhhc2UpKSk7XG4gICAgICBjdHguc2F2ZSgpO1xuICAgICAgY3R4LnRyYW5zbGF0ZShjLngsIGMueSk7XG4gICAgICBjdHgucm90YXRlKGMuYW5nbGUpO1xuICAgICAgY3R4LnNjYWxlKHNjYWxlWCwgMSk7XG4gICAgICBjdHguZ2xvYmFsQWxwaGEgPSBhbHBoYTtcbiAgICAgIGN0eC5maWxsU3R5bGUgPSBjLmNvbG9yO1xuICAgICAgY3R4LmZpbGxSZWN0KC1jLncgKiAwLjUsIC1jLmggKiAwLjUsIGMudywgYy5oKTtcbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgfVxuICAgIGN0eC5yZXN0b3JlKCk7XG5cbiAgICAvLyAyLiBBZGRpdGl2ZSBnbG93aW5nIGZpcmV3b3JrcyBsYXllclxuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4Lmdsb2JhbENvbXBvc2l0ZU9wZXJhdGlvbiA9ICdsaWdodGVyJztcblxuICAgIC8vIERldG9uYXRpb24gZ2xvdyBoYWxvc1xuICAgIGZvciAoY29uc3QgZiBvZiB0aGlzLmZsYXNoZXMpIHtcbiAgICAgIGNvbnN0IHAgPSBmLmxpZmUgLyBmLm1heExpZmU7XG4gICAgICBjb25zdCBhbHBoYSA9ICgxIC0gcCkgKiAoMSAtIHApICogMC42NTtcbiAgICAgIGNvbnN0IHJhZCA9IGYucmFkaXVzICogKDAuNDUgKyBwICogMC45KTtcbiAgICAgIGNvbnN0IGdyYWQgPSBjdHguY3JlYXRlUmFkaWFsR3JhZGllbnQoZi54LCBmLnksIDAsIGYueCwgZi55LCByYWQpO1xuICAgICAgZ3JhZC5hZGRDb2xvclN0b3AoMCwgJyNGRkZGRkYnKTtcbiAgICAgIGdyYWQuYWRkQ29sb3JTdG9wKDAuMzUsIGYuY29sb3IpO1xuICAgICAgZ3JhZC5hZGRDb2xvclN0b3AoMSwgJ3JnYmEoMCwwLDAsMCknKTtcbiAgICAgIGN0eC5nbG9iYWxBbHBoYSA9IGFscGhhO1xuICAgICAgY3R4LmZpbGxTdHlsZSA9IGdyYWQ7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBjdHguYXJjKGYueCwgZi55LCByYWQsIDAsIE1hdGguUEkgKiAyKTtcbiAgICAgIGN0eC5maWxsKCk7XG4gICAgfVxuXG4gICAgLy8gUmlzaW5nIHJvY2tldCB0cmFpbHNcbiAgICBjdHgubGluZUNhcCA9ICdyb3VuZCc7XG4gICAgZm9yIChjb25zdCByIG9mIHRoaXMucm9ja2V0cykge1xuICAgICAgZm9yIChsZXQgaSA9IDE7IGkgPCByLnRyYWlsLmxlbmd0aDsgaSsrKSB7XG4gICAgICAgIGNvbnN0IHRGcmFjID0gaSAvIHIudHJhaWwubGVuZ3RoO1xuICAgICAgICBjdHguZ2xvYmFsQWxwaGEgPSB0RnJhYyAqIDAuODU7XG4gICAgICAgIGN0eC5zdHJva2VTdHlsZSA9IGkgPT09IHIudHJhaWwubGVuZ3RoIC0gMSA/ICcjRkZGRkZGJyA6IHIuc2Vjb25kYXJ5Q29sb3I7XG4gICAgICAgIGN0eC5saW5lV2lkdGggPSAxLjQgKyB0RnJhYyAqIDIuNDtcbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBjdHgubW92ZVRvKHIudHJhaWxbaSAtIDFdLngsIHIudHJhaWxbaSAtIDFdLnkpO1xuICAgICAgICBjdHgubGluZVRvKHIudHJhaWxbaV0ueCwgci50cmFpbFtpXS55KTtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuICAgICAgfVxuICAgICAgY3R4Lmdsb2JhbEFscGhhID0gMTtcbiAgICAgIGN0eC5maWxsU3R5bGUgPSAnI0ZGRkZGRic7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBjdHguYXJjKHIueCwgci55LCAzLCAwLCBNYXRoLlBJICogMik7XG4gICAgICBjdHguZmlsbCgpO1xuICAgIH1cblxuICAgIC8vIEJ1cnN0IHNwYXJrcyB3aXRoIGx1bWlub3VzIHZlbG9jaXR5LXN0cmVha2VkIHRhaWxzICYgY3Jpc3AgZ2xvd2luZyBoZWFkc1xuICAgIGZvciAoY29uc3QgcyBvZiB0aGlzLnNwYXJrcykge1xuICAgICAgY29uc3QgcCA9IHMubGlmZSAvIHMubWF4TGlmZTtcbiAgICAgIGxldCBhbHBoYSA9IDEgLSBwICogcDtcbiAgICAgIGlmIChzLnR3aW5rbGUgJiYgcCA+IDAuMzUpIHtcbiAgICAgICAgYWxwaGEgKj0gMC41NSArIDAuNDUgKiBNYXRoLnNpbihzLnR3aW5rbGVQaGFzZSk7XG4gICAgICB9XG4gICAgICBpZiAoYWxwaGEgPD0gMC4wMikgY29udGludWU7XG5cbiAgICAgIGNvbnN0IHRhaWxYID0gcy54IC0gcy52eCAqIDAuMDY4O1xuICAgICAgY29uc3QgdGFpbFkgPSBzLnkgLSBzLnZ5ICogMC4wNjg7XG5cbiAgICAgIC8vIFNvZnQgbHVtaW5vdXMgb3V0ZXIgcmF5XG4gICAgICBjdHguZ2xvYmFsQWxwaGEgPSBhbHBoYSAqIDAuMzg7XG4gICAgICBjdHguc3Ryb2tlU3R5bGUgPSBzLmNvbG9yO1xuICAgICAgY3R4LmxpbmVXaWR0aCA9IE1hdGgubWF4KDIuMiwgcy5zaXplICogMS45ICogKDEgLSBwICogMC4zNSkpO1xuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4Lm1vdmVUbyh0YWlsWCwgdGFpbFkpO1xuICAgICAgY3R4LmxpbmVUbyhzLngsIHMueSk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAgIC8vIENyaXNwIGlubmVyIHN0cmVha1xuICAgICAgY3R4Lmdsb2JhbEFscGhhID0gYWxwaGEgKiAwLjkyO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gcCA8IDAuMjIgPyAnI0ZGRkZGRicgOiBzLmNvbG9yO1xuICAgICAgY3R4LmxpbmVXaWR0aCA9IE1hdGgubWF4KDEuMSwgcy5zaXplICogMC44NSAqICgxIC0gcCAqIDAuNCkpO1xuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4Lm1vdmVUbyh0YWlsWCwgdGFpbFkpO1xuICAgICAgY3R4LmxpbmVUbyhzLngsIHMueSk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAgIC8vIEJyaWdodCBzdGFyIGhlYWRcbiAgICAgIGN0eC5nbG9iYWxBbHBoYSA9IGFscGhhO1xuICAgICAgY3R4LmZpbGxTdHlsZSA9IHAgPCAwLjMgPyAnI0ZGRkZGRicgOiBzLmNvbG9yO1xuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4LmFyYyhzLngsIHMueSwgTWF0aC5tYXgoMS4xLCBzLnNpemUgKiAwLjY1ICogKDEgLSBwICogMC4zNSkpLCAwLCBNYXRoLlBJICogMik7XG4gICAgICBjdHguZmlsbCgpO1xuICAgIH1cblxuICAgIGN0eC5yZXN0b3JlKCk7XG4gIH1cbn1cbiIsICJpbXBvcnQgeyBHbG9iYWxMZWFkZXJib2FyZEVudHJ5LCBWYXJpYW50SWQgfSBmcm9tICcuL3R5cGVzJztcblxuZXhwb3J0IGNvbnN0IFdPUktFUl9CQVNFX1VSTCA9ICdodHRwczovL3N1ZG9rdS1zY29yZS5haXNoaXBpbmcud29ya2Vycy5kZXYnO1xuXG5jb25zdCBTVUJNSVRfVElNRU9VVF9NUyA9IDEwMDAwO1xuY29uc3QgRkVUQ0hfVElNRU9VVF9NUyA9IDEyMDAwO1xuXG5leHBvcnQgdHlwZSBHbG9iYWxMZWFkZXJib2FyZEVycm9yUmVhc29uID0gJ2NzcCcgfCAndGltZW91dCcgfCAnaHR0cCcgfCAncGFyc2UnIHwgJ25ldHdvcmsnO1xuXG5leHBvcnQgaW50ZXJmYWNlIFN1Ym1pdFNjb3JlUGF5bG9hZCB7XG4gIHBsYXllcl9pZDogc3RyaW5nO1xuICBwbGF5ZXJfbmFtZTogc3RyaW5nO1xuICBtb2RlOiBWYXJpYW50SWQ7XG4gIHNjb3JlX2RlbHRhOiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgU3VibWl0U2NvcmVSZXN1bHQge1xuICBvazogYm9vbGVhbjtcbiAgdG90YWxTY29yZT86IG51bWJlcjtcbiAgZ2FtZXNDbGVhcmVkPzogbnVtYmVyO1xuICByZWFzb24/OiBHbG9iYWxMZWFkZXJib2FyZEVycm9yUmVhc29uO1xuICBlcnJvcj86IHN0cmluZztcbn1cblxuZXhwb3J0IGludGVyZmFjZSBGZXRjaExlYWRlcmJvYXJkUmVzdWx0IHtcbiAgb2s6IGJvb2xlYW47XG4gIGVudHJpZXM6IEdsb2JhbExlYWRlcmJvYXJkRW50cnlbXTtcbiAgcmVhc29uPzogR2xvYmFsTGVhZGVyYm9hcmRFcnJvclJlYXNvbjtcbiAgZXJyb3I/OiBzdHJpbmc7XG59XG5cbmxldCBsYXN0Q3NwVmlvbGF0aW9uQXQgPSAwO1xuXG5pZiAodHlwZW9mIHdpbmRvdyAhPT0gJ3VuZGVmaW5lZCcgJiYgdHlwZW9mIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyID09PSAnZnVuY3Rpb24nKSB7XG4gIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdzZWN1cml0eXBvbGljeXZpb2xhdGlvbicsIChldjogU2VjdXJpdHlQb2xpY3lWaW9sYXRpb25FdmVudCkgPT4ge1xuICAgIGNvbnN0IHVyaSA9IGV2LmJsb2NrZWRVUkkgfHwgJyc7XG4gICAgY29uc3QgZGlyZWN0aXZlID0gZXYuZWZmZWN0aXZlRGlyZWN0aXZlIHx8IGV2LnZpb2xhdGVkRGlyZWN0aXZlIHx8ICcnO1xuICAgIGlmIChcbiAgICAgIHVyaS5pbmNsdWRlcygnc3Vkb2t1LXNjb3JlLmFpc2hpcGluZy53b3JrZXJzLmRldicpIHx8XG4gICAgICBkaXJlY3RpdmUuc3RhcnRzV2l0aCgnY29ubmVjdC1zcmMnKVxuICAgICkge1xuICAgICAgbGFzdENzcFZpb2xhdGlvbkF0ID0gRGF0ZS5ub3coKTtcbiAgICB9XG4gIH0pO1xufVxuXG5mdW5jdGlvbiBidWlsZFdvcmtlclVybChwYXRoOiBzdHJpbmcpOiBzdHJpbmcge1xuICBjb25zdCBiYXNlID0gV09SS0VSX0JBU0VfVVJMLnJlcGxhY2UoL1xcLyskLywgJycpO1xuICBjb25zdCBjbGVhblBhdGggPSBwYXRoLnN0YXJ0c1dpdGgoJy8nKSA/IHBhdGggOiBgLyR7cGF0aH1gO1xuICByZXR1cm4gYCR7YmFzZX0ke2NsZWFuUGF0aH1gO1xufVxuXG5mdW5jdGlvbiBjbGFzc2lmeUZldGNoRXJyb3IoXG4gIGVycjogdW5rbm93bixcbiAgc3RhcnRlZEF0OiBudW1iZXJcbik6IHsgcmVhc29uOiBHbG9iYWxMZWFkZXJib2FyZEVycm9yUmVhc29uOyBlcnJvcjogc3RyaW5nIH0ge1xuICBpZiAobGFzdENzcFZpb2xhdGlvbkF0ID49IHN0YXJ0ZWRBdCAtIDUwICYmIERhdGUubm93KCkgLSBsYXN0Q3NwVmlvbGF0aW9uQXQgPCAyMDAwKSB7XG4gICAgcmV0dXJuIHtcbiAgICAgIHJlYXNvbjogJ2NzcCcsXG4gICAgICBlcnJvcjogJ0Jsb2NrZWQgYnkgQ29udGVudCBTZWN1cml0eSBQb2xpY3kgKGNvbm5lY3Qtc3JjKScsXG4gICAgfTtcbiAgfVxuICBpZiAoZXJyIGluc3RhbmNlb2YgRXJyb3IgJiYgZXJyLm5hbWUgPT09ICdBYm9ydEVycm9yJykge1xuICAgIHJldHVybiB7IHJlYXNvbjogJ3RpbWVvdXQnLCBlcnJvcjogJ1JlcXVlc3QgdGltZWQgb3V0JyB9O1xuICB9XG4gIHJldHVybiB7XG4gICAgcmVhc29uOiAnbmV0d29yaycsXG4gICAgZXJyb3I6IGVyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiAnTmV0d29yayBlcnJvcicsXG4gIH07XG59XG5cbmFzeW5jIGZ1bmN0aW9uIGZldGNoV2l0aFRpbWVvdXQoXG4gIHVybDogc3RyaW5nLFxuICBpbml0OiBSZXF1ZXN0SW5pdCxcbiAgdGltZW91dE1zOiBudW1iZXJcbik6IFByb21pc2U8UmVzcG9uc2U+IHtcbiAgY29uc3QgY29udHJvbGxlciA9IHR5cGVvZiBBYm9ydENvbnRyb2xsZXIgIT09ICd1bmRlZmluZWQnID8gbmV3IEFib3J0Q29udHJvbGxlcigpIDogbnVsbDtcbiAgY29uc3QgdGltZXIgPSBjb250cm9sbGVyID8gd2luZG93LnNldFRpbWVvdXQoKCkgPT4gY29udHJvbGxlci5hYm9ydCgpLCB0aW1lb3V0TXMpIDogMDtcbiAgdHJ5IHtcbiAgICByZXR1cm4gYXdhaXQgZmV0Y2godXJsLCB7XG4gICAgICBtb2RlOiAnY29ycycsXG4gICAgICBjcmVkZW50aWFsczogJ29taXQnLFxuICAgICAgLi4uaW5pdCxcbiAgICAgIHNpZ25hbDogY29udHJvbGxlciA/IGNvbnRyb2xsZXIuc2lnbmFsIDogdW5kZWZpbmVkLFxuICAgIH0pO1xuICB9IGZpbmFsbHkge1xuICAgIGlmICh0aW1lcikgd2luZG93LmNsZWFyVGltZW91dCh0aW1lcik7XG4gIH1cbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHN1Ym1pdEdsb2JhbFNjb3JlKFxuICBwYXlsb2FkOiBTdWJtaXRTY29yZVBheWxvYWRcbik6IFByb21pc2U8U3VibWl0U2NvcmVSZXN1bHQ+IHtcbiAgY29uc3Qgc3RhcnRlZEF0ID0gRGF0ZS5ub3coKTtcbiAgdHJ5IHtcbiAgICBjb25zdCByZXMgPSBhd2FpdCBmZXRjaFdpdGhUaW1lb3V0KFxuICAgICAgYnVpbGRXb3JrZXJVcmwoJy9hcGkvc2NvcmUnKSxcbiAgICAgIHtcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXG4gICAgICAgIGhlYWRlcnM6IHtcbiAgICAgICAgICAnQ29udGVudC1UeXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nLFxuICAgICAgICB9LFxuICAgICAgICBib2R5OiBKU09OLnN0cmluZ2lmeSh7XG4gICAgICAgICAgcGxheWVyX2lkOiBwYXlsb2FkLnBsYXllcl9pZCxcbiAgICAgICAgICBwbGF5ZXJfbmFtZTogcGF5bG9hZC5wbGF5ZXJfbmFtZSxcbiAgICAgICAgICBtb2RlOiBwYXlsb2FkLm1vZGUsXG4gICAgICAgICAgc2NvcmVfZGVsdGE6IE1hdGgubWF4KDAsIE1hdGgucm91bmQocGF5bG9hZC5zY29yZV9kZWx0YSkpLFxuICAgICAgICB9KSxcbiAgICAgIH0sXG4gICAgICBTVUJNSVRfVElNRU9VVF9NU1xuICAgICk7XG5cbiAgICBpZiAoIXJlcy5vaykge1xuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCByZWFzb246ICdodHRwJywgZXJyb3I6IGBIVFRQICR7cmVzLnN0YXR1c31gIH07XG4gICAgfVxuXG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGRhdGEgPSAoYXdhaXQgcmVzLmpzb24oKSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj47XG4gICAgICBjb25zdCB0b3RhbFNjb3JlID1cbiAgICAgICAgdHlwZW9mIGRhdGEudG90YWxfc2NvcmUgPT09ICdudW1iZXInXG4gICAgICAgICAgPyBkYXRhLnRvdGFsX3Njb3JlXG4gICAgICAgICAgOiB0eXBlb2YgZGF0YS50b3RhbFNjb3JlID09PSAnbnVtYmVyJ1xuICAgICAgICAgICAgPyBkYXRhLnRvdGFsU2NvcmVcbiAgICAgICAgICAgIDogdW5kZWZpbmVkO1xuICAgICAgY29uc3QgZ2FtZXNDbGVhcmVkID1cbiAgICAgICAgdHlwZW9mIGRhdGEuZ2FtZXNfY2xlYXJlZCA9PT0gJ251bWJlcidcbiAgICAgICAgICA/IGRhdGEuZ2FtZXNfY2xlYXJlZFxuICAgICAgICAgIDogdHlwZW9mIGRhdGEuZ2FtZXNDbGVhcmVkID09PSAnbnVtYmVyJ1xuICAgICAgICAgICAgPyBkYXRhLmdhbWVzQ2xlYXJlZFxuICAgICAgICAgICAgOiB1bmRlZmluZWQ7XG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgdG90YWxTY29yZSwgZ2FtZXNDbGVhcmVkIH07XG4gICAgfSBjYXRjaCB7XG4gICAgICByZXR1cm4geyBvazogdHJ1ZSB9O1xuICAgIH1cbiAgfSBjYXRjaCAoZXJyKSB7XG4gICAgY29uc3QgY2xhc3NpZmllZCA9IGNsYXNzaWZ5RmV0Y2hFcnJvcihlcnIsIHN0YXJ0ZWRBdCk7XG4gICAgcmV0dXJuIHtcbiAgICAgIG9rOiBmYWxzZSxcbiAgICAgIHJlYXNvbjogY2xhc3NpZmllZC5yZWFzb24sXG4gICAgICBlcnJvcjogY2xhc3NpZmllZC5lcnJvcixcbiAgICB9O1xuICB9XG59XG5cbmZ1bmN0aW9uIGV4dHJhY3RSYXdSb3dzKGpzb246IHVua25vd24pOiB1bmtub3duW10gfCBudWxsIHtcbiAgaWYgKEFycmF5LmlzQXJyYXkoanNvbikpIHJldHVybiBqc29uO1xuICBpZiAoIWpzb24gfHwgdHlwZW9mIGpzb24gIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbDtcbiAgY29uc3Qgb2JqID0ganNvbiBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPjtcbiAgZm9yIChjb25zdCBrZXkgb2YgWydsZWFkZXJib2FyZCcsICdyZXN1bHRzJywgJ2RhdGEnLCAncm93cycsICdpdGVtcycsICdlbnRyaWVzJ10pIHtcbiAgICBpZiAoQXJyYXkuaXNBcnJheShvYmpba2V5XSkpIHtcbiAgICAgIHJldHVybiBvYmpba2V5XSBhcyB1bmtub3duW107XG4gICAgfVxuICB9XG4gIHJldHVybiBudWxsO1xufVxuXG5mdW5jdGlvbiBwYXJzZU51bWJlcih2YWw6IHVua25vd24sIGZhbGxiYWNrID0gMCk6IG51bWJlciB7XG4gIGlmICh0eXBlb2YgdmFsID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodmFsKSkgcmV0dXJuIHZhbDtcbiAgaWYgKHR5cGVvZiB2YWwgPT09ICdzdHJpbmcnICYmIHZhbC50cmltKCkgIT09ICcnKSB7XG4gICAgY29uc3QgbiA9IE51bWJlcih2YWwpO1xuICAgIGlmIChOdW1iZXIuaXNGaW5pdGUobikpIHJldHVybiBuO1xuICB9XG4gIHJldHVybiBmYWxsYmFjaztcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoR2xvYmFsTGVhZGVyYm9hcmQoXG4gIG1vZGU6IFZhcmlhbnRJZCxcbiAgbGltaXQgPSA1MFxuKTogUHJvbWlzZTxGZXRjaExlYWRlcmJvYXJkUmVzdWx0PiB7XG4gIGNvbnN0IHN0YXJ0ZWRBdCA9IERhdGUubm93KCk7XG4gIHRyeSB7XG4gICAgY29uc3QgY2xhbXBlZExpbWl0ID0gTWF0aC5tYXgoMSwgTWF0aC5taW4oMTAwLCBNYXRoLmZsb29yKGxpbWl0KSkpO1xuICAgIGNvbnN0IHVybCA9IGJ1aWxkV29ya2VyVXJsKFxuICAgICAgYC9hcGkvbGVhZGVyYm9hcmQ/bW9kZT0ke2VuY29kZVVSSUNvbXBvbmVudChtb2RlKX0mbGltaXQ9JHtjbGFtcGVkTGltaXR9YFxuICAgICk7XG4gICAgY29uc3QgcmVzID0gYXdhaXQgZmV0Y2hXaXRoVGltZW91dChcbiAgICAgIHVybCxcbiAgICAgIHtcbiAgICAgICAgbWV0aG9kOiAnR0VUJyxcbiAgICAgICAgY2FjaGU6ICduby1zdG9yZScsXG4gICAgICB9LFxuICAgICAgRkVUQ0hfVElNRU9VVF9NU1xuICAgICk7XG5cbiAgICBpZiAoIXJlcy5vaykge1xuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBlbnRyaWVzOiBbXSwgcmVhc29uOiAnaHR0cCcsIGVycm9yOiBgSFRUUCAke3Jlcy5zdGF0dXN9YCB9O1xuICAgIH1cblxuICAgIGNvbnN0IGpzb24gPSAoYXdhaXQgcmVzLmpzb24oKSkgYXMgdW5rbm93bjtcbiAgICBjb25zdCByYXdSb3dzID0gZXh0cmFjdFJhd1Jvd3MoanNvbik7XG4gICAgaWYgKCFyYXdSb3dzKSB7XG4gICAgICByZXR1cm4ge1xuICAgICAgICBvazogZmFsc2UsXG4gICAgICAgIGVudHJpZXM6IFtdLFxuICAgICAgICByZWFzb246ICdwYXJzZScsXG4gICAgICAgIGVycm9yOiAnVW5leHBlY3RlZCByZXNwb25zZSBmb3JtYXQnLFxuICAgICAgfTtcbiAgICB9XG5cbiAgICBjb25zdCBlbnRyaWVzOiBHbG9iYWxMZWFkZXJib2FyZEVudHJ5W10gPSBbXTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHJhd1Jvd3MubGVuZ3RoOyBpKyspIHtcbiAgICAgIGNvbnN0IGl0ZW0gPSByYXdSb3dzW2ldO1xuICAgICAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgY29udGludWU7XG4gICAgICBjb25zdCByZWMgPSBpdGVtIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+O1xuICAgICAgY29uc3QgcGxheWVySWQgPSBTdHJpbmcocmVjLnBsYXllcl9pZCA/PyByZWMucGxheWVySWQgPz8gJycpO1xuICAgICAgY29uc3QgcGxheWVyTmFtZSA9XG4gICAgICAgIFN0cmluZyhyZWMucGxheWVyX25hbWUgPz8gcmVjLnBsYXllck5hbWUgPz8gcmVjLm5pY2tuYW1lID8/ICdQbGF5ZXInKS50cmltKCkgfHwgJ1BsYXllcic7XG4gICAgICBjb25zdCB0b3RhbFNjb3JlID0gTWF0aC5tYXgoXG4gICAgICAgIDAsXG4gICAgICAgIE1hdGgucm91bmQocGFyc2VOdW1iZXIocmVjLnRvdGFsX3Njb3JlID8/IHJlYy50b3RhbFNjb3JlID8/IHJlYy5zY29yZSwgMCkpXG4gICAgICApO1xuICAgICAgY29uc3QgZ2FtZXNDbGVhcmVkID0gTWF0aC5tYXgoXG4gICAgICAgIDAsXG4gICAgICAgIE1hdGguZmxvb3IoXG4gICAgICAgICAgcGFyc2VOdW1iZXIoXG4gICAgICAgICAgICByZWMuZ2FtZXNfY2xlYXJlZCA/PyByZWMuZ2FtZXNDbGVhcmVkID8/IHJlYy5nYW1lc19wbGF5ZWQgPz8gcmVjLmdhbWVzUGxheWVkLFxuICAgICAgICAgICAgMFxuICAgICAgICAgIClcbiAgICAgICAgKVxuICAgICAgKTtcbiAgICAgIGNvbnN0IHJhbmsgPSBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHBhcnNlTnVtYmVyKHJlYy5yYW5rLCBpICsgMSkpKTtcblxuICAgICAgZW50cmllcy5wdXNoKHtcbiAgICAgICAgcmFuayxcbiAgICAgICAgcGxheWVyX2lkOiBwbGF5ZXJJZCxcbiAgICAgICAgcGxheWVyX25hbWU6IHBsYXllck5hbWUsXG4gICAgICAgIG1vZGUsXG4gICAgICAgIHRvdGFsX3Njb3JlOiB0b3RhbFNjb3JlLFxuICAgICAgICBnYW1lc19jbGVhcmVkOiBnYW1lc0NsZWFyZWQsXG4gICAgICB9KTtcbiAgICB9XG5cbiAgICByZXR1cm4geyBvazogdHJ1ZSwgZW50cmllcyB9O1xuICB9IGNhdGNoIChlcnIpIHtcbiAgICBjb25zdCBjbGFzc2lmaWVkID0gY2xhc3NpZnlGZXRjaEVycm9yKGVyciwgc3RhcnRlZEF0KTtcbiAgICByZXR1cm4ge1xuICAgICAgb2s6IGZhbHNlLFxuICAgICAgZW50cmllczogW10sXG4gICAgICByZWFzb246IGNsYXNzaWZpZWQucmVhc29uLFxuICAgICAgZXJyb3I6IGNsYXNzaWZpZWQuZXJyb3IsXG4gICAgfTtcbiAgfVxufVxuIiwgImltcG9ydCB7IGxvYWRTdGF0ZSwgc2F2ZVN0YXRlIH0gZnJvbSAnQHBpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybSc7XG5pbXBvcnQge1xuICBESUZGSUNVTFRJRVMsXG4gIERpZmZpY3VsdHlJZCxcbiAgRmVhdHVyZWRNb2RlLFxuICBHUklEX1NJWkVTLFxuICBHYW1lU2V0dGluZ3MsXG4gIEdyaWRTaXplLFxuICBMYW5ndWFnZSxcbiAgTGVhZGVyYm9hcmRFbnRyeSxcbiAgU2NvcmVCcmVha2Rvd24sXG4gIFZBUklBTlRTLFxuICBWYXJpYW50SWQsXG4gIGdldERpZmZpY3VsdHlDb25maWcsXG4gIGdldEdyaWRTaXplQ29uZmlnLFxuICBnZXRWYXJpYW50Q29uZmlnLFxufSBmcm9tICcuL3R5cGVzJztcblxuY29uc3QgS0VZX1NFVFRJTkdTID0gJ3N1ZG9rdV9zZXR0aW5nc192MSc7XG5jb25zdCBLRVlfTEVBREVSQk9BUkQgPSAnc3Vkb2t1X2xlYWRlcmJvYXJkX3YyJztcbmNvbnN0IEtFWV9OSUNLTkFNRSA9ICdzdWRva3Vfbmlja25hbWVfdjEnO1xuY29uc3QgS0VZX0JFU1RfU0NPUkUgPSAnc3Vkb2t1X2Jlc3Rfc2NvcmVfdjInO1xuY29uc3QgS0VZX1BST0dSRVNTSU9OID0gJ3N1ZG9rdV9wcm9ncmVzc2lvbl92MSc7XG5jb25zdCBLRVlfRkVBVFVSRURfTU9ERSA9ICdzdWRva3VfZmVhdHVyZWRfbW9kZV92MSc7XG5jb25zdCBMT0NBTF9MQU5HX0tFWSA9ICdzdWRva3VfbGFuZ192MSc7XG5jb25zdCBMT0NBTF9QUk9HUkVTU0lPTl9LRVkgPSAnc3Vkb2t1X3Byb2dyZXNzaW9uX3YxJztcbmNvbnN0IExPQ0FMX0ZFQVRVUkVEX01PREVfS0VZID0gJ3N1ZG9rdV9mZWF0dXJlZF9tb2RlJztcblxuZXhwb3J0IGNvbnN0IERFRkFVTFRfRkVBVFVSRURfTU9ERTogRmVhdHVyZWRNb2RlID0ge1xuICB2YXJpYW50OiAnY2xhc3NpYycsXG4gIHNpemU6IDksXG4gIGRpZmZpY3VsdHk6ICdlYXN5Jyxcbn07XG5cbmNvbnN0IFZBTElEX1ZBUklBTlRfSURTID0gbmV3IFNldDxzdHJpbmc+KFZBUklBTlRTLm1hcCgodikgPT4gdi5pZCkpO1xuY29uc3QgVkFMSURfR1JJRF9TSVpFUyA9IG5ldyBTZXQ8bnVtYmVyPihHUklEX1NJWkVTLm1hcCgoZykgPT4gZy5zaXplKSk7XG5jb25zdCBWQUxJRF9ESUZGSUNVTFRZX0lEUyA9IG5ldyBTZXQ8c3RyaW5nPihESUZGSUNVTFRJRVMubWFwKChkKSA9PiBkLmlkKSk7XG5cbmZ1bmN0aW9uIHNhbml0aXplRmVhdHVyZWRNb2RlKHJhdzogdW5rbm93bik6IEZlYXR1cmVkTW9kZSB8IG51bGwge1xuICBpZiAoIXJhdyB8fCB0eXBlb2YgcmF3ICE9PSAnb2JqZWN0JyB8fCBBcnJheS5pc0FycmF5KHJhdykpIHJldHVybiBudWxsO1xuICBjb25zdCBvYmogPSByYXcgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj47XG4gIGlmICh0eXBlb2Ygb2JqLnZhcmlhbnQgIT09ICdzdHJpbmcnIHx8ICFWQUxJRF9WQVJJQU5UX0lEUy5oYXMob2JqLnZhcmlhbnQpKSB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cbiAgaWYgKHR5cGVvZiBvYmouZGlmZmljdWx0eSAhPT0gJ3N0cmluZycgfHwgIVZBTElEX0RJRkZJQ1VMVFlfSURTLmhhcyhvYmouZGlmZmljdWx0eSkpIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuICBjb25zdCB2YXJpYW50ID0gb2JqLnZhcmlhbnQgYXMgVmFyaWFudElkO1xuICBjb25zdCBkaWZmaWN1bHR5ID0gb2JqLmRpZmZpY3VsdHkgYXMgRGlmZmljdWx0eUlkO1xuICBjb25zdCB2Q2ZnID0gZ2V0VmFyaWFudENvbmZpZyh2YXJpYW50KTtcbiAgY29uc3Qgc2l6ZTogR3JpZFNpemUgPVxuICAgIHZDZmcuc3VwcG9ydHNTaXplcyAmJiB0eXBlb2Ygb2JqLnNpemUgPT09ICdudW1iZXInICYmIFZBTElEX0dSSURfU0laRVMuaGFzKG9iai5zaXplKVxuICAgICAgPyAob2JqLnNpemUgYXMgR3JpZFNpemUpXG4gICAgICA6IHZDZmcuZGVmYXVsdFNpemU7XG4gIHJldHVybiB7IHZhcmlhbnQsIHNpemUsIGRpZmZpY3VsdHkgfTtcbn1cblxuZnVuY3Rpb24gcmVhZFJhd0NhY2hlZEZlYXR1cmVkTW9kZSgpOiBGZWF0dXJlZE1vZGUgfCBudWxsIHtcbiAgdHJ5IHtcbiAgICBjb25zdCByYXcgPSB3aW5kb3cubG9jYWxTdG9yYWdlLmdldEl0ZW0oTE9DQUxfRkVBVFVSRURfTU9ERV9LRVkpO1xuICAgIGlmICghcmF3KSByZXR1cm4gbnVsbDtcbiAgICByZXR1cm4gc2FuaXRpemVGZWF0dXJlZE1vZGUoSlNPTi5wYXJzZShyYXcpIGFzIHVua25vd24pO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgc3RvcmFnZSBhY2Nlc3MgZXJyb3JzIGluIHJlc3RyaWN0ZWQgaWZyYW1lc1xuICAgIHJldHVybiBudWxsO1xuICB9XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkQ2FjaGVkRmVhdHVyZWRNb2RlKCk6IEZlYXR1cmVkTW9kZSB7XG4gIHJldHVybiByZWFkUmF3Q2FjaGVkRmVhdHVyZWRNb2RlKCkgPz8geyAuLi5ERUZBVUxUX0ZFQVRVUkVEX01PREUgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHdyaXRlQ2FjaGVkRmVhdHVyZWRNb2RlKG1vZGU6IEZlYXR1cmVkTW9kZSk6IHZvaWQge1xuICBjb25zdCBjbGVhbiA9IHNhbml0aXplRmVhdHVyZWRNb2RlKG1vZGUpID8/IERFRkFVTFRfRkVBVFVSRURfTU9ERTtcbiAgdHJ5IHtcbiAgICB3aW5kb3cubG9jYWxTdG9yYWdlLnNldEl0ZW0oTE9DQUxfRkVBVFVSRURfTU9ERV9LRVksIEpTT04uc3RyaW5naWZ5KGNsZWFuKSk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBzdG9yYWdlIGFjY2VzcyBlcnJvcnNcbiAgfVxufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gbG9hZEZlYXR1cmVkTW9kZSgpOiBQcm9taXNlPEZlYXR1cmVkTW9kZT4ge1xuICBjb25zdCBsb2NhbCA9IHJlYWRSYXdDYWNoZWRGZWF0dXJlZE1vZGUoKTtcbiAgY29uc3QgcmVtb3RlID0gc2FuaXRpemVGZWF0dXJlZE1vZGUoXG4gICAgYXdhaXQgbG9hZFN0YXRlPEZlYXR1cmVkTW9kZSB8IG51bGw+KEtFWV9GRUFUVVJFRF9NT0RFLCBudWxsKVxuICApO1xuICBpZiAobG9jYWwpIHtcbiAgICByZXR1cm4gbG9jYWw7XG4gIH1cbiAgaWYgKHJlbW90ZSkge1xuICAgIHdyaXRlQ2FjaGVkRmVhdHVyZWRNb2RlKHJlbW90ZSk7XG4gICAgcmV0dXJuIHJlbW90ZTtcbiAgfVxuICByZXR1cm4geyAuLi5ERUZBVUxUX0ZFQVRVUkVEX01PREUgfTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNhdmVGZWF0dXJlZE1vZGUobW9kZTogRmVhdHVyZWRNb2RlKTogUHJvbWlzZTxGZWF0dXJlZE1vZGU+IHtcbiAgY29uc3QgY2xlYW4gPSBzYW5pdGl6ZUZlYXR1cmVkTW9kZShtb2RlKSA/PyB7IC4uLkRFRkFVTFRfRkVBVFVSRURfTU9ERSB9O1xuICB3cml0ZUNhY2hlZEZlYXR1cmVkTW9kZShjbGVhbik7XG4gIGF3YWl0IHNhdmVTdGF0ZShLRVlfRkVBVFVSRURfTU9ERSwgY2xlYW4pO1xuICByZXR1cm4gY2xlYW47XG59XG5cbmV4cG9ydCB0eXBlIERpZmZpY3VsdHlQcm9ncmVzc2lvbiA9IFJlY29yZDxzdHJpbmcsIG51bWJlcj47XG5cbmV4cG9ydCBmdW5jdGlvbiBtYWtlUHJvZ3Jlc3Npb25LZXkoXG4gIHZhcmlhbnQ6IFZhcmlhbnRJZCxcbiAgc2l6ZTogR3JpZFNpemUsXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZFxuKTogc3RyaW5nIHtcbiAgcmV0dXJuIGAke3ZhcmlhbnR9OiR7c2l6ZX06JHtkaWZmaWN1bHR5fWA7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkQ2FjaGVkUHJvZ3Jlc3Npb24oKTogRGlmZmljdWx0eVByb2dyZXNzaW9uIHtcbiAgdHJ5IHtcbiAgICBjb25zdCByYXcgPSB3aW5kb3cubG9jYWxTdG9yYWdlLmdldEl0ZW0oTE9DQUxfUFJPR1JFU1NJT05fS0VZKTtcbiAgICBpZiAoIXJhdykgcmV0dXJuIHt9O1xuICAgIGNvbnN0IHBhcnNlZCA9IEpTT04ucGFyc2UocmF3KSBhcyB1bmtub3duO1xuICAgIGlmIChwYXJzZWQgJiYgdHlwZW9mIHBhcnNlZCA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkocGFyc2VkKSkge1xuICAgICAgY29uc3QgY2xlYW46IERpZmZpY3VsdHlQcm9ncmVzc2lvbiA9IHt9O1xuICAgICAgZm9yIChjb25zdCBbaywgdl0gb2YgT2JqZWN0LmVudHJpZXMocGFyc2VkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSkge1xuICAgICAgICBpZiAodHlwZW9mIHYgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2KSAmJiB2ID49IDApIHtcbiAgICAgICAgICBjbGVhbltrXSA9IE1hdGguZmxvb3Iodik7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybiBjbGVhbjtcbiAgICB9XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBzdG9yYWdlIGFjY2VzcyBlcnJvcnMgaW4gcmVzdHJpY3RlZCBpZnJhbWVzXG4gIH1cbiAgcmV0dXJuIHt9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gd3JpdGVDYWNoZWRQcm9ncmVzc2lvbihwcm9nOiBEaWZmaWN1bHR5UHJvZ3Jlc3Npb24pOiB2b2lkIHtcbiAgdHJ5IHtcbiAgICB3aW5kb3cubG9jYWxTdG9yYWdlLnNldEl0ZW0oTE9DQUxfUFJPR1JFU1NJT05fS0VZLCBKU09OLnN0cmluZ2lmeShwcm9nKSk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBzdG9yYWdlIGFjY2VzcyBlcnJvcnNcbiAgfVxufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gbG9hZFByb2dyZXNzaW9uKCk6IFByb21pc2U8RGlmZmljdWx0eVByb2dyZXNzaW9uPiB7XG4gIGNvbnN0IGxvY2FsID0gcmVhZENhY2hlZFByb2dyZXNzaW9uKCk7XG4gIGNvbnN0IHJlbW90ZSA9IGF3YWl0IGxvYWRTdGF0ZTxEaWZmaWN1bHR5UHJvZ3Jlc3Npb24gfCBudWxsPihLRVlfUFJPR1JFU1NJT04sIG51bGwpO1xuICBjb25zdCBtZXJnZWQ6IERpZmZpY3VsdHlQcm9ncmVzc2lvbiA9IHsgLi4ubG9jYWwgfTtcbiAgaWYgKHJlbW90ZSAmJiB0eXBlb2YgcmVtb3RlID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShyZW1vdGUpKSB7XG4gICAgZm9yIChjb25zdCBbaywgdl0gb2YgT2JqZWN0LmVudHJpZXMocmVtb3RlKSkge1xuICAgICAgaWYgKHR5cGVvZiB2ID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodikgJiYgdiA+PSAwKSB7XG4gICAgICAgIG1lcmdlZFtrXSA9IE1hdGgubWF4KG1lcmdlZFtrXSA/PyAwLCBNYXRoLmZsb29yKHYpKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgd3JpdGVDYWNoZWRQcm9ncmVzc2lvbihtZXJnZWQpO1xuICByZXR1cm4gbWVyZ2VkO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2F2ZVByb2dyZXNzaW9uKHByb2c6IERpZmZpY3VsdHlQcm9ncmVzc2lvbik6IFByb21pc2U8dm9pZD4ge1xuICB3cml0ZUNhY2hlZFByb2dyZXNzaW9uKHByb2cpO1xuICBhd2FpdCBzYXZlU3RhdGUoS0VZX1BST0dSRVNTSU9OLCBwcm9nKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRDYWNoZWRMYW5ndWFnZSgpOiBMYW5ndWFnZSB7XG4gIHRyeSB7XG4gICAgY29uc3QgdmFsID0gd2luZG93LmxvY2FsU3RvcmFnZS5nZXRJdGVtKExPQ0FMX0xBTkdfS0VZKTtcbiAgICBpZiAodmFsID09PSAnemgnIHx8IHZhbCA9PT0gJ2VuJykgcmV0dXJuIHZhbDtcbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIHN0b3JhZ2UgYWNjZXNzIGVycm9ycyBpbiByZXN0cmljdGVkIGlmcmFtZXNcbiAgfVxuICByZXR1cm4gJ2VuJztcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHdyaXRlQ2FjaGVkTGFuZ3VhZ2UobGFuZzogTGFuZ3VhZ2UpOiB2b2lkIHtcbiAgdHJ5IHtcbiAgICB3aW5kb3cubG9jYWxTdG9yYWdlLnNldEl0ZW0oTE9DQUxfTEFOR19LRVksIGxhbmcpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgc3RvcmFnZSBhY2Nlc3MgZXJyb3JzXG4gIH1cbn1cblxuZXhwb3J0IGNvbnN0IERFRkFVTFRfU0VUVElOR1M6IEdhbWVTZXR0aW5ncyA9IHtcbiAgbGFuZ3VhZ2U6ICdlbicsXG4gIG11c2ljRW5hYmxlZDogdHJ1ZSxcbiAgc2Z4RW5hYmxlZDogdHJ1ZSxcbiAgYXV0b0NsZWFyTm90ZXM6IHRydWUsXG4gIGhpZ2hsaWdodFNhbWVEaWdpdHM6IHRydWUsXG59O1xuXG5jb25zdCBMRUdBQ1lfU0VFRF9JRFMgPSBuZXcgU2V0KFtcbiAgJ3NlZWQtZXhwZXJ0JyxcbiAgJ3NlZWQtc2FtdXJhaScsXG4gICdzZWVkLTEnLFxuICAnc2VlZC0yJyxcbiAgJ3NlZWQtY3ViZScsXG4gICdzZWVkLWppZ3NhdycsXG4gICdzZWVkLTQnLFxuICAnc2VlZC1za3knLFxuICAnc2VlZC02Jyxcbl0pO1xuXG5mdW5jdGlvbiBpc1NlZWRlZEVudHJ5KGVudHJ5OiBQYXJ0aWFsPExlYWRlcmJvYXJkRW50cnk+IHwgbnVsbCB8IHVuZGVmaW5lZCk6IGJvb2xlYW4ge1xuICBpZiAoIWVudHJ5KSByZXR1cm4gdHJ1ZTtcbiAgaWYgKGVudHJ5LmlzU2VlZCA9PT0gdHJ1ZSkgcmV0dXJuIHRydWU7XG4gIGlmIChcbiAgICB0eXBlb2YgZW50cnkuaWQgPT09ICdzdHJpbmcnICYmXG4gICAgKGVudHJ5LmlkLnN0YXJ0c1dpdGgoJ3NlZWQtJykgfHwgTEVHQUNZX1NFRURfSURTLmhhcyhlbnRyeS5pZCkpXG4gICkge1xuICAgIHJldHVybiB0cnVlO1xuICB9XG4gIHJldHVybiBmYWxzZTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWRTZXR0aW5ncygpOiBQcm9taXNlPEdhbWVTZXR0aW5ncz4ge1xuICBjb25zdCBjYWNoZWRMYW5nID0gcmVhZENhY2hlZExhbmd1YWdlKCk7XG4gIGNvbnN0IHJhdyA9IGF3YWl0IGxvYWRTdGF0ZTxQYXJ0aWFsPEdhbWVTZXR0aW5ncz4gfCBudWxsPihLRVlfU0VUVElOR1MsIG51bGwpO1xuICBpZiAoIXJhdyB8fCB0eXBlb2YgcmF3ICE9PSAnb2JqZWN0Jykge1xuICAgIHJldHVybiB7IC4uLkRFRkFVTFRfU0VUVElOR1MsIGxhbmd1YWdlOiBjYWNoZWRMYW5nIH07XG4gIH1cbiAgY29uc3QgbGFuZ3VhZ2U6IExhbmd1YWdlID1cbiAgICByYXcubGFuZ3VhZ2UgPT09ICd6aCcgfHwgcmF3Lmxhbmd1YWdlID09PSAnZW4nID8gcmF3Lmxhbmd1YWdlIDogY2FjaGVkTGFuZztcbiAgd3JpdGVDYWNoZWRMYW5ndWFnZShsYW5ndWFnZSk7XG4gIHJldHVybiB7XG4gICAgbGFuZ3VhZ2UsXG4gICAgbXVzaWNFbmFibGVkOlxuICAgICAgdHlwZW9mIHJhdy5tdXNpY0VuYWJsZWQgPT09ICdib29sZWFuJ1xuICAgICAgICA/IHJhdy5tdXNpY0VuYWJsZWRcbiAgICAgICAgOiBERUZBVUxUX1NFVFRJTkdTLm11c2ljRW5hYmxlZCxcbiAgICBzZnhFbmFibGVkOlxuICAgICAgdHlwZW9mIHJhdy5zZnhFbmFibGVkID09PSAnYm9vbGVhbidcbiAgICAgICAgPyByYXcuc2Z4RW5hYmxlZFxuICAgICAgICA6IERFRkFVTFRfU0VUVElOR1Muc2Z4RW5hYmxlZCxcbiAgICBhdXRvQ2xlYXJOb3RlczpcbiAgICAgIHR5cGVvZiByYXcuYXV0b0NsZWFyTm90ZXMgPT09ICdib29sZWFuJ1xuICAgICAgICA/IHJhdy5hdXRvQ2xlYXJOb3Rlc1xuICAgICAgICA6IERFRkFVTFRfU0VUVElOR1MuYXV0b0NsZWFyTm90ZXMsXG4gICAgaGlnaGxpZ2h0U2FtZURpZ2l0czpcbiAgICAgIHR5cGVvZiByYXcuaGlnaGxpZ2h0U2FtZURpZ2l0cyA9PT0gJ2Jvb2xlYW4nXG4gICAgICAgID8gcmF3LmhpZ2hsaWdodFNhbWVEaWdpdHNcbiAgICAgICAgOiBERUZBVUxUX1NFVFRJTkdTLmhpZ2hsaWdodFNhbWVEaWdpdHMsXG4gIH07XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBzYXZlU2V0dGluZ3Moc2V0dGluZ3M6IEdhbWVTZXR0aW5ncyk6IFByb21pc2U8dm9pZD4ge1xuICB3cml0ZUNhY2hlZExhbmd1YWdlKHNldHRpbmdzLmxhbmd1YWdlKTtcbiAgYXdhaXQgc2F2ZVN0YXRlKEtFWV9TRVRUSU5HUywgc2V0dGluZ3MpO1xufVxuXG5jb25zdCBMT0NBTF9OSUNLTkFNRV9LRVkgPSAnc3Vkb2t1X25pY2tuYW1lX3YxJztcbmNvbnN0IExPQ0FMX0RFVklDRV9ERUZBVUxUX05BTUVfS0VZID0gJ3N1ZG9rdV9kZXZpY2VfZGVmYXVsdF9uYW1lX3YxJztcbmNvbnN0IExPQ0FMX1BMQVlFUl9JRF9LRVkgPSAnc3Vkb2t1X3BsYXllcl9pZF92MSc7XG5jb25zdCBMRUdBQ1lfREVGQVVMVF9OQU1FID0gJ1BMQVlFUiAxJztcbmNvbnN0IERFRkFVTFRfTkFNRV9BTFBIQUJFVCA9ICcyMzQ1Njc4OUFCQ0RFRkdISktMTU5QUVJTVFVWV1hZWic7XG5cbmxldCBtZW1vcnlEZXZpY2VEZWZhdWx0TmFtZTogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG5sZXQgbWVtb3J5UGxheWVySWQ6IHN0cmluZyB8IG51bGwgPSBudWxsO1xuXG5mdW5jdGlvbiBnZW5lcmF0ZVBsYXllcklkKCk6IHN0cmluZyB7XG4gIGlmICh0eXBlb2YgY3J5cHRvICE9PSAndW5kZWZpbmVkJyAmJiB0eXBlb2YgY3J5cHRvLnJhbmRvbVVVSUQgPT09ICdmdW5jdGlvbicpIHtcbiAgICByZXR1cm4gY3J5cHRvLnJhbmRvbVVVSUQoKTtcbiAgfVxuICBjb25zdCBieXRlcyA9IG5ldyBVaW50OEFycmF5KDE2KTtcbiAgaWYgKHR5cGVvZiBjcnlwdG8gIT09ICd1bmRlZmluZWQnICYmIHR5cGVvZiBjcnlwdG8uZ2V0UmFuZG9tVmFsdWVzID09PSAnZnVuY3Rpb24nKSB7XG4gICAgY3J5cHRvLmdldFJhbmRvbVZhbHVlcyhieXRlcyk7XG4gIH0gZWxzZSB7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBieXRlcy5sZW5ndGg7IGkrKykge1xuICAgICAgYnl0ZXNbaV0gPSBNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiAyNTYpO1xuICAgIH1cbiAgfVxuICBieXRlc1s2XSA9IChieXRlc1s2XSAmIDB4MGYpIHwgMHg0MDtcbiAgYnl0ZXNbOF0gPSAoYnl0ZXNbOF0gJiAweDNmKSB8IDB4ODA7XG4gIGNvbnN0IGhleCA9IEFycmF5LmZyb20oYnl0ZXMsIChiKSA9PiBiLnRvU3RyaW5nKDE2KS5wYWRTdGFydCgyLCAnMCcpKS5qb2luKCcnKTtcbiAgcmV0dXJuIGAke2hleC5zbGljZSgwLCA4KX0tJHtoZXguc2xpY2UoOCwgMTIpfS0ke2hleC5zbGljZSgxMiwgMTYpfS0ke2hleC5zbGljZSgxNiwgMjApfS0ke2hleC5zbGljZSgyMCl9YDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldE9yQ3JlYXRlUGxheWVySWQoKTogc3RyaW5nIHtcbiAgaWYgKG1lbW9yeVBsYXllcklkKSB7XG4gICAgcmV0dXJuIG1lbW9yeVBsYXllcklkO1xuICB9XG4gIHRyeSB7XG4gICAgY29uc3Qgc3RvcmVkID0gd2luZG93LmxvY2FsU3RvcmFnZS5nZXRJdGVtKExPQ0FMX1BMQVlFUl9JRF9LRVkpO1xuICAgIGlmICh0eXBlb2Ygc3RvcmVkID09PSAnc3RyaW5nJyAmJiBzdG9yZWQudHJpbSgpLmxlbmd0aCA+PSA4KSB7XG4gICAgICBtZW1vcnlQbGF5ZXJJZCA9IHN0b3JlZC50cmltKCk7XG4gICAgICByZXR1cm4gbWVtb3J5UGxheWVySWQ7XG4gICAgfVxuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgc3RvcmFnZSBhY2Nlc3MgZXJyb3JzIGluIHJlc3RyaWN0ZWQgaWZyYW1lc1xuICB9XG4gIGNvbnN0IGdlbmVyYXRlZCA9IGdlbmVyYXRlUGxheWVySWQoKTtcbiAgbWVtb3J5UGxheWVySWQgPSBnZW5lcmF0ZWQ7XG4gIHRyeSB7XG4gICAgd2luZG93LmxvY2FsU3RvcmFnZS5zZXRJdGVtKExPQ0FMX1BMQVlFUl9JRF9LRVksIGdlbmVyYXRlZCk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBzdG9yYWdlIGFjY2VzcyBlcnJvcnNcbiAgfVxuICByZXR1cm4gZ2VuZXJhdGVkO1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZVVuaXF1ZURlZmF1bHROaWNrbmFtZSgpOiBzdHJpbmcge1xuICBjb25zdCBieXRlcyA9IG5ldyBVaW50OEFycmF5KDQpO1xuICBpZiAodHlwZW9mIGNyeXB0byAhPT0gJ3VuZGVmaW5lZCcgJiYgdHlwZW9mIGNyeXB0by5nZXRSYW5kb21WYWx1ZXMgPT09ICdmdW5jdGlvbicpIHtcbiAgICBjcnlwdG8uZ2V0UmFuZG9tVmFsdWVzKGJ5dGVzKTtcbiAgfSBlbHNlIHtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGJ5dGVzLmxlbmd0aDsgaSsrKSB7XG4gICAgICBieXRlc1tpXSA9IE1hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIDI1Nik7XG4gICAgfVxuICB9XG4gIGxldCBzdWZmaXggPSAnJztcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBieXRlcy5sZW5ndGg7IGkrKykge1xuICAgIHN1ZmZpeCArPSBERUZBVUxUX05BTUVfQUxQSEFCRVRbYnl0ZXNbaV0gJSBERUZBVUxUX05BTUVfQUxQSEFCRVQubGVuZ3RoXTtcbiAgfVxuICByZXR1cm4gYFBsYXllci0ke3N1ZmZpeH1gO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2V0T3JDcmVhdGVEZWZhdWx0Tmlja25hbWUoKTogc3RyaW5nIHtcbiAgaWYgKG1lbW9yeURldmljZURlZmF1bHROYW1lKSB7XG4gICAgcmV0dXJuIG1lbW9yeURldmljZURlZmF1bHROYW1lO1xuICB9XG4gIHRyeSB7XG4gICAgY29uc3Qgc3RvcmVkID0gd2luZG93LmxvY2FsU3RvcmFnZS5nZXRJdGVtKExPQ0FMX0RFVklDRV9ERUZBVUxUX05BTUVfS0VZKTtcbiAgICBpZiAodHlwZW9mIHN0b3JlZCA9PT0gJ3N0cmluZycgJiYgc3RvcmVkLnRyaW0oKSkge1xuICAgICAgY29uc3QgY2xlYW4gPSBzdG9yZWQucmVwbGFjZSgvW15cXHB7TH1cXHB7Tn0gXy1dL2d1LCAnJykudHJpbSgpLnNsaWNlKDAsIDE2KTtcbiAgICAgIGlmIChjbGVhbiAmJiBjbGVhbi50b1VwcGVyQ2FzZSgpICE9PSBMRUdBQ1lfREVGQVVMVF9OQU1FKSB7XG4gICAgICAgIG1lbW9yeURldmljZURlZmF1bHROYW1lID0gY2xlYW47XG4gICAgICAgIHJldHVybiBjbGVhbjtcbiAgICAgIH1cbiAgICB9XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBzdG9yYWdlIGFjY2VzcyBlcnJvcnMgaW4gcmVzdHJpY3RlZCBpZnJhbWVzXG4gIH1cbiAgY29uc3QgZ2VuZXJhdGVkID0gZ2VuZXJhdGVVbmlxdWVEZWZhdWx0Tmlja25hbWUoKTtcbiAgbWVtb3J5RGV2aWNlRGVmYXVsdE5hbWUgPSBnZW5lcmF0ZWQ7XG4gIHRyeSB7XG4gICAgd2luZG93LmxvY2FsU3RvcmFnZS5zZXRJdGVtKExPQ0FMX0RFVklDRV9ERUZBVUxUX05BTUVfS0VZLCBnZW5lcmF0ZWQpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgc3RvcmFnZSBhY2Nlc3MgZXJyb3JzXG4gIH1cbiAgcmV0dXJuIGdlbmVyYXRlZDtcbn1cblxuZnVuY3Rpb24gaXNMZWdhY3lEZWZhdWx0TmFtZShuYW1lOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgcmV0dXJuIG5hbWUudHJpbSgpLnRvVXBwZXJDYXNlKCkgPT09IExFR0FDWV9ERUZBVUxUX05BTUU7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkQ2FjaGVkTmlja25hbWUoKTogc3RyaW5nIHtcbiAgdHJ5IHtcbiAgICBjb25zdCB2YWwgPSB3aW5kb3cubG9jYWxTdG9yYWdlLmdldEl0ZW0oTE9DQUxfTklDS05BTUVfS0VZKTtcbiAgICBpZiAodHlwZW9mIHZhbCA9PT0gJ3N0cmluZycgJiYgdmFsLnRyaW0oKSAmJiAhaXNMZWdhY3lEZWZhdWx0TmFtZSh2YWwpKSB7XG4gICAgICByZXR1cm4gc2FuaXRpemVOaWNrbmFtZSh2YWwpO1xuICAgIH1cbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIHN0b3JhZ2UgYWNjZXNzIGVycm9ycyBpbiByZXN0cmljdGVkIGlmcmFtZXNcbiAgfVxuICBjb25zdCBkZWYgPSBnZXRPckNyZWF0ZURlZmF1bHROaWNrbmFtZSgpO1xuICB3cml0ZUNhY2hlZE5pY2tuYW1lKGRlZik7XG4gIHJldHVybiBkZWY7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiB3cml0ZUNhY2hlZE5pY2tuYW1lKG5hbWU6IHN0cmluZyk6IHZvaWQge1xuICB0cnkge1xuICAgIHdpbmRvdy5sb2NhbFN0b3JhZ2Uuc2V0SXRlbShMT0NBTF9OSUNLTkFNRV9LRVksIHNhbml0aXplTmlja25hbWUobmFtZSkpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgc3RvcmFnZSBhY2Nlc3MgZXJyb3JzXG4gIH1cbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWROaWNrbmFtZSgpOiBQcm9taXNlPHN0cmluZz4ge1xuICBjb25zdCBjYWNoZWQgPSByZWFkQ2FjaGVkTmlja25hbWUoKTtcbiAgY29uc3QgcmF3ID0gYXdhaXQgbG9hZFN0YXRlPHN0cmluZyB8IG51bGw+KEtFWV9OSUNLTkFNRSwgbnVsbCk7XG4gIGlmICh0eXBlb2YgcmF3ID09PSAnc3RyaW5nJyAmJiByYXcudHJpbSgpICYmICFpc0xlZ2FjeURlZmF1bHROYW1lKHJhdykpIHtcbiAgICBjb25zdCBjbGVhbiA9IHNhbml0aXplTmlja25hbWUocmF3KTtcbiAgICB3cml0ZUNhY2hlZE5pY2tuYW1lKGNsZWFuKTtcbiAgICByZXR1cm4gY2xlYW47XG4gIH1cbiAgYXdhaXQgc2F2ZVN0YXRlKEtFWV9OSUNLTkFNRSwgY2FjaGVkKTtcbiAgcmV0dXJuIGNhY2hlZDtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNhdmVOaWNrbmFtZShuYW1lOiBzdHJpbmcpOiBQcm9taXNlPHN0cmluZz4ge1xuICBjb25zdCBjbGVhbiA9IHNhbml0aXplTmlja25hbWUobmFtZSk7XG4gIHdyaXRlQ2FjaGVkTmlja25hbWUoY2xlYW4pO1xuICBhd2FpdCBzYXZlU3RhdGUoS0VZX05JQ0tOQU1FLCBjbGVhbik7XG4gIHJldHVybiBjbGVhbjtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHNhbml0aXplTmlja25hbWUocmF3OiBzdHJpbmcpOiBzdHJpbmcge1xuICBjb25zdCBjbGVhbmVkID0gcmF3XG4gICAgLnJlcGxhY2UoL1teXFxwe0x9XFxwe059IF8tXS9ndSwgJycpXG4gICAgLnRyaW0oKVxuICAgIC5zbGljZSgwLCAxNik7XG4gIHJldHVybiBjbGVhbmVkIHx8IGdldE9yQ3JlYXRlRGVmYXVsdE5pY2tuYW1lKCk7XG59XG5cbmZ1bmN0aW9uIG1ha2VMZWFkZXJib2FyZFZhcmlhbnRLZXkoXG4gIGVudHJ5OiBQaWNrPExlYWRlcmJvYXJkRW50cnksICduaWNrbmFtZScgfCAndmFyaWFudCc+XG4pOiBzdHJpbmcge1xuICByZXR1cm4gYCR7ZW50cnkubmlja25hbWUudHJpbSgpLnRvTG93ZXJDYXNlKCl9fCR7ZW50cnkudmFyaWFudH1gO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbWVyZ2VMZWFkZXJib2FyZEJ5VmFyaWFudChcbiAgZW50cmllczogTGVhZGVyYm9hcmRFbnRyeVtdXG4pOiBMZWFkZXJib2FyZEVudHJ5W10ge1xuICBjb25zdCBieUtleSA9IG5ldyBNYXA8c3RyaW5nLCBMZWFkZXJib2FyZEVudHJ5PigpO1xuICBmb3IgKGNvbnN0IGVudHJ5IG9mIGVudHJpZXMpIHtcbiAgICBjb25zdCBrZXkgPSBtYWtlTGVhZGVyYm9hcmRWYXJpYW50S2V5KGVudHJ5KTtcbiAgICBjb25zdCBwcmV2ID0gYnlLZXkuZ2V0KGtleSk7XG4gICAgY29uc3QgZW50cnlHYW1lcyA9XG4gICAgICB0eXBlb2YgZW50cnkuZ2FtZXNQbGF5ZWQgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZShlbnRyeS5nYW1lc1BsYXllZCkgJiYgZW50cnkuZ2FtZXNQbGF5ZWQgPiAwXG4gICAgICAgID8gTWF0aC5mbG9vcihlbnRyeS5nYW1lc1BsYXllZClcbiAgICAgICAgOiAxO1xuICAgIGlmICghcHJldikge1xuICAgICAgYnlLZXkuc2V0KGtleSwge1xuICAgICAgICAuLi5lbnRyeSxcbiAgICAgICAgZ2FtZXNQbGF5ZWQ6IGVudHJ5R2FtZXMsXG4gICAgICB9KTtcbiAgICB9IGVsc2Uge1xuICAgICAgY29uc3QgcHJldkdhbWVzID0gcHJldi5nYW1lc1BsYXllZCA/PyAxO1xuICAgICAgY29uc3QgbmV3ZXIgPSBlbnRyeS5jcmVhdGVkQXQgPj0gcHJldi5jcmVhdGVkQXQgPyBlbnRyeSA6IHByZXY7XG4gICAgICBieUtleS5zZXQoa2V5LCB7XG4gICAgICAgIC4uLm5ld2VyLFxuICAgICAgICBzY29yZTogcHJldi5zY29yZSArIGVudHJ5LnNjb3JlLFxuICAgICAgICB0aW1lU2Vjb25kczogcHJldi50aW1lU2Vjb25kcyArIGVudHJ5LnRpbWVTZWNvbmRzLFxuICAgICAgICBtaXN0YWtlczogcHJldi5taXN0YWtlcyArIGVudHJ5Lm1pc3Rha2VzLFxuICAgICAgICBnYW1lc1BsYXllZDogcHJldkdhbWVzICsgZW50cnlHYW1lcyxcbiAgICAgICAgaXNTZWVkOiBCb29sZWFuKHByZXYuaXNTZWVkICYmIGVudHJ5LmlzU2VlZCksXG4gICAgICB9KTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIEFycmF5LmZyb20oYnlLZXkudmFsdWVzKCkpLnNvcnQoXG4gICAgKGEsIGIpID0+IGIuc2NvcmUgLSBhLnNjb3JlIHx8IGEudGltZVNlY29uZHMgLSBiLnRpbWVTZWNvbmRzIHx8IGIuY3JlYXRlZEF0IC0gYS5jcmVhdGVkQXRcbiAgKTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWRMZWFkZXJib2FyZCgpOiBQcm9taXNlPExlYWRlcmJvYXJkRW50cnlbXT4ge1xuICBjb25zdCByYXcgPSBhd2FpdCBsb2FkU3RhdGU8TGVhZGVyYm9hcmRFbnRyeVtdIHwgbnVsbD4oS0VZX0xFQURFUkJPQVJELCBudWxsKTtcbiAgaWYgKCFBcnJheS5pc0FycmF5KHJhdykgfHwgcmF3Lmxlbmd0aCA9PT0gMCkge1xuICAgIHJldHVybiBbXTtcbiAgfVxuICBsZXQgcmVtb3ZlZFNlZWQgPSBmYWxzZTtcbiAgY29uc3QgdmFsaWQgPSByYXcuZmlsdGVyKChlKSA9PiB7XG4gICAgaWYgKGlzU2VlZGVkRW50cnkoZSkpIHtcbiAgICAgIHJlbW92ZWRTZWVkID0gdHJ1ZTtcbiAgICAgIHJldHVybiBmYWxzZTtcbiAgICB9XG4gICAgcmV0dXJuIChcbiAgICAgIHR5cGVvZiBlLm5pY2tuYW1lID09PSAnc3RyaW5nJyAmJlxuICAgICAgTnVtYmVyLmlzRmluaXRlKGUuc2NvcmUpICYmXG4gICAgICBOdW1iZXIuaXNGaW5pdGUoZS50aW1lU2Vjb25kcylcbiAgICApO1xuICB9KTtcbiAgY29uc3QgY2xlYW5lZCA9IG1lcmdlTGVhZGVyYm9hcmRCeVZhcmlhbnQodmFsaWQpLnNsaWNlKDAsIDEyMCk7XG4gIGlmIChyZW1vdmVkU2VlZCkge1xuICAgIGF3YWl0IHNhdmVTdGF0ZShLRVlfTEVBREVSQk9BUkQsIGNsZWFuZWQpO1xuICAgIGNvbnN0IHRvcFNjb3JlID0gY2xlYW5lZC5yZWR1Y2UoKG0sIGUpID0+IE1hdGgubWF4KG0sIGUuc2NvcmUpLCAwKTtcbiAgICBhd2FpdCBzYXZlU3RhdGUoS0VZX0JFU1RfU0NPUkUsIHRvcFNjb3JlKTtcbiAgfVxuICByZXR1cm4gY2xlYW5lZDtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBBZGRMZWFkZXJib2FyZFJlc3VsdCB7XG4gIGVudHJpZXM6IExlYWRlcmJvYXJkRW50cnlbXTtcbiAgdG90YWxWYXJpYW50U2NvcmU6IG51bWJlcjtcbiAgZ2FtZXNQbGF5ZWQ6IG51bWJlcjtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGFkZExlYWRlcmJvYXJkRW50cnkoXG4gIGVudHJ5OiBPbWl0PExlYWRlcmJvYXJkRW50cnksICdpZCcgfCAnY3JlYXRlZEF0Jz5cbik6IFByb21pc2U8QWRkTGVhZGVyYm9hcmRSZXN1bHQ+IHtcbiAgY29uc3QgbGlzdCA9IGF3YWl0IGxvYWRMZWFkZXJib2FyZCgpO1xuICBjb25zdCBjbGVhbk5hbWUgPSBzYW5pdGl6ZU5pY2tuYW1lKGVudHJ5Lm5pY2tuYW1lKTtcbiAgY29uc3QgZnVsbEVudHJ5OiBMZWFkZXJib2FyZEVudHJ5ID0ge1xuICAgIC4uLmVudHJ5LFxuICAgIG5pY2tuYW1lOiBjbGVhbk5hbWUsXG4gICAgZ2FtZXNQbGF5ZWQ6IDEsXG4gICAgaWQ6IGBydW4tJHtEYXRlLm5vdygpfS0ke01hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIDEwMDAwKX1gLFxuICAgIGNyZWF0ZWRBdDogRGF0ZS5ub3coKSxcbiAgICBpc1NlZWQ6IGZhbHNlLFxuICB9O1xuXG4gIGNvbnN0IGtleSA9IG1ha2VMZWFkZXJib2FyZFZhcmlhbnRLZXkoZnVsbEVudHJ5KTtcbiAgY29uc3QgZXhpc3RpbmdJZHggPSBsaXN0LmZpbmRJbmRleCgoZSkgPT4gbWFrZUxlYWRlcmJvYXJkVmFyaWFudEtleShlKSA9PT0ga2V5KTtcbiAgbGV0IHRvdGFsVmFyaWFudFNjb3JlID0gZnVsbEVudHJ5LnNjb3JlO1xuICBsZXQgZ2FtZXNQbGF5ZWQgPSAxO1xuXG4gIGlmIChleGlzdGluZ0lkeCA+PSAwKSB7XG4gICAgY29uc3QgZXhpc3RpbmcgPSBsaXN0W2V4aXN0aW5nSWR4XTtcbiAgICB0b3RhbFZhcmlhbnRTY29yZSA9IGV4aXN0aW5nLnNjb3JlICsgZnVsbEVudHJ5LnNjb3JlO1xuICAgIGdhbWVzUGxheWVkID0gKGV4aXN0aW5nLmdhbWVzUGxheWVkID8/IDEpICsgMTtcbiAgICBsaXN0W2V4aXN0aW5nSWR4XSA9IHtcbiAgICAgIC4uLmV4aXN0aW5nLFxuICAgICAgbmlja25hbWU6IGNsZWFuTmFtZSxcbiAgICAgIHNpemU6IGZ1bGxFbnRyeS5zaXplLFxuICAgICAgZGlmZmljdWx0eTogZnVsbEVudHJ5LmRpZmZpY3VsdHksXG4gICAgICBzY29yZTogdG90YWxWYXJpYW50U2NvcmUsXG4gICAgICB0aW1lU2Vjb25kczogZXhpc3RpbmcudGltZVNlY29uZHMgKyBmdWxsRW50cnkudGltZVNlY29uZHMsXG4gICAgICBtaXN0YWtlczogZXhpc3RpbmcubWlzdGFrZXMgKyBmdWxsRW50cnkubWlzdGFrZXMsXG4gICAgICBnYW1lc1BsYXllZCxcbiAgICAgIGNyZWF0ZWRBdDogZnVsbEVudHJ5LmNyZWF0ZWRBdCxcbiAgICAgIGlzU2VlZDogZmFsc2UsXG4gICAgfTtcbiAgfSBlbHNlIHtcbiAgICBsaXN0LnB1c2goZnVsbEVudHJ5KTtcbiAgfVxuXG4gIGNvbnN0IHRyaW1tZWQgPSBtZXJnZUxlYWRlcmJvYXJkQnlWYXJpYW50KGxpc3QpLnNsaWNlKDAsIDEyMCk7XG4gIGF3YWl0IHNhdmVTdGF0ZShLRVlfTEVBREVSQk9BUkQsIHRyaW1tZWQpO1xuICBjb25zdCB0b3BTY29yZSA9IHRyaW1tZWQucmVkdWNlKChtLCBlKSA9PiBNYXRoLm1heChtLCBlLnNjb3JlKSwgMCk7XG4gIGF3YWl0IHNhdmVTdGF0ZShLRVlfQkVTVF9TQ09SRSwgdG9wU2NvcmUpO1xuICByZXR1cm4geyBlbnRyaWVzOiB0cmltbWVkLCB0b3RhbFZhcmlhbnRTY29yZSwgZ2FtZXNQbGF5ZWQgfTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWRCZXN0U2NvcmUoKTogUHJvbWlzZTxudW1iZXI+IHtcbiAgY29uc3QgbGlzdCA9IGF3YWl0IGxvYWRMZWFkZXJib2FyZCgpO1xuICByZXR1cm4gbGlzdC5yZWR1Y2UoKG0sIGUpID0+IE1hdGgubWF4KG0sIGUuc2NvcmUpLCAwKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbXB1dGVCYXNlUG9pbnRzKHZhcmlhbnQ6IFZhcmlhbnRJZCwgc2l6ZTogR3JpZFNpemUpOiBudW1iZXIge1xuICBjb25zdCB2YXJpYW50Q2ZnID0gZ2V0VmFyaWFudENvbmZpZyh2YXJpYW50KTtcbiAgY29uc3Qgc2l6ZUNmZyA9IGdldEdyaWRTaXplQ29uZmlnKHNpemUpO1xuICByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5yb3VuZCgxNCAqIHZhcmlhbnRDZmcuc2NvcmVNdWx0aXBsaWVyICogc2l6ZUNmZy5zY29yZU11bHRpcGxpZXIpKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbXB1dGVMaXZlU2NvcmUocGFyYW1zOiB7XG4gIHZhcmlhbnQ6IFZhcmlhbnRJZDtcbiAgc2l6ZTogR3JpZFNpemU7XG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZDtcbiAgZmlsbGVkQ291bnQ6IG51bWJlcjtcbiAgdG90YWxCbGFua3M6IG51bWJlcjtcbn0pOiBudW1iZXIge1xuICBpZiAocGFyYW1zLnRvdGFsQmxhbmtzIDw9IDAgfHwgcGFyYW1zLmZpbGxlZENvdW50IDw9IDApIHJldHVybiAwO1xuICBjb25zdCBiYXNlUG9pbnRzID0gY29tcHV0ZUJhc2VQb2ludHMocGFyYW1zLnZhcmlhbnQsIHBhcmFtcy5zaXplKTtcbiAgY29uc3QgZGlmZkNmZyA9IGdldERpZmZpY3VsdHlDb25maWcocGFyYW1zLmRpZmZpY3VsdHkpO1xuICBjb25zdCBwcm9ncmVzcyA9IE1hdGgubWluKDEsIE1hdGgubWF4KDAsIHBhcmFtcy5maWxsZWRDb3VudCAvIHBhcmFtcy50b3RhbEJsYW5rcykpO1xuICByZXR1cm4gTWF0aC5yb3VuZChiYXNlUG9pbnRzICogZGlmZkNmZy5tdWx0aXBsaWVyICogcHJvZ3Jlc3MpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gY29tcHV0ZUNvbXBsZXRpb25TY29yZShwYXJhbXM6IHtcbiAgdmFyaWFudDogVmFyaWFudElkO1xuICBzaXplOiBHcmlkU2l6ZTtcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkO1xuICBlbGFwc2VkU2Vjb25kczogbnVtYmVyO1xuICBtaXN0YWtlczogbnVtYmVyO1xuICBoaW50c1VzZWQ6IG51bWJlcjtcbiAgbGl2ZVNjb3JlPzogbnVtYmVyO1xufSk6IFNjb3JlQnJlYWtkb3duIHtcbiAgY29uc3QgdmFyaWFudENmZyA9IGdldFZhcmlhbnRDb25maWcocGFyYW1zLnZhcmlhbnQpO1xuICBjb25zdCBzaXplQ2ZnID0gZ2V0R3JpZFNpemVDb25maWcocGFyYW1zLnNpemUpO1xuICBjb25zdCBkaWZmQ2ZnID0gZ2V0RGlmZmljdWx0eUNvbmZpZyhwYXJhbXMuZGlmZmljdWx0eSk7XG5cbiAgY29uc3QgYmFzZVBvaW50cyA9IGNvbXB1dGVCYXNlUG9pbnRzKHBhcmFtcy52YXJpYW50LCBwYXJhbXMuc2l6ZSk7XG5cbiAgY29uc3QgcGFyID1cbiAgICBwYXJhbXMudmFyaWFudCA9PT0gJ3NhbXVyYWknXG4gICAgICA/IHNpemVDZmcucGFyU2Vjb25kc1twYXJhbXMuZGlmZmljdWx0eV0gKiAzLjJcbiAgICAgIDogc2l6ZUNmZy5wYXJTZWNvbmRzW3BhcmFtcy5kaWZmaWN1bHR5XTtcbiAgY29uc3Qgc3BlZWRSYXRpbyA9IE1hdGgubWF4KDAsIE1hdGgubWluKDEsIChwYXIgLSBwYXJhbXMuZWxhcHNlZFNlY29uZHMpIC8gcGFyKSk7XG4gIGNvbnN0IHRpbWVCb251cyA9IE1hdGgucm91bmQoNCAqIHNwZWVkUmF0aW8gKiBzaXplQ2ZnLnNjb3JlTXVsdGlwbGllciAqIHZhcmlhbnRDZmcuc2NvcmVNdWx0aXBsaWVyKTtcblxuICBjb25zdCBtaXN0YWtlUGVuYWx0eSA9IHBhcmFtcy5taXN0YWtlcyAqIDE7XG4gIGNvbnN0IGhpbnRQZW5hbHR5ID0gcGFyYW1zLmhpbnRzVXNlZCAqIDE7XG4gIGNvbnN0IGFjY3VyYWN5Qm9udXMgPSBNYXRoLm1heCgwLCAyIC0gbWlzdGFrZVBlbmFsdHkgLSBoaW50UGVuYWx0eSk7XG5cbiAgY29uc3QgdG90YWxTY29yZSA9IE1hdGgubWF4KFxuICAgIDEsXG4gICAgTWF0aC5yb3VuZCgoYmFzZVBvaW50cyArIHRpbWVCb251cyArIGFjY3VyYWN5Qm9udXMpICogZGlmZkNmZy5tdWx0aXBsaWVyKVxuICApO1xuXG4gIHJldHVybiB7XG4gICAgYmFzZVBvaW50cyxcbiAgICB0aW1lQm9udXMsXG4gICAgYWNjdXJhY3lCb251cyxcbiAgICBkaWZmaWN1bHR5TXVsdGlwbGllcjogZGlmZkNmZy5tdWx0aXBsaWVyLFxuICAgIHRvdGFsU2NvcmUsXG4gIH07XG59XG4iLCAiaW1wb3J0IHtcbiAgQXJyb3dDbHVlLFxuICBEaWZmaWN1bHR5SWQsXG4gIEdyaWRTaXplLFxuICBLaWxsZXJDYWdlLFxuICBQdXp6bGVEYXRhLFxuICBTa3lzY3JhcGVyQ2x1ZXMsXG4gIFZhcmlhbnRJZCxcbiAgZ2V0R3JpZFNpemVDb25maWcsXG59IGZyb20gJy4uL3R5cGVzJztcbmltcG9ydCB7XG4gIENVQkVfRkFDRVMsXG4gIEpJR1NBV19URU1QTEFURVMsXG4gIFNBTVVSQUlfU1VCR1JJRFMsXG4gIGJ1aWxkQ3ViZU5ldEFjdGl2ZU1hc2ssXG4gIGJ1aWxkU2FtdXJhaUFjdGl2ZU1hc2ssXG4gIGdldEN1YmVOZXRQZWVycyxcbiAgZ2V0V2luZG93SW5kZXgsXG59IGZyb20gJy4vcnVsZXMnO1xuXG5mdW5jdGlvbiBzaHVmZmxlPFQ+KGFycjogVFtdKTogVFtdIHtcbiAgZm9yIChsZXQgaSA9IGFyci5sZW5ndGggLSAxOyBpID4gMDsgaS0tKSB7XG4gICAgY29uc3QgaiA9IE1hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIChpICsgMSkpO1xuICAgIGNvbnN0IHRtcCA9IGFycltpXTtcbiAgICBhcnJbaV0gPSBhcnJbal07XG4gICAgYXJyW2pdID0gdG1wO1xuICB9XG4gIHJldHVybiBhcnI7XG59XG5cbmZ1bmN0aW9uIG1ha2VFbXB0eUdyaWQocm93czogbnVtYmVyLCBjb2xzID0gcm93cyk6IG51bWJlcltdW10ge1xuICByZXR1cm4gQXJyYXkuZnJvbSh7IGxlbmd0aDogcm93cyB9LCAoKSA9PiBuZXcgQXJyYXk8bnVtYmVyPihjb2xzKS5maWxsKDApKTtcbn1cblxuZnVuY3Rpb24gY2xvbmVHcmlkKGdyaWQ6IG51bWJlcltdW10pOiBudW1iZXJbXVtdIHtcbiAgcmV0dXJuIGdyaWQubWFwKChyb3cpID0+IHJvdy5zbGljZSgpKTtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZXMgYSBtYXRoZW1hdGljYWxseSB2YWxpZCwgdGhvcm91Z2hseSByYW5kb21pemVkIHNvbHZlZCBib2FyZFxuICogZm9yIGFueSAoc2l6ZSwgYm94Um93cywgYm94Q29scykgaW4gPCAxbXMuXG4gKi9cbmZ1bmN0aW9uIGdlbmVyYXRlQmFzZUxhdGluQm94U29sdXRpb24oXG4gIHNpemU6IG51bWJlcixcbiAgYm94Um93czogbnVtYmVyLFxuICBib3hDb2xzOiBudW1iZXJcbik6IG51bWJlcltdW10ge1xuICBjb25zdCBncmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgZ3JpZFtyXVtjXSA9ICgociAlIGJveFJvd3MpICogYm94Q29scyArIE1hdGguZmxvb3IociAvIGJveFJvd3MpICsgYykgJSBzaXplICsgMTtcbiAgICB9XG4gIH1cblxuICBjb25zdCBkaWdpdHMgPSBzaHVmZmxlKEFycmF5LmZyb20oeyBsZW5ndGg6IHNpemUgfSwgKF8sIGkpID0+IGkgKyAxKSk7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgIGdyaWRbcl1bY10gPSBkaWdpdHNbZ3JpZFtyXVtjXSAtIDFdO1xuICAgIH1cbiAgfVxuXG4gIGNvbnN0IG51bUJhbmRzID0gc2l6ZSAvIGJveFJvd3M7XG4gIGNvbnN0IGJhbmRPcmRlciA9IHNodWZmbGUoQXJyYXkuZnJvbSh7IGxlbmd0aDogbnVtQmFuZHMgfSwgKF8sIGkpID0+IGkpKTtcbiAgY29uc3Qgcm93T3JkZXI6IG51bWJlcltdID0gW107XG4gIGZvciAoY29uc3QgYiBvZiBiYW5kT3JkZXIpIHtcbiAgICBjb25zdCByb3dzSW5CYW5kID0gc2h1ZmZsZShcbiAgICAgIEFycmF5LmZyb20oeyBsZW5ndGg6IGJveFJvd3MgfSwgKF8sIGkpID0+IGIgKiBib3hSb3dzICsgaSlcbiAgICApO1xuICAgIHJvd09yZGVyLnB1c2goLi4ucm93c0luQmFuZCk7XG4gIH1cbiAgY29uc3Qgcm93UGVybXV0ZWQgPSByb3dPcmRlci5tYXAoKHIpID0+IGdyaWRbcl0uc2xpY2UoKSk7XG5cbiAgY29uc3QgbnVtU3RhY2tzID0gc2l6ZSAvIGJveENvbHM7XG4gIGNvbnN0IHN0YWNrT3JkZXIgPSBzaHVmZmxlKEFycmF5LmZyb20oeyBsZW5ndGg6IG51bVN0YWNrcyB9LCAoXywgaSkgPT4gaSkpO1xuICBjb25zdCBjb2xPcmRlcjogbnVtYmVyW10gPSBbXTtcbiAgZm9yIChjb25zdCBzIG9mIHN0YWNrT3JkZXIpIHtcbiAgICBjb25zdCBjb2xzSW5TdGFjayA9IHNodWZmbGUoXG4gICAgICBBcnJheS5mcm9tKHsgbGVuZ3RoOiBib3hDb2xzIH0sIChfLCBpKSA9PiBzICogYm94Q29scyArIGkpXG4gICAgKTtcbiAgICBjb2xPcmRlci5wdXNoKC4uLmNvbHNJblN0YWNrKTtcbiAgfVxuICBjb25zdCBmaW5hbEdyaWQgPSBtYWtlRW1wdHlHcmlkKHNpemUpO1xuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICBmaW5hbEdyaWRbcl1bY10gPSByb3dQZXJtdXRlZFtyXVtjb2xPcmRlcltjXV07XG4gICAgfVxuICB9XG5cbiAgaWYgKGJveFJvd3MgPT09IGJveENvbHMgJiYgTWF0aC5yYW5kb20oKSA8IDAuNSkge1xuICAgIGNvbnN0IHRyYW5zcG9zZWQgPSBtYWtlRW1wdHlHcmlkKHNpemUpO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICB0cmFuc3Bvc2VkW3JdW2NdID0gZmluYWxHcmlkW2NdW3JdO1xuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gdHJhbnNwb3NlZDtcbiAgfVxuXG4gIHJldHVybiBmaW5hbEdyaWQ7XG59XG5cbmNvbnN0IERJQUdPTkFMX0ZBTExCQUNLXzlYOTogbnVtYmVyW11bXSA9IFtcbiAgWzEsIDIsIDMsIDQsIDUsIDYsIDcsIDgsIDldLFxuICBbNCwgNSwgNiwgNywgOCwgOSwgMSwgMiwgM10sXG4gIFs3LCA4LCA5LCAxLCAyLCAzLCA0LCA1LCA2XSxcbiAgWzIsIDMsIDEsIDUsIDYsIDQsIDgsIDksIDddLFxuICBbNSwgNiwgNCwgOCwgOSwgNywgMiwgMywgMV0sXG4gIFs4LCA5LCA3LCAyLCAzLCAxLCA1LCA2LCA0XSxcbiAgWzMsIDEsIDIsIDYsIDQsIDUsIDksIDcsIDhdLFxuICBbNiwgNCwgNSwgOSwgNywgOCwgMywgMSwgMl0sXG4gIFs5LCA3LCA4LCAzLCAxLCAyLCA2LCA0LCA1XSxcbl07XG5cbmNvbnN0IE5PTkNPTlNFQ19GQUxMQkFDS185WDk6IG51bWJlcltdW10gPSBbXG4gIFsxLCAzLCA1LCAyLCA3LCA5LCA0LCA2LCA4XSxcbiAgWzQsIDYsIDgsIDUsIDEsIDMsIDcsIDksIDJdLFxuICBbNywgOSwgMiwgOCwgNCwgNiwgMSwgMywgNV0sXG4gIFsyLCA0LCA2LCAzLCA4LCAxLCA1LCA3LCA5XSxcbiAgWzUsIDcsIDksIDYsIDIsIDQsIDgsIDEsIDNdLFxuICBbOCwgMSwgMywgOSwgNSwgNywgMiwgNCwgNl0sXG4gIFszLCA1LCAxLCA3LCA5LCAyLCA2LCA4LCA0XSxcbiAgWzYsIDgsIDQsIDEsIDMsIDUsIDksIDIsIDddLFxuICBbOSwgMiwgNywgNCwgNiwgOCwgMywgNSwgMV0sXG5dO1xuXG5mdW5jdGlvbiBhcHBseVNxdWFyZVN5bW1ldHJ5KGdyaWQ6IG51bWJlcltdW10pOiBudW1iZXJbXVtdIHtcbiAgY29uc3QgbiA9IGdyaWQubGVuZ3RoO1xuICBsZXQgY3VyID0gY2xvbmVHcmlkKGdyaWQpO1xuICBjb25zdCByb3QgPSBNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiA0KTtcbiAgZm9yIChsZXQgayA9IDA7IGsgPCByb3Q7IGsrKykge1xuICAgIGNvbnN0IG5leHQgPSBtYWtlRW1wdHlHcmlkKG4pO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IG47IGMrKykgbmV4dFtjXVtuIC0gMSAtIHJdID0gY3VyW3JdW2NdO1xuICAgIH1cbiAgICBjdXIgPSBuZXh0O1xuICB9XG4gIGlmIChNYXRoLnJhbmRvbSgpIDwgMC41KSB7XG4gICAgY3VyLnJldmVyc2UoKTtcbiAgfVxuICBpZiAoTWF0aC5yYW5kb20oKSA8IDAuNSkge1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSBjdXJbcl0ucmV2ZXJzZSgpO1xuICB9XG4gIHJldHVybiBjdXI7XG59XG5cbmZ1bmN0aW9uIGdlbmVyYXRlRGlhZ29uYWw5eDlTb2x1dGlvbigpOiBudW1iZXJbXVtdIHtcbiAgY29uc3Qgc2l6ZSA9IDk7XG4gIGNvbnN0IGdyaWQgPSBtYWtlRW1wdHlHcmlkKHNpemUpO1xuICBjb25zdCByb3dNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGNvbE1hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgYm94TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBsZXQgbWFpbkRpYWdNYXNrID0gMDtcbiAgbGV0IGFudGlEaWFnTWFzayA9IDA7XG4gIGNvbnN0IGZ1bGxNYXNrID0gKDEgPDwgc2l6ZSkgLSAxO1xuICBsZXQgc3RlcHMgPSAwO1xuXG4gIGZ1bmN0aW9uIHNvbHZlKCk6IGJvb2xlYW4ge1xuICAgIGlmICgrK3N0ZXBzID4gMjUwMDApIHJldHVybiBmYWxzZTtcbiAgICBsZXQgYmVzdFIgPSAtMTtcbiAgICBsZXQgYmVzdEMgPSAtMTtcbiAgICBsZXQgYmVzdENhbmRpZGF0ZXMgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSAxMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBpZiAoZ3JpZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKHIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGMgLyAzKTtcbiAgICAgICAgbGV0IHVzZWQgPSByb3dNYXNrW3JdIHwgY29sTWFza1tjXSB8IGJveE1hc2tbYl07XG4gICAgICAgIGlmIChyID09PSBjKSB1c2VkIHw9IG1haW5EaWFnTWFzaztcbiAgICAgICAgaWYgKHIgKyBjID09PSBzaXplIC0gMSkgdXNlZCB8PSBhbnRpRGlhZ01hc2s7XG4gICAgICAgIGNvbnN0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm4gZmFsc2U7XG4gICAgICAgIGxldCBjbnQgPSAwO1xuICAgICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICB0bXAgJj0gdG1wIC0gMTtcbiAgICAgICAgICBjbnQrKztcbiAgICAgICAgfVxuICAgICAgICBpZiAoY250IDwgYmVzdENvdW50KSB7XG4gICAgICAgICAgYmVzdENvdW50ID0gY250O1xuICAgICAgICAgIGJlc3RSID0gcjtcbiAgICAgICAgICBiZXN0QyA9IGM7XG4gICAgICAgICAgYmVzdENhbmRpZGF0ZXMgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuICAgIGlmIChiZXN0UiA9PT0gLTEpIHJldHVybiB0cnVlO1xuXG4gICAgY29uc3QgZGlnaXRzOiBudW1iZXJbXSA9IFtdO1xuICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICBpZiAoYmVzdENhbmRpZGF0ZXMgJiAoMSA8PCBkKSkgZGlnaXRzLnB1c2goZCk7XG4gICAgfVxuICAgIHNodWZmbGUoZGlnaXRzKTtcblxuICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKGJlc3RSIC8gMykgKiAzICsgTWF0aC5mbG9vcihiZXN0QyAvIDMpO1xuICAgIGNvbnN0IG9uTWFpbiA9IGJlc3RSID09PSBiZXN0QztcbiAgICBjb25zdCBvbkFudGkgPSBiZXN0UiArIGJlc3RDID09PSBzaXplIC0gMTtcblxuICAgIGZvciAoY29uc3QgZCBvZiBkaWdpdHMpIHtcbiAgICAgIGNvbnN0IGJpdCA9IDEgPDwgZDtcbiAgICAgIGdyaWRbYmVzdFJdW2Jlc3RDXSA9IGQgKyAxO1xuICAgICAgcm93TWFza1tiZXN0Ul0gfD0gYml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gfD0gYml0O1xuICAgICAgYm94TWFza1tiXSB8PSBiaXQ7XG4gICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgfD0gYml0O1xuICAgICAgaWYgKG9uQW50aSkgYW50aURpYWdNYXNrIHw9IGJpdDtcblxuICAgICAgaWYgKHNvbHZlKCkpIHJldHVybiB0cnVlO1xuXG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSAwO1xuICAgICAgcm93TWFza1tiZXN0Ul0gJj0gfmJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdICY9IH5iaXQ7XG4gICAgICBib3hNYXNrW2JdICY9IH5iaXQ7XG4gICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgJj0gfmJpdDtcbiAgICAgIGlmIChvbkFudGkpIGFudGlEaWFnTWFzayAmPSB+Yml0O1xuICAgIH1cbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICBpZiAoc29sdmUoKSkgcmV0dXJuIGdyaWQ7XG5cbiAgY29uc3QgZGlnaXRzID0gc2h1ZmZsZShbMSwgMiwgMywgNCwgNSwgNiwgNywgOCwgOV0pO1xuICBjb25zdCBmYWxsYmFjayA9IERJQUdPTkFMX0ZBTExCQUNLXzlYOS5tYXAoKHJvdykgPT4gcm93Lm1hcCgodikgPT4gZGlnaXRzW3YgLSAxXSkpO1xuICByZXR1cm4gYXBwbHlTcXVhcmVTeW1tZXRyeShmYWxsYmFjayk7XG59XG5cbmZ1bmN0aW9uIGdlbmVyYXRlV2luZG93OXg5U29sdXRpb24oKTogbnVtYmVyW11bXSB7XG4gIGNvbnN0IHNpemUgPSA5O1xuICBjb25zdCBncmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3Qgcm93TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBjb2xNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGJveE1hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3Qgd2luTWFzayA9IG5ldyBJbnQzMkFycmF5KDQpO1xuICBjb25zdCBmdWxsTWFzayA9ICgxIDw8IHNpemUpIC0gMTtcbiAgbGV0IHN0ZXBzID0gMDtcblxuICBmdW5jdGlvbiBzb2x2ZSgpOiBib29sZWFuIHtcbiAgICBpZiAoKytzdGVwcyA+IDMwMDAwKSByZXR1cm4gZmFsc2U7XG4gICAgbGV0IGJlc3RSID0gLTE7XG4gICAgbGV0IGJlc3RDID0gLTE7XG4gICAgbGV0IGJlc3RBdmFpbCA9IDA7XG4gICAgbGV0IGJlc3RDb3VudCA9IDEwO1xuXG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICAgIGlmIChncmlkW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgYiA9IE1hdGguZmxvb3IociAvIDMpICogMyArIE1hdGguZmxvb3IoYyAvIDMpO1xuICAgICAgICBjb25zdCB3ID0gZ2V0V2luZG93SW5kZXgociwgYyk7XG4gICAgICAgIGxldCB1c2VkID0gcm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCBib3hNYXNrW2JdO1xuICAgICAgICBpZiAodyAhPT0gLTEpIHVzZWQgfD0gd2luTWFza1t3XTtcbiAgICAgICAgY29uc3QgYXZhaWwgPSBmdWxsTWFzayAmIH51c2VkO1xuICAgICAgICBpZiAoYXZhaWwgPT09IDApIHJldHVybiBmYWxzZTtcbiAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgICAgd2hpbGUgKHRtcCkge1xuICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgIGNudCsrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChjbnQgPCBiZXN0Q291bnQpIHtcbiAgICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgICAgYmVzdFIgPSByO1xuICAgICAgICAgIGJlc3RDID0gYztcbiAgICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuICAgIGlmIChiZXN0UiA9PT0gLTEpIHJldHVybiB0cnVlO1xuXG4gICAgY29uc3QgZGlnaXRzOiBudW1iZXJbXSA9IFtdO1xuICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICBpZiAoYmVzdEF2YWlsICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG5cbiAgICBjb25zdCBiID0gTWF0aC5mbG9vcihiZXN0UiAvIDMpICogMyArIE1hdGguZmxvb3IoYmVzdEMgLyAzKTtcbiAgICBjb25zdCB3ID0gZ2V0V2luZG93SW5kZXgoYmVzdFIsIGJlc3RDKTtcblxuICAgIGZvciAoY29uc3QgZCBvZiBkaWdpdHMpIHtcbiAgICAgIGNvbnN0IGJpdCA9IDEgPDwgZDtcbiAgICAgIGdyaWRbYmVzdFJdW2Jlc3RDXSA9IGQgKyAxO1xuICAgICAgcm93TWFza1tiZXN0Ul0gfD0gYml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gfD0gYml0O1xuICAgICAgYm94TWFza1tiXSB8PSBiaXQ7XG4gICAgICBpZiAodyAhPT0gLTEpIHdpbk1hc2tbd10gfD0gYml0O1xuXG4gICAgICBpZiAoc29sdmUoKSkgcmV0dXJuIHRydWU7XG5cbiAgICAgIGdyaWRbYmVzdFJdW2Jlc3RDXSA9IDA7XG4gICAgICByb3dNYXNrW2Jlc3RSXSAmPSB+Yml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gJj0gfmJpdDtcbiAgICAgIGJveE1hc2tbYl0gJj0gfmJpdDtcbiAgICAgIGlmICh3ICE9PSAtMSkgd2luTWFza1t3XSAmPSB+Yml0O1xuICAgIH1cbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICBpZiAoc29sdmUoKSkgcmV0dXJuIGdyaWQ7XG4gIC8vIFJldHJ5IG9uY2UgbW9yZSB3aXRoIGZyZXNoIHJhbmRvbW5lc3MgaWYgdW5sdWNreVxuICBzdGVwcyA9IDA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZ3JpZFtyXS5maWxsKDApO1xuICAgIHJvd01hc2tbcl0gPSAwO1xuICAgIGNvbE1hc2tbcl0gPSAwO1xuICAgIGJveE1hc2tbcl0gPSAwO1xuICB9XG4gIHdpbk1hc2suZmlsbCgwKTtcbiAgaWYgKHNvbHZlKCkpIHJldHVybiBncmlkO1xuXG4gIC8vIERldGVybWluaXN0aWMgV2luZG93IGZhbGxiYWNrIChhbHdheXMgdmFsaWQpXG4gIGNvbnN0IGZhbGxiYWNrID0gW1xuICAgIFsxLCAyLCAzLCA0LCA1LCA2LCA3LCA4LCA5XSxcbiAgICBbNCwgNSwgNiwgNywgOCwgOSwgMSwgMiwgM10sXG4gICAgWzcsIDgsIDksIDEsIDIsIDMsIDQsIDUsIDZdLFxuICAgIFsyLCAzLCAxLCA2LCA0LCA1LCA5LCA3LCA4XSxcbiAgICBbNSwgNiwgNCwgOSwgNywgOCwgMywgMSwgMl0sXG4gICAgWzgsIDksIDcsIDMsIDEsIDIsIDYsIDQsIDVdLFxuICAgIFszLCAxLCAyLCA1LCA2LCA0LCA4LCA5LCA3XSxcbiAgICBbNiwgNCwgNSwgOCwgOSwgNywgMiwgMywgMV0sXG4gICAgWzksIDcsIDgsIDIsIDMsIDEsIDUsIDYsIDRdLFxuICBdO1xuICBjb25zdCBkaWdpdHMgPSBzaHVmZmxlKFsxLCAyLCAzLCA0LCA1LCA2LCA3LCA4LCA5XSk7XG4gIHJldHVybiBhcHBseVNxdWFyZVN5bW1ldHJ5KGZhbGxiYWNrLm1hcCgocm93KSA9PiByb3cubWFwKCh2KSA9PiBkaWdpdHNbdiAtIDFdKSkpO1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZU5vbkNvbnNlY3V0aXZlOXg5U29sdXRpb24oKTogbnVtYmVyW11bXSB7XG4gIGNvbnN0IHNpemUgPSA5O1xuICBjb25zdCBncmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3Qgcm93TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBjb2xNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGJveE1hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgZnVsbE1hc2sgPSAoMSA8PCBzaXplKSAtIDE7XG4gIGxldCBzdGVwcyA9IDA7XG5cbiAgZnVuY3Rpb24gc29sdmUoKTogYm9vbGVhbiB7XG4gICAgaWYgKCsrc3RlcHMgPiAzNTAwMCkgcmV0dXJuIGZhbHNlO1xuICAgIGxldCBiZXN0UiA9IC0xO1xuICAgIGxldCBiZXN0QyA9IC0xO1xuICAgIGxldCBiZXN0QXZhaWwgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSAxMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBpZiAoZ3JpZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKHIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGMgLyAzKTtcbiAgICAgICAgbGV0IHVzZWQgPSByb3dNYXNrW3JdIHwgY29sTWFza1tjXSB8IGJveE1hc2tbYl07XG4gICAgICAgIGlmIChyID4gMCAmJiBncmlkW3IgLSAxXVtjXSkge1xuICAgICAgICAgIGNvbnN0IHYgPSBncmlkW3IgLSAxXVtjXTtcbiAgICAgICAgICBpZiAodiA+IDEpIHVzZWQgfD0gMSA8PCAodiAtIDIpO1xuICAgICAgICAgIGlmICh2IDwgOSkgdXNlZCB8PSAxIDw8IHY7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHIgPCA4ICYmIGdyaWRbciArIDFdW2NdKSB7XG4gICAgICAgICAgY29uc3QgdiA9IGdyaWRbciArIDFdW2NdO1xuICAgICAgICAgIGlmICh2ID4gMSkgdXNlZCB8PSAxIDw8ICh2IC0gMik7XG4gICAgICAgICAgaWYgKHYgPCA5KSB1c2VkIHw9IDEgPDwgdjtcbiAgICAgICAgfVxuICAgICAgICBpZiAoYyA+IDAgJiYgZ3JpZFtyXVtjIC0gMV0pIHtcbiAgICAgICAgICBjb25zdCB2ID0gZ3JpZFtyXVtjIC0gMV07XG4gICAgICAgICAgaWYgKHYgPiAxKSB1c2VkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgICBpZiAodiA8IDkpIHVzZWQgfD0gMSA8PCB2O1xuICAgICAgICB9XG4gICAgICAgIGlmIChjIDwgOCAmJiBncmlkW3JdW2MgKyAxXSkge1xuICAgICAgICAgIGNvbnN0IHYgPSBncmlkW3JdW2MgKyAxXTtcbiAgICAgICAgICBpZiAodiA+IDEpIHVzZWQgfD0gMSA8PCAodiAtIDIpO1xuICAgICAgICAgIGlmICh2IDwgOSkgdXNlZCB8PSAxIDw8IHY7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgYXZhaWwgPSBmdWxsTWFzayAmIH51c2VkO1xuICAgICAgICBpZiAoYXZhaWwgPT09IDApIHJldHVybiBmYWxzZTtcbiAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgICAgd2hpbGUgKHRtcCkge1xuICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgIGNudCsrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChjbnQgPCBiZXN0Q291bnQpIHtcbiAgICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgICAgYmVzdFIgPSByO1xuICAgICAgICAgIGJlc3RDID0gYztcbiAgICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuICAgIGlmIChiZXN0UiA9PT0gLTEpIHJldHVybiB0cnVlO1xuXG4gICAgY29uc3QgZGlnaXRzOiBudW1iZXJbXSA9IFtdO1xuICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICBpZiAoYmVzdEF2YWlsICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG5cbiAgICBjb25zdCBiID0gTWF0aC5mbG9vcihiZXN0UiAvIDMpICogMyArIE1hdGguZmxvb3IoYmVzdEMgLyAzKTtcbiAgICBmb3IgKGNvbnN0IGQgb2YgZGlnaXRzKSB7XG4gICAgICBjb25zdCBiaXQgPSAxIDw8IGQ7XG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSBkICsgMTtcbiAgICAgIHJvd01hc2tbYmVzdFJdIHw9IGJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdIHw9IGJpdDtcbiAgICAgIGJveE1hc2tbYl0gfD0gYml0O1xuXG4gICAgICBpZiAoc29sdmUoKSkgcmV0dXJuIHRydWU7XG5cbiAgICAgIGdyaWRbYmVzdFJdW2Jlc3RDXSA9IDA7XG4gICAgICByb3dNYXNrW2Jlc3RSXSAmPSB+Yml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gJj0gfmJpdDtcbiAgICAgIGJveE1hc2tbYl0gJj0gfmJpdDtcbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgaWYgKHNvbHZlKCkpIHJldHVybiBncmlkO1xuXG4gIC8vIFN5bW1ldHJ5LXRyYW5zZm9ybWVkIHZlcmlmaWVkIE5vbi1Db25zZWN1dGl2ZSBmYWxsYmFjayAocHJlc2VydmVzIG5vbi1jb25zZWN1dGl2ZW5lc3MpXG4gIGxldCBmYiA9IGFwcGx5U3F1YXJlU3ltbWV0cnkoTk9OQ09OU0VDX0ZBTExCQUNLXzlYOSk7XG4gIGlmIChNYXRoLnJhbmRvbSgpIDwgMC41KSB7XG4gICAgZmIgPSBmYi5tYXAoKHJvdykgPT4gcm93Lm1hcCgodikgPT4gMTAgLSB2KSk7XG4gIH1cbiAgcmV0dXJuIGZiO1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZUppZ3Nhdzl4OSgpOiB7IHJlZ2lvbk1hcDogbnVtYmVyW11bXTsgc29sdXRpb246IG51bWJlcltdW10gfSB7XG4gIGNvbnN0IGJhc2VUZW1wbGF0ZSA9XG4gICAgSklHU0FXX1RFTVBMQVRFU1tNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiBKSUdTQVdfVEVNUExBVEVTLmxlbmd0aCldO1xuICBjb25zdCB0cmFuc2Zvcm1lZCA9IGFwcGx5U3F1YXJlU3ltbWV0cnkoYmFzZVRlbXBsYXRlKTtcbiAgY29uc3QgcGVybSA9IHNodWZmbGUoWzAsIDEsIDIsIDMsIDQsIDUsIDYsIDcsIDhdKTtcbiAgY29uc3QgcmVnaW9uTWFwID0gdHJhbnNmb3JtZWQubWFwKChyb3cpID0+IHJvdy5tYXAoKGlkKSA9PiBwZXJtW2lkXSkpO1xuXG4gIGNvbnN0IHNpemUgPSA5O1xuICBjb25zdCBncmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3Qgcm93TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBjb2xNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IHJlZ01hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgZnVsbE1hc2sgPSAoMSA8PCBzaXplKSAtIDE7XG4gIGxldCBzdGVwcyA9IDA7XG5cbiAgZnVuY3Rpb24gc29sdmUoKTogYm9vbGVhbiB7XG4gICAgaWYgKCsrc3RlcHMgPiA0MDAwMCkgcmV0dXJuIGZhbHNlO1xuICAgIGxldCBiZXN0UiA9IC0xO1xuICAgIGxldCBiZXN0QyA9IC0xO1xuICAgIGxldCBiZXN0QXZhaWwgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSAxMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBpZiAoZ3JpZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IHJlZyA9IHJlZ2lvbk1hcFtyXVtjXTtcbiAgICAgICAgY29uc3QgYXZhaWwgPSBmdWxsTWFzayAmIH4ocm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCByZWdNYXNrW3JlZ10pO1xuICAgICAgICBpZiAoYXZhaWwgPT09IDApIHJldHVybiBmYWxzZTtcbiAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgICAgd2hpbGUgKHRtcCkge1xuICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgIGNudCsrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChjbnQgPCBiZXN0Q291bnQpIHtcbiAgICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgICAgYmVzdFIgPSByO1xuICAgICAgICAgIGJlc3RDID0gYztcbiAgICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuICAgIGlmIChiZXN0UiA9PT0gLTEpIHJldHVybiB0cnVlO1xuXG4gICAgY29uc3QgZGlnaXRzOiBudW1iZXJbXSA9IFtdO1xuICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICBpZiAoYmVzdEF2YWlsICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG5cbiAgICBjb25zdCByZWcgPSByZWdpb25NYXBbYmVzdFJdW2Jlc3RDXTtcbiAgICBmb3IgKGNvbnN0IGQgb2YgZGlnaXRzKSB7XG4gICAgICBjb25zdCBiaXQgPSAxIDw8IGQ7XG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSBkICsgMTtcbiAgICAgIHJvd01hc2tbYmVzdFJdIHw9IGJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdIHw9IGJpdDtcbiAgICAgIHJlZ01hc2tbcmVnXSB8PSBiaXQ7XG5cbiAgICAgIGlmIChzb2x2ZSgpKSByZXR1cm4gdHJ1ZTtcblxuICAgICAgZ3JpZFtiZXN0Ul1bYmVzdENdID0gMDtcbiAgICAgIHJvd01hc2tbYmVzdFJdICY9IH5iaXQ7XG4gICAgICBjb2xNYXNrW2Jlc3RDXSAmPSB+Yml0O1xuICAgICAgcmVnTWFza1tyZWddICY9IH5iaXQ7XG4gICAgfVxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIGZvciAobGV0IGF0dGVtcHQgPSAwOyBhdHRlbXB0IDwgMzsgYXR0ZW1wdCsrKSB7XG4gICAgc3RlcHMgPSAwO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBncmlkW3JdLmZpbGwoMCk7XG4gICAgICByb3dNYXNrW3JdID0gMDtcbiAgICAgIGNvbE1hc2tbcl0gPSAwO1xuICAgICAgcmVnTWFza1tyXSA9IDA7XG4gICAgfVxuICAgIGlmIChzb2x2ZSgpKSB7XG4gICAgICByZXR1cm4geyByZWdpb25NYXAsIHNvbHV0aW9uOiBncmlkIH07XG4gICAgfVxuICB9XG5cbiAgLy8gRmFsbGJhY2sgdG8gdGVtcGxhdGUgMCBpZiBzb21laG93IHVubHVja3lcbiAgY29uc3QgZmJNYXAgPSBjbG9uZUdyaWQoSklHU0FXX1RFTVBMQVRFU1swXSk7XG4gIHN0ZXBzID0gMDtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBncmlkW3JdLmZpbGwoMCk7XG4gICAgcm93TWFza1tyXSA9IDA7XG4gICAgY29sTWFza1tyXSA9IDA7XG4gICAgcmVnTWFza1tyXSA9IDA7XG4gIH1cbiAgY29uc3Qgc2F2ZWRSZWdpb25NYXAgPSByZWdpb25NYXA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHNhdmVkUmVnaW9uTWFwW3JdW2NdID0gZmJNYXBbcl1bY107XG4gIH1cbiAgc29sdmUoKTtcbiAgcmV0dXJuIHsgcmVnaW9uTWFwOiBzYXZlZFJlZ2lvbk1hcCwgc29sdXRpb246IGdyaWQgfTtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZXMgYSB2YWxpZCA5eDkgZ3JpZCB3aGVyZSBhIHN1YnNldCBvZiBjZWxscyBhcmUgcHJlLWZpbGxlZCAodXNlZCBmb3IgU2FtdXJhaSBjb3JuZXIgZ3JpZHMpLlxuICovXG5mdW5jdGlvbiBzb2x2ZVBhcnRpYWw5eDkocHJlZmlsbGVkOiBudW1iZXJbXVtdKTogbnVtYmVyW11bXSB8IG51bGwge1xuICBjb25zdCBncmlkID0gY2xvbmVHcmlkKHByZWZpbGxlZCk7XG4gIGNvbnN0IHJvd01hc2sgPSBuZXcgSW50MzJBcnJheSg5KTtcbiAgY29uc3QgY29sTWFzayA9IG5ldyBJbnQzMkFycmF5KDkpO1xuICBjb25zdCBib3hNYXNrID0gbmV3IEludDMyQXJyYXkoOSk7XG4gIGNvbnN0IGZ1bGxNYXNrID0gNTExO1xuXG4gIGZvciAobGV0IHIgPSAwOyByIDwgOTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHtcbiAgICAgIGNvbnN0IHYgPSBncmlkW3JdW2NdO1xuICAgICAgaWYgKHYgPT09IDApIGNvbnRpbnVlO1xuICAgICAgY29uc3QgYml0ID0gMSA8PCAodiAtIDEpO1xuICAgICAgY29uc3QgYiA9IE1hdGguZmxvb3IociAvIDMpICogMyArIE1hdGguZmxvb3IoYyAvIDMpO1xuICAgICAgaWYgKChyb3dNYXNrW3JdICYgYml0KSB8fCAoY29sTWFza1tjXSAmIGJpdCkgfHwgKGJveE1hc2tbYl0gJiBiaXQpKSByZXR1cm4gbnVsbDtcbiAgICAgIHJvd01hc2tbcl0gfD0gYml0O1xuICAgICAgY29sTWFza1tjXSB8PSBiaXQ7XG4gICAgICBib3hNYXNrW2JdIHw9IGJpdDtcbiAgICB9XG4gIH1cblxuICBsZXQgc3RlcHMgPSAwO1xuICBmdW5jdGlvbiBkZnMoKTogYm9vbGVhbiB7XG4gICAgaWYgKCsrc3RlcHMgPiAyMDAwMCkgcmV0dXJuIGZhbHNlO1xuICAgIGxldCBiciA9IC0xO1xuICAgIGxldCBiYyA9IC0xO1xuICAgIGxldCBiYSA9IDA7XG4gICAgbGV0IGJlc3QgPSAxMDtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHtcbiAgICAgICAgaWYgKGdyaWRbcl1bY10gIT09IDApIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBiID0gTWF0aC5mbG9vcihyIC8gMykgKiAzICsgTWF0aC5mbG9vcihjIC8gMyk7XG4gICAgICAgIGNvbnN0IGF2ID0gZnVsbE1hc2sgJiB+KHJvd01hc2tbcl0gfCBjb2xNYXNrW2NdIHwgYm94TWFza1tiXSk7XG4gICAgICAgIGlmIChhdiA9PT0gMCkgcmV0dXJuIGZhbHNlO1xuICAgICAgICBsZXQgY250ID0gMDtcbiAgICAgICAgbGV0IHRtcCA9IGF2O1xuICAgICAgICB3aGlsZSAodG1wKSB7XG4gICAgICAgICAgdG1wICY9IHRtcCAtIDE7XG4gICAgICAgICAgY250Kys7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGNudCA8IGJlc3QpIHtcbiAgICAgICAgICBiZXN0ID0gY250O1xuICAgICAgICAgIGJyID0gcjtcbiAgICAgICAgICBiYyA9IGM7XG4gICAgICAgICAgYmEgPSBhdjtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3QgPT09IDEpIGJyZWFrO1xuICAgIH1cbiAgICBpZiAoYnIgPT09IC0xKSByZXR1cm4gdHJ1ZTtcblxuICAgIGNvbnN0IGRpZ2l0czogbnVtYmVyW10gPSBbXTtcbiAgICBmb3IgKGxldCBkID0gMDsgZCA8IDk7IGQrKykge1xuICAgICAgaWYgKGJhICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG4gICAgY29uc3QgYiA9IE1hdGguZmxvb3IoYnIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGJjIC8gMyk7XG4gICAgZm9yIChjb25zdCBkIG9mIGRpZ2l0cykge1xuICAgICAgY29uc3QgYml0ID0gMSA8PCBkO1xuICAgICAgZ3JpZFticl1bYmNdID0gZCArIDE7XG4gICAgICByb3dNYXNrW2JyXSB8PSBiaXQ7XG4gICAgICBjb2xNYXNrW2JjXSB8PSBiaXQ7XG4gICAgICBib3hNYXNrW2JdIHw9IGJpdDtcbiAgICAgIGlmIChkZnMoKSkgcmV0dXJuIHRydWU7XG4gICAgICBncmlkW2JyXVtiY10gPSAwO1xuICAgICAgcm93TWFza1ticl0gJj0gfmJpdDtcbiAgICAgIGNvbE1hc2tbYmNdICY9IH5iaXQ7XG4gICAgICBib3hNYXNrW2JdICY9IH5iaXQ7XG4gICAgfVxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIHJldHVybiBkZnMoKSA/IGdyaWQgOiBudWxsO1xufVxuXG4vKipcbiAqIE1hcHMgYSAxLWluZGV4ZWQgc3RhZ2UgY291bnRlciB0byBhIHNtb290aCBtb25vdG9uaWMgcHJvZ3Jlc3Npb24gdmFsdWUgaW4gWzAsIDEpLlxuICogRWFybHkgc3RhZ2VzIHN0ZXAgbm90aWNlYWJseSBoYXJkZXIgZWFjaCBwdXp6bGU7IGhpZ2hlciBzdGFnZXMgYXN5bXB0b3RpY2FsbHkgYXBwcm9hY2hcbiAqIHRoZSB0b3Agb2YgdGhlIGRpZmZpY3VsdHkgYmFuZCB3aXRob3V0IGV2ZXIgY3Jvc3NpbmcgaW50byB0aGUgbmV4dCBkaWZmaWN1bHR5IHRpZXIuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjb21wdXRlU3RhZ2VQcm9ncmVzcyhzdGFnZTogbnVtYmVyKTogbnVtYmVyIHtcbiAgY29uc3QgcyA9IE1hdGgubWF4KDEsIE1hdGguZmxvb3Ioc3RhZ2UpKTtcbiAgcmV0dXJuIDEgLSBNYXRoLmV4cCgtKHMgLSAxKSAvIDUuNSk7XG59XG5cbmZ1bmN0aW9uIGxlcnBCYW5kKHN0YXJ0OiBudW1iZXIsIGVuZDogbnVtYmVyLCBzdGFnZTogbnVtYmVyKTogbnVtYmVyIHtcbiAgY29uc3QgdCA9IGNvbXB1dGVTdGFnZVByb2dyZXNzKHN0YWdlKTtcbiAgcmV0dXJuIHN0YXJ0ICsgKGVuZCAtIHN0YXJ0KSAqIHQ7XG59XG5cbi8qKlxuICogR2VuZXJhdGVzIGEgZnVsbCAyMXgyMSBTYW11cmFpIFN1ZG9rdSAoNSBvdmVybGFwcGluZyA5eDkgZ3JpZHMpLlxuICovXG5mdW5jdGlvbiBnZW5lcmF0ZVNhbXVyYWlQdXp6bGUoZGlmZmljdWx0eTogRGlmZmljdWx0eUlkLCBzdGFnZTogbnVtYmVyKTogUHV6emxlRGF0YSB7XG4gIGNvbnN0IGFjdGl2ZU1hc2sgPSBidWlsZFNhbXVyYWlBY3RpdmVNYXNrKCk7XG4gIGNvbnN0IHNvbHV0aW9uID0gbWFrZUVtcHR5R3JpZCgyMSwgMjEpO1xuXG4gIC8vIDEuIENlbnRlciBncmlkIChyMD02LCBjMD02KVxuICBjb25zdCBjZW50ZXIgPSBnZW5lcmF0ZUJhc2VMYXRpbkJveFNvbHV0aW9uKDksIDMsIDMpO1xuICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgOTsgYysrKSB7XG4gICAgICBzb2x1dGlvbls2ICsgcl1bNiArIGNdID0gY2VudGVyW3JdW2NdO1xuICAgIH1cbiAgfVxuXG4gIC8vIDIuIFNvbHZlIGVhY2ggb2YgdGhlIDQgY29ybmVyIDl4OSBncmlkcyBhbmNob3JlZCBieSBpdHMgc2hhcmVkIDN4MyBib3ggd2l0aCBjZW50ZXJcbiAgY29uc3QgY29ybmVyRGVmcyA9IFtcbiAgICB7IHIwOiAwLCBjMDogMCwgb3ZlcmxhcFI6IDYsIG92ZXJsYXBDOiA2LCBjZW50ZXJSOiAwLCBjZW50ZXJDOiAwIH0sXG4gICAgeyByMDogMCwgYzA6IDEyLCBvdmVybGFwUjogNiwgb3ZlcmxhcEM6IDAsIGNlbnRlclI6IDAsIGNlbnRlckM6IDYgfSxcbiAgICB7IHIwOiAxMiwgYzA6IDAsIG92ZXJsYXBSOiAwLCBvdmVybGFwQzogNiwgY2VudGVyUjogNiwgY2VudGVyQzogMCB9LFxuICAgIHsgcjA6IDEyLCBjMDogMTIsIG92ZXJsYXBSOiAwLCBvdmVybGFwQzogMCwgY2VudGVyUjogNiwgY2VudGVyQzogNiB9LFxuICBdO1xuXG4gIGZvciAoY29uc3QgY2Qgb2YgY29ybmVyRGVmcykge1xuICAgIGNvbnN0IHByZSA9IG1ha2VFbXB0eUdyaWQoOSwgOSk7XG4gICAgZm9yIChsZXQgZHIgPSAwOyBkciA8IDM7IGRyKyspIHtcbiAgICAgIGZvciAobGV0IGRjID0gMDsgZGMgPCAzOyBkYysrKSB7XG4gICAgICAgIHByZVtjZC5vdmVybGFwUiArIGRyXVtjZC5vdmVybGFwQyArIGRjXSA9IGNlbnRlcltjZC5jZW50ZXJSICsgZHJdW2NkLmNlbnRlckMgKyBkY107XG4gICAgICB9XG4gICAgfVxuICAgIGNvbnN0IHNvbHZlZCA9IHNvbHZlUGFydGlhbDl4OShwcmUpID8/IGdlbmVyYXRlQmFzZUxhdGluQm94U29sdXRpb24oOSwgMywgMyk7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCA5OyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgOTsgYysrKSB7XG4gICAgICAgIHNvbHV0aW9uW2NkLnIwICsgcl1bY2QuYzAgKyBjXSA9IHNvbHZlZFtyXVtjXTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICAvLyAzLiBDYXJ2ZSBjbHVlcyBwZXIgOXg5IHN1YmdyaWQgd2l0aCBmYXN0IHVuaXF1ZW5lc3MgY2hlY2sgb24gZWFjaCBzdWJncmlkXG4gIGNvbnN0IGdpdmVucyA9IGNsb25lR3JpZChzb2x1dGlvbik7XG4gIGNvbnN0IHJhdGlvQmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgIGVhc3k6IFswLjU4LCAwLjUwXSxcbiAgICBtZWRpdW06IFswLjQ3LCAwLjQwXSxcbiAgICBoYXJkOiBbMC4zOCwgMC4zMl0sXG4gICAgZXhwZXJ0OiBbMC4zMCwgMC4yNV0sXG4gIH07XG4gIGNvbnN0IFtzdGFydFIsIGVuZFJdID0gcmF0aW9CYW5kc1tkaWZmaWN1bHR5XTtcbiAgY29uc3QgcmF0aW8gPSBsZXJwQmFuZChzdGFydFIsIGVuZFIsIHN0YWdlKTtcbiAgY29uc3Qgc3ViQnVkZ2V0ID0gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyAxNDAwIDogZGlmZmljdWx0eSA9PT0gJ2hhcmQnID8gMTAwMCA6IDcwMDtcblxuICAvLyBDYXJ2ZSBlYWNoIHN1YmdyaWQgaW5kZXBlbmRlbnRseSAoc2tpcHBpbmcgYWxyZWFkeS1jYXJ2ZWQgb3ZlcmxhcCBjZWxscylcbiAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgY29uc3Qgc3ViID0gbWFrZUVtcHR5R3JpZCg5LCA5KTtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHN1YltyXVtjXSA9IGdpdmVuc1tzZy5yMCArIHJdW3NnLmMwICsgY107XG4gICAgfVxuXG4gICAgY29uc3QgY29vcmRzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICAgIGxldCBjdXJyZW50QmxhbmtzID0gMDtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHtcbiAgICAgICAgaWYgKHN1YltyXVtjXSA9PT0gMCkgY3VycmVudEJsYW5rcysrO1xuICAgICAgICBlbHNlIGNvb3Jkcy5wdXNoKFtyLCBjXSk7XG4gICAgICB9XG4gICAgfVxuICAgIHNodWZmbGUoY29vcmRzKTtcblxuICAgIGNvbnN0IHRhcmdldEJsYW5rcyA9IE1hdGgucm91bmQoODEgKiAoMSAtIHJhdGlvKSk7XG4gICAgZm9yIChjb25zdCBbciwgY10gb2YgY29vcmRzKSB7XG4gICAgICBpZiAoY3VycmVudEJsYW5rcyA+PSB0YXJnZXRCbGFua3MpIGJyZWFrO1xuICAgICAgY29uc3QgYmFja3VwID0gc3ViW3JdW2NdO1xuICAgICAgc3ViW3JdW2NdID0gMDtcbiAgICAgIGNvbnN0IGNvdW50ID0gY291bnRTb2x1dGlvbnNCb3VuZGVkKGNsb25lR3JpZChzdWIpLCB7XG4gICAgICAgIHNpemU6IDksXG4gICAgICAgIGJveFJvd3M6IDMsXG4gICAgICAgIGJveENvbHM6IDMsXG4gICAgICAgIGxpbWl0OiAyLFxuICAgICAgICBub2RlQnVkZ2V0OiBzdWJCdWRnZXQsXG4gICAgICB9KTtcbiAgICAgIGlmIChjb3VudCA9PT0gMSkge1xuICAgICAgICBnaXZlbnNbc2cucjAgKyByXVtzZy5jMCArIGNdID0gMDtcbiAgICAgICAgY3VycmVudEJsYW5rcysrO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgc3ViW3JdW2NdID0gYmFja3VwO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGxldCB0b3RhbEJsYW5rcyA9IDA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgMjE7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgMjE7IGMrKykge1xuICAgICAgaWYgKGFjdGl2ZU1hc2tbcl1bY10gJiYgZ2l2ZW5zW3JdW2NdID09PSAwKSB0b3RhbEJsYW5rcysrO1xuICAgIH1cbiAgfVxuXG4gIGNvbnN0IGRpZmZpY3VsdHlSYXRpbmcgPSBNYXRoLnJvdW5kKHRvdGFsQmxhbmtzICogMiArIGNvbXB1dGVTdGFnZVByb2dyZXNzKHN0YWdlKSAqIDQwKTtcblxuICByZXR1cm4ge1xuICAgIHZhcmlhbnQ6ICdzYW11cmFpJyxcbiAgICBzaXplOiA5LFxuICAgIHJvd3M6IDIxLFxuICAgIGNvbHM6IDIxLFxuICAgIG1heERpZ2l0OiA5LFxuICAgIGJveFJvd3M6IDMsXG4gICAgYm94Q29sczogMyxcbiAgICBkaWZmaWN1bHR5LFxuICAgIHNvbHV0aW9uLFxuICAgIGdpdmVucyxcbiAgICBhY3RpdmVNYXNrLFxuICAgIHRvdGFsQmxhbmtzLFxuICAgIHN0YWdlOiBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHN0YWdlKSksXG4gICAgZGlmZmljdWx0eVJhdGluZyxcbiAgfTtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZXMgYSB2YWxpZCA2LWZhY2UgeCAoM3gzKSB1bmZvbGRlZCBDdWJlIE5ldCBTdWRva3UgKDl4MTIgZ3JpZCwgNTQgYWN0aXZlIGNlbGxzLCBkaWdpdHMgMS4uOSkuXG4gKi9cbmZ1bmN0aW9uIGdlbmVyYXRlQ3ViZU5ldFB1enpsZShkaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWQsIHN0YWdlOiBudW1iZXIpOiBQdXp6bGVEYXRhIHtcbiAgY29uc3QgYWN0aXZlTWFzayA9IGJ1aWxkQ3ViZU5ldEFjdGl2ZU1hc2soKTtcbiAgY29uc3Qgc29sdXRpb24gPSBtYWtlRW1wdHlHcmlkKDksIDEyKTtcbiAgY29uc3QgY2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gIGZvciAoY29uc3QgZiBvZiBDVUJFX0ZBQ0VTKSB7XG4gICAgZm9yIChsZXQgciA9IGYucjA7IHIgPCBmLnIwICsgMzsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gZi5jMDsgYyA8IGYuYzAgKyAzOyBjKyspIHtcbiAgICAgICAgY2VsbHMucHVzaChbciwgY10pO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIC8vIFNvbHZlIDU0LWNlbGwgY3ViZSBncmFwaCB3aXRoIE1SVlxuICBjb25zdCBmdWxsTWFzayA9IDUxMTtcbiAgbGV0IHN0ZXBzID0gMDtcbiAgZnVuY3Rpb24gc29sdmVDdWJlKCk6IGJvb2xlYW4ge1xuICAgIGlmICgrK3N0ZXBzID4gMzUwMDApIHJldHVybiBmYWxzZTtcbiAgICBsZXQgYmVzdElkeCA9IC0xO1xuICAgIGxldCBiZXN0QXZhaWwgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSAxMDtcblxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgY2VsbHMubGVuZ3RoOyBpKyspIHtcbiAgICAgIGNvbnN0IFtyLCBjXSA9IGNlbGxzW2ldO1xuICAgICAgaWYgKHNvbHV0aW9uW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgIGxldCB1c2VkID0gMDtcbiAgICAgIGZvciAoY29uc3QgW3ByLCBwY10gb2YgZ2V0Q3ViZU5ldFBlZXJzKHIsIGMpKSB7XG4gICAgICAgIGNvbnN0IHB2ID0gc29sdXRpb25bcHJdW3BjXTtcbiAgICAgICAgaWYgKHB2ID4gMCkgdXNlZCB8PSAxIDw8IChwdiAtIDEpO1xuICAgICAgfVxuICAgICAgY29uc3QgYXZhaWwgPSBmdWxsTWFzayAmIH51c2VkO1xuICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm4gZmFsc2U7XG4gICAgICBsZXQgY250ID0gMDtcbiAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgdG1wICY9IHRtcCAtIDE7XG4gICAgICAgIGNudCsrO1xuICAgICAgfVxuICAgICAgaWYgKGNudCA8IGJlc3RDb3VudCkge1xuICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgIGJlc3RJZHggPSBpO1xuICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgaWYgKGNudCA9PT0gMSkgYnJlYWs7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKGJlc3RJZHggPT09IC0xKSByZXR1cm4gdHJ1ZTtcbiAgICBjb25zdCBbciwgY10gPSBjZWxsc1tiZXN0SWR4XTtcbiAgICBjb25zdCBkaWdpdHM6IG51bWJlcltdID0gW107XG4gICAgZm9yIChsZXQgZCA9IDA7IGQgPCA5OyBkKyspIHtcbiAgICAgIGlmIChiZXN0QXZhaWwgJiAoMSA8PCBkKSkgZGlnaXRzLnB1c2goZCArIDEpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG5cbiAgICBmb3IgKGNvbnN0IGQgb2YgZGlnaXRzKSB7XG4gICAgICBzb2x1dGlvbltyXVtjXSA9IGQ7XG4gICAgICBpZiAoc29sdmVDdWJlKCkpIHJldHVybiB0cnVlO1xuICAgICAgc29sdXRpb25bcl1bY10gPSAwO1xuICAgIH1cbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICBmb3IgKGxldCBhdHRlbXB0ID0gMDsgYXR0ZW1wdCA8IDU7IGF0dGVtcHQrKykge1xuICAgIHN0ZXBzID0gMDtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykgc29sdXRpb25bcl0uZmlsbCgwKTtcbiAgICBpZiAoc29sdmVDdWJlKCkpIGJyZWFrO1xuICB9XG5cbiAgLy8gQ2FydmUgY2x1ZXMgd2l0aCB1bmlxdWVuZXNzIHZlcmlmaWNhdGlvbiBvbiB0aGUgY3ViZSBwZWVyIGdyYXBoXG4gIGNvbnN0IHJhdGlvQmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgIGVhc3k6IFswLjU4LCAwLjUwXSxcbiAgICBtZWRpdW06IFswLjQ2LCAwLjM4XSxcbiAgICBoYXJkOiBbMC4zNiwgMC4zMF0sXG4gICAgZXhwZXJ0OiBbMC4yOCwgMC4yMl0sXG4gIH07XG4gIGNvbnN0IFtzdGFydFIsIGVuZFJdID0gcmF0aW9CYW5kc1tkaWZmaWN1bHR5XTtcbiAgY29uc3QgcmF0aW8gPSBsZXJwQmFuZChzdGFydFIsIGVuZFIsIHN0YWdlKTtcbiAgY29uc3QgdGFyZ2V0QmxhbmtzID0gTWF0aC5yb3VuZChjZWxscy5sZW5ndGggKiAoMSAtIHJhdGlvKSk7XG4gIGNvbnN0IGN1YmVCdWRnZXQgPSBkaWZmaWN1bHR5ID09PSAnZXhwZXJ0JyA/IDI0MDAgOiBkaWZmaWN1bHR5ID09PSAnaGFyZCcgPyAxNjAwIDogMTIwMDtcblxuICBmdW5jdGlvbiBjb3VudEN1YmVTb2x1dGlvbnMoYm9hcmQ6IG51bWJlcltdW10sIG5vZGVCdWRnZXQ6IG51bWJlcik6IG51bWJlciB7XG4gICAgbGV0IHNvbHMgPSAwO1xuICAgIGxldCBub2RlcyA9IDA7XG4gICAgbGV0IHRpbWVkT3V0ID0gZmFsc2U7XG5cbiAgICBmdW5jdGlvbiBkZnMoKTogdm9pZCB7XG4gICAgICBpZiAoc29scyA+PSAyIHx8IHRpbWVkT3V0KSByZXR1cm47XG4gICAgICBpZiAoKytub2RlcyA+IG5vZGVCdWRnZXQpIHtcbiAgICAgICAgdGltZWRPdXQgPSB0cnVlO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBsZXQgYnIgPSAtMTtcbiAgICAgIGxldCBiYyA9IC0xO1xuICAgICAgbGV0IGJhID0gMDtcbiAgICAgIGxldCBiZXN0ID0gMTA7XG5cbiAgICAgIGZvciAoY29uc3QgW3IsIGNdIG9mIGNlbGxzKSB7XG4gICAgICAgIGlmIChib2FyZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGxldCB1c2VkID0gMDtcbiAgICAgICAgZm9yIChjb25zdCBbcHIsIHBjXSBvZiBnZXRDdWJlTmV0UGVlcnMociwgYykpIHtcbiAgICAgICAgICBjb25zdCBwdiA9IGJvYXJkW3ByXVtwY107XG4gICAgICAgICAgaWYgKHB2ID4gMCkgdXNlZCB8PSAxIDw8IChwdiAtIDEpO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm47XG4gICAgICAgIGxldCBjbnQgPSAwO1xuICAgICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICB0bXAgJj0gdG1wIC0gMTtcbiAgICAgICAgICBjbnQrKztcbiAgICAgICAgfVxuICAgICAgICBpZiAoY250IDwgYmVzdCkge1xuICAgICAgICAgIGJlc3QgPSBjbnQ7XG4gICAgICAgICAgYnIgPSByO1xuICAgICAgICAgIGJjID0gYztcbiAgICAgICAgICBiYSA9IGF2YWlsO1xuICAgICAgICAgIGlmIChjbnQgPT09IDEpIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIGlmIChiciA9PT0gLTEpIHtcbiAgICAgICAgc29scysrO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG5cbiAgICAgIGxldCBtYXNrID0gYmE7XG4gICAgICB3aGlsZSAobWFzayAmJiBzb2xzIDwgMiAmJiAhdGltZWRPdXQpIHtcbiAgICAgICAgY29uc3QgYml0ID0gbWFzayAmIC1tYXNrO1xuICAgICAgICBtYXNrIF49IGJpdDtcbiAgICAgICAgY29uc3QgZGlnaXQgPSAoTWF0aC5jbHozMihiaXQpIF4gMzEpICsgMTtcbiAgICAgICAgYm9hcmRbYnJdW2JjXSA9IGRpZ2l0O1xuICAgICAgICBkZnMoKTtcbiAgICAgICAgYm9hcmRbYnJdW2JjXSA9IDA7XG4gICAgICB9XG4gICAgfVxuXG4gICAgZGZzKCk7XG4gICAgcmV0dXJuIHRpbWVkT3V0ID8gLTEgOiBzb2xzO1xuICB9XG5cbiAgbGV0IGJlc3RHaXZlbnMgPSBjbG9uZUdyaWQoc29sdXRpb24pO1xuICBsZXQgYmVzdEJsYW5rcyA9IDA7XG4gIGNvbnN0IGF0dGVtcHRzID0gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyA0IDogZGlmZmljdWx0eSA9PT0gJ2hhcmQnID8gMiA6IDE7XG5cbiAgZm9yIChsZXQgYSA9IDA7IGEgPCBhdHRlbXB0czsgYSsrKSB7XG4gICAgY29uc3QgZ2l2ZW5zID0gY2xvbmVHcmlkKHNvbHV0aW9uKTtcbiAgICBjb25zdCBvcmRlciA9IHNodWZmbGUoY2VsbHMuc2xpY2UoKSk7XG4gICAgbGV0IGJsYW5rcyA9IDA7XG4gICAgZm9yIChjb25zdCBbciwgY10gb2Ygb3JkZXIpIHtcbiAgICAgIGlmIChibGFua3MgPj0gdGFyZ2V0QmxhbmtzKSBicmVhaztcbiAgICAgIGNvbnN0IGJhY2t1cCA9IGdpdmVuc1tyXVtjXTtcbiAgICAgIGdpdmVuc1tyXVtjXSA9IDA7XG4gICAgICBpZiAoY291bnRDdWJlU29sdXRpb25zKGNsb25lR3JpZChnaXZlbnMpLCBjdWJlQnVkZ2V0KSA9PT0gMSkge1xuICAgICAgICBibGFua3MrKztcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGdpdmVuc1tyXVtjXSA9IGJhY2t1cDtcbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKGJsYW5rcyA+IGJlc3RCbGFua3MpIHtcbiAgICAgIGJlc3RCbGFua3MgPSBibGFua3M7XG4gICAgICBiZXN0R2l2ZW5zID0gZ2l2ZW5zO1xuICAgIH1cbiAgICBpZiAoYmVzdEJsYW5rcyA+PSB0YXJnZXRCbGFua3MpIGJyZWFrO1xuICB9XG5cbiAgY29uc3QgZGlmZmljdWx0eVJhdGluZyA9IE1hdGgucm91bmQoYmVzdEJsYW5rcyAqIDQgKyBjb21wdXRlU3RhZ2VQcm9ncmVzcyhzdGFnZSkgKiAzNSk7XG5cbiAgcmV0dXJuIHtcbiAgICB2YXJpYW50OiAnY3ViZW5ldCcsXG4gICAgc2l6ZTogOSxcbiAgICByb3dzOiA5LFxuICAgIGNvbHM6IDEyLFxuICAgIG1heERpZ2l0OiA5LFxuICAgIGJveFJvd3M6IDMsXG4gICAgYm94Q29sczogMyxcbiAgICBkaWZmaWN1bHR5LFxuICAgIHNvbHV0aW9uLFxuICAgIGdpdmVuczogYmVzdEdpdmVucyxcbiAgICBhY3RpdmVNYXNrLFxuICAgIHRvdGFsQmxhbmtzOiBiZXN0QmxhbmtzLFxuICAgIHN0YWdlOiBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHN0YWdlKSksXG4gICAgZGlmZmljdWx0eVJhdGluZyxcbiAgfTtcbn1cblxuaW50ZXJmYWNlIFNvbHZlck9wdGlvbnMge1xuICBzaXplOiBudW1iZXI7XG4gIGJveFJvd3M6IG51bWJlcjtcbiAgYm94Q29sczogbnVtYmVyO1xuICBkaWFnb25hbD86IGJvb2xlYW47XG4gIHdpbmRvdz86IGJvb2xlYW47XG4gIG5vbkNvbnNlY3V0aXZlPzogYm9vbGVhbjtcbiAgcmVnaW9uTWFwPzogbnVtYmVyW11bXTtcbiAgY29uc2VjdXRpdmVIPzogYm9vbGVhbltdW107XG4gIGNvbnNlY3V0aXZlVj86IGJvb2xlYW5bXVtdO1xuICBsaW1pdDogbnVtYmVyO1xuICBub2RlQnVkZ2V0OiBudW1iZXI7XG59XG5cbi8qKlxuICogQ291bnRzIHNvbHV0aW9ucyB1cCB0byBgbGltaXRgIHVzaW5nIE1SViBiYWNrdHJhY2tpbmcgd2l0aCBhIHN0cmljdCBub2RlIGJ1ZGdldC5cbiAqIFN1cHBvcnRzIENsYXNzaWMsIERpYWdvbmFsLCBXaW5kb3csIEppZ3NhdywgQ29uc2VjdXRpdmUsIGFuZCBOb24tQ29uc2VjdXRpdmUgY29uc3RyYWludHMuXG4gKi9cbmZ1bmN0aW9uIGNvdW50U29sdXRpb25zQm91bmRlZChib2FyZDogbnVtYmVyW11bXSwgb3B0czogU29sdmVyT3B0aW9ucyk6IG51bWJlciB7XG4gIGNvbnN0IHsgc2l6ZSwgYm94Um93cywgYm94Q29scywgZGlhZ29uYWwsIHdpbmRvdzogaXNXaW5kb3csIG5vbkNvbnNlY3V0aXZlLCByZWdpb25NYXAsIGNvbnNlY3V0aXZlSCwgY29uc2VjdXRpdmVWLCBsaW1pdCwgbm9kZUJ1ZGdldCB9ID0gb3B0cztcbiAgY29uc3Qgcm93TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBjb2xNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGJveE1hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3Qgd2luTWFzayA9IGlzV2luZG93ID8gbmV3IEludDMyQXJyYXkoNCkgOiBudWxsO1xuICBsZXQgbWFpbkRpYWdNYXNrID0gMDtcbiAgbGV0IGFudGlEaWFnTWFzayA9IDA7XG4gIGNvbnN0IGZ1bGxNYXNrID0gKDEgPDwgc2l6ZSkgLSAxO1xuICBjb25zdCBzdGFja3NQZXJSb3cgPSBzaXplIC8gYm94Q29scztcblxuICBjb25zdCBib3hPZiA9IChyOiBudW1iZXIsIGM6IG51bWJlcikgPT5cbiAgICByZWdpb25NYXBcbiAgICAgID8gcmVnaW9uTWFwW3JdW2NdXG4gICAgICA6IE1hdGguZmxvb3IociAvIGJveFJvd3MpICogc3RhY2tzUGVyUm93ICsgTWF0aC5mbG9vcihjIC8gYm94Q29scyk7XG5cbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgY29uc3QgdiA9IGJvYXJkW3JdW2NdO1xuICAgICAgaWYgKHYgPT09IDApIGNvbnRpbnVlO1xuICAgICAgY29uc3QgYml0ID0gMSA8PCAodiAtIDEpO1xuICAgICAgY29uc3QgYiA9IGJveE9mKHIsIGMpO1xuICAgICAgY29uc3QgdyA9IGlzV2luZG93ID8gZ2V0V2luZG93SW5kZXgociwgYykgOiAtMTtcbiAgICAgIGlmIChcbiAgICAgICAgKHJvd01hc2tbcl0gJiBiaXQpIHx8XG4gICAgICAgIChjb2xNYXNrW2NdICYgYml0KSB8fFxuICAgICAgICAoYm94TWFza1tiXSAmIGJpdCkgfHxcbiAgICAgICAgKHcgIT09IC0xICYmIHdpbk1hc2sgJiYgKHdpbk1hc2tbd10gJiBiaXQpKSB8fFxuICAgICAgICAoZGlhZ29uYWwgJiYgciA9PT0gYyAmJiAobWFpbkRpYWdNYXNrICYgYml0KSkgfHxcbiAgICAgICAgKGRpYWdvbmFsICYmIHIgKyBjID09PSBzaXplIC0gMSAmJiAoYW50aURpYWdNYXNrICYgYml0KSlcbiAgICAgICkge1xuICAgICAgICByZXR1cm4gMDtcbiAgICAgIH1cbiAgICAgIHJvd01hc2tbcl0gfD0gYml0O1xuICAgICAgY29sTWFza1tjXSB8PSBiaXQ7XG4gICAgICBib3hNYXNrW2JdIHw9IGJpdDtcbiAgICAgIGlmICh3ICE9PSAtMSAmJiB3aW5NYXNrKSB3aW5NYXNrW3ddIHw9IGJpdDtcbiAgICAgIGlmIChkaWFnb25hbCAmJiByID09PSBjKSBtYWluRGlhZ01hc2sgfD0gYml0O1xuICAgICAgaWYgKGRpYWdvbmFsICYmIHIgKyBjID09PSBzaXplIC0gMSkgYW50aURpYWdNYXNrIHw9IGJpdDtcbiAgICB9XG4gIH1cblxuICBsZXQgc29sdXRpb25zID0gMDtcbiAgbGV0IG5vZGVzID0gMDtcbiAgbGV0IHRpbWVkT3V0ID0gZmFsc2U7XG5cbiAgZnVuY3Rpb24gbmVpZ2hib3JNYXNrRm9yKHI6IG51bWJlciwgYzogbnVtYmVyKTogbnVtYmVyIHtcbiAgICBsZXQgYWxsb3dlZCA9IGZ1bGxNYXNrO1xuICAgIGlmIChub25Db25zZWN1dGl2ZSkge1xuICAgICAgbGV0IGZvcmJpZCA9IDA7XG4gICAgICBpZiAociA+IDAgJiYgYm9hcmRbciAtIDFdW2NdKSB7XG4gICAgICAgIGNvbnN0IHYgPSBib2FyZFtyIC0gMV1bY107XG4gICAgICAgIGlmICh2ID4gMSkgZm9yYmlkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgaWYgKHYgPCBzaXplKSBmb3JiaWQgfD0gMSA8PCB2O1xuICAgICAgfVxuICAgICAgaWYgKHIgPCBzaXplIC0gMSAmJiBib2FyZFtyICsgMV1bY10pIHtcbiAgICAgICAgY29uc3QgdiA9IGJvYXJkW3IgKyAxXVtjXTtcbiAgICAgICAgaWYgKHYgPiAxKSBmb3JiaWQgfD0gMSA8PCAodiAtIDIpO1xuICAgICAgICBpZiAodiA8IHNpemUpIGZvcmJpZCB8PSAxIDw8IHY7XG4gICAgICB9XG4gICAgICBpZiAoYyA+IDAgJiYgYm9hcmRbcl1bYyAtIDFdKSB7XG4gICAgICAgIGNvbnN0IHYgPSBib2FyZFtyXVtjIC0gMV07XG4gICAgICAgIGlmICh2ID4gMSkgZm9yYmlkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgaWYgKHYgPCBzaXplKSBmb3JiaWQgfD0gMSA8PCB2O1xuICAgICAgfVxuICAgICAgaWYgKGMgPCBzaXplIC0gMSAmJiBib2FyZFtyXVtjICsgMV0pIHtcbiAgICAgICAgY29uc3QgdiA9IGJvYXJkW3JdW2MgKyAxXTtcbiAgICAgICAgaWYgKHYgPiAxKSBmb3JiaWQgfD0gMSA8PCAodiAtIDIpO1xuICAgICAgICBpZiAodiA8IHNpemUpIGZvcmJpZCB8PSAxIDw8IHY7XG4gICAgICB9XG4gICAgICBhbGxvd2VkICY9IH5mb3JiaWQ7XG4gICAgfVxuXG4gICAgaWYgKGNvbnNlY3V0aXZlSCAmJiBjb25zZWN1dGl2ZVYpIHtcbiAgICAgIGNvbnN0IGNoZWNrUGFpciA9IChudjogbnVtYmVyLCBtdXN0Q29uc2VjOiBib29sZWFuKSA9PiB7XG4gICAgICAgIGlmIChudiA9PT0gMCkgcmV0dXJuO1xuICAgICAgICBsZXQgYWRqQml0cyA9IDA7XG4gICAgICAgIGlmIChudiA+IDEpIGFkakJpdHMgfD0gMSA8PCAobnYgLSAyKTtcbiAgICAgICAgaWYgKG52IDwgc2l6ZSkgYWRqQml0cyB8PSAxIDw8IG52O1xuICAgICAgICBpZiAobXVzdENvbnNlYykge1xuICAgICAgICAgIGFsbG93ZWQgJj0gYWRqQml0cztcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBhbGxvd2VkICY9IH5hZGpCaXRzO1xuICAgICAgICB9XG4gICAgICB9O1xuICAgICAgaWYgKGMgPiAwKSBjaGVja1BhaXIoYm9hcmRbcl1bYyAtIDFdLCBjb25zZWN1dGl2ZUhbcl1bYyAtIDFdKTtcbiAgICAgIGlmIChjIDwgc2l6ZSAtIDEpIGNoZWNrUGFpcihib2FyZFtyXVtjICsgMV0sIGNvbnNlY3V0aXZlSFtyXVtjXSk7XG4gICAgICBpZiAociA+IDApIGNoZWNrUGFpcihib2FyZFtyIC0gMV1bY10sIGNvbnNlY3V0aXZlVltyIC0gMV1bY10pO1xuICAgICAgaWYgKHIgPCBzaXplIC0gMSkgY2hlY2tQYWlyKGJvYXJkW3IgKyAxXVtjXSwgY29uc2VjdXRpdmVWW3JdW2NdKTtcbiAgICB9XG4gICAgcmV0dXJuIGFsbG93ZWQ7XG4gIH1cblxuICBmdW5jdGlvbiBkZnMoKTogdm9pZCB7XG4gICAgaWYgKHNvbHV0aW9ucyA+PSBsaW1pdCB8fCB0aW1lZE91dCkgcmV0dXJuO1xuICAgIGlmICgrK25vZGVzID4gbm9kZUJ1ZGdldCkge1xuICAgICAgdGltZWRPdXQgPSB0cnVlO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGxldCBiZXN0UiA9IC0xO1xuICAgIGxldCBiZXN0QyA9IC0xO1xuICAgIGxldCBiZXN0QXZhaWwgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSBzaXplICsgMTtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBpZiAoYm9hcmRbcl1bY10gIT09IDApIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBiID0gYm94T2YociwgYyk7XG4gICAgICAgIGNvbnN0IHcgPSBpc1dpbmRvdyA/IGdldFdpbmRvd0luZGV4KHIsIGMpIDogLTE7XG4gICAgICAgIGxldCB1c2VkID0gcm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCBib3hNYXNrW2JdO1xuICAgICAgICBpZiAodyAhPT0gLTEgJiYgd2luTWFzaykgdXNlZCB8PSB3aW5NYXNrW3ddO1xuICAgICAgICBpZiAoZGlhZ29uYWwpIHtcbiAgICAgICAgICBpZiAociA9PT0gYykgdXNlZCB8PSBtYWluRGlhZ01hc2s7XG4gICAgICAgICAgaWYgKHIgKyBjID09PSBzaXplIC0gMSkgdXNlZCB8PSBhbnRpRGlhZ01hc2s7XG4gICAgICAgIH1cbiAgICAgICAgbGV0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgICAgaWYgKG5vbkNvbnNlY3V0aXZlIHx8IChjb25zZWN1dGl2ZUggJiYgY29uc2VjdXRpdmVWKSkge1xuICAgICAgICAgIGF2YWlsICY9IG5laWdoYm9yTWFza0ZvcihyLCBjKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoYXZhaWwgPT09IDApIHJldHVybjtcbiAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgICAgd2hpbGUgKHRtcCkge1xuICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgIGNudCsrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChjbnQgPCBiZXN0Q291bnQpIHtcbiAgICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgICAgYmVzdFIgPSByO1xuICAgICAgICAgIGJlc3RDID0gYztcbiAgICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuXG4gICAgaWYgKGJlc3RSID09PSAtMSkge1xuICAgICAgc29sdXRpb25zKys7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgYiA9IGJveE9mKGJlc3RSLCBiZXN0Qyk7XG4gICAgY29uc3QgdyA9IGlzV2luZG93ID8gZ2V0V2luZG93SW5kZXgoYmVzdFIsIGJlc3RDKSA6IC0xO1xuICAgIGNvbnN0IG9uTWFpbiA9IGRpYWdvbmFsICYmIGJlc3RSID09PSBiZXN0QztcbiAgICBjb25zdCBvbkFudGkgPSBkaWFnb25hbCAmJiBiZXN0UiArIGJlc3RDID09PSBzaXplIC0gMTtcblxuICAgIGxldCBtYXNrID0gYmVzdEF2YWlsO1xuICAgIHdoaWxlIChtYXNrICYmIHNvbHV0aW9ucyA8IGxpbWl0ICYmICF0aW1lZE91dCkge1xuICAgICAgY29uc3QgYml0ID0gbWFzayAmIC1tYXNrO1xuICAgICAgbWFzayBePSBiaXQ7XG4gICAgICBjb25zdCBkaWdpdCA9IE1hdGguY2x6MzIoYml0KSBeIDMxO1xuXG4gICAgICBib2FyZFtiZXN0Ul1bYmVzdENdID0gZGlnaXQgKyAxO1xuICAgICAgcm93TWFza1tiZXN0Ul0gfD0gYml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gfD0gYml0O1xuICAgICAgYm94TWFza1tiXSB8PSBiaXQ7XG4gICAgICBpZiAodyAhPT0gLTEgJiYgd2luTWFzaykgd2luTWFza1t3XSB8PSBiaXQ7XG4gICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgfD0gYml0O1xuICAgICAgaWYgKG9uQW50aSkgYW50aURpYWdNYXNrIHw9IGJpdDtcblxuICAgICAgZGZzKCk7XG5cbiAgICAgIGJvYXJkW2Jlc3RSXVtiZXN0Q10gPSAwO1xuICAgICAgcm93TWFza1tiZXN0Ul0gJj0gfmJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdICY9IH5iaXQ7XG4gICAgICBib3hNYXNrW2JdICY9IH5iaXQ7XG4gICAgICBpZiAodyAhPT0gLTEgJiYgd2luTWFzaykgd2luTWFza1t3XSAmPSB+Yml0O1xuICAgICAgaWYgKG9uTWFpbikgbWFpbkRpYWdNYXNrICY9IH5iaXQ7XG4gICAgICBpZiAob25BbnRpKSBhbnRpRGlhZ01hc2sgJj0gfmJpdDtcbiAgICB9XG4gIH1cblxuICBkZnMoKTtcbiAgcmV0dXJuIHRpbWVkT3V0ID8gLTEgOiBzb2x1dGlvbnM7XG59XG5cbmludGVyZmFjZSBEaWZmaWN1bHR5TWV0cmljcyB7XG4gIGJsYW5rczogbnVtYmVyO1xuICBoaWRkZW5TaW5nbGVzOiBudW1iZXI7XG4gIHVuc29sdmVkQWZ0ZXJTaW5nbGVzOiBudW1iZXI7XG4gIGJyYW5jaE5vZGVzOiBudW1iZXI7XG4gIHJhdGluZzogbnVtYmVyO1xufVxuXG4vKipcbiAqIFJhdGVzIGhvdyBtdWNoIGxvZ2ljYWwgZGVkdWN0aW9uIGEgYm9hcmQgcmVxdWlyZXMgYnkgcnVubmluZyBOYWtlZCBTaW5nbGVzICsgSGlkZGVuIFNpbmdsZXNcbiAqIHByb3BhZ2F0aW9uIGFuZCBtZWFzdXJpbmcgcmVtYWluaW5nIHVuc29sdmVkIGNlbGxzIGFuZCBNUlYgYnJhbmNoaW5nIGRlcHRoLlxuICovXG5mdW5jdGlvbiByYXRlQm9hcmREaWZmaWN1bHR5KFxuICBnaXZlbnM6IG51bWJlcltdW10sXG4gIG9wdHM6IE9taXQ8U29sdmVyT3B0aW9ucywgJ2xpbWl0JyB8ICdub2RlQnVkZ2V0Jz5cbik6IERpZmZpY3VsdHlNZXRyaWNzIHtcbiAgY29uc3QgeyBzaXplLCBib3hSb3dzLCBib3hDb2xzLCBkaWFnb25hbCwgd2luZG93OiBpc1dpbmRvdywgbm9uQ29uc2VjdXRpdmUsIHJlZ2lvbk1hcCwgY29uc2VjdXRpdmVILCBjb25zZWN1dGl2ZVYgfSA9IG9wdHM7XG4gIGNvbnN0IGJvYXJkID0gY2xvbmVHcmlkKGdpdmVucyk7XG4gIGNvbnN0IGZ1bGxNYXNrID0gKDEgPDwgc2l6ZSkgLSAxO1xuICBjb25zdCBzdGFja3NQZXJSb3cgPSBzaXplIC8gYm94Q29scztcbiAgY29uc3QgYm94T2YgPSAocjogbnVtYmVyLCBjOiBudW1iZXIpID0+XG4gICAgcmVnaW9uTWFwXG4gICAgICA/IHJlZ2lvbk1hcFtyXVtjXVxuICAgICAgOiBNYXRoLmZsb29yKHIgLyBib3hSb3dzKSAqIHN0YWNrc1BlclJvdyArIE1hdGguZmxvb3IoYyAvIGJveENvbHMpO1xuXG4gIGNvbnN0IHJvd01hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgY29sTWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBib3hNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IHdpbk1hc2sgPSBpc1dpbmRvdyA/IG5ldyBJbnQzMkFycmF5KDQpIDogbnVsbDtcbiAgbGV0IG1haW5EaWFnTWFzayA9IDA7XG4gIGxldCBhbnRpRGlhZ01hc2sgPSAwO1xuICBsZXQgYmxhbmtzID0gMDtcblxuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICBjb25zdCB2ID0gYm9hcmRbcl1bY107XG4gICAgICBpZiAodiA9PT0gMCkge1xuICAgICAgICBibGFua3MrKztcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG4gICAgICBjb25zdCBiaXQgPSAxIDw8ICh2IC0gMSk7XG4gICAgICBjb25zdCBiID0gYm94T2YociwgYyk7XG4gICAgICBjb25zdCB3ID0gaXNXaW5kb3cgPyBnZXRXaW5kb3dJbmRleChyLCBjKSA6IC0xO1xuICAgICAgcm93TWFza1tyXSB8PSBiaXQ7XG4gICAgICBjb2xNYXNrW2NdIHw9IGJpdDtcbiAgICAgIGJveE1hc2tbYl0gfD0gYml0O1xuICAgICAgaWYgKHcgIT09IC0xICYmIHdpbk1hc2spIHdpbk1hc2tbd10gfD0gYml0O1xuICAgICAgaWYgKGRpYWdvbmFsICYmIHIgPT09IGMpIG1haW5EaWFnTWFzayB8PSBiaXQ7XG4gICAgICBpZiAoZGlhZ29uYWwgJiYgciArIGMgPT09IHNpemUgLSAxKSBhbnRpRGlhZ01hc2sgfD0gYml0O1xuICAgIH1cbiAgfVxuXG4gIGNvbnN0IGdldENhbmRpZGF0ZXMgPSAocjogbnVtYmVyLCBjOiBudW1iZXIpOiBudW1iZXIgPT4ge1xuICAgIGNvbnN0IGIgPSBib3hPZihyLCBjKTtcbiAgICBjb25zdCB3ID0gaXNXaW5kb3cgPyBnZXRXaW5kb3dJbmRleChyLCBjKSA6IC0xO1xuICAgIGxldCB1c2VkID0gcm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCBib3hNYXNrW2JdO1xuICAgIGlmICh3ICE9PSAtMSAmJiB3aW5NYXNrKSB1c2VkIHw9IHdpbk1hc2tbd107XG4gICAgaWYgKGRpYWdvbmFsKSB7XG4gICAgICBpZiAociA9PT0gYykgdXNlZCB8PSBtYWluRGlhZ01hc2s7XG4gICAgICBpZiAociArIGMgPT09IHNpemUgLSAxKSB1c2VkIHw9IGFudGlEaWFnTWFzaztcbiAgICB9XG4gICAgbGV0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICBpZiAobm9uQ29uc2VjdXRpdmUpIHtcbiAgICAgIGxldCBmb3JiaWQgPSAwO1xuICAgICAgY29uc3QgZGlycyA9IFtbLTEsIDBdLCBbMSwgMF0sIFswLCAtMV0sIFswLCAxXV07XG4gICAgICBmb3IgKGNvbnN0IFtkciwgZGNdIG9mIGRpcnMpIHtcbiAgICAgICAgY29uc3QgbnIgPSByICsgZHI7XG4gICAgICAgIGNvbnN0IG5jID0gYyArIGRjO1xuICAgICAgICBpZiAobnIgPj0gMCAmJiBuciA8IHNpemUgJiYgbmMgPj0gMCAmJiBuYyA8IHNpemUgJiYgYm9hcmRbbnJdW25jXSkge1xuICAgICAgICAgIGNvbnN0IHYgPSBib2FyZFtucl1bbmNdO1xuICAgICAgICAgIGlmICh2ID4gMSkgZm9yYmlkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgICBpZiAodiA8IHNpemUpIGZvcmJpZCB8PSAxIDw8IHY7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGF2YWlsICY9IH5mb3JiaWQ7XG4gICAgfVxuICAgIGlmIChjb25zZWN1dGl2ZUggJiYgY29uc2VjdXRpdmVWKSB7XG4gICAgICBjb25zdCBjaGVja1BhaXIgPSAobnY6IG51bWJlciwgbXVzdENvbnNlYzogYm9vbGVhbikgPT4ge1xuICAgICAgICBpZiAobnYgPT09IDApIHJldHVybjtcbiAgICAgICAgbGV0IGFkakJpdHMgPSAwO1xuICAgICAgICBpZiAobnYgPiAxKSBhZGpCaXRzIHw9IDEgPDwgKG52IC0gMik7XG4gICAgICAgIGlmIChudiA8IHNpemUpIGFkakJpdHMgfD0gMSA8PCBudjtcbiAgICAgICAgYXZhaWwgJj0gbXVzdENvbnNlYyA/IGFkakJpdHMgOiB+YWRqQml0cztcbiAgICAgIH07XG4gICAgICBpZiAoYyA+IDApIGNoZWNrUGFpcihib2FyZFtyXVtjIC0gMV0sIGNvbnNlY3V0aXZlSFtyXVtjIC0gMV0pO1xuICAgICAgaWYgKGMgPCBzaXplIC0gMSkgY2hlY2tQYWlyKGJvYXJkW3JdW2MgKyAxXSwgY29uc2VjdXRpdmVIW3JdW2NdKTtcbiAgICAgIGlmIChyID4gMCkgY2hlY2tQYWlyKGJvYXJkW3IgLSAxXVtjXSwgY29uc2VjdXRpdmVWW3IgLSAxXVtjXSk7XG4gICAgICBpZiAociA8IHNpemUgLSAxKSBjaGVja1BhaXIoYm9hcmRbciArIDFdW2NdLCBjb25zZWN1dGl2ZVZbcl1bY10pO1xuICAgIH1cbiAgICByZXR1cm4gYXZhaWw7XG4gIH07XG5cbiAgY29uc3QgcGxhY2UgPSAocjogbnVtYmVyLCBjOiBudW1iZXIsIGJpdDogbnVtYmVyKSA9PiB7XG4gICAgY29uc3QgZGlnaXQgPSAoTWF0aC5jbHozMihiaXQpIF4gMzEpICsgMTtcbiAgICBib2FyZFtyXVtjXSA9IGRpZ2l0O1xuICAgIHJvd01hc2tbcl0gfD0gYml0O1xuICAgIGNvbE1hc2tbY10gfD0gYml0O1xuICAgIGJveE1hc2tbYm94T2YociwgYyldIHw9IGJpdDtcbiAgICBjb25zdCB3ID0gaXNXaW5kb3cgPyBnZXRXaW5kb3dJbmRleChyLCBjKSA6IC0xO1xuICAgIGlmICh3ICE9PSAtMSAmJiB3aW5NYXNrKSB3aW5NYXNrW3ddIHw9IGJpdDtcbiAgICBpZiAoZGlhZ29uYWwgJiYgciA9PT0gYykgbWFpbkRpYWdNYXNrIHw9IGJpdDtcbiAgICBpZiAoZGlhZ29uYWwgJiYgciArIGMgPT09IHNpemUgLSAxKSBhbnRpRGlhZ01hc2sgfD0gYml0O1xuICB9O1xuXG4gIC8vIFByZS1idWlsZCBib3gvcmVnaW9uIGNlbGwgbGlzdHMgZm9yIGZhc3QgaGlkZGVuIHNpbmdsZSBzY2FuXG4gIGNvbnN0IGJveENlbGxzOiBBcnJheTxBcnJheTxbbnVtYmVyLCBudW1iZXJdPj4gPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBzaXplIH0sICgpID0+IFtdKTtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgYm94Q2VsbHNbYm94T2YociwgYyldLnB1c2goW3IsIGNdKTtcbiAgICB9XG4gIH1cblxuICBsZXQgaGlkZGVuU2luZ2xlcyA9IDA7XG4gIGxldCByZW1haW5pbmcgPSBibGFua3M7XG5cbiAgLy8gSXRlcmF0aXZlIE5ha2VkIFNpbmdsZXMgKyBIaWRkZW4gU2luZ2xlcyBzb2x2ZXJcbiAgd2hpbGUgKHJlbWFpbmluZyA+IDApIHtcbiAgICBsZXQgcHJvZ3Jlc3MgPSBmYWxzZTtcblxuICAgIC8vIDEuIE5ha2VkIHNpbmdsZXNcbiAgICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgICAgaWYgKGJvYXJkW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgYXZhaWwgPSBnZXRDYW5kaWRhdGVzKHIsIGMpO1xuICAgICAgICBpZiAoYXZhaWwgIT09IDAgJiYgKGF2YWlsICYgKGF2YWlsIC0gMSkpID09PSAwKSB7XG4gICAgICAgICAgcGxhY2UociwgYywgYXZhaWwpO1xuICAgICAgICAgIHJlbWFpbmluZy0tO1xuICAgICAgICAgIHByb2dyZXNzID0gdHJ1ZTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgICBpZiAocHJvZ3Jlc3MpIGNvbnRpbnVlO1xuXG4gICAgLy8gMi4gSGlkZGVuIHNpbmdsZXMgaW4gcm93c1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZSAmJiAhcHJvZ3Jlc3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgZCA9IDA7IGQgPCBzaXplOyBkKyspIHtcbiAgICAgICAgY29uc3QgYml0ID0gMSA8PCBkO1xuICAgICAgICBpZiAocm93TWFza1tyXSAmIGJpdCkgY29udGludWU7XG4gICAgICAgIGxldCBvbmx5QyA9IC0xO1xuICAgICAgICBsZXQgY291bnQgPSAwO1xuICAgICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICAgIGlmIChib2FyZFtyXVtjXSA9PT0gMCAmJiAoZ2V0Q2FuZGlkYXRlcyhyLCBjKSAmIGJpdCkpIHtcbiAgICAgICAgICAgIG9ubHlDID0gYztcbiAgICAgICAgICAgIGlmICgrK2NvdW50ID4gMSkgYnJlYWs7XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICAgIGlmIChjb3VudCA9PT0gMSAmJiBvbmx5QyAhPT0gLTEpIHtcbiAgICAgICAgICBwbGFjZShyLCBvbmx5QywgYml0KTtcbiAgICAgICAgICByZW1haW5pbmctLTtcbiAgICAgICAgICBoaWRkZW5TaW5nbGVzKys7XG4gICAgICAgICAgcHJvZ3Jlc3MgPSB0cnVlO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIGlmIChwcm9ncmVzcykgY29udGludWU7XG5cbiAgICAvLyAzLiBIaWRkZW4gc2luZ2xlcyBpbiBjb2x1bW5zXG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplICYmICFwcm9ncmVzczsgYysrKSB7XG4gICAgICBmb3IgKGxldCBkID0gMDsgZCA8IHNpemU7IGQrKykge1xuICAgICAgICBjb25zdCBiaXQgPSAxIDw8IGQ7XG4gICAgICAgIGlmIChjb2xNYXNrW2NdICYgYml0KSBjb250aW51ZTtcbiAgICAgICAgbGV0IG9ubHlSID0gLTE7XG4gICAgICAgIGxldCBjb3VudCA9IDA7XG4gICAgICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICAgICAgaWYgKGJvYXJkW3JdW2NdID09PSAwICYmIChnZXRDYW5kaWRhdGVzKHIsIGMpICYgYml0KSkge1xuICAgICAgICAgICAgb25seVIgPSByO1xuICAgICAgICAgICAgaWYgKCsrY291bnQgPiAxKSBicmVhaztcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGNvdW50ID09PSAxICYmIG9ubHlSICE9PSAtMSkge1xuICAgICAgICAgIHBsYWNlKG9ubHlSLCBjLCBiaXQpO1xuICAgICAgICAgIHJlbWFpbmluZy0tO1xuICAgICAgICAgIGhpZGRlblNpbmdsZXMrKztcbiAgICAgICAgICBwcm9ncmVzcyA9IHRydWU7XG4gICAgICAgICAgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKHByb2dyZXNzKSBjb250aW51ZTtcblxuICAgIC8vIDQuIEhpZGRlbiBzaW5nbGVzIGluIGJveGVzL3JlZ2lvbnNcbiAgICBmb3IgKGxldCBiID0gMDsgYiA8IHNpemUgJiYgIXByb2dyZXNzOyBiKyspIHtcbiAgICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICAgIGNvbnN0IGJpdCA9IDEgPDwgZDtcbiAgICAgICAgaWYgKGJveE1hc2tbYl0gJiBiaXQpIGNvbnRpbnVlO1xuICAgICAgICBsZXQgb25seUNlbGw6IFtudW1iZXIsIG51bWJlcl0gfCBudWxsID0gbnVsbDtcbiAgICAgICAgbGV0IGNvdW50ID0gMDtcbiAgICAgICAgZm9yIChjb25zdCBbciwgY10gb2YgYm94Q2VsbHNbYl0pIHtcbiAgICAgICAgICBpZiAoYm9hcmRbcl1bY10gPT09IDAgJiYgKGdldENhbmRpZGF0ZXMociwgYykgJiBiaXQpKSB7XG4gICAgICAgICAgICBvbmx5Q2VsbCA9IFtyLCBjXTtcbiAgICAgICAgICAgIGlmICgrK2NvdW50ID4gMSkgYnJlYWs7XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICAgIGlmIChjb3VudCA9PT0gMSAmJiBvbmx5Q2VsbCkge1xuICAgICAgICAgIHBsYWNlKG9ubHlDZWxsWzBdLCBvbmx5Q2VsbFsxXSwgYml0KTtcbiAgICAgICAgICByZW1haW5pbmctLTtcbiAgICAgICAgICBoaWRkZW5TaW5nbGVzKys7XG4gICAgICAgICAgcHJvZ3Jlc3MgPSB0cnVlO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKCFwcm9ncmVzcykgYnJlYWs7XG4gIH1cblxuICAvLyBDb3VudCBNUlYgYnJhbmNoaW5nIG5vZGVzIG5lZWRlZCB0byBmaW5pc2ggdGhlIHJlbWFpbmluZyBjZWxsc1xuICBsZXQgYnJhbmNoTm9kZXMgPSAwO1xuICBpZiAocmVtYWluaW5nID4gMCkge1xuICAgIGxldCBub2RlcyA9IDA7XG4gICAgY29uc3QgbWF4Tm9kZXMgPSA4MDA7XG4gICAgZnVuY3Rpb24gY291bnRCcmFuY2hEZnMoKTogYm9vbGVhbiB7XG4gICAgICBpZiAoKytub2RlcyA+IG1heE5vZGVzKSByZXR1cm4gdHJ1ZTtcbiAgICAgIGxldCBiciA9IC0xO1xuICAgICAgbGV0IGJjID0gLTE7XG4gICAgICBsZXQgYmEgPSAwO1xuICAgICAgbGV0IGJlc3QgPSBzaXplICsgMTtcbiAgICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICAgICAgaWYgKGJvYXJkW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgICAgICBjb25zdCBhdiA9IGdldENhbmRpZGF0ZXMociwgYyk7XG4gICAgICAgICAgaWYgKGF2ID09PSAwKSByZXR1cm4gZmFsc2U7XG4gICAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgICAgbGV0IHRtcCA9IGF2O1xuICAgICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgICAgY250Kys7XG4gICAgICAgICAgfVxuICAgICAgICAgIGlmIChjbnQgPCBiZXN0KSB7XG4gICAgICAgICAgICBiZXN0ID0gY250O1xuICAgICAgICAgICAgYnIgPSByO1xuICAgICAgICAgICAgYmMgPSBjO1xuICAgICAgICAgICAgYmEgPSBhdjtcbiAgICAgICAgICAgIGlmIChjbnQgPT09IDEpIGJyZWFrO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgICBpZiAoYmVzdCA9PT0gMSkgYnJlYWs7XG4gICAgICB9XG4gICAgICBpZiAoYnIgPT09IC0xKSByZXR1cm4gdHJ1ZTtcbiAgICAgIGlmIChiZXN0ID4gMSkgYnJhbmNoTm9kZXMgKz0gYmVzdCAtIDE7XG5cbiAgICAgIGNvbnN0IGIgPSBib3hPZihiciwgYmMpO1xuICAgICAgY29uc3QgdyA9IGlzV2luZG93ID8gZ2V0V2luZG93SW5kZXgoYnIsIGJjKSA6IC0xO1xuICAgICAgY29uc3Qgb25NYWluID0gZGlhZ29uYWwgJiYgYnIgPT09IGJjO1xuICAgICAgY29uc3Qgb25BbnRpID0gZGlhZ29uYWwgJiYgYnIgKyBiYyA9PT0gc2l6ZSAtIDE7XG5cbiAgICAgIGxldCBtYXNrID0gYmE7XG4gICAgICB3aGlsZSAobWFzaykge1xuICAgICAgICBjb25zdCBiaXQgPSBtYXNrICYgLW1hc2s7XG4gICAgICAgIG1hc2sgXj0gYml0O1xuICAgICAgICBjb25zdCBkaWdpdCA9IChNYXRoLmNsejMyKGJpdCkgXiAzMSkgKyAxO1xuICAgICAgICBib2FyZFticl1bYmNdID0gZGlnaXQ7XG4gICAgICAgIHJvd01hc2tbYnJdIHw9IGJpdDtcbiAgICAgICAgY29sTWFza1tiY10gfD0gYml0O1xuICAgICAgICBib3hNYXNrW2JdIHw9IGJpdDtcbiAgICAgICAgaWYgKHcgIT09IC0xICYmIHdpbk1hc2spIHdpbk1hc2tbd10gfD0gYml0O1xuICAgICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgfD0gYml0O1xuICAgICAgICBpZiAob25BbnRpKSBhbnRpRGlhZ01hc2sgfD0gYml0O1xuXG4gICAgICAgIGlmIChjb3VudEJyYW5jaERmcygpKSByZXR1cm4gdHJ1ZTtcblxuICAgICAgICBib2FyZFticl1bYmNdID0gMDtcbiAgICAgICAgcm93TWFza1ticl0gJj0gfmJpdDtcbiAgICAgICAgY29sTWFza1tiY10gJj0gfmJpdDtcbiAgICAgICAgYm94TWFza1tiXSAmPSB+Yml0O1xuICAgICAgICBpZiAodyAhPT0gLTEgJiYgd2luTWFzaykgd2luTWFza1t3XSAmPSB+Yml0O1xuICAgICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgJj0gfmJpdDtcbiAgICAgICAgaWYgKG9uQW50aSkgYW50aURpYWdNYXNrICY9IH5iaXQ7XG4gICAgICB9XG4gICAgICByZXR1cm4gZmFsc2U7XG4gICAgfVxuICAgIGNvdW50QnJhbmNoRGZzKCk7XG4gIH1cblxuICBjb25zdCByYXRpbmcgPSBNYXRoLnJvdW5kKFxuICAgIGJsYW5rcyAqIDIgKyBoaWRkZW5TaW5nbGVzICogMyArIHJlbWFpbmluZyAqIDggKyBNYXRoLm1pbihicmFuY2hOb2RlcywgMjAwKSAqIDJcbiAgKTtcblxuICByZXR1cm4ge1xuICAgIGJsYW5rcyxcbiAgICBoaWRkZW5TaW5nbGVzLFxuICAgIHVuc29sdmVkQWZ0ZXJTaW5nbGVzOiByZW1haW5pbmcsXG4gICAgYnJhbmNoTm9kZXMsXG4gICAgcmF0aW5nLFxuICB9O1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZUtpbGxlckNhZ2VzKFxuICBzb2x1dGlvbjogbnVtYmVyW11bXSxcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkLFxuICBzdGFnZTogbnVtYmVyXG4pOiBLaWxsZXJDYWdlW10ge1xuICBjb25zdCBzaXplID0gc29sdXRpb24ubGVuZ3RoO1xuICBjb25zdCBhc3NpZ25lZCA9IEFycmF5LmZyb20oeyBsZW5ndGg6IHNpemUgfSwgKCkgPT4gbmV3IEludDMyQXJyYXkoc2l6ZSkuZmlsbCgtMSkpO1xuICBjb25zdCBjYWdlczogS2lsbGVyQ2FnZVtdID0gW107XG4gIGNvbnN0IGRpcnMgPSBbXG4gICAgWy0xLCAwXSxcbiAgICBbMSwgMF0sXG4gICAgWzAsIC0xXSxcbiAgICBbMCwgMV0sXG4gIF07XG5cbiAgY29uc3QgY29vcmRzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSBjb29yZHMucHVzaChbciwgY10pO1xuICB9XG4gIHNodWZmbGUoY29vcmRzKTtcblxuICAvLyBIaWdoZXIgZGlmZmljdWx0eSAmIHN0YWdlIGZhdm9yIGxhcmdlciBjYWdlcyAobW9yZSBjb21iaW5hdGlvbnMgLT4gaGFyZGVyIGRlZHVjdGlvbilcbiAgY29uc3QgdCA9IGNvbXB1dGVTdGFnZVByb2dyZXNzKHN0YWdlKTtcbiAgY29uc3QgdHdvQ2VsbFByb2IgPVxuICAgIGRpZmZpY3VsdHkgPT09ICdlYXN5J1xuICAgICAgPyAwLjUyIC0gMC4wOCAqIHRcbiAgICAgIDogZGlmZmljdWx0eSA9PT0gJ21lZGl1bSdcbiAgICAgICAgPyAwLjQyIC0gMC4wOCAqIHRcbiAgICAgICAgOiBkaWZmaWN1bHR5ID09PSAnaGFyZCdcbiAgICAgICAgICA/IDAuMzAgLSAwLjA4ICogdFxuICAgICAgICAgIDogMC4xOCAtIDAuMDggKiB0O1xuICBjb25zdCBtYXhDYWdlTGVuID0gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyA1IDogNDtcblxuICBmb3IgKGNvbnN0IFtzciwgc2NdIG9mIGNvb3Jkcykge1xuICAgIGlmIChhc3NpZ25lZFtzcl1bc2NdICE9PSAtMSkgY29udGludWU7XG4gICAgY29uc3QgY2FnZUlkID0gY2FnZXMubGVuZ3RoO1xuICAgIGNvbnN0IHJvbGwgPSBNYXRoLnJhbmRvbSgpO1xuICAgIGNvbnN0IHRhcmdldExlbiA9XG4gICAgICByb2xsIDwgdHdvQ2VsbFByb2JcbiAgICAgICAgPyAyXG4gICAgICAgIDogcm9sbCA8IHR3b0NlbGxQcm9iICsgMC4zOFxuICAgICAgICAgID8gM1xuICAgICAgICAgIDogZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgJiYgTWF0aC5yYW5kb20oKSA8IDAuMzUgKyAwLjI1ICogdFxuICAgICAgICAgICAgPyA1XG4gICAgICAgICAgICA6IDQ7XG4gICAgY29uc3QgY2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW1tzciwgc2NdXTtcbiAgICBjb25zdCB1c2VkVmFscyA9IG5ldyBTZXQ8bnVtYmVyPihbc29sdXRpb25bc3JdW3NjXV0pO1xuICAgIGFzc2lnbmVkW3NyXVtzY10gPSBjYWdlSWQ7XG5cbiAgICB3aGlsZSAoY2VsbHMubGVuZ3RoIDwgdGFyZ2V0TGVuKSB7XG4gICAgICBjb25zdCBmcm9udGllcjogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgIGZvciAoY29uc3QgW2NyLCBjY10gb2YgY2VsbHMpIHtcbiAgICAgICAgZm9yIChjb25zdCBbZHIsIGRjXSBvZiBkaXJzKSB7XG4gICAgICAgICAgY29uc3QgbnIgPSBjciArIGRyO1xuICAgICAgICAgIGNvbnN0IG5jID0gY2MgKyBkYztcbiAgICAgICAgICBpZiAoXG4gICAgICAgICAgICBuciA+PSAwICYmXG4gICAgICAgICAgICBuciA8IHNpemUgJiZcbiAgICAgICAgICAgIG5jID49IDAgJiZcbiAgICAgICAgICAgIG5jIDwgc2l6ZSAmJlxuICAgICAgICAgICAgYXNzaWduZWRbbnJdW25jXSA9PT0gLTEgJiZcbiAgICAgICAgICAgICF1c2VkVmFscy5oYXMoc29sdXRpb25bbnJdW25jXSlcbiAgICAgICAgICApIHtcbiAgICAgICAgICAgIGZyb250aWVyLnB1c2goW25yLCBuY10pO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGZyb250aWVyLmxlbmd0aCA9PT0gMCkgYnJlYWs7XG4gICAgICBjb25zdCBbbnIsIG5jXSA9IGZyb250aWVyW01hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIGZyb250aWVyLmxlbmd0aCldO1xuICAgICAgYXNzaWduZWRbbnJdW25jXSA9IGNhZ2VJZDtcbiAgICAgIHVzZWRWYWxzLmFkZChzb2x1dGlvbltucl1bbmNdKTtcbiAgICAgIGNlbGxzLnB1c2goW25yLCBuY10pO1xuICAgIH1cblxuICAgIGlmIChjZWxscy5sZW5ndGggPT09IDEpIHtcbiAgICAgIGNvbnN0IHZhbCA9IHNvbHV0aW9uW3NyXVtzY107XG4gICAgICBsZXQgbWVyZ2VkID0gZmFsc2U7XG4gICAgICBmb3IgKGNvbnN0IFtkciwgZGNdIG9mIHNodWZmbGUoZGlycy5zbGljZSgpKSkge1xuICAgICAgICBjb25zdCBuciA9IHNyICsgZHI7XG4gICAgICAgIGNvbnN0IG5jID0gc2MgKyBkYztcbiAgICAgICAgaWYgKG5yIDwgMCB8fCBuciA+PSBzaXplIHx8IG5jIDwgMCB8fCBuYyA+PSBzaXplKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgbmVpZ2hib3JJZCA9IGFzc2lnbmVkW25yXVtuY107XG4gICAgICAgIGlmIChuZWlnaGJvcklkICE9PSAtMSAmJiBuZWlnaGJvcklkIDwgY2FnZXMubGVuZ3RoKSB7XG4gICAgICAgICAgY29uc3QgbmVpZ2hib3JDYWdlID0gY2FnZXNbbmVpZ2hib3JJZF07XG4gICAgICAgICAgaWYgKFxuICAgICAgICAgICAgbmVpZ2hib3JDYWdlLmNlbGxzLmxlbmd0aCA8IG1heENhZ2VMZW4gJiZcbiAgICAgICAgICAgICFuZWlnaGJvckNhZ2UuY2VsbHMuc29tZSgoW3IsIGNdKSA9PiBzb2x1dGlvbltyXVtjXSA9PT0gdmFsKVxuICAgICAgICAgICkge1xuICAgICAgICAgICAgbmVpZ2hib3JDYWdlLmNlbGxzLnB1c2goW3NyLCBzY10pO1xuICAgICAgICAgICAgbmVpZ2hib3JDYWdlLnN1bSArPSB2YWw7XG4gICAgICAgICAgICBuZWlnaGJvckNhZ2UuYW5jaG9yID0gcGlja0FuY2hvckNlbGwobmVpZ2hib3JDYWdlLmNlbGxzKTtcbiAgICAgICAgICAgIGFzc2lnbmVkW3NyXVtzY10gPSBuZWlnaGJvcklkO1xuICAgICAgICAgICAgbWVyZ2VkID0gdHJ1ZTtcbiAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKG1lcmdlZCkgY29udGludWU7XG4gICAgfVxuXG4gICAgY29uc3Qgc3VtID0gY2VsbHMucmVkdWNlKChhY2MsIFtyLCBjXSkgPT4gYWNjICsgc29sdXRpb25bcl1bY10sIDApO1xuICAgIGNhZ2VzLnB1c2goe1xuICAgICAgaWQ6IGNhZ2VJZCxcbiAgICAgIGNlbGxzLFxuICAgICAgc3VtLFxuICAgICAgYW5jaG9yOiBwaWNrQW5jaG9yQ2VsbChjZWxscyksXG4gICAgfSk7XG4gIH1cblxuICByZXR1cm4gY2FnZXM7XG59XG5cbmZ1bmN0aW9uIHBpY2tBbmNob3JDZWxsKGNlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPik6IFtudW1iZXIsIG51bWJlcl0ge1xuICBsZXQgYmVzdCA9IGNlbGxzWzBdO1xuICBmb3IgKGNvbnN0IGNlbGwgb2YgY2VsbHMpIHtcbiAgICBpZiAoY2VsbFswXSA8IGJlc3RbMF0gfHwgKGNlbGxbMF0gPT09IGJlc3RbMF0gJiYgY2VsbFsxXSA8IGJlc3RbMV0pKSB7XG4gICAgICBiZXN0ID0gY2VsbDtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIGJlc3Q7XG59XG5cbmZ1bmN0aW9uIGdlbmVyYXRlT2RkRXZlbk1hcChcbiAgc29sdXRpb246IG51bWJlcltdW10sXG4gIGdpdmVuczogbnVtYmVyW11bXSxcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkLFxuICBzdGFnZTogbnVtYmVyXG4pOiBudW1iZXJbXVtdIHtcbiAgY29uc3Qgc2l6ZSA9IHNvbHV0aW9uLmxlbmd0aDtcbiAgY29uc3QgbWFwID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3QgYmxhbmtzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICBjb25zdCBmaWxsZWQ6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG5cbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgaWYgKGdpdmVuc1tyXVtjXSA9PT0gMCkgYmxhbmtzLnB1c2goW3IsIGNdKTtcbiAgICAgIGVsc2UgZmlsbGVkLnB1c2goW3IsIGNdKTtcbiAgICB9XG4gIH1cbiAgc2h1ZmZsZShibGFua3MpO1xuICBzaHVmZmxlKGZpbGxlZCk7XG5cbiAgY29uc3QgbWFya2VyQmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgIGVhc3k6IFsyOSwgMjVdLFxuICAgIG1lZGl1bTogWzI0LCAyMF0sXG4gICAgaGFyZDogWzE5LCAxNV0sXG4gICAgZXhwZXJ0OiBbMTQsIDldLFxuICB9O1xuICBjb25zdCBbc3RhcnRNLCBlbmRNXSA9IG1hcmtlckJhbmRzW2RpZmZpY3VsdHldO1xuICBjb25zdCBibGFua1RhcmdldCA9IE1hdGgucm91bmQobGVycEJhbmQoc3RhcnRNLCBlbmRNLCBzdGFnZSkpO1xuICBjb25zdCBnaXZlblRhcmdldCA9IGRpZmZpY3VsdHkgPT09ICdleHBlcnQnID8gNCA6IDg7XG5cbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBNYXRoLm1pbihibGFua1RhcmdldCwgYmxhbmtzLmxlbmd0aCk7IGkrKykge1xuICAgIGNvbnN0IFtyLCBjXSA9IGJsYW5rc1tpXTtcbiAgICBtYXBbcl1bY10gPSBzb2x1dGlvbltyXVtjXSAlIDIgPT09IDEgPyAxIDogMjtcbiAgfVxuICBmb3IgKGxldCBpID0gMDsgaSA8IE1hdGgubWluKGdpdmVuVGFyZ2V0LCBmaWxsZWQubGVuZ3RoKTsgaSsrKSB7XG4gICAgY29uc3QgW3IsIGNdID0gZmlsbGVkW2ldO1xuICAgIG1hcFtyXVtjXSA9IHNvbHV0aW9uW3JdW2NdICUgMiA9PT0gMSA/IDEgOiAyO1xuICB9XG4gIHJldHVybiBtYXA7XG59XG5cbmZ1bmN0aW9uIGJ1aWxkQ29uc2VjdXRpdmVNYXJrZXJzKHNvbHV0aW9uOiBudW1iZXJbXVtdKToge1xuICBjb25zZWN1dGl2ZUg6IGJvb2xlYW5bXVtdO1xuICBjb25zZWN1dGl2ZVY6IGJvb2xlYW5bXVtdO1xufSB7XG4gIGNvbnN0IG4gPSBzb2x1dGlvbi5sZW5ndGg7XG4gIGNvbnN0IGNvbnNlY3V0aXZlSCA9IEFycmF5LmZyb20oeyBsZW5ndGg6IG4gfSwgKF8sIHIpID0+XG4gICAgQXJyYXkuZnJvbSh7IGxlbmd0aDogbiAtIDEgfSwgKF8sIGMpID0+IE1hdGguYWJzKHNvbHV0aW9uW3JdW2NdIC0gc29sdXRpb25bcl1bYyArIDFdKSA9PT0gMSlcbiAgKTtcbiAgY29uc3QgY29uc2VjdXRpdmVWID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogbiAtIDEgfSwgKF8sIHIpID0+XG4gICAgQXJyYXkuZnJvbSh7IGxlbmd0aDogbiB9LCAoXywgYykgPT4gTWF0aC5hYnMoc29sdXRpb25bcl1bY10gLSBzb2x1dGlvbltyICsgMV1bY10pID09PSAxKVxuICApO1xuICByZXR1cm4geyBjb25zZWN1dGl2ZUgsIGNvbnNlY3V0aXZlViB9O1xufVxuXG5mdW5jdGlvbiBjb3VudFZpc2libGVTa3lzY3JhcGVycyhsaW5lOiBudW1iZXJbXSk6IG51bWJlciB7XG4gIGxldCBtYXhIID0gMDtcbiAgbGV0IGNvdW50ID0gMDtcbiAgZm9yIChjb25zdCBoIG9mIGxpbmUpIHtcbiAgICBpZiAoaCA+IG1heEgpIHtcbiAgICAgIG1heEggPSBoO1xuICAgICAgY291bnQrKztcbiAgICB9XG4gIH1cbiAgcmV0dXJuIGNvdW50O1xufVxuXG5mdW5jdGlvbiBidWlsZFNreXNjcmFwZXJDbHVlcyhcbiAgc29sdXRpb246IG51bWJlcltdW10sXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZCxcbiAgc3RhZ2U6IG51bWJlclxuKTogU2t5c2NyYXBlckNsdWVzIHtcbiAgY29uc3QgbiA9IHNvbHV0aW9uLmxlbmd0aDtcbiAgY29uc3QgdG9wOiBudW1iZXJbXSA9IFtdO1xuICBjb25zdCBib3R0b206IG51bWJlcltdID0gW107XG4gIGNvbnN0IGxlZnQ6IG51bWJlcltdID0gW107XG4gIGNvbnN0IHJpZ2h0OiBudW1iZXJbXSA9IFtdO1xuXG4gIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgY29uc3QgY29sID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogbiB9LCAoXywgcikgPT4gc29sdXRpb25bcl1bY10pO1xuICAgIHRvcC5wdXNoKGNvdW50VmlzaWJsZVNreXNjcmFwZXJzKGNvbCkpO1xuICAgIGJvdHRvbS5wdXNoKGNvdW50VmlzaWJsZVNreXNjcmFwZXJzKGNvbC5zbGljZSgpLnJldmVyc2UoKSkpO1xuICB9XG4gIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSB7XG4gICAgY29uc3Qgcm93ID0gc29sdXRpb25bcl07XG4gICAgbGVmdC5wdXNoKGNvdW50VmlzaWJsZVNreXNjcmFwZXJzKHJvdykpO1xuICAgIHJpZ2h0LnB1c2goY291bnRWaXNpYmxlU2t5c2NyYXBlcnMocm93LnNsaWNlKCkucmV2ZXJzZSgpKSk7XG4gIH1cblxuICAvLyBNYXNrIG91dGVyIGNsdWVzIHByb2dyZXNzaXZlbHkgcGVyIGRpZmZpY3VsdHkgYmFuZFxuICBjb25zdCBoaWRlQmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgIGVhc3k6IFswLCAyXSxcbiAgICBtZWRpdW06IFszLCA1XSxcbiAgICBoYXJkOiBbNiwgOF0sXG4gICAgZXhwZXJ0OiBbOSwgMTJdLFxuICB9O1xuICBjb25zdCBbc3RhcnRILCBlbmRIXSA9IGhpZGVCYW5kc1tkaWZmaWN1bHR5XTtcbiAgY29uc3QgaGlkZUNvdW50ID0gTWF0aC5yb3VuZChsZXJwQmFuZChzdGFydEgsIGVuZEgsIHN0YWdlKSk7XG4gIGNvbnN0IHNsb3RzOiBBcnJheTx7IGFycjogbnVtYmVyW107IGlkeDogbnVtYmVyIH0+ID0gW107XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgbjsgaSsrKSB7XG4gICAgc2xvdHMucHVzaCh7IGFycjogdG9wLCBpZHg6IGkgfSwgeyBhcnI6IGJvdHRvbSwgaWR4OiBpIH0sIHsgYXJyOiBsZWZ0LCBpZHg6IGkgfSwgeyBhcnI6IHJpZ2h0LCBpZHg6IGkgfSk7XG4gIH1cbiAgc2h1ZmZsZShzbG90cyk7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgTWF0aC5taW4oaGlkZUNvdW50LCBzbG90cy5sZW5ndGgpOyBpKyspIHtcbiAgICBzbG90c1tpXS5hcnJbc2xvdHNbaV0uaWR4XSA9IDA7XG4gIH1cblxuICByZXR1cm4geyB0b3AsIGJvdHRvbSwgbGVmdCwgcmlnaHQgfTtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZXMgNi4uOSBub24tb3ZlcmxhcHBpbmcgQXJyb3cgY2x1ZXMgd2hlcmUgc3VtKHNoYWZ0KSA9PT0gYnVsYi5cbiAqL1xuZnVuY3Rpb24gZ2VuZXJhdGVBcnJvd0NsdWVzKHNvbHV0aW9uOiBudW1iZXJbXVtdKTogQXJyb3dDbHVlW10ge1xuICBjb25zdCBuID0gc29sdXRpb24ubGVuZ3RoO1xuICBjb25zdCB1c2VkID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogbiB9LCAoKSA9PiBuZXcgQXJyYXk8Ym9vbGVhbj4obikuZmlsbChmYWxzZSkpO1xuICBjb25zdCBhcnJvd3M6IEFycm93Q2x1ZVtdID0gW107XG4gIGNvbnN0IGRpcnM4ID0gW1xuICAgIFstMSwgMF0sIFsxLCAwXSwgWzAsIC0xXSwgWzAsIDFdLFxuICAgIFstMSwgLTFdLCBbLTEsIDFdLCBbMSwgLTFdLCBbMSwgMV0sXG4gIF07XG5cbiAgY29uc3QgYnVsYnM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBuOyBjKyspIHtcbiAgICAgIGlmIChzb2x1dGlvbltyXVtjXSA+PSA0KSBidWxicy5wdXNoKFtyLCBjXSk7XG4gICAgfVxuICB9XG4gIHNodWZmbGUoYnVsYnMpO1xuXG4gIGZvciAoY29uc3QgW2JyLCBiY10gb2YgYnVsYnMpIHtcbiAgICBpZiAoYXJyb3dzLmxlbmd0aCA+PSA4KSBicmVhaztcbiAgICBpZiAodXNlZFticl1bYmNdKSBjb250aW51ZTtcbiAgICBjb25zdCB0YXJnZXQgPSBzb2x1dGlvblticl1bYmNdO1xuXG4gICAgLy8gVHJ5IHRvIGZpbmQgYSBjb25uZWN0ZWQgMi1jZWxsIG9yIDMtY2VsbCBzaGFmdCBzdW1taW5nIHRvIHRhcmdldFxuICAgIGxldCBiZXN0U2hhZnQ6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+IHwgbnVsbCA9IG51bGw7XG4gICAgY29uc3QgZDEgPSBzaHVmZmxlKGRpcnM4LnNsaWNlKCkpO1xuICAgIG91dGVyOiBmb3IgKGNvbnN0IFtkcjEsIGRjMV0gb2YgZDEpIHtcbiAgICAgIGNvbnN0IHIxID0gYnIgKyBkcjE7XG4gICAgICBjb25zdCBjMSA9IGJjICsgZGMxO1xuICAgICAgaWYgKHIxIDwgMCB8fCByMSA+PSBuIHx8IGMxIDwgMCB8fCBjMSA+PSBuIHx8IHVzZWRbcjFdW2MxXSkgY29udGludWU7XG4gICAgICBjb25zdCB2MSA9IHNvbHV0aW9uW3IxXVtjMV07XG4gICAgICBpZiAodjEgPj0gdGFyZ2V0KSBjb250aW51ZTtcblxuICAgICAgY29uc3QgZDIgPSBzaHVmZmxlKGRpcnM4LnNsaWNlKCkpO1xuICAgICAgZm9yIChjb25zdCBbZHIyLCBkYzJdIG9mIGQyKSB7XG4gICAgICAgIGNvbnN0IHIyID0gcjEgKyBkcjI7XG4gICAgICAgIGNvbnN0IGMyID0gYzEgKyBkYzI7XG4gICAgICAgIGlmIChcbiAgICAgICAgICByMiA8IDAgfHwgcjIgPj0gbiB8fCBjMiA8IDAgfHwgYzIgPj0gbiB8fFxuICAgICAgICAgIHVzZWRbcjJdW2MyXSB8fCAocjIgPT09IGJyICYmIGMyID09PSBiYylcbiAgICAgICAgKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgdjIgPSBzb2x1dGlvbltyMl1bYzJdO1xuICAgICAgICBpZiAodjEgKyB2MiA9PT0gdGFyZ2V0KSB7XG4gICAgICAgICAgYmVzdFNoYWZ0ID0gW1tyMSwgYzFdLCBbcjIsIGMyXV07XG4gICAgICAgICAgYnJlYWsgb3V0ZXI7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHYxICsgdjIgPCB0YXJnZXQpIHtcbiAgICAgICAgICBmb3IgKGNvbnN0IFtkcjMsIGRjM10gb2YgZGlyczgpIHtcbiAgICAgICAgICAgIGNvbnN0IHIzID0gcjIgKyBkcjM7XG4gICAgICAgICAgICBjb25zdCBjMyA9IGMyICsgZGMzO1xuICAgICAgICAgICAgaWYgKFxuICAgICAgICAgICAgICByMyA8IDAgfHwgcjMgPj0gbiB8fCBjMyA8IDAgfHwgYzMgPj0gbiB8fFxuICAgICAgICAgICAgICB1c2VkW3IzXVtjM10gfHxcbiAgICAgICAgICAgICAgKHIzID09PSBiciAmJiBjMyA9PT0gYmMpIHx8XG4gICAgICAgICAgICAgIChyMyA9PT0gcjEgJiYgYzMgPT09IGMxKVxuICAgICAgICAgICAgKSBjb250aW51ZTtcbiAgICAgICAgICAgIGlmICh2MSArIHYyICsgc29sdXRpb25bcjNdW2MzXSA9PT0gdGFyZ2V0KSB7XG4gICAgICAgICAgICAgIGJlc3RTaGFmdCA9IFtbcjEsIGMxXSwgW3IyLCBjMl0sIFtyMywgYzNdXTtcbiAgICAgICAgICAgICAgYnJlYWsgb3V0ZXI7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKGJlc3RTaGFmdCkge1xuICAgICAgdXNlZFticl1bYmNdID0gdHJ1ZTtcbiAgICAgIGZvciAoY29uc3QgW3NyLCBzY10gb2YgYmVzdFNoYWZ0KSB1c2VkW3NyXVtzY10gPSB0cnVlO1xuICAgICAgYXJyb3dzLnB1c2goeyBidWxiOiBbYnIsIGJjXSwgc2hhZnQ6IGJlc3RTaGFmdCB9KTtcbiAgICB9XG4gIH1cblxuICByZXR1cm4gYXJyb3dzO1xufVxuXG4vKipcbiAqIFJldHVybnMgc3RyaWN0bHkgbm9uLW92ZXJsYXBwaW5nIFtzdGFydFJhdGlvLCBlbmRSYXRpb10gY2x1ZSBiYW5kcyBmb3IgZXZlcnkgdmFyaWFudCxcbiAqIGdyaWQgc2l6ZSwgYW5kIGRpZmZpY3VsdHkgdGllciBzbyBFYXN5IDwgTWVkaXVtIDwgSGFyZCA8IEV4cGVydCBhbHdheXMgaG9sZHMuXG4gKi9cbmZ1bmN0aW9uIGdldENsdWVSYXRpb0JhbmQoXG4gIHNpemU6IEdyaWRTaXplLFxuICB2YXJpYW50OiBWYXJpYW50SWQsXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZFxuKTogW251bWJlciwgbnVtYmVyXSB7XG4gIGlmIChzaXplID09PSA0KSB7XG4gICAgY29uc3QgYmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgICAgZWFzeTogWzAuNjI1LCAwLjUyXSxcbiAgICAgIG1lZGl1bTogWzAuNDksIDAuNDFdLFxuICAgICAgaGFyZDogWzAuMzgsIDAuMzFdLFxuICAgICAgZXhwZXJ0OiBbMC4yOSwgMC4yNV0sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgaWYgKHNpemUgPT09IDYpIHtcbiAgICBpZiAodmFyaWFudCA9PT0gJ3NreXNjcmFwZXInKSB7XG4gICAgICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgICAgIGVhc3k6IFswLjQ2LCAwLjM4XSxcbiAgICAgICAgbWVkaXVtOiBbMC4zNSwgMC4yOF0sXG4gICAgICAgIGhhcmQ6IFswLjI2LCAwLjE5XSxcbiAgICAgICAgZXhwZXJ0OiBbMC4xNywgMC4xMV0sXG4gICAgICB9O1xuICAgICAgcmV0dXJuIGJhbmRzW2RpZmZpY3VsdHldO1xuICAgIH1cbiAgICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgICBlYXN5OiBbMC41OCwgMC41MF0sXG4gICAgICBtZWRpdW06IFswLjQ3LCAwLjM5XSxcbiAgICAgIGhhcmQ6IFswLjM2LCAwLjMwXSxcbiAgICAgIGV4cGVydDogWzAuMjcsIDAuMjJdLFxuICAgIH07XG4gICAgcmV0dXJuIGJhbmRzW2RpZmZpY3VsdHldO1xuICB9XG4gIGlmIChzaXplID09PSAxMikge1xuICAgIGNvbnN0IGJhbmRzOiBSZWNvcmQ8RGlmZmljdWx0eUlkLCBbbnVtYmVyLCBudW1iZXJdPiA9IHtcbiAgICAgIGVhc3k6IFswLjY0LCAwLjU2XSxcbiAgICAgIG1lZGl1bTogWzAuNTQsIDAuNDZdLFxuICAgICAgaGFyZDogWzAuNDQsIDAuMzhdLFxuICAgICAgZXhwZXJ0OiBbMC4zNSwgMC4yOV0sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgaWYgKHNpemUgPT09IDE2KSB7XG4gICAgY29uc3QgYmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgICAgZWFzeTogWzAuNjgsIDAuNjBdLFxuICAgICAgbWVkaXVtOiBbMC41OCwgMC41MV0sXG4gICAgICBoYXJkOiBbMC40OSwgMC40Ml0sXG4gICAgICBleHBlcnQ6IFswLjQwLCAwLjM0XSxcbiAgICB9O1xuICAgIHJldHVybiBiYW5kc1tkaWZmaWN1bHR5XTtcbiAgfVxuICBpZiAodmFyaWFudCA9PT0gJ2tpbGxlcicpIHtcbiAgICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgICBlYXN5OiBbMC4zNiwgMC4yOF0sXG4gICAgICBtZWRpdW06IFswLjI0LCAwLjE2XSxcbiAgICAgIGhhcmQ6IFswLjE0LCAwLjA4XSxcbiAgICAgIGV4cGVydDogWzAuMDYsIDAuMF0sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgaWYgKHZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScpIHtcbiAgICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgICBlYXN5OiBbMC40NiwgMC4zOF0sXG4gICAgICBtZWRpdW06IFswLjM1LCAwLjI4XSxcbiAgICAgIGhhcmQ6IFswLjI2LCAwLjIwXSxcbiAgICAgIGV4cGVydDogWzAuMTgsIDAuMTJdLFxuICAgIH07XG4gICAgcmV0dXJuIGJhbmRzW2RpZmZpY3VsdHldO1xuICB9XG4gIGlmICh2YXJpYW50ID09PSAnbm9uY29uc2VjdXRpdmUnIHx8IHZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgY29uc3QgYmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgICAgZWFzeTogWzAuNDgsIDAuNDBdLFxuICAgICAgbWVkaXVtOiBbMC4zOCwgMC4zMV0sXG4gICAgICBoYXJkOiBbMC4yOSwgMC4yM10sXG4gICAgICBleHBlcnQ6IFswLjIxLCAwLjE1XSxcbiAgICB9O1xuICAgIHJldHVybiBiYW5kc1tkaWZmaWN1bHR5XTtcbiAgfVxuICBpZiAodmFyaWFudCA9PT0gJ2Fycm93Jykge1xuICAgIGNvbnN0IGJhbmRzOiBSZWNvcmQ8RGlmZmljdWx0eUlkLCBbbnVtYmVyLCBudW1iZXJdPiA9IHtcbiAgICAgIGVhc3k6IFswLjUwLCAwLjQyXSxcbiAgICAgIG1lZGl1bTogWzAuNDAsIDAuMzNdLFxuICAgICAgaGFyZDogWzAuMzEsIDAuMjVdLFxuICAgICAgZXhwZXJ0OiBbMC4yMywgMC4xN10sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgaWYgKHZhcmlhbnQgPT09ICdvZGRldmVuJykge1xuICAgIGNvbnN0IGJhbmRzOiBSZWNvcmQ8RGlmZmljdWx0eUlkLCBbbnVtYmVyLCBudW1iZXJdPiA9IHtcbiAgICAgIGVhc3k6IFswLjUyLCAwLjQ0XSxcbiAgICAgIG1lZGl1bTogWzAuNDIsIDAuMzVdLFxuICAgICAgaGFyZDogWzAuMzMsIDAuMjddLFxuICAgICAgZXhwZXJ0OiBbMC4yNSwgMC4xOV0sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgLy8gQ2xhc3NpYyA5eDksIERpYWdvbmFsIDl4OSwgSmlnc2F3IDl4OVxuICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgZWFzeTogWzAuNTgsIDAuNDhdLFxuICAgIG1lZGl1bTogWzAuNDYsIDAuMzhdLFxuICAgIGhhcmQ6IFswLjM2LCAwLjMwXSxcbiAgICBleHBlcnQ6IFswLjI4LCAwLjIyXSxcbiAgfTtcbiAgcmV0dXJuIGJhbmRzW2RpZmZpY3VsdHldO1xufVxuXG5mdW5jdGlvbiBjYXJ2ZUNsdWVzKFxuICBzb2x1dGlvbjogbnVtYmVyW11bXSxcbiAgc2l6ZTogR3JpZFNpemUsXG4gIGJveFJvd3M6IG51bWJlcixcbiAgYm94Q29sczogbnVtYmVyLFxuICB2YXJpYW50OiBWYXJpYW50SWQsXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZCxcbiAgc3RhZ2U6IG51bWJlcixcbiAgZXh0cmE6IHtcbiAgICByZWdpb25NYXA/OiBudW1iZXJbXVtdO1xuICAgIGNvbnNlY3V0aXZlSD86IGJvb2xlYW5bXVtdO1xuICAgIGNvbnNlY3V0aXZlVj86IGJvb2xlYW5bXVtdO1xuICB9ID0ge31cbik6IHsgZ2l2ZW5zOiBudW1iZXJbXVtdOyByYXRpbmc6IG51bWJlciB9IHtcbiAgY29uc3QgdG90YWxDZWxscyA9IHNpemUgKiBzaXplO1xuICBjb25zdCBbc3RhcnRSYXRpbywgZW5kUmF0aW9dID0gZ2V0Q2x1ZVJhdGlvQmFuZChzaXplLCB2YXJpYW50LCBkaWZmaWN1bHR5KTtcbiAgY29uc3QgcHJvZ3Jlc3MgPSBjb21wdXRlU3RhZ2VQcm9ncmVzcyhzdGFnZSk7XG4gIGNvbnN0IHJhdGlvID0gc3RhcnRSYXRpbyArIChlbmRSYXRpbyAtIHN0YXJ0UmF0aW8pICogcHJvZ3Jlc3M7XG4gIGNvbnN0IG1pbkNsdWVzID0gdmFyaWFudCA9PT0gJ2tpbGxlcicgPyAoZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyAwIDogNikgOiBzaXplO1xuICBjb25zdCB0YXJnZXRDbHVlcyA9IE1hdGgubWF4KG1pbkNsdWVzLCBNYXRoLnJvdW5kKHRvdGFsQ2VsbHMgKiByYXRpbykpO1xuICBjb25zdCB0YXJnZXRCbGFua3MgPSB0b3RhbENlbGxzIC0gdGFyZ2V0Q2x1ZXM7XG5cbiAgaWYgKHNpemUgPiA5KSB7XG4gICAgY29uc3QgZ2l2ZW5zID0gY2xvbmVHcmlkKHNvbHV0aW9uKTtcbiAgICBjb25zdCBjb29yZHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSBjb29yZHMucHVzaChbciwgY10pO1xuICAgIH1cbiAgICBzaHVmZmxlKGNvb3Jkcyk7XG5cbiAgICBjb25zdCByb3dDbHVlcyA9IG5ldyBJbnQzMkFycmF5KHNpemUpLmZpbGwoc2l6ZSk7XG4gICAgY29uc3QgY29sQ2x1ZXMgPSBuZXcgSW50MzJBcnJheShzaXplKS5maWxsKHNpemUpO1xuICAgIGNvbnN0IGJveENsdWVzID0gbmV3IEludDMyQXJyYXkoc2l6ZSkuZmlsbChzaXplKTtcbiAgICBjb25zdCBzdGFja3NQZXJSb3cgPSBzaXplIC8gYm94Q29scztcbiAgICBjb25zdCBtaW5GYWN0b3IgPSBkaWZmaWN1bHR5ID09PSAnZXhwZXJ0JyA/IDAuNSA6IDAuNjU7XG4gICAgY29uc3QgbWluUGVyVW5pdCA9IE1hdGgubWF4KDIsIE1hdGguZmxvb3Ioc2l6ZSAqIHJhdGlvICogbWluRmFjdG9yKSk7XG4gICAgbGV0IGJsYW5rcyA9IDA7XG5cbiAgICBmb3IgKGNvbnN0IFtyLCBjXSBvZiBjb29yZHMpIHtcbiAgICAgIGlmIChibGFua3MgPj0gdGFyZ2V0QmxhbmtzKSBicmVhaztcbiAgICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKHIgLyBib3hSb3dzKSAqIHN0YWNrc1BlclJvdyArIE1hdGguZmxvb3IoYyAvIGJveENvbHMpO1xuICAgICAgaWYgKFxuICAgICAgICByb3dDbHVlc1tyXSA8PSBtaW5QZXJVbml0IHx8XG4gICAgICAgIGNvbENsdWVzW2NdIDw9IG1pblBlclVuaXQgfHxcbiAgICAgICAgYm94Q2x1ZXNbYl0gPD0gbWluUGVyVW5pdFxuICAgICAgKSB7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuICAgICAgZ2l2ZW5zW3JdW2NdID0gMDtcbiAgICAgIHJvd0NsdWVzW3JdLS07XG4gICAgICBjb2xDbHVlc1tjXS0tO1xuICAgICAgYm94Q2x1ZXNbYl0tLTtcbiAgICAgIGJsYW5rcysrO1xuICAgIH1cbiAgICBjb25zdCByYXRpbmcgPSBNYXRoLnJvdW5kKGJsYW5rcyAqIDIgKyBwcm9ncmVzcyAqIDUwKTtcbiAgICByZXR1cm4geyBnaXZlbnMsIHJhdGluZyB9O1xuICB9XG5cbiAgLy8gS2lsbGVyIGNhZ2VzIHByb3ZpZGUgc3Ryb25nIHN1bSBjb25zdHJhaW50czsgY2FydmUgZGlyZWN0bHkgdG8gdGFyZ2V0QmxhbmtzXG4gIGlmICh2YXJpYW50ID09PSAna2lsbGVyJykge1xuICAgIGNvbnN0IGdpdmVucyA9IGNsb25lR3JpZChzb2x1dGlvbik7XG4gICAgY29uc3QgY29vcmRzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykgY29vcmRzLnB1c2goW3IsIGNdKTtcbiAgICB9XG4gICAgc2h1ZmZsZShjb29yZHMpO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgTWF0aC5taW4odGFyZ2V0QmxhbmtzLCBjb29yZHMubGVuZ3RoKTsgaSsrKSB7XG4gICAgICBjb25zdCBbciwgY10gPSBjb29yZHNbaV07XG4gICAgICBnaXZlbnNbcl1bY10gPSAwO1xuICAgIH1cbiAgICBjb25zdCByYXRpbmcgPSBNYXRoLnJvdW5kKHRhcmdldEJsYW5rcyAqIDQgKyAoZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyAxMjAgOiAwKSArIHByb2dyZXNzICogNDUpO1xuICAgIHJldHVybiB7IGdpdmVucywgcmF0aW5nIH07XG4gIH1cblxuICBjb25zdCBzb2x2ZXJCYXNlT3B0czogT21pdDxTb2x2ZXJPcHRpb25zLCAnbGltaXQnIHwgJ25vZGVCdWRnZXQnPiA9IHtcbiAgICBzaXplLFxuICAgIGJveFJvd3MsXG4gICAgYm94Q29scyxcbiAgICBkaWFnb25hbDogdmFyaWFudCA9PT0gJ2RpYWdvbmFsJyxcbiAgICB3aW5kb3c6IHZhcmlhbnQgPT09ICd3aW5kb3cnLFxuICAgIG5vbkNvbnNlY3V0aXZlOiB2YXJpYW50ID09PSAnbm9uY29uc2VjdXRpdmUnLFxuICAgIHJlZ2lvbk1hcDogZXh0cmEucmVnaW9uTWFwLFxuICAgIGNvbnNlY3V0aXZlSDogZXh0cmEuY29uc2VjdXRpdmVILFxuICAgIGNvbnNlY3V0aXZlVjogZXh0cmEuY29uc2VjdXRpdmVWLFxuICB9O1xuXG4gIGNvbnN0IG5vZGVCdWRnZXQgPVxuICAgIHNpemUgPT09IDlcbiAgICAgID8gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCdcbiAgICAgICAgPyA0MDAwXG4gICAgICAgIDogZGlmZmljdWx0eSA9PT0gJ2hhcmQnXG4gICAgICAgICAgPyAyNDAwXG4gICAgICAgICAgOiBkaWZmaWN1bHR5ID09PSAnbWVkaXVtJ1xuICAgICAgICAgICAgPyAxNjAwXG4gICAgICAgICAgICA6IDEyMDBcbiAgICAgIDogZGlmZmljdWx0eSA9PT0gJ2V4cGVydCdcbiAgICAgICAgPyAxNjAwXG4gICAgICAgIDogOTAwO1xuXG4gIC8vIFRhcmdldCBsb2dpY2FsIGRlZHVjdGlvbiByYXRpbmcgYmFuZHMgKHNjYWxlZCB0byA5eDksIHByb3BvcnRpb25hbGx5IHNjYWxlZCBmb3IgNHg0LzZ4NilcbiAgY29uc3Qgc2l6ZVNjYWxlID0gdG90YWxDZWxscyAvIDgxO1xuICBjb25zdCByYXRpbmdCYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgZWFzeTogWzc1ICogc2l6ZVNjYWxlLCAxMTggKiBzaXplU2NhbGVdLFxuICAgIG1lZGl1bTogWzEzMCAqIHNpemVTY2FsZSwgMjAwICogc2l6ZVNjYWxlXSxcbiAgICBoYXJkOiBbMjE1ICogc2l6ZVNjYWxlLCAzNDAgKiBzaXplU2NhbGVdLFxuICAgIGV4cGVydDogWzM4MCAqIHNpemVTY2FsZSwgNjgwICogc2l6ZVNjYWxlXSxcbiAgfTtcbiAgY29uc3QgW21pblJhdGluZywgbWF4UmF0aW5nXSA9IHJhdGluZ0JhbmRzW2RpZmZpY3VsdHldO1xuICBjb25zdCB0YXJnZXRSYXRpbmcgPSBtaW5SYXRpbmcgKyAobWF4UmF0aW5nIC0gbWluUmF0aW5nKSAqIHByb2dyZXNzO1xuXG4gIGNvbnN0IG1heEF0dGVtcHRzID1cbiAgICBkaWZmaWN1bHR5ID09PSAnZXhwZXJ0J1xuICAgICAgPyA2XG4gICAgICA6IGRpZmZpY3VsdHkgPT09ICdoYXJkJ1xuICAgICAgICA/IDNcbiAgICAgICAgOiBkaWZmaWN1bHR5ID09PSAnbWVkaXVtJ1xuICAgICAgICAgID8gMlxuICAgICAgICAgIDogMjtcbiAgY29uc3QgdGltZUJ1ZGdldE1zID0gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyA5MCA6IGRpZmZpY3VsdHkgPT09ICdoYXJkJyA/IDQ1IDogMjU7XG4gIGNvbnN0IHQwID0gdHlwZW9mIHBlcmZvcm1hbmNlICE9PSAndW5kZWZpbmVkJyA/IHBlcmZvcm1hbmNlLm5vdygpIDogRGF0ZS5ub3coKTtcblxuICBsZXQgYmVzdEdpdmVuczogbnVtYmVyW11bXSB8IG51bGwgPSBudWxsO1xuICBsZXQgYmVzdE1ldHJpY3M6IERpZmZpY3VsdHlNZXRyaWNzIHwgbnVsbCA9IG51bGw7XG4gIGxldCBiZXN0U2NvcmUgPSAtSW5maW5pdHk7XG5cbiAgZm9yIChsZXQgYXR0ZW1wdCA9IDA7IGF0dGVtcHQgPCBtYXhBdHRlbXB0czsgYXR0ZW1wdCsrKSB7XG4gICAgaWYgKGF0dGVtcHQgPiAwKSB7XG4gICAgICBjb25zdCBlbGFwc2VkID0gKHR5cGVvZiBwZXJmb3JtYW5jZSAhPT0gJ3VuZGVmaW5lZCcgPyBwZXJmb3JtYW5jZS5ub3coKSA6IERhdGUubm93KCkpIC0gdDA7XG4gICAgICBpZiAoZWxhcHNlZCA+IHRpbWVCdWRnZXRNcykgYnJlYWs7XG4gICAgfVxuXG4gICAgY29uc3QgZ2l2ZW5zID0gY2xvbmVHcmlkKHNvbHV0aW9uKTtcbiAgICBjb25zdCBjb29yZHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSBjb29yZHMucHVzaChbciwgY10pO1xuICAgIH1cbiAgICBzaHVmZmxlKGNvb3Jkcyk7XG5cbiAgICBsZXQgYmxhbmtzID0gMDtcbiAgICBmb3IgKGNvbnN0IFtyLCBjXSBvZiBjb29yZHMpIHtcbiAgICAgIGlmIChibGFua3MgPj0gdGFyZ2V0QmxhbmtzKSBicmVhaztcbiAgICAgIGNvbnN0IGJhY2t1cCA9IGdpdmVuc1tyXVtjXTtcbiAgICAgIGdpdmVuc1tyXVtjXSA9IDA7XG5cbiAgICAgIGNvbnN0IGNvdW50ID0gY291bnRTb2x1dGlvbnNCb3VuZGVkKGNsb25lR3JpZChnaXZlbnMpLCB7XG4gICAgICAgIC4uLnNvbHZlckJhc2VPcHRzLFxuICAgICAgICBsaW1pdDogMixcbiAgICAgICAgbm9kZUJ1ZGdldCxcbiAgICAgIH0pO1xuICAgICAgaWYgKGNvdW50ID09PSAxKSB7XG4gICAgICAgIGJsYW5rcysrO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgZ2l2ZW5zW3JdW2NdID0gYmFja3VwO1xuICAgICAgfVxuICAgIH1cblxuICAgIGNvbnN0IG1ldHJpY3MgPSByYXRlQm9hcmREaWZmaWN1bHR5KGdpdmVucywgc29sdmVyQmFzZU9wdHMpO1xuXG4gICAgLy8gU2NvcmUgY2FuZGlkYXRlIHF1YWxpdHkgZm9yIHRoZSByZXF1ZXN0ZWQgZGlmZmljdWx0eSAmIHN0YWdlXG4gICAgbGV0IGNhbmRpZGF0ZVNjb3JlOiBudW1iZXI7XG4gICAgaWYgKGRpZmZpY3VsdHkgPT09ICdleHBlcnQnKSB7XG4gICAgICAvLyBFeHBlcnQ6IHByaW9yaXRpemUgZ2VudWluZWx5IGhhcmQgcHV6emxlcyAodW5zb2x2ZWRBZnRlclNpbmdsZXMgPiAwKSBhbmQgaGlnaCBkZWR1Y3Rpb24gcmF0aW5nXG4gICAgICAvLyBtYXRjaGluZyBvciBleGNlZWRpbmcgdGhlIHN0YWdlIHRhcmdldC5cbiAgICAgIGNvbnN0IGFkdmFuY2VkQm9udXMgPSBtZXRyaWNzLnVuc29sdmVkQWZ0ZXJTaW5nbGVzID4gMCA/IDUwMCA6IDA7XG4gICAgICBjb25zdCBibGFua1Njb3JlID0gbWV0cmljcy5ibGFua3MgKiAxMjtcbiAgICAgIGNvbnN0IHJhdGluZ0ZpdCA9IC1NYXRoLmFicyhtZXRyaWNzLnJhdGluZyAtIHRhcmdldFJhdGluZykgKiAwLjYgKyBNYXRoLm1pbihtZXRyaWNzLnJhdGluZywgbWF4UmF0aW5nICogMS40KSAqIDAuNTtcbiAgICAgIGNhbmRpZGF0ZVNjb3JlID0gYWR2YW5jZWRCb251cyArIGJsYW5rU2NvcmUgKyByYXRpbmdGaXQ7XG4gICAgfSBlbHNlIHtcbiAgICAgIC8vIEVhc3kgLyBNZWRpdW0gLyBIYXJkOiBzdGF5IHRpZ2h0bHkgaW5zaWRlIHRoZSBsZXZlbCdzIGJhbmQgYW5kIHRyYWNrIHRhcmdldFJhdGluZyBmb3IgdGhpcyBzdGFnZVxuICAgICAgY29uc3QgYmFuZFBlbmFsdHkgPVxuICAgICAgICBtZXRyaWNzLnJhdGluZyA8IG1pblJhdGluZyAqIDAuODVcbiAgICAgICAgICA/IChtaW5SYXRpbmcgKiAwLjg1IC0gbWV0cmljcy5yYXRpbmcpICogMlxuICAgICAgICAgIDogbWV0cmljcy5yYXRpbmcgPiBtYXhSYXRpbmcgKiAxLjE1XG4gICAgICAgICAgICA/IChtZXRyaWNzLnJhdGluZyAtIG1heFJhdGluZyAqIDEuMTUpICogMi41XG4gICAgICAgICAgICA6IDA7XG4gICAgICBjb25zdCBibGFua0RpZmYgPSBNYXRoLmFicyhtZXRyaWNzLmJsYW5rcyAtIHRhcmdldEJsYW5rcykgKiAxMDtcbiAgICAgIGNvbnN0IHJhdGluZ0RpZmYgPSBNYXRoLmFicyhtZXRyaWNzLnJhdGluZyAtIHRhcmdldFJhdGluZyk7XG4gICAgICBjYW5kaWRhdGVTY29yZSA9IC1iYW5kUGVuYWx0eSAtIGJsYW5rRGlmZiAtIHJhdGluZ0RpZmY7XG4gICAgfVxuXG4gICAgaWYgKGNhbmRpZGF0ZVNjb3JlID4gYmVzdFNjb3JlKSB7XG4gICAgICBiZXN0U2NvcmUgPSBjYW5kaWRhdGVTY29yZTtcbiAgICAgIGJlc3RHaXZlbnMgPSBnaXZlbnM7XG4gICAgICBiZXN0TWV0cmljcyA9IG1ldHJpY3M7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBnaXZlbnM6IGJlc3RHaXZlbnMgPz8gY2xvbmVHcmlkKHNvbHV0aW9uKSxcbiAgICByYXRpbmc6IGJlc3RNZXRyaWNzPy5yYXRpbmcgPz8gTWF0aC5yb3VuZCh0YXJnZXRSYXRpbmcpLFxuICB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2VuZXJhdGVQdXp6bGUoXG4gIHZhcmlhbnQ6IFZhcmlhbnRJZCxcbiAgcmVxdWVzdGVkU2l6ZTogR3JpZFNpemUsXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZCxcbiAgc3RhZ2UgPSAxXG4pOiBQdXp6bGVEYXRhIHtcbiAgY29uc3Qgc2FmZVN0YWdlID0gTWF0aC5tYXgoMSwgTWF0aC5mbG9vcihzdGFnZSkpO1xuICBpZiAodmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgcmV0dXJuIGdlbmVyYXRlU2FtdXJhaVB1enpsZShkaWZmaWN1bHR5LCBzYWZlU3RhZ2UpO1xuICB9XG4gIGlmICh2YXJpYW50ID09PSAnY3ViZW5ldCcpIHtcbiAgICByZXR1cm4gZ2VuZXJhdGVDdWJlTmV0UHV6emxlKGRpZmZpY3VsdHksIHNhZmVTdGFnZSk7XG4gIH1cblxuICBjb25zdCBzaXplOiBHcmlkU2l6ZSA9XG4gICAgdmFyaWFudCA9PT0gJ2NsYXNzaWMnXG4gICAgICA/IHJlcXVlc3RlZFNpemVcbiAgICAgIDogdmFyaWFudCA9PT0gJ3NreXNjcmFwZXInXG4gICAgICAgID8gNlxuICAgICAgICA6IDk7XG4gIGNvbnN0IHNpemVDZmcgPSBnZXRHcmlkU2l6ZUNvbmZpZyhzaXplKTtcbiAgY29uc3QgeyBib3hSb3dzLCBib3hDb2xzIH0gPSBzaXplQ2ZnO1xuXG4gIGxldCBzb2x1dGlvbjogbnVtYmVyW11bXTtcbiAgbGV0IHJlZ2lvbk1hcDogbnVtYmVyW11bXSB8IHVuZGVmaW5lZDtcbiAgbGV0IGNvbnNlY3V0aXZlSDogYm9vbGVhbltdW10gfCB1bmRlZmluZWQ7XG4gIGxldCBjb25zZWN1dGl2ZVY6IGJvb2xlYW5bXVtdIHwgdW5kZWZpbmVkO1xuXG4gIGlmICh2YXJpYW50ID09PSAnZGlhZ29uYWwnKSB7XG4gICAgc29sdXRpb24gPSBnZW5lcmF0ZURpYWdvbmFsOXg5U29sdXRpb24oKTtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnd2luZG93Jykge1xuICAgIHNvbHV0aW9uID0gZ2VuZXJhdGVXaW5kb3c5eDlTb2x1dGlvbigpO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdub25jb25zZWN1dGl2ZScpIHtcbiAgICBzb2x1dGlvbiA9IGdlbmVyYXRlTm9uQ29uc2VjdXRpdmU5eDlTb2x1dGlvbigpO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdqaWdzYXcnKSB7XG4gICAgY29uc3QgcmVzID0gZ2VuZXJhdGVKaWdzYXc5eDkoKTtcbiAgICByZWdpb25NYXAgPSByZXMucmVnaW9uTWFwO1xuICAgIHNvbHV0aW9uID0gcmVzLnNvbHV0aW9uO1xuICB9IGVsc2Uge1xuICAgIHNvbHV0aW9uID0gZ2VuZXJhdGVCYXNlTGF0aW5Cb3hTb2x1dGlvbihzaXplLCBib3hSb3dzLCBib3hDb2xzKTtcbiAgfVxuXG4gIGlmICh2YXJpYW50ID09PSAnY29uc2VjdXRpdmUnKSB7XG4gICAgY29uc3QgbWFya2VycyA9IGJ1aWxkQ29uc2VjdXRpdmVNYXJrZXJzKHNvbHV0aW9uKTtcbiAgICBjb25zZWN1dGl2ZUggPSBtYXJrZXJzLmNvbnNlY3V0aXZlSDtcbiAgICBjb25zZWN1dGl2ZVYgPSBtYXJrZXJzLmNvbnNlY3V0aXZlVjtcbiAgfVxuXG4gIGNvbnN0IHsgZ2l2ZW5zLCByYXRpbmcgfSA9IGNhcnZlQ2x1ZXMoXG4gICAgc29sdXRpb24sXG4gICAgc2l6ZSxcbiAgICBib3hSb3dzLFxuICAgIGJveENvbHMsXG4gICAgdmFyaWFudCxcbiAgICBkaWZmaWN1bHR5LFxuICAgIHNhZmVTdGFnZSxcbiAgICB7IHJlZ2lvbk1hcCwgY29uc2VjdXRpdmVILCBjb25zZWN1dGl2ZVYgfVxuICApO1xuXG4gIGxldCB0b3RhbEJsYW5rcyA9IDA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgIGlmIChnaXZlbnNbcl1bY10gPT09IDApIHRvdGFsQmxhbmtzKys7XG4gICAgfVxuICB9XG5cbiAgY29uc3QgcHV6emxlOiBQdXp6bGVEYXRhID0ge1xuICAgIHZhcmlhbnQsXG4gICAgc2l6ZSxcbiAgICByb3dzOiBzaXplLFxuICAgIGNvbHM6IHNpemUsXG4gICAgbWF4RGlnaXQ6IHNpemUsXG4gICAgYm94Um93cyxcbiAgICBib3hDb2xzLFxuICAgIGRpZmZpY3VsdHksXG4gICAgc29sdXRpb24sXG4gICAgZ2l2ZW5zLFxuICAgIHRvdGFsQmxhbmtzLFxuICAgIHN0YWdlOiBzYWZlU3RhZ2UsXG4gICAgZGlmZmljdWx0eVJhdGluZzogcmF0aW5nLFxuICB9O1xuXG4gIGlmICh2YXJpYW50ID09PSAnb2RkZXZlbicpIHtcbiAgICBwdXp6bGUub2RkRXZlbk1hcCA9IGdlbmVyYXRlT2RkRXZlbk1hcChzb2x1dGlvbiwgZ2l2ZW5zLCBkaWZmaWN1bHR5LCBzYWZlU3RhZ2UpO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdraWxsZXInKSB7XG4gICAgcHV6emxlLmNhZ2VzID0gZ2VuZXJhdGVLaWxsZXJDYWdlcyhzb2x1dGlvbiwgZGlmZmljdWx0eSwgc2FmZVN0YWdlKTtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnamlnc2F3JyAmJiByZWdpb25NYXApIHtcbiAgICBwdXp6bGUucmVnaW9uTWFwID0gcmVnaW9uTWFwO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScgJiYgY29uc2VjdXRpdmVIICYmIGNvbnNlY3V0aXZlVikge1xuICAgIHB1enpsZS5jb25zZWN1dGl2ZUggPSBjb25zZWN1dGl2ZUg7XG4gICAgcHV6emxlLmNvbnNlY3V0aXZlViA9IGNvbnNlY3V0aXZlVjtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnc2t5c2NyYXBlcicpIHtcbiAgICBwdXp6bGUuc2t5c2NyYXBlcnMgPSBidWlsZFNreXNjcmFwZXJDbHVlcyhzb2x1dGlvbiwgZGlmZmljdWx0eSwgc2FmZVN0YWdlKTtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnYXJyb3cnKSB7XG4gICAgcHV6emxlLmFycm93cyA9IGdlbmVyYXRlQXJyb3dDbHVlcyhzb2x1dGlvbik7XG4gIH1cblxuICByZXR1cm4gcHV6emxlO1xufVxuIiwgImltcG9ydCB7IFN1ZG9rdUF1ZGlvIH0gZnJvbSAnLi9hdWRpbyc7XG5pbXBvcnQgeyBCb2FyZENhbnZhcyB9IGZyb20gJy4vYm9hcmRDYW52YXMnO1xuaW1wb3J0IHsgRmlyZXdvcmtzT3ZlcmxheSB9IGZyb20gJy4vZmlyZXdvcmtzJztcbmltcG9ydCB7XG4gIEdsb2JhbExlYWRlcmJvYXJkRXJyb3JSZWFzb24sXG4gIGZldGNoR2xvYmFsTGVhZGVyYm9hcmQsXG4gIHN1Ym1pdEdsb2JhbFNjb3JlLFxufSBmcm9tICcuL2dsb2JhbExlYWRlcmJvYXJkJztcbmltcG9ydCB7XG4gIGZvcm1hdEF1dG9TYXZlZCxcbiAgZm9ybWF0RmVhdHVyZWRNb2RlRGVzYyxcbiAgZm9ybWF0R2FtZXNDbGVhcmVkLFxuICBmb3JtYXRHYW1lc0NvdW50LFxuICBmb3JtYXRTdGFnZSxcbiAgZm9ybWF0U3RhZ2VDb21wYWN0LFxuICBmb3JtYXRWYXJpYW50TW9kZVRhZyxcbiAgZ2V0QnVuZGxlLFxufSBmcm9tICcuL2kxOG4nO1xuaW1wb3J0IHtcbiAgREVGQVVMVF9TRVRUSU5HUyxcbiAgRGlmZmljdWx0eVByb2dyZXNzaW9uLFxuICBhZGRMZWFkZXJib2FyZEVudHJ5LFxuICBjb21wdXRlQ29tcGxldGlvblNjb3JlLFxuICBjb21wdXRlTGl2ZVNjb3JlLFxuICBnZXRPckNyZWF0ZURlZmF1bHROaWNrbmFtZSxcbiAgZ2V0T3JDcmVhdGVQbGF5ZXJJZCxcbiAgbG9hZEJlc3RTY29yZSxcbiAgbG9hZEZlYXR1cmVkTW9kZSxcbiAgbG9hZExlYWRlcmJvYXJkLFxuICBsb2FkTmlja25hbWUsXG4gIGxvYWRQcm9ncmVzc2lvbixcbiAgbG9hZFNldHRpbmdzLFxuICBtYWtlUHJvZ3Jlc3Npb25LZXksXG4gIHJlYWRDYWNoZWRGZWF0dXJlZE1vZGUsXG4gIHJlYWRDYWNoZWRMYW5ndWFnZSxcbiAgcmVhZENhY2hlZE5pY2tuYW1lLFxuICByZWFkQ2FjaGVkUHJvZ3Jlc3Npb24sXG4gIHNhbml0aXplTmlja25hbWUsXG4gIHNhdmVGZWF0dXJlZE1vZGUsXG4gIHNhdmVOaWNrbmFtZSxcbiAgc2F2ZVByb2dyZXNzaW9uLFxuICBzYXZlU2V0dGluZ3MsXG59IGZyb20gJy4vc3RvcmFnZSc7XG5pbXBvcnQgeyBnZW5lcmF0ZVB1enpsZSB9IGZyb20gJy4vc3Vkb2t1L2dlbmVyYXRvcic7XG5pbXBvcnQge1xuICBDVUJFX0ZBQ0VTLFxuICBTQU1VUkFJX1NVQkdSSURTLFxuICBXSU5ET1dfQk9YRVMsXG4gIGdldFBlZXJzLFxuICBnZXRXaW5kb3dJbmRleCxcbiAgaXNBY3RpdmVDZWxsLFxufSBmcm9tICcuL3N1ZG9rdS9ydWxlcyc7XG5pbXBvcnQge1xuICBESUZGSUNVTFRJRVMsXG4gIERpZmZpY3VsdHlJZCxcbiAgRmVhdHVyZWRNb2RlLFxuICBHUklEX1NJWkVTLFxuICBHYW1lU2V0dGluZ3MsXG4gIEdsb2JhbExlYWRlcmJvYXJkRW50cnksXG4gIEdyaWRTaXplLFxuICBMYW5ndWFnZSxcbiAgTGVhZGVyYm9hcmRFbnRyeSxcbiAgTGVhZGVyYm9hcmRUYWIsXG4gIE1vdmVSZWNvcmQsXG4gIFB1enpsZURhdGEsXG4gIFNjb3JlQnJlYWtkb3duLFxuICBTY3JlZW5JZCxcbiAgVkFSSUFOVFMsXG4gIFZhcmlhbnRJZCxcbiAgZGlnaXRUb1N5bWJvbCxcbiAgZm9ybWF0VGltZSxcbiAgZ2V0RGlmZmljdWx0eUNvbmZpZyxcbiAgZ2V0VmFyaWFudENvbmZpZyxcbn0gZnJvbSAnLi90eXBlcyc7XG5cbmZ1bmN0aW9uIGJ5SWQ8VCBleHRlbmRzIEhUTUxFbGVtZW50PihpZDogc3RyaW5nKTogVCB7XG4gIGNvbnN0IGVsID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoaWQpO1xuICBpZiAoIWVsKSB0aHJvdyBuZXcgRXJyb3IoYE1pc3NpbmcgZWxlbWVudCAjJHtpZH1gKTtcbiAgcmV0dXJuIGVsIGFzIFQ7XG59XG5cbmZ1bmN0aW9uIGVzY2FwZUh0bWwocmF3OiBzdHJpbmcpOiBzdHJpbmcge1xuICByZXR1cm4gcmF3XG4gICAgLnJlcGxhY2UoLyYvZywgJyZhbXA7JylcbiAgICAucmVwbGFjZSgvPC9nLCAnJmx0OycpXG4gICAgLnJlcGxhY2UoLz4vZywgJyZndDsnKVxuICAgIC5yZXBsYWNlKC9cIi9nLCAnJnF1b3Q7JylcbiAgICAucmVwbGFjZSgvJy9nLCAnJiMzOTsnKTtcbn1cblxuY2xhc3MgU3Vkb2t1QXBwIHtcbiAgcHJpdmF0ZSBhdWRpbyA9IG5ldyBTdWRva3VBdWRpbygpO1xuICBwcml2YXRlIGJvYXJkQ2FudmFzOiBCb2FyZENhbnZhcztcbiAgcHJpdmF0ZSBmaXJld29ya3M6IEZpcmV3b3Jrc092ZXJsYXk7XG5cbiAgLy8gUGVyc2lzdGVudCBzdGF0ZVxuICBwcml2YXRlIHNldHRpbmdzOiBHYW1lU2V0dGluZ3MgPSB7XG4gICAgLi4uREVGQVVMVF9TRVRUSU5HUyxcbiAgICBsYW5ndWFnZTogcmVhZENhY2hlZExhbmd1YWdlKCksXG4gIH07XG4gIHByaXZhdGUgbGVhZGVyYm9hcmQ6IExlYWRlcmJvYXJkRW50cnlbXSA9IFtdO1xuICBwcml2YXRlIGJlc3RTY29yZSA9IDA7XG4gIHByaXZhdGUgcGxheWVySWQgPSBnZXRPckNyZWF0ZVBsYXllcklkKCk7XG4gIHByaXZhdGUgbmlja25hbWUgPSByZWFkQ2FjaGVkTmlja25hbWUoKTtcbiAgcHJpdmF0ZSBwcm9ncmVzc2lvbjogRGlmZmljdWx0eVByb2dyZXNzaW9uID0gcmVhZENhY2hlZFByb2dyZXNzaW9uKCk7XG4gIHByaXZhdGUgZmVhdHVyZWRNb2RlOiBGZWF0dXJlZE1vZGUgPSByZWFkQ2FjaGVkRmVhdHVyZWRNb2RlKCk7XG4gIHByaXZhdGUgZmVhdHVyZWRNb2RlVG91Y2hlZCA9IGZhbHNlO1xuXG4gIC8vIE5hdmlnYXRpb24gc3RhdGVcbiAgcHJpdmF0ZSBjdXJyZW50U2NyZWVuOiBTY3JlZW5JZCA9ICd0aXRsZSc7XG4gIHByaXZhdGUgcHJldmlvdXNTY3JlZW46IFNjcmVlbklkID0gJ3RpdGxlJztcbiAgcHJpdmF0ZSBzZWxlY3RlZFZhcmlhbnQ6IFZhcmlhbnRJZCA9IHRoaXMuZmVhdHVyZWRNb2RlLnZhcmlhbnQ7XG4gIHByaXZhdGUgc2VsZWN0ZWRTaXplOiBHcmlkU2l6ZSA9IHRoaXMuZmVhdHVyZWRNb2RlLnNpemU7XG4gIHByaXZhdGUgc2VsZWN0ZWREaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWQgPSB0aGlzLmZlYXR1cmVkTW9kZS5kaWZmaWN1bHR5O1xuXG4gIC8vIExlYWRlcmJvYXJkIHN0YXRlIChHbG9iYWwgV29ya2VycyArIEQxICYgTG9jYWwgZmFsbGJhY2spXG4gIHByaXZhdGUgbGJUYWI6IExlYWRlcmJvYXJkVGFiID0gJ2dsb2JhbCc7XG4gIHByaXZhdGUgbGJGaWx0ZXJWYXJpYW50OiBWYXJpYW50SWQgfCAnYWxsJyA9ICdhbGwnO1xuICBwcml2YXRlIGxiR2xvYmFsVmFyaWFudDogVmFyaWFudElkID0gdGhpcy5mZWF0dXJlZE1vZGUudmFyaWFudDtcbiAgcHJpdmF0ZSBnbG9iYWxFbnRyaWVzOiBHbG9iYWxMZWFkZXJib2FyZEVudHJ5W10gPSBbXTtcbiAgcHJpdmF0ZSBnbG9iYWxMb2FkaW5nID0gZmFsc2U7XG4gIHByaXZhdGUgZ2xvYmFsRXJyb3IgPSBmYWxzZTtcbiAgcHJpdmF0ZSBnbG9iYWxFcnJvclJlYXNvbjogR2xvYmFsTGVhZGVyYm9hcmRFcnJvclJlYXNvbiB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIGdsb2JhbEVycm9yRGV0YWlsID0gJyc7XG4gIHByaXZhdGUgZ2xvYmFsRmV0Y2hTZXEgPSAwO1xuICBwcml2YXRlIGdsb2JhbFN5bmNlZEZvclJ1biA9IGZhbHNlO1xuXG4gIC8vIEFjdGl2ZSBwdXp6bGUgc3RhdGVcbiAgcHJpdmF0ZSBwdXp6bGU6IFB1enpsZURhdGEgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSB2YWx1ZXM6IG51bWJlcltdW10gPSBbXTtcbiAgcHJpdmF0ZSBub3RlczogU2V0PG51bWJlcj5bXVtdID0gW107XG4gIHByaXZhdGUgd3JvbmdNYXNrOiBib29sZWFuW11bXSA9IFtdO1xuICBwcml2YXRlIGhpc3Rvcnk6IE1vdmVSZWNvcmRbXSA9IFtdO1xuICBwcml2YXRlIHNlbGVjdGVkUm93ID0gMDtcbiAgcHJpdmF0ZSBzZWxlY3RlZENvbCA9IDA7XG4gIHByaXZhdGUgbm90ZXNNb2RlID0gZmFsc2U7XG4gIHByaXZhdGUgaGludHNMZWZ0ID0gMztcbiAgcHJpdmF0ZSBoaW50c1VzZWQgPSAwO1xuICBwcml2YXRlIG1pc3Rha2VzID0gMDtcbiAgcHJpdmF0ZSBtYXhNaXN0YWtlcyA9IDM7XG4gIHByaXZhdGUgbGl2ZVNjb3JlID0gMDtcbiAgcHJpdmF0ZSBmaW5hbEJyZWFrZG93bjogU2NvcmVCcmVha2Rvd24gfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBzY29yZVNhdmVkRm9yUnVuID0gZmFsc2U7XG4gIHByaXZhdGUgbGFzdFNhdmVkVmFyaWFudFRvdGFsID0gMDtcbiAgcHJpdmF0ZSBlbGFwc2VkU2Vjb25kcyA9IDA7XG4gIHByaXZhdGUgZmlsbGVkQ291bnQgPSAwO1xuICBwcml2YXRlIHBhdXNlZCA9IGZhbHNlO1xuICBwcml2YXRlIHdvbiA9IGZhbHNlO1xuICBwcml2YXRlIGdhbWVPdmVyID0gZmFsc2U7XG4gIHByaXZhdGUgY29tcGxldGVkVW5pdHMgPSBuZXcgU2V0PHN0cmluZz4oKTtcblxuICAvLyBMb29wICYgRE9NIHJlZnNcbiAgcHJpdmF0ZSBsYXN0VHMgPSAwO1xuICBwcml2YXRlIHJhZklkID0gMDtcbiAgcHJpdmF0ZSBnYW1lcGFkQ29vbGRvd24gPSAwO1xuXG4gIHByaXZhdGUgc2NyZWVuczogUmVjb3JkPFNjcmVlbklkLCBIVE1MRWxlbWVudD47XG4gIHByaXZhdGUgbW9kYWxQYXVzZTogSFRNTEVsZW1lbnQ7XG4gIHByaXZhdGUgbW9kYWxTZXR0aW5nczogSFRNTEVsZW1lbnQ7XG4gIHByaXZhdGUgbW9kYWxSZXN1bHQ6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGJvYXJkV3JhcDogSFRNTEVsZW1lbnQ7XG5cbiAgY29uc3RydWN0b3IoKSB7XG4gICAgdGhpcy5zY3JlZW5zID0ge1xuICAgICAgdGl0bGU6IGJ5SWQoJ3NjcmVlbi10aXRsZScpLFxuICAgICAgc2l6ZTogYnlJZCgnc2NyZWVuLXNpemUnKSxcbiAgICAgIGRpZmZpY3VsdHk6IGJ5SWQoJ3NjcmVlbi1kaWZmaWN1bHR5JyksXG4gICAgICBwbGF5aW5nOiBieUlkKCdzY3JlZW4tcGxheWluZycpLFxuICAgICAgZ2FtZW92ZXI6IGJ5SWQoJ3NjcmVlbi1wbGF5aW5nJyksXG4gICAgICBsZWFkZXJib2FyZDogYnlJZCgnc2NyZWVuLWxlYWRlcmJvYXJkJyksXG4gICAgfTtcbiAgICB0aGlzLm1vZGFsUGF1c2UgPSBieUlkKCdtb2RhbC1wYXVzZScpO1xuICAgIHRoaXMubW9kYWxTZXR0aW5ncyA9IGJ5SWQoJ21vZGFsLXNldHRpbmdzJyk7XG4gICAgdGhpcy5tb2RhbFJlc3VsdCA9IGJ5SWQoJ21vZGFsLXJlc3VsdCcpO1xuICAgIHRoaXMuYm9hcmRXcmFwID0gYnlJZCgnYm9hcmQtd3JhcCcpO1xuXG4gICAgY29uc3QgY2FudmFzID0gYnlJZDxIVE1MQ2FudmFzRWxlbWVudD4oJ3N1ZG9rdS1jYW52YXMnKTtcbiAgICB0aGlzLmJvYXJkQ2FudmFzID0gbmV3IEJvYXJkQ2FudmFzKFxuICAgICAgY2FudmFzLFxuICAgICAgKHIsIGMpID0+IHRoaXMuc2VsZWN0Q2VsbChyLCBjKSxcbiAgICAgICh6KSA9PiB0aGlzLnN5bmNab29tTGFiZWwoeilcbiAgICApO1xuXG4gICAgY29uc3QgZnhDYW52YXMgPSBieUlkPEhUTUxDYW52YXNFbGVtZW50PigndmljdG9yeS1meC1jYW52YXMnKTtcbiAgICB0aGlzLmZpcmV3b3JrcyA9IG5ldyBGaXJld29ya3NPdmVybGF5KGZ4Q2FudmFzLCBieUlkKCdhcHAnKSwge1xuICAgICAgb25CdXJzdDogKGludGVuc2l0eSkgPT4gdGhpcy5hdWRpby5wbGF5RmlyZXdvcmtQb3AoaW50ZW5zaXR5KSxcbiAgICB9KTtcblxuICAgIHRoaXMuYXBwbHlMYW5ndWFnZSgpO1xuICAgIHRoaXMuYmluZEV2ZW50cygpO1xuICAgIHRoaXMucmVnaXN0ZXJXaW5kb3dIYW5kbGUoKTtcblxuICAgIHZvaWQgdGhpcy5oeWRyYXRlKCk7XG4gICAgdGhpcy5zdGFydExvb3AoKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgaHlkcmF0ZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCBbc2V0dGluZ3MsIGxiLCBuaWNrLCBwcm9nLCBmZWF0dXJlZF0gPSBhd2FpdCBQcm9taXNlLmFsbChbXG4gICAgICBsb2FkU2V0dGluZ3MoKSxcbiAgICAgIGxvYWRMZWFkZXJib2FyZCgpLFxuICAgICAgbG9hZE5pY2tuYW1lKCksXG4gICAgICBsb2FkUHJvZ3Jlc3Npb24oKSxcbiAgICAgIGxvYWRGZWF0dXJlZE1vZGUoKSxcbiAgICBdKTtcbiAgICB0aGlzLnNldHRpbmdzID0gc2V0dGluZ3M7XG4gICAgdGhpcy5sZWFkZXJib2FyZCA9IGxiO1xuICAgIHRoaXMuYmVzdFNjb3JlID0gbGIucmVkdWNlKChtLCBlKSA9PiBNYXRoLm1heChtLCBlLnNjb3JlKSwgMCk7XG4gICAgdGhpcy5uaWNrbmFtZSA9IG5pY2s7XG4gICAgZm9yIChjb25zdCBbaywgdl0gb2YgT2JqZWN0LmVudHJpZXMocHJvZykpIHtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb25ba10gPSBNYXRoLm1heCh0aGlzLnByb2dyZXNzaW9uW2tdID8/IDAsIHYpO1xuICAgIH1cbiAgICBpZiAoIXRoaXMuZmVhdHVyZWRNb2RlVG91Y2hlZCkge1xuICAgICAgdGhpcy5mZWF0dXJlZE1vZGUgPSBmZWF0dXJlZDtcbiAgICB9XG5cbiAgICB0aGlzLmF1ZGlvLmFwcGx5U2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgdGhpcy5hcHBseUxhbmd1YWdlKCk7XG4gICAgdGhpcy5zeW5jU2V0dGluZ3NVSSgpO1xuICAgIHRoaXMucmVuZGVyTGVhZGVyYm9hcmQoKTtcbiAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jRmVhdHVyZWRCYW5uZXIoKTogdm9pZCB7XG4gICAgYnlJZCgncXVpY2stZGVzYycpLnRleHRDb250ZW50ID0gZm9ybWF0RmVhdHVyZWRNb2RlRGVzYyhcbiAgICAgIHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UsXG4gICAgICB0aGlzLmZlYXR1cmVkTW9kZS52YXJpYW50LFxuICAgICAgdGhpcy5mZWF0dXJlZE1vZGUuc2l6ZSxcbiAgICAgIHRoaXMuZmVhdHVyZWRNb2RlLmRpZmZpY3VsdHlcbiAgICApO1xuICB9XG5cbiAgcHVibGljIHNldExhbmd1YWdlKGxhbmc6IExhbmd1YWdlKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UgPT09IGxhbmcpIHJldHVybjtcbiAgICB0aGlzLnNldHRpbmdzLmxhbmd1YWdlID0gbGFuZztcbiAgICB2b2lkIHNhdmVTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICB0aGlzLmFwcGx5TGFuZ3VhZ2UoKTtcbiAgICB0aGlzLnN5bmNTZXR0aW5nc1VJKCk7XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgdG9nZ2xlTGFuZ3VhZ2UoKTogdm9pZCB7XG4gICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgdGhpcy5zZXRMYW5ndWFnZSh0aGlzLnNldHRpbmdzLmxhbmd1YWdlID09PSAnZW4nID8gJ3poJyA6ICdlbicpO1xuICB9XG5cbiAgcHJpdmF0ZSBhcHBseUxhbmd1YWdlKCk6IHZvaWQge1xuICAgIGNvbnN0IGxhbmcgPSB0aGlzLnNldHRpbmdzLmxhbmd1YWdlO1xuICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUobGFuZyk7XG4gICAgZG9jdW1lbnQuZG9jdW1lbnRFbGVtZW50LmxhbmcgPSBsYW5nID09PSAnemgnID8gJ3poLUNOJyA6ICdlbic7XG4gICAgZG9jdW1lbnQudGl0bGUgPSBiLmFwcFRpdGxlO1xuXG4gICAgLy8gSG9tZSBoZWFkZXIgJiBiYW5uZXJcbiAgICBieUlkKCdicmFuZC10aXRsZScpLnRleHRDb250ZW50ID0gYi5hcHBUaXRsZTtcbiAgICBieUlkKCdicmFuZC1zdWInKS50ZXh0Q29udGVudCA9IGIuYXBwU3VidGl0bGU7XG4gICAgYnlJZCgnYnRuLWhvbWUtbGItbGFiZWwnKS50ZXh0Q29udGVudCA9IGIubGVhZGVyYm9hcmQ7XG4gICAgYnlJZCgnYnRuLWhvbWUtc291bmQnKS50aXRsZSA9IGIudG9nZ2xlU291bmQ7XG4gICAgYnlJZCgnYnRuLWhvbWUtc2V0dGluZ3MnKS50aXRsZSA9IGIuc2V0dGluZ3M7XG4gICAgYnlJZCgnYnRuLWhvbWUtc2V0dGluZ3MnKS5zZXRBdHRyaWJ1dGUoJ2FyaWEtbGFiZWwnLCBiLnNldHRpbmdzKTtcbiAgICBieUlkKCdidG4taG9tZS1sYW5nJykudGV4dENvbnRlbnQgPSBsYW5nID09PSAnZW4nID8gJ1x1NEUyRFx1NjU4NycgOiAnRU4nO1xuICAgIGJ5SWQoJ2J0bi1wbGF5LWxhbmcnKS50ZXh0Q29udGVudCA9IGxhbmcgPT09ICdlbicgPyAnXHU0RTJEXHU2NTg3JyA6ICdFTic7XG4gICAgYnlJZCgncXVpY2stYmFkZ2UnKS50ZXh0Q29udGVudCA9IGIuZmVhdHVyZWRNb2RlO1xuICAgIHRoaXMuc3luY0ZlYXR1cmVkQmFubmVyKCk7XG4gICAgYnlJZCgnYnRuLXF1aWNrLXBsYXknKS50ZXh0Q29udGVudCA9IGIuc3RhcnRHYW1lO1xuICAgIGJ5SWQoJ3ZhcmlhbnQtaGVhZGluZycpLnRleHRDb250ZW50ID0gYi5zZWxlY3RWYXJpYW50SGVhZGluZztcblxuICAgIC8vIFNpemUgJiBEaWZmaWN1bHR5IHNjcmVlbnNcbiAgICBieUlkKCdzaXplLWJhY2stbGFiZWwnKS50ZXh0Q29udGVudCA9IGIudmFyaWFudHNCYWNrO1xuICAgIGJ5SWQoJ3NpemUtc3RlcC1waWxsJykudGV4dENvbnRlbnQgPSBiLnN0ZXAyb2YzO1xuICAgIGJ5SWQoJ3NpemUtdGl0bGUnKS50ZXh0Q29udGVudCA9IGIuc2VsZWN0R3JpZFNpemU7XG4gICAgYnlJZCgnc2l6ZS1kZXNjJykudGV4dENvbnRlbnQgPSBiLnNlbGVjdEdyaWRTaXplRGVzYztcbiAgICBieUlkKCdkaWZmLXRpdGxlJykudGV4dENvbnRlbnQgPSBiLnNlbGVjdERpZmZpY3VsdHk7XG5cbiAgICAvLyBHYW1lcGxheSBIVUQgJiBUb29sYmFyXG4gICAgYnlJZCgnbGJsLWJlc3QnKS50ZXh0Q29udGVudCA9IGIuYmVzdDtcbiAgICBieUlkKCdsYmwtc2NvcmUnKS50ZXh0Q29udGVudCA9IGIuc2NvcmU7XG4gICAgYnlJZCgnbGJsLW1pc3Rha2VzJykudGV4dENvbnRlbnQgPSBiLm1pc3Rha2VzO1xuICAgIGJ5SWQoJ2xibC11bmRvJykudGV4dENvbnRlbnQgPSBiLnVuZG87XG4gICAgYnlJZCgnbGJsLWVyYXNlJykudGV4dENvbnRlbnQgPSBiLmVyYXNlO1xuICAgIGJ5SWQoJ2xibC1ub3RlcycpLnRleHRDb250ZW50ID0gYi5ub3RlcztcbiAgICBieUlkKCdsYmwtaGludCcpLnRleHRDb250ZW50ID0gYi5oaW50O1xuICAgIGJ5SWQoJ2J0bi16b29tLWZpdCcpLnRleHRDb250ZW50ID0gYi56b29tRml0O1xuICAgIHRoaXMuc3luY05vdGVzQnV0dG9uKCk7XG5cbiAgICAvLyBMZWFkZXJib2FyZCBzY3JlZW5cbiAgICBieUlkKCdsYi1iYWNrLWxhYmVsJykudGV4dENvbnRlbnQgPSBiLmJhY2s7XG4gICAgYnlJZCgnbGItdGl0bGUnKS50ZXh0Q29udGVudCA9IGIubGVhZGVyYm9hcmQ7XG4gICAgdGhpcy5zeW5jTGVhZGVyYm9hcmRIZWFkZXIoKTtcblxuICAgIC8vIFBhdXNlIG1vZGFsXG4gICAgYnlJZCgncGF1c2UtdGl0bGUnKS50ZXh0Q29udGVudCA9IGIuZ2FtZVBhdXNlZDtcbiAgICBieUlkKCdidG4tcGF1c2UtcmVzdW1lJykudGV4dENvbnRlbnQgPSBiLnJlc3VtZTtcbiAgICBieUlkKCdidG4tcGF1c2UtcmVzdGFydCcpLnRleHRDb250ZW50ID0gYi5yZXN0YXJ0UHV6emxlO1xuICAgIGJ5SWQoJ2J0bi1wYXVzZS1tZW51JykudGV4dENvbnRlbnQgPSBiLmNoYW5nZU1vZGU7XG5cbiAgICAvLyBTZXR0aW5ncyBtb2RhbFxuICAgIGJ5SWQoJ3NldHRpbmdzLXRpdGxlJykudGV4dENvbnRlbnQgPSBiLnNldHRpbmdzO1xuICAgIGJ5SWQoJ2xibC1zZXQtcGxheWVyLW5hbWUnKS50ZXh0Q29udGVudCA9IGIucGxheWVyTmFtZUxhYmVsO1xuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ2lucHV0LXBsYXllci1uYW1lJykucGxhY2Vob2xkZXIgPSBnZXRPckNyZWF0ZURlZmF1bHROaWNrbmFtZSgpO1xuICAgIGJ5SWQoJ2xibC1zZXQtbGFuZycpLnRleHRDb250ZW50ID0gYi5sYW5ndWFnZUxhYmVsO1xuICAgIGJ5SWQoJ2xibC1zZXQtbXVzaWMnKS50ZXh0Q29udGVudCA9IGIuYmdNdXNpYztcbiAgICBieUlkKCdsYmwtc2V0LXNmeCcpLnRleHRDb250ZW50ID0gYi5zZng7XG4gICAgYnlJZCgnbGJsLXNldC1hdXRvY2xlYXInKS50ZXh0Q29udGVudCA9IGIuYXV0b0NsZWFyTm90ZXM7XG4gICAgYnlJZCgnbGJsLXNldC1oaWdobGlnaHQnKS50ZXh0Q29udGVudCA9IGIuaGlnaGxpZ2h0U2FtZTtcbiAgICBieUlkKCdidG4tc2V0dGluZ3MtZG9uZScpLnRleHRDb250ZW50ID0gYi5kb25lO1xuICAgIGJ5SWQoJ2J0bi1sYW5nLWVuJykuY2xhc3NMaXN0LnRvZ2dsZSgnYWN0aXZlJywgbGFuZyA9PT0gJ2VuJyk7XG4gICAgYnlJZCgnYnRuLWxhbmctemgnKS5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCBsYW5nID09PSAnemgnKTtcblxuICAgIC8vIFJlc3VsdCBtb2RhbCBzdGF0aWMgY29udHJvbHNcbiAgICBieUlkKCdidG4tcmVzdWx0LWNvbnRpbnVlJykudGV4dENvbnRlbnQgPSBiLnNlY29uZENoYW5jZTtcbiAgICBieUlkKCdidG4tcmVzdWx0LWFnYWluJykudGV4dENvbnRlbnQgPSBiLm5ld1B1enpsZTtcbiAgICBieUlkKCdidG4tcmVzdWx0LWxiJykudGV4dENvbnRlbnQgPSBiLnZpZXdMZWFkZXJib2FyZDtcbiAgICBieUlkKCdidG4tcmVzdWx0LW1lbnUnKS50ZXh0Q29udGVudCA9IGIubWFpbk1lbnU7XG5cbiAgICAvLyBSZWJ1aWxkIGR5bmFtaWMgbWVudXMgJiB2aWV3c1xuICAgIHRoaXMuYnVpbGRTdGF0aWNNZW51cygpO1xuICAgIHRoaXMudXBkYXRlRGlmZmljdWx0eUhlYWRlcigpO1xuICAgIHRoaXMucmVuZGVyTGVhZGVyYm9hcmQoKTtcbiAgICBpZiAodGhpcy5wdXp6bGUpIHtcbiAgICAgIHRoaXMuc3luY1ZhcmlhbnRMZWdlbmQoKTtcbiAgICAgIHRoaXMuc3luY1BsYXlpbmdIVUQoKTtcbiAgICAgIGlmICh0aGlzLnBhdXNlZCkge1xuICAgICAgICBjb25zdCBkQ2ZnID0gYi5kaWZmaWN1bHRpZXNbdGhpcy5wdXp6bGUuZGlmZmljdWx0eV07XG4gICAgICAgIGJ5SWQoJ3BhdXNlLXN1bW1hcnknKS50ZXh0Q29udGVudCA9IGAke2Zvcm1hdFZhcmlhbnRNb2RlVGFnKGxhbmcsIHRoaXMucHV6emxlLnZhcmlhbnQsIHRoaXMucHV6emxlLnNpemUpfSBcdTAwQjcgJHtkQ2ZnLm5hbWV9ICR7Zm9ybWF0U3RhZ2VDb21wYWN0KGxhbmcsIHRoaXMucHV6emxlLnN0YWdlKX1gO1xuICAgICAgfVxuICAgICAgaWYgKHRoaXMuZ2FtZU92ZXIpIHtcbiAgICAgICAgdGhpcy5zaG93UmVzdWx0TW9kYWwodGhpcy53b24pO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgYnVpbGRTdGF0aWNNZW51cygpOiB2b2lkIHtcbiAgICBjb25zdCBiID0gZ2V0QnVuZGxlKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UpO1xuXG4gICAgLy8gTGF5ZXIgMTogVmFyaWFudCBjYXJkc1xuICAgIGNvbnN0IHZhcmlhbnRHcmlkID0gYnlJZCgndmFyaWFudC1ncmlkJyk7XG4gICAgdmFyaWFudEdyaWQuaW5uZXJIVE1MID0gJyc7XG4gICAgZm9yIChjb25zdCB2IG9mIFZBUklBTlRTKSB7XG4gICAgICBjb25zdCB2dCA9IGIudmFyaWFudHNbdi5pZF07XG4gICAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgIGJ0bi50eXBlID0gJ2J1dHRvbic7XG4gICAgICBidG4uY2xhc3NOYW1lID0gJ3NlbGVjdC1jYXJkJztcbiAgICAgIGJ0bi5kYXRhc2V0LnZhcmlhbnQgPSB2LmlkO1xuICAgICAgYnRuLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtaWNvbi1ib3hcIiBhcmlhLWhpZGRlbj1cInRydWVcIj4ke3RoaXMuZ2V0VmFyaWFudFN2Zyh2LmlkKX08L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtYm9keVwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLXRpdGxlLXJvd1wiPlxuICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJjYXJkLXRpdGxlXCI+JHt2dC5uYW1lfTwvc3Bhbj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwiY2FyZC1iYWRnZVwiPiR7di5zY29yZU11bHRpcGxpZXIudG9GaXhlZCgyKS5yZXBsYWNlKC9cXC4wMCQvLCAnJykucmVwbGFjZSgvKFxcLlxcZCkwJC8sICckMScpfVx1MDBENzwvc3Bhbj5cbiAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1zdWJcIj4ke3Z0LnRhZ2xpbmV9PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8c3ZnIGNsYXNzPVwiY2FyZC1jaGV2cm9uXCIgdmlld0JveD1cIjAgMCAyNCAyNFwiIHdpZHRoPVwiMThcIiBoZWlnaHQ9XCIxOFwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMi4yXCIgc3Ryb2tlLWxpbmVjYXA9XCJyb3VuZFwiIHN0cm9rZS1saW5lam9pbj1cInJvdW5kXCI+PHBvbHlsaW5lIHBvaW50cz1cIjkgMTggMTUgMTIgOSA2XCI+PC9wb2x5bGluZT48L3N2Zz5cbiAgICAgIGA7XG4gICAgICBidG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgICAgdGhpcy5zZWxlY3RlZFZhcmlhbnQgPSB2LmlkO1xuICAgICAgICBpZiAodi5zdXBwb3J0c1NpemVzKSB7XG4gICAgICAgICAgdGhpcy5zaG93U2NyZWVuKCdzaXplJyk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy5zZWxlY3RlZFNpemUgPSB2LmRlZmF1bHRTaXplO1xuICAgICAgICAgIHRoaXMudXBkYXRlRGlmZmljdWx0eUhlYWRlcigpO1xuICAgICAgICAgIHRoaXMuc2hvd1NjcmVlbignZGlmZmljdWx0eScpO1xuICAgICAgICB9XG4gICAgICB9KTtcbiAgICAgIHZhcmlhbnRHcmlkLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgfVxuXG4gICAgLy8gTGF5ZXIgMjogR3JpZCBzaXplc1xuICAgIGNvbnN0IHNpemVHcmlkID0gYnlJZCgnc2l6ZS1ncmlkJyk7XG4gICAgc2l6ZUdyaWQuaW5uZXJIVE1MID0gJyc7XG4gICAgZm9yIChjb25zdCBnIG9mIEdSSURfU0laRVMpIHtcbiAgICAgIGNvbnN0IHN0ID0gYi5zaXplc1tnLnNpemVdO1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4udHlwZSA9ICdidXR0b24nO1xuICAgICAgYnRuLmNsYXNzTmFtZSA9ICdzZWxlY3QtY2FyZCc7XG4gICAgICBidG4uZGF0YXNldC5zaXplID0gU3RyaW5nKGcuc2l6ZSk7XG4gICAgICBidG4uaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1pY29uLWJveFwiIGFyaWEtaGlkZGVuPVwidHJ1ZVwiPlxuICAgICAgICAgIDxzdHJvbmcgc3R5bGU9XCJmb250LWZhbWlseTonU3BhY2VNb25vJyxtb25vc3BhY2U7Zm9udC1zaXplOjE1cHg7XCI+JHtnLnNpemV9XHUwMEQ3JHtnLnNpemV9PC9zdHJvbmc+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1ib2R5XCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtdGl0bGUtcm93XCI+XG4gICAgICAgICAgICA8c3BhbiBjbGFzcz1cImNhcmQtdGl0bGVcIj4ke3N0LmxhYmVsfTwvc3Bhbj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwiY2FyZC1iYWRnZVwiPiR7Zy5zY29yZU11bHRpcGxpZXJ9XHUwMEQ3PC9zcGFuPlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLXN1YlwiPiR7c3Quc3VifTwvZGl2PlxuICAgICAgICA8L2Rpdj5cbiAgICAgIGA7XG4gICAgICBidG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgICAgdGhpcy5zZWxlY3RlZFNpemUgPSBnLnNpemU7XG4gICAgICAgIHRoaXMudXBkYXRlRGlmZmljdWx0eUhlYWRlcigpO1xuICAgICAgICB0aGlzLnNob3dTY3JlZW4oJ2RpZmZpY3VsdHknKTtcbiAgICAgIH0pO1xuICAgICAgc2l6ZUdyaWQuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICB9XG5cbiAgICB0aGlzLnJlbmRlckRpZmZpY3VsdHlDYXJkcygpO1xuICAgIHRoaXMuYnVpbGRMZWFkZXJib2FyZEZpbHRlcnMoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyRGlmZmljdWx0eUNhcmRzKCk6IHZvaWQge1xuICAgIGNvbnN0IGxhbmcgPSB0aGlzLnNldHRpbmdzLmxhbmd1YWdlO1xuICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUobGFuZyk7XG4gICAgY29uc3QgdkNmZyA9IGdldFZhcmlhbnRDb25maWcodGhpcy5zZWxlY3RlZFZhcmlhbnQpO1xuICAgIGNvbnN0IGFjdGl2ZVNpemUgPSB2Q2ZnLnN1cHBvcnRzU2l6ZXMgPyB0aGlzLnNlbGVjdGVkU2l6ZSA6IHZDZmcuZGVmYXVsdFNpemU7XG5cbiAgICBjb25zdCBkaWZmR3JpZCA9IGJ5SWQoJ2RpZmZpY3VsdHktZ3JpZCcpO1xuICAgIGRpZmZHcmlkLmlubmVySFRNTCA9ICcnO1xuICAgIGZvciAoY29uc3QgZCBvZiBESUZGSUNVTFRJRVMpIHtcbiAgICAgIGNvbnN0IGR0ID0gYi5kaWZmaWN1bHRpZXNbZC5pZF07XG4gICAgICBjb25zdCBwcm9nS2V5ID0gbWFrZVByb2dyZXNzaW9uS2V5KHRoaXMuc2VsZWN0ZWRWYXJpYW50LCBhY3RpdmVTaXplLCBkLmlkKTtcbiAgICAgIGNvbnN0IG5leHRTdGFnZSA9ICh0aGlzLnByb2dyZXNzaW9uW3Byb2dLZXldID8/IDApICsgMTtcbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLnR5cGUgPSAnYnV0dG9uJztcbiAgICAgIGJ0bi5jbGFzc05hbWUgPSAnc2VsZWN0LWNhcmQnO1xuICAgICAgYnRuLmRhdGFzZXQuZGlmZmljdWx0eSA9IGQuaWQ7XG4gICAgICBidG4uaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1pY29uLWJveCR7ZC5pZCA9PT0gJ2V4cGVydCcgPyAnIGljb24tZXhwZXJ0JyA6ICcnfVwiIGFyaWEtaGlkZGVuPVwidHJ1ZVwiPlxuICAgICAgICAgIDxzdHJvbmcgc3R5bGU9XCJmb250LWZhbWlseTonU3BhY2VNb25vJyxtb25vc3BhY2U7Zm9udC1zaXplOjE3cHg7XCI+JHtkLm11bHRpcGxpZXJ9XHUwMEQ3PC9zdHJvbmc+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1ib2R5XCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtdGl0bGUtcm93XCI+XG4gICAgICAgICAgICA8c3BhbiBjbGFzcz1cImNhcmQtdGl0bGVcIj4ke2R0Lm5hbWV9PC9zcGFuPlxuICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJjYXJkLWJhZGdlLWdyb3VwXCI+XG4gICAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwic3RhZ2UtcGlsbFwiPiR7Zm9ybWF0U3RhZ2UobGFuZywgbmV4dFN0YWdlKX08L3NwYW4+XG4gICAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwiY2FyZC1iYWRnZSBiYWRnZS0ke2QuaWR9XCI+JHtkdC5wb2ludHNCYWRnZX08L3NwYW4+XG4gICAgICAgICAgICA8L3NwYW4+XG4gICAgICAgICAgPC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtc3ViXCI+JHtkdC50YWdsaW5lfTwvZGl2PlxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgPHN2ZyBjbGFzcz1cImNhcmQtY2hldnJvblwiIHZpZXdCb3g9XCIwIDAgMjQgMjRcIiB3aWR0aD1cIjIwXCIgaGVpZ2h0PVwiMjBcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjIuMlwiIHN0cm9rZS1saW5lY2FwPVwicm91bmRcIiBzdHJva2UtbGluZWpvaW49XCJyb3VuZFwiPjxwb2x5bGluZSBwb2ludHM9XCI5IDE4IDE1IDEyIDkgNlwiPjwvcG9seWxpbmU+PC9zdmc+XG4gICAgICBgO1xuICAgICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICAgIHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5ID0gZC5pZDtcbiAgICAgICAgdGhpcy5zdGFydE5ld0dhbWUodGhpcy5zZWxlY3RlZFZhcmlhbnQsIHRoaXMuc2VsZWN0ZWRTaXplLCB0aGlzLnNlbGVjdGVkRGlmZmljdWx0eSk7XG4gICAgICB9KTtcbiAgICAgIGRpZmZHcmlkLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBnZXRWYXJpYW50U3ZnKGlkOiBWYXJpYW50SWQpOiBzdHJpbmcge1xuICAgIHN3aXRjaCAoaWQpIHtcbiAgICAgIGNhc2UgJ2NsYXNzaWMnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8bGluZSB4MT1cIjEwLjNcIiB5MT1cIjNcIiB4Mj1cIjEwLjNcIiB5Mj1cIjI1XCIvPjxsaW5lIHgxPVwiMTcuN1wiIHkxPVwiM1wiIHgyPVwiMTcuN1wiIHkyPVwiMjVcIi8+XG4gICAgICAgICAgPGxpbmUgeDE9XCIzXCIgeTE9XCIxMC4zXCIgeDI9XCIyNVwiIHkyPVwiMTAuM1wiLz48bGluZSB4MT1cIjNcIiB5MT1cIjE3LjdcIiB4Mj1cIjI1XCIgeTI9XCIxNy43XCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgICAgY2FzZSAna2lsbGVyJzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiPlxuICAgICAgICAgIDxyZWN0IHg9XCIzXCIgeT1cIjNcIiB3aWR0aD1cIjIyXCIgaGVpZ2h0PVwiMjJcIiByeD1cIjJcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjZcIiB5PVwiNlwiIHdpZHRoPVwiMTZcIiBoZWlnaHQ9XCI5XCIgcng9XCIxLjVcIiBzdHJva2UtZGFzaGFycmF5PVwiMyAyXCIvPlxuICAgICAgICAgIDx0ZXh0IHg9XCI4XCIgeT1cIjEyLjVcIiBmb250LXNpemU9XCI2LjVcIiBmaWxsPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlPVwibm9uZVwiIGZvbnQtZmFtaWx5PVwiU3BhY2VNb25vLG1vbm9zcGFjZVwiIGZvbnQtd2VpZ2h0PVwiNzAwXCI+MTQ8L3RleHQ+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdqaWdzYXcnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8cGF0aCBkPVwiTTMgMTIgSDEyIFY4IEgxOCBWMTYgSDI1XCIgc3Ryb2tlLWxpbmVqb2luPVwicm91bmRcIi8+XG4gICAgICAgICAgPHBhdGggZD1cIk0xMiAxMiBWMjAgSDE4IFYyNVwiIHN0cm9rZS1saW5lam9pbj1cInJvdW5kXCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgICAgY2FzZSAnY29uc2VjdXRpdmUnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8bGluZSB4MT1cIjE0XCIgeTE9XCIzXCIgeDI9XCIxNFwiIHkyPVwiMjVcIiBzdHJva2Utb3BhY2l0eT1cIjAuNFwiLz5cbiAgICAgICAgICA8bGluZSB4MT1cIjNcIiB5MT1cIjE0XCIgeDI9XCIyNVwiIHkyPVwiMTRcIiBzdHJva2Utb3BhY2l0eT1cIjAuNFwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTJcIiB5PVwiNlwiIHdpZHRoPVwiNFwiIGhlaWdodD1cIjZcIiByeD1cIjJcIiBmaWxsPVwiI0ZGRkZGRlwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTYuNVwiIHk9XCIxMlwiIHdpZHRoPVwiNlwiIGhlaWdodD1cIjRcIiByeD1cIjJcIiBmaWxsPVwiI0ZGRkZGRlwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ25vbmNvbnNlY3V0aXZlJzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiPlxuICAgICAgICAgIDxyZWN0IHg9XCIzXCIgeT1cIjNcIiB3aWR0aD1cIjIyXCIgaGVpZ2h0PVwiMjJcIiByeD1cIjJcIi8+XG4gICAgICAgICAgPHRleHQgeD1cIjYuNVwiIHk9XCIxNi41XCIgZm9udC1zaXplPVwiOC41XCIgZmlsbD1cImN1cnJlbnRDb2xvclwiIHN0cm9rZT1cIm5vbmVcIiBmb250LWZhbWlseT1cIlNwYWNlTW9ubyxtb25vc3BhY2VcIiBmb250LXdlaWdodD1cIjcwMFwiPlx1MjI2MDE8L3RleHQ+XG4gICAgICAgICAgPGxpbmUgeDE9XCIyMVwiIHkxPVwiN1wiIHgyPVwiN1wiIHkyPVwiMjFcIiBzdHJva2Utb3BhY2l0eT1cIjAuMjVcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICd3aW5kb3cnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiNlwiIHk9XCI2XCIgd2lkdGg9XCI2LjVcIiBoZWlnaHQ9XCI2LjVcIiByeD1cIjFcIiBmaWxsPVwicmdiYSg0Niw4OCwxODQsMC4yMilcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjE1LjVcIiB5PVwiNlwiIHdpZHRoPVwiNi41XCIgaGVpZ2h0PVwiNi41XCIgcng9XCIxXCIgZmlsbD1cInJnYmEoNDYsODgsMTg0LDAuMjIpXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCI2XCIgeT1cIjE1LjVcIiB3aWR0aD1cIjYuNVwiIGhlaWdodD1cIjYuNVwiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjIyKVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTUuNVwiIHk9XCIxNS41XCIgd2lkdGg9XCI2LjVcIiBoZWlnaHQ9XCI2LjVcIiByeD1cIjFcIiBmaWxsPVwicmdiYSg0Niw4OCwxODQsMC4yMilcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdza3lzY3JhcGVyJzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiPlxuICAgICAgICAgIDxyZWN0IHg9XCI0XCIgeT1cIjE1XCIgd2lkdGg9XCI1XCIgaGVpZ2h0PVwiOVwiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjE4KVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTEuNVwiIHk9XCI2XCIgd2lkdGg9XCI1XCIgaGVpZ2h0PVwiMThcIiByeD1cIjFcIiBmaWxsPVwicmdiYSg0Niw4OCwxODQsMC4zKVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTlcIiB5PVwiMTFcIiB3aWR0aD1cIjVcIiBoZWlnaHQ9XCIxM1wiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjE4KVwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ2Fycm93JzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiIHN0cm9rZS1saW5lY2FwPVwicm91bmRcIiBzdHJva2UtbGluZWpvaW49XCJyb3VuZFwiPlxuICAgICAgICAgIDxjaXJjbGUgY3g9XCI4XCIgY3k9XCIyMFwiIHI9XCI0XCIgZmlsbD1cInJnYmEoMTQsMTE2LDE0NCwwLjE4KVwiLz5cbiAgICAgICAgICA8cGF0aCBkPVwiTTExIDE3IEwyMSA3XCIvPlxuICAgICAgICAgIDxwb2x5bGluZSBwb2ludHM9XCIxNSA3IDIxIDcgMjEgMTNcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdkaWFnb25hbCc6XG4gICAgICAgIHJldHVybiBgPHN2ZyB2aWV3Qm94PVwiMCAwIDI4IDI4XCIgd2lkdGg9XCIyNlwiIGhlaWdodD1cIjI2XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIxLjhcIj5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCIzXCIgd2lkdGg9XCIyMlwiIGhlaWdodD1cIjIyXCIgcng9XCIyXCIvPlxuICAgICAgICAgIDxsaW5lIHgxPVwiNFwiIHkxPVwiNFwiIHgyPVwiMjRcIiB5Mj1cIjI0XCIgc3Ryb2tlLWRhc2hhcnJheT1cIjMgMlwiLz5cbiAgICAgICAgICA8bGluZSB4MT1cIjI0XCIgeTE9XCI0XCIgeDI9XCI0XCIgeTI9XCIyNFwiIHN0cm9rZS1kYXNoYXJyYXk9XCIzIDJcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdvZGRldmVuJzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiPlxuICAgICAgICAgIDxyZWN0IHg9XCIzXCIgeT1cIjNcIiB3aWR0aD1cIjIyXCIgaGVpZ2h0PVwiMjJcIiByeD1cIjJcIi8+XG4gICAgICAgICAgPGNpcmNsZSBjeD1cIjkuNVwiIGN5PVwiOS41XCIgcj1cIjMuNVwiIGZpbGw9XCJyZ2JhKDc5LDcwLDIyOSwwLjIpXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxNVwiIHk9XCIxNVwiIHdpZHRoPVwiN1wiIGhlaWdodD1cIjdcIiByeD1cIjEuNVwiIGZpbGw9XCJyZ2JhKDIxNywxMTksNiwwLjIyKVwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ3NhbXVyYWknOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS42XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMTBcIiBoZWlnaHQ9XCIxMFwiIHJ4PVwiMVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTVcIiB5PVwiM1wiIHdpZHRoPVwiMTBcIiBoZWlnaHQ9XCIxMFwiIHJ4PVwiMVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCIxNVwiIHdpZHRoPVwiMTBcIiBoZWlnaHQ9XCIxMFwiIHJ4PVwiMVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTVcIiB5PVwiMTVcIiB3aWR0aD1cIjEwXCIgaGVpZ2h0PVwiMTBcIiByeD1cIjFcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjlcIiB5PVwiOVwiIHdpZHRoPVwiMTBcIiBoZWlnaHQ9XCIxMFwiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjE2KVwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ2N1YmVuZXQnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS42XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjguNVwiIHk9XCI0XCIgd2lkdGg9XCI1LjVcIiBoZWlnaHQ9XCI1LjVcIiByeD1cIjAuOFwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCI5LjVcIiB3aWR0aD1cIjUuNVwiIGhlaWdodD1cIjUuNVwiIHJ4PVwiMC44XCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCI4LjVcIiB5PVwiOS41XCIgd2lkdGg9XCI1LjVcIiBoZWlnaHQ9XCI1LjVcIiByeD1cIjAuOFwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjIyKVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTRcIiB5PVwiOS41XCIgd2lkdGg9XCI1LjVcIiBoZWlnaHQ9XCI1LjVcIiByeD1cIjAuOFwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTkuNVwiIHk9XCI5LjVcIiB3aWR0aD1cIjUuNVwiIGhlaWdodD1cIjUuNVwiIHJ4PVwiMC44XCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCI4LjVcIiB5PVwiMTVcIiB3aWR0aD1cIjUuNVwiIGhlaWdodD1cIjUuNVwiIHJ4PVwiMC44XCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgc3luY0xlYWRlcmJvYXJkSGVhZGVyKCk6IHZvaWQge1xuICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUodGhpcy5zZXR0aW5ncy5sYW5ndWFnZSk7XG4gICAgY29uc3QgaXNHbG9iYWwgPSB0aGlzLmxiVGFiID09PSAnZ2xvYmFsJztcbiAgICBieUlkKCdsYi1hcmVuYS1waWxsJykudGV4dENvbnRlbnQgPSBpc0dsb2JhbCA/IGIuZ2xvYmFsQXJlbmEgOiBiLmxvY2FsQXJlbmE7XG4gICAgYnlJZCgnbGItc3VidGl0bGUnKS50ZXh0Q29udGVudCA9IGlzR2xvYmFsID8gYi5sYkdsb2JhbFN1YnRpdGxlIDogYi5sYlN1YnRpdGxlO1xuICAgIGNvbnN0IGdsb2JhbEJ0biA9IGJ5SWQoJ2J0bi1sYi10YWItZ2xvYmFsJyk7XG4gICAgY29uc3QgbG9jYWxCdG4gPSBieUlkKCdidG4tbGItdGFiLWxvY2FsJyk7XG4gICAgZ2xvYmFsQnRuLnRleHRDb250ZW50ID0gYi5sYlRhYkdsb2JhbDtcbiAgICBsb2NhbEJ0bi50ZXh0Q29udGVudCA9IGIubGJUYWJMb2NhbDtcbiAgICBnbG9iYWxCdG4uY2xhc3NMaXN0LnRvZ2dsZSgnYWN0aXZlJywgaXNHbG9iYWwpO1xuICAgIGxvY2FsQnRuLmNsYXNzTGlzdC50b2dnbGUoJ2FjdGl2ZScsICFpc0dsb2JhbCk7XG4gICAgZ2xvYmFsQnRuLnNldEF0dHJpYnV0ZSgnYXJpYS1zZWxlY3RlZCcsIFN0cmluZyhpc0dsb2JhbCkpO1xuICAgIGxvY2FsQnRuLnNldEF0dHJpYnV0ZSgnYXJpYS1zZWxlY3RlZCcsIFN0cmluZyghaXNHbG9iYWwpKTtcbiAgfVxuXG4gIHByaXZhdGUgc2V0TGVhZGVyYm9hcmRUYWIodGFiOiBMZWFkZXJib2FyZFRhYik6IHZvaWQge1xuICAgIGlmICh0aGlzLmxiVGFiID09PSB0YWIpIHtcbiAgICAgIGlmICh0YWIgPT09ICdnbG9iYWwnICYmICh0aGlzLmdsb2JhbEVycm9yIHx8IHRoaXMuZ2xvYmFsRW50cmllcy5sZW5ndGggPT09IDApKSB7XG4gICAgICAgIHZvaWQgdGhpcy5sb2FkR2xvYmFsTGVhZGVyYm9hcmQoKTtcbiAgICAgIH1cbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgdGhpcy5sYlRhYiA9IHRhYjtcbiAgICB0aGlzLnN5bmNMZWFkZXJib2FyZEhlYWRlcigpO1xuICAgIHRoaXMuYnVpbGRMZWFkZXJib2FyZEZpbHRlcnMoKTtcbiAgICBpZiAodGFiID09PSAnZ2xvYmFsJykge1xuICAgICAgdm9pZCB0aGlzLmxvYWRHbG9iYWxMZWFkZXJib2FyZCgpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnJlbmRlckxlYWRlcmJvYXJkKCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBidWlsZExlYWRlcmJvYXJkRmlsdGVycygpOiB2b2lkIHtcbiAgICBjb25zdCBiID0gZ2V0QnVuZGxlKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UpO1xuICAgIGNvbnN0IHZhclJvdyA9IGJ5SWQoJ2xiLXZhcmlhbnQtZmlsdGVycycpO1xuICAgIHZhclJvdy5pbm5lckhUTUwgPSAnJztcblxuICAgIGlmICh0aGlzLmxiVGFiID09PSAnZ2xvYmFsJykge1xuICAgICAgZm9yIChjb25zdCB2IG9mIFZBUklBTlRTKSB7XG4gICAgICAgIGNvbnN0IGNoaXAgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgICAgY2hpcC50eXBlID0gJ2J1dHRvbic7XG4gICAgICAgIGNoaXAuY2xhc3NOYW1lID0gYGZpbHRlci1jaGlwJHt2LmlkID09PSB0aGlzLmxiR2xvYmFsVmFyaWFudCA/ICcgYWN0aXZlJyA6ICcnfWA7XG4gICAgICAgIGNoaXAudGV4dENvbnRlbnQgPSBiLnZhcmlhbnRzW3YuaWRdLnNob3J0TmFtZTtcbiAgICAgICAgY2hpcC5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgICAgIGlmICh0aGlzLmxiR2xvYmFsVmFyaWFudCA9PT0gdi5pZCAmJiAhdGhpcy5nbG9iYWxFcnJvcikgcmV0dXJuO1xuICAgICAgICAgIHRoaXMubGJHbG9iYWxWYXJpYW50ID0gdi5pZDtcbiAgICAgICAgICB0aGlzLmJ1aWxkTGVhZGVyYm9hcmRGaWx0ZXJzKCk7XG4gICAgICAgICAgdm9pZCB0aGlzLmxvYWRHbG9iYWxMZWFkZXJib2FyZCgpO1xuICAgICAgICB9KTtcbiAgICAgICAgdmFyUm93LmFwcGVuZENoaWxkKGNoaXApO1xuICAgICAgfVxuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IHZhckl0ZW1zOiBBcnJheTx7IGlkOiBWYXJpYW50SWQgfCAnYWxsJzsgbGFiZWw6IHN0cmluZyB9PiA9IFtcbiAgICAgIHsgaWQ6ICdhbGwnLCBsYWJlbDogYi5hbGxNb2RlcyB9LFxuICAgICAgLi4uVkFSSUFOVFMubWFwKCh2KSA9PiAoeyBpZDogdi5pZCwgbGFiZWw6IGIudmFyaWFudHNbdi5pZF0uc2hvcnROYW1lIH0pKSxcbiAgICBdO1xuICAgIGZvciAoY29uc3QgaXRlbSBvZiB2YXJJdGVtcykge1xuICAgICAgY29uc3QgY2hpcCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgY2hpcC50eXBlID0gJ2J1dHRvbic7XG4gICAgICBjaGlwLmNsYXNzTmFtZSA9IGBmaWx0ZXItY2hpcCR7aXRlbS5pZCA9PT0gdGhpcy5sYkZpbHRlclZhcmlhbnQgPyAnIGFjdGl2ZScgOiAnJ31gO1xuICAgICAgY2hpcC50ZXh0Q29udGVudCA9IGl0ZW0ubGFiZWw7XG4gICAgICBjaGlwLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgICB0aGlzLmxiRmlsdGVyVmFyaWFudCA9IGl0ZW0uaWQ7XG4gICAgICAgIHRoaXMuYnVpbGRMZWFkZXJib2FyZEZpbHRlcnMoKTtcbiAgICAgICAgdGhpcy5yZW5kZXJMZWFkZXJib2FyZCgpO1xuICAgICAgfSk7XG4gICAgICB2YXJSb3cuYXBwZW5kQ2hpbGQoY2hpcCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBiaW5kRXZlbnRzKCk6IHZvaWQge1xuICAgIGNvbnN0IG9uRmlyc3RHZXN0dXJlID0gKCkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgIH07XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJkb3duJywgb25GaXJzdEdlc3R1cmUsIHsgb25jZTogdHJ1ZSB9KTtcbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigna2V5ZG93bicsIG9uRmlyc3RHZXN0dXJlLCB7IG9uY2U6IHRydWUgfSk7XG5cbiAgICAvLyBMYW5ndWFnZSBzd2l0Y2hlcnNcbiAgICBieUlkKCdidG4taG9tZS1sYW5nJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLnRvZ2dsZUxhbmd1YWdlKCkpO1xuICAgIGJ5SWQoJ2J0bi1wbGF5LWxhbmcnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMudG9nZ2xlTGFuZ3VhZ2UoKSk7XG4gICAgYnlJZCgnYnRuLWxhbmctZW4nKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLnNldExhbmd1YWdlKCdlbicpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ2J0bi1sYW5nLXpoJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5zZXRMYW5ndWFnZSgnemgnKTtcbiAgICB9KTtcblxuICAgIC8vIEhvbWUgLyBMYXllciAxIGJ1dHRvbnNcbiAgICBjb25zdCBsYXVuY2hRdWlja1BsYXkgPSAoKSA9PiB7XG4gICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgY29uc3QgeyB2YXJpYW50LCBzaXplLCBkaWZmaWN1bHR5IH0gPSB0aGlzLmZlYXR1cmVkTW9kZTtcbiAgICAgIHRoaXMuc2VsZWN0ZWRWYXJpYW50ID0gdmFyaWFudDtcbiAgICAgIHRoaXMuc2VsZWN0ZWRTaXplID0gc2l6ZTtcbiAgICAgIHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5ID0gZGlmZmljdWx0eTtcbiAgICAgIHRoaXMuc3RhcnROZXdHYW1lKHZhcmlhbnQsIHNpemUsIGRpZmZpY3VsdHkpO1xuICAgIH07XG4gICAgYnlJZCgnYnRuLXF1aWNrLXBsYXknKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsIChlKSA9PiB7XG4gICAgICBlLnN0b3BQcm9wYWdhdGlvbigpO1xuICAgICAgbGF1bmNoUXVpY2tQbGF5KCk7XG4gICAgfSk7XG4gICAgYnlJZCgncXVpY2stcGxheS1iYW5uZXInKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsIGxhdW5jaFF1aWNrUGxheSk7XG5cbiAgICBieUlkKCdidG4taG9tZS1sZWFkZXJib2FyZCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMub3BlbkxlYWRlcmJvYXJkKCd0aXRsZScpO1xuICAgIH0pO1xuXG4gICAgYnlJZCgnYnRuLWhvbWUtc2V0dGluZ3MnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLm9wZW5TZXR0aW5ncygpO1xuICAgIH0pO1xuXG4gICAgYnlJZCgnYnRuLWhvbWUtc291bmQnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgIGNvbnN0IGFueU9uID0gdGhpcy5zZXR0aW5ncy5tdXNpY0VuYWJsZWQgfHwgdGhpcy5zZXR0aW5ncy5zZnhFbmFibGVkO1xuICAgICAgdGhpcy5zZXR0aW5ncy5tdXNpY0VuYWJsZWQgPSAhYW55T247XG4gICAgICB0aGlzLnNldHRpbmdzLnNmeEVuYWJsZWQgPSAhYW55T247XG4gICAgICB0aGlzLmF1ZGlvLmFwcGx5U2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgICB2b2lkIHNhdmVTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICAgIHRoaXMuc3luY1NldHRpbmdzVUkoKTtcbiAgICAgIGlmICghYW55T24pIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgfSk7XG5cbiAgICAvLyBMYXllciAyICYgMyBiYWNrIGJ1dHRvbnNcbiAgICBieUlkKCdidG4tc2l6ZS1iYWNrJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5zaG93U2NyZWVuKCd0aXRsZScpO1xuICAgIH0pO1xuXG4gICAgYnlJZCgnYnRuLWRpZmYtYmFjaycpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIGlmIChnZXRWYXJpYW50Q29uZmlnKHRoaXMuc2VsZWN0ZWRWYXJpYW50KS5zdXBwb3J0c1NpemVzKSB7XG4gICAgICAgIHRoaXMuc2hvd1NjcmVlbignc2l6ZScpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5zaG93U2NyZWVuKCd0aXRsZScpO1xuICAgICAgfVxuICAgIH0pO1xuXG4gICAgYnlJZCgnYnRuLWxiLWJhY2snKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLnNob3dTY3JlZW4odGhpcy5wcmV2aW91c1NjcmVlbiA9PT0gJ2xlYWRlcmJvYXJkJyA/ICd0aXRsZScgOiB0aGlzLnByZXZpb3VzU2NyZWVuKTtcbiAgICB9KTtcblxuICAgIGJ5SWQoJ2J0bi1sYi10YWItZ2xvYmFsJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5zZXRMZWFkZXJib2FyZFRhYignZ2xvYmFsJyk7XG4gICAgfSk7XG5cbiAgICBieUlkKCdidG4tbGItdGFiLWxvY2FsJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5zZXRMZWFkZXJib2FyZFRhYignbG9jYWwnKTtcbiAgICB9KTtcblxuICAgIC8vIEdhbWVwbGF5IHRvcGJhclxuICAgIGJ5SWQoJ2J0bi1wbGF5LWJhY2snKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLmNsb3NlQWxsTW9kYWxzKCk7XG4gICAgICB0aGlzLnBhdXNlZCA9IGZhbHNlO1xuICAgICAgdGhpcy5zaG93U2NyZWVuKCd0aXRsZScpO1xuICAgIH0pO1xuXG4gICAgYnlJZCgnYnRuLXBsYXktcmVzdGFydCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMucmVzdGFydEN1cnJlbnRQdXp6bGUoKTtcbiAgICB9KTtcblxuICAgIGJ5SWQoJ2J0bi1wbGF5LXBhdXNlJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy50b2dnbGVQYXVzZSgpO1xuICAgIH0pO1xuXG4gICAgYnlJZCgnYnRuLXBsYXktc2V0dGluZ3MnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLm9wZW5TZXR0aW5ncygpO1xuICAgIH0pO1xuXG4gICAgLy8gU2FtdXJhaSB6b29tIGJ1dHRvbnNcbiAgICBieUlkKCdidG4tem9vbS1pbicpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMuem9vbUluKCk7XG4gICAgfSk7XG4gICAgYnlJZCgnYnRuLXpvb20tb3V0JykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy56b29tT3V0KCk7XG4gICAgfSk7XG4gICAgYnlJZCgnYnRuLXpvb20tZml0JykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy5yZXNldFZpZXcoKTtcbiAgICB9KTtcblxuICAgIC8vIEJvdHRvbSB0b29sYmFyXG4gICAgYnlJZCgnYnRuLXVuZG8nKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMudW5kb01vdmUoKSk7XG4gICAgYnlJZCgnYnRuLWVyYXNlJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLmVyYXNlU2VsZWN0ZWQoKSk7XG4gICAgYnlJZCgnYnRuLW5vdGVzJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLnRvZ2dsZU5vdGVzTW9kZSgpKTtcbiAgICBieUlkKCdidG4taGludCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy51c2VIaW50KCkpO1xuXG4gICAgLy8gUGF1c2UgbW9kYWxcbiAgICBieUlkKCdidG4tcGF1c2UtcmVzdW1lJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5yZXN1bWVHYW1lKCk7XG4gICAgfSk7XG4gICAgYnlJZCgnYnRuLXBhdXNlLXJlc3RhcnQnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLmNsb3NlQWxsTW9kYWxzKCk7XG4gICAgICB0aGlzLnJlc3RhcnRDdXJyZW50UHV6emxlKCk7XG4gICAgfSk7XG4gICAgYnlJZCgnYnRuLXBhdXNlLW1lbnUnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLmNsb3NlQWxsTW9kYWxzKCk7XG4gICAgICB0aGlzLnBhdXNlZCA9IGZhbHNlO1xuICAgICAgdGhpcy5zaG93U2NyZWVuKCd0aXRsZScpO1xuICAgIH0pO1xuXG4gICAgLy8gU2V0dGluZ3MgbW9kYWxcbiAgICBjb25zdCBwbGF5ZXJOYW1lSW5wdXQgPSBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCdpbnB1dC1wbGF5ZXItbmFtZScpO1xuICAgIGNvbnN0IGNvbW1pdFBsYXllck5hbWUgPSAobm9ybWFsaXplSW5wdXQ6IGJvb2xlYW4pID0+IHtcbiAgICAgIGNvbnN0IGNsZWFuZWQgPSBzYW5pdGl6ZU5pY2tuYW1lKHBsYXllck5hbWVJbnB1dC52YWx1ZSk7XG4gICAgICB0aGlzLm5pY2tuYW1lID0gY2xlYW5lZDtcbiAgICAgIGlmIChub3JtYWxpemVJbnB1dCkge1xuICAgICAgICBwbGF5ZXJOYW1lSW5wdXQudmFsdWUgPSBjbGVhbmVkO1xuICAgICAgfVxuICAgICAgdm9pZCBzYXZlTmlja25hbWUoY2xlYW5lZCk7XG4gICAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICAgIH07XG4gICAgcGxheWVyTmFtZUlucHV0LmFkZEV2ZW50TGlzdGVuZXIoJ2lucHV0JywgKCkgPT4ge1xuICAgICAgaWYgKHBsYXllck5hbWVJbnB1dC52YWx1ZS50cmltKCkpIHtcbiAgICAgICAgY29tbWl0UGxheWVyTmFtZShmYWxzZSk7XG4gICAgICB9XG4gICAgfSk7XG4gICAgcGxheWVyTmFtZUlucHV0LmFkZEV2ZW50TGlzdGVuZXIoJ2NoYW5nZScsICgpID0+IGNvbW1pdFBsYXllck5hbWUodHJ1ZSkpO1xuICAgIHBsYXllck5hbWVJbnB1dC5hZGRFdmVudExpc3RlbmVyKCdibHVyJywgKCkgPT4gY29tbWl0UGxheWVyTmFtZSh0cnVlKSk7XG4gICAgcGxheWVyTmFtZUlucHV0LmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCAoZSkgPT4ge1xuICAgICAgaWYgKGUua2V5ID09PSAnRW50ZXInKSB7XG4gICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgcGxheWVyTmFtZUlucHV0LmJsdXIoKTtcbiAgICAgIH1cbiAgICB9KTtcblxuICAgIGNvbnN0IGNsb3NlU2V0dGluZ3MgPSAoKSA9PiB7XG4gICAgICBjb21taXRQbGF5ZXJOYW1lKHRydWUpO1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMubW9kYWxTZXR0aW5ncy5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIGlmICh0aGlzLmN1cnJlbnRTY3JlZW4gPT09ICdwbGF5aW5nJyAmJiAhdGhpcy5nYW1lT3Zlcikge1xuICAgICAgICB0aGlzLnBhdXNlZCA9IGZhbHNlO1xuICAgICAgfVxuICAgIH07XG4gICAgYnlJZCgnYnRuLXNldHRpbmdzLWNsb3NlJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCBjbG9zZVNldHRpbmdzKTtcbiAgICBieUlkKCdidG4tc2V0dGluZ3MtZG9uZScpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgY2xvc2VTZXR0aW5ncyk7XG5cbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCd0b2dnbGUtbXVzaWMnKS5hZGRFdmVudExpc3RlbmVyKCdjaGFuZ2UnLCAoZSkgPT4ge1xuICAgICAgdGhpcy5zZXR0aW5ncy5tdXNpY0VuYWJsZWQgPSAoZS50YXJnZXQgYXMgSFRNTElucHV0RWxlbWVudCkuY2hlY2tlZDtcbiAgICAgIHRoaXMuYXVkaW8uYXBwbHlTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICAgIHZvaWQgc2F2ZVNldHRpbmdzKHRoaXMuc2V0dGluZ3MpO1xuICAgICAgdGhpcy5zeW5jU2V0dGluZ3NVSSgpO1xuICAgIH0pO1xuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ3RvZ2dsZS1zZngnKS5hZGRFdmVudExpc3RlbmVyKCdjaGFuZ2UnLCAoZSkgPT4ge1xuICAgICAgdGhpcy5zZXR0aW5ncy5zZnhFbmFibGVkID0gKGUudGFyZ2V0IGFzIEhUTUxJbnB1dEVsZW1lbnQpLmNoZWNrZWQ7XG4gICAgICB0aGlzLmF1ZGlvLmFwcGx5U2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgICB2b2lkIHNhdmVTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICAgIHRoaXMuc3luY1NldHRpbmdzVUkoKTtcbiAgICAgIGlmICh0aGlzLnNldHRpbmdzLnNmeEVuYWJsZWQpIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgfSk7XG4gICAgYnlJZDxIVE1MSW5wdXRFbGVtZW50PigndG9nZ2xlLWF1dG9jbGVhcicpLmFkZEV2ZW50TGlzdGVuZXIoJ2NoYW5nZScsIChlKSA9PiB7XG4gICAgICB0aGlzLnNldHRpbmdzLmF1dG9DbGVhck5vdGVzID0gKGUudGFyZ2V0IGFzIEhUTUxJbnB1dEVsZW1lbnQpLmNoZWNrZWQ7XG4gICAgICB2b2lkIHNhdmVTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICB9KTtcbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCd0b2dnbGUtaGlnaGxpZ2h0JykuYWRkRXZlbnRMaXN0ZW5lcignY2hhbmdlJywgKGUpID0+IHtcbiAgICAgIHRoaXMuc2V0dGluZ3MuaGlnaGxpZ2h0U2FtZURpZ2l0cyA9IChlLnRhcmdldCBhcyBIVE1MSW5wdXRFbGVtZW50KS5jaGVja2VkO1xuICAgICAgdm9pZCBzYXZlU2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgfSk7XG5cbiAgICAvLyBSZXN1bHQgbW9kYWxcbiAgICBieUlkKCdidG4tcmVzdWx0LWNvbnRpbnVlJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5tYXhNaXN0YWtlcyArPSAxO1xuICAgICAgdGhpcy5nYW1lT3ZlciA9IGZhbHNlO1xuICAgICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICAgIHRoaXMubW9kYWxSZXN1bHQuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG4gICAgfSk7XG4gICAgYnlJZCgnYnRuLXJlc3VsdC1hZ2FpbicpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuY2xvc2VBbGxNb2RhbHMoKTtcbiAgICAgIHRoaXMuc3RhcnROZXdHYW1lKHRoaXMuc2VsZWN0ZWRWYXJpYW50LCB0aGlzLnNlbGVjdGVkU2l6ZSwgdGhpcy5zZWxlY3RlZERpZmZpY3VsdHkpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtbGInKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLmNsb3NlQWxsTW9kYWxzKCk7XG4gICAgICB0aGlzLm9wZW5MZWFkZXJib2FyZCgndGl0bGUnKTtcbiAgICB9KTtcbiAgICBieUlkKCdidG4tcmVzdWx0LW1lbnUnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLmNsb3NlQWxsTW9kYWxzKCk7XG4gICAgICB0aGlzLnNob3dTY3JlZW4oJ3RpdGxlJyk7XG4gICAgfSk7XG5cbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigna2V5ZG93bicsIChldikgPT4gdGhpcy5oYW5kbGVLZXlEb3duKGV2KSk7XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3Jlc2l6ZScsICgpID0+IHtcbiAgICAgIHRoaXMucmVzaXplQm9hcmQoKTtcbiAgICAgIHRoaXMuZmlyZXdvcmtzLnJlc2l6ZSgpO1xuICAgIH0pO1xuICAgIGlmICh0eXBlb2YgUmVzaXplT2JzZXJ2ZXIgIT09ICd1bmRlZmluZWQnKSB7XG4gICAgICBjb25zdCBybyA9IG5ldyBSZXNpemVPYnNlcnZlcigoKSA9PiB0aGlzLnJlc2l6ZUJvYXJkKCkpO1xuICAgICAgcm8ub2JzZXJ2ZSh0aGlzLmJvYXJkV3JhcCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSB1bmxvY2tBdWRpbygpOiB2b2lkIHtcbiAgICB0aGlzLmF1ZGlvLnVubG9ja0FuZExvYWQoKTtcbiAgfVxuXG4gIHByaXZhdGUgc2hvd1NjcmVlbihzY3JlZW46IFNjcmVlbklkKTogdm9pZCB7XG4gICAgdGhpcy5jdXJyZW50U2NyZWVuID0gc2NyZWVuO1xuICAgIGZvciAoY29uc3Qga2V5IG9mIE9iamVjdC5rZXlzKHRoaXMuc2NyZWVucykgYXMgU2NyZWVuSWRbXSkge1xuICAgICAgaWYgKGtleSA9PT0gJ2dhbWVvdmVyJykgY29udGludWU7XG4gICAgICB0aGlzLnNjcmVlbnNba2V5XS5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCBrZXkgPT09IHNjcmVlbik7XG4gICAgfVxuICAgIGlmIChzY3JlZW4gPT09ICdwbGF5aW5nJykge1xuICAgICAgcmVxdWVzdEFuaW1hdGlvbkZyYW1lKCgpID0+IHRoaXMucmVzaXplQm9hcmQoKSk7XG4gICAgfVxuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIG9wZW5MZWFkZXJib2FyZChyZXR1cm5UbzogU2NyZWVuSWQpOiB2b2lkIHtcbiAgICB0aGlzLnByZXZpb3VzU2NyZWVuID0gcmV0dXJuVG87XG4gICAgaWYgKHRoaXMucHV6emxlKSB7XG4gICAgICB0aGlzLmxiR2xvYmFsVmFyaWFudCA9IHRoaXMucHV6emxlLnZhcmlhbnQ7XG4gICAgfSBlbHNlIGlmICh0aGlzLmZlYXR1cmVkTW9kZSkge1xuICAgICAgdGhpcy5sYkdsb2JhbFZhcmlhbnQgPSB0aGlzLmZlYXR1cmVkTW9kZS52YXJpYW50O1xuICAgIH1cbiAgICB0aGlzLnN5bmNMZWFkZXJib2FyZEhlYWRlcigpO1xuICAgIHRoaXMuYnVpbGRMZWFkZXJib2FyZEZpbHRlcnMoKTtcbiAgICB0aGlzLnNob3dTY3JlZW4oJ2xlYWRlcmJvYXJkJyk7XG4gICAgaWYgKHRoaXMubGJUYWIgPT09ICdnbG9iYWwnKSB7XG4gICAgICB2b2lkIHRoaXMubG9hZEdsb2JhbExlYWRlcmJvYXJkKCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMucmVuZGVyTGVhZGVyYm9hcmQoKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGxvYWRHbG9iYWxMZWFkZXJib2FyZCgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCBzZXEgPSArK3RoaXMuZ2xvYmFsRmV0Y2hTZXE7XG4gICAgY29uc3QgbW9kZSA9IHRoaXMubGJHbG9iYWxWYXJpYW50O1xuICAgIHRoaXMuZ2xvYmFsTG9hZGluZyA9IHRydWU7XG4gICAgdGhpcy5nbG9iYWxFcnJvciA9IGZhbHNlO1xuICAgIHRoaXMuZ2xvYmFsRXJyb3JSZWFzb24gPSBudWxsO1xuICAgIHRoaXMuZ2xvYmFsRXJyb3JEZXRhaWwgPSAnJztcbiAgICB0aGlzLnJlbmRlckxlYWRlcmJvYXJkKCk7XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBmZXRjaEdsb2JhbExlYWRlcmJvYXJkKG1vZGUsIDUwKTtcbiAgICBpZiAoc2VxICE9PSB0aGlzLmdsb2JhbEZldGNoU2VxKSByZXR1cm47XG5cbiAgICB0aGlzLmdsb2JhbExvYWRpbmcgPSBmYWxzZTtcbiAgICBpZiAocmVzdWx0Lm9rKSB7XG4gICAgICB0aGlzLmdsb2JhbEVudHJpZXMgPSByZXN1bHQuZW50cmllcztcbiAgICAgIHRoaXMuZ2xvYmFsRXJyb3IgPSBmYWxzZTtcbiAgICAgIHRoaXMuZ2xvYmFsRXJyb3JSZWFzb24gPSBudWxsO1xuICAgICAgdGhpcy5nbG9iYWxFcnJvckRldGFpbCA9ICcnO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLmdsb2JhbEVudHJpZXMgPSBbXTtcbiAgICAgIHRoaXMuZ2xvYmFsRXJyb3IgPSB0cnVlO1xuICAgICAgdGhpcy5nbG9iYWxFcnJvclJlYXNvbiA9IHJlc3VsdC5yZWFzb24gPz8gJ25ldHdvcmsnO1xuICAgICAgdGhpcy5nbG9iYWxFcnJvckRldGFpbCA9IHJlc3VsdC5lcnJvciA/PyAnJztcbiAgICB9XG4gICAgdGhpcy5yZW5kZXJMZWFkZXJib2FyZCgpO1xuICB9XG5cbiAgcHJpdmF0ZSB1cGRhdGVEaWZmaWN1bHR5SGVhZGVyKCk6IHZvaWQge1xuICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUodGhpcy5zZXR0aW5ncy5sYW5ndWFnZSk7XG4gICAgY29uc3QgdkNmZyA9IGdldFZhcmlhbnRDb25maWcodGhpcy5zZWxlY3RlZFZhcmlhbnQpO1xuICAgIGNvbnN0IHZ0ID0gYi52YXJpYW50c1t0aGlzLnNlbGVjdGVkVmFyaWFudF07XG4gICAgY29uc3QgYmFja0xhYmVsID0gYnlJZCgnZGlmZi1iYWNrLWxhYmVsJyk7XG4gICAgY29uc3Qgc3RlcFBpbGwgPSBieUlkKCdkaWZmLXN0ZXAtcGlsbCcpO1xuICAgIGNvbnN0IHNlbFBpbGwgPSBieUlkKCdkaWZmLXNlbGVjdGlvbi1waWxsJyk7XG4gICAgY29uc3QgcnVsZUVsID0gYnlJZCgnZGlmZi1ydWxlLXN1bW1hcnknKTtcblxuICAgIGlmICh2Q2ZnLnN1cHBvcnRzU2l6ZXMpIHtcbiAgICAgIGJhY2tMYWJlbC50ZXh0Q29udGVudCA9IGIuZ3JpZFNpemVCYWNrO1xuICAgICAgc3RlcFBpbGwudGV4dENvbnRlbnQgPSBiLnN0ZXAzb2YzO1xuICAgICAgc2VsUGlsbC50ZXh0Q29udGVudCA9IGAke3Z0LnNob3J0TmFtZX0gXHUwMEI3ICR7dGhpcy5zZWxlY3RlZFNpemV9XHUwMEQ3JHt0aGlzLnNlbGVjdGVkU2l6ZX1gO1xuICAgIH0gZWxzZSB7XG4gICAgICBiYWNrTGFiZWwudGV4dENvbnRlbnQgPSBiLnZhcmlhbnRzQmFjaztcbiAgICAgIHN0ZXBQaWxsLnRleHRDb250ZW50ID0gYi5zdGVwMm9mMjtcbiAgICAgIHNlbFBpbGwudGV4dENvbnRlbnQgPSBgJHt2dC5uYW1lfSBcdTAwQjcgJHt2dC5zaXplVGFnfWA7XG4gICAgfVxuICAgIHJ1bGVFbC50ZXh0Q29udGVudCA9IHZ0LnJ1bGVTdW1tYXJ5O1xuICAgIHRoaXMucmVuZGVyRGlmZmljdWx0eUNhcmRzKCk7XG4gIH1cblxuICBwcml2YXRlIHN0YXJ0TmV3R2FtZShcbiAgICB2YXJpYW50OiBWYXJpYW50SWQsXG4gICAgc2l6ZTogR3JpZFNpemUsXG4gICAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkXG4gICk6IHZvaWQge1xuICAgIGNvbnN0IHZDZmcgPSBnZXRWYXJpYW50Q29uZmlnKHZhcmlhbnQpO1xuICAgIHRoaXMuc2VsZWN0ZWRWYXJpYW50ID0gdmFyaWFudDtcbiAgICB0aGlzLnNlbGVjdGVkU2l6ZSA9IHZDZmcuc3VwcG9ydHNTaXplcyA/IHNpemUgOiB2Q2ZnLmRlZmF1bHRTaXplO1xuICAgIHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5ID0gZGlmZmljdWx0eTtcblxuICAgIHRoaXMuZmVhdHVyZWRNb2RlID0ge1xuICAgICAgdmFyaWFudDogdGhpcy5zZWxlY3RlZFZhcmlhbnQsXG4gICAgICBzaXplOiB0aGlzLnNlbGVjdGVkU2l6ZSxcbiAgICAgIGRpZmZpY3VsdHk6IHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5LFxuICAgIH07XG4gICAgdGhpcy5mZWF0dXJlZE1vZGVUb3VjaGVkID0gdHJ1ZTtcbiAgICB2b2lkIHNhdmVGZWF0dXJlZE1vZGUodGhpcy5mZWF0dXJlZE1vZGUpO1xuICAgIHRoaXMuc3luY0ZlYXR1cmVkQmFubmVyKCk7XG5cbiAgICBjb25zdCBwcm9nS2V5ID0gbWFrZVByb2dyZXNzaW9uS2V5KFxuICAgICAgdGhpcy5zZWxlY3RlZFZhcmlhbnQsXG4gICAgICB0aGlzLnNlbGVjdGVkU2l6ZSxcbiAgICAgIHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5XG4gICAgKTtcbiAgICBjb25zdCBuZXh0U3RhZ2UgPSAodGhpcy5wcm9ncmVzc2lvbltwcm9nS2V5XSA/PyAwKSArIDE7XG4gICAgdGhpcy5wcm9ncmVzc2lvbltwcm9nS2V5XSA9IG5leHRTdGFnZTtcbiAgICB2b2lkIHNhdmVQcm9ncmVzc2lvbih0aGlzLnByb2dyZXNzaW9uKTtcblxuICAgIHRoaXMucHV6emxlID0gZ2VuZXJhdGVQdXp6bGUoXG4gICAgICB0aGlzLnNlbGVjdGVkVmFyaWFudCxcbiAgICAgIHRoaXMuc2VsZWN0ZWRTaXplLFxuICAgICAgdGhpcy5zZWxlY3RlZERpZmZpY3VsdHksXG4gICAgICBuZXh0U3RhZ2VcbiAgICApO1xuICAgIHRoaXMucmVuZGVyRGlmZmljdWx0eUNhcmRzKCk7XG4gICAgdGhpcy5yZXNldEJvYXJkRnJvbVB1enpsZSgpO1xuICAgIHRoaXMuYm9hcmRDYW52YXMucmVzZXRWaWV3KCk7XG4gICAgdGhpcy5jbG9zZUFsbE1vZGFscygpO1xuICAgIHRoaXMuc2hvd1NjcmVlbigncGxheWluZycpO1xuICAgIHRoaXMuYnVpbGROdW1wYWQoKTtcbiAgICB0aGlzLnN5bmNWYXJpYW50TGVnZW5kKCk7XG4gICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICAgIHRoaXMucmVzaXplQm9hcmQoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVzdGFydEN1cnJlbnRQdXp6bGUoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIHRoaXMucmVzZXRCb2FyZEZyb21QdXp6bGUoKTtcbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG4gIH1cblxuICBwcml2YXRlIHJlc2V0Qm9hcmRGcm9tUHV6emxlKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBjb25zdCB7IHJvd3MsIGNvbHMgfSA9IHRoaXMucHV6emxlO1xuICAgIHRoaXMudmFsdWVzID0gdGhpcy5wdXp6bGUuZ2l2ZW5zLm1hcCgocm93KSA9PiByb3cuc2xpY2UoKSk7XG4gICAgdGhpcy5ub3RlcyA9IEFycmF5LmZyb20oeyBsZW5ndGg6IHJvd3MgfSwgKCkgPT5cbiAgICAgIEFycmF5LmZyb20oeyBsZW5ndGg6IGNvbHMgfSwgKCkgPT4gbmV3IFNldDxudW1iZXI+KCkpXG4gICAgKTtcbiAgICB0aGlzLndyb25nTWFzayA9IEFycmF5LmZyb20oeyBsZW5ndGg6IHJvd3MgfSwgKCkgPT5cbiAgICAgIG5ldyBBcnJheTxib29sZWFuPihjb2xzKS5maWxsKGZhbHNlKVxuICAgICk7XG4gICAgdGhpcy5oaXN0b3J5ID0gW107XG4gICAgdGhpcy5ub3Rlc01vZGUgPSBmYWxzZTtcbiAgICB0aGlzLmhpbnRzTGVmdCA9IHRoaXMucHV6emxlLnZhcmlhbnQgPT09ICdzYW11cmFpJyA/IDUgOiAzO1xuICAgIHRoaXMuaGludHNVc2VkID0gMDtcbiAgICB0aGlzLm1pc3Rha2VzID0gMDtcbiAgICB0aGlzLm1heE1pc3Rha2VzID0gdGhpcy5wdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknID8gNSA6IDM7XG4gICAgdGhpcy5saXZlU2NvcmUgPSAwO1xuICAgIHRoaXMuZmluYWxCcmVha2Rvd24gPSBudWxsO1xuICAgIHRoaXMuc2NvcmVTYXZlZEZvclJ1biA9IGZhbHNlO1xuICAgIHRoaXMuZ2xvYmFsU3luY2VkRm9yUnVuID0gZmFsc2U7XG4gICAgdGhpcy5lbGFwc2VkU2Vjb25kcyA9IDA7XG4gICAgdGhpcy5maWxsZWRDb3VudCA9IDA7XG4gICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICB0aGlzLndvbiA9IGZhbHNlO1xuICAgIHRoaXMuZ2FtZU92ZXIgPSBmYWxzZTtcbiAgICB0aGlzLmNvbXBsZXRlZFVuaXRzLmNsZWFyKCk7XG4gICAgdGhpcy5ib2FyZENhbnZhcy5jbGVhckFuaW1hdGlvbnMoKTtcbiAgICB0aGlzLmZpcmV3b3Jrcy5zdG9wKCk7XG5cbiAgICAvLyBTZWxlY3QgZmlyc3QgZW1wdHkgYWN0aXZlIGNlbGxcbiAgICB0aGlzLnNlbGVjdGVkUm93ID0gMDtcbiAgICB0aGlzLnNlbGVjdGVkQ29sID0gMDtcbiAgICBvdXRlcjogZm9yIChsZXQgciA9IDA7IHIgPCByb3dzOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgY29sczsgYysrKSB7XG4gICAgICAgIGlmIChpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpICYmIHRoaXMucHV6emxlLmdpdmVuc1tyXVtjXSA9PT0gMCkge1xuICAgICAgICAgIHRoaXMuc2VsZWN0ZWRSb3cgPSByO1xuICAgICAgICAgIHRoaXMuc2VsZWN0ZWRDb2wgPSBjO1xuICAgICAgICAgIGJyZWFrIG91dGVyO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIHRoaXMuc3luY05vdGVzQnV0dG9uKCk7XG4gIH1cblxuICBwcml2YXRlIGJ1aWxkTnVtcGFkKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBjb25zdCBtYXhEaWdpdCA9IHRoaXMucHV6emxlLm1heERpZ2l0O1xuICAgIGNvbnN0IHBhZCA9IGJ5SWQoJ251bXBhZCcpO1xuICAgIHBhZC5pbm5lckhUTUwgPSAnJztcbiAgICBwYWQuY2xhc3NOYW1lID0gJ251bXBhZCc7XG4gICAgaWYgKG1heERpZ2l0ID09PSA0KSBwYWQuY2xhc3NMaXN0LmFkZCgnY29scy00Jyk7XG4gICAgZWxzZSBpZiAobWF4RGlnaXQgPT09IDYpIHBhZC5jbGFzc0xpc3QuYWRkKCdjb2xzLTYnKTtcbiAgICBlbHNlIGlmIChtYXhEaWdpdCA9PT0gOSkgcGFkLmNsYXNzTGlzdC5hZGQoJ2NvbHMtOScpO1xuICAgIGVsc2UgaWYgKG1heERpZ2l0ID09PSAxMikgcGFkLmNsYXNzTGlzdC5hZGQoJ2NvbHMtNi0ycm93Jyk7XG4gICAgZWxzZSBwYWQuY2xhc3NMaXN0LmFkZCgnY29scy04LTJyb3cnKTtcblxuICAgIGZvciAobGV0IGQgPSAxOyBkIDw9IG1heERpZ2l0OyBkKyspIHtcbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLnR5cGUgPSAnYnV0dG9uJztcbiAgICAgIGJ0bi5jbGFzc05hbWUgPSAnbnVtLWJ0bic7XG4gICAgICBidG4uZGF0YXNldC5kaWdpdCA9IFN0cmluZyhkKTtcbiAgICAgIGJ0bi5pbm5lckhUTUwgPSBgPHNwYW4gY2xhc3M9XCJudW0tZGlnaXRcIj4ke2RpZ2l0VG9TeW1ib2woZCl9PC9zcGFuPjxzcGFuIGNsYXNzPVwibnVtLXJlbVwiIGlkPVwibnVtLXJlbS0ke2R9XCI+PC9zcGFuPmA7XG4gICAgICBidG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgICAgdGhpcy5lbnRlckRpZ2l0KGQpO1xuICAgICAgfSk7XG4gICAgICBwYWQuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICB9XG4gICAgdGhpcy51cGRhdGVOdW1wYWRDb3VudHMoKTtcbiAgfVxuXG4gIHByaXZhdGUgdXBkYXRlTnVtcGFkQ291bnRzKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBjb25zdCB7IHJvd3MsIGNvbHMsIG1heERpZ2l0IH0gPSB0aGlzLnB1enpsZTtcbiAgICBjb25zdCB0b3RhbE5lZWRlZCA9IG5ldyBJbnQzMkFycmF5KG1heERpZ2l0ICsgMSk7XG4gICAgY29uc3QgcGxhY2VkID0gbmV3IEludDMyQXJyYXkobWF4RGlnaXQgKyAxKTtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgcm93czsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IGNvbHM7IGMrKykge1xuICAgICAgICBpZiAoIWlzQWN0aXZlQ2VsbCh0aGlzLnB1enpsZSwgciwgYykpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBzb2wgPSB0aGlzLnB1enpsZS5zb2x1dGlvbltyXVtjXTtcbiAgICAgICAgaWYgKHNvbCA+PSAxICYmIHNvbCA8PSBtYXhEaWdpdCkgdG90YWxOZWVkZWRbc29sXSsrO1xuICAgICAgICBjb25zdCB2ID0gdGhpcy52YWx1ZXNbcl1bY107XG4gICAgICAgIGlmICh2ID49IDEgJiYgdiA8PSBtYXhEaWdpdCAmJiAhdGhpcy53cm9uZ01hc2tbcl1bY10pIHtcbiAgICAgICAgICBwbGFjZWRbdl0rKztcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGNvbnN0IHBhZCA9IGJ5SWQoJ251bXBhZCcpO1xuICAgIGZvciAobGV0IGQgPSAxOyBkIDw9IG1heERpZ2l0OyBkKyspIHtcbiAgICAgIGNvbnN0IHJlbSA9IE1hdGgubWF4KDAsIHRvdGFsTmVlZGVkW2RdIC0gcGxhY2VkW2RdKTtcbiAgICAgIGNvbnN0IGJ0biA9IHBhZC5xdWVyeVNlbGVjdG9yPEhUTUxCdXR0b25FbGVtZW50PihgW2RhdGEtZGlnaXQ9XCIke2R9XCJdYCk7XG4gICAgICBpZiAoIWJ0bikgY29udGludWU7XG4gICAgICBidG4uY2xhc3NMaXN0LnRvZ2dsZSgnY29tcGxldGVkJywgcmVtID09PSAwKTtcbiAgICAgIGNvbnN0IHJlbUVsID0gYnRuLnF1ZXJ5U2VsZWN0b3I8SFRNTEVsZW1lbnQ+KCcubnVtLXJlbScpO1xuICAgICAgaWYgKHJlbUVsKSByZW1FbC50ZXh0Q29udGVudCA9IHJlbSA+IDAgPyBTdHJpbmcocmVtKSA6ICcnO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgc3luY1ZhcmlhbnRMZWdlbmQoKTogdm9pZCB7XG4gICAgY29uc3QgZWwgPSBieUlkKCd2YXJpYW50LWxlZ2VuZCcpO1xuICAgIGNvbnN0IHpvb21CYXIgPSBieUlkKCd6b29tLWJhcicpO1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHtcbiAgICAgIGVsLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgICAgem9vbUJhci5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCBpc1NhbXVyYWkgPSB0aGlzLnB1enpsZS52YXJpYW50ID09PSAnc2FtdXJhaSc7XG4gICAgem9vbUJhci5jbGFzc0xpc3QudG9nZ2xlKCdoaWRkZW4nLCAhaXNTYW11cmFpKTtcbiAgICB0aGlzLnN5bmNab29tTGFiZWwodGhpcy5ib2FyZENhbnZhcy5nZXRab29tKCkpO1xuXG4gICAgY29uc3QgbGVnZW5kSHRtbCA9IGdldEJ1bmRsZSh0aGlzLnNldHRpbmdzLmxhbmd1YWdlKS52YXJpYW50c1t0aGlzLnB1enpsZS52YXJpYW50XS5sZWdlbmRIdG1sO1xuICAgIGlmICghbGVnZW5kSHRtbCkge1xuICAgICAgZWwuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGVsLmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgIGVsLmlubmVySFRNTCA9IGxlZ2VuZEh0bWw7XG4gIH1cblxuICBwcml2YXRlIHN5bmNab29tTGFiZWwoejogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3QgbGFiZWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnem9vbS1sYWJlbCcpO1xuICAgIGlmIChsYWJlbCkgbGFiZWwudGV4dENvbnRlbnQgPSBgJHtNYXRoLnJvdW5kKHogKiAxMDApfSVgO1xuICB9XG5cbiAgcHVibGljIHNlbGVjdENlbGwocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSB8fCB0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG4gICAgaWYgKCFpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHJvdywgY29sKSkgcmV0dXJuO1xuICAgIHRoaXMuc2VsZWN0ZWRSb3cgPSByb3c7XG4gICAgdGhpcy5zZWxlY3RlZENvbCA9IGNvbDtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ3RhcCcpO1xuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwdWJsaWMgZW50ZXJEaWdpdChkaWdpdDogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSB8fCB0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG4gICAgaWYgKGRpZ2l0IDwgMSB8fCBkaWdpdCA+IHRoaXMucHV6emxlLm1heERpZ2l0KSByZXR1cm47XG4gICAgY29uc3QgciA9IHRoaXMuc2VsZWN0ZWRSb3c7XG4gICAgY29uc3QgYyA9IHRoaXMuc2VsZWN0ZWRDb2w7XG4gICAgaWYgKCFpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpKSByZXR1cm47XG5cbiAgICBpZiAodGhpcy5wdXp6bGUuZ2l2ZW5zW3JdW2NdID4gMCkgcmV0dXJuO1xuICAgIGlmICh0aGlzLnZhbHVlc1tyXVtjXSA9PT0gdGhpcy5wdXp6bGUuc29sdXRpb25bcl1bY10gJiYgIXRoaXMud3JvbmdNYXNrW3JdW2NdKSB7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgcHJldlZhbHVlID0gdGhpcy52YWx1ZXNbcl1bY107XG4gICAgY29uc3QgcHJldk5vdGVzID0gQXJyYXkuZnJvbSh0aGlzLm5vdGVzW3JdW2NdKTtcblxuICAgIGlmICh0aGlzLm5vdGVzTW9kZSkge1xuICAgICAgaWYgKHByZXZWYWx1ZSA+IDApIHtcbiAgICAgICAgdGhpcy52YWx1ZXNbcl1bY10gPSAwO1xuICAgICAgICB0aGlzLndyb25nTWFza1tyXVtjXSA9IGZhbHNlO1xuICAgICAgfVxuICAgICAgaWYgKHRoaXMubm90ZXNbcl1bY10uaGFzKGRpZ2l0KSkge1xuICAgICAgICB0aGlzLm5vdGVzW3JdW2NdLmRlbGV0ZShkaWdpdCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB0aGlzLm5vdGVzW3JdW2NdLmFkZChkaWdpdCk7XG4gICAgICB9XG4gICAgICB0aGlzLmhpc3RvcnkucHVzaCh7XG4gICAgICAgIHJvdzogcixcbiAgICAgICAgY29sOiBjLFxuICAgICAgICBwcmV2VmFsdWUsXG4gICAgICAgIHByZXZOb3RlcyxcbiAgICAgICAgbmV3VmFsdWU6IDAsXG4gICAgICAgIG5ld05vdGVzOiBBcnJheS5mcm9tKHRoaXMubm90ZXNbcl1bY10pLFxuICAgICAgICB3YXNDb3JyZWN0OiBmYWxzZSxcbiAgICAgICAgY2xlYXJlZFBlZXJOb3RlczogW10sXG4gICAgICB9KTtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnbm90ZScpO1xuICAgICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IGlzQ29ycmVjdCA9IHRoaXMucHV6emxlLnNvbHV0aW9uW3JdW2NdID09PSBkaWdpdDtcbiAgICB0aGlzLnZhbHVlc1tyXVtjXSA9IGRpZ2l0O1xuICAgIHRoaXMubm90ZXNbcl1bY10uY2xlYXIoKTtcbiAgICB0aGlzLndyb25nTWFza1tyXVtjXSA9ICFpc0NvcnJlY3Q7XG5cbiAgICBjb25zdCBjbGVhcmVkUGVlck5vdGVzOiBBcnJheTx7IHJvdzogbnVtYmVyOyBjb2w6IG51bWJlcjsgZGlnaXQ6IG51bWJlciB9PiA9IFtdO1xuXG4gICAgaWYgKGlzQ29ycmVjdCkge1xuICAgICAgdGhpcy5maWxsZWRDb3VudCA9IHRoaXMuY291bnRDb3JyZWN0RmlsbGVkKCk7XG4gICAgICB0aGlzLnJlZnJlc2hMaXZlU2NvcmUoKTtcblxuICAgICAgaWYgKHRoaXMuc2V0dGluZ3MuYXV0b0NsZWFyTm90ZXMpIHtcbiAgICAgICAgdGhpcy5jbGVhclBlZXJOb3RlcyhyLCBjLCBkaWdpdCwgY2xlYXJlZFBlZXJOb3Rlcyk7XG4gICAgICB9XG5cbiAgICAgIHRoaXMuYm9hcmRDYW52YXMudHJpZ2dlclB1bHNlKHIsIGMsICdwbGFjZScpO1xuICAgICAgdGhpcy5jaGVja05ld2x5Q29tcGxldGVkVW5pdHMociwgYyk7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ3BsYWNlJyk7XG4gICAgICBuYXZpZ2F0b3IudmlicmF0ZT8uKDEyKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5taXN0YWtlcysrO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyUHVsc2UociwgYywgJ21pc3Rha2UnKTtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnbWlzdGFrZScpO1xuICAgICAgbmF2aWdhdG9yLnZpYnJhdGU/LihbMjAsIDMwLCAyMF0pO1xuICAgIH1cblxuICAgIHRoaXMuaGlzdG9yeS5wdXNoKHtcbiAgICAgIHJvdzogcixcbiAgICAgIGNvbDogYyxcbiAgICAgIHByZXZWYWx1ZSxcbiAgICAgIHByZXZOb3RlcyxcbiAgICAgIG5ld1ZhbHVlOiBkaWdpdCxcbiAgICAgIG5ld05vdGVzOiBbXSxcbiAgICAgIHdhc0NvcnJlY3Q6IGlzQ29ycmVjdCxcbiAgICAgIGNsZWFyZWRQZWVyTm90ZXMsXG4gICAgfSk7XG5cbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG5cbiAgICBpZiAoaXNDb3JyZWN0ICYmIHRoaXMuZmlsbGVkQ291bnQgPj0gdGhpcy5wdXp6bGUudG90YWxCbGFua3MpIHtcbiAgICAgIHRoaXMuaGFuZGxlVmljdG9yeSgpO1xuICAgIH0gZWxzZSBpZiAoIWlzQ29ycmVjdCAmJiB0aGlzLm1pc3Rha2VzID49IHRoaXMubWF4TWlzdGFrZXMpIHtcbiAgICAgIHRoaXMuaGFuZGxlTWlzdGFrZUxpbWl0KCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByZWZyZXNoTGl2ZVNjb3JlKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHtcbiAgICAgIHRoaXMubGl2ZVNjb3JlID0gMDtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgdGhpcy5saXZlU2NvcmUgPSBjb21wdXRlTGl2ZVNjb3JlKHtcbiAgICAgIHZhcmlhbnQ6IHRoaXMucHV6emxlLnZhcmlhbnQsXG4gICAgICBzaXplOiB0aGlzLnB1enpsZS5zaXplLFxuICAgICAgZGlmZmljdWx0eTogdGhpcy5wdXp6bGUuZGlmZmljdWx0eSxcbiAgICAgIGZpbGxlZENvdW50OiB0aGlzLmZpbGxlZENvdW50LFxuICAgICAgdG90YWxCbGFua3M6IHRoaXMucHV6emxlLnRvdGFsQmxhbmtzLFxuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSBjbGVhclBlZXJOb3RlcyhcbiAgICByOiBudW1iZXIsXG4gICAgYzogbnVtYmVyLFxuICAgIGRpZ2l0OiBudW1iZXIsXG4gICAgb3V0OiBBcnJheTx7IHJvdzogbnVtYmVyOyBjb2w6IG51bWJlcjsgZGlnaXQ6IG51bWJlciB9PlxuICApOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgZm9yIChjb25zdCBbcHIsIHBjXSBvZiBnZXRQZWVycyh0aGlzLnB1enpsZSwgciwgYykpIHtcbiAgICAgIGlmICh0aGlzLm5vdGVzW3ByXVtwY10uaGFzKGRpZ2l0KSkge1xuICAgICAgICB0aGlzLm5vdGVzW3ByXVtwY10uZGVsZXRlKGRpZ2l0KTtcbiAgICAgICAgb3V0LnB1c2goeyByb3c6IHByLCBjb2w6IHBjLCBkaWdpdCB9KTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGNoZWNrVW5pdENlbGxzKFxuICAgIGtleTogc3RyaW5nLFxuICAgIGNlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPlxuICApOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlIHx8IHRoaXMuY29tcGxldGVkVW5pdHMuaGFzKGtleSkpIHJldHVybjtcbiAgICBmb3IgKGNvbnN0IFtyciwgY2NdIG9mIGNlbGxzKSB7XG4gICAgICBpZiAodGhpcy52YWx1ZXNbcnJdW2NjXSAhPT0gdGhpcy5wdXp6bGUuc29sdXRpb25bcnJdW2NjXSkgcmV0dXJuO1xuICAgIH1cbiAgICB0aGlzLmNvbXBsZXRlZFVuaXRzLmFkZChrZXkpO1xuICAgIGZvciAoY29uc3QgW3JyLCBjY10gb2YgY2VsbHMpIHtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMudHJpZ2dlclB1bHNlKHJyLCBjYywgJ3VuaXQnKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGNoZWNrTmV3bHlDb21wbGV0ZWRVbml0cyhyOiBudW1iZXIsIGM6IG51bWJlcik6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBjb25zdCB7IHZhcmlhbnQsIHNpemUsIGJveFJvd3MsIGJveENvbHMgfSA9IHRoaXMucHV6emxlO1xuXG4gICAgaWYgKHZhcmlhbnQgPT09ICdjdWJlbmV0Jykge1xuICAgICAgZm9yIChjb25zdCBmIG9mIENVQkVfRkFDRVMpIHtcbiAgICAgICAgaWYgKHIgPj0gZi5yMCAmJiByIDwgZi5yMCArIDMgJiYgYyA+PSBmLmMwICYmIGMgPCBmLmMwICsgMykge1xuICAgICAgICAgIGNvbnN0IGNlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICAgICAgICAgIGZvciAobGV0IHJyID0gZi5yMDsgcnIgPCBmLnIwICsgMzsgcnIrKykge1xuICAgICAgICAgICAgZm9yIChsZXQgY2MgPSBmLmMwOyBjYyA8IGYuYzAgKyAzOyBjYysrKSBjZWxscy5wdXNoKFtyciwgY2NdKTtcbiAgICAgICAgICB9XG4gICAgICAgICAgdGhpcy5jaGVja1VuaXRDZWxscyhgZmFjZS0ke2YuaWR9YCwgY2VsbHMpO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgaWYgKHZhcmlhbnQgPT09ICdzYW11cmFpJykge1xuICAgICAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgICAgIGlmIChyID49IHNnLnIwICYmIHIgPCBzZy5yMCArIDkgJiYgYyA+PSBzZy5jMCAmJiBjIDwgc2cuYzAgKyA5KSB7XG4gICAgICAgICAgY29uc3Qgcm93Q2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICAgICAgY29uc3QgY29sQ2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCA5OyBpKyspIHtcbiAgICAgICAgICAgIHJvd0NlbGxzLnB1c2goW3IsIHNnLmMwICsgaV0pO1xuICAgICAgICAgICAgY29sQ2VsbHMucHVzaChbc2cucjAgKyBpLCBjXSk7XG4gICAgICAgICAgfVxuICAgICAgICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYHMke3NnLmlkfS1yJHtyfWAsIHJvd0NlbGxzKTtcbiAgICAgICAgICB0aGlzLmNoZWNrVW5pdENlbGxzKGBzJHtzZy5pZH0tYyR7Y31gLCBjb2xDZWxscyk7XG5cbiAgICAgICAgICBjb25zdCBicjAgPSBzZy5yMCArIE1hdGguZmxvb3IoKHIgLSBzZy5yMCkgLyAzKSAqIDM7XG4gICAgICAgICAgY29uc3QgYmMwID0gc2cuYzAgKyBNYXRoLmZsb29yKChjIC0gc2cuYzApIC8gMykgKiAzO1xuICAgICAgICAgIGNvbnN0IGJveENlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICAgICAgICAgIGZvciAobGV0IHJyID0gYnIwOyByciA8IGJyMCArIDM7IHJyKyspIHtcbiAgICAgICAgICAgIGZvciAobGV0IGNjID0gYmMwOyBjYyA8IGJjMCArIDM7IGNjKyspIGJveENlbGxzLnB1c2goW3JyLCBjY10pO1xuICAgICAgICAgIH1cbiAgICAgICAgICB0aGlzLmNoZWNrVW5pdENlbGxzKGBzLWJveC0ke2JyMH0tJHtiYzB9YCwgYm94Q2VsbHMpO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgLy8gU3RhbmRhcmQgcmVjdGFuZ3VsYXIvc3F1YXJlIHZhcmlhbnRzXG4gICAgY29uc3Qgcm93Q2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgY29uc3QgY29sQ2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBzaXplOyBpKyspIHtcbiAgICAgIHJvd0NlbGxzLnB1c2goW3IsIGldKTtcbiAgICAgIGNvbENlbGxzLnB1c2goW2ksIGNdKTtcbiAgICB9XG4gICAgdGhpcy5jaGVja1VuaXRDZWxscyhgci0ke3J9YCwgcm93Q2VsbHMpO1xuICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYGMtJHtjfWAsIGNvbENlbGxzKTtcblxuICAgIGlmICh2YXJpYW50ID09PSAnamlnc2F3JyAmJiB0aGlzLnB1enpsZS5yZWdpb25NYXApIHtcbiAgICAgIGNvbnN0IHJlZyA9IHRoaXMucHV6emxlLnJlZ2lvbk1hcFtyXVtjXTtcbiAgICAgIGNvbnN0IHJlZ0NlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICAgICAgZm9yIChsZXQgcnIgPSAwOyByciA8IHNpemU7IHJyKyspIHtcbiAgICAgICAgZm9yIChsZXQgY2MgPSAwOyBjYyA8IHNpemU7IGNjKyspIHtcbiAgICAgICAgICBpZiAodGhpcy5wdXp6bGUucmVnaW9uTWFwW3JyXVtjY10gPT09IHJlZykgcmVnQ2VsbHMucHVzaChbcnIsIGNjXSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYHJlZy0ke3JlZ31gLCByZWdDZWxscyk7XG4gICAgfSBlbHNlIHtcbiAgICAgIGNvbnN0IGJyID0gTWF0aC5mbG9vcihyIC8gYm94Um93cyk7XG4gICAgICBjb25zdCBiYyA9IE1hdGguZmxvb3IoYyAvIGJveENvbHMpO1xuICAgICAgY29uc3QgYm94Q2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICBmb3IgKGxldCByciA9IGJyICogYm94Um93czsgcnIgPCAoYnIgKyAxKSAqIGJveFJvd3M7IHJyKyspIHtcbiAgICAgICAgZm9yIChsZXQgY2MgPSBiYyAqIGJveENvbHM7IGNjIDwgKGJjICsgMSkgKiBib3hDb2xzOyBjYysrKSB7XG4gICAgICAgICAgYm94Q2VsbHMucHVzaChbcnIsIGNjXSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYGItJHticn0tJHtiY31gLCBib3hDZWxscyk7XG4gICAgfVxuXG4gICAgaWYgKHZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgICBjb25zdCB3SWR4ID0gZ2V0V2luZG93SW5kZXgociwgYyk7XG4gICAgICBpZiAod0lkeCAhPT0gLTEpIHtcbiAgICAgICAgY29uc3QgdyA9IFdJTkRPV19CT1hFU1t3SWR4XTtcbiAgICAgICAgY29uc3Qgd0NlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICAgICAgICBmb3IgKGxldCByciA9IHcucjA7IHJyIDwgdy5yMCArIDM7IHJyKyspIHtcbiAgICAgICAgICBmb3IgKGxldCBjYyA9IHcuYzA7IGNjIDwgdy5jMCArIDM7IGNjKyspIHdDZWxscy5wdXNoKFtyciwgY2NdKTtcbiAgICAgICAgfVxuICAgICAgICB0aGlzLmNoZWNrVW5pdENlbGxzKGB3aW4tJHt3SWR4fWAsIHdDZWxscyk7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBjb3VudENvcnJlY3RGaWxsZWQoKTogbnVtYmVyIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm4gMDtcbiAgICBsZXQgY291bnQgPSAwO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgdGhpcy5wdXp6bGUucm93czsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHRoaXMucHV6emxlLmNvbHM7IGMrKykge1xuICAgICAgICBpZiAoXG4gICAgICAgICAgaXNBY3RpdmVDZWxsKHRoaXMucHV6emxlLCByLCBjKSAmJlxuICAgICAgICAgIHRoaXMucHV6emxlLmdpdmVuc1tyXVtjXSA9PT0gMCAmJlxuICAgICAgICAgIHRoaXMudmFsdWVzW3JdW2NdID09PSB0aGlzLnB1enpsZS5zb2x1dGlvbltyXVtjXSAmJlxuICAgICAgICAgICF0aGlzLndyb25nTWFza1tyXVtjXVxuICAgICAgICApIHtcbiAgICAgICAgICBjb3VudCsrO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiBjb3VudDtcbiAgfVxuXG4gIHByaXZhdGUgdW5kb01vdmUoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSB8fCB0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG4gICAgY29uc3QgbGFzdCA9IHRoaXMuaGlzdG9yeS5wb3AoKTtcbiAgICBpZiAoIWxhc3QpIHJldHVybjtcblxuICAgIHRoaXMudmFsdWVzW2xhc3Qucm93XVtsYXN0LmNvbF0gPSBsYXN0LnByZXZWYWx1ZTtcbiAgICB0aGlzLm5vdGVzW2xhc3Qucm93XVtsYXN0LmNvbF0gPSBuZXcgU2V0KGxhc3QucHJldk5vdGVzKTtcbiAgICB0aGlzLndyb25nTWFza1tsYXN0LnJvd11bbGFzdC5jb2xdID1cbiAgICAgIGxhc3QucHJldlZhbHVlID4gMCAmJiBsYXN0LnByZXZWYWx1ZSAhPT0gdGhpcy5wdXp6bGUuc29sdXRpb25bbGFzdC5yb3ddW2xhc3QuY29sXTtcblxuICAgIGZvciAoY29uc3QgaXRlbSBvZiBsYXN0LmNsZWFyZWRQZWVyTm90ZXMpIHtcbiAgICAgIHRoaXMubm90ZXNbaXRlbS5yb3ddW2l0ZW0uY29sXS5hZGQoaXRlbS5kaWdpdCk7XG4gICAgfVxuXG4gICAgdGhpcy5zZWxlY3RlZFJvdyA9IGxhc3Qucm93O1xuICAgIHRoaXMuc2VsZWN0ZWRDb2wgPSBsYXN0LmNvbDtcbiAgICB0aGlzLmZpbGxlZENvdW50ID0gdGhpcy5jb3VudENvcnJlY3RGaWxsZWQoKTtcbiAgICB0aGlzLnJlZnJlc2hMaXZlU2NvcmUoKTtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ2VyYXNlJyk7XG4gICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICB9XG5cbiAgcHJpdmF0ZSBlcmFzZVNlbGVjdGVkKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgdGhpcy5wYXVzZWQgfHwgdGhpcy5nYW1lT3ZlcikgcmV0dXJuO1xuICAgIGNvbnN0IHIgPSB0aGlzLnNlbGVjdGVkUm93O1xuICAgIGNvbnN0IGMgPSB0aGlzLnNlbGVjdGVkQ29sO1xuICAgIGlmICghaXNBY3RpdmVDZWxsKHRoaXMucHV6emxlLCByLCBjKSB8fCB0aGlzLnB1enpsZS5naXZlbnNbcl1bY10gPiAwKSByZXR1cm47XG4gICAgY29uc3QgcHJldlZhbHVlID0gdGhpcy52YWx1ZXNbcl1bY107XG4gICAgY29uc3QgcHJldk5vdGVzID0gQXJyYXkuZnJvbSh0aGlzLm5vdGVzW3JdW2NdKTtcbiAgICBpZiAocHJldlZhbHVlID09PSAwICYmIHByZXZOb3Rlcy5sZW5ndGggPT09IDApIHJldHVybjtcblxuICAgIHRoaXMudmFsdWVzW3JdW2NdID0gMDtcbiAgICB0aGlzLndyb25nTWFza1tyXVtjXSA9IGZhbHNlO1xuICAgIHRoaXMubm90ZXNbcl1bY10uY2xlYXIoKTtcbiAgICB0aGlzLmhpc3RvcnkucHVzaCh7XG4gICAgICByb3c6IHIsXG4gICAgICBjb2w6IGMsXG4gICAgICBwcmV2VmFsdWUsXG4gICAgICBwcmV2Tm90ZXMsXG4gICAgICBuZXdWYWx1ZTogMCxcbiAgICAgIG5ld05vdGVzOiBbXSxcbiAgICAgIHdhc0NvcnJlY3Q6IGZhbHNlLFxuICAgICAgY2xlYXJlZFBlZXJOb3RlczogW10sXG4gICAgfSk7XG4gICAgdGhpcy5maWxsZWRDb3VudCA9IHRoaXMuY291bnRDb3JyZWN0RmlsbGVkKCk7XG4gICAgdGhpcy5yZWZyZXNoTGl2ZVNjb3JlKCk7XG4gICAgdGhpcy5hdWRpby5wbGF5KCdlcmFzZScpO1xuICAgIHRoaXMuc3luY1BsYXlpbmdIVUQoKTtcbiAgfVxuXG4gIHByaXZhdGUgdG9nZ2xlTm90ZXNNb2RlKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG4gICAgdGhpcy5ub3Rlc01vZGUgPSAhdGhpcy5ub3Rlc01vZGU7XG4gICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICB0aGlzLnN5bmNOb3Rlc0J1dHRvbigpO1xuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIHN5bmNOb3Rlc0J1dHRvbigpOiB2b2lkIHtcbiAgICBjb25zdCBiID0gZ2V0QnVuZGxlKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UpO1xuICAgIGNvbnN0IGJ0biA9IGJ5SWQoJ2J0bi1ub3RlcycpO1xuICAgIGNvbnN0IGJhZGdlID0gYnlJZCgnbm90ZXMtYmFkZ2UnKTtcbiAgICBidG4uY2xhc3NMaXN0LnRvZ2dsZSgnYWN0aXZlJywgdGhpcy5ub3Rlc01vZGUpO1xuICAgIGJ0bi5zZXRBdHRyaWJ1dGUoJ2FyaWEtcHJlc3NlZCcsIFN0cmluZyh0aGlzLm5vdGVzTW9kZSkpO1xuICAgIGJhZGdlLnRleHRDb250ZW50ID0gdGhpcy5ub3Rlc01vZGUgPyBiLm5vdGVzT24gOiBiLm5vdGVzT2ZmO1xuICB9XG5cbiAgcHJpdmF0ZSB1c2VIaW50KCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgdGhpcy5wYXVzZWQgfHwgdGhpcy5nYW1lT3ZlcikgcmV0dXJuO1xuICAgIGlmICh0aGlzLmhpbnRzTGVmdCA8PSAwKSB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ21pc3Rha2UnKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBsZXQgdGFyZ2V0UiA9IHRoaXMuc2VsZWN0ZWRSb3c7XG4gICAgbGV0IHRhcmdldEMgPSB0aGlzLnNlbGVjdGVkQ29sO1xuICAgIGNvbnN0IGlzVW5zb2x2ZWQgPSAocjogbnVtYmVyLCBjOiBudW1iZXIpID0+XG4gICAgICBpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUhLCByLCBjKSAmJlxuICAgICAgdGhpcy5wdXp6bGUhLmdpdmVuc1tyXVtjXSA9PT0gMCAmJlxuICAgICAgKHRoaXMudmFsdWVzW3JdW2NdICE9PSB0aGlzLnB1enpsZSEuc29sdXRpb25bcl1bY10gfHwgdGhpcy53cm9uZ01hc2tbcl1bY10pO1xuXG4gICAgaWYgKCFpc1Vuc29sdmVkKHRhcmdldFIsIHRhcmdldEMpKSB7XG4gICAgICBsZXQgZm91bmQgPSBmYWxzZTtcbiAgICAgIGZvciAobGV0IHIgPSAwOyByIDwgdGhpcy5wdXp6bGUucm93cyAmJiAhZm91bmQ7IHIrKykge1xuICAgICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHRoaXMucHV6emxlLmNvbHM7IGMrKykge1xuICAgICAgICAgIGlmIChpc1Vuc29sdmVkKHIsIGMpKSB7XG4gICAgICAgICAgICB0YXJnZXRSID0gcjtcbiAgICAgICAgICAgIHRhcmdldEMgPSBjO1xuICAgICAgICAgICAgZm91bmQgPSB0cnVlO1xuICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICB9XG4gICAgICBpZiAoIWZvdW5kKSByZXR1cm47XG4gICAgfVxuXG4gICAgdGhpcy5oaW50c0xlZnQtLTtcbiAgICB0aGlzLmhpbnRzVXNlZCsrO1xuICAgIHRoaXMuc2VsZWN0ZWRSb3cgPSB0YXJnZXRSO1xuICAgIHRoaXMuc2VsZWN0ZWRDb2wgPSB0YXJnZXRDO1xuICAgIGNvbnN0IGNvcnJlY3REaWdpdCA9IHRoaXMucHV6emxlLnNvbHV0aW9uW3RhcmdldFJdW3RhcmdldENdO1xuICAgIHRoaXMudmFsdWVzW3RhcmdldFJdW3RhcmdldENdID0gY29ycmVjdERpZ2l0O1xuICAgIHRoaXMud3JvbmdNYXNrW3RhcmdldFJdW3RhcmdldENdID0gZmFsc2U7XG4gICAgdGhpcy5ub3Rlc1t0YXJnZXRSXVt0YXJnZXRDXS5jbGVhcigpO1xuICAgIGlmICh0aGlzLnNldHRpbmdzLmF1dG9DbGVhck5vdGVzKSB7XG4gICAgICB0aGlzLmNsZWFyUGVlck5vdGVzKHRhcmdldFIsIHRhcmdldEMsIGNvcnJlY3REaWdpdCwgW10pO1xuICAgIH1cblxuICAgIHRoaXMuZmlsbGVkQ291bnQgPSB0aGlzLmNvdW50Q29ycmVjdEZpbGxlZCgpO1xuICAgIHRoaXMucmVmcmVzaExpdmVTY29yZSgpO1xuICAgIHRoaXMuYm9hcmRDYW52YXMudHJpZ2dlclB1bHNlKHRhcmdldFIsIHRhcmdldEMsICdoaW50Jyk7XG4gICAgdGhpcy5hdWRpby5wbGF5KCdoaW50Jyk7XG4gICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuXG4gICAgaWYgKHRoaXMuZmlsbGVkQ291bnQgPj0gdGhpcy5wdXp6bGUudG90YWxCbGFua3MpIHtcbiAgICAgIHRoaXMuaGFuZGxlVmljdG9yeSgpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgZ2V0UGxheWVyVmFyaWFudFRvdGFsKHZhcmlhbnQ6IFZhcmlhbnRJZCk6IG51bWJlciB7XG4gICAgY29uc3Qga2V5TmFtZSA9IHNhbml0aXplTmlja25hbWUodGhpcy5uaWNrbmFtZSkudHJpbSgpLnRvTG93ZXJDYXNlKCk7XG4gICAgY29uc3QgZXhpc3RpbmcgPSB0aGlzLmxlYWRlcmJvYXJkLmZpbmQoXG4gICAgICAoZSkgPT4gZS52YXJpYW50ID09PSB2YXJpYW50ICYmIGUubmlja25hbWUudHJpbSgpLnRvTG93ZXJDYXNlKCkgPT09IGtleU5hbWVcbiAgICApO1xuICAgIHJldHVybiBleGlzdGluZyA/IGV4aXN0aW5nLnNjb3JlIDogMDtcbiAgfVxuXG4gIHByaXZhdGUgZ2V0VmFyaWFudFRvcFNjb3JlKHZhcmlhbnQ6IFZhcmlhbnRJZCk6IG51bWJlciB7XG4gICAgbGV0IHRvcCA9IDA7XG4gICAgZm9yIChjb25zdCBlIG9mIHRoaXMubGVhZGVyYm9hcmQpIHtcbiAgICAgIGlmIChlLnZhcmlhbnQgPT09IHZhcmlhbnQgJiYgZS5zY29yZSA+IHRvcCkge1xuICAgICAgICB0b3AgPSBlLnNjb3JlO1xuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gdG9wO1xuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVWaWN0b3J5KCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICB0aGlzLndvbiA9IHRydWU7XG4gICAgdGhpcy5nYW1lT3ZlciA9IHRydWU7XG4gICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICB0aGlzLmF1ZGlvLnBsYXlWaWN0b3J5RmFuZmFyZSgpO1xuICAgIHRoaXMuYm9hcmRDYW52YXMudHJpZ2dlclZpY3RvcnlCdXJzdCgpO1xuICAgIG5hdmlnYXRvci52aWJyYXRlPy4oWzE1LCA0MCwgMjUsIDQwLCA0NV0pO1xuXG4gICAgY29uc3QgYnJlYWtkb3duID0gY29tcHV0ZUNvbXBsZXRpb25TY29yZSh7XG4gICAgICB2YXJpYW50OiB0aGlzLnB1enpsZS52YXJpYW50LFxuICAgICAgc2l6ZTogdGhpcy5wdXp6bGUuc2l6ZSxcbiAgICAgIGRpZmZpY3VsdHk6IHRoaXMucHV6emxlLmRpZmZpY3VsdHksXG4gICAgICBlbGFwc2VkU2Vjb25kczogdGhpcy5lbGFwc2VkU2Vjb25kcyxcbiAgICAgIG1pc3Rha2VzOiB0aGlzLm1pc3Rha2VzLFxuICAgICAgaGludHNVc2VkOiB0aGlzLmhpbnRzVXNlZCxcbiAgICAgIGxpdmVTY29yZTogdGhpcy5saXZlU2NvcmUsXG4gICAgfSk7XG4gICAgdGhpcy5maW5hbEJyZWFrZG93biA9IGJyZWFrZG93bjtcbiAgICB0aGlzLmxpdmVTY29yZSA9IGJyZWFrZG93bi50b3RhbFNjb3JlO1xuICAgIHRoaXMubGFzdFNhdmVkVmFyaWFudFRvdGFsID1cbiAgICAgIHRoaXMuZ2V0UGxheWVyVmFyaWFudFRvdGFsKHRoaXMucHV6emxlLnZhcmlhbnQpICsgYnJlYWtkb3duLnRvdGFsU2NvcmU7XG4gICAgaWYgKHRoaXMubGFzdFNhdmVkVmFyaWFudFRvdGFsID4gdGhpcy5iZXN0U2NvcmUpIHtcbiAgICAgIHRoaXMuYmVzdFNjb3JlID0gdGhpcy5sYXN0U2F2ZWRWYXJpYW50VG90YWw7XG4gICAgfVxuXG4gICAgdGhpcy5zaG93UmVzdWx0TW9kYWwodHJ1ZSk7XG4gICAgdGhpcy5maXJld29ya3Muc3RhcnQoKTtcbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG4gICAgdm9pZCB0aGlzLmF1dG9TYXZlVmljdG9yeVNjb3JlKCk7XG4gIH1cblxuICBwcml2YXRlIGhhbmRsZU1pc3Rha2VMaW1pdCgpOiB2b2lkIHtcbiAgICB0aGlzLndvbiA9IGZhbHNlO1xuICAgIHRoaXMuZ2FtZU92ZXIgPSB0cnVlO1xuICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgdGhpcy5maXJld29ya3Muc3RvcCgpO1xuICAgIHRoaXMuc2hvd1Jlc3VsdE1vZGFsKGZhbHNlKTtcbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG4gIH1cblxuICBwcml2YXRlIHNob3dSZXN1bHRNb2RhbChpc1dpbjogYm9vbGVhbik6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBjb25zdCBsYW5nID0gdGhpcy5zZXR0aW5ncy5sYW5ndWFnZTtcbiAgICBjb25zdCBiID0gZ2V0QnVuZGxlKGxhbmcpO1xuICAgIGNvbnN0IGROYW1lID0gYi5kaWZmaWN1bHRpZXNbdGhpcy5wdXp6bGUuZGlmZmljdWx0eV0ubmFtZTtcblxuICAgIGNvbnN0IGljb24gPSBieUlkKCdyZXN1bHQtaWNvbicpO1xuICAgIGNvbnN0IHRpdGxlID0gYnlJZCgncmVzdWx0LXRpdGxlJyk7XG4gICAgY29uc3Qgc3VidGl0bGUgPSBieUlkKCdyZXN1bHQtc3VidGl0bGUnKTtcbiAgICBjb25zdCBicmVha2Rvd25FbCA9IGJ5SWQoJ3Jlc3VsdC1icmVha2Rvd24nKTtcbiAgICBjb25zdCBhdXRvc2F2ZUJhbm5lciA9IGJ5SWQoJ2F1dG9zYXZlLWJhbm5lcicpO1xuICAgIGNvbnN0IGF1dG9zYXZlVGV4dCA9IGJ5SWQoJ2F1dG9zYXZlLXRleHQnKTtcbiAgICBjb25zdCBjb250aW51ZUJ0biA9IGJ5SWQoJ2J0bi1yZXN1bHQtY29udGludWUnKTtcblxuICAgIHN1YnRpdGxlLnRleHRDb250ZW50ID0gYCR7Zm9ybWF0VmFyaWFudE1vZGVUYWcobGFuZywgdGhpcy5wdXp6bGUudmFyaWFudCwgdGhpcy5wdXp6bGUuc2l6ZSl9IFx1MDBCNyAke2ROYW1lfSAke2Zvcm1hdFN0YWdlQ29tcGFjdChsYW5nLCB0aGlzLnB1enpsZS5zdGFnZSl9IFx1MDBCNyAke2Zvcm1hdFRpbWUodGhpcy5lbGFwc2VkU2Vjb25kcyl9YDtcbiAgICB0aGlzLm1vZGFsUmVzdWx0LmNsYXNzTGlzdC50b2dnbGUoJ3ZpY3RvcnktbW9kZScsIGlzV2luKTtcblxuICAgIGlmIChpc1dpbiAmJiB0aGlzLmZpbmFsQnJlYWtkb3duKSB7XG4gICAgICBpY29uLnRleHRDb250ZW50ID0gJ1x1MjYwNSc7XG4gICAgICBpY29uLmNsYXNzTmFtZSA9ICdyZXN1bHQtaWNvbiB2aWN0b3J5JztcbiAgICAgIHRpdGxlLnRleHRDb250ZW50ID0gYi5wdXp6bGVTb2x2ZWQ7XG4gICAgICBjb25zdCBiZCA9IHRoaXMuZmluYWxCcmVha2Rvd247XG4gICAgICBicmVha2Rvd25FbC5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJzY29yZS1saW5lXCI+PHNwYW4+JHtiLmJhc2VQbGFjZW1lbnR9PC9zcGFuPjxzdHJvbmc+KyR7YmQuYmFzZVBvaW50cy50b0xvY2FsZVN0cmluZygpfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwic2NvcmUtbGluZVwiPjxzcGFuPiR7Yi50aW1lQm9udXN9PC9zcGFuPjxzdHJvbmc+KyR7YmQudGltZUJvbnVzLnRvTG9jYWxlU3RyaW5nKCl9PC9zdHJvbmc+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJzY29yZS1saW5lXCI+PHNwYW4+JHtiLmFjY3VyYWN5Qm9udXN9PC9zcGFuPjxzdHJvbmc+KyR7YmQuYWNjdXJhY3lCb251cy50b0xvY2FsZVN0cmluZygpfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwic2NvcmUtbGluZVwiPjxzcGFuPiR7Yi5kaWZmTXVsdGlwbGllcn08L3NwYW4+PHN0cm9uZz5cdTAwRDcke2JkLmRpZmZpY3VsdHlNdWx0aXBsaWVyfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwic2NvcmUtbGluZSB0b3RhbFwiPjxzcGFuPiR7Yi5maW5hbFNjb3JlfTwvc3Bhbj48c3Ryb25nPiR7YmQudG90YWxTY29yZS50b0xvY2FsZVN0cmluZygpfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgYDtcbiAgICAgIGF1dG9zYXZlVGV4dC50ZXh0Q29udGVudCA9XG4gICAgICAgIGZvcm1hdEF1dG9TYXZlZChcbiAgICAgICAgICBsYW5nLFxuICAgICAgICAgIHRoaXMubmlja25hbWUsXG4gICAgICAgICAgdGhpcy5wdXp6bGUudmFyaWFudCxcbiAgICAgICAgICBiZC50b3RhbFNjb3JlLFxuICAgICAgICAgIHRoaXMubGFzdFNhdmVkVmFyaWFudFRvdGFsXG4gICAgICAgICkgKyAodGhpcy5nbG9iYWxTeW5jZWRGb3JSdW4gPyBgICR7Yi5sYkdsb2JhbFN5bmNlZFN1ZmZpeH1gIDogJycpO1xuICAgICAgYXV0b3NhdmVCYW5uZXIuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgICBjb250aW51ZUJ0bi5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB9IGVsc2Uge1xuICAgICAgaWNvbi50ZXh0Q29udGVudCA9ICchJztcbiAgICAgIGljb24uY2xhc3NOYW1lID0gJ3Jlc3VsdC1pY29uIGxvc3MnO1xuICAgICAgdGl0bGUudGV4dENvbnRlbnQgPSBiLm1pc3Rha2VMaW1pdDtcbiAgICAgIGJyZWFrZG93bkVsLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2IucHJvZ3Jlc3N9PC9zcGFuPjxzdHJvbmc+JHt0aGlzLmZpbGxlZENvdW50fS8ke3RoaXMucHV6emxlLnRvdGFsQmxhbmtzfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwic2NvcmUtbGluZVwiPjxzcGFuPiR7Yi5taXN0YWtlc308L3NwYW4+PHN0cm9uZz4ke3RoaXMubWlzdGFrZXN9LyR7dGhpcy5tYXhNaXN0YWtlc308L3N0cm9uZz48L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2Iuc2NvcmVTb0Zhcn08L3NwYW4+PHN0cm9uZz4ke3RoaXMubGl2ZVNjb3JlLnRvTG9jYWxlU3RyaW5nKCl9PC9zdHJvbmc+PC9kaXY+XG4gICAgICBgO1xuICAgICAgYXV0b3NhdmVCYW5uZXIuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgICBjb250aW51ZUJ0bi5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICB9XG5cbiAgICB0aGlzLm1vZGFsUmVzdWx0LmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGF1dG9TYXZlVmljdG9yeVNjb3JlKCk6IFByb21pc2U8dm9pZD4ge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgIXRoaXMuZmluYWxCcmVha2Rvd24gfHwgdGhpcy5zY29yZVNhdmVkRm9yUnVuKSByZXR1cm47XG4gICAgdGhpcy5zY29yZVNhdmVkRm9yUnVuID0gdHJ1ZTtcblxuICAgIGNvbnN0IHB1enpsZVZhcmlhbnQgPSB0aGlzLnB1enpsZS52YXJpYW50O1xuICAgIGNvbnN0IHB1enpsZVNpemUgPSB0aGlzLnB1enpsZS5zaXplO1xuICAgIGNvbnN0IHB1enpsZURpZmZpY3VsdHkgPSB0aGlzLnB1enpsZS5kaWZmaWN1bHR5O1xuICAgIGNvbnN0IHNjb3JlRGVsdGEgPSB0aGlzLmZpbmFsQnJlYWtkb3duLnRvdGFsU2NvcmU7XG4gICAgY29uc3QgY2xlYW5lZCA9IHNhbml0aXplTmlja25hbWUodGhpcy5uaWNrbmFtZSk7XG4gICAgdGhpcy5uaWNrbmFtZSA9IGNsZWFuZWQ7XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBhZGRMZWFkZXJib2FyZEVudHJ5KHtcbiAgICAgIG5pY2tuYW1lOiBjbGVhbmVkLFxuICAgICAgdmFyaWFudDogcHV6emxlVmFyaWFudCxcbiAgICAgIHNpemU6IHB1enpsZVNpemUsXG4gICAgICBkaWZmaWN1bHR5OiBwdXp6bGVEaWZmaWN1bHR5LFxuICAgICAgc2NvcmU6IHNjb3JlRGVsdGEsXG4gICAgICB0aW1lU2Vjb25kczogTWF0aC5yb3VuZCh0aGlzLmVsYXBzZWRTZWNvbmRzKSxcbiAgICAgIG1pc3Rha2VzOiB0aGlzLm1pc3Rha2VzLFxuICAgIH0pO1xuICAgIHRoaXMubGVhZGVyYm9hcmQgPSByZXN1bHQuZW50cmllcztcbiAgICB0aGlzLmxhc3RTYXZlZFZhcmlhbnRUb3RhbCA9IHJlc3VsdC50b3RhbFZhcmlhbnRTY29yZTtcbiAgICB0aGlzLmJlc3RTY29yZSA9IE1hdGgubWF4KHRoaXMuYmVzdFNjb3JlLCByZXN1bHQudG90YWxWYXJpYW50U2NvcmUpO1xuICAgIGlmICh0aGlzLmxiVGFiID09PSAnbG9jYWwnKSB7XG4gICAgICB0aGlzLnJlbmRlckxlYWRlcmJvYXJkKCk7XG4gICAgfVxuICAgIHRoaXMuc3luY1BsYXlpbmdIVUQoKTtcblxuICAgIGNvbnN0IHVwZGF0ZVZpY3RvcnlCYW5uZXIgPSAoKSA9PiB7XG4gICAgICBpZiAodGhpcy53b24gJiYgdGhpcy5nYW1lT3ZlciAmJiB0aGlzLnB1enpsZSAmJiB0aGlzLmZpbmFsQnJlYWtkb3duKSB7XG4gICAgICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUodGhpcy5zZXR0aW5ncy5sYW5ndWFnZSk7XG4gICAgICAgIGJ5SWQoJ2F1dG9zYXZlLXRleHQnKS50ZXh0Q29udGVudCA9XG4gICAgICAgICAgZm9ybWF0QXV0b1NhdmVkKFxuICAgICAgICAgICAgdGhpcy5zZXR0aW5ncy5sYW5ndWFnZSxcbiAgICAgICAgICAgIHRoaXMubmlja25hbWUsXG4gICAgICAgICAgICB0aGlzLnB1enpsZS52YXJpYW50LFxuICAgICAgICAgICAgdGhpcy5maW5hbEJyZWFrZG93bi50b3RhbFNjb3JlLFxuICAgICAgICAgICAgdGhpcy5sYXN0U2F2ZWRWYXJpYW50VG90YWxcbiAgICAgICAgICApICsgKHRoaXMuZ2xvYmFsU3luY2VkRm9yUnVuID8gYCAke2IubGJHbG9iYWxTeW5jZWRTdWZmaXh9YCA6ICcnKTtcbiAgICAgIH1cbiAgICB9O1xuICAgIHVwZGF0ZVZpY3RvcnlCYW5uZXIoKTtcblxuICAgIC8vIFN1Ym1pdCBzY29yZSBhc3luY2hyb25vdXNseSB0byBDbG91ZGZsYXJlIFdvcmtlcnMgKyBEMSBnbG9iYWwgbGVhZGVyYm9hcmRcbiAgICBjb25zdCByZW1vdGVSZXMgPSBhd2FpdCBzdWJtaXRHbG9iYWxTY29yZSh7XG4gICAgICBwbGF5ZXJfaWQ6IHRoaXMucGxheWVySWQsXG4gICAgICBwbGF5ZXJfbmFtZTogY2xlYW5lZCxcbiAgICAgIG1vZGU6IHB1enpsZVZhcmlhbnQsXG4gICAgICBzY29yZV9kZWx0YTogc2NvcmVEZWx0YSxcbiAgICB9KTtcbiAgICBpZiAocmVtb3RlUmVzLm9rKSB7XG4gICAgICB0aGlzLmdsb2JhbFN5bmNlZEZvclJ1biA9IHRydWU7XG4gICAgICB1cGRhdGVWaWN0b3J5QmFubmVyKCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJMZWFkZXJib2FyZCgpOiB2b2lkIHtcbiAgICBjb25zdCBsYW5nID0gdGhpcy5zZXR0aW5ncy5sYW5ndWFnZTtcbiAgICBjb25zdCBiID0gZ2V0QnVuZGxlKGxhbmcpO1xuICAgIGNvbnN0IGxpc3RFbCA9IGJ5SWQoJ2xiLWxpc3QnKTtcbiAgICBsaXN0RWwuaW5uZXJIVE1MID0gJyc7XG5cbiAgICBpZiAodGhpcy5sYlRhYiA9PT0gJ2dsb2JhbCcpIHtcbiAgICAgIGlmICh0aGlzLmdsb2JhbExvYWRpbmcpIHtcbiAgICAgICAgbGlzdEVsLmlubmVySFRNTCA9IGBcbiAgICAgICAgICA8ZGl2IGNsYXNzPVwibGItc3RhdGUtYm94XCI+XG4gICAgICAgICAgICA8ZGl2IGNsYXNzPVwibGItc3Bpbm5lclwiIGFyaWEtaGlkZGVuPVwidHJ1ZVwiPjwvZGl2PlxuICAgICAgICAgICAgPGRpdiBjbGFzcz1cImxiLXN0YXRlLWRlc2NcIj4ke2IubGJMb2FkaW5nfTwvZGl2PlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICBgO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG5cbiAgICAgIGlmICh0aGlzLmdsb2JhbEVycm9yKSB7XG4gICAgICAgIGNvbnN0IGlzQ3NwID0gdGhpcy5nbG9iYWxFcnJvclJlYXNvbiA9PT0gJ2NzcCc7XG4gICAgICAgIGNvbnN0IHRpdGxlVGV4dCA9IGlzQ3NwID8gYi5sYkNzcFRpdGxlIDogYi5sYk9mZmxpbmVUaXRsZTtcbiAgICAgICAgY29uc3QgZGVzY1RleHQgPSBpc0NzcCA/IGIubGJDc3BEZXNjIDogYi5sYk9mZmxpbmVEZXNjO1xuICAgICAgICBjb25zdCBkZXRhaWxIdG1sID1cbiAgICAgICAgICAhaXNDc3AgJiYgdGhpcy5nbG9iYWxFcnJvckRldGFpbFxuICAgICAgICAgICAgPyBgPGRpdiBjbGFzcz1cImxiLXN0YXRlLWRldGFpbFwiPiR7ZXNjYXBlSHRtbCh0aGlzLmdsb2JhbEVycm9yRGV0YWlsKX08L2Rpdj5gXG4gICAgICAgICAgICA6ICcnO1xuICAgICAgICBjb25zdCBib3ggPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgICAgYm94LmNsYXNzTmFtZSA9ICdsYi1zdGF0ZS1ib3gnO1xuICAgICAgICBib3guaW5uZXJIVE1MID0gYFxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi1zdGF0ZS10aXRsZVwiPiR7dGl0bGVUZXh0fTwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi1zdGF0ZS1kZXNjXCI+JHtkZXNjVGV4dH08L2Rpdj5cbiAgICAgICAgICAke2RldGFpbEh0bWx9XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImxiLXN0YXRlLWFjdGlvbnNcIj5cbiAgICAgICAgICAgIDxidXR0b24gaWQ9XCJidG4tbGItcmV0cnlcIiBjbGFzcz1cInByaW1hcnktY3RhXCIgdHlwZT1cImJ1dHRvblwiPiR7Yi5sYlJldHJ5fTwvYnV0dG9uPlxuICAgICAgICAgICAgPGJ1dHRvbiBpZD1cImJ0bi1sYi1mYWxsYmFjay1sb2NhbFwiIGNsYXNzPVwic2Vjb25kYXJ5LWN0YVwiIHR5cGU9XCJidXR0b25cIj4ke2IubGJTd2l0Y2hMb2NhbH08L2J1dHRvbj5cbiAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgYDtcbiAgICAgICAgbGlzdEVsLmFwcGVuZENoaWxkKGJveCk7XG4gICAgICAgIGJveC5xdWVyeVNlbGVjdG9yKCcjYnRuLWxiLXJldHJ5Jyk/LmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICAgICAgdm9pZCB0aGlzLmxvYWRHbG9iYWxMZWFkZXJib2FyZCgpO1xuICAgICAgICB9KTtcbiAgICAgICAgYm94LnF1ZXJ5U2VsZWN0b3IoJyNidG4tbGItZmFsbGJhY2stbG9jYWwnKT8uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgICAgICB0aGlzLnNldExlYWRlcmJvYXJkVGFiKCdsb2NhbCcpO1xuICAgICAgICB9KTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuXG4gICAgICBpZiAodGhpcy5nbG9iYWxFbnRyaWVzLmxlbmd0aCA9PT0gMCkge1xuICAgICAgICBsaXN0RWwuaW5uZXJIVE1MID0gYDxkaXYgY2xhc3M9XCJsYi1lbXB0eVwiPiR7Yi5sYkdsb2JhbEVtcHR5fTwvZGl2PmA7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cblxuICAgICAgY29uc3QgdmFyaWFudE5hbWUgPSBiLnZhcmlhbnRzW3RoaXMubGJHbG9iYWxWYXJpYW50XT8uc2hvcnROYW1lID8/IHRoaXMubGJHbG9iYWxWYXJpYW50O1xuICAgICAgdGhpcy5nbG9iYWxFbnRyaWVzLmZvckVhY2goKGVudHJ5LCBpZHgpID0+IHtcbiAgICAgICAgY29uc3QgcmFuayA9IGVudHJ5LnJhbmsgfHwgaWR4ICsgMTtcbiAgICAgICAgY29uc3QgaXNNZSA9IGVudHJ5LnBsYXllcl9pZCAhPT0gJycgJiYgZW50cnkucGxheWVyX2lkID09PSB0aGlzLnBsYXllcklkO1xuICAgICAgICBjb25zdCByb3cgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgICAgcm93LmNsYXNzTmFtZSA9IGBsYi1yb3cke3JhbmsgPT09IDEgPyAnIHRvcC0xJyA6ICcnfSR7aXNNZSA/ICcgaXMtbWUnIDogJyd9YDtcbiAgICAgICAgY29uc3QgY2xlYXJlZFRhZyA9IGZvcm1hdEdhbWVzQ2xlYXJlZChsYW5nLCBlbnRyeS5nYW1lc19jbGVhcmVkKTtcbiAgICAgICAgY29uc3Qgc2FmZU5hbWUgPSBlc2NhcGVIdG1sKGVudHJ5LnBsYXllcl9uYW1lKTtcbiAgICAgICAgcm93LmlubmVySFRNTCA9IGBcbiAgICAgICAgICA8ZGl2IGNsYXNzPVwibGItcmFua1wiPiMke3Jhbmt9PC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImxiLW1haW5cIj5cbiAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi1uYW1lLXJvd1wiPlxuICAgICAgICAgICAgICA8ZGl2IGNsYXNzPVwibGItbmFtZVwiPiR7c2FmZU5hbWV9PC9kaXY+XG4gICAgICAgICAgICAgICR7aXNNZSA/IGA8c3BhbiBjbGFzcz1cImxiLXlvdS1iYWRnZVwiPiR7Yi5sYllvdUJhZGdlfTwvc3Bhbj5gIDogJyd9XG4gICAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi10YWdzXCI+JHt2YXJpYW50TmFtZX0gXHUwMEI3ICR7Y2xlYXJlZFRhZ308L2Rpdj5cbiAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwibGItc2NvcmUtY29sXCI+XG4gICAgICAgICAgICA8ZGl2IGNsYXNzPVwibGItc2NvcmVcIj4ke2VudHJ5LnRvdGFsX3Njb3JlLnRvTG9jYWxlU3RyaW5nKCl9PC9kaXY+XG4gICAgICAgICAgPC9kaXY+XG4gICAgICAgIGA7XG4gICAgICAgIGxpc3RFbC5hcHBlbmRDaGlsZChyb3cpO1xuICAgICAgfSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgZmlsdGVyZWQgPSB0aGlzLmxlYWRlcmJvYXJkLmZpbHRlcigoZW50cnkpID0+IHtcbiAgICAgIGlmICh0aGlzLmxiRmlsdGVyVmFyaWFudCAhPT0gJ2FsbCcgJiYgZW50cnkudmFyaWFudCAhPT0gdGhpcy5sYkZpbHRlclZhcmlhbnQpIHtcbiAgICAgICAgcmV0dXJuIGZhbHNlO1xuICAgICAgfVxuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfSk7XG5cbiAgICBpZiAoZmlsdGVyZWQubGVuZ3RoID09PSAwKSB7XG4gICAgICBsaXN0RWwuaW5uZXJIVE1MID0gYDxkaXYgY2xhc3M9XCJsYi1lbXB0eVwiPiR7Yi5sYkVtcHR5fTwvZGl2PmA7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgZmlsdGVyZWQuZm9yRWFjaCgoZW50cnksIGlkeCkgPT4ge1xuICAgICAgY29uc3Qgcm93ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICByb3cuY2xhc3NOYW1lID0gYGxiLXJvdyR7aWR4ID09PSAwID8gJyB0b3AtMScgOiAnJ31gO1xuICAgICAgY29uc3QgdmFyaWFudE5hbWUgPSBiLnZhcmlhbnRzW2VudHJ5LnZhcmlhbnRdPy5uYW1lID8/IGVudHJ5LnZhcmlhbnQ7XG4gICAgICBjb25zdCBnYW1lc1RhZyA9IGZvcm1hdEdhbWVzQ291bnQobGFuZywgZW50cnkuZ2FtZXNQbGF5ZWQgPz8gMSk7XG4gICAgICBjb25zdCBzYWZlTmFtZSA9IGVzY2FwZUh0bWwoZW50cnkubmlja25hbWUpO1xuICAgICAgcm93LmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cImxiLXJhbmtcIj4jJHtpZHggKyAxfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwibGItbWFpblwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi1uYW1lLXJvd1wiPlxuICAgICAgICAgICAgPGRpdiBjbGFzcz1cImxiLW5hbWVcIj4ke3NhZmVOYW1lfTwvZGl2PlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi10YWdzXCI+JHt2YXJpYW50TmFtZX0gXHUwMEI3ICR7Z2FtZXNUYWd9PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwibGItc2NvcmUtY29sXCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImxiLXNjb3JlXCI+JHtlbnRyeS5zY29yZS50b0xvY2FsZVN0cmluZygpfTwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi10aW1lXCI+JHtmb3JtYXRUaW1lKGVudHJ5LnRpbWVTZWNvbmRzKX08L2Rpdj5cbiAgICAgICAgPC9kaXY+XG4gICAgICBgO1xuICAgICAgbGlzdEVsLmFwcGVuZENoaWxkKHJvdyk7XG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIHRvZ2dsZVBhdXNlKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLmdhbWVPdmVyIHx8ICF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIGlmICh0aGlzLnBhdXNlZCkge1xuICAgICAgdGhpcy5yZXN1bWVHYW1lKCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMucGF1c2VHYW1lKCk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHBhdXNlR2FtZSgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlIHx8IHRoaXMuZ2FtZU92ZXIpIHJldHVybjtcbiAgICB0aGlzLnBhdXNlZCA9IHRydWU7XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgZE5hbWUgPSBnZXRCdW5kbGUobGFuZykuZGlmZmljdWx0aWVzW3RoaXMucHV6emxlLmRpZmZpY3VsdHldLm5hbWU7XG4gICAgYnlJZCgncGF1c2Utc3VtbWFyeScpLnRleHRDb250ZW50ID0gYCR7Zm9ybWF0VmFyaWFudE1vZGVUYWcobGFuZywgdGhpcy5wdXp6bGUudmFyaWFudCwgdGhpcy5wdXp6bGUuc2l6ZSl9IFx1MDBCNyAke2ROYW1lfSAke2Zvcm1hdFN0YWdlQ29tcGFjdChsYW5nLCB0aGlzLnB1enpsZS5zdGFnZSl9YDtcbiAgICB0aGlzLm1vZGFsUGF1c2UuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHB1YmxpYyByZXN1bWVHYW1lKCk6IHZvaWQge1xuICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgdGhpcy5tb2RhbFBhdXNlLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIG9wZW5TZXR0aW5ncygpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5jdXJyZW50U2NyZWVuID09PSAncGxheWluZycgJiYgIXRoaXMuZ2FtZU92ZXIpIHtcbiAgICAgIHRoaXMucGF1c2VkID0gdHJ1ZTtcbiAgICB9XG4gICAgdGhpcy5zeW5jU2V0dGluZ3NVSSgpO1xuICAgIHRoaXMubW9kYWxTZXR0aW5ncy5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgfVxuXG4gIHByaXZhdGUgY2xvc2VBbGxNb2RhbHMoKTogdm9pZCB7XG4gICAgdGhpcy5tb2RhbFBhdXNlLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIHRoaXMubW9kYWxTZXR0aW5ncy5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB0aGlzLm1vZGFsUmVzdWx0LmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIHRoaXMubW9kYWxSZXN1bHQuY2xhc3NMaXN0LnJlbW92ZSgndmljdG9yeS1tb2RlJyk7XG4gICAgdGhpcy5maXJld29ya3Muc3RvcCgpO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jU2V0dGluZ3NVSSgpOiB2b2lkIHtcbiAgICBjb25zdCBuYW1lSW5wdXQgPSBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCdpbnB1dC1wbGF5ZXItbmFtZScpO1xuICAgIGlmIChkb2N1bWVudC5hY3RpdmVFbGVtZW50ICE9PSBuYW1lSW5wdXQpIHtcbiAgICAgIG5hbWVJbnB1dC52YWx1ZSA9IHRoaXMubmlja25hbWU7XG4gICAgfVxuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ3RvZ2dsZS1tdXNpYycpLmNoZWNrZWQgPSB0aGlzLnNldHRpbmdzLm11c2ljRW5hYmxlZDtcbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCd0b2dnbGUtc2Z4JykuY2hlY2tlZCA9IHRoaXMuc2V0dGluZ3Muc2Z4RW5hYmxlZDtcbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCd0b2dnbGUtYXV0b2NsZWFyJykuY2hlY2tlZCA9IHRoaXMuc2V0dGluZ3MuYXV0b0NsZWFyTm90ZXM7XG4gICAgYnlJZDxIVE1MSW5wdXRFbGVtZW50PigndG9nZ2xlLWhpZ2hsaWdodCcpLmNoZWNrZWQgPSB0aGlzLnNldHRpbmdzLmhpZ2hsaWdodFNhbWVEaWdpdHM7XG4gICAgYnlJZCgnYnRuLWxhbmctZW4nKS5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCB0aGlzLnNldHRpbmdzLmxhbmd1YWdlID09PSAnZW4nKTtcbiAgICBieUlkKCdidG4tbGFuZy16aCcpLmNsYXNzTGlzdC50b2dnbGUoJ2FjdGl2ZScsIHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UgPT09ICd6aCcpO1xuICAgIGNvbnN0IGhvbWVTb3VuZCA9IGJ5SWQoJ2J0bi1ob21lLXNvdW5kJyk7XG4gICAgaG9tZVNvdW5kLmNsYXNzTGlzdC50b2dnbGUoXG4gICAgICAnbXV0ZWQnLFxuICAgICAgIXRoaXMuc2V0dGluZ3MubXVzaWNFbmFibGVkICYmICF0aGlzLnNldHRpbmdzLnNmeEVuYWJsZWRcbiAgICApO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jUGxheWluZ0hVRCgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcblxuICAgIGJ5SWQoJ2h1ZC1wcm9ncmVzcycpLnRleHRDb250ZW50ID0gYCR7dGhpcy5maWxsZWRDb3VudH0vJHt0aGlzLnB1enpsZS50b3RhbEJsYW5rc31gO1xuICAgIGJ5SWQoJ2h1ZC10aW1lcicpLnRleHRDb250ZW50ID0gZm9ybWF0VGltZSh0aGlzLmVsYXBzZWRTZWNvbmRzKTtcbiAgICBieUlkKCdodWQtYmVzdCcpLnRleHRDb250ZW50ID0gdGhpcy5nZXRWYXJpYW50VG9wU2NvcmUodGhpcy5wdXp6bGUudmFyaWFudCkudG9Mb2NhbGVTdHJpbmcoKTtcbiAgICBieUlkKCdodWQtdmFyaWFudC1sYWJlbCcpLnRleHRDb250ZW50ID0gZm9ybWF0VmFyaWFudE1vZGVUYWcoXG4gICAgICBsYW5nLFxuICAgICAgdGhpcy5wdXp6bGUudmFyaWFudCxcbiAgICAgIHRoaXMucHV6emxlLnNpemVcbiAgICApO1xuICAgIGNvbnN0IGRpZmZFbCA9IGJ5SWQoJ2h1ZC1kaWZmJyk7XG4gICAgZGlmZkVsLnRleHRDb250ZW50ID0gYCR7Yi5kaWZmaWN1bHRpZXNbdGhpcy5wdXp6bGUuZGlmZmljdWx0eV0ubmFtZX0gJHtmb3JtYXRTdGFnZUNvbXBhY3QobGFuZywgdGhpcy5wdXp6bGUuc3RhZ2UpfWA7XG4gICAgZGlmZkVsLmNsYXNzTGlzdC50b2dnbGUoJ2RpZmYtZXhwZXJ0JywgdGhpcy5wdXp6bGUuZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcpO1xuICAgIGJ5SWQoJ2h1ZC1zY29yZScpLnRleHRDb250ZW50ID0gdGhpcy5saXZlU2NvcmUudG9Mb2NhbGVTdHJpbmcoKTtcblxuICAgIGNvbnN0IG1FbCA9IGJ5SWQoJ2h1ZC1taXN0YWtlcycpO1xuICAgIG1FbC50ZXh0Q29udGVudCA9IGAke3RoaXMubWlzdGFrZXN9LyR7dGhpcy5tYXhNaXN0YWtlc31gO1xuICAgIG1FbC5jbGFzc0xpc3QudG9nZ2xlKCdkYW5nZXInLCB0aGlzLm1pc3Rha2VzID4gMCk7XG5cbiAgICBieUlkKCdoaW50LWJhZGdlJykudGV4dENvbnRlbnQgPSBTdHJpbmcodGhpcy5oaW50c0xlZnQpO1xuICAgIHRoaXMudXBkYXRlTnVtcGFkQ291bnRzKCk7XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgbW92ZVNlbGVjdGlvbihkcjogbnVtYmVyLCBkYzogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIGxldCByID0gdGhpcy5zZWxlY3RlZFJvdztcbiAgICBsZXQgYyA9IHRoaXMuc2VsZWN0ZWRDb2w7XG4gICAgY29uc3QgeyByb3dzLCBjb2xzIH0gPSB0aGlzLnB1enpsZTtcbiAgICBmb3IgKGxldCBzdGVwID0gMDsgc3RlcCA8IE1hdGgubWF4KHJvd3MsIGNvbHMpOyBzdGVwKyspIHtcbiAgICAgIHIgPSAociArIGRyICsgcm93cykgJSByb3dzO1xuICAgICAgYyA9IChjICsgZGMgKyBjb2xzKSAlIGNvbHM7XG4gICAgICBpZiAoaXNBY3RpdmVDZWxsKHRoaXMucHV6emxlLCByLCBjKSkge1xuICAgICAgICB0aGlzLnNlbGVjdENlbGwociwgYyk7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGhhbmRsZUtleURvd24oZXY6IEtleWJvYXJkRXZlbnQpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5jdXJyZW50U2NyZWVuICE9PSAncGxheWluZycgfHwgIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgaWYgKGRvY3VtZW50LmFjdGl2ZUVsZW1lbnQgJiYgZG9jdW1lbnQuYWN0aXZlRWxlbWVudC50YWdOYW1lID09PSAnSU5QVVQnKSB7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgaWYgKGV2LmtleSA9PT0gJ0VzY2FwZScgfHwgZXYua2V5ID09PSAncCcgfHwgZXYua2V5ID09PSAnUCcpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLnRvZ2dsZVBhdXNlKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGlmICh0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG5cbiAgICBpZiAoZXYua2V5ID09PSAnQXJyb3dVcCcgfHwgZXYua2V5ID09PSAndycgfHwgZXYua2V5ID09PSAnVycpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLm1vdmVTZWxlY3Rpb24oLTEsIDApO1xuICAgIH0gZWxzZSBpZiAoZXYua2V5ID09PSAnQXJyb3dEb3duJyB8fCBldi5rZXkgPT09ICdzJyB8fCBldi5rZXkgPT09ICdTJykge1xuICAgICAgZXYucHJldmVudERlZmF1bHQoKTtcbiAgICAgIHRoaXMubW92ZVNlbGVjdGlvbigxLCAwKTtcbiAgICB9IGVsc2UgaWYgKGV2LmtleSA9PT0gJ0Fycm93TGVmdCcgfHwgZXYua2V5ID09PSAnYScgfHwgZXYua2V5ID09PSAnQScpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLm1vdmVTZWxlY3Rpb24oMCwgLTEpO1xuICAgIH0gZWxzZSBpZiAoZXYua2V5ID09PSAnQXJyb3dSaWdodCcgfHwgZXYua2V5ID09PSAnZCcgfHwgZXYua2V5ID09PSAnRCcpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLm1vdmVTZWxlY3Rpb24oMCwgMSk7XG4gICAgfSBlbHNlIGlmIChldi5rZXkgPT09ICdCYWNrc3BhY2UnIHx8IGV2LmtleSA9PT0gJ0RlbGV0ZScgfHwgZXYua2V5ID09PSAnMCcpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLmVyYXNlU2VsZWN0ZWQoKTtcbiAgICB9IGVsc2UgaWYgKGV2LmtleSA9PT0gJ24nIHx8IGV2LmtleSA9PT0gJ04nKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy50b2dnbGVOb3Rlc01vZGUoKTtcbiAgICB9IGVsc2UgaWYgKGV2LmtleSA9PT0gJ3onIHx8IGV2LmtleSA9PT0gJ1onKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy51bmRvTW92ZSgpO1xuICAgIH0gZWxzZSBpZiAoZXYua2V5ID09PSAnaCcgfHwgZXYua2V5ID09PSAnSCcpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLnVzZUhpbnQoKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMucHV6emxlLnZhcmlhbnQgPT09ICdzYW11cmFpJyAmJiAoZXYua2V5ID09PSAnKycgfHwgZXYua2V5ID09PSAnPScpKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy56b29tSW4oKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMucHV6emxlLnZhcmlhbnQgPT09ICdzYW11cmFpJyAmJiBldi5rZXkgPT09ICctJykge1xuICAgICAgZXYucHJldmVudERlZmF1bHQoKTtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMuem9vbU91dCgpO1xuICAgIH0gZWxzZSB7XG4gICAgICBjb25zdCB1cHBlciA9IGV2LmtleS50b1VwcGVyQ2FzZSgpO1xuICAgICAgaWYgKHVwcGVyLmxlbmd0aCA9PT0gMSkge1xuICAgICAgICBjb25zdCBpZHggPSAnMTIzNDU2Nzg5QUJDREVGRycuaW5kZXhPZih1cHBlcik7XG4gICAgICAgIGlmIChpZHggPj0gMCAmJiBpZHggPCB0aGlzLnB1enpsZS5tYXhEaWdpdCkge1xuICAgICAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICAgICAgdGhpcy5lbnRlckRpZ2l0KGlkeCArIDEpO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBwb2xsSGFyZHdhcmVHYW1lcGFkKGR0OiBudW1iZXIpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5jdXJyZW50U2NyZWVuICE9PSAncGxheWluZycgfHwgIXRoaXMucHV6emxlIHx8IHRoaXMucGF1c2VkIHx8IHRoaXMuZ2FtZU92ZXIpIHtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgaWYgKCFuYXZpZ2F0b3IuZ2V0R2FtZXBhZHMpIHJldHVybjtcbiAgICB0aGlzLmdhbWVwYWRDb29sZG93biA9IE1hdGgubWF4KDAsIHRoaXMuZ2FtZXBhZENvb2xkb3duIC0gZHQpO1xuICAgIGlmICh0aGlzLmdhbWVwYWRDb29sZG93biA+IDApIHJldHVybjtcblxuICAgIGNvbnN0IHBhZHMgPSBuYXZpZ2F0b3IuZ2V0R2FtZXBhZHMoKTtcbiAgICBjb25zdCBncCA9IHBhZHNbMF07XG4gICAgaWYgKCFncCkgcmV0dXJuO1xuXG4gICAgY29uc3QgYXhYID0gZ3AuYXhlc1swXSA/PyAwO1xuICAgIGNvbnN0IGF4WSA9IGdwLmF4ZXNbMV0gPz8gMDtcbiAgICBjb25zdCB1cCA9IGdwLmJ1dHRvbnNbMTJdPy5wcmVzc2VkIHx8IGF4WSA8IC0wLjU7XG4gICAgY29uc3QgZG93biA9IGdwLmJ1dHRvbnNbMTNdPy5wcmVzc2VkIHx8IGF4WSA+IDAuNTtcbiAgICBjb25zdCBsZWZ0ID0gZ3AuYnV0dG9uc1sxNF0/LnByZXNzZWQgfHwgYXhYIDwgLTAuNTtcbiAgICBjb25zdCByaWdodCA9IGdwLmJ1dHRvbnNbMTVdPy5wcmVzc2VkIHx8IGF4WCA+IDAuNTtcblxuICAgIGlmICh1cCkge1xuICAgICAgdGhpcy5tb3ZlU2VsZWN0aW9uKC0xLCAwKTtcbiAgICAgIHRoaXMuZ2FtZXBhZENvb2xkb3duID0gMC4xNjtcbiAgICB9IGVsc2UgaWYgKGRvd24pIHtcbiAgICAgIHRoaXMubW92ZVNlbGVjdGlvbigxLCAwKTtcbiAgICAgIHRoaXMuZ2FtZXBhZENvb2xkb3duID0gMC4xNjtcbiAgICB9IGVsc2UgaWYgKGxlZnQpIHtcbiAgICAgIHRoaXMubW92ZVNlbGVjdGlvbigwLCAtMSk7XG4gICAgICB0aGlzLmdhbWVwYWRDb29sZG93biA9IDAuMTY7XG4gICAgfSBlbHNlIGlmIChyaWdodCkge1xuICAgICAgdGhpcy5tb3ZlU2VsZWN0aW9uKDAsIDEpO1xuICAgICAgdGhpcy5nYW1lcGFkQ29vbGRvd24gPSAwLjE2O1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVzaXplQm9hcmQoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuY3VycmVudFNjcmVlbiAhPT0gJ3BsYXlpbmcnKSByZXR1cm47XG4gICAgY29uc3QgcmVjdCA9IHRoaXMuYm9hcmRXcmFwLmdldEJvdW5kaW5nQ2xpZW50UmVjdCgpO1xuICAgIGlmIChyZWN0LndpZHRoIDw9IDAgfHwgcmVjdC5oZWlnaHQgPD0gMCkgcmV0dXJuO1xuXG4gICAgaWYgKHRoaXMucHV6emxlPy52YXJpYW50ID09PSAnY3ViZW5ldCcpIHtcbiAgICAgIC8vIDQ6MyByZWN0YW5ndWxhciBhc3BlY3QgZm9yIDl4MTIgdW5mb2xkZWQgY3ViZSBuZXRcbiAgICAgIGNvbnN0IG1heFcgPSBNYXRoLm1pbihyZWN0LndpZHRoLCA1ODApO1xuICAgICAgY29uc3QgbWF4SCA9IE1hdGgubWluKHJlY3QuaGVpZ2h0LCA0ODApO1xuICAgICAgY29uc3QgcmF0aW8gPSAxMyAvIDEwO1xuICAgICAgbGV0IHcgPSBtYXhXO1xuICAgICAgbGV0IGggPSBNYXRoLmZsb29yKHcgLyByYXRpbyk7XG4gICAgICBpZiAoaCA+IG1heEgpIHtcbiAgICAgICAgaCA9IG1heEg7XG4gICAgICAgIHcgPSBNYXRoLmZsb29yKGggKiByYXRpbyk7XG4gICAgICB9XG4gICAgICBpZiAodyA+PSAxNDAgJiYgaCA+PSAxMTApIHtcbiAgICAgICAgdGhpcy5ib2FyZENhbnZhcy5yZXNpemUodywgaCk7XG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgdGFyZ2V0ID0gTWF0aC5mbG9vcihNYXRoLm1pbihyZWN0LndpZHRoLCByZWN0LmhlaWdodCwgNTYwKSk7XG4gICAgaWYgKHRhcmdldCA+PSAxNDApIHtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMucmVzaXplKHRhcmdldCwgdGFyZ2V0KTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHN0ZXBTaW11bGF0aW9uKGR0OiBudW1iZXIpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5jdXJyZW50U2NyZWVuID09PSAncGxheWluZycgJiYgdGhpcy5wdXp6bGUpIHtcbiAgICAgIGlmICghdGhpcy5wYXVzZWQgJiYgIXRoaXMuZ2FtZU92ZXIpIHtcbiAgICAgICAgY29uc3QgcHJldlNlYyA9IE1hdGguZmxvb3IodGhpcy5lbGFwc2VkU2Vjb25kcyk7XG4gICAgICAgIHRoaXMuZWxhcHNlZFNlY29uZHMgKz0gZHQ7XG4gICAgICAgIGlmIChNYXRoLmZsb29yKHRoaXMuZWxhcHNlZFNlY29uZHMpICE9PSBwcmV2U2VjKSB7XG4gICAgICAgICAgYnlJZCgnaHVkLXRpbWVyJykudGV4dENvbnRlbnQgPSBmb3JtYXRUaW1lKHRoaXMuZWxhcHNlZFNlY29uZHMpO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICB0aGlzLnBvbGxIYXJkd2FyZUdhbWVwYWQoZHQpO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy51cGRhdGUoZHQpO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy5yZW5kZXIoe1xuICAgICAgICBwdXp6bGU6IHRoaXMucHV6emxlLFxuICAgICAgICB2YWx1ZXM6IHRoaXMudmFsdWVzLFxuICAgICAgICBub3RlczogdGhpcy5ub3RlcyxcbiAgICAgICAgd3JvbmdNYXNrOiB0aGlzLndyb25nTWFzayxcbiAgICAgICAgc2VsZWN0ZWRSb3c6IHRoaXMuc2VsZWN0ZWRSb3csXG4gICAgICAgIHNlbGVjdGVkQ29sOiB0aGlzLnNlbGVjdGVkQ29sLFxuICAgICAgICBoaWdobGlnaHRTYW1lRGlnaXRzOiB0aGlzLnNldHRpbmdzLmhpZ2hsaWdodFNhbWVEaWdpdHMsXG4gICAgICAgIHBhdXNlZDogdGhpcy5wYXVzZWQsXG4gICAgICAgIGxhbmd1YWdlOiB0aGlzLnNldHRpbmdzLmxhbmd1YWdlLFxuICAgICAgfSk7XG4gICAgfVxuICAgIGlmICh0aGlzLmZpcmV3b3Jrcy5pc0FjdGl2ZSgpKSB7XG4gICAgICB0aGlzLmZpcmV3b3Jrcy51cGRhdGUoZHQpO1xuICAgICAgdGhpcy5maXJld29ya3MucmVuZGVyKCk7XG4gICAgfVxuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIHN0YXJ0TG9vcCgpOiB2b2lkIHtcbiAgICBjb25zdCB0aWNrID0gKHRzOiBudW1iZXIpID0+IHtcbiAgICAgIGlmICh0aGlzLmxhc3RUcyA9PT0gMCkgdGhpcy5sYXN0VHMgPSB0cztcbiAgICAgIGNvbnN0IGR0ID0gTWF0aC5taW4oMC4xLCBNYXRoLm1heCgwLCAodHMgLSB0aGlzLmxhc3RUcykgLyAxMDAwKSk7XG4gICAgICB0aGlzLmxhc3RUcyA9IHRzO1xuICAgICAgdGhpcy5zdGVwU2ltdWxhdGlvbihkdCk7XG4gICAgICB0aGlzLnJhZklkID0gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKHRpY2spO1xuICAgIH07XG4gICAgdGhpcy5yYWZJZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSh0aWNrKTtcbiAgfVxuXG4gIHByaXZhdGUgc29sdmVOZXh0Q2VsbCgpOiBib29sZWFuIHtcbiAgICBpZiAoIXRoaXMucHV6emxlIHx8IHRoaXMucGF1c2VkIHx8IHRoaXMuZ2FtZU92ZXIpIHJldHVybiBmYWxzZTtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IHRoaXMucHV6emxlLnJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCB0aGlzLnB1enpsZS5jb2xzOyBjKyspIHtcbiAgICAgICAgaWYgKFxuICAgICAgICAgIGlzQWN0aXZlQ2VsbCh0aGlzLnB1enpsZSwgciwgYykgJiZcbiAgICAgICAgICB0aGlzLnB1enpsZS5naXZlbnNbcl1bY10gPT09IDAgJiZcbiAgICAgICAgICAodGhpcy52YWx1ZXNbcl1bY10gIT09IHRoaXMucHV6emxlLnNvbHV0aW9uW3JdW2NdIHx8IHRoaXMud3JvbmdNYXNrW3JdW2NdKVxuICAgICAgICApIHtcbiAgICAgICAgICB0aGlzLnNlbGVjdGVkUm93ID0gcjtcbiAgICAgICAgICB0aGlzLnNlbGVjdGVkQ29sID0gYztcbiAgICAgICAgICB0aGlzLm5vdGVzTW9kZSA9IGZhbHNlO1xuICAgICAgICAgIHRoaXMuZW50ZXJEaWdpdCh0aGlzLnB1enpsZS5zb2x1dGlvbltyXVtjXSk7XG4gICAgICAgICAgcmV0dXJuIHRydWU7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgcHJpdmF0ZSByZWdpc3RlcldpbmRvd0hhbmRsZSgpOiB2b2lkIHtcbiAgICB3aW5kb3cuZ2FtZSA9IHtcbiAgICAgIHN0YXRlOiB7XG4gICAgICAgIHNjcmVlbjogJ3RpdGxlJyxcbiAgICAgICAgc3ViU2NyZWVuOiAndGl0bGUnLFxuICAgICAgICBsYW5ndWFnZTogdGhpcy5zZXR0aW5ncy5sYW5ndWFnZSxcbiAgICAgICAgc2NvcmU6IDAsXG4gICAgICAgIGxpdmVzOiAzLFxuICAgICAgICBtaXN0YWtlczogMCxcbiAgICAgICAgbWF4TWlzdGFrZXM6IDMsXG4gICAgICAgIHZhcmlhbnQ6IHRoaXMuc2VsZWN0ZWRWYXJpYW50LFxuICAgICAgICBzaXplOiB0aGlzLnNlbGVjdGVkU2l6ZSxcbiAgICAgICAgZGlmZmljdWx0eTogdGhpcy5zZWxlY3RlZERpZmZpY3VsdHksXG4gICAgICAgIGZlYXR1cmVkTW9kZTogeyAuLi50aGlzLmZlYXR1cmVkTW9kZSB9LFxuICAgICAgICBwdXp6bGVTdGFnZTogMSxcbiAgICAgICAgZGlmZmljdWx0eVJhdGluZzogMCxcbiAgICAgICAgZWxhcHNlZFNlY29uZHM6IDAsXG4gICAgICAgIGZpbGxlZENvdW50OiAwLFxuICAgICAgICB0b3RhbEJsYW5rczogMCxcbiAgICAgICAgaGludHNMZWZ0OiAzLFxuICAgICAgICBub3Rlc01vZGU6IGZhbHNlLFxuICAgICAgICBwYXVzZWQ6IGZhbHNlLFxuICAgICAgICB3b246IGZhbHNlLFxuICAgICAgICBwbGF5ZXJJZDogdGhpcy5wbGF5ZXJJZCxcbiAgICAgICAgcGxheWVyTmFtZTogdGhpcy5uaWNrbmFtZSxcbiAgICAgICAgcGxheWVyOiB7IHJvdzogMCwgY29sOiAwIH0sXG4gICAgICB9LFxuICAgICAgc2ltOiAoc2Vjb25kczogbnVtYmVyKSA9PiB7XG4gICAgICAgIGNvbnN0IHN0ZXBzID0gTWF0aC5tYXgoMSwgTWF0aC5yb3VuZChzZWNvbmRzICogNjApKTtcbiAgICAgICAgY29uc3QgZHQgPSBzZWNvbmRzIC8gc3RlcHM7XG4gICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgc3RlcHM7IGkrKykge1xuICAgICAgICAgIHRoaXMuc3RlcFNpbXVsYXRpb24oZHQpO1xuICAgICAgICB9XG4gICAgICB9LFxuICAgICAgcGF1c2U6ICgpID0+IHRoaXMucGF1c2VHYW1lKCksXG4gICAgICByZXN1bWU6ICgpID0+IHRoaXMucmVzdW1lR2FtZSgpLFxuICAgICAgc2V0TGFuZ3VhZ2U6IChsYW5nOiBMYW5ndWFnZSkgPT4gdGhpcy5zZXRMYW5ndWFnZShsYW5nKSxcbiAgICAgIHN0YXJ0UXVpY2tHYW1lOiAoXG4gICAgICAgIHZhcmlhbnQgPSB0aGlzLmZlYXR1cmVkTW9kZS52YXJpYW50LFxuICAgICAgICBzaXplID0gdGhpcy5mZWF0dXJlZE1vZGUuc2l6ZSxcbiAgICAgICAgZGlmZmljdWx0eSA9IHRoaXMuZmVhdHVyZWRNb2RlLmRpZmZpY3VsdHlcbiAgICAgICkgPT4ge1xuICAgICAgICB0aGlzLnN0YXJ0TmV3R2FtZSh2YXJpYW50LCBzaXplLCBkaWZmaWN1bHR5KTtcbiAgICAgIH0sXG4gICAgICBzZWxlY3RDZWxsOiAocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKSA9PiB0aGlzLnNlbGVjdENlbGwocm93LCBjb2wpLFxuICAgICAgZW50ZXJEaWdpdDogKGRpZ2l0OiBudW1iZXIpID0+IHRoaXMuZW50ZXJEaWdpdChkaWdpdCksXG4gICAgICBzb2x2ZU5leHRDZWxsOiAoKSA9PiB0aGlzLnNvbHZlTmV4dENlbGwoKSxcbiAgICAgIGdldExlYWRlcmJvYXJkOiAoKSA9PiB0aGlzLmxlYWRlcmJvYXJkLnNsaWNlKCksXG4gICAgfTtcbiAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jV2luZG93U3RhdGUoKTogdm9pZCB7XG4gICAgaWYgKCF3aW5kb3cuZ2FtZSkgcmV0dXJuO1xuICAgIGNvbnN0IHMgPSB3aW5kb3cuZ2FtZS5zdGF0ZTtcbiAgICBzLnNjcmVlbiA9XG4gICAgICB0aGlzLmN1cnJlbnRTY3JlZW4gPT09ICdwbGF5aW5nJ1xuICAgICAgICA/IHRoaXMuZ2FtZU92ZXJcbiAgICAgICAgICA/ICdnYW1lb3ZlcidcbiAgICAgICAgICA6ICdwbGF5aW5nJ1xuICAgICAgICA6ICd0aXRsZSc7XG4gICAgcy5zdWJTY3JlZW4gPSB0aGlzLmN1cnJlbnRTY3JlZW47XG4gICAgcy5sYW5ndWFnZSA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgcy5zY29yZSA9IHRoaXMubGl2ZVNjb3JlO1xuICAgIHMubGl2ZXMgPSBNYXRoLm1heCgwLCB0aGlzLm1heE1pc3Rha2VzIC0gdGhpcy5taXN0YWtlcyk7XG4gICAgcy5taXN0YWtlcyA9IHRoaXMubWlzdGFrZXM7XG4gICAgcy5tYXhNaXN0YWtlcyA9IHRoaXMubWF4TWlzdGFrZXM7XG4gICAgcy52YXJpYW50ID0gdGhpcy5zZWxlY3RlZFZhcmlhbnQ7XG4gICAgcy5zaXplID0gdGhpcy5zZWxlY3RlZFNpemU7XG4gICAgcy5kaWZmaWN1bHR5ID0gdGhpcy5zZWxlY3RlZERpZmZpY3VsdHk7XG4gICAgcy5mZWF0dXJlZE1vZGUgPSB7IC4uLnRoaXMuZmVhdHVyZWRNb2RlIH07XG4gICAgcy5wdXp6bGVTdGFnZSA9IHRoaXMucHV6emxlPy5zdGFnZSA/PyAxO1xuICAgIHMuZGlmZmljdWx0eVJhdGluZyA9IHRoaXMucHV6emxlPy5kaWZmaWN1bHR5UmF0aW5nID8/IDA7XG4gICAgcy5lbGFwc2VkU2Vjb25kcyA9IE1hdGgucm91bmQodGhpcy5lbGFwc2VkU2Vjb25kcyAqIDEwMCkgLyAxMDA7XG4gICAgcy5maWxsZWRDb3VudCA9IHRoaXMuZmlsbGVkQ291bnQ7XG4gICAgcy50b3RhbEJsYW5rcyA9IHRoaXMucHV6emxlPy50b3RhbEJsYW5rcyA/PyAwO1xuICAgIHMuaGludHNMZWZ0ID0gdGhpcy5oaW50c0xlZnQ7XG4gICAgcy5ub3Rlc01vZGUgPSB0aGlzLm5vdGVzTW9kZTtcbiAgICBzLnBhdXNlZCA9IHRoaXMucGF1c2VkO1xuICAgIHMud29uID0gdGhpcy53b247XG4gICAgcy5wbGF5ZXJJZCA9IHRoaXMucGxheWVySWQ7XG4gICAgcy5wbGF5ZXJOYW1lID0gdGhpcy5uaWNrbmFtZTtcbiAgICBzLnBsYXllciA9IHsgcm93OiB0aGlzLnNlbGVjdGVkUm93LCBjb2w6IHRoaXMuc2VsZWN0ZWRDb2wgfTtcbiAgfVxufVxuXG5kb2N1bWVudC5hZGRFdmVudExpc3RlbmVyKCdET01Db250ZW50TG9hZGVkJywgKCkgPT4ge1xuICB2b2lkIGRvY3VtZW50LmZvbnRzPy5yZWFkeS50aGVuKCgpID0+IHtcbiAgICB3aW5kb3cuZGlzcGF0Y2hFdmVudChuZXcgRXZlbnQoJ3Jlc2l6ZScpKTtcbiAgfSk7XG4gIG5ldyBTdWRva3VBcHAoKTtcbn0pO1xuIl0sCiAgIm1hcHBpbmdzIjogIjs7QUE0REEsTUFBTSwwQkFBMEI7QUFHaEMsTUFBTSxtQkFBbUIsb0JBQUksUUFBMkI7QUFFeEQsV0FBUyxnQkFBOEM7QUFDckQsV0FBUSxXQUErQztBQUFBLEVBQ3pEO0FBRUEsV0FBUyxnQkFDUCxTQUNBLElBQ1k7QUFDWixRQUFJLGlCQUFpQixJQUFJLE9BQU8sR0FBRztBQUNqQyxhQUFPLFFBQVEsT0FBTyxJQUFJLE1BQU0sd0JBQXdCLENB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QUFJLEtBQUssQ0FBQyxJQUFJLEVBQUUsQ0FBQztBQUFBLElBQ25CLENBQUM7QUFDRCxXQUFPO0FBQUEsRUFDVDtBQU9PLE1BQU0sbUJBQWlDO0FBQUE7QUFBQSxJQUU1QztBQUFBLE1BQ0UsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsSUFDNUI7QUFBQTtBQUFBLElBRUE7QUFBQSxNQUNFLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLElBQzVCO0FBQUE7QUFBQSxJQUVBO0FBQUEsTUFDRSxDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxJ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RyxJQUFJLEdBQUcsSUFBSSxJQUFJLElBQUksR0FBRyxJQUFJLE1BQU0sSUFBSSxNQUFNLE9BQU8sV0FBVyxLQUFLLElBQUk7QUFBQTtBQUFBLFFBRTlFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksTUFBTSxJQUFJLEtBQUssT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBLFFBQzVFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksS0FBSyxJQUFJLE1BQU0sT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBO0FBQUEsUUFFNUUsRUFBRSxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxNQUFNLElBQUksS0FBSyxPQUFPLFdBQVcsS0FBSyxJQUFJO0FBQUEsUUFDNUUsRUFBRSxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxLQUFLLElBQUksTUFBTSxPQUFPLFdBQVcsS0FBSyxJQUFJO0FBQUE7QUFBQSxRQUU1RSxFQUFFLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEtBQUssSUFBSSxNQUFNLE9BQU8sV0FBVyxLQUFLLElBQUk7QUFBQSxRQUM1RSxFQUFFLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxJQUFJLElBQUksR0FBRyxJQUFJLE1BQU0sSUFBSSxNQUFNLE9BQU8sV0FBVyxLQUFLLElBQUk7QUFBQTtBQUFBLFFBRTlFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksTUFBTSxJQUFJLEtBQUssT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBLFFBQzVFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksS0FBSyxJQUFJLE1BQU0sT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBO0FBQUEsUUFFNUUsRUFBRSxJQUFJLEdBQUcsSUFBSSxHQUFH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QUFLLFdBQ0gsYUFDQSxZQUNGO0FBQ04sUUFBRSxZQUFZLEtBQUs7QUFDbkIsUUFBRSxXQUFXLEtBQUssU0FBUztBQUMzQixRQUFFLFFBQVEsS0FBSztBQUNmLFFBQUUsUUFBUSxLQUFLLElBQUksR0FBRyxLQUFLLGNBQWMsS0FBSyxRQUFRO0FBQ3RELFFBQUUsV0FBVyxLQUFLO0FBQ2xCLFFBQUUsY0FBYyxLQUFLO0FBQ3JCLFFBQUUsVUFBVSxLQUFLO0FBQ2pCLFFBQUUsT0FBTyxLQUFLO0FBQ2QsUUFBRSxhQUFhLEtBQUs7QUFDcEIsUUFBRSxlQUFlLEVBQUUsR0FBRyxLQUFLLGFBQWE7QUFDeEMsUUFBRSxjQUFjLEtBQUssUUFBUSxTQUFTO0FBQ3RDLFFBQUUsbUJBQW1CLEtBQUssUUFBUSxvQkFBb0I7QUFDdEQsUUFBRSxpQkFBaUIsS0FBSyxNQUFNLEtBQUssaUJBQWlCLEdBQUcsSUFBSTtBQUMzRCxRQUFFLGNBQWMsS0FBSztBQUNyQixRQUFFLGNBQWMsS0FBSyxRQUFRLGVBQWU7QUFDNUMsUUFBRSxZQUFZLEtBQUs7QUFDbkIsUUFBRSxZQUFZLEtBQUs7QUFDbkIsUUFBRSxTQUFTLEtBQUs7QUFDaEIsUUFBRSxNQUFNLEtBQUs7QUFDYixRQUFFLFdBQVcsS0FBSztBQUNsQixRQUFFLGFBQWEsS0FBSztBQUNwQixRQUFFLFNBQVMsRUFBRSxLQUFLLEtBQUssYUFBYSxLQUFLLEtBQUssWUFBWTtBQUFBLElBQzVEO0FBQUEsRUFDRjtBQUVBLFdBQVMsaUJBQWlCLG9CQUFvQixNQUFNO0FBQ2xELFNBQUssU0FBUyxPQUFPLE1BQU0sS0FBSyxNQUFNO0FBQ3BDLGFBQU8sY0FBYyxJQUFJLE1BQU0sUUFBUSxDQUFDO0FBQUEsSUFDMUMsQ0FBQztBQUNELFFBQUksVUFBVTtBQUFBLEVBQ2hCLENBQUM7IiwKICAibmFtZXMiOiBbImIiLCAiZGlnaXRzIiwgInciLCAicmVnIiwgInIiLCAiYyIsICJuciIsICJuYyIsICJfIiwgImJhbmRzIiwgInJvd0NlbGxzIiwgImNvbENlbGxzIl0KfQo=
