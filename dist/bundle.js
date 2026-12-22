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
      parSeconds: { easy: 45, medium: 75, hard: 110 }
    },
    {
      size: 6,
      label: "6\xD76 Swift",
      boxRows: 2,
      boxCols: 3,
      symbolsDesc: "1 \u2013 6",
      scoreMultiplier: 0.85,
      parSeconds: { easy: 120, medium: 180, hard: 260 }
    },
    {
      size: 9,
      label: "9\xD79 Standard",
      boxRows: 3,
      boxCols: 3,
      symbolsDesc: "1 \u2013 9",
      scoreMultiplier: 1,
      parSeconds: { easy: 300, medium: 480, hard: 720 }
    },
    {
      size: 12,
      label: "12\xD712 Grand",
      boxRows: 3,
      boxCols: 4,
      symbolsDesc: "1\u20139, A\u2013C",
      scoreMultiplier: 1.6,
      parSeconds: { easy: 600, medium: 900, hard: 1200 }
    },
    {
      size: 16,
      label: "16\xD716 Master",
      boxRows: 4,
      boxCols: 4,
      symbolsDesc: "1\u20139, A\u2013G",
      scoreMultiplier: 2.4,
      parSeconds: { easy: 960, medium: 1400, hard: 1800 }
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
      selectVariantHeading: "1. Select Sudoku Variant",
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
      lbSubtitle: "Top scores on this device \xB7 Filter by mode or difficulty",
      allModes: "All Modes",
      allDifficulties: "All Difficulties",
      lbEmpty: "No scores recorded for this filter yet. Solve a puzzle to claim #1!",
      gamePaused: "Game Paused",
      resume: "Resume",
      restartPuzzle: "Restart Puzzle",
      changeMode: "Change Mode",
      settings: "Settings",
      languageLabel: "Language",
      bgMusic: "Background Music",
      sfx: "Sound Effects",
      autoClearNotes: "Auto-Clear Notes",
      highlightSame: "Highlight Matching Digits",
      done: "Done",
      puzzleSolved: "Puzzle Solved!",
      mistakeLimit: "Mistake Limit Reached",
      basePlacement: "Base + Placement",
      timeBonus: "Time Bonus",
      accuracyBonus: "Accuracy Bonus",
      diffMultiplier: "Difficulty Multiplier",
      finalScore: "Final Score",
      progress: "Progress",
      scoreSoFar: "Score So Far",
      arcadeNickname: "Arcade Nickname",
      nicknamePlaceholder: "PLAYER 1",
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
        hard: { name: "Hard", tagline: "Deep deduction \xB7 3\xD7 Score", pointsBadge: "3\xD7 Points" }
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
      selectVariantHeading: "1. \u9009\u62E9\u6570\u72EC\u73A9\u6CD5",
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
      lbSubtitle: "\u672C\u673A\u6700\u9AD8\u5206\u8BB0\u5F55 \xB7 \u6309\u73A9\u6CD5\u4E0E\u96BE\u5EA6\u7B5B\u9009",
      allModes: "\u5168\u90E8\u73A9\u6CD5",
      allDifficulties: "\u5168\u90E8\u96BE\u5EA6",
      lbEmpty: "\u8BE5\u7B5B\u9009\u6761\u4EF6\u4E0B\u6682\u65E0\u8BB0\u5F55\uFF0C\u5B8C\u6210\u4E00\u5C40\u5373\u53EF\u767B\u4E0A\u699C\u9996\uFF01",
      gamePaused: "\u6E38\u620F\u6682\u505C",
      resume: "\u7EE7\u7EED\u6E38\u620F",
      restartPuzzle: "\u91CD\u65B0\u5F00\u59CB",
      changeMode: "\u5207\u6362\u73A9\u6CD5",
      settings: "\u8BBE\u7F6E",
      languageLabel: "\u754C\u9762\u8BED\u8A00",
      bgMusic: "\u80CC\u666F\u97F3\u4E50",
      sfx: "\u97F3\u6548\u53CD\u9988",
      autoClearNotes: "\u81EA\u52A8\u6E05\u9664\u7B14\u8BB0",
      highlightSame: "\u9AD8\u4EAE\u76F8\u540C\u6570\u5B57",
      done: "\u5B8C\u6210",
      puzzleSolved: "\u89E3\u8C1C\u6210\u529F\uFF01",
      mistakeLimit: "\u5931\u8BEF\u6B21\u6570\u5DF2\u8FBE\u4E0A\u9650",
      basePlacement: "\u57FA\u7840\u4E0E\u586B\u6570\u5F97\u5206",
      timeBonus: "\u901F\u5EA6\u5956\u52B1",
      accuracyBonus: "\u7CBE\u51C6\u5956\u52B1",
      diffMultiplier: "\u96BE\u5EA6\u500D\u7387",
      finalScore: "\u6700\u7EC8\u5F97\u5206",
      progress: "\u5B8C\u6210\u8FDB\u5EA6",
      scoreSoFar: "\u5F53\u524D\u5F97\u5206",
      arcadeNickname: "\u73A9\u5BB6\u6635\u79F0",
      nicknamePlaceholder: "\u73A9\u5BB6 1",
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
        hard: { name: "\u56F0\u96BE", tagline: "\u6DF1\u5EA6\u6F14\u7ECE \xB7 3\xD7 \u79EF\u5206", pointsBadge: "3\xD7 \u79EF\u5206" }
      }
    }
  };
  function getBundle(lang) {
    return TRANSLATIONS[lang] ?? TRANSLATIONS.en;
  }
  function formatVariantModeTag(lang, variant, size) {
    const b = getBundle(lang);
    const v = b.variants[variant];
    if (variant === "classic") {
      return `${v.shortName} ${size}\xD7${size}`;
    }
    return `${v.shortName} ${v.sizeTag}`;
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

  // src/storage.ts
  var KEY_SETTINGS = "sudoku_settings_v1";
  var KEY_LEADERBOARD = "sudoku_leaderboard_v1";
  var KEY_NICKNAME = "sudoku_nickname_v1";
  var KEY_BEST_SCORE = "sudoku_best_score_v1";
  var LOCAL_LANG_KEY = "sudoku_lang_v1";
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
  var SEED_LEADERBOARD = [
    {
      id: "seed-samurai",
      nickname: "SHOGUN_5",
      variant: "samurai",
      size: 9,
      difficulty: "medium",
      score: 7680,
      timeSeconds: 840,
      mistakes: 0,
      createdAt: 1700000009e3,
      isSeed: true
    },
    {
      id: "seed-1",
      nickname: "LOGIC_ACE",
      variant: "classic",
      size: 9,
      difficulty: "hard",
      score: 5820,
      timeSeconds: 318,
      mistakes: 0,
      createdAt: 1700000001e3,
      isSeed: true
    },
    {
      id: "seed-2",
      nickname: "NOVA_9",
      variant: "killer",
      size: 9,
      difficulty: "medium",
      score: 5140,
      timeSeconds: 392,
      mistakes: 1,
      createdAt: 1700000002e3,
      isSeed: true
    },
    {
      id: "seed-cube",
      nickname: "HYPERCUBE",
      variant: "cubenet",
      size: 9,
      difficulty: "medium",
      score: 4860,
      timeSeconds: 295,
      mistakes: 0,
      createdAt: 1700000008e3,
      isSeed: true
    },
    {
      id: "seed-jigsaw",
      nickname: "POLY_PRO",
      variant: "jigsaw",
      size: 9,
      difficulty: "medium",
      score: 4520,
      timeSeconds: 340,
      mistakes: 0,
      createdAt: 1700000007e3,
      isSeed: true
    },
    {
      id: "seed-3",
      nickname: "HEX_MIND",
      variant: "classic",
      size: 16,
      difficulty: "easy",
      score: 4380,
      timeSeconds: 615,
      mistakes: 0,
      createdAt: 1700000003e3,
      isSeed: true
    },
    {
      id: "seed-4",
      nickname: "X_SOLVER",
      variant: "diagonal",
      size: 9,
      difficulty: "medium",
      score: 4120,
      timeSeconds: 285,
      mistakes: 0,
      createdAt: 1700000004e3,
      isSeed: true
    },
    {
      id: "seed-sky",
      nickname: "SKYLINE_6",
      variant: "skyscraper",
      size: 6,
      difficulty: "medium",
      score: 3640,
      timeSeconds: 168,
      mistakes: 0,
      createdAt: 170000001e4,
      isSeed: true
    },
    {
      id: "seed-6",
      nickname: "SWIFT_6",
      variant: "classic",
      size: 6,
      difficulty: "easy",
      score: 1460,
      timeSeconds: 74,
      mistakes: 0,
      createdAt: 1700000006e3,
      isSeed: true
    }
  ];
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
  async function loadNickname() {
    const raw = await loadState(KEY_NICKNAME, "PLAYER 1");
    if (typeof raw !== "string" || !raw.trim()) return "PLAYER 1";
    return sanitizeNickname(raw);
  }
  async function saveNickname(name) {
    await saveState(KEY_NICKNAME, sanitizeNickname(name));
  }
  function sanitizeNickname(raw) {
    const cleaned = raw.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 12);
    return cleaned || "PLAYER 1";
  }
  async function loadLeaderboard() {
    const raw = await loadState(KEY_LEADERBOARD, null);
    if (!Array.isArray(raw) || raw.length === 0) {
      return SEED_LEADERBOARD.slice().sort((a, b) => b.score - a.score);
    }
    return raw.filter(
      (e) => e && typeof e.nickname === "string" && Number.isFinite(e.score) && Number.isFinite(e.timeSeconds)
    ).sort((a, b) => b.score - a.score).slice(0, 80);
  }
  async function addLeaderboardEntry(entry) {
    const list = await loadLeaderboard();
    const fullEntry = {
      ...entry,
      nickname: sanitizeNickname(entry.nickname),
      id: `run-${Date.now()}-${Math.floor(Math.random() * 1e4)}`,
      createdAt: Date.now()
    };
    list.push(fullEntry);
    list.sort((a, b) => b.score - a.score || a.timeSeconds - b.timeSeconds);
    const trimmed = list.slice(0, 80);
    await saveState(KEY_LEADERBOARD, trimmed);
    const topScore = trimmed.reduce((m, e) => Math.max(m, e.score), 0);
    await saveState(KEY_BEST_SCORE, topScore);
    return trimmed;
  }
  async function loadBestScore() {
    const raw = await loadState(KEY_BEST_SCORE, 0);
    if (Number.isFinite(raw) && raw > 0) return raw;
    const list = await loadLeaderboard();
    return list.reduce((m, e) => Math.max(m, e.score), 0);
  }
  function computeCompletionScore(params) {
    const variantCfg = getVariantConfig(params.variant);
    const sizeCfg = getGridSizeConfig(params.size);
    const diffCfg = getDifficultyConfig(params.difficulty);
    const basePoints = Math.round(
      800 * variantCfg.scoreMultiplier * sizeCfg.scoreMultiplier + params.liveScore
    );
    const par = params.variant === "samurai" ? sizeCfg.parSeconds[params.difficulty] * 3.2 : sizeCfg.parSeconds[params.difficulty];
    const speedRatio = Math.max(0, Math.min(1, (par - params.elapsedSeconds) / par));
    const timeBonus = Math.round(600 * speedRatio * sizeCfg.scoreMultiplier * variantCfg.scoreMultiplier);
    const mistakePenalty = params.mistakes * 120;
    const hintPenalty = params.hintsUsed * 90;
    const accuracyBonus = Math.max(0, 350 - mistakePenalty - hintPenalty);
    const totalScore = Math.round(
      (basePoints + timeBonus + accuracyBonus) * diffCfg.multiplier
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
  function generateSamuraiPuzzle(difficulty) {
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
    const ratio = difficulty === "easy" ? 0.56 : difficulty === "medium" ? 0.45 : 0.36;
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
          nodeBudget: 700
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
      totalBlanks
    };
  }
  function generateCubeNetPuzzle(difficulty) {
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
    const givens = cloneGrid(solution);
    const ratio = difficulty === "easy" ? 0.56 : difficulty === "medium" ? 0.44 : 0.34;
    const targetBlanks = Math.round(cells.length * (1 - ratio));
    const order = shuffle(cells.slice());
    let blanks = 0;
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
    for (const [r, c] of order) {
      if (blanks >= targetBlanks) break;
      const backup = givens[r][c];
      givens[r][c] = 0;
      if (countCubeSolutions(cloneGrid(givens), 1200) === 1) {
        blanks++;
      } else {
        givens[r][c] = backup;
      }
    }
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
      givens,
      activeMask,
      totalBlanks: blanks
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
  function generateKillerCages(solution) {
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
    for (const [sr, sc] of coords) {
      if (assigned[sr][sc] !== -1) continue;
      const cageId = cages.length;
      const targetLen = Math.random() < 0.45 ? 2 : Math.random() < 0.8 ? 3 : 4;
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
            if (neighborCage.cells.length < 4 && !neighborCage.cells.some(([r, c]) => solution[r][c] === val)) {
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
  function generateOddEvenMap(solution, givens, difficulty) {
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
    const blankTarget = difficulty === "easy" ? 28 : difficulty === "medium" ? 24 : 20;
    const givenTarget = 8;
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
  function buildSkyscraperClues(solution, difficulty) {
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
    const hideCount = difficulty === "easy" ? 0 : difficulty === "medium" ? 4 : 6;
    const slots = [];
    for (let i = 0; i < n; i++) {
      slots.push({ arr: top, idx: i }, { arr: bottom, idx: i }, { arr: left, idx: i }, { arr: right, idx: i });
    }
    shuffle(slots);
    for (let i = 0; i < hideCount; i++) {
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
  function carveClues(solution, size, boxRows, boxCols, variant, difficulty, extra = {}) {
    const givens = cloneGrid(solution);
    const diffCfg = getDifficultyConfig(difficulty);
    const totalCells = size * size;
    let ratio = diffCfg.clueRatio;
    if (size === 4) {
      ratio = difficulty === "easy" ? 0.56 : difficulty === "medium" ? 0.44 : 0.375;
    } else if (size === 6) {
      if (variant === "skyscraper") {
        ratio = difficulty === "easy" ? 0.44 : difficulty === "medium" ? 0.33 : 0.25;
      } else {
        ratio = difficulty === "easy" ? 0.55 : difficulty === "medium" ? 0.44 : 0.36;
      }
    } else if (size === 12) {
      ratio = difficulty === "easy" ? 0.62 : difficulty === "medium" ? 0.52 : 0.44;
    } else if (size === 16) {
      ratio = difficulty === "easy" ? 0.66 : difficulty === "medium" ? 0.57 : 0.49;
    } else if (variant === "killer") {
      ratio = difficulty === "easy" ? 0.34 : difficulty === "medium" ? 0.2 : 0.1;
    } else if (variant === "consecutive") {
      ratio = difficulty === "easy" ? 0.44 : difficulty === "medium" ? 0.33 : 0.24;
    } else if (variant === "nonconsecutive") {
      ratio = difficulty === "easy" ? 0.46 : difficulty === "medium" ? 0.36 : 0.27;
    } else if (variant === "window") {
      ratio = difficulty === "easy" ? 0.46 : difficulty === "medium" ? 0.36 : 0.27;
    } else if (variant === "arrow") {
      ratio = difficulty === "easy" ? 0.48 : difficulty === "medium" ? 0.38 : 0.29;
    } else if (variant === "oddeven") {
      ratio = difficulty === "easy" ? 0.5 : difficulty === "medium" ? 0.39 : 0.31;
    }
    const targetClues = Math.max(variant === "killer" ? 6 : size, Math.round(totalCells * ratio));
    const targetBlanks = totalCells - targetClues;
    const coords = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) coords.push([r, c]);
    }
    shuffle(coords);
    let blanks = 0;
    if (size <= 9) {
      const nodeBudget = size === 9 ? 1400 : 800;
      for (const [r, c] of coords) {
        if (blanks >= targetBlanks) break;
        const backup = givens[r][c];
        givens[r][c] = 0;
        if (variant === "killer") {
          blanks++;
          continue;
        }
        const work = cloneGrid(givens);
        const count = countSolutionsBounded(work, {
          size,
          boxRows,
          boxCols,
          diagonal: variant === "diagonal",
          window: variant === "window",
          nonConsecutive: variant === "nonconsecutive",
          regionMap: extra.regionMap,
          consecutiveH: extra.consecutiveH,
          consecutiveV: extra.consecutiveV,
          limit: 2,
          nodeBudget
        });
        if (count === 1) {
          blanks++;
        } else {
          givens[r][c] = backup;
        }
      }
    } else {
      const rowClues = new Int32Array(size).fill(size);
      const colClues = new Int32Array(size).fill(size);
      const boxClues = new Int32Array(size).fill(size);
      const stacksPerRow = size / boxCols;
      const minPerUnit = Math.max(3, Math.floor(size * ratio * 0.65));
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
    }
    return givens;
  }
  function generatePuzzle(variant, requestedSize, difficulty) {
    if (variant === "samurai") {
      return generateSamuraiPuzzle(difficulty);
    }
    if (variant === "cubenet") {
      return generateCubeNetPuzzle(difficulty);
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
    const givens = carveClues(
      solution,
      size,
      boxRows,
      boxCols,
      variant,
      difficulty,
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
      totalBlanks
    };
    if (variant === "oddeven") {
      puzzle.oddEvenMap = generateOddEvenMap(solution, givens, difficulty);
    } else if (variant === "killer") {
      puzzle.cages = generateKillerCages(solution);
    } else if (variant === "jigsaw" && regionMap) {
      puzzle.regionMap = regionMap;
    } else if (variant === "consecutive" && consecutiveH && consecutiveV) {
      puzzle.consecutiveH = consecutiveH;
      puzzle.consecutiveV = consecutiveV;
    } else if (variant === "skyscraper") {
      puzzle.skyscrapers = buildSkyscraperClues(solution, difficulty);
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
  var SudokuApp = class {
    audio = new SudokuAudio();
    boardCanvas;
    // Persistent state
    settings = {
      ...DEFAULT_SETTINGS,
      language: readCachedLanguage()
    };
    leaderboard = [];
    bestScore = 0;
    nickname = "PLAYER 1";
    // Navigation state
    currentScreen = "title";
    previousScreen = "title";
    selectedVariant = "classic";
    selectedSize = 9;
    selectedDifficulty = "easy";
    // Leaderboard filters
    lbFilterVariant = "all";
    lbFilterDiff = "all";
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
      this.applyLanguage();
      this.bindEvents();
      this.registerWindowHandle();
      void this.hydrate();
      this.startLoop();
    }
    async hydrate() {
      const [settings, lb, best, nick] = await Promise.all([
        loadSettings(),
        loadLeaderboard(),
        loadBestScore(),
        loadNickname()
      ]);
      this.settings = settings;
      this.leaderboard = lb;
      this.bestScore = best;
      this.nickname = nick;
      this.audio.applySettings(this.settings);
      this.applyLanguage();
      this.syncSettingsUI();
      this.syncHomeBest();
      this.renderLeaderboard();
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
      byId("btn-home-lang").textContent = lang === "en" ? "\u4E2D\u6587" : "EN";
      byId("btn-play-lang").textContent = lang === "en" ? "\u4E2D\u6587" : "EN";
      byId("quick-badge").textContent = b.featuredMode;
      byId("quick-desc").textContent = b.featuredDesc;
      byId("btn-quick-play").textContent = b.startGame;
      byId("variant-heading").textContent = b.selectVariantHeading;
      this.syncHomeBest();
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
      byId("lb-arena-pill").textContent = b.localArena;
      byId("lb-title").textContent = b.leaderboard;
      byId("lb-subtitle").textContent = b.lbSubtitle;
      byId("pause-title").textContent = b.gamePaused;
      byId("btn-pause-resume").textContent = b.resume;
      byId("btn-pause-restart").textContent = b.restartPuzzle;
      byId("btn-pause-menu").textContent = b.changeMode;
      byId("settings-title").textContent = b.settings;
      byId("lbl-set-lang").textContent = b.languageLabel;
      byId("lbl-set-music").textContent = b.bgMusic;
      byId("lbl-set-sfx").textContent = b.sfx;
      byId("lbl-set-autoclear").textContent = b.autoClearNotes;
      byId("lbl-set-highlight").textContent = b.highlightSame;
      byId("btn-settings-done").textContent = b.done;
      byId("btn-lang-en").classList.toggle("active", lang === "en");
      byId("btn-lang-zh").classList.toggle("active", lang === "zh");
      byId("lbl-nickname").textContent = b.arcadeNickname;
      byId("input-nickname").placeholder = b.nicknamePlaceholder;
      byId("save-score-status").textContent = b.savedToLb;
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
          byId("pause-summary").textContent = `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} \xB7 ${dCfg.name}`;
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
      const diffGrid = byId("difficulty-grid");
      diffGrid.innerHTML = "";
      for (const d of DIFFICULTIES) {
        const dt = b.difficulties[d.id];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "select-card";
        btn.dataset.difficulty = d.id;
        btn.innerHTML = `
        <div class="card-icon-box" aria-hidden="true">
          <strong style="font-family:'SpaceMono',monospace;font-size:17px;">${d.multiplier}\xD7</strong>
        </div>
        <div class="card-body">
          <div class="card-title-row">
            <span class="card-title">${dt.name}</span>
            <span class="card-badge badge-${d.id}">${dt.pointsBadge}</span>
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
      this.buildLeaderboardFilters();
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
    buildLeaderboardFilters() {
      const b = getBundle(this.settings.language);
      const varRow = byId("lb-variant-filters");
      const diffRow = byId("lb-diff-filters");
      varRow.innerHTML = "";
      diffRow.innerHTML = "";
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
      const diffItems = [
        { id: "all", label: b.allDifficulties },
        ...DIFFICULTIES.map((d) => ({ id: d.id, label: b.difficulties[d.id].name }))
      ];
      for (const item of diffItems) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `filter-chip${item.id === this.lbFilterDiff ? " active" : ""}`;
        chip.textContent = item.label;
        chip.addEventListener("click", () => {
          this.audio.play("btn");
          this.lbFilterDiff = item.id;
          this.buildLeaderboardFilters();
          this.renderLeaderboard();
        });
        diffRow.appendChild(chip);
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
        this.selectedVariant = "classic";
        this.selectedSize = 9;
        this.selectedDifficulty = "easy";
        this.startNewGame("classic", 9, "easy");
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
      const closeSettings = () => {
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
      byId("btn-save-score").addEventListener("click", () => void this.handleSaveScore());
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
      window.addEventListener("resize", () => this.resizeBoard());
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
      this.renderLeaderboard();
      this.showScreen("leaderboard");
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
    }
    startNewGame(variant, size, difficulty) {
      const vCfg = getVariantConfig(variant);
      this.selectedVariant = variant;
      this.selectedSize = vCfg.supportsSizes ? size : vCfg.defaultSize;
      this.selectedDifficulty = difficulty;
      this.puzzle = generatePuzzle(this.selectedVariant, this.selectedSize, this.selectedDifficulty);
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
      this.elapsedSeconds = 0;
      this.filledCount = 0;
      this.paused = false;
      this.won = false;
      this.gameOver = false;
      this.completedUnits.clear();
      this.boardCanvas.clearAnimations();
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
        btn.innerHTML = `<span>${digitToSymbol(d)}</span><span class="num-rem" id="num-rem-${d}"></span>`;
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
        const diffMult = getDifficultyConfig(this.puzzle.difficulty).multiplier;
        this.liveScore += 20 * diffMult;
        if (this.settings.autoClearNotes) {
          this.clearPeerNotes(r, c, digit, clearedPeerNotes);
        }
        this.boardCanvas.triggerPulse(r, c, "place");
        this.checkNewlyCompletedUnits(r, c, diffMult);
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
    clearPeerNotes(r, c, digit, out) {
      if (!this.puzzle) return;
      for (const [pr, pc] of getPeers(this.puzzle, r, c)) {
        if (this.notes[pr][pc].has(digit)) {
          this.notes[pr][pc].delete(digit);
          out.push({ row: pr, col: pc, digit });
        }
      }
    }
    checkUnitCells(key, cells, bonus) {
      if (!this.puzzle || this.completedUnits.has(key)) return;
      for (const [rr, cc] of cells) {
        if (this.values[rr][cc] !== this.puzzle.solution[rr][cc]) return;
      }
      this.completedUnits.add(key);
      this.liveScore += bonus;
      for (const [rr, cc] of cells) {
        this.boardCanvas.triggerPulse(rr, cc, "unit");
      }
    }
    checkNewlyCompletedUnits(r, c, diffMult) {
      if (!this.puzzle) return;
      const { variant, size, boxRows, boxCols } = this.puzzle;
      if (variant === "cubenet") {
        for (const f of CUBE_FACES) {
          if (r >= f.r0 && r < f.r0 + 3 && c >= f.c0 && c < f.c0 + 3) {
            const cells = [];
            for (let rr = f.r0; rr < f.r0 + 3; rr++) {
              for (let cc = f.c0; cc < f.c0 + 3; cc++) cells.push([rr, cc]);
            }
            this.checkUnitCells(`face-${f.id}`, cells, 70 * diffMult);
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
            this.checkUnitCells(`s${sg.id}-r${r}`, rowCells2, 50 * diffMult);
            this.checkUnitCells(`s${sg.id}-c${c}`, colCells2, 50 * diffMult);
            const br0 = sg.r0 + Math.floor((r - sg.r0) / 3) * 3;
            const bc0 = sg.c0 + Math.floor((c - sg.c0) / 3) * 3;
            const boxCells = [];
            for (let rr = br0; rr < br0 + 3; rr++) {
              for (let cc = bc0; cc < bc0 + 3; cc++) boxCells.push([rr, cc]);
            }
            this.checkUnitCells(`s-box-${br0}-${bc0}`, boxCells, 60 * diffMult);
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
      this.checkUnitCells(`r-${r}`, rowCells, 50 * diffMult);
      this.checkUnitCells(`c-${c}`, colCells, 50 * diffMult);
      if (variant === "jigsaw" && this.puzzle.regionMap) {
        const reg = this.puzzle.regionMap[r][c];
        const regCells = [];
        for (let rr = 0; rr < size; rr++) {
          for (let cc = 0; cc < size; cc++) {
            if (this.puzzle.regionMap[rr][cc] === reg) regCells.push([rr, cc]);
          }
        }
        this.checkUnitCells(`reg-${reg}`, regCells, 60 * diffMult);
      } else {
        const br = Math.floor(r / boxRows);
        const bc = Math.floor(c / boxCols);
        const boxCells = [];
        for (let rr = br * boxRows; rr < (br + 1) * boxRows; rr++) {
          for (let cc = bc * boxCols; cc < (bc + 1) * boxCols; cc++) {
            boxCells.push([rr, cc]);
          }
        }
        this.checkUnitCells(`b-${br}-${bc}`, boxCells, 60 * diffMult);
      }
      if (variant === "window") {
        const wIdx = getWindowIndex(r, c);
        if (wIdx !== -1) {
          const w = WINDOW_BOXES[wIdx];
          const wCells = [];
          for (let rr = w.r0; rr < w.r0 + 3; rr++) {
            for (let cc = w.c0; cc < w.c0 + 3; cc++) wCells.push([rr, cc]);
          }
          this.checkUnitCells(`win-${wIdx}`, wCells, 70 * diffMult);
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
      this.boardCanvas.triggerPulse(targetR, targetC, "hint");
      this.audio.play("hint");
      this.syncPlayingHUD();
      if (this.filledCount >= this.puzzle.totalBlanks) {
        this.handleVictory();
      }
    }
    handleVictory() {
      if (!this.puzzle) return;
      this.won = true;
      this.gameOver = true;
      this.paused = false;
      this.audio.play("complete");
      this.boardCanvas.triggerVictoryBurst();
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
      if (breakdown.totalScore > this.bestScore) {
        this.bestScore = breakdown.totalScore;
        this.syncHomeBest();
      }
      this.showResultModal(true);
      this.syncPlayingHUD();
    }
    handleMistakeLimit() {
      this.won = false;
      this.gameOver = true;
      this.paused = false;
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
      const nickBox = byId("nickname-box");
      const continueBtn = byId("btn-result-continue");
      const saveStatus = byId("save-score-status");
      const nickInput = byId("input-nickname");
      const saveBtn = byId("btn-save-score");
      subtitle.textContent = `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} \xB7 ${dName} \xB7 ${formatTime(this.elapsedSeconds)}`;
      if (isWin && this.finalBreakdown) {
        icon.textContent = "\u2605";
        icon.className = "result-icon";
        title.textContent = b.puzzleSolved;
        const bd = this.finalBreakdown;
        breakdownEl.innerHTML = `
        <div class="score-line"><span>${b.basePlacement}</span><strong>+${bd.basePoints.toLocaleString()}</strong></div>
        <div class="score-line"><span>${b.timeBonus}</span><strong>+${bd.timeBonus.toLocaleString()}</strong></div>
        <div class="score-line"><span>${b.accuracyBonus}</span><strong>+${bd.accuracyBonus.toLocaleString()}</strong></div>
        <div class="score-line"><span>${b.diffMultiplier}</span><strong>\xD7${bd.difficultyMultiplier}</strong></div>
        <div class="score-line total"><span>${b.finalScore}</span><strong>${bd.totalScore.toLocaleString()}</strong></div>
      `;
        nickBox.classList.remove("hidden");
        continueBtn.classList.add("hidden");
        nickInput.value = this.nickname;
        saveBtn.disabled = this.scoreSavedForRun;
        saveBtn.textContent = this.scoreSavedForRun ? b.saved : b.save;
        saveStatus.classList.toggle("hidden", !this.scoreSavedForRun);
      } else {
        icon.textContent = "!";
        icon.className = "result-icon loss";
        title.textContent = b.mistakeLimit;
        breakdownEl.innerHTML = `
        <div class="score-line"><span>${b.progress}</span><strong>${this.filledCount}/${this.puzzle.totalBlanks}</strong></div>
        <div class="score-line"><span>${b.mistakes}</span><strong>${this.mistakes}/${this.maxMistakes}</strong></div>
        <div class="score-line"><span>${b.scoreSoFar}</span><strong>${this.liveScore.toLocaleString()}</strong></div>
      `;
        nickBox.classList.add("hidden");
        continueBtn.classList.remove("hidden");
      }
      this.modalResult.classList.remove("hidden");
      this.syncWindowState();
    }
    async handleSaveScore() {
      if (!this.puzzle || !this.finalBreakdown || this.scoreSavedForRun) return;
      const b = getBundle(this.settings.language);
      const nickInput = byId("input-nickname");
      const saveBtn = byId("btn-save-score");
      const saveStatus = byId("save-score-status");
      const cleaned = sanitizeNickname(nickInput.value);
      this.nickname = cleaned;
      nickInput.value = cleaned;
      this.scoreSavedForRun = true;
      saveBtn.disabled = true;
      saveBtn.textContent = b.saved;
      saveStatus.classList.remove("hidden");
      this.audio.play("place");
      await saveNickname(cleaned);
      this.leaderboard = await addLeaderboardEntry({
        nickname: cleaned,
        variant: this.puzzle.variant,
        size: this.puzzle.size,
        difficulty: this.puzzle.difficulty,
        score: this.finalBreakdown.totalScore,
        timeSeconds: Math.round(this.elapsedSeconds),
        mistakes: this.mistakes
      });
      this.bestScore = Math.max(this.bestScore, this.finalBreakdown.totalScore);
      this.syncHomeBest();
      this.renderLeaderboard();
    }
    renderLeaderboard() {
      const lang = this.settings.language;
      const b = getBundle(lang);
      const listEl = byId("lb-list");
      const filtered = this.leaderboard.filter((entry) => {
        if (this.lbFilterVariant !== "all" && entry.variant !== this.lbFilterVariant) {
          return false;
        }
        if (this.lbFilterDiff !== "all" && entry.difficulty !== this.lbFilterDiff) {
          return false;
        }
        return true;
      });
      listEl.innerHTML = "";
      if (filtered.length === 0) {
        listEl.innerHTML = `<div class="lb-empty">${b.lbEmpty}</div>`;
        return;
      }
      filtered.forEach((entry, idx) => {
        const row = document.createElement("div");
        row.className = `lb-row${idx === 0 ? " top-1" : ""}`;
        const dName = b.difficulties[entry.difficulty]?.name ?? entry.difficulty;
        const modeTag = formatVariantModeTag(lang, entry.variant, entry.size);
        row.innerHTML = `
        <div class="lb-rank">#${idx + 1}</div>
        <div class="lb-main">
          <div class="lb-name">${entry.nickname}</div>
          <div class="lb-tags">${modeTag} \xB7 ${dName}</div>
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
      byId("pause-summary").textContent = `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} \xB7 ${dName}`;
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
    }
    syncSettingsUI() {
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
    syncHomeBest() {
      const b = getBundle(this.settings.language);
      byId("home-best-chip").textContent = `${b.bestPrefix} ${this.bestScore.toLocaleString()}`;
    }
    syncPlayingHUD() {
      if (!this.puzzle) return;
      const lang = this.settings.language;
      const b = getBundle(lang);
      byId("hud-progress").textContent = `${this.filledCount}/${this.puzzle.totalBlanks}`;
      byId("hud-timer").textContent = formatTime(this.elapsedSeconds);
      byId("hud-best").textContent = this.bestScore.toLocaleString();
      byId("hud-variant-label").textContent = formatVariantModeTag(
        lang,
        this.puzzle.variant,
        this.puzzle.size
      );
      byId("hud-diff").textContent = b.difficulties[this.puzzle.difficulty].name;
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
        if (w >= 180 && h >= 150) {
          this.boardCanvas.resize(w, h);
        }
        return;
      }
      const target = Math.floor(Math.min(rect.width, rect.height, 560));
      if (target >= 180) {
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
          variant: "classic",
          size: 9,
          difficulty: "easy",
          elapsedSeconds: 0,
          filledCount: 0,
          totalBlanks: 0,
          hintsLeft: 3,
          notesMode: false,
          paused: false,
          won: false,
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
        startQuickGame: (variant = "classic", size = 9, difficulty = "easy") => {
          this.startNewGame(variant, size, difficulty);
        },
        selectCell: (row, col) => this.selectCell(row, col),
        enterDigit: (digit) => this.enterDigit(digit),
        solveNextCell: () => this.solveNextCell()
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
      s.elapsedSeconds = Math.round(this.elapsedSeconds * 100) / 100;
      s.filledCount = this.filledCount;
      s.totalBlanks = this.puzzle?.totalBlanks ?? 0;
      s.hintsLeft = this.hintsLeft;
      s.notesMode = this.notesMode;
      s.paused = this.paused;
      s.won = this.won;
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vLi4vb3B0L3BpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybS50cyIsICIuLi8uLi9vcHQvcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvLnRzIiwgIi4uL3NyYy9hdWRpby50cyIsICIuLi9zcmMvdHlwZXMudHMiLCAiLi4vc3JjL2kxOG4udHMiLCAiLi4vc3JjL3N1ZG9rdS9ydWxlcy50cyIsICIuLi9zcmMvYm9hcmRDYW52YXMudHMiLCAiLi4vc3JjL3N0b3JhZ2UudHMiLCAiLi4vc3JjL3N1ZG9rdS9nZW5lcmF0b3IudHMiLCAiLi4vc3JjL21haW4udHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8qKlxuICogQGZpbGVvdmVydmlldyBQbGF0Zm9ybSBzdG9yYWdlLCBhdXRvLXNhdmUsIGFuZCB0b3VjaC1nYW1lcGFkIGhlbHBlcnMgZm9yXG4gKiBQaWxsb3dmb3J0IFdlYiBnYW1lcy5cbiAqXG4gKiBXcmFwcyBgd2luZG93LnBpbGxvd2ZvcnQ/LnN0b3JhZ2VgICh3aXRoIGEgc2FmZSBgbG9jYWxTdG9yYWdlYCBmYWxsYmFjayBmb3JcbiAqIGxvY2FsIHBsYXl0ZXN0cyBhbmQgc3RhbmRhbG9uZSBwcmV2aWV3cykgYW5kIGB3aW5kb3cucGlsbG93Zm9ydD8uZ2FtZXBhZGBcbiAqIHNvIGdhbWVzIGRvIG5vdCBuZWVkIHRvIHJlLWltcGxlbWVudCBwZXJzaXN0ZW5jZSBwbHVtYmluZyBvciByZWFkIFNESyBgLmQudHNgXG4gKiBmaWxlcyBvbiBldmVyeSBidWlsZC5cbiAqL1xuXG4vKiogQSB0b3VjaC1nYW1lcGFkIGJ1dHRvbiBzcGVjIG1hdGNoaW5nIGBwaWxsb3dmb3J0L2dhbWVwYWQuZC50c2AuICovXG5leHBvcnQgdHlwZSBHYW1lcGFkQnV0dG9uID0gdHJ1ZSB8IHN0cmluZyB8IHtsYWJlbDogc3RyaW5nOyBrZXk6IHN0cmluZ307XG5cbi8qKiBUb3VjaC1nYW1lcGFkIGNvbnRyb2wgbGF5b3V0IG1hdGNoaW5nIGBwaWxsb3dmb3J0L2dhbWVwYWQuZC50c2AuICovXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVwYWRDb250cm9scyB7XG4gIGRwYWQ/OiB0cnVlIHwgJ2Fycm93cycgfCAnd2FzZCc7XG4gIGE/OiBHYW1lcGFkQnV0dG9uO1xuICBiPzogR2FtZXBhZEJ1dHRvbjtcbiAgeD86IEdhbWVwYWRCdXR0b247XG4gIHk/OiBHYW1lcGFkQnV0dG9uO1xuICBsb29rPzogKGR4OiBudW1iZXIsIGR5OiBudW1iZXIpID0+IHZvaWQ7XG4gIHpvb20/OiB0cnVlO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcmVnaXN0ZXJBdXRvU2F2ZSgpLCBtYXRjaGluZyBgcGlsbG93Zm9ydC9zdG9yYWdlLmQudHNgLiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdXRvU2F2ZU9wdGlvbnMge1xuICAvKiogUGVyaW9kaWMgc2F2ZSBpbnRlcnZhbCBpbiBtcyAoZGVmYXVsdCAxMDAwMCwgbWluIDEwMDA7IDAgZGlzYWJsZXMpLiAqL1xuICBpbnRlcnZhbE1zPzogbnVtYmVyO1xuICAvKiogV2hlbiBzZXQsIHBlcnNpc3RzIHRoZSBjYWxsYmFjaydzIHJldHVybiB2YWx1ZSB1bmRlciB0aGlzIHNpbmdsZSBrZXkuICovXG4gIGtleT86IHN0cmluZztcbn1cblxuLyoqIENhbGxiYWNrIHBhc3NlZCB0byByZWdpc3RlckF1dG9TYXZlKCkuICovXG5leHBvcnQgdHlwZSBBdXRvU2F2ZUNhbGxiYWNrID0gKFxuICByZWFzb246IHN0cmluZyxcbikgPT5cbiAgfCBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICB8IHVua25vd25cbiAgfCB2b2lkXG4gIHwgUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IHVua25vd24gfCB2b2lkPjtcblxuaW50ZXJmYWNlIFBpbGxvd2ZvcnRTdG9yYWdlIHtcbiAgZ2V0PFQgPSB1bmtub3duPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlPzogVCk6IFByb21pc2U8VCB8IG51bGw+O1xuICBzZXQ8VD4oa2V5OiBzdHJpbmcsIHZhbHVlOiBUKTogUHJvbWlzZTxUPjtcbiAgZGVsZXRlKGtleTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPjtcbiAgb25BdXRvU2F2ZShjYWxsYmFjazogQXV0b1NhdmVDYWxsYmFjaywgb3B0aW9ucz86IEF1dG9TYXZlT3B0aW9ucyk6ICgpID0+IHZvaWQ7XG59XG5cbmludGVyZmFjZSBQaWxsb3dmb3J0R2xvYmFsIHtcbiAgc3RvcmFnZT86IFBpbGxvd2ZvcnRTdG9yYWdlO1xuICBnYW1lcGFkPzoge1xuICAgIHNldENvbnRyb2xzKGNvbnRyb2xzOiBHYW1lcGFkQ29udHJvbHMgfCBudWxsKTogdm9pZDtcbiAgfTtcbn1cblxuLyoqXG4gKiBNYXggdGltZSAobXMpIHRvIHdhaXQgZm9yIHRoZSBwYXJlbnQtZnJhbWUgc3RvcmFnZSBicmlkZ2UgYmVmb3JlIGZhbGxpbmcgYmFja1xuICogdG8gYGxvY2FsU3RvcmFnZWAuIFByZXZlbnRzIDE1cyBmcmVlemVzIHdoZW4gYSBnYW1lIGlzIGVtYmVkZGVkIGluIGFuIGlmcmFtZVxuICogd2l0aG91dCBQaWxsb3dmb3J0J3Mgc3RvcmFnZSBob3N0IChlLmcuIFppcGxpbmUgU3hTIG9yIENyb3dkUGl4KS5cbiAqL1xuY29uc3QgSE9TVF9TVE9SQUdFX1RJTUVPVVRfTVMgPSAyMDAwO1xuXG4vKiogU3RvcmFnZSBpbnN0YW5jZXMgdGhhdCB0aW1lZCBvdXQgd2l0aCBubyBob3N0IHJlc3BvbmRlciAoY2lyY3VpdCBicmVha2VyKS4gKi9cbmNvbnN0IHRpbWVkT3V0U3RvcmFnZXMgPSBuZXcgV2Vha1NldDxQaWxsb3dmb3J0U3RvcmFnZT4oKTtcblxuZnVuY3Rpb24gZ2V0UGlsbG93Zm9ydCgpOiBQaWxsb3dmb3J0R2xvYmFsIHwgdW5kZWZpbmVkIHtcbiAgcmV0dXJuIChnbG9iYWxUaGlzIGFzIHtwaWxsb3dmb3J0PzogUGlsbG93Zm9ydEdsb2JhbH0pLnBpbGxvd2ZvcnQ7XG59XG5cbmZ1bmN0aW9uIGNhbGxIb3N0U3RvcmFnZTxUPihcbiAgc3RvcmFnZTogUGlsbG93Zm9ydFN0b3JhZ2UsXG4gIGZuOiAoKSA9PiBQcm9taXNlPFQ+LFxuKTogUHJvbWlzZTxUPiB7XG4gIGlmICh0aW1lZE91dFN0b3JhZ2VzLmhhcyhzdG9yYWdlKSkge1xuICAgIHJldHVybiBQcm9taXNlLnJlamVjdChuZXcgRXJyb3IoJ0hvc3Qgc3RvcmFnZSB0aW1lZCBvdXQnKSk7XG4gIH1cbiAgcmV0dXJuIG5ldyBQcm9taXNlPFQ+KChyZXNvbHZlLCByZWplY3QpID0+IHtcbiAgICBsZXQgc2V0dGxlZCA9IGZhbHNlO1xuICAgIGNvbnN0IHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuO1xuICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICB0aW1lZE91dFN0b3JhZ2VzLmFkZChzdG9yYWdlKTtcbiAgICAgIGNvbnNvbGUud2FybihcbiAgICAgICAgJ1t3ZWIta2l0XSBob3N0IHN0b3JhZ2UgdGltZWQgb3V0OyBmYWxsaW5nIGJhY2sgdG8gbG9jYWxTdG9yYWdlIGZvciB0aGlzIHNlc3Npb24uJyxcbiAgICAgICk7XG4gICAgICByZWplY3QobmV3IEVycm9yKCdIb3N0IHN0b3JhZ2UgdGltZWQgb3V0JykpO1xuICAgIH0sIEhPU1RfU1RPUkFHRV9USU1FT1VUX01TKTtcblxuICAgIFByb21pc2UucmVzb2x2ZSgpXG4gICAgICAudGhlbihmbilcbiAgICAgIC50aGVuKFxuICAgICAgICAodmFsdWUpID0+IHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgICAgIGlmICghc2V0dGxlZCkge1xuICAgICAgICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICAgICAgICByZXNvbHZlKHZhbHVlKTtcbiAgICAgICAgICB9XG4gICAgICAgIH0sXG4gICAgICAgIChlcnIpID0+IHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgICAgIGlmICghc2V0dGxlZCkge1xuICAgICAgICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICAgICAgICByZWplY3QoZXJyKTtcbiAgICAgICAgICB9XG4gICAgICAgIH0sXG4gICAgICApO1xuICB9KTtcbn1cblxuZnVuY3Rpb24gcmVhZExvY2FsU3RvcmFnZTxUPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlOiBUKTogVCB7XG4gIHRyeSB7XG4gICAgY29uc3QgcmF3ID0gZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LmdldEl0ZW0oa2V5KTtcbiAgICBpZiAocmF3ID09PSBudWxsIHx8IHJhdyA9PT0gdW5kZWZpbmVkKSByZXR1cm4gZGVmYXVsdFZhbHVlO1xuICAgIHJldHVybiBKU09OLnBhcnNlKHJhdykgYXMgVDtcbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIGRlZmF1bHRWYWx1ZTtcbiAgfVxufVxuXG5mdW5jdGlvbiB3cml0ZUxvY2FsU3RvcmFnZShrZXk6IHN0cmluZywgdmFsdWU6IHVua25vd24pOiB2b2lkIHtcbiAgdHJ5IHtcbiAgICBpZiAodmFsdWUgPT09IHVuZGVmaW5lZCkge1xuICAgICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnJlbW92ZUl0ZW0oa2V5KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgY29uc3Qgc2VyaWFsaXplZCA9IEpTT04uc3RyaW5naWZ5KHZhbHVlKTtcbiAgICBpZiAoc2VyaWFsaXplZCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8uc2V0SXRlbShrZXksIHNlcmlhbGl6ZWQpO1xuICAgIH1cbiAgfSBjYXRjaCB7XG4gICAgLy8gT3BhcXVlIGJsb2I6IGlmcmFtZXMgYW5kIHF1b3RhIGVycm9ycyB0aHJvdzsgaWdub3JlIHNhZmVseS5cbiAgfVxufVxuXG4vKipcbiAqIFJlYWRzIHBlcnNpc3RlZCBKU09OIGZvciBga2V5YCwgZmFsbGluZyBiYWNrIHRvIGBsb2NhbFN0b3JhZ2VgIGFuZCB0aGVuXG4gKiBgZGVmYXVsdFZhbHVlYCB3aGVuIG1pc3Npbmcgb3IgdW5yZWFkYWJsZS5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWRTdGF0ZTxUPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlOiBUKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5nZXQpIHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgdmFsdWUgPSBhd2FpdCBjYWxsSG9zdFN0b3JhZ2Uoc3RvcmFnZSwgKCkgPT5cbiAgICAgICAgc3RvcmFnZS5nZXQ8VD4oa2V5LCBkZWZhdWx0VmFsdWUpLFxuICAgICAgKTtcbiAgICAgIHJldHVybiB2YWx1ZSA9PT0gbnVsbCB8fCB2YWx1ZSA9PT0gdW5kZWZpbmVkID8gZGVmYXVsdFZhbHVlIDogdmFsdWU7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICByZXR1cm4gcmVhZExvY2FsU3RvcmFnZShrZXksIGRlZmF1bHRWYWx1ZSk7XG59XG5cbi8qKlxuICogUGVyc2lzdHMgSlNPTi1zZXJpYWxpemFibGUgYHZhbHVlYCB1bmRlciBga2V5YCB2aWEgcGxhdGZvcm0gc3RvcmFnZSwgZmFsbGluZ1xuICogYmFjayB0byBgbG9jYWxTdG9yYWdlYC4gTmV2ZXIgdGhyb3dzIG9uIHN0b3JhZ2UgdW5hdmFpbGFiaWxpdHkuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBzYXZlU3RhdGU8VD4oa2V5OiBzdHJpbmcsIHZhbHVlOiBUKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5zZXQpIHtcbiAgICB0cnkge1xuICAgICAgcmV0dXJuIGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PiBzdG9yYWdlLnNldChrZXksIHZhbHVlKSk7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICB3cml0ZUxvY2FsU3RvcmFnZShrZXksIHZhbHVlKTtcbiAgcmV0dXJuIHZhbHVlO1xufVxuXG4vKiogRGVsZXRlcyBga2V5YCBmcm9tIHBsYXRmb3JtIHN0b3JhZ2UgKG9yIGBsb2NhbFN0b3JhZ2VgIGZhbGxiYWNrKS4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBkZWxldGVTdGF0ZShrZXk6IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8uZGVsZXRlKSB7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PiBzdG9yYWdlLmRlbGV0ZShrZXkpKTtcbiAgICAgIHJldHVybjtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHRyeSB7XG4gICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnJlbW92ZUl0ZW0oa2V5KTtcbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIGluIG9wYXF1ZSBpZnJhbWVzLlxuICB9XG59XG5cbmZ1bmN0aW9uIG1pcnJvckF1dG9TYXZlVG9Mb2NhbFN0b3JhZ2UoXG4gIGRhdGE6IHVua25vd24sXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyxcbik6IHZvaWQge1xuICBpZiAoZGF0YSA9PT0gdW5kZWZpbmVkIHx8IGRhdGEgPT09IG51bGwpIHJldHVybjtcbiAgaWYgKG9wdGlvbnMua2V5KSB7XG4gICAgd3JpdGVMb2NhbFN0b3JhZ2Uob3B0aW9ucy5rZXksIGRhdGEpO1xuICB9IGVsc2UgaWYgKHR5cGVvZiBkYXRhID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShkYXRhKSkge1xuICAgIGZvciAoY29uc3QgW2ssIHZdIG9mIE9iamVjdC5lbnRyaWVzKGRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pKSB7XG4gICAgICBpZiAodiAhPT0gdW5kZWZpbmVkKSB3cml0ZUxvY2FsU3RvcmFnZShrLCB2KTtcbiAgICB9XG4gIH1cbn1cblxuYXN5bmMgZnVuY3Rpb24gcGVyc2lzdEF1dG9TYXZlUmVzdWx0KFxuICBkYXRhOiB1bmtub3duLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMsXG4pOiBQcm9taXNlPHZvaWQ+IHtcbiAgaWYgKGRhdGEgPT09IHVuZGVmaW5lZCB8fCBkYXRhID09PSBudWxsKSByZXR1cm47XG4gIGlmIChvcHRpb25zLmtleSkge1xuICAgIGF3YWl0IHNhdmVTdGF0ZShvcHRpb25zLmtleSwgZGF0YSk7XG4gIH0gZWxzZSBpZiAodHlwZW9mIGRhdGEgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KGRhdGEpKSB7XG4gICAgYXdhaXQgUHJvbWlzZS5hbGwoXG4gICAgICBPYmplY3QuZW50cmllcyhkYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVxuICAgICAgICAuZmlsdGVyKChbLCB2XSkgPT4gdiAhPT0gdW5kZWZpbmVkKVxuICAgICAgICAubWFwKChbaywgdl0pID0+IHNhdmVTdGF0ZShrLCB2KSksXG4gICAgKTtcbiAgfVxufVxuXG4vKipcbiAqIFJlZ2lzdGVycyBhbiBhdXRvLXNhdmUgY2FsbGJhY2sgdXNpbmcgYHBpbGxvd2ZvcnQuc3RvcmFnZS5vbkF1dG9TYXZlYCB3aGVuXG4gKiBhdmFpbGFibGUsIG9yIGZhbGxzIGJhY2sgdG8gYHZpc2liaWxpdHljaGFuZ2VgLCBgcGFnZWhpZGVgLCBhbmQgYSBwZXJpb2RpY1xuICogdGltZXIgd3JpdGluZyB0aHJvdWdoIGBzYXZlU3RhdGVgLiBSZXR1cm5zIGB1bnN1YnNjcmliZSgpYC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyQXV0b1NhdmUoXG4gIGNhbGxiYWNrOiBBdXRvU2F2ZUNhbGxiYWNrLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMgPSB7fSxcbik6ICgpID0+IHZvaWQge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8ub25BdXRvU2F2ZSAmJiAhdGltZWRPdXRTdG9yYWdlcy5oYXMoc3RvcmFnZSkpIHtcbiAgICByZXR1cm4gc3RvcmFnZS5vbkF1dG9TYXZlKGFzeW5jIChyZWFzb24pID0+IHtcbiAgICAgIGNvbnN0IGRhdGEgPSBhd2FpdCBjYWxsYmFjayhyZWFzb24pO1xuICAgICAgaWYgKHRpbWVkT3V0U3RvcmFnZXMuaGFzKHN0b3JhZ2UpKSB7XG4gICAgICAgIGF3YWl0IHBlcnNpc3RBdXRvU2F2ZVJlc3VsdChkYXRhLCBvcHRpb25zKTtcbiAgICAgICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICAgIH1cbiAgICAgIC8vIE1pcnJvciB0byBsb2NhbFN0b3JhZ2UgKGNhdWdodCBuby1vcCBpbiByZWFsIFBpbGxvd2ZvcnQgZ2FtZSBpZnJhbWVzKVxuICAgICAgLy8gc28gaG9zdGxlc3MgaWZyYW1lcyBzdGlsbCBwZXJzaXN0IGlmIG5vIGVhcmxpZXIgcmVhZCB0aW1lZCBvdXQsIHdoaWxlXG4gICAgICAvLyByZXR1cm5pbmcgYGRhdGFgIHByZXNlcnZlcyBzdG9yYWdlLmpzJ3Mgc2V0QmF0Y2ggKyBmbHVzaEltbWVkaWF0ZS5cbiAgICAgIG1pcnJvckF1dG9TYXZlVG9Mb2NhbFN0b3JhZ2UoZGF0YSwgb3B0aW9ucyk7XG4gICAgICByZXR1cm4gZGF0YTtcbiAgICB9LCBvcHRpb25zKTtcbiAgfVxuXG4gIGxldCBkaXNwb3NlZCA9IGZhbHNlO1xuICBjb25zdCBydW4gPSBhc3luYyAocmVhc29uOiBzdHJpbmcpID0+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICB0cnkge1xuICAgICAgY29uc3QgZGF0YSA9IGF3YWl0IGNhbGxiYWNrKHJlYXNvbik7XG4gICAgICBhd2FpdCBwZXJzaXN0QXV0b1NhdmVSZXN1bHQoZGF0YSwgb3B0aW9ucyk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnNvbGUuZXJyb3IoJ1t3ZWIta2l0XSBhdXRvLXNhdmU6JywgZXJyb3IpO1xuICAgIH1cbiAgfTtcblxuICBjb25zdCBhYm9ydCA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgY29uc3QgbGlzdGVuZXJPcHRzID0ge3NpZ25hbDogYWJvcnQuc2lnbmFsfTtcbiAgY29uc3QgZG9jID0gKGdsb2JhbFRoaXMgYXMge2RvY3VtZW50PzogRG9jdW1lbnR9KS5kb2N1bWVudDtcbiAgY29uc3Qgd2luID0gKGdsb2JhbFRoaXMgYXMge3dpbmRvdz86IFdpbmRvd30pLndpbmRvdztcbiAgZG9jPy5hZGRFdmVudExpc3RlbmVyKFxuICAgICd2aXNpYmlsaXR5Y2hhbmdlJyxcbiAgICAoKSA9PiB7XG4gICAgICBpZiAoZG9jPy52aXNpYmlsaXR5U3RhdGUgPT09ICdoaWRkZW4nKSB2b2lkIHJ1bigndmlzaWJpbGl0eWNoYW5nZScpO1xuICAgIH0sXG4gICAgbGlzdGVuZXJPcHRzLFxuICApO1xuICB3aW4/LmFkZEV2ZW50TGlzdGVuZXIoJ3BhZ2VoaWRlJywgKCkgPT4gdm9pZCBydW4oJ3BhZ2VoaWRlJyksIGxpc3RlbmVyT3B0cyk7XG5cbiAgY29uc3QgcmF3SW50ZXJ2YWwgPSBvcHRpb25zLmludGVydmFsTXMgPz8gMTAwMDA7XG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0SW50ZXJ2YWw+IHwgbnVsbCA9IG51bGw7XG4gIGlmIChOdW1iZXIuaXNGaW5pdGUocmF3SW50ZXJ2YWwpICYmIHJhd0ludGVydmFsID4gMCkge1xuICAgIGNvbnN0IGNsYW1wZWRNcyA9IE1hdGgubWF4KDEwMDAsIHJhd0ludGVydmFsKTtcbiAgICB0aW1lciA9IHNldEludGVydmFsKCgpID0+IHZvaWQgcnVuKCdpbnRlcnZhbCcpLCBjbGFtcGVkTXMpO1xuICB9XG5cbiAgcmV0dXJuICgpID0+IHtcbiAgICBkaXNwb3NlZCA9IHRydWU7XG4gICAgYWJvcnQuYWJvcnQoKTtcbiAgICBpZiAodGltZXIgIT09IG51bGwpIGNsZWFySW50ZXJ2YWwodGltZXIpO1xuICB9O1xufVxuXG4vKipcbiAqIFNob3dzIG9yIHVwZGF0ZXMgdG91Y2ggY29udHJvbHMgb24gcGhvbmVzLCBvciBoaWRlcyB0aGVtIHdoZW4gYG51bGxgLlxuICogU2FmZSBuby1vcCB3aGVuIHRoZSB0b3VjaC1nYW1lcGFkIHNjcmlwdCBpcyBub3QgbG9hZGVkLlxuICovXG5leHBvcnQgZnVuY3Rpb24gc2V0VG91Y2hDb250cm9scyhjb250cm9sczogR2FtZXBhZENvbnRyb2xzIHwgbnVsbCk6IHZvaWQge1xuICB0cnkge1xuICAgIChcbiAgICAgIGdsb2JhbFRoaXMgYXMge3BpbGxvd2ZvcnQ/OiBQaWxsb3dmb3J0R2xvYmFsfVxuICAgICkucGlsbG93Zm9ydD8uZ2FtZXBhZD8uc2V0Q29udHJvbHMoY29udHJvbHMpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgaWYgdG91Y2gtZ2FtZXBhZCBob3N0IHNjcmlwdCBpcyB1bmF2YWlsYWJsZS5cbiAgfVxufVxuIiwgIi8qKlxuICogQGZpbGVvdmVydmlldyBFbmdpbmUtYWdub3N0aWMgV2ViIEF1ZGlvIHBsdW1iaW5nIGZvciBQaWxsb3dmb3J0IFdlYiBnYW1lcy5cbiAqXG4gKiBIYW5kbGVzIGZpcnN0LWdlc3R1cmUgQXVkaW9Db250ZXh0IHVubG9jaywgaWZyYW1lLXNhZmUgYGZldGNoKHN0cmluZylgIGF1ZGlvXG4gKiBsb2FkaW5nLCBsb29waW5nIEJHTSB3aXRoIGNyb3NzZmFkZS9zdG9wLCByYXRlLWxpbWl0ZWQgb25lLXNob3QgU0ZYLCB2b2x1bWVcbiAqIGJ1c2VzLCBhbmQgb3B0aW9uYWwgbXV0ZSBwZXJzaXN0ZW5jZS4gQ29udGFpbnMgbm8gcHJlc2V0IHNvdW5kczsgZXhwb3Nlc1xuICogYGNvbnRleHRgIGFuZCBgc2Z4R2FpbmAvYGJnbUdhaW5gIHNvIGdhbWVzIHdpdGggY3VzdG9tIFdlYiBBdWRpbyBzeW50aHMgY2FuXG4gKiBjb25uZWN0IGludG8gdGhlIHNhbWUgdW5sb2NrZWQsIG11dGUtYXdhcmUgYnVzLlxuICovXG5cbmltcG9ydCB7bG9hZFN0YXRlLCBzYXZlU3RhdGV9IGZyb20gJ0BwaWxsb3dmb3J0L3dlYi1raXQvcGxhdGZvcm0nO1xuXG4vKiogT3B0aW9ucyBmb3IgY3JlYXRlQXVkaW8oKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQXVkaW9PcHRpb25zIHtcbiAgLyoqIEluaXRpYWwgQkdNIGJ1cyBnYWluIGluIFswLCAxXS4gRGVmYXVsdCAwLjUuICovXG4gIGJnbVZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEluaXRpYWwgU0ZYIGJ1cyBnYWluIGluIFswLCAxXS4gRGVmYXVsdCAwLjguICovXG4gIHNmeFZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEluaXRpYWwgbXV0ZSBzdGF0ZSAob3ZlcnJpZGRlbiBpZiBgbXV0ZVN0b3JhZ2VLZXlgIGhhcyBhIHNhdmVkIHZhbHVlKS4gKi9cbiAgbXV0ZWQ/OiBib29sZWFuO1xuICAvKiogV2hlbiBzZXQsIGxvYWRzIGFuZCBwZXJzaXN0cyB0aGUgbXV0ZSBib29sZWFuIHVuZGVyIHRoaXMgc3RvcmFnZSBrZXkuICovXG4gIG11dGVTdG9yYWdlS2V5Pzogc3RyaW5nO1xuICAvKiogRGVmYXVsdCBtaW5pbXVtIG1zIGJldHdlZW4gaWRlbnRpY2FsIFNGWCBwbGF5cy4gRGVmYXVsdCA0MC4gKi9cbiAgZGVmYXVsdFNmeE1pbkdhcE1zPzogbnVtYmVyO1xuICAvKiogVGVzdCBob29rIGZvciBzdXBwbHlpbmcgYSBmYWtlIEF1ZGlvQ29udGV4dC4gKi9cbiAgY3JlYXRlQ29udGV4dD86ICgpID0+IEF1ZGlvQ29udGV4dDtcbiAgLyoqIFRlc3QgaG9vayBmb3IgdGhlIG1vbm90b25pYyBjbG9jayAobXMpLiBEZWZhdWx0cyB0byBgcGVyZm9ybWFuY2Uubm93YC4gKi9cbiAgbm93PzogKCkgPT4gbnVtYmVyO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcGxheUJnbSgpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBCZ21QbGF5T3B0aW9ucyB7XG4gIGxvb3A/OiBib29sZWFuO1xuICAvKiogUGVyLXRyYWNrIGdhaW4gbXVsdGlwbGllciBpbiBbMCwgMV0uIERlZmF1bHQgMS4gKi9cbiAgdm9sdW1lPzogbnVtYmVyO1xuICAvKiogT3B0aW9uYWwgZmFkZS1pbi9vdXQgZHVyYXRpb24gaW4gbXMuIERlZmF1bHQgMC4gKi9cbiAgZmFkZU1zPzogbnVtYmVyO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcGxheVNmeCgpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBTZnhQbGF5T3B0aW9ucyB7XG4gIC8qKiBQZXItcGxheSBnYWluIG11bHRpcGxpZXIgaW4gWzAsIDFdLiBEZWZhdWx0IDEuICovXG4gIHZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEJhc2UgcGxheWJhY2sgcmF0ZS4gRGVmYXVsdCAxLiAqL1xuICByYXRlPzogbnVtYmVyO1xuICAvKiogUmFuZG9tIFx1MDBCMSBwbGF5YmFjayByYXRlIHNwcmVhZCAoZS5nLiAwLjA4IFx1MjE5MiBbcmF0ZS0wLjA4LCByYXRlKzAuMDhdKS4gKi9cbiAgaml0dGVyPzogbnVtYmVyO1xuICAvKiogTWluaW11bSBtcyBiZXR3ZWVuIHBsYXlzIG9mIHRoZSBzYW1lIGtleS4gRGVmYXVsdHMgdG8gYGRlZmF1bHRTZnhNaW5HYXBNc2AuICovXG4gIG1pbkdhcE1zPzogbnVtYmVyO1xufVxuXG4vKiogSGFuZGxlIHJldHVybmVkIGJ5IGNyZWF0ZUF1ZGlvKCkuICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGlvTWFuYWdlciB7XG4gIC8qKiBVbmxvY2tlZCBBdWRpb0NvbnRleHQgKG51bGwgYmVmb3JlIGZpcnN0IHVubG9jayBvciB3aGVuIHVuc3VwcG9ydGVkKS4gKi9cbiAgcmVhZG9ubHkgY29udGV4dDogQXVkaW9Db250ZXh0IHwgbnVsbDtcbiAgLyoqIEJHTSBnYWluIGJ1cyBmb3IgY3VzdG9tIHJvdXRpbmcuICovXG4gIHJlYWRvbmx5IGJnbUdhaW46IEdhaW5Ob2RlIHwgbnVsbDtcbiAgLyoqIFNGWCBnYWluIGJ1cyBmb3IgY3VzdG9tIFdlYiBBdWRpbyBzeW50aHMuICovXG4gIHJlYWRvbmx5IHNmeEdhaW46IEdhaW5Ob2RlIHwgbnVsbDtcbiAgLyoqIExhemlseSBjcmVhdGVzIGFuZCByZXN1bWVzIHRoZSBBdWRpb0NvbnRleHQ7IHNhZmUgdG8gY2FsbCByZXBlYXRlZGx5LiAqL1xuICB1bmxvY2soKTogUHJvbWlzZTx2b2lkPjtcbiAgLyoqIFByZWxvYWRzIG5hbWVkIGF1ZGlvIFVSTHMgaW4gcGFyYWxsZWw7IG5ldmVyIHJlamVjdHMgb24gbWlzc2luZyBmaWxlcy4gKi9cbiAgbG9hZChcbiAgICB0cmFja3M6IFJlY29yZDxzdHJpbmcsIHN0cmluZyB8IFVSTD4sXG4gICk6IFByb21pc2U8e2xvYWRlZDogc3RyaW5nW107IGZhaWxlZDogc3RyaW5nW119PjtcbiAgLyoqIFBsYXlzIGEgcHJlbG9hZGVkIGtleSBvciBVUkwgYXMgbG9vcGluZyBCR00uICovXG4gIHBsYXlCZ20oa2V5T3JVcmw6IHN0cmluZywgb3B0aW9ucz86IEJnbVBsYXlPcHRpb25zKTogdm9pZDtcbiAgLyoqIFN0b3BzIGFjdGl2ZSBCR00gKHdpdGggb3B0aW9uYWwgZmFkZS1vdXQgaW4gbXMpLiAqL1xuICBzdG9wQmdtKGZhZGVNcz86IG51bWJlcik6IHZvaWQ7XG4gIC8qKiBQbGF5cyBhIHByZWxvYWRlZCBrZXkgb3IgVVJMIGFzIGEgb25lLXNob3QgU0ZYLiAqL1xuICBwbGF5U2Z4KGtleU9yVXJsOiBzdHJpbmcsIG9wdGlvbnM/OiBTZnhQbGF5T3B0aW9ucyk6IHZvaWQ7XG4gIHNldE11dGVkKG11dGVkOiBib29sZWFuKTogdm9pZDtcbiAgdG9nZ2xlTXV0ZSgpOiBib29sZWFuO1xuICBpc011dGVkKCk6IGJvb2xlYW47XG4gIHNldEJnbVZvbHVtZSh2b2x1bWU6IG51bWJlcik6IHZvaWQ7XG4gIHNldFNmeFZvbHVtZSh2b2x1bWU6IG51bWJlcik6IHZvaWQ7XG4gIC8qKiBTdG9wcyBhdWRpbywgcmVtb3ZlcyBnZXN0dXJlIGxpc3RlbmVycywgYW5kIGNsb3NlcyB0aGUgQXVkaW9Db250ZXh0LiAqL1xuICBkaXNwb3NlKCk6IHZvaWQ7XG59XG5cbmZ1bmN0aW9uIGNsYW1wMDEodjogbnVtYmVyKTogbnVtYmVyIHtcbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZSh2KSA/IE1hdGgubWluKDEsIE1hdGgubWF4KDAsIHYpKSA6IDA7XG59XG5cbmFzeW5jIGZ1bmN0aW9uIHJlYWRTYXZlZE11dGUoa2V5OiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4gfCBudWxsPiB7XG4gIGNvbnN0IHZhbCA9IGF3YWl0IGxvYWRTdGF0ZTxib29sZWFuIHwgbnVsbD4oa2V5LCBudWxsKTtcbiAgcmV0dXJuIHR5cGVvZiB2YWwgPT09ICdib29sZWFuJyA/IHZhbCA6IG51bGw7XG59XG5cbmZ1bmN0aW9uIHdyaXRlU2F2ZWRNdXRlKGtleTogc3RyaW5nLCBtdXRlZDogYm9vbGVhbik6IHZvaWQge1xuICB2b2lkIHNhdmVTdGF0ZShrZXksIG11dGVkKTtcbn1cblxuLyoqIENyZWF0ZXMgYW4gZW5naW5lLWFnbm9zdGljIFdlYiBBdWRpbyBtYW5hZ2VyIHdpdGggYXV0b21hdGljIGdlc3R1cmUgdW5sb2NrLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUF1ZGlvKG9wdGlvbnM6IEF1ZGlvT3B0aW9ucyA9IHt9KTogQXVkaW9NYW5hZ2VyIHtcbiAgbGV0IGJnbVZvbHVtZSA9IGNsYW1wMDEob3B0aW9ucy5iZ21Wb2x1bWUgPz8gMC41KTtcbiAgbGV0IHNmeFZvbHVtZSA9IGNsYW1wMDEob3B0aW9ucy5zZnhWb2x1bWUgPz8gMC44KTtcbiAgbGV0IG11dGVkID0gQm9vbGVhbihvcHRpb25zLm11dGVkID8/IGZhbHNlKTtcbiAgY29uc3QgbXV0ZVN0b3JhZ2VLZXkgPSBvcHRpb25zLm11dGVTdG9yYWdlS2V5O1xuICBjb25zdCBkZWZhdWx0U2Z4TWluR2FwTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLmRlZmF1bHRTZnhNaW5HYXBNcyA/PyA0MCk7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/ICgoKSA9PiBwZXJmb3JtYW5jZS5ub3coKSk7XG5cbiAgbGV0IGN0eDogQXVkaW9Db250ZXh0IHwgbnVsbCA9IG51bGw7XG4gIGxldCBtYXN0ZXJHYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBsZXQgYmdtR2FpbjogR2Fpbk5vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IHNmeEdhaW46IEdhaW5Ob2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBkaXNwb3NlZCA9IGZhbHNlO1xuICBsZXQgbXV0ZUV4cGxpY2l0bHlTZXQgPSBmYWxzZTtcblxuICBjb25zdCByYXdCeXRlcyA9IG5ldyBNYXA8c3RyaW5nLCBBcnJheUJ1ZmZlcj4oKTtcbiAgY29uc3QgZGVjb2RlZCA9IG5ldyBNYXA8c3RyaW5nLCBBdWRpb0J1ZmZlcj4oKTtcbiAgY29uc3QgcGVuZGluZ0xvYWRzID0gbmV3IE1hcDxzdHJpbmcsIFByb21pc2U8dm9pZD4+KCk7XG4gIGNvbnN0IHJlZ2lzdGVyZWRLZXlzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGNvbnN0IHBlbmRpbmdEZWNvZGVzID0gbmV3IE1hcDxzdHJpbmcsIFByb21pc2U8QXVkaW9CdWZmZXIgfCBudWxsPj4oKTtcbiAgY29uc3QgbGFzdFNmeEF0ID0gbmV3IE1hcDxzdHJpbmcsIG51bWJlcj4oKTtcblxuICBsZXQgY3VycmVudEJnbToge1xuICAgIGtleTogc3RyaW5nO1xuICAgIHNvdXJjZTogQXVkaW9CdWZmZXJTb3VyY2VOb2RlO1xuICAgIGdhaW46IEdhaW5Ob2RlO1xuICB9IHwgbnVsbCA9IG51bGw7XG4gIGxldCBwZW5kaW5nQmdtOiB7a2V5OiBzdHJpbmc7IG9wdHM6IEJnbVBsYXlPcHRpb25zfSB8IG51bGwgPSBudWxsO1xuICBsZXQgbG9hZGluZ0JnbUtleTogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gIGxldCBiZ21HZW5lcmF0aW9uID0gMDtcblxuICBpZiAobXV0ZVN0b3JhZ2VLZXkpIHtcbiAgICB2b2lkIHJlYWRTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXkpLnRoZW4oKHNhdmVkKSA9PiB7XG4gICAgICBpZiAoIWRpc3Bvc2VkICYmICFtdXRlRXhwbGljaXRseVNldCAmJiBzYXZlZCAhPT0gbnVsbCkge1xuICAgICAgICBtdXRlZCA9IHNhdmVkO1xuICAgICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIH1cbiAgICB9KTtcbiAgfVxuXG4gIGZ1bmN0aW9uIHN5bmNHYWlucygpOiB2b2lkIHtcbiAgICBpZiAobWFzdGVyR2FpbikgbWFzdGVyR2Fpbi5nYWluLnZhbHVlID0gbXV0ZWQgPyAwIDogMTtcbiAgICBpZiAoYmdtR2FpbikgYmdtR2Fpbi5nYWluLnZhbHVlID0gYmdtVm9sdW1lO1xuICAgIGlmIChzZnhHYWluKSBzZnhHYWluLmdhaW4udmFsdWUgPSBzZnhWb2x1bWU7XG4gIH1cblxuICBmdW5jdGlvbiBlbnN1cmVDb250ZXh0KCk6IEF1ZGlvQ29udGV4dCB8IG51bGwge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgaWYgKGN0eCkgcmV0dXJuIGN0eDtcbiAgICBjb25zdCBjdG9yID1cbiAgICAgIG9wdGlvbnMuY3JlYXRlQ29udGV4dCA/P1xuICAgICAgKCgpID0+IHtcbiAgICAgICAgY29uc3QgQXVkaW9DdHggPVxuICAgICAgICAgIGdsb2JhbFRoaXMuQXVkaW9Db250ZXh0ID8/XG4gICAgICAgICAgKGdsb2JhbFRoaXMgYXMge3dlYmtpdEF1ZGlvQ29udGV4dD86IHR5cGVvZiBBdWRpb0NvbnRleHR9KVxuICAgICAgICAgICAgLndlYmtpdEF1ZGlvQ29udGV4dDtcbiAgICAgICAgaWYgKCFBdWRpb0N0eCkgdGhyb3cgbmV3IEVycm9yKCdBdWRpb0NvbnRleHQgdW5hdmFpbGFibGUnKTtcbiAgICAgICAgcmV0dXJuIG5ldyBBdWRpb0N0eCgpO1xuICAgICAgfSk7XG4gICAgdHJ5IHtcbiAgICAgIGN0eCA9IGN0b3IoKTtcbiAgICAgIG1hc3RlckdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgYmdtR2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBzZnhHYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGJnbUdhaW4uY29ubmVjdChtYXN0ZXJHYWluKTtcbiAgICAgIHNmeEdhaW4uY29ubmVjdChtYXN0ZXJHYWluKTtcbiAgICAgIG1hc3RlckdhaW4uY29ubmVjdChjdHguZGVzdGluYXRpb24pO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgICByZXR1cm4gY3R4O1xuICAgIH0gY2F0Y2gge1xuICAgICAgY3R4ID0gbnVsbDtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIGZldGNoQnl0ZXModXJsOiBzdHJpbmcgfCBVUkwpOiBQcm9taXNlPEFycmF5QnVmZmVyIHwgbnVsbD4ge1xuICAgIHRyeSB7XG4gICAgICAvLyBQbGFpbiBzdHJpbmcgZmV0Y2goKSB3b3JrcyBpbnNpZGUgdGhlIGJsb2I6IHByZXZpZXcgaWZyYW1lIGJyaWRnZS5cbiAgICAgIGNvbnN0IHJlcyA9IGF3YWl0IGZldGNoKFN0cmluZyh1cmwpKTtcbiAgICAgIGlmICghcmVzLm9rKSByZXR1cm4gbnVsbDtcbiAgICAgIHJldHVybiBhd2FpdCByZXMuYXJyYXlCdWZmZXIoKTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIHJlc29sdmVCdWZmZXIoa2V5T3JVcmw6IHN0cmluZyk6IFByb21pc2U8QXVkaW9CdWZmZXIgfCBudWxsPiB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICBjb25zdCBjYWNoZWQgPSBkZWNvZGVkLmdldChrZXlPclVybCk7XG4gICAgaWYgKGNhY2hlZCkgcmV0dXJuIGNhY2hlZDtcbiAgICBjb25zdCBpbmZsaWdodCA9IHBlbmRpbmdEZWNvZGVzLmdldChrZXlPclVybCk7XG4gICAgaWYgKGluZmxpZ2h0KSByZXR1cm4gaW5mbGlnaHQ7XG5cbiAgICBjb25zdCB0YXNrID0gKGFzeW5jICgpID0+IHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHBlbmRpbmdMb2FkID0gcGVuZGluZ0xvYWRzLmdldChrZXlPclVybCk7XG4gICAgICAgIGlmIChwZW5kaW5nTG9hZCkge1xuICAgICAgICAgIGF3YWl0IHBlbmRpbmdMb2FkO1xuICAgICAgICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgY29uc3QgYWZ0ZXJMb2FkID0gZGVjb2RlZC5nZXQoa2V5T3JVcmwpO1xuICAgICAgICAgIGlmIChhZnRlckxvYWQpIHJldHVybiBhZnRlckxvYWQ7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgICAgIGlmICghYXVkaW9DdHgpIHJldHVybiBudWxsO1xuICAgICAgICBsZXQgYnl0ZXMgPSByYXdCeXRlcy5nZXQoa2V5T3JVcmwpO1xuICAgICAgICBpZiAoIWJ5dGVzKSB7XG4gICAgICAgICAgaWYgKHJlZ2lzdGVyZWRLZXlzLmhhcyhrZXlPclVybCkpIHJldHVybiBudWxsO1xuICAgICAgICAgIGNvbnN0IGZldGNoZWQgPSBhd2FpdCBmZXRjaEJ5dGVzKGtleU9yVXJsKTtcbiAgICAgICAgICBpZiAoIWZldGNoZWQgfHwgZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgICAgICAgIGJ5dGVzID0gZmV0Y2hlZDtcbiAgICAgICAgfVxuICAgICAgICAvLyBTbGljZSBzbyBkZWNvZGVBdWRpb0RhdGEgZGV0YWNoaW5nIHRoZSBidWZmZXIgZG9lcyBub3QgY29ycnVwdCBjYWNoZS5cbiAgICAgICAgY29uc3QgYnVmID0gYXdhaXQgYXVkaW9DdHguZGVjb2RlQXVkaW9EYXRhKGJ5dGVzLnNsaWNlKDApKTtcbiAgICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgcmF3Qnl0ZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgICAgZGVjb2RlZC5zZXQoa2V5T3JVcmwsIGJ1Zik7XG4gICAgICAgIHJldHVybiBidWY7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmF3Qnl0ZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgICAgcmV0dXJuIG51bGw7XG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICBwZW5kaW5nRGVjb2Rlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgfVxuICAgIH0pKCk7XG4gICAgcGVuZGluZ0RlY29kZXMuc2V0KGtleU9yVXJsLCB0YXNrKTtcbiAgICByZXR1cm4gdGFzaztcbiAgfVxuXG4gIGZ1bmN0aW9uIHN0b3BCZ20oZmFkZU1zID0gMCk6IHZvaWQge1xuICAgIGJnbUdlbmVyYXRpb24rKztcbiAgICBwZW5kaW5nQmdtID0gbnVsbDtcbiAgICBsb2FkaW5nQmdtS2V5ID0gbnVsbDtcbiAgICBpZiAoIWN1cnJlbnRCZ20pIHJldHVybjtcbiAgICBjb25zdCBhY3RpdmUgPSBjdXJyZW50QmdtO1xuICAgIGN1cnJlbnRCZ20gPSBudWxsO1xuICAgIHRyeSB7XG4gICAgICBpZiAoZmFkZU1zID4gMCAmJiBjdHggJiYgYWN0aXZlLmdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSkge1xuICAgICAgICBjb25zdCB0ID0gY3R4LmN1cnJlbnRUaW1lO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLmNhbmNlbFNjaGVkdWxlZFZhbHVlcz8uKHQpO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lPy4oYWN0aXZlLmdhaW4uZ2Fpbi52YWx1ZSwgdCk7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUoMCwgdCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgICBhY3RpdmUuc291cmNlLnN0b3AodCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgYWN0aXZlLnNvdXJjZS5zdG9wKCk7XG4gICAgICB9XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBTb3VyY2UgbWF5IGFscmVhZHkgaGF2ZSBlbmRlZC5cbiAgICB9XG4gIH1cblxuICBmdW5jdGlvbiBzdGFydEJnbU5vdyhrZXk6IHN0cmluZywgb3B0czogQmdtUGxheU9wdGlvbnMsIGdlbjogbnVtYmVyKTogdm9pZCB7XG4gICAgbG9hZGluZ0JnbUtleSA9IGtleTtcbiAgICB2b2lkIHJlc29sdmVCdWZmZXIoa2V5KS50aGVuKChidWZmZXIpID0+IHtcbiAgICAgIGlmIChnZW4gPT09IGJnbUdlbmVyYXRpb24gJiYgbG9hZGluZ0JnbUtleSA9PT0ga2V5KSB7XG4gICAgICAgIGxvYWRpbmdCZ21LZXkgPSBudWxsO1xuICAgICAgfVxuICAgICAgaWYgKGRpc3Bvc2VkIHx8IGdlbiAhPT0gYmdtR2VuZXJhdGlvbiB8fCAhYnVmZmVyIHx8ICFjdHggfHwgIWJnbUdhaW4pIHtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKGN0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgICAgcGVuZGluZ0JnbSA9IHtrZXksIG9wdHN9O1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBjb25zdCBzb3VyY2UgPSBjdHguY3JlYXRlQnVmZmVyU291cmNlKCk7XG4gICAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGNvbnN0IHRhcmdldFZvbCA9IGNsYW1wMDEob3B0cy52b2x1bWUgPz8gMSk7XG4gICAgICBzb3VyY2UuYnVmZmVyID0gYnVmZmVyO1xuICAgICAgc291cmNlLmxvb3AgPSBvcHRzLmxvb3AgPz8gdHJ1ZTtcbiAgICAgIHNvdXJjZS5jb25uZWN0KGdhaW4pO1xuICAgICAgZ2Fpbi5jb25uZWN0KGJnbUdhaW4pO1xuICAgICAgY29uc3QgZmFkZU1zID0gTWF0aC5tYXgoMCwgb3B0cy5mYWRlTXMgPz8gMCk7XG4gICAgICBpZiAoZmFkZU1zID4gMCAmJiBnYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUpIHtcbiAgICAgICAgY29uc3QgdCA9IGN0eC5jdXJyZW50VGltZTtcbiAgICAgICAgZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lPy4oMCwgdCk7XG4gICAgICAgIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSh0YXJnZXRWb2wsIHQgKyBmYWRlTXMgLyAxMDAwKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGdhaW4uZ2Fpbi52YWx1ZSA9IHRhcmdldFZvbDtcbiAgICAgIH1cbiAgICAgIHNvdXJjZS5vbmVuZGVkID0gKCkgPT4ge1xuICAgICAgICBpZiAoY3VycmVudEJnbT8uc291cmNlID09PSBzb3VyY2UpIHtcbiAgICAgICAgICBjdXJyZW50QmdtID0gbnVsbDtcbiAgICAgICAgfVxuICAgICAgfTtcbiAgICAgIHNvdXJjZS5zdGFydCgpO1xuICAgICAgY3VycmVudEJnbSA9IHtrZXksIHNvdXJjZSwgZ2Fpbn07XG4gICAgfSk7XG4gIH1cblxuICBmdW5jdGlvbiBwbGF5QmdtKGtleU9yVXJsOiBzdHJpbmcsIG9wdHM6IEJnbVBsYXlPcHRpb25zID0ge30pOiB2b2lkIHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICBpZiAoY3VycmVudEJnbT8ua2V5ID09PSBrZXlPclVybCB8fCBsb2FkaW5nQmdtS2V5ID09PSBrZXlPclVybCkgcmV0dXJuO1xuICAgIHN0b3BCZ20ob3B0cy5mYWRlTXMgPz8gMCk7XG4gICAgY29uc3QgZ2VuID0gKytiZ21HZW5lcmF0aW9uO1xuICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgIGlmICghYXVkaW9DdHggfHwgYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnKSB7XG4gICAgICBwZW5kaW5nQmdtID0ge2tleToga2V5T3JVcmwsIG9wdHN9O1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBzdGFydEJnbU5vdyhrZXlPclVybCwgb3B0cywgZ2VuKTtcbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIHVubG9jaygpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICBpZiAoIWF1ZGlvQ3R4KSByZXR1cm47XG4gICAgaWYgKGF1ZGlvQ3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgYXVkaW9DdHgucmVzdW1lKCk7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgIH1cbiAgICBpZiAoYXVkaW9DdHguc3RhdGUgPT09ICdydW5uaW5nJykge1xuICAgICAgYWJvcnQuYWJvcnQoKTtcbiAgICAgIGlmIChwZW5kaW5nQmdtICYmICFkaXNwb3NlZCkge1xuICAgICAgICBjb25zdCB7a2V5LCBvcHRzfSA9IHBlbmRpbmdCZ207XG4gICAgICAgIHBlbmRpbmdCZ20gPSBudWxsO1xuICAgICAgICBzdGFydEJnbU5vdyhrZXksIG9wdHMsIGJnbUdlbmVyYXRpb24pO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGNvbnN0IGFib3J0ID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICBjb25zdCB3aW4gPSAoZ2xvYmFsVGhpcyBhcyB7d2luZG93PzogV2luZG93fSkud2luZG93O1xuICBpZiAod2luPy5hZGRFdmVudExpc3RlbmVyKSB7XG4gICAgY29uc3Qgb25HZXN0dXJlID0gKCkgPT4ge1xuICAgICAgdm9pZCB1bmxvY2soKTtcbiAgICB9O1xuICAgIHdpbi5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIG9uR2VzdHVyZSwge3NpZ25hbDogYWJvcnQuc2lnbmFsfSk7XG4gICAgd2luLmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCBvbkdlc3R1cmUsIHtzaWduYWw6IGFib3J0LnNpZ25hbH0pO1xuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBnZXQgY29udGV4dCgpIHtcbiAgICAgIHJldHVybiBjdHg7XG4gICAgfSxcbiAgICBnZXQgYmdtR2FpbigpIHtcbiAgICAgIHJldHVybiBiZ21HYWluO1xuICAgIH0sXG4gICAgZ2V0IHNmeEdhaW4oKSB7XG4gICAgICByZXR1cm4gc2Z4R2FpbjtcbiAgICB9LFxuICAgIHVubG9jayxcbiAgICBhc3luYyBsb2FkKHRyYWNrcykge1xuICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4ge2xvYWRlZDogW10sIGZhaWxlZDogT2JqZWN0LmtleXModHJhY2tzKX07XG4gICAgICBjb25zdCBsb2FkZWQ6IHN0cmluZ1tdID0gW107XG4gICAgICBjb25zdCBmYWlsZWQ6IHN0cmluZ1tdID0gW107XG4gICAgICBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgICAgT2JqZWN0LmVudHJpZXModHJhY2tzKS5tYXAoKFtrZXksIHVybF0pID0+IHtcbiAgICAgICAgICByZWdpc3RlcmVkS2V5cy5hZGQoa2V5KTtcbiAgICAgICAgICBjb25zdCB0YXNrID0gKGFzeW5jICgpID0+IHtcbiAgICAgICAgICAgIGNvbnN0IGJ5dGVzID0gYXdhaXQgZmV0Y2hCeXRlcyh1cmwpO1xuICAgICAgICAgICAgaWYgKCFieXRlcyB8fCBkaXNwb3NlZCkge1xuICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBpZiAoY3R4KSB7XG4gICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgY29uc3QgYnVmID0gYXdhaXQgY3R4LmRlY29kZUF1ZGlvRGF0YShieXRlcy5zbGljZSgwKSk7XG4gICAgICAgICAgICAgICAgaWYgKGRpc3Bvc2VkKSB7XG4gICAgICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBkZWNvZGVkLnNldChrZXksIGJ1Zik7XG4gICAgICAgICAgICAgICAgbG9hZGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICByYXdCeXRlcy5zZXQoa2V5LCBieXRlcyk7XG4gICAgICAgICAgICBsb2FkZWQucHVzaChrZXkpO1xuICAgICAgICAgIH0pKCk7XG4gICAgICAgICAgY29uc3QgdHJhY2tlZCA9IHRhc2suZmluYWxseSgoKSA9PiB7XG4gICAgICAgICAgICBpZiAocGVuZGluZ0xvYWRzLmdldChrZXkpID09PSB0cmFja2VkKSB7XG4gICAgICAgICAgICAgIHBlbmRpbmdMb2Fkcy5kZWxldGUoa2V5KTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9KTtcbiAgICAgICAgICBwZW5kaW5nTG9hZHMuc2V0KGtleSwgdHJhY2tlZCk7XG4gICAgICAgICAgcmV0dXJuIHRyYWNrZWQ7XG4gICAgICAgIH0pLFxuICAgICAgKTtcbiAgICAgIHJldHVybiB7bG9hZGVkLCBmYWlsZWR9O1xuICAgIH0sXG4gICAgcGxheUJnbSxcbiAgICBzdG9wQmdtLFxuICAgIHBsYXlTZngoa2V5T3JVcmwsIG9wdHMgPSB7fSkge1xuICAgICAgaWYgKGRpc3Bvc2VkIHx8IG11dGVkKSByZXR1cm47XG4gICAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICAgIGlmICghYXVkaW9DdHggfHwgYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnIHx8ICFzZnhHYWluKSByZXR1cm47XG4gICAgICBjb25zdCBtaW5HYXAgPSBvcHRzLm1pbkdhcE1zID8/IGRlZmF1bHRTZnhNaW5HYXBNcztcbiAgICAgIGNvbnN0IHQgPSBub3coKTtcbiAgICAgIGNvbnN0IHByZXYgPSBsYXN0U2Z4QXQuZ2V0KGtleU9yVXJsKTtcbiAgICAgIGlmIChtaW5HYXAgPiAwICYmIHByZXYgIT09IHVuZGVmaW5lZCAmJiB0IC0gcHJldiA8IG1pbkdhcCkgcmV0dXJuO1xuICAgICAgbGFzdFNmeEF0LnNldChrZXlPclVybCwgdCk7XG5cbiAgICAgIHZvaWQgcmVzb2x2ZUJ1ZmZlcihrZXlPclVybCkudGhlbigoYnVmZmVyKSA9PiB7XG4gICAgICAgIGlmIChkaXNwb3NlZCB8fCBtdXRlZCB8fCAhYnVmZmVyIHx8ICFjdHggfHwgIXNmeEdhaW4pIHJldHVybjtcbiAgICAgICAgY29uc3Qgc291cmNlID0gY3R4LmNyZWF0ZUJ1ZmZlclNvdXJjZSgpO1xuICAgICAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgICAgc291cmNlLmJ1ZmZlciA9IGJ1ZmZlcjtcbiAgICAgICAgY29uc3QgYmFzZVJhdGUgPSBvcHRzLnJhdGUgPz8gMTtcbiAgICAgICAgY29uc3Qgaml0dGVyID0gb3B0cy5qaXR0ZXIgPz8gMDtcbiAgICAgICAgaWYgKHNvdXJjZS5wbGF5YmFja1JhdGUpIHtcbiAgICAgICAgICBzb3VyY2UucGxheWJhY2tSYXRlLnZhbHVlID1cbiAgICAgICAgICAgIGppdHRlciA+IDBcbiAgICAgICAgICAgICAgPyBNYXRoLm1heCgwLjI1LCBiYXNlUmF0ZSArIChNYXRoLnJhbmRvbSgpICogMiAtIDEpICogaml0dGVyKVxuICAgICAgICAgICAgICA6IGJhc2VSYXRlO1xuICAgICAgICB9XG4gICAgICAgIGdhaW4uZ2Fpbi52YWx1ZSA9IGNsYW1wMDEob3B0cy52b2x1bWUgPz8gMSk7XG4gICAgICAgIHNvdXJjZS5jb25uZWN0KGdhaW4pO1xuICAgICAgICBnYWluLmNvbm5lY3Qoc2Z4R2Fpbik7XG4gICAgICAgIHNvdXJjZS5zdGFydCgpO1xuICAgICAgfSk7XG4gICAgfSxcbiAgICBzZXRNdXRlZChuZXh0KSB7XG4gICAgICBtdXRlRXhwbGljaXRseVNldCA9IHRydWU7XG4gICAgICBtdXRlZCA9IEJvb2xlYW4obmV4dCk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIGlmIChtdXRlU3RvcmFnZUtleSkgd3JpdGVTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXksIG11dGVkKTtcbiAgICB9LFxuICAgIHRvZ2dsZU11dGUoKSB7XG4gICAgICBtdXRlRXhwbGljaXRseVNldCA9IHRydWU7XG4gICAgICBtdXRlZCA9ICFtdXRlZDtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgICAgaWYgKG11dGVTdG9yYWdlS2V5KSB3cml0ZVNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSwgbXV0ZWQpO1xuICAgICAgcmV0dXJuIG11dGVkO1xuICAgIH0sXG4gICAgaXNNdXRlZDogKCkgPT4gbXV0ZWQsXG4gICAgc2V0QmdtVm9sdW1lKHZvbHVtZSkge1xuICAgICAgYmdtVm9sdW1lID0gY2xhbXAwMSh2b2x1bWUpO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgfSxcbiAgICBzZXRTZnhWb2x1bWUodm9sdW1lKSB7XG4gICAgICBzZnhWb2x1bWUgPSBjbGFtcDAxKHZvbHVtZSk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICB9LFxuICAgIGRpc3Bvc2UoKSB7XG4gICAgICBkaXNwb3NlZCA9IHRydWU7XG4gICAgICBzdG9wQmdtKCk7XG4gICAgICBhYm9ydC5hYm9ydCgpO1xuICAgICAgY29uc3QgdG9DbG9zZSA9IGN0eDtcbiAgICAgIGN0eCA9IG51bGw7XG4gICAgICBtYXN0ZXJHYWluID0gbnVsbDtcbiAgICAgIGJnbUdhaW4gPSBudWxsO1xuICAgICAgc2Z4R2FpbiA9IG51bGw7XG4gICAgICB2b2lkIHRvQ2xvc2U/LmNsb3NlPy4oKS5jYXRjaCgoKSA9PiB7fSk7XG4gICAgfSxcbiAgfTtcbn1cbiIsICJpbXBvcnQgeyBjcmVhdGVBdWRpbywgdHlwZSBBdWRpb01hbmFnZXIgfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvJztcbmltcG9ydCB7IEdhbWVTZXR0aW5ncyB9IGZyb20gJy4vdHlwZXMnO1xuXG5leHBvcnQgdHlwZSBTZnhOYW1lID1cbiAgfCAndGFwJ1xuICB8ICdidG4nXG4gIHwgJ3BsYWNlJ1xuICB8ICdub3RlJ1xuICB8ICdlcmFzZSdcbiAgfCAnbWlzdGFrZSdcbiAgfCAnaGludCdcbiAgfCAnY29tcGxldGUnO1xuXG5leHBvcnQgY2xhc3MgU3Vkb2t1QXVkaW8ge1xuICBwcml2YXRlIG1ncjogQXVkaW9NYW5hZ2VyO1xuICBwcml2YXRlIGxvYWRlZCA9IGZhbHNlO1xuICBwcml2YXRlIGxvYWRpbmdQcm9taXNlOiBQcm9taXNlPHZvaWQ+IHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgbXVzaWNFbmFibGVkID0gdHJ1ZTtcbiAgcHJpdmF0ZSBzZnhFbmFibGVkID0gdHJ1ZTtcbiAgcHJpdmF0ZSBiZ21TdGFydGVkID0gZmFsc2U7XG5cbiAgY29uc3RydWN0b3IoKSB7XG4gICAgdGhpcy5tZ3IgPSBjcmVhdGVBdWRpbyh7XG4gICAgICBiZ21Wb2x1bWU6IDAuMjQsXG4gICAgICBzZnhWb2x1bWU6IDAuNjUsXG4gICAgICBkZWZhdWx0U2Z4TWluR2FwTXM6IDM1LFxuICAgIH0pO1xuICB9XG5cbiAgcHVibGljIGFwcGx5U2V0dGluZ3Moc2V0dGluZ3M6IEdhbWVTZXR0aW5ncyk6IHZvaWQge1xuICAgIHRoaXMubXVzaWNFbmFibGVkID0gc2V0dGluZ3MubXVzaWNFbmFibGVkO1xuICAgIHRoaXMuc2Z4RW5hYmxlZCA9IHNldHRpbmdzLnNmeEVuYWJsZWQ7XG4gICAgaWYgKCF0aGlzLm11c2ljRW5hYmxlZCkge1xuICAgICAgdGhpcy5tZ3Iuc3RvcEJnbSgyMDApO1xuICAgICAgdGhpcy5iZ21TdGFydGVkID0gZmFsc2U7XG4gICAgfSBlbHNlIGlmICh0aGlzLmxvYWRlZCAmJiB0aGlzLm1nci5jb250ZXh0ICYmICF0aGlzLmJnbVN0YXJ0ZWQpIHtcbiAgICAgIHRoaXMuc3RhcnRCZ20oKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgdW5sb2NrQW5kTG9hZCgpOiB2b2lkIHtcbiAgICB2b2lkIHRoaXMubWdyLnVubG9jaygpO1xuICAgIGlmICghdGhpcy5sb2FkaW5nUHJvbWlzZSkge1xuICAgICAgdGhpcy5sb2FkaW5nUHJvbWlzZSA9IHRoaXMubWdyXG4gICAgICAgIC5sb2FkKHtcbiAgICAgICAgICBiZ206ICdhc3NldHMvYXVkaW8vYmdtX2NhbG0ubXAzJyxcbiAgICAgICAgICB0YXA6ICdhc3NldHMvYXVkaW8vdGFwLndhdicsXG4gICAgICAgICAgYnRuOiAnYXNzZXRzL2F1ZGlvL2J0bi53YXYnLFxuICAgICAgICAgIHBsYWNlOiAnYXNzZXRzL2F1ZGlvL3BsYWNlLndhdicsXG4gICAgICAgICAgbm90ZTogJ2Fzc2V0cy9hdWRpby9ub3RlLndhdicsXG4gICAgICAgICAgZXJhc2U6ICdhc3NldHMvYXVkaW8vZXJhc2Uud2F2JyxcbiAgICAgICAgICBtaXN0YWtlOiAnYXNzZXRzL2F1ZGlvL21pc3Rha2Uud2F2JyxcbiAgICAgICAgICBoaW50OiAnYXNzZXRzL2F1ZGlvL2hpbnQud2F2JyxcbiAgICAgICAgICBjb21wbGV0ZTogJ2Fzc2V0cy9hdWRpby9jb21wbGV0ZS53YXYnLFxuICAgICAgICB9KVxuICAgICAgICAudGhlbigoKSA9PiB7XG4gICAgICAgICAgdGhpcy5sb2FkZWQgPSB0cnVlO1xuICAgICAgICAgIGlmICh0aGlzLm11c2ljRW5hYmxlZCAmJiAhdGhpcy5iZ21TdGFydGVkKSB7XG4gICAgICAgICAgICB0aGlzLnN0YXJ0QmdtKCk7XG4gICAgICAgICAgfVxuICAgICAgICB9KVxuICAgICAgICAuY2F0Y2goKCkgPT4ge1xuICAgICAgICAgIC8vIEF1ZGlvIGxvYWQgZmFpbHVyZSBzaG91bGQgbmV2ZXIgYmxvY2sgZ2FtZXBsYXlcbiAgICAgICAgfSk7XG4gICAgfSBlbHNlIGlmICh0aGlzLmxvYWRlZCAmJiB0aGlzLm11c2ljRW5hYmxlZCAmJiAhdGhpcy5iZ21TdGFydGVkKSB7XG4gICAgICB0aGlzLnN0YXJ0QmdtKCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzdGFydEJnbSgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMubXVzaWNFbmFibGVkIHx8ICF0aGlzLmxvYWRlZCkgcmV0dXJuO1xuICAgIHRoaXMuYmdtU3RhcnRlZCA9IHRydWU7XG4gICAgdGhpcy5tZ3IucGxheUJnbSgnYmdtJywgeyBsb29wOiB0cnVlLCB2b2x1bWU6IDAuMjQsIGZhZGVNczogNTAwIH0pO1xuICB9XG5cbiAgcHVibGljIHBsYXkobmFtZTogU2Z4TmFtZSk6IHZvaWQge1xuICAgIGlmICghdGhpcy5zZnhFbmFibGVkKSByZXR1cm47XG4gICAgaWYgKCF0aGlzLmxvYWRlZCkge1xuICAgICAgdGhpcy51bmxvY2tBbmRMb2FkKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IGppdHRlciA9IG5hbWUgPT09ICd0YXAnIHx8IG5hbWUgPT09ICdub3RlJyA/IDAuMDQgOiAwLjAxNTtcbiAgICB0aGlzLm1nci5wbGF5U2Z4KG5hbWUsIHsgaml0dGVyIH0pO1xuICB9XG59XG4iLCAiZXhwb3J0IHR5cGUgTGFuZ3VhZ2UgPSAnZW4nIHwgJ3poJztcblxuZXhwb3J0IHR5cGUgVmFyaWFudElkID1cbiAgfCAnY2xhc3NpYydcbiAgfCAna2lsbGVyJ1xuICB8ICdqaWdzYXcnXG4gIHwgJ2NvbnNlY3V0aXZlJ1xuICB8ICdub25jb25zZWN1dGl2ZSdcbiAgfCAnd2luZG93J1xuICB8ICdza3lzY3JhcGVyJ1xuICB8ICdhcnJvdydcbiAgfCAnZGlhZ29uYWwnXG4gIHwgJ29kZGV2ZW4nXG4gIHwgJ3NhbXVyYWknXG4gIHwgJ2N1YmVuZXQnO1xuXG5leHBvcnQgdHlwZSBHcmlkU2l6ZSA9IDQgfCA2IHwgOSB8IDEyIHwgMTY7XG5leHBvcnQgdHlwZSBEaWZmaWN1bHR5SWQgPSAnZWFzeScgfCAnbWVkaXVtJyB8ICdoYXJkJztcbmV4cG9ydCB0eXBlIFNjcmVlbklkID1cbiAgfCAndGl0bGUnXG4gIHwgJ3NpemUnXG4gIHwgJ2RpZmZpY3VsdHknXG4gIHwgJ3BsYXlpbmcnXG4gIHwgJ2dhbWVvdmVyJ1xuICB8ICdsZWFkZXJib2FyZCc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgVmFyaWFudENvbmZpZyB7XG4gIGlkOiBWYXJpYW50SWQ7XG4gIG5hbWU6IHN0cmluZztcbiAgc2hvcnROYW1lOiBzdHJpbmc7XG4gIHRhZ2xpbmU6IHN0cmluZztcbiAgcnVsZVN1bW1hcnk6IHN0cmluZztcbiAgc3VwcG9ydHNTaXplczogYm9vbGVhbjtcbiAgZGVmYXVsdFNpemU6IEdyaWRTaXplO1xuICBzY29yZU11bHRpcGxpZXI6IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBHcmlkU2l6ZUNvbmZpZyB7XG4gIHNpemU6IEdyaWRTaXplO1xuICBsYWJlbDogc3RyaW5nO1xuICBib3hSb3dzOiBudW1iZXI7XG4gIGJveENvbHM6IG51bWJlcjtcbiAgc3ltYm9sc0Rlc2M6IHN0cmluZztcbiAgc2NvcmVNdWx0aXBsaWVyOiBudW1iZXI7XG4gIHBhclNlY29uZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIG51bWJlcj47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgRGlmZmljdWx0eUNvbmZpZyB7XG4gIGlkOiBEaWZmaWN1bHR5SWQ7XG4gIG5hbWU6IHN0cmluZztcbiAgbXVsdGlwbGllcjogbnVtYmVyO1xuICB0YWdsaW5lOiBzdHJpbmc7XG4gIGNsdWVSYXRpbzogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEtpbGxlckNhZ2Uge1xuICBpZDogbnVtYmVyO1xuICBjZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT47XG4gIHN1bTogbnVtYmVyO1xuICBhbmNob3I6IFtudW1iZXIsIG51bWJlcl07XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgQXJyb3dDbHVlIHtcbiAgYnVsYjogW251bWJlciwgbnVtYmVyXTtcbiAgc2hhZnQ6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+O1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFNreXNjcmFwZXJDbHVlcyB7XG4gIHRvcDogbnVtYmVyW107XG4gIGJvdHRvbTogbnVtYmVyW107XG4gIGxlZnQ6IG51bWJlcltdO1xuICByaWdodDogbnVtYmVyW107XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgUHV6emxlRGF0YSB7XG4gIHZhcmlhbnQ6IFZhcmlhbnRJZDtcbiAgLyoqIFByaW1hcnkgc3ltYm9sIHNpemUgLyBub21pbmFsIHNpemUgKGUuZy4gOSBmb3IgOXg5LCBTYW11cmFpLCBDdWJlTmV0OyA2IGZvciBTa3lzY3JhcGVyKSAqL1xuICBzaXplOiBHcmlkU2l6ZTtcbiAgLyoqIEFjdHVhbCBncmlkIGRpbWVuc2lvbnMgKHJvd3MgeCBjb2xzKS4gRXF1YWxzIHNpemUgeCBzaXplIGZvciBzdGFuZGFyZCBib2FyZHM7IDIxeDIxIGZvciBTYW11cmFpOyA5eDEyIGZvciBDdWJlTmV0ICovXG4gIHJvd3M6IG51bWJlcjtcbiAgY29sczogbnVtYmVyO1xuICAvKiogSGlnaGVzdCBkaWdpdCAoMS4ubWF4RGlnaXQpICovXG4gIG1heERpZ2l0OiBudW1iZXI7XG4gIGJveFJvd3M6IG51bWJlcjtcbiAgYm94Q29sczogbnVtYmVyO1xuICBkaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWQ7XG4gIHNvbHV0aW9uOiBudW1iZXJbXVtdO1xuICBnaXZlbnM6IG51bWJlcltdW107XG4gIC8qKiBPcHRpb25hbCBtYXNrIG9mIHBsYXlhYmxlIGNlbGxzIGZvciBub24tcmVjdGFuZ3VsYXIgYm9hcmRzIChTYW11cmFpLCBDdWJlTmV0KSAqL1xuICBhY3RpdmVNYXNrPzogYm9vbGVhbltdW107XG4gIC8qKiBGb3Igb2RkLWV2ZW4gdmFyaWFudDogMCA9IHVubWFya2VkLCAxID0gb2RkIChjaXJjbGUpLCAyID0gZXZlbiAoc3F1YXJlKSAqL1xuICBvZGRFdmVuTWFwPzogbnVtYmVyW11bXTtcbiAgLyoqIEZvciBraWxsZXIgdmFyaWFudCAqL1xuICBjYWdlcz86IEtpbGxlckNhZ2VbXTtcbiAgLyoqIEZvciBqaWdzYXcgdmFyaWFudDogcmVnaW9uIGlkIDAuLjggcGVyIGNlbGwgKi9cbiAgcmVnaW9uTWFwPzogbnVtYmVyW11bXTtcbiAgLyoqIEZvciBjb25zZWN1dGl2ZSB2YXJpYW50OiBob3Jpem9udGFsIG1hcmtlcnMgYmV0d2VlbiAocixjKSBhbmQgKHIsYysxKSAqL1xuICBjb25zZWN1dGl2ZUg/OiBib29sZWFuW11bXTtcbiAgLyoqIEZvciBjb25zZWN1dGl2ZSB2YXJpYW50OiB2ZXJ0aWNhbCBtYXJrZXJzIGJldHdlZW4gKHIsYykgYW5kIChyKzEsYykgKi9cbiAgY29uc2VjdXRpdmVWPzogYm9vbGVhbltdW107XG4gIC8qKiBGb3Igc2t5c2NyYXBlciB2YXJpYW50OiBvdXRlciB2aXNpYmlsaXR5IGNsdWVzICgwID0gaGlkZGVuKSAqL1xuICBza3lzY3JhcGVycz86IFNreXNjcmFwZXJDbHVlcztcbiAgLyoqIEZvciBhcnJvdyB2YXJpYW50ICovXG4gIGFycm93cz86IEFycm93Q2x1ZVtdO1xuICB0b3RhbEJsYW5rczogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIE1vdmVSZWNvcmQge1xuICByb3c6IG51bWJlcjtcbiAgY29sOiBudW1iZXI7XG4gIHByZXZWYWx1ZTogbnVtYmVyO1xuICBwcmV2Tm90ZXM6IG51bWJlcltdO1xuICBuZXdWYWx1ZTogbnVtYmVyO1xuICBuZXdOb3RlczogbnVtYmVyW107XG4gIHdhc0NvcnJlY3Q6IGJvb2xlYW47XG4gIC8qKiBOb3RlcyBjbGVhcmVkIGZyb20gcGVlciBjZWxscyB3aGVuIGEgY29ycmVjdCBkaWdpdCB3YXMgcGxhY2VkICovXG4gIGNsZWFyZWRQZWVyTm90ZXM6IEFycmF5PHsgcm93OiBudW1iZXI7IGNvbDogbnVtYmVyOyBkaWdpdDogbnVtYmVyIH0+O1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIExlYWRlcmJvYXJkRW50cnkge1xuICBpZDogc3RyaW5nO1xuICBuaWNrbmFtZTogc3RyaW5nO1xuICB2YXJpYW50OiBWYXJpYW50SWQ7XG4gIHNpemU6IEdyaWRTaXplO1xuICBkaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWQ7XG4gIHNjb3JlOiBudW1iZXI7XG4gIHRpbWVTZWNvbmRzOiBudW1iZXI7XG4gIG1pc3Rha2VzOiBudW1iZXI7XG4gIGNyZWF0ZWRBdDogbnVtYmVyO1xuICBpc1NlZWQ/OiBib29sZWFuO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVTZXR0aW5ncyB7XG4gIGxhbmd1YWdlOiBMYW5ndWFnZTtcbiAgbXVzaWNFbmFibGVkOiBib29sZWFuO1xuICBzZnhFbmFibGVkOiBib29sZWFuO1xuICBhdXRvQ2xlYXJOb3RlczogYm9vbGVhbjtcbiAgaGlnaGxpZ2h0U2FtZURpZ2l0czogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBTY29yZUJyZWFrZG93biB7XG4gIGJhc2VQb2ludHM6IG51bWJlcjtcbiAgdGltZUJvbnVzOiBudW1iZXI7XG4gIGFjY3VyYWN5Qm9udXM6IG51bWJlcjtcbiAgZGlmZmljdWx0eU11bHRpcGxpZXI6IG51bWJlcjtcbiAgdG90YWxTY29yZTogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVIYW5kbGUge1xuICBzdGF0ZToge1xuICAgIHNjcmVlbjogJ3RpdGxlJyB8ICdwbGF5aW5nJyB8ICdnYW1lb3Zlcic7XG4gICAgc3ViU2NyZWVuOiBTY3JlZW5JZDtcbiAgICBsYW5ndWFnZTogTGFuZ3VhZ2U7XG4gICAgc2NvcmU6IG51bWJlcjtcbiAgICBsaXZlczogbnVtYmVyO1xuICAgIG1pc3Rha2VzOiBudW1iZXI7XG4gICAgbWF4TWlzdGFrZXM6IG51bWJlcjtcbiAgICB2YXJpYW50OiBWYXJpYW50SWQ7XG4gICAgc2l6ZTogR3JpZFNpemU7XG4gICAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkO1xuICAgIGVsYXBzZWRTZWNvbmRzOiBudW1iZXI7XG4gICAgZmlsbGVkQ291bnQ6IG51bWJlcjtcbiAgICB0b3RhbEJsYW5rczogbnVtYmVyO1xuICAgIGhpbnRzTGVmdDogbnVtYmVyO1xuICAgIG5vdGVzTW9kZTogYm9vbGVhbjtcbiAgICBwYXVzZWQ6IGJvb2xlYW47XG4gICAgd29uOiBib29sZWFuO1xuICAgIHBsYXllcjogeyByb3c6IG51bWJlcjsgY29sOiBudW1iZXIgfTtcbiAgfTtcbiAgc2ltKHNlY29uZHM6IG51bWJlcik6IHZvaWQ7XG4gIHBhdXNlKCk6IHZvaWQ7XG4gIHJlc3VtZSgpOiB2b2lkO1xuICBzZXRMYW5ndWFnZShsYW5nOiBMYW5ndWFnZSk6IHZvaWQ7XG4gIHN0YXJ0UXVpY2tHYW1lKHZhcmlhbnQ/OiBWYXJpYW50SWQsIHNpemU/OiBHcmlkU2l6ZSwgZGlmZmljdWx0eT86IERpZmZpY3VsdHlJZCk6IHZvaWQ7XG4gIHNlbGVjdENlbGwocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKTogdm9pZDtcbiAgZW50ZXJEaWdpdChkaWdpdDogbnVtYmVyKTogdm9pZDtcbiAgc29sdmVOZXh0Q2VsbCgpOiBib29sZWFuO1xufVxuXG5kZWNsYXJlIGdsb2JhbCB7XG4gIGludGVyZmFjZSBXaW5kb3cge1xuICAgIGdhbWU/OiBHYW1lSGFuZGxlO1xuICB9XG59XG5cbmV4cG9ydCBjb25zdCBWQVJJQU5UUzogVmFyaWFudENvbmZpZ1tdID0gW1xuICB7XG4gICAgaWQ6ICdjbGFzc2ljJyxcbiAgICBuYW1lOiAnQ2xhc3NpYyBTdWRva3UnLFxuICAgIHNob3J0TmFtZTogJ0NsYXNzaWMnLFxuICAgIHRhZ2xpbmU6ICc0XHUwMEQ3NCB0byAxNlx1MDBENzE2IGdyaWRzJyxcbiAgICBydWxlU3VtbWFyeTogJ0V2ZXJ5IHJvdywgY29sdW1uLCBhbmQgYm94IGNvbnRhaW5zIGVhY2ggc3ltYm9sIG9uY2UuJyxcbiAgICBzdXBwb3J0c1NpemVzOiB0cnVlLFxuICAgIGRlZmF1bHRTaXplOiA5LFxuICAgIHNjb3JlTXVsdGlwbGllcjogMS4wLFxuICB9LFxuICB7XG4gICAgaWQ6ICdraWxsZXInLFxuICAgIG5hbWU6ICdLaWxsZXIgU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdLaWxsZXInLFxuICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBTdW0gQ2FnZXMnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnRGlnaXRzIGluc2lkZSBlYWNoIGRhc2hlZCBjYWdlIGNhbm5vdCByZXBlYXQgYW5kIG11c3Qgc3VtIHRvIHRoZSBjb3JuZXIgY2x1ZS4nLFxuICAgIHN1cHBvcnRzU2l6ZXM6IGZhbHNlLFxuICAgIGRlZmF1bHRTaXplOiA5LFxuICAgIHNjb3JlTXVsdGlwbGllcjogMS40NSxcbiAgfSxcbiAge1xuICAgIGlkOiAnamlnc2F3JyxcbiAgICBuYW1lOiAnSmlnc2F3IFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnSmlnc2F3JyxcbiAgICB0YWdsaW5lOiAnOVx1MDBENzkgSXJyZWd1bGFyIFJlZ2lvbnMnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnU3RhbmRhcmQgM1x1MDBENzMgYm94ZXMgYXJlIHJlcGxhY2VkIGJ5IDkgaXJyZWd1bGFyIGNvbm5lY3RlZCByZWdpb25zLicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjM1LFxuICB9LFxuICB7XG4gICAgaWQ6ICdjb25zZWN1dGl2ZScsXG4gICAgbmFtZTogJ0NvbnNlY3V0aXZlIFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnQ29uc2VjdXRpdmUnLFxuICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBBZGphY2VudCBcdTAwQjExIEJhcnMnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnQmFycyBtYXJrIGFsbCBvcnRob2dvbmFsbHkgYWRqYWNlbnQgY2VsbHMgd2hvc2UgZGlnaXRzIGRpZmZlciBieSAxLicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjM1LFxuICB9LFxuICB7XG4gICAgaWQ6ICdub25jb25zZWN1dGl2ZScsXG4gICAgbmFtZTogJ05vbi1Db25zZWN1dGl2ZScsXG4gICAgc2hvcnROYW1lOiAnTm9uLUNvbnNlYycsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5IE5vIEFkamFjZW50IFx1MDBCMTEnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnTm8gdHdvIG9ydGhvZ29uYWxseSBhZGphY2VudCBjZWxscyBtYXkgY29udGFpbiBjb25zZWN1dGl2ZSBkaWdpdHMuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuNCxcbiAgfSxcbiAge1xuICAgIGlkOiAnd2luZG93JyxcbiAgICBuYW1lOiAnV2luZG93IChIeXBlciknLFxuICAgIHNob3J0TmFtZTogJ1dpbmRvdycsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5ICsgNCBJbm5lciBXaW5kb3dzJyxcbiAgICBydWxlU3VtbWFyeTogJ1RoZSA0IHNoYWRlZCBvdmVybGFwcGluZyAzXHUwMEQ3MyBpbm5lciB3aW5kb3dzIG11c3QgYWxzbyBjb250YWluIDFcdTIwMTM5LicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjM1LFxuICB9LFxuICB7XG4gICAgaWQ6ICdza3lzY3JhcGVyJyxcbiAgICBuYW1lOiAnU2t5c2NyYXBlciBTdWRva3UnLFxuICAgIHNob3J0TmFtZTogJ1NreXNjcmFwZXInLFxuICAgIHRhZ2xpbmU6ICc2XHUwMEQ3NiBWaXNpYmlsaXR5IENsdWVzJyxcbiAgICBydWxlU3VtbWFyeTogJ091dGVyIG51bWJlcnMgdGVsbCBob3cgbWFueSB0YWxsZXIgZGlnaXRzIGFyZSB2aXNpYmxlIGZyb20gdGhhdCBlZGdlLicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDYsXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjMsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2Fycm93JyxcbiAgICBuYW1lOiAnQXJyb3cgU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdBcnJvdycsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5IFN1bSBBcnJvd3MnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnRGlnaXRzIGFsb25nIGVhY2ggYXJyb3cgc2hhZnQgbXVzdCBhZGQgdXAgdG8gdGhlIGRpZ2l0IGluIGl0cyBjaXJjbGUuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuNCxcbiAgfSxcbiAge1xuICAgIGlkOiAnZGlhZ29uYWwnLFxuICAgIG5hbWU6ICdEaWFnb25hbCAoWC1TdWRva3UpJyxcbiAgICBzaG9ydE5hbWU6ICdEaWFnb25hbCcsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5ICsgQm90aCBEaWFnb25hbHMnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnQm90aCBtYWluIFgtZGlhZ29uYWxzIG11c3QgYWxzbyBjb250YWluIGRpZ2l0cyAxXHUyMDEzOS4nLFxuICAgIHN1cHBvcnRzU2l6ZXM6IGZhbHNlLFxuICAgIGRlZmF1bHRTaXplOiA5LFxuICAgIHNjb3JlTXVsdGlwbGllcjogMS4yNSxcbiAgfSxcbiAge1xuICAgIGlkOiAnb2RkZXZlbicsXG4gICAgbmFtZTogJ09kZC1FdmVuIFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnT2RkLUV2ZW4nLFxuICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBQYXJpdHkgTWFya2VycycsXG4gICAgcnVsZVN1bW1hcnk6ICdDaXJjbGVzIGhvbGQgb2RkIGRpZ2l0cyAoMSwzLDUsNyw5KTsgc3F1YXJlcyBob2xkIGV2ZW4gKDIsNCw2LDgpLicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjIsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NhbXVyYWknLFxuICAgIG5hbWU6ICdTYW11cmFpIFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnU2FtdXJhaScsXG4gICAgdGFnbGluZTogJzUgT3ZlcmxhcHBpbmcgOVx1MDBENzkgR3JpZHMnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnRml2ZSA5XHUwMEQ3OSBncmlkcyBzaGFyZSBmb3VyIDNcdTAwRDczIGNvcm5lciBib3hlcy4gUGluY2gvYnV0dG9ucyB0byB6b29tLicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAyLjIsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2N1YmVuZXQnLFxuICAgIG5hbWU6ICdDdWJlIE5ldCAzRCBTdWRva3UnLFxuICAgIHNob3J0TmFtZTogJ0N1YmUgTmV0JyxcbiAgICB0YWdsaW5lOiAnNi1GYWNlIFVuZm9sZGVkIEN1YmUnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnRWFjaCAzXHUwMEQ3MyBmYWNlIGhvbGRzIDFcdTIwMTM5OyByb3dzIGFuZCBjb2x1bW5zIHdyYXAgYWNyb3NzIGFkamFjZW50IGZhY2VzLicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjYsXG4gIH0sXG5dO1xuXG5leHBvcnQgY29uc3QgR1JJRF9TSVpFUzogR3JpZFNpemVDb25maWdbXSA9IFtcbiAge1xuICAgIHNpemU6IDQsXG4gICAgbGFiZWw6ICc0XHUwMEQ3NCBNaW5pJyxcbiAgICBib3hSb3dzOiAyLFxuICAgIGJveENvbHM6IDIsXG4gICAgc3ltYm9sc0Rlc2M6ICcxIFx1MjAxMyA0JyxcbiAgICBzY29yZU11bHRpcGxpZXI6IDAuNixcbiAgICBwYXJTZWNvbmRzOiB7IGVhc3k6IDQ1LCBtZWRpdW06IDc1LCBoYXJkOiAxMTAgfSxcbiAgfSxcbiAge1xuICAgIHNpemU6IDYsXG4gICAgbGFiZWw6ICc2XHUwMEQ3NiBTd2lmdCcsXG4gICAgYm94Um93czogMixcbiAgICBib3hDb2xzOiAzLFxuICAgIHN5bWJvbHNEZXNjOiAnMSBcdTIwMTMgNicsXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAwLjg1LFxuICAgIHBhclNlY29uZHM6IHsgZWFzeTogMTIwLCBtZWRpdW06IDE4MCwgaGFyZDogMjYwIH0sXG4gIH0sXG4gIHtcbiAgICBzaXplOiA5LFxuICAgIGxhYmVsOiAnOVx1MDBENzkgU3RhbmRhcmQnLFxuICAgIGJveFJvd3M6IDMsXG4gICAgYm94Q29sczogMyxcbiAgICBzeW1ib2xzRGVzYzogJzEgXHUyMDEzIDknLFxuICAgIHNjb3JlTXVsdGlwbGllcjogMS4wLFxuICAgIHBhclNlY29uZHM6IHsgZWFzeTogMzAwLCBtZWRpdW06IDQ4MCwgaGFyZDogNzIwIH0sXG4gIH0sXG4gIHtcbiAgICBzaXplOiAxMixcbiAgICBsYWJlbDogJzEyXHUwMEQ3MTIgR3JhbmQnLFxuICAgIGJveFJvd3M6IDMsXG4gICAgYm94Q29sczogNCxcbiAgICBzeW1ib2xzRGVzYzogJzFcdTIwMTM5LCBBXHUyMDEzQycsXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjYsXG4gICAgcGFyU2Vjb25kczogeyBlYXN5OiA2MDAsIG1lZGl1bTogOTAwLCBoYXJkOiAxMjAwIH0sXG4gIH0sXG4gIHtcbiAgICBzaXplOiAxNixcbiAgICBsYWJlbDogJzE2XHUwMEQ3MTYgTWFzdGVyJyxcbiAgICBib3hSb3dzOiA0LFxuICAgIGJveENvbHM6IDQsXG4gICAgc3ltYm9sc0Rlc2M6ICcxXHUyMDEzOSwgQVx1MjAxM0cnLFxuICAgIHNjb3JlTXVsdGlwbGllcjogMi40LFxuICAgIHBhclNlY29uZHM6IHsgZWFzeTogOTYwLCBtZWRpdW06IDE0MDAsIGhhcmQ6IDE4MDAgfSxcbiAgfSxcbl07XG5cbmV4cG9ydCBjb25zdCBESUZGSUNVTFRJRVM6IERpZmZpY3VsdHlDb25maWdbXSA9IFtcbiAge1xuICAgIGlkOiAnZWFzeScsXG4gICAgbmFtZTogJ0Vhc3knLFxuICAgIG11bHRpcGxpZXI6IDEsXG4gICAgdGFnbGluZTogJ1JlbGF4ZWQgbG9naWMgXHUwMEI3IEdlbmVyb3VzIGNsdWVzJyxcbiAgICBjbHVlUmF0aW86IDAuNTYsXG4gIH0sXG4gIHtcbiAgICBpZDogJ21lZGl1bScsXG4gICAgbmFtZTogJ01lZGl1bScsXG4gICAgbXVsdGlwbGllcjogMixcbiAgICB0YWdsaW5lOiAnQmFsYW5jZWQgY2hhbGxlbmdlIFx1MDBCNyAyXHUwMEQ3IFNjb3JlJyxcbiAgICBjbHVlUmF0aW86IDAuNDQsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2hhcmQnLFxuICAgIG5hbWU6ICdIYXJkJyxcbiAgICBtdWx0aXBsaWVyOiAzLFxuICAgIHRhZ2xpbmU6ICdEZWVwIGRlZHVjdGlvbiBcdTAwQjcgM1x1MDBENyBTY29yZScsXG4gICAgY2x1ZVJhdGlvOiAwLjM0LFxuICB9LFxuXTtcblxuY29uc3QgU1lNQk9MUyA9ICcxMjM0NTY3ODlBQkNERUZHJztcblxuZXhwb3J0IGZ1bmN0aW9uIGRpZ2l0VG9TeW1ib2wodmFsOiBudW1iZXIpOiBzdHJpbmcge1xuICBpZiAodmFsIDwgMSB8fCB2YWwgPiBTWU1CT0xTLmxlbmd0aCkgcmV0dXJuICcnO1xuICByZXR1cm4gU1lNQk9MU1t2YWwgLSAxXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldFZhcmlhbnRDb25maWcoaWQ6IFZhcmlhbnRJZCk6IFZhcmlhbnRDb25maWcge1xuICByZXR1cm4gVkFSSUFOVFMuZmluZCgodikgPT4gdi5pZCA9PT0gaWQpID8/IFZBUklBTlRTWzBdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2V0R3JpZFNpemVDb25maWcoc2l6ZTogR3JpZFNpemUpOiBHcmlkU2l6ZUNvbmZpZyB7XG4gIHJldHVybiBHUklEX1NJWkVTLmZpbmQoKGcpID0+IGcuc2l6ZSA9PT0gc2l6ZSkgPz8gR1JJRF9TSVpFU1syXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldERpZmZpY3VsdHlDb25maWcoaWQ6IERpZmZpY3VsdHlJZCk6IERpZmZpY3VsdHlDb25maWcge1xuICByZXR1cm4gRElGRklDVUxUSUVTLmZpbmQoKGQpID0+IGQuaWQgPT09IGlkKSA/PyBESUZGSUNVTFRJRVNbMF07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBmb3JtYXRUaW1lKHRvdGFsU2Vjb25kczogbnVtYmVyKTogc3RyaW5nIHtcbiAgY29uc3QgcyA9IE1hdGgubWF4KDAsIE1hdGguZmxvb3IodG90YWxTZWNvbmRzKSk7XG4gIGNvbnN0IG1pbnMgPSBNYXRoLmZsb29yKHMgLyA2MCk7XG4gIGNvbnN0IHNlY3MgPSBzICUgNjA7XG4gIHJldHVybiBgJHtTdHJpbmcobWlucykucGFkU3RhcnQoMiwgJzAnKX06JHtTdHJpbmcoc2VjcykucGFkU3RhcnQoMiwgJzAnKX1gO1xufVxuIiwgImltcG9ydCB7IERpZmZpY3VsdHlJZCwgR3JpZFNpemUsIExhbmd1YWdlLCBWYXJpYW50SWQgfSBmcm9tICcuL3R5cGVzJztcblxuZXhwb3J0IGludGVyZmFjZSBWYXJpYW50VGV4dCB7XG4gIG5hbWU6IHN0cmluZztcbiAgc2hvcnROYW1lOiBzdHJpbmc7XG4gIHRhZ2xpbmU6IHN0cmluZztcbiAgcnVsZVN1bW1hcnk6IHN0cmluZztcbiAgbGVnZW5kSHRtbDogc3RyaW5nO1xuICBzaXplVGFnOiBzdHJpbmc7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgU2l6ZVRleHQge1xuICBsYWJlbDogc3RyaW5nO1xuICBzdWI6IHN0cmluZztcbn1cblxuZXhwb3J0IGludGVyZmFjZSBEaWZmVGV4dCB7XG4gIG5hbWU6IHN0cmluZztcbiAgdGFnbGluZTogc3RyaW5nO1xuICBwb2ludHNCYWRnZTogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFRyYW5zbGF0aW9uQnVuZGxlIHtcbiAgYXBwVGl0bGU6IHN0cmluZztcbiAgYXBwU3VidGl0bGU6IHN0cmluZztcbiAgbGVhZGVyYm9hcmQ6IHN0cmluZztcbiAgdG9nZ2xlU291bmQ6IHN0cmluZztcbiAgZmVhdHVyZWRNb2RlOiBzdHJpbmc7XG4gIGZlYXR1cmVkRGVzYzogc3RyaW5nO1xuICBzdGFydEdhbWU6IHN0cmluZztcbiAgc2VsZWN0VmFyaWFudEhlYWRpbmc6IHN0cmluZztcbiAgYmVzdFByZWZpeDogc3RyaW5nO1xuICB2YXJpYW50c0JhY2s6IHN0cmluZztcbiAgZ3JpZFNpemVCYWNrOiBzdHJpbmc7XG4gIGJhY2s6IHN0cmluZztcbiAgc3RlcDJvZjM6IHN0cmluZztcbiAgc3RlcDNvZjM6IHN0cmluZztcbiAgc3RlcDJvZjI6IHN0cmluZztcbiAgc2VsZWN0R3JpZFNpemU6IHN0cmluZztcbiAgc2VsZWN0R3JpZFNpemVEZXNjOiBzdHJpbmc7XG4gIHNlbGVjdERpZmZpY3VsdHk6IHN0cmluZztcbiAgYmVzdDogc3RyaW5nO1xuICBzY29yZTogc3RyaW5nO1xuICBtaXN0YWtlczogc3RyaW5nO1xuICB1bmRvOiBzdHJpbmc7XG4gIGVyYXNlOiBzdHJpbmc7XG4gIG5vdGVzOiBzdHJpbmc7XG4gIG5vdGVzT246IHN0cmluZztcbiAgbm90ZXNPZmY6IHN0cmluZztcbiAgaGludDogc3RyaW5nO1xuICBwYXVzZWRPdmVybGF5OiBzdHJpbmc7XG4gIGxvY2FsQXJlbmE6IHN0cmluZztcbiAgbGJTdWJ0aXRsZTogc3RyaW5nO1xuICBhbGxNb2Rlczogc3RyaW5nO1xuICBhbGxEaWZmaWN1bHRpZXM6IHN0cmluZztcbiAgbGJFbXB0eTogc3RyaW5nO1xuICBnYW1lUGF1c2VkOiBzdHJpbmc7XG4gIHJlc3VtZTogc3RyaW5nO1xuICByZXN0YXJ0UHV6emxlOiBzdHJpbmc7XG4gIGNoYW5nZU1vZGU6IHN0cmluZztcbiAgc2V0dGluZ3M6IHN0cmluZztcbiAgbGFuZ3VhZ2VMYWJlbDogc3RyaW5nO1xuICBiZ011c2ljOiBzdHJpbmc7XG4gIHNmeDogc3RyaW5nO1xuICBhdXRvQ2xlYXJOb3Rlczogc3RyaW5nO1xuICBoaWdobGlnaHRTYW1lOiBzdHJpbmc7XG4gIGRvbmU6IHN0cmluZztcbiAgcHV6emxlU29sdmVkOiBzdHJpbmc7XG4gIG1pc3Rha2VMaW1pdDogc3RyaW5nO1xuICBiYXNlUGxhY2VtZW50OiBzdHJpbmc7XG4gIHRpbWVCb251czogc3RyaW5nO1xuICBhY2N1cmFjeUJvbnVzOiBzdHJpbmc7XG4gIGRpZmZNdWx0aXBsaWVyOiBzdHJpbmc7XG4gIGZpbmFsU2NvcmU6IHN0cmluZztcbiAgcHJvZ3Jlc3M6IHN0cmluZztcbiAgc2NvcmVTb0Zhcjogc3RyaW5nO1xuICBhcmNhZGVOaWNrbmFtZTogc3RyaW5nO1xuICBuaWNrbmFtZVBsYWNlaG9sZGVyOiBzdHJpbmc7XG4gIHNhdmU6IHN0cmluZztcbiAgc2F2ZWQ6IHN0cmluZztcbiAgc2F2ZWRUb0xiOiBzdHJpbmc7XG4gIHNlY29uZENoYW5jZTogc3RyaW5nO1xuICBuZXdQdXp6bGU6IHN0cmluZztcbiAgdmlld0xlYWRlcmJvYXJkOiBzdHJpbmc7XG4gIG1haW5NZW51OiBzdHJpbmc7XG4gIHpvb21GaXQ6IHN0cmluZztcbiAgc2FtdXJhaUhpbnQ6IHN0cmluZztcbiAgY3ViZUZhY2VzOiB7IFU6IHN0cmluZzsgTDogc3RyaW5nOyBGOiBzdHJpbmc7IFI6IHN0cmluZzsgQjogc3RyaW5nOyBEOiBzdHJpbmcgfTtcbiAgdmFyaWFudHM6IFJlY29yZDxWYXJpYW50SWQsIFZhcmlhbnRUZXh0PjtcbiAgc2l6ZXM6IFJlY29yZDxHcmlkU2l6ZSwgU2l6ZVRleHQ+O1xuICBkaWZmaWN1bHRpZXM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIERpZmZUZXh0Pjtcbn1cblxuZXhwb3J0IGNvbnN0IFRSQU5TTEFUSU9OUzogUmVjb3JkPExhbmd1YWdlLCBUcmFuc2xhdGlvbkJ1bmRsZT4gPSB7XG4gIGVuOiB7XG4gICAgYXBwVGl0bGU6ICdTdWRva3UgTG9naWMgQXJlbmEnLFxuICAgIGFwcFN1YnRpdGxlOiAnQ2hvb3NlIGEgcHV6emxlIG1vZGUgb3IganVtcCByaWdodCBpbicsXG4gICAgbGVhZGVyYm9hcmQ6ICdMZWFkZXJib2FyZCcsXG4gICAgdG9nZ2xlU291bmQ6ICdUb2dnbGUgU291bmQnLFxuICAgIGZlYXR1cmVkTW9kZTogJ0ZFQVRVUkVEIE1PREUnLFxuICAgIGZlYXR1cmVkRGVzYzogJ0NsYXNzaWMgOVx1MDBENzkgXHUwMEI3IEVhc3knLFxuICAgIHN0YXJ0R2FtZTogJ1N0YXJ0IEdhbWUnLFxuICAgIHNlbGVjdFZhcmlhbnRIZWFkaW5nOiAnMS4gU2VsZWN0IFN1ZG9rdSBWYXJpYW50JyxcbiAgICBiZXN0UHJlZml4OiAnQmVzdDonLFxuICAgIHZhcmlhbnRzQmFjazogJ1ZhcmlhbnRzJyxcbiAgICBncmlkU2l6ZUJhY2s6ICdHcmlkIFNpemUnLFxuICAgIGJhY2s6ICdCYWNrJyxcbiAgICBzdGVwMm9mMzogJ1N0ZXAgMiBvZiAzJyxcbiAgICBzdGVwM29mMzogJ1N0ZXAgMyBvZiAzJyxcbiAgICBzdGVwMm9mMjogJ1N0ZXAgMiBvZiAyJyxcbiAgICBzZWxlY3RHcmlkU2l6ZTogJ1NlbGVjdCBHcmlkIFNpemUnLFxuICAgIHNlbGVjdEdyaWRTaXplRGVzYzogJ0NsYXNzaWMgU3Vkb2t1IFx1MDBCNyBMYXJnZXIgZ3JpZHMgYXdhcmQgaGlnaGVyIHNjb3JlIG11bHRpcGxpZXJzJyxcbiAgICBzZWxlY3REaWZmaWN1bHR5OiAnU2VsZWN0IERpZmZpY3VsdHknLFxuICAgIGJlc3Q6ICdCZXN0JyxcbiAgICBzY29yZTogJ1Njb3JlJyxcbiAgICBtaXN0YWtlczogJ01pc3Rha2VzJyxcbiAgICB1bmRvOiAnVW5kbycsXG4gICAgZXJhc2U6ICdFcmFzZScsXG4gICAgbm90ZXM6ICdOb3RlcycsXG4gICAgbm90ZXNPbjogJ09OJyxcbiAgICBub3Rlc09mZjogJ09GRicsXG4gICAgaGludDogJ0hpbnQnLFxuICAgIHBhdXNlZE92ZXJsYXk6ICdQQVVTRUQnLFxuICAgIGxvY2FsQXJlbmE6ICdMb2NhbCBBcmVuYScsXG4gICAgbGJTdWJ0aXRsZTogJ1RvcCBzY29yZXMgb24gdGhpcyBkZXZpY2UgXHUwMEI3IEZpbHRlciBieSBtb2RlIG9yIGRpZmZpY3VsdHknLFxuICAgIGFsbE1vZGVzOiAnQWxsIE1vZGVzJyxcbiAgICBhbGxEaWZmaWN1bHRpZXM6ICdBbGwgRGlmZmljdWx0aWVzJyxcbiAgICBsYkVtcHR5OiAnTm8gc2NvcmVzIHJlY29yZGVkIGZvciB0aGlzIGZpbHRlciB5ZXQuIFNvbHZlIGEgcHV6emxlIHRvIGNsYWltICMxIScsXG4gICAgZ2FtZVBhdXNlZDogJ0dhbWUgUGF1c2VkJyxcbiAgICByZXN1bWU6ICdSZXN1bWUnLFxuICAgIHJlc3RhcnRQdXp6bGU6ICdSZXN0YXJ0IFB1enpsZScsXG4gICAgY2hhbmdlTW9kZTogJ0NoYW5nZSBNb2RlJyxcbiAgICBzZXR0aW5nczogJ1NldHRpbmdzJyxcbiAgICBsYW5ndWFnZUxhYmVsOiAnTGFuZ3VhZ2UnLFxuICAgIGJnTXVzaWM6ICdCYWNrZ3JvdW5kIE11c2ljJyxcbiAgICBzZng6ICdTb3VuZCBFZmZlY3RzJyxcbiAgICBhdXRvQ2xlYXJOb3RlczogJ0F1dG8tQ2xlYXIgTm90ZXMnLFxuICAgIGhpZ2hsaWdodFNhbWU6ICdIaWdobGlnaHQgTWF0Y2hpbmcgRGlnaXRzJyxcbiAgICBkb25lOiAnRG9uZScsXG4gICAgcHV6emxlU29sdmVkOiAnUHV6emxlIFNvbHZlZCEnLFxuICAgIG1pc3Rha2VMaW1pdDogJ01pc3Rha2UgTGltaXQgUmVhY2hlZCcsXG4gICAgYmFzZVBsYWNlbWVudDogJ0Jhc2UgKyBQbGFjZW1lbnQnLFxuICAgIHRpbWVCb251czogJ1RpbWUgQm9udXMnLFxuICAgIGFjY3VyYWN5Qm9udXM6ICdBY2N1cmFjeSBCb251cycsXG4gICAgZGlmZk11bHRpcGxpZXI6ICdEaWZmaWN1bHR5IE11bHRpcGxpZXInLFxuICAgIGZpbmFsU2NvcmU6ICdGaW5hbCBTY29yZScsXG4gICAgcHJvZ3Jlc3M6ICdQcm9ncmVzcycsXG4gICAgc2NvcmVTb0ZhcjogJ1Njb3JlIFNvIEZhcicsXG4gICAgYXJjYWRlTmlja25hbWU6ICdBcmNhZGUgTmlja25hbWUnLFxuICAgIG5pY2tuYW1lUGxhY2Vob2xkZXI6ICdQTEFZRVIgMScsXG4gICAgc2F2ZTogJ1NhdmUnLFxuICAgIHNhdmVkOiAnU2F2ZWQnLFxuICAgIHNhdmVkVG9MYjogJ1NhdmVkIHRvIExlYWRlcmJvYXJkIScsXG4gICAgc2Vjb25kQ2hhbmNlOiAnU2Vjb25kIENoYW5jZSAoKzEgTGlmZSknLFxuICAgIG5ld1B1enpsZTogJ05ldyBQdXp6bGUnLFxuICAgIHZpZXdMZWFkZXJib2FyZDogJ1ZpZXcgTGVhZGVyYm9hcmQnLFxuICAgIG1haW5NZW51OiAnTWFpbiBNZW51JyxcbiAgICB6b29tRml0OiAnRml0JyxcbiAgICBzYW11cmFpSGludDogJ0RyYWcgdG8gcGFuIFx1MDBCNyBVc2UgKy8tIHRvIHpvb20nLFxuICAgIGN1YmVGYWNlczogeyBVOiAnVE9QJywgTDogJ0xFRlQnLCBGOiAnRlJPTlQnLCBSOiAnUklHSFQnLCBCOiAnQkFDSycsIEQ6ICdCT1QnIH0sXG4gICAgdmFyaWFudHM6IHtcbiAgICAgIGNsYXNzaWM6IHtcbiAgICAgICAgbmFtZTogJ0NsYXNzaWMgU3Vkb2t1JyxcbiAgICAgICAgc2hvcnROYW1lOiAnQ2xhc3NpYycsXG4gICAgICAgIHRhZ2xpbmU6ICc0XHUwMEQ3NCB0byAxNlx1MDBENzE2IGdyaWRzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdFdmVyeSByb3csIGNvbHVtbiwgYW5kIGJveCBjb250YWlucyBlYWNoIHN5bWJvbCBvbmNlLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICcnLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIGtpbGxlcjoge1xuICAgICAgICBuYW1lOiAnS2lsbGVyIFN1ZG9rdScsXG4gICAgICAgIHNob3J0TmFtZTogJ0tpbGxlcicsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBTdW0gQ2FnZXMnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ0RpZ2l0cyBpbnNpZGUgZWFjaCBkYXNoZWQgY2FnZSBjYW5ub3QgcmVwZWF0IGFuZCBtdXN0IHN1bSB0byB0aGUgY29ybmVyIGNsdWUuJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+S2lsbGVyOjwvc3Ryb25nPiBEYXNoZWQgY2FnZXMgbXVzdCBzdW0gdG8gY29ybmVyIHRvdGFscyB3aXRoIG5vIHJlcGVhdHM8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBqaWdzYXc6IHtcbiAgICAgICAgbmFtZTogJ0ppZ3NhdyBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdKaWdzYXcnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgSXJyZWd1bGFyIFJlZ2lvbnMnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1N0YW5kYXJkIDNcdTAwRDczIGJveGVzIGFyZSByZXBsYWNlZCBieSA5IGlycmVndWxhciBjb25uZWN0ZWQgOS1jZWxsIHJlZ2lvbnMuJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+Smlnc2F3Ojwvc3Ryb25nPiBFYWNoIGJvbGQgY29sb3JlZCByZWdpb24gbXVzdCBjb250YWluIGRpZ2l0cyAxXHUyMDEzOTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIGNvbnNlY3V0aXZlOiB7XG4gICAgICAgIG5hbWU6ICdDb25zZWN1dGl2ZSBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdDb25zZWN1dGl2ZScsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBBZGphY2VudCBcdTAwQjExIEJhcnMnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1doaXRlIGJhcnMgbWFyayBhbGwgYWRqYWNlbnQgcGFpcnMgdGhhdCBkaWZmZXIgYnkgMTsgdW5tYXJrZWQgcGFpcnMgY2Fubm90LicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3BhbiBjbGFzcz1cImxlZ2VuZC1zd2F0Y2ggbGVnZW5kLWJhclwiPjwvc3Bhbj5CYXIgPSBhZGphY2VudCBkaWdpdHMgZGlmZmVyIGJ5IDE8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBub25jb25zZWN1dGl2ZToge1xuICAgICAgICBuYW1lOiAnTm9uLUNvbnNlY3V0aXZlJyxcbiAgICAgICAgc2hvcnROYW1lOiAnTm9uLUNvbnNlYycsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBObyBBZGphY2VudCBcdTAwQjExJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdObyB0d28gb3J0aG9nb25hbGx5IGFkamFjZW50IGNlbGxzIG1heSBjb250YWluIGNvbnNlY3V0aXZlIGRpZ2l0cyAoZGlmZmVyZW5jZSBcdTIyNjAgMSkuJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+Tm9uLUNvbnNlY3V0aXZlOjwvc3Ryb25nPiBPcnRob2dvbmFsbHkgYWRqYWNlbnQgY2VsbHMgY2FuIG5ldmVyIGRpZmZlciBieSAxPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgd2luZG93OiB7XG4gICAgICAgIG5hbWU6ICdXaW5kb3cgKEh5cGVyKScsXG4gICAgICAgIHNob3J0TmFtZTogJ1dpbmRvdycsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSArIDQgSW5uZXIgV2luZG93cycsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnVGhlIDQgc2hhZGVkIG92ZXJsYXBwaW5nIDNcdTAwRDczIGlubmVyIHdpbmRvd3MgbXVzdCBhbHNvIGNvbnRhaW4gZGlnaXRzIDFcdTIwMTM5LicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3BhbiBjbGFzcz1cImxlZ2VuZC1zd2F0Y2ggbGVnZW5kLXdpbmRvd1wiPjwvc3Bhbj5FYWNoIHNoYWRlZCAzXHUwMEQ3MyB3aW5kb3cgYWxzbyB1c2VzIDFcdTIwMTM5PC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgc2t5c2NyYXBlcjoge1xuICAgICAgICBuYW1lOiAnU2t5c2NyYXBlciBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdTa3lzY3JhcGVyJyxcbiAgICAgICAgdGFnbGluZTogJzZcdTAwRDc2IFZpc2liaWxpdHkgQ2x1ZXMnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ091dGVyIGNsdWVzIGNvdW50IGhvdyBtYW55IHRhbGxlciBcInNreXNjcmFwZXJzXCIgYXJlIHZpc2libGUgZnJvbSB0aGF0IHNpZGUuJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+U2t5c2NyYXBlcjo8L3N0cm9uZz4gT3V0ZXIgbnVtYmVycyBjb3VudCB2aXNpYmxlIHRhbGxlciBkaWdpdHMgYWxvbmcgZWFjaCBsaW5lPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc2XHUwMEQ3NicsXG4gICAgICB9LFxuICAgICAgYXJyb3c6IHtcbiAgICAgICAgbmFtZTogJ0Fycm93IFN1ZG9rdScsXG4gICAgICAgIHNob3J0TmFtZTogJ0Fycm93JyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFN1bSBBcnJvd3MnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ0RpZ2l0cyBhbG9uZyBlYWNoIGFycm93IHNoYWZ0IG11c3Qgc3VtIHRvIHRoZSBkaWdpdCBpbiBpdHMgY29ubmVjdGVkIGNpcmNsZS4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5BcnJvdzo8L3N0cm9uZz4gRGlnaXRzIGFsb25nIGVhY2ggYXJyb3cgc2hhZnQgc3VtIHRvIGl0cyBjaXJjbGU8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBkaWFnb25hbDoge1xuICAgICAgICBuYW1lOiAnRGlhZ29uYWwgKFgtU3Vkb2t1KScsXG4gICAgICAgIHNob3J0TmFtZTogJ0RpYWdvbmFsJyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5ICsgQm90aCBEaWFnb25hbHMnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ0JvdGggbWFpbiBYLWRpYWdvbmFscyBtdXN0IGFsc28gY29udGFpbiBkaWdpdHMgMVx1MjAxMzkuJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+WC1TdWRva3U6PC9zdHJvbmc+IEJvdGggc2hhZGVkIGRpYWdvbmFscyBhbHNvIHVzZSAxXHUyMDEzOTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIG9kZGV2ZW46IHtcbiAgICAgICAgbmFtZTogJ09kZC1FdmVuIFN1ZG9rdScsXG4gICAgICAgIHNob3J0TmFtZTogJ09kZC1FdmVuJyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFBhcml0eSBNYXJrZXJzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdDaXJjbGVzIGhvbGQgb2RkIGRpZ2l0cyAoMSwzLDUsNyw5KTsgc3F1YXJlcyBob2xkIGV2ZW4gKDIsNCw2LDgpLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3BhbiBjbGFzcz1cImxlZ2VuZC1zd2F0Y2ggbGVnZW5kLWNpcmNsZVwiPjwvc3Bhbj5PZGQgKDEsMyw1LDcsOSk8L3NwYW4+PHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC1zcXVhcmVcIj48L3NwYW4+RXZlbiAoMiw0LDYsOCk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBzYW11cmFpOiB7XG4gICAgICAgIG5hbWU6ICdTYW11cmFpIFN1ZG9rdScsXG4gICAgICAgIHNob3J0TmFtZTogJ1NhbXVyYWknLFxuICAgICAgICB0YWdsaW5lOiAnNSBPdmVybGFwcGluZyA5XHUwMEQ3OSBHcmlkcycsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnRml2ZSA5XHUwMEQ3OSBncmlkcyBzaGFyZSBmb3VyIDNcdTAwRDczIGNvcm5lciBib3hlcy4gT3ZlcmxhcCBib3hlcyBvYmV5IGJvdGggZ3JpZHMuJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+U2FtdXJhaTo8L3N0cm9uZz4gNSBsaW5rZWQgOVx1MDBENzkgZ3JpZHMgXHUwMEI3IERyYWcgdG8gcGFuLCArLy0gdG8gem9vbTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnNVx1MDBENzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBjdWJlbmV0OiB7XG4gICAgICAgIG5hbWU6ICdDdWJlIE5ldCAzRCBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdDdWJlIE5ldCcsXG4gICAgICAgIHRhZ2xpbmU6ICc2LUZhY2UgVW5mb2xkZWQgQ3ViZScsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnRWFjaCAzXHUwMEQ3MyBmYWNlIGhvbGRzIDFcdTIwMTM5OyByb3dzICYgY29sdW1ucyB3cmFwIG9udG8gYWRqYWNlbnQgZmFjZXMgd2l0aCBubyByZXBlYXRzLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPkN1YmUgTmV0Ojwvc3Ryb25nPiBFYWNoIDNcdTAwRDczIGZhY2UgaGFzIDFcdTIwMTM5IFx1MDBCNyBDb2xvcmVkIGVkZ2VzIGZvbGQgdG9nZXRoZXIgaW4gM0Q8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzZcdTAwRDczXHUwMEQ3MycsXG4gICAgICB9LFxuICAgIH0sXG4gICAgc2l6ZXM6IHtcbiAgICAgIDQ6IHsgbGFiZWw6ICc0XHUwMEQ3NCBNaW5pJywgc3ViOiAnMlx1MDBENzIgYm94ZXMgXHUwMEI3IDEgXHUyMDEzIDQnIH0sXG4gICAgICA2OiB7IGxhYmVsOiAnNlx1MDBENzYgU3dpZnQnLCBzdWI6ICcyXHUwMEQ3MyBib3hlcyBcdTAwQjcgMSBcdTIwMTMgNicgfSxcbiAgICAgIDk6IHsgbGFiZWw6ICc5XHUwMEQ3OSBTdGFuZGFyZCcsIHN1YjogJzNcdTAwRDczIGJveGVzIFx1MDBCNyAxIFx1MjAxMyA5JyB9LFxuICAgICAgMTI6IHsgbGFiZWw6ICcxMlx1MDBENzEyIEdyYW5kJywgc3ViOiAnM1x1MDBENzQgYm94ZXMgXHUwMEI3IDFcdTIwMTM5LCBBXHUyMDEzQycgfSxcbiAgICAgIDE2OiB7IGxhYmVsOiAnMTZcdTAwRDcxNiBNYXN0ZXInLCBzdWI6ICc0XHUwMEQ3NCBib3hlcyBcdTAwQjcgMVx1MjAxMzksIEFcdTIwMTNHJyB9LFxuICAgIH0sXG4gICAgZGlmZmljdWx0aWVzOiB7XG4gICAgICBlYXN5OiB7IG5hbWU6ICdFYXN5JywgdGFnbGluZTogJ1JlbGF4ZWQgbG9naWMgXHUwMEI3IEdlbmVyb3VzIGNsdWVzJywgcG9pbnRzQmFkZ2U6ICcxXHUwMEQ3IFBvaW50cycgfSxcbiAgICAgIG1lZGl1bTogeyBuYW1lOiAnTWVkaXVtJywgdGFnbGluZTogJ0JhbGFuY2VkIGNoYWxsZW5nZSBcdTAwQjcgMlx1MDBENyBTY29yZScsIHBvaW50c0JhZGdlOiAnMlx1MDBENyBQb2ludHMnIH0sXG4gICAgICBoYXJkOiB7IG5hbWU6ICdIYXJkJywgdGFnbGluZTogJ0RlZXAgZGVkdWN0aW9uIFx1MDBCNyAzXHUwMEQ3IFNjb3JlJywgcG9pbnRzQmFkZ2U6ICczXHUwMEQ3IFBvaW50cycgfSxcbiAgICB9LFxuICB9LFxuICB6aDoge1xuICAgIGFwcFRpdGxlOiAnXHU2NTcwXHU3MkVDXHU5MDNCXHU4RjkxXHU3QURFXHU2MjgwXHU1NzNBJyxcbiAgICBhcHBTdWJ0aXRsZTogJ1x1OTAwOVx1NjJFOVx1NEUwMFx1NzlDRFx1NjU3MFx1NzJFQ1x1NzNBOVx1NkNENVx1RkYwQ1x1NjIxNlx1N0FDQlx1NTM3M1x1NUYwMFx1NTlDQlx1NjMxMVx1NjIxOCcsXG4gICAgbGVhZGVyYm9hcmQ6ICdcdTYzOTJcdTg4NENcdTY5OUMnLFxuICAgIHRvZ2dsZVNvdW5kOiAnXHU1MjA3XHU2MzYyXHU5N0YzXHU2NTQ4JyxcbiAgICBmZWF0dXJlZE1vZGU6ICdcdTdDQkVcdTkwMDlcdTZBMjFcdTVGMEYnLFxuICAgIGZlYXR1cmVkRGVzYzogJ1x1N0VDRlx1NTE3OCA5XHUwMEQ3OSBcdTAwQjcgXHU3QjgwXHU1MzU1JyxcbiAgICBzdGFydEdhbWU6ICdcdTVGMDBcdTU5Q0JcdTZFMzhcdTYyMEYnLFxuICAgIHNlbGVjdFZhcmlhbnRIZWFkaW5nOiAnMS4gXHU5MDA5XHU2MkU5XHU2NTcwXHU3MkVDXHU3M0E5XHU2Q0Q1JyxcbiAgICBiZXN0UHJlZml4OiAnXHU2NzAwXHU5QUQ4XHU1MjA2XHVGRjFBJyxcbiAgICB2YXJpYW50c0JhY2s6ICdcdTczQTlcdTZDRDVcdTUyMTdcdTg4NjgnLFxuICAgIGdyaWRTaXplQmFjazogJ1x1NzZEOFx1OTc2Mlx1NUMzQVx1NUJGOCcsXG4gICAgYmFjazogJ1x1OEZENFx1NTZERScsXG4gICAgc3RlcDJvZjM6ICdcdTdCMkMgMiAvIDMgXHU2QjY1JyxcbiAgICBzdGVwM29mMzogJ1x1N0IyQyAzIC8gMyBcdTZCNjUnLFxuICAgIHN0ZXAyb2YyOiAnXHU3QjJDIDIgLyAyIFx1NkI2NScsXG4gICAgc2VsZWN0R3JpZFNpemU6ICdcdTkwMDlcdTYyRTlcdTc2RDhcdTk3NjJcdTVDM0FcdTVCRjgnLFxuICAgIHNlbGVjdEdyaWRTaXplRGVzYzogJ1x1N0VDRlx1NTE3OFx1NjU3MFx1NzJFQyBcdTAwQjcgXHU2NkY0XHU1OTI3XHU3Njg0XHU3NkQ4XHU5NzYyXHU1QzA2XHU4M0I3XHU1Rjk3XHU2NkY0XHU5QUQ4XHU3Njg0XHU3OUVGXHU1MjA2XHU1MDBEXHU3Mzg3JyxcbiAgICBzZWxlY3REaWZmaWN1bHR5OiAnXHU5MDA5XHU2MkU5XHU5NkJFXHU1RUE2JyxcbiAgICBiZXN0OiAnXHU2NzAwXHU5QUQ4XHU1MjA2JyxcbiAgICBzY29yZTogJ1x1NUY5N1x1NTIwNicsXG4gICAgbWlzdGFrZXM6ICdcdTU5MzFcdThCRUYnLFxuICAgIHVuZG86ICdcdTY0QTRcdTk1MDAnLFxuICAgIGVyYXNlOiAnXHU2NEU2XHU5NjY0JyxcbiAgICBub3RlczogJ1x1N0IxNFx1OEJCMCcsXG4gICAgbm90ZXNPbjogJ1x1NUYwMCcsXG4gICAgbm90ZXNPZmY6ICdcdTUxNzMnLFxuICAgIGhpbnQ6ICdcdTYzRDBcdTc5M0EnLFxuICAgIHBhdXNlZE92ZXJsYXk6ICdcdTVERjJcdTY2ODJcdTUwNUMnLFxuICAgIGxvY2FsQXJlbmE6ICdcdTY3MkNcdTU3MzBcdTYzOTJcdTg4NEMnLFxuICAgIGxiU3VidGl0bGU6ICdcdTY3MkNcdTY3M0FcdTY3MDBcdTlBRDhcdTUyMDZcdThCQjBcdTVGNTUgXHUwMEI3IFx1NjMwOVx1NzNBOVx1NkNENVx1NEUwRVx1OTZCRVx1NUVBNlx1N0I1Qlx1OTAwOScsXG4gICAgYWxsTW9kZXM6ICdcdTUxNjhcdTkwRThcdTczQTlcdTZDRDUnLFxuICAgIGFsbERpZmZpY3VsdGllczogJ1x1NTE2OFx1OTBFOFx1OTZCRVx1NUVBNicsXG4gICAgbGJFbXB0eTogJ1x1OEJFNVx1N0I1Qlx1OTAwOVx1Njc2MVx1NEVGNlx1NEUwQlx1NjY4Mlx1NjVFMFx1OEJCMFx1NUY1NVx1RkYwQ1x1NUI4Q1x1NjIxMFx1NEUwMFx1NUM0MFx1NTM3M1x1NTNFRlx1NzY3Qlx1NEUwQVx1Njk5Q1x1OTk5Nlx1RkYwMScsXG4gICAgZ2FtZVBhdXNlZDogJ1x1NkUzOFx1NjIwRlx1NjY4Mlx1NTA1QycsXG4gICAgcmVzdW1lOiAnXHU3RUU3XHU3RUVEXHU2RTM4XHU2MjBGJyxcbiAgICByZXN0YXJ0UHV6emxlOiAnXHU5MUNEXHU2NUIwXHU1RjAwXHU1OUNCJyxcbiAgICBjaGFuZ2VNb2RlOiAnXHU1MjA3XHU2MzYyXHU3M0E5XHU2Q0Q1JyxcbiAgICBzZXR0aW5nczogJ1x1OEJCRVx1N0Y2RScsXG4gICAgbGFuZ3VhZ2VMYWJlbDogJ1x1NzU0Q1x1OTc2Mlx1OEJFRFx1OEEwMCcsXG4gICAgYmdNdXNpYzogJ1x1ODBDQ1x1NjY2Rlx1OTdGM1x1NEU1MCcsXG4gICAgc2Z4OiAnXHU5N0YzXHU2NTQ4XHU1M0NEXHU5OTg4JyxcbiAgICBhdXRvQ2xlYXJOb3RlczogJ1x1ODFFQVx1NTJBOFx1NkUwNVx1OTY2NFx1N0IxNFx1OEJCMCcsXG4gICAgaGlnaGxpZ2h0U2FtZTogJ1x1OUFEOFx1NEVBRVx1NzZGOFx1NTQwQ1x1NjU3MFx1NUI1NycsXG4gICAgZG9uZTogJ1x1NUI4Q1x1NjIxMCcsXG4gICAgcHV6emxlU29sdmVkOiAnXHU4OUUzXHU4QzFDXHU2MjEwXHU1MjlGXHVGRjAxJyxcbiAgICBtaXN0YWtlTGltaXQ6ICdcdTU5MzFcdThCRUZcdTZCMjFcdTY1NzBcdTVERjJcdThGQkVcdTRFMEFcdTk2NTAnLFxuICAgIGJhc2VQbGFjZW1lbnQ6ICdcdTU3RkFcdTc4NDBcdTRFMEVcdTU4NkJcdTY1NzBcdTVGOTdcdTUyMDYnLFxuICAgIHRpbWVCb251czogJ1x1OTAxRlx1NUVBNlx1NTk1Nlx1NTJCMScsXG4gICAgYWNjdXJhY3lCb251czogJ1x1N0NCRVx1NTFDNlx1NTk1Nlx1NTJCMScsXG4gICAgZGlmZk11bHRpcGxpZXI6ICdcdTk2QkVcdTVFQTZcdTUwMERcdTczODcnLFxuICAgIGZpbmFsU2NvcmU6ICdcdTY3MDBcdTdFQzhcdTVGOTdcdTUyMDYnLFxuICAgIHByb2dyZXNzOiAnXHU1QjhDXHU2MjEwXHU4RkRCXHU1RUE2JyxcbiAgICBzY29yZVNvRmFyOiAnXHU1RjUzXHU1MjREXHU1Rjk3XHU1MjA2JyxcbiAgICBhcmNhZGVOaWNrbmFtZTogJ1x1NzNBOVx1NUJCNlx1NjYzNVx1NzlGMCcsXG4gICAgbmlja25hbWVQbGFjZWhvbGRlcjogJ1x1NzNBOVx1NUJCNiAxJyxcbiAgICBzYXZlOiAnXHU0RkREXHU1QjU4JyxcbiAgICBzYXZlZDogJ1x1NURGMlx1NEZERFx1NUI1OCcsXG4gICAgc2F2ZWRUb0xiOiAnXHU1REYyXHU0RkREXHU1QjU4XHU4MUYzXHU2NzJDXHU1NzMwXHU2MzkyXHU4ODRDXHU2OTlDXHVGRjAxJyxcbiAgICBzZWNvbmRDaGFuY2U6ICdcdTUxOERcdTY3NjVcdTRFMDBcdTZCMjFcdUZGMDgrMSBcdTVCQjlcdTk1MTlcdUZGMDknLFxuICAgIG5ld1B1enpsZTogJ1x1NjVCMFx1NzY4NFx1NEUwMFx1NUM0MCcsXG4gICAgdmlld0xlYWRlcmJvYXJkOiAnXHU2N0U1XHU3NzBCXHU2MzkyXHU4ODRDXHU2OTlDJyxcbiAgICBtYWluTWVudTogJ1x1OEZENFx1NTZERVx1NEUzQlx1ODNEQ1x1NTM1NScsXG4gICAgem9vbUZpdDogJ1x1OTAwMlx1NUU5NCcsXG4gICAgc2FtdXJhaUhpbnQ6ICdcdTYyRDZcdTUyQThcdTVFNzNcdTc5RkIgXHUwMEI3IFx1NzBCOVx1NTFGQiArLy0gXHU3RjI5XHU2NTNFJyxcbiAgICBjdWJlRmFjZXM6IHsgVTogJ1x1OTg3Nlx1OTc2MicsIEw6ICdcdTVERTZcdTk3NjInLCBGOiAnXHU2QjYzXHU5NzYyJywgUjogJ1x1NTNGM1x1OTc2MicsIEI6ICdcdTgwQ0NcdTk3NjInLCBEOiAnXHU1RTk1XHU5NzYyJyB9LFxuICAgIHZhcmlhbnRzOiB7XG4gICAgICBjbGFzc2ljOiB7XG4gICAgICAgIG5hbWU6ICdcdTdFQ0ZcdTUxNzhcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTdFQ0ZcdTUxNzgnLFxuICAgICAgICB0YWdsaW5lOiAnNFx1MDBENzQgXHU4MUYzIDE2XHUwMEQ3MTYgXHU3NkQ4XHU5NzYyJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTZCQ0ZcdTg4NENcdTMwMDFcdTZCQ0ZcdTUyMTdcdTMwMDFcdTZCQ0ZcdTVCQUJcdTUxODVcdTU3NDdcdTUzMDVcdTU0MkJcdTYyNDBcdTY3MDlcdTY1NzBcdTVCNTdcdTRFMTRcdTRFMERcdTkxQ0RcdTU5MERcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnJyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBraWxsZXI6IHtcbiAgICAgICAgbmFtZTogJ1x1Njc0MFx1NjI0Qlx1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1Njc0MFx1NjI0QicsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBcdTg2NUFcdTdFQkZcdTdCM0NcdTVCNTBcdTZDNDJcdTU0OEMnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1x1ODY1QVx1N0VCRlx1N0IzQ1x1NUI1MFx1NTE4NVx1NjU3MFx1NUI1N1x1NEUwRFx1ODBGRFx1OTFDRFx1NTkwRFx1RkYwQ1x1NEUxNFx1NEU0Qlx1NTQ4Q1x1N0I0OVx1NEU4RVx1NURFNlx1NEUwQVx1ODlEMlx1NjNEMFx1NzkzQVx1NjU3MFx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlx1Njc0MFx1NjI0Qlx1NjU3MFx1NzJFQ1x1RkYxQTwvc3Ryb25nPlx1ODY1QVx1N0VCRlx1N0IzQ1x1NTE4NVx1NjU3MFx1NUI1N1x1NEUwRFx1OTFDRFx1NTkwRFx1RkYwQ1x1NEUxNFx1NjAzQlx1NTQ4Q1x1N0I0OVx1NEU4RVx1ODlEMlx1ODQzRFx1NjU3MFx1NUI1Nzwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIGppZ3Nhdzoge1xuICAgICAgICBuYW1lOiAnXHU5NTJGXHU5RjdGXHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU5NTJGXHU5RjdGJyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFx1NEUwRFx1ODlDNFx1NTIxOVx1OEZERVx1OTAxQVx1NUJBQicsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU1M0Q2XHU2RDg4XHU4OUM0XHU1MjE5IDNcdTAwRDczIFx1NUJBQlx1RkYwQ1x1NjUzOVx1NEUzQSA5IFx1NEUyQVx1NEUwRFx1ODlDNFx1NTIxOVx1OEZERVx1OTAxQVx1NzY4NCA5IFx1NjgzQ1x1NTMzQVx1NTdERlx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlx1OTUyRlx1OUY3Rlx1NjU3MFx1NzJFQ1x1RkYxQTwvc3Ryb25nPlx1NkJDRlx1NEUyQVx1N0M5N1x1Njg0Nlx1NUY2OVx1ODI3Mlx1NEUwRFx1ODlDNFx1NTIxOVx1NTMzQVx1NTdERlx1NTc0N1x1NTQyQiAxXHUyMDEzOTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIGNvbnNlY3V0aXZlOiB7XG4gICAgICAgIG5hbWU6ICdcdThGREVcdTdFRURcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdThGREVcdTdFRUQnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgXHU3NkY4XHU5MEJCXHU1REVFIDEgXHU2ODA3XHU4QkIwJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTc2N0RcdTY3NjFcdTY4MDdcdTUxRkFcdTYyNDBcdTY3MDlcdTc2RjhcdTVERUUgMSBcdTc2ODRcdTc2RjhcdTkwQkJcdTY4M0NcdUZGMUJcdTY1RTBcdTY4MDdcdThCQjBcdTUyMTlcdTRFMERcdTgwRkRcdTc2RjhcdTVERUUgMVx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3BhbiBjbGFzcz1cImxlZ2VuZC1zd2F0Y2ggbGVnZW5kLWJhclwiPjwvc3Bhbj5cdTc2N0RcdTY3NjFcdTg4NjhcdTc5M0FcdTc2RjhcdTkwQkJcdTRFMjRcdTY4M0NcdTY1NzBcdTVCNTdcdTc2RjhcdTVERUUgMTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIG5vbmNvbnNlY3V0aXZlOiB7XG4gICAgICAgIG5hbWU6ICdcdTRFMERcdThGREVcdTdFRURcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTRFMERcdThGREVcdTdFRUQnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgXHU3OTgxXHU2QjYyXHU3NkY4XHU5MEJCXHU1REVFIDEnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1x1NEVGQlx1NjEwRlx1NEUwQVx1NEUwQlx1NURFNlx1NTNGM1x1NzZGOFx1OTBCQlx1NzY4NFx1NEUyNFx1NjgzQ1x1NjU3MFx1NUI1N1x1OTBGRFx1Nzk4MVx1NkI2Mlx1NzZGOFx1NURFRSAxXHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+XHU0RTBEXHU4RkRFXHU3RUVEXHU2NTcwXHU3MkVDXHVGRjFBPC9zdHJvbmc+XHU0RUZCXHU2MTBGXHU0RTBBXHU0RTBCXHU1REU2XHU1M0YzXHU3NkY4XHU5MEJCXHU0RTI0XHU2ODNDXHU3Njg0XHU2NTcwXHU1QjU3XHU1NzQ3XHU0RTBEXHU4MEZEXHU3NkY4XHU1REVFIDE8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICB3aW5kb3c6IHtcbiAgICAgICAgbmFtZTogJ1x1N0E5N1x1NTNFM1x1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1N0E5N1x1NTNFMycsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSArIDQgXHU0RTJBXHU5MUNEXHU1M0UwXHU3QTk3XHU1M0UzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTk2NjRcdTY4MDdcdTUxQzZcdTg5QzRcdTUyMTlcdTU5MTZcdUZGMENcdTc2RDhcdTUxODUgNCBcdTRFMkFcdTk2MzRcdTVGNzEgM1x1MDBENzMgXHU3QTk3XHU1M0UzXHU0RTVGXHU1RkM1XHU5ODdCXHU1MzA1XHU1NDJCIDFcdTIwMTM5XHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzcGFuIGNsYXNzPVwibGVnZW5kLXN3YXRjaCBsZWdlbmQtd2luZG93XCI+PC9zcGFuPjQgXHU0RTJBXHU5NjM0XHU1RjcxIDNcdTAwRDczIFx1N0E5N1x1NTNFM1x1NEU1Rlx1NUZDNVx1OTg3Qlx1NTQwNFx1NTQyQiAxXHUyMDEzOTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIHNreXNjcmFwZXI6IHtcbiAgICAgICAgbmFtZTogJ1x1NjQ2OVx1NTkyOVx1Njk3Q1x1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1NjQ2OVx1NTkyOVx1Njk3QycsXG4gICAgICAgIHRhZ2xpbmU6ICc2XHUwMEQ3NiBcdTU5MTZcdTU2RjRcdTUzRUZcdTg5QzFcdTY1NzBcdTYzRDBcdTc5M0EnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1x1NTkxNlx1NTZGNFx1NjU3MFx1NUI1N1x1ODg2OFx1NzkzQVx1NEVDRVx1OEJFNVx1NjVCOVx1NTQxMVx1NjcxQlx1NTNCQlx1ODBGRFx1NzcwQlx1NTIzMFx1NTkxQVx1NUMxMVx1NjgwQlx1NjZGNFx1OUFEOFx1NzY4NFx1MjAxQ1x1Njk3Q1x1NjIzRlx1MjAxRFx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlx1NjQ2OVx1NTkyOVx1Njk3Q1x1NjU3MFx1NzJFQ1x1RkYxQTwvc3Ryb25nPlx1NTkxNlx1NTZGNFx1NjU3MFx1NUI1N1x1NEVFM1x1ODg2OFx1OEJFNVx1NjVCOVx1NTQxMVx1NTNFRlx1ODlDMVx1NzY4NFx1OTAxMlx1NTg5RVx1NjU3MFx1NUI1N1x1NEUyQVx1NjU3MDwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnNlx1MDBENzYnLFxuICAgICAgfSxcbiAgICAgIGFycm93OiB7XG4gICAgICAgIG5hbWU6ICdcdTdCQURcdTU5MzRcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTdCQURcdTU5MzQnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgXHU3QkFEXHU4RUFCXHU2QzQyXHU1NDhDXHU3QjQ5XHU0RThFXHU1NzA2XHU1NzA4JyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTZCQ0ZcdTY1MkZcdTdCQURcdThFQUJcdTdFQ0ZcdThGQzdcdTc2ODRcdTY4M0NcdTVCNTBcdTY1NzBcdTVCNTdcdTRFNEJcdTU0OENcdUZGMENcdTdCNDlcdTRFOEVcdTU3MDZcdTU3MDhcdTY4M0NcdTUxODVcdTc2ODRcdTY1NzBcdTVCNTdcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5cdTdCQURcdTU5MzRcdTY1NzBcdTcyRUNcdUZGMUE8L3N0cm9uZz5cdTdCQURcdThFQUJcdTYyNDBcdTdFQ0ZcdTY4M0NcdTVCNTBcdTc2ODRcdTY1NzBcdTVCNTdcdTRFNEJcdTU0OENcdTdCNDlcdTRFOEVcdTU3MDZcdTU3MDhcdTUxODVcdTY1NzBcdTVCNTc8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBkaWFnb25hbDoge1xuICAgICAgICBuYW1lOiAnXHU1QkY5XHU4OUQyXHU3RUJGXHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU1QkY5XHU4OUQyXHU3RUJGJyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5ICsgXHU0RTI0XHU2NzYxXHU0RTNCXHU1QkY5XHU4OUQyXHU3RUJGJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTRFMjRcdTY3NjEgWCBcdTVGNjJcdTRFM0JcdTVCRjlcdTg5RDJcdTdFQkZcdTU0MENcdTY4MzdcdTVGQzVcdTk4N0JcdTUzMDVcdTU0MkJcdTY1NzBcdTVCNTcgMVx1MjAxMzlcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5cdTVCRjlcdTg5RDJcdTdFQkZcdTY1NzBcdTcyRUNcdUZGMUE8L3N0cm9uZz5cdTRFMjRcdTY3NjFcdTk2MzRcdTVGNzFcdTVCRjlcdTg5RDJcdTdFQkZcdTU0MENcdTY4MzdcdTUzMDVcdTU0MkIgMVx1MjAxMzk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBvZGRldmVuOiB7XG4gICAgICAgIG5hbWU6ICdcdTU5NDdcdTUwNzZcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTU5NDdcdTUwNzYnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgXHU1OTQ3XHU1MDc2XHU1RjYyXHU3MkI2XHU2ODA3XHU4QkIwJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTU3MDZcdTVGNjJcdTY4M0NcdTU4NkJcdTU5NDdcdTY1NzBcdUZGMDgxLDMsNSw3LDlcdUZGMDlcdUZGMENcdTY1QjlcdTVGNjJcdTY4M0NcdTU4NkJcdTUwNzZcdTY1NzBcdUZGMDgyLDQsNiw4XHVGRjA5XHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzcGFuIGNsYXNzPVwibGVnZW5kLXN3YXRjaCBsZWdlbmQtY2lyY2xlXCI+PC9zcGFuPlx1NTk0N1x1NjU3MCAoMSwzLDUsNyw5KTwvc3Bhbj48c3Bhbj48c3BhbiBjbGFzcz1cImxlZ2VuZC1zd2F0Y2ggbGVnZW5kLXNxdWFyZVwiPjwvc3Bhbj5cdTUwNzZcdTY1NzAgKDIsNCw2LDgpPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgc2FtdXJhaToge1xuICAgICAgICBuYW1lOiAnXHU4RkRFXHU0RjUzXHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU4RkRFXHU0RjUzJyxcbiAgICAgICAgdGFnbGluZTogJzUgXHU0RTJBIDlcdTAwRDc5IFx1NTM0MVx1NUI1N1x1OTFDRFx1NTNFMFx1NzZEOFx1OTc2MicsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU0RTk0XHU0RTJBIDlcdTAwRDc5IFx1NzZEOFx1OTc2Mlx1NTcyOFx1NTZEQlx1ODlEMlx1NTE3MVx1NEVBQiAzXHUwMEQ3MyBcdTVCQUJcdUZGMENcdTkxQ0RcdTUzRTBcdTUzM0FcdTU0MENcdTY1RjZcdTUzRDdcdTRFMjRcdTc2RDhcdTdFQTZcdTY3NUZcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5cdThGREVcdTRGNTNcdTY1NzBcdTcyRUNcdUZGMUE8L3N0cm9uZz41IFx1NzZEOFx1ODA1NFx1NTJBOCBcdTAwQjcgXHU2MkQ2XHU1MkE4XHU1RTczXHU3OUZCXHVGRjBDXHU3MEI5XHU1MUZCICsvLSBcdTdGMjlcdTY1M0U8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzVcdTAwRDc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgY3ViZW5ldDoge1xuICAgICAgICBuYW1lOiAnXHU3QUNCXHU0RjUzXHU1QzU1XHU1RjAwXHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU3QUNCXHU0RjUzJyxcbiAgICAgICAgdGFnbGluZTogJzYgXHU5NzYyXHU3QUNCXHU2NUI5XHU0RjUzXHU1QzU1XHU1RjAwXHU1NkZFJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTZCQ0ZcdTRFMkEgM1x1MDBENzMgXHU5NzYyXHU1NDJCIDFcdTIwMTM5XHVGRjBDXHU4ODRDXHU1MjE3XHU2Q0JGXHU2Mjk4XHU1M0UwXHU4RkI5XHU4REU4XHU3NkY4XHU5MEJCXHU5NzYyXHU1RUY2XHU0RjM4XHU0RTE0XHU0RTBEXHU5MUNEXHU1OTBEXHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+XHU3QUNCXHU0RjUzXHU1QzU1XHU1RjAwXHU2NTcwXHU3MkVDXHVGRjFBPC9zdHJvbmc+XHU2QkNGXHU5NzYyXHU1NDJCIDFcdTIwMTM5IFx1MDBCNyBcdTU0MENcdTgyNzJcdTU5MTZcdThGQjlcdTU3MjhcdTRFMDlcdTdFRjRcdTdBN0FcdTk1RjRcdTYyOThcdTUzRTBcdTc2RjhcdThGREU8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzZcdTAwRDczXHUwMEQ3MycsXG4gICAgICB9LFxuICAgIH0sXG4gICAgc2l6ZXM6IHtcbiAgICAgIDQ6IHsgbGFiZWw6ICc0XHUwMEQ3NCBcdThGRjdcdTRGNjAnLCBzdWI6ICcyXHUwMEQ3MiBcdTVCQUIgXHUwMEI3IFx1NjU3MFx1NUI1NyAxIFx1MjAxMyA0JyB9LFxuICAgICAgNjogeyBsYWJlbDogJzZcdTAwRDc2IFx1OTAxRlx1ODlFMycsIHN1YjogJzJcdTAwRDczIFx1NUJBQiBcdTAwQjcgXHU2NTcwXHU1QjU3IDEgXHUyMDEzIDYnIH0sXG4gICAgICA5OiB7IGxhYmVsOiAnOVx1MDBENzkgXHU2ODA3XHU1MUM2Jywgc3ViOiAnM1x1MDBENzMgXHU1QkFCIFx1MDBCNyBcdTY1NzBcdTVCNTcgMSBcdTIwMTMgOScgfSxcbiAgICAgIDEyOiB7IGxhYmVsOiAnMTJcdTAwRDcxMiBcdThGREJcdTk2MzYnLCBzdWI6ICczXHUwMEQ3NCBcdTVCQUIgXHUwMEI3IDFcdTIwMTM5LCBBXHUyMDEzQycgfSxcbiAgICAgIDE2OiB7IGxhYmVsOiAnMTZcdTAwRDcxNiBcdTU5MjdcdTVFMDgnLCBzdWI6ICc0XHUwMEQ3NCBcdTVCQUIgXHUwMEI3IDFcdTIwMTM5LCBBXHUyMDEzRycgfSxcbiAgICB9LFxuICAgIGRpZmZpY3VsdGllczoge1xuICAgICAgZWFzeTogeyBuYW1lOiAnXHU3QjgwXHU1MzU1JywgdGFnbGluZTogJ1x1OEY3Qlx1Njc3RVx1NjNBOFx1NzQwNiBcdTAwQjcgXHU2M0QwXHU3OTNBXHU1MTQ1XHU4REIzJywgcG9pbnRzQmFkZ2U6ICcxXHUwMEQ3IFx1NzlFRlx1NTIwNicgfSxcbiAgICAgIG1lZGl1bTogeyBuYW1lOiAnXHU0RTJEXHU3QjQ5JywgdGFnbGluZTogJ1x1NTc0N1x1ODg2MVx1NjMxMVx1NjIxOCBcdTAwQjcgMlx1MDBENyBcdTc5RUZcdTUyMDYnLCBwb2ludHNCYWRnZTogJzJcdTAwRDcgXHU3OUVGXHU1MjA2JyB9LFxuICAgICAgaGFyZDogeyBuYW1lOiAnXHU1NkYwXHU5NkJFJywgdGFnbGluZTogJ1x1NkRGMVx1NUVBNlx1NkYxNFx1N0VDRSBcdTAwQjcgM1x1MDBENyBcdTc5RUZcdTUyMDYnLCBwb2ludHNCYWRnZTogJzNcdTAwRDcgXHU3OUVGXHU1MjA2JyB9LFxuICAgIH0sXG4gIH0sXG59O1xuXG5leHBvcnQgZnVuY3Rpb24gZ2V0QnVuZGxlKGxhbmc6IExhbmd1YWdlKTogVHJhbnNsYXRpb25CdW5kbGUge1xuICByZXR1cm4gVFJBTlNMQVRJT05TW2xhbmddID8/IFRSQU5TTEFUSU9OUy5lbjtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZvcm1hdFZhcmlhbnRNb2RlVGFnKFxuICBsYW5nOiBMYW5ndWFnZSxcbiAgdmFyaWFudDogVmFyaWFudElkLFxuICBzaXplOiBHcmlkU2l6ZVxuKTogc3RyaW5nIHtcbiAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcbiAgY29uc3QgdiA9IGIudmFyaWFudHNbdmFyaWFudF07XG4gIGlmICh2YXJpYW50ID09PSAnY2xhc3NpYycpIHtcbiAgICByZXR1cm4gYCR7di5zaG9ydE5hbWV9ICR7c2l6ZX1cdTAwRDcke3NpemV9YDtcbiAgfVxuICByZXR1cm4gYCR7di5zaG9ydE5hbWV9ICR7di5zaXplVGFnfWA7XG59XG4iLCAiaW1wb3J0IHsgUHV6emxlRGF0YSB9IGZyb20gJy4uL3R5cGVzJztcblxuLyoqIDQgb3ZlcmxhcHBpbmcgM3gzIGlubmVyIHdpbmRvd3MgZm9yIFdpbmRvdyAoSHlwZXIpIFN1ZG9rdSAqL1xuZXhwb3J0IGNvbnN0IFdJTkRPV19CT1hFUzogQXJyYXk8eyByMDogbnVtYmVyOyBjMDogbnVtYmVyIH0+ID0gW1xuICB7IHIwOiAxLCBjMDogMSB9LFxuICB7IHIwOiAxLCBjMDogNSB9LFxuICB7IHIwOiA1LCBjMDogMSB9LFxuICB7IHIwOiA1LCBjMDogNSB9LFxuXTtcblxuLyoqIDUgb3ZlcmxhcHBpbmcgOXg5IHN1YmdyaWRzIGZvciBTYW11cmFpIFN1ZG9rdSBvbiBhIDIxeDIxIGNvb3JkaW5hdGUgc3BhY2UgKi9cbmV4cG9ydCBjb25zdCBTQU1VUkFJX1NVQkdSSURTOiBBcnJheTx7IGlkOiBudW1iZXI7IHIwOiBudW1iZXI7IGMwOiBudW1iZXIgfT4gPSBbXG4gIHsgaWQ6IDAsIHIwOiAwLCBjMDogMCB9LCAgIC8vIFRvcC1MZWZ0XG4gIHsgaWQ6IDEsIHIwOiAwLCBjMDogMTIgfSwgIC8vIFRvcC1SaWdodFxuICB7IGlkOiAyLCByMDogNiwgYzA6IDYgfSwgICAvLyBDZW50ZXJcbiAgeyBpZDogMywgcjA6IDEyLCBjMDogMCB9LCAgLy8gQm90dG9tLUxlZnRcbiAgeyBpZDogNCwgcjA6IDEyLCBjMDogMTIgfSwgLy8gQm90dG9tLVJpZ2h0XG5dO1xuXG5leHBvcnQgdHlwZSBDdWJlRmFjZUlkID0gJ1UnIHwgJ0wnIHwgJ0YnIHwgJ1InIHwgJ0InIHwgJ0QnO1xuXG5leHBvcnQgaW50ZXJmYWNlIEN1YmVGYWNlRGVmIHtcbiAgaWQ6IEN1YmVGYWNlSWQ7XG4gIHIwOiBudW1iZXI7XG4gIGMwOiBudW1iZXI7XG59XG5cbi8qKiA2IGZhY2VzIG9mIGFuIHVuZm9sZGVkIDN4My1wZXItZmFjZSBjdWJlIG5ldCBvbiBhIDl4MTIgZ3JpZCAqL1xuZXhwb3J0IGNvbnN0IENVQkVfRkFDRVM6IEN1YmVGYWNlRGVmW10gPSBbXG4gIHsgaWQ6ICdVJywgcjA6IDAsIGMwOiAzIH0sXG4gIHsgaWQ6ICdMJywgcjA6IDMsIGMwOiAwIH0sXG4gIHsgaWQ6ICdGJywgcjA6IDMsIGMwOiAzIH0sXG4gIHsgaWQ6ICdSJywgcjA6IDMsIGMwOiA2IH0sXG4gIHsgaWQ6ICdCJywgcjA6IDMsIGMwOiA5IH0sXG4gIHsgaWQ6ICdEJywgcjA6IDYsIGMwOiAzIH0sXG5dO1xuXG5leHBvcnQgZnVuY3Rpb24gaXNBY3RpdmVDZWxsKHB1enpsZTogUHV6emxlRGF0YSwgcjogbnVtYmVyLCBjOiBudW1iZXIpOiBib29sZWFuIHtcbiAgaWYgKHIgPCAwIHx8IHIgPj0gcHV6emxlLnJvd3MgfHwgYyA8IDAgfHwgYyA+PSBwdXp6bGUuY29scykgcmV0dXJuIGZhbHNlO1xuICBpZiAoIXB1enpsZS5hY3RpdmVNYXNrKSByZXR1cm4gdHJ1ZTtcbiAgcmV0dXJuIHB1enpsZS5hY3RpdmVNYXNrW3JdW2NdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gYnVpbGRTYW11cmFpQWN0aXZlTWFzaygpOiBib29sZWFuW11bXSB7XG4gIGNvbnN0IG1hc2sgPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiAyMSB9LCAoKSA9PiBuZXcgQXJyYXk8Ym9vbGVhbj4oMjEpLmZpbGwoZmFsc2UpKTtcbiAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgZm9yIChsZXQgciA9IHNnLnIwOyByIDwgc2cucjAgKyA5OyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSBzZy5jMDsgYyA8IHNnLmMwICsgOTsgYysrKSB7XG4gICAgICAgIG1hc2tbcl1bY10gPSB0cnVlO1xuICAgICAgfVxuICAgIH1cbiAgfVxuICByZXR1cm4gbWFzaztcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGJ1aWxkQ3ViZU5ldEFjdGl2ZU1hc2soKTogYm9vbGVhbltdW10ge1xuICBjb25zdCBtYXNrID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogOSB9LCAoKSA9PiBuZXcgQXJyYXk8Ym9vbGVhbj4oMTIpLmZpbGwoZmFsc2UpKTtcbiAgZm9yIChjb25zdCBmIG9mIENVQkVfRkFDRVMpIHtcbiAgICBmb3IgKGxldCByID0gZi5yMDsgciA8IGYucjAgKyAzOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSBmLmMwOyBjIDwgZi5jMCArIDM7IGMrKykge1xuICAgICAgICBtYXNrW3JdW2NdID0gdHJ1ZTtcbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgcmV0dXJuIG1hc2s7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBpc1NhbXVyYWlPdmVybGFwQ2VsbChyOiBudW1iZXIsIGM6IG51bWJlcik6IGJvb2xlYW4ge1xuICBsZXQgY291bnQgPSAwO1xuICBmb3IgKGNvbnN0IHNnIG9mIFNBTVVSQUlfU1VCR1JJRFMpIHtcbiAgICBpZiAociA+PSBzZy5yMCAmJiByIDwgc2cucjAgKyA5ICYmIGMgPj0gc2cuYzAgJiYgYyA8IHNnLmMwICsgOSkgY291bnQrKztcbiAgfVxuICByZXR1cm4gY291bnQgPiAxO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2V0V2luZG93SW5kZXgocjogbnVtYmVyLCBjOiBudW1iZXIpOiBudW1iZXIge1xuICBmb3IgKGxldCBpID0gMDsgaSA8IFdJTkRPV19CT1hFUy5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IHcgPSBXSU5ET1dfQk9YRVNbaV07XG4gICAgaWYgKHIgPj0gdy5yMCAmJiByIDwgdy5yMCArIDMgJiYgYyA+PSB3LmMwICYmIGMgPCB3LmMwICsgMykge1xuICAgICAgcmV0dXJuIGk7XG4gICAgfVxuICB9XG4gIHJldHVybiAtMTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldEN1YmVGYWNlQXQocjogbnVtYmVyLCBjOiBudW1iZXIpOiBDdWJlRmFjZURlZiB8IG51bGwge1xuICBmb3IgKGNvbnN0IGYgb2YgQ1VCRV9GQUNFUykge1xuICAgIGlmIChyID49IGYucjAgJiYgciA8IGYucjAgKyAzICYmIGMgPj0gZi5jMCAmJiBjIDwgZi5jMCArIDMpIHtcbiAgICAgIHJldHVybiBmO1xuICAgIH1cbiAgfVxuICByZXR1cm4gbnVsbDtcbn1cblxuLyoqXG4gKiBBIDNEIGN1YmUgcmluZyBzbGljZSBpcyBhbiBvcmRlcmVkIGN5Y2xlIG9mIDQgZmFjZS1zZWdtZW50cyAoZWFjaCAzIGNlbGxzKS5cbiAqIEFkamFjZW50IHNlZ21lbnRzIGluIHRoZSBjeWNsZSBzaGFyZSBhIGZvbGRlZCBjdWJlIGVkZ2UgYW5kIGNhbm5vdCByZXBlYXQgZGlnaXRzLlxuICovXG5leHBvcnQgaW50ZXJmYWNlIEN1YmVSaW5nU2xpY2Uge1xuICBpZDogc3RyaW5nO1xuICAvKiogNCBzZWdtZW50cyBpbiBjeWNsaWMgb3JkZXIgYXJvdW5kIHRoZSBjdWJlLCBlYWNoIGNvbnRhaW5pbmcgMyBbciwgY10gY2VsbHMgKi9cbiAgc2VnbWVudHM6IEFycmF5PEFycmF5PFtudW1iZXIsIG51bWJlcl0+Pjtcbn1cblxubGV0IGNhY2hlZEN1YmVSaW5nczogQ3ViZVJpbmdTbGljZVtdIHwgbnVsbCA9IG51bGw7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZXRDdWJlUmluZ3MoKTogQ3ViZVJpbmdTbGljZVtdIHtcbiAgaWYgKGNhY2hlZEN1YmVSaW5ncykgcmV0dXJuIGNhY2hlZEN1YmVSaW5ncztcbiAgY29uc3QgcmluZ3M6IEN1YmVSaW5nU2xpY2VbXSA9IFtdO1xuXG4gIC8vIDEuIEVxdWF0b3JpYWwgcmluZ3MgKEwgLT4gRiAtPiBSIC0+IEIpLCBrID0gMCwxLDJcbiAgZm9yIChsZXQgayA9IDA7IGsgPCAzOyBrKyspIHtcbiAgICByaW5ncy5wdXNoKHtcbiAgICAgIGlkOiBgZXEtJHtrfWAsXG4gICAgICBzZWdtZW50czogW1xuICAgICAgICBbWzMgKyBrLCAwXSwgWzMgKyBrLCAxXSwgWzMgKyBrLCAyXV0sICAgICAvLyBMIHJvdyBrXG4gICAgICAgIFtbMyArIGssIDNdLCBbMyArIGssIDRdLCBbMyArIGssIDVdXSwgICAgIC8vIEYgcm93IGtcbiAgICAgICAgW1szICsgaywgNl0sIFszICsgaywgN10sIFszICsgaywgOF1dLCAgICAgLy8gUiByb3cga1xuICAgICAgICBbWzMgKyBrLCA5XSwgWzMgKyBrLCAxMF0sIFszICsgaywgMTFdXSwgICAvLyBCIHJvdyBrXG4gICAgICBdLFxuICAgIH0pO1xuICB9XG5cbiAgLy8gMi4gRnJvbnQtQmFjayBtZXJpZGlhbiByaW5ncyAoVSAtPiBGIC0+IEQgLT4gQiksIGsgPSAwLDEsMlxuICBmb3IgKGxldCBrID0gMDsgayA8IDM7IGsrKykge1xuICAgIGNvbnN0IGJrID0gMiAtIGs7XG4gICAgcmluZ3MucHVzaCh7XG4gICAgICBpZDogYGZiLSR7a31gLFxuICAgICAgc2VnbWVudHM6IFtcbiAgICAgICAgW1swLCAzICsga10sIFsxLCAzICsga10sIFsyLCAzICsga11dLCAgICAgICAvLyBVIGNvbCBrXG4gICAgICAgIFtbMywgMyArIGtdLCBbNCwgMyArIGtdLCBbNSwgMyArIGtdXSwgICAgICAgLy8gRiBjb2wga1xuICAgICAgICBbWzYsIDMgKyBrXSwgWzcsIDMgKyBrXSwgWzgsIDMgKyBrXV0sICAgICAgIC8vIEQgY29sIGtcbiAgICAgICAgW1s1LCA5ICsgYmtdLCBbNCwgOSArIGJrXSwgWzMsIDkgKyBia11dLCAgICAvLyBCIGNvbCAyLWsgKGJvdHRvbSB0byB0b3ApXG4gICAgICBdLFxuICAgIH0pO1xuICB9XG5cbiAgLy8gMy4gTGVmdC1SaWdodCBtZXJpZGlhbiByaW5ncyAoVSAtPiBSIC0+IEQgLT4gTCksIGsgPSAwLDEsMlxuICBmb3IgKGxldCBrID0gMDsgayA8IDM7IGsrKykge1xuICAgIGNvbnN0IHJrID0gMiAtIGs7XG4gICAgcmluZ3MucHVzaCh7XG4gICAgICBpZDogYGxyLSR7a31gLFxuICAgICAgc2VnbWVudHM6IFtcbiAgICAgICAgW1trLCAzXSwgW2ssIDRdLCBbaywgNV1dLCAgICAgICAgICAgICAgICAgICAvLyBVIHJvdyBrXG4gICAgICAgIFtbMywgNiArIHJrXSwgWzQsIDYgKyBya10sIFs1LCA2ICsgcmtdXSwgICAgLy8gUiBjb2wgMi1rXG4gICAgICAgIFtbNiArIHJrLCA1XSwgWzYgKyByaywgNF0sIFs2ICsgcmssIDNdXSwgICAgLy8gRCByb3cgMi1rXG4gICAgICAgIFtbNSwga10sIFs0LCBrXSwgWzMsIGtdXSwgICAgICAgICAgICAgICAgICAgLy8gTCBjb2wga1xuICAgICAgXSxcbiAgICB9KTtcbiAgfVxuXG4gIGNhY2hlZEN1YmVSaW5ncyA9IHJpbmdzO1xuICByZXR1cm4gcmluZ3M7XG59XG5cbi8qKlxuICogUHJlY29tcHV0ZWQgcGVlciBtYXAgZm9yIHRoZSA1NCBjZWxscyBvZiB0aGUgM3gzLXBlci1mYWNlIEN1YmUgTmV0LlxuICogRXZlcnkgY2VsbCBoYXMgZXhhY3RseSAyMCBwZWVyczogOCBvbiBpdHMgb3duIDN4MyBmYWNlICsgNiBvbiBlYWNoIG9mIGl0cyAyIHdyYXBwaW5nIHJpbmdzXG4gKiAodGhlIDIgYWRqYWNlbnQgZmFjZXMgYWxvbmcgZWFjaCByaW5nKS5cbiAqL1xubGV0IGNhY2hlZEN1YmVQZWVyczogTWFwPHN0cmluZywgQXJyYXk8W251bWJlciwgbnVtYmVyXT4+IHwgbnVsbCA9IG51bGw7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZXRDdWJlTmV0UGVlcnMocjogbnVtYmVyLCBjOiBudW1iZXIpOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiB7XG4gIGlmICghY2FjaGVkQ3ViZVBlZXJzKSB7XG4gICAgY2FjaGVkQ3ViZVBlZXJzID0gbmV3IE1hcCgpO1xuICAgIGNvbnN0IHJpbmdzID0gZ2V0Q3ViZVJpbmdzKCk7XG4gICAgZm9yIChjb25zdCBmYWNlIG9mIENVQkVfRkFDRVMpIHtcbiAgICAgIGZvciAobGV0IHJyID0gZmFjZS5yMDsgcnIgPCBmYWNlLnIwICsgMzsgcnIrKykge1xuICAgICAgICBmb3IgKGxldCBjYyA9IGZhY2UuYzA7IGNjIDwgZmFjZS5jMCArIDM7IGNjKyspIHtcbiAgICAgICAgICBjb25zdCBwZWVyU2V0ID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gICAgICAgICAgLy8gU2FtZSAzeDMgZmFjZVxuICAgICAgICAgIGZvciAobGV0IGZyID0gZmFjZS5yMDsgZnIgPCBmYWNlLnIwICsgMzsgZnIrKykge1xuICAgICAgICAgICAgZm9yIChsZXQgZmMgPSBmYWNlLmMwOyBmYyA8IGZhY2UuYzAgKyAzOyBmYysrKSB7XG4gICAgICAgICAgICAgIGlmIChmciAhPT0gcnIgfHwgZmMgIT09IGNjKSBwZWVyU2V0LmFkZChgJHtmcn0sJHtmY31gKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9XG4gICAgICAgICAgLy8gQWRqYWNlbnQgc2VnbWVudHMgb24gZWFjaCByaW5nIGNvbnRhaW5pbmcgKHJyLCBjYylcbiAgICAgICAgICBmb3IgKGNvbnN0IHJpbmcgb2YgcmluZ3MpIHtcbiAgICAgICAgICAgIGNvbnN0IHNlZ0lkeCA9IHJpbmcuc2VnbWVudHMuZmluZEluZGV4KChzZWcpID0+XG4gICAgICAgICAgICAgIHNlZy5zb21lKChbc3IsIHNjXSkgPT4gc3IgPT09IHJyICYmIHNjID09PSBjYylcbiAgICAgICAgICAgICk7XG4gICAgICAgICAgICBpZiAoc2VnSWR4ICE9PSAtMSkge1xuICAgICAgICAgICAgICBjb25zdCBwcmV2U2VnID0gcmluZy5zZWdtZW50c1soc2VnSWR4ICsgMykgJSA0XTtcbiAgICAgICAgICAgICAgY29uc3QgbmV4dFNlZyA9IHJpbmcuc2VnbWVudHNbKHNlZ0lkeCArIDEpICUgNF07XG4gICAgICAgICAgICAgIGZvciAoY29uc3QgW3ByLCBwY10gb2YgcHJldlNlZykgcGVlclNldC5hZGQoYCR7cHJ9LCR7cGN9YCk7XG4gICAgICAgICAgICAgIGZvciAoY29uc3QgW25yLCBuY10gb2YgbmV4dFNlZykgcGVlclNldC5hZGQoYCR7bnJ9LCR7bmN9YCk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfVxuICAgICAgICAgIGNvbnN0IGFycjogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgICAgICBwZWVyU2V0LmZvckVhY2goKGtleSkgPT4ge1xuICAgICAgICAgICAgY29uc3QgW3ByLCBwY10gPSBrZXkuc3BsaXQoJywnKS5tYXAoTnVtYmVyKTtcbiAgICAgICAgICAgIGFyci5wdXNoKFtwciwgcGNdKTtcbiAgICAgICAgICB9KTtcbiAgICAgICAgICBjYWNoZWRDdWJlUGVlcnMuc2V0KGAke3JyfSwke2NjfWAsIGFycik7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgcmV0dXJuIGNhY2hlZEN1YmVQZWVycy5nZXQoYCR7cn0sJHtjfWApID8/IFtdO1xufVxuXG4vKipcbiAqIFJldHVybnMgYWxsIGNvbnN0cmFpbnQgcGVlciBjZWxscyBvZiAociwgYykgZm9yIGFueSBTdWRva3UgdmFyaWFudC5cbiAqIFVzZWQgY29uc2lzdGVudGx5IGJ5IGJvYXJkIGhpZ2hsaWdodGluZywgYXV0by1jbGVhciBub3RlcywgYW5kIHZhbGlkYXRpb24uXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBnZXRQZWVycyhcbiAgcHV6emxlOiBQdXp6bGVEYXRhLFxuICByOiBudW1iZXIsXG4gIGM6IG51bWJlclxuKTogQXJyYXk8W251bWJlciwgbnVtYmVyXT4ge1xuICBpZiAoIWlzQWN0aXZlQ2VsbChwdXp6bGUsIHIsIGMpKSByZXR1cm4gW107XG5cbiAgaWYgKHB1enpsZS52YXJpYW50ID09PSAnY3ViZW5ldCcpIHtcbiAgICByZXR1cm4gZ2V0Q3ViZU5ldFBlZXJzKHIsIGMpO1xuICB9XG5cbiAgY29uc3QgcGVlclNldCA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBjb25zdCBhZGQgPSAocnI6IG51bWJlciwgY2M6IG51bWJlcikgPT4ge1xuICAgIGlmIChyciA9PT0gciAmJiBjYyA9PT0gYykgcmV0dXJuO1xuICAgIHBlZXJTZXQuYWRkKGAke3JyfSwke2NjfWApO1xuICB9O1xuXG4gIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgICBpZiAociA+PSBzZy5yMCAmJiByIDwgc2cucjAgKyA5ICYmIGMgPj0gc2cuYzAgJiYgYyA8IHNnLmMwICsgOSkge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDk7IGkrKykge1xuICAgICAgICAgIGFkZChyLCBzZy5jMCArIGkpO1xuICAgICAgICAgIGFkZChzZy5yMCArIGksIGMpO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGJyMCA9IHNnLnIwICsgTWF0aC5mbG9vcigociAtIHNnLnIwKSAvIDMpICogMztcbiAgICAgICAgY29uc3QgYmMwID0gc2cuYzAgKyBNYXRoLmZsb29yKChjIC0gc2cuYzApIC8gMykgKiAzO1xuICAgICAgICBmb3IgKGxldCByciA9IGJyMDsgcnIgPCBicjAgKyAzOyBycisrKSB7XG4gICAgICAgICAgZm9yIChsZXQgY2MgPSBiYzA7IGNjIDwgYmMwICsgMzsgY2MrKykgYWRkKHJyLCBjYyk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH0gZWxzZSB7XG4gICAgY29uc3QgeyBzaXplLCBib3hSb3dzLCBib3hDb2xzLCB2YXJpYW50IH0gPSBwdXp6bGU7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBzaXplOyBpKyspIHtcbiAgICAgIGFkZChyLCBpKTtcbiAgICAgIGFkZChpLCBjKTtcbiAgICB9XG5cbiAgICBpZiAodmFyaWFudCA9PT0gJ2ppZ3NhdycgJiYgcHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgY29uc3QgcmVnID0gcHV6emxlLnJlZ2lvbk1hcFtyXVtjXTtcbiAgICAgIGZvciAobGV0IHJyID0gMDsgcnIgPCBzaXplOyBycisrKSB7XG4gICAgICAgIGZvciAobGV0IGNjID0gMDsgY2MgPCBzaXplOyBjYysrKSB7XG4gICAgICAgICAgaWYgKHB1enpsZS5yZWdpb25NYXBbcnJdW2NjXSA9PT0gcmVnKSBhZGQocnIsIGNjKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICBjb25zdCBicjAgPSBNYXRoLmZsb29yKHIgLyBib3hSb3dzKSAqIGJveFJvd3M7XG4gICAgICBjb25zdCBiYzAgPSBNYXRoLmZsb29yKGMgLyBib3hDb2xzKSAqIGJveENvbHM7XG4gICAgICBmb3IgKGxldCByciA9IGJyMDsgcnIgPCBicjAgKyBib3hSb3dzOyBycisrKSB7XG4gICAgICAgIGZvciAobGV0IGNjID0gYmMwOyBjYyA8IGJjMCArIGJveENvbHM7IGNjKyspIGFkZChyciwgY2MpO1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh2YXJpYW50ID09PSAnZGlhZ29uYWwnKSB7XG4gICAgICBpZiAociA9PT0gYykge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHNpemU7IGkrKykgYWRkKGksIGkpO1xuICAgICAgfVxuICAgICAgaWYgKHIgKyBjID09PSBzaXplIC0gMSkge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHNpemU7IGkrKykgYWRkKGksIHNpemUgLSAxIC0gaSk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKHZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgICBjb25zdCB3SWR4ID0gZ2V0V2luZG93SW5kZXgociwgYyk7XG4gICAgICBpZiAod0lkeCAhPT0gLTEpIHtcbiAgICAgICAgY29uc3QgdyA9IFdJTkRPV19CT1hFU1t3SWR4XTtcbiAgICAgICAgZm9yIChsZXQgcnIgPSB3LnIwOyByciA8IHcucjAgKyAzOyBycisrKSB7XG4gICAgICAgICAgZm9yIChsZXQgY2MgPSB3LmMwOyBjYyA8IHcuYzAgKyAzOyBjYysrKSBhZGQocnIsIGNjKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh2YXJpYW50ID09PSAna2lsbGVyJyAmJiBwdXp6bGUuY2FnZXMpIHtcbiAgICAgIGNvbnN0IGNhZ2UgPSBwdXp6bGUuY2FnZXMuZmluZCgoY2cpID0+XG4gICAgICAgIGNnLmNlbGxzLnNvbWUoKFtjciwgY2NdKSA9PiBjciA9PT0gciAmJiBjYyA9PT0gYylcbiAgICAgICk7XG4gICAgICBpZiAoY2FnZSkge1xuICAgICAgICBmb3IgKGNvbnN0IFtjciwgY2NdIG9mIGNhZ2UuY2VsbHMpIGFkZChjciwgY2MpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGNvbnN0IG91dDogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgcGVlclNldC5mb3JFYWNoKChrZXkpID0+IHtcbiAgICBjb25zdCBbcHIsIHBjXSA9IGtleS5zcGxpdCgnLCcpLm1hcChOdW1iZXIpO1xuICAgIG91dC5wdXNoKFtwciwgcGNdKTtcbiAgfSk7XG4gIHJldHVybiBvdXQ7XG59XG5cbi8qKlxuICogQ3VyYXRlZCA5eDkgSmlnc2F3IChJcnJlZ3VsYXIpIHJlZ2lvbiB0ZW1wbGF0ZXMuXG4gKiBFYWNoIHRlbXBsYXRlIGhhcyA5IG9ydGhvZ29uYWxseSBjb25uZWN0ZWQgcmVnaW9ucyBvZiBleGFjdGx5IDkgY2VsbHMgZWFjaCxcbiAqIGFuZCBpcyByYW5kb21seSByb3RhdGVkL2ZsaXBwZWQvcmVsYWJlbGVkIG9uIGV2ZXJ5IHB1enpsZSBnZW5lcmF0aW9uLlxuICovXG5leHBvcnQgY29uc3QgSklHU0FXX1RFTVBMQVRFUzogbnVtYmVyW11bXVtdID0gW1xuICAvLyBUZW1wbGF0ZSAwOiBTd2VlcGluZyBzdGVwcGVkIHdhdmVzXG4gIFtcbiAgICBbMCwgMCwgMCwgMCwgMSwgMSwgMSwgMiwgMl0sXG4gICAgWzAsIDAsIDAsIDEsIDEsIDEsIDIsIDIsIDJdLFxuICAgIFswLCAwLCAzLCAxLCAxLCAyLCAyLCAyLCA1XSxcbiAgICBbMywgMywgMywgMSwgNCwgNCwgMiwgNSwgNV0sXG4gICAgWzMsIDMsIDMsIDQsIDQsIDQsIDUsIDUsIDVdLFxuICAgIFszLCAzLCA2LCA0LCA0LCA3LCA1LCA1LCA1XSxcbiAgICBbNiwgNiwgNiwgNCwgNCwgNywgNywgOCwgOF0sXG4gICAgWzYsIDYsIDYsIDcsIDcsIDcsIDgsIDgsIDhdLFxuICAgIFs2LCA2LCA3LCA3LCA3LCA4LCA4LCA4LCA4XSxcbiAgXSxcbiAgLy8gVGVtcGxhdGUgMTogUGlud2hlZWwgc3ltbWV0cnlcbiAgW1xuICAgIFswLCAwLCAwLCAwLCAwLCAxLCAxLCAxLCAxXSxcbiAgICBbMCwgMCwgMiwgMiwgMCwgMSwgMSwgMSwgMV0sXG4gICAgWzAsIDIsIDIsIDIsIDIsIDIsIDEsIDMsIDNdLFxuICAgIFs0LCAyLCAyLCA1LCA1LCA1LCAzLCAzLCAzXSxcbiAgICBbNCwgNCwgNSwgNSwgNSwgNSwgNSwgMywgM10sXG4gICAgWzQsIDQsIDQsIDUsIDYsIDYsIDYsIDMsIDNdLFxuICAgIFs0LCA0LCA3LCA2LCA2LCA2LCA2LCA2LCA4XSxcbiAgICBbNCwgNywgNywgNywgNywgOCwgNiwgOCwgOF0sXG4gICAgWzcsIDcsIDcsIDcsIDgsIDgsIDgsIDgsIDhdLFxuICBdLFxuICAvLyBUZW1wbGF0ZSAyOiBJbnRlcmxvY2tpbmcgTC1ibG9ja3MgJiBjZW50ZXIgY3Jvc3NcbiAgW1xuICAgIFswLCAwLCAwLCAwLCAxLCAxLCAxLCAxLCAyXSxcbiAgICBbMCwgMCwgMCwgMSwgMSwgMSwgMiwgMiwgMl0sXG4gICAgWzAsIDAsIDMsIDMsIDEsIDEsIDIsIDIsIDJdLFxuICAgIFszLCAzLCAzLCAzLCA0LCAyLCAyLCA1LCA1XSxcbiAgICBbMywgMywgMywgNCwgNCwgNCwgNSwgNSwgNV0sXG4gICAgWzYsIDYsIDQsIDQsIDQsIDQsIDQsIDUsIDhdLFxuICAgIFs2LCA2LCA2LCA3LCA3LCA1LCA1LCA1LCA4XSxcbiAgICBbNiwgNiwgNiwgNywgNywgNywgOCwgOCwgOF0sXG4gICAgWzYsIDcsIDcsIDcsIDcsIDgsIDgsIDgsIDhdLFxuICBdLFxuXTtcbiIsICJpbXBvcnQgeyBMYW5ndWFnZSwgUHV6emxlRGF0YSwgZGlnaXRUb1N5bWJvbCB9IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHsgZ2V0QnVuZGxlIH0gZnJvbSAnLi9pMThuJztcbmltcG9ydCB7XG4gIENVQkVfRkFDRVMsXG4gIFNBTVVSQUlfU1VCR1JJRFMsXG4gIFdJTkRPV19CT1hFUyxcbiAgZ2V0UGVlcnMsXG4gIGlzQWN0aXZlQ2VsbCxcbiAgaXNTYW11cmFpT3ZlcmxhcENlbGwsXG59IGZyb20gJy4vc3Vkb2t1L3J1bGVzJztcblxuZXhwb3J0IGludGVyZmFjZSBCb2FyZFJlbmRlclN0YXRlIHtcbiAgcHV6emxlOiBQdXp6bGVEYXRhO1xuICB2YWx1ZXM6IG51bWJlcltdW107XG4gIG5vdGVzOiBTZXQ8bnVtYmVyPltdW107XG4gIHdyb25nTWFzazogYm9vbGVhbltdW107XG4gIHNlbGVjdGVkUm93OiBudW1iZXI7XG4gIHNlbGVjdGVkQ29sOiBudW1iZXI7XG4gIGhpZ2hsaWdodFNhbWVEaWdpdHM6IGJvb2xlYW47XG4gIHBhdXNlZDogYm9vbGVhbjtcbiAgbGFuZ3VhZ2U6IExhbmd1YWdlO1xufVxuXG5pbnRlcmZhY2UgQ2VsbFB1bHNlIHtcbiAgcm93OiBudW1iZXI7XG4gIGNvbDogbnVtYmVyO1xuICB0OiBudW1iZXI7IC8vIDAuLjFcbiAga2luZDogJ3BsYWNlJyB8ICdtaXN0YWtlJyB8ICdoaW50JyB8ICd1bml0Jztcbn1cblxuaW50ZXJmYWNlIFNwYXJrbGUge1xuICB4OiBudW1iZXI7XG4gIHk6IG51bWJlcjtcbiAgdng6IG51bWJlcjtcbiAgdnk6IG51bWJlcjtcbiAgc2l6ZTogbnVtYmVyO1xuICBjb2xvcjogc3RyaW5nO1xuICBsaWZlOiBudW1iZXI7XG4gIG1heExpZmU6IG51bWJlcjtcbn1cblxuY29uc3QgSklHU0FXX1BBTEVUVEUgPSBbXG4gICdyZ2JhKDI1NCwgMjQzLCAxOTksIDAuNTUpJyxcbiAgJ3JnYmEoMjE5LCAyMzQsIDI1NCwgMC41MCknLFxuICAncmdiYSgyMjAsIDI1MiwgMjMxLCAwLjU1KScsXG4gICdyZ2JhKDI1MiwgMjMxLCAyNDMsIDAuNTIpJyxcbiAgJ3JnYmEoMjM3LCAyMzMsIDI1NCwgMC41NSknLFxuICAncmdiYSgyNTUsIDIzNywgMjEzLCAwLjU1KScsXG4gICdyZ2JhKDIwNywgMjUwLCAyNTQsIDAuNTUpJyxcbiAgJ3JnYmEoMjQxLCAyNDUsIDI0OSwgMC43MiknLFxuICAncmdiYSgyMzYsIDI1MiwgMjAzLCAwLjU1KScsXG5dO1xuXG5leHBvcnQgY2xhc3MgQm9hcmRDYW52YXMge1xuICBwcml2YXRlIGNhbnZhczogSFRNTENhbnZhc0VsZW1lbnQ7XG4gIHByaXZhdGUgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQ7XG4gIHByaXZhdGUgb25TZWxlY3RDZWxsOiAocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKSA9PiB2b2lkO1xuICBwcml2YXRlIG9uWm9vbUNoYW5nZT86ICh6b29tOiBudW1iZXIpID0+IHZvaWQ7XG5cbiAgcHJpdmF0ZSBjc3NXaWR0aCA9IDM2MDtcbiAgcHJpdmF0ZSBjc3NIZWlnaHQgPSAzNjA7XG4gIHByaXZhdGUgZHByID0gMTtcbiAgcHJpdmF0ZSBwdWxzZXM6IENlbGxQdWxzZVtdID0gW107XG4gIHByaXZhdGUgc3BhcmtsZXM6IFNwYXJrbGVbXSA9IFtdO1xuICBwcml2YXRlIGNhZ2VJZEdyaWQ6IG51bWJlcltdW10gfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBsYXN0UHV6emxlUmVmOiBQdXp6bGVEYXRhIHwgbnVsbCA9IG51bGw7XG5cbiAgLy8gUGFuICYgem9vbSAodXNlZCBwcmltYXJpbHkgZm9yIFNhbXVyYWkgMjF4MjEpXG4gIHByaXZhdGUgem9vbSA9IDE7XG4gIHByaXZhdGUgcGFuWCA9IDA7XG4gIHByaXZhdGUgcGFuWSA9IDA7XG4gIHByaXZhdGUgZHJhZ2dpbmcgPSBmYWxzZTtcbiAgcHJpdmF0ZSBkcmFnTW92ZWQgPSBmYWxzZTtcbiAgcHJpdmF0ZSBkcmFnU3RhcnRYID0gMDtcbiAgcHJpdmF0ZSBkcmFnU3RhcnRZID0gMDtcbiAgcHJpdmF0ZSBwYW5TdGFydFggPSAwO1xuICBwcml2YXRlIHBhblN0YXJ0WSA9IDA7XG5cbiAgY29uc3RydWN0b3IoXG4gICAgY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudCxcbiAgICBvblNlbGVjdENlbGw6IChyb3c6IG51bWJlciwgY29sOiBudW1iZXIpID0+IHZvaWQsXG4gICAgb25ab29tQ2hhbmdlPzogKHpvb206IG51bWJlcikgPT4gdm9pZFxuICApIHtcbiAgICB0aGlzLmNhbnZhcyA9IGNhbnZhcztcbiAgICBjb25zdCBjdHggPSBjYW52YXMuZ2V0Q29udGV4dCgnMmQnKTtcbiAgICBpZiAoIWN0eCkgdGhyb3cgbmV3IEVycm9yKCdDb3VsZCBub3QgaW5pdGlhbGl6ZSAyRCBjb250ZXh0Jyk7XG4gICAgdGhpcy5jdHggPSBjdHg7XG4gICAgdGhpcy5vblNlbGVjdENlbGwgPSBvblNlbGVjdENlbGw7XG4gICAgdGhpcy5vblpvb21DaGFuZ2UgPSBvblpvb21DaGFuZ2U7XG5cbiAgICB0aGlzLmNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIHRoaXMuaGFuZGxlUG9pbnRlckRvd24pO1xuICAgIHRoaXMuY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJtb3ZlJywgdGhpcy5oYW5kbGVQb2ludGVyTW92ZSk7XG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcnVwJywgdGhpcy5oYW5kbGVQb2ludGVyVXApO1xuICAgIHRoaXMuY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJjYW5jZWwnLCB0aGlzLmhhbmRsZVBvaW50ZXJVcCk7XG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcignd2hlZWwnLCB0aGlzLmhhbmRsZVdoZWVsLCB7IHBhc3NpdmU6IGZhbHNlIH0pO1xuICB9XG5cbiAgcHVibGljIGRlc3Ryb3koKTogdm9pZCB7XG4gICAgdGhpcy5jYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCB0aGlzLmhhbmRsZVBvaW50ZXJEb3duKTtcbiAgICB0aGlzLmNhbnZhcy5yZW1vdmVFdmVudExpc3RlbmVyKCdwb2ludGVybW92ZScsIHRoaXMuaGFuZGxlUG9pbnRlck1vdmUpO1xuICAgIHRoaXMuY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJ1cCcsIHRoaXMuaGFuZGxlUG9pbnRlclVwKTtcbiAgICB0aGlzLmNhbnZhcy5yZW1vdmVFdmVudExpc3RlbmVyKCdwb2ludGVyY2FuY2VsJywgdGhpcy5oYW5kbGVQb2ludGVyVXApO1xuICAgIHRoaXMuY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3doZWVsJywgdGhpcy5oYW5kbGVXaGVlbCk7XG4gIH1cblxuICBwdWJsaWMgcmVzaXplKHRhcmdldFc6IG51bWJlciwgdGFyZ2V0SDogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3QgdyA9IE1hdGgubWF4KDIwMCwgTWF0aC5mbG9vcih0YXJnZXRXKSk7XG4gICAgY29uc3QgaCA9IE1hdGgubWF4KDE4MCwgTWF0aC5mbG9vcih0YXJnZXRIKSk7XG4gICAgY29uc3QgZHByID0gTWF0aC5taW4od2luZG93LmRldmljZVBpeGVsUmF0aW8gfHwgMSwgMik7XG4gICAgaWYgKHRoaXMuY3NzV2lkdGggPT09IHcgJiYgdGhpcy5jc3NIZWlnaHQgPT09IGggJiYgdGhpcy5kcHIgPT09IGRwcikgcmV0dXJuO1xuICAgIHRoaXMuY3NzV2lkdGggPSB3O1xuICAgIHRoaXMuY3NzSGVpZ2h0ID0gaDtcbiAgICB0aGlzLmRwciA9IGRwcjtcbiAgICB0aGlzLmNhbnZhcy5zdHlsZS53aWR0aCA9IGAke3d9cHhgO1xuICAgIHRoaXMuY2FudmFzLnN0eWxlLmhlaWdodCA9IGAke2h9cHhgO1xuICAgIHRoaXMuY2FudmFzLndpZHRoID0gTWF0aC5yb3VuZCh3ICogZHByKTtcbiAgICB0aGlzLmNhbnZhcy5oZWlnaHQgPSBNYXRoLnJvdW5kKGggKiBkcHIpO1xuICAgIHRoaXMuY2xhbXBQYW4oKTtcbiAgfVxuXG4gIHB1YmxpYyByZXNldFZpZXcoKTogdm9pZCB7XG4gICAgdGhpcy56b29tID0gMTtcbiAgICB0aGlzLnBhblggPSAwO1xuICAgIHRoaXMucGFuWSA9IDA7XG4gICAgdGhpcy5vblpvb21DaGFuZ2U/Lih0aGlzLnpvb20pO1xuICB9XG5cbiAgcHVibGljIHNldFpvb20obmV4dFpvb206IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IGNsYW1wZWQgPSBNYXRoLm1heCgxLCBNYXRoLm1pbigyLjYsIE1hdGgucm91bmQobmV4dFpvb20gKiAxMDApIC8gMTAwKSk7XG4gICAgaWYgKGNsYW1wZWQgPT09IHRoaXMuem9vbSkgcmV0dXJuO1xuICAgIHRoaXMuem9vbSA9IGNsYW1wZWQ7XG4gICAgdGhpcy5jbGFtcFBhbigpO1xuICAgIHRoaXMub25ab29tQ2hhbmdlPy4odGhpcy56b29tKTtcbiAgfVxuXG4gIHB1YmxpYyB6b29tSW4oKTogdm9pZCB7XG4gICAgdGhpcy5zZXRab29tKHRoaXMuem9vbSArIDAuNCk7XG4gIH1cblxuICBwdWJsaWMgem9vbU91dCgpOiB2b2lkIHtcbiAgICB0aGlzLnNldFpvb20odGhpcy56b29tIC0gMC40KTtcbiAgfVxuXG4gIHB1YmxpYyBnZXRab29tKCk6IG51bWJlciB7XG4gICAgcmV0dXJuIHRoaXMuem9vbTtcbiAgfVxuXG4gIHByaXZhdGUgY2xhbXBQYW4oKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuem9vbSA8PSAxLjAwMSkge1xuICAgICAgdGhpcy5wYW5YID0gMDtcbiAgICAgIHRoaXMucGFuWSA9IDA7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IG1heFBhblggPSAodGhpcy5jc3NXaWR0aCAqICh0aGlzLnpvb20gLSAxKSkgLyAyO1xuICAgIGNvbnN0IG1heFBhblkgPSAodGhpcy5jc3NIZWlnaHQgKiAodGhpcy56b29tIC0gMSkpIC8gMjtcbiAgICB0aGlzLnBhblggPSBNYXRoLm1heCgtbWF4UGFuWCwgTWF0aC5taW4obWF4UGFuWCwgdGhpcy5wYW5YKSk7XG4gICAgdGhpcy5wYW5ZID0gTWF0aC5tYXgoLW1heFBhblksIE1hdGgubWluKG1heFBhblksIHRoaXMucGFuWSkpO1xuICB9XG5cbiAgcHVibGljIHRyaWdnZXJQdWxzZShcbiAgICByb3c6IG51bWJlcixcbiAgICBjb2w6IG51bWJlcixcbiAgICBraW5kOiAncGxhY2UnIHwgJ21pc3Rha2UnIHwgJ2hpbnQnIHwgJ3VuaXQnXG4gICk6IHZvaWQge1xuICAgIHRoaXMucHVsc2VzLnB1c2goeyByb3csIGNvbCwgdDogMCwga2luZCB9KTtcbiAgfVxuXG4gIHB1YmxpYyB0cmlnZ2VyVmljdG9yeUJ1cnN0KCk6IHZvaWQge1xuICAgIGNvbnN0IGNvbG9ycyA9IFsnIzJFNThCOCcsICcjM0I4MkY2JywgJyM2MEE1RkEnLCAnIzEwQjk4MScsICcjRjU5RTBCJ107XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCA0MjsgaSsrKSB7XG4gICAgICBjb25zdCBhbmdsZSA9IChNYXRoLlBJICogMiAqIGkpIC8gNDIgKyBNYXRoLnJhbmRvbSgpICogMC4yNTtcbiAgICAgIGNvbnN0IHNwZWVkID0gNzAgKyBNYXRoLnJhbmRvbSgpICogMTYwO1xuICAgICAgdGhpcy5zcGFya2xlcy5wdXNoKHtcbiAgICAgICAgeDogdGhpcy5jc3NXaWR0aCAqIDAuNSxcbiAgICAgICAgeTogdGhpcy5jc3NIZWlnaHQgKiAwLjUsXG4gICAgICAgIHZ4OiBNYXRoLmNvcyhhbmdsZSkgKiBzcGVlZCxcbiAgICAgICAgdnk6IE1hdGguc2luKGFuZ2xlKSAqIHNwZWVkIC0gNDAsXG4gICAgICAgIHNpemU6IDMgKyBNYXRoLnJhbmRvbSgpICogNCxcbiAgICAgICAgY29sb3I6IGNvbG9yc1tpICUgY29sb3JzLmxlbmd0aF0sXG4gICAgICAgIGxpZmU6IDAsXG4gICAgICAgIG1heExpZmU6IDAuNzUgKyBNYXRoLnJhbmRvbSgpICogMC41LFxuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIGNsZWFyQW5pbWF0aW9ucygpOiB2b2lkIHtcbiAgICB0aGlzLnB1bHNlcyA9IFtdO1xuICAgIHRoaXMuc3BhcmtsZXMgPSBbXTtcbiAgfVxuXG4gIHB1YmxpYyB1cGRhdGUoZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIGZvciAobGV0IGkgPSB0aGlzLnB1bHNlcy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgY29uc3QgcCA9IHRoaXMucHVsc2VzW2ldO1xuICAgICAgY29uc3Qgc3BlZWQgPSBwLmtpbmQgPT09ICd1bml0JyA/IDIuNCA6IDMuMjtcbiAgICAgIHAudCArPSBkdCAqIHNwZWVkO1xuICAgICAgaWYgKHAudCA+PSAxKSB0aGlzLnB1bHNlcy5zcGxpY2UoaSwgMSk7XG4gICAgfVxuXG4gICAgZm9yIChsZXQgaSA9IHRoaXMuc3BhcmtsZXMubGVuZ3RoIC0gMTsgaSA+PSAwOyBpLS0pIHtcbiAgICAgIGNvbnN0IHMgPSB0aGlzLnNwYXJrbGVzW2ldO1xuICAgICAgcy5saWZlICs9IGR0O1xuICAgICAgcy54ICs9IHMudnggKiBkdDtcbiAgICAgIHMueSArPSBzLnZ5ICogZHQ7XG4gICAgICBzLnZ5ICs9IDI2MCAqIGR0O1xuICAgICAgaWYgKHMubGlmZSA+PSBzLm1heExpZmUpIHRoaXMuc3BhcmtsZXMuc3BsaWNlKGksIDEpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgY29tcHV0ZUxheW91dChwdXp6bGU6IFB1enpsZURhdGEpOiB7XG4gICAgb3JpZ2luWDogbnVtYmVyO1xuICAgIG9yaWdpblk6IG51bWJlcjtcbiAgICBjZWxsOiBudW1iZXI7XG4gICAgYm9hcmRXOiBudW1iZXI7XG4gICAgYm9hcmRIOiBudW1iZXI7XG4gIH0ge1xuICAgIGNvbnN0IGlzU2t5ID0gcHV6emxlLnZhcmlhbnQgPT09ICdza3lzY3JhcGVyJztcbiAgICBjb25zdCBpc0N1YmUgPSBwdXp6bGUudmFyaWFudCA9PT0gJ2N1YmVuZXQnO1xuICAgIGNvbnN0IG1hcmdpbkNlbGxzID0gaXNTa3kgPyAwLjkyIDogaXNDdWJlID8gMC41MiA6IDA7XG4gICAgY29uc3QgcGFkID0gNDtcbiAgICBjb25zdCBlZmZDb2xzID0gcHV6emxlLmNvbHMgKyBtYXJnaW5DZWxscyAqIDI7XG4gICAgY29uc3QgZWZmUm93cyA9IHB1enpsZS5yb3dzICsgbWFyZ2luQ2VsbHMgKiAyO1xuICAgIGNvbnN0IGNlbGwgPSBNYXRoLm1pbihcbiAgICAgICh0aGlzLmNzc1dpZHRoIC0gcGFkICogMikgLyBlZmZDb2xzLFxuICAgICAgKHRoaXMuY3NzSGVpZ2h0IC0gcGFkICogMikgLyBlZmZSb3dzXG4gICAgKTtcbiAgICBjb25zdCBib2FyZFcgPSBjZWxsICogcHV6emxlLmNvbHM7XG4gICAgY29uc3QgYm9hcmRIID0gY2VsbCAqIHB1enpsZS5yb3dzO1xuICAgIGNvbnN0IG9yaWdpblggPSAodGhpcy5jc3NXaWR0aCAtIGJvYXJkVykgLyAyO1xuICAgIGNvbnN0IG9yaWdpblkgPSAodGhpcy5jc3NIZWlnaHQgLSBib2FyZEgpIC8gMjtcbiAgICByZXR1cm4geyBvcmlnaW5YLCBvcmlnaW5ZLCBjZWxsLCBib2FyZFcsIGJvYXJkSCB9O1xuICB9XG5cbiAgcHJpdmF0ZSBzY3JlZW5Ub0JvYXJkKGNsaWVudFg6IG51bWJlciwgY2xpZW50WTogbnVtYmVyKTogeyB4OiBudW1iZXI7IHk6IG51bWJlciB9IHtcbiAgICBjb25zdCByZWN0ID0gdGhpcy5jYW52YXMuZ2V0Qm91bmRpbmdDbGllbnRSZWN0KCk7XG4gICAgY29uc3Qgc3ggPSBjbGllbnRYIC0gcmVjdC5sZWZ0O1xuICAgIGNvbnN0IHN5ID0gY2xpZW50WSAtIHJlY3QudG9wO1xuICAgIGNvbnN0IGN4ID0gdGhpcy5jc3NXaWR0aCAvIDI7XG4gICAgY29uc3QgY3kgPSB0aGlzLmNzc0hlaWdodCAvIDI7XG4gICAgY29uc3QgYnggPSAoc3ggLSBjeCAtIHRoaXMucGFuWCkgLyB0aGlzLnpvb20gKyBjeDtcbiAgICBjb25zdCBieSA9IChzeSAtIGN5IC0gdGhpcy5wYW5ZKSAvIHRoaXMuem9vbSArIGN5O1xuICAgIHJldHVybiB7IHg6IGJ4LCB5OiBieSB9O1xuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVQb2ludGVyRG93biA9IChldjogUG9pbnRlckV2ZW50KTogdm9pZCA9PiB7XG4gICAgaWYgKCF0aGlzLmxhc3RQdXp6bGVSZWYpIHJldHVybjtcbiAgICBpZiAodGhpcy5sYXN0UHV6emxlUmVmLnZhcmlhbnQgPT09ICdzYW11cmFpJyAmJiB0aGlzLnpvb20gPiAxLjAxKSB7XG4gICAgICB0aGlzLmRyYWdnaW5nID0gdHJ1ZTtcbiAgICAgIHRoaXMuZHJhZ01vdmVkID0gZmFsc2U7XG4gICAgICB0aGlzLmRyYWdTdGFydFggPSBldi5jbGllbnRYO1xuICAgICAgdGhpcy5kcmFnU3RhcnRZID0gZXYuY2xpZW50WTtcbiAgICAgIHRoaXMucGFuU3RhcnRYID0gdGhpcy5wYW5YO1xuICAgICAgdGhpcy5wYW5TdGFydFkgPSB0aGlzLnBhblk7XG4gICAgICB0cnkge1xuICAgICAgICB0aGlzLmNhbnZhcy5zZXRQb2ludGVyQ2FwdHVyZShldi5wb2ludGVySWQpO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIC8vIElnbm9yZSBjYXB0dXJlIGZhaWx1cmVzXG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHRoaXMuc2VsZWN0Q2VsbEF0UG9pbnRlcihldi5jbGllbnRYLCBldi5jbGllbnRZKTtcbiAgfTtcblxuICBwcml2YXRlIGhhbmRsZVBvaW50ZXJNb3ZlID0gKGV2OiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZHJhZ2dpbmcpIHJldHVybjtcbiAgICBjb25zdCBkeCA9IGV2LmNsaWVudFggLSB0aGlzLmRyYWdTdGFydFg7XG4gICAgY29uc3QgZHkgPSBldi5jbGllbnRZIC0gdGhpcy5kcmFnU3RhcnRZO1xuICAgIGlmIChNYXRoLmh5cG90KGR4LCBkeSkgPiA2KSB7XG4gICAgICB0aGlzLmRyYWdNb3ZlZCA9IHRydWU7XG4gICAgfVxuICAgIGlmICh0aGlzLmRyYWdNb3ZlZCkge1xuICAgICAgdGhpcy5wYW5YID0gdGhpcy5wYW5TdGFydFggKyBkeDtcbiAgICAgIHRoaXMucGFuWSA9IHRoaXMucGFuU3RhcnRZICsgZHk7XG4gICAgICB0aGlzLmNsYW1wUGFuKCk7XG4gICAgfVxuICB9O1xuXG4gIHByaXZhdGUgaGFuZGxlUG9pbnRlclVwID0gKGV2OiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZHJhZ2dpbmcpIHJldHVybjtcbiAgICBjb25zdCB3YXNUYXAgPSAhdGhpcy5kcmFnTW92ZWQ7XG4gICAgdGhpcy5kcmFnZ2luZyA9IGZhbHNlO1xuICAgIHRoaXMuZHJhZ01vdmVkID0gZmFsc2U7XG4gICAgdHJ5IHtcbiAgICAgIHRoaXMuY2FudmFzLnJlbGVhc2VQb2ludGVyQ2FwdHVyZShldi5wb2ludGVySWQpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gSWdub3JlXG4gICAgfVxuICAgIGlmICh3YXNUYXApIHtcbiAgICAgIHRoaXMuc2VsZWN0Q2VsbEF0UG9pbnRlcihldi5jbGllbnRYLCBldi5jbGllbnRZKTtcbiAgICB9XG4gIH07XG5cbiAgcHJpdmF0ZSBoYW5kbGVXaGVlbCA9IChldjogV2hlZWxFdmVudCk6IHZvaWQgPT4ge1xuICAgIGlmICghdGhpcy5sYXN0UHV6emxlUmVmIHx8IHRoaXMubGFzdFB1enpsZVJlZi52YXJpYW50ICE9PSAnc2FtdXJhaScpIHJldHVybjtcbiAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgIGNvbnN0IGRlbHRhID0gZXYuZGVsdGFZIDwgMCA/IDAuMjUgOiAtMC4yNTtcbiAgICB0aGlzLnNldFpvb20odGhpcy56b29tICsgZGVsdGEpO1xuICB9O1xuXG4gIHByaXZhdGUgc2VsZWN0Q2VsbEF0UG9pbnRlcihjbGllbnRYOiBudW1iZXIsIGNsaWVudFk6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IHB1enpsZSA9IHRoaXMubGFzdFB1enpsZVJlZjtcbiAgICBpZiAoIXB1enpsZSkgcmV0dXJuO1xuICAgIGNvbnN0IHsgeCwgeSB9ID0gdGhpcy5zY3JlZW5Ub0JvYXJkKGNsaWVudFgsIGNsaWVudFkpO1xuICAgIGNvbnN0IHsgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCB9ID0gdGhpcy5jb21wdXRlTGF5b3V0KHB1enpsZSk7XG4gICAgY29uc3QgY29sID0gTWF0aC5mbG9vcigoeCAtIG9yaWdpblgpIC8gY2VsbCk7XG4gICAgY29uc3Qgcm93ID0gTWF0aC5mbG9vcigoeSAtIG9yaWdpblkpIC8gY2VsbCk7XG4gICAgaWYgKGlzQWN0aXZlQ2VsbChwdXp6bGUsIHJvdywgY29sKSkge1xuICAgICAgdGhpcy5vblNlbGVjdENlbGwocm93LCBjb2wpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgZW5zdXJlQ2FnZUxvb2t1cChwdXp6bGU6IFB1enpsZURhdGEpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5sYXN0UHV6emxlUmVmID09PSBwdXp6bGUpIHJldHVybjtcbiAgICB0aGlzLmxhc3RQdXp6bGVSZWYgPSBwdXp6bGU7XG4gICAgaWYgKHB1enpsZS52YXJpYW50ICE9PSAnc2FtdXJhaScpIHtcbiAgICAgIHRoaXMuem9vbSA9IDE7XG4gICAgICB0aGlzLnBhblggPSAwO1xuICAgICAgdGhpcy5wYW5ZID0gMDtcbiAgICB9XG4gICAgaWYgKHB1enpsZS52YXJpYW50ID09PSAna2lsbGVyJyAmJiBwdXp6bGUuY2FnZXMpIHtcbiAgICAgIGNvbnN0IGdyaWQgPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBwdXp6bGUucm93cyB9LCAoKSA9PlxuICAgICAgICBuZXcgQXJyYXk8bnVtYmVyPihwdXp6bGUuY29scykuZmlsbCgtMSlcbiAgICAgICk7XG4gICAgICBmb3IgKGNvbnN0IGNhZ2Ugb2YgcHV6emxlLmNhZ2VzKSB7XG4gICAgICAgIGZvciAoY29uc3QgW3IsIGNdIG9mIGNhZ2UuY2VsbHMpIHtcbiAgICAgICAgICBncmlkW3JdW2NdID0gY2FnZS5pZDtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgdGhpcy5jYWdlSWRHcmlkID0gZ3JpZDtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5jYWdlSWRHcmlkID0gbnVsbDtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgcmVuZGVyKHN0YXRlOiBCb2FyZFJlbmRlclN0YXRlKTogdm9pZCB7XG4gICAgY29uc3QgeyBwdXp6bGUsIHZhbHVlcywgbm90ZXMsIHdyb25nTWFzaywgc2VsZWN0ZWRSb3csIHNlbGVjdGVkQ29sLCBsYW5ndWFnZSB9ID0gc3RhdGU7XG4gICAgdGhpcy5lbnN1cmVDYWdlTG9va3VwKHB1enpsZSk7XG5cbiAgICBjb25zdCBjdHggPSB0aGlzLmN0eDtcbiAgICBjb25zdCBidW5kbGUgPSBnZXRCdW5kbGUobGFuZ3VhZ2UpO1xuICAgIGNvbnN0IHsgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCwgYm9hcmRXLCBib2FyZEggfSA9IHRoaXMuY29tcHV0ZUxheW91dChwdXp6bGUpO1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguc2NhbGUodGhpcy5kcHIsIHRoaXMuZHByKTtcblxuICAgIC8vIEJhc2UgY3Jpc3Agd2hpdGUgY2FyZCBmaWxsXG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjRkZGRkZGJztcbiAgICBjdHguZmlsbFJlY3QoMCwgMCwgdGhpcy5jc3NXaWR0aCwgdGhpcy5jc3NIZWlnaHQpO1xuXG4gICAgaWYgKHN0YXRlLnBhdXNlZCkge1xuICAgICAgY3R4LmZpbGxTdHlsZSA9ICcjRjhGQUZDJztcbiAgICAgIGN0eC5maWxsUmVjdCg0LCA0LCB0aGlzLmNzc1dpZHRoIC0gOCwgdGhpcy5jc3NIZWlnaHQgLSA4KTtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjMzM0MTU1JztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAyO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoNCwgNCwgdGhpcy5jc3NXaWR0aCAtIDgsIHRoaXMuY3NzSGVpZ2h0IC0gOCk7XG5cbiAgICAgIGN0eC5maWxsU3R5bGUgPSAnIzY0NzQ4Qic7XG4gICAgICBjdHguZm9udCA9IGA2MDAgJHtNYXRoLnJvdW5kKE1hdGgubWluKHRoaXMuY3NzV2lkdGgsIHRoaXMuY3NzSGVpZ2h0KSAqIDAuMDY1KX1weCBcIlZhcmVsYVJvdW5kXCIsIHNhbnMtc2VyaWZgO1xuICAgICAgY3R4LnRleHRBbGlnbiA9ICdjZW50ZXInO1xuICAgICAgY3R4LnRleHRCYXNlbGluZSA9ICdtaWRkbGUnO1xuICAgICAgY3R4LmZpbGxUZXh0KGJ1bmRsZS5wYXVzZWRPdmVybGF5LCB0aGlzLmNzc1dpZHRoIC8gMiwgdGhpcy5jc3NIZWlnaHQgLyAyKTtcbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgLy8gQXBwbHkgcGFuICYgem9vbSB0cmFuc2Zvcm0gYXJvdW5kIGNhbnZhcyBjZW50ZXJcbiAgICBjdHguc2F2ZSgpO1xuICAgIGlmICh0aGlzLnpvb20gIT09IDEgfHwgdGhpcy5wYW5YICE9PSAwIHx8IHRoaXMucGFuWSAhPT0gMCkge1xuICAgICAgY3R4LnRyYW5zbGF0ZSh0aGlzLmNzc1dpZHRoIC8gMiArIHRoaXMucGFuWCwgdGhpcy5jc3NIZWlnaHQgLyAyICsgdGhpcy5wYW5ZKTtcbiAgICAgIGN0eC5zY2FsZSh0aGlzLnpvb20sIHRoaXMuem9vbSk7XG4gICAgICBjdHgudHJhbnNsYXRlKC10aGlzLmNzc1dpZHRoIC8gMiwgLXRoaXMuY3NzSGVpZ2h0IC8gMik7XG4gICAgfVxuXG4gICAgLy8gQnVpbGQgcGVlciBsb29rdXAgc2V0IGZvciBzZWxlY3RlZCBjZWxsXG4gICAgY29uc3QgcGVlcktleXMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgICBpZiAoc2VsZWN0ZWRSb3cgPj0gMCAmJiBzZWxlY3RlZENvbCA+PSAwICYmIGlzQWN0aXZlQ2VsbChwdXp6bGUsIHNlbGVjdGVkUm93LCBzZWxlY3RlZENvbCkpIHtcbiAgICAgIGZvciAoY29uc3QgW3ByLCBwY10gb2YgZ2V0UGVlcnMocHV6emxlLCBzZWxlY3RlZFJvdywgc2VsZWN0ZWRDb2wpKSB7XG4gICAgICAgIHBlZXJLZXlzLmFkZChgJHtwcn0sJHtwY31gKTtcbiAgICAgIH1cbiAgICB9XG4gICAgY29uc3Qgc2VsVmFsID1cbiAgICAgIHNlbGVjdGVkUm93ID49IDAgJiYgc2VsZWN0ZWRDb2wgPj0gMCAmJiBpc0FjdGl2ZUNlbGwocHV6emxlLCBzZWxlY3RlZFJvdywgc2VsZWN0ZWRDb2wpXG4gICAgICAgID8gdmFsdWVzW3NlbGVjdGVkUm93XVtzZWxlY3RlZENvbF1cbiAgICAgICAgOiAwO1xuXG4gICAgLy8gMS4gQ2VsbCBiYWNrZ3JvdW5kIGZpbGxzXG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBwdXp6bGUucm93czsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHB1enpsZS5jb2xzOyBjKyspIHtcbiAgICAgICAgaWYgKCFpc0FjdGl2ZUNlbGwocHV6emxlLCByLCBjKSkgY29udGludWU7XG4gICAgICAgIGNvbnN0IHggPSBvcmlnaW5YICsgYyAqIGNlbGw7XG4gICAgICAgIGNvbnN0IHkgPSBvcmlnaW5ZICsgciAqIGNlbGw7XG5cbiAgICAgICAgLy8gVmFyaWFudCBiYXNlIHRpbnRzXG4gICAgICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2ppZ3NhdycgJiYgcHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSBKSUdTQVdfUEFMRVRURVtwdXp6bGUucmVnaW9uTWFwW3JdW2NdICUgSklHU0FXX1BBTEVUVEUubGVuZ3RoXTtcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH0gZWxzZSBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdkaWFnb25hbCcgJiYgKHIgPT09IGMgfHwgciArIGMgPT09IHB1enpsZS5zaXplIC0gMSkpIHtcbiAgICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNGMkY2RkYnO1xuICAgICAgICAgIGN0eC5maWxsUmVjdCh4LCB5LCBjZWxsLCBjZWxsKTtcbiAgICAgICAgfSBlbHNlIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknICYmIGlzU2FtdXJhaU92ZXJsYXBDZWxsKHIsIGMpKSB7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICcjRkZGQkVCJztcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH0gZWxzZSBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdjdWJlbmV0Jykge1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSAnI0Y4RkFGQyc7XG4gICAgICAgICAgY3R4LmZpbGxSZWN0KHgsIHksIGNlbGwsIGNlbGwpO1xuICAgICAgICB9XG5cbiAgICAgICAgLy8gV2luZG93IChIeXBlcikgNCBzaGFkZWQgM3gzIGJveGVzXG4gICAgICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3dpbmRvdycpIHtcbiAgICAgICAgICBjb25zdCBpbldpbiA9IFdJTkRPV19CT1hFUy5zb21lKFxuICAgICAgICAgICAgKHcpID0+IHIgPj0gdy5yMCAmJiByIDwgdy5yMCArIDMgJiYgYyA+PSB3LmMwICYmIGMgPCB3LmMwICsgM1xuICAgICAgICAgICk7XG4gICAgICAgICAgaWYgKGluV2luKSB7XG4gICAgICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNFRUYyRkYnO1xuICAgICAgICAgICAgY3R4LmZpbGxSZWN0KHgsIHksIGNlbGwsIGNlbGwpO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuXG4gICAgICAgIGNvbnN0IGlzU2VsZWN0ZWQgPSByID09PSBzZWxlY3RlZFJvdyAmJiBjID09PSBzZWxlY3RlZENvbDtcbiAgICAgICAgY29uc3QgaXNQZWVyID0gcGVlcktleXMuaGFzKGAke3J9LCR7Y31gKTtcbiAgICAgICAgY29uc3QgaXNTYW1lRGlnaXQgPVxuICAgICAgICAgIHN0YXRlLmhpZ2hsaWdodFNhbWVEaWdpdHMgJiZcbiAgICAgICAgICBzZWxWYWwgPiAwICYmXG4gICAgICAgICAgdmFsdWVzW3JdW2NdID09PSBzZWxWYWwgJiZcbiAgICAgICAgICAhaXNTZWxlY3RlZDtcbiAgICAgICAgY29uc3QgaXNXcm9uZyA9IHdyb25nTWFza1tyXVtjXTtcblxuICAgICAgICBpZiAoaXNQZWVyKSB7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDIxOSwgMjM0LCAyNTQsIDAuNzIpJztcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGlzU2FtZURpZ2l0KSB7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICcjQzdFMEZDJztcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGlzU2VsZWN0ZWQpIHtcbiAgICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNBOUQ2RkYnO1xuICAgICAgICAgIGN0eC5maWxsUmVjdCh4LCB5LCBjZWxsLCBjZWxsKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoaXNXcm9uZykge1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSBpc1NlbGVjdGVkID8gJyNGQ0E1QTUnIDogJyNGRUUyRTInO1xuICAgICAgICAgIGN0eC5maWxsUmVjdCh4LCB5LCBjZWxsLCBjZWxsKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIDIuIFVuaXQgJiBjZWxsIHB1bHNlIG92ZXJsYXlzXG4gICAgZm9yIChjb25zdCBwIG9mIHRoaXMucHVsc2VzKSB7XG4gICAgICBpZiAoIWlzQWN0aXZlQ2VsbChwdXp6bGUsIHAucm93LCBwLmNvbCkpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgeCA9IG9yaWdpblggKyBwLmNvbCAqIGNlbGw7XG4gICAgICBjb25zdCB5ID0gb3JpZ2luWSArIHAucm93ICogY2VsbDtcbiAgICAgIGNvbnN0IGFscGhhID0gKDEgLSBwLnQpICogKHAua2luZCA9PT0gJ3VuaXQnID8gMC4zNSA6IDAuNDUpO1xuICAgICAgaWYgKHAua2luZCA9PT0gJ21pc3Rha2UnKSB7XG4gICAgICAgIGN0eC5maWxsU3R5bGUgPSBgcmdiYSgyMzksIDY4LCA2OCwgJHthbHBoYX0pYDtcbiAgICAgIH0gZWxzZSBpZiAocC5raW5kID09PSAnaGludCcpIHtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGByZ2JhKDE2LCAxODUsIDEyOSwgJHthbHBoYX0pYDtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGN0eC5maWxsU3R5bGUgPSBgcmdiYSg1OSwgMTMwLCAyNDYsICR7YWxwaGF9KWA7XG4gICAgICB9XG4gICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgfVxuXG4gICAgLy8gMy4gVmFyaWFudCB1bmRlci1kaWdpdCBvdmVybGF5czogT2RkLUV2ZW4sIERpYWdvbmFsLCBXaW5kb3cgZnJhbWVzLCBBcnJvd3NcbiAgICBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdvZGRldmVuJyAmJiBwdXp6bGUub2RkRXZlbk1hcCkge1xuICAgICAgdGhpcy5yZW5kZXJPZGRFdmVuTWFya2VycyhjdHgsIHB1enpsZSwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2RpYWdvbmFsJykge1xuICAgICAgY3R4LnNhdmUoKTtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDQ2LCA4OCwgMTg0LCAwLjE4KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gMS41O1xuICAgICAgY3R4LnNldExpbmVEYXNoKFs1LCA1XSk7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBjdHgubW92ZVRvKG9yaWdpblggKyA0LCBvcmlnaW5ZICsgNCk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyBib2FyZFcgLSA0LCBvcmlnaW5ZICsgYm9hcmRIIC0gNCk7XG4gICAgICBjdHgubW92ZVRvKG9yaWdpblggKyBib2FyZFcgLSA0LCBvcmlnaW5ZICsgNCk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyA0LCBvcmlnaW5ZICsgYm9hcmRIIC0gNCk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG4gICAgICBjdHgucmVzdG9yZSgpO1xuICAgIH1cbiAgICBpZiAocHV6emxlLnZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgICBjdHguc2F2ZSgpO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoOTksIDEwMiwgMjQxLCAwLjU1KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gMS42O1xuICAgICAgZm9yIChjb25zdCB3IG9mIFdJTkRPV19CT1hFUykge1xuICAgICAgICBjdHguc3Ryb2tlUmVjdChcbiAgICAgICAgICBvcmlnaW5YICsgdy5jMCAqIGNlbGwgKyAxLjUsXG4gICAgICAgICAgb3JpZ2luWSArIHcucjAgKiBjZWxsICsgMS41LFxuICAgICAgICAgIGNlbGwgKiAzIC0gMyxcbiAgICAgICAgICBjZWxsICogMyAtIDNcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgfVxuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2Fycm93JyAmJiBwdXp6bGUuYXJyb3dzKSB7XG4gICAgICB0aGlzLnJlbmRlckFycm93cyhjdHgsIHB1enpsZSwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuXG4gICAgLy8gNC4gR3JpZCBsaW5lcyAmIHZhcmlhbnQgYm91bmRhcmllc1xuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2ppZ3NhdycgJiYgcHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgdGhpcy5yZW5kZXJKaWdzYXdHcmlkKGN0eCwgcHV6emxlLCBvcmlnaW5YLCBvcmlnaW5ZLCBjZWxsLCBib2FyZFcsIGJvYXJkSCk7XG4gICAgfSBlbHNlIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgICB0aGlzLnJlbmRlclNhbXVyYWlHcmlkKGN0eCwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfSBlbHNlIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2N1YmVuZXQnKSB7XG4gICAgICB0aGlzLnJlbmRlckN1YmVOZXRHcmlkKGN0eCwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCwgYnVuZGxlLmN1YmVGYWNlcyk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMucmVuZGVyU3RhbmRhcmRHcmlkKGN0eCwgcHV6emxlLCBvcmlnaW5YLCBvcmlnaW5ZLCBjZWxsLCBib2FyZFcsIGJvYXJkSCk7XG4gICAgfVxuXG4gICAgLy8gNS4gT3Zlci1ncmlkIHZhcmlhbnQgbWFya2VyczogS2lsbGVyIGNhZ2VzLCBDb25zZWN1dGl2ZSBiYXJzLCBTa3lzY3JhcGVyIG91dGVyIGNsdWVzXG4gICAgaWYgKHB1enpsZS52YXJpYW50ID09PSAna2lsbGVyJyAmJiBwdXp6bGUuY2FnZXMgJiYgdGhpcy5jYWdlSWRHcmlkKSB7XG4gICAgICB0aGlzLnJlbmRlcktpbGxlckNhZ2VzKGN0eCwgcHV6emxlLCB2YWx1ZXMsIG9yaWdpblgsIG9yaWdpblksIGNlbGwpO1xuICAgIH1cbiAgICBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScgJiYgcHV6emxlLmNvbnNlY3V0aXZlSCAmJiBwdXp6bGUuY29uc2VjdXRpdmVWKSB7XG4gICAgICB0aGlzLnJlbmRlckNvbnNlY3V0aXZlQmFycyhjdHgsIHB1enpsZSwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NreXNjcmFwZXInICYmIHB1enpsZS5za3lzY3JhcGVycykge1xuICAgICAgdGhpcy5yZW5kZXJTa3lzY3JhcGVyQ2x1ZXMoY3R4LCBwdXp6bGUsIHZhbHVlcywgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuXG4gICAgLy8gNi4gRGlnaXRzICYgUGVuY2lsIE5vdGVzXG4gICAgY29uc3QgaXNLaWxsZXIgPSBwdXp6bGUudmFyaWFudCA9PT0gJ2tpbGxlcic7XG4gICAgY29uc3Qgc2l6ZVNjYWxlID0gaXNLaWxsZXJcbiAgICAgID8gMC41M1xuICAgICAgOiBwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknXG4gICAgICAgID8gMC42MlxuICAgICAgICA6IHB1enpsZS5tYXhEaWdpdCA8PSA2XG4gICAgICAgICAgPyAwLjYyXG4gICAgICAgICAgOiBwdXp6bGUubWF4RGlnaXQgPT09IDlcbiAgICAgICAgICAgID8gMC42XG4gICAgICAgICAgICA6IHB1enpsZS5tYXhEaWdpdCA9PT0gMTJcbiAgICAgICAgICAgICAgPyAwLjU4XG4gICAgICAgICAgICAgIDogMC41NjtcbiAgICBjb25zdCBkaWdpdEZvbnRQeCA9IE1hdGgubWF4KDgsIE1hdGgucm91bmQoY2VsbCAqIHNpemVTY2FsZSkpO1xuICAgIGNvbnN0IGtpbGxlck9mZnNldFkgPSBpc0tpbGxlciA/IGNlbGwgKiAwLjEzIDogMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgcHV6emxlLnJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBwdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgIGlmICghaXNBY3RpdmVDZWxsKHB1enpsZSwgciwgYykpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCB2YWwgPSB2YWx1ZXNbcl1bY107XG4gICAgICAgIGNvbnN0IGN4ID0gb3JpZ2luWCArIChjICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGNvbnN0IGN5ID0gb3JpZ2luWSArIChyICsgMC41KSAqIGNlbGwgKyBraWxsZXJPZmZzZXRZO1xuXG4gICAgICAgIGlmICh2YWwgPiAwKSB7XG4gICAgICAgICAgY29uc3QgaXNHaXZlbiA9IHB1enpsZS5naXZlbnNbcl1bY10gPiAwO1xuICAgICAgICAgIGNvbnN0IGlzV3JvbmcgPSB3cm9uZ01hc2tbcl1bY107XG4gICAgICAgICAgbGV0IHNoYWtlWCA9IDA7XG4gICAgICAgICAgbGV0IHNjYWxlID0gMTtcbiAgICAgICAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy5wdWxzZXMpIHtcbiAgICAgICAgICAgIGlmIChwLnJvdyA9PT0gciAmJiBwLmNvbCA9PT0gYykge1xuICAgICAgICAgICAgICBpZiAocC5raW5kID09PSAnbWlzdGFrZScpIHtcbiAgICAgICAgICAgICAgICBzaGFrZVggPSBNYXRoLnNpbihwLnQgKiBNYXRoLlBJICogNSkgKiAoMSAtIHAudCkgKiA0O1xuICAgICAgICAgICAgICB9IGVsc2UgaWYgKHAua2luZCA9PT0gJ3BsYWNlJyB8fCBwLmtpbmQgPT09ICdoaW50Jykge1xuICAgICAgICAgICAgICAgIHNjYWxlID0gMSArIE1hdGguc2luKHAudCAqIE1hdGguUEkpICogMC4xNjtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfVxuICAgICAgICAgIH1cblxuICAgICAgICAgIGN0eC5zYXZlKCk7XG4gICAgICAgICAgY3R4LnRyYW5zbGF0ZShjeCArIHNoYWtlWCwgY3kpO1xuICAgICAgICAgIGlmIChzY2FsZSAhPT0gMSkgY3R4LnNjYWxlKHNjYWxlLCBzY2FsZSk7XG4gICAgICAgICAgY3R4LmZvbnQgPSBgJHtpc0dpdmVuID8gJzYwMCcgOiAnNTAwJ30gJHtkaWdpdEZvbnRQeH1weCBcIlZhcmVsYVJvdW5kXCIsIC1hcHBsZS1zeXN0ZW0sIHNhbnMtc2VyaWZgO1xuICAgICAgICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICAgICAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGlzV3JvbmdcbiAgICAgICAgICAgID8gJyNEQzI2MjYnXG4gICAgICAgICAgICA6IGlzR2l2ZW5cbiAgICAgICAgICAgICAgPyAnIzExMTgyNydcbiAgICAgICAgICAgICAgOiAnIzJFNThCOCc7XG4gICAgICAgICAgY3R4LmZpbGxUZXh0KGRpZ2l0VG9TeW1ib2wodmFsKSwgMCwgMSk7XG4gICAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgICAgfSBlbHNlIGlmIChub3Rlc1tyXVtjXS5zaXplID4gMCkge1xuICAgICAgICAgIHRoaXMucmVuZGVyQ2VsbE5vdGVzKFxuICAgICAgICAgICAgY3R4LFxuICAgICAgICAgICAgbm90ZXNbcl1bY10sXG4gICAgICAgICAgICBvcmlnaW5YICsgYyAqIGNlbGwsXG4gICAgICAgICAgICBvcmlnaW5ZICsgciAqIGNlbGwsXG4gICAgICAgICAgICBjZWxsLFxuICAgICAgICAgICAgcHV6emxlLm1heERpZ2l0LFxuICAgICAgICAgICAgaXNLaWxsZXJcbiAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgY3R4LnJlc3RvcmUoKTsgLy8gZW5kIHBhbi96b29tXG5cbiAgICAvLyA3LiBWaWN0b3J5IHNwYXJrbGVzIChzY3JlZW4gc3BhY2UpXG4gICAgZm9yIChjb25zdCBzIG9mIHRoaXMuc3BhcmtsZXMpIHtcbiAgICAgIGNvbnN0IGFscGhhID0gTWF0aC5tYXgoMCwgMSAtIHMubGlmZSAvIHMubWF4TGlmZSk7XG4gICAgICBjdHguc2F2ZSgpO1xuICAgICAgY3R4Lmdsb2JhbEFscGhhID0gYWxwaGE7XG4gICAgICBjdHguZmlsbFN0eWxlID0gcy5jb2xvcjtcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5hcmMocy54LCBzLnksIHMuc2l6ZSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgICAgY3R4LmZpbGwoKTtcbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgfVxuXG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyU3RhbmRhcmRHcmlkKFxuICAgIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJELFxuICAgIHB1enpsZTogUHV6emxlRGF0YSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlcixcbiAgICBib2FyZFc6IG51bWJlcixcbiAgICBib2FyZEg6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBzaXplID0gcHV6emxlLnNpemU7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyNDQkQ1RTEnO1xuICAgIGN0eC5saW5lV2lkdGggPSAxO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBmb3IgKGxldCBpID0gMTsgaSA8IHNpemU7IGkrKykge1xuICAgICAgaWYgKGkgJSBwdXp6bGUuYm94Q29scyAhPT0gMCkge1xuICAgICAgICBjb25zdCB4ID0gTWF0aC5yb3VuZChvcmlnaW5YICsgaSAqIGNlbGwpICsgMC41O1xuICAgICAgICBjdHgubW92ZVRvKHgsIG9yaWdpblkpO1xuICAgICAgICBjdHgubGluZVRvKHgsIG9yaWdpblkgKyBib2FyZEgpO1xuICAgICAgfVxuICAgICAgaWYgKGkgJSBwdXp6bGUuYm94Um93cyAhPT0gMCkge1xuICAgICAgICBjb25zdCB5ID0gTWF0aC5yb3VuZChvcmlnaW5ZICsgaSAqIGNlbGwpICsgMC41O1xuICAgICAgICBjdHgubW92ZVRvKG9yaWdpblgsIHkpO1xuICAgICAgICBjdHgubGluZVRvKG9yaWdpblggKyBib2FyZFcsIHkpO1xuICAgICAgfVxuICAgIH1cbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzMzNDE1NSc7XG4gICAgY3R4LmxpbmVXaWR0aCA9IHNpemUgPj0gMTIgPyAxLjggOiAyLjE7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGZvciAobGV0IGMgPSBwdXp6bGUuYm94Q29sczsgYyA8IHNpemU7IGMgKz0gcHV6emxlLmJveENvbHMpIHtcbiAgICAgIGNvbnN0IHggPSBNYXRoLnJvdW5kKG9yaWdpblggKyBjICogY2VsbCk7XG4gICAgICBjdHgubW92ZVRvKHgsIG9yaWdpblkpO1xuICAgICAgY3R4LmxpbmVUbyh4LCBvcmlnaW5ZICsgYm9hcmRIKTtcbiAgICB9XG4gICAgZm9yIChsZXQgciA9IHB1enpsZS5ib3hSb3dzOyByIDwgc2l6ZTsgciArPSBwdXp6bGUuYm94Um93cykge1xuICAgICAgY29uc3QgeSA9IE1hdGgucm91bmQob3JpZ2luWSArIHIgKiBjZWxsKTtcbiAgICAgIGN0eC5tb3ZlVG8ob3JpZ2luWCwgeSk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyBib2FyZFcsIHkpO1xuICAgIH1cbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICBjdHguc3Ryb2tlU3R5bGUgPSBwdXp6bGUudmFyaWFudCA9PT0gJ25vbmNvbnNlY3V0aXZlJyA/ICcjNDMzOENBJyA6ICcjMUUyOTNCJztcbiAgICBjdHgubGluZVdpZHRoID0gMi40O1xuICAgIGN0eC5zdHJva2VSZWN0KG9yaWdpblgsIG9yaWdpblksIGJvYXJkVywgYm9hcmRIKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVySmlnc2F3R3JpZChcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBwdXp6bGU6IFB1enpsZURhdGEsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXIsXG4gICAgYm9hcmRXOiBudW1iZXIsXG4gICAgYm9hcmRIOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgcmVnID0gcHV6emxlLnJlZ2lvbk1hcCE7XG4gICAgY29uc3QgbiA9IHB1enpsZS5zaXplO1xuXG4gICAgLy8gVGhpbiBpbm5lciBsaW5lc1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjQ0JENUUxJztcbiAgICBjdHgubGluZVdpZHRoID0gMTtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgICAgIGNvbnN0IHggPSBvcmlnaW5YICsgYyAqIGNlbGw7XG4gICAgICAgIGNvbnN0IHkgPSBvcmlnaW5ZICsgciAqIGNlbGw7XG4gICAgICAgIGlmIChjIDwgbiAtIDEgJiYgcmVnW3JdW2NdID09PSByZWdbcl1bYyArIDFdKSB7XG4gICAgICAgICAgY29uc3QgbHggPSBNYXRoLnJvdW5kKHggKyBjZWxsKSArIDAuNTtcbiAgICAgICAgICBjdHgubW92ZVRvKGx4LCB5KTtcbiAgICAgICAgICBjdHgubGluZVRvKGx4LCB5ICsgY2VsbCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHIgPCBuIC0gMSAmJiByZWdbcl1bY10gPT09IHJlZ1tyICsgMV1bY10pIHtcbiAgICAgICAgICBjb25zdCBseSA9IE1hdGgucm91bmQoeSArIGNlbGwpICsgMC41O1xuICAgICAgICAgIGN0eC5tb3ZlVG8oeCwgbHkpO1xuICAgICAgICAgIGN0eC5saW5lVG8oeCArIGNlbGwsIGx5KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAvLyBCb2xkIGlycmVndWxhciByZWdpb24gZGl2aWRlcnNcbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzFFMjkzQic7XG4gICAgY3R4LmxpbmVXaWR0aCA9IDIuNTtcbiAgICBjdHgubGluZUNhcCA9ICdyb3VuZCc7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IG47IGMrKykge1xuICAgICAgICBjb25zdCB4ID0gb3JpZ2luWCArIGMgKiBjZWxsO1xuICAgICAgICBjb25zdCB5ID0gb3JpZ2luWSArIHIgKiBjZWxsO1xuICAgICAgICBpZiAoYyA8IG4gLSAxICYmIHJlZ1tyXVtjXSAhPT0gcmVnW3JdW2MgKyAxXSkge1xuICAgICAgICAgIGNvbnN0IGx4ID0gTWF0aC5yb3VuZCh4ICsgY2VsbCk7XG4gICAgICAgICAgY3R4Lm1vdmVUbyhseCwgeSk7XG4gICAgICAgICAgY3R4LmxpbmVUbyhseCwgeSArIGNlbGwpO1xuICAgICAgICB9XG4gICAgICAgIGlmIChyIDwgbiAtIDEgJiYgcmVnW3JdW2NdICE9PSByZWdbciArIDFdW2NdKSB7XG4gICAgICAgICAgY29uc3QgbHkgPSBNYXRoLnJvdW5kKHkgKyBjZWxsKTtcbiAgICAgICAgICBjdHgubW92ZVRvKHgsIGx5KTtcbiAgICAgICAgICBjdHgubGluZVRvKHggKyBjZWxsLCBseSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyMxRTI5M0InO1xuICAgIGN0eC5saW5lV2lkdGggPSAyLjY7XG4gICAgY3R4LnN0cm9rZVJlY3Qob3JpZ2luWCwgb3JpZ2luWSwgYm9hcmRXLCBib2FyZEgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJTYW11cmFpR3JpZChcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICAvLyBEcmF3IGVhY2ggOXg5IHN1YmdyaWQgY2xlYW5seVxuICAgIGZvciAoY29uc3Qgc2cgb2YgU0FNVVJBSV9TVUJHUklEUykge1xuICAgICAgY29uc3QgZ3ggPSBvcmlnaW5YICsgc2cuYzAgKiBjZWxsO1xuICAgICAgY29uc3QgZ3kgPSBvcmlnaW5ZICsgc2cucjAgKiBjZWxsO1xuICAgICAgY29uc3QgZ3cgPSBjZWxsICogOTtcbiAgICAgIGNvbnN0IGdoID0gY2VsbCAqIDk7XG5cbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjQ0JENUUxJztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAwLjg7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBmb3IgKGxldCBpID0gMTsgaSA8IDk7IGkrKykge1xuICAgICAgICBpZiAoaSAlIDMgIT09IDApIHtcbiAgICAgICAgICBjb25zdCB4ID0gZ3ggKyBpICogY2VsbDtcbiAgICAgICAgICBjdHgubW92ZVRvKHgsIGd5KTtcbiAgICAgICAgICBjdHgubGluZVRvKHgsIGd5ICsgZ2gpO1xuICAgICAgICAgIGNvbnN0IHkgPSBneSArIGkgKiBjZWxsO1xuICAgICAgICAgIGN0eC5tb3ZlVG8oZ3gsIHkpO1xuICAgICAgICAgIGN0eC5saW5lVG8oZ3ggKyBndywgeSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJyM0NzU1NjknO1xuICAgICAgY3R4LmxpbmVXaWR0aCA9IDEuNjtcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGZvciAobGV0IGkgPSAzOyBpIDwgOTsgaSArPSAzKSB7XG4gICAgICAgIGNvbnN0IHggPSBneCArIGkgKiBjZWxsO1xuICAgICAgICBjdHgubW92ZVRvKHgsIGd5KTtcbiAgICAgICAgY3R4LmxpbmVUbyh4LCBneSArIGdoKTtcbiAgICAgICAgY29uc3QgeSA9IGd5ICsgaSAqIGNlbGw7XG4gICAgICAgIGN0eC5tb3ZlVG8oZ3gsIHkpO1xuICAgICAgICBjdHgubGluZVRvKGd4ICsgZ3csIHkpO1xuICAgICAgfVxuICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzFFMjkzQic7XG4gICAgICBjdHgubGluZVdpZHRoID0gMi4xO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoZ3gsIGd5LCBndywgZ2gpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyQ3ViZU5ldEdyaWQoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXIsXG4gICAgZmFjZUxhYmVsczogeyBVOiBzdHJpbmc7IEw6IHN0cmluZzsgRjogc3RyaW5nOyBSOiBzdHJpbmc7IEI6IHN0cmluZzsgRDogc3RyaW5nIH1cbiAgKTogdm9pZCB7XG4gICAgLy8gVGhpbiBpbm5lciBsaW5lcyAmIGJvbGQgZmFjZSBvdXRsaW5lc1xuICAgIGZvciAoY29uc3QgZiBvZiBDVUJFX0ZBQ0VTKSB7XG4gICAgICBjb25zdCBmeCA9IG9yaWdpblggKyBmLmMwICogY2VsbDtcbiAgICAgIGNvbnN0IGZ5ID0gb3JpZ2luWSArIGYucjAgKiBjZWxsO1xuICAgICAgY29uc3QgZncgPSBjZWxsICogMztcbiAgICAgIGNvbnN0IGZoID0gY2VsbCAqIDM7XG5cbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjQ0JENUUxJztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAxO1xuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgZm9yIChsZXQgaSA9IDE7IGkgPCAzOyBpKyspIHtcbiAgICAgICAgY3R4Lm1vdmVUbyhmeCArIGkgKiBjZWxsLCBmeSk7XG4gICAgICAgIGN0eC5saW5lVG8oZnggKyBpICogY2VsbCwgZnkgKyBmaCk7XG4gICAgICAgIGN0eC5tb3ZlVG8oZngsIGZ5ICsgaSAqIGNlbGwpO1xuICAgICAgICBjdHgubGluZVRvKGZ4ICsgZncsIGZ5ICsgaSAqIGNlbGwpO1xuICAgICAgfVxuICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzFFMjkzQic7XG4gICAgICBjdHgubGluZVdpZHRoID0gMi4yO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoZngsIGZ5LCBmdywgZmgpO1xuXG4gICAgICAvLyBTdWJ0bGUgd2F0ZXJtYXJrIGZhY2UgdGFnIGluIHRvcC1yaWdodCBjb3JuZXIgb2YgdGhlIGZhY2VcbiAgICAgIGNvbnN0IHRhZ1B4ID0gTWF0aC5tYXgoNywgTWF0aC5yb3VuZChjZWxsICogMC4yNCkpO1xuICAgICAgY3R4LnNhdmUoKTtcbiAgICAgIGN0eC5mb250ID0gYDcwMCAke3RhZ1B4fXB4IFwiVmFyZWxhUm91bmRcIiwgc2Fucy1zZXJpZmA7XG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMTAwLCAxMTYsIDEzOSwgMC41NSknO1xuICAgICAgY3R4LnRleHRBbGlnbiA9ICdyaWdodCc7XG4gICAgICBjdHgudGV4dEJhc2VsaW5lID0gJ3RvcCc7XG4gICAgICBjdHguZmlsbFRleHQoZmFjZUxhYmVsc1tmLmlkXSwgZnggKyBmdyAtIDMsIGZ5ICsgMik7XG4gICAgICBjdHgucmVzdG9yZSgpO1xuICAgIH1cblxuICAgIC8vIENvbG9yLWNvZGVkIDNEIHdyYXAtYXJvdW5kIGZvbGQgZWRnZSBiYXJzICsgcGFpciBsZXR0ZXJzIChBLi5HKVxuICAgIGNvbnN0IGVkZ2VzOiBBcnJheTx7XG4gICAgICB4MTogbnVtYmVyO1xuICAgICAgeTE6IG51bWJlcjtcbiAgICAgIHgyOiBudW1iZXI7XG4gICAgICB5MjogbnVtYmVyO1xuICAgICAgbHg6IG51bWJlcjtcbiAgICAgIGx5OiBudW1iZXI7XG4gICAgICBjb2xvcjogc3RyaW5nO1xuICAgICAgdGFnOiBzdHJpbmc7XG4gICAgfT4gPSBbXG4gICAgICAvLyBBOiBVIHRvcCA8LT4gQiB0b3BcbiAgICAgIHsgeDE6IDMsIHkxOiAwLCB4MjogNiwgeTI6IDAsIGx4OiA0LjUsIGx5OiAtMC4yNiwgY29sb3I6ICcjOEI1Q0Y2JywgdGFnOiAnQScgfSxcbiAgICAgIHsgeDE6IDksIHkxOiAzLCB4MjogMTIsIHkyOiAzLCBseDogMTAuNSwgbHk6IDIuNzQsIGNvbG9yOiAnIzhCNUNGNicsIHRhZzogJ0EnIH0sXG4gICAgICAvLyBCOiBVIGxlZnQgPC0+IEwgdG9wXG4gICAgICB7IHgxOiAzLCB5MTogMCwgeDI6IDMsIHkyOiAzLCBseDogMi43MiwgbHk6IDEuNSwgY29sb3I6ICcjMTBCOTgxJywgdGFnOiAnQicgfSxcbiAgICAgIHsgeDE6IDAsIHkxOiAzLCB4MjogMywgeTI6IDMsIGx4OiAxLjUsIGx5OiAyLjc0LCBjb2xvcjogJyMxMEI5ODEnLCB0YWc6ICdCJyB9LFxuICAgICAgLy8gQzogVSByaWdodCA8LT4gUiB0b3BcbiAgICAgIHsgeDE6IDYsIHkxOiAwLCB4MjogNiwgeTI6IDMsIGx4OiA2LjI4LCBseTogMS41LCBjb2xvcjogJyNGNTlFMEInLCB0YWc6ICdDJyB9LFxuICAgICAgeyB4MTogNiwgeTE6IDMsIHgyOiA5LCB5MjogMywgbHg6IDcuNSwgbHk6IDIuNzQsIGNvbG9yOiAnI0Y1OUUwQicsIHRhZzogJ0MnIH0sXG4gICAgICAvLyBEOiBEIGJvdHRvbSA8LT4gQiBib3R0b21cbiAgICAgIHsgeDE6IDMsIHkxOiA5LCB4MjogNiwgeTI6IDksIGx4OiA0LjUsIGx5OiA5LjI4LCBjb2xvcjogJyNGNDNGNUUnLCB0YWc6ICdEJyB9LFxuICAgICAgeyB4MTogOSwgeTE6IDYsIHgyOiAxMiwgeTI6IDYsIGx4OiAxMC41LCBseTogNi4yOCwgY29sb3I6ICcjRjQzRjVFJywgdGFnOiAnRCcgfSxcbiAgICAgIC8vIEU6IEQgbGVmdCA8LT4gTCBib3R0b21cbiAgICAgIHsgeDE6IDMsIHkxOiA2LCB4MjogMywgeTI6IDksIGx4OiAyLjcyLCBseTogNy41LCBjb2xvcjogJyMwNkI2RDQnLCB0YWc6ICdFJyB9LFxuICAgICAgeyB4MTogMCwgeTE6IDYsIHgyOiAzLCB5MjogNiwgbHg6IDEuNSwgbHk6IDYuMjgsIGNvbG9yOiAnIzA2QjZENCcsIHRhZzogJ0UnIH0sXG4gICAgICAvLyBGOiBEIHJpZ2h0IDwtPiBSIGJvdHRvbVxuICAgICAgeyB4MTogNiwgeTE6IDYsIHgyOiA2LCB5MjogOSwgbHg6IDYuMjgsIGx5OiA3LjUsIGNvbG9yOiAnI0Y5NzMxNicsIHRhZzogJ0YnIH0sXG4gICAgICB7IHgxOiA2LCB5MTogNiwgeDI6IDksIHkyOiA2LCBseDogNy41LCBseTogNi4yOCwgY29sb3I6ICcjRjk3MzE2JywgdGFnOiAnRicgfSxcbiAgICAgIC8vIEc6IEwgbGVmdCA8LT4gQiByaWdodFxuICAgICAgeyB4MTogMCwgeTE6IDMsIHgyOiAwLCB5MjogNiwgbHg6IC0wLjI2LCBseTogNC41LCBjb2xvcjogJyMyNTYzRUInLCB0YWc6ICdHJyB9LFxuICAgICAgeyB4MTogMTIsIHkxOiAzLCB4MjogMTIsIHkyOiA2LCBseDogMTIuMjYsIGx5OiA0LjUsIGNvbG9yOiAnIzI1NjNFQicsIHRhZzogJ0cnIH0sXG4gICAgXTtcblxuICAgIGNvbnN0IGJhZGdlRm9udCA9IE1hdGgubWF4KDgsIE1hdGgucm91bmQoY2VsbCAqIDAuMykpO1xuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LmxpbmVDYXAgPSAncm91bmQnO1xuICAgIGN0eC5mb250ID0gYDcwMCAke2JhZGdlRm9udH1weCBcIlNwYWNlTW9ub1wiLCBtb25vc3BhY2VgO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG5cbiAgICBmb3IgKGNvbnN0IGUgb2YgZWRnZXMpIHtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9IGUuY29sb3I7XG4gICAgICBjdHgubGluZVdpZHRoID0gMy4yO1xuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4Lm1vdmVUbyhvcmlnaW5YICsgZS54MSAqIGNlbGwsIG9yaWdpblkgKyBlLnkxICogY2VsbCk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyBlLngyICogY2VsbCwgb3JpZ2luWSArIGUueTIgKiBjZWxsKTtcbiAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgY29uc3QgYnggPSBvcmlnaW5YICsgZS5seCAqIGNlbGw7XG4gICAgICBjb25zdCBieSA9IG9yaWdpblkgKyBlLmx5ICogY2VsbDtcbiAgICAgIGN0eC5maWxsU3R5bGUgPSBlLmNvbG9yO1xuICAgICAgY3R4LmZpbGxUZXh0KGUudGFnLCBieCwgYnkpO1xuICAgIH1cbiAgICBjdHgucmVzdG9yZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJPZGRFdmVuTWFya2VycyhcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBwdXp6bGU6IFB1enpsZURhdGEsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgbWFwID0gcHV6emxlLm9kZEV2ZW5NYXAhO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgcHV6emxlLnJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBwdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgIGNvbnN0IG1hcmtlciA9IG1hcFtyXVtjXTtcbiAgICAgICAgaWYgKG1hcmtlciA9PT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGN4ID0gb3JpZ2luWCArIChjICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGNvbnN0IGN5ID0gb3JpZ2luWSArIChyICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGlmIChtYXJrZXIgPT09IDEpIHtcbiAgICAgICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICAgICAgY3R4LmFyYyhjeCwgY3ksIGNlbGwgKiAwLjM3LCAwLCBNYXRoLlBJICogMik7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDc5LCA3MCwgMjI5LCAwLjEzKSc7XG4gICAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgICBjdHguc3Ryb2tlU3R5bGUgPSAncmdiYSg3OSwgNzAsIDIyOSwgMC4zMiknO1xuICAgICAgICAgIGN0eC5saW5lV2lkdGggPSAxLjI1O1xuICAgICAgICAgIGN0eC5zdHJva2UoKTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBjb25zdCBzID0gY2VsbCAqIDAuNjg7XG4gICAgICAgICAgdGhpcy5yb3VuZFJlY3RQYXRoKGN0eCwgY3ggLSBzIC8gMiwgY3kgLSBzIC8gMiwgcywgcywgY2VsbCAqIDAuMTIpO1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSAncmdiYSgyMTcsIDExOSwgNiwgMC4xMyknO1xuICAgICAgICAgIGN0eC5maWxsKCk7XG4gICAgICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMjE3LCAxMTksIDYsIDAuMzIpJztcbiAgICAgICAgICBjdHgubGluZVdpZHRoID0gMS4yNTtcbiAgICAgICAgICBjdHguc3Ryb2tlKCk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHJlbmRlckNvbnNlY3V0aXZlQmFycyhcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBwdXp6bGU6IFB1enpsZURhdGEsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgY0ggPSBwdXp6bGUuY29uc2VjdXRpdmVIITtcbiAgICBjb25zdCBjViA9IHB1enpsZS5jb25zZWN1dGl2ZVYhO1xuICAgIGNvbnN0IG4gPSBwdXp6bGUuc2l6ZTtcbiAgICBjb25zdCBiYXJMb25nID0gY2VsbCAqIDAuMzQ7XG4gICAgY29uc3QgYmFyVGhpY2sgPSBNYXRoLm1heCg1LCBjZWxsICogMC4xNCk7XG5cbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5maWxsU3R5bGUgPSAnI0ZGRkZGRic7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyMxRTI5M0InO1xuICAgIGN0eC5saW5lV2lkdGggPSAxLjY7XG5cbiAgICAvLyBIb3Jpem9udGFsIG5laWdoYm9ycyAtPiB2ZXJ0aWNhbCBiYXIgb24gc2hhcmVkIHZlcnRpY2FsIGVkZ2VcbiAgICBmb3IgKGxldCByID0gMDsgciA8IG47IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBuIC0gMTsgYysrKSB7XG4gICAgICAgIGlmICghY0hbcl1bY10pIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBleCA9IG9yaWdpblggKyAoYyArIDEpICogY2VsbDtcbiAgICAgICAgY29uc3QgZXkgPSBvcmlnaW5ZICsgKHIgKyAwLjUpICogY2VsbDtcbiAgICAgICAgdGhpcy5yb3VuZFJlY3RQYXRoKFxuICAgICAgICAgIGN0eCxcbiAgICAgICAgICBleCAtIGJhclRoaWNrIC8gMixcbiAgICAgICAgICBleSAtIGJhckxvbmcgLyAyLFxuICAgICAgICAgIGJhclRoaWNrLFxuICAgICAgICAgIGJhckxvbmcsXG4gICAgICAgICAgYmFyVGhpY2sgLyAyXG4gICAgICAgICk7XG4gICAgICAgIGN0eC5maWxsKCk7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBWZXJ0aWNhbCBuZWlnaGJvcnMgLT4gaG9yaXpvbnRhbCBiYXIgb24gc2hhcmVkIGhvcml6b250YWwgZWRnZVxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbiAtIDE7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBuOyBjKyspIHtcbiAgICAgICAgaWYgKCFjVltyXVtjXSkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGV4ID0gb3JpZ2luWCArIChjICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGNvbnN0IGV5ID0gb3JpZ2luWSArIChyICsgMSkgKiBjZWxsO1xuICAgICAgICB0aGlzLnJvdW5kUmVjdFBhdGgoXG4gICAgICAgICAgY3R4LFxuICAgICAgICAgIGV4IC0gYmFyTG9uZyAvIDIsXG4gICAgICAgICAgZXkgLSBiYXJUaGljayAvIDIsXG4gICAgICAgICAgYmFyTG9uZyxcbiAgICAgICAgICBiYXJUaGljayxcbiAgICAgICAgICBiYXJUaGljayAvIDJcbiAgICAgICAgKTtcbiAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuICAgICAgfVxuICAgIH1cbiAgICBjdHgucmVzdG9yZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJTa3lzY3JhcGVyQ2x1ZXMoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgcHV6emxlOiBQdXp6bGVEYXRhLFxuICAgIHZhbHVlczogbnVtYmVyW11bXSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBza3kgPSBwdXp6bGUuc2t5c2NyYXBlcnMhO1xuICAgIGNvbnN0IG4gPSBwdXp6bGUuc2l6ZTtcbiAgICBjb25zdCBmb250UHggPSBNYXRoLm1heCgxMSwgTWF0aC5yb3VuZChjZWxsICogMC4zOCkpO1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguZm9udCA9IGA3MDAgJHtmb250UHh9cHggXCJTcGFjZU1vbm9cIiwgbW9ub3NwYWNlYDtcbiAgICBjdHgudGV4dEFsaWduID0gJ2NlbnRlcic7XG4gICAgY3R4LnRleHRCYXNlbGluZSA9ICdtaWRkbGUnO1xuXG4gICAgY29uc3QgY29sU29sdmVkID0gKGM6IG51bWJlcikgPT4ge1xuICAgICAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICAgICAgaWYgKHZhbHVlc1tyXVtjXSAhPT0gcHV6emxlLnNvbHV0aW9uW3JdW2NdKSByZXR1cm4gZmFsc2U7XG4gICAgICB9XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9O1xuICAgIGNvbnN0IHJvd1NvbHZlZCA9IChyOiBudW1iZXIpID0+IHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgICAgIGlmICh2YWx1ZXNbcl1bY10gIT09IHB1enpsZS5zb2x1dGlvbltyXVtjXSkgcmV0dXJuIGZhbHNlO1xuICAgICAgfVxuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfTtcblxuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgICBjb25zdCBkb25lID0gY29sU29sdmVkKGMpO1xuICAgICAgY29uc3QgY3ggPSBvcmlnaW5YICsgKGMgKyAwLjUpICogY2VsbDtcbiAgICAgIGlmIChza3kudG9wW2NdID4gMCkge1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gZG9uZSA/ICcjMDU5NjY5JyA6ICcjMkU1OEI4JztcbiAgICAgICAgY3R4LmZpbGxUZXh0KFN0cmluZyhza3kudG9wW2NdKSwgY3gsIG9yaWdpblkgLSBjZWxsICogMC40NCk7XG4gICAgICB9XG4gICAgICBpZiAoc2t5LmJvdHRvbVtjXSA+IDApIHtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGRvbmUgPyAnIzA1OTY2OScgOiAnIzJFNThCOCc7XG4gICAgICAgIGN0eC5maWxsVGV4dChTdHJpbmcoc2t5LmJvdHRvbVtjXSksIGN4LCBvcmlnaW5ZICsgbiAqIGNlbGwgKyBjZWxsICogMC40NCk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICAgIGNvbnN0IGRvbmUgPSByb3dTb2x2ZWQocik7XG4gICAgICBjb25zdCBjeSA9IG9yaWdpblkgKyAociArIDAuNSkgKiBjZWxsO1xuICAgICAgaWYgKHNreS5sZWZ0W3JdID4gMCkge1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gZG9uZSA/ICcjMDU5NjY5JyA6ICcjMkU1OEI4JztcbiAgICAgICAgY3R4LmZpbGxUZXh0KFN0cmluZyhza3kubGVmdFtyXSksIG9yaWdpblggLSBjZWxsICogMC40NCwgY3kpO1xuICAgICAgfVxuICAgICAgaWYgKHNreS5yaWdodFtyXSA+IDApIHtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGRvbmUgPyAnIzA1OTY2OScgOiAnIzJFNThCOCc7XG4gICAgICAgIGN0eC5maWxsVGV4dChTdHJpbmcoc2t5LnJpZ2h0W3JdKSwgb3JpZ2luWCArIG4gKiBjZWxsICsgY2VsbCAqIDAuNDQsIGN5KTtcbiAgICAgIH1cbiAgICB9XG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyQXJyb3dzKFxuICAgIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJELFxuICAgIHB1enpsZTogUHV6emxlRGF0YSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBhcnJvd3MgPSBwdXp6bGUuYXJyb3dzITtcbiAgICBjb25zdCBidWxiUiA9IGNlbGwgKiAwLjM3O1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHgubGluZUNhcCA9ICdyb3VuZCc7XG4gICAgY3R4LmxpbmVKb2luID0gJ3JvdW5kJztcblxuICAgIGZvciAoY29uc3QgYXJyb3cgb2YgYXJyb3dzKSB7XG4gICAgICBjb25zdCBbYnIsIGJjXSA9IGFycm93LmJ1bGI7XG4gICAgICBjb25zdCBieCA9IG9yaWdpblggKyAoYmMgKyAwLjUpICogY2VsbDtcbiAgICAgIGNvbnN0IGJ5ID0gb3JpZ2luWSArIChiciArIDAuNSkgKiBjZWxsO1xuXG4gICAgICAvLyBCdWxiIGNpcmNsZVxuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4LmFyYyhieCwgYnksIGJ1bGJSLCAwLCBNYXRoLlBJICogMik7XG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMTQsIDExNiwgMTQ0LCAwLjExKSc7XG4gICAgICBjdHguZmlsbCgpO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMTQsIDExNiwgMTQ0LCAwLjU1KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gMjtcbiAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgaWYgKGFycm93LnNoYWZ0Lmxlbmd0aCA9PT0gMCkgY29udGludWU7XG4gICAgICBjb25zdCBwdHMgPSBhcnJvdy5zaGFmdC5tYXAoKFtzciwgc2NdKSA9PiAoe1xuICAgICAgICB4OiBvcmlnaW5YICsgKHNjICsgMC41KSAqIGNlbGwsXG4gICAgICAgIHk6IG9yaWdpblkgKyAoc3IgKyAwLjUpICogY2VsbCxcbiAgICAgIH0pKTtcblxuICAgICAgLy8gU3RhcnQgc2hhZnQgYXQgdGhlIGNpcmN1bWZlcmVuY2Ugb2YgdGhlIGJ1bGIgY2lyY2xlXG4gICAgICBjb25zdCBkeDAgPSBwdHNbMF0ueCAtIGJ4O1xuICAgICAgY29uc3QgZHkwID0gcHRzWzBdLnkgLSBieTtcbiAgICAgIGNvbnN0IGxlbjAgPSBNYXRoLmh5cG90KGR4MCwgZHkwKSB8fCAxO1xuICAgICAgY29uc3Qgc3RhcnRYID0gYnggKyAoZHgwIC8gbGVuMCkgKiBidWxiUjtcbiAgICAgIGNvbnN0IHN0YXJ0WSA9IGJ5ICsgKGR5MCAvIGxlbjApICogYnVsYlI7XG5cbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5tb3ZlVG8oc3RhcnRYLCBzdGFydFkpO1xuICAgICAgZm9yIChjb25zdCBwdCBvZiBwdHMpIHtcbiAgICAgICAgY3R4LmxpbmVUbyhwdC54LCBwdC55KTtcbiAgICAgIH1cbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDE0LCAxMTYsIDE0NCwgMC40OCknO1xuICAgICAgY3R4LmxpbmVXaWR0aCA9IE1hdGgubWF4KDIuMiwgY2VsbCAqIDAuMDgpO1xuICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICAvLyBBcnJvd2hlYWQgYXQgdGhlIGxhc3Qgc2hhZnQgY2VsbFxuICAgICAgY29uc3QgdGlwID0gcHRzW3B0cy5sZW5ndGggLSAxXTtcbiAgICAgIGNvbnN0IHByZXYgPSBwdHMubGVuZ3RoID49IDIgPyBwdHNbcHRzLmxlbmd0aCAtIDJdIDogeyB4OiBieCwgeTogYnkgfTtcbiAgICAgIGNvbnN0IGFuZyA9IE1hdGguYXRhbjIodGlwLnkgLSBwcmV2LnksIHRpcC54IC0gcHJldi54KTtcbiAgICAgIGNvbnN0IGhlYWRMZW4gPSBjZWxsICogMC4yNDtcblxuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4Lm1vdmVUbyhcbiAgICAgICAgdGlwLnggLSBNYXRoLmNvcyhhbmcgLSAwLjU1KSAqIGhlYWRMZW4sXG4gICAgICAgIHRpcC55IC0gTWF0aC5zaW4oYW5nIC0gMC41NSkgKiBoZWFkTGVuXG4gICAgICApO1xuICAgICAgY3R4LmxpbmVUbyh0aXAueCwgdGlwLnkpO1xuICAgICAgY3R4LmxpbmVUbyhcbiAgICAgICAgdGlwLnggLSBNYXRoLmNvcyhhbmcgKyAwLjU1KSAqIGhlYWRMZW4sXG4gICAgICAgIHRpcC55IC0gTWF0aC5zaW4oYW5nICsgMC41NSkgKiBoZWFkTGVuXG4gICAgICApO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMTQsIDExNiwgMTQ0LCAwLjY1KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gTWF0aC5tYXgoMi4yLCBjZWxsICogMC4wOCk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG4gICAgfVxuXG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyQ2VsbE5vdGVzKFxuICAgIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJELFxuICAgIGNlbGxOb3RlczogU2V0PG51bWJlcj4sXG4gICAgeDogbnVtYmVyLFxuICAgIHk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXIsXG4gICAgbWF4RGlnaXQ6IG51bWJlcixcbiAgICBpc0tpbGxlcjogYm9vbGVhblxuICApOiB2b2lkIHtcbiAgICBjb25zdCBjb2xzID0gbWF4RGlnaXQgPT09IDQgPyAyIDogbWF4RGlnaXQgPT09IDYgPyAzIDogbWF4RGlnaXQgPT09IDkgPyAzIDogNDtcbiAgICBjb25zdCByb3dzID0gTWF0aC5jZWlsKG1heERpZ2l0IC8gY29scyk7XG4gICAgY29uc3QgdG9wSW5zZXQgPSBpc0tpbGxlciA/IGNlbGwgKiAwLjI0IDogY2VsbCAqIDAuMDg7XG4gICAgY29uc3QgcGFkWCA9IGNlbGwgKiAwLjA4O1xuICAgIGNvbnN0IHBhZEIgPSBjZWxsICogMC4wNjtcbiAgICBjb25zdCBhdmFpbFcgPSBjZWxsIC0gcGFkWCAqIDI7XG4gICAgY29uc3QgYXZhaWxIID0gY2VsbCAtIHRvcEluc2V0IC0gcGFkQjtcbiAgICBjb25zdCBzdWJXID0gYXZhaWxXIC8gY29scztcbiAgICBjb25zdCBzdWJIID0gYXZhaWxIIC8gcm93cztcbiAgICBjb25zdCBmb250UHggPSBNYXRoLm1heCg2LCBNYXRoLmZsb29yKE1hdGgubWluKHN1YlcsIHN1YkgpICogMC44NCkpO1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguZm9udCA9IGA2MDAgJHtmb250UHh9cHggXCJWYXJlbGFSb3VuZFwiLCBzYW5zLXNlcmlmYDtcbiAgICBjdHguZmlsbFN0eWxlID0gJyM2NDc0OEInO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG5cbiAgICBjZWxsTm90ZXMuZm9yRWFjaCgoZCkgPT4ge1xuICAgICAgY29uc3QgaWR4ID0gZCAtIDE7XG4gICAgICBjb25zdCBuciA9IE1hdGguZmxvb3IoaWR4IC8gY29scyk7XG4gICAgICBjb25zdCBuYyA9IGlkeCAlIGNvbHM7XG4gICAgICBjb25zdCBueCA9IHggKyBwYWRYICsgKG5jICsgMC41KSAqIHN1Ylc7XG4gICAgICBjb25zdCBueSA9IHkgKyB0b3BJbnNldCArIChuciArIDAuNSkgKiBzdWJIO1xuICAgICAgY3R4LmZpbGxUZXh0KGRpZ2l0VG9TeW1ib2woZCksIG54LCBueSk7XG4gICAgfSk7XG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyS2lsbGVyQ2FnZXMoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgcHV6emxlOiBQdXp6bGVEYXRhLFxuICAgIHZhbHVlczogbnVtYmVyW11bXSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBjYWdlcyA9IHB1enpsZS5jYWdlcztcbiAgICBjb25zdCBpZEdyaWQgPSB0aGlzLmNhZ2VJZEdyaWQ7XG4gICAgaWYgKCFjYWdlcyB8fCAhaWRHcmlkKSByZXR1cm47XG5cbiAgICBjb25zdCBpbnNldCA9IE1hdGgubWF4KDIuNSwgY2VsbCAqIDAuMDg1KTtcbiAgICBjb25zdCBzaXplID0gcHV6emxlLnNpemU7XG5cbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjNjQ3NDhCJztcbiAgICBjdHgubGluZVdpZHRoID0gMS4xO1xuICAgIGN0eC5zZXRMaW5lRGFzaChbMy41LCAyLjVdKTtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBjb25zdCBjaWQgPSBpZEdyaWRbcl1bY107XG4gICAgICAgIGlmIChjaWQgPT09IC0xKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgeCA9IG9yaWdpblggKyBjICogY2VsbDtcbiAgICAgICAgY29uc3QgeSA9IG9yaWdpblkgKyByICogY2VsbDtcblxuICAgICAgICBjb25zdCBzYW1lVG9wID0gciA+IDAgJiYgaWRHcmlkW3IgLSAxXVtjXSA9PT0gY2lkO1xuICAgICAgICBjb25zdCBzYW1lQm90dG9tID0gciA8IHNpemUgLSAxICYmIGlkR3JpZFtyICsgMV1bY10gPT09IGNpZDtcbiAgICAgICAgY29uc3Qgc2FtZUxlZnQgPSBjID4gMCAmJiBpZEdyaWRbcl1bYyAtIDFdID09PSBjaWQ7XG4gICAgICAgIGNvbnN0IHNhbWVSaWdodCA9IGMgPCBzaXplIC0gMSAmJiBpZEdyaWRbcl1bYyArIDFdID09PSBjaWQ7XG5cbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBpZiAoIXNhbWVUb3ApIHtcbiAgICAgICAgICBjdHgubW92ZVRvKHNhbWVMZWZ0ID8geCA6IHggKyBpbnNldCwgeSArIGluc2V0KTtcbiAgICAgICAgICBjdHgubGluZVRvKHNhbWVSaWdodCA/IHggKyBjZWxsIDogeCArIGNlbGwgLSBpbnNldCwgeSArIGluc2V0KTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoIXNhbWVCb3R0b20pIHtcbiAgICAgICAgICBjdHgubW92ZVRvKHNhbWVMZWZ0ID8geCA6IHggKyBpbnNldCwgeSArIGNlbGwgLSBpbnNldCk7XG4gICAgICAgICAgY3R4LmxpbmVUbyhzYW1lUmlnaHQgPyB4ICsgY2VsbCA6IHggKyBjZWxsIC0gaW5zZXQsIHkgKyBjZWxsIC0gaW5zZXQpO1xuICAgICAgICB9XG4gICAgICAgIGlmICghc2FtZUxlZnQpIHtcbiAgICAgICAgICBjdHgubW92ZVRvKHggKyBpbnNldCwgc2FtZVRvcCA/IHkgOiB5ICsgaW5zZXQpO1xuICAgICAgICAgIGN0eC5saW5lVG8oeCArIGluc2V0LCBzYW1lQm90dG9tID8geSArIGNlbGwgOiB5ICsgY2VsbCAtIGluc2V0KTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoIXNhbWVSaWdodCkge1xuICAgICAgICAgIGN0eC5tb3ZlVG8oeCArIGNlbGwgLSBpbnNldCwgc2FtZVRvcCA/IHkgOiB5ICsgaW5zZXQpO1xuICAgICAgICAgIGN0eC5saW5lVG8oeCArIGNlbGwgLSBpbnNldCwgc2FtZUJvdHRvbSA/IHkgKyBjZWxsIDogeSArIGNlbGwgLSBpbnNldCk7XG4gICAgICAgIH1cbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuICAgICAgfVxuICAgIH1cblxuICAgIGN0eC5zZXRMaW5lRGFzaChbXSk7XG4gICAgY29uc3QgYmFkZ2VGb250ID0gTWF0aC5tYXgoOCwgTWF0aC5yb3VuZChjZWxsICogMC4yNSkpO1xuICAgIGN0eC5mb250ID0gYDcwMCAke2JhZGdlRm9udH1weCBcIlNwYWNlTW9ub1wiLCBtb25vc3BhY2VgO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnbGVmdCc7XG4gICAgY3R4LnRleHRCYXNlbGluZSA9ICd0b3AnO1xuXG4gICAgZm9yIChjb25zdCBjYWdlIG9mIGNhZ2VzKSB7XG4gICAgICBjb25zdCBbYXIsIGFjXSA9IGNhZ2UuYW5jaG9yO1xuICAgICAgY29uc3QgeCA9IG9yaWdpblggKyBhYyAqIGNlbGwgKyAyLjU7XG4gICAgICBjb25zdCB5ID0gb3JpZ2luWSArIGFyICogY2VsbCArIDI7XG5cbiAgICAgIGxldCBhbGxGaWxsZWQgPSB0cnVlO1xuICAgICAgbGV0IGN1cnJlbnRTdW0gPSAwO1xuICAgICAgZm9yIChjb25zdCBbY3IsIGNjXSBvZiBjYWdlLmNlbGxzKSB7XG4gICAgICAgIGlmICh2YWx1ZXNbY3JdW2NjXSA9PT0gMCkge1xuICAgICAgICAgIGFsbEZpbGxlZCA9IGZhbHNlO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIGN1cnJlbnRTdW0gKz0gdmFsdWVzW2NyXVtjY107XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGNvbnN0IHN1bVdyb25nID0gYWxsRmlsbGVkICYmIGN1cnJlbnRTdW0gIT09IGNhZ2Uuc3VtO1xuICAgICAgY29uc3QgbGFiZWwgPSBTdHJpbmcoY2FnZS5zdW0pO1xuICAgICAgY29uc3QgdHcgPSBjdHgubWVhc3VyZVRleHQobGFiZWwpLndpZHRoO1xuXG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMjU1LCAyNTUsIDI1NSwgMC44OCknO1xuICAgICAgY3R4LmZpbGxSZWN0KHggLSAxLCB5IC0gMC41LCB0dyArIDIuNSwgYmFkZ2VGb250ICsgMSk7XG4gICAgICBjdHguZmlsbFN0eWxlID0gc3VtV3JvbmcgPyAnI0RDMjYyNicgOiAnIzMzNDE1NSc7XG4gICAgICBjdHguZmlsbFRleHQobGFiZWwsIHgsIHkpO1xuICAgIH1cblxuICAgIGN0eC5yZXN0b3JlKCk7XG4gIH1cblxuICBwcml2YXRlIHJvdW5kUmVjdFBhdGgoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgeDogbnVtYmVyLFxuICAgIHk6IG51bWJlcixcbiAgICB3OiBudW1iZXIsXG4gICAgaDogbnVtYmVyLFxuICAgIHI6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbyh4ICsgciwgeSk7XG4gICAgY3R4LmFyY1RvKHggKyB3LCB5LCB4ICsgdywgeSArIGgsIHIpO1xuICAgIGN0eC5hcmNUbyh4ICsgdywgeSArIGgsIHgsIHkgKyBoLCByKTtcbiAgICBjdHguYXJjVG8oeCwgeSArIGgsIHgsIHksIHIpO1xuICAgIGN0eC5hcmNUbyh4LCB5LCB4ICsgdywgeSwgcik7XG4gICAgY3R4LmNsb3NlUGF0aCgpO1xuICB9XG59XG4iLCAiaW1wb3J0IHsgbG9hZFN0YXRlLCBzYXZlU3RhdGUgfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L3BsYXRmb3JtJztcbmltcG9ydCB7XG4gIERpZmZpY3VsdHlJZCxcbiAgR2FtZVNldHRpbmdzLFxuICBHcmlkU2l6ZSxcbiAgTGFuZ3VhZ2UsXG4gIExlYWRlcmJvYXJkRW50cnksXG4gIFNjb3JlQnJlYWtkb3duLFxuICBWYXJpYW50SWQsXG4gIGdldERpZmZpY3VsdHlDb25maWcsXG4gIGdldEdyaWRTaXplQ29uZmlnLFxuICBnZXRWYXJpYW50Q29uZmlnLFxufSBmcm9tICcuL3R5cGVzJztcblxuY29uc3QgS0VZX1NFVFRJTkdTID0gJ3N1ZG9rdV9zZXR0aW5nc192MSc7XG5jb25zdCBLRVlfTEVBREVSQk9BUkQgPSAnc3Vkb2t1X2xlYWRlcmJvYXJkX3YxJztcbmNvbnN0IEtFWV9OSUNLTkFNRSA9ICdzdWRva3Vfbmlja25hbWVfdjEnO1xuY29uc3QgS0VZX0JFU1RfU0NPUkUgPSAnc3Vkb2t1X2Jlc3Rfc2NvcmVfdjEnO1xuY29uc3QgTE9DQUxfTEFOR19LRVkgPSAnc3Vkb2t1X2xhbmdfdjEnO1xuXG5leHBvcnQgZnVuY3Rpb24gcmVhZENhY2hlZExhbmd1YWdlKCk6IExhbmd1YWdlIHtcbiAgdHJ5IHtcbiAgICBjb25zdCB2YWwgPSB3aW5kb3cubG9jYWxTdG9yYWdlLmdldEl0ZW0oTE9DQUxfTEFOR19LRVkpO1xuICAgIGlmICh2YWwgPT09ICd6aCcgfHwgdmFsID09PSAnZW4nKSByZXR1cm4gdmFsO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgc3RvcmFnZSBhY2Nlc3MgZXJyb3JzIGluIHJlc3RyaWN0ZWQgaWZyYW1lc1xuICB9XG4gIHJldHVybiAnZW4nO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gd3JpdGVDYWNoZWRMYW5ndWFnZShsYW5nOiBMYW5ndWFnZSk6IHZvaWQge1xuICB0cnkge1xuICAgIHdpbmRvdy5sb2NhbFN0b3JhZ2Uuc2V0SXRlbShMT0NBTF9MQU5HX0tFWSwgbGFuZyk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBzdG9yYWdlIGFjY2VzcyBlcnJvcnNcbiAgfVxufVxuXG5leHBvcnQgY29uc3QgREVGQVVMVF9TRVRUSU5HUzogR2FtZVNldHRpbmdzID0ge1xuICBsYW5ndWFnZTogJ2VuJyxcbiAgbXVzaWNFbmFibGVkOiB0cnVlLFxuICBzZnhFbmFibGVkOiB0cnVlLFxuICBhdXRvQ2xlYXJOb3RlczogdHJ1ZSxcbiAgaGlnaGxpZ2h0U2FtZURpZ2l0czogdHJ1ZSxcbn07XG5cbmNvbnN0IFNFRURfTEVBREVSQk9BUkQ6IExlYWRlcmJvYXJkRW50cnlbXSA9IFtcbiAge1xuICAgIGlkOiAnc2VlZC1zYW11cmFpJyxcbiAgICBuaWNrbmFtZTogJ1NIT0dVTl81JyxcbiAgICB2YXJpYW50OiAnc2FtdXJhaScsXG4gICAgc2l6ZTogOSxcbiAgICBkaWZmaWN1bHR5OiAnbWVkaXVtJyxcbiAgICBzY29yZTogNzY4MCxcbiAgICB0aW1lU2Vjb25kczogODQwLFxuICAgIG1pc3Rha2VzOiAwLFxuICAgIGNyZWF0ZWRBdDogMTcwMDAwMDAwOTAwMCxcbiAgICBpc1NlZWQ6IHRydWUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NlZWQtMScsXG4gICAgbmlja25hbWU6ICdMT0dJQ19BQ0UnLFxuICAgIHZhcmlhbnQ6ICdjbGFzc2ljJyxcbiAgICBzaXplOiA5LFxuICAgIGRpZmZpY3VsdHk6ICdoYXJkJyxcbiAgICBzY29yZTogNTgyMCxcbiAgICB0aW1lU2Vjb25kczogMzE4LFxuICAgIG1pc3Rha2VzOiAwLFxuICAgIGNyZWF0ZWRBdDogMTcwMDAwMDAwMTAwMCxcbiAgICBpc1NlZWQ6IHRydWUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NlZWQtMicsXG4gICAgbmlja25hbWU6ICdOT1ZBXzknLFxuICAgIHZhcmlhbnQ6ICdraWxsZXInLFxuICAgIHNpemU6IDksXG4gICAgZGlmZmljdWx0eTogJ21lZGl1bScsXG4gICAgc2NvcmU6IDUxNDAsXG4gICAgdGltZVNlY29uZHM6IDM5MixcbiAgICBtaXN0YWtlczogMSxcbiAgICBjcmVhdGVkQXQ6IDE3MDAwMDAwMDIwMDAsXG4gICAgaXNTZWVkOiB0cnVlLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzZWVkLWN1YmUnLFxuICAgIG5pY2tuYW1lOiAnSFlQRVJDVUJFJyxcbiAgICB2YXJpYW50OiAnY3ViZW5ldCcsXG4gICAgc2l6ZTogOSxcbiAgICBkaWZmaWN1bHR5OiAnbWVkaXVtJyxcbiAgICBzY29yZTogNDg2MCxcbiAgICB0aW1lU2Vjb25kczogMjk1LFxuICAgIG1pc3Rha2VzOiAwLFxuICAgIGNyZWF0ZWRBdDogMTcwMDAwMDAwODAwMCxcbiAgICBpc1NlZWQ6IHRydWUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NlZWQtamlnc2F3JyxcbiAgICBuaWNrbmFtZTogJ1BPTFlfUFJPJyxcbiAgICB2YXJpYW50OiAnamlnc2F3JyxcbiAgICBzaXplOiA5LFxuICAgIGRpZmZpY3VsdHk6ICdtZWRpdW0nLFxuICAgIHNjb3JlOiA0NTIwLFxuICAgIHRpbWVTZWNvbmRzOiAzNDAsXG4gICAgbWlzdGFrZXM6IDAsXG4gICAgY3JlYXRlZEF0OiAxNzAwMDAwMDA3MDAwLFxuICAgIGlzU2VlZDogdHJ1ZSxcbiAgfSxcbiAge1xuICAgIGlkOiAnc2VlZC0zJyxcbiAgICBuaWNrbmFtZTogJ0hFWF9NSU5EJyxcbiAgICB2YXJpYW50OiAnY2xhc3NpYycsXG4gICAgc2l6ZTogMTYsXG4gICAgZGlmZmljdWx0eTogJ2Vhc3knLFxuICAgIHNjb3JlOiA0MzgwLFxuICAgIHRpbWVTZWNvbmRzOiA2MTUsXG4gICAgbWlzdGFrZXM6IDAsXG4gICAgY3JlYXRlZEF0OiAxNzAwMDAwMDAzMDAwLFxuICAgIGlzU2VlZDogdHJ1ZSxcbiAgfSxcbiAge1xuICAgIGlkOiAnc2VlZC00JyxcbiAgICBuaWNrbmFtZTogJ1hfU09MVkVSJyxcbiAgICB2YXJpYW50OiAnZGlhZ29uYWwnLFxuICAgIHNpemU6IDksXG4gICAgZGlmZmljdWx0eTogJ21lZGl1bScsXG4gICAgc2NvcmU6IDQxMjAsXG4gICAgdGltZVNlY29uZHM6IDI4NSxcbiAgICBtaXN0YWtlczogMCxcbiAgICBjcmVhdGVkQXQ6IDE3MDAwMDAwMDQwMDAsXG4gICAgaXNTZWVkOiB0cnVlLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzZWVkLXNreScsXG4gICAgbmlja25hbWU6ICdTS1lMSU5FXzYnLFxuICAgIHZhcmlhbnQ6ICdza3lzY3JhcGVyJyxcbiAgICBzaXplOiA2LFxuICAgIGRpZmZpY3VsdHk6ICdtZWRpdW0nLFxuICAgIHNjb3JlOiAzNjQwLFxuICAgIHRpbWVTZWNvbmRzOiAxNjgsXG4gICAgbWlzdGFrZXM6IDAsXG4gICAgY3JlYXRlZEF0OiAxNzAwMDAwMDEwMDAwLFxuICAgIGlzU2VlZDogdHJ1ZSxcbiAgfSxcbiAge1xuICAgIGlkOiAnc2VlZC02JyxcbiAgICBuaWNrbmFtZTogJ1NXSUZUXzYnLFxuICAgIHZhcmlhbnQ6ICdjbGFzc2ljJyxcbiAgICBzaXplOiA2LFxuICAgIGRpZmZpY3VsdHk6ICdlYXN5JyxcbiAgICBzY29yZTogMTQ2MCxcbiAgICB0aW1lU2Vjb25kczogNzQsXG4gICAgbWlzdGFrZXM6IDAsXG4gICAgY3JlYXRlZEF0OiAxNzAwMDAwMDA2MDAwLFxuICAgIGlzU2VlZDogdHJ1ZSxcbiAgfSxcbl07XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBsb2FkU2V0dGluZ3MoKTogUHJvbWlzZTxHYW1lU2V0dGluZ3M+IHtcbiAgY29uc3QgY2FjaGVkTGFuZyA9IHJlYWRDYWNoZWRMYW5ndWFnZSgpO1xuICBjb25zdCByYXcgPSBhd2FpdCBsb2FkU3RhdGU8UGFydGlhbDxHYW1lU2V0dGluZ3M+IHwgbnVsbD4oS0VZX1NFVFRJTkdTLCBudWxsKTtcbiAgaWYgKCFyYXcgfHwgdHlwZW9mIHJhdyAhPT0gJ29iamVjdCcpIHtcbiAgICByZXR1cm4geyAuLi5ERUZBVUxUX1NFVFRJTkdTLCBsYW5ndWFnZTogY2FjaGVkTGFuZyB9O1xuICB9XG4gIGNvbnN0IGxhbmd1YWdlOiBMYW5ndWFnZSA9XG4gICAgcmF3Lmxhbmd1YWdlID09PSAnemgnIHx8IHJhdy5sYW5ndWFnZSA9PT0gJ2VuJyA/IHJhdy5sYW5ndWFnZSA6IGNhY2hlZExhbmc7XG4gIHdyaXRlQ2FjaGVkTGFuZ3VhZ2UobGFuZ3VhZ2UpO1xuICByZXR1cm4ge1xuICAgIGxhbmd1YWdlLFxuICAgIG11c2ljRW5hYmxlZDpcbiAgICAgIHR5cGVvZiByYXcubXVzaWNFbmFibGVkID09PSAnYm9vbGVhbidcbiAgICAgICAgPyByYXcubXVzaWNFbmFibGVkXG4gICAgICAgIDogREVGQVVMVF9TRVRUSU5HUy5tdXNpY0VuYWJsZWQsXG4gICAgc2Z4RW5hYmxlZDpcbiAgICAgIHR5cGVvZiByYXcuc2Z4RW5hYmxlZCA9PT0gJ2Jvb2xlYW4nXG4gICAgICAgID8gcmF3LnNmeEVuYWJsZWRcbiAgICAgICAgOiBERUZBVUxUX1NFVFRJTkdTLnNmeEVuYWJsZWQsXG4gICAgYXV0b0NsZWFyTm90ZXM6XG4gICAgICB0eXBlb2YgcmF3LmF1dG9DbGVhck5vdGVzID09PSAnYm9vbGVhbidcbiAgICAgICAgPyByYXcuYXV0b0NsZWFyTm90ZXNcbiAgICAgICAgOiBERUZBVUxUX1NFVFRJTkdTLmF1dG9DbGVhck5vdGVzLFxuICAgIGhpZ2hsaWdodFNhbWVEaWdpdHM6XG4gICAgICB0eXBlb2YgcmF3LmhpZ2hsaWdodFNhbWVEaWdpdHMgPT09ICdib29sZWFuJ1xuICAgICAgICA/IHJhdy5oaWdobGlnaHRTYW1lRGlnaXRzXG4gICAgICAgIDogREVGQVVMVF9TRVRUSU5HUy5oaWdobGlnaHRTYW1lRGlnaXRzLFxuICB9O1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2F2ZVNldHRpbmdzKHNldHRpbmdzOiBHYW1lU2V0dGluZ3MpOiBQcm9taXNlPHZvaWQ+IHtcbiAgd3JpdGVDYWNoZWRMYW5ndWFnZShzZXR0aW5ncy5sYW5ndWFnZSk7XG4gIGF3YWl0IHNhdmVTdGF0ZShLRVlfU0VUVElOR1MsIHNldHRpbmdzKTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWROaWNrbmFtZSgpOiBQcm9taXNlPHN0cmluZz4ge1xuICBjb25zdCByYXcgPSBhd2FpdCBsb2FkU3RhdGU8c3RyaW5nPihLRVlfTklDS05BTUUsICdQTEFZRVIgMScpO1xuICBpZiAodHlwZW9mIHJhdyAhPT0gJ3N0cmluZycgfHwgIXJhdy50cmltKCkpIHJldHVybiAnUExBWUVSIDEnO1xuICByZXR1cm4gc2FuaXRpemVOaWNrbmFtZShyYXcpO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2F2ZU5pY2tuYW1lKG5hbWU6IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICBhd2FpdCBzYXZlU3RhdGUoS0VZX05JQ0tOQU1FLCBzYW5pdGl6ZU5pY2tuYW1lKG5hbWUpKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHNhbml0aXplTmlja25hbWUocmF3OiBzdHJpbmcpOiBzdHJpbmcge1xuICBjb25zdCBjbGVhbmVkID0gcmF3XG4gICAgLnJlcGxhY2UoL1teXFxwe0x9XFxwe059IF8tXS9ndSwgJycpXG4gICAgLnRyaW0oKVxuICAgIC5zbGljZSgwLCAxMik7XG4gIHJldHVybiBjbGVhbmVkIHx8ICdQTEFZRVIgMSc7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBsb2FkTGVhZGVyYm9hcmQoKTogUHJvbWlzZTxMZWFkZXJib2FyZEVudHJ5W10+IHtcbiAgY29uc3QgcmF3ID0gYXdhaXQgbG9hZFN0YXRlPExlYWRlcmJvYXJkRW50cnlbXSB8IG51bGw+KEtFWV9MRUFERVJCT0FSRCwgbnVsbCk7XG4gIGlmICghQXJyYXkuaXNBcnJheShyYXcpIHx8IHJhdy5sZW5ndGggPT09IDApIHtcbiAgICByZXR1cm4gU0VFRF9MRUFERVJCT0FSRC5zbGljZSgpLnNvcnQoKGEsIGIpID0+IGIuc2NvcmUgLSBhLnNjb3JlKTtcbiAgfVxuICByZXR1cm4gcmF3XG4gICAgLmZpbHRlcihcbiAgICAgIChlKSA9PlxuICAgICAgICBlICYmXG4gICAgICAgIHR5cGVvZiBlLm5pY2tuYW1lID09PSAnc3RyaW5nJyAmJlxuICAgICAgICBOdW1iZXIuaXNGaW5pdGUoZS5zY29yZSkgJiZcbiAgICAgICAgTnVtYmVyLmlzRmluaXRlKGUudGltZVNlY29uZHMpXG4gICAgKVxuICAgIC5zb3J0KChhLCBiKSA9PiBiLnNjb3JlIC0gYS5zY29yZSlcbiAgICAuc2xpY2UoMCwgODApO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gYWRkTGVhZGVyYm9hcmRFbnRyeShcbiAgZW50cnk6IE9taXQ8TGVhZGVyYm9hcmRFbnRyeSwgJ2lkJyB8ICdjcmVhdGVkQXQnPlxuKTogUHJvbWlzZTxMZWFkZXJib2FyZEVudHJ5W10+IHtcbiAgY29uc3QgbGlzdCA9IGF3YWl0IGxvYWRMZWFkZXJib2FyZCgpO1xuICBjb25zdCBmdWxsRW50cnk6IExlYWRlcmJvYXJkRW50cnkgPSB7XG4gICAgLi4uZW50cnksXG4gICAgbmlja25hbWU6IHNhbml0aXplTmlja25hbWUoZW50cnkubmlja25hbWUpLFxuICAgIGlkOiBgcnVuLSR7RGF0ZS5ub3coKX0tJHtNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiAxMDAwMCl9YCxcbiAgICBjcmVhdGVkQXQ6IERhdGUubm93KCksXG4gIH07XG4gIGxpc3QucHVzaChmdWxsRW50cnkpO1xuICBsaXN0LnNvcnQoKGEsIGIpID0+IGIuc2NvcmUgLSBhLnNjb3JlIHx8IGEudGltZVNlY29uZHMgLSBiLnRpbWVTZWNvbmRzKTtcbiAgY29uc3QgdHJpbW1lZCA9IGxpc3Quc2xpY2UoMCwgODApO1xuICBhd2FpdCBzYXZlU3RhdGUoS0VZX0xFQURFUkJPQVJELCB0cmltbWVkKTtcbiAgY29uc3QgdG9wU2NvcmUgPSB0cmltbWVkLnJlZHVjZSgobSwgZSkgPT4gTWF0aC5tYXgobSwgZS5zY29yZSksIDApO1xuICBhd2FpdCBzYXZlU3RhdGUoS0VZX0JFU1RfU0NPUkUsIHRvcFNjb3JlKTtcbiAgcmV0dXJuIHRyaW1tZWQ7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBsb2FkQmVzdFNjb3JlKCk6IFByb21pc2U8bnVtYmVyPiB7XG4gIGNvbnN0IHJhdyA9IGF3YWl0IGxvYWRTdGF0ZTxudW1iZXI+KEtFWV9CRVNUX1NDT1JFLCAwKTtcbiAgaWYgKE51bWJlci5pc0Zpbml0ZShyYXcpICYmIHJhdyA+IDApIHJldHVybiByYXc7XG4gIGNvbnN0IGxpc3QgPSBhd2FpdCBsb2FkTGVhZGVyYm9hcmQoKTtcbiAgcmV0dXJuIGxpc3QucmVkdWNlKChtLCBlKSA9PiBNYXRoLm1heChtLCBlLnNjb3JlKSwgMCk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb21wdXRlQ29tcGxldGlvblNjb3JlKHBhcmFtczoge1xuICB2YXJpYW50OiBWYXJpYW50SWQ7XG4gIHNpemU6IEdyaWRTaXplO1xuICBkaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWQ7XG4gIGVsYXBzZWRTZWNvbmRzOiBudW1iZXI7XG4gIG1pc3Rha2VzOiBudW1iZXI7XG4gIGhpbnRzVXNlZDogbnVtYmVyO1xuICBsaXZlU2NvcmU6IG51bWJlcjtcbn0pOiBTY29yZUJyZWFrZG93biB7XG4gIGNvbnN0IHZhcmlhbnRDZmcgPSBnZXRWYXJpYW50Q29uZmlnKHBhcmFtcy52YXJpYW50KTtcbiAgY29uc3Qgc2l6ZUNmZyA9IGdldEdyaWRTaXplQ29uZmlnKHBhcmFtcy5zaXplKTtcbiAgY29uc3QgZGlmZkNmZyA9IGdldERpZmZpY3VsdHlDb25maWcocGFyYW1zLmRpZmZpY3VsdHkpO1xuXG4gIGNvbnN0IGJhc2VQb2ludHMgPSBNYXRoLnJvdW5kKFxuICAgIDgwMCAqIHZhcmlhbnRDZmcuc2NvcmVNdWx0aXBsaWVyICogc2l6ZUNmZy5zY29yZU11bHRpcGxpZXIgKyBwYXJhbXMubGl2ZVNjb3JlXG4gICk7XG5cbiAgY29uc3QgcGFyID1cbiAgICBwYXJhbXMudmFyaWFudCA9PT0gJ3NhbXVyYWknXG4gICAgICA/IHNpemVDZmcucGFyU2Vjb25kc1twYXJhbXMuZGlmZmljdWx0eV0gKiAzLjJcbiAgICAgIDogc2l6ZUNmZy5wYXJTZWNvbmRzW3BhcmFtcy5kaWZmaWN1bHR5XTtcbiAgY29uc3Qgc3BlZWRSYXRpbyA9IE1hdGgubWF4KDAsIE1hdGgubWluKDEsIChwYXIgLSBwYXJhbXMuZWxhcHNlZFNlY29uZHMpIC8gcGFyKSk7XG4gIGNvbnN0IHRpbWVCb251cyA9IE1hdGgucm91bmQoNjAwICogc3BlZWRSYXRpbyAqIHNpemVDZmcuc2NvcmVNdWx0aXBsaWVyICogdmFyaWFudENmZy5zY29yZU11bHRpcGxpZXIpO1xuXG4gIGNvbnN0IG1pc3Rha2VQZW5hbHR5ID0gcGFyYW1zLm1pc3Rha2VzICogMTIwO1xuICBjb25zdCBoaW50UGVuYWx0eSA9IHBhcmFtcy5oaW50c1VzZWQgKiA5MDtcbiAgY29uc3QgYWNjdXJhY3lCb251cyA9IE1hdGgubWF4KDAsIDM1MCAtIG1pc3Rha2VQZW5hbHR5IC0gaGludFBlbmFsdHkpO1xuXG4gIGNvbnN0IHRvdGFsU2NvcmUgPSBNYXRoLnJvdW5kKFxuICAgIChiYXNlUG9pbnRzICsgdGltZUJvbnVzICsgYWNjdXJhY3lCb251cykgKiBkaWZmQ2ZnLm11bHRpcGxpZXJcbiAgKTtcblxuICByZXR1cm4ge1xuICAgIGJhc2VQb2ludHMsXG4gICAgdGltZUJvbnVzLFxuICAgIGFjY3VyYWN5Qm9udXMsXG4gICAgZGlmZmljdWx0eU11bHRpcGxpZXI6IGRpZmZDZmcubXVsdGlwbGllcixcbiAgICB0b3RhbFNjb3JlLFxuICB9O1xufVxuIiwgImltcG9ydCB7XG4gIEFycm93Q2x1ZSxcbiAgRGlmZmljdWx0eUlkLFxuICBHcmlkU2l6ZSxcbiAgS2lsbGVyQ2FnZSxcbiAgUHV6emxlRGF0YSxcbiAgU2t5c2NyYXBlckNsdWVzLFxuICBWYXJpYW50SWQsXG4gIGdldERpZmZpY3VsdHlDb25maWcsXG4gIGdldEdyaWRTaXplQ29uZmlnLFxufSBmcm9tICcuLi90eXBlcyc7XG5pbXBvcnQge1xuICBDVUJFX0ZBQ0VTLFxuICBKSUdTQVdfVEVNUExBVEVTLFxuICBTQU1VUkFJX1NVQkdSSURTLFxuICBidWlsZEN1YmVOZXRBY3RpdmVNYXNrLFxuICBidWlsZFNhbXVyYWlBY3RpdmVNYXNrLFxuICBnZXRDdWJlTmV0UGVlcnMsXG4gIGdldFdpbmRvd0luZGV4LFxufSBmcm9tICcuL3J1bGVzJztcblxuZnVuY3Rpb24gc2h1ZmZsZTxUPihhcnI6IFRbXSk6IFRbXSB7XG4gIGZvciAobGV0IGkgPSBhcnIubGVuZ3RoIC0gMTsgaSA+IDA7IGktLSkge1xuICAgIGNvbnN0IGogPSBNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiAoaSArIDEpKTtcbiAgICBjb25zdCB0bXAgPSBhcnJbaV07XG4gICAgYXJyW2ldID0gYXJyW2pdO1xuICAgIGFycltqXSA9IHRtcDtcbiAgfVxuICByZXR1cm4gYXJyO1xufVxuXG5mdW5jdGlvbiBtYWtlRW1wdHlHcmlkKHJvd3M6IG51bWJlciwgY29scyA9IHJvd3MpOiBudW1iZXJbXVtdIHtcbiAgcmV0dXJuIEFycmF5LmZyb20oeyBsZW5ndGg6IHJvd3MgfSwgKCkgPT4gbmV3IEFycmF5PG51bWJlcj4oY29scykuZmlsbCgwKSk7XG59XG5cbmZ1bmN0aW9uIGNsb25lR3JpZChncmlkOiBudW1iZXJbXVtdKTogbnVtYmVyW11bXSB7XG4gIHJldHVybiBncmlkLm1hcCgocm93KSA9PiByb3cuc2xpY2UoKSk7XG59XG5cbi8qKlxuICogR2VuZXJhdGVzIGEgbWF0aGVtYXRpY2FsbHkgdmFsaWQsIHRob3JvdWdobHkgcmFuZG9taXplZCBzb2x2ZWQgYm9hcmRcbiAqIGZvciBhbnkgKHNpemUsIGJveFJvd3MsIGJveENvbHMpIGluIDwgMW1zLlxuICovXG5mdW5jdGlvbiBnZW5lcmF0ZUJhc2VMYXRpbkJveFNvbHV0aW9uKFxuICBzaXplOiBudW1iZXIsXG4gIGJveFJvd3M6IG51bWJlcixcbiAgYm94Q29sczogbnVtYmVyXG4pOiBudW1iZXJbXVtdIHtcbiAgY29uc3QgZ3JpZCA9IG1ha2VFbXB0eUdyaWQoc2l6ZSk7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgIGdyaWRbcl1bY10gPSAoKHIgJSBib3hSb3dzKSAqIGJveENvbHMgKyBNYXRoLmZsb29yKHIgLyBib3hSb3dzKSArIGMpICUgc2l6ZSArIDE7XG4gICAgfVxuICB9XG5cbiAgY29uc3QgZGlnaXRzID0gc2h1ZmZsZShBcnJheS5mcm9tKHsgbGVuZ3RoOiBzaXplIH0sIChfLCBpKSA9PiBpICsgMSkpO1xuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICBncmlkW3JdW2NdID0gZGlnaXRzW2dyaWRbcl1bY10gLSAxXTtcbiAgICB9XG4gIH1cblxuICBjb25zdCBudW1CYW5kcyA9IHNpemUgLyBib3hSb3dzO1xuICBjb25zdCBiYW5kT3JkZXIgPSBzaHVmZmxlKEFycmF5LmZyb20oeyBsZW5ndGg6IG51bUJhbmRzIH0sIChfLCBpKSA9PiBpKSk7XG4gIGNvbnN0IHJvd09yZGVyOiBudW1iZXJbXSA9IFtdO1xuICBmb3IgKGNvbnN0IGIgb2YgYmFuZE9yZGVyKSB7XG4gICAgY29uc3Qgcm93c0luQmFuZCA9IHNodWZmbGUoXG4gICAgICBBcnJheS5mcm9tKHsgbGVuZ3RoOiBib3hSb3dzIH0sIChfLCBpKSA9PiBiICogYm94Um93cyArIGkpXG4gICAgKTtcbiAgICByb3dPcmRlci5wdXNoKC4uLnJvd3NJbkJhbmQpO1xuICB9XG4gIGNvbnN0IHJvd1Blcm11dGVkID0gcm93T3JkZXIubWFwKChyKSA9PiBncmlkW3JdLnNsaWNlKCkpO1xuXG4gIGNvbnN0IG51bVN0YWNrcyA9IHNpemUgLyBib3hDb2xzO1xuICBjb25zdCBzdGFja09yZGVyID0gc2h1ZmZsZShBcnJheS5mcm9tKHsgbGVuZ3RoOiBudW1TdGFja3MgfSwgKF8sIGkpID0+IGkpKTtcbiAgY29uc3QgY29sT3JkZXI6IG51bWJlcltdID0gW107XG4gIGZvciAoY29uc3QgcyBvZiBzdGFja09yZGVyKSB7XG4gICAgY29uc3QgY29sc0luU3RhY2sgPSBzaHVmZmxlKFxuICAgICAgQXJyYXkuZnJvbSh7IGxlbmd0aDogYm94Q29scyB9LCAoXywgaSkgPT4gcyAqIGJveENvbHMgKyBpKVxuICAgICk7XG4gICAgY29sT3JkZXIucHVzaCguLi5jb2xzSW5TdGFjayk7XG4gIH1cbiAgY29uc3QgZmluYWxHcmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgZmluYWxHcmlkW3JdW2NdID0gcm93UGVybXV0ZWRbcl1bY29sT3JkZXJbY11dO1xuICAgIH1cbiAgfVxuXG4gIGlmIChib3hSb3dzID09PSBib3hDb2xzICYmIE1hdGgucmFuZG9tKCkgPCAwLjUpIHtcbiAgICBjb25zdCB0cmFuc3Bvc2VkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgICAgdHJhbnNwb3NlZFtyXVtjXSA9IGZpbmFsR3JpZFtjXVtyXTtcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIHRyYW5zcG9zZWQ7XG4gIH1cblxuICByZXR1cm4gZmluYWxHcmlkO1xufVxuXG5jb25zdCBESUFHT05BTF9GQUxMQkFDS185WDk6IG51bWJlcltdW10gPSBbXG4gIFsxLCAyLCAzLCA0LCA1LCA2LCA3LCA4LCA5XSxcbiAgWzQsIDUsIDYsIDcsIDgsIDksIDEsIDIsIDNdLFxuICBbNywgOCwgOSwgMSwgMiwgMywgNCwgNSwgNl0sXG4gIFsyLCAzLCAxLCA1LCA2LCA0LCA4LCA5LCA3XSxcbiAgWzUsIDYsIDQsIDgsIDksIDcsIDIsIDMsIDFdLFxuICBbOCwgOSwgNywgMiwgMywgMSwgNSwgNiwgNF0sXG4gIFszLCAxLCAyLCA2LCA0LCA1LCA5LCA3LCA4XSxcbiAgWzYsIDQsIDUsIDksIDcsIDgsIDMsIDEsIDJdLFxuICBbOSwgNywgOCwgMywgMSwgMiwgNiwgNCwgNV0sXG5dO1xuXG5jb25zdCBOT05DT05TRUNfRkFMTEJBQ0tfOVg5OiBudW1iZXJbXVtdID0gW1xuICBbMSwgMywgNSwgMiwgNywgOSwgNCwgNiwgOF0sXG4gIFs0LCA2LCA4LCA1LCAxLCAzLCA3LCA5LCAyXSxcbiAgWzcsIDksIDIsIDgsIDQsIDYsIDEsIDMsIDVdLFxuICBbMiwgNCwgNiwgMywgOCwgMSwgNSwgNywgOV0sXG4gIFs1LCA3LCA5LCA2LCAyLCA0LCA4LCAxLCAzXSxcbiAgWzgsIDEsIDMsIDksIDUsIDcsIDIsIDQsIDZdLFxuICBbMywgNSwgMSwgNywgOSwgMiwgNiwgOCwgNF0sXG4gIFs2LCA4LCA0LCAxLCAzLCA1LCA5LCAyLCA3XSxcbiAgWzksIDIsIDcsIDQsIDYsIDgsIDMsIDUsIDFdLFxuXTtcblxuZnVuY3Rpb24gYXBwbHlTcXVhcmVTeW1tZXRyeShncmlkOiBudW1iZXJbXVtdKTogbnVtYmVyW11bXSB7XG4gIGNvbnN0IG4gPSBncmlkLmxlbmd0aDtcbiAgbGV0IGN1ciA9IGNsb25lR3JpZChncmlkKTtcbiAgY29uc3Qgcm90ID0gTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogNCk7XG4gIGZvciAobGV0IGsgPSAwOyBrIDwgcm90OyBrKyspIHtcbiAgICBjb25zdCBuZXh0ID0gbWFrZUVtcHR5R3JpZChuKTtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IG47IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBuOyBjKyspIG5leHRbY11bbiAtIDEgLSByXSA9IGN1cltyXVtjXTtcbiAgICB9XG4gICAgY3VyID0gbmV4dDtcbiAgfVxuICBpZiAoTWF0aC5yYW5kb20oKSA8IDAuNSkge1xuICAgIGN1ci5yZXZlcnNlKCk7XG4gIH1cbiAgaWYgKE1hdGgucmFuZG9tKCkgPCAwLjUpIHtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IG47IHIrKykgY3VyW3JdLnJldmVyc2UoKTtcbiAgfVxuICByZXR1cm4gY3VyO1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZURpYWdvbmFsOXg5U29sdXRpb24oKTogbnVtYmVyW11bXSB7XG4gIGNvbnN0IHNpemUgPSA5O1xuICBjb25zdCBncmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3Qgcm93TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBjb2xNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGJveE1hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgbGV0IG1haW5EaWFnTWFzayA9IDA7XG4gIGxldCBhbnRpRGlhZ01hc2sgPSAwO1xuICBjb25zdCBmdWxsTWFzayA9ICgxIDw8IHNpemUpIC0gMTtcbiAgbGV0IHN0ZXBzID0gMDtcblxuICBmdW5jdGlvbiBzb2x2ZSgpOiBib29sZWFuIHtcbiAgICBpZiAoKytzdGVwcyA+IDI1MDAwKSByZXR1cm4gZmFsc2U7XG4gICAgbGV0IGJlc3RSID0gLTE7XG4gICAgbGV0IGJlc3RDID0gLTE7XG4gICAgbGV0IGJlc3RDYW5kaWRhdGVzID0gMDtcbiAgICBsZXQgYmVzdENvdW50ID0gMTA7XG5cbiAgICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgICAgaWYgKGdyaWRbcl1bY10gIT09IDApIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBiID0gTWF0aC5mbG9vcihyIC8gMykgKiAzICsgTWF0aC5mbG9vcihjIC8gMyk7XG4gICAgICAgIGxldCB1c2VkID0gcm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCBib3hNYXNrW2JdO1xuICAgICAgICBpZiAociA9PT0gYykgdXNlZCB8PSBtYWluRGlhZ01hc2s7XG4gICAgICAgIGlmIChyICsgYyA9PT0gc2l6ZSAtIDEpIHVzZWQgfD0gYW50aURpYWdNYXNrO1xuICAgICAgICBjb25zdCBhdmFpbCA9IGZ1bGxNYXNrICYgfnVzZWQ7XG4gICAgICAgIGlmIChhdmFpbCA9PT0gMCkgcmV0dXJuIGZhbHNlO1xuICAgICAgICBsZXQgY250ID0gMDtcbiAgICAgICAgbGV0IHRtcCA9IGF2YWlsO1xuICAgICAgICB3aGlsZSAodG1wKSB7XG4gICAgICAgICAgdG1wICY9IHRtcCAtIDE7XG4gICAgICAgICAgY250Kys7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGNudCA8IGJlc3RDb3VudCkge1xuICAgICAgICAgIGJlc3RDb3VudCA9IGNudDtcbiAgICAgICAgICBiZXN0UiA9IHI7XG4gICAgICAgICAgYmVzdEMgPSBjO1xuICAgICAgICAgIGJlc3RDYW5kaWRhdGVzID0gYXZhaWw7XG4gICAgICAgICAgaWYgKGNudCA9PT0gMSkgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmIChiZXN0Q291bnQgPT09IDEpIGJyZWFrO1xuICAgIH1cbiAgICBpZiAoYmVzdFIgPT09IC0xKSByZXR1cm4gdHJ1ZTtcblxuICAgIGNvbnN0IGRpZ2l0czogbnVtYmVyW10gPSBbXTtcbiAgICBmb3IgKGxldCBkID0gMDsgZCA8IHNpemU7IGQrKykge1xuICAgICAgaWYgKGJlc3RDYW5kaWRhdGVzICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG5cbiAgICBjb25zdCBiID0gTWF0aC5mbG9vcihiZXN0UiAvIDMpICogMyArIE1hdGguZmxvb3IoYmVzdEMgLyAzKTtcbiAgICBjb25zdCBvbk1haW4gPSBiZXN0UiA9PT0gYmVzdEM7XG4gICAgY29uc3Qgb25BbnRpID0gYmVzdFIgKyBiZXN0QyA9PT0gc2l6ZSAtIDE7XG5cbiAgICBmb3IgKGNvbnN0IGQgb2YgZGlnaXRzKSB7XG4gICAgICBjb25zdCBiaXQgPSAxIDw8IGQ7XG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSBkICsgMTtcbiAgICAgIHJvd01hc2tbYmVzdFJdIHw9IGJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdIHw9IGJpdDtcbiAgICAgIGJveE1hc2tbYl0gfD0gYml0O1xuICAgICAgaWYgKG9uTWFpbikgbWFpbkRpYWdNYXNrIHw9IGJpdDtcbiAgICAgIGlmIChvbkFudGkpIGFudGlEaWFnTWFzayB8PSBiaXQ7XG5cbiAgICAgIGlmIChzb2x2ZSgpKSByZXR1cm4gdHJ1ZTtcblxuICAgICAgZ3JpZFtiZXN0Ul1bYmVzdENdID0gMDtcbiAgICAgIHJvd01hc2tbYmVzdFJdICY9IH5iaXQ7XG4gICAgICBjb2xNYXNrW2Jlc3RDXSAmPSB+Yml0O1xuICAgICAgYm94TWFza1tiXSAmPSB+Yml0O1xuICAgICAgaWYgKG9uTWFpbikgbWFpbkRpYWdNYXNrICY9IH5iaXQ7XG4gICAgICBpZiAob25BbnRpKSBhbnRpRGlhZ01hc2sgJj0gfmJpdDtcbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgaWYgKHNvbHZlKCkpIHJldHVybiBncmlkO1xuXG4gIGNvbnN0IGRpZ2l0cyA9IHNodWZmbGUoWzEsIDIsIDMsIDQsIDUsIDYsIDcsIDgsIDldKTtcbiAgY29uc3QgZmFsbGJhY2sgPSBESUFHT05BTF9GQUxMQkFDS185WDkubWFwKChyb3cpID0+IHJvdy5tYXAoKHYpID0+IGRpZ2l0c1t2IC0gMV0pKTtcbiAgcmV0dXJuIGFwcGx5U3F1YXJlU3ltbWV0cnkoZmFsbGJhY2spO1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZVdpbmRvdzl4OVNvbHV0aW9uKCk6IG51bWJlcltdW10ge1xuICBjb25zdCBzaXplID0gOTtcbiAgY29uc3QgZ3JpZCA9IG1ha2VFbXB0eUdyaWQoc2l6ZSk7XG4gIGNvbnN0IHJvd01hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgY29sTWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBib3hNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IHdpbk1hc2sgPSBuZXcgSW50MzJBcnJheSg0KTtcbiAgY29uc3QgZnVsbE1hc2sgPSAoMSA8PCBzaXplKSAtIDE7XG4gIGxldCBzdGVwcyA9IDA7XG5cbiAgZnVuY3Rpb24gc29sdmUoKTogYm9vbGVhbiB7XG4gICAgaWYgKCsrc3RlcHMgPiAzMDAwMCkgcmV0dXJuIGZhbHNlO1xuICAgIGxldCBiZXN0UiA9IC0xO1xuICAgIGxldCBiZXN0QyA9IC0xO1xuICAgIGxldCBiZXN0QXZhaWwgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSAxMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBpZiAoZ3JpZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKHIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGMgLyAzKTtcbiAgICAgICAgY29uc3QgdyA9IGdldFdpbmRvd0luZGV4KHIsIGMpO1xuICAgICAgICBsZXQgdXNlZCA9IHJvd01hc2tbcl0gfCBjb2xNYXNrW2NdIHwgYm94TWFza1tiXTtcbiAgICAgICAgaWYgKHcgIT09IC0xKSB1c2VkIHw9IHdpbk1hc2tbd107XG4gICAgICAgIGNvbnN0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm4gZmFsc2U7XG4gICAgICAgIGxldCBjbnQgPSAwO1xuICAgICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICB0bXAgJj0gdG1wIC0gMTtcbiAgICAgICAgICBjbnQrKztcbiAgICAgICAgfVxuICAgICAgICBpZiAoY250IDwgYmVzdENvdW50KSB7XG4gICAgICAgICAgYmVzdENvdW50ID0gY250O1xuICAgICAgICAgIGJlc3RSID0gcjtcbiAgICAgICAgICBiZXN0QyA9IGM7XG4gICAgICAgICAgYmVzdEF2YWlsID0gYXZhaWw7XG4gICAgICAgICAgaWYgKGNudCA9PT0gMSkgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmIChiZXN0Q291bnQgPT09IDEpIGJyZWFrO1xuICAgIH1cbiAgICBpZiAoYmVzdFIgPT09IC0xKSByZXR1cm4gdHJ1ZTtcblxuICAgIGNvbnN0IGRpZ2l0czogbnVtYmVyW10gPSBbXTtcbiAgICBmb3IgKGxldCBkID0gMDsgZCA8IHNpemU7IGQrKykge1xuICAgICAgaWYgKGJlc3RBdmFpbCAmICgxIDw8IGQpKSBkaWdpdHMucHVzaChkKTtcbiAgICB9XG4gICAgc2h1ZmZsZShkaWdpdHMpO1xuXG4gICAgY29uc3QgYiA9IE1hdGguZmxvb3IoYmVzdFIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGJlc3RDIC8gMyk7XG4gICAgY29uc3QgdyA9IGdldFdpbmRvd0luZGV4KGJlc3RSLCBiZXN0Qyk7XG5cbiAgICBmb3IgKGNvbnN0IGQgb2YgZGlnaXRzKSB7XG4gICAgICBjb25zdCBiaXQgPSAxIDw8IGQ7XG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSBkICsgMTtcbiAgICAgIHJvd01hc2tbYmVzdFJdIHw9IGJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdIHw9IGJpdDtcbiAgICAgIGJveE1hc2tbYl0gfD0gYml0O1xuICAgICAgaWYgKHcgIT09IC0xKSB3aW5NYXNrW3ddIHw9IGJpdDtcblxuICAgICAgaWYgKHNvbHZlKCkpIHJldHVybiB0cnVlO1xuXG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSAwO1xuICAgICAgcm93TWFza1tiZXN0Ul0gJj0gfmJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdICY9IH5iaXQ7XG4gICAgICBib3hNYXNrW2JdICY9IH5iaXQ7XG4gICAgICBpZiAodyAhPT0gLTEpIHdpbk1hc2tbd10gJj0gfmJpdDtcbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgaWYgKHNvbHZlKCkpIHJldHVybiBncmlkO1xuICAvLyBSZXRyeSBvbmNlIG1vcmUgd2l0aCBmcmVzaCByYW5kb21uZXNzIGlmIHVubHVja3lcbiAgc3RlcHMgPSAwO1xuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGdyaWRbcl0uZmlsbCgwKTtcbiAgICByb3dNYXNrW3JdID0gMDtcbiAgICBjb2xNYXNrW3JdID0gMDtcbiAgICBib3hNYXNrW3JdID0gMDtcbiAgfVxuICB3aW5NYXNrLmZpbGwoMCk7XG4gIGlmIChzb2x2ZSgpKSByZXR1cm4gZ3JpZDtcblxuICAvLyBEZXRlcm1pbmlzdGljIFdpbmRvdyBmYWxsYmFjayAoYWx3YXlzIHZhbGlkKVxuICBjb25zdCBmYWxsYmFjayA9IFtcbiAgICBbMSwgMiwgMywgNCwgNSwgNiwgNywgOCwgOV0sXG4gICAgWzQsIDUsIDYsIDcsIDgsIDksIDEsIDIsIDNdLFxuICAgIFs3LCA4LCA5LCAxLCAyLCAzLCA0LCA1LCA2XSxcbiAgICBbMiwgMywgMSwgNiwgNCwgNSwgOSwgNywgOF0sXG4gICAgWzUsIDYsIDQsIDksIDcsIDgsIDMsIDEsIDJdLFxuICAgIFs4LCA5LCA3LCAzLCAxLCAyLCA2LCA0LCA1XSxcbiAgICBbMywgMSwgMiwgNSwgNiwgNCwgOCwgOSwgN10sXG4gICAgWzYsIDQsIDUsIDgsIDksIDcsIDIsIDMsIDFdLFxuICAgIFs5LCA3LCA4LCAyLCAzLCAxLCA1LCA2LCA0XSxcbiAgXTtcbiAgY29uc3QgZGlnaXRzID0gc2h1ZmZsZShbMSwgMiwgMywgNCwgNSwgNiwgNywgOCwgOV0pO1xuICByZXR1cm4gYXBwbHlTcXVhcmVTeW1tZXRyeShmYWxsYmFjay5tYXAoKHJvdykgPT4gcm93Lm1hcCgodikgPT4gZGlnaXRzW3YgLSAxXSkpKTtcbn1cblxuZnVuY3Rpb24gZ2VuZXJhdGVOb25Db25zZWN1dGl2ZTl4OVNvbHV0aW9uKCk6IG51bWJlcltdW10ge1xuICBjb25zdCBzaXplID0gOTtcbiAgY29uc3QgZ3JpZCA9IG1ha2VFbXB0eUdyaWQoc2l6ZSk7XG4gIGNvbnN0IHJvd01hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgY29sTWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBib3hNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGZ1bGxNYXNrID0gKDEgPDwgc2l6ZSkgLSAxO1xuICBsZXQgc3RlcHMgPSAwO1xuXG4gIGZ1bmN0aW9uIHNvbHZlKCk6IGJvb2xlYW4ge1xuICAgIGlmICgrK3N0ZXBzID4gMzUwMDApIHJldHVybiBmYWxzZTtcbiAgICBsZXQgYmVzdFIgPSAtMTtcbiAgICBsZXQgYmVzdEMgPSAtMTtcbiAgICBsZXQgYmVzdEF2YWlsID0gMDtcbiAgICBsZXQgYmVzdENvdW50ID0gMTA7XG5cbiAgICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgICAgaWYgKGdyaWRbcl1bY10gIT09IDApIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBiID0gTWF0aC5mbG9vcihyIC8gMykgKiAzICsgTWF0aC5mbG9vcihjIC8gMyk7XG4gICAgICAgIGxldCB1c2VkID0gcm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCBib3hNYXNrW2JdO1xuICAgICAgICBpZiAociA+IDAgJiYgZ3JpZFtyIC0gMV1bY10pIHtcbiAgICAgICAgICBjb25zdCB2ID0gZ3JpZFtyIC0gMV1bY107XG4gICAgICAgICAgaWYgKHYgPiAxKSB1c2VkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgICBpZiAodiA8IDkpIHVzZWQgfD0gMSA8PCB2O1xuICAgICAgICB9XG4gICAgICAgIGlmIChyIDwgOCAmJiBncmlkW3IgKyAxXVtjXSkge1xuICAgICAgICAgIGNvbnN0IHYgPSBncmlkW3IgKyAxXVtjXTtcbiAgICAgICAgICBpZiAodiA+IDEpIHVzZWQgfD0gMSA8PCAodiAtIDIpO1xuICAgICAgICAgIGlmICh2IDwgOSkgdXNlZCB8PSAxIDw8IHY7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGMgPiAwICYmIGdyaWRbcl1bYyAtIDFdKSB7XG4gICAgICAgICAgY29uc3QgdiA9IGdyaWRbcl1bYyAtIDFdO1xuICAgICAgICAgIGlmICh2ID4gMSkgdXNlZCB8PSAxIDw8ICh2IC0gMik7XG4gICAgICAgICAgaWYgKHYgPCA5KSB1c2VkIHw9IDEgPDwgdjtcbiAgICAgICAgfVxuICAgICAgICBpZiAoYyA8IDggJiYgZ3JpZFtyXVtjICsgMV0pIHtcbiAgICAgICAgICBjb25zdCB2ID0gZ3JpZFtyXVtjICsgMV07XG4gICAgICAgICAgaWYgKHYgPiAxKSB1c2VkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgICBpZiAodiA8IDkpIHVzZWQgfD0gMSA8PCB2O1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm4gZmFsc2U7XG4gICAgICAgIGxldCBjbnQgPSAwO1xuICAgICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICB0bXAgJj0gdG1wIC0gMTtcbiAgICAgICAgICBjbnQrKztcbiAgICAgICAgfVxuICAgICAgICBpZiAoY250IDwgYmVzdENvdW50KSB7XG4gICAgICAgICAgYmVzdENvdW50ID0gY250O1xuICAgICAgICAgIGJlc3RSID0gcjtcbiAgICAgICAgICBiZXN0QyA9IGM7XG4gICAgICAgICAgYmVzdEF2YWlsID0gYXZhaWw7XG4gICAgICAgICAgaWYgKGNudCA9PT0gMSkgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmIChiZXN0Q291bnQgPT09IDEpIGJyZWFrO1xuICAgIH1cbiAgICBpZiAoYmVzdFIgPT09IC0xKSByZXR1cm4gdHJ1ZTtcblxuICAgIGNvbnN0IGRpZ2l0czogbnVtYmVyW10gPSBbXTtcbiAgICBmb3IgKGxldCBkID0gMDsgZCA8IHNpemU7IGQrKykge1xuICAgICAgaWYgKGJlc3RBdmFpbCAmICgxIDw8IGQpKSBkaWdpdHMucHVzaChkKTtcbiAgICB9XG4gICAgc2h1ZmZsZShkaWdpdHMpO1xuXG4gICAgY29uc3QgYiA9IE1hdGguZmxvb3IoYmVzdFIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGJlc3RDIC8gMyk7XG4gICAgZm9yIChjb25zdCBkIG9mIGRpZ2l0cykge1xuICAgICAgY29uc3QgYml0ID0gMSA8PCBkO1xuICAgICAgZ3JpZFtiZXN0Ul1bYmVzdENdID0gZCArIDE7XG4gICAgICByb3dNYXNrW2Jlc3RSXSB8PSBiaXQ7XG4gICAgICBjb2xNYXNrW2Jlc3RDXSB8PSBiaXQ7XG4gICAgICBib3hNYXNrW2JdIHw9IGJpdDtcblxuICAgICAgaWYgKHNvbHZlKCkpIHJldHVybiB0cnVlO1xuXG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSAwO1xuICAgICAgcm93TWFza1tiZXN0Ul0gJj0gfmJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdICY9IH5iaXQ7XG4gICAgICBib3hNYXNrW2JdICY9IH5iaXQ7XG4gICAgfVxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIGlmIChzb2x2ZSgpKSByZXR1cm4gZ3JpZDtcblxuICAvLyBTeW1tZXRyeS10cmFuc2Zvcm1lZCB2ZXJpZmllZCBOb24tQ29uc2VjdXRpdmUgZmFsbGJhY2sgKHByZXNlcnZlcyBub24tY29uc2VjdXRpdmVuZXNzKVxuICBsZXQgZmIgPSBhcHBseVNxdWFyZVN5bW1ldHJ5KE5PTkNPTlNFQ19GQUxMQkFDS185WDkpO1xuICBpZiAoTWF0aC5yYW5kb20oKSA8IDAuNSkge1xuICAgIGZiID0gZmIubWFwKChyb3cpID0+IHJvdy5tYXAoKHYpID0+IDEwIC0gdikpO1xuICB9XG4gIHJldHVybiBmYjtcbn1cblxuZnVuY3Rpb24gZ2VuZXJhdGVKaWdzYXc5eDkoKTogeyByZWdpb25NYXA6IG51bWJlcltdW107IHNvbHV0aW9uOiBudW1iZXJbXVtdIH0ge1xuICBjb25zdCBiYXNlVGVtcGxhdGUgPVxuICAgIEpJR1NBV19URU1QTEFURVNbTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogSklHU0FXX1RFTVBMQVRFUy5sZW5ndGgpXTtcbiAgY29uc3QgdHJhbnNmb3JtZWQgPSBhcHBseVNxdWFyZVN5bW1ldHJ5KGJhc2VUZW1wbGF0ZSk7XG4gIGNvbnN0IHBlcm0gPSBzaHVmZmxlKFswLCAxLCAyLCAzLCA0LCA1LCA2LCA3LCA4XSk7XG4gIGNvbnN0IHJlZ2lvbk1hcCA9IHRyYW5zZm9ybWVkLm1hcCgocm93KSA9PiByb3cubWFwKChpZCkgPT4gcGVybVtpZF0pKTtcblxuICBjb25zdCBzaXplID0gOTtcbiAgY29uc3QgZ3JpZCA9IG1ha2VFbXB0eUdyaWQoc2l6ZSk7XG4gIGNvbnN0IHJvd01hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgY29sTWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCByZWdNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGZ1bGxNYXNrID0gKDEgPDwgc2l6ZSkgLSAxO1xuICBsZXQgc3RlcHMgPSAwO1xuXG4gIGZ1bmN0aW9uIHNvbHZlKCk6IGJvb2xlYW4ge1xuICAgIGlmICgrK3N0ZXBzID4gNDAwMDApIHJldHVybiBmYWxzZTtcbiAgICBsZXQgYmVzdFIgPSAtMTtcbiAgICBsZXQgYmVzdEMgPSAtMTtcbiAgICBsZXQgYmVzdEF2YWlsID0gMDtcbiAgICBsZXQgYmVzdENvdW50ID0gMTA7XG5cbiAgICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgICAgaWYgKGdyaWRbcl1bY10gIT09IDApIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCByZWcgPSByZWdpb25NYXBbcl1bY107XG4gICAgICAgIGNvbnN0IGF2YWlsID0gZnVsbE1hc2sgJiB+KHJvd01hc2tbcl0gfCBjb2xNYXNrW2NdIHwgcmVnTWFza1tyZWddKTtcbiAgICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm4gZmFsc2U7XG4gICAgICAgIGxldCBjbnQgPSAwO1xuICAgICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICB0bXAgJj0gdG1wIC0gMTtcbiAgICAgICAgICBjbnQrKztcbiAgICAgICAgfVxuICAgICAgICBpZiAoY250IDwgYmVzdENvdW50KSB7XG4gICAgICAgICAgYmVzdENvdW50ID0gY250O1xuICAgICAgICAgIGJlc3RSID0gcjtcbiAgICAgICAgICBiZXN0QyA9IGM7XG4gICAgICAgICAgYmVzdEF2YWlsID0gYXZhaWw7XG4gICAgICAgICAgaWYgKGNudCA9PT0gMSkgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmIChiZXN0Q291bnQgPT09IDEpIGJyZWFrO1xuICAgIH1cbiAgICBpZiAoYmVzdFIgPT09IC0xKSByZXR1cm4gdHJ1ZTtcblxuICAgIGNvbnN0IGRpZ2l0czogbnVtYmVyW10gPSBbXTtcbiAgICBmb3IgKGxldCBkID0gMDsgZCA8IHNpemU7IGQrKykge1xuICAgICAgaWYgKGJlc3RBdmFpbCAmICgxIDw8IGQpKSBkaWdpdHMucHVzaChkKTtcbiAgICB9XG4gICAgc2h1ZmZsZShkaWdpdHMpO1xuXG4gICAgY29uc3QgcmVnID0gcmVnaW9uTWFwW2Jlc3RSXVtiZXN0Q107XG4gICAgZm9yIChjb25zdCBkIG9mIGRpZ2l0cykge1xuICAgICAgY29uc3QgYml0ID0gMSA8PCBkO1xuICAgICAgZ3JpZFtiZXN0Ul1bYmVzdENdID0gZCArIDE7XG4gICAgICByb3dNYXNrW2Jlc3RSXSB8PSBiaXQ7XG4gICAgICBjb2xNYXNrW2Jlc3RDXSB8PSBiaXQ7XG4gICAgICByZWdNYXNrW3JlZ10gfD0gYml0O1xuXG4gICAgICBpZiAoc29sdmUoKSkgcmV0dXJuIHRydWU7XG5cbiAgICAgIGdyaWRbYmVzdFJdW2Jlc3RDXSA9IDA7XG4gICAgICByb3dNYXNrW2Jlc3RSXSAmPSB+Yml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gJj0gfmJpdDtcbiAgICAgIHJlZ01hc2tbcmVnXSAmPSB+Yml0O1xuICAgIH1cbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICBmb3IgKGxldCBhdHRlbXB0ID0gMDsgYXR0ZW1wdCA8IDM7IGF0dGVtcHQrKykge1xuICAgIHN0ZXBzID0gMDtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgICAgZ3JpZFtyXS5maWxsKDApO1xuICAgICAgcm93TWFza1tyXSA9IDA7XG4gICAgICBjb2xNYXNrW3JdID0gMDtcbiAgICAgIHJlZ01hc2tbcl0gPSAwO1xuICAgIH1cbiAgICBpZiAoc29sdmUoKSkge1xuICAgICAgcmV0dXJuIHsgcmVnaW9uTWFwLCBzb2x1dGlvbjogZ3JpZCB9O1xuICAgIH1cbiAgfVxuXG4gIC8vIEZhbGxiYWNrIHRvIHRlbXBsYXRlIDAgaWYgc29tZWhvdyB1bmx1Y2t5XG4gIGNvbnN0IGZiTWFwID0gY2xvbmVHcmlkKEpJR1NBV19URU1QTEFURVNbMF0pO1xuICBzdGVwcyA9IDA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZ3JpZFtyXS5maWxsKDApO1xuICAgIHJvd01hc2tbcl0gPSAwO1xuICAgIGNvbE1hc2tbcl0gPSAwO1xuICAgIHJlZ01hc2tbcl0gPSAwO1xuICB9XG4gIGNvbnN0IHNhdmVkUmVnaW9uTWFwID0gcmVnaW9uTWFwO1xuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSBzYXZlZFJlZ2lvbk1hcFtyXVtjXSA9IGZiTWFwW3JdW2NdO1xuICB9XG4gIHNvbHZlKCk7XG4gIHJldHVybiB7IHJlZ2lvbk1hcDogc2F2ZWRSZWdpb25NYXAsIHNvbHV0aW9uOiBncmlkIH07XG59XG5cbi8qKlxuICogR2VuZXJhdGVzIGEgdmFsaWQgOXg5IGdyaWQgd2hlcmUgYSBzdWJzZXQgb2YgY2VsbHMgYXJlIHByZS1maWxsZWQgKHVzZWQgZm9yIFNhbXVyYWkgY29ybmVyIGdyaWRzKS5cbiAqL1xuZnVuY3Rpb24gc29sdmVQYXJ0aWFsOXg5KHByZWZpbGxlZDogbnVtYmVyW11bXSk6IG51bWJlcltdW10gfCBudWxsIHtcbiAgY29uc3QgZ3JpZCA9IGNsb25lR3JpZChwcmVmaWxsZWQpO1xuICBjb25zdCByb3dNYXNrID0gbmV3IEludDMyQXJyYXkoOSk7XG4gIGNvbnN0IGNvbE1hc2sgPSBuZXcgSW50MzJBcnJheSg5KTtcbiAgY29uc3QgYm94TWFzayA9IG5ldyBJbnQzMkFycmF5KDkpO1xuICBjb25zdCBmdWxsTWFzayA9IDUxMTtcblxuICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgOTsgYysrKSB7XG4gICAgICBjb25zdCB2ID0gZ3JpZFtyXVtjXTtcbiAgICAgIGlmICh2ID09PSAwKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IGJpdCA9IDEgPDwgKHYgLSAxKTtcbiAgICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKHIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGMgLyAzKTtcbiAgICAgIGlmICgocm93TWFza1tyXSAmIGJpdCkgfHwgKGNvbE1hc2tbY10gJiBiaXQpIHx8IChib3hNYXNrW2JdICYgYml0KSkgcmV0dXJuIG51bGw7XG4gICAgICByb3dNYXNrW3JdIHw9IGJpdDtcbiAgICAgIGNvbE1hc2tbY10gfD0gYml0O1xuICAgICAgYm94TWFza1tiXSB8PSBiaXQ7XG4gICAgfVxuICB9XG5cbiAgbGV0IHN0ZXBzID0gMDtcbiAgZnVuY3Rpb24gZGZzKCk6IGJvb2xlYW4ge1xuICAgIGlmICgrK3N0ZXBzID4gMjAwMDApIHJldHVybiBmYWxzZTtcbiAgICBsZXQgYnIgPSAtMTtcbiAgICBsZXQgYmMgPSAtMTtcbiAgICBsZXQgYmEgPSAwO1xuICAgIGxldCBiZXN0ID0gMTA7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCA5OyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgOTsgYysrKSB7XG4gICAgICAgIGlmIChncmlkW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgYiA9IE1hdGguZmxvb3IociAvIDMpICogMyArIE1hdGguZmxvb3IoYyAvIDMpO1xuICAgICAgICBjb25zdCBhdiA9IGZ1bGxNYXNrICYgfihyb3dNYXNrW3JdIHwgY29sTWFza1tjXSB8IGJveE1hc2tbYl0pO1xuICAgICAgICBpZiAoYXYgPT09IDApIHJldHVybiBmYWxzZTtcbiAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgIGxldCB0bXAgPSBhdjtcbiAgICAgICAgd2hpbGUgKHRtcCkge1xuICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgIGNudCsrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChjbnQgPCBiZXN0KSB7XG4gICAgICAgICAgYmVzdCA9IGNudDtcbiAgICAgICAgICBiciA9IHI7XG4gICAgICAgICAgYmMgPSBjO1xuICAgICAgICAgIGJhID0gYXY7XG4gICAgICAgICAgaWYgKGNudCA9PT0gMSkgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmIChiZXN0ID09PSAxKSBicmVhaztcbiAgICB9XG4gICAgaWYgKGJyID09PSAtMSkgcmV0dXJuIHRydWU7XG5cbiAgICBjb25zdCBkaWdpdHM6IG51bWJlcltdID0gW107XG4gICAgZm9yIChsZXQgZCA9IDA7IGQgPCA5OyBkKyspIHtcbiAgICAgIGlmIChiYSAmICgxIDw8IGQpKSBkaWdpdHMucHVzaChkKTtcbiAgICB9XG4gICAgc2h1ZmZsZShkaWdpdHMpO1xuICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKGJyIC8gMykgKiAzICsgTWF0aC5mbG9vcihiYyAvIDMpO1xuICAgIGZvciAoY29uc3QgZCBvZiBkaWdpdHMpIHtcbiAgICAgIGNvbnN0IGJpdCA9IDEgPDwgZDtcbiAgICAgIGdyaWRbYnJdW2JjXSA9IGQgKyAxO1xuICAgICAgcm93TWFza1ticl0gfD0gYml0O1xuICAgICAgY29sTWFza1tiY10gfD0gYml0O1xuICAgICAgYm94TWFza1tiXSB8PSBiaXQ7XG4gICAgICBpZiAoZGZzKCkpIHJldHVybiB0cnVlO1xuICAgICAgZ3JpZFticl1bYmNdID0gMDtcbiAgICAgIHJvd01hc2tbYnJdICY9IH5iaXQ7XG4gICAgICBjb2xNYXNrW2JjXSAmPSB+Yml0O1xuICAgICAgYm94TWFza1tiXSAmPSB+Yml0O1xuICAgIH1cbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICByZXR1cm4gZGZzKCkgPyBncmlkIDogbnVsbDtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZXMgYSBmdWxsIDIxeDIxIFNhbXVyYWkgU3Vkb2t1ICg1IG92ZXJsYXBwaW5nIDl4OSBncmlkcykuXG4gKi9cbmZ1bmN0aW9uIGdlbmVyYXRlU2FtdXJhaVB1enpsZShkaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWQpOiBQdXp6bGVEYXRhIHtcbiAgY29uc3QgYWN0aXZlTWFzayA9IGJ1aWxkU2FtdXJhaUFjdGl2ZU1hc2soKTtcbiAgY29uc3Qgc29sdXRpb24gPSBtYWtlRW1wdHlHcmlkKDIxLCAyMSk7XG5cbiAgLy8gMS4gQ2VudGVyIGdyaWQgKHIwPTYsIGMwPTYpXG4gIGNvbnN0IGNlbnRlciA9IGdlbmVyYXRlQmFzZUxhdGluQm94U29sdXRpb24oOSwgMywgMyk7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgOTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHtcbiAgICAgIHNvbHV0aW9uWzYgKyByXVs2ICsgY10gPSBjZW50ZXJbcl1bY107XG4gICAgfVxuICB9XG5cbiAgLy8gMi4gU29sdmUgZWFjaCBvZiB0aGUgNCBjb3JuZXIgOXg5IGdyaWRzIGFuY2hvcmVkIGJ5IGl0cyBzaGFyZWQgM3gzIGJveCB3aXRoIGNlbnRlclxuICBjb25zdCBjb3JuZXJEZWZzID0gW1xuICAgIHsgcjA6IDAsIGMwOiAwLCBvdmVybGFwUjogNiwgb3ZlcmxhcEM6IDYsIGNlbnRlclI6IDAsIGNlbnRlckM6IDAgfSxcbiAgICB7IHIwOiAwLCBjMDogMTIsIG92ZXJsYXBSOiA2LCBvdmVybGFwQzogMCwgY2VudGVyUjogMCwgY2VudGVyQzogNiB9LFxuICAgIHsgcjA6IDEyLCBjMDogMCwgb3ZlcmxhcFI6IDAsIG92ZXJsYXBDOiA2LCBjZW50ZXJSOiA2LCBjZW50ZXJDOiAwIH0sXG4gICAgeyByMDogMTIsIGMwOiAxMiwgb3ZlcmxhcFI6IDAsIG92ZXJsYXBDOiAwLCBjZW50ZXJSOiA2LCBjZW50ZXJDOiA2IH0sXG4gIF07XG5cbiAgZm9yIChjb25zdCBjZCBvZiBjb3JuZXJEZWZzKSB7XG4gICAgY29uc3QgcHJlID0gbWFrZUVtcHR5R3JpZCg5LCA5KTtcbiAgICBmb3IgKGxldCBkciA9IDA7IGRyIDwgMzsgZHIrKykge1xuICAgICAgZm9yIChsZXQgZGMgPSAwOyBkYyA8IDM7IGRjKyspIHtcbiAgICAgICAgcHJlW2NkLm92ZXJsYXBSICsgZHJdW2NkLm92ZXJsYXBDICsgZGNdID0gY2VudGVyW2NkLmNlbnRlclIgKyBkcl1bY2QuY2VudGVyQyArIGRjXTtcbiAgICAgIH1cbiAgICB9XG4gICAgY29uc3Qgc29sdmVkID0gc29sdmVQYXJ0aWFsOXg5KHByZSkgPz8gZ2VuZXJhdGVCYXNlTGF0aW5Cb3hTb2x1dGlvbig5LCAzLCAzKTtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHtcbiAgICAgICAgc29sdXRpb25bY2QucjAgKyByXVtjZC5jMCArIGNdID0gc29sdmVkW3JdW2NdO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIC8vIDMuIENhcnZlIGNsdWVzIHBlciA5eDkgc3ViZ3JpZCB3aXRoIGZhc3QgdW5pcXVlbmVzcyBjaGVjayBvbiBlYWNoIHN1YmdyaWRcbiAgY29uc3QgZ2l2ZW5zID0gY2xvbmVHcmlkKHNvbHV0aW9uKTtcbiAgY29uc3QgcmF0aW8gPSBkaWZmaWN1bHR5ID09PSAnZWFzeScgPyAwLjU2IDogZGlmZmljdWx0eSA9PT0gJ21lZGl1bScgPyAwLjQ1IDogMC4zNjtcblxuICAvLyBDYXJ2ZSBlYWNoIHN1YmdyaWQgaW5kZXBlbmRlbnRseSAoc2tpcHBpbmcgYWxyZWFkeS1jYXJ2ZWQgb3ZlcmxhcCBjZWxscylcbiAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgY29uc3Qgc3ViID0gbWFrZUVtcHR5R3JpZCg5LCA5KTtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHN1YltyXVtjXSA9IGdpdmVuc1tzZy5yMCArIHJdW3NnLmMwICsgY107XG4gICAgfVxuXG4gICAgY29uc3QgY29vcmRzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICAgIGxldCBjdXJyZW50QmxhbmtzID0gMDtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHtcbiAgICAgICAgaWYgKHN1YltyXVtjXSA9PT0gMCkgY3VycmVudEJsYW5rcysrO1xuICAgICAgICBlbHNlIGNvb3Jkcy5wdXNoKFtyLCBjXSk7XG4gICAgICB9XG4gICAgfVxuICAgIHNodWZmbGUoY29vcmRzKTtcblxuICAgIGNvbnN0IHRhcmdldEJsYW5rcyA9IE1hdGgucm91bmQoODEgKiAoMSAtIHJhdGlvKSk7XG4gICAgZm9yIChjb25zdCBbciwgY10gb2YgY29vcmRzKSB7XG4gICAgICBpZiAoY3VycmVudEJsYW5rcyA+PSB0YXJnZXRCbGFua3MpIGJyZWFrO1xuICAgICAgY29uc3QgYmFja3VwID0gc3ViW3JdW2NdO1xuICAgICAgc3ViW3JdW2NdID0gMDtcbiAgICAgIGNvbnN0IGNvdW50ID0gY291bnRTb2x1dGlvbnNCb3VuZGVkKGNsb25lR3JpZChzdWIpLCB7XG4gICAgICAgIHNpemU6IDksXG4gICAgICAgIGJveFJvd3M6IDMsXG4gICAgICAgIGJveENvbHM6IDMsXG4gICAgICAgIGxpbWl0OiAyLFxuICAgICAgICBub2RlQnVkZ2V0OiA3MDAsXG4gICAgICB9KTtcbiAgICAgIGlmIChjb3VudCA9PT0gMSkge1xuICAgICAgICBnaXZlbnNbc2cucjAgKyByXVtzZy5jMCArIGNdID0gMDtcbiAgICAgICAgY3VycmVudEJsYW5rcysrO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgc3ViW3JdW2NdID0gYmFja3VwO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGxldCB0b3RhbEJsYW5rcyA9IDA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgMjE7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgMjE7IGMrKykge1xuICAgICAgaWYgKGFjdGl2ZU1hc2tbcl1bY10gJiYgZ2l2ZW5zW3JdW2NdID09PSAwKSB0b3RhbEJsYW5rcysrO1xuICAgIH1cbiAgfVxuXG4gIHJldHVybiB7XG4gICAgdmFyaWFudDogJ3NhbXVyYWknLFxuICAgIHNpemU6IDksXG4gICAgcm93czogMjEsXG4gICAgY29sczogMjEsXG4gICAgbWF4RGlnaXQ6IDksXG4gICAgYm94Um93czogMyxcbiAgICBib3hDb2xzOiAzLFxuICAgIGRpZmZpY3VsdHksXG4gICAgc29sdXRpb24sXG4gICAgZ2l2ZW5zLFxuICAgIGFjdGl2ZU1hc2ssXG4gICAgdG90YWxCbGFua3MsXG4gIH07XG59XG5cbi8qKlxuICogR2VuZXJhdGVzIGEgdmFsaWQgNi1mYWNlIHggKDN4MykgdW5mb2xkZWQgQ3ViZSBOZXQgU3Vkb2t1ICg5eDEyIGdyaWQsIDU0IGFjdGl2ZSBjZWxscywgZGlnaXRzIDEuLjkpLlxuICovXG5mdW5jdGlvbiBnZW5lcmF0ZUN1YmVOZXRQdXp6bGUoZGlmZmljdWx0eTogRGlmZmljdWx0eUlkKTogUHV6emxlRGF0YSB7XG4gIGNvbnN0IGFjdGl2ZU1hc2sgPSBidWlsZEN1YmVOZXRBY3RpdmVNYXNrKCk7XG4gIGNvbnN0IHNvbHV0aW9uID0gbWFrZUVtcHR5R3JpZCg5LCAxMik7XG4gIGNvbnN0IGNlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICBmb3IgKGNvbnN0IGYgb2YgQ1VCRV9GQUNFUykge1xuICAgIGZvciAobGV0IHIgPSBmLnIwOyByIDwgZi5yMCArIDM7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IGYuYzA7IGMgPCBmLmMwICsgMzsgYysrKSB7XG4gICAgICAgIGNlbGxzLnB1c2goW3IsIGNdKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICAvLyBTb2x2ZSA1NC1jZWxsIGN1YmUgZ3JhcGggd2l0aCBNUlZcbiAgY29uc3QgZnVsbE1hc2sgPSA1MTE7XG4gIGxldCBzdGVwcyA9IDA7XG4gIGZ1bmN0aW9uIHNvbHZlQ3ViZSgpOiBib29sZWFuIHtcbiAgICBpZiAoKytzdGVwcyA+IDM1MDAwKSByZXR1cm4gZmFsc2U7XG4gICAgbGV0IGJlc3RJZHggPSAtMTtcbiAgICBsZXQgYmVzdEF2YWlsID0gMDtcbiAgICBsZXQgYmVzdENvdW50ID0gMTA7XG5cbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGNlbGxzLmxlbmd0aDsgaSsrKSB7XG4gICAgICBjb25zdCBbciwgY10gPSBjZWxsc1tpXTtcbiAgICAgIGlmIChzb2x1dGlvbltyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICBsZXQgdXNlZCA9IDA7XG4gICAgICBmb3IgKGNvbnN0IFtwciwgcGNdIG9mIGdldEN1YmVOZXRQZWVycyhyLCBjKSkge1xuICAgICAgICBjb25zdCBwdiA9IHNvbHV0aW9uW3ByXVtwY107XG4gICAgICAgIGlmIChwdiA+IDApIHVzZWQgfD0gMSA8PCAocHYgLSAxKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgIGlmIChhdmFpbCA9PT0gMCkgcmV0dXJuIGZhbHNlO1xuICAgICAgbGV0IGNudCA9IDA7XG4gICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICB3aGlsZSAodG1wKSB7XG4gICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICBjbnQrKztcbiAgICAgIH1cbiAgICAgIGlmIChjbnQgPCBiZXN0Q291bnQpIHtcbiAgICAgICAgYmVzdENvdW50ID0gY250O1xuICAgICAgICBiZXN0SWR4ID0gaTtcbiAgICAgICAgYmVzdEF2YWlsID0gYXZhaWw7XG4gICAgICAgIGlmIChjbnQgPT09IDEpIGJyZWFrO1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmIChiZXN0SWR4ID09PSAtMSkgcmV0dXJuIHRydWU7XG4gICAgY29uc3QgW3IsIGNdID0gY2VsbHNbYmVzdElkeF07XG4gICAgY29uc3QgZGlnaXRzOiBudW1iZXJbXSA9IFtdO1xuICAgIGZvciAobGV0IGQgPSAwOyBkIDwgOTsgZCsrKSB7XG4gICAgICBpZiAoYmVzdEF2YWlsICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQgKyAxKTtcbiAgICB9XG4gICAgc2h1ZmZsZShkaWdpdHMpO1xuXG4gICAgZm9yIChjb25zdCBkIG9mIGRpZ2l0cykge1xuICAgICAgc29sdXRpb25bcl1bY10gPSBkO1xuICAgICAgaWYgKHNvbHZlQ3ViZSgpKSByZXR1cm4gdHJ1ZTtcbiAgICAgIHNvbHV0aW9uW3JdW2NdID0gMDtcbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgZm9yIChsZXQgYXR0ZW1wdCA9IDA7IGF0dGVtcHQgPCA1OyBhdHRlbXB0KyspIHtcbiAgICBzdGVwcyA9IDA7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCA5OyByKyspIHNvbHV0aW9uW3JdLmZpbGwoMCk7XG4gICAgaWYgKHNvbHZlQ3ViZSgpKSBicmVhaztcbiAgfVxuXG4gIC8vIENhcnZlIGNsdWVzIHdpdGggdW5pcXVlbmVzcyB2ZXJpZmljYXRpb24gb24gdGhlIGN1YmUgcGVlciBncmFwaFxuICBjb25zdCBnaXZlbnMgPSBjbG9uZUdyaWQoc29sdXRpb24pO1xuICBjb25zdCByYXRpbyA9IGRpZmZpY3VsdHkgPT09ICdlYXN5JyA/IDAuNTYgOiBkaWZmaWN1bHR5ID09PSAnbWVkaXVtJyA/IDAuNDQgOiAwLjM0O1xuICBjb25zdCB0YXJnZXRCbGFua3MgPSBNYXRoLnJvdW5kKGNlbGxzLmxlbmd0aCAqICgxIC0gcmF0aW8pKTtcbiAgY29uc3Qgb3JkZXIgPSBzaHVmZmxlKGNlbGxzLnNsaWNlKCkpO1xuICBsZXQgYmxhbmtzID0gMDtcblxuICBmdW5jdGlvbiBjb3VudEN1YmVTb2x1dGlvbnMoYm9hcmQ6IG51bWJlcltdW10sIG5vZGVCdWRnZXQ6IG51bWJlcik6IG51bWJlciB7XG4gICAgbGV0IHNvbHMgPSAwO1xuICAgIGxldCBub2RlcyA9IDA7XG4gICAgbGV0IHRpbWVkT3V0ID0gZmFsc2U7XG5cbiAgICBmdW5jdGlvbiBkZnMoKTogdm9pZCB7XG4gICAgICBpZiAoc29scyA+PSAyIHx8IHRpbWVkT3V0KSByZXR1cm47XG4gICAgICBpZiAoKytub2RlcyA+IG5vZGVCdWRnZXQpIHtcbiAgICAgICAgdGltZWRPdXQgPSB0cnVlO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBsZXQgYnIgPSAtMTtcbiAgICAgIGxldCBiYyA9IC0xO1xuICAgICAgbGV0IGJhID0gMDtcbiAgICAgIGxldCBiZXN0ID0gMTA7XG5cbiAgICAgIGZvciAoY29uc3QgW3IsIGNdIG9mIGNlbGxzKSB7XG4gICAgICAgIGlmIChib2FyZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGxldCB1c2VkID0gMDtcbiAgICAgICAgZm9yIChjb25zdCBbcHIsIHBjXSBvZiBnZXRDdWJlTmV0UGVlcnMociwgYykpIHtcbiAgICAgICAgICBjb25zdCBwdiA9IGJvYXJkW3ByXVtwY107XG4gICAgICAgICAgaWYgKHB2ID4gMCkgdXNlZCB8PSAxIDw8IChwdiAtIDEpO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm47XG4gICAgICAgIGxldCBjbnQgPSAwO1xuICAgICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICB0bXAgJj0gdG1wIC0gMTtcbiAgICAgICAgICBjbnQrKztcbiAgICAgICAgfVxuICAgICAgICBpZiAoY250IDwgYmVzdCkge1xuICAgICAgICAgIGJlc3QgPSBjbnQ7XG4gICAgICAgICAgYnIgPSByO1xuICAgICAgICAgIGJjID0gYztcbiAgICAgICAgICBiYSA9IGF2YWlsO1xuICAgICAgICAgIGlmIChjbnQgPT09IDEpIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIGlmIChiciA9PT0gLTEpIHtcbiAgICAgICAgc29scysrO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG5cbiAgICAgIGxldCBtYXNrID0gYmE7XG4gICAgICB3aGlsZSAobWFzayAmJiBzb2xzIDwgMiAmJiAhdGltZWRPdXQpIHtcbiAgICAgICAgY29uc3QgYml0ID0gbWFzayAmIC1tYXNrO1xuICAgICAgICBtYXNrIF49IGJpdDtcbiAgICAgICAgY29uc3QgZGlnaXQgPSAoTWF0aC5jbHozMihiaXQpIF4gMzEpICsgMTtcbiAgICAgICAgYm9hcmRbYnJdW2JjXSA9IGRpZ2l0O1xuICAgICAgICBkZnMoKTtcbiAgICAgICAgYm9hcmRbYnJdW2JjXSA9IDA7XG4gICAgICB9XG4gICAgfVxuXG4gICAgZGZzKCk7XG4gICAgcmV0dXJuIHRpbWVkT3V0ID8gLTEgOiBzb2xzO1xuICB9XG5cbiAgZm9yIChjb25zdCBbciwgY10gb2Ygb3JkZXIpIHtcbiAgICBpZiAoYmxhbmtzID49IHRhcmdldEJsYW5rcykgYnJlYWs7XG4gICAgY29uc3QgYmFja3VwID0gZ2l2ZW5zW3JdW2NdO1xuICAgIGdpdmVuc1tyXVtjXSA9IDA7XG4gICAgaWYgKGNvdW50Q3ViZVNvbHV0aW9ucyhjbG9uZUdyaWQoZ2l2ZW5zKSwgMTIwMCkgPT09IDEpIHtcbiAgICAgIGJsYW5rcysrO1xuICAgIH0gZWxzZSB7XG4gICAgICBnaXZlbnNbcl1bY10gPSBiYWNrdXA7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICB2YXJpYW50OiAnY3ViZW5ldCcsXG4gICAgc2l6ZTogOSxcbiAgICByb3dzOiA5LFxuICAgIGNvbHM6IDEyLFxuICAgIG1heERpZ2l0OiA5LFxuICAgIGJveFJvd3M6IDMsXG4gICAgYm94Q29sczogMyxcbiAgICBkaWZmaWN1bHR5LFxuICAgIHNvbHV0aW9uLFxuICAgIGdpdmVucyxcbiAgICBhY3RpdmVNYXNrLFxuICAgIHRvdGFsQmxhbmtzOiBibGFua3MsXG4gIH07XG59XG5cbmludGVyZmFjZSBTb2x2ZXJPcHRpb25zIHtcbiAgc2l6ZTogbnVtYmVyO1xuICBib3hSb3dzOiBudW1iZXI7XG4gIGJveENvbHM6IG51bWJlcjtcbiAgZGlhZ29uYWw/OiBib29sZWFuO1xuICB3aW5kb3c/OiBib29sZWFuO1xuICBub25Db25zZWN1dGl2ZT86IGJvb2xlYW47XG4gIHJlZ2lvbk1hcD86IG51bWJlcltdW107XG4gIGNvbnNlY3V0aXZlSD86IGJvb2xlYW5bXVtdO1xuICBjb25zZWN1dGl2ZVY/OiBib29sZWFuW11bXTtcbiAgbGltaXQ6IG51bWJlcjtcbiAgbm9kZUJ1ZGdldDogbnVtYmVyO1xufVxuXG4vKipcbiAqIENvdW50cyBzb2x1dGlvbnMgdXAgdG8gYGxpbWl0YCB1c2luZyBNUlYgYmFja3RyYWNraW5nIHdpdGggYSBzdHJpY3Qgbm9kZSBidWRnZXQuXG4gKiBTdXBwb3J0cyBDbGFzc2ljLCBEaWFnb25hbCwgV2luZG93LCBKaWdzYXcsIENvbnNlY3V0aXZlLCBhbmQgTm9uLUNvbnNlY3V0aXZlIGNvbnN0cmFpbnRzLlxuICovXG5mdW5jdGlvbiBjb3VudFNvbHV0aW9uc0JvdW5kZWQoYm9hcmQ6IG51bWJlcltdW10sIG9wdHM6IFNvbHZlck9wdGlvbnMpOiBudW1iZXIge1xuICBjb25zdCB7IHNpemUsIGJveFJvd3MsIGJveENvbHMsIGRpYWdvbmFsLCB3aW5kb3c6IGlzV2luZG93LCBub25Db25zZWN1dGl2ZSwgcmVnaW9uTWFwLCBjb25zZWN1dGl2ZUgsIGNvbnNlY3V0aXZlViwgbGltaXQsIG5vZGVCdWRnZXQgfSA9IG9wdHM7XG4gIGNvbnN0IHJvd01hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgY29sTWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBib3hNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IHdpbk1hc2sgPSBpc1dpbmRvdyA/IG5ldyBJbnQzMkFycmF5KDQpIDogbnVsbDtcbiAgbGV0IG1haW5EaWFnTWFzayA9IDA7XG4gIGxldCBhbnRpRGlhZ01hc2sgPSAwO1xuICBjb25zdCBmdWxsTWFzayA9ICgxIDw8IHNpemUpIC0gMTtcbiAgY29uc3Qgc3RhY2tzUGVyUm93ID0gc2l6ZSAvIGJveENvbHM7XG5cbiAgY29uc3QgYm94T2YgPSAocjogbnVtYmVyLCBjOiBudW1iZXIpID0+XG4gICAgcmVnaW9uTWFwXG4gICAgICA/IHJlZ2lvbk1hcFtyXVtjXVxuICAgICAgOiBNYXRoLmZsb29yKHIgLyBib3hSb3dzKSAqIHN0YWNrc1BlclJvdyArIE1hdGguZmxvb3IoYyAvIGJveENvbHMpO1xuXG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgIGNvbnN0IHYgPSBib2FyZFtyXVtjXTtcbiAgICAgIGlmICh2ID09PSAwKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IGJpdCA9IDEgPDwgKHYgLSAxKTtcbiAgICAgIGNvbnN0IGIgPSBib3hPZihyLCBjKTtcbiAgICAgIGNvbnN0IHcgPSBpc1dpbmRvdyA/IGdldFdpbmRvd0luZGV4KHIsIGMpIDogLTE7XG4gICAgICBpZiAoXG4gICAgICAgIChyb3dNYXNrW3JdICYgYml0KSB8fFxuICAgICAgICAoY29sTWFza1tjXSAmIGJpdCkgfHxcbiAgICAgICAgKGJveE1hc2tbYl0gJiBiaXQpIHx8XG4gICAgICAgICh3ICE9PSAtMSAmJiB3aW5NYXNrICYmICh3aW5NYXNrW3ddICYgYml0KSkgfHxcbiAgICAgICAgKGRpYWdvbmFsICYmIHIgPT09IGMgJiYgKG1haW5EaWFnTWFzayAmIGJpdCkpIHx8XG4gICAgICAgIChkaWFnb25hbCAmJiByICsgYyA9PT0gc2l6ZSAtIDEgJiYgKGFudGlEaWFnTWFzayAmIGJpdCkpXG4gICAgICApIHtcbiAgICAgICAgcmV0dXJuIDA7XG4gICAgICB9XG4gICAgICByb3dNYXNrW3JdIHw9IGJpdDtcbiAgICAgIGNvbE1hc2tbY10gfD0gYml0O1xuICAgICAgYm94TWFza1tiXSB8PSBiaXQ7XG4gICAgICBpZiAodyAhPT0gLTEgJiYgd2luTWFzaykgd2luTWFza1t3XSB8PSBiaXQ7XG4gICAgICBpZiAoZGlhZ29uYWwgJiYgciA9PT0gYykgbWFpbkRpYWdNYXNrIHw9IGJpdDtcbiAgICAgIGlmIChkaWFnb25hbCAmJiByICsgYyA9PT0gc2l6ZSAtIDEpIGFudGlEaWFnTWFzayB8PSBiaXQ7XG4gICAgfVxuICB9XG5cbiAgbGV0IHNvbHV0aW9ucyA9IDA7XG4gIGxldCBub2RlcyA9IDA7XG4gIGxldCB0aW1lZE91dCA9IGZhbHNlO1xuXG4gIGZ1bmN0aW9uIG5laWdoYm9yTWFza0ZvcihyOiBudW1iZXIsIGM6IG51bWJlcik6IG51bWJlciB7XG4gICAgbGV0IGFsbG93ZWQgPSBmdWxsTWFzaztcbiAgICBpZiAobm9uQ29uc2VjdXRpdmUpIHtcbiAgICAgIGxldCBmb3JiaWQgPSAwO1xuICAgICAgaWYgKHIgPiAwICYmIGJvYXJkW3IgLSAxXVtjXSkge1xuICAgICAgICBjb25zdCB2ID0gYm9hcmRbciAtIDFdW2NdO1xuICAgICAgICBpZiAodiA+IDEpIGZvcmJpZCB8PSAxIDw8ICh2IC0gMik7XG4gICAgICAgIGlmICh2IDwgc2l6ZSkgZm9yYmlkIHw9IDEgPDwgdjtcbiAgICAgIH1cbiAgICAgIGlmIChyIDwgc2l6ZSAtIDEgJiYgYm9hcmRbciArIDFdW2NdKSB7XG4gICAgICAgIGNvbnN0IHYgPSBib2FyZFtyICsgMV1bY107XG4gICAgICAgIGlmICh2ID4gMSkgZm9yYmlkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgaWYgKHYgPCBzaXplKSBmb3JiaWQgfD0gMSA8PCB2O1xuICAgICAgfVxuICAgICAgaWYgKGMgPiAwICYmIGJvYXJkW3JdW2MgLSAxXSkge1xuICAgICAgICBjb25zdCB2ID0gYm9hcmRbcl1bYyAtIDFdO1xuICAgICAgICBpZiAodiA+IDEpIGZvcmJpZCB8PSAxIDw8ICh2IC0gMik7XG4gICAgICAgIGlmICh2IDwgc2l6ZSkgZm9yYmlkIHw9IDEgPDwgdjtcbiAgICAgIH1cbiAgICAgIGlmIChjIDwgc2l6ZSAtIDEgJiYgYm9hcmRbcl1bYyArIDFdKSB7XG4gICAgICAgIGNvbnN0IHYgPSBib2FyZFtyXVtjICsgMV07XG4gICAgICAgIGlmICh2ID4gMSkgZm9yYmlkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgaWYgKHYgPCBzaXplKSBmb3JiaWQgfD0gMSA8PCB2O1xuICAgICAgfVxuICAgICAgYWxsb3dlZCAmPSB+Zm9yYmlkO1xuICAgIH1cblxuICAgIGlmIChjb25zZWN1dGl2ZUggJiYgY29uc2VjdXRpdmVWKSB7XG4gICAgICBjb25zdCBjaGVja1BhaXIgPSAobnY6IG51bWJlciwgbXVzdENvbnNlYzogYm9vbGVhbikgPT4ge1xuICAgICAgICBpZiAobnYgPT09IDApIHJldHVybjtcbiAgICAgICAgbGV0IGFkakJpdHMgPSAwO1xuICAgICAgICBpZiAobnYgPiAxKSBhZGpCaXRzIHw9IDEgPDwgKG52IC0gMik7XG4gICAgICAgIGlmIChudiA8IHNpemUpIGFkakJpdHMgfD0gMSA8PCBudjtcbiAgICAgICAgaWYgKG11c3RDb25zZWMpIHtcbiAgICAgICAgICBhbGxvd2VkICY9IGFkakJpdHM7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgYWxsb3dlZCAmPSB+YWRqQml0cztcbiAgICAgICAgfVxuICAgICAgfTtcbiAgICAgIGlmIChjID4gMCkgY2hlY2tQYWlyKGJvYXJkW3JdW2MgLSAxXSwgY29uc2VjdXRpdmVIW3JdW2MgLSAxXSk7XG4gICAgICBpZiAoYyA8IHNpemUgLSAxKSBjaGVja1BhaXIoYm9hcmRbcl1bYyArIDFdLCBjb25zZWN1dGl2ZUhbcl1bY10pO1xuICAgICAgaWYgKHIgPiAwKSBjaGVja1BhaXIoYm9hcmRbciAtIDFdW2NdLCBjb25zZWN1dGl2ZVZbciAtIDFdW2NdKTtcbiAgICAgIGlmIChyIDwgc2l6ZSAtIDEpIGNoZWNrUGFpcihib2FyZFtyICsgMV1bY10sIGNvbnNlY3V0aXZlVltyXVtjXSk7XG4gICAgfVxuICAgIHJldHVybiBhbGxvd2VkO1xuICB9XG5cbiAgZnVuY3Rpb24gZGZzKCk6IHZvaWQge1xuICAgIGlmIChzb2x1dGlvbnMgPj0gbGltaXQgfHwgdGltZWRPdXQpIHJldHVybjtcbiAgICBpZiAoKytub2RlcyA+IG5vZGVCdWRnZXQpIHtcbiAgICAgIHRpbWVkT3V0ID0gdHJ1ZTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBsZXQgYmVzdFIgPSAtMTtcbiAgICBsZXQgYmVzdEMgPSAtMTtcbiAgICBsZXQgYmVzdEF2YWlsID0gMDtcbiAgICBsZXQgYmVzdENvdW50ID0gc2l6ZSArIDE7XG5cbiAgICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgICAgaWYgKGJvYXJkW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgYiA9IGJveE9mKHIsIGMpO1xuICAgICAgICBjb25zdCB3ID0gaXNXaW5kb3cgPyBnZXRXaW5kb3dJbmRleChyLCBjKSA6IC0xO1xuICAgICAgICBsZXQgdXNlZCA9IHJvd01hc2tbcl0gfCBjb2xNYXNrW2NdIHwgYm94TWFza1tiXTtcbiAgICAgICAgaWYgKHcgIT09IC0xICYmIHdpbk1hc2spIHVzZWQgfD0gd2luTWFza1t3XTtcbiAgICAgICAgaWYgKGRpYWdvbmFsKSB7XG4gICAgICAgICAgaWYgKHIgPT09IGMpIHVzZWQgfD0gbWFpbkRpYWdNYXNrO1xuICAgICAgICAgIGlmIChyICsgYyA9PT0gc2l6ZSAtIDEpIHVzZWQgfD0gYW50aURpYWdNYXNrO1xuICAgICAgICB9XG4gICAgICAgIGxldCBhdmFpbCA9IGZ1bGxNYXNrICYgfnVzZWQ7XG4gICAgICAgIGlmIChub25Db25zZWN1dGl2ZSB8fCAoY29uc2VjdXRpdmVIICYmIGNvbnNlY3V0aXZlVikpIHtcbiAgICAgICAgICBhdmFpbCAmPSBuZWlnaGJvck1hc2tGb3IociwgYyk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm47XG4gICAgICAgIGxldCBjbnQgPSAwO1xuICAgICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICB0bXAgJj0gdG1wIC0gMTtcbiAgICAgICAgICBjbnQrKztcbiAgICAgICAgfVxuICAgICAgICBpZiAoY250IDwgYmVzdENvdW50KSB7XG4gICAgICAgICAgYmVzdENvdW50ID0gY250O1xuICAgICAgICAgIGJlc3RSID0gcjtcbiAgICAgICAgICBiZXN0QyA9IGM7XG4gICAgICAgICAgYmVzdEF2YWlsID0gYXZhaWw7XG4gICAgICAgICAgaWYgKGNudCA9PT0gMSkgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmIChiZXN0Q291bnQgPT09IDEpIGJyZWFrO1xuICAgIH1cblxuICAgIGlmIChiZXN0UiA9PT0gLTEpIHtcbiAgICAgIHNvbHV0aW9ucysrO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IGIgPSBib3hPZihiZXN0UiwgYmVzdEMpO1xuICAgIGNvbnN0IHcgPSBpc1dpbmRvdyA/IGdldFdpbmRvd0luZGV4KGJlc3RSLCBiZXN0QykgOiAtMTtcbiAgICBjb25zdCBvbk1haW4gPSBkaWFnb25hbCAmJiBiZXN0UiA9PT0gYmVzdEM7XG4gICAgY29uc3Qgb25BbnRpID0gZGlhZ29uYWwgJiYgYmVzdFIgKyBiZXN0QyA9PT0gc2l6ZSAtIDE7XG5cbiAgICBsZXQgbWFzayA9IGJlc3RBdmFpbDtcbiAgICB3aGlsZSAobWFzayAmJiBzb2x1dGlvbnMgPCBsaW1pdCAmJiAhdGltZWRPdXQpIHtcbiAgICAgIGNvbnN0IGJpdCA9IG1hc2sgJiAtbWFzaztcbiAgICAgIG1hc2sgXj0gYml0O1xuICAgICAgY29uc3QgZGlnaXQgPSBNYXRoLmNsejMyKGJpdCkgXiAzMTtcblxuICAgICAgYm9hcmRbYmVzdFJdW2Jlc3RDXSA9IGRpZ2l0ICsgMTtcbiAgICAgIHJvd01hc2tbYmVzdFJdIHw9IGJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdIHw9IGJpdDtcbiAgICAgIGJveE1hc2tbYl0gfD0gYml0O1xuICAgICAgaWYgKHcgIT09IC0xICYmIHdpbk1hc2spIHdpbk1hc2tbd10gfD0gYml0O1xuICAgICAgaWYgKG9uTWFpbikgbWFpbkRpYWdNYXNrIHw9IGJpdDtcbiAgICAgIGlmIChvbkFudGkpIGFudGlEaWFnTWFzayB8PSBiaXQ7XG5cbiAgICAgIGRmcygpO1xuXG4gICAgICBib2FyZFtiZXN0Ul1bYmVzdENdID0gMDtcbiAgICAgIHJvd01hc2tbYmVzdFJdICY9IH5iaXQ7XG4gICAgICBjb2xNYXNrW2Jlc3RDXSAmPSB+Yml0O1xuICAgICAgYm94TWFza1tiXSAmPSB+Yml0O1xuICAgICAgaWYgKHcgIT09IC0xICYmIHdpbk1hc2spIHdpbk1hc2tbd10gJj0gfmJpdDtcbiAgICAgIGlmIChvbk1haW4pIG1haW5EaWFnTWFzayAmPSB+Yml0O1xuICAgICAgaWYgKG9uQW50aSkgYW50aURpYWdNYXNrICY9IH5iaXQ7XG4gICAgfVxuICB9XG5cbiAgZGZzKCk7XG4gIHJldHVybiB0aW1lZE91dCA/IC0xIDogc29sdXRpb25zO1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZUtpbGxlckNhZ2VzKHNvbHV0aW9uOiBudW1iZXJbXVtdKTogS2lsbGVyQ2FnZVtdIHtcbiAgY29uc3Qgc2l6ZSA9IHNvbHV0aW9uLmxlbmd0aDtcbiAgY29uc3QgYXNzaWduZWQgPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBzaXplIH0sICgpID0+IG5ldyBJbnQzMkFycmF5KHNpemUpLmZpbGwoLTEpKTtcbiAgY29uc3QgY2FnZXM6IEtpbGxlckNhZ2VbXSA9IFtdO1xuICBjb25zdCBkaXJzID0gW1xuICAgIFstMSwgMF0sXG4gICAgWzEsIDBdLFxuICAgIFswLCAtMV0sXG4gICAgWzAsIDFdLFxuICBdO1xuXG4gIGNvbnN0IGNvb3JkczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykgY29vcmRzLnB1c2goW3IsIGNdKTtcbiAgfVxuICBzaHVmZmxlKGNvb3Jkcyk7XG5cbiAgZm9yIChjb25zdCBbc3IsIHNjXSBvZiBjb29yZHMpIHtcbiAgICBpZiAoYXNzaWduZWRbc3JdW3NjXSAhPT0gLTEpIGNvbnRpbnVlO1xuICAgIGNvbnN0IGNhZ2VJZCA9IGNhZ2VzLmxlbmd0aDtcbiAgICBjb25zdCB0YXJnZXRMZW4gPSBNYXRoLnJhbmRvbSgpIDwgMC40NSA/IDIgOiBNYXRoLnJhbmRvbSgpIDwgMC44ID8gMyA6IDQ7XG4gICAgY29uc3QgY2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW1tzciwgc2NdXTtcbiAgICBjb25zdCB1c2VkVmFscyA9IG5ldyBTZXQ8bnVtYmVyPihbc29sdXRpb25bc3JdW3NjXV0pO1xuICAgIGFzc2lnbmVkW3NyXVtzY10gPSBjYWdlSWQ7XG5cbiAgICB3aGlsZSAoY2VsbHMubGVuZ3RoIDwgdGFyZ2V0TGVuKSB7XG4gICAgICBjb25zdCBmcm9udGllcjogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgIGZvciAoY29uc3QgW2NyLCBjY10gb2YgY2VsbHMpIHtcbiAgICAgICAgZm9yIChjb25zdCBbZHIsIGRjXSBvZiBkaXJzKSB7XG4gICAgICAgICAgY29uc3QgbnIgPSBjciArIGRyO1xuICAgICAgICAgIGNvbnN0IG5jID0gY2MgKyBkYztcbiAgICAgICAgICBpZiAoXG4gICAgICAgICAgICBuciA+PSAwICYmXG4gICAgICAgICAgICBuciA8IHNpemUgJiZcbiAgICAgICAgICAgIG5jID49IDAgJiZcbiAgICAgICAgICAgIG5jIDwgc2l6ZSAmJlxuICAgICAgICAgICAgYXNzaWduZWRbbnJdW25jXSA9PT0gLTEgJiZcbiAgICAgICAgICAgICF1c2VkVmFscy5oYXMoc29sdXRpb25bbnJdW25jXSlcbiAgICAgICAgICApIHtcbiAgICAgICAgICAgIGZyb250aWVyLnB1c2goW25yLCBuY10pO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGZyb250aWVyLmxlbmd0aCA9PT0gMCkgYnJlYWs7XG4gICAgICBjb25zdCBbbnIsIG5jXSA9IGZyb250aWVyW01hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIGZyb250aWVyLmxlbmd0aCldO1xuICAgICAgYXNzaWduZWRbbnJdW25jXSA9IGNhZ2VJZDtcbiAgICAgIHVzZWRWYWxzLmFkZChzb2x1dGlvbltucl1bbmNdKTtcbiAgICAgIGNlbGxzLnB1c2goW25yLCBuY10pO1xuICAgIH1cblxuICAgIGlmIChjZWxscy5sZW5ndGggPT09IDEpIHtcbiAgICAgIGNvbnN0IHZhbCA9IHNvbHV0aW9uW3NyXVtzY107XG4gICAgICBsZXQgbWVyZ2VkID0gZmFsc2U7XG4gICAgICBmb3IgKGNvbnN0IFtkciwgZGNdIG9mIHNodWZmbGUoZGlycy5zbGljZSgpKSkge1xuICAgICAgICBjb25zdCBuciA9IHNyICsgZHI7XG4gICAgICAgIGNvbnN0IG5jID0gc2MgKyBkYztcbiAgICAgICAgaWYgKG5yIDwgMCB8fCBuciA+PSBzaXplIHx8IG5jIDwgMCB8fCBuYyA+PSBzaXplKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgbmVpZ2hib3JJZCA9IGFzc2lnbmVkW25yXVtuY107XG4gICAgICAgIGlmIChuZWlnaGJvcklkICE9PSAtMSAmJiBuZWlnaGJvcklkIDwgY2FnZXMubGVuZ3RoKSB7XG4gICAgICAgICAgY29uc3QgbmVpZ2hib3JDYWdlID0gY2FnZXNbbmVpZ2hib3JJZF07XG4gICAgICAgICAgaWYgKFxuICAgICAgICAgICAgbmVpZ2hib3JDYWdlLmNlbGxzLmxlbmd0aCA8IDQgJiZcbiAgICAgICAgICAgICFuZWlnaGJvckNhZ2UuY2VsbHMuc29tZSgoW3IsIGNdKSA9PiBzb2x1dGlvbltyXVtjXSA9PT0gdmFsKVxuICAgICAgICAgICkge1xuICAgICAgICAgICAgbmVpZ2hib3JDYWdlLmNlbGxzLnB1c2goW3NyLCBzY10pO1xuICAgICAgICAgICAgbmVpZ2hib3JDYWdlLnN1bSArPSB2YWw7XG4gICAgICAgICAgICBuZWlnaGJvckNhZ2UuYW5jaG9yID0gcGlja0FuY2hvckNlbGwobmVpZ2hib3JDYWdlLmNlbGxzKTtcbiAgICAgICAgICAgIGFzc2lnbmVkW3NyXVtzY10gPSBuZWlnaGJvcklkO1xuICAgICAgICAgICAgbWVyZ2VkID0gdHJ1ZTtcbiAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKG1lcmdlZCkgY29udGludWU7XG4gICAgfVxuXG4gICAgY29uc3Qgc3VtID0gY2VsbHMucmVkdWNlKChhY2MsIFtyLCBjXSkgPT4gYWNjICsgc29sdXRpb25bcl1bY10sIDApO1xuICAgIGNhZ2VzLnB1c2goe1xuICAgICAgaWQ6IGNhZ2VJZCxcbiAgICAgIGNlbGxzLFxuICAgICAgc3VtLFxuICAgICAgYW5jaG9yOiBwaWNrQW5jaG9yQ2VsbChjZWxscyksXG4gICAgfSk7XG4gIH1cblxuICByZXR1cm4gY2FnZXM7XG59XG5cbmZ1bmN0aW9uIHBpY2tBbmNob3JDZWxsKGNlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPik6IFtudW1iZXIsIG51bWJlcl0ge1xuICBsZXQgYmVzdCA9IGNlbGxzWzBdO1xuICBmb3IgKGNvbnN0IGNlbGwgb2YgY2VsbHMpIHtcbiAgICBpZiAoY2VsbFswXSA8IGJlc3RbMF0gfHwgKGNlbGxbMF0gPT09IGJlc3RbMF0gJiYgY2VsbFsxXSA8IGJlc3RbMV0pKSB7XG4gICAgICBiZXN0ID0gY2VsbDtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIGJlc3Q7XG59XG5cbmZ1bmN0aW9uIGdlbmVyYXRlT2RkRXZlbk1hcChcbiAgc29sdXRpb246IG51bWJlcltdW10sXG4gIGdpdmVuczogbnVtYmVyW11bXSxcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkXG4pOiBudW1iZXJbXVtdIHtcbiAgY29uc3Qgc2l6ZSA9IHNvbHV0aW9uLmxlbmd0aDtcbiAgY29uc3QgbWFwID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3QgYmxhbmtzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICBjb25zdCBmaWxsZWQ6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG5cbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgaWYgKGdpdmVuc1tyXVtjXSA9PT0gMCkgYmxhbmtzLnB1c2goW3IsIGNdKTtcbiAgICAgIGVsc2UgZmlsbGVkLnB1c2goW3IsIGNdKTtcbiAgICB9XG4gIH1cbiAgc2h1ZmZsZShibGFua3MpO1xuICBzaHVmZmxlKGZpbGxlZCk7XG5cbiAgY29uc3QgYmxhbmtUYXJnZXQgPSBkaWZmaWN1bHR5ID09PSAnZWFzeScgPyAyOCA6IGRpZmZpY3VsdHkgPT09ICdtZWRpdW0nID8gMjQgOiAyMDtcbiAgY29uc3QgZ2l2ZW5UYXJnZXQgPSA4O1xuXG4gIGZvciAobGV0IGkgPSAwOyBpIDwgTWF0aC5taW4oYmxhbmtUYXJnZXQsIGJsYW5rcy5sZW5ndGgpOyBpKyspIHtcbiAgICBjb25zdCBbciwgY10gPSBibGFua3NbaV07XG4gICAgbWFwW3JdW2NdID0gc29sdXRpb25bcl1bY10gJSAyID09PSAxID8gMSA6IDI7XG4gIH1cbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBNYXRoLm1pbihnaXZlblRhcmdldCwgZmlsbGVkLmxlbmd0aCk7IGkrKykge1xuICAgIGNvbnN0IFtyLCBjXSA9IGZpbGxlZFtpXTtcbiAgICBtYXBbcl1bY10gPSBzb2x1dGlvbltyXVtjXSAlIDIgPT09IDEgPyAxIDogMjtcbiAgfVxuICByZXR1cm4gbWFwO1xufVxuXG5mdW5jdGlvbiBidWlsZENvbnNlY3V0aXZlTWFya2Vycyhzb2x1dGlvbjogbnVtYmVyW11bXSk6IHtcbiAgY29uc2VjdXRpdmVIOiBib29sZWFuW11bXTtcbiAgY29uc2VjdXRpdmVWOiBib29sZWFuW11bXTtcbn0ge1xuICBjb25zdCBuID0gc29sdXRpb24ubGVuZ3RoO1xuICBjb25zdCBjb25zZWN1dGl2ZUggPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBuIH0sIChfLCByKSA9PlxuICAgIEFycmF5LmZyb20oeyBsZW5ndGg6IG4gLSAxIH0sIChfLCBjKSA9PiBNYXRoLmFicyhzb2x1dGlvbltyXVtjXSAtIHNvbHV0aW9uW3JdW2MgKyAxXSkgPT09IDEpXG4gICk7XG4gIGNvbnN0IGNvbnNlY3V0aXZlViA9IEFycmF5LmZyb20oeyBsZW5ndGg6IG4gLSAxIH0sIChfLCByKSA9PlxuICAgIEFycmF5LmZyb20oeyBsZW5ndGg6IG4gfSwgKF8sIGMpID0+IE1hdGguYWJzKHNvbHV0aW9uW3JdW2NdIC0gc29sdXRpb25bciArIDFdW2NdKSA9PT0gMSlcbiAgKTtcbiAgcmV0dXJuIHsgY29uc2VjdXRpdmVILCBjb25zZWN1dGl2ZVYgfTtcbn1cblxuZnVuY3Rpb24gY291bnRWaXNpYmxlU2t5c2NyYXBlcnMobGluZTogbnVtYmVyW10pOiBudW1iZXIge1xuICBsZXQgbWF4SCA9IDA7XG4gIGxldCBjb3VudCA9IDA7XG4gIGZvciAoY29uc3QgaCBvZiBsaW5lKSB7XG4gICAgaWYgKGggPiBtYXhIKSB7XG4gICAgICBtYXhIID0gaDtcbiAgICAgIGNvdW50Kys7XG4gICAgfVxuICB9XG4gIHJldHVybiBjb3VudDtcbn1cblxuZnVuY3Rpb24gYnVpbGRTa3lzY3JhcGVyQ2x1ZXMoXG4gIHNvbHV0aW9uOiBudW1iZXJbXVtdLFxuICBkaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWRcbik6IFNreXNjcmFwZXJDbHVlcyB7XG4gIGNvbnN0IG4gPSBzb2x1dGlvbi5sZW5ndGg7XG4gIGNvbnN0IHRvcDogbnVtYmVyW10gPSBbXTtcbiAgY29uc3QgYm90dG9tOiBudW1iZXJbXSA9IFtdO1xuICBjb25zdCBsZWZ0OiBudW1iZXJbXSA9IFtdO1xuICBjb25zdCByaWdodDogbnVtYmVyW10gPSBbXTtcblxuICBmb3IgKGxldCBjID0gMDsgYyA8IG47IGMrKykge1xuICAgIGNvbnN0IGNvbCA9IEFycmF5LmZyb20oeyBsZW5ndGg6IG4gfSwgKF8sIHIpID0+IHNvbHV0aW9uW3JdW2NdKTtcbiAgICB0b3AucHVzaChjb3VudFZpc2libGVTa3lzY3JhcGVycyhjb2wpKTtcbiAgICBib3R0b20ucHVzaChjb3VudFZpc2libGVTa3lzY3JhcGVycyhjb2wuc2xpY2UoKS5yZXZlcnNlKCkpKTtcbiAgfVxuICBmb3IgKGxldCByID0gMDsgciA8IG47IHIrKykge1xuICAgIGNvbnN0IHJvdyA9IHNvbHV0aW9uW3JdO1xuICAgIGxlZnQucHVzaChjb3VudFZpc2libGVTa3lzY3JhcGVycyhyb3cpKTtcbiAgICByaWdodC5wdXNoKGNvdW50VmlzaWJsZVNreXNjcmFwZXJzKHJvdy5zbGljZSgpLnJldmVyc2UoKSkpO1xuICB9XG5cbiAgLy8gTWFzayBhIGZldyBvdXRlciBjbHVlcyBvbiBNZWRpdW0vSGFyZCB3aGlsZSBrZWVwaW5nIG1vc3QgdmlzaWJsZVxuICBjb25zdCBoaWRlQ291bnQgPSBkaWZmaWN1bHR5ID09PSAnZWFzeScgPyAwIDogZGlmZmljdWx0eSA9PT0gJ21lZGl1bScgPyA0IDogNjtcbiAgY29uc3Qgc2xvdHM6IEFycmF5PHsgYXJyOiBudW1iZXJbXTsgaWR4OiBudW1iZXIgfT4gPSBbXTtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBuOyBpKyspIHtcbiAgICBzbG90cy5wdXNoKHsgYXJyOiB0b3AsIGlkeDogaSB9LCB7IGFycjogYm90dG9tLCBpZHg6IGkgfSwgeyBhcnI6IGxlZnQsIGlkeDogaSB9LCB7IGFycjogcmlnaHQsIGlkeDogaSB9KTtcbiAgfVxuICBzaHVmZmxlKHNsb3RzKTtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBoaWRlQ291bnQ7IGkrKykge1xuICAgIHNsb3RzW2ldLmFycltzbG90c1tpXS5pZHhdID0gMDtcbiAgfVxuXG4gIHJldHVybiB7IHRvcCwgYm90dG9tLCBsZWZ0LCByaWdodCB9O1xufVxuXG4vKipcbiAqIEdlbmVyYXRlcyA2Li45IG5vbi1vdmVybGFwcGluZyBBcnJvdyBjbHVlcyB3aGVyZSBzdW0oc2hhZnQpID09PSBidWxiLlxuICovXG5mdW5jdGlvbiBnZW5lcmF0ZUFycm93Q2x1ZXMoc29sdXRpb246IG51bWJlcltdW10pOiBBcnJvd0NsdWVbXSB7XG4gIGNvbnN0IG4gPSBzb2x1dGlvbi5sZW5ndGg7XG4gIGNvbnN0IHVzZWQgPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBuIH0sICgpID0+IG5ldyBBcnJheTxib29sZWFuPihuKS5maWxsKGZhbHNlKSk7XG4gIGNvbnN0IGFycm93czogQXJyb3dDbHVlW10gPSBbXTtcbiAgY29uc3QgZGlyczggPSBbXG4gICAgWy0xLCAwXSwgWzEsIDBdLCBbMCwgLTFdLCBbMCwgMV0sXG4gICAgWy0xLCAtMV0sIFstMSwgMV0sIFsxLCAtMV0sIFsxLCAxXSxcbiAgXTtcblxuICBjb25zdCBidWxiczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IG47IGMrKykge1xuICAgICAgaWYgKHNvbHV0aW9uW3JdW2NdID49IDQpIGJ1bGJzLnB1c2goW3IsIGNdKTtcbiAgICB9XG4gIH1cbiAgc2h1ZmZsZShidWxicyk7XG5cbiAgZm9yIChjb25zdCBbYnIsIGJjXSBvZiBidWxicykge1xuICAgIGlmIChhcnJvd3MubGVuZ3RoID49IDgpIGJyZWFrO1xuICAgIGlmICh1c2VkW2JyXVtiY10pIGNvbnRpbnVlO1xuICAgIGNvbnN0IHRhcmdldCA9IHNvbHV0aW9uW2JyXVtiY107XG5cbiAgICAvLyBUcnkgdG8gZmluZCBhIGNvbm5lY3RlZCAyLWNlbGwgb3IgMy1jZWxsIHNoYWZ0IHN1bW1pbmcgdG8gdGFyZ2V0XG4gICAgbGV0IGJlc3RTaGFmdDogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gfCBudWxsID0gbnVsbDtcbiAgICBjb25zdCBkMSA9IHNodWZmbGUoZGlyczguc2xpY2UoKSk7XG4gICAgb3V0ZXI6IGZvciAoY29uc3QgW2RyMSwgZGMxXSBvZiBkMSkge1xuICAgICAgY29uc3QgcjEgPSBiciArIGRyMTtcbiAgICAgIGNvbnN0IGMxID0gYmMgKyBkYzE7XG4gICAgICBpZiAocjEgPCAwIHx8IHIxID49IG4gfHwgYzEgPCAwIHx8IGMxID49IG4gfHwgdXNlZFtyMV1bYzFdKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IHYxID0gc29sdXRpb25bcjFdW2MxXTtcbiAgICAgIGlmICh2MSA+PSB0YXJnZXQpIGNvbnRpbnVlO1xuXG4gICAgICBjb25zdCBkMiA9IHNodWZmbGUoZGlyczguc2xpY2UoKSk7XG4gICAgICBmb3IgKGNvbnN0IFtkcjIsIGRjMl0gb2YgZDIpIHtcbiAgICAgICAgY29uc3QgcjIgPSByMSArIGRyMjtcbiAgICAgICAgY29uc3QgYzIgPSBjMSArIGRjMjtcbiAgICAgICAgaWYgKFxuICAgICAgICAgIHIyIDwgMCB8fCByMiA+PSBuIHx8IGMyIDwgMCB8fCBjMiA+PSBuIHx8XG4gICAgICAgICAgdXNlZFtyMl1bYzJdIHx8IChyMiA9PT0gYnIgJiYgYzIgPT09IGJjKVxuICAgICAgICApIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCB2MiA9IHNvbHV0aW9uW3IyXVtjMl07XG4gICAgICAgIGlmICh2MSArIHYyID09PSB0YXJnZXQpIHtcbiAgICAgICAgICBiZXN0U2hhZnQgPSBbW3IxLCBjMV0sIFtyMiwgYzJdXTtcbiAgICAgICAgICBicmVhayBvdXRlcjtcbiAgICAgICAgfVxuICAgICAgICBpZiAodjEgKyB2MiA8IHRhcmdldCkge1xuICAgICAgICAgIGZvciAoY29uc3QgW2RyMywgZGMzXSBvZiBkaXJzOCkge1xuICAgICAgICAgICAgY29uc3QgcjMgPSByMiArIGRyMztcbiAgICAgICAgICAgIGNvbnN0IGMzID0gYzIgKyBkYzM7XG4gICAgICAgICAgICBpZiAoXG4gICAgICAgICAgICAgIHIzIDwgMCB8fCByMyA+PSBuIHx8IGMzIDwgMCB8fCBjMyA+PSBuIHx8XG4gICAgICAgICAgICAgIHVzZWRbcjNdW2MzXSB8fFxuICAgICAgICAgICAgICAocjMgPT09IGJyICYmIGMzID09PSBiYykgfHxcbiAgICAgICAgICAgICAgKHIzID09PSByMSAmJiBjMyA9PT0gYzEpXG4gICAgICAgICAgICApIGNvbnRpbnVlO1xuICAgICAgICAgICAgaWYgKHYxICsgdjIgKyBzb2x1dGlvbltyM11bYzNdID09PSB0YXJnZXQpIHtcbiAgICAgICAgICAgICAgYmVzdFNoYWZ0ID0gW1tyMSwgYzFdLCBbcjIsIGMyXSwgW3IzLCBjM11dO1xuICAgICAgICAgICAgICBicmVhayBvdXRlcjtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICBpZiAoYmVzdFNoYWZ0KSB7XG4gICAgICB1c2VkW2JyXVtiY10gPSB0cnVlO1xuICAgICAgZm9yIChjb25zdCBbc3IsIHNjXSBvZiBiZXN0U2hhZnQpIHVzZWRbc3JdW3NjXSA9IHRydWU7XG4gICAgICBhcnJvd3MucHVzaCh7IGJ1bGI6IFticiwgYmNdLCBzaGFmdDogYmVzdFNoYWZ0IH0pO1xuICAgIH1cbiAgfVxuXG4gIHJldHVybiBhcnJvd3M7XG59XG5cbmZ1bmN0aW9uIGNhcnZlQ2x1ZXMoXG4gIHNvbHV0aW9uOiBudW1iZXJbXVtdLFxuICBzaXplOiBHcmlkU2l6ZSxcbiAgYm94Um93czogbnVtYmVyLFxuICBib3hDb2xzOiBudW1iZXIsXG4gIHZhcmlhbnQ6IFZhcmlhbnRJZCxcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkLFxuICBleHRyYToge1xuICAgIHJlZ2lvbk1hcD86IG51bWJlcltdW107XG4gICAgY29uc2VjdXRpdmVIPzogYm9vbGVhbltdW107XG4gICAgY29uc2VjdXRpdmVWPzogYm9vbGVhbltdW107XG4gIH0gPSB7fVxuKTogbnVtYmVyW11bXSB7XG4gIGNvbnN0IGdpdmVucyA9IGNsb25lR3JpZChzb2x1dGlvbik7XG4gIGNvbnN0IGRpZmZDZmcgPSBnZXREaWZmaWN1bHR5Q29uZmlnKGRpZmZpY3VsdHkpO1xuICBjb25zdCB0b3RhbENlbGxzID0gc2l6ZSAqIHNpemU7XG5cbiAgbGV0IHJhdGlvID0gZGlmZkNmZy5jbHVlUmF0aW87XG4gIGlmIChzaXplID09PSA0KSB7XG4gICAgcmF0aW8gPSBkaWZmaWN1bHR5ID09PSAnZWFzeScgPyAwLjU2IDogZGlmZmljdWx0eSA9PT0gJ21lZGl1bScgPyAwLjQ0IDogMC4zNzU7XG4gIH0gZWxzZSBpZiAoc2l6ZSA9PT0gNikge1xuICAgIGlmICh2YXJpYW50ID09PSAnc2t5c2NyYXBlcicpIHtcbiAgICAgIHJhdGlvID0gZGlmZmljdWx0eSA9PT0gJ2Vhc3knID8gMC40NCA6IGRpZmZpY3VsdHkgPT09ICdtZWRpdW0nID8gMC4zMyA6IDAuMjU7XG4gICAgfSBlbHNlIHtcbiAgICAgIHJhdGlvID0gZGlmZmljdWx0eSA9PT0gJ2Vhc3knID8gMC41NSA6IGRpZmZpY3VsdHkgPT09ICdtZWRpdW0nID8gMC40NCA6IDAuMzY7XG4gICAgfVxuICB9IGVsc2UgaWYgKHNpemUgPT09IDEyKSB7XG4gICAgcmF0aW8gPSBkaWZmaWN1bHR5ID09PSAnZWFzeScgPyAwLjYyIDogZGlmZmljdWx0eSA9PT0gJ21lZGl1bScgPyAwLjUyIDogMC40NDtcbiAgfSBlbHNlIGlmIChzaXplID09PSAxNikge1xuICAgIHJhdGlvID0gZGlmZmljdWx0eSA9PT0gJ2Vhc3knID8gMC42NiA6IGRpZmZpY3VsdHkgPT09ICdtZWRpdW0nID8gMC41NyA6IDAuNDk7XG4gIH0gZWxzZSBpZiAodmFyaWFudCA9PT0gJ2tpbGxlcicpIHtcbiAgICByYXRpbyA9IGRpZmZpY3VsdHkgPT09ICdlYXN5JyA/IDAuMzQgOiBkaWZmaWN1bHR5ID09PSAnbWVkaXVtJyA/IDAuMjAgOiAwLjEwO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScpIHtcbiAgICByYXRpbyA9IGRpZmZpY3VsdHkgPT09ICdlYXN5JyA/IDAuNDQgOiBkaWZmaWN1bHR5ID09PSAnbWVkaXVtJyA/IDAuMzMgOiAwLjI0O1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdub25jb25zZWN1dGl2ZScpIHtcbiAgICByYXRpbyA9IGRpZmZpY3VsdHkgPT09ICdlYXN5JyA/IDAuNDYgOiBkaWZmaWN1bHR5ID09PSAnbWVkaXVtJyA/IDAuMzYgOiAwLjI3O1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgcmF0aW8gPSBkaWZmaWN1bHR5ID09PSAnZWFzeScgPyAwLjQ2IDogZGlmZmljdWx0eSA9PT0gJ21lZGl1bScgPyAwLjM2IDogMC4yNztcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnYXJyb3cnKSB7XG4gICAgcmF0aW8gPSBkaWZmaWN1bHR5ID09PSAnZWFzeScgPyAwLjQ4IDogZGlmZmljdWx0eSA9PT0gJ21lZGl1bScgPyAwLjM4IDogMC4yOTtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnb2RkZXZlbicpIHtcbiAgICByYXRpbyA9IGRpZmZpY3VsdHkgPT09ICdlYXN5JyA/IDAuNTAgOiBkaWZmaWN1bHR5ID09PSAnbWVkaXVtJyA/IDAuMzkgOiAwLjMxO1xuICB9XG5cbiAgY29uc3QgdGFyZ2V0Q2x1ZXMgPSBNYXRoLm1heCh2YXJpYW50ID09PSAna2lsbGVyJyA/IDYgOiBzaXplLCBNYXRoLnJvdW5kKHRvdGFsQ2VsbHMgKiByYXRpbykpO1xuICBjb25zdCB0YXJnZXRCbGFua3MgPSB0b3RhbENlbGxzIC0gdGFyZ2V0Q2x1ZXM7XG5cbiAgY29uc3QgY29vcmRzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSBjb29yZHMucHVzaChbciwgY10pO1xuICB9XG4gIHNodWZmbGUoY29vcmRzKTtcblxuICBsZXQgYmxhbmtzID0gMDtcblxuICBpZiAoc2l6ZSA8PSA5KSB7XG4gICAgY29uc3Qgbm9kZUJ1ZGdldCA9IHNpemUgPT09IDkgPyAxNDAwIDogODAwO1xuICAgIGZvciAoY29uc3QgW3IsIGNdIG9mIGNvb3Jkcykge1xuICAgICAgaWYgKGJsYW5rcyA+PSB0YXJnZXRCbGFua3MpIGJyZWFrO1xuICAgICAgY29uc3QgYmFja3VwID0gZ2l2ZW5zW3JdW2NdO1xuICAgICAgZ2l2ZW5zW3JdW2NdID0gMDtcblxuICAgICAgLy8gS2lsbGVyIGNhZ2VzICYgU2t5c2NyYXBlciBvdXRlciBjbHVlcyBwcm92aWRlIHN0cm9uZyBleHRyYSBjb25zdHJhaW50c1xuICAgICAgaWYgKHZhcmlhbnQgPT09ICdraWxsZXInKSB7XG4gICAgICAgIGJsYW5rcysrO1xuICAgICAgICBjb250aW51ZTtcbiAgICAgIH1cblxuICAgICAgY29uc3Qgd29yayA9IGNsb25lR3JpZChnaXZlbnMpO1xuICAgICAgY29uc3QgY291bnQgPSBjb3VudFNvbHV0aW9uc0JvdW5kZWQod29yaywge1xuICAgICAgICBzaXplLFxuICAgICAgICBib3hSb3dzLFxuICAgICAgICBib3hDb2xzLFxuICAgICAgICBkaWFnb25hbDogdmFyaWFudCA9PT0gJ2RpYWdvbmFsJyxcbiAgICAgICAgd2luZG93OiB2YXJpYW50ID09PSAnd2luZG93JyxcbiAgICAgICAgbm9uQ29uc2VjdXRpdmU6IHZhcmlhbnQgPT09ICdub25jb25zZWN1dGl2ZScsXG4gICAgICAgIHJlZ2lvbk1hcDogZXh0cmEucmVnaW9uTWFwLFxuICAgICAgICBjb25zZWN1dGl2ZUg6IGV4dHJhLmNvbnNlY3V0aXZlSCxcbiAgICAgICAgY29uc2VjdXRpdmVWOiBleHRyYS5jb25zZWN1dGl2ZVYsXG4gICAgICAgIGxpbWl0OiAyLFxuICAgICAgICBub2RlQnVkZ2V0LFxuICAgICAgfSk7XG4gICAgICBpZiAoY291bnQgPT09IDEpIHtcbiAgICAgICAgYmxhbmtzKys7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBnaXZlbnNbcl1bY10gPSBiYWNrdXA7XG4gICAgICB9XG4gICAgfVxuICB9IGVsc2Uge1xuICAgIGNvbnN0IHJvd0NsdWVzID0gbmV3IEludDMyQXJyYXkoc2l6ZSkuZmlsbChzaXplKTtcbiAgICBjb25zdCBjb2xDbHVlcyA9IG5ldyBJbnQzMkFycmF5KHNpemUpLmZpbGwoc2l6ZSk7XG4gICAgY29uc3QgYm94Q2x1ZXMgPSBuZXcgSW50MzJBcnJheShzaXplKS5maWxsKHNpemUpO1xuICAgIGNvbnN0IHN0YWNrc1BlclJvdyA9IHNpemUgLyBib3hDb2xzO1xuICAgIGNvbnN0IG1pblBlclVuaXQgPSBNYXRoLm1heCgzLCBNYXRoLmZsb29yKHNpemUgKiByYXRpbyAqIDAuNjUpKTtcblxuICAgIGZvciAoY29uc3QgW3IsIGNdIG9mIGNvb3Jkcykge1xuICAgICAgaWYgKGJsYW5rcyA+PSB0YXJnZXRCbGFua3MpIGJyZWFrO1xuICAgICAgY29uc3QgYiA9IE1hdGguZmxvb3IociAvIGJveFJvd3MpICogc3RhY2tzUGVyUm93ICsgTWF0aC5mbG9vcihjIC8gYm94Q29scyk7XG4gICAgICBpZiAoXG4gICAgICAgIHJvd0NsdWVzW3JdIDw9IG1pblBlclVuaXQgfHxcbiAgICAgICAgY29sQ2x1ZXNbY10gPD0gbWluUGVyVW5pdCB8fFxuICAgICAgICBib3hDbHVlc1tiXSA8PSBtaW5QZXJVbml0XG4gICAgICApIHtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG4gICAgICBnaXZlbnNbcl1bY10gPSAwO1xuICAgICAgcm93Q2x1ZXNbcl0tLTtcbiAgICAgIGNvbENsdWVzW2NdLS07XG4gICAgICBib3hDbHVlc1tiXS0tO1xuICAgICAgYmxhbmtzKys7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIGdpdmVucztcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdlbmVyYXRlUHV6emxlKFxuICB2YXJpYW50OiBWYXJpYW50SWQsXG4gIHJlcXVlc3RlZFNpemU6IEdyaWRTaXplLFxuICBkaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWRcbik6IFB1enpsZURhdGEge1xuICBpZiAodmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgcmV0dXJuIGdlbmVyYXRlU2FtdXJhaVB1enpsZShkaWZmaWN1bHR5KTtcbiAgfVxuICBpZiAodmFyaWFudCA9PT0gJ2N1YmVuZXQnKSB7XG4gICAgcmV0dXJuIGdlbmVyYXRlQ3ViZU5ldFB1enpsZShkaWZmaWN1bHR5KTtcbiAgfVxuXG4gIGNvbnN0IHNpemU6IEdyaWRTaXplID1cbiAgICB2YXJpYW50ID09PSAnY2xhc3NpYydcbiAgICAgID8gcmVxdWVzdGVkU2l6ZVxuICAgICAgOiB2YXJpYW50ID09PSAnc2t5c2NyYXBlcidcbiAgICAgICAgPyA2XG4gICAgICAgIDogOTtcbiAgY29uc3Qgc2l6ZUNmZyA9IGdldEdyaWRTaXplQ29uZmlnKHNpemUpO1xuICBjb25zdCB7IGJveFJvd3MsIGJveENvbHMgfSA9IHNpemVDZmc7XG5cbiAgbGV0IHNvbHV0aW9uOiBudW1iZXJbXVtdO1xuICBsZXQgcmVnaW9uTWFwOiBudW1iZXJbXVtdIHwgdW5kZWZpbmVkO1xuICBsZXQgY29uc2VjdXRpdmVIOiBib29sZWFuW11bXSB8IHVuZGVmaW5lZDtcbiAgbGV0IGNvbnNlY3V0aXZlVjogYm9vbGVhbltdW10gfCB1bmRlZmluZWQ7XG5cbiAgaWYgKHZhcmlhbnQgPT09ICdkaWFnb25hbCcpIHtcbiAgICBzb2x1dGlvbiA9IGdlbmVyYXRlRGlhZ29uYWw5eDlTb2x1dGlvbigpO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgc29sdXRpb24gPSBnZW5lcmF0ZVdpbmRvdzl4OVNvbHV0aW9uKCk7XG4gIH0gZWxzZSBpZiAodmFyaWFudCA9PT0gJ25vbmNvbnNlY3V0aXZlJykge1xuICAgIHNvbHV0aW9uID0gZ2VuZXJhdGVOb25Db25zZWN1dGl2ZTl4OVNvbHV0aW9uKCk7XG4gIH0gZWxzZSBpZiAodmFyaWFudCA9PT0gJ2ppZ3NhdycpIHtcbiAgICBjb25zdCByZXMgPSBnZW5lcmF0ZUppZ3Nhdzl4OSgpO1xuICAgIHJlZ2lvbk1hcCA9IHJlcy5yZWdpb25NYXA7XG4gICAgc29sdXRpb24gPSByZXMuc29sdXRpb247XG4gIH0gZWxzZSB7XG4gICAgc29sdXRpb24gPSBnZW5lcmF0ZUJhc2VMYXRpbkJveFNvbHV0aW9uKHNpemUsIGJveFJvd3MsIGJveENvbHMpO1xuICB9XG5cbiAgaWYgKHZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScpIHtcbiAgICBjb25zdCBtYXJrZXJzID0gYnVpbGRDb25zZWN1dGl2ZU1hcmtlcnMoc29sdXRpb24pO1xuICAgIGNvbnNlY3V0aXZlSCA9IG1hcmtlcnMuY29uc2VjdXRpdmVIO1xuICAgIGNvbnNlY3V0aXZlViA9IG1hcmtlcnMuY29uc2VjdXRpdmVWO1xuICB9XG5cbiAgY29uc3QgZ2l2ZW5zID0gY2FydmVDbHVlcyhcbiAgICBzb2x1dGlvbixcbiAgICBzaXplLFxuICAgIGJveFJvd3MsXG4gICAgYm94Q29scyxcbiAgICB2YXJpYW50LFxuICAgIGRpZmZpY3VsdHksXG4gICAgeyByZWdpb25NYXAsIGNvbnNlY3V0aXZlSCwgY29uc2VjdXRpdmVWIH1cbiAgKTtcblxuICBsZXQgdG90YWxCbGFua3MgPSAwO1xuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICBpZiAoZ2l2ZW5zW3JdW2NdID09PSAwKSB0b3RhbEJsYW5rcysrO1xuICAgIH1cbiAgfVxuXG4gIGNvbnN0IHB1enpsZTogUHV6emxlRGF0YSA9IHtcbiAgICB2YXJpYW50LFxuICAgIHNpemUsXG4gICAgcm93czogc2l6ZSxcbiAgICBjb2xzOiBzaXplLFxuICAgIG1heERpZ2l0OiBzaXplLFxuICAgIGJveFJvd3MsXG4gICAgYm94Q29scyxcbiAgICBkaWZmaWN1bHR5LFxuICAgIHNvbHV0aW9uLFxuICAgIGdpdmVucyxcbiAgICB0b3RhbEJsYW5rcyxcbiAgfTtcblxuICBpZiAodmFyaWFudCA9PT0gJ29kZGV2ZW4nKSB7XG4gICAgcHV6emxlLm9kZEV2ZW5NYXAgPSBnZW5lcmF0ZU9kZEV2ZW5NYXAoc29sdXRpb24sIGdpdmVucywgZGlmZmljdWx0eSk7XG4gIH0gZWxzZSBpZiAodmFyaWFudCA9PT0gJ2tpbGxlcicpIHtcbiAgICBwdXp6bGUuY2FnZXMgPSBnZW5lcmF0ZUtpbGxlckNhZ2VzKHNvbHV0aW9uKTtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnamlnc2F3JyAmJiByZWdpb25NYXApIHtcbiAgICBwdXp6bGUucmVnaW9uTWFwID0gcmVnaW9uTWFwO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScgJiYgY29uc2VjdXRpdmVIICYmIGNvbnNlY3V0aXZlVikge1xuICAgIHB1enpsZS5jb25zZWN1dGl2ZUggPSBjb25zZWN1dGl2ZUg7XG4gICAgcHV6emxlLmNvbnNlY3V0aXZlViA9IGNvbnNlY3V0aXZlVjtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnc2t5c2NyYXBlcicpIHtcbiAgICBwdXp6bGUuc2t5c2NyYXBlcnMgPSBidWlsZFNreXNjcmFwZXJDbHVlcyhzb2x1dGlvbiwgZGlmZmljdWx0eSk7XG4gIH0gZWxzZSBpZiAodmFyaWFudCA9PT0gJ2Fycm93Jykge1xuICAgIHB1enpsZS5hcnJvd3MgPSBnZW5lcmF0ZUFycm93Q2x1ZXMoc29sdXRpb24pO1xuICB9XG5cbiAgcmV0dXJuIHB1enpsZTtcbn1cbiIsICJpbXBvcnQgeyBTdWRva3VBdWRpbyB9IGZyb20gJy4vYXVkaW8nO1xuaW1wb3J0IHsgQm9hcmRDYW52YXMgfSBmcm9tICcuL2JvYXJkQ2FudmFzJztcbmltcG9ydCB7IGZvcm1hdFZhcmlhbnRNb2RlVGFnLCBnZXRCdW5kbGUgfSBmcm9tICcuL2kxOG4nO1xuaW1wb3J0IHtcbiAgREVGQVVMVF9TRVRUSU5HUyxcbiAgYWRkTGVhZGVyYm9hcmRFbnRyeSxcbiAgY29tcHV0ZUNvbXBsZXRpb25TY29yZSxcbiAgbG9hZEJlc3RTY29yZSxcbiAgbG9hZExlYWRlcmJvYXJkLFxuICBsb2FkTmlja25hbWUsXG4gIGxvYWRTZXR0aW5ncyxcbiAgcmVhZENhY2hlZExhbmd1YWdlLFxuICBzYW5pdGl6ZU5pY2tuYW1lLFxuICBzYXZlTmlja25hbWUsXG4gIHNhdmVTZXR0aW5ncyxcbn0gZnJvbSAnLi9zdG9yYWdlJztcbmltcG9ydCB7IGdlbmVyYXRlUHV6emxlIH0gZnJvbSAnLi9zdWRva3UvZ2VuZXJhdG9yJztcbmltcG9ydCB7XG4gIENVQkVfRkFDRVMsXG4gIFNBTVVSQUlfU1VCR1JJRFMsXG4gIFdJTkRPV19CT1hFUyxcbiAgZ2V0UGVlcnMsXG4gIGdldFdpbmRvd0luZGV4LFxuICBpc0FjdGl2ZUNlbGwsXG59IGZyb20gJy4vc3Vkb2t1L3J1bGVzJztcbmltcG9ydCB7XG4gIERJRkZJQ1VMVElFUyxcbiAgRGlmZmljdWx0eUlkLFxuICBHUklEX1NJWkVTLFxuICBHYW1lU2V0dGluZ3MsXG4gIEdyaWRTaXplLFxuICBMYW5ndWFnZSxcbiAgTGVhZGVyYm9hcmRFbnRyeSxcbiAgTW92ZVJlY29yZCxcbiAgUHV6emxlRGF0YSxcbiAgU2NvcmVCcmVha2Rvd24sXG4gIFNjcmVlbklkLFxuICBWQVJJQU5UUyxcbiAgVmFyaWFudElkLFxuICBkaWdpdFRvU3ltYm9sLFxuICBmb3JtYXRUaW1lLFxuICBnZXREaWZmaWN1bHR5Q29uZmlnLFxuICBnZXRWYXJpYW50Q29uZmlnLFxufSBmcm9tICcuL3R5cGVzJztcblxuZnVuY3Rpb24gYnlJZDxUIGV4dGVuZHMgSFRNTEVsZW1lbnQ+KGlkOiBzdHJpbmcpOiBUIHtcbiAgY29uc3QgZWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZChpZCk7XG4gIGlmICghZWwpIHRocm93IG5ldyBFcnJvcihgTWlzc2luZyBlbGVtZW50ICMke2lkfWApO1xuICByZXR1cm4gZWwgYXMgVDtcbn1cblxuY2xhc3MgU3Vkb2t1QXBwIHtcbiAgcHJpdmF0ZSBhdWRpbyA9IG5ldyBTdWRva3VBdWRpbygpO1xuICBwcml2YXRlIGJvYXJkQ2FudmFzOiBCb2FyZENhbnZhcztcblxuICAvLyBQZXJzaXN0ZW50IHN0YXRlXG4gIHByaXZhdGUgc2V0dGluZ3M6IEdhbWVTZXR0aW5ncyA9IHtcbiAgICAuLi5ERUZBVUxUX1NFVFRJTkdTLFxuICAgIGxhbmd1YWdlOiByZWFkQ2FjaGVkTGFuZ3VhZ2UoKSxcbiAgfTtcbiAgcHJpdmF0ZSBsZWFkZXJib2FyZDogTGVhZGVyYm9hcmRFbnRyeVtdID0gW107XG4gIHByaXZhdGUgYmVzdFNjb3JlID0gMDtcbiAgcHJpdmF0ZSBuaWNrbmFtZSA9ICdQTEFZRVIgMSc7XG5cbiAgLy8gTmF2aWdhdGlvbiBzdGF0ZVxuICBwcml2YXRlIGN1cnJlbnRTY3JlZW46IFNjcmVlbklkID0gJ3RpdGxlJztcbiAgcHJpdmF0ZSBwcmV2aW91c1NjcmVlbjogU2NyZWVuSWQgPSAndGl0bGUnO1xuICBwcml2YXRlIHNlbGVjdGVkVmFyaWFudDogVmFyaWFudElkID0gJ2NsYXNzaWMnO1xuICBwcml2YXRlIHNlbGVjdGVkU2l6ZTogR3JpZFNpemUgPSA5O1xuICBwcml2YXRlIHNlbGVjdGVkRGlmZmljdWx0eTogRGlmZmljdWx0eUlkID0gJ2Vhc3knO1xuXG4gIC8vIExlYWRlcmJvYXJkIGZpbHRlcnNcbiAgcHJpdmF0ZSBsYkZpbHRlclZhcmlhbnQ6IFZhcmlhbnRJZCB8ICdhbGwnID0gJ2FsbCc7XG4gIHByaXZhdGUgbGJGaWx0ZXJEaWZmOiBEaWZmaWN1bHR5SWQgfCAnYWxsJyA9ICdhbGwnO1xuXG4gIC8vIEFjdGl2ZSBwdXp6bGUgc3RhdGVcbiAgcHJpdmF0ZSBwdXp6bGU6IFB1enpsZURhdGEgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSB2YWx1ZXM6IG51bWJlcltdW10gPSBbXTtcbiAgcHJpdmF0ZSBub3RlczogU2V0PG51bWJlcj5bXVtdID0gW107XG4gIHByaXZhdGUgd3JvbmdNYXNrOiBib29sZWFuW11bXSA9IFtdO1xuICBwcml2YXRlIGhpc3Rvcnk6IE1vdmVSZWNvcmRbXSA9IFtdO1xuICBwcml2YXRlIHNlbGVjdGVkUm93ID0gMDtcbiAgcHJpdmF0ZSBzZWxlY3RlZENvbCA9IDA7XG4gIHByaXZhdGUgbm90ZXNNb2RlID0gZmFsc2U7XG4gIHByaXZhdGUgaGludHNMZWZ0ID0gMztcbiAgcHJpdmF0ZSBoaW50c1VzZWQgPSAwO1xuICBwcml2YXRlIG1pc3Rha2VzID0gMDtcbiAgcHJpdmF0ZSBtYXhNaXN0YWtlcyA9IDM7XG4gIHByaXZhdGUgbGl2ZVNjb3JlID0gMDtcbiAgcHJpdmF0ZSBmaW5hbEJyZWFrZG93bjogU2NvcmVCcmVha2Rvd24gfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBzY29yZVNhdmVkRm9yUnVuID0gZmFsc2U7XG4gIHByaXZhdGUgZWxhcHNlZFNlY29uZHMgPSAwO1xuICBwcml2YXRlIGZpbGxlZENvdW50ID0gMDtcbiAgcHJpdmF0ZSBwYXVzZWQgPSBmYWxzZTtcbiAgcHJpdmF0ZSB3b24gPSBmYWxzZTtcbiAgcHJpdmF0ZSBnYW1lT3ZlciA9IGZhbHNlO1xuICBwcml2YXRlIGNvbXBsZXRlZFVuaXRzID0gbmV3IFNldDxzdHJpbmc+KCk7XG5cbiAgLy8gTG9vcCAmIERPTSByZWZzXG4gIHByaXZhdGUgbGFzdFRzID0gMDtcbiAgcHJpdmF0ZSByYWZJZCA9IDA7XG4gIHByaXZhdGUgZ2FtZXBhZENvb2xkb3duID0gMDtcblxuICBwcml2YXRlIHNjcmVlbnM6IFJlY29yZDxTY3JlZW5JZCwgSFRNTEVsZW1lbnQ+O1xuICBwcml2YXRlIG1vZGFsUGF1c2U6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIG1vZGFsU2V0dGluZ3M6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIG1vZGFsUmVzdWx0OiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBib2FyZFdyYXA6IEhUTUxFbGVtZW50O1xuXG4gIGNvbnN0cnVjdG9yKCkge1xuICAgIHRoaXMuc2NyZWVucyA9IHtcbiAgICAgIHRpdGxlOiBieUlkKCdzY3JlZW4tdGl0bGUnKSxcbiAgICAgIHNpemU6IGJ5SWQoJ3NjcmVlbi1zaXplJyksXG4gICAgICBkaWZmaWN1bHR5OiBieUlkKCdzY3JlZW4tZGlmZmljdWx0eScpLFxuICAgICAgcGxheWluZzogYnlJZCgnc2NyZWVuLXBsYXlpbmcnKSxcbiAgICAgIGdhbWVvdmVyOiBieUlkKCdzY3JlZW4tcGxheWluZycpLFxuICAgICAgbGVhZGVyYm9hcmQ6IGJ5SWQoJ3NjcmVlbi1sZWFkZXJib2FyZCcpLFxuICAgIH07XG4gICAgdGhpcy5tb2RhbFBhdXNlID0gYnlJZCgnbW9kYWwtcGF1c2UnKTtcbiAgICB0aGlzLm1vZGFsU2V0dGluZ3MgPSBieUlkKCdtb2RhbC1zZXR0aW5ncycpO1xuICAgIHRoaXMubW9kYWxSZXN1bHQgPSBieUlkKCdtb2RhbC1yZXN1bHQnKTtcbiAgICB0aGlzLmJvYXJkV3JhcCA9IGJ5SWQoJ2JvYXJkLXdyYXAnKTtcblxuICAgIGNvbnN0IGNhbnZhcyA9IGJ5SWQ8SFRNTENhbnZhc0VsZW1lbnQ+KCdzdWRva3UtY2FudmFzJyk7XG4gICAgdGhpcy5ib2FyZENhbnZhcyA9IG5ldyBCb2FyZENhbnZhcyhcbiAgICAgIGNhbnZhcyxcbiAgICAgIChyLCBjKSA9PiB0aGlzLnNlbGVjdENlbGwociwgYyksXG4gICAgICAoeikgPT4gdGhpcy5zeW5jWm9vbUxhYmVsKHopXG4gICAgKTtcblxuICAgIHRoaXMuYXBwbHlMYW5ndWFnZSgpO1xuICAgIHRoaXMuYmluZEV2ZW50cygpO1xuICAgIHRoaXMucmVnaXN0ZXJXaW5kb3dIYW5kbGUoKTtcblxuICAgIHZvaWQgdGhpcy5oeWRyYXRlKCk7XG4gICAgdGhpcy5zdGFydExvb3AoKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgaHlkcmF0ZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCBbc2V0dGluZ3MsIGxiLCBiZXN0LCBuaWNrXSA9IGF3YWl0IFByb21pc2UuYWxsKFtcbiAgICAgIGxvYWRTZXR0aW5ncygpLFxuICAgICAgbG9hZExlYWRlcmJvYXJkKCksXG4gICAgICBsb2FkQmVzdFNjb3JlKCksXG4gICAgICBsb2FkTmlja25hbWUoKSxcbiAgICBdKTtcbiAgICB0aGlzLnNldHRpbmdzID0gc2V0dGluZ3M7XG4gICAgdGhpcy5sZWFkZXJib2FyZCA9IGxiO1xuICAgIHRoaXMuYmVzdFNjb3JlID0gYmVzdDtcbiAgICB0aGlzLm5pY2tuYW1lID0gbmljaztcblxuICAgIHRoaXMuYXVkaW8uYXBwbHlTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICB0aGlzLmFwcGx5TGFuZ3VhZ2UoKTtcbiAgICB0aGlzLnN5bmNTZXR0aW5nc1VJKCk7XG4gICAgdGhpcy5zeW5jSG9tZUJlc3QoKTtcbiAgICB0aGlzLnJlbmRlckxlYWRlcmJvYXJkKCk7XG4gIH1cblxuICBwdWJsaWMgc2V0TGFuZ3VhZ2UobGFuZzogTGFuZ3VhZ2UpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5zZXR0aW5ncy5sYW5ndWFnZSA9PT0gbGFuZykgcmV0dXJuO1xuICAgIHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UgPSBsYW5nO1xuICAgIHZvaWQgc2F2ZVNldHRpbmdzKHRoaXMuc2V0dGluZ3MpO1xuICAgIHRoaXMuYXBwbHlMYW5ndWFnZSgpO1xuICAgIHRoaXMuc3luY1NldHRpbmdzVUkoKTtcbiAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSB0b2dnbGVMYW5ndWFnZSgpOiB2b2lkIHtcbiAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICB0aGlzLnNldExhbmd1YWdlKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UgPT09ICdlbicgPyAnemgnIDogJ2VuJyk7XG4gIH1cblxuICBwcml2YXRlIGFwcGx5TGFuZ3VhZ2UoKTogdm9pZCB7XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcbiAgICBkb2N1bWVudC5kb2N1bWVudEVsZW1lbnQubGFuZyA9IGxhbmcgPT09ICd6aCcgPyAnemgtQ04nIDogJ2VuJztcbiAgICBkb2N1bWVudC50aXRsZSA9IGIuYXBwVGl0bGU7XG5cbiAgICAvLyBIb21lIGhlYWRlciAmIGJhbm5lclxuICAgIGJ5SWQoJ2JyYW5kLXRpdGxlJykudGV4dENvbnRlbnQgPSBiLmFwcFRpdGxlO1xuICAgIGJ5SWQoJ2JyYW5kLXN1YicpLnRleHRDb250ZW50ID0gYi5hcHBTdWJ0aXRsZTtcbiAgICBieUlkKCdidG4taG9tZS1sYi1sYWJlbCcpLnRleHRDb250ZW50ID0gYi5sZWFkZXJib2FyZDtcbiAgICBieUlkKCdidG4taG9tZS1zb3VuZCcpLnRpdGxlID0gYi50b2dnbGVTb3VuZDtcbiAgICBieUlkKCdidG4taG9tZS1sYW5nJykudGV4dENvbnRlbnQgPSBsYW5nID09PSAnZW4nID8gJ1x1NEUyRFx1NjU4NycgOiAnRU4nO1xuICAgIGJ5SWQoJ2J0bi1wbGF5LWxhbmcnKS50ZXh0Q29udGVudCA9IGxhbmcgPT09ICdlbicgPyAnXHU0RTJEXHU2NTg3JyA6ICdFTic7XG4gICAgYnlJZCgncXVpY2stYmFkZ2UnKS50ZXh0Q29udGVudCA9IGIuZmVhdHVyZWRNb2RlO1xuICAgIGJ5SWQoJ3F1aWNrLWRlc2MnKS50ZXh0Q29udGVudCA9IGIuZmVhdHVyZWREZXNjO1xuICAgIGJ5SWQoJ2J0bi1xdWljay1wbGF5JykudGV4dENvbnRlbnQgPSBiLnN0YXJ0R2FtZTtcbiAgICBieUlkKCd2YXJpYW50LWhlYWRpbmcnKS50ZXh0Q29udGVudCA9IGIuc2VsZWN0VmFyaWFudEhlYWRpbmc7XG4gICAgdGhpcy5zeW5jSG9tZUJlc3QoKTtcblxuICAgIC8vIFNpemUgJiBEaWZmaWN1bHR5IHNjcmVlbnNcbiAgICBieUlkKCdzaXplLWJhY2stbGFiZWwnKS50ZXh0Q29udGVudCA9IGIudmFyaWFudHNCYWNrO1xuICAgIGJ5SWQoJ3NpemUtc3RlcC1waWxsJykudGV4dENvbnRlbnQgPSBiLnN0ZXAyb2YzO1xuICAgIGJ5SWQoJ3NpemUtdGl0bGUnKS50ZXh0Q29udGVudCA9IGIuc2VsZWN0R3JpZFNpemU7XG4gICAgYnlJZCgnc2l6ZS1kZXNjJykudGV4dENvbnRlbnQgPSBiLnNlbGVjdEdyaWRTaXplRGVzYztcbiAgICBieUlkKCdkaWZmLXRpdGxlJykudGV4dENvbnRlbnQgPSBiLnNlbGVjdERpZmZpY3VsdHk7XG5cbiAgICAvLyBHYW1lcGxheSBIVUQgJiBUb29sYmFyXG4gICAgYnlJZCgnbGJsLWJlc3QnKS50ZXh0Q29udGVudCA9IGIuYmVzdDtcbiAgICBieUlkKCdsYmwtc2NvcmUnKS50ZXh0Q29udGVudCA9IGIuc2NvcmU7XG4gICAgYnlJZCgnbGJsLW1pc3Rha2VzJykudGV4dENvbnRlbnQgPSBiLm1pc3Rha2VzO1xuICAgIGJ5SWQoJ2xibC11bmRvJykudGV4dENvbnRlbnQgPSBiLnVuZG87XG4gICAgYnlJZCgnbGJsLWVyYXNlJykudGV4dENvbnRlbnQgPSBiLmVyYXNlO1xuICAgIGJ5SWQoJ2xibC1ub3RlcycpLnRleHRDb250ZW50ID0gYi5ub3RlcztcbiAgICBieUlkKCdsYmwtaGludCcpLnRleHRDb250ZW50ID0gYi5oaW50O1xuICAgIGJ5SWQoJ2J0bi16b29tLWZpdCcpLnRleHRDb250ZW50ID0gYi56b29tRml0O1xuICAgIHRoaXMuc3luY05vdGVzQnV0dG9uKCk7XG5cbiAgICAvLyBMZWFkZXJib2FyZCBzY3JlZW5cbiAgICBieUlkKCdsYi1iYWNrLWxhYmVsJykudGV4dENvbnRlbnQgPSBiLmJhY2s7XG4gICAgYnlJZCgnbGItYXJlbmEtcGlsbCcpLnRleHRDb250ZW50ID0gYi5sb2NhbEFyZW5hO1xuICAgIGJ5SWQoJ2xiLXRpdGxlJykudGV4dENvbnRlbnQgPSBiLmxlYWRlcmJvYXJkO1xuICAgIGJ5SWQoJ2xiLXN1YnRpdGxlJykudGV4dENvbnRlbnQgPSBiLmxiU3VidGl0bGU7XG5cbiAgICAvLyBQYXVzZSBtb2RhbFxuICAgIGJ5SWQoJ3BhdXNlLXRpdGxlJykudGV4dENvbnRlbnQgPSBiLmdhbWVQYXVzZWQ7XG4gICAgYnlJZCgnYnRuLXBhdXNlLXJlc3VtZScpLnRleHRDb250ZW50ID0gYi5yZXN1bWU7XG4gICAgYnlJZCgnYnRuLXBhdXNlLXJlc3RhcnQnKS50ZXh0Q29udGVudCA9IGIucmVzdGFydFB1enpsZTtcbiAgICBieUlkKCdidG4tcGF1c2UtbWVudScpLnRleHRDb250ZW50ID0gYi5jaGFuZ2VNb2RlO1xuXG4gICAgLy8gU2V0dGluZ3MgbW9kYWxcbiAgICBieUlkKCdzZXR0aW5ncy10aXRsZScpLnRleHRDb250ZW50ID0gYi5zZXR0aW5ncztcbiAgICBieUlkKCdsYmwtc2V0LWxhbmcnKS50ZXh0Q29udGVudCA9IGIubGFuZ3VhZ2VMYWJlbDtcbiAgICBieUlkKCdsYmwtc2V0LW11c2ljJykudGV4dENvbnRlbnQgPSBiLmJnTXVzaWM7XG4gICAgYnlJZCgnbGJsLXNldC1zZngnKS50ZXh0Q29udGVudCA9IGIuc2Z4O1xuICAgIGJ5SWQoJ2xibC1zZXQtYXV0b2NsZWFyJykudGV4dENvbnRlbnQgPSBiLmF1dG9DbGVhck5vdGVzO1xuICAgIGJ5SWQoJ2xibC1zZXQtaGlnaGxpZ2h0JykudGV4dENvbnRlbnQgPSBiLmhpZ2hsaWdodFNhbWU7XG4gICAgYnlJZCgnYnRuLXNldHRpbmdzLWRvbmUnKS50ZXh0Q29udGVudCA9IGIuZG9uZTtcbiAgICBieUlkKCdidG4tbGFuZy1lbicpLmNsYXNzTGlzdC50b2dnbGUoJ2FjdGl2ZScsIGxhbmcgPT09ICdlbicpO1xuICAgIGJ5SWQoJ2J0bi1sYW5nLXpoJykuY2xhc3NMaXN0LnRvZ2dsZSgnYWN0aXZlJywgbGFuZyA9PT0gJ3poJyk7XG5cbiAgICAvLyBSZXN1bHQgbW9kYWwgc3RhdGljIGNvbnRyb2xzXG4gICAgYnlJZCgnbGJsLW5pY2tuYW1lJykudGV4dENvbnRlbnQgPSBiLmFyY2FkZU5pY2tuYW1lO1xuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ2lucHV0LW5pY2tuYW1lJykucGxhY2Vob2xkZXIgPSBiLm5pY2tuYW1lUGxhY2Vob2xkZXI7XG4gICAgYnlJZCgnc2F2ZS1zY29yZS1zdGF0dXMnKS50ZXh0Q29udGVudCA9IGIuc2F2ZWRUb0xiO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtY29udGludWUnKS50ZXh0Q29udGVudCA9IGIuc2Vjb25kQ2hhbmNlO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtYWdhaW4nKS50ZXh0Q29udGVudCA9IGIubmV3UHV6emxlO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtbGInKS50ZXh0Q29udGVudCA9IGIudmlld0xlYWRlcmJvYXJkO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtbWVudScpLnRleHRDb250ZW50ID0gYi5tYWluTWVudTtcblxuICAgIC8vIFJlYnVpbGQgZHluYW1pYyBtZW51cyAmIHZpZXdzXG4gICAgdGhpcy5idWlsZFN0YXRpY01lbnVzKCk7XG4gICAgdGhpcy51cGRhdGVEaWZmaWN1bHR5SGVhZGVyKCk7XG4gICAgdGhpcy5yZW5kZXJMZWFkZXJib2FyZCgpO1xuICAgIGlmICh0aGlzLnB1enpsZSkge1xuICAgICAgdGhpcy5zeW5jVmFyaWFudExlZ2VuZCgpO1xuICAgICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICAgICAgaWYgKHRoaXMucGF1c2VkKSB7XG4gICAgICAgIGNvbnN0IGRDZmcgPSBiLmRpZmZpY3VsdGllc1t0aGlzLnB1enpsZS5kaWZmaWN1bHR5XTtcbiAgICAgICAgYnlJZCgncGF1c2Utc3VtbWFyeScpLnRleHRDb250ZW50ID0gYCR7Zm9ybWF0VmFyaWFudE1vZGVUYWcobGFuZywgdGhpcy5wdXp6bGUudmFyaWFudCwgdGhpcy5wdXp6bGUuc2l6ZSl9IFx1MDBCNyAke2RDZmcubmFtZX1gO1xuICAgICAgfVxuICAgICAgaWYgKHRoaXMuZ2FtZU92ZXIpIHtcbiAgICAgICAgdGhpcy5zaG93UmVzdWx0TW9kYWwodGhpcy53b24pO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgYnVpbGRTdGF0aWNNZW51cygpOiB2b2lkIHtcbiAgICBjb25zdCBiID0gZ2V0QnVuZGxlKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UpO1xuXG4gICAgLy8gTGF5ZXIgMTogVmFyaWFudCBjYXJkc1xuICAgIGNvbnN0IHZhcmlhbnRHcmlkID0gYnlJZCgndmFyaWFudC1ncmlkJyk7XG4gICAgdmFyaWFudEdyaWQuaW5uZXJIVE1MID0gJyc7XG4gICAgZm9yIChjb25zdCB2IG9mIFZBUklBTlRTKSB7XG4gICAgICBjb25zdCB2dCA9IGIudmFyaWFudHNbdi5pZF07XG4gICAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgIGJ0bi50eXBlID0gJ2J1dHRvbic7XG4gICAgICBidG4uY2xhc3NOYW1lID0gJ3NlbGVjdC1jYXJkJztcbiAgICAgIGJ0bi5kYXRhc2V0LnZhcmlhbnQgPSB2LmlkO1xuICAgICAgYnRuLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtaWNvbi1ib3hcIiBhcmlhLWhpZGRlbj1cInRydWVcIj4ke3RoaXMuZ2V0VmFyaWFudFN2Zyh2LmlkKX08L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtYm9keVwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLXRpdGxlLXJvd1wiPlxuICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJjYXJkLXRpdGxlXCI+JHt2dC5uYW1lfTwvc3Bhbj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwiY2FyZC1iYWRnZVwiPiR7di5zY29yZU11bHRpcGxpZXIudG9GaXhlZCgyKS5yZXBsYWNlKC9cXC4wMCQvLCAnJykucmVwbGFjZSgvKFxcLlxcZCkwJC8sICckMScpfVx1MDBENzwvc3Bhbj5cbiAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1zdWJcIj4ke3Z0LnRhZ2xpbmV9PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8c3ZnIGNsYXNzPVwiY2FyZC1jaGV2cm9uXCIgdmlld0JveD1cIjAgMCAyNCAyNFwiIHdpZHRoPVwiMThcIiBoZWlnaHQ9XCIxOFwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMi4yXCIgc3Ryb2tlLWxpbmVjYXA9XCJyb3VuZFwiIHN0cm9rZS1saW5lam9pbj1cInJvdW5kXCI+PHBvbHlsaW5lIHBvaW50cz1cIjkgMTggMTUgMTIgOSA2XCI+PC9wb2x5bGluZT48L3N2Zz5cbiAgICAgIGA7XG4gICAgICBidG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgICAgdGhpcy5zZWxlY3RlZFZhcmlhbnQgPSB2LmlkO1xuICAgICAgICBpZiAodi5zdXBwb3J0c1NpemVzKSB7XG4gICAgICAgICAgdGhpcy5zaG93U2NyZWVuKCdzaXplJyk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy5zZWxlY3RlZFNpemUgPSB2LmRlZmF1bHRTaXplO1xuICAgICAgICAgIHRoaXMudXBkYXRlRGlmZmljdWx0eUhlYWRlcigpO1xuICAgICAgICAgIHRoaXMuc2hvd1NjcmVlbignZGlmZmljdWx0eScpO1xuICAgICAgICB9XG4gICAgICB9KTtcbiAgICAgIHZhcmlhbnRHcmlkLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgfVxuXG4gICAgLy8gTGF5ZXIgMjogR3JpZCBzaXplc1xuICAgIGNvbnN0IHNpemVHcmlkID0gYnlJZCgnc2l6ZS1ncmlkJyk7XG4gICAgc2l6ZUdyaWQuaW5uZXJIVE1MID0gJyc7XG4gICAgZm9yIChjb25zdCBnIG9mIEdSSURfU0laRVMpIHtcbiAgICAgIGNvbnN0IHN0ID0gYi5zaXplc1tnLnNpemVdO1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4udHlwZSA9ICdidXR0b24nO1xuICAgICAgYnRuLmNsYXNzTmFtZSA9ICdzZWxlY3QtY2FyZCc7XG4gICAgICBidG4uZGF0YXNldC5zaXplID0gU3RyaW5nKGcuc2l6ZSk7XG4gICAgICBidG4uaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1pY29uLWJveFwiIGFyaWEtaGlkZGVuPVwidHJ1ZVwiPlxuICAgICAgICAgIDxzdHJvbmcgc3R5bGU9XCJmb250LWZhbWlseTonU3BhY2VNb25vJyxtb25vc3BhY2U7Zm9udC1zaXplOjE1cHg7XCI+JHtnLnNpemV9XHUwMEQ3JHtnLnNpemV9PC9zdHJvbmc+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1ib2R5XCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtdGl0bGUtcm93XCI+XG4gICAgICAgICAgICA8c3BhbiBjbGFzcz1cImNhcmQtdGl0bGVcIj4ke3N0LmxhYmVsfTwvc3Bhbj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwiY2FyZC1iYWRnZVwiPiR7Zy5zY29yZU11bHRpcGxpZXJ9XHUwMEQ3PC9zcGFuPlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLXN1YlwiPiR7c3Quc3VifTwvZGl2PlxuICAgICAgICA8L2Rpdj5cbiAgICAgIGA7XG4gICAgICBidG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgICAgdGhpcy5zZWxlY3RlZFNpemUgPSBnLnNpemU7XG4gICAgICAgIHRoaXMudXBkYXRlRGlmZmljdWx0eUhlYWRlcigpO1xuICAgICAgICB0aGlzLnNob3dTY3JlZW4oJ2RpZmZpY3VsdHknKTtcbiAgICAgIH0pO1xuICAgICAgc2l6ZUdyaWQuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICB9XG5cbiAgICAvLyBMYXllciAzOiBEaWZmaWN1bHRpZXNcbiAgICBjb25zdCBkaWZmR3JpZCA9IGJ5SWQoJ2RpZmZpY3VsdHktZ3JpZCcpO1xuICAgIGRpZmZHcmlkLmlubmVySFRNTCA9ICcnO1xuICAgIGZvciAoY29uc3QgZCBvZiBESUZGSUNVTFRJRVMpIHtcbiAgICAgIGNvbnN0IGR0ID0gYi5kaWZmaWN1bHRpZXNbZC5pZF07XG4gICAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgIGJ0bi50eXBlID0gJ2J1dHRvbic7XG4gICAgICBidG4uY2xhc3NOYW1lID0gJ3NlbGVjdC1jYXJkJztcbiAgICAgIGJ0bi5kYXRhc2V0LmRpZmZpY3VsdHkgPSBkLmlkO1xuICAgICAgYnRuLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtaWNvbi1ib3hcIiBhcmlhLWhpZGRlbj1cInRydWVcIj5cbiAgICAgICAgICA8c3Ryb25nIHN0eWxlPVwiZm9udC1mYW1pbHk6J1NwYWNlTW9ubycsbW9ub3NwYWNlO2ZvbnQtc2l6ZToxN3B4O1wiPiR7ZC5tdWx0aXBsaWVyfVx1MDBENzwvc3Ryb25nPlxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtYm9keVwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLXRpdGxlLXJvd1wiPlxuICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJjYXJkLXRpdGxlXCI+JHtkdC5uYW1lfTwvc3Bhbj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwiY2FyZC1iYWRnZSBiYWRnZS0ke2QuaWR9XCI+JHtkdC5wb2ludHNCYWRnZX08L3NwYW4+XG4gICAgICAgICAgPC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtc3ViXCI+JHtkdC50YWdsaW5lfTwvZGl2PlxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgPHN2ZyBjbGFzcz1cImNhcmQtY2hldnJvblwiIHZpZXdCb3g9XCIwIDAgMjQgMjRcIiB3aWR0aD1cIjIwXCIgaGVpZ2h0PVwiMjBcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjIuMlwiIHN0cm9rZS1saW5lY2FwPVwicm91bmRcIiBzdHJva2UtbGluZWpvaW49XCJyb3VuZFwiPjxwb2x5bGluZSBwb2ludHM9XCI5IDE4IDE1IDEyIDkgNlwiPjwvcG9seWxpbmU+PC9zdmc+XG4gICAgICBgO1xuICAgICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICAgIHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5ID0gZC5pZDtcbiAgICAgICAgdGhpcy5zdGFydE5ld0dhbWUodGhpcy5zZWxlY3RlZFZhcmlhbnQsIHRoaXMuc2VsZWN0ZWRTaXplLCB0aGlzLnNlbGVjdGVkRGlmZmljdWx0eSk7XG4gICAgICB9KTtcbiAgICAgIGRpZmZHcmlkLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgfVxuXG4gICAgdGhpcy5idWlsZExlYWRlcmJvYXJkRmlsdGVycygpO1xuICB9XG5cbiAgcHJpdmF0ZSBnZXRWYXJpYW50U3ZnKGlkOiBWYXJpYW50SWQpOiBzdHJpbmcge1xuICAgIHN3aXRjaCAoaWQpIHtcbiAgICAgIGNhc2UgJ2NsYXNzaWMnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8bGluZSB4MT1cIjEwLjNcIiB5MT1cIjNcIiB4Mj1cIjEwLjNcIiB5Mj1cIjI1XCIvPjxsaW5lIHgxPVwiMTcuN1wiIHkxPVwiM1wiIHgyPVwiMTcuN1wiIHkyPVwiMjVcIi8+XG4gICAgICAgICAgPGxpbmUgeDE9XCIzXCIgeTE9XCIxMC4zXCIgeDI9XCIyNVwiIHkyPVwiMTAuM1wiLz48bGluZSB4MT1cIjNcIiB5MT1cIjE3LjdcIiB4Mj1cIjI1XCIgeTI9XCIxNy43XCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgICAgY2FzZSAna2lsbGVyJzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiPlxuICAgICAgICAgIDxyZWN0IHg9XCIzXCIgeT1cIjNcIiB3aWR0aD1cIjIyXCIgaGVpZ2h0PVwiMjJcIiByeD1cIjJcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjZcIiB5PVwiNlwiIHdpZHRoPVwiMTZcIiBoZWlnaHQ9XCI5XCIgcng9XCIxLjVcIiBzdHJva2UtZGFzaGFycmF5PVwiMyAyXCIvPlxuICAgICAgICAgIDx0ZXh0IHg9XCI4XCIgeT1cIjEyLjVcIiBmb250LXNpemU9XCI2LjVcIiBmaWxsPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlPVwibm9uZVwiIGZvbnQtZmFtaWx5PVwiU3BhY2VNb25vLG1vbm9zcGFjZVwiIGZvbnQtd2VpZ2h0PVwiNzAwXCI+MTQ8L3RleHQ+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdqaWdzYXcnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8cGF0aCBkPVwiTTMgMTIgSDEyIFY4IEgxOCBWMTYgSDI1XCIgc3Ryb2tlLWxpbmVqb2luPVwicm91bmRcIi8+XG4gICAgICAgICAgPHBhdGggZD1cIk0xMiAxMiBWMjAgSDE4IFYyNVwiIHN0cm9rZS1saW5lam9pbj1cInJvdW5kXCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgICAgY2FzZSAnY29uc2VjdXRpdmUnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8bGluZSB4MT1cIjE0XCIgeTE9XCIzXCIgeDI9XCIxNFwiIHkyPVwiMjVcIiBzdHJva2Utb3BhY2l0eT1cIjAuNFwiLz5cbiAgICAgICAgICA8bGluZSB4MT1cIjNcIiB5MT1cIjE0XCIgeDI9XCIyNVwiIHkyPVwiMTRcIiBzdHJva2Utb3BhY2l0eT1cIjAuNFwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTJcIiB5PVwiNlwiIHdpZHRoPVwiNFwiIGhlaWdodD1cIjZcIiByeD1cIjJcIiBmaWxsPVwiI0ZGRkZGRlwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTYuNVwiIHk9XCIxMlwiIHdpZHRoPVwiNlwiIGhlaWdodD1cIjRcIiByeD1cIjJcIiBmaWxsPVwiI0ZGRkZGRlwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ25vbmNvbnNlY3V0aXZlJzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiPlxuICAgICAgICAgIDxyZWN0IHg9XCIzXCIgeT1cIjNcIiB3aWR0aD1cIjIyXCIgaGVpZ2h0PVwiMjJcIiByeD1cIjJcIi8+XG4gICAgICAgICAgPHRleHQgeD1cIjYuNVwiIHk9XCIxNi41XCIgZm9udC1zaXplPVwiOC41XCIgZmlsbD1cImN1cnJlbnRDb2xvclwiIHN0cm9rZT1cIm5vbmVcIiBmb250LWZhbWlseT1cIlNwYWNlTW9ubyxtb25vc3BhY2VcIiBmb250LXdlaWdodD1cIjcwMFwiPlx1MjI2MDE8L3RleHQ+XG4gICAgICAgICAgPGxpbmUgeDE9XCIyMVwiIHkxPVwiN1wiIHgyPVwiN1wiIHkyPVwiMjFcIiBzdHJva2Utb3BhY2l0eT1cIjAuMjVcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICd3aW5kb3cnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiNlwiIHk9XCI2XCIgd2lkdGg9XCI2LjVcIiBoZWlnaHQ9XCI2LjVcIiByeD1cIjFcIiBmaWxsPVwicmdiYSg0Niw4OCwxODQsMC4yMilcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjE1LjVcIiB5PVwiNlwiIHdpZHRoPVwiNi41XCIgaGVpZ2h0PVwiNi41XCIgcng9XCIxXCIgZmlsbD1cInJnYmEoNDYsODgsMTg0LDAuMjIpXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCI2XCIgeT1cIjE1LjVcIiB3aWR0aD1cIjYuNVwiIGhlaWdodD1cIjYuNVwiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjIyKVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTUuNVwiIHk9XCIxNS41XCIgd2lkdGg9XCI2LjVcIiBoZWlnaHQ9XCI2LjVcIiByeD1cIjFcIiBmaWxsPVwicmdiYSg0Niw4OCwxODQsMC4yMilcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdza3lzY3JhcGVyJzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiPlxuICAgICAgICAgIDxyZWN0IHg9XCI0XCIgeT1cIjE1XCIgd2lkdGg9XCI1XCIgaGVpZ2h0PVwiOVwiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjE4KVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTEuNVwiIHk9XCI2XCIgd2lkdGg9XCI1XCIgaGVpZ2h0PVwiMThcIiByeD1cIjFcIiBmaWxsPVwicmdiYSg0Niw4OCwxODQsMC4zKVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTlcIiB5PVwiMTFcIiB3aWR0aD1cIjVcIiBoZWlnaHQ9XCIxM1wiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjE4KVwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ2Fycm93JzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiIHN0cm9rZS1saW5lY2FwPVwicm91bmRcIiBzdHJva2UtbGluZWpvaW49XCJyb3VuZFwiPlxuICAgICAgICAgIDxjaXJjbGUgY3g9XCI4XCIgY3k9XCIyMFwiIHI9XCI0XCIgZmlsbD1cInJnYmEoMTQsMTE2LDE0NCwwLjE4KVwiLz5cbiAgICAgICAgICA8cGF0aCBkPVwiTTExIDE3IEwyMSA3XCIvPlxuICAgICAgICAgIDxwb2x5bGluZSBwb2ludHM9XCIxNSA3IDIxIDcgMjEgMTNcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdkaWFnb25hbCc6XG4gICAgICAgIHJldHVybiBgPHN2ZyB2aWV3Qm94PVwiMCAwIDI4IDI4XCIgd2lkdGg9XCIyNlwiIGhlaWdodD1cIjI2XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIxLjhcIj5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCIzXCIgd2lkdGg9XCIyMlwiIGhlaWdodD1cIjIyXCIgcng9XCIyXCIvPlxuICAgICAgICAgIDxsaW5lIHgxPVwiNFwiIHkxPVwiNFwiIHgyPVwiMjRcIiB5Mj1cIjI0XCIgc3Ryb2tlLWRhc2hhcnJheT1cIjMgMlwiLz5cbiAgICAgICAgICA8bGluZSB4MT1cIjI0XCIgeTE9XCI0XCIgeDI9XCI0XCIgeTI9XCIyNFwiIHN0cm9rZS1kYXNoYXJyYXk9XCIzIDJcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdvZGRldmVuJzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiPlxuICAgICAgICAgIDxyZWN0IHg9XCIzXCIgeT1cIjNcIiB3aWR0aD1cIjIyXCIgaGVpZ2h0PVwiMjJcIiByeD1cIjJcIi8+XG4gICAgICAgICAgPGNpcmNsZSBjeD1cIjkuNVwiIGN5PVwiOS41XCIgcj1cIjMuNVwiIGZpbGw9XCJyZ2JhKDc5LDcwLDIyOSwwLjIpXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxNVwiIHk9XCIxNVwiIHdpZHRoPVwiN1wiIGhlaWdodD1cIjdcIiByeD1cIjEuNVwiIGZpbGw9XCJyZ2JhKDIxNywxMTksNiwwLjIyKVwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ3NhbXVyYWknOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS42XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMTBcIiBoZWlnaHQ9XCIxMFwiIHJ4PVwiMVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTVcIiB5PVwiM1wiIHdpZHRoPVwiMTBcIiBoZWlnaHQ9XCIxMFwiIHJ4PVwiMVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCIxNVwiIHdpZHRoPVwiMTBcIiBoZWlnaHQ9XCIxMFwiIHJ4PVwiMVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTVcIiB5PVwiMTVcIiB3aWR0aD1cIjEwXCIgaGVpZ2h0PVwiMTBcIiByeD1cIjFcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjlcIiB5PVwiOVwiIHdpZHRoPVwiMTBcIiBoZWlnaHQ9XCIxMFwiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjE2KVwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ2N1YmVuZXQnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS42XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjguNVwiIHk9XCI0XCIgd2lkdGg9XCI1LjVcIiBoZWlnaHQ9XCI1LjVcIiByeD1cIjAuOFwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCI5LjVcIiB3aWR0aD1cIjUuNVwiIGhlaWdodD1cIjUuNVwiIHJ4PVwiMC44XCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCI4LjVcIiB5PVwiOS41XCIgd2lkdGg9XCI1LjVcIiBoZWlnaHQ9XCI1LjVcIiByeD1cIjAuOFwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjIyKVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTRcIiB5PVwiOS41XCIgd2lkdGg9XCI1LjVcIiBoZWlnaHQ9XCI1LjVcIiByeD1cIjAuOFwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTkuNVwiIHk9XCI5LjVcIiB3aWR0aD1cIjUuNVwiIGhlaWdodD1cIjUuNVwiIHJ4PVwiMC44XCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCI4LjVcIiB5PVwiMTVcIiB3aWR0aD1cIjUuNVwiIGhlaWdodD1cIjUuNVwiIHJ4PVwiMC44XCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgYnVpbGRMZWFkZXJib2FyZEZpbHRlcnMoKTogdm9pZCB7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZSh0aGlzLnNldHRpbmdzLmxhbmd1YWdlKTtcbiAgICBjb25zdCB2YXJSb3cgPSBieUlkKCdsYi12YXJpYW50LWZpbHRlcnMnKTtcbiAgICBjb25zdCBkaWZmUm93ID0gYnlJZCgnbGItZGlmZi1maWx0ZXJzJyk7XG4gICAgdmFyUm93LmlubmVySFRNTCA9ICcnO1xuICAgIGRpZmZSb3cuaW5uZXJIVE1MID0gJyc7XG5cbiAgICBjb25zdCB2YXJJdGVtczogQXJyYXk8eyBpZDogVmFyaWFudElkIHwgJ2FsbCc7IGxhYmVsOiBzdHJpbmcgfT4gPSBbXG4gICAgICB7IGlkOiAnYWxsJywgbGFiZWw6IGIuYWxsTW9kZXMgfSxcbiAgICAgIC4uLlZBUklBTlRTLm1hcCgodikgPT4gKHsgaWQ6IHYuaWQsIGxhYmVsOiBiLnZhcmlhbnRzW3YuaWRdLnNob3J0TmFtZSB9KSksXG4gICAgXTtcbiAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgdmFySXRlbXMpIHtcbiAgICAgIGNvbnN0IGNoaXAgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgIGNoaXAudHlwZSA9ICdidXR0b24nO1xuICAgICAgY2hpcC5jbGFzc05hbWUgPSBgZmlsdGVyLWNoaXAke2l0ZW0uaWQgPT09IHRoaXMubGJGaWx0ZXJWYXJpYW50ID8gJyBhY3RpdmUnIDogJyd9YDtcbiAgICAgIGNoaXAudGV4dENvbnRlbnQgPSBpdGVtLmxhYmVsO1xuICAgICAgY2hpcC5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgICAgdGhpcy5sYkZpbHRlclZhcmlhbnQgPSBpdGVtLmlkO1xuICAgICAgICB0aGlzLmJ1aWxkTGVhZGVyYm9hcmRGaWx0ZXJzKCk7XG4gICAgICAgIHRoaXMucmVuZGVyTGVhZGVyYm9hcmQoKTtcbiAgICAgIH0pO1xuICAgICAgdmFyUm93LmFwcGVuZENoaWxkKGNoaXApO1xuICAgIH1cblxuICAgIGNvbnN0IGRpZmZJdGVtczogQXJyYXk8eyBpZDogRGlmZmljdWx0eUlkIHwgJ2FsbCc7IGxhYmVsOiBzdHJpbmcgfT4gPSBbXG4gICAgICB7IGlkOiAnYWxsJywgbGFiZWw6IGIuYWxsRGlmZmljdWx0aWVzIH0sXG4gICAgICAuLi5ESUZGSUNVTFRJRVMubWFwKChkKSA9PiAoeyBpZDogZC5pZCwgbGFiZWw6IGIuZGlmZmljdWx0aWVzW2QuaWRdLm5hbWUgfSkpLFxuICAgIF07XG4gICAgZm9yIChjb25zdCBpdGVtIG9mIGRpZmZJdGVtcykge1xuICAgICAgY29uc3QgY2hpcCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgY2hpcC50eXBlID0gJ2J1dHRvbic7XG4gICAgICBjaGlwLmNsYXNzTmFtZSA9IGBmaWx0ZXItY2hpcCR7aXRlbS5pZCA9PT0gdGhpcy5sYkZpbHRlckRpZmYgPyAnIGFjdGl2ZScgOiAnJ31gO1xuICAgICAgY2hpcC50ZXh0Q29udGVudCA9IGl0ZW0ubGFiZWw7XG4gICAgICBjaGlwLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgICB0aGlzLmxiRmlsdGVyRGlmZiA9IGl0ZW0uaWQ7XG4gICAgICAgIHRoaXMuYnVpbGRMZWFkZXJib2FyZEZpbHRlcnMoKTtcbiAgICAgICAgdGhpcy5yZW5kZXJMZWFkZXJib2FyZCgpO1xuICAgICAgfSk7XG4gICAgICBkaWZmUm93LmFwcGVuZENoaWxkKGNoaXApO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgYmluZEV2ZW50cygpOiB2b2lkIHtcbiAgICBjb25zdCBvbkZpcnN0R2VzdHVyZSA9ICgpID0+IHtcbiAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICB9O1xuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIG9uRmlyc3RHZXN0dXJlLCB7IG9uY2U6IHRydWUgfSk7XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCBvbkZpcnN0R2VzdHVyZSwgeyBvbmNlOiB0cnVlIH0pO1xuXG4gICAgLy8gTGFuZ3VhZ2Ugc3dpdGNoZXJzXG4gICAgYnlJZCgnYnRuLWhvbWUtbGFuZycpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy50b2dnbGVMYW5ndWFnZSgpKTtcbiAgICBieUlkKCdidG4tcGxheS1sYW5nJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLnRvZ2dsZUxhbmd1YWdlKCkpO1xuICAgIGJ5SWQoJ2J0bi1sYW5nLWVuJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5zZXRMYW5ndWFnZSgnZW4nKTtcbiAgICB9KTtcbiAgICBieUlkKCdidG4tbGFuZy16aCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuc2V0TGFuZ3VhZ2UoJ3poJyk7XG4gICAgfSk7XG5cbiAgICAvLyBIb21lIC8gTGF5ZXIgMSBidXR0b25zXG4gICAgY29uc3QgbGF1bmNoUXVpY2tQbGF5ID0gKCkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuc2VsZWN0ZWRWYXJpYW50ID0gJ2NsYXNzaWMnO1xuICAgICAgdGhpcy5zZWxlY3RlZFNpemUgPSA5O1xuICAgICAgdGhpcy5zZWxlY3RlZERpZmZpY3VsdHkgPSAnZWFzeSc7XG4gICAgICB0aGlzLnN0YXJ0TmV3R2FtZSgnY2xhc3NpYycsIDksICdlYXN5Jyk7XG4gICAgfTtcbiAgICBieUlkKCdidG4tcXVpY2stcGxheScpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKGUpID0+IHtcbiAgICAgIGUuc3RvcFByb3BhZ2F0aW9uKCk7XG4gICAgICBsYXVuY2hRdWlja1BsYXkoKTtcbiAgICB9KTtcbiAgICBieUlkKCdxdWljay1wbGF5LWJhbm5lcicpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgbGF1bmNoUXVpY2tQbGF5KTtcblxuICAgIGJ5SWQoJ2J0bi1ob21lLWxlYWRlcmJvYXJkJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5vcGVuTGVhZGVyYm9hcmQoJ3RpdGxlJyk7XG4gICAgfSk7XG5cbiAgICBieUlkKCdidG4taG9tZS1zb3VuZCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgICAgY29uc3QgYW55T24gPSB0aGlzLnNldHRpbmdzLm11c2ljRW5hYmxlZCB8fCB0aGlzLnNldHRpbmdzLnNmeEVuYWJsZWQ7XG4gICAgICB0aGlzLnNldHRpbmdzLm11c2ljRW5hYmxlZCA9ICFhbnlPbjtcbiAgICAgIHRoaXMuc2V0dGluZ3Muc2Z4RW5hYmxlZCA9ICFhbnlPbjtcbiAgICAgIHRoaXMuYXVkaW8uYXBwbHlTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICAgIHZvaWQgc2F2ZVNldHRpbmdzKHRoaXMuc2V0dGluZ3MpO1xuICAgICAgdGhpcy5zeW5jU2V0dGluZ3NVSSgpO1xuICAgICAgaWYgKCFhbnlPbikgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICB9KTtcblxuICAgIC8vIExheWVyIDIgJiAzIGJhY2sgYnV0dG9uc1xuICAgIGJ5SWQoJ2J0bi1zaXplLWJhY2snKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLnNob3dTY3JlZW4oJ3RpdGxlJyk7XG4gICAgfSk7XG5cbiAgICBieUlkKCdidG4tZGlmZi1iYWNrJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgaWYgKGdldFZhcmlhbnRDb25maWcodGhpcy5zZWxlY3RlZFZhcmlhbnQpLnN1cHBvcnRzU2l6ZXMpIHtcbiAgICAgICAgdGhpcy5zaG93U2NyZWVuKCdzaXplJyk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB0aGlzLnNob3dTY3JlZW4oJ3RpdGxlJyk7XG4gICAgICB9XG4gICAgfSk7XG5cbiAgICBieUlkKCdidG4tbGItYmFjaycpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuc2hvd1NjcmVlbih0aGlzLnByZXZpb3VzU2NyZWVuID09PSAnbGVhZGVyYm9hcmQnID8gJ3RpdGxlJyA6IHRoaXMucHJldmlvdXNTY3JlZW4pO1xuICAgIH0pO1xuXG4gICAgLy8gR2FtZXBsYXkgdG9wYmFyXG4gICAgYnlJZCgnYnRuLXBsYXktYmFjaycpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuY2xvc2VBbGxNb2RhbHMoKTtcbiAgICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgICB0aGlzLnNob3dTY3JlZW4oJ3RpdGxlJyk7XG4gICAgfSk7XG5cbiAgICBieUlkKCdidG4tcGxheS1yZXN0YXJ0JykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5yZXN0YXJ0Q3VycmVudFB1enpsZSgpO1xuICAgIH0pO1xuXG4gICAgYnlJZCgnYnRuLXBsYXktcGF1c2UnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLnRvZ2dsZVBhdXNlKCk7XG4gICAgfSk7XG5cbiAgICBieUlkKCdidG4tcGxheS1zZXR0aW5ncycpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMub3BlblNldHRpbmdzKCk7XG4gICAgfSk7XG5cbiAgICAvLyBTYW11cmFpIHpvb20gYnV0dG9uc1xuICAgIGJ5SWQoJ2J0bi16b29tLWluJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy56b29tSW4oKTtcbiAgICB9KTtcbiAgICBieUlkKCdidG4tem9vbS1vdXQnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLmJvYXJkQ2FudmFzLnpvb21PdXQoKTtcbiAgICB9KTtcbiAgICBieUlkKCdidG4tem9vbS1maXQnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLmJvYXJkQ2FudmFzLnJlc2V0VmlldygpO1xuICAgIH0pO1xuXG4gICAgLy8gQm90dG9tIHRvb2xiYXJcbiAgICBieUlkKCdidG4tdW5kbycpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy51bmRvTW92ZSgpKTtcbiAgICBieUlkKCdidG4tZXJhc2UnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMuZXJhc2VTZWxlY3RlZCgpKTtcbiAgICBieUlkKCdidG4tbm90ZXMnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMudG9nZ2xlTm90ZXNNb2RlKCkpO1xuICAgIGJ5SWQoJ2J0bi1oaW50JykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLnVzZUhpbnQoKSk7XG5cbiAgICAvLyBQYXVzZSBtb2RhbFxuICAgIGJ5SWQoJ2J0bi1wYXVzZS1yZXN1bWUnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLnJlc3VtZUdhbWUoKTtcbiAgICB9KTtcbiAgICBieUlkKCdidG4tcGF1c2UtcmVzdGFydCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuY2xvc2VBbGxNb2RhbHMoKTtcbiAgICAgIHRoaXMucmVzdGFydEN1cnJlbnRQdXp6bGUoKTtcbiAgICB9KTtcbiAgICBieUlkKCdidG4tcGF1c2UtbWVudScpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuY2xvc2VBbGxNb2RhbHMoKTtcbiAgICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgICB0aGlzLnNob3dTY3JlZW4oJ3RpdGxlJyk7XG4gICAgfSk7XG5cbiAgICAvLyBTZXR0aW5ncyBtb2RhbFxuICAgIGNvbnN0IGNsb3NlU2V0dGluZ3MgPSAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5tb2RhbFNldHRpbmdzLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgICAgaWYgKHRoaXMuY3VycmVudFNjcmVlbiA9PT0gJ3BsYXlpbmcnICYmICF0aGlzLmdhbWVPdmVyKSB7XG4gICAgICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgICB9XG4gICAgfTtcbiAgICBieUlkKCdidG4tc2V0dGluZ3MtY2xvc2UnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsIGNsb3NlU2V0dGluZ3MpO1xuICAgIGJ5SWQoJ2J0bi1zZXR0aW5ncy1kb25lJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCBjbG9zZVNldHRpbmdzKTtcblxuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ3RvZ2dsZS1tdXNpYycpLmFkZEV2ZW50TGlzdGVuZXIoJ2NoYW5nZScsIChlKSA9PiB7XG4gICAgICB0aGlzLnNldHRpbmdzLm11c2ljRW5hYmxlZCA9IChlLnRhcmdldCBhcyBIVE1MSW5wdXRFbGVtZW50KS5jaGVja2VkO1xuICAgICAgdGhpcy5hdWRpby5hcHBseVNldHRpbmdzKHRoaXMuc2V0dGluZ3MpO1xuICAgICAgdm9pZCBzYXZlU2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgICB0aGlzLnN5bmNTZXR0aW5nc1VJKCk7XG4gICAgfSk7XG4gICAgYnlJZDxIVE1MSW5wdXRFbGVtZW50PigndG9nZ2xlLXNmeCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NoYW5nZScsIChlKSA9PiB7XG4gICAgICB0aGlzLnNldHRpbmdzLnNmeEVuYWJsZWQgPSAoZS50YXJnZXQgYXMgSFRNTElucHV0RWxlbWVudCkuY2hlY2tlZDtcbiAgICAgIHRoaXMuYXVkaW8uYXBwbHlTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICAgIHZvaWQgc2F2ZVNldHRpbmdzKHRoaXMuc2V0dGluZ3MpO1xuICAgICAgdGhpcy5zeW5jU2V0dGluZ3NVSSgpO1xuICAgICAgaWYgKHRoaXMuc2V0dGluZ3Muc2Z4RW5hYmxlZCkgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICB9KTtcbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCd0b2dnbGUtYXV0b2NsZWFyJykuYWRkRXZlbnRMaXN0ZW5lcignY2hhbmdlJywgKGUpID0+IHtcbiAgICAgIHRoaXMuc2V0dGluZ3MuYXV0b0NsZWFyTm90ZXMgPSAoZS50YXJnZXQgYXMgSFRNTElucHV0RWxlbWVudCkuY2hlY2tlZDtcbiAgICAgIHZvaWQgc2F2ZVNldHRpbmdzKHRoaXMuc2V0dGluZ3MpO1xuICAgIH0pO1xuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ3RvZ2dsZS1oaWdobGlnaHQnKS5hZGRFdmVudExpc3RlbmVyKCdjaGFuZ2UnLCAoZSkgPT4ge1xuICAgICAgdGhpcy5zZXR0aW5ncy5oaWdobGlnaHRTYW1lRGlnaXRzID0gKGUudGFyZ2V0IGFzIEhUTUxJbnB1dEVsZW1lbnQpLmNoZWNrZWQ7XG4gICAgICB2b2lkIHNhdmVTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICB9KTtcblxuICAgIC8vIFJlc3VsdCBtb2RhbFxuICAgIGJ5SWQoJ2J0bi1zYXZlLXNjb3JlJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB2b2lkIHRoaXMuaGFuZGxlU2F2ZVNjb3JlKCkpO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtY29udGludWUnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLm1heE1pc3Rha2VzICs9IDE7XG4gICAgICB0aGlzLmdhbWVPdmVyID0gZmFsc2U7XG4gICAgICB0aGlzLnBhdXNlZCA9IGZhbHNlO1xuICAgICAgdGhpcy5tb2RhbFJlc3VsdC5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIHRoaXMuc3luY1BsYXlpbmdIVUQoKTtcbiAgICB9KTtcbiAgICBieUlkKCdidG4tcmVzdWx0LWFnYWluJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5jbG9zZUFsbE1vZGFscygpO1xuICAgICAgdGhpcy5zdGFydE5ld0dhbWUodGhpcy5zZWxlY3RlZFZhcmlhbnQsIHRoaXMuc2VsZWN0ZWRTaXplLCB0aGlzLnNlbGVjdGVkRGlmZmljdWx0eSk7XG4gICAgfSk7XG4gICAgYnlJZCgnYnRuLXJlc3VsdC1sYicpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuY2xvc2VBbGxNb2RhbHMoKTtcbiAgICAgIHRoaXMub3BlbkxlYWRlcmJvYXJkKCd0aXRsZScpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtbWVudScpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuY2xvc2VBbGxNb2RhbHMoKTtcbiAgICAgIHRoaXMuc2hvd1NjcmVlbigndGl0bGUnKTtcbiAgICB9KTtcblxuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdrZXlkb3duJywgKGV2KSA9PiB0aGlzLmhhbmRsZUtleURvd24oZXYpKTtcbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigncmVzaXplJywgKCkgPT4gdGhpcy5yZXNpemVCb2FyZCgpKTtcbiAgICBpZiAodHlwZW9mIFJlc2l6ZU9ic2VydmVyICE9PSAndW5kZWZpbmVkJykge1xuICAgICAgY29uc3Qgcm8gPSBuZXcgUmVzaXplT2JzZXJ2ZXIoKCkgPT4gdGhpcy5yZXNpemVCb2FyZCgpKTtcbiAgICAgIHJvLm9ic2VydmUodGhpcy5ib2FyZFdyYXApO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgdW5sb2NrQXVkaW8oKTogdm9pZCB7XG4gICAgdGhpcy5hdWRpby51bmxvY2tBbmRMb2FkKCk7XG4gIH1cblxuICBwcml2YXRlIHNob3dTY3JlZW4oc2NyZWVuOiBTY3JlZW5JZCk6IHZvaWQge1xuICAgIHRoaXMuY3VycmVudFNjcmVlbiA9IHNjcmVlbjtcbiAgICBmb3IgKGNvbnN0IGtleSBvZiBPYmplY3Qua2V5cyh0aGlzLnNjcmVlbnMpIGFzIFNjcmVlbklkW10pIHtcbiAgICAgIGlmIChrZXkgPT09ICdnYW1lb3ZlcicpIGNvbnRpbnVlO1xuICAgICAgdGhpcy5zY3JlZW5zW2tleV0uY2xhc3NMaXN0LnRvZ2dsZSgnYWN0aXZlJywga2V5ID09PSBzY3JlZW4pO1xuICAgIH1cbiAgICBpZiAoc2NyZWVuID09PSAncGxheWluZycpIHtcbiAgICAgIHJlcXVlc3RBbmltYXRpb25GcmFtZSgoKSA9PiB0aGlzLnJlc2l6ZUJvYXJkKCkpO1xuICAgIH1cbiAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBvcGVuTGVhZGVyYm9hcmQocmV0dXJuVG86IFNjcmVlbklkKTogdm9pZCB7XG4gICAgdGhpcy5wcmV2aW91c1NjcmVlbiA9IHJldHVyblRvO1xuICAgIHRoaXMucmVuZGVyTGVhZGVyYm9hcmQoKTtcbiAgICB0aGlzLnNob3dTY3JlZW4oJ2xlYWRlcmJvYXJkJyk7XG4gIH1cblxuICBwcml2YXRlIHVwZGF0ZURpZmZpY3VsdHlIZWFkZXIoKTogdm9pZCB7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZSh0aGlzLnNldHRpbmdzLmxhbmd1YWdlKTtcbiAgICBjb25zdCB2Q2ZnID0gZ2V0VmFyaWFudENvbmZpZyh0aGlzLnNlbGVjdGVkVmFyaWFudCk7XG4gICAgY29uc3QgdnQgPSBiLnZhcmlhbnRzW3RoaXMuc2VsZWN0ZWRWYXJpYW50XTtcbiAgICBjb25zdCBiYWNrTGFiZWwgPSBieUlkKCdkaWZmLWJhY2stbGFiZWwnKTtcbiAgICBjb25zdCBzdGVwUGlsbCA9IGJ5SWQoJ2RpZmYtc3RlcC1waWxsJyk7XG4gICAgY29uc3Qgc2VsUGlsbCA9IGJ5SWQoJ2RpZmYtc2VsZWN0aW9uLXBpbGwnKTtcbiAgICBjb25zdCBydWxlRWwgPSBieUlkKCdkaWZmLXJ1bGUtc3VtbWFyeScpO1xuXG4gICAgaWYgKHZDZmcuc3VwcG9ydHNTaXplcykge1xuICAgICAgYmFja0xhYmVsLnRleHRDb250ZW50ID0gYi5ncmlkU2l6ZUJhY2s7XG4gICAgICBzdGVwUGlsbC50ZXh0Q29udGVudCA9IGIuc3RlcDNvZjM7XG4gICAgICBzZWxQaWxsLnRleHRDb250ZW50ID0gYCR7dnQuc2hvcnROYW1lfSBcdTAwQjcgJHt0aGlzLnNlbGVjdGVkU2l6ZX1cdTAwRDcke3RoaXMuc2VsZWN0ZWRTaXplfWA7XG4gICAgfSBlbHNlIHtcbiAgICAgIGJhY2tMYWJlbC50ZXh0Q29udGVudCA9IGIudmFyaWFudHNCYWNrO1xuICAgICAgc3RlcFBpbGwudGV4dENvbnRlbnQgPSBiLnN0ZXAyb2YyO1xuICAgICAgc2VsUGlsbC50ZXh0Q29udGVudCA9IGAke3Z0Lm5hbWV9IFx1MDBCNyAke3Z0LnNpemVUYWd9YDtcbiAgICB9XG4gICAgcnVsZUVsLnRleHRDb250ZW50ID0gdnQucnVsZVN1bW1hcnk7XG4gIH1cblxuICBwcml2YXRlIHN0YXJ0TmV3R2FtZShcbiAgICB2YXJpYW50OiBWYXJpYW50SWQsXG4gICAgc2l6ZTogR3JpZFNpemUsXG4gICAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkXG4gICk6IHZvaWQge1xuICAgIGNvbnN0IHZDZmcgPSBnZXRWYXJpYW50Q29uZmlnKHZhcmlhbnQpO1xuICAgIHRoaXMuc2VsZWN0ZWRWYXJpYW50ID0gdmFyaWFudDtcbiAgICB0aGlzLnNlbGVjdGVkU2l6ZSA9IHZDZmcuc3VwcG9ydHNTaXplcyA/IHNpemUgOiB2Q2ZnLmRlZmF1bHRTaXplO1xuICAgIHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5ID0gZGlmZmljdWx0eTtcblxuICAgIHRoaXMucHV6emxlID0gZ2VuZXJhdGVQdXp6bGUodGhpcy5zZWxlY3RlZFZhcmlhbnQsIHRoaXMuc2VsZWN0ZWRTaXplLCB0aGlzLnNlbGVjdGVkRGlmZmljdWx0eSk7XG4gICAgdGhpcy5yZXNldEJvYXJkRnJvbVB1enpsZSgpO1xuICAgIHRoaXMuYm9hcmRDYW52YXMucmVzZXRWaWV3KCk7XG4gICAgdGhpcy5jbG9zZUFsbE1vZGFscygpO1xuICAgIHRoaXMuc2hvd1NjcmVlbigncGxheWluZycpO1xuICAgIHRoaXMuYnVpbGROdW1wYWQoKTtcbiAgICB0aGlzLnN5bmNWYXJpYW50TGVnZW5kKCk7XG4gICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICAgIHRoaXMucmVzaXplQm9hcmQoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVzdGFydEN1cnJlbnRQdXp6bGUoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIHRoaXMucmVzZXRCb2FyZEZyb21QdXp6bGUoKTtcbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG4gIH1cblxuICBwcml2YXRlIHJlc2V0Qm9hcmRGcm9tUHV6emxlKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBjb25zdCB7IHJvd3MsIGNvbHMgfSA9IHRoaXMucHV6emxlO1xuICAgIHRoaXMudmFsdWVzID0gdGhpcy5wdXp6bGUuZ2l2ZW5zLm1hcCgocm93KSA9PiByb3cuc2xpY2UoKSk7XG4gICAgdGhpcy5ub3RlcyA9IEFycmF5LmZyb20oeyBsZW5ndGg6IHJvd3MgfSwgKCkgPT5cbiAgICAgIEFycmF5LmZyb20oeyBsZW5ndGg6IGNvbHMgfSwgKCkgPT4gbmV3IFNldDxudW1iZXI+KCkpXG4gICAgKTtcbiAgICB0aGlzLndyb25nTWFzayA9IEFycmF5LmZyb20oeyBsZW5ndGg6IHJvd3MgfSwgKCkgPT5cbiAgICAgIG5ldyBBcnJheTxib29sZWFuPihjb2xzKS5maWxsKGZhbHNlKVxuICAgICk7XG4gICAgdGhpcy5oaXN0b3J5ID0gW107XG4gICAgdGhpcy5ub3Rlc01vZGUgPSBmYWxzZTtcbiAgICB0aGlzLmhpbnRzTGVmdCA9IHRoaXMucHV6emxlLnZhcmlhbnQgPT09ICdzYW11cmFpJyA/IDUgOiAzO1xuICAgIHRoaXMuaGludHNVc2VkID0gMDtcbiAgICB0aGlzLm1pc3Rha2VzID0gMDtcbiAgICB0aGlzLm1heE1pc3Rha2VzID0gdGhpcy5wdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknID8gNSA6IDM7XG4gICAgdGhpcy5saXZlU2NvcmUgPSAwO1xuICAgIHRoaXMuZmluYWxCcmVha2Rvd24gPSBudWxsO1xuICAgIHRoaXMuc2NvcmVTYXZlZEZvclJ1biA9IGZhbHNlO1xuICAgIHRoaXMuZWxhcHNlZFNlY29uZHMgPSAwO1xuICAgIHRoaXMuZmlsbGVkQ291bnQgPSAwO1xuICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgdGhpcy53b24gPSBmYWxzZTtcbiAgICB0aGlzLmdhbWVPdmVyID0gZmFsc2U7XG4gICAgdGhpcy5jb21wbGV0ZWRVbml0cy5jbGVhcigpO1xuICAgIHRoaXMuYm9hcmRDYW52YXMuY2xlYXJBbmltYXRpb25zKCk7XG5cbiAgICAvLyBTZWxlY3QgZmlyc3QgZW1wdHkgYWN0aXZlIGNlbGxcbiAgICB0aGlzLnNlbGVjdGVkUm93ID0gMDtcbiAgICB0aGlzLnNlbGVjdGVkQ29sID0gMDtcbiAgICBvdXRlcjogZm9yIChsZXQgciA9IDA7IHIgPCByb3dzOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgY29sczsgYysrKSB7XG4gICAgICAgIGlmIChpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpICYmIHRoaXMucHV6emxlLmdpdmVuc1tyXVtjXSA9PT0gMCkge1xuICAgICAgICAgIHRoaXMuc2VsZWN0ZWRSb3cgPSByO1xuICAgICAgICAgIHRoaXMuc2VsZWN0ZWRDb2wgPSBjO1xuICAgICAgICAgIGJyZWFrIG91dGVyO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIHRoaXMuc3luY05vdGVzQnV0dG9uKCk7XG4gIH1cblxuICBwcml2YXRlIGJ1aWxkTnVtcGFkKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBjb25zdCBtYXhEaWdpdCA9IHRoaXMucHV6emxlLm1heERpZ2l0O1xuICAgIGNvbnN0IHBhZCA9IGJ5SWQoJ251bXBhZCcpO1xuICAgIHBhZC5pbm5lckhUTUwgPSAnJztcbiAgICBwYWQuY2xhc3NOYW1lID0gJ251bXBhZCc7XG4gICAgaWYgKG1heERpZ2l0ID09PSA0KSBwYWQuY2xhc3NMaXN0LmFkZCgnY29scy00Jyk7XG4gICAgZWxzZSBpZiAobWF4RGlnaXQgPT09IDYpIHBhZC5jbGFzc0xpc3QuYWRkKCdjb2xzLTYnKTtcbiAgICBlbHNlIGlmIChtYXhEaWdpdCA9PT0gOSkgcGFkLmNsYXNzTGlzdC5hZGQoJ2NvbHMtOScpO1xuICAgIGVsc2UgaWYgKG1heERpZ2l0ID09PSAxMikgcGFkLmNsYXNzTGlzdC5hZGQoJ2NvbHMtNi0ycm93Jyk7XG4gICAgZWxzZSBwYWQuY2xhc3NMaXN0LmFkZCgnY29scy04LTJyb3cnKTtcblxuICAgIGZvciAobGV0IGQgPSAxOyBkIDw9IG1heERpZ2l0OyBkKyspIHtcbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLnR5cGUgPSAnYnV0dG9uJztcbiAgICAgIGJ0bi5jbGFzc05hbWUgPSAnbnVtLWJ0bic7XG4gICAgICBidG4uZGF0YXNldC5kaWdpdCA9IFN0cmluZyhkKTtcbiAgICAgIGJ0bi5pbm5lckhUTUwgPSBgPHNwYW4+JHtkaWdpdFRvU3ltYm9sKGQpfTwvc3Bhbj48c3BhbiBjbGFzcz1cIm51bS1yZW1cIiBpZD1cIm51bS1yZW0tJHtkfVwiPjwvc3Bhbj5gO1xuICAgICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICAgIHRoaXMuZW50ZXJEaWdpdChkKTtcbiAgICAgIH0pO1xuICAgICAgcGFkLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgfVxuICAgIHRoaXMudXBkYXRlTnVtcGFkQ291bnRzKCk7XG4gIH1cblxuICBwcml2YXRlIHVwZGF0ZU51bXBhZENvdW50cygpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgY29uc3QgeyByb3dzLCBjb2xzLCBtYXhEaWdpdCB9ID0gdGhpcy5wdXp6bGU7XG4gICAgY29uc3QgdG90YWxOZWVkZWQgPSBuZXcgSW50MzJBcnJheShtYXhEaWdpdCArIDEpO1xuICAgIGNvbnN0IHBsYWNlZCA9IG5ldyBJbnQzMkFycmF5KG1heERpZ2l0ICsgMSk7XG5cbiAgICBmb3IgKGxldCByID0gMDsgciA8IHJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBjb2xzOyBjKyspIHtcbiAgICAgICAgaWYgKCFpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpKSBjb250aW51ZTtcbiAgICAgICAgY29uc3Qgc29sID0gdGhpcy5wdXp6bGUuc29sdXRpb25bcl1bY107XG4gICAgICAgIGlmIChzb2wgPj0gMSAmJiBzb2wgPD0gbWF4RGlnaXQpIHRvdGFsTmVlZGVkW3NvbF0rKztcbiAgICAgICAgY29uc3QgdiA9IHRoaXMudmFsdWVzW3JdW2NdO1xuICAgICAgICBpZiAodiA+PSAxICYmIHYgPD0gbWF4RGlnaXQgJiYgIXRoaXMud3JvbmdNYXNrW3JdW2NdKSB7XG4gICAgICAgICAgcGxhY2VkW3ZdKys7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICBjb25zdCBwYWQgPSBieUlkKCdudW1wYWQnKTtcbiAgICBmb3IgKGxldCBkID0gMTsgZCA8PSBtYXhEaWdpdDsgZCsrKSB7XG4gICAgICBjb25zdCByZW0gPSBNYXRoLm1heCgwLCB0b3RhbE5lZWRlZFtkXSAtIHBsYWNlZFtkXSk7XG4gICAgICBjb25zdCBidG4gPSBwYWQucXVlcnlTZWxlY3RvcjxIVE1MQnV0dG9uRWxlbWVudD4oYFtkYXRhLWRpZ2l0PVwiJHtkfVwiXWApO1xuICAgICAgaWYgKCFidG4pIGNvbnRpbnVlO1xuICAgICAgYnRuLmNsYXNzTGlzdC50b2dnbGUoJ2NvbXBsZXRlZCcsIHJlbSA9PT0gMCk7XG4gICAgICBjb25zdCByZW1FbCA9IGJ0bi5xdWVyeVNlbGVjdG9yPEhUTUxFbGVtZW50PignLm51bS1yZW0nKTtcbiAgICAgIGlmIChyZW1FbCkgcmVtRWwudGV4dENvbnRlbnQgPSByZW0gPiAwID8gU3RyaW5nKHJlbSkgOiAnJztcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHN5bmNWYXJpYW50TGVnZW5kKCk6IHZvaWQge1xuICAgIGNvbnN0IGVsID0gYnlJZCgndmFyaWFudC1sZWdlbmQnKTtcbiAgICBjb25zdCB6b29tQmFyID0gYnlJZCgnem9vbS1iYXInKTtcbiAgICBpZiAoIXRoaXMucHV6emxlKSB7XG4gICAgICBlbC5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIHpvb21CYXIuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgaXNTYW11cmFpID0gdGhpcy5wdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknO1xuICAgIHpvb21CYXIuY2xhc3NMaXN0LnRvZ2dsZSgnaGlkZGVuJywgIWlzU2FtdXJhaSk7XG4gICAgdGhpcy5zeW5jWm9vbUxhYmVsKHRoaXMuYm9hcmRDYW52YXMuZ2V0Wm9vbSgpKTtcblxuICAgIGNvbnN0IGxlZ2VuZEh0bWwgPSBnZXRCdW5kbGUodGhpcy5zZXR0aW5ncy5sYW5ndWFnZSkudmFyaWFudHNbdGhpcy5wdXp6bGUudmFyaWFudF0ubGVnZW5kSHRtbDtcbiAgICBpZiAoIWxlZ2VuZEh0bWwpIHtcbiAgICAgIGVsLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBlbC5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICBlbC5pbm5lckhUTUwgPSBsZWdlbmRIdG1sO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jWm9vbUxhYmVsKHo6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IGxhYmVsID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3pvb20tbGFiZWwnKTtcbiAgICBpZiAobGFiZWwpIGxhYmVsLnRleHRDb250ZW50ID0gYCR7TWF0aC5yb3VuZCh6ICogMTAwKX0lYDtcbiAgfVxuXG4gIHB1YmxpYyBzZWxlY3RDZWxsKHJvdzogbnVtYmVyLCBjb2w6IG51bWJlcik6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgdGhpcy5wYXVzZWQgfHwgdGhpcy5nYW1lT3ZlcikgcmV0dXJuO1xuICAgIGlmICghaXNBY3RpdmVDZWxsKHRoaXMucHV6emxlLCByb3csIGNvbCkpIHJldHVybjtcbiAgICB0aGlzLnNlbGVjdGVkUm93ID0gcm93O1xuICAgIHRoaXMuc2VsZWN0ZWRDb2wgPSBjb2w7XG4gICAgdGhpcy5hdWRpby5wbGF5KCd0YXAnKTtcbiAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICB9XG5cbiAgcHVibGljIGVudGVyRGlnaXQoZGlnaXQ6IG51bWJlcik6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgdGhpcy5wYXVzZWQgfHwgdGhpcy5nYW1lT3ZlcikgcmV0dXJuO1xuICAgIGlmIChkaWdpdCA8IDEgfHwgZGlnaXQgPiB0aGlzLnB1enpsZS5tYXhEaWdpdCkgcmV0dXJuO1xuICAgIGNvbnN0IHIgPSB0aGlzLnNlbGVjdGVkUm93O1xuICAgIGNvbnN0IGMgPSB0aGlzLnNlbGVjdGVkQ29sO1xuICAgIGlmICghaXNBY3RpdmVDZWxsKHRoaXMucHV6emxlLCByLCBjKSkgcmV0dXJuO1xuXG4gICAgaWYgKHRoaXMucHV6emxlLmdpdmVuc1tyXVtjXSA+IDApIHJldHVybjtcbiAgICBpZiAodGhpcy52YWx1ZXNbcl1bY10gPT09IHRoaXMucHV6emxlLnNvbHV0aW9uW3JdW2NdICYmICF0aGlzLndyb25nTWFza1tyXVtjXSkge1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IHByZXZWYWx1ZSA9IHRoaXMudmFsdWVzW3JdW2NdO1xuICAgIGNvbnN0IHByZXZOb3RlcyA9IEFycmF5LmZyb20odGhpcy5ub3Rlc1tyXVtjXSk7XG5cbiAgICBpZiAodGhpcy5ub3Rlc01vZGUpIHtcbiAgICAgIGlmIChwcmV2VmFsdWUgPiAwKSB7XG4gICAgICAgIHRoaXMudmFsdWVzW3JdW2NdID0gMDtcbiAgICAgICAgdGhpcy53cm9uZ01hc2tbcl1bY10gPSBmYWxzZTtcbiAgICAgIH1cbiAgICAgIGlmICh0aGlzLm5vdGVzW3JdW2NdLmhhcyhkaWdpdCkpIHtcbiAgICAgICAgdGhpcy5ub3Rlc1tyXVtjXS5kZWxldGUoZGlnaXQpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5ub3Rlc1tyXVtjXS5hZGQoZGlnaXQpO1xuICAgICAgfVxuICAgICAgdGhpcy5oaXN0b3J5LnB1c2goe1xuICAgICAgICByb3c6IHIsXG4gICAgICAgIGNvbDogYyxcbiAgICAgICAgcHJldlZhbHVlLFxuICAgICAgICBwcmV2Tm90ZXMsXG4gICAgICAgIG5ld1ZhbHVlOiAwLFxuICAgICAgICBuZXdOb3RlczogQXJyYXkuZnJvbSh0aGlzLm5vdGVzW3JdW2NdKSxcbiAgICAgICAgd2FzQ29ycmVjdDogZmFsc2UsXG4gICAgICAgIGNsZWFyZWRQZWVyTm90ZXM6IFtdLFxuICAgICAgfSk7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ25vdGUnKTtcbiAgICAgIHRoaXMuc3luY1BsYXlpbmdIVUQoKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCBpc0NvcnJlY3QgPSB0aGlzLnB1enpsZS5zb2x1dGlvbltyXVtjXSA9PT0gZGlnaXQ7XG4gICAgdGhpcy52YWx1ZXNbcl1bY10gPSBkaWdpdDtcbiAgICB0aGlzLm5vdGVzW3JdW2NdLmNsZWFyKCk7XG4gICAgdGhpcy53cm9uZ01hc2tbcl1bY10gPSAhaXNDb3JyZWN0O1xuXG4gICAgY29uc3QgY2xlYXJlZFBlZXJOb3RlczogQXJyYXk8eyByb3c6IG51bWJlcjsgY29sOiBudW1iZXI7IGRpZ2l0OiBudW1iZXIgfT4gPSBbXTtcblxuICAgIGlmIChpc0NvcnJlY3QpIHtcbiAgICAgIHRoaXMuZmlsbGVkQ291bnQgPSB0aGlzLmNvdW50Q29ycmVjdEZpbGxlZCgpO1xuICAgICAgY29uc3QgZGlmZk11bHQgPSBnZXREaWZmaWN1bHR5Q29uZmlnKHRoaXMucHV6emxlLmRpZmZpY3VsdHkpLm11bHRpcGxpZXI7XG4gICAgICB0aGlzLmxpdmVTY29yZSArPSAyMCAqIGRpZmZNdWx0O1xuXG4gICAgICBpZiAodGhpcy5zZXR0aW5ncy5hdXRvQ2xlYXJOb3Rlcykge1xuICAgICAgICB0aGlzLmNsZWFyUGVlck5vdGVzKHIsIGMsIGRpZ2l0LCBjbGVhcmVkUGVlck5vdGVzKTtcbiAgICAgIH1cblxuICAgICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyUHVsc2UociwgYywgJ3BsYWNlJyk7XG4gICAgICB0aGlzLmNoZWNrTmV3bHlDb21wbGV0ZWRVbml0cyhyLCBjLCBkaWZmTXVsdCk7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ3BsYWNlJyk7XG4gICAgICBuYXZpZ2F0b3IudmlicmF0ZT8uKDEyKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5taXN0YWtlcysrO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyUHVsc2UociwgYywgJ21pc3Rha2UnKTtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnbWlzdGFrZScpO1xuICAgICAgbmF2aWdhdG9yLnZpYnJhdGU/LihbMjAsIDMwLCAyMF0pO1xuICAgIH1cblxuICAgIHRoaXMuaGlzdG9yeS5wdXNoKHtcbiAgICAgIHJvdzogcixcbiAgICAgIGNvbDogYyxcbiAgICAgIHByZXZWYWx1ZSxcbiAgICAgIHByZXZOb3RlcyxcbiAgICAgIG5ld1ZhbHVlOiBkaWdpdCxcbiAgICAgIG5ld05vdGVzOiBbXSxcbiAgICAgIHdhc0NvcnJlY3Q6IGlzQ29ycmVjdCxcbiAgICAgIGNsZWFyZWRQZWVyTm90ZXMsXG4gICAgfSk7XG5cbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG5cbiAgICBpZiAoaXNDb3JyZWN0ICYmIHRoaXMuZmlsbGVkQ291bnQgPj0gdGhpcy5wdXp6bGUudG90YWxCbGFua3MpIHtcbiAgICAgIHRoaXMuaGFuZGxlVmljdG9yeSgpO1xuICAgIH0gZWxzZSBpZiAoIWlzQ29ycmVjdCAmJiB0aGlzLm1pc3Rha2VzID49IHRoaXMubWF4TWlzdGFrZXMpIHtcbiAgICAgIHRoaXMuaGFuZGxlTWlzdGFrZUxpbWl0KCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBjbGVhclBlZXJOb3RlcyhcbiAgICByOiBudW1iZXIsXG4gICAgYzogbnVtYmVyLFxuICAgIGRpZ2l0OiBudW1iZXIsXG4gICAgb3V0OiBBcnJheTx7IHJvdzogbnVtYmVyOyBjb2w6IG51bWJlcjsgZGlnaXQ6IG51bWJlciB9PlxuICApOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgZm9yIChjb25zdCBbcHIsIHBjXSBvZiBnZXRQZWVycyh0aGlzLnB1enpsZSwgciwgYykpIHtcbiAgICAgIGlmICh0aGlzLm5vdGVzW3ByXVtwY10uaGFzKGRpZ2l0KSkge1xuICAgICAgICB0aGlzLm5vdGVzW3ByXVtwY10uZGVsZXRlKGRpZ2l0KTtcbiAgICAgICAgb3V0LnB1c2goeyByb3c6IHByLCBjb2w6IHBjLCBkaWdpdCB9KTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGNoZWNrVW5pdENlbGxzKFxuICAgIGtleTogc3RyaW5nLFxuICAgIGNlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPixcbiAgICBib251czogbnVtYmVyXG4gICk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgdGhpcy5jb21wbGV0ZWRVbml0cy5oYXMoa2V5KSkgcmV0dXJuO1xuICAgIGZvciAoY29uc3QgW3JyLCBjY10gb2YgY2VsbHMpIHtcbiAgICAgIGlmICh0aGlzLnZhbHVlc1tycl1bY2NdICE9PSB0aGlzLnB1enpsZS5zb2x1dGlvbltycl1bY2NdKSByZXR1cm47XG4gICAgfVxuICAgIHRoaXMuY29tcGxldGVkVW5pdHMuYWRkKGtleSk7XG4gICAgdGhpcy5saXZlU2NvcmUgKz0gYm9udXM7XG4gICAgZm9yIChjb25zdCBbcnIsIGNjXSBvZiBjZWxscykge1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyUHVsc2UocnIsIGNjLCAndW5pdCcpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgY2hlY2tOZXdseUNvbXBsZXRlZFVuaXRzKHI6IG51bWJlciwgYzogbnVtYmVyLCBkaWZmTXVsdDogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIGNvbnN0IHsgdmFyaWFudCwgc2l6ZSwgYm94Um93cywgYm94Q29scyB9ID0gdGhpcy5wdXp6bGU7XG5cbiAgICBpZiAodmFyaWFudCA9PT0gJ2N1YmVuZXQnKSB7XG4gICAgICBmb3IgKGNvbnN0IGYgb2YgQ1VCRV9GQUNFUykge1xuICAgICAgICBpZiAociA+PSBmLnIwICYmIHIgPCBmLnIwICsgMyAmJiBjID49IGYuYzAgJiYgYyA8IGYuYzAgKyAzKSB7XG4gICAgICAgICAgY29uc3QgY2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICAgICAgZm9yIChsZXQgcnIgPSBmLnIwOyByciA8IGYucjAgKyAzOyBycisrKSB7XG4gICAgICAgICAgICBmb3IgKGxldCBjYyA9IGYuYzA7IGNjIDwgZi5jMCArIDM7IGNjKyspIGNlbGxzLnB1c2goW3JyLCBjY10pO1xuICAgICAgICAgIH1cbiAgICAgICAgICB0aGlzLmNoZWNrVW5pdENlbGxzKGBmYWNlLSR7Zi5pZH1gLCBjZWxscywgNzAgKiBkaWZmTXVsdCk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBpZiAodmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgICBmb3IgKGNvbnN0IHNnIG9mIFNBTVVSQUlfU1VCR1JJRFMpIHtcbiAgICAgICAgaWYgKHIgPj0gc2cucjAgJiYgciA8IHNnLnIwICsgOSAmJiBjID49IHNnLmMwICYmIGMgPCBzZy5jMCArIDkpIHtcbiAgICAgICAgICBjb25zdCByb3dDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgICAgICBjb25zdCBjb2xDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDk7IGkrKykge1xuICAgICAgICAgICAgcm93Q2VsbHMucHVzaChbciwgc2cuYzAgKyBpXSk7XG4gICAgICAgICAgICBjb2xDZWxscy5wdXNoKFtzZy5yMCArIGksIGNdKTtcbiAgICAgICAgICB9XG4gICAgICAgICAgdGhpcy5jaGVja1VuaXRDZWxscyhgcyR7c2cuaWR9LXIke3J9YCwgcm93Q2VsbHMsIDUwICogZGlmZk11bHQpO1xuICAgICAgICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYHMke3NnLmlkfS1jJHtjfWAsIGNvbENlbGxzLCA1MCAqIGRpZmZNdWx0KTtcblxuICAgICAgICAgIGNvbnN0IGJyMCA9IHNnLnIwICsgTWF0aC5mbG9vcigociAtIHNnLnIwKSAvIDMpICogMztcbiAgICAgICAgICBjb25zdCBiYzAgPSBzZy5jMCArIE1hdGguZmxvb3IoKGMgLSBzZy5jMCkgLyAzKSAqIDM7XG4gICAgICAgICAgY29uc3QgYm94Q2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICAgICAgZm9yIChsZXQgcnIgPSBicjA7IHJyIDwgYnIwICsgMzsgcnIrKykge1xuICAgICAgICAgICAgZm9yIChsZXQgY2MgPSBiYzA7IGNjIDwgYmMwICsgMzsgY2MrKykgYm94Q2VsbHMucHVzaChbcnIsIGNjXSk7XG4gICAgICAgICAgfVxuICAgICAgICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYHMtYm94LSR7YnIwfS0ke2JjMH1gLCBib3hDZWxscywgNjAgKiBkaWZmTXVsdCk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICAvLyBTdGFuZGFyZCByZWN0YW5ndWxhci9zcXVhcmUgdmFyaWFudHNcbiAgICBjb25zdCByb3dDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICBjb25zdCBjb2xDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHNpemU7IGkrKykge1xuICAgICAgcm93Q2VsbHMucHVzaChbciwgaV0pO1xuICAgICAgY29sQ2VsbHMucHVzaChbaSwgY10pO1xuICAgIH1cbiAgICB0aGlzLmNoZWNrVW5pdENlbGxzKGByLSR7cn1gLCByb3dDZWxscywgNTAgKiBkaWZmTXVsdCk7XG4gICAgdGhpcy5jaGVja1VuaXRDZWxscyhgYy0ke2N9YCwgY29sQ2VsbHMsIDUwICogZGlmZk11bHQpO1xuXG4gICAgaWYgKHZhcmlhbnQgPT09ICdqaWdzYXcnICYmIHRoaXMucHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgY29uc3QgcmVnID0gdGhpcy5wdXp6bGUucmVnaW9uTWFwW3JdW2NdO1xuICAgICAgY29uc3QgcmVnQ2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICBmb3IgKGxldCByciA9IDA7IHJyIDwgc2l6ZTsgcnIrKykge1xuICAgICAgICBmb3IgKGxldCBjYyA9IDA7IGNjIDwgc2l6ZTsgY2MrKykge1xuICAgICAgICAgIGlmICh0aGlzLnB1enpsZS5yZWdpb25NYXBbcnJdW2NjXSA9PT0gcmVnKSByZWdDZWxscy5wdXNoKFtyciwgY2NdKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgdGhpcy5jaGVja1VuaXRDZWxscyhgcmVnLSR7cmVnfWAsIHJlZ0NlbGxzLCA2MCAqIGRpZmZNdWx0KTtcbiAgICB9IGVsc2Uge1xuICAgICAgY29uc3QgYnIgPSBNYXRoLmZsb29yKHIgLyBib3hSb3dzKTtcbiAgICAgIGNvbnN0IGJjID0gTWF0aC5mbG9vcihjIC8gYm94Q29scyk7XG4gICAgICBjb25zdCBib3hDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgIGZvciAobGV0IHJyID0gYnIgKiBib3hSb3dzOyByciA8IChiciArIDEpICogYm94Um93czsgcnIrKykge1xuICAgICAgICBmb3IgKGxldCBjYyA9IGJjICogYm94Q29sczsgY2MgPCAoYmMgKyAxKSAqIGJveENvbHM7IGNjKyspIHtcbiAgICAgICAgICBib3hDZWxscy5wdXNoKFtyciwgY2NdKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgdGhpcy5jaGVja1VuaXRDZWxscyhgYi0ke2JyfS0ke2JjfWAsIGJveENlbGxzLCA2MCAqIGRpZmZNdWx0KTtcbiAgICB9XG5cbiAgICBpZiAodmFyaWFudCA9PT0gJ3dpbmRvdycpIHtcbiAgICAgIGNvbnN0IHdJZHggPSBnZXRXaW5kb3dJbmRleChyLCBjKTtcbiAgICAgIGlmICh3SWR4ICE9PSAtMSkge1xuICAgICAgICBjb25zdCB3ID0gV0lORE9XX0JPWEVTW3dJZHhdO1xuICAgICAgICBjb25zdCB3Q2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICAgIGZvciAobGV0IHJyID0gdy5yMDsgcnIgPCB3LnIwICsgMzsgcnIrKykge1xuICAgICAgICAgIGZvciAobGV0IGNjID0gdy5jMDsgY2MgPCB3LmMwICsgMzsgY2MrKykgd0NlbGxzLnB1c2goW3JyLCBjY10pO1xuICAgICAgICB9XG4gICAgICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYHdpbi0ke3dJZHh9YCwgd0NlbGxzLCA3MCAqIGRpZmZNdWx0KTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGNvdW50Q29ycmVjdEZpbGxlZCgpOiBudW1iZXIge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybiAwO1xuICAgIGxldCBjb3VudCA9IDA7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCB0aGlzLnB1enpsZS5yb3dzOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgdGhpcy5wdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgIGlmIChcbiAgICAgICAgICBpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpICYmXG4gICAgICAgICAgdGhpcy5wdXp6bGUuZ2l2ZW5zW3JdW2NdID09PSAwICYmXG4gICAgICAgICAgdGhpcy52YWx1ZXNbcl1bY10gPT09IHRoaXMucHV6emxlLnNvbHV0aW9uW3JdW2NdICYmXG4gICAgICAgICAgIXRoaXMud3JvbmdNYXNrW3JdW2NdXG4gICAgICAgICkge1xuICAgICAgICAgIGNvdW50Kys7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIGNvdW50O1xuICB9XG5cbiAgcHJpdmF0ZSB1bmRvTW92ZSgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlIHx8IHRoaXMucGF1c2VkIHx8IHRoaXMuZ2FtZU92ZXIpIHJldHVybjtcbiAgICBjb25zdCBsYXN0ID0gdGhpcy5oaXN0b3J5LnBvcCgpO1xuICAgIGlmICghbGFzdCkgcmV0dXJuO1xuXG4gICAgdGhpcy52YWx1ZXNbbGFzdC5yb3ddW2xhc3QuY29sXSA9IGxhc3QucHJldlZhbHVlO1xuICAgIHRoaXMubm90ZXNbbGFzdC5yb3ddW2xhc3QuY29sXSA9IG5ldyBTZXQobGFzdC5wcmV2Tm90ZXMpO1xuICAgIHRoaXMud3JvbmdNYXNrW2xhc3Qucm93XVtsYXN0LmNvbF0gPVxuICAgICAgbGFzdC5wcmV2VmFsdWUgPiAwICYmIGxhc3QucHJldlZhbHVlICE9PSB0aGlzLnB1enpsZS5zb2x1dGlvbltsYXN0LnJvd11bbGFzdC5jb2xdO1xuXG4gICAgZm9yIChjb25zdCBpdGVtIG9mIGxhc3QuY2xlYXJlZFBlZXJOb3Rlcykge1xuICAgICAgdGhpcy5ub3Rlc1tpdGVtLnJvd11baXRlbS5jb2xdLmFkZChpdGVtLmRpZ2l0KTtcbiAgICB9XG5cbiAgICB0aGlzLnNlbGVjdGVkUm93ID0gbGFzdC5yb3c7XG4gICAgdGhpcy5zZWxlY3RlZENvbCA9IGxhc3QuY29sO1xuICAgIHRoaXMuZmlsbGVkQ291bnQgPSB0aGlzLmNvdW50Q29ycmVjdEZpbGxlZCgpO1xuICAgIHRoaXMuYXVkaW8ucGxheSgnZXJhc2UnKTtcbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG4gIH1cblxuICBwcml2YXRlIGVyYXNlU2VsZWN0ZWQoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSB8fCB0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG4gICAgY29uc3QgciA9IHRoaXMuc2VsZWN0ZWRSb3c7XG4gICAgY29uc3QgYyA9IHRoaXMuc2VsZWN0ZWRDb2w7XG4gICAgaWYgKCFpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpIHx8IHRoaXMucHV6emxlLmdpdmVuc1tyXVtjXSA+IDApIHJldHVybjtcbiAgICBjb25zdCBwcmV2VmFsdWUgPSB0aGlzLnZhbHVlc1tyXVtjXTtcbiAgICBjb25zdCBwcmV2Tm90ZXMgPSBBcnJheS5mcm9tKHRoaXMubm90ZXNbcl1bY10pO1xuICAgIGlmIChwcmV2VmFsdWUgPT09IDAgJiYgcHJldk5vdGVzLmxlbmd0aCA9PT0gMCkgcmV0dXJuO1xuXG4gICAgdGhpcy52YWx1ZXNbcl1bY10gPSAwO1xuICAgIHRoaXMud3JvbmdNYXNrW3JdW2NdID0gZmFsc2U7XG4gICAgdGhpcy5ub3Rlc1tyXVtjXS5jbGVhcigpO1xuICAgIHRoaXMuaGlzdG9yeS5wdXNoKHtcbiAgICAgIHJvdzogcixcbiAgICAgIGNvbDogYyxcbiAgICAgIHByZXZWYWx1ZSxcbiAgICAgIHByZXZOb3RlcyxcbiAgICAgIG5ld1ZhbHVlOiAwLFxuICAgICAgbmV3Tm90ZXM6IFtdLFxuICAgICAgd2FzQ29ycmVjdDogZmFsc2UsXG4gICAgICBjbGVhcmVkUGVlck5vdGVzOiBbXSxcbiAgICB9KTtcbiAgICB0aGlzLmZpbGxlZENvdW50ID0gdGhpcy5jb3VudENvcnJlY3RGaWxsZWQoKTtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ2VyYXNlJyk7XG4gICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICB9XG5cbiAgcHJpdmF0ZSB0b2dnbGVOb3Rlc01vZGUoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMucGF1c2VkIHx8IHRoaXMuZ2FtZU92ZXIpIHJldHVybjtcbiAgICB0aGlzLm5vdGVzTW9kZSA9ICF0aGlzLm5vdGVzTW9kZTtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgIHRoaXMuc3luY05vdGVzQnV0dG9uKCk7XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgc3luY05vdGVzQnV0dG9uKCk6IHZvaWQge1xuICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUodGhpcy5zZXR0aW5ncy5sYW5ndWFnZSk7XG4gICAgY29uc3QgYnRuID0gYnlJZCgnYnRuLW5vdGVzJyk7XG4gICAgY29uc3QgYmFkZ2UgPSBieUlkKCdub3Rlcy1iYWRnZScpO1xuICAgIGJ0bi5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCB0aGlzLm5vdGVzTW9kZSk7XG4gICAgYnRuLnNldEF0dHJpYnV0ZSgnYXJpYS1wcmVzc2VkJywgU3RyaW5nKHRoaXMubm90ZXNNb2RlKSk7XG4gICAgYmFkZ2UudGV4dENvbnRlbnQgPSB0aGlzLm5vdGVzTW9kZSA/IGIubm90ZXNPbiA6IGIubm90ZXNPZmY7XG4gIH1cblxuICBwcml2YXRlIHVzZUhpbnQoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSB8fCB0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG4gICAgaWYgKHRoaXMuaGludHNMZWZ0IDw9IDApIHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnbWlzdGFrZScpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGxldCB0YXJnZXRSID0gdGhpcy5zZWxlY3RlZFJvdztcbiAgICBsZXQgdGFyZ2V0QyA9IHRoaXMuc2VsZWN0ZWRDb2w7XG4gICAgY29uc3QgaXNVbnNvbHZlZCA9IChyOiBudW1iZXIsIGM6IG51bWJlcikgPT5cbiAgICAgIGlzQWN0aXZlQ2VsbCh0aGlzLnB1enpsZSEsIHIsIGMpICYmXG4gICAgICB0aGlzLnB1enpsZSEuZ2l2ZW5zW3JdW2NdID09PSAwICYmXG4gICAgICAodGhpcy52YWx1ZXNbcl1bY10gIT09IHRoaXMucHV6emxlIS5zb2x1dGlvbltyXVtjXSB8fCB0aGlzLndyb25nTWFza1tyXVtjXSk7XG5cbiAgICBpZiAoIWlzVW5zb2x2ZWQodGFyZ2V0UiwgdGFyZ2V0QykpIHtcbiAgICAgIGxldCBmb3VuZCA9IGZhbHNlO1xuICAgICAgZm9yIChsZXQgciA9IDA7IHIgPCB0aGlzLnB1enpsZS5yb3dzICYmICFmb3VuZDsgcisrKSB7XG4gICAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgdGhpcy5wdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgICAgaWYgKGlzVW5zb2x2ZWQociwgYykpIHtcbiAgICAgICAgICAgIHRhcmdldFIgPSByO1xuICAgICAgICAgICAgdGFyZ2V0QyA9IGM7XG4gICAgICAgICAgICBmb3VuZCA9IHRydWU7XG4gICAgICAgICAgICBicmVhaztcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmICghZm91bmQpIHJldHVybjtcbiAgICB9XG5cbiAgICB0aGlzLmhpbnRzTGVmdC0tO1xuICAgIHRoaXMuaGludHNVc2VkKys7XG4gICAgdGhpcy5zZWxlY3RlZFJvdyA9IHRhcmdldFI7XG4gICAgdGhpcy5zZWxlY3RlZENvbCA9IHRhcmdldEM7XG4gICAgY29uc3QgY29ycmVjdERpZ2l0ID0gdGhpcy5wdXp6bGUuc29sdXRpb25bdGFyZ2V0Ul1bdGFyZ2V0Q107XG4gICAgdGhpcy52YWx1ZXNbdGFyZ2V0Ul1bdGFyZ2V0Q10gPSBjb3JyZWN0RGlnaXQ7XG4gICAgdGhpcy53cm9uZ01hc2tbdGFyZ2V0Ul1bdGFyZ2V0Q10gPSBmYWxzZTtcbiAgICB0aGlzLm5vdGVzW3RhcmdldFJdW3RhcmdldENdLmNsZWFyKCk7XG4gICAgaWYgKHRoaXMuc2V0dGluZ3MuYXV0b0NsZWFyTm90ZXMpIHtcbiAgICAgIHRoaXMuY2xlYXJQZWVyTm90ZXModGFyZ2V0UiwgdGFyZ2V0QywgY29ycmVjdERpZ2l0LCBbXSk7XG4gICAgfVxuXG4gICAgdGhpcy5maWxsZWRDb3VudCA9IHRoaXMuY291bnRDb3JyZWN0RmlsbGVkKCk7XG4gICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyUHVsc2UodGFyZ2V0UiwgdGFyZ2V0QywgJ2hpbnQnKTtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ2hpbnQnKTtcbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG5cbiAgICBpZiAodGhpcy5maWxsZWRDb3VudCA+PSB0aGlzLnB1enpsZS50b3RhbEJsYW5rcykge1xuICAgICAgdGhpcy5oYW5kbGVWaWN0b3J5KCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVWaWN0b3J5KCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICB0aGlzLndvbiA9IHRydWU7XG4gICAgdGhpcy5nYW1lT3ZlciA9IHRydWU7XG4gICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ2NvbXBsZXRlJyk7XG4gICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyVmljdG9yeUJ1cnN0KCk7XG5cbiAgICBjb25zdCBicmVha2Rvd24gPSBjb21wdXRlQ29tcGxldGlvblNjb3JlKHtcbiAgICAgIHZhcmlhbnQ6IHRoaXMucHV6emxlLnZhcmlhbnQsXG4gICAgICBzaXplOiB0aGlzLnB1enpsZS5zaXplLFxuICAgICAgZGlmZmljdWx0eTogdGhpcy5wdXp6bGUuZGlmZmljdWx0eSxcbiAgICAgIGVsYXBzZWRTZWNvbmRzOiB0aGlzLmVsYXBzZWRTZWNvbmRzLFxuICAgICAgbWlzdGFrZXM6IHRoaXMubWlzdGFrZXMsXG4gICAgICBoaW50c1VzZWQ6IHRoaXMuaGludHNVc2VkLFxuICAgICAgbGl2ZVNjb3JlOiB0aGlzLmxpdmVTY29yZSxcbiAgICB9KTtcbiAgICB0aGlzLmZpbmFsQnJlYWtkb3duID0gYnJlYWtkb3duO1xuICAgIHRoaXMubGl2ZVNjb3JlID0gYnJlYWtkb3duLnRvdGFsU2NvcmU7XG4gICAgaWYgKGJyZWFrZG93bi50b3RhbFNjb3JlID4gdGhpcy5iZXN0U2NvcmUpIHtcbiAgICAgIHRoaXMuYmVzdFNjb3JlID0gYnJlYWtkb3duLnRvdGFsU2NvcmU7XG4gICAgICB0aGlzLnN5bmNIb21lQmVzdCgpO1xuICAgIH1cblxuICAgIHRoaXMuc2hvd1Jlc3VsdE1vZGFsKHRydWUpO1xuICAgIHRoaXMuc3luY1BsYXlpbmdIVUQoKTtcbiAgfVxuXG4gIHByaXZhdGUgaGFuZGxlTWlzdGFrZUxpbWl0KCk6IHZvaWQge1xuICAgIHRoaXMud29uID0gZmFsc2U7XG4gICAgdGhpcy5nYW1lT3ZlciA9IHRydWU7XG4gICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICB0aGlzLnNob3dSZXN1bHRNb2RhbChmYWxzZSk7XG4gICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICB9XG5cbiAgcHJpdmF0ZSBzaG93UmVzdWx0TW9kYWwoaXNXaW46IGJvb2xlYW4pOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcbiAgICBjb25zdCBkTmFtZSA9IGIuZGlmZmljdWx0aWVzW3RoaXMucHV6emxlLmRpZmZpY3VsdHldLm5hbWU7XG5cbiAgICBjb25zdCBpY29uID0gYnlJZCgncmVzdWx0LWljb24nKTtcbiAgICBjb25zdCB0aXRsZSA9IGJ5SWQoJ3Jlc3VsdC10aXRsZScpO1xuICAgIGNvbnN0IHN1YnRpdGxlID0gYnlJZCgncmVzdWx0LXN1YnRpdGxlJyk7XG4gICAgY29uc3QgYnJlYWtkb3duRWwgPSBieUlkKCdyZXN1bHQtYnJlYWtkb3duJyk7XG4gICAgY29uc3Qgbmlja0JveCA9IGJ5SWQoJ25pY2tuYW1lLWJveCcpO1xuICAgIGNvbnN0IGNvbnRpbnVlQnRuID0gYnlJZCgnYnRuLXJlc3VsdC1jb250aW51ZScpO1xuICAgIGNvbnN0IHNhdmVTdGF0dXMgPSBieUlkKCdzYXZlLXNjb3JlLXN0YXR1cycpO1xuICAgIGNvbnN0IG5pY2tJbnB1dCA9IGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ2lucHV0LW5pY2tuYW1lJyk7XG4gICAgY29uc3Qgc2F2ZUJ0biA9IGJ5SWQ8SFRNTEJ1dHRvbkVsZW1lbnQ+KCdidG4tc2F2ZS1zY29yZScpO1xuXG4gICAgc3VidGl0bGUudGV4dENvbnRlbnQgPSBgJHtmb3JtYXRWYXJpYW50TW9kZVRhZyhsYW5nLCB0aGlzLnB1enpsZS52YXJpYW50LCB0aGlzLnB1enpsZS5zaXplKX0gXHUwMEI3ICR7ZE5hbWV9IFx1MDBCNyAke2Zvcm1hdFRpbWUodGhpcy5lbGFwc2VkU2Vjb25kcyl9YDtcblxuICAgIGlmIChpc1dpbiAmJiB0aGlzLmZpbmFsQnJlYWtkb3duKSB7XG4gICAgICBpY29uLnRleHRDb250ZW50ID0gJ1x1MjYwNSc7XG4gICAgICBpY29uLmNsYXNzTmFtZSA9ICdyZXN1bHQtaWNvbic7XG4gICAgICB0aXRsZS50ZXh0Q29udGVudCA9IGIucHV6emxlU29sdmVkO1xuICAgICAgY29uc3QgYmQgPSB0aGlzLmZpbmFsQnJlYWtkb3duO1xuICAgICAgYnJlYWtkb3duRWwuaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwic2NvcmUtbGluZVwiPjxzcGFuPiR7Yi5iYXNlUGxhY2VtZW50fTwvc3Bhbj48c3Ryb25nPiske2JkLmJhc2VQb2ludHMudG9Mb2NhbGVTdHJpbmcoKX08L3N0cm9uZz48L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2IudGltZUJvbnVzfTwvc3Bhbj48c3Ryb25nPiske2JkLnRpbWVCb251cy50b0xvY2FsZVN0cmluZygpfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwic2NvcmUtbGluZVwiPjxzcGFuPiR7Yi5hY2N1cmFjeUJvbnVzfTwvc3Bhbj48c3Ryb25nPiske2JkLmFjY3VyYWN5Qm9udXMudG9Mb2NhbGVTdHJpbmcoKX08L3N0cm9uZz48L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2IuZGlmZk11bHRpcGxpZXJ9PC9zcGFuPjxzdHJvbmc+XHUwMEQ3JHtiZC5kaWZmaWN1bHR5TXVsdGlwbGllcn08L3N0cm9uZz48L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmUgdG90YWxcIj48c3Bhbj4ke2IuZmluYWxTY29yZX08L3NwYW4+PHN0cm9uZz4ke2JkLnRvdGFsU2NvcmUudG9Mb2NhbGVTdHJpbmcoKX08L3N0cm9uZz48L2Rpdj5cbiAgICAgIGA7XG4gICAgICBuaWNrQm94LmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgICAgY29udGludWVCdG4uY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgICBuaWNrSW5wdXQudmFsdWUgPSB0aGlzLm5pY2tuYW1lO1xuICAgICAgc2F2ZUJ0bi5kaXNhYmxlZCA9IHRoaXMuc2NvcmVTYXZlZEZvclJ1bjtcbiAgICAgIHNhdmVCdG4udGV4dENvbnRlbnQgPSB0aGlzLnNjb3JlU2F2ZWRGb3JSdW4gPyBiLnNhdmVkIDogYi5zYXZlO1xuICAgICAgc2F2ZVN0YXR1cy5jbGFzc0xpc3QudG9nZ2xlKCdoaWRkZW4nLCAhdGhpcy5zY29yZVNhdmVkRm9yUnVuKTtcbiAgICB9IGVsc2Uge1xuICAgICAgaWNvbi50ZXh0Q29udGVudCA9ICchJztcbiAgICAgIGljb24uY2xhc3NOYW1lID0gJ3Jlc3VsdC1pY29uIGxvc3MnO1xuICAgICAgdGl0bGUudGV4dENvbnRlbnQgPSBiLm1pc3Rha2VMaW1pdDtcbiAgICAgIGJyZWFrZG93bkVsLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2IucHJvZ3Jlc3N9PC9zcGFuPjxzdHJvbmc+JHt0aGlzLmZpbGxlZENvdW50fS8ke3RoaXMucHV6emxlLnRvdGFsQmxhbmtzfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwic2NvcmUtbGluZVwiPjxzcGFuPiR7Yi5taXN0YWtlc308L3NwYW4+PHN0cm9uZz4ke3RoaXMubWlzdGFrZXN9LyR7dGhpcy5tYXhNaXN0YWtlc308L3N0cm9uZz48L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2Iuc2NvcmVTb0Zhcn08L3NwYW4+PHN0cm9uZz4ke3RoaXMubGl2ZVNjb3JlLnRvTG9jYWxlU3RyaW5nKCl9PC9zdHJvbmc+PC9kaXY+XG4gICAgICBgO1xuICAgICAgbmlja0JveC5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIGNvbnRpbnVlQnRuLmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgIH1cblxuICAgIHRoaXMubW9kYWxSZXN1bHQuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgaGFuZGxlU2F2ZVNjb3JlKCk6IFByb21pc2U8dm9pZD4ge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgIXRoaXMuZmluYWxCcmVha2Rvd24gfHwgdGhpcy5zY29yZVNhdmVkRm9yUnVuKSByZXR1cm47XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZSh0aGlzLnNldHRpbmdzLmxhbmd1YWdlKTtcbiAgICBjb25zdCBuaWNrSW5wdXQgPSBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCdpbnB1dC1uaWNrbmFtZScpO1xuICAgIGNvbnN0IHNhdmVCdG4gPSBieUlkPEhUTUxCdXR0b25FbGVtZW50PignYnRuLXNhdmUtc2NvcmUnKTtcbiAgICBjb25zdCBzYXZlU3RhdHVzID0gYnlJZCgnc2F2ZS1zY29yZS1zdGF0dXMnKTtcblxuICAgIGNvbnN0IGNsZWFuZWQgPSBzYW5pdGl6ZU5pY2tuYW1lKG5pY2tJbnB1dC52YWx1ZSk7XG4gICAgdGhpcy5uaWNrbmFtZSA9IGNsZWFuZWQ7XG4gICAgbmlja0lucHV0LnZhbHVlID0gY2xlYW5lZDtcbiAgICB0aGlzLnNjb3JlU2F2ZWRGb3JSdW4gPSB0cnVlO1xuICAgIHNhdmVCdG4uZGlzYWJsZWQgPSB0cnVlO1xuICAgIHNhdmVCdG4udGV4dENvbnRlbnQgPSBiLnNhdmVkO1xuICAgIHNhdmVTdGF0dXMuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgdGhpcy5hdWRpby5wbGF5KCdwbGFjZScpO1xuXG4gICAgYXdhaXQgc2F2ZU5pY2tuYW1lKGNsZWFuZWQpO1xuICAgIHRoaXMubGVhZGVyYm9hcmQgPSBhd2FpdCBhZGRMZWFkZXJib2FyZEVudHJ5KHtcbiAgICAgIG5pY2tuYW1lOiBjbGVhbmVkLFxuICAgICAgdmFyaWFudDogdGhpcy5wdXp6bGUudmFyaWFudCxcbiAgICAgIHNpemU6IHRoaXMucHV6emxlLnNpemUsXG4gICAgICBkaWZmaWN1bHR5OiB0aGlzLnB1enpsZS5kaWZmaWN1bHR5LFxuICAgICAgc2NvcmU6IHRoaXMuZmluYWxCcmVha2Rvd24udG90YWxTY29yZSxcbiAgICAgIHRpbWVTZWNvbmRzOiBNYXRoLnJvdW5kKHRoaXMuZWxhcHNlZFNlY29uZHMpLFxuICAgICAgbWlzdGFrZXM6IHRoaXMubWlzdGFrZXMsXG4gICAgfSk7XG4gICAgdGhpcy5iZXN0U2NvcmUgPSBNYXRoLm1heCh0aGlzLmJlc3RTY29yZSwgdGhpcy5maW5hbEJyZWFrZG93bi50b3RhbFNjb3JlKTtcbiAgICB0aGlzLnN5bmNIb21lQmVzdCgpO1xuICAgIHRoaXMucmVuZGVyTGVhZGVyYm9hcmQoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyTGVhZGVyYm9hcmQoKTogdm9pZCB7XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcbiAgICBjb25zdCBsaXN0RWwgPSBieUlkKCdsYi1saXN0Jyk7XG4gICAgY29uc3QgZmlsdGVyZWQgPSB0aGlzLmxlYWRlcmJvYXJkLmZpbHRlcigoZW50cnkpID0+IHtcbiAgICAgIGlmICh0aGlzLmxiRmlsdGVyVmFyaWFudCAhPT0gJ2FsbCcgJiYgZW50cnkudmFyaWFudCAhPT0gdGhpcy5sYkZpbHRlclZhcmlhbnQpIHtcbiAgICAgICAgcmV0dXJuIGZhbHNlO1xuICAgICAgfVxuICAgICAgaWYgKHRoaXMubGJGaWx0ZXJEaWZmICE9PSAnYWxsJyAmJiBlbnRyeS5kaWZmaWN1bHR5ICE9PSB0aGlzLmxiRmlsdGVyRGlmZikge1xuICAgICAgICByZXR1cm4gZmFsc2U7XG4gICAgICB9XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9KTtcblxuICAgIGxpc3RFbC5pbm5lckhUTUwgPSAnJztcbiAgICBpZiAoZmlsdGVyZWQubGVuZ3RoID09PSAwKSB7XG4gICAgICBsaXN0RWwuaW5uZXJIVE1MID0gYDxkaXYgY2xhc3M9XCJsYi1lbXB0eVwiPiR7Yi5sYkVtcHR5fTwvZGl2PmA7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgZmlsdGVyZWQuZm9yRWFjaCgoZW50cnksIGlkeCkgPT4ge1xuICAgICAgY29uc3Qgcm93ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICByb3cuY2xhc3NOYW1lID0gYGxiLXJvdyR7aWR4ID09PSAwID8gJyB0b3AtMScgOiAnJ31gO1xuICAgICAgY29uc3QgZE5hbWUgPSBiLmRpZmZpY3VsdGllc1tlbnRyeS5kaWZmaWN1bHR5XT8ubmFtZSA/PyBlbnRyeS5kaWZmaWN1bHR5O1xuICAgICAgY29uc3QgbW9kZVRhZyA9IGZvcm1hdFZhcmlhbnRNb2RlVGFnKGxhbmcsIGVudHJ5LnZhcmlhbnQsIGVudHJ5LnNpemUpO1xuICAgICAgcm93LmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cImxiLXJhbmtcIj4jJHtpZHggKyAxfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwibGItbWFpblwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi1uYW1lXCI+JHtlbnRyeS5uaWNrbmFtZX08L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwibGItdGFnc1wiPiR7bW9kZVRhZ30gXHUwMEI3ICR7ZE5hbWV9PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwibGItc2NvcmUtY29sXCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImxiLXNjb3JlXCI+JHtlbnRyeS5zY29yZS50b0xvY2FsZVN0cmluZygpfTwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi10aW1lXCI+JHtmb3JtYXRUaW1lKGVudHJ5LnRpbWVTZWNvbmRzKX08L2Rpdj5cbiAgICAgICAgPC9kaXY+XG4gICAgICBgO1xuICAgICAgbGlzdEVsLmFwcGVuZENoaWxkKHJvdyk7XG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIHRvZ2dsZVBhdXNlKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLmdhbWVPdmVyIHx8ICF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIGlmICh0aGlzLnBhdXNlZCkge1xuICAgICAgdGhpcy5yZXN1bWVHYW1lKCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMucGF1c2VHYW1lKCk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHBhdXNlR2FtZSgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlIHx8IHRoaXMuZ2FtZU92ZXIpIHJldHVybjtcbiAgICB0aGlzLnBhdXNlZCA9IHRydWU7XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgZE5hbWUgPSBnZXRCdW5kbGUobGFuZykuZGlmZmljdWx0aWVzW3RoaXMucHV6emxlLmRpZmZpY3VsdHldLm5hbWU7XG4gICAgYnlJZCgncGF1c2Utc3VtbWFyeScpLnRleHRDb250ZW50ID0gYCR7Zm9ybWF0VmFyaWFudE1vZGVUYWcobGFuZywgdGhpcy5wdXp6bGUudmFyaWFudCwgdGhpcy5wdXp6bGUuc2l6ZSl9IFx1MDBCNyAke2ROYW1lfWA7XG4gICAgdGhpcy5tb2RhbFBhdXNlLmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwdWJsaWMgcmVzdW1lR2FtZSgpOiB2b2lkIHtcbiAgICB0aGlzLnBhdXNlZCA9IGZhbHNlO1xuICAgIHRoaXMubW9kYWxQYXVzZS5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBvcGVuU2V0dGluZ3MoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuY3VycmVudFNjcmVlbiA9PT0gJ3BsYXlpbmcnICYmICF0aGlzLmdhbWVPdmVyKSB7XG4gICAgICB0aGlzLnBhdXNlZCA9IHRydWU7XG4gICAgfVxuICAgIHRoaXMuc3luY1NldHRpbmdzVUkoKTtcbiAgICB0aGlzLm1vZGFsU2V0dGluZ3MuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gIH1cblxuICBwcml2YXRlIGNsb3NlQWxsTW9kYWxzKCk6IHZvaWQge1xuICAgIHRoaXMubW9kYWxQYXVzZS5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB0aGlzLm1vZGFsU2V0dGluZ3MuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgdGhpcy5tb2RhbFJlc3VsdC5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgfVxuXG4gIHByaXZhdGUgc3luY1NldHRpbmdzVUkoKTogdm9pZCB7XG4gICAgYnlJZDxIVE1MSW5wdXRFbGVtZW50PigndG9nZ2xlLW11c2ljJykuY2hlY2tlZCA9IHRoaXMuc2V0dGluZ3MubXVzaWNFbmFibGVkO1xuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ3RvZ2dsZS1zZngnKS5jaGVja2VkID0gdGhpcy5zZXR0aW5ncy5zZnhFbmFibGVkO1xuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ3RvZ2dsZS1hdXRvY2xlYXInKS5jaGVja2VkID0gdGhpcy5zZXR0aW5ncy5hdXRvQ2xlYXJOb3RlcztcbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCd0b2dnbGUtaGlnaGxpZ2h0JykuY2hlY2tlZCA9IHRoaXMuc2V0dGluZ3MuaGlnaGxpZ2h0U2FtZURpZ2l0cztcbiAgICBieUlkKCdidG4tbGFuZy1lbicpLmNsYXNzTGlzdC50b2dnbGUoJ2FjdGl2ZScsIHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UgPT09ICdlbicpO1xuICAgIGJ5SWQoJ2J0bi1sYW5nLXpoJykuY2xhc3NMaXN0LnRvZ2dsZSgnYWN0aXZlJywgdGhpcy5zZXR0aW5ncy5sYW5ndWFnZSA9PT0gJ3poJyk7XG4gICAgY29uc3QgaG9tZVNvdW5kID0gYnlJZCgnYnRuLWhvbWUtc291bmQnKTtcbiAgICBob21lU291bmQuY2xhc3NMaXN0LnRvZ2dsZShcbiAgICAgICdtdXRlZCcsXG4gICAgICAhdGhpcy5zZXR0aW5ncy5tdXNpY0VuYWJsZWQgJiYgIXRoaXMuc2V0dGluZ3Muc2Z4RW5hYmxlZFxuICAgICk7XG4gIH1cblxuICBwcml2YXRlIHN5bmNIb21lQmVzdCgpOiB2b2lkIHtcbiAgICBjb25zdCBiID0gZ2V0QnVuZGxlKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UpO1xuICAgIGJ5SWQoJ2hvbWUtYmVzdC1jaGlwJykudGV4dENvbnRlbnQgPSBgJHtiLmJlc3RQcmVmaXh9ICR7dGhpcy5iZXN0U2NvcmUudG9Mb2NhbGVTdHJpbmcoKX1gO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jUGxheWluZ0hVRCgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcblxuICAgIGJ5SWQoJ2h1ZC1wcm9ncmVzcycpLnRleHRDb250ZW50ID0gYCR7dGhpcy5maWxsZWRDb3VudH0vJHt0aGlzLnB1enpsZS50b3RhbEJsYW5rc31gO1xuICAgIGJ5SWQoJ2h1ZC10aW1lcicpLnRleHRDb250ZW50ID0gZm9ybWF0VGltZSh0aGlzLmVsYXBzZWRTZWNvbmRzKTtcbiAgICBieUlkKCdodWQtYmVzdCcpLnRleHRDb250ZW50ID0gdGhpcy5iZXN0U2NvcmUudG9Mb2NhbGVTdHJpbmcoKTtcbiAgICBieUlkKCdodWQtdmFyaWFudC1sYWJlbCcpLnRleHRDb250ZW50ID0gZm9ybWF0VmFyaWFudE1vZGVUYWcoXG4gICAgICBsYW5nLFxuICAgICAgdGhpcy5wdXp6bGUudmFyaWFudCxcbiAgICAgIHRoaXMucHV6emxlLnNpemVcbiAgICApO1xuICAgIGJ5SWQoJ2h1ZC1kaWZmJykudGV4dENvbnRlbnQgPSBiLmRpZmZpY3VsdGllc1t0aGlzLnB1enpsZS5kaWZmaWN1bHR5XS5uYW1lO1xuICAgIGJ5SWQoJ2h1ZC1zY29yZScpLnRleHRDb250ZW50ID0gdGhpcy5saXZlU2NvcmUudG9Mb2NhbGVTdHJpbmcoKTtcblxuICAgIGNvbnN0IG1FbCA9IGJ5SWQoJ2h1ZC1taXN0YWtlcycpO1xuICAgIG1FbC50ZXh0Q29udGVudCA9IGAke3RoaXMubWlzdGFrZXN9LyR7dGhpcy5tYXhNaXN0YWtlc31gO1xuICAgIG1FbC5jbGFzc0xpc3QudG9nZ2xlKCdkYW5nZXInLCB0aGlzLm1pc3Rha2VzID4gMCk7XG5cbiAgICBieUlkKCdoaW50LWJhZGdlJykudGV4dENvbnRlbnQgPSBTdHJpbmcodGhpcy5oaW50c0xlZnQpO1xuICAgIHRoaXMudXBkYXRlTnVtcGFkQ291bnRzKCk7XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgbW92ZVNlbGVjdGlvbihkcjogbnVtYmVyLCBkYzogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIGxldCByID0gdGhpcy5zZWxlY3RlZFJvdztcbiAgICBsZXQgYyA9IHRoaXMuc2VsZWN0ZWRDb2w7XG4gICAgY29uc3QgeyByb3dzLCBjb2xzIH0gPSB0aGlzLnB1enpsZTtcbiAgICBmb3IgKGxldCBzdGVwID0gMDsgc3RlcCA8IE1hdGgubWF4KHJvd3MsIGNvbHMpOyBzdGVwKyspIHtcbiAgICAgIHIgPSAociArIGRyICsgcm93cykgJSByb3dzO1xuICAgICAgYyA9IChjICsgZGMgKyBjb2xzKSAlIGNvbHM7XG4gICAgICBpZiAoaXNBY3RpdmVDZWxsKHRoaXMucHV6emxlLCByLCBjKSkge1xuICAgICAgICB0aGlzLnNlbGVjdENlbGwociwgYyk7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGhhbmRsZUtleURvd24oZXY6IEtleWJvYXJkRXZlbnQpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5jdXJyZW50U2NyZWVuICE9PSAncGxheWluZycgfHwgIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgaWYgKGRvY3VtZW50LmFjdGl2ZUVsZW1lbnQgJiYgZG9jdW1lbnQuYWN0aXZlRWxlbWVudC50YWdOYW1lID09PSAnSU5QVVQnKSB7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgaWYgKGV2LmtleSA9PT0gJ0VzY2FwZScgfHwgZXYua2V5ID09PSAncCcgfHwgZXYua2V5ID09PSAnUCcpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLnRvZ2dsZVBhdXNlKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGlmICh0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG5cbiAgICBpZiAoZXYua2V5ID09PSAnQXJyb3dVcCcgfHwgZXYua2V5ID09PSAndycgfHwgZXYua2V5ID09PSAnVycpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLm1vdmVTZWxlY3Rpb24oLTEsIDApO1xuICAgIH0gZWxzZSBpZiAoZXYua2V5ID09PSAnQXJyb3dEb3duJyB8fCBldi5rZXkgPT09ICdzJyB8fCBldi5rZXkgPT09ICdTJykge1xuICAgICAgZXYucHJldmVudERlZmF1bHQoKTtcbiAgICAgIHRoaXMubW92ZVNlbGVjdGlvbigxLCAwKTtcbiAgICB9IGVsc2UgaWYgKGV2LmtleSA9PT0gJ0Fycm93TGVmdCcgfHwgZXYua2V5ID09PSAnYScgfHwgZXYua2V5ID09PSAnQScpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLm1vdmVTZWxlY3Rpb24oMCwgLTEpO1xuICAgIH0gZWxzZSBpZiAoZXYua2V5ID09PSAnQXJyb3dSaWdodCcgfHwgZXYua2V5ID09PSAnZCcgfHwgZXYua2V5ID09PSAnRCcpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLm1vdmVTZWxlY3Rpb24oMCwgMSk7XG4gICAgfSBlbHNlIGlmIChldi5rZXkgPT09ICdCYWNrc3BhY2UnIHx8IGV2LmtleSA9PT0gJ0RlbGV0ZScgfHwgZXYua2V5ID09PSAnMCcpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLmVyYXNlU2VsZWN0ZWQoKTtcbiAgICB9IGVsc2UgaWYgKGV2LmtleSA9PT0gJ24nIHx8IGV2LmtleSA9PT0gJ04nKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy50b2dnbGVOb3Rlc01vZGUoKTtcbiAgICB9IGVsc2UgaWYgKGV2LmtleSA9PT0gJ3onIHx8IGV2LmtleSA9PT0gJ1onKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy51bmRvTW92ZSgpO1xuICAgIH0gZWxzZSBpZiAoZXYua2V5ID09PSAnaCcgfHwgZXYua2V5ID09PSAnSCcpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLnVzZUhpbnQoKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMucHV6emxlLnZhcmlhbnQgPT09ICdzYW11cmFpJyAmJiAoZXYua2V5ID09PSAnKycgfHwgZXYua2V5ID09PSAnPScpKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy56b29tSW4oKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMucHV6emxlLnZhcmlhbnQgPT09ICdzYW11cmFpJyAmJiBldi5rZXkgPT09ICctJykge1xuICAgICAgZXYucHJldmVudERlZmF1bHQoKTtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMuem9vbU91dCgpO1xuICAgIH0gZWxzZSB7XG4gICAgICBjb25zdCB1cHBlciA9IGV2LmtleS50b1VwcGVyQ2FzZSgpO1xuICAgICAgaWYgKHVwcGVyLmxlbmd0aCA9PT0gMSkge1xuICAgICAgICBjb25zdCBpZHggPSAnMTIzNDU2Nzg5QUJDREVGRycuaW5kZXhPZih1cHBlcik7XG4gICAgICAgIGlmIChpZHggPj0gMCAmJiBpZHggPCB0aGlzLnB1enpsZS5tYXhEaWdpdCkge1xuICAgICAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICAgICAgdGhpcy5lbnRlckRpZ2l0KGlkeCArIDEpO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBwb2xsSGFyZHdhcmVHYW1lcGFkKGR0OiBudW1iZXIpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5jdXJyZW50U2NyZWVuICE9PSAncGxheWluZycgfHwgIXRoaXMucHV6emxlIHx8IHRoaXMucGF1c2VkIHx8IHRoaXMuZ2FtZU92ZXIpIHtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgaWYgKCFuYXZpZ2F0b3IuZ2V0R2FtZXBhZHMpIHJldHVybjtcbiAgICB0aGlzLmdhbWVwYWRDb29sZG93biA9IE1hdGgubWF4KDAsIHRoaXMuZ2FtZXBhZENvb2xkb3duIC0gZHQpO1xuICAgIGlmICh0aGlzLmdhbWVwYWRDb29sZG93biA+IDApIHJldHVybjtcblxuICAgIGNvbnN0IHBhZHMgPSBuYXZpZ2F0b3IuZ2V0R2FtZXBhZHMoKTtcbiAgICBjb25zdCBncCA9IHBhZHNbMF07XG4gICAgaWYgKCFncCkgcmV0dXJuO1xuXG4gICAgY29uc3QgYXhYID0gZ3AuYXhlc1swXSA/PyAwO1xuICAgIGNvbnN0IGF4WSA9IGdwLmF4ZXNbMV0gPz8gMDtcbiAgICBjb25zdCB1cCA9IGdwLmJ1dHRvbnNbMTJdPy5wcmVzc2VkIHx8IGF4WSA8IC0wLjU7XG4gICAgY29uc3QgZG93biA9IGdwLmJ1dHRvbnNbMTNdPy5wcmVzc2VkIHx8IGF4WSA+IDAuNTtcbiAgICBjb25zdCBsZWZ0ID0gZ3AuYnV0dG9uc1sxNF0/LnByZXNzZWQgfHwgYXhYIDwgLTAuNTtcbiAgICBjb25zdCByaWdodCA9IGdwLmJ1dHRvbnNbMTVdPy5wcmVzc2VkIHx8IGF4WCA+IDAuNTtcblxuICAgIGlmICh1cCkge1xuICAgICAgdGhpcy5tb3ZlU2VsZWN0aW9uKC0xLCAwKTtcbiAgICAgIHRoaXMuZ2FtZXBhZENvb2xkb3duID0gMC4xNjtcbiAgICB9IGVsc2UgaWYgKGRvd24pIHtcbiAgICAgIHRoaXMubW92ZVNlbGVjdGlvbigxLCAwKTtcbiAgICAgIHRoaXMuZ2FtZXBhZENvb2xkb3duID0gMC4xNjtcbiAgICB9IGVsc2UgaWYgKGxlZnQpIHtcbiAgICAgIHRoaXMubW92ZVNlbGVjdGlvbigwLCAtMSk7XG4gICAgICB0aGlzLmdhbWVwYWRDb29sZG93biA9IDAuMTY7XG4gICAgfSBlbHNlIGlmIChyaWdodCkge1xuICAgICAgdGhpcy5tb3ZlU2VsZWN0aW9uKDAsIDEpO1xuICAgICAgdGhpcy5nYW1lcGFkQ29vbGRvd24gPSAwLjE2O1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVzaXplQm9hcmQoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuY3VycmVudFNjcmVlbiAhPT0gJ3BsYXlpbmcnKSByZXR1cm47XG4gICAgY29uc3QgcmVjdCA9IHRoaXMuYm9hcmRXcmFwLmdldEJvdW5kaW5nQ2xpZW50UmVjdCgpO1xuICAgIGlmIChyZWN0LndpZHRoIDw9IDAgfHwgcmVjdC5oZWlnaHQgPD0gMCkgcmV0dXJuO1xuXG4gICAgaWYgKHRoaXMucHV6emxlPy52YXJpYW50ID09PSAnY3ViZW5ldCcpIHtcbiAgICAgIC8vIDQ6MyByZWN0YW5ndWxhciBhc3BlY3QgZm9yIDl4MTIgdW5mb2xkZWQgY3ViZSBuZXRcbiAgICAgIGNvbnN0IG1heFcgPSBNYXRoLm1pbihyZWN0LndpZHRoLCA1ODApO1xuICAgICAgY29uc3QgbWF4SCA9IE1hdGgubWluKHJlY3QuaGVpZ2h0LCA0ODApO1xuICAgICAgY29uc3QgcmF0aW8gPSAxMyAvIDEwO1xuICAgICAgbGV0IHcgPSBtYXhXO1xuICAgICAgbGV0IGggPSBNYXRoLmZsb29yKHcgLyByYXRpbyk7XG4gICAgICBpZiAoaCA+IG1heEgpIHtcbiAgICAgICAgaCA9IG1heEg7XG4gICAgICAgIHcgPSBNYXRoLmZsb29yKGggKiByYXRpbyk7XG4gICAgICB9XG4gICAgICBpZiAodyA+PSAxODAgJiYgaCA+PSAxNTApIHtcbiAgICAgICAgdGhpcy5ib2FyZENhbnZhcy5yZXNpemUodywgaCk7XG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgdGFyZ2V0ID0gTWF0aC5mbG9vcihNYXRoLm1pbihyZWN0LndpZHRoLCByZWN0LmhlaWdodCwgNTYwKSk7XG4gICAgaWYgKHRhcmdldCA+PSAxODApIHtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMucmVzaXplKHRhcmdldCwgdGFyZ2V0KTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHN0ZXBTaW11bGF0aW9uKGR0OiBudW1iZXIpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5jdXJyZW50U2NyZWVuID09PSAncGxheWluZycgJiYgdGhpcy5wdXp6bGUpIHtcbiAgICAgIGlmICghdGhpcy5wYXVzZWQgJiYgIXRoaXMuZ2FtZU92ZXIpIHtcbiAgICAgICAgY29uc3QgcHJldlNlYyA9IE1hdGguZmxvb3IodGhpcy5lbGFwc2VkU2Vjb25kcyk7XG4gICAgICAgIHRoaXMuZWxhcHNlZFNlY29uZHMgKz0gZHQ7XG4gICAgICAgIGlmIChNYXRoLmZsb29yKHRoaXMuZWxhcHNlZFNlY29uZHMpICE9PSBwcmV2U2VjKSB7XG4gICAgICAgICAgYnlJZCgnaHVkLXRpbWVyJykudGV4dENvbnRlbnQgPSBmb3JtYXRUaW1lKHRoaXMuZWxhcHNlZFNlY29uZHMpO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICB0aGlzLnBvbGxIYXJkd2FyZUdhbWVwYWQoZHQpO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy51cGRhdGUoZHQpO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy5yZW5kZXIoe1xuICAgICAgICBwdXp6bGU6IHRoaXMucHV6emxlLFxuICAgICAgICB2YWx1ZXM6IHRoaXMudmFsdWVzLFxuICAgICAgICBub3RlczogdGhpcy5ub3RlcyxcbiAgICAgICAgd3JvbmdNYXNrOiB0aGlzLndyb25nTWFzayxcbiAgICAgICAgc2VsZWN0ZWRSb3c6IHRoaXMuc2VsZWN0ZWRSb3csXG4gICAgICAgIHNlbGVjdGVkQ29sOiB0aGlzLnNlbGVjdGVkQ29sLFxuICAgICAgICBoaWdobGlnaHRTYW1lRGlnaXRzOiB0aGlzLnNldHRpbmdzLmhpZ2hsaWdodFNhbWVEaWdpdHMsXG4gICAgICAgIHBhdXNlZDogdGhpcy5wYXVzZWQsXG4gICAgICAgIGxhbmd1YWdlOiB0aGlzLnNldHRpbmdzLmxhbmd1YWdlLFxuICAgICAgfSk7XG4gICAgfVxuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIHN0YXJ0TG9vcCgpOiB2b2lkIHtcbiAgICBjb25zdCB0aWNrID0gKHRzOiBudW1iZXIpID0+IHtcbiAgICAgIGlmICh0aGlzLmxhc3RUcyA9PT0gMCkgdGhpcy5sYXN0VHMgPSB0cztcbiAgICAgIGNvbnN0IGR0ID0gTWF0aC5taW4oMC4xLCBNYXRoLm1heCgwLCAodHMgLSB0aGlzLmxhc3RUcykgLyAxMDAwKSk7XG4gICAgICB0aGlzLmxhc3RUcyA9IHRzO1xuICAgICAgdGhpcy5zdGVwU2ltdWxhdGlvbihkdCk7XG4gICAgICB0aGlzLnJhZklkID0gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKHRpY2spO1xuICAgIH07XG4gICAgdGhpcy5yYWZJZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSh0aWNrKTtcbiAgfVxuXG4gIHByaXZhdGUgc29sdmVOZXh0Q2VsbCgpOiBib29sZWFuIHtcbiAgICBpZiAoIXRoaXMucHV6emxlIHx8IHRoaXMucGF1c2VkIHx8IHRoaXMuZ2FtZU92ZXIpIHJldHVybiBmYWxzZTtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IHRoaXMucHV6emxlLnJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCB0aGlzLnB1enpsZS5jb2xzOyBjKyspIHtcbiAgICAgICAgaWYgKFxuICAgICAgICAgIGlzQWN0aXZlQ2VsbCh0aGlzLnB1enpsZSwgciwgYykgJiZcbiAgICAgICAgICB0aGlzLnB1enpsZS5naXZlbnNbcl1bY10gPT09IDAgJiZcbiAgICAgICAgICAodGhpcy52YWx1ZXNbcl1bY10gIT09IHRoaXMucHV6emxlLnNvbHV0aW9uW3JdW2NdIHx8IHRoaXMud3JvbmdNYXNrW3JdW2NdKVxuICAgICAgICApIHtcbiAgICAgICAgICB0aGlzLnNlbGVjdGVkUm93ID0gcjtcbiAgICAgICAgICB0aGlzLnNlbGVjdGVkQ29sID0gYztcbiAgICAgICAgICB0aGlzLm5vdGVzTW9kZSA9IGZhbHNlO1xuICAgICAgICAgIHRoaXMuZW50ZXJEaWdpdCh0aGlzLnB1enpsZS5zb2x1dGlvbltyXVtjXSk7XG4gICAgICAgICAgcmV0dXJuIHRydWU7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgcHJpdmF0ZSByZWdpc3RlcldpbmRvd0hhbmRsZSgpOiB2b2lkIHtcbiAgICB3aW5kb3cuZ2FtZSA9IHtcbiAgICAgIHN0YXRlOiB7XG4gICAgICAgIHNjcmVlbjogJ3RpdGxlJyxcbiAgICAgICAgc3ViU2NyZWVuOiAndGl0bGUnLFxuICAgICAgICBsYW5ndWFnZTogdGhpcy5zZXR0aW5ncy5sYW5ndWFnZSxcbiAgICAgICAgc2NvcmU6IDAsXG4gICAgICAgIGxpdmVzOiAzLFxuICAgICAgICBtaXN0YWtlczogMCxcbiAgICAgICAgbWF4TWlzdGFrZXM6IDMsXG4gICAgICAgIHZhcmlhbnQ6ICdjbGFzc2ljJyxcbiAgICAgICAgc2l6ZTogOSxcbiAgICAgICAgZGlmZmljdWx0eTogJ2Vhc3knLFxuICAgICAgICBlbGFwc2VkU2Vjb25kczogMCxcbiAgICAgICAgZmlsbGVkQ291bnQ6IDAsXG4gICAgICAgIHRvdGFsQmxhbmtzOiAwLFxuICAgICAgICBoaW50c0xlZnQ6IDMsXG4gICAgICAgIG5vdGVzTW9kZTogZmFsc2UsXG4gICAgICAgIHBhdXNlZDogZmFsc2UsXG4gICAgICAgIHdvbjogZmFsc2UsXG4gICAgICAgIHBsYXllcjogeyByb3c6IDAsIGNvbDogMCB9LFxuICAgICAgfSxcbiAgICAgIHNpbTogKHNlY29uZHM6IG51bWJlcikgPT4ge1xuICAgICAgICBjb25zdCBzdGVwcyA9IE1hdGgubWF4KDEsIE1hdGgucm91bmQoc2Vjb25kcyAqIDYwKSk7XG4gICAgICAgIGNvbnN0IGR0ID0gc2Vjb25kcyAvIHN0ZXBzO1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHN0ZXBzOyBpKyspIHtcbiAgICAgICAgICB0aGlzLnN0ZXBTaW11bGF0aW9uKGR0KTtcbiAgICAgICAgfVxuICAgICAgfSxcbiAgICAgIHBhdXNlOiAoKSA9PiB0aGlzLnBhdXNlR2FtZSgpLFxuICAgICAgcmVzdW1lOiAoKSA9PiB0aGlzLnJlc3VtZUdhbWUoKSxcbiAgICAgIHNldExhbmd1YWdlOiAobGFuZzogTGFuZ3VhZ2UpID0+IHRoaXMuc2V0TGFuZ3VhZ2UobGFuZyksXG4gICAgICBzdGFydFF1aWNrR2FtZTogKHZhcmlhbnQgPSAnY2xhc3NpYycsIHNpemUgPSA5LCBkaWZmaWN1bHR5ID0gJ2Vhc3knKSA9PiB7XG4gICAgICAgIHRoaXMuc3RhcnROZXdHYW1lKHZhcmlhbnQsIHNpemUsIGRpZmZpY3VsdHkpO1xuICAgICAgfSxcbiAgICAgIHNlbGVjdENlbGw6IChyb3c6IG51bWJlciwgY29sOiBudW1iZXIpID0+IHRoaXMuc2VsZWN0Q2VsbChyb3csIGNvbCksXG4gICAgICBlbnRlckRpZ2l0OiAoZGlnaXQ6IG51bWJlcikgPT4gdGhpcy5lbnRlckRpZ2l0KGRpZ2l0KSxcbiAgICAgIHNvbHZlTmV4dENlbGw6ICgpID0+IHRoaXMuc29sdmVOZXh0Q2VsbCgpLFxuICAgIH07XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgc3luY1dpbmRvd1N0YXRlKCk6IHZvaWQge1xuICAgIGlmICghd2luZG93LmdhbWUpIHJldHVybjtcbiAgICBjb25zdCBzID0gd2luZG93LmdhbWUuc3RhdGU7XG4gICAgcy5zY3JlZW4gPVxuICAgICAgdGhpcy5jdXJyZW50U2NyZWVuID09PSAncGxheWluZydcbiAgICAgICAgPyB0aGlzLmdhbWVPdmVyXG4gICAgICAgICAgPyAnZ2FtZW92ZXInXG4gICAgICAgICAgOiAncGxheWluZydcbiAgICAgICAgOiAndGl0bGUnO1xuICAgIHMuc3ViU2NyZWVuID0gdGhpcy5jdXJyZW50U2NyZWVuO1xuICAgIHMubGFuZ3VhZ2UgPSB0aGlzLnNldHRpbmdzLmxhbmd1YWdlO1xuICAgIHMuc2NvcmUgPSB0aGlzLmxpdmVTY29yZTtcbiAgICBzLmxpdmVzID0gTWF0aC5tYXgoMCwgdGhpcy5tYXhNaXN0YWtlcyAtIHRoaXMubWlzdGFrZXMpO1xuICAgIHMubWlzdGFrZXMgPSB0aGlzLm1pc3Rha2VzO1xuICAgIHMubWF4TWlzdGFrZXMgPSB0aGlzLm1heE1pc3Rha2VzO1xuICAgIHMudmFyaWFudCA9IHRoaXMuc2VsZWN0ZWRWYXJpYW50O1xuICAgIHMuc2l6ZSA9IHRoaXMuc2VsZWN0ZWRTaXplO1xuICAgIHMuZGlmZmljdWx0eSA9IHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5O1xuICAgIHMuZWxhcHNlZFNlY29uZHMgPSBNYXRoLnJvdW5kKHRoaXMuZWxhcHNlZFNlY29uZHMgKiAxMDApIC8gMTAwO1xuICAgIHMuZmlsbGVkQ291bnQgPSB0aGlzLmZpbGxlZENvdW50O1xuICAgIHMudG90YWxCbGFua3MgPSB0aGlzLnB1enpsZT8udG90YWxCbGFua3MgPz8gMDtcbiAgICBzLmhpbnRzTGVmdCA9IHRoaXMuaGludHNMZWZ0O1xuICAgIHMubm90ZXNNb2RlID0gdGhpcy5ub3Rlc01vZGU7XG4gICAgcy5wYXVzZWQgPSB0aGlzLnBhdXNlZDtcbiAgICBzLndvbiA9IHRoaXMud29uO1xuICAgIHMucGxheWVyID0geyByb3c6IHRoaXMuc2VsZWN0ZWRSb3csIGNvbDogdGhpcy5zZWxlY3RlZENvbCB9O1xuICB9XG59XG5cbmRvY3VtZW50LmFkZEV2ZW50TGlzdGVuZXIoJ0RPTUNvbnRlbnRMb2FkZWQnLCAoKSA9PiB7XG4gIHZvaWQgZG9jdW1lbnQuZm9udHM/LnJlYWR5LnRoZW4oKCkgPT4ge1xuICAgIHdpbmRvdy5kaXNwYXRjaEV2ZW50KG5ldyBFdmVudCgncmVzaXplJykpO1xuICB9KTtcbiAgbmV3IFN1ZG9rdUFwcCgpO1xufSk7XG4iXSwKICAibWFwcGluZ3MiOiAiOztBQTREQSxNQUFNLDBCQUEwQjtBQUdoQyxNQUFNLG1CQUFtQixvQkFBSSxRQUEyQjtBQUV4RCxXQUFTLGdCQUE4QztBQUNyRCxXQUFRLFdBQStDO0FBQUEsRUFDekQ7QUFFQSxXQUFTLGdCQUNQLFNBQ0EsSUFDWTtBQUNaLFFBQUksaUJBQWlCLElBQUksT0FBTyxHQUFHO0FBQ2pDLGFBQU8sUUFBUSxPQUFPLElBQUksTUFBTSx3QkFBd0IsQ0FBQztBQUFBLElBQzNEO0FBQ0EsV0FBTyxJQUFJLFFBQVcsQ0FBQyxTQUFTLFdBQVc7QUFDekMsVUFBSSxVQUFVO0FBQ2QsWUFBTSxRQUFRLFdBQVcsTUFBTTtBQUM3QixZQUFJLFFBQVM7QUFDYixrQkFBVTtBQUNWLHlCQUFpQixJQUFJLE9BQU87QUFDNUIsZ0JBQVE7QUFBQSxVQUNOO0FBQUEsUUFDRjtBQUNBLGVBQU8sSUFBSSxNQUFNLHdCQUF3QixDQUFDO0FBQUEsTUFDNUMsR0FBRyx1QkFBdUI7QUFFMUIsY0FBUSxRQUFRLEVBQ2IsS0FBSyxFQUFFLEVBQ1A7QUFBQSxRQUNDLENBQUMsVUFBVTtBQUNULHVCQUFhLEtBQUs7QUFDbEIsY0FBSSxDQUFDLFNBQVM7QUFDWixzQkFBVTtBQUNWLG9CQUFRLEtBQUs7QUFBQSxVQUNmO0FBQUEsUUFDRjtBQUFBLFFBQ0EsQ0FBQyxRQUFRO0FBQ1AsdUJBQWEsS0FBSztBQUNsQixjQUFJLENBQUMsU0FBUztBQUNaLHNCQUFVO0FBQ1YsbUJBQU8sR0FBRztBQUFBLFVBQ1o7QUFBQSxRQUNGO0FBQUEsTUFDRjtBQUFBLElBQ0osQ0FBQztBQUFBLEVBQ0g7QUFFQSxXQUFTLGlCQUFvQixLQUFhLGNBQW9CO0FBQzVELFFBQUk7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O0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxJQUM1QjtBQUFBO0FBQUEsSUFFQTtBQUFBLE1BQ0UsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsSUFDNUI7QUFBQTtBQUFBLElBRUE7QUFBQSxNQUNFLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLElBQzVCO0FBQUEsRUFDRjs7O0FDeFNBLE1BQU0saUJBQWlCO0FBQUEsSUFDckI7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLEVBQ0Y7QUFFTyxNQUFNLGNBQU4sTUFBa0I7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LFdBQVcsS0FBSyxJQUFJO0FBQUEsUUFDNUUsRUFBRSxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxLQUFLLElBQUksTUFBTSxPQUFPLFdBQVcsS0FBSyxJQUFJO0FBQUE7QUFBQSxRQUU1RSxFQUFFLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLE1BQU0sSUFBSSxLQUFLLE9BQU8sV0FBVyxLQUFLLElBQUk7QUFBQSxRQUM1RSxFQUFFLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEtBQUssSUFBSSxNQUFNLE9BQU8sV0FBVyxLQUFLLElBQUk7QUFBQTtBQUFBLFFBRTVFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksS0FBSyxJQUFJLE1BQU0sT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBLFFBQzVFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLElBQUksSUFBSSxHQUFHLElBQUksTUFBTSxJQUFJLE1BQU0sT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBO0FBQUEsUUFFOUUsRUFBRSxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxNQUFNLElBQUksS0FBSyxPQUFPLFdBQVcsS0FBSyxJQUFJO0FBQUEsUUFDNUUsRUFBRSxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxLQUFLLElBQUksTUFBTSxPQUFPLFdBQVcsS0FBSyxJQUFJO0FBQUE7QUFBQSxRQUU1RSxFQUFFLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLE1BQU0sSUFBSSxLQUFLLE9BQU8sV0FBVyxLQUFLLElBQUk7QUFBQSxRQUM1RSxFQUFFLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEtBQUssSUFBSSxNQUFNLE9BQU8sV0FBVyxLQUFLLElBQUk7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
