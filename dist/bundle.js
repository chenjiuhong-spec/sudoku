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
      playerNameLabel: "Player Name",
      playerNamePlaceholder: "PLAYER 1",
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
      playerNameLabel: "\u73A9\u5BB6\u540D\u79F0",
      playerNamePlaceholder: "PLAYER 1",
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
  function formatAutoSaved(lang, nickname, isNewRecord) {
    if (lang === "zh") {
      return isNewRecord ? `\u5DF2\u81EA\u52A8\u4FDD\u5B58\u81F3\u6392\u884C\u699C \xB7 ${nickname}` : `\u6392\u884C\u699C\u5DF2\u4FDD\u7559\u66F4\u9AD8\u5206\u8BB0\u5F55 \xB7 ${nickname}`;
    }
    return isNewRecord ? `Auto-saved to Leaderboard as ${nickname}` : `Higher record kept on Leaderboard (${nickname})`;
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
  var KEY_PROGRESSION = "sudoku_progression_v1";
  var LOCAL_LANG_KEY = "sudoku_lang_v1";
  var LOCAL_PROGRESSION_KEY = "sudoku_progression_v1";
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
  var SEED_LEADERBOARD = [
    {
      id: "seed-expert",
      nickname: "GRANDMASTER",
      variant: "classic",
      size: 9,
      difficulty: "expert",
      score: 11680,
      timeSeconds: 495,
      mistakes: 0,
      createdAt: 1700000011e3,
      isSeed: true
    },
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
  var LOCAL_NICKNAME_KEY = "sudoku_nickname_v1";
  function readCachedNickname() {
    try {
      const val = window.localStorage.getItem(LOCAL_NICKNAME_KEY);
      if (typeof val === "string" && val.trim()) {
        return sanitizeNickname(val);
      }
    } catch {
    }
    return "PLAYER 1";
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
    if (typeof raw === "string" && raw.trim()) {
      const clean = sanitizeNickname(raw);
      writeCachedNickname(clean);
      return clean;
    }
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
    return cleaned || "PLAYER 1";
  }
  function makeLeaderboardDedupKey(entry) {
    return `${entry.nickname.trim().toLowerCase()}|${entry.variant}|${entry.size}|${entry.difficulty}`;
  }
  function isBetterLeaderboardEntry(candidate, existing) {
    if (candidate.score !== existing.score) {
      return candidate.score > existing.score;
    }
    if (candidate.timeSeconds !== existing.timeSeconds) {
      return candidate.timeSeconds < existing.timeSeconds;
    }
    return candidate.createdAt > existing.createdAt;
  }
  function deduplicateLeaderboard(entries) {
    const bestByKey = /* @__PURE__ */ new Map();
    for (const entry of entries) {
      const key = makeLeaderboardDedupKey(entry);
      const prev = bestByKey.get(key);
      if (!prev || isBetterLeaderboardEntry(entry, prev)) {
        bestByKey.set(key, entry);
      }
    }
    return Array.from(bestByKey.values()).sort(
      (a, b) => b.score - a.score || a.timeSeconds - b.timeSeconds
    );
  }
  async function loadLeaderboard() {
    const raw = await loadState(KEY_LEADERBOARD, null);
    if (!Array.isArray(raw) || raw.length === 0) {
      return SEED_LEADERBOARD.slice().sort((a, b) => b.score - a.score);
    }
    const valid = raw.filter(
      (e) => e && typeof e.nickname === "string" && Number.isFinite(e.score) && Number.isFinite(e.timeSeconds)
    );
    return deduplicateLeaderboard(valid).slice(0, 80);
  }
  async function addLeaderboardEntry(entry) {
    const list = await loadLeaderboard();
    const fullEntry = {
      ...entry,
      nickname: sanitizeNickname(entry.nickname),
      id: `run-${Date.now()}-${Math.floor(Math.random() * 1e4)}`,
      createdAt: Date.now()
    };
    const key = makeLeaderboardDedupKey(fullEntry);
    const existingIdx = list.findIndex((e) => makeLeaderboardDedupKey(e) === key);
    let isNewRecord = true;
    if (existingIdx >= 0) {
      if (isBetterLeaderboardEntry(fullEntry, list[existingIdx])) {
        list[existingIdx] = fullEntry;
        isNewRecord = true;
      } else {
        isNewRecord = false;
      }
    } else {
      list.push(fullEntry);
      isNewRecord = true;
    }
    const trimmed = deduplicateLeaderboard(list).slice(0, 80);
    await saveState(KEY_LEADERBOARD, trimmed);
    const topScore = trimmed.reduce((m, e) => Math.max(m, e.score), 0);
    await saveState(KEY_BEST_SCORE, topScore);
    return { entries: trimmed, isNewRecord };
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
    nickname = readCachedNickname();
    progression = readCachedProgression();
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
    lastSaveWasNewRecord = true;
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
      const [settings, lb, best, nick, prog] = await Promise.all([
        loadSettings(),
        loadLeaderboard(),
        loadBestScore(),
        loadNickname(),
        loadProgression()
      ]);
      this.settings = settings;
      this.leaderboard = lb;
      this.bestScore = best;
      this.nickname = nick;
      for (const [k, v] of Object.entries(prog)) {
        this.progression[k] = Math.max(this.progression[k] ?? 0, v);
      }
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
      byId("btn-home-settings").title = b.settings;
      byId("btn-home-settings").setAttribute("aria-label", b.settings);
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
      byId("lbl-set-player-name").textContent = b.playerNameLabel;
      byId("input-player-name").placeholder = b.playerNamePlaceholder;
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
      this.renderDifficultyCards();
    }
    startNewGame(variant, size, difficulty) {
      const vCfg = getVariantConfig(variant);
      this.selectedVariant = variant;
      this.selectedSize = vCfg.supportsSizes ? size : vCfg.defaultSize;
      this.selectedDifficulty = difficulty;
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
      this.lastSaveWasNewRecord = true;
      this.showResultModal(true);
      this.syncPlayingHUD();
      void this.autoSaveVictoryScore();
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
      const autosaveBanner = byId("autosave-banner");
      const autosaveText = byId("autosave-text");
      const continueBtn = byId("btn-result-continue");
      subtitle.textContent = `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} \xB7 ${dName} ${formatStageCompact(lang, this.puzzle.stage)} \xB7 ${formatTime(this.elapsedSeconds)}`;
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
        autosaveText.textContent = formatAutoSaved(
          lang,
          this.nickname,
          this.lastSaveWasNewRecord
        );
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
      const cleaned = sanitizeNickname(this.nickname);
      this.nickname = cleaned;
      const result = await addLeaderboardEntry({
        nickname: cleaned,
        variant: this.puzzle.variant,
        size: this.puzzle.size,
        difficulty: this.puzzle.difficulty,
        score: this.finalBreakdown.totalScore,
        timeSeconds: Math.round(this.elapsedSeconds),
        mistakes: this.mistakes
      });
      this.leaderboard = result.entries;
      this.lastSaveWasNewRecord = result.isNewRecord;
      this.bestScore = Math.max(this.bestScore, this.finalBreakdown.totalScore);
      this.syncHomeBest();
      this.renderLeaderboard();
      if (this.won && this.gameOver) {
        byId("autosave-text").textContent = formatAutoSaved(
          this.settings.language,
          this.nickname,
          this.lastSaveWasNewRecord
        );
      }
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
          puzzleStage: 1,
          difficultyRating: 0,
          elapsedSeconds: 0,
          filledCount: 0,
          totalBlanks: 0,
          hintsLeft: 3,
          notesMode: false,
          paused: false,
          won: false,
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
      s.puzzleStage = this.puzzle?.stage ?? 1;
      s.difficultyRating = this.puzzle?.difficultyRating ?? 0;
      s.elapsedSeconds = Math.round(this.elapsedSeconds * 100) / 100;
      s.filledCount = this.filledCount;
      s.totalBlanks = this.puzzle?.totalBlanks ?? 0;
      s.hintsLeft = this.hintsLeft;
      s.notesMode = this.notesMode;
      s.paused = this.paused;
      s.won = this.won;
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vLi4vb3B0L3BpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybS50cyIsICIuLi8uLi9vcHQvcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvLnRzIiwgIi4uL3NyYy9hdWRpby50cyIsICIuLi9zcmMvdHlwZXMudHMiLCAiLi4vc3JjL2kxOG4udHMiLCAiLi4vc3JjL3N1ZG9rdS9ydWxlcy50cyIsICIuLi9zcmMvYm9hcmRDYW52YXMudHMiLCAiLi4vc3JjL3N0b3JhZ2UudHMiLCAiLi4vc3JjL3N1ZG9rdS9nZW5lcmF0b3IudHMiLCAiLi4vc3JjL21haW4udHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8qKlxuICogQGZpbGVvdmVydmlldyBQbGF0Zm9ybSBzdG9yYWdlLCBhdXRvLXNhdmUsIGFuZCB0b3VjaC1nYW1lcGFkIGhlbHBlcnMgZm9yXG4gKiBQaWxsb3dmb3J0IFdlYiBnYW1lcy5cbiAqXG4gKiBXcmFwcyBgd2luZG93LnBpbGxvd2ZvcnQ/LnN0b3JhZ2VgICh3aXRoIGEgc2FmZSBgbG9jYWxTdG9yYWdlYCBmYWxsYmFjayBmb3JcbiAqIGxvY2FsIHBsYXl0ZXN0cyBhbmQgc3RhbmRhbG9uZSBwcmV2aWV3cykgYW5kIGB3aW5kb3cucGlsbG93Zm9ydD8uZ2FtZXBhZGBcbiAqIHNvIGdhbWVzIGRvIG5vdCBuZWVkIHRvIHJlLWltcGxlbWVudCBwZXJzaXN0ZW5jZSBwbHVtYmluZyBvciByZWFkIFNESyBgLmQudHNgXG4gKiBmaWxlcyBvbiBldmVyeSBidWlsZC5cbiAqL1xuXG4vKiogQSB0b3VjaC1nYW1lcGFkIGJ1dHRvbiBzcGVjIG1hdGNoaW5nIGBwaWxsb3dmb3J0L2dhbWVwYWQuZC50c2AuICovXG5leHBvcnQgdHlwZSBHYW1lcGFkQnV0dG9uID0gdHJ1ZSB8IHN0cmluZyB8IHtsYWJlbDogc3RyaW5nOyBrZXk6IHN0cmluZ307XG5cbi8qKiBUb3VjaC1nYW1lcGFkIGNvbnRyb2wgbGF5b3V0IG1hdGNoaW5nIGBwaWxsb3dmb3J0L2dhbWVwYWQuZC50c2AuICovXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVwYWRDb250cm9scyB7XG4gIGRwYWQ/OiB0cnVlIHwgJ2Fycm93cycgfCAnd2FzZCc7XG4gIGE/OiBHYW1lcGFkQnV0dG9uO1xuICBiPzogR2FtZXBhZEJ1dHRvbjtcbiAgeD86IEdhbWVwYWRCdXR0b247XG4gIHk/OiBHYW1lcGFkQnV0dG9uO1xuICBsb29rPzogKGR4OiBudW1iZXIsIGR5OiBudW1iZXIpID0+IHZvaWQ7XG4gIHpvb20/OiB0cnVlO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcmVnaXN0ZXJBdXRvU2F2ZSgpLCBtYXRjaGluZyBgcGlsbG93Zm9ydC9zdG9yYWdlLmQudHNgLiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdXRvU2F2ZU9wdGlvbnMge1xuICAvKiogUGVyaW9kaWMgc2F2ZSBpbnRlcnZhbCBpbiBtcyAoZGVmYXVsdCAxMDAwMCwgbWluIDEwMDA7IDAgZGlzYWJsZXMpLiAqL1xuICBpbnRlcnZhbE1zPzogbnVtYmVyO1xuICAvKiogV2hlbiBzZXQsIHBlcnNpc3RzIHRoZSBjYWxsYmFjaydzIHJldHVybiB2YWx1ZSB1bmRlciB0aGlzIHNpbmdsZSBrZXkuICovXG4gIGtleT86IHN0cmluZztcbn1cblxuLyoqIENhbGxiYWNrIHBhc3NlZCB0byByZWdpc3RlckF1dG9TYXZlKCkuICovXG5leHBvcnQgdHlwZSBBdXRvU2F2ZUNhbGxiYWNrID0gKFxuICByZWFzb246IHN0cmluZyxcbikgPT5cbiAgfCBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICB8IHVua25vd25cbiAgfCB2b2lkXG4gIHwgUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IHVua25vd24gfCB2b2lkPjtcblxuaW50ZXJmYWNlIFBpbGxvd2ZvcnRTdG9yYWdlIHtcbiAgZ2V0PFQgPSB1bmtub3duPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlPzogVCk6IFByb21pc2U8VCB8IG51bGw+O1xuICBzZXQ8VD4oa2V5OiBzdHJpbmcsIHZhbHVlOiBUKTogUHJvbWlzZTxUPjtcbiAgZGVsZXRlKGtleTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPjtcbiAgb25BdXRvU2F2ZShjYWxsYmFjazogQXV0b1NhdmVDYWxsYmFjaywgb3B0aW9ucz86IEF1dG9TYXZlT3B0aW9ucyk6ICgpID0+IHZvaWQ7XG59XG5cbmludGVyZmFjZSBQaWxsb3dmb3J0R2xvYmFsIHtcbiAgc3RvcmFnZT86IFBpbGxvd2ZvcnRTdG9yYWdlO1xuICBnYW1lcGFkPzoge1xuICAgIHNldENvbnRyb2xzKGNvbnRyb2xzOiBHYW1lcGFkQ29udHJvbHMgfCBudWxsKTogdm9pZDtcbiAgfTtcbn1cblxuLyoqXG4gKiBNYXggdGltZSAobXMpIHRvIHdhaXQgZm9yIHRoZSBwYXJlbnQtZnJhbWUgc3RvcmFnZSBicmlkZ2UgYmVmb3JlIGZhbGxpbmcgYmFja1xuICogdG8gYGxvY2FsU3RvcmFnZWAuIFByZXZlbnRzIDE1cyBmcmVlemVzIHdoZW4gYSBnYW1lIGlzIGVtYmVkZGVkIGluIGFuIGlmcmFtZVxuICogd2l0aG91dCBQaWxsb3dmb3J0J3Mgc3RvcmFnZSBob3N0IChlLmcuIFppcGxpbmUgU3hTIG9yIENyb3dkUGl4KS5cbiAqL1xuY29uc3QgSE9TVF9TVE9SQUdFX1RJTUVPVVRfTVMgPSAyMDAwO1xuXG4vKiogU3RvcmFnZSBpbnN0YW5jZXMgdGhhdCB0aW1lZCBvdXQgd2l0aCBubyBob3N0IHJlc3BvbmRlciAoY2lyY3VpdCBicmVha2VyKS4gKi9cbmNvbnN0IHRpbWVkT3V0U3RvcmFnZXMgPSBuZXcgV2Vha1NldDxQaWxsb3dmb3J0U3RvcmFnZT4oKTtcblxuZnVuY3Rpb24gZ2V0UGlsbG93Zm9ydCgpOiBQaWxsb3dmb3J0R2xvYmFsIHwgdW5kZWZpbmVkIHtcbiAgcmV0dXJuIChnbG9iYWxUaGlzIGFzIHtwaWxsb3dmb3J0PzogUGlsbG93Zm9ydEdsb2JhbH0pLnBpbGxvd2ZvcnQ7XG59XG5cbmZ1bmN0aW9uIGNhbGxIb3N0U3RvcmFnZTxUPihcbiAgc3RvcmFnZTogUGlsbG93Zm9ydFN0b3JhZ2UsXG4gIGZuOiAoKSA9PiBQcm9taXNlPFQ+LFxuKTogUHJvbWlzZTxUPiB7XG4gIGlmICh0aW1lZE91dFN0b3JhZ2VzLmhhcyhzdG9yYWdlKSkge1xuICAgIHJldHVybiBQcm9taXNlLnJlamVjdChuZXcgRXJyb3IoJ0hvc3Qgc3RvcmFnZSB0aW1lZCBvdXQnKSk7XG4gIH1cbiAgcmV0dXJuIG5ldyBQcm9taXNlPFQ+KChyZXNvbHZlLCByZWplY3QpID0+IHtcbiAgICBsZXQgc2V0dGxlZCA9IGZhbHNlO1xuICAgIGNvbnN0IHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuO1xuICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICB0aW1lZE91dFN0b3JhZ2VzLmFkZChzdG9yYWdlKTtcbiAgICAgIGNvbnNvbGUud2FybihcbiAgICAgICAgJ1t3ZWIta2l0XSBob3N0IHN0b3JhZ2UgdGltZWQgb3V0OyBmYWxsaW5nIGJhY2sgdG8gbG9jYWxTdG9yYWdlIGZvciB0aGlzIHNlc3Npb24uJyxcbiAgICAgICk7XG4gICAgICByZWplY3QobmV3IEVycm9yKCdIb3N0IHN0b3JhZ2UgdGltZWQgb3V0JykpO1xuICAgIH0sIEhPU1RfU1RPUkFHRV9USU1FT1VUX01TKTtcblxuICAgIFByb21pc2UucmVzb2x2ZSgpXG4gICAgICAudGhlbihmbilcbiAgICAgIC50aGVuKFxuICAgICAgICAodmFsdWUpID0+IHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgICAgIGlmICghc2V0dGxlZCkge1xuICAgICAgICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICAgICAgICByZXNvbHZlKHZhbHVlKTtcbiAgICAgICAgICB9XG4gICAgICAgIH0sXG4gICAgICAgIChlcnIpID0+IHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgICAgIGlmICghc2V0dGxlZCkge1xuICAgICAgICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICAgICAgICByZWplY3QoZXJyKTtcbiAgICAgICAgICB9XG4gICAgICAgIH0sXG4gICAgICApO1xuICB9KTtcbn1cblxuZnVuY3Rpb24gcmVhZExvY2FsU3RvcmFnZTxUPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlOiBUKTogVCB7XG4gIHRyeSB7XG4gICAgY29uc3QgcmF3ID0gZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LmdldEl0ZW0oa2V5KTtcbiAgICBpZiAocmF3ID09PSBudWxsIHx8IHJhdyA9PT0gdW5kZWZpbmVkKSByZXR1cm4gZGVmYXVsdFZhbHVlO1xuICAgIHJldHVybiBKU09OLnBhcnNlKHJhdykgYXMgVDtcbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIGRlZmF1bHRWYWx1ZTtcbiAgfVxufVxuXG5mdW5jdGlvbiB3cml0ZUxvY2FsU3RvcmFnZShrZXk6IHN0cmluZywgdmFsdWU6IHVua25vd24pOiB2b2lkIHtcbiAgdHJ5IHtcbiAgICBpZiAodmFsdWUgPT09IHVuZGVmaW5lZCkge1xuICAgICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnJlbW92ZUl0ZW0oa2V5KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgY29uc3Qgc2VyaWFsaXplZCA9IEpTT04uc3RyaW5naWZ5KHZhbHVlKTtcbiAgICBpZiAoc2VyaWFsaXplZCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8uc2V0SXRlbShrZXksIHNlcmlhbGl6ZWQpO1xuICAgIH1cbiAgfSBjYXRjaCB7XG4gICAgLy8gT3BhcXVlIGJsb2I6IGlmcmFtZXMgYW5kIHF1b3RhIGVycm9ycyB0aHJvdzsgaWdub3JlIHNhZmVseS5cbiAgfVxufVxuXG4vKipcbiAqIFJlYWRzIHBlcnNpc3RlZCBKU09OIGZvciBga2V5YCwgZmFsbGluZyBiYWNrIHRvIGBsb2NhbFN0b3JhZ2VgIGFuZCB0aGVuXG4gKiBgZGVmYXVsdFZhbHVlYCB3aGVuIG1pc3Npbmcgb3IgdW5yZWFkYWJsZS5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWRTdGF0ZTxUPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlOiBUKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5nZXQpIHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgdmFsdWUgPSBhd2FpdCBjYWxsSG9zdFN0b3JhZ2Uoc3RvcmFnZSwgKCkgPT5cbiAgICAgICAgc3RvcmFnZS5nZXQ8VD4oa2V5LCBkZWZhdWx0VmFsdWUpLFxuICAgICAgKTtcbiAgICAgIHJldHVybiB2YWx1ZSA9PT0gbnVsbCB8fCB2YWx1ZSA9PT0gdW5kZWZpbmVkID8gZGVmYXVsdFZhbHVlIDogdmFsdWU7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICByZXR1cm4gcmVhZExvY2FsU3RvcmFnZShrZXksIGRlZmF1bHRWYWx1ZSk7XG59XG5cbi8qKlxuICogUGVyc2lzdHMgSlNPTi1zZXJpYWxpemFibGUgYHZhbHVlYCB1bmRlciBga2V5YCB2aWEgcGxhdGZvcm0gc3RvcmFnZSwgZmFsbGluZ1xuICogYmFjayB0byBgbG9jYWxTdG9yYWdlYC4gTmV2ZXIgdGhyb3dzIG9uIHN0b3JhZ2UgdW5hdmFpbGFiaWxpdHkuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBzYXZlU3RhdGU8VD4oa2V5OiBzdHJpbmcsIHZhbHVlOiBUKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5zZXQpIHtcbiAgICB0cnkge1xuICAgICAgcmV0dXJuIGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PiBzdG9yYWdlLnNldChrZXksIHZhbHVlKSk7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICB3cml0ZUxvY2FsU3RvcmFnZShrZXksIHZhbHVlKTtcbiAgcmV0dXJuIHZhbHVlO1xufVxuXG4vKiogRGVsZXRlcyBga2V5YCBmcm9tIHBsYXRmb3JtIHN0b3JhZ2UgKG9yIGBsb2NhbFN0b3JhZ2VgIGZhbGxiYWNrKS4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBkZWxldGVTdGF0ZShrZXk6IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8uZGVsZXRlKSB7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PiBzdG9yYWdlLmRlbGV0ZShrZXkpKTtcbiAgICAgIHJldHVybjtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHRyeSB7XG4gICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnJlbW92ZUl0ZW0oa2V5KTtcbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIGluIG9wYXF1ZSBpZnJhbWVzLlxuICB9XG59XG5cbmZ1bmN0aW9uIG1pcnJvckF1dG9TYXZlVG9Mb2NhbFN0b3JhZ2UoXG4gIGRhdGE6IHVua25vd24sXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyxcbik6IHZvaWQge1xuICBpZiAoZGF0YSA9PT0gdW5kZWZpbmVkIHx8IGRhdGEgPT09IG51bGwpIHJldHVybjtcbiAgaWYgKG9wdGlvbnMua2V5KSB7XG4gICAgd3JpdGVMb2NhbFN0b3JhZ2Uob3B0aW9ucy5rZXksIGRhdGEpO1xuICB9IGVsc2UgaWYgKHR5cGVvZiBkYXRhID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShkYXRhKSkge1xuICAgIGZvciAoY29uc3QgW2ssIHZdIG9mIE9iamVjdC5lbnRyaWVzKGRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pKSB7XG4gICAgICBpZiAodiAhPT0gdW5kZWZpbmVkKSB3cml0ZUxvY2FsU3RvcmFnZShrLCB2KTtcbiAgICB9XG4gIH1cbn1cblxuYXN5bmMgZnVuY3Rpb24gcGVyc2lzdEF1dG9TYXZlUmVzdWx0KFxuICBkYXRhOiB1bmtub3duLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMsXG4pOiBQcm9taXNlPHZvaWQ+IHtcbiAgaWYgKGRhdGEgPT09IHVuZGVmaW5lZCB8fCBkYXRhID09PSBudWxsKSByZXR1cm47XG4gIGlmIChvcHRpb25zLmtleSkge1xuICAgIGF3YWl0IHNhdmVTdGF0ZShvcHRpb25zLmtleSwgZGF0YSk7XG4gIH0gZWxzZSBpZiAodHlwZW9mIGRhdGEgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KGRhdGEpKSB7XG4gICAgYXdhaXQgUHJvbWlzZS5hbGwoXG4gICAgICBPYmplY3QuZW50cmllcyhkYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVxuICAgICAgICAuZmlsdGVyKChbLCB2XSkgPT4gdiAhPT0gdW5kZWZpbmVkKVxuICAgICAgICAubWFwKChbaywgdl0pID0+IHNhdmVTdGF0ZShrLCB2KSksXG4gICAgKTtcbiAgfVxufVxuXG4vKipcbiAqIFJlZ2lzdGVycyBhbiBhdXRvLXNhdmUgY2FsbGJhY2sgdXNpbmcgYHBpbGxvd2ZvcnQuc3RvcmFnZS5vbkF1dG9TYXZlYCB3aGVuXG4gKiBhdmFpbGFibGUsIG9yIGZhbGxzIGJhY2sgdG8gYHZpc2liaWxpdHljaGFuZ2VgLCBgcGFnZWhpZGVgLCBhbmQgYSBwZXJpb2RpY1xuICogdGltZXIgd3JpdGluZyB0aHJvdWdoIGBzYXZlU3RhdGVgLiBSZXR1cm5zIGB1bnN1YnNjcmliZSgpYC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyQXV0b1NhdmUoXG4gIGNhbGxiYWNrOiBBdXRvU2F2ZUNhbGxiYWNrLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMgPSB7fSxcbik6ICgpID0+IHZvaWQge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8ub25BdXRvU2F2ZSAmJiAhdGltZWRPdXRTdG9yYWdlcy5oYXMoc3RvcmFnZSkpIHtcbiAgICByZXR1cm4gc3RvcmFnZS5vbkF1dG9TYXZlKGFzeW5jIChyZWFzb24pID0+IHtcbiAgICAgIGNvbnN0IGRhdGEgPSBhd2FpdCBjYWxsYmFjayhyZWFzb24pO1xuICAgICAgaWYgKHRpbWVkT3V0U3RvcmFnZXMuaGFzKHN0b3JhZ2UpKSB7XG4gICAgICAgIGF3YWl0IHBlcnNpc3RBdXRvU2F2ZVJlc3VsdChkYXRhLCBvcHRpb25zKTtcbiAgICAgICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICAgIH1cbiAgICAgIC8vIE1pcnJvciB0byBsb2NhbFN0b3JhZ2UgKGNhdWdodCBuby1vcCBpbiByZWFsIFBpbGxvd2ZvcnQgZ2FtZSBpZnJhbWVzKVxuICAgICAgLy8gc28gaG9zdGxlc3MgaWZyYW1lcyBzdGlsbCBwZXJzaXN0IGlmIG5vIGVhcmxpZXIgcmVhZCB0aW1lZCBvdXQsIHdoaWxlXG4gICAgICAvLyByZXR1cm5pbmcgYGRhdGFgIHByZXNlcnZlcyBzdG9yYWdlLmpzJ3Mgc2V0QmF0Y2ggKyBmbHVzaEltbWVkaWF0ZS5cbiAgICAgIG1pcnJvckF1dG9TYXZlVG9Mb2NhbFN0b3JhZ2UoZGF0YSwgb3B0aW9ucyk7XG4gICAgICByZXR1cm4gZGF0YTtcbiAgICB9LCBvcHRpb25zKTtcbiAgfVxuXG4gIGxldCBkaXNwb3NlZCA9IGZhbHNlO1xuICBjb25zdCBydW4gPSBhc3luYyAocmVhc29uOiBzdHJpbmcpID0+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICB0cnkge1xuICAgICAgY29uc3QgZGF0YSA9IGF3YWl0IGNhbGxiYWNrKHJlYXNvbik7XG4gICAgICBhd2FpdCBwZXJzaXN0QXV0b1NhdmVSZXN1bHQoZGF0YSwgb3B0aW9ucyk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnNvbGUuZXJyb3IoJ1t3ZWIta2l0XSBhdXRvLXNhdmU6JywgZXJyb3IpO1xuICAgIH1cbiAgfTtcblxuICBjb25zdCBhYm9ydCA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgY29uc3QgbGlzdGVuZXJPcHRzID0ge3NpZ25hbDogYWJvcnQuc2lnbmFsfTtcbiAgY29uc3QgZG9jID0gKGdsb2JhbFRoaXMgYXMge2RvY3VtZW50PzogRG9jdW1lbnR9KS5kb2N1bWVudDtcbiAgY29uc3Qgd2luID0gKGdsb2JhbFRoaXMgYXMge3dpbmRvdz86IFdpbmRvd30pLndpbmRvdztcbiAgZG9jPy5hZGRFdmVudExpc3RlbmVyKFxuICAgICd2aXNpYmlsaXR5Y2hhbmdlJyxcbiAgICAoKSA9PiB7XG4gICAgICBpZiAoZG9jPy52aXNpYmlsaXR5U3RhdGUgPT09ICdoaWRkZW4nKSB2b2lkIHJ1bigndmlzaWJpbGl0eWNoYW5nZScpO1xuICAgIH0sXG4gICAgbGlzdGVuZXJPcHRzLFxuICApO1xuICB3aW4/LmFkZEV2ZW50TGlzdGVuZXIoJ3BhZ2VoaWRlJywgKCkgPT4gdm9pZCBydW4oJ3BhZ2VoaWRlJyksIGxpc3RlbmVyT3B0cyk7XG5cbiAgY29uc3QgcmF3SW50ZXJ2YWwgPSBvcHRpb25zLmludGVydmFsTXMgPz8gMTAwMDA7XG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0SW50ZXJ2YWw+IHwgbnVsbCA9IG51bGw7XG4gIGlmIChOdW1iZXIuaXNGaW5pdGUocmF3SW50ZXJ2YWwpICYmIHJhd0ludGVydmFsID4gMCkge1xuICAgIGNvbnN0IGNsYW1wZWRNcyA9IE1hdGgubWF4KDEwMDAsIHJhd0ludGVydmFsKTtcbiAgICB0aW1lciA9IHNldEludGVydmFsKCgpID0+IHZvaWQgcnVuKCdpbnRlcnZhbCcpLCBjbGFtcGVkTXMpO1xuICB9XG5cbiAgcmV0dXJuICgpID0+IHtcbiAgICBkaXNwb3NlZCA9IHRydWU7XG4gICAgYWJvcnQuYWJvcnQoKTtcbiAgICBpZiAodGltZXIgIT09IG51bGwpIGNsZWFySW50ZXJ2YWwodGltZXIpO1xuICB9O1xufVxuXG4vKipcbiAqIFNob3dzIG9yIHVwZGF0ZXMgdG91Y2ggY29udHJvbHMgb24gcGhvbmVzLCBvciBoaWRlcyB0aGVtIHdoZW4gYG51bGxgLlxuICogU2FmZSBuby1vcCB3aGVuIHRoZSB0b3VjaC1nYW1lcGFkIHNjcmlwdCBpcyBub3QgbG9hZGVkLlxuICovXG5leHBvcnQgZnVuY3Rpb24gc2V0VG91Y2hDb250cm9scyhjb250cm9sczogR2FtZXBhZENvbnRyb2xzIHwgbnVsbCk6IHZvaWQge1xuICB0cnkge1xuICAgIChcbiAgICAgIGdsb2JhbFRoaXMgYXMge3BpbGxvd2ZvcnQ/OiBQaWxsb3dmb3J0R2xvYmFsfVxuICAgICkucGlsbG93Zm9ydD8uZ2FtZXBhZD8uc2V0Q29udHJvbHMoY29udHJvbHMpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgaWYgdG91Y2gtZ2FtZXBhZCBob3N0IHNjcmlwdCBpcyB1bmF2YWlsYWJsZS5cbiAgfVxufVxuIiwgIi8qKlxuICogQGZpbGVvdmVydmlldyBFbmdpbmUtYWdub3N0aWMgV2ViIEF1ZGlvIHBsdW1iaW5nIGZvciBQaWxsb3dmb3J0IFdlYiBnYW1lcy5cbiAqXG4gKiBIYW5kbGVzIGZpcnN0LWdlc3R1cmUgQXVkaW9Db250ZXh0IHVubG9jaywgaWZyYW1lLXNhZmUgYGZldGNoKHN0cmluZylgIGF1ZGlvXG4gKiBsb2FkaW5nLCBsb29waW5nIEJHTSB3aXRoIGNyb3NzZmFkZS9zdG9wLCByYXRlLWxpbWl0ZWQgb25lLXNob3QgU0ZYLCB2b2x1bWVcbiAqIGJ1c2VzLCBhbmQgb3B0aW9uYWwgbXV0ZSBwZXJzaXN0ZW5jZS4gQ29udGFpbnMgbm8gcHJlc2V0IHNvdW5kczsgZXhwb3Nlc1xuICogYGNvbnRleHRgIGFuZCBgc2Z4R2FpbmAvYGJnbUdhaW5gIHNvIGdhbWVzIHdpdGggY3VzdG9tIFdlYiBBdWRpbyBzeW50aHMgY2FuXG4gKiBjb25uZWN0IGludG8gdGhlIHNhbWUgdW5sb2NrZWQsIG11dGUtYXdhcmUgYnVzLlxuICovXG5cbmltcG9ydCB7bG9hZFN0YXRlLCBzYXZlU3RhdGV9IGZyb20gJ0BwaWxsb3dmb3J0L3dlYi1raXQvcGxhdGZvcm0nO1xuXG4vKiogT3B0aW9ucyBmb3IgY3JlYXRlQXVkaW8oKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQXVkaW9PcHRpb25zIHtcbiAgLyoqIEluaXRpYWwgQkdNIGJ1cyBnYWluIGluIFswLCAxXS4gRGVmYXVsdCAwLjUuICovXG4gIGJnbVZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEluaXRpYWwgU0ZYIGJ1cyBnYWluIGluIFswLCAxXS4gRGVmYXVsdCAwLjguICovXG4gIHNmeFZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEluaXRpYWwgbXV0ZSBzdGF0ZSAob3ZlcnJpZGRlbiBpZiBgbXV0ZVN0b3JhZ2VLZXlgIGhhcyBhIHNhdmVkIHZhbHVlKS4gKi9cbiAgbXV0ZWQ/OiBib29sZWFuO1xuICAvKiogV2hlbiBzZXQsIGxvYWRzIGFuZCBwZXJzaXN0cyB0aGUgbXV0ZSBib29sZWFuIHVuZGVyIHRoaXMgc3RvcmFnZSBrZXkuICovXG4gIG11dGVTdG9yYWdlS2V5Pzogc3RyaW5nO1xuICAvKiogRGVmYXVsdCBtaW5pbXVtIG1zIGJldHdlZW4gaWRlbnRpY2FsIFNGWCBwbGF5cy4gRGVmYXVsdCA0MC4gKi9cbiAgZGVmYXVsdFNmeE1pbkdhcE1zPzogbnVtYmVyO1xuICAvKiogVGVzdCBob29rIGZvciBzdXBwbHlpbmcgYSBmYWtlIEF1ZGlvQ29udGV4dC4gKi9cbiAgY3JlYXRlQ29udGV4dD86ICgpID0+IEF1ZGlvQ29udGV4dDtcbiAgLyoqIFRlc3QgaG9vayBmb3IgdGhlIG1vbm90b25pYyBjbG9jayAobXMpLiBEZWZhdWx0cyB0byBgcGVyZm9ybWFuY2Uubm93YC4gKi9cbiAgbm93PzogKCkgPT4gbnVtYmVyO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcGxheUJnbSgpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBCZ21QbGF5T3B0aW9ucyB7XG4gIGxvb3A/OiBib29sZWFuO1xuICAvKiogUGVyLXRyYWNrIGdhaW4gbXVsdGlwbGllciBpbiBbMCwgMV0uIERlZmF1bHQgMS4gKi9cbiAgdm9sdW1lPzogbnVtYmVyO1xuICAvKiogT3B0aW9uYWwgZmFkZS1pbi9vdXQgZHVyYXRpb24gaW4gbXMuIERlZmF1bHQgMC4gKi9cbiAgZmFkZU1zPzogbnVtYmVyO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcGxheVNmeCgpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBTZnhQbGF5T3B0aW9ucyB7XG4gIC8qKiBQZXItcGxheSBnYWluIG11bHRpcGxpZXIgaW4gWzAsIDFdLiBEZWZhdWx0IDEuICovXG4gIHZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEJhc2UgcGxheWJhY2sgcmF0ZS4gRGVmYXVsdCAxLiAqL1xuICByYXRlPzogbnVtYmVyO1xuICAvKiogUmFuZG9tIFx1MDBCMSBwbGF5YmFjayByYXRlIHNwcmVhZCAoZS5nLiAwLjA4IFx1MjE5MiBbcmF0ZS0wLjA4LCByYXRlKzAuMDhdKS4gKi9cbiAgaml0dGVyPzogbnVtYmVyO1xuICAvKiogTWluaW11bSBtcyBiZXR3ZWVuIHBsYXlzIG9mIHRoZSBzYW1lIGtleS4gRGVmYXVsdHMgdG8gYGRlZmF1bHRTZnhNaW5HYXBNc2AuICovXG4gIG1pbkdhcE1zPzogbnVtYmVyO1xufVxuXG4vKiogSGFuZGxlIHJldHVybmVkIGJ5IGNyZWF0ZUF1ZGlvKCkuICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGlvTWFuYWdlciB7XG4gIC8qKiBVbmxvY2tlZCBBdWRpb0NvbnRleHQgKG51bGwgYmVmb3JlIGZpcnN0IHVubG9jayBvciB3aGVuIHVuc3VwcG9ydGVkKS4gKi9cbiAgcmVhZG9ubHkgY29udGV4dDogQXVkaW9Db250ZXh0IHwgbnVsbDtcbiAgLyoqIEJHTSBnYWluIGJ1cyBmb3IgY3VzdG9tIHJvdXRpbmcuICovXG4gIHJlYWRvbmx5IGJnbUdhaW46IEdhaW5Ob2RlIHwgbnVsbDtcbiAgLyoqIFNGWCBnYWluIGJ1cyBmb3IgY3VzdG9tIFdlYiBBdWRpbyBzeW50aHMuICovXG4gIHJlYWRvbmx5IHNmeEdhaW46IEdhaW5Ob2RlIHwgbnVsbDtcbiAgLyoqIExhemlseSBjcmVhdGVzIGFuZCByZXN1bWVzIHRoZSBBdWRpb0NvbnRleHQ7IHNhZmUgdG8gY2FsbCByZXBlYXRlZGx5LiAqL1xuICB1bmxvY2soKTogUHJvbWlzZTx2b2lkPjtcbiAgLyoqIFByZWxvYWRzIG5hbWVkIGF1ZGlvIFVSTHMgaW4gcGFyYWxsZWw7IG5ldmVyIHJlamVjdHMgb24gbWlzc2luZyBmaWxlcy4gKi9cbiAgbG9hZChcbiAgICB0cmFja3M6IFJlY29yZDxzdHJpbmcsIHN0cmluZyB8IFVSTD4sXG4gICk6IFByb21pc2U8e2xvYWRlZDogc3RyaW5nW107IGZhaWxlZDogc3RyaW5nW119PjtcbiAgLyoqIFBsYXlzIGEgcHJlbG9hZGVkIGtleSBvciBVUkwgYXMgbG9vcGluZyBCR00uICovXG4gIHBsYXlCZ20oa2V5T3JVcmw6IHN0cmluZywgb3B0aW9ucz86IEJnbVBsYXlPcHRpb25zKTogdm9pZDtcbiAgLyoqIFN0b3BzIGFjdGl2ZSBCR00gKHdpdGggb3B0aW9uYWwgZmFkZS1vdXQgaW4gbXMpLiAqL1xuICBzdG9wQmdtKGZhZGVNcz86IG51bWJlcik6IHZvaWQ7XG4gIC8qKiBQbGF5cyBhIHByZWxvYWRlZCBrZXkgb3IgVVJMIGFzIGEgb25lLXNob3QgU0ZYLiAqL1xuICBwbGF5U2Z4KGtleU9yVXJsOiBzdHJpbmcsIG9wdGlvbnM/OiBTZnhQbGF5T3B0aW9ucyk6IHZvaWQ7XG4gIHNldE11dGVkKG11dGVkOiBib29sZWFuKTogdm9pZDtcbiAgdG9nZ2xlTXV0ZSgpOiBib29sZWFuO1xuICBpc011dGVkKCk6IGJvb2xlYW47XG4gIHNldEJnbVZvbHVtZSh2b2x1bWU6IG51bWJlcik6IHZvaWQ7XG4gIHNldFNmeFZvbHVtZSh2b2x1bWU6IG51bWJlcik6IHZvaWQ7XG4gIC8qKiBTdG9wcyBhdWRpbywgcmVtb3ZlcyBnZXN0dXJlIGxpc3RlbmVycywgYW5kIGNsb3NlcyB0aGUgQXVkaW9Db250ZXh0LiAqL1xuICBkaXNwb3NlKCk6IHZvaWQ7XG59XG5cbmZ1bmN0aW9uIGNsYW1wMDEodjogbnVtYmVyKTogbnVtYmVyIHtcbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZSh2KSA/IE1hdGgubWluKDEsIE1hdGgubWF4KDAsIHYpKSA6IDA7XG59XG5cbmFzeW5jIGZ1bmN0aW9uIHJlYWRTYXZlZE11dGUoa2V5OiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4gfCBudWxsPiB7XG4gIGNvbnN0IHZhbCA9IGF3YWl0IGxvYWRTdGF0ZTxib29sZWFuIHwgbnVsbD4oa2V5LCBudWxsKTtcbiAgcmV0dXJuIHR5cGVvZiB2YWwgPT09ICdib29sZWFuJyA/IHZhbCA6IG51bGw7XG59XG5cbmZ1bmN0aW9uIHdyaXRlU2F2ZWRNdXRlKGtleTogc3RyaW5nLCBtdXRlZDogYm9vbGVhbik6IHZvaWQge1xuICB2b2lkIHNhdmVTdGF0ZShrZXksIG11dGVkKTtcbn1cblxuLyoqIENyZWF0ZXMgYW4gZW5naW5lLWFnbm9zdGljIFdlYiBBdWRpbyBtYW5hZ2VyIHdpdGggYXV0b21hdGljIGdlc3R1cmUgdW5sb2NrLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUF1ZGlvKG9wdGlvbnM6IEF1ZGlvT3B0aW9ucyA9IHt9KTogQXVkaW9NYW5hZ2VyIHtcbiAgbGV0IGJnbVZvbHVtZSA9IGNsYW1wMDEob3B0aW9ucy5iZ21Wb2x1bWUgPz8gMC41KTtcbiAgbGV0IHNmeFZvbHVtZSA9IGNsYW1wMDEob3B0aW9ucy5zZnhWb2x1bWUgPz8gMC44KTtcbiAgbGV0IG11dGVkID0gQm9vbGVhbihvcHRpb25zLm11dGVkID8/IGZhbHNlKTtcbiAgY29uc3QgbXV0ZVN0b3JhZ2VLZXkgPSBvcHRpb25zLm11dGVTdG9yYWdlS2V5O1xuICBjb25zdCBkZWZhdWx0U2Z4TWluR2FwTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLmRlZmF1bHRTZnhNaW5HYXBNcyA/PyA0MCk7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/ICgoKSA9PiBwZXJmb3JtYW5jZS5ub3coKSk7XG5cbiAgbGV0IGN0eDogQXVkaW9Db250ZXh0IHwgbnVsbCA9IG51bGw7XG4gIGxldCBtYXN0ZXJHYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBsZXQgYmdtR2FpbjogR2Fpbk5vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IHNmeEdhaW46IEdhaW5Ob2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBkaXNwb3NlZCA9IGZhbHNlO1xuICBsZXQgbXV0ZUV4cGxpY2l0bHlTZXQgPSBmYWxzZTtcblxuICBjb25zdCByYXdCeXRlcyA9IG5ldyBNYXA8c3RyaW5nLCBBcnJheUJ1ZmZlcj4oKTtcbiAgY29uc3QgZGVjb2RlZCA9IG5ldyBNYXA8c3RyaW5nLCBBdWRpb0J1ZmZlcj4oKTtcbiAgY29uc3QgcGVuZGluZ0xvYWRzID0gbmV3IE1hcDxzdHJpbmcsIFByb21pc2U8dm9pZD4+KCk7XG4gIGNvbnN0IHJlZ2lzdGVyZWRLZXlzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGNvbnN0IHBlbmRpbmdEZWNvZGVzID0gbmV3IE1hcDxzdHJpbmcsIFByb21pc2U8QXVkaW9CdWZmZXIgfCBudWxsPj4oKTtcbiAgY29uc3QgbGFzdFNmeEF0ID0gbmV3IE1hcDxzdHJpbmcsIG51bWJlcj4oKTtcblxuICBsZXQgY3VycmVudEJnbToge1xuICAgIGtleTogc3RyaW5nO1xuICAgIHNvdXJjZTogQXVkaW9CdWZmZXJTb3VyY2VOb2RlO1xuICAgIGdhaW46IEdhaW5Ob2RlO1xuICB9IHwgbnVsbCA9IG51bGw7XG4gIGxldCBwZW5kaW5nQmdtOiB7a2V5OiBzdHJpbmc7IG9wdHM6IEJnbVBsYXlPcHRpb25zfSB8IG51bGwgPSBudWxsO1xuICBsZXQgbG9hZGluZ0JnbUtleTogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gIGxldCBiZ21HZW5lcmF0aW9uID0gMDtcblxuICBpZiAobXV0ZVN0b3JhZ2VLZXkpIHtcbiAgICB2b2lkIHJlYWRTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXkpLnRoZW4oKHNhdmVkKSA9PiB7XG4gICAgICBpZiAoIWRpc3Bvc2VkICYmICFtdXRlRXhwbGljaXRseVNldCAmJiBzYXZlZCAhPT0gbnVsbCkge1xuICAgICAgICBtdXRlZCA9IHNhdmVkO1xuICAgICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIH1cbiAgICB9KTtcbiAgfVxuXG4gIGZ1bmN0aW9uIHN5bmNHYWlucygpOiB2b2lkIHtcbiAgICBpZiAobWFzdGVyR2FpbikgbWFzdGVyR2Fpbi5nYWluLnZhbHVlID0gbXV0ZWQgPyAwIDogMTtcbiAgICBpZiAoYmdtR2FpbikgYmdtR2Fpbi5nYWluLnZhbHVlID0gYmdtVm9sdW1lO1xuICAgIGlmIChzZnhHYWluKSBzZnhHYWluLmdhaW4udmFsdWUgPSBzZnhWb2x1bWU7XG4gIH1cblxuICBmdW5jdGlvbiBlbnN1cmVDb250ZXh0KCk6IEF1ZGlvQ29udGV4dCB8IG51bGwge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgaWYgKGN0eCkgcmV0dXJuIGN0eDtcbiAgICBjb25zdCBjdG9yID1cbiAgICAgIG9wdGlvbnMuY3JlYXRlQ29udGV4dCA/P1xuICAgICAgKCgpID0+IHtcbiAgICAgICAgY29uc3QgQXVkaW9DdHggPVxuICAgICAgICAgIGdsb2JhbFRoaXMuQXVkaW9Db250ZXh0ID8/XG4gICAgICAgICAgKGdsb2JhbFRoaXMgYXMge3dlYmtpdEF1ZGlvQ29udGV4dD86IHR5cGVvZiBBdWRpb0NvbnRleHR9KVxuICAgICAgICAgICAgLndlYmtpdEF1ZGlvQ29udGV4dDtcbiAgICAgICAgaWYgKCFBdWRpb0N0eCkgdGhyb3cgbmV3IEVycm9yKCdBdWRpb0NvbnRleHQgdW5hdmFpbGFibGUnKTtcbiAgICAgICAgcmV0dXJuIG5ldyBBdWRpb0N0eCgpO1xuICAgICAgfSk7XG4gICAgdHJ5IHtcbiAgICAgIGN0eCA9IGN0b3IoKTtcbiAgICAgIG1hc3RlckdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgYmdtR2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBzZnhHYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGJnbUdhaW4uY29ubmVjdChtYXN0ZXJHYWluKTtcbiAgICAgIHNmeEdhaW4uY29ubmVjdChtYXN0ZXJHYWluKTtcbiAgICAgIG1hc3RlckdhaW4uY29ubmVjdChjdHguZGVzdGluYXRpb24pO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgICByZXR1cm4gY3R4O1xuICAgIH0gY2F0Y2gge1xuICAgICAgY3R4ID0gbnVsbDtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIGZldGNoQnl0ZXModXJsOiBzdHJpbmcgfCBVUkwpOiBQcm9taXNlPEFycmF5QnVmZmVyIHwgbnVsbD4ge1xuICAgIHRyeSB7XG4gICAgICAvLyBQbGFpbiBzdHJpbmcgZmV0Y2goKSB3b3JrcyBpbnNpZGUgdGhlIGJsb2I6IHByZXZpZXcgaWZyYW1lIGJyaWRnZS5cbiAgICAgIGNvbnN0IHJlcyA9IGF3YWl0IGZldGNoKFN0cmluZyh1cmwpKTtcbiAgICAgIGlmICghcmVzLm9rKSByZXR1cm4gbnVsbDtcbiAgICAgIHJldHVybiBhd2FpdCByZXMuYXJyYXlCdWZmZXIoKTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIHJlc29sdmVCdWZmZXIoa2V5T3JVcmw6IHN0cmluZyk6IFByb21pc2U8QXVkaW9CdWZmZXIgfCBudWxsPiB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICBjb25zdCBjYWNoZWQgPSBkZWNvZGVkLmdldChrZXlPclVybCk7XG4gICAgaWYgKGNhY2hlZCkgcmV0dXJuIGNhY2hlZDtcbiAgICBjb25zdCBpbmZsaWdodCA9IHBlbmRpbmdEZWNvZGVzLmdldChrZXlPclVybCk7XG4gICAgaWYgKGluZmxpZ2h0KSByZXR1cm4gaW5mbGlnaHQ7XG5cbiAgICBjb25zdCB0YXNrID0gKGFzeW5jICgpID0+IHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHBlbmRpbmdMb2FkID0gcGVuZGluZ0xvYWRzLmdldChrZXlPclVybCk7XG4gICAgICAgIGlmIChwZW5kaW5nTG9hZCkge1xuICAgICAgICAgIGF3YWl0IHBlbmRpbmdMb2FkO1xuICAgICAgICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgY29uc3QgYWZ0ZXJMb2FkID0gZGVjb2RlZC5nZXQoa2V5T3JVcmwpO1xuICAgICAgICAgIGlmIChhZnRlckxvYWQpIHJldHVybiBhZnRlckxvYWQ7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgICAgIGlmICghYXVkaW9DdHgpIHJldHVybiBudWxsO1xuICAgICAgICBsZXQgYnl0ZXMgPSByYXdCeXRlcy5nZXQoa2V5T3JVcmwpO1xuICAgICAgICBpZiAoIWJ5dGVzKSB7XG4gICAgICAgICAgaWYgKHJlZ2lzdGVyZWRLZXlzLmhhcyhrZXlPclVybCkpIHJldHVybiBudWxsO1xuICAgICAgICAgIGNvbnN0IGZldGNoZWQgPSBhd2FpdCBmZXRjaEJ5dGVzKGtleU9yVXJsKTtcbiAgICAgICAgICBpZiAoIWZldGNoZWQgfHwgZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgICAgICAgIGJ5dGVzID0gZmV0Y2hlZDtcbiAgICAgICAgfVxuICAgICAgICAvLyBTbGljZSBzbyBkZWNvZGVBdWRpb0RhdGEgZGV0YWNoaW5nIHRoZSBidWZmZXIgZG9lcyBub3QgY29ycnVwdCBjYWNoZS5cbiAgICAgICAgY29uc3QgYnVmID0gYXdhaXQgYXVkaW9DdHguZGVjb2RlQXVkaW9EYXRhKGJ5dGVzLnNsaWNlKDApKTtcbiAgICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgcmF3Qnl0ZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgICAgZGVjb2RlZC5zZXQoa2V5T3JVcmwsIGJ1Zik7XG4gICAgICAgIHJldHVybiBidWY7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmF3Qnl0ZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgICAgcmV0dXJuIG51bGw7XG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICBwZW5kaW5nRGVjb2Rlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgfVxuICAgIH0pKCk7XG4gICAgcGVuZGluZ0RlY29kZXMuc2V0KGtleU9yVXJsLCB0YXNrKTtcbiAgICByZXR1cm4gdGFzaztcbiAgfVxuXG4gIGZ1bmN0aW9uIHN0b3BCZ20oZmFkZU1zID0gMCk6IHZvaWQge1xuICAgIGJnbUdlbmVyYXRpb24rKztcbiAgICBwZW5kaW5nQmdtID0gbnVsbDtcbiAgICBsb2FkaW5nQmdtS2V5ID0gbnVsbDtcbiAgICBpZiAoIWN1cnJlbnRCZ20pIHJldHVybjtcbiAgICBjb25zdCBhY3RpdmUgPSBjdXJyZW50QmdtO1xuICAgIGN1cnJlbnRCZ20gPSBudWxsO1xuICAgIHRyeSB7XG4gICAgICBpZiAoZmFkZU1zID4gMCAmJiBjdHggJiYgYWN0aXZlLmdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSkge1xuICAgICAgICBjb25zdCB0ID0gY3R4LmN1cnJlbnRUaW1lO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLmNhbmNlbFNjaGVkdWxlZFZhbHVlcz8uKHQpO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lPy4oYWN0aXZlLmdhaW4uZ2Fpbi52YWx1ZSwgdCk7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUoMCwgdCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgICBhY3RpdmUuc291cmNlLnN0b3AodCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgYWN0aXZlLnNvdXJjZS5zdG9wKCk7XG4gICAgICB9XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBTb3VyY2UgbWF5IGFscmVhZHkgaGF2ZSBlbmRlZC5cbiAgICB9XG4gIH1cblxuICBmdW5jdGlvbiBzdGFydEJnbU5vdyhrZXk6IHN0cmluZywgb3B0czogQmdtUGxheU9wdGlvbnMsIGdlbjogbnVtYmVyKTogdm9pZCB7XG4gICAgbG9hZGluZ0JnbUtleSA9IGtleTtcbiAgICB2b2lkIHJlc29sdmVCdWZmZXIoa2V5KS50aGVuKChidWZmZXIpID0+IHtcbiAgICAgIGlmIChnZW4gPT09IGJnbUdlbmVyYXRpb24gJiYgbG9hZGluZ0JnbUtleSA9PT0ga2V5KSB7XG4gICAgICAgIGxvYWRpbmdCZ21LZXkgPSBudWxsO1xuICAgICAgfVxuICAgICAgaWYgKGRpc3Bvc2VkIHx8IGdlbiAhPT0gYmdtR2VuZXJhdGlvbiB8fCAhYnVmZmVyIHx8ICFjdHggfHwgIWJnbUdhaW4pIHtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKGN0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgICAgcGVuZGluZ0JnbSA9IHtrZXksIG9wdHN9O1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBjb25zdCBzb3VyY2UgPSBjdHguY3JlYXRlQnVmZmVyU291cmNlKCk7XG4gICAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGNvbnN0IHRhcmdldFZvbCA9IGNsYW1wMDEob3B0cy52b2x1bWUgPz8gMSk7XG4gICAgICBzb3VyY2UuYnVmZmVyID0gYnVmZmVyO1xuICAgICAgc291cmNlLmxvb3AgPSBvcHRzLmxvb3AgPz8gdHJ1ZTtcbiAgICAgIHNvdXJjZS5jb25uZWN0KGdhaW4pO1xuICAgICAgZ2Fpbi5jb25uZWN0KGJnbUdhaW4pO1xuICAgICAgY29uc3QgZmFkZU1zID0gTWF0aC5tYXgoMCwgb3B0cy5mYWRlTXMgPz8gMCk7XG4gICAgICBpZiAoZmFkZU1zID4gMCAmJiBnYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUpIHtcbiAgICAgICAgY29uc3QgdCA9IGN0eC5jdXJyZW50VGltZTtcbiAgICAgICAgZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lPy4oMCwgdCk7XG4gICAgICAgIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSh0YXJnZXRWb2wsIHQgKyBmYWRlTXMgLyAxMDAwKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGdhaW4uZ2Fpbi52YWx1ZSA9IHRhcmdldFZvbDtcbiAgICAgIH1cbiAgICAgIHNvdXJjZS5vbmVuZGVkID0gKCkgPT4ge1xuICAgICAgICBpZiAoY3VycmVudEJnbT8uc291cmNlID09PSBzb3VyY2UpIHtcbiAgICAgICAgICBjdXJyZW50QmdtID0gbnVsbDtcbiAgICAgICAgfVxuICAgICAgfTtcbiAgICAgIHNvdXJjZS5zdGFydCgpO1xuICAgICAgY3VycmVudEJnbSA9IHtrZXksIHNvdXJjZSwgZ2Fpbn07XG4gICAgfSk7XG4gIH1cblxuICBmdW5jdGlvbiBwbGF5QmdtKGtleU9yVXJsOiBzdHJpbmcsIG9wdHM6IEJnbVBsYXlPcHRpb25zID0ge30pOiB2b2lkIHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICBpZiAoY3VycmVudEJnbT8ua2V5ID09PSBrZXlPclVybCB8fCBsb2FkaW5nQmdtS2V5ID09PSBrZXlPclVybCkgcmV0dXJuO1xuICAgIHN0b3BCZ20ob3B0cy5mYWRlTXMgPz8gMCk7XG4gICAgY29uc3QgZ2VuID0gKytiZ21HZW5lcmF0aW9uO1xuICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgIGlmICghYXVkaW9DdHggfHwgYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnKSB7XG4gICAgICBwZW5kaW5nQmdtID0ge2tleToga2V5T3JVcmwsIG9wdHN9O1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBzdGFydEJnbU5vdyhrZXlPclVybCwgb3B0cywgZ2VuKTtcbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIHVubG9jaygpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICBpZiAoIWF1ZGlvQ3R4KSByZXR1cm47XG4gICAgaWYgKGF1ZGlvQ3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgYXVkaW9DdHgucmVzdW1lKCk7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgIH1cbiAgICBpZiAoYXVkaW9DdHguc3RhdGUgPT09ICdydW5uaW5nJykge1xuICAgICAgYWJvcnQuYWJvcnQoKTtcbiAgICAgIGlmIChwZW5kaW5nQmdtICYmICFkaXNwb3NlZCkge1xuICAgICAgICBjb25zdCB7a2V5LCBvcHRzfSA9IHBlbmRpbmdCZ207XG4gICAgICAgIHBlbmRpbmdCZ20gPSBudWxsO1xuICAgICAgICBzdGFydEJnbU5vdyhrZXksIG9wdHMsIGJnbUdlbmVyYXRpb24pO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGNvbnN0IGFib3J0ID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICBjb25zdCB3aW4gPSAoZ2xvYmFsVGhpcyBhcyB7d2luZG93PzogV2luZG93fSkud2luZG93O1xuICBpZiAod2luPy5hZGRFdmVudExpc3RlbmVyKSB7XG4gICAgY29uc3Qgb25HZXN0dXJlID0gKCkgPT4ge1xuICAgICAgdm9pZCB1bmxvY2soKTtcbiAgICB9O1xuICAgIHdpbi5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIG9uR2VzdHVyZSwge3NpZ25hbDogYWJvcnQuc2lnbmFsfSk7XG4gICAgd2luLmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCBvbkdlc3R1cmUsIHtzaWduYWw6IGFib3J0LnNpZ25hbH0pO1xuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBnZXQgY29udGV4dCgpIHtcbiAgICAgIHJldHVybiBjdHg7XG4gICAgfSxcbiAgICBnZXQgYmdtR2FpbigpIHtcbiAgICAgIHJldHVybiBiZ21HYWluO1xuICAgIH0sXG4gICAgZ2V0IHNmeEdhaW4oKSB7XG4gICAgICByZXR1cm4gc2Z4R2FpbjtcbiAgICB9LFxuICAgIHVubG9jayxcbiAgICBhc3luYyBsb2FkKHRyYWNrcykge1xuICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4ge2xvYWRlZDogW10sIGZhaWxlZDogT2JqZWN0LmtleXModHJhY2tzKX07XG4gICAgICBjb25zdCBsb2FkZWQ6IHN0cmluZ1tdID0gW107XG4gICAgICBjb25zdCBmYWlsZWQ6IHN0cmluZ1tdID0gW107XG4gICAgICBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgICAgT2JqZWN0LmVudHJpZXModHJhY2tzKS5tYXAoKFtrZXksIHVybF0pID0+IHtcbiAgICAgICAgICByZWdpc3RlcmVkS2V5cy5hZGQoa2V5KTtcbiAgICAgICAgICBjb25zdCB0YXNrID0gKGFzeW5jICgpID0+IHtcbiAgICAgICAgICAgIGNvbnN0IGJ5dGVzID0gYXdhaXQgZmV0Y2hCeXRlcyh1cmwpO1xuICAgICAgICAgICAgaWYgKCFieXRlcyB8fCBkaXNwb3NlZCkge1xuICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBpZiAoY3R4KSB7XG4gICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgY29uc3QgYnVmID0gYXdhaXQgY3R4LmRlY29kZUF1ZGlvRGF0YShieXRlcy5zbGljZSgwKSk7XG4gICAgICAgICAgICAgICAgaWYgKGRpc3Bvc2VkKSB7XG4gICAgICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBkZWNvZGVkLnNldChrZXksIGJ1Zik7XG4gICAgICAgICAgICAgICAgbG9hZGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICByYXdCeXRlcy5zZXQoa2V5LCBieXRlcyk7XG4gICAgICAgICAgICBsb2FkZWQucHVzaChrZXkpO1xuICAgICAgICAgIH0pKCk7XG4gICAgICAgICAgY29uc3QgdHJhY2tlZCA9IHRhc2suZmluYWxseSgoKSA9PiB7XG4gICAgICAgICAgICBpZiAocGVuZGluZ0xvYWRzLmdldChrZXkpID09PSB0cmFja2VkKSB7XG4gICAgICAgICAgICAgIHBlbmRpbmdMb2Fkcy5kZWxldGUoa2V5KTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9KTtcbiAgICAgICAgICBwZW5kaW5nTG9hZHMuc2V0KGtleSwgdHJhY2tlZCk7XG4gICAgICAgICAgcmV0dXJuIHRyYWNrZWQ7XG4gICAgICAgIH0pLFxuICAgICAgKTtcbiAgICAgIHJldHVybiB7bG9hZGVkLCBmYWlsZWR9O1xuICAgIH0sXG4gICAgcGxheUJnbSxcbiAgICBzdG9wQmdtLFxuICAgIHBsYXlTZngoa2V5T3JVcmwsIG9wdHMgPSB7fSkge1xuICAgICAgaWYgKGRpc3Bvc2VkIHx8IG11dGVkKSByZXR1cm47XG4gICAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICAgIGlmICghYXVkaW9DdHggfHwgYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnIHx8ICFzZnhHYWluKSByZXR1cm47XG4gICAgICBjb25zdCBtaW5HYXAgPSBvcHRzLm1pbkdhcE1zID8/IGRlZmF1bHRTZnhNaW5HYXBNcztcbiAgICAgIGNvbnN0IHQgPSBub3coKTtcbiAgICAgIGNvbnN0IHByZXYgPSBsYXN0U2Z4QXQuZ2V0KGtleU9yVXJsKTtcbiAgICAgIGlmIChtaW5HYXAgPiAwICYmIHByZXYgIT09IHVuZGVmaW5lZCAmJiB0IC0gcHJldiA8IG1pbkdhcCkgcmV0dXJuO1xuICAgICAgbGFzdFNmeEF0LnNldChrZXlPclVybCwgdCk7XG5cbiAgICAgIHZvaWQgcmVzb2x2ZUJ1ZmZlcihrZXlPclVybCkudGhlbigoYnVmZmVyKSA9PiB7XG4gICAgICAgIGlmIChkaXNwb3NlZCB8fCBtdXRlZCB8fCAhYnVmZmVyIHx8ICFjdHggfHwgIXNmeEdhaW4pIHJldHVybjtcbiAgICAgICAgY29uc3Qgc291cmNlID0gY3R4LmNyZWF0ZUJ1ZmZlclNvdXJjZSgpO1xuICAgICAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgICAgc291cmNlLmJ1ZmZlciA9IGJ1ZmZlcjtcbiAgICAgICAgY29uc3QgYmFzZVJhdGUgPSBvcHRzLnJhdGUgPz8gMTtcbiAgICAgICAgY29uc3Qgaml0dGVyID0gb3B0cy5qaXR0ZXIgPz8gMDtcbiAgICAgICAgaWYgKHNvdXJjZS5wbGF5YmFja1JhdGUpIHtcbiAgICAgICAgICBzb3VyY2UucGxheWJhY2tSYXRlLnZhbHVlID1cbiAgICAgICAgICAgIGppdHRlciA+IDBcbiAgICAgICAgICAgICAgPyBNYXRoLm1heCgwLjI1LCBiYXNlUmF0ZSArIChNYXRoLnJhbmRvbSgpICogMiAtIDEpICogaml0dGVyKVxuICAgICAgICAgICAgICA6IGJhc2VSYXRlO1xuICAgICAgICB9XG4gICAgICAgIGdhaW4uZ2Fpbi52YWx1ZSA9IGNsYW1wMDEob3B0cy52b2x1bWUgPz8gMSk7XG4gICAgICAgIHNvdXJjZS5jb25uZWN0KGdhaW4pO1xuICAgICAgICBnYWluLmNvbm5lY3Qoc2Z4R2Fpbik7XG4gICAgICAgIHNvdXJjZS5zdGFydCgpO1xuICAgICAgfSk7XG4gICAgfSxcbiAgICBzZXRNdXRlZChuZXh0KSB7XG4gICAgICBtdXRlRXhwbGljaXRseVNldCA9IHRydWU7XG4gICAgICBtdXRlZCA9IEJvb2xlYW4obmV4dCk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIGlmIChtdXRlU3RvcmFnZUtleSkgd3JpdGVTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXksIG11dGVkKTtcbiAgICB9LFxuICAgIHRvZ2dsZU11dGUoKSB7XG4gICAgICBtdXRlRXhwbGljaXRseVNldCA9IHRydWU7XG4gICAgICBtdXRlZCA9ICFtdXRlZDtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgICAgaWYgKG11dGVTdG9yYWdlS2V5KSB3cml0ZVNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSwgbXV0ZWQpO1xuICAgICAgcmV0dXJuIG11dGVkO1xuICAgIH0sXG4gICAgaXNNdXRlZDogKCkgPT4gbXV0ZWQsXG4gICAgc2V0QmdtVm9sdW1lKHZvbHVtZSkge1xuICAgICAgYmdtVm9sdW1lID0gY2xhbXAwMSh2b2x1bWUpO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgfSxcbiAgICBzZXRTZnhWb2x1bWUodm9sdW1lKSB7XG4gICAgICBzZnhWb2x1bWUgPSBjbGFtcDAxKHZvbHVtZSk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICB9LFxuICAgIGRpc3Bvc2UoKSB7XG4gICAgICBkaXNwb3NlZCA9IHRydWU7XG4gICAgICBzdG9wQmdtKCk7XG4gICAgICBhYm9ydC5hYm9ydCgpO1xuICAgICAgY29uc3QgdG9DbG9zZSA9IGN0eDtcbiAgICAgIGN0eCA9IG51bGw7XG4gICAgICBtYXN0ZXJHYWluID0gbnVsbDtcbiAgICAgIGJnbUdhaW4gPSBudWxsO1xuICAgICAgc2Z4R2FpbiA9IG51bGw7XG4gICAgICB2b2lkIHRvQ2xvc2U/LmNsb3NlPy4oKS5jYXRjaCgoKSA9PiB7fSk7XG4gICAgfSxcbiAgfTtcbn1cbiIsICJpbXBvcnQgeyBjcmVhdGVBdWRpbywgdHlwZSBBdWRpb01hbmFnZXIgfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvJztcbmltcG9ydCB7IEdhbWVTZXR0aW5ncyB9IGZyb20gJy4vdHlwZXMnO1xuXG5leHBvcnQgdHlwZSBTZnhOYW1lID1cbiAgfCAndGFwJ1xuICB8ICdidG4nXG4gIHwgJ3BsYWNlJ1xuICB8ICdub3RlJ1xuICB8ICdlcmFzZSdcbiAgfCAnbWlzdGFrZSdcbiAgfCAnaGludCdcbiAgfCAnY29tcGxldGUnO1xuXG5leHBvcnQgY2xhc3MgU3Vkb2t1QXVkaW8ge1xuICBwcml2YXRlIG1ncjogQXVkaW9NYW5hZ2VyO1xuICBwcml2YXRlIGxvYWRlZCA9IGZhbHNlO1xuICBwcml2YXRlIGxvYWRpbmdQcm9taXNlOiBQcm9taXNlPHZvaWQ+IHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgbXVzaWNFbmFibGVkID0gdHJ1ZTtcbiAgcHJpdmF0ZSBzZnhFbmFibGVkID0gdHJ1ZTtcbiAgcHJpdmF0ZSBiZ21TdGFydGVkID0gZmFsc2U7XG5cbiAgY29uc3RydWN0b3IoKSB7XG4gICAgdGhpcy5tZ3IgPSBjcmVhdGVBdWRpbyh7XG4gICAgICBiZ21Wb2x1bWU6IDAuMjQsXG4gICAgICBzZnhWb2x1bWU6IDAuNjUsXG4gICAgICBkZWZhdWx0U2Z4TWluR2FwTXM6IDM1LFxuICAgIH0pO1xuICB9XG5cbiAgcHVibGljIGFwcGx5U2V0dGluZ3Moc2V0dGluZ3M6IEdhbWVTZXR0aW5ncyk6IHZvaWQge1xuICAgIHRoaXMubXVzaWNFbmFibGVkID0gc2V0dGluZ3MubXVzaWNFbmFibGVkO1xuICAgIHRoaXMuc2Z4RW5hYmxlZCA9IHNldHRpbmdzLnNmeEVuYWJsZWQ7XG4gICAgaWYgKCF0aGlzLm11c2ljRW5hYmxlZCkge1xuICAgICAgdGhpcy5tZ3Iuc3RvcEJnbSgyMDApO1xuICAgICAgdGhpcy5iZ21TdGFydGVkID0gZmFsc2U7XG4gICAgfSBlbHNlIGlmICh0aGlzLmxvYWRlZCAmJiB0aGlzLm1nci5jb250ZXh0ICYmICF0aGlzLmJnbVN0YXJ0ZWQpIHtcbiAgICAgIHRoaXMuc3RhcnRCZ20oKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgdW5sb2NrQW5kTG9hZCgpOiB2b2lkIHtcbiAgICB2b2lkIHRoaXMubWdyLnVubG9jaygpO1xuICAgIGlmICghdGhpcy5sb2FkaW5nUHJvbWlzZSkge1xuICAgICAgdGhpcy5sb2FkaW5nUHJvbWlzZSA9IHRoaXMubWdyXG4gICAgICAgIC5sb2FkKHtcbiAgICAgICAgICBiZ206ICdhc3NldHMvYXVkaW8vYmdtX2NhbG0ubXAzJyxcbiAgICAgICAgICB0YXA6ICdhc3NldHMvYXVkaW8vdGFwLndhdicsXG4gICAgICAgICAgYnRuOiAnYXNzZXRzL2F1ZGlvL2J0bi53YXYnLFxuICAgICAgICAgIHBsYWNlOiAnYXNzZXRzL2F1ZGlvL3BsYWNlLndhdicsXG4gICAgICAgICAgbm90ZTogJ2Fzc2V0cy9hdWRpby9ub3RlLndhdicsXG4gICAgICAgICAgZXJhc2U6ICdhc3NldHMvYXVkaW8vZXJhc2Uud2F2JyxcbiAgICAgICAgICBtaXN0YWtlOiAnYXNzZXRzL2F1ZGlvL21pc3Rha2Uud2F2JyxcbiAgICAgICAgICBoaW50OiAnYXNzZXRzL2F1ZGlvL2hpbnQud2F2JyxcbiAgICAgICAgICBjb21wbGV0ZTogJ2Fzc2V0cy9hdWRpby9jb21wbGV0ZS53YXYnLFxuICAgICAgICB9KVxuICAgICAgICAudGhlbigoKSA9PiB7XG4gICAgICAgICAgdGhpcy5sb2FkZWQgPSB0cnVlO1xuICAgICAgICAgIGlmICh0aGlzLm11c2ljRW5hYmxlZCAmJiAhdGhpcy5iZ21TdGFydGVkKSB7XG4gICAgICAgICAgICB0aGlzLnN0YXJ0QmdtKCk7XG4gICAgICAgICAgfVxuICAgICAgICB9KVxuICAgICAgICAuY2F0Y2goKCkgPT4ge1xuICAgICAgICAgIC8vIEF1ZGlvIGxvYWQgZmFpbHVyZSBzaG91bGQgbmV2ZXIgYmxvY2sgZ2FtZXBsYXlcbiAgICAgICAgfSk7XG4gICAgfSBlbHNlIGlmICh0aGlzLmxvYWRlZCAmJiB0aGlzLm11c2ljRW5hYmxlZCAmJiAhdGhpcy5iZ21TdGFydGVkKSB7XG4gICAgICB0aGlzLnN0YXJ0QmdtKCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzdGFydEJnbSgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMubXVzaWNFbmFibGVkIHx8ICF0aGlzLmxvYWRlZCkgcmV0dXJuO1xuICAgIHRoaXMuYmdtU3RhcnRlZCA9IHRydWU7XG4gICAgdGhpcy5tZ3IucGxheUJnbSgnYmdtJywgeyBsb29wOiB0cnVlLCB2b2x1bWU6IDAuMjQsIGZhZGVNczogNTAwIH0pO1xuICB9XG5cbiAgcHVibGljIHBsYXkobmFtZTogU2Z4TmFtZSk6IHZvaWQge1xuICAgIGlmICghdGhpcy5zZnhFbmFibGVkKSByZXR1cm47XG4gICAgaWYgKCF0aGlzLmxvYWRlZCkge1xuICAgICAgdGhpcy51bmxvY2tBbmRMb2FkKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IGppdHRlciA9IG5hbWUgPT09ICd0YXAnIHx8IG5hbWUgPT09ICdub3RlJyA/IDAuMDQgOiAwLjAxNTtcbiAgICB0aGlzLm1nci5wbGF5U2Z4KG5hbWUsIHsgaml0dGVyIH0pO1xuICB9XG59XG4iLCAiZXhwb3J0IHR5cGUgTGFuZ3VhZ2UgPSAnZW4nIHwgJ3poJztcblxuZXhwb3J0IHR5cGUgVmFyaWFudElkID1cbiAgfCAnY2xhc3NpYydcbiAgfCAna2lsbGVyJ1xuICB8ICdqaWdzYXcnXG4gIHwgJ2NvbnNlY3V0aXZlJ1xuICB8ICdub25jb25zZWN1dGl2ZSdcbiAgfCAnd2luZG93J1xuICB8ICdza3lzY3JhcGVyJ1xuICB8ICdhcnJvdydcbiAgfCAnZGlhZ29uYWwnXG4gIHwgJ29kZGV2ZW4nXG4gIHwgJ3NhbXVyYWknXG4gIHwgJ2N1YmVuZXQnO1xuXG5leHBvcnQgdHlwZSBHcmlkU2l6ZSA9IDQgfCA2IHwgOSB8IDEyIHwgMTY7XG5leHBvcnQgdHlwZSBEaWZmaWN1bHR5SWQgPSAnZWFzeScgfCAnbWVkaXVtJyB8ICdoYXJkJyB8ICdleHBlcnQnO1xuZXhwb3J0IHR5cGUgU2NyZWVuSWQgPVxuICB8ICd0aXRsZSdcbiAgfCAnc2l6ZSdcbiAgfCAnZGlmZmljdWx0eSdcbiAgfCAncGxheWluZydcbiAgfCAnZ2FtZW92ZXInXG4gIHwgJ2xlYWRlcmJvYXJkJztcblxuZXhwb3J0IGludGVyZmFjZSBWYXJpYW50Q29uZmlnIHtcbiAgaWQ6IFZhcmlhbnRJZDtcbiAgbmFtZTogc3RyaW5nO1xuICBzaG9ydE5hbWU6IHN0cmluZztcbiAgdGFnbGluZTogc3RyaW5nO1xuICBydWxlU3VtbWFyeTogc3RyaW5nO1xuICBzdXBwb3J0c1NpemVzOiBib29sZWFuO1xuICBkZWZhdWx0U2l6ZTogR3JpZFNpemU7XG4gIHNjb3JlTXVsdGlwbGllcjogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEdyaWRTaXplQ29uZmlnIHtcbiAgc2l6ZTogR3JpZFNpemU7XG4gIGxhYmVsOiBzdHJpbmc7XG4gIGJveFJvd3M6IG51bWJlcjtcbiAgYm94Q29sczogbnVtYmVyO1xuICBzeW1ib2xzRGVzYzogc3RyaW5nO1xuICBzY29yZU11bHRpcGxpZXI6IG51bWJlcjtcbiAgcGFyU2Vjb25kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgbnVtYmVyPjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBEaWZmaWN1bHR5Q29uZmlnIHtcbiAgaWQ6IERpZmZpY3VsdHlJZDtcbiAgbmFtZTogc3RyaW5nO1xuICBtdWx0aXBsaWVyOiBudW1iZXI7XG4gIHRhZ2xpbmU6IHN0cmluZztcbiAgY2x1ZVJhdGlvOiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgS2lsbGVyQ2FnZSB7XG4gIGlkOiBudW1iZXI7XG4gIGNlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPjtcbiAgc3VtOiBudW1iZXI7XG4gIGFuY2hvcjogW251bWJlciwgbnVtYmVyXTtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBBcnJvd0NsdWUge1xuICBidWxiOiBbbnVtYmVyLCBudW1iZXJdO1xuICBzaGFmdDogQXJyYXk8W251bWJlciwgbnVtYmVyXT47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgU2t5c2NyYXBlckNsdWVzIHtcbiAgdG9wOiBudW1iZXJbXTtcbiAgYm90dG9tOiBudW1iZXJbXTtcbiAgbGVmdDogbnVtYmVyW107XG4gIHJpZ2h0OiBudW1iZXJbXTtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBQdXp6bGVEYXRhIHtcbiAgdmFyaWFudDogVmFyaWFudElkO1xuICAvKiogUHJpbWFyeSBzeW1ib2wgc2l6ZSAvIG5vbWluYWwgc2l6ZSAoZS5nLiA5IGZvciA5eDksIFNhbXVyYWksIEN1YmVOZXQ7IDYgZm9yIFNreXNjcmFwZXIpICovXG4gIHNpemU6IEdyaWRTaXplO1xuICAvKiogQWN0dWFsIGdyaWQgZGltZW5zaW9ucyAocm93cyB4IGNvbHMpLiBFcXVhbHMgc2l6ZSB4IHNpemUgZm9yIHN0YW5kYXJkIGJvYXJkczsgMjF4MjEgZm9yIFNhbXVyYWk7IDl4MTIgZm9yIEN1YmVOZXQgKi9cbiAgcm93czogbnVtYmVyO1xuICBjb2xzOiBudW1iZXI7XG4gIC8qKiBIaWdoZXN0IGRpZ2l0ICgxLi5tYXhEaWdpdCkgKi9cbiAgbWF4RGlnaXQ6IG51bWJlcjtcbiAgYm94Um93czogbnVtYmVyO1xuICBib3hDb2xzOiBudW1iZXI7XG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZDtcbiAgc29sdXRpb246IG51bWJlcltdW107XG4gIGdpdmVuczogbnVtYmVyW11bXTtcbiAgLyoqIE9wdGlvbmFsIG1hc2sgb2YgcGxheWFibGUgY2VsbHMgZm9yIG5vbi1yZWN0YW5ndWxhciBib2FyZHMgKFNhbXVyYWksIEN1YmVOZXQpICovXG4gIGFjdGl2ZU1hc2s/OiBib29sZWFuW11bXTtcbiAgLyoqIEZvciBvZGQtZXZlbiB2YXJpYW50OiAwID0gdW5tYXJrZWQsIDEgPSBvZGQgKGNpcmNsZSksIDIgPSBldmVuIChzcXVhcmUpICovXG4gIG9kZEV2ZW5NYXA/OiBudW1iZXJbXVtdO1xuICAvKiogRm9yIGtpbGxlciB2YXJpYW50ICovXG4gIGNhZ2VzPzogS2lsbGVyQ2FnZVtdO1xuICAvKiogRm9yIGppZ3NhdyB2YXJpYW50OiByZWdpb24gaWQgMC4uOCBwZXIgY2VsbCAqL1xuICByZWdpb25NYXA/OiBudW1iZXJbXVtdO1xuICAvKiogRm9yIGNvbnNlY3V0aXZlIHZhcmlhbnQ6IGhvcml6b250YWwgbWFya2VycyBiZXR3ZWVuIChyLGMpIGFuZCAocixjKzEpICovXG4gIGNvbnNlY3V0aXZlSD86IGJvb2xlYW5bXVtdO1xuICAvKiogRm9yIGNvbnNlY3V0aXZlIHZhcmlhbnQ6IHZlcnRpY2FsIG1hcmtlcnMgYmV0d2VlbiAocixjKSBhbmQgKHIrMSxjKSAqL1xuICBjb25zZWN1dGl2ZVY/OiBib29sZWFuW11bXTtcbiAgLyoqIEZvciBza3lzY3JhcGVyIHZhcmlhbnQ6IG91dGVyIHZpc2liaWxpdHkgY2x1ZXMgKDAgPSBoaWRkZW4pICovXG4gIHNreXNjcmFwZXJzPzogU2t5c2NyYXBlckNsdWVzO1xuICAvKiogRm9yIGFycm93IHZhcmlhbnQgKi9cbiAgYXJyb3dzPzogQXJyb3dDbHVlW107XG4gIHRvdGFsQmxhbmtzOiBudW1iZXI7XG4gIC8qKiAxLWluZGV4ZWQgcHJvZ3Jlc3NpdmUgcHV6emxlIHN0YWdlIHdpdGhpbiB0aGlzICh2YXJpYW50LCBzaXplLCBkaWZmaWN1bHR5KSAqL1xuICBzdGFnZTogbnVtYmVyO1xuICAvKiogRXN0aW1hdGVkIGxvZ2ljYWwgZGVkdWN0aW9uIGRpZmZpY3VsdHkgcmF0aW5nICovXG4gIGRpZmZpY3VsdHlSYXRpbmc6IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBNb3ZlUmVjb3JkIHtcbiAgcm93OiBudW1iZXI7XG4gIGNvbDogbnVtYmVyO1xuICBwcmV2VmFsdWU6IG51bWJlcjtcbiAgcHJldk5vdGVzOiBudW1iZXJbXTtcbiAgbmV3VmFsdWU6IG51bWJlcjtcbiAgbmV3Tm90ZXM6IG51bWJlcltdO1xuICB3YXNDb3JyZWN0OiBib29sZWFuO1xuICAvKiogTm90ZXMgY2xlYXJlZCBmcm9tIHBlZXIgY2VsbHMgd2hlbiBhIGNvcnJlY3QgZGlnaXQgd2FzIHBsYWNlZCAqL1xuICBjbGVhcmVkUGVlck5vdGVzOiBBcnJheTx7IHJvdzogbnVtYmVyOyBjb2w6IG51bWJlcjsgZGlnaXQ6IG51bWJlciB9Pjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBMZWFkZXJib2FyZEVudHJ5IHtcbiAgaWQ6IHN0cmluZztcbiAgbmlja25hbWU6IHN0cmluZztcbiAgdmFyaWFudDogVmFyaWFudElkO1xuICBzaXplOiBHcmlkU2l6ZTtcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkO1xuICBzY29yZTogbnVtYmVyO1xuICB0aW1lU2Vjb25kczogbnVtYmVyO1xuICBtaXN0YWtlczogbnVtYmVyO1xuICBjcmVhdGVkQXQ6IG51bWJlcjtcbiAgaXNTZWVkPzogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBHYW1lU2V0dGluZ3Mge1xuICBsYW5ndWFnZTogTGFuZ3VhZ2U7XG4gIG11c2ljRW5hYmxlZDogYm9vbGVhbjtcbiAgc2Z4RW5hYmxlZDogYm9vbGVhbjtcbiAgYXV0b0NsZWFyTm90ZXM6IGJvb2xlYW47XG4gIGhpZ2hsaWdodFNhbWVEaWdpdHM6IGJvb2xlYW47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgU2NvcmVCcmVha2Rvd24ge1xuICBiYXNlUG9pbnRzOiBudW1iZXI7XG4gIHRpbWVCb251czogbnVtYmVyO1xuICBhY2N1cmFjeUJvbnVzOiBudW1iZXI7XG4gIGRpZmZpY3VsdHlNdWx0aXBsaWVyOiBudW1iZXI7XG4gIHRvdGFsU2NvcmU6IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBHYW1lSGFuZGxlIHtcbiAgc3RhdGU6IHtcbiAgICBzY3JlZW46ICd0aXRsZScgfCAncGxheWluZycgfCAnZ2FtZW92ZXInO1xuICAgIHN1YlNjcmVlbjogU2NyZWVuSWQ7XG4gICAgbGFuZ3VhZ2U6IExhbmd1YWdlO1xuICAgIHNjb3JlOiBudW1iZXI7XG4gICAgbGl2ZXM6IG51bWJlcjtcbiAgICBtaXN0YWtlczogbnVtYmVyO1xuICAgIG1heE1pc3Rha2VzOiBudW1iZXI7XG4gICAgdmFyaWFudDogVmFyaWFudElkO1xuICAgIHNpemU6IEdyaWRTaXplO1xuICAgIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZDtcbiAgICBwdXp6bGVTdGFnZTogbnVtYmVyO1xuICAgIGRpZmZpY3VsdHlSYXRpbmc6IG51bWJlcjtcbiAgICBlbGFwc2VkU2Vjb25kczogbnVtYmVyO1xuICAgIGZpbGxlZENvdW50OiBudW1iZXI7XG4gICAgdG90YWxCbGFua3M6IG51bWJlcjtcbiAgICBoaW50c0xlZnQ6IG51bWJlcjtcbiAgICBub3Rlc01vZGU6IGJvb2xlYW47XG4gICAgcGF1c2VkOiBib29sZWFuO1xuICAgIHdvbjogYm9vbGVhbjtcbiAgICBwbGF5ZXJOYW1lOiBzdHJpbmc7XG4gICAgcGxheWVyOiB7IHJvdzogbnVtYmVyOyBjb2w6IG51bWJlciB9O1xuICB9O1xuICBzaW0oc2Vjb25kczogbnVtYmVyKTogdm9pZDtcbiAgcGF1c2UoKTogdm9pZDtcbiAgcmVzdW1lKCk6IHZvaWQ7XG4gIHNldExhbmd1YWdlKGxhbmc6IExhbmd1YWdlKTogdm9pZDtcbiAgc3RhcnRRdWlja0dhbWUodmFyaWFudD86IFZhcmlhbnRJZCwgc2l6ZT86IEdyaWRTaXplLCBkaWZmaWN1bHR5PzogRGlmZmljdWx0eUlkKTogdm9pZDtcbiAgc2VsZWN0Q2VsbChyb3c6IG51bWJlciwgY29sOiBudW1iZXIpOiB2b2lkO1xuICBlbnRlckRpZ2l0KGRpZ2l0OiBudW1iZXIpOiB2b2lkO1xuICBzb2x2ZU5leHRDZWxsKCk6IGJvb2xlYW47XG59XG5cbmRlY2xhcmUgZ2xvYmFsIHtcbiAgaW50ZXJmYWNlIFdpbmRvdyB7XG4gICAgZ2FtZT86IEdhbWVIYW5kbGU7XG4gIH1cbn1cblxuZXhwb3J0IGNvbnN0IFZBUklBTlRTOiBWYXJpYW50Q29uZmlnW10gPSBbXG4gIHtcbiAgICBpZDogJ2NsYXNzaWMnLFxuICAgIG5hbWU6ICdDbGFzc2ljIFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnQ2xhc3NpYycsXG4gICAgdGFnbGluZTogJzRcdTAwRDc0IHRvIDE2XHUwMEQ3MTYgZ3JpZHMnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnRXZlcnkgcm93LCBjb2x1bW4sIGFuZCBib3ggY29udGFpbnMgZWFjaCBzeW1ib2wgb25jZS4nLFxuICAgIHN1cHBvcnRzU2l6ZXM6IHRydWUsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjAsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2tpbGxlcicsXG4gICAgbmFtZTogJ0tpbGxlciBTdWRva3UnLFxuICAgIHNob3J0TmFtZTogJ0tpbGxlcicsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5IFN1bSBDYWdlcycsXG4gICAgcnVsZVN1bW1hcnk6ICdEaWdpdHMgaW5zaWRlIGVhY2ggZGFzaGVkIGNhZ2UgY2Fubm90IHJlcGVhdCBhbmQgbXVzdCBzdW0gdG8gdGhlIGNvcm5lciBjbHVlLicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjQ1LFxuICB9LFxuICB7XG4gICAgaWQ6ICdqaWdzYXcnLFxuICAgIG5hbWU6ICdKaWdzYXcgU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdKaWdzYXcnLFxuICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBJcnJlZ3VsYXIgUmVnaW9ucycsXG4gICAgcnVsZVN1bW1hcnk6ICdTdGFuZGFyZCAzXHUwMEQ3MyBib3hlcyBhcmUgcmVwbGFjZWQgYnkgOSBpcnJlZ3VsYXIgY29ubmVjdGVkIHJlZ2lvbnMuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMzUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2NvbnNlY3V0aXZlJyxcbiAgICBuYW1lOiAnQ29uc2VjdXRpdmUgU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdDb25zZWN1dGl2ZScsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5IEFkamFjZW50IFx1MDBCMTEgQmFycycsXG4gICAgcnVsZVN1bW1hcnk6ICdCYXJzIG1hcmsgYWxsIG9ydGhvZ29uYWxseSBhZGphY2VudCBjZWxscyB3aG9zZSBkaWdpdHMgZGlmZmVyIGJ5IDEuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMzUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ25vbmNvbnNlY3V0aXZlJyxcbiAgICBuYW1lOiAnTm9uLUNvbnNlY3V0aXZlJyxcbiAgICBzaG9ydE5hbWU6ICdOb24tQ29uc2VjJyxcbiAgICB0YWdsaW5lOiAnOVx1MDBENzkgTm8gQWRqYWNlbnQgXHUwMEIxMScsXG4gICAgcnVsZVN1bW1hcnk6ICdObyB0d28gb3J0aG9nb25hbGx5IGFkamFjZW50IGNlbGxzIG1heSBjb250YWluIGNvbnNlY3V0aXZlIGRpZ2l0cy4nLFxuICAgIHN1cHBvcnRzU2l6ZXM6IGZhbHNlLFxuICAgIGRlZmF1bHRTaXplOiA5LFxuICAgIHNjb3JlTXVsdGlwbGllcjogMS40LFxuICB9LFxuICB7XG4gICAgaWQ6ICd3aW5kb3cnLFxuICAgIG5hbWU6ICdXaW5kb3cgKEh5cGVyKScsXG4gICAgc2hvcnROYW1lOiAnV2luZG93JyxcbiAgICB0YWdsaW5lOiAnOVx1MDBENzkgKyA0IElubmVyIFdpbmRvd3MnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnVGhlIDQgc2hhZGVkIG92ZXJsYXBwaW5nIDNcdTAwRDczIGlubmVyIHdpbmRvd3MgbXVzdCBhbHNvIGNvbnRhaW4gMVx1MjAxMzkuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMzUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NreXNjcmFwZXInLFxuICAgIG5hbWU6ICdTa3lzY3JhcGVyIFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnU2t5c2NyYXBlcicsXG4gICAgdGFnbGluZTogJzZcdTAwRDc2IFZpc2liaWxpdHkgQ2x1ZXMnLFxuICAgIHJ1bGVTdW1tYXJ5OiAnT3V0ZXIgbnVtYmVycyB0ZWxsIGhvdyBtYW55IHRhbGxlciBkaWdpdHMgYXJlIHZpc2libGUgZnJvbSB0aGF0IGVkZ2UuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogNixcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMyxcbiAgfSxcbiAge1xuICAgIGlkOiAnYXJyb3cnLFxuICAgIG5hbWU6ICdBcnJvdyBTdWRva3UnLFxuICAgIHNob3J0TmFtZTogJ0Fycm93JyxcbiAgICB0YWdsaW5lOiAnOVx1MDBENzkgU3VtIEFycm93cycsXG4gICAgcnVsZVN1bW1hcnk6ICdEaWdpdHMgYWxvbmcgZWFjaCBhcnJvdyBzaGFmdCBtdXN0IGFkZCB1cCB0byB0aGUgZGlnaXQgaW4gaXRzIGNpcmNsZS4nLFxuICAgIHN1cHBvcnRzU2l6ZXM6IGZhbHNlLFxuICAgIGRlZmF1bHRTaXplOiA5LFxuICAgIHNjb3JlTXVsdGlwbGllcjogMS40LFxuICB9LFxuICB7XG4gICAgaWQ6ICdkaWFnb25hbCcsXG4gICAgbmFtZTogJ0RpYWdvbmFsIChYLVN1ZG9rdSknLFxuICAgIHNob3J0TmFtZTogJ0RpYWdvbmFsJyxcbiAgICB0YWdsaW5lOiAnOVx1MDBENzkgKyBCb3RoIERpYWdvbmFscycsXG4gICAgcnVsZVN1bW1hcnk6ICdCb3RoIG1haW4gWC1kaWFnb25hbHMgbXVzdCBhbHNvIGNvbnRhaW4gZGlnaXRzIDFcdTIwMTM5LicsXG4gICAgc3VwcG9ydHNTaXplczogZmFsc2UsXG4gICAgZGVmYXVsdFNpemU6IDksXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjI1LFxuICB9LFxuICB7XG4gICAgaWQ6ICdvZGRldmVuJyxcbiAgICBuYW1lOiAnT2RkLUV2ZW4gU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdPZGQtRXZlbicsXG4gICAgdGFnbGluZTogJzlcdTAwRDc5IFBhcml0eSBNYXJrZXJzJyxcbiAgICBydWxlU3VtbWFyeTogJ0NpcmNsZXMgaG9sZCBvZGQgZGlnaXRzICgxLDMsNSw3LDkpOyBzcXVhcmVzIGhvbGQgZXZlbiAoMiw0LDYsOCkuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMixcbiAgfSxcbiAge1xuICAgIGlkOiAnc2FtdXJhaScsXG4gICAgbmFtZTogJ1NhbXVyYWkgU3Vkb2t1JyxcbiAgICBzaG9ydE5hbWU6ICdTYW11cmFpJyxcbiAgICB0YWdsaW5lOiAnNSBPdmVybGFwcGluZyA5XHUwMEQ3OSBHcmlkcycsXG4gICAgcnVsZVN1bW1hcnk6ICdGaXZlIDlcdTAwRDc5IGdyaWRzIHNoYXJlIGZvdXIgM1x1MDBENzMgY29ybmVyIGJveGVzLiBQaW5jaC9idXR0b25zIHRvIHpvb20uJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDIuMixcbiAgfSxcbiAge1xuICAgIGlkOiAnY3ViZW5ldCcsXG4gICAgbmFtZTogJ0N1YmUgTmV0IDNEIFN1ZG9rdScsXG4gICAgc2hvcnROYW1lOiAnQ3ViZSBOZXQnLFxuICAgIHRhZ2xpbmU6ICc2LUZhY2UgVW5mb2xkZWQgQ3ViZScsXG4gICAgcnVsZVN1bW1hcnk6ICdFYWNoIDNcdTAwRDczIGZhY2UgaG9sZHMgMVx1MjAxMzk7IHJvd3MgYW5kIGNvbHVtbnMgd3JhcCBhY3Jvc3MgYWRqYWNlbnQgZmFjZXMuJyxcbiAgICBzdXBwb3J0c1NpemVzOiBmYWxzZSxcbiAgICBkZWZhdWx0U2l6ZTogOSxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuNixcbiAgfSxcbl07XG5cbmV4cG9ydCBjb25zdCBHUklEX1NJWkVTOiBHcmlkU2l6ZUNvbmZpZ1tdID0gW1xuICB7XG4gICAgc2l6ZTogNCxcbiAgICBsYWJlbDogJzRcdTAwRDc0IE1pbmknLFxuICAgIGJveFJvd3M6IDIsXG4gICAgYm94Q29sczogMixcbiAgICBzeW1ib2xzRGVzYzogJzEgXHUyMDEzIDQnLFxuICAgIHNjb3JlTXVsdGlwbGllcjogMC42LFxuICAgIHBhclNlY29uZHM6IHsgZWFzeTogNDUsIG1lZGl1bTogNzUsIGhhcmQ6IDExMCwgZXhwZXJ0OiAxNTAgfSxcbiAgfSxcbiAge1xuICAgIHNpemU6IDYsXG4gICAgbGFiZWw6ICc2XHUwMEQ3NiBTd2lmdCcsXG4gICAgYm94Um93czogMixcbiAgICBib3hDb2xzOiAzLFxuICAgIHN5bWJvbHNEZXNjOiAnMSBcdTIwMTMgNicsXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAwLjg1LFxuICAgIHBhclNlY29uZHM6IHsgZWFzeTogMTIwLCBtZWRpdW06IDE4MCwgaGFyZDogMjYwLCBleHBlcnQ6IDM2MCB9LFxuICB9LFxuICB7XG4gICAgc2l6ZTogOSxcbiAgICBsYWJlbDogJzlcdTAwRDc5IFN0YW5kYXJkJyxcbiAgICBib3hSb3dzOiAzLFxuICAgIGJveENvbHM6IDMsXG4gICAgc3ltYm9sc0Rlc2M6ICcxIFx1MjAxMyA5JyxcbiAgICBzY29yZU11bHRpcGxpZXI6IDEuMCxcbiAgICBwYXJTZWNvbmRzOiB7IGVhc3k6IDMwMCwgbWVkaXVtOiA0ODAsIGhhcmQ6IDcyMCwgZXhwZXJ0OiAxMDIwIH0sXG4gIH0sXG4gIHtcbiAgICBzaXplOiAxMixcbiAgICBsYWJlbDogJzEyXHUwMEQ3MTIgR3JhbmQnLFxuICAgIGJveFJvd3M6IDMsXG4gICAgYm94Q29sczogNCxcbiAgICBzeW1ib2xzRGVzYzogJzFcdTIwMTM5LCBBXHUyMDEzQycsXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAxLjYsXG4gICAgcGFyU2Vjb25kczogeyBlYXN5OiA2MDAsIG1lZGl1bTogOTAwLCBoYXJkOiAxMjAwLCBleHBlcnQ6IDE2NTAgfSxcbiAgfSxcbiAge1xuICAgIHNpemU6IDE2LFxuICAgIGxhYmVsOiAnMTZcdTAwRDcxNiBNYXN0ZXInLFxuICAgIGJveFJvd3M6IDQsXG4gICAgYm94Q29sczogNCxcbiAgICBzeW1ib2xzRGVzYzogJzFcdTIwMTM5LCBBXHUyMDEzRycsXG4gICAgc2NvcmVNdWx0aXBsaWVyOiAyLjQsXG4gICAgcGFyU2Vjb25kczogeyBlYXN5OiA5NjAsIG1lZGl1bTogMTQwMCwgaGFyZDogMTgwMCwgZXhwZXJ0OiAyNDAwIH0sXG4gIH0sXG5dO1xuXG5leHBvcnQgY29uc3QgRElGRklDVUxUSUVTOiBEaWZmaWN1bHR5Q29uZmlnW10gPSBbXG4gIHtcbiAgICBpZDogJ2Vhc3knLFxuICAgIG5hbWU6ICdFYXN5JyxcbiAgICBtdWx0aXBsaWVyOiAxLFxuICAgIHRhZ2xpbmU6ICdSZWxheGVkIGxvZ2ljIFx1MDBCNyBHZW5lcm91cyBjbHVlcycsXG4gICAgY2x1ZVJhdGlvOiAwLjU2LFxuICB9LFxuICB7XG4gICAgaWQ6ICdtZWRpdW0nLFxuICAgIG5hbWU6ICdNZWRpdW0nLFxuICAgIG11bHRpcGxpZXI6IDIsXG4gICAgdGFnbGluZTogJ0JhbGFuY2VkIGNoYWxsZW5nZSBcdTAwQjcgMlx1MDBENyBTY29yZScsXG4gICAgY2x1ZVJhdGlvOiAwLjQ0LFxuICB9LFxuICB7XG4gICAgaWQ6ICdoYXJkJyxcbiAgICBuYW1lOiAnSGFyZCcsXG4gICAgbXVsdGlwbGllcjogMyxcbiAgICB0YWdsaW5lOiAnRGVlcCBkZWR1Y3Rpb24gXHUwMEI3IDNcdTAwRDcgU2NvcmUnLFxuICAgIGNsdWVSYXRpbzogMC4zNCxcbiAgfSxcbiAge1xuICAgIGlkOiAnZXhwZXJ0JyxcbiAgICBuYW1lOiAnRXhwZXJ0JyxcbiAgICBtdWx0aXBsaWVyOiA1LFxuICAgIHRhZ2xpbmU6ICdFeHRyZW1lIGRlZHVjdGlvbiBcdTAwQjcgNVx1MDBENyBTY29yZScsXG4gICAgY2x1ZVJhdGlvOiAwLjI1LFxuICB9LFxuXTtcblxuY29uc3QgU1lNQk9MUyA9ICcxMjM0NTY3ODlBQkNERUZHJztcblxuZXhwb3J0IGZ1bmN0aW9uIGRpZ2l0VG9TeW1ib2wodmFsOiBudW1iZXIpOiBzdHJpbmcge1xuICBpZiAodmFsIDwgMSB8fCB2YWwgPiBTWU1CT0xTLmxlbmd0aCkgcmV0dXJuICcnO1xuICByZXR1cm4gU1lNQk9MU1t2YWwgLSAxXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldFZhcmlhbnRDb25maWcoaWQ6IFZhcmlhbnRJZCk6IFZhcmlhbnRDb25maWcge1xuICByZXR1cm4gVkFSSUFOVFMuZmluZCgodikgPT4gdi5pZCA9PT0gaWQpID8/IFZBUklBTlRTWzBdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2V0R3JpZFNpemVDb25maWcoc2l6ZTogR3JpZFNpemUpOiBHcmlkU2l6ZUNvbmZpZyB7XG4gIHJldHVybiBHUklEX1NJWkVTLmZpbmQoKGcpID0+IGcuc2l6ZSA9PT0gc2l6ZSkgPz8gR1JJRF9TSVpFU1syXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldERpZmZpY3VsdHlDb25maWcoaWQ6IERpZmZpY3VsdHlJZCk6IERpZmZpY3VsdHlDb25maWcge1xuICByZXR1cm4gRElGRklDVUxUSUVTLmZpbmQoKGQpID0+IGQuaWQgPT09IGlkKSA/PyBESUZGSUNVTFRJRVNbMF07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBmb3JtYXRUaW1lKHRvdGFsU2Vjb25kczogbnVtYmVyKTogc3RyaW5nIHtcbiAgY29uc3QgcyA9IE1hdGgubWF4KDAsIE1hdGguZmxvb3IodG90YWxTZWNvbmRzKSk7XG4gIGNvbnN0IG1pbnMgPSBNYXRoLmZsb29yKHMgLyA2MCk7XG4gIGNvbnN0IHNlY3MgPSBzICUgNjA7XG4gIHJldHVybiBgJHtTdHJpbmcobWlucykucGFkU3RhcnQoMiwgJzAnKX06JHtTdHJpbmcoc2VjcykucGFkU3RhcnQoMiwgJzAnKX1gO1xufVxuIiwgImltcG9ydCB7IERpZmZpY3VsdHlJZCwgR3JpZFNpemUsIExhbmd1YWdlLCBWYXJpYW50SWQgfSBmcm9tICcuL3R5cGVzJztcblxuZXhwb3J0IGludGVyZmFjZSBWYXJpYW50VGV4dCB7XG4gIG5hbWU6IHN0cmluZztcbiAgc2hvcnROYW1lOiBzdHJpbmc7XG4gIHRhZ2xpbmU6IHN0cmluZztcbiAgcnVsZVN1bW1hcnk6IHN0cmluZztcbiAgbGVnZW5kSHRtbDogc3RyaW5nO1xuICBzaXplVGFnOiBzdHJpbmc7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgU2l6ZVRleHQge1xuICBsYWJlbDogc3RyaW5nO1xuICBzdWI6IHN0cmluZztcbn1cblxuZXhwb3J0IGludGVyZmFjZSBEaWZmVGV4dCB7XG4gIG5hbWU6IHN0cmluZztcbiAgdGFnbGluZTogc3RyaW5nO1xuICBwb2ludHNCYWRnZTogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFRyYW5zbGF0aW9uQnVuZGxlIHtcbiAgYXBwVGl0bGU6IHN0cmluZztcbiAgYXBwU3VidGl0bGU6IHN0cmluZztcbiAgbGVhZGVyYm9hcmQ6IHN0cmluZztcbiAgdG9nZ2xlU291bmQ6IHN0cmluZztcbiAgZmVhdHVyZWRNb2RlOiBzdHJpbmc7XG4gIGZlYXR1cmVkRGVzYzogc3RyaW5nO1xuICBzdGFydEdhbWU6IHN0cmluZztcbiAgc2VsZWN0VmFyaWFudEhlYWRpbmc6IHN0cmluZztcbiAgYmVzdFByZWZpeDogc3RyaW5nO1xuICB2YXJpYW50c0JhY2s6IHN0cmluZztcbiAgZ3JpZFNpemVCYWNrOiBzdHJpbmc7XG4gIGJhY2s6IHN0cmluZztcbiAgc3RlcDJvZjM6IHN0cmluZztcbiAgc3RlcDNvZjM6IHN0cmluZztcbiAgc3RlcDJvZjI6IHN0cmluZztcbiAgc2VsZWN0R3JpZFNpemU6IHN0cmluZztcbiAgc2VsZWN0R3JpZFNpemVEZXNjOiBzdHJpbmc7XG4gIHNlbGVjdERpZmZpY3VsdHk6IHN0cmluZztcbiAgYmVzdDogc3RyaW5nO1xuICBzY29yZTogc3RyaW5nO1xuICBtaXN0YWtlczogc3RyaW5nO1xuICB1bmRvOiBzdHJpbmc7XG4gIGVyYXNlOiBzdHJpbmc7XG4gIG5vdGVzOiBzdHJpbmc7XG4gIG5vdGVzT246IHN0cmluZztcbiAgbm90ZXNPZmY6IHN0cmluZztcbiAgaGludDogc3RyaW5nO1xuICBwYXVzZWRPdmVybGF5OiBzdHJpbmc7XG4gIGxvY2FsQXJlbmE6IHN0cmluZztcbiAgbGJTdWJ0aXRsZTogc3RyaW5nO1xuICBhbGxNb2Rlczogc3RyaW5nO1xuICBhbGxEaWZmaWN1bHRpZXM6IHN0cmluZztcbiAgbGJFbXB0eTogc3RyaW5nO1xuICBnYW1lUGF1c2VkOiBzdHJpbmc7XG4gIHJlc3VtZTogc3RyaW5nO1xuICByZXN0YXJ0UHV6emxlOiBzdHJpbmc7XG4gIGNoYW5nZU1vZGU6IHN0cmluZztcbiAgc2V0dGluZ3M6IHN0cmluZztcbiAgcGxheWVyTmFtZUxhYmVsOiBzdHJpbmc7XG4gIHBsYXllck5hbWVQbGFjZWhvbGRlcjogc3RyaW5nO1xuICBsYW5ndWFnZUxhYmVsOiBzdHJpbmc7XG4gIGJnTXVzaWM6IHN0cmluZztcbiAgc2Z4OiBzdHJpbmc7XG4gIGF1dG9DbGVhck5vdGVzOiBzdHJpbmc7XG4gIGhpZ2hsaWdodFNhbWU6IHN0cmluZztcbiAgZG9uZTogc3RyaW5nO1xuICBwdXp6bGVTb2x2ZWQ6IHN0cmluZztcbiAgbWlzdGFrZUxpbWl0OiBzdHJpbmc7XG4gIGJhc2VQbGFjZW1lbnQ6IHN0cmluZztcbiAgdGltZUJvbnVzOiBzdHJpbmc7XG4gIGFjY3VyYWN5Qm9udXM6IHN0cmluZztcbiAgZGlmZk11bHRpcGxpZXI6IHN0cmluZztcbiAgZmluYWxTY29yZTogc3RyaW5nO1xuICBwcm9ncmVzczogc3RyaW5nO1xuICBzY29yZVNvRmFyOiBzdHJpbmc7XG4gIGFyY2FkZU5pY2tuYW1lOiBzdHJpbmc7XG4gIG5pY2tuYW1lUGxhY2Vob2xkZXI6IHN0cmluZztcbiAgc2F2ZTogc3RyaW5nO1xuICBzYXZlZDogc3RyaW5nO1xuICBzYXZlZFRvTGI6IHN0cmluZztcbiAgc2Vjb25kQ2hhbmNlOiBzdHJpbmc7XG4gIG5ld1B1enpsZTogc3RyaW5nO1xuICB2aWV3TGVhZGVyYm9hcmQ6IHN0cmluZztcbiAgbWFpbk1lbnU6IHN0cmluZztcbiAgem9vbUZpdDogc3RyaW5nO1xuICBzYW11cmFpSGludDogc3RyaW5nO1xuICBjdWJlRmFjZXM6IHsgVTogc3RyaW5nOyBMOiBzdHJpbmc7IEY6IHN0cmluZzsgUjogc3RyaW5nOyBCOiBzdHJpbmc7IEQ6IHN0cmluZyB9O1xuICB2YXJpYW50czogUmVjb3JkPFZhcmlhbnRJZCwgVmFyaWFudFRleHQ+O1xuICBzaXplczogUmVjb3JkPEdyaWRTaXplLCBTaXplVGV4dD47XG4gIGRpZmZpY3VsdGllczogUmVjb3JkPERpZmZpY3VsdHlJZCwgRGlmZlRleHQ+O1xufVxuXG5leHBvcnQgY29uc3QgVFJBTlNMQVRJT05TOiBSZWNvcmQ8TGFuZ3VhZ2UsIFRyYW5zbGF0aW9uQnVuZGxlPiA9IHtcbiAgZW46IHtcbiAgICBhcHBUaXRsZTogJ1N1ZG9rdSBMb2dpYyBBcmVuYScsXG4gICAgYXBwU3VidGl0bGU6ICdDaG9vc2UgYSBwdXp6bGUgbW9kZSBvciBqdW1wIHJpZ2h0IGluJyxcbiAgICBsZWFkZXJib2FyZDogJ0xlYWRlcmJvYXJkJyxcbiAgICB0b2dnbGVTb3VuZDogJ1RvZ2dsZSBTb3VuZCcsXG4gICAgZmVhdHVyZWRNb2RlOiAnRkVBVFVSRUQgTU9ERScsXG4gICAgZmVhdHVyZWREZXNjOiAnQ2xhc3NpYyA5XHUwMEQ3OSBcdTAwQjcgRWFzeScsXG4gICAgc3RhcnRHYW1lOiAnU3RhcnQgR2FtZScsXG4gICAgc2VsZWN0VmFyaWFudEhlYWRpbmc6ICcxLiBTZWxlY3QgU3Vkb2t1IFZhcmlhbnQnLFxuICAgIGJlc3RQcmVmaXg6ICdCZXN0OicsXG4gICAgdmFyaWFudHNCYWNrOiAnVmFyaWFudHMnLFxuICAgIGdyaWRTaXplQmFjazogJ0dyaWQgU2l6ZScsXG4gICAgYmFjazogJ0JhY2snLFxuICAgIHN0ZXAyb2YzOiAnU3RlcCAyIG9mIDMnLFxuICAgIHN0ZXAzb2YzOiAnU3RlcCAzIG9mIDMnLFxuICAgIHN0ZXAyb2YyOiAnU3RlcCAyIG9mIDInLFxuICAgIHNlbGVjdEdyaWRTaXplOiAnU2VsZWN0IEdyaWQgU2l6ZScsXG4gICAgc2VsZWN0R3JpZFNpemVEZXNjOiAnQ2xhc3NpYyBTdWRva3UgXHUwMEI3IExhcmdlciBncmlkcyBhd2FyZCBoaWdoZXIgc2NvcmUgbXVsdGlwbGllcnMnLFxuICAgIHNlbGVjdERpZmZpY3VsdHk6ICdTZWxlY3QgRGlmZmljdWx0eScsXG4gICAgYmVzdDogJ0Jlc3QnLFxuICAgIHNjb3JlOiAnU2NvcmUnLFxuICAgIG1pc3Rha2VzOiAnTWlzdGFrZXMnLFxuICAgIHVuZG86ICdVbmRvJyxcbiAgICBlcmFzZTogJ0VyYXNlJyxcbiAgICBub3RlczogJ05vdGVzJyxcbiAgICBub3Rlc09uOiAnT04nLFxuICAgIG5vdGVzT2ZmOiAnT0ZGJyxcbiAgICBoaW50OiAnSGludCcsXG4gICAgcGF1c2VkT3ZlcmxheTogJ1BBVVNFRCcsXG4gICAgbG9jYWxBcmVuYTogJ0xvY2FsIEFyZW5hJyxcbiAgICBsYlN1YnRpdGxlOiAnVG9wIHNjb3JlcyBvbiB0aGlzIGRldmljZSBcdTAwQjcgRmlsdGVyIGJ5IG1vZGUgb3IgZGlmZmljdWx0eScsXG4gICAgYWxsTW9kZXM6ICdBbGwgTW9kZXMnLFxuICAgIGFsbERpZmZpY3VsdGllczogJ0FsbCBEaWZmaWN1bHRpZXMnLFxuICAgIGxiRW1wdHk6ICdObyBzY29yZXMgcmVjb3JkZWQgZm9yIHRoaXMgZmlsdGVyIHlldC4gU29sdmUgYSBwdXp6bGUgdG8gY2xhaW0gIzEhJyxcbiAgICBnYW1lUGF1c2VkOiAnR2FtZSBQYXVzZWQnLFxuICAgIHJlc3VtZTogJ1Jlc3VtZScsXG4gICAgcmVzdGFydFB1enpsZTogJ1Jlc3RhcnQgUHV6emxlJyxcbiAgICBjaGFuZ2VNb2RlOiAnQ2hhbmdlIE1vZGUnLFxuICAgIHNldHRpbmdzOiAnU2V0dGluZ3MnLFxuICAgIHBsYXllck5hbWVMYWJlbDogJ1BsYXllciBOYW1lJyxcbiAgICBwbGF5ZXJOYW1lUGxhY2Vob2xkZXI6ICdQTEFZRVIgMScsXG4gICAgbGFuZ3VhZ2VMYWJlbDogJ0xhbmd1YWdlJyxcbiAgICBiZ011c2ljOiAnQmFja2dyb3VuZCBNdXNpYycsXG4gICAgc2Z4OiAnU291bmQgRWZmZWN0cycsXG4gICAgYXV0b0NsZWFyTm90ZXM6ICdBdXRvLUNsZWFyIE5vdGVzJyxcbiAgICBoaWdobGlnaHRTYW1lOiAnSGlnaGxpZ2h0IE1hdGNoaW5nIERpZ2l0cycsXG4gICAgZG9uZTogJ0RvbmUnLFxuICAgIHB1enpsZVNvbHZlZDogJ1B1enpsZSBTb2x2ZWQhJyxcbiAgICBtaXN0YWtlTGltaXQ6ICdNaXN0YWtlIExpbWl0IFJlYWNoZWQnLFxuICAgIGJhc2VQbGFjZW1lbnQ6ICdCYXNlICsgUGxhY2VtZW50JyxcbiAgICB0aW1lQm9udXM6ICdUaW1lIEJvbnVzJyxcbiAgICBhY2N1cmFjeUJvbnVzOiAnQWNjdXJhY3kgQm9udXMnLFxuICAgIGRpZmZNdWx0aXBsaWVyOiAnRGlmZmljdWx0eSBNdWx0aXBsaWVyJyxcbiAgICBmaW5hbFNjb3JlOiAnRmluYWwgU2NvcmUnLFxuICAgIHByb2dyZXNzOiAnUHJvZ3Jlc3MnLFxuICAgIHNjb3JlU29GYXI6ICdTY29yZSBTbyBGYXInLFxuICAgIGFyY2FkZU5pY2tuYW1lOiAnQXJjYWRlIE5pY2tuYW1lJyxcbiAgICBuaWNrbmFtZVBsYWNlaG9sZGVyOiAnUExBWUVSIDEnLFxuICAgIHNhdmU6ICdTYXZlJyxcbiAgICBzYXZlZDogJ1NhdmVkJyxcbiAgICBzYXZlZFRvTGI6ICdTYXZlZCB0byBMZWFkZXJib2FyZCEnLFxuICAgIHNlY29uZENoYW5jZTogJ1NlY29uZCBDaGFuY2UgKCsxIExpZmUpJyxcbiAgICBuZXdQdXp6bGU6ICdOZXcgUHV6emxlJyxcbiAgICB2aWV3TGVhZGVyYm9hcmQ6ICdWaWV3IExlYWRlcmJvYXJkJyxcbiAgICBtYWluTWVudTogJ01haW4gTWVudScsXG4gICAgem9vbUZpdDogJ0ZpdCcsXG4gICAgc2FtdXJhaUhpbnQ6ICdEcmFnIHRvIHBhbiBcdTAwQjcgVXNlICsvLSB0byB6b29tJyxcbiAgICBjdWJlRmFjZXM6IHsgVTogJ1RPUCcsIEw6ICdMRUZUJywgRjogJ0ZST05UJywgUjogJ1JJR0hUJywgQjogJ0JBQ0snLCBEOiAnQk9UJyB9LFxuICAgIHZhcmlhbnRzOiB7XG4gICAgICBjbGFzc2ljOiB7XG4gICAgICAgIG5hbWU6ICdDbGFzc2ljIFN1ZG9rdScsXG4gICAgICAgIHNob3J0TmFtZTogJ0NsYXNzaWMnLFxuICAgICAgICB0YWdsaW5lOiAnNFx1MDBENzQgdG8gMTZcdTAwRDcxNiBncmlkcycsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnRXZlcnkgcm93LCBjb2x1bW4sIGFuZCBib3ggY29udGFpbnMgZWFjaCBzeW1ib2wgb25jZS4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnJyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBraWxsZXI6IHtcbiAgICAgICAgbmFtZTogJ0tpbGxlciBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdLaWxsZXInLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgU3VtIENhZ2VzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdEaWdpdHMgaW5zaWRlIGVhY2ggZGFzaGVkIGNhZ2UgY2Fubm90IHJlcGVhdCBhbmQgbXVzdCBzdW0gdG8gdGhlIGNvcm5lciBjbHVlLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPktpbGxlcjo8L3N0cm9uZz4gRGFzaGVkIGNhZ2VzIG11c3Qgc3VtIHRvIGNvcm5lciB0b3RhbHMgd2l0aCBubyByZXBlYXRzPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgamlnc2F3OiB7XG4gICAgICAgIG5hbWU6ICdKaWdzYXcgU3Vkb2t1JyxcbiAgICAgICAgc2hvcnROYW1lOiAnSmlnc2F3JyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IElycmVndWxhciBSZWdpb25zJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdTdGFuZGFyZCAzXHUwMEQ3MyBib3hlcyBhcmUgcmVwbGFjZWQgYnkgOSBpcnJlZ3VsYXIgY29ubmVjdGVkIDktY2VsbCByZWdpb25zLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPkppZ3Nhdzo8L3N0cm9uZz4gRWFjaCBib2xkIGNvbG9yZWQgcmVnaW9uIG11c3QgY29udGFpbiBkaWdpdHMgMVx1MjAxMzk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBjb25zZWN1dGl2ZToge1xuICAgICAgICBuYW1lOiAnQ29uc2VjdXRpdmUgU3Vkb2t1JyxcbiAgICAgICAgc2hvcnROYW1lOiAnQ29uc2VjdXRpdmUnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgQWRqYWNlbnQgXHUwMEIxMSBCYXJzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdXaGl0ZSBiYXJzIG1hcmsgYWxsIGFkamFjZW50IHBhaXJzIHRoYXQgZGlmZmVyIGJ5IDE7IHVubWFya2VkIHBhaXJzIGNhbm5vdC4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC1iYXJcIj48L3NwYW4+QmFyID0gYWRqYWNlbnQgZGlnaXRzIGRpZmZlciBieSAxPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgbm9uY29uc2VjdXRpdmU6IHtcbiAgICAgICAgbmFtZTogJ05vbi1Db25zZWN1dGl2ZScsXG4gICAgICAgIHNob3J0TmFtZTogJ05vbi1Db25zZWMnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgTm8gQWRqYWNlbnQgXHUwMEIxMScsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnTm8gdHdvIG9ydGhvZ29uYWxseSBhZGphY2VudCBjZWxscyBtYXkgY29udGFpbiBjb25zZWN1dGl2ZSBkaWdpdHMgKGRpZmZlcmVuY2UgXHUyMjYwIDEpLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPk5vbi1Db25zZWN1dGl2ZTo8L3N0cm9uZz4gT3J0aG9nb25hbGx5IGFkamFjZW50IGNlbGxzIGNhbiBuZXZlciBkaWZmZXIgYnkgMTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIHdpbmRvdzoge1xuICAgICAgICBuYW1lOiAnV2luZG93IChIeXBlciknLFxuICAgICAgICBzaG9ydE5hbWU6ICdXaW5kb3cnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgKyA0IElubmVyIFdpbmRvd3MnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1RoZSA0IHNoYWRlZCBvdmVybGFwcGluZyAzXHUwMEQ3MyBpbm5lciB3aW5kb3dzIG11c3QgYWxzbyBjb250YWluIGRpZ2l0cyAxXHUyMDEzOS4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC13aW5kb3dcIj48L3NwYW4+RWFjaCBzaGFkZWQgM1x1MDBENzMgd2luZG93IGFsc28gdXNlcyAxXHUyMDEzOTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIHNreXNjcmFwZXI6IHtcbiAgICAgICAgbmFtZTogJ1NreXNjcmFwZXIgU3Vkb2t1JyxcbiAgICAgICAgc2hvcnROYW1lOiAnU2t5c2NyYXBlcicsXG4gICAgICAgIHRhZ2xpbmU6ICc2XHUwMEQ3NiBWaXNpYmlsaXR5IENsdWVzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdPdXRlciBjbHVlcyBjb3VudCBob3cgbWFueSB0YWxsZXIgXCJza3lzY3JhcGVyc1wiIGFyZSB2aXNpYmxlIGZyb20gdGhhdCBzaWRlLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlNreXNjcmFwZXI6PC9zdHJvbmc+IE91dGVyIG51bWJlcnMgY291bnQgdmlzaWJsZSB0YWxsZXIgZGlnaXRzIGFsb25nIGVhY2ggbGluZTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnNlx1MDBENzYnLFxuICAgICAgfSxcbiAgICAgIGFycm93OiB7XG4gICAgICAgIG5hbWU6ICdBcnJvdyBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdBcnJvdycsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBTdW0gQXJyb3dzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdEaWdpdHMgYWxvbmcgZWFjaCBhcnJvdyBzaGFmdCBtdXN0IHN1bSB0byB0aGUgZGlnaXQgaW4gaXRzIGNvbm5lY3RlZCBjaXJjbGUuJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+QXJyb3c6PC9zdHJvbmc+IERpZ2l0cyBhbG9uZyBlYWNoIGFycm93IHNoYWZ0IHN1bSB0byBpdHMgY2lyY2xlPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgZGlhZ29uYWw6IHtcbiAgICAgICAgbmFtZTogJ0RpYWdvbmFsIChYLVN1ZG9rdSknLFxuICAgICAgICBzaG9ydE5hbWU6ICdEaWFnb25hbCcsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSArIEJvdGggRGlhZ29uYWxzJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdCb3RoIG1haW4gWC1kaWFnb25hbHMgbXVzdCBhbHNvIGNvbnRhaW4gZGlnaXRzIDFcdTIwMTM5LicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlgtU3Vkb2t1Ojwvc3Ryb25nPiBCb3RoIHNoYWRlZCBkaWFnb25hbHMgYWxzbyB1c2UgMVx1MjAxMzk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBvZGRldmVuOiB7XG4gICAgICAgIG5hbWU6ICdPZGQtRXZlbiBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdPZGQtRXZlbicsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBQYXJpdHkgTWFya2VycycsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnQ2lyY2xlcyBob2xkIG9kZCBkaWdpdHMgKDEsMyw1LDcsOSk7IHNxdWFyZXMgaG9sZCBldmVuICgyLDQsNiw4KS4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC1jaXJjbGVcIj48L3NwYW4+T2RkICgxLDMsNSw3LDkpPC9zcGFuPjxzcGFuPjxzcGFuIGNsYXNzPVwibGVnZW5kLXN3YXRjaCBsZWdlbmQtc3F1YXJlXCI+PC9zcGFuPkV2ZW4gKDIsNCw2LDgpPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgc2FtdXJhaToge1xuICAgICAgICBuYW1lOiAnU2FtdXJhaSBTdWRva3UnLFxuICAgICAgICBzaG9ydE5hbWU6ICdTYW11cmFpJyxcbiAgICAgICAgdGFnbGluZTogJzUgT3ZlcmxhcHBpbmcgOVx1MDBENzkgR3JpZHMnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ0ZpdmUgOVx1MDBENzkgZ3JpZHMgc2hhcmUgZm91ciAzXHUwMEQ3MyBjb3JuZXIgYm94ZXMuIE92ZXJsYXAgYm94ZXMgb2JleSBib3RoIGdyaWRzLicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlNhbXVyYWk6PC9zdHJvbmc+IDUgbGlua2VkIDlcdTAwRDc5IGdyaWRzIFx1MDBCNyBEcmFnIHRvIHBhbiwgKy8tIHRvIHpvb208L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzVcdTAwRDc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgY3ViZW5ldDoge1xuICAgICAgICBuYW1lOiAnQ3ViZSBOZXQgM0QgU3Vkb2t1JyxcbiAgICAgICAgc2hvcnROYW1lOiAnQ3ViZSBOZXQnLFxuICAgICAgICB0YWdsaW5lOiAnNi1GYWNlIFVuZm9sZGVkIEN1YmUnLFxuICAgICAgICBydWxlU3VtbWFyeTogJ0VhY2ggM1x1MDBENzMgZmFjZSBob2xkcyAxXHUyMDEzOTsgcm93cyAmIGNvbHVtbnMgd3JhcCBvbnRvIGFkamFjZW50IGZhY2VzIHdpdGggbm8gcmVwZWF0cy4nLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5DdWJlIE5ldDo8L3N0cm9uZz4gRWFjaCAzXHUwMEQ3MyBmYWNlIGhhcyAxXHUyMDEzOSBcdTAwQjcgQ29sb3JlZCBlZGdlcyBmb2xkIHRvZ2V0aGVyIGluIDNEPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc2XHUwMEQ3M1x1MDBENzMnLFxuICAgICAgfSxcbiAgICB9LFxuICAgIHNpemVzOiB7XG4gICAgICA0OiB7IGxhYmVsOiAnNFx1MDBENzQgTWluaScsIHN1YjogJzJcdTAwRDcyIGJveGVzIFx1MDBCNyAxIFx1MjAxMyA0JyB9LFxuICAgICAgNjogeyBsYWJlbDogJzZcdTAwRDc2IFN3aWZ0Jywgc3ViOiAnMlx1MDBENzMgYm94ZXMgXHUwMEI3IDEgXHUyMDEzIDYnIH0sXG4gICAgICA5OiB7IGxhYmVsOiAnOVx1MDBENzkgU3RhbmRhcmQnLCBzdWI6ICczXHUwMEQ3MyBib3hlcyBcdTAwQjcgMSBcdTIwMTMgOScgfSxcbiAgICAgIDEyOiB7IGxhYmVsOiAnMTJcdTAwRDcxMiBHcmFuZCcsIHN1YjogJzNcdTAwRDc0IGJveGVzIFx1MDBCNyAxXHUyMDEzOSwgQVx1MjAxM0MnIH0sXG4gICAgICAxNjogeyBsYWJlbDogJzE2XHUwMEQ3MTYgTWFzdGVyJywgc3ViOiAnNFx1MDBENzQgYm94ZXMgXHUwMEI3IDFcdTIwMTM5LCBBXHUyMDEzRycgfSxcbiAgICB9LFxuICAgIGRpZmZpY3VsdGllczoge1xuICAgICAgZWFzeTogeyBuYW1lOiAnRWFzeScsIHRhZ2xpbmU6ICdSZWxheGVkIGxvZ2ljIFx1MDBCNyBHZW5lcm91cyBjbHVlcycsIHBvaW50c0JhZGdlOiAnMVx1MDBENyBQb2ludHMnIH0sXG4gICAgICBtZWRpdW06IHsgbmFtZTogJ01lZGl1bScsIHRhZ2xpbmU6ICdCYWxhbmNlZCBjaGFsbGVuZ2UgXHUwMEI3IDJcdTAwRDcgU2NvcmUnLCBwb2ludHNCYWRnZTogJzJcdTAwRDcgUG9pbnRzJyB9LFxuICAgICAgaGFyZDogeyBuYW1lOiAnSGFyZCcsIHRhZ2xpbmU6ICdEZWVwIGRlZHVjdGlvbiBcdTAwQjcgM1x1MDBENyBTY29yZScsIHBvaW50c0JhZGdlOiAnM1x1MDBENyBQb2ludHMnIH0sXG4gICAgICBleHBlcnQ6IHsgbmFtZTogJ0V4cGVydCcsIHRhZ2xpbmU6ICdFeHRyZW1lIGRlZHVjdGlvbiBcdTAwQjcgNVx1MDBENyBTY29yZScsIHBvaW50c0JhZGdlOiAnNVx1MDBENyBQb2ludHMnIH0sXG4gICAgfSxcbiAgfSxcbiAgemg6IHtcbiAgICBhcHBUaXRsZTogJ1x1NjU3MFx1NzJFQ1x1OTAzQlx1OEY5MVx1N0FERVx1NjI4MFx1NTczQScsXG4gICAgYXBwU3VidGl0bGU6ICdcdTkwMDlcdTYyRTlcdTRFMDBcdTc5Q0RcdTY1NzBcdTcyRUNcdTczQTlcdTZDRDVcdUZGMENcdTYyMTZcdTdBQ0JcdTUzNzNcdTVGMDBcdTU5Q0JcdTYzMTFcdTYyMTgnLFxuICAgIGxlYWRlcmJvYXJkOiAnXHU2MzkyXHU4ODRDXHU2OTlDJyxcbiAgICB0b2dnbGVTb3VuZDogJ1x1NTIwN1x1NjM2Mlx1OTdGM1x1NjU0OCcsXG4gICAgZmVhdHVyZWRNb2RlOiAnXHU3Q0JFXHU5MDA5XHU2QTIxXHU1RjBGJyxcbiAgICBmZWF0dXJlZERlc2M6ICdcdTdFQ0ZcdTUxNzggOVx1MDBENzkgXHUwMEI3IFx1N0I4MFx1NTM1NScsXG4gICAgc3RhcnRHYW1lOiAnXHU1RjAwXHU1OUNCXHU2RTM4XHU2MjBGJyxcbiAgICBzZWxlY3RWYXJpYW50SGVhZGluZzogJzEuIFx1OTAwOVx1NjJFOVx1NjU3MFx1NzJFQ1x1NzNBOVx1NkNENScsXG4gICAgYmVzdFByZWZpeDogJ1x1NjcwMFx1OUFEOFx1NTIwNlx1RkYxQScsXG4gICAgdmFyaWFudHNCYWNrOiAnXHU3M0E5XHU2Q0Q1XHU1MjE3XHU4ODY4JyxcbiAgICBncmlkU2l6ZUJhY2s6ICdcdTc2RDhcdTk3NjJcdTVDM0FcdTVCRjgnLFxuICAgIGJhY2s6ICdcdThGRDRcdTU2REUnLFxuICAgIHN0ZXAyb2YzOiAnXHU3QjJDIDIgLyAzIFx1NkI2NScsXG4gICAgc3RlcDNvZjM6ICdcdTdCMkMgMyAvIDMgXHU2QjY1JyxcbiAgICBzdGVwMm9mMjogJ1x1N0IyQyAyIC8gMiBcdTZCNjUnLFxuICAgIHNlbGVjdEdyaWRTaXplOiAnXHU5MDA5XHU2MkU5XHU3NkQ4XHU5NzYyXHU1QzNBXHU1QkY4JyxcbiAgICBzZWxlY3RHcmlkU2l6ZURlc2M6ICdcdTdFQ0ZcdTUxNzhcdTY1NzBcdTcyRUMgXHUwMEI3IFx1NjZGNFx1NTkyN1x1NzY4NFx1NzZEOFx1OTc2Mlx1NUMwNlx1ODNCN1x1NUY5N1x1NjZGNFx1OUFEOFx1NzY4NFx1NzlFRlx1NTIwNlx1NTAwRFx1NzM4NycsXG4gICAgc2VsZWN0RGlmZmljdWx0eTogJ1x1OTAwOVx1NjJFOVx1OTZCRVx1NUVBNicsXG4gICAgYmVzdDogJ1x1NjcwMFx1OUFEOFx1NTIwNicsXG4gICAgc2NvcmU6ICdcdTVGOTdcdTUyMDYnLFxuICAgIG1pc3Rha2VzOiAnXHU1OTMxXHU4QkVGJyxcbiAgICB1bmRvOiAnXHU2NEE0XHU5NTAwJyxcbiAgICBlcmFzZTogJ1x1NjRFNlx1OTY2NCcsXG4gICAgbm90ZXM6ICdcdTdCMTRcdThCQjAnLFxuICAgIG5vdGVzT246ICdcdTVGMDAnLFxuICAgIG5vdGVzT2ZmOiAnXHU1MTczJyxcbiAgICBoaW50OiAnXHU2M0QwXHU3OTNBJyxcbiAgICBwYXVzZWRPdmVybGF5OiAnXHU1REYyXHU2NjgyXHU1MDVDJyxcbiAgICBsb2NhbEFyZW5hOiAnXHU2NzJDXHU1NzMwXHU2MzkyXHU4ODRDJyxcbiAgICBsYlN1YnRpdGxlOiAnXHU2NzJDXHU2NzNBXHU2NzAwXHU5QUQ4XHU1MjA2XHU4QkIwXHU1RjU1IFx1MDBCNyBcdTYzMDlcdTczQTlcdTZDRDVcdTRFMEVcdTk2QkVcdTVFQTZcdTdCNUJcdTkwMDknLFxuICAgIGFsbE1vZGVzOiAnXHU1MTY4XHU5MEU4XHU3M0E5XHU2Q0Q1JyxcbiAgICBhbGxEaWZmaWN1bHRpZXM6ICdcdTUxNjhcdTkwRThcdTk2QkVcdTVFQTYnLFxuICAgIGxiRW1wdHk6ICdcdThCRTVcdTdCNUJcdTkwMDlcdTY3NjFcdTRFRjZcdTRFMEJcdTY2ODJcdTY1RTBcdThCQjBcdTVGNTVcdUZGMENcdTVCOENcdTYyMTBcdTRFMDBcdTVDNDBcdTUzNzNcdTUzRUZcdTc2N0JcdTRFMEFcdTY5OUNcdTk5OTZcdUZGMDEnLFxuICAgIGdhbWVQYXVzZWQ6ICdcdTZFMzhcdTYyMEZcdTY2ODJcdTUwNUMnLFxuICAgIHJlc3VtZTogJ1x1N0VFN1x1N0VFRFx1NkUzOFx1NjIwRicsXG4gICAgcmVzdGFydFB1enpsZTogJ1x1OTFDRFx1NjVCMFx1NUYwMFx1NTlDQicsXG4gICAgY2hhbmdlTW9kZTogJ1x1NTIwN1x1NjM2Mlx1NzNBOVx1NkNENScsXG4gICAgc2V0dGluZ3M6ICdcdThCQkVcdTdGNkUnLFxuICAgIHBsYXllck5hbWVMYWJlbDogJ1x1NzNBOVx1NUJCNlx1NTQwRFx1NzlGMCcsXG4gICAgcGxheWVyTmFtZVBsYWNlaG9sZGVyOiAnUExBWUVSIDEnLFxuICAgIGxhbmd1YWdlTGFiZWw6ICdcdTc1NENcdTk3NjJcdThCRURcdThBMDAnLFxuICAgIGJnTXVzaWM6ICdcdTgwQ0NcdTY2NkZcdTk3RjNcdTRFNTAnLFxuICAgIHNmeDogJ1x1OTdGM1x1NjU0OFx1NTNDRFx1OTk4OCcsXG4gICAgYXV0b0NsZWFyTm90ZXM6ICdcdTgxRUFcdTUyQThcdTZFMDVcdTk2NjRcdTdCMTRcdThCQjAnLFxuICAgIGhpZ2hsaWdodFNhbWU6ICdcdTlBRDhcdTRFQUVcdTc2RjhcdTU0MENcdTY1NzBcdTVCNTcnLFxuICAgIGRvbmU6ICdcdTVCOENcdTYyMTAnLFxuICAgIHB1enpsZVNvbHZlZDogJ1x1ODlFM1x1OEMxQ1x1NjIxMFx1NTI5Rlx1RkYwMScsXG4gICAgbWlzdGFrZUxpbWl0OiAnXHU1OTMxXHU4QkVGXHU2QjIxXHU2NTcwXHU1REYyXHU4RkJFXHU0RTBBXHU5NjUwJyxcbiAgICBiYXNlUGxhY2VtZW50OiAnXHU1N0ZBXHU3ODQwXHU0RTBFXHU1ODZCXHU2NTcwXHU1Rjk3XHU1MjA2JyxcbiAgICB0aW1lQm9udXM6ICdcdTkwMUZcdTVFQTZcdTU5NTZcdTUyQjEnLFxuICAgIGFjY3VyYWN5Qm9udXM6ICdcdTdDQkVcdTUxQzZcdTU5NTZcdTUyQjEnLFxuICAgIGRpZmZNdWx0aXBsaWVyOiAnXHU5NkJFXHU1RUE2XHU1MDBEXHU3Mzg3JyxcbiAgICBmaW5hbFNjb3JlOiAnXHU2NzAwXHU3RUM4XHU1Rjk3XHU1MjA2JyxcbiAgICBwcm9ncmVzczogJ1x1NUI4Q1x1NjIxMFx1OEZEQlx1NUVBNicsXG4gICAgc2NvcmVTb0ZhcjogJ1x1NUY1M1x1NTI0RFx1NUY5N1x1NTIwNicsXG4gICAgYXJjYWRlTmlja25hbWU6ICdcdTczQTlcdTVCQjZcdTY2MzVcdTc5RjAnLFxuICAgIG5pY2tuYW1lUGxhY2Vob2xkZXI6ICdcdTczQTlcdTVCQjYgMScsXG4gICAgc2F2ZTogJ1x1NEZERFx1NUI1OCcsXG4gICAgc2F2ZWQ6ICdcdTVERjJcdTRGRERcdTVCNTgnLFxuICAgIHNhdmVkVG9MYjogJ1x1NURGMlx1NEZERFx1NUI1OFx1ODFGM1x1NjcyQ1x1NTczMFx1NjM5Mlx1ODg0Q1x1Njk5Q1x1RkYwMScsXG4gICAgc2Vjb25kQ2hhbmNlOiAnXHU1MThEXHU2NzY1XHU0RTAwXHU2QjIxXHVGRjA4KzEgXHU1QkI5XHU5NTE5XHVGRjA5JyxcbiAgICBuZXdQdXp6bGU6ICdcdTY1QjBcdTc2ODRcdTRFMDBcdTVDNDAnLFxuICAgIHZpZXdMZWFkZXJib2FyZDogJ1x1NjdFNVx1NzcwQlx1NjM5Mlx1ODg0Q1x1Njk5QycsXG4gICAgbWFpbk1lbnU6ICdcdThGRDRcdTU2REVcdTRFM0JcdTgzRENcdTUzNTUnLFxuICAgIHpvb21GaXQ6ICdcdTkwMDJcdTVFOTQnLFxuICAgIHNhbXVyYWlIaW50OiAnXHU2MkQ2XHU1MkE4XHU1RTczXHU3OUZCIFx1MDBCNyBcdTcwQjlcdTUxRkIgKy8tIFx1N0YyOVx1NjUzRScsXG4gICAgY3ViZUZhY2VzOiB7IFU6ICdcdTk4NzZcdTk3NjInLCBMOiAnXHU1REU2XHU5NzYyJywgRjogJ1x1NkI2M1x1OTc2MicsIFI6ICdcdTUzRjNcdTk3NjInLCBCOiAnXHU4MENDXHU5NzYyJywgRDogJ1x1NUU5NVx1OTc2MicgfSxcbiAgICB2YXJpYW50czoge1xuICAgICAgY2xhc3NpYzoge1xuICAgICAgICBuYW1lOiAnXHU3RUNGXHU1MTc4XHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU3RUNGXHU1MTc4JyxcbiAgICAgICAgdGFnbGluZTogJzRcdTAwRDc0IFx1ODFGMyAxNlx1MDBENzE2IFx1NzZEOFx1OTc2MicsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU2QkNGXHU4ODRDXHUzMDAxXHU2QkNGXHU1MjE3XHUzMDAxXHU2QkNGXHU1QkFCXHU1MTg1XHU1NzQ3XHU1MzA1XHU1NDJCXHU2MjQwXHU2NzA5XHU2NTcwXHU1QjU3XHU0RTE0XHU0RTBEXHU5MUNEXHU1OTBEXHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJycsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAga2lsbGVyOiB7XG4gICAgICAgIG5hbWU6ICdcdTY3NDBcdTYyNEJcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTY3NDBcdTYyNEInLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgXHU4NjVBXHU3RUJGXHU3QjNDXHU1QjUwXHU2QzQyXHU1NDhDJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTg2NUFcdTdFQkZcdTdCM0NcdTVCNTBcdTUxODVcdTY1NzBcdTVCNTdcdTRFMERcdTgwRkRcdTkxQ0RcdTU5MERcdUZGMENcdTRFMTRcdTRFNEJcdTU0OENcdTdCNDlcdTRFOEVcdTVERTZcdTRFMEFcdTg5RDJcdTYzRDBcdTc5M0FcdTY1NzBcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5cdTY3NDBcdTYyNEJcdTY1NzBcdTcyRUNcdUZGMUE8L3N0cm9uZz5cdTg2NUFcdTdFQkZcdTdCM0NcdTUxODVcdTY1NzBcdTVCNTdcdTRFMERcdTkxQ0RcdTU5MERcdUZGMENcdTRFMTRcdTYwM0JcdTU0OENcdTdCNDlcdTRFOEVcdTg5RDJcdTg0M0RcdTY1NzBcdTVCNTc8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBqaWdzYXc6IHtcbiAgICAgICAgbmFtZTogJ1x1OTUyRlx1OUY3Rlx1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1OTUyRlx1OUY3RicsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSBcdTRFMERcdTg5QzRcdTUyMTlcdThGREVcdTkwMUFcdTVCQUInLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1x1NTNENlx1NkQ4OFx1ODlDNFx1NTIxOSAzXHUwMEQ3MyBcdTVCQUJcdUZGMENcdTY1MzlcdTRFM0EgOSBcdTRFMkFcdTRFMERcdTg5QzRcdTUyMTlcdThGREVcdTkwMUFcdTc2ODQgOSBcdTY4M0NcdTUzM0FcdTU3REZcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5cdTk1MkZcdTlGN0ZcdTY1NzBcdTcyRUNcdUZGMUE8L3N0cm9uZz5cdTZCQ0ZcdTRFMkFcdTdDOTdcdTY4NDZcdTVGNjlcdTgyNzJcdTRFMERcdTg5QzRcdTUyMTlcdTUzM0FcdTU3REZcdTU3NDdcdTU0MkIgMVx1MjAxMzk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBjb25zZWN1dGl2ZToge1xuICAgICAgICBuYW1lOiAnXHU4RkRFXHU3RUVEXHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU4RkRFXHU3RUVEJyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFx1NzZGOFx1OTBCQlx1NURFRSAxIFx1NjgwN1x1OEJCMCcsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU3NjdEXHU2NzYxXHU2ODA3XHU1MUZBXHU2MjQwXHU2NzA5XHU3NkY4XHU1REVFIDEgXHU3Njg0XHU3NkY4XHU5MEJCXHU2ODNDXHVGRjFCXHU2NUUwXHU2ODA3XHU4QkIwXHU1MjE5XHU0RTBEXHU4MEZEXHU3NkY4XHU1REVFIDFcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC1iYXJcIj48L3NwYW4+XHU3NjdEXHU2NzYxXHU4ODY4XHU3OTNBXHU3NkY4XHU5MEJCXHU0RTI0XHU2ODNDXHU2NTcwXHU1QjU3XHU3NkY4XHU1REVFIDE8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBub25jb25zZWN1dGl2ZToge1xuICAgICAgICBuYW1lOiAnXHU0RTBEXHU4RkRFXHU3RUVEXHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU0RTBEXHU4RkRFXHU3RUVEJyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFx1Nzk4MVx1NkI2Mlx1NzZGOFx1OTBCQlx1NURFRSAxJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTRFRkJcdTYxMEZcdTRFMEFcdTRFMEJcdTVERTZcdTUzRjNcdTc2RjhcdTkwQkJcdTc2ODRcdTRFMjRcdTY4M0NcdTY1NzBcdTVCNTdcdTkwRkRcdTc5ODFcdTZCNjJcdTc2RjhcdTVERUUgMVx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlx1NEUwRFx1OEZERVx1N0VFRFx1NjU3MFx1NzJFQ1x1RkYxQTwvc3Ryb25nPlx1NEVGQlx1NjEwRlx1NEUwQVx1NEUwQlx1NURFNlx1NTNGM1x1NzZGOFx1OTBCQlx1NEUyNFx1NjgzQ1x1NzY4NFx1NjU3MFx1NUI1N1x1NTc0N1x1NEUwRFx1ODBGRFx1NzZGOFx1NURFRSAxPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgd2luZG93OiB7XG4gICAgICAgIG5hbWU6ICdcdTdBOTdcdTUzRTNcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTdBOTdcdTUzRTMnLFxuICAgICAgICB0YWdsaW5lOiAnOVx1MDBENzkgKyA0IFx1NEUyQVx1OTFDRFx1NTNFMFx1N0E5N1x1NTNFMycsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU5NjY0XHU2ODA3XHU1MUM2XHU4OUM0XHU1MjE5XHU1OTE2XHVGRjBDXHU3NkQ4XHU1MTg1IDQgXHU0RTJBXHU5NjM0XHU1RjcxIDNcdTAwRDczIFx1N0E5N1x1NTNFM1x1NEU1Rlx1NUZDNVx1OTg3Qlx1NTMwNVx1NTQyQiAxXHUyMDEzOVx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3BhbiBjbGFzcz1cImxlZ2VuZC1zd2F0Y2ggbGVnZW5kLXdpbmRvd1wiPjwvc3Bhbj40IFx1NEUyQVx1OTYzNFx1NUY3MSAzXHUwMEQ3MyBcdTdBOTdcdTUzRTNcdTRFNUZcdTVGQzVcdTk4N0JcdTU0MDRcdTU0MkIgMVx1MjAxMzk8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzlcdTAwRDc5JyxcbiAgICAgIH0sXG4gICAgICBza3lzY3JhcGVyOiB7XG4gICAgICAgIG5hbWU6ICdcdTY0NjlcdTU5MjlcdTY5N0NcdTY1NzBcdTcyRUMnLFxuICAgICAgICBzaG9ydE5hbWU6ICdcdTY0NjlcdTU5MjlcdTY5N0MnLFxuICAgICAgICB0YWdsaW5lOiAnNlx1MDBENzYgXHU1OTE2XHU1NkY0XHU1M0VGXHU4OUMxXHU2NTcwXHU2M0QwXHU3OTNBJyxcbiAgICAgICAgcnVsZVN1bW1hcnk6ICdcdTU5MTZcdTU2RjRcdTY1NzBcdTVCNTdcdTg4NjhcdTc5M0FcdTRFQ0VcdThCRTVcdTY1QjlcdTU0MTFcdTY3MUJcdTUzQkJcdTgwRkRcdTc3MEJcdTUyMzBcdTU5MUFcdTVDMTFcdTY4MEJcdTY2RjRcdTlBRDhcdTc2ODRcdTIwMUNcdTY5N0NcdTYyM0ZcdTIwMURcdTMwMDInLFxuICAgICAgICBsZWdlbmRIdG1sOiAnPHNwYW4+PHN0cm9uZz5cdTY0NjlcdTU5MjlcdTY5N0NcdTY1NzBcdTcyRUNcdUZGMUE8L3N0cm9uZz5cdTU5MTZcdTU2RjRcdTY1NzBcdTVCNTdcdTRFRTNcdTg4NjhcdThCRTVcdTY1QjlcdTU0MTFcdTUzRUZcdTg5QzFcdTc2ODRcdTkwMTJcdTU4OUVcdTY1NzBcdTVCNTdcdTRFMkFcdTY1NzA8L3NwYW4+JyxcbiAgICAgICAgc2l6ZVRhZzogJzZcdTAwRDc2JyxcbiAgICAgIH0sXG4gICAgICBhcnJvdzoge1xuICAgICAgICBuYW1lOiAnXHU3QkFEXHU1OTM0XHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU3QkFEXHU1OTM0JyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFx1N0JBRFx1OEVBQlx1NkM0Mlx1NTQ4Q1x1N0I0OVx1NEU4RVx1NTcwNlx1NTcwOCcsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU2QkNGXHU2NTJGXHU3QkFEXHU4RUFCXHU3RUNGXHU4RkM3XHU3Njg0XHU2ODNDXHU1QjUwXHU2NTcwXHU1QjU3XHU0RTRCXHU1NDhDXHVGRjBDXHU3QjQ5XHU0RThFXHU1NzA2XHU1NzA4XHU2ODNDXHU1MTg1XHU3Njg0XHU2NTcwXHU1QjU3XHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+XHU3QkFEXHU1OTM0XHU2NTcwXHU3MkVDXHVGRjFBPC9zdHJvbmc+XHU3QkFEXHU4RUFCXHU2MjQwXHU3RUNGXHU2ODNDXHU1QjUwXHU3Njg0XHU2NTcwXHU1QjU3XHU0RTRCXHU1NDhDXHU3QjQ5XHU0RThFXHU1NzA2XHU1NzA4XHU1MTg1XHU2NTcwXHU1QjU3PC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgZGlhZ29uYWw6IHtcbiAgICAgICAgbmFtZTogJ1x1NUJGOVx1ODlEMlx1N0VCRlx1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1NUJGOVx1ODlEMlx1N0VCRicsXG4gICAgICAgIHRhZ2xpbmU6ICc5XHUwMEQ3OSArIFx1NEUyNFx1Njc2MVx1NEUzQlx1NUJGOVx1ODlEMlx1N0VCRicsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU0RTI0XHU2NzYxIFggXHU1RjYyXHU0RTNCXHU1QkY5XHU4OUQyXHU3RUJGXHU1NDBDXHU2ODM3XHU1RkM1XHU5ODdCXHU1MzA1XHU1NDJCXHU2NTcwXHU1QjU3IDFcdTIwMTM5XHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+XHU1QkY5XHU4OUQyXHU3RUJGXHU2NTcwXHU3MkVDXHVGRjFBPC9zdHJvbmc+XHU0RTI0XHU2NzYxXHU5NjM0XHU1RjcxXHU1QkY5XHU4OUQyXHU3RUJGXHU1NDBDXHU2ODM3XHU1MzA1XHU1NDJCIDFcdTIwMTM5PC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc5XHUwMEQ3OScsXG4gICAgICB9LFxuICAgICAgb2RkZXZlbjoge1xuICAgICAgICBuYW1lOiAnXHU1OTQ3XHU1MDc2XHU2NTcwXHU3MkVDJyxcbiAgICAgICAgc2hvcnROYW1lOiAnXHU1OTQ3XHU1MDc2JyxcbiAgICAgICAgdGFnbGluZTogJzlcdTAwRDc5IFx1NTk0N1x1NTA3Nlx1NUY2Mlx1NzJCNlx1NjgwN1x1OEJCMCcsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU1NzA2XHU1RjYyXHU2ODNDXHU1ODZCXHU1OTQ3XHU2NTcwXHVGRjA4MSwzLDUsNyw5XHVGRjA5XHVGRjBDXHU2NUI5XHU1RjYyXHU2ODNDXHU1ODZCXHU1MDc2XHU2NTcwXHVGRjA4Miw0LDYsOFx1RkYwOVx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3BhbiBjbGFzcz1cImxlZ2VuZC1zd2F0Y2ggbGVnZW5kLWNpcmNsZVwiPjwvc3Bhbj5cdTU5NDdcdTY1NzAgKDEsMyw1LDcsOSk8L3NwYW4+PHNwYW4+PHNwYW4gY2xhc3M9XCJsZWdlbmQtc3dhdGNoIGxlZ2VuZC1zcXVhcmVcIj48L3NwYW4+XHU1MDc2XHU2NTcwICgyLDQsNiw4KTwvc3Bhbj4nLFxuICAgICAgICBzaXplVGFnOiAnOVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIHNhbXVyYWk6IHtcbiAgICAgICAgbmFtZTogJ1x1OEZERVx1NEY1M1x1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1OEZERVx1NEY1MycsXG4gICAgICAgIHRhZ2xpbmU6ICc1IFx1NEUyQSA5XHUwMEQ3OSBcdTUzNDFcdTVCNTdcdTkxQ0RcdTUzRTBcdTc2RDhcdTk3NjInLFxuICAgICAgICBydWxlU3VtbWFyeTogJ1x1NEU5NFx1NEUyQSA5XHUwMEQ3OSBcdTc2RDhcdTk3NjJcdTU3MjhcdTU2REJcdTg5RDJcdTUxNzFcdTRFQUIgM1x1MDBENzMgXHU1QkFCXHVGRjBDXHU5MUNEXHU1M0UwXHU1MzNBXHU1NDBDXHU2NUY2XHU1M0Q3XHU0RTI0XHU3NkQ4XHU3RUE2XHU2NzVGXHUzMDAyJyxcbiAgICAgICAgbGVnZW5kSHRtbDogJzxzcGFuPjxzdHJvbmc+XHU4RkRFXHU0RjUzXHU2NTcwXHU3MkVDXHVGRjFBPC9zdHJvbmc+NSBcdTc2RDhcdTgwNTRcdTUyQTggXHUwMEI3IFx1NjJENlx1NTJBOFx1NUU3M1x1NzlGQlx1RkYwQ1x1NzBCOVx1NTFGQiArLy0gXHU3RjI5XHU2NTNFPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc1XHUwMEQ3OVx1MDBENzknLFxuICAgICAgfSxcbiAgICAgIGN1YmVuZXQ6IHtcbiAgICAgICAgbmFtZTogJ1x1N0FDQlx1NEY1M1x1NUM1NVx1NUYwMFx1NjU3MFx1NzJFQycsXG4gICAgICAgIHNob3J0TmFtZTogJ1x1N0FDQlx1NEY1MycsXG4gICAgICAgIHRhZ2xpbmU6ICc2IFx1OTc2Mlx1N0FDQlx1NjVCOVx1NEY1M1x1NUM1NVx1NUYwMFx1NTZGRScsXG4gICAgICAgIHJ1bGVTdW1tYXJ5OiAnXHU2QkNGXHU0RTJBIDNcdTAwRDczIFx1OTc2Mlx1NTQyQiAxXHUyMDEzOVx1RkYwQ1x1ODg0Q1x1NTIxN1x1NkNCRlx1NjI5OFx1NTNFMFx1OEZCOVx1OERFOFx1NzZGOFx1OTBCQlx1OTc2Mlx1NUVGNlx1NEYzOFx1NEUxNFx1NEUwRFx1OTFDRFx1NTkwRFx1MzAwMicsXG4gICAgICAgIGxlZ2VuZEh0bWw6ICc8c3Bhbj48c3Ryb25nPlx1N0FDQlx1NEY1M1x1NUM1NVx1NUYwMFx1NjU3MFx1NzJFQ1x1RkYxQTwvc3Ryb25nPlx1NkJDRlx1OTc2Mlx1NTQyQiAxXHUyMDEzOSBcdTAwQjcgXHU1NDBDXHU4MjcyXHU1OTE2XHU4RkI5XHU1NzI4XHU0RTA5XHU3RUY0XHU3QTdBXHU5NUY0XHU2Mjk4XHU1M0UwXHU3NkY4XHU4RkRFPC9zcGFuPicsXG4gICAgICAgIHNpemVUYWc6ICc2XHUwMEQ3M1x1MDBENzMnLFxuICAgICAgfSxcbiAgICB9LFxuICAgIHNpemVzOiB7XG4gICAgICA0OiB7IGxhYmVsOiAnNFx1MDBENzQgXHU4RkY3XHU0RjYwJywgc3ViOiAnMlx1MDBENzIgXHU1QkFCIFx1MDBCNyBcdTY1NzBcdTVCNTcgMSBcdTIwMTMgNCcgfSxcbiAgICAgIDY6IHsgbGFiZWw6ICc2XHUwMEQ3NiBcdTkwMUZcdTg5RTMnLCBzdWI6ICcyXHUwMEQ3MyBcdTVCQUIgXHUwMEI3IFx1NjU3MFx1NUI1NyAxIFx1MjAxMyA2JyB9LFxuICAgICAgOTogeyBsYWJlbDogJzlcdTAwRDc5IFx1NjgwN1x1NTFDNicsIHN1YjogJzNcdTAwRDczIFx1NUJBQiBcdTAwQjcgXHU2NTcwXHU1QjU3IDEgXHUyMDEzIDknIH0sXG4gICAgICAxMjogeyBsYWJlbDogJzEyXHUwMEQ3MTIgXHU4RkRCXHU5NjM2Jywgc3ViOiAnM1x1MDBENzQgXHU1QkFCIFx1MDBCNyAxXHUyMDEzOSwgQVx1MjAxM0MnIH0sXG4gICAgICAxNjogeyBsYWJlbDogJzE2XHUwMEQ3MTYgXHU1OTI3XHU1RTA4Jywgc3ViOiAnNFx1MDBENzQgXHU1QkFCIFx1MDBCNyAxXHUyMDEzOSwgQVx1MjAxM0cnIH0sXG4gICAgfSxcbiAgICBkaWZmaWN1bHRpZXM6IHtcbiAgICAgIGVhc3k6IHsgbmFtZTogJ1x1N0I4MFx1NTM1NScsIHRhZ2xpbmU6ICdcdThGN0JcdTY3N0VcdTYzQThcdTc0MDYgXHUwMEI3IFx1NjNEMFx1NzkzQVx1NTE0NVx1OERCMycsIHBvaW50c0JhZGdlOiAnMVx1MDBENyBcdTc5RUZcdTUyMDYnIH0sXG4gICAgICBtZWRpdW06IHsgbmFtZTogJ1x1NEUyRFx1N0I0OScsIHRhZ2xpbmU6ICdcdTU3NDdcdTg4NjFcdTYzMTFcdTYyMTggXHUwMEI3IDJcdTAwRDcgXHU3OUVGXHU1MjA2JywgcG9pbnRzQmFkZ2U6ICcyXHUwMEQ3IFx1NzlFRlx1NTIwNicgfSxcbiAgICAgIGhhcmQ6IHsgbmFtZTogJ1x1NTZGMFx1OTZCRScsIHRhZ2xpbmU6ICdcdTZERjFcdTVFQTZcdTZGMTRcdTdFQ0UgXHUwMEI3IDNcdTAwRDcgXHU3OUVGXHU1MjA2JywgcG9pbnRzQmFkZ2U6ICczXHUwMEQ3IFx1NzlFRlx1NTIwNicgfSxcbiAgICAgIGV4cGVydDogeyBuYW1lOiAnXHU0RTEzXHU1QkI2JywgdGFnbGluZTogJ1x1Njc4MVx1OTY1MFx1NjNBOFx1NzQwNiBcdTAwQjcgNVx1MDBENyBcdTc5RUZcdTUyMDYnLCBwb2ludHNCYWRnZTogJzVcdTAwRDcgXHU3OUVGXHU1MjA2JyB9LFxuICAgIH0sXG4gIH0sXG59O1xuXG5leHBvcnQgZnVuY3Rpb24gZ2V0QnVuZGxlKGxhbmc6IExhbmd1YWdlKTogVHJhbnNsYXRpb25CdW5kbGUge1xuICByZXR1cm4gVFJBTlNMQVRJT05TW2xhbmddID8/IFRSQU5TTEFUSU9OUy5lbjtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZvcm1hdFN0YWdlKGxhbmc6IExhbmd1YWdlLCBzdGFnZTogbnVtYmVyKTogc3RyaW5nIHtcbiAgY29uc3QgcyA9IE1hdGgubWF4KDEsIE1hdGguZmxvb3Ioc3RhZ2UpKTtcbiAgcmV0dXJuIGxhbmcgPT09ICd6aCcgPyBgXHU3QjJDICR7c30gXHU1MTczYCA6IGBTdGFnZSAke3N9YDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZvcm1hdFN0YWdlQ29tcGFjdChsYW5nOiBMYW5ndWFnZSwgc3RhZ2U6IG51bWJlcik6IHN0cmluZyB7XG4gIGNvbnN0IHMgPSBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHN0YWdlKSk7XG4gIHJldHVybiBsYW5nID09PSAnemgnID8gYCMke3N9YCA6IGAjJHtzfWA7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBmb3JtYXRWYXJpYW50TW9kZVRhZyhcbiAgbGFuZzogTGFuZ3VhZ2UsXG4gIHZhcmlhbnQ6IFZhcmlhbnRJZCxcbiAgc2l6ZTogR3JpZFNpemVcbik6IHN0cmluZyB7XG4gIGNvbnN0IGIgPSBnZXRCdW5kbGUobGFuZyk7XG4gIGNvbnN0IHYgPSBiLnZhcmlhbnRzW3ZhcmlhbnRdO1xuICBpZiAodmFyaWFudCA9PT0gJ2NsYXNzaWMnKSB7XG4gICAgcmV0dXJuIGAke3Yuc2hvcnROYW1lfSAke3NpemV9XHUwMEQ3JHtzaXplfWA7XG4gIH1cbiAgcmV0dXJuIGAke3Yuc2hvcnROYW1lfSAke3Yuc2l6ZVRhZ31gO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZm9ybWF0QXV0b1NhdmVkKFxuICBsYW5nOiBMYW5ndWFnZSxcbiAgbmlja25hbWU6IHN0cmluZyxcbiAgaXNOZXdSZWNvcmQ6IGJvb2xlYW5cbik6IHN0cmluZyB7XG4gIGlmIChsYW5nID09PSAnemgnKSB7XG4gICAgcmV0dXJuIGlzTmV3UmVjb3JkXG4gICAgICA/IGBcdTVERjJcdTgxRUFcdTUyQThcdTRGRERcdTVCNThcdTgxRjNcdTYzOTJcdTg4NENcdTY5OUMgXHUwMEI3ICR7bmlja25hbWV9YFxuICAgICAgOiBgXHU2MzkyXHU4ODRDXHU2OTlDXHU1REYyXHU0RkREXHU3NTU5XHU2NkY0XHU5QUQ4XHU1MjA2XHU4QkIwXHU1RjU1IFx1MDBCNyAke25pY2tuYW1lfWA7XG4gIH1cbiAgcmV0dXJuIGlzTmV3UmVjb3JkXG4gICAgPyBgQXV0by1zYXZlZCB0byBMZWFkZXJib2FyZCBhcyAke25pY2tuYW1lfWBcbiAgICA6IGBIaWdoZXIgcmVjb3JkIGtlcHQgb24gTGVhZGVyYm9hcmQgKCR7bmlja25hbWV9KWA7XG59XG4iLCAiaW1wb3J0IHsgUHV6emxlRGF0YSB9IGZyb20gJy4uL3R5cGVzJztcblxuLyoqIDQgb3ZlcmxhcHBpbmcgM3gzIGlubmVyIHdpbmRvd3MgZm9yIFdpbmRvdyAoSHlwZXIpIFN1ZG9rdSAqL1xuZXhwb3J0IGNvbnN0IFdJTkRPV19CT1hFUzogQXJyYXk8eyByMDogbnVtYmVyOyBjMDogbnVtYmVyIH0+ID0gW1xuICB7IHIwOiAxLCBjMDogMSB9LFxuICB7IHIwOiAxLCBjMDogNSB9LFxuICB7IHIwOiA1LCBjMDogMSB9LFxuICB7IHIwOiA1LCBjMDogNSB9LFxuXTtcblxuLyoqIDUgb3ZlcmxhcHBpbmcgOXg5IHN1YmdyaWRzIGZvciBTYW11cmFpIFN1ZG9rdSBvbiBhIDIxeDIxIGNvb3JkaW5hdGUgc3BhY2UgKi9cbmV4cG9ydCBjb25zdCBTQU1VUkFJX1NVQkdSSURTOiBBcnJheTx7IGlkOiBudW1iZXI7IHIwOiBudW1iZXI7IGMwOiBudW1iZXIgfT4gPSBbXG4gIHsgaWQ6IDAsIHIwOiAwLCBjMDogMCB9LCAgIC8vIFRvcC1MZWZ0XG4gIHsgaWQ6IDEsIHIwOiAwLCBjMDogMTIgfSwgIC8vIFRvcC1SaWdodFxuICB7IGlkOiAyLCByMDogNiwgYzA6IDYgfSwgICAvLyBDZW50ZXJcbiAgeyBpZDogMywgcjA6IDEyLCBjMDogMCB9LCAgLy8gQm90dG9tLUxlZnRcbiAgeyBpZDogNCwgcjA6IDEyLCBjMDogMTIgfSwgLy8gQm90dG9tLVJpZ2h0XG5dO1xuXG5leHBvcnQgdHlwZSBDdWJlRmFjZUlkID0gJ1UnIHwgJ0wnIHwgJ0YnIHwgJ1InIHwgJ0InIHwgJ0QnO1xuXG5leHBvcnQgaW50ZXJmYWNlIEN1YmVGYWNlRGVmIHtcbiAgaWQ6IEN1YmVGYWNlSWQ7XG4gIHIwOiBudW1iZXI7XG4gIGMwOiBudW1iZXI7XG59XG5cbi8qKiA2IGZhY2VzIG9mIGFuIHVuZm9sZGVkIDN4My1wZXItZmFjZSBjdWJlIG5ldCBvbiBhIDl4MTIgZ3JpZCAqL1xuZXhwb3J0IGNvbnN0IENVQkVfRkFDRVM6IEN1YmVGYWNlRGVmW10gPSBbXG4gIHsgaWQ6ICdVJywgcjA6IDAsIGMwOiAzIH0sXG4gIHsgaWQ6ICdMJywgcjA6IDMsIGMwOiAwIH0sXG4gIHsgaWQ6ICdGJywgcjA6IDMsIGMwOiAzIH0sXG4gIHsgaWQ6ICdSJywgcjA6IDMsIGMwOiA2IH0sXG4gIHsgaWQ6ICdCJywgcjA6IDMsIGMwOiA5IH0sXG4gIHsgaWQ6ICdEJywgcjA6IDYsIGMwOiAzIH0sXG5dO1xuXG5leHBvcnQgZnVuY3Rpb24gaXNBY3RpdmVDZWxsKHB1enpsZTogUHV6emxlRGF0YSwgcjogbnVtYmVyLCBjOiBudW1iZXIpOiBib29sZWFuIHtcbiAgaWYgKHIgPCAwIHx8IHIgPj0gcHV6emxlLnJvd3MgfHwgYyA8IDAgfHwgYyA+PSBwdXp6bGUuY29scykgcmV0dXJuIGZhbHNlO1xuICBpZiAoIXB1enpsZS5hY3RpdmVNYXNrKSByZXR1cm4gdHJ1ZTtcbiAgcmV0dXJuIHB1enpsZS5hY3RpdmVNYXNrW3JdW2NdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gYnVpbGRTYW11cmFpQWN0aXZlTWFzaygpOiBib29sZWFuW11bXSB7XG4gIGNvbnN0IG1hc2sgPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiAyMSB9LCAoKSA9PiBuZXcgQXJyYXk8Ym9vbGVhbj4oMjEpLmZpbGwoZmFsc2UpKTtcbiAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgZm9yIChsZXQgciA9IHNnLnIwOyByIDwgc2cucjAgKyA5OyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSBzZy5jMDsgYyA8IHNnLmMwICsgOTsgYysrKSB7XG4gICAgICAgIG1hc2tbcl1bY10gPSB0cnVlO1xuICAgICAgfVxuICAgIH1cbiAgfVxuICByZXR1cm4gbWFzaztcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGJ1aWxkQ3ViZU5ldEFjdGl2ZU1hc2soKTogYm9vbGVhbltdW10ge1xuICBjb25zdCBtYXNrID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogOSB9LCAoKSA9PiBuZXcgQXJyYXk8Ym9vbGVhbj4oMTIpLmZpbGwoZmFsc2UpKTtcbiAgZm9yIChjb25zdCBmIG9mIENVQkVfRkFDRVMpIHtcbiAgICBmb3IgKGxldCByID0gZi5yMDsgciA8IGYucjAgKyAzOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSBmLmMwOyBjIDwgZi5jMCArIDM7IGMrKykge1xuICAgICAgICBtYXNrW3JdW2NdID0gdHJ1ZTtcbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgcmV0dXJuIG1hc2s7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBpc1NhbXVyYWlPdmVybGFwQ2VsbChyOiBudW1iZXIsIGM6IG51bWJlcik6IGJvb2xlYW4ge1xuICBsZXQgY291bnQgPSAwO1xuICBmb3IgKGNvbnN0IHNnIG9mIFNBTVVSQUlfU1VCR1JJRFMpIHtcbiAgICBpZiAociA+PSBzZy5yMCAmJiByIDwgc2cucjAgKyA5ICYmIGMgPj0gc2cuYzAgJiYgYyA8IHNnLmMwICsgOSkgY291bnQrKztcbiAgfVxuICByZXR1cm4gY291bnQgPiAxO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2V0V2luZG93SW5kZXgocjogbnVtYmVyLCBjOiBudW1iZXIpOiBudW1iZXIge1xuICBmb3IgKGxldCBpID0gMDsgaSA8IFdJTkRPV19CT1hFUy5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IHcgPSBXSU5ET1dfQk9YRVNbaV07XG4gICAgaWYgKHIgPj0gdy5yMCAmJiByIDwgdy5yMCArIDMgJiYgYyA+PSB3LmMwICYmIGMgPCB3LmMwICsgMykge1xuICAgICAgcmV0dXJuIGk7XG4gICAgfVxuICB9XG4gIHJldHVybiAtMTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldEN1YmVGYWNlQXQocjogbnVtYmVyLCBjOiBudW1iZXIpOiBDdWJlRmFjZURlZiB8IG51bGwge1xuICBmb3IgKGNvbnN0IGYgb2YgQ1VCRV9GQUNFUykge1xuICAgIGlmIChyID49IGYucjAgJiYgciA8IGYucjAgKyAzICYmIGMgPj0gZi5jMCAmJiBjIDwgZi5jMCArIDMpIHtcbiAgICAgIHJldHVybiBmO1xuICAgIH1cbiAgfVxuICByZXR1cm4gbnVsbDtcbn1cblxuLyoqXG4gKiBBIDNEIGN1YmUgcmluZyBzbGljZSBpcyBhbiBvcmRlcmVkIGN5Y2xlIG9mIDQgZmFjZS1zZWdtZW50cyAoZWFjaCAzIGNlbGxzKS5cbiAqIEFkamFjZW50IHNlZ21lbnRzIGluIHRoZSBjeWNsZSBzaGFyZSBhIGZvbGRlZCBjdWJlIGVkZ2UgYW5kIGNhbm5vdCByZXBlYXQgZGlnaXRzLlxuICovXG5leHBvcnQgaW50ZXJmYWNlIEN1YmVSaW5nU2xpY2Uge1xuICBpZDogc3RyaW5nO1xuICAvKiogNCBzZWdtZW50cyBpbiBjeWNsaWMgb3JkZXIgYXJvdW5kIHRoZSBjdWJlLCBlYWNoIGNvbnRhaW5pbmcgMyBbciwgY10gY2VsbHMgKi9cbiAgc2VnbWVudHM6IEFycmF5PEFycmF5PFtudW1iZXIsIG51bWJlcl0+Pjtcbn1cblxubGV0IGNhY2hlZEN1YmVSaW5nczogQ3ViZVJpbmdTbGljZVtdIHwgbnVsbCA9IG51bGw7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZXRDdWJlUmluZ3MoKTogQ3ViZVJpbmdTbGljZVtdIHtcbiAgaWYgKGNhY2hlZEN1YmVSaW5ncykgcmV0dXJuIGNhY2hlZEN1YmVSaW5ncztcbiAgY29uc3QgcmluZ3M6IEN1YmVSaW5nU2xpY2VbXSA9IFtdO1xuXG4gIC8vIDEuIEVxdWF0b3JpYWwgcmluZ3MgKEwgLT4gRiAtPiBSIC0+IEIpLCBrID0gMCwxLDJcbiAgZm9yIChsZXQgayA9IDA7IGsgPCAzOyBrKyspIHtcbiAgICByaW5ncy5wdXNoKHtcbiAgICAgIGlkOiBgZXEtJHtrfWAsXG4gICAgICBzZWdtZW50czogW1xuICAgICAgICBbWzMgKyBrLCAwXSwgWzMgKyBrLCAxXSwgWzMgKyBrLCAyXV0sICAgICAvLyBMIHJvdyBrXG4gICAgICAgIFtbMyArIGssIDNdLCBbMyArIGssIDRdLCBbMyArIGssIDVdXSwgICAgIC8vIEYgcm93IGtcbiAgICAgICAgW1szICsgaywgNl0sIFszICsgaywgN10sIFszICsgaywgOF1dLCAgICAgLy8gUiByb3cga1xuICAgICAgICBbWzMgKyBrLCA5XSwgWzMgKyBrLCAxMF0sIFszICsgaywgMTFdXSwgICAvLyBCIHJvdyBrXG4gICAgICBdLFxuICAgIH0pO1xuICB9XG5cbiAgLy8gMi4gRnJvbnQtQmFjayBtZXJpZGlhbiByaW5ncyAoVSAtPiBGIC0+IEQgLT4gQiksIGsgPSAwLDEsMlxuICBmb3IgKGxldCBrID0gMDsgayA8IDM7IGsrKykge1xuICAgIGNvbnN0IGJrID0gMiAtIGs7XG4gICAgcmluZ3MucHVzaCh7XG4gICAgICBpZDogYGZiLSR7a31gLFxuICAgICAgc2VnbWVudHM6IFtcbiAgICAgICAgW1swLCAzICsga10sIFsxLCAzICsga10sIFsyLCAzICsga11dLCAgICAgICAvLyBVIGNvbCBrXG4gICAgICAgIFtbMywgMyArIGtdLCBbNCwgMyArIGtdLCBbNSwgMyArIGtdXSwgICAgICAgLy8gRiBjb2wga1xuICAgICAgICBbWzYsIDMgKyBrXSwgWzcsIDMgKyBrXSwgWzgsIDMgKyBrXV0sICAgICAgIC8vIEQgY29sIGtcbiAgICAgICAgW1s1LCA5ICsgYmtdLCBbNCwgOSArIGJrXSwgWzMsIDkgKyBia11dLCAgICAvLyBCIGNvbCAyLWsgKGJvdHRvbSB0byB0b3ApXG4gICAgICBdLFxuICAgIH0pO1xuICB9XG5cbiAgLy8gMy4gTGVmdC1SaWdodCBtZXJpZGlhbiByaW5ncyAoVSAtPiBSIC0+IEQgLT4gTCksIGsgPSAwLDEsMlxuICBmb3IgKGxldCBrID0gMDsgayA8IDM7IGsrKykge1xuICAgIGNvbnN0IHJrID0gMiAtIGs7XG4gICAgcmluZ3MucHVzaCh7XG4gICAgICBpZDogYGxyLSR7a31gLFxuICAgICAgc2VnbWVudHM6IFtcbiAgICAgICAgW1trLCAzXSwgW2ssIDRdLCBbaywgNV1dLCAgICAgICAgICAgICAgICAgICAvLyBVIHJvdyBrXG4gICAgICAgIFtbMywgNiArIHJrXSwgWzQsIDYgKyBya10sIFs1LCA2ICsgcmtdXSwgICAgLy8gUiBjb2wgMi1rXG4gICAgICAgIFtbNiArIHJrLCA1XSwgWzYgKyByaywgNF0sIFs2ICsgcmssIDNdXSwgICAgLy8gRCByb3cgMi1rXG4gICAgICAgIFtbNSwga10sIFs0LCBrXSwgWzMsIGtdXSwgICAgICAgICAgICAgICAgICAgLy8gTCBjb2wga1xuICAgICAgXSxcbiAgICB9KTtcbiAgfVxuXG4gIGNhY2hlZEN1YmVSaW5ncyA9IHJpbmdzO1xuICByZXR1cm4gcmluZ3M7XG59XG5cbi8qKlxuICogUHJlY29tcHV0ZWQgcGVlciBtYXAgZm9yIHRoZSA1NCBjZWxscyBvZiB0aGUgM3gzLXBlci1mYWNlIEN1YmUgTmV0LlxuICogRXZlcnkgY2VsbCBoYXMgZXhhY3RseSAyMCBwZWVyczogOCBvbiBpdHMgb3duIDN4MyBmYWNlICsgNiBvbiBlYWNoIG9mIGl0cyAyIHdyYXBwaW5nIHJpbmdzXG4gKiAodGhlIDIgYWRqYWNlbnQgZmFjZXMgYWxvbmcgZWFjaCByaW5nKS5cbiAqL1xubGV0IGNhY2hlZEN1YmVQZWVyczogTWFwPHN0cmluZywgQXJyYXk8W251bWJlciwgbnVtYmVyXT4+IHwgbnVsbCA9IG51bGw7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZXRDdWJlTmV0UGVlcnMocjogbnVtYmVyLCBjOiBudW1iZXIpOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiB7XG4gIGlmICghY2FjaGVkQ3ViZVBlZXJzKSB7XG4gICAgY2FjaGVkQ3ViZVBlZXJzID0gbmV3IE1hcCgpO1xuICAgIGNvbnN0IHJpbmdzID0gZ2V0Q3ViZVJpbmdzKCk7XG4gICAgZm9yIChjb25zdCBmYWNlIG9mIENVQkVfRkFDRVMpIHtcbiAgICAgIGZvciAobGV0IHJyID0gZmFjZS5yMDsgcnIgPCBmYWNlLnIwICsgMzsgcnIrKykge1xuICAgICAgICBmb3IgKGxldCBjYyA9IGZhY2UuYzA7IGNjIDwgZmFjZS5jMCArIDM7IGNjKyspIHtcbiAgICAgICAgICBjb25zdCBwZWVyU2V0ID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gICAgICAgICAgLy8gU2FtZSAzeDMgZmFjZVxuICAgICAgICAgIGZvciAobGV0IGZyID0gZmFjZS5yMDsgZnIgPCBmYWNlLnIwICsgMzsgZnIrKykge1xuICAgICAgICAgICAgZm9yIChsZXQgZmMgPSBmYWNlLmMwOyBmYyA8IGZhY2UuYzAgKyAzOyBmYysrKSB7XG4gICAgICAgICAgICAgIGlmIChmciAhPT0gcnIgfHwgZmMgIT09IGNjKSBwZWVyU2V0LmFkZChgJHtmcn0sJHtmY31gKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9XG4gICAgICAgICAgLy8gQWRqYWNlbnQgc2VnbWVudHMgb24gZWFjaCByaW5nIGNvbnRhaW5pbmcgKHJyLCBjYylcbiAgICAgICAgICBmb3IgKGNvbnN0IHJpbmcgb2YgcmluZ3MpIHtcbiAgICAgICAgICAgIGNvbnN0IHNlZ0lkeCA9IHJpbmcuc2VnbWVudHMuZmluZEluZGV4KChzZWcpID0+XG4gICAgICAgICAgICAgIHNlZy5zb21lKChbc3IsIHNjXSkgPT4gc3IgPT09IHJyICYmIHNjID09PSBjYylcbiAgICAgICAgICAgICk7XG4gICAgICAgICAgICBpZiAoc2VnSWR4ICE9PSAtMSkge1xuICAgICAgICAgICAgICBjb25zdCBwcmV2U2VnID0gcmluZy5zZWdtZW50c1soc2VnSWR4ICsgMykgJSA0XTtcbiAgICAgICAgICAgICAgY29uc3QgbmV4dFNlZyA9IHJpbmcuc2VnbWVudHNbKHNlZ0lkeCArIDEpICUgNF07XG4gICAgICAgICAgICAgIGZvciAoY29uc3QgW3ByLCBwY10gb2YgcHJldlNlZykgcGVlclNldC5hZGQoYCR7cHJ9LCR7cGN9YCk7XG4gICAgICAgICAgICAgIGZvciAoY29uc3QgW25yLCBuY10gb2YgbmV4dFNlZykgcGVlclNldC5hZGQoYCR7bnJ9LCR7bmN9YCk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfVxuICAgICAgICAgIGNvbnN0IGFycjogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgICAgICBwZWVyU2V0LmZvckVhY2goKGtleSkgPT4ge1xuICAgICAgICAgICAgY29uc3QgW3ByLCBwY10gPSBrZXkuc3BsaXQoJywnKS5tYXAoTnVtYmVyKTtcbiAgICAgICAgICAgIGFyci5wdXNoKFtwciwgcGNdKTtcbiAgICAgICAgICB9KTtcbiAgICAgICAgICBjYWNoZWRDdWJlUGVlcnMuc2V0KGAke3JyfSwke2NjfWAsIGFycik7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgcmV0dXJuIGNhY2hlZEN1YmVQZWVycy5nZXQoYCR7cn0sJHtjfWApID8/IFtdO1xufVxuXG4vKipcbiAqIFJldHVybnMgYWxsIGNvbnN0cmFpbnQgcGVlciBjZWxscyBvZiAociwgYykgZm9yIGFueSBTdWRva3UgdmFyaWFudC5cbiAqIFVzZWQgY29uc2lzdGVudGx5IGJ5IGJvYXJkIGhpZ2hsaWdodGluZywgYXV0by1jbGVhciBub3RlcywgYW5kIHZhbGlkYXRpb24uXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBnZXRQZWVycyhcbiAgcHV6emxlOiBQdXp6bGVEYXRhLFxuICByOiBudW1iZXIsXG4gIGM6IG51bWJlclxuKTogQXJyYXk8W251bWJlciwgbnVtYmVyXT4ge1xuICBpZiAoIWlzQWN0aXZlQ2VsbChwdXp6bGUsIHIsIGMpKSByZXR1cm4gW107XG5cbiAgaWYgKHB1enpsZS52YXJpYW50ID09PSAnY3ViZW5ldCcpIHtcbiAgICByZXR1cm4gZ2V0Q3ViZU5ldFBlZXJzKHIsIGMpO1xuICB9XG5cbiAgY29uc3QgcGVlclNldCA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBjb25zdCBhZGQgPSAocnI6IG51bWJlciwgY2M6IG51bWJlcikgPT4ge1xuICAgIGlmIChyciA9PT0gciAmJiBjYyA9PT0gYykgcmV0dXJuO1xuICAgIHBlZXJTZXQuYWRkKGAke3JyfSwke2NjfWApO1xuICB9O1xuXG4gIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgICBpZiAociA+PSBzZy5yMCAmJiByIDwgc2cucjAgKyA5ICYmIGMgPj0gc2cuYzAgJiYgYyA8IHNnLmMwICsgOSkge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDk7IGkrKykge1xuICAgICAgICAgIGFkZChyLCBzZy5jMCArIGkpO1xuICAgICAgICAgIGFkZChzZy5yMCArIGksIGMpO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGJyMCA9IHNnLnIwICsgTWF0aC5mbG9vcigociAtIHNnLnIwKSAvIDMpICogMztcbiAgICAgICAgY29uc3QgYmMwID0gc2cuYzAgKyBNYXRoLmZsb29yKChjIC0gc2cuYzApIC8gMykgKiAzO1xuICAgICAgICBmb3IgKGxldCByciA9IGJyMDsgcnIgPCBicjAgKyAzOyBycisrKSB7XG4gICAgICAgICAgZm9yIChsZXQgY2MgPSBiYzA7IGNjIDwgYmMwICsgMzsgY2MrKykgYWRkKHJyLCBjYyk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH0gZWxzZSB7XG4gICAgY29uc3QgeyBzaXplLCBib3hSb3dzLCBib3hDb2xzLCB2YXJpYW50IH0gPSBwdXp6bGU7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBzaXplOyBpKyspIHtcbiAgICAgIGFkZChyLCBpKTtcbiAgICAgIGFkZChpLCBjKTtcbiAgICB9XG5cbiAgICBpZiAodmFyaWFudCA9PT0gJ2ppZ3NhdycgJiYgcHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgY29uc3QgcmVnID0gcHV6emxlLnJlZ2lvbk1hcFtyXVtjXTtcbiAgICAgIGZvciAobGV0IHJyID0gMDsgcnIgPCBzaXplOyBycisrKSB7XG4gICAgICAgIGZvciAobGV0IGNjID0gMDsgY2MgPCBzaXplOyBjYysrKSB7XG4gICAgICAgICAgaWYgKHB1enpsZS5yZWdpb25NYXBbcnJdW2NjXSA9PT0gcmVnKSBhZGQocnIsIGNjKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICBjb25zdCBicjAgPSBNYXRoLmZsb29yKHIgLyBib3hSb3dzKSAqIGJveFJvd3M7XG4gICAgICBjb25zdCBiYzAgPSBNYXRoLmZsb29yKGMgLyBib3hDb2xzKSAqIGJveENvbHM7XG4gICAgICBmb3IgKGxldCByciA9IGJyMDsgcnIgPCBicjAgKyBib3hSb3dzOyBycisrKSB7XG4gICAgICAgIGZvciAobGV0IGNjID0gYmMwOyBjYyA8IGJjMCArIGJveENvbHM7IGNjKyspIGFkZChyciwgY2MpO1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh2YXJpYW50ID09PSAnZGlhZ29uYWwnKSB7XG4gICAgICBpZiAociA9PT0gYykge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHNpemU7IGkrKykgYWRkKGksIGkpO1xuICAgICAgfVxuICAgICAgaWYgKHIgKyBjID09PSBzaXplIC0gMSkge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHNpemU7IGkrKykgYWRkKGksIHNpemUgLSAxIC0gaSk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKHZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgICBjb25zdCB3SWR4ID0gZ2V0V2luZG93SW5kZXgociwgYyk7XG4gICAgICBpZiAod0lkeCAhPT0gLTEpIHtcbiAgICAgICAgY29uc3QgdyA9IFdJTkRPV19CT1hFU1t3SWR4XTtcbiAgICAgICAgZm9yIChsZXQgcnIgPSB3LnIwOyByciA8IHcucjAgKyAzOyBycisrKSB7XG4gICAgICAgICAgZm9yIChsZXQgY2MgPSB3LmMwOyBjYyA8IHcuYzAgKyAzOyBjYysrKSBhZGQocnIsIGNjKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh2YXJpYW50ID09PSAna2lsbGVyJyAmJiBwdXp6bGUuY2FnZXMpIHtcbiAgICAgIGNvbnN0IGNhZ2UgPSBwdXp6bGUuY2FnZXMuZmluZCgoY2cpID0+XG4gICAgICAgIGNnLmNlbGxzLnNvbWUoKFtjciwgY2NdKSA9PiBjciA9PT0gciAmJiBjYyA9PT0gYylcbiAgICAgICk7XG4gICAgICBpZiAoY2FnZSkge1xuICAgICAgICBmb3IgKGNvbnN0IFtjciwgY2NdIG9mIGNhZ2UuY2VsbHMpIGFkZChjciwgY2MpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGNvbnN0IG91dDogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgcGVlclNldC5mb3JFYWNoKChrZXkpID0+IHtcbiAgICBjb25zdCBbcHIsIHBjXSA9IGtleS5zcGxpdCgnLCcpLm1hcChOdW1iZXIpO1xuICAgIG91dC5wdXNoKFtwciwgcGNdKTtcbiAgfSk7XG4gIHJldHVybiBvdXQ7XG59XG5cbi8qKlxuICogQ3VyYXRlZCA5eDkgSmlnc2F3IChJcnJlZ3VsYXIpIHJlZ2lvbiB0ZW1wbGF0ZXMuXG4gKiBFYWNoIHRlbXBsYXRlIGhhcyA5IG9ydGhvZ29uYWxseSBjb25uZWN0ZWQgcmVnaW9ucyBvZiBleGFjdGx5IDkgY2VsbHMgZWFjaCxcbiAqIGFuZCBpcyByYW5kb21seSByb3RhdGVkL2ZsaXBwZWQvcmVsYWJlbGVkIG9uIGV2ZXJ5IHB1enpsZSBnZW5lcmF0aW9uLlxuICovXG5leHBvcnQgY29uc3QgSklHU0FXX1RFTVBMQVRFUzogbnVtYmVyW11bXVtdID0gW1xuICAvLyBUZW1wbGF0ZSAwOiBTd2VlcGluZyBzdGVwcGVkIHdhdmVzXG4gIFtcbiAgICBbMCwgMCwgMCwgMCwgMSwgMSwgMSwgMiwgMl0sXG4gICAgWzAsIDAsIDAsIDEsIDEsIDEsIDIsIDIsIDJdLFxuICAgIFswLCAwLCAzLCAxLCAxLCAyLCAyLCAyLCA1XSxcbiAgICBbMywgMywgMywgMSwgNCwgNCwgMiwgNSwgNV0sXG4gICAgWzMsIDMsIDMsIDQsIDQsIDQsIDUsIDUsIDVdLFxuICAgIFszLCAzLCA2LCA0LCA0LCA3LCA1LCA1LCA1XSxcbiAgICBbNiwgNiwgNiwgNCwgNCwgNywgNywgOCwgOF0sXG4gICAgWzYsIDYsIDYsIDcsIDcsIDcsIDgsIDgsIDhdLFxuICAgIFs2LCA2LCA3LCA3LCA3LCA4LCA4LCA4LCA4XSxcbiAgXSxcbiAgLy8gVGVtcGxhdGUgMTogUGlud2hlZWwgc3ltbWV0cnlcbiAgW1xuICAgIFswLCAwLCAwLCAwLCAwLCAxLCAxLCAxLCAxXSxcbiAgICBbMCwgMCwgMiwgMiwgMCwgMSwgMSwgMSwgMV0sXG4gICAgWzAsIDIsIDIsIDIsIDIsIDIsIDEsIDMsIDNdLFxuICAgIFs0LCAyLCAyLCA1LCA1LCA1LCAzLCAzLCAzXSxcbiAgICBbNCwgNCwgNSwgNSwgNSwgNSwgNSwgMywgM10sXG4gICAgWzQsIDQsIDQsIDUsIDYsIDYsIDYsIDMsIDNdLFxuICAgIFs0LCA0LCA3LCA2LCA2LCA2LCA2LCA2LCA4XSxcbiAgICBbNCwgNywgNywgNywgNywgOCwgNiwgOCwgOF0sXG4gICAgWzcsIDcsIDcsIDcsIDgsIDgsIDgsIDgsIDhdLFxuICBdLFxuICAvLyBUZW1wbGF0ZSAyOiBJbnRlcmxvY2tpbmcgTC1ibG9ja3MgJiBjZW50ZXIgY3Jvc3NcbiAgW1xuICAgIFswLCAwLCAwLCAwLCAxLCAxLCAxLCAxLCAyXSxcbiAgICBbMCwgMCwgMCwgMSwgMSwgMSwgMiwgMiwgMl0sXG4gICAgWzAsIDAsIDMsIDMsIDEsIDEsIDIsIDIsIDJdLFxuICAgIFszLCAzLCAzLCAzLCA0LCAyLCAyLCA1LCA1XSxcbiAgICBbMywgMywgMywgNCwgNCwgNCwgNSwgNSwgNV0sXG4gICAgWzYsIDYsIDQsIDQsIDQsIDQsIDQsIDUsIDhdLFxuICAgIFs2LCA2LCA2LCA3LCA3LCA1LCA1LCA1LCA4XSxcbiAgICBbNiwgNiwgNiwgNywgNywgNywgOCwgOCwgOF0sXG4gICAgWzYsIDcsIDcsIDcsIDcsIDgsIDgsIDgsIDhdLFxuICBdLFxuXTtcbiIsICJpbXBvcnQgeyBMYW5ndWFnZSwgUHV6emxlRGF0YSwgZGlnaXRUb1N5bWJvbCB9IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHsgZ2V0QnVuZGxlIH0gZnJvbSAnLi9pMThuJztcbmltcG9ydCB7XG4gIENVQkVfRkFDRVMsXG4gIFNBTVVSQUlfU1VCR1JJRFMsXG4gIFdJTkRPV19CT1hFUyxcbiAgZ2V0UGVlcnMsXG4gIGlzQWN0aXZlQ2VsbCxcbiAgaXNTYW11cmFpT3ZlcmxhcENlbGwsXG59IGZyb20gJy4vc3Vkb2t1L3J1bGVzJztcblxuZXhwb3J0IGludGVyZmFjZSBCb2FyZFJlbmRlclN0YXRlIHtcbiAgcHV6emxlOiBQdXp6bGVEYXRhO1xuICB2YWx1ZXM6IG51bWJlcltdW107XG4gIG5vdGVzOiBTZXQ8bnVtYmVyPltdW107XG4gIHdyb25nTWFzazogYm9vbGVhbltdW107XG4gIHNlbGVjdGVkUm93OiBudW1iZXI7XG4gIHNlbGVjdGVkQ29sOiBudW1iZXI7XG4gIGhpZ2hsaWdodFNhbWVEaWdpdHM6IGJvb2xlYW47XG4gIHBhdXNlZDogYm9vbGVhbjtcbiAgbGFuZ3VhZ2U6IExhbmd1YWdlO1xufVxuXG5pbnRlcmZhY2UgQ2VsbFB1bHNlIHtcbiAgcm93OiBudW1iZXI7XG4gIGNvbDogbnVtYmVyO1xuICB0OiBudW1iZXI7IC8vIDAuLjFcbiAga2luZDogJ3BsYWNlJyB8ICdtaXN0YWtlJyB8ICdoaW50JyB8ICd1bml0Jztcbn1cblxuaW50ZXJmYWNlIFNwYXJrbGUge1xuICB4OiBudW1iZXI7XG4gIHk6IG51bWJlcjtcbiAgdng6IG51bWJlcjtcbiAgdnk6IG51bWJlcjtcbiAgc2l6ZTogbnVtYmVyO1xuICBjb2xvcjogc3RyaW5nO1xuICBsaWZlOiBudW1iZXI7XG4gIG1heExpZmU6IG51bWJlcjtcbn1cblxuY29uc3QgSklHU0FXX1BBTEVUVEUgPSBbXG4gICdyZ2JhKDI1NCwgMjQzLCAxOTksIDAuNTUpJyxcbiAgJ3JnYmEoMjE5LCAyMzQsIDI1NCwgMC41MCknLFxuICAncmdiYSgyMjAsIDI1MiwgMjMxLCAwLjU1KScsXG4gICdyZ2JhKDI1MiwgMjMxLCAyNDMsIDAuNTIpJyxcbiAgJ3JnYmEoMjM3LCAyMzMsIDI1NCwgMC41NSknLFxuICAncmdiYSgyNTUsIDIzNywgMjEzLCAwLjU1KScsXG4gICdyZ2JhKDIwNywgMjUwLCAyNTQsIDAuNTUpJyxcbiAgJ3JnYmEoMjQxLCAyNDUsIDI0OSwgMC43MiknLFxuICAncmdiYSgyMzYsIDI1MiwgMjAzLCAwLjU1KScsXG5dO1xuXG5leHBvcnQgY2xhc3MgQm9hcmRDYW52YXMge1xuICBwcml2YXRlIGNhbnZhczogSFRNTENhbnZhc0VsZW1lbnQ7XG4gIHByaXZhdGUgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQ7XG4gIHByaXZhdGUgb25TZWxlY3RDZWxsOiAocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKSA9PiB2b2lkO1xuICBwcml2YXRlIG9uWm9vbUNoYW5nZT86ICh6b29tOiBudW1iZXIpID0+IHZvaWQ7XG5cbiAgcHJpdmF0ZSBjc3NXaWR0aCA9IDM2MDtcbiAgcHJpdmF0ZSBjc3NIZWlnaHQgPSAzNjA7XG4gIHByaXZhdGUgZHByID0gMTtcbiAgcHJpdmF0ZSBwdWxzZXM6IENlbGxQdWxzZVtdID0gW107XG4gIHByaXZhdGUgc3BhcmtsZXM6IFNwYXJrbGVbXSA9IFtdO1xuICBwcml2YXRlIGNhZ2VJZEdyaWQ6IG51bWJlcltdW10gfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBsYXN0UHV6emxlUmVmOiBQdXp6bGVEYXRhIHwgbnVsbCA9IG51bGw7XG5cbiAgLy8gUGFuICYgem9vbSAodXNlZCBwcmltYXJpbHkgZm9yIFNhbXVyYWkgMjF4MjEpXG4gIHByaXZhdGUgem9vbSA9IDE7XG4gIHByaXZhdGUgcGFuWCA9IDA7XG4gIHByaXZhdGUgcGFuWSA9IDA7XG4gIHByaXZhdGUgZHJhZ2dpbmcgPSBmYWxzZTtcbiAgcHJpdmF0ZSBkcmFnTW92ZWQgPSBmYWxzZTtcbiAgcHJpdmF0ZSBkcmFnU3RhcnRYID0gMDtcbiAgcHJpdmF0ZSBkcmFnU3RhcnRZID0gMDtcbiAgcHJpdmF0ZSBwYW5TdGFydFggPSAwO1xuICBwcml2YXRlIHBhblN0YXJ0WSA9IDA7XG5cbiAgY29uc3RydWN0b3IoXG4gICAgY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudCxcbiAgICBvblNlbGVjdENlbGw6IChyb3c6IG51bWJlciwgY29sOiBudW1iZXIpID0+IHZvaWQsXG4gICAgb25ab29tQ2hhbmdlPzogKHpvb206IG51bWJlcikgPT4gdm9pZFxuICApIHtcbiAgICB0aGlzLmNhbnZhcyA9IGNhbnZhcztcbiAgICBjb25zdCBjdHggPSBjYW52YXMuZ2V0Q29udGV4dCgnMmQnKTtcbiAgICBpZiAoIWN0eCkgdGhyb3cgbmV3IEVycm9yKCdDb3VsZCBub3QgaW5pdGlhbGl6ZSAyRCBjb250ZXh0Jyk7XG4gICAgdGhpcy5jdHggPSBjdHg7XG4gICAgdGhpcy5vblNlbGVjdENlbGwgPSBvblNlbGVjdENlbGw7XG4gICAgdGhpcy5vblpvb21DaGFuZ2UgPSBvblpvb21DaGFuZ2U7XG5cbiAgICB0aGlzLmNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIHRoaXMuaGFuZGxlUG9pbnRlckRvd24pO1xuICAgIHRoaXMuY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJtb3ZlJywgdGhpcy5oYW5kbGVQb2ludGVyTW92ZSk7XG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcnVwJywgdGhpcy5oYW5kbGVQb2ludGVyVXApO1xuICAgIHRoaXMuY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJjYW5jZWwnLCB0aGlzLmhhbmRsZVBvaW50ZXJVcCk7XG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcignd2hlZWwnLCB0aGlzLmhhbmRsZVdoZWVsLCB7IHBhc3NpdmU6IGZhbHNlIH0pO1xuICB9XG5cbiAgcHVibGljIGRlc3Ryb3koKTogdm9pZCB7XG4gICAgdGhpcy5jYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCB0aGlzLmhhbmRsZVBvaW50ZXJEb3duKTtcbiAgICB0aGlzLmNhbnZhcy5yZW1vdmVFdmVudExpc3RlbmVyKCdwb2ludGVybW92ZScsIHRoaXMuaGFuZGxlUG9pbnRlck1vdmUpO1xuICAgIHRoaXMuY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJ1cCcsIHRoaXMuaGFuZGxlUG9pbnRlclVwKTtcbiAgICB0aGlzLmNhbnZhcy5yZW1vdmVFdmVudExpc3RlbmVyKCdwb2ludGVyY2FuY2VsJywgdGhpcy5oYW5kbGVQb2ludGVyVXApO1xuICAgIHRoaXMuY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3doZWVsJywgdGhpcy5oYW5kbGVXaGVlbCk7XG4gIH1cblxuICBwdWJsaWMgcmVzaXplKHRhcmdldFc6IG51bWJlciwgdGFyZ2V0SDogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3QgdyA9IE1hdGgubWF4KDIwMCwgTWF0aC5mbG9vcih0YXJnZXRXKSk7XG4gICAgY29uc3QgaCA9IE1hdGgubWF4KDE4MCwgTWF0aC5mbG9vcih0YXJnZXRIKSk7XG4gICAgY29uc3QgZHByID0gTWF0aC5taW4od2luZG93LmRldmljZVBpeGVsUmF0aW8gfHwgMSwgMik7XG4gICAgaWYgKHRoaXMuY3NzV2lkdGggPT09IHcgJiYgdGhpcy5jc3NIZWlnaHQgPT09IGggJiYgdGhpcy5kcHIgPT09IGRwcikgcmV0dXJuO1xuICAgIHRoaXMuY3NzV2lkdGggPSB3O1xuICAgIHRoaXMuY3NzSGVpZ2h0ID0gaDtcbiAgICB0aGlzLmRwciA9IGRwcjtcbiAgICB0aGlzLmNhbnZhcy5zdHlsZS53aWR0aCA9IGAke3d9cHhgO1xuICAgIHRoaXMuY2FudmFzLnN0eWxlLmhlaWdodCA9IGAke2h9cHhgO1xuICAgIHRoaXMuY2FudmFzLndpZHRoID0gTWF0aC5yb3VuZCh3ICogZHByKTtcbiAgICB0aGlzLmNhbnZhcy5oZWlnaHQgPSBNYXRoLnJvdW5kKGggKiBkcHIpO1xuICAgIHRoaXMuY2xhbXBQYW4oKTtcbiAgfVxuXG4gIHB1YmxpYyByZXNldFZpZXcoKTogdm9pZCB7XG4gICAgdGhpcy56b29tID0gMTtcbiAgICB0aGlzLnBhblggPSAwO1xuICAgIHRoaXMucGFuWSA9IDA7XG4gICAgdGhpcy5vblpvb21DaGFuZ2U/Lih0aGlzLnpvb20pO1xuICB9XG5cbiAgcHVibGljIHNldFpvb20obmV4dFpvb206IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IGNsYW1wZWQgPSBNYXRoLm1heCgxLCBNYXRoLm1pbigyLjYsIE1hdGgucm91bmQobmV4dFpvb20gKiAxMDApIC8gMTAwKSk7XG4gICAgaWYgKGNsYW1wZWQgPT09IHRoaXMuem9vbSkgcmV0dXJuO1xuICAgIHRoaXMuem9vbSA9IGNsYW1wZWQ7XG4gICAgdGhpcy5jbGFtcFBhbigpO1xuICAgIHRoaXMub25ab29tQ2hhbmdlPy4odGhpcy56b29tKTtcbiAgfVxuXG4gIHB1YmxpYyB6b29tSW4oKTogdm9pZCB7XG4gICAgdGhpcy5zZXRab29tKHRoaXMuem9vbSArIDAuNCk7XG4gIH1cblxuICBwdWJsaWMgem9vbU91dCgpOiB2b2lkIHtcbiAgICB0aGlzLnNldFpvb20odGhpcy56b29tIC0gMC40KTtcbiAgfVxuXG4gIHB1YmxpYyBnZXRab29tKCk6IG51bWJlciB7XG4gICAgcmV0dXJuIHRoaXMuem9vbTtcbiAgfVxuXG4gIHByaXZhdGUgY2xhbXBQYW4oKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuem9vbSA8PSAxLjAwMSkge1xuICAgICAgdGhpcy5wYW5YID0gMDtcbiAgICAgIHRoaXMucGFuWSA9IDA7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IG1heFBhblggPSAodGhpcy5jc3NXaWR0aCAqICh0aGlzLnpvb20gLSAxKSkgLyAyO1xuICAgIGNvbnN0IG1heFBhblkgPSAodGhpcy5jc3NIZWlnaHQgKiAodGhpcy56b29tIC0gMSkpIC8gMjtcbiAgICB0aGlzLnBhblggPSBNYXRoLm1heCgtbWF4UGFuWCwgTWF0aC5taW4obWF4UGFuWCwgdGhpcy5wYW5YKSk7XG4gICAgdGhpcy5wYW5ZID0gTWF0aC5tYXgoLW1heFBhblksIE1hdGgubWluKG1heFBhblksIHRoaXMucGFuWSkpO1xuICB9XG5cbiAgcHVibGljIHRyaWdnZXJQdWxzZShcbiAgICByb3c6IG51bWJlcixcbiAgICBjb2w6IG51bWJlcixcbiAgICBraW5kOiAncGxhY2UnIHwgJ21pc3Rha2UnIHwgJ2hpbnQnIHwgJ3VuaXQnXG4gICk6IHZvaWQge1xuICAgIHRoaXMucHVsc2VzLnB1c2goeyByb3csIGNvbCwgdDogMCwga2luZCB9KTtcbiAgfVxuXG4gIHB1YmxpYyB0cmlnZ2VyVmljdG9yeUJ1cnN0KCk6IHZvaWQge1xuICAgIGNvbnN0IGNvbG9ycyA9IFsnIzJFNThCOCcsICcjM0I4MkY2JywgJyM2MEE1RkEnLCAnIzEwQjk4MScsICcjRjU5RTBCJ107XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCA0MjsgaSsrKSB7XG4gICAgICBjb25zdCBhbmdsZSA9IChNYXRoLlBJICogMiAqIGkpIC8gNDIgKyBNYXRoLnJhbmRvbSgpICogMC4yNTtcbiAgICAgIGNvbnN0IHNwZWVkID0gNzAgKyBNYXRoLnJhbmRvbSgpICogMTYwO1xuICAgICAgdGhpcy5zcGFya2xlcy5wdXNoKHtcbiAgICAgICAgeDogdGhpcy5jc3NXaWR0aCAqIDAuNSxcbiAgICAgICAgeTogdGhpcy5jc3NIZWlnaHQgKiAwLjUsXG4gICAgICAgIHZ4OiBNYXRoLmNvcyhhbmdsZSkgKiBzcGVlZCxcbiAgICAgICAgdnk6IE1hdGguc2luKGFuZ2xlKSAqIHNwZWVkIC0gNDAsXG4gICAgICAgIHNpemU6IDMgKyBNYXRoLnJhbmRvbSgpICogNCxcbiAgICAgICAgY29sb3I6IGNvbG9yc1tpICUgY29sb3JzLmxlbmd0aF0sXG4gICAgICAgIGxpZmU6IDAsXG4gICAgICAgIG1heExpZmU6IDAuNzUgKyBNYXRoLnJhbmRvbSgpICogMC41LFxuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIGNsZWFyQW5pbWF0aW9ucygpOiB2b2lkIHtcbiAgICB0aGlzLnB1bHNlcyA9IFtdO1xuICAgIHRoaXMuc3BhcmtsZXMgPSBbXTtcbiAgfVxuXG4gIHB1YmxpYyB1cGRhdGUoZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIGZvciAobGV0IGkgPSB0aGlzLnB1bHNlcy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgY29uc3QgcCA9IHRoaXMucHVsc2VzW2ldO1xuICAgICAgY29uc3Qgc3BlZWQgPSBwLmtpbmQgPT09ICd1bml0JyA/IDIuNCA6IDMuMjtcbiAgICAgIHAudCArPSBkdCAqIHNwZWVkO1xuICAgICAgaWYgKHAudCA+PSAxKSB0aGlzLnB1bHNlcy5zcGxpY2UoaSwgMSk7XG4gICAgfVxuXG4gICAgZm9yIChsZXQgaSA9IHRoaXMuc3BhcmtsZXMubGVuZ3RoIC0gMTsgaSA+PSAwOyBpLS0pIHtcbiAgICAgIGNvbnN0IHMgPSB0aGlzLnNwYXJrbGVzW2ldO1xuICAgICAgcy5saWZlICs9IGR0O1xuICAgICAgcy54ICs9IHMudnggKiBkdDtcbiAgICAgIHMueSArPSBzLnZ5ICogZHQ7XG4gICAgICBzLnZ5ICs9IDI2MCAqIGR0O1xuICAgICAgaWYgKHMubGlmZSA+PSBzLm1heExpZmUpIHRoaXMuc3BhcmtsZXMuc3BsaWNlKGksIDEpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgY29tcHV0ZUxheW91dChwdXp6bGU6IFB1enpsZURhdGEpOiB7XG4gICAgb3JpZ2luWDogbnVtYmVyO1xuICAgIG9yaWdpblk6IG51bWJlcjtcbiAgICBjZWxsOiBudW1iZXI7XG4gICAgYm9hcmRXOiBudW1iZXI7XG4gICAgYm9hcmRIOiBudW1iZXI7XG4gIH0ge1xuICAgIGNvbnN0IGlzU2t5ID0gcHV6emxlLnZhcmlhbnQgPT09ICdza3lzY3JhcGVyJztcbiAgICBjb25zdCBpc0N1YmUgPSBwdXp6bGUudmFyaWFudCA9PT0gJ2N1YmVuZXQnO1xuICAgIGNvbnN0IG1hcmdpbkNlbGxzID0gaXNTa3kgPyAwLjkyIDogaXNDdWJlID8gMC41MiA6IDA7XG4gICAgY29uc3QgcGFkID0gNDtcbiAgICBjb25zdCBlZmZDb2xzID0gcHV6emxlLmNvbHMgKyBtYXJnaW5DZWxscyAqIDI7XG4gICAgY29uc3QgZWZmUm93cyA9IHB1enpsZS5yb3dzICsgbWFyZ2luQ2VsbHMgKiAyO1xuICAgIGNvbnN0IGNlbGwgPSBNYXRoLm1pbihcbiAgICAgICh0aGlzLmNzc1dpZHRoIC0gcGFkICogMikgLyBlZmZDb2xzLFxuICAgICAgKHRoaXMuY3NzSGVpZ2h0IC0gcGFkICogMikgLyBlZmZSb3dzXG4gICAgKTtcbiAgICBjb25zdCBib2FyZFcgPSBjZWxsICogcHV6emxlLmNvbHM7XG4gICAgY29uc3QgYm9hcmRIID0gY2VsbCAqIHB1enpsZS5yb3dzO1xuICAgIGNvbnN0IG9yaWdpblggPSAodGhpcy5jc3NXaWR0aCAtIGJvYXJkVykgLyAyO1xuICAgIGNvbnN0IG9yaWdpblkgPSAodGhpcy5jc3NIZWlnaHQgLSBib2FyZEgpIC8gMjtcbiAgICByZXR1cm4geyBvcmlnaW5YLCBvcmlnaW5ZLCBjZWxsLCBib2FyZFcsIGJvYXJkSCB9O1xuICB9XG5cbiAgcHJpdmF0ZSBzY3JlZW5Ub0JvYXJkKGNsaWVudFg6IG51bWJlciwgY2xpZW50WTogbnVtYmVyKTogeyB4OiBudW1iZXI7IHk6IG51bWJlciB9IHtcbiAgICBjb25zdCByZWN0ID0gdGhpcy5jYW52YXMuZ2V0Qm91bmRpbmdDbGllbnRSZWN0KCk7XG4gICAgY29uc3Qgc3ggPSBjbGllbnRYIC0gcmVjdC5sZWZ0O1xuICAgIGNvbnN0IHN5ID0gY2xpZW50WSAtIHJlY3QudG9wO1xuICAgIGNvbnN0IGN4ID0gdGhpcy5jc3NXaWR0aCAvIDI7XG4gICAgY29uc3QgY3kgPSB0aGlzLmNzc0hlaWdodCAvIDI7XG4gICAgY29uc3QgYnggPSAoc3ggLSBjeCAtIHRoaXMucGFuWCkgLyB0aGlzLnpvb20gKyBjeDtcbiAgICBjb25zdCBieSA9IChzeSAtIGN5IC0gdGhpcy5wYW5ZKSAvIHRoaXMuem9vbSArIGN5O1xuICAgIHJldHVybiB7IHg6IGJ4LCB5OiBieSB9O1xuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVQb2ludGVyRG93biA9IChldjogUG9pbnRlckV2ZW50KTogdm9pZCA9PiB7XG4gICAgaWYgKCF0aGlzLmxhc3RQdXp6bGVSZWYpIHJldHVybjtcbiAgICBpZiAodGhpcy5sYXN0UHV6emxlUmVmLnZhcmlhbnQgPT09ICdzYW11cmFpJyAmJiB0aGlzLnpvb20gPiAxLjAxKSB7XG4gICAgICB0aGlzLmRyYWdnaW5nID0gdHJ1ZTtcbiAgICAgIHRoaXMuZHJhZ01vdmVkID0gZmFsc2U7XG4gICAgICB0aGlzLmRyYWdTdGFydFggPSBldi5jbGllbnRYO1xuICAgICAgdGhpcy5kcmFnU3RhcnRZID0gZXYuY2xpZW50WTtcbiAgICAgIHRoaXMucGFuU3RhcnRYID0gdGhpcy5wYW5YO1xuICAgICAgdGhpcy5wYW5TdGFydFkgPSB0aGlzLnBhblk7XG4gICAgICB0cnkge1xuICAgICAgICB0aGlzLmNhbnZhcy5zZXRQb2ludGVyQ2FwdHVyZShldi5wb2ludGVySWQpO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIC8vIElnbm9yZSBjYXB0dXJlIGZhaWx1cmVzXG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHRoaXMuc2VsZWN0Q2VsbEF0UG9pbnRlcihldi5jbGllbnRYLCBldi5jbGllbnRZKTtcbiAgfTtcblxuICBwcml2YXRlIGhhbmRsZVBvaW50ZXJNb3ZlID0gKGV2OiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZHJhZ2dpbmcpIHJldHVybjtcbiAgICBjb25zdCBkeCA9IGV2LmNsaWVudFggLSB0aGlzLmRyYWdTdGFydFg7XG4gICAgY29uc3QgZHkgPSBldi5jbGllbnRZIC0gdGhpcy5kcmFnU3RhcnRZO1xuICAgIGlmIChNYXRoLmh5cG90KGR4LCBkeSkgPiA2KSB7XG4gICAgICB0aGlzLmRyYWdNb3ZlZCA9IHRydWU7XG4gICAgfVxuICAgIGlmICh0aGlzLmRyYWdNb3ZlZCkge1xuICAgICAgdGhpcy5wYW5YID0gdGhpcy5wYW5TdGFydFggKyBkeDtcbiAgICAgIHRoaXMucGFuWSA9IHRoaXMucGFuU3RhcnRZICsgZHk7XG4gICAgICB0aGlzLmNsYW1wUGFuKCk7XG4gICAgfVxuICB9O1xuXG4gIHByaXZhdGUgaGFuZGxlUG9pbnRlclVwID0gKGV2OiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZHJhZ2dpbmcpIHJldHVybjtcbiAgICBjb25zdCB3YXNUYXAgPSAhdGhpcy5kcmFnTW92ZWQ7XG4gICAgdGhpcy5kcmFnZ2luZyA9IGZhbHNlO1xuICAgIHRoaXMuZHJhZ01vdmVkID0gZmFsc2U7XG4gICAgdHJ5IHtcbiAgICAgIHRoaXMuY2FudmFzLnJlbGVhc2VQb2ludGVyQ2FwdHVyZShldi5wb2ludGVySWQpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gSWdub3JlXG4gICAgfVxuICAgIGlmICh3YXNUYXApIHtcbiAgICAgIHRoaXMuc2VsZWN0Q2VsbEF0UG9pbnRlcihldi5jbGllbnRYLCBldi5jbGllbnRZKTtcbiAgICB9XG4gIH07XG5cbiAgcHJpdmF0ZSBoYW5kbGVXaGVlbCA9IChldjogV2hlZWxFdmVudCk6IHZvaWQgPT4ge1xuICAgIGlmICghdGhpcy5sYXN0UHV6emxlUmVmIHx8IHRoaXMubGFzdFB1enpsZVJlZi52YXJpYW50ICE9PSAnc2FtdXJhaScpIHJldHVybjtcbiAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgIGNvbnN0IGRlbHRhID0gZXYuZGVsdGFZIDwgMCA/IDAuMjUgOiAtMC4yNTtcbiAgICB0aGlzLnNldFpvb20odGhpcy56b29tICsgZGVsdGEpO1xuICB9O1xuXG4gIHByaXZhdGUgc2VsZWN0Q2VsbEF0UG9pbnRlcihjbGllbnRYOiBudW1iZXIsIGNsaWVudFk6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IHB1enpsZSA9IHRoaXMubGFzdFB1enpsZVJlZjtcbiAgICBpZiAoIXB1enpsZSkgcmV0dXJuO1xuICAgIGNvbnN0IHsgeCwgeSB9ID0gdGhpcy5zY3JlZW5Ub0JvYXJkKGNsaWVudFgsIGNsaWVudFkpO1xuICAgIGNvbnN0IHsgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCB9ID0gdGhpcy5jb21wdXRlTGF5b3V0KHB1enpsZSk7XG4gICAgY29uc3QgY29sID0gTWF0aC5mbG9vcigoeCAtIG9yaWdpblgpIC8gY2VsbCk7XG4gICAgY29uc3Qgcm93ID0gTWF0aC5mbG9vcigoeSAtIG9yaWdpblkpIC8gY2VsbCk7XG4gICAgaWYgKGlzQWN0aXZlQ2VsbChwdXp6bGUsIHJvdywgY29sKSkge1xuICAgICAgdGhpcy5vblNlbGVjdENlbGwocm93LCBjb2wpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgZW5zdXJlQ2FnZUxvb2t1cChwdXp6bGU6IFB1enpsZURhdGEpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5sYXN0UHV6emxlUmVmID09PSBwdXp6bGUpIHJldHVybjtcbiAgICB0aGlzLmxhc3RQdXp6bGVSZWYgPSBwdXp6bGU7XG4gICAgaWYgKHB1enpsZS52YXJpYW50ICE9PSAnc2FtdXJhaScpIHtcbiAgICAgIHRoaXMuem9vbSA9IDE7XG4gICAgICB0aGlzLnBhblggPSAwO1xuICAgICAgdGhpcy5wYW5ZID0gMDtcbiAgICB9XG4gICAgaWYgKHB1enpsZS52YXJpYW50ID09PSAna2lsbGVyJyAmJiBwdXp6bGUuY2FnZXMpIHtcbiAgICAgIGNvbnN0IGdyaWQgPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBwdXp6bGUucm93cyB9LCAoKSA9PlxuICAgICAgICBuZXcgQXJyYXk8bnVtYmVyPihwdXp6bGUuY29scykuZmlsbCgtMSlcbiAgICAgICk7XG4gICAgICBmb3IgKGNvbnN0IGNhZ2Ugb2YgcHV6emxlLmNhZ2VzKSB7XG4gICAgICAgIGZvciAoY29uc3QgW3IsIGNdIG9mIGNhZ2UuY2VsbHMpIHtcbiAgICAgICAgICBncmlkW3JdW2NdID0gY2FnZS5pZDtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgdGhpcy5jYWdlSWRHcmlkID0gZ3JpZDtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5jYWdlSWRHcmlkID0gbnVsbDtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgcmVuZGVyKHN0YXRlOiBCb2FyZFJlbmRlclN0YXRlKTogdm9pZCB7XG4gICAgY29uc3QgeyBwdXp6bGUsIHZhbHVlcywgbm90ZXMsIHdyb25nTWFzaywgc2VsZWN0ZWRSb3csIHNlbGVjdGVkQ29sLCBsYW5ndWFnZSB9ID0gc3RhdGU7XG4gICAgdGhpcy5lbnN1cmVDYWdlTG9va3VwKHB1enpsZSk7XG5cbiAgICBjb25zdCBjdHggPSB0aGlzLmN0eDtcbiAgICBjb25zdCBidW5kbGUgPSBnZXRCdW5kbGUobGFuZ3VhZ2UpO1xuICAgIGNvbnN0IHsgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCwgYm9hcmRXLCBib2FyZEggfSA9IHRoaXMuY29tcHV0ZUxheW91dChwdXp6bGUpO1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguc2NhbGUodGhpcy5kcHIsIHRoaXMuZHByKTtcblxuICAgIC8vIEJhc2UgY3Jpc3Agd2hpdGUgY2FyZCBmaWxsXG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjRkZGRkZGJztcbiAgICBjdHguZmlsbFJlY3QoMCwgMCwgdGhpcy5jc3NXaWR0aCwgdGhpcy5jc3NIZWlnaHQpO1xuXG4gICAgaWYgKHN0YXRlLnBhdXNlZCkge1xuICAgICAgY3R4LmZpbGxTdHlsZSA9ICcjRjhGQUZDJztcbiAgICAgIGN0eC5maWxsUmVjdCg0LCA0LCB0aGlzLmNzc1dpZHRoIC0gOCwgdGhpcy5jc3NIZWlnaHQgLSA4KTtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjMzM0MTU1JztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAyO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoNCwgNCwgdGhpcy5jc3NXaWR0aCAtIDgsIHRoaXMuY3NzSGVpZ2h0IC0gOCk7XG5cbiAgICAgIGN0eC5maWxsU3R5bGUgPSAnIzY0NzQ4Qic7XG4gICAgICBjdHguZm9udCA9IGA2MDAgJHtNYXRoLnJvdW5kKE1hdGgubWluKHRoaXMuY3NzV2lkdGgsIHRoaXMuY3NzSGVpZ2h0KSAqIDAuMDY1KX1weCBcIlZhcmVsYVJvdW5kXCIsIHNhbnMtc2VyaWZgO1xuICAgICAgY3R4LnRleHRBbGlnbiA9ICdjZW50ZXInO1xuICAgICAgY3R4LnRleHRCYXNlbGluZSA9ICdtaWRkbGUnO1xuICAgICAgY3R4LmZpbGxUZXh0KGJ1bmRsZS5wYXVzZWRPdmVybGF5LCB0aGlzLmNzc1dpZHRoIC8gMiwgdGhpcy5jc3NIZWlnaHQgLyAyKTtcbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgLy8gQXBwbHkgcGFuICYgem9vbSB0cmFuc2Zvcm0gYXJvdW5kIGNhbnZhcyBjZW50ZXJcbiAgICBjdHguc2F2ZSgpO1xuICAgIGlmICh0aGlzLnpvb20gIT09IDEgfHwgdGhpcy5wYW5YICE9PSAwIHx8IHRoaXMucGFuWSAhPT0gMCkge1xuICAgICAgY3R4LnRyYW5zbGF0ZSh0aGlzLmNzc1dpZHRoIC8gMiArIHRoaXMucGFuWCwgdGhpcy5jc3NIZWlnaHQgLyAyICsgdGhpcy5wYW5ZKTtcbiAgICAgIGN0eC5zY2FsZSh0aGlzLnpvb20sIHRoaXMuem9vbSk7XG4gICAgICBjdHgudHJhbnNsYXRlKC10aGlzLmNzc1dpZHRoIC8gMiwgLXRoaXMuY3NzSGVpZ2h0IC8gMik7XG4gICAgfVxuXG4gICAgLy8gQnVpbGQgcGVlciBsb29rdXAgc2V0IGZvciBzZWxlY3RlZCBjZWxsXG4gICAgY29uc3QgcGVlcktleXMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgICBpZiAoc2VsZWN0ZWRSb3cgPj0gMCAmJiBzZWxlY3RlZENvbCA+PSAwICYmIGlzQWN0aXZlQ2VsbChwdXp6bGUsIHNlbGVjdGVkUm93LCBzZWxlY3RlZENvbCkpIHtcbiAgICAgIGZvciAoY29uc3QgW3ByLCBwY10gb2YgZ2V0UGVlcnMocHV6emxlLCBzZWxlY3RlZFJvdywgc2VsZWN0ZWRDb2wpKSB7XG4gICAgICAgIHBlZXJLZXlzLmFkZChgJHtwcn0sJHtwY31gKTtcbiAgICAgIH1cbiAgICB9XG4gICAgY29uc3Qgc2VsVmFsID1cbiAgICAgIHNlbGVjdGVkUm93ID49IDAgJiYgc2VsZWN0ZWRDb2wgPj0gMCAmJiBpc0FjdGl2ZUNlbGwocHV6emxlLCBzZWxlY3RlZFJvdywgc2VsZWN0ZWRDb2wpXG4gICAgICAgID8gdmFsdWVzW3NlbGVjdGVkUm93XVtzZWxlY3RlZENvbF1cbiAgICAgICAgOiAwO1xuXG4gICAgLy8gMS4gQ2VsbCBiYWNrZ3JvdW5kIGZpbGxzXG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBwdXp6bGUucm93czsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHB1enpsZS5jb2xzOyBjKyspIHtcbiAgICAgICAgaWYgKCFpc0FjdGl2ZUNlbGwocHV6emxlLCByLCBjKSkgY29udGludWU7XG4gICAgICAgIGNvbnN0IHggPSBvcmlnaW5YICsgYyAqIGNlbGw7XG4gICAgICAgIGNvbnN0IHkgPSBvcmlnaW5ZICsgciAqIGNlbGw7XG5cbiAgICAgICAgLy8gVmFyaWFudCBiYXNlIHRpbnRzXG4gICAgICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2ppZ3NhdycgJiYgcHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSBKSUdTQVdfUEFMRVRURVtwdXp6bGUucmVnaW9uTWFwW3JdW2NdICUgSklHU0FXX1BBTEVUVEUubGVuZ3RoXTtcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH0gZWxzZSBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdkaWFnb25hbCcgJiYgKHIgPT09IGMgfHwgciArIGMgPT09IHB1enpsZS5zaXplIC0gMSkpIHtcbiAgICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNGMkY2RkYnO1xuICAgICAgICAgIGN0eC5maWxsUmVjdCh4LCB5LCBjZWxsLCBjZWxsKTtcbiAgICAgICAgfSBlbHNlIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknICYmIGlzU2FtdXJhaU92ZXJsYXBDZWxsKHIsIGMpKSB7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICcjRkZGQkVCJztcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH0gZWxzZSBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdjdWJlbmV0Jykge1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSAnI0Y4RkFGQyc7XG4gICAgICAgICAgY3R4LmZpbGxSZWN0KHgsIHksIGNlbGwsIGNlbGwpO1xuICAgICAgICB9XG5cbiAgICAgICAgLy8gV2luZG93IChIeXBlcikgNCBzaGFkZWQgM3gzIGJveGVzXG4gICAgICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3dpbmRvdycpIHtcbiAgICAgICAgICBjb25zdCBpbldpbiA9IFdJTkRPV19CT1hFUy5zb21lKFxuICAgICAgICAgICAgKHcpID0+IHIgPj0gdy5yMCAmJiByIDwgdy5yMCArIDMgJiYgYyA+PSB3LmMwICYmIGMgPCB3LmMwICsgM1xuICAgICAgICAgICk7XG4gICAgICAgICAgaWYgKGluV2luKSB7XG4gICAgICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNFRUYyRkYnO1xuICAgICAgICAgICAgY3R4LmZpbGxSZWN0KHgsIHksIGNlbGwsIGNlbGwpO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuXG4gICAgICAgIGNvbnN0IGlzU2VsZWN0ZWQgPSByID09PSBzZWxlY3RlZFJvdyAmJiBjID09PSBzZWxlY3RlZENvbDtcbiAgICAgICAgY29uc3QgaXNQZWVyID0gcGVlcktleXMuaGFzKGAke3J9LCR7Y31gKTtcbiAgICAgICAgY29uc3QgaXNTYW1lRGlnaXQgPVxuICAgICAgICAgIHN0YXRlLmhpZ2hsaWdodFNhbWVEaWdpdHMgJiZcbiAgICAgICAgICBzZWxWYWwgPiAwICYmXG4gICAgICAgICAgdmFsdWVzW3JdW2NdID09PSBzZWxWYWwgJiZcbiAgICAgICAgICAhaXNTZWxlY3RlZDtcbiAgICAgICAgY29uc3QgaXNXcm9uZyA9IHdyb25nTWFza1tyXVtjXTtcblxuICAgICAgICBpZiAoaXNQZWVyKSB7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDIxOSwgMjM0LCAyNTQsIDAuNzIpJztcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGlzU2FtZURpZ2l0KSB7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICcjQzdFMEZDJztcbiAgICAgICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGlzU2VsZWN0ZWQpIHtcbiAgICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNBOUQ2RkYnO1xuICAgICAgICAgIGN0eC5maWxsUmVjdCh4LCB5LCBjZWxsLCBjZWxsKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoaXNXcm9uZykge1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSBpc1NlbGVjdGVkID8gJyNGQ0E1QTUnIDogJyNGRUUyRTInO1xuICAgICAgICAgIGN0eC5maWxsUmVjdCh4LCB5LCBjZWxsLCBjZWxsKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIDIuIFVuaXQgJiBjZWxsIHB1bHNlIG92ZXJsYXlzXG4gICAgZm9yIChjb25zdCBwIG9mIHRoaXMucHVsc2VzKSB7XG4gICAgICBpZiAoIWlzQWN0aXZlQ2VsbChwdXp6bGUsIHAucm93LCBwLmNvbCkpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgeCA9IG9yaWdpblggKyBwLmNvbCAqIGNlbGw7XG4gICAgICBjb25zdCB5ID0gb3JpZ2luWSArIHAucm93ICogY2VsbDtcbiAgICAgIGNvbnN0IGFscGhhID0gKDEgLSBwLnQpICogKHAua2luZCA9PT0gJ3VuaXQnID8gMC4zNSA6IDAuNDUpO1xuICAgICAgaWYgKHAua2luZCA9PT0gJ21pc3Rha2UnKSB7XG4gICAgICAgIGN0eC5maWxsU3R5bGUgPSBgcmdiYSgyMzksIDY4LCA2OCwgJHthbHBoYX0pYDtcbiAgICAgIH0gZWxzZSBpZiAocC5raW5kID09PSAnaGludCcpIHtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGByZ2JhKDE2LCAxODUsIDEyOSwgJHthbHBoYX0pYDtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGN0eC5maWxsU3R5bGUgPSBgcmdiYSg1OSwgMTMwLCAyNDYsICR7YWxwaGF9KWA7XG4gICAgICB9XG4gICAgICBjdHguZmlsbFJlY3QoeCwgeSwgY2VsbCwgY2VsbCk7XG4gICAgfVxuXG4gICAgLy8gMy4gVmFyaWFudCB1bmRlci1kaWdpdCBvdmVybGF5czogT2RkLUV2ZW4sIERpYWdvbmFsLCBXaW5kb3cgZnJhbWVzLCBBcnJvd3NcbiAgICBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdvZGRldmVuJyAmJiBwdXp6bGUub2RkRXZlbk1hcCkge1xuICAgICAgdGhpcy5yZW5kZXJPZGRFdmVuTWFya2VycyhjdHgsIHB1enpsZSwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2RpYWdvbmFsJykge1xuICAgICAgY3R4LnNhdmUoKTtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDQ2LCA4OCwgMTg0LCAwLjE4KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gMS41O1xuICAgICAgY3R4LnNldExpbmVEYXNoKFs1LCA1XSk7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBjdHgubW92ZVRvKG9yaWdpblggKyA0LCBvcmlnaW5ZICsgNCk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyBib2FyZFcgLSA0LCBvcmlnaW5ZICsgYm9hcmRIIC0gNCk7XG4gICAgICBjdHgubW92ZVRvKG9yaWdpblggKyBib2FyZFcgLSA0LCBvcmlnaW5ZICsgNCk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyA0LCBvcmlnaW5ZICsgYm9hcmRIIC0gNCk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG4gICAgICBjdHgucmVzdG9yZSgpO1xuICAgIH1cbiAgICBpZiAocHV6emxlLnZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgICBjdHguc2F2ZSgpO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoOTksIDEwMiwgMjQxLCAwLjU1KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gMS42O1xuICAgICAgZm9yIChjb25zdCB3IG9mIFdJTkRPV19CT1hFUykge1xuICAgICAgICBjdHguc3Ryb2tlUmVjdChcbiAgICAgICAgICBvcmlnaW5YICsgdy5jMCAqIGNlbGwgKyAxLjUsXG4gICAgICAgICAgb3JpZ2luWSArIHcucjAgKiBjZWxsICsgMS41LFxuICAgICAgICAgIGNlbGwgKiAzIC0gMyxcbiAgICAgICAgICBjZWxsICogMyAtIDNcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgfVxuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2Fycm93JyAmJiBwdXp6bGUuYXJyb3dzKSB7XG4gICAgICB0aGlzLnJlbmRlckFycm93cyhjdHgsIHB1enpsZSwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuXG4gICAgLy8gNC4gR3JpZCBsaW5lcyAmIHZhcmlhbnQgYm91bmRhcmllc1xuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2ppZ3NhdycgJiYgcHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgdGhpcy5yZW5kZXJKaWdzYXdHcmlkKGN0eCwgcHV6emxlLCBvcmlnaW5YLCBvcmlnaW5ZLCBjZWxsLCBib2FyZFcsIGJvYXJkSCk7XG4gICAgfSBlbHNlIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgICB0aGlzLnJlbmRlclNhbXVyYWlHcmlkKGN0eCwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfSBlbHNlIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ2N1YmVuZXQnKSB7XG4gICAgICB0aGlzLnJlbmRlckN1YmVOZXRHcmlkKGN0eCwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCwgYnVuZGxlLmN1YmVGYWNlcyk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMucmVuZGVyU3RhbmRhcmRHcmlkKGN0eCwgcHV6emxlLCBvcmlnaW5YLCBvcmlnaW5ZLCBjZWxsLCBib2FyZFcsIGJvYXJkSCk7XG4gICAgfVxuXG4gICAgLy8gNS4gT3Zlci1ncmlkIHZhcmlhbnQgbWFya2VyczogS2lsbGVyIGNhZ2VzLCBDb25zZWN1dGl2ZSBiYXJzLCBTa3lzY3JhcGVyIG91dGVyIGNsdWVzXG4gICAgaWYgKHB1enpsZS52YXJpYW50ID09PSAna2lsbGVyJyAmJiBwdXp6bGUuY2FnZXMgJiYgdGhpcy5jYWdlSWRHcmlkKSB7XG4gICAgICB0aGlzLnJlbmRlcktpbGxlckNhZ2VzKGN0eCwgcHV6emxlLCB2YWx1ZXMsIG9yaWdpblgsIG9yaWdpblksIGNlbGwpO1xuICAgIH1cbiAgICBpZiAocHV6emxlLnZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScgJiYgcHV6emxlLmNvbnNlY3V0aXZlSCAmJiBwdXp6bGUuY29uc2VjdXRpdmVWKSB7XG4gICAgICB0aGlzLnJlbmRlckNvbnNlY3V0aXZlQmFycyhjdHgsIHB1enpsZSwgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuICAgIGlmIChwdXp6bGUudmFyaWFudCA9PT0gJ3NreXNjcmFwZXInICYmIHB1enpsZS5za3lzY3JhcGVycykge1xuICAgICAgdGhpcy5yZW5kZXJTa3lzY3JhcGVyQ2x1ZXMoY3R4LCBwdXp6bGUsIHZhbHVlcywgb3JpZ2luWCwgb3JpZ2luWSwgY2VsbCk7XG4gICAgfVxuXG4gICAgLy8gNi4gRGlnaXRzICYgUGVuY2lsIE5vdGVzXG4gICAgY29uc3QgaXNLaWxsZXIgPSBwdXp6bGUudmFyaWFudCA9PT0gJ2tpbGxlcic7XG4gICAgY29uc3Qgc2l6ZVNjYWxlID0gaXNLaWxsZXJcbiAgICAgID8gMC41M1xuICAgICAgOiBwdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknXG4gICAgICAgID8gMC42MlxuICAgICAgICA6IHB1enpsZS5tYXhEaWdpdCA8PSA2XG4gICAgICAgICAgPyAwLjYyXG4gICAgICAgICAgOiBwdXp6bGUubWF4RGlnaXQgPT09IDlcbiAgICAgICAgICAgID8gMC42XG4gICAgICAgICAgICA6IHB1enpsZS5tYXhEaWdpdCA9PT0gMTJcbiAgICAgICAgICAgICAgPyAwLjU4XG4gICAgICAgICAgICAgIDogMC41NjtcbiAgICBjb25zdCBkaWdpdEZvbnRQeCA9IE1hdGgubWF4KDgsIE1hdGgucm91bmQoY2VsbCAqIHNpemVTY2FsZSkpO1xuICAgIGNvbnN0IGtpbGxlck9mZnNldFkgPSBpc0tpbGxlciA/IGNlbGwgKiAwLjEzIDogMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgcHV6emxlLnJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBwdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgIGlmICghaXNBY3RpdmVDZWxsKHB1enpsZSwgciwgYykpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCB2YWwgPSB2YWx1ZXNbcl1bY107XG4gICAgICAgIGNvbnN0IGN4ID0gb3JpZ2luWCArIChjICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGNvbnN0IGN5ID0gb3JpZ2luWSArIChyICsgMC41KSAqIGNlbGwgKyBraWxsZXJPZmZzZXRZO1xuXG4gICAgICAgIGlmICh2YWwgPiAwKSB7XG4gICAgICAgICAgY29uc3QgaXNHaXZlbiA9IHB1enpsZS5naXZlbnNbcl1bY10gPiAwO1xuICAgICAgICAgIGNvbnN0IGlzV3JvbmcgPSB3cm9uZ01hc2tbcl1bY107XG4gICAgICAgICAgbGV0IHNoYWtlWCA9IDA7XG4gICAgICAgICAgbGV0IHNjYWxlID0gMTtcbiAgICAgICAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy5wdWxzZXMpIHtcbiAgICAgICAgICAgIGlmIChwLnJvdyA9PT0gciAmJiBwLmNvbCA9PT0gYykge1xuICAgICAgICAgICAgICBpZiAocC5raW5kID09PSAnbWlzdGFrZScpIHtcbiAgICAgICAgICAgICAgICBzaGFrZVggPSBNYXRoLnNpbihwLnQgKiBNYXRoLlBJICogNSkgKiAoMSAtIHAudCkgKiA0O1xuICAgICAgICAgICAgICB9IGVsc2UgaWYgKHAua2luZCA9PT0gJ3BsYWNlJyB8fCBwLmtpbmQgPT09ICdoaW50Jykge1xuICAgICAgICAgICAgICAgIHNjYWxlID0gMSArIE1hdGguc2luKHAudCAqIE1hdGguUEkpICogMC4xNjtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfVxuICAgICAgICAgIH1cblxuICAgICAgICAgIGN0eC5zYXZlKCk7XG4gICAgICAgICAgY3R4LnRyYW5zbGF0ZShjeCArIHNoYWtlWCwgY3kpO1xuICAgICAgICAgIGlmIChzY2FsZSAhPT0gMSkgY3R4LnNjYWxlKHNjYWxlLCBzY2FsZSk7XG4gICAgICAgICAgY3R4LmZvbnQgPSBgJHtpc0dpdmVuID8gJzYwMCcgOiAnNTAwJ30gJHtkaWdpdEZvbnRQeH1weCBcIlZhcmVsYVJvdW5kXCIsIC1hcHBsZS1zeXN0ZW0sIHNhbnMtc2VyaWZgO1xuICAgICAgICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICAgICAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGlzV3JvbmdcbiAgICAgICAgICAgID8gJyNEQzI2MjYnXG4gICAgICAgICAgICA6IGlzR2l2ZW5cbiAgICAgICAgICAgICAgPyAnIzExMTgyNydcbiAgICAgICAgICAgICAgOiAnIzJFNThCOCc7XG4gICAgICAgICAgY3R4LmZpbGxUZXh0KGRpZ2l0VG9TeW1ib2wodmFsKSwgMCwgMSk7XG4gICAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgICAgfSBlbHNlIGlmIChub3Rlc1tyXVtjXS5zaXplID4gMCkge1xuICAgICAgICAgIHRoaXMucmVuZGVyQ2VsbE5vdGVzKFxuICAgICAgICAgICAgY3R4LFxuICAgICAgICAgICAgbm90ZXNbcl1bY10sXG4gICAgICAgICAgICBvcmlnaW5YICsgYyAqIGNlbGwsXG4gICAgICAgICAgICBvcmlnaW5ZICsgciAqIGNlbGwsXG4gICAgICAgICAgICBjZWxsLFxuICAgICAgICAgICAgcHV6emxlLm1heERpZ2l0LFxuICAgICAgICAgICAgaXNLaWxsZXJcbiAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgY3R4LnJlc3RvcmUoKTsgLy8gZW5kIHBhbi96b29tXG5cbiAgICAvLyA3LiBWaWN0b3J5IHNwYXJrbGVzIChzY3JlZW4gc3BhY2UpXG4gICAgZm9yIChjb25zdCBzIG9mIHRoaXMuc3BhcmtsZXMpIHtcbiAgICAgIGNvbnN0IGFscGhhID0gTWF0aC5tYXgoMCwgMSAtIHMubGlmZSAvIHMubWF4TGlmZSk7XG4gICAgICBjdHguc2F2ZSgpO1xuICAgICAgY3R4Lmdsb2JhbEFscGhhID0gYWxwaGE7XG4gICAgICBjdHguZmlsbFN0eWxlID0gcy5jb2xvcjtcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5hcmMocy54LCBzLnksIHMuc2l6ZSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgICAgY3R4LmZpbGwoKTtcbiAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgfVxuXG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyU3RhbmRhcmRHcmlkKFxuICAgIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJELFxuICAgIHB1enpsZTogUHV6emxlRGF0YSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlcixcbiAgICBib2FyZFc6IG51bWJlcixcbiAgICBib2FyZEg6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBzaXplID0gcHV6emxlLnNpemU7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyNDQkQ1RTEnO1xuICAgIGN0eC5saW5lV2lkdGggPSAxO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBmb3IgKGxldCBpID0gMTsgaSA8IHNpemU7IGkrKykge1xuICAgICAgaWYgKGkgJSBwdXp6bGUuYm94Q29scyAhPT0gMCkge1xuICAgICAgICBjb25zdCB4ID0gTWF0aC5yb3VuZChvcmlnaW5YICsgaSAqIGNlbGwpICsgMC41O1xuICAgICAgICBjdHgubW92ZVRvKHgsIG9yaWdpblkpO1xuICAgICAgICBjdHgubGluZVRvKHgsIG9yaWdpblkgKyBib2FyZEgpO1xuICAgICAgfVxuICAgICAgaWYgKGkgJSBwdXp6bGUuYm94Um93cyAhPT0gMCkge1xuICAgICAgICBjb25zdCB5ID0gTWF0aC5yb3VuZChvcmlnaW5ZICsgaSAqIGNlbGwpICsgMC41O1xuICAgICAgICBjdHgubW92ZVRvKG9yaWdpblgsIHkpO1xuICAgICAgICBjdHgubGluZVRvKG9yaWdpblggKyBib2FyZFcsIHkpO1xuICAgICAgfVxuICAgIH1cbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzMzNDE1NSc7XG4gICAgY3R4LmxpbmVXaWR0aCA9IHNpemUgPj0gMTIgPyAxLjggOiAyLjE7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGZvciAobGV0IGMgPSBwdXp6bGUuYm94Q29sczsgYyA8IHNpemU7IGMgKz0gcHV6emxlLmJveENvbHMpIHtcbiAgICAgIGNvbnN0IHggPSBNYXRoLnJvdW5kKG9yaWdpblggKyBjICogY2VsbCk7XG4gICAgICBjdHgubW92ZVRvKHgsIG9yaWdpblkpO1xuICAgICAgY3R4LmxpbmVUbyh4LCBvcmlnaW5ZICsgYm9hcmRIKTtcbiAgICB9XG4gICAgZm9yIChsZXQgciA9IHB1enpsZS5ib3hSb3dzOyByIDwgc2l6ZTsgciArPSBwdXp6bGUuYm94Um93cykge1xuICAgICAgY29uc3QgeSA9IE1hdGgucm91bmQob3JpZ2luWSArIHIgKiBjZWxsKTtcbiAgICAgIGN0eC5tb3ZlVG8ob3JpZ2luWCwgeSk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyBib2FyZFcsIHkpO1xuICAgIH1cbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICBjdHguc3Ryb2tlU3R5bGUgPSBwdXp6bGUudmFyaWFudCA9PT0gJ25vbmNvbnNlY3V0aXZlJyA/ICcjNDMzOENBJyA6ICcjMUUyOTNCJztcbiAgICBjdHgubGluZVdpZHRoID0gMi40O1xuICAgIGN0eC5zdHJva2VSZWN0KG9yaWdpblgsIG9yaWdpblksIGJvYXJkVywgYm9hcmRIKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVySmlnc2F3R3JpZChcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBwdXp6bGU6IFB1enpsZURhdGEsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXIsXG4gICAgYm9hcmRXOiBudW1iZXIsXG4gICAgYm9hcmRIOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgcmVnID0gcHV6emxlLnJlZ2lvbk1hcCE7XG4gICAgY29uc3QgbiA9IHB1enpsZS5zaXplO1xuXG4gICAgLy8gVGhpbiBpbm5lciBsaW5lc1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjQ0JENUUxJztcbiAgICBjdHgubGluZVdpZHRoID0gMTtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgICAgIGNvbnN0IHggPSBvcmlnaW5YICsgYyAqIGNlbGw7XG4gICAgICAgIGNvbnN0IHkgPSBvcmlnaW5ZICsgciAqIGNlbGw7XG4gICAgICAgIGlmIChjIDwgbiAtIDEgJiYgcmVnW3JdW2NdID09PSByZWdbcl1bYyArIDFdKSB7XG4gICAgICAgICAgY29uc3QgbHggPSBNYXRoLnJvdW5kKHggKyBjZWxsKSArIDAuNTtcbiAgICAgICAgICBjdHgubW92ZVRvKGx4LCB5KTtcbiAgICAgICAgICBjdHgubGluZVRvKGx4LCB5ICsgY2VsbCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHIgPCBuIC0gMSAmJiByZWdbcl1bY10gPT09IHJlZ1tyICsgMV1bY10pIHtcbiAgICAgICAgICBjb25zdCBseSA9IE1hdGgucm91bmQoeSArIGNlbGwpICsgMC41O1xuICAgICAgICAgIGN0eC5tb3ZlVG8oeCwgbHkpO1xuICAgICAgICAgIGN0eC5saW5lVG8oeCArIGNlbGwsIGx5KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAvLyBCb2xkIGlycmVndWxhciByZWdpb24gZGl2aWRlcnNcbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzFFMjkzQic7XG4gICAgY3R4LmxpbmVXaWR0aCA9IDIuNTtcbiAgICBjdHgubGluZUNhcCA9ICdyb3VuZCc7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IG47IGMrKykge1xuICAgICAgICBjb25zdCB4ID0gb3JpZ2luWCArIGMgKiBjZWxsO1xuICAgICAgICBjb25zdCB5ID0gb3JpZ2luWSArIHIgKiBjZWxsO1xuICAgICAgICBpZiAoYyA8IG4gLSAxICYmIHJlZ1tyXVtjXSAhPT0gcmVnW3JdW2MgKyAxXSkge1xuICAgICAgICAgIGNvbnN0IGx4ID0gTWF0aC5yb3VuZCh4ICsgY2VsbCk7XG4gICAgICAgICAgY3R4Lm1vdmVUbyhseCwgeSk7XG4gICAgICAgICAgY3R4LmxpbmVUbyhseCwgeSArIGNlbGwpO1xuICAgICAgICB9XG4gICAgICAgIGlmIChyIDwgbiAtIDEgJiYgcmVnW3JdW2NdICE9PSByZWdbciArIDFdW2NdKSB7XG4gICAgICAgICAgY29uc3QgbHkgPSBNYXRoLnJvdW5kKHkgKyBjZWxsKTtcbiAgICAgICAgICBjdHgubW92ZVRvKHgsIGx5KTtcbiAgICAgICAgICBjdHgubGluZVRvKHggKyBjZWxsLCBseSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyMxRTI5M0InO1xuICAgIGN0eC5saW5lV2lkdGggPSAyLjY7XG4gICAgY3R4LnN0cm9rZVJlY3Qob3JpZ2luWCwgb3JpZ2luWSwgYm9hcmRXLCBib2FyZEgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJTYW11cmFpR3JpZChcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICAvLyBEcmF3IGVhY2ggOXg5IHN1YmdyaWQgY2xlYW5seVxuICAgIGZvciAoY29uc3Qgc2cgb2YgU0FNVVJBSV9TVUJHUklEUykge1xuICAgICAgY29uc3QgZ3ggPSBvcmlnaW5YICsgc2cuYzAgKiBjZWxsO1xuICAgICAgY29uc3QgZ3kgPSBvcmlnaW5ZICsgc2cucjAgKiBjZWxsO1xuICAgICAgY29uc3QgZ3cgPSBjZWxsICogOTtcbiAgICAgIGNvbnN0IGdoID0gY2VsbCAqIDk7XG5cbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjQ0JENUUxJztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAwLjg7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBmb3IgKGxldCBpID0gMTsgaSA8IDk7IGkrKykge1xuICAgICAgICBpZiAoaSAlIDMgIT09IDApIHtcbiAgICAgICAgICBjb25zdCB4ID0gZ3ggKyBpICogY2VsbDtcbiAgICAgICAgICBjdHgubW92ZVRvKHgsIGd5KTtcbiAgICAgICAgICBjdHgubGluZVRvKHgsIGd5ICsgZ2gpO1xuICAgICAgICAgIGNvbnN0IHkgPSBneSArIGkgKiBjZWxsO1xuICAgICAgICAgIGN0eC5tb3ZlVG8oZ3gsIHkpO1xuICAgICAgICAgIGN0eC5saW5lVG8oZ3ggKyBndywgeSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJyM0NzU1NjknO1xuICAgICAgY3R4LmxpbmVXaWR0aCA9IDEuNjtcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGZvciAobGV0IGkgPSAzOyBpIDwgOTsgaSArPSAzKSB7XG4gICAgICAgIGNvbnN0IHggPSBneCArIGkgKiBjZWxsO1xuICAgICAgICBjdHgubW92ZVRvKHgsIGd5KTtcbiAgICAgICAgY3R4LmxpbmVUbyh4LCBneSArIGdoKTtcbiAgICAgICAgY29uc3QgeSA9IGd5ICsgaSAqIGNlbGw7XG4gICAgICAgIGN0eC5tb3ZlVG8oZ3gsIHkpO1xuICAgICAgICBjdHgubGluZVRvKGd4ICsgZ3csIHkpO1xuICAgICAgfVxuICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzFFMjkzQic7XG4gICAgICBjdHgubGluZVdpZHRoID0gMi4xO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoZ3gsIGd5LCBndywgZ2gpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyQ3ViZU5ldEdyaWQoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXIsXG4gICAgZmFjZUxhYmVsczogeyBVOiBzdHJpbmc7IEw6IHN0cmluZzsgRjogc3RyaW5nOyBSOiBzdHJpbmc7IEI6IHN0cmluZzsgRDogc3RyaW5nIH1cbiAgKTogdm9pZCB7XG4gICAgLy8gVGhpbiBpbm5lciBsaW5lcyAmIGJvbGQgZmFjZSBvdXRsaW5lc1xuICAgIGZvciAoY29uc3QgZiBvZiBDVUJFX0ZBQ0VTKSB7XG4gICAgICBjb25zdCBmeCA9IG9yaWdpblggKyBmLmMwICogY2VsbDtcbiAgICAgIGNvbnN0IGZ5ID0gb3JpZ2luWSArIGYucjAgKiBjZWxsO1xuICAgICAgY29uc3QgZncgPSBjZWxsICogMztcbiAgICAgIGNvbnN0IGZoID0gY2VsbCAqIDM7XG5cbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjQ0JENUUxJztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAxO1xuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgZm9yIChsZXQgaSA9IDE7IGkgPCAzOyBpKyspIHtcbiAgICAgICAgY3R4Lm1vdmVUbyhmeCArIGkgKiBjZWxsLCBmeSk7XG4gICAgICAgIGN0eC5saW5lVG8oZnggKyBpICogY2VsbCwgZnkgKyBmaCk7XG4gICAgICAgIGN0eC5tb3ZlVG8oZngsIGZ5ICsgaSAqIGNlbGwpO1xuICAgICAgICBjdHgubGluZVRvKGZ4ICsgZncsIGZ5ICsgaSAqIGNlbGwpO1xuICAgICAgfVxuICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzFFMjkzQic7XG4gICAgICBjdHgubGluZVdpZHRoID0gMi4yO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoZngsIGZ5LCBmdywgZmgpO1xuXG4gICAgICAvLyBTdWJ0bGUgd2F0ZXJtYXJrIGZhY2UgdGFnIGluIHRvcC1yaWdodCBjb3JuZXIgb2YgdGhlIGZhY2VcbiAgICAgIGNvbnN0IHRhZ1B4ID0gTWF0aC5tYXgoNywgTWF0aC5yb3VuZChjZWxsICogMC4yNCkpO1xuICAgICAgY3R4LnNhdmUoKTtcbiAgICAgIGN0eC5mb250ID0gYDcwMCAke3RhZ1B4fXB4IFwiVmFyZWxhUm91bmRcIiwgc2Fucy1zZXJpZmA7XG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMTAwLCAxMTYsIDEzOSwgMC41NSknO1xuICAgICAgY3R4LnRleHRBbGlnbiA9ICdyaWdodCc7XG4gICAgICBjdHgudGV4dEJhc2VsaW5lID0gJ3RvcCc7XG4gICAgICBjdHguZmlsbFRleHQoZmFjZUxhYmVsc1tmLmlkXSwgZnggKyBmdyAtIDMsIGZ5ICsgMik7XG4gICAgICBjdHgucmVzdG9yZSgpO1xuICAgIH1cblxuICAgIC8vIENvbG9yLWNvZGVkIDNEIHdyYXAtYXJvdW5kIGZvbGQgZWRnZSBiYXJzICsgcGFpciBsZXR0ZXJzIChBLi5HKVxuICAgIGNvbnN0IGVkZ2VzOiBBcnJheTx7XG4gICAgICB4MTogbnVtYmVyO1xuICAgICAgeTE6IG51bWJlcjtcbiAgICAgIHgyOiBudW1iZXI7XG4gICAgICB5MjogbnVtYmVyO1xuICAgICAgbHg6IG51bWJlcjtcbiAgICAgIGx5OiBudW1iZXI7XG4gICAgICBjb2xvcjogc3RyaW5nO1xuICAgICAgdGFnOiBzdHJpbmc7XG4gICAgfT4gPSBbXG4gICAgICAvLyBBOiBVIHRvcCA8LT4gQiB0b3BcbiAgICAgIHsgeDE6IDMsIHkxOiAwLCB4MjogNiwgeTI6IDAsIGx4OiA0LjUsIGx5OiAtMC4yNiwgY29sb3I6ICcjOEI1Q0Y2JywgdGFnOiAnQScgfSxcbiAgICAgIHsgeDE6IDksIHkxOiAzLCB4MjogMTIsIHkyOiAzLCBseDogMTAuNSwgbHk6IDIuNzQsIGNvbG9yOiAnIzhCNUNGNicsIHRhZzogJ0EnIH0sXG4gICAgICAvLyBCOiBVIGxlZnQgPC0+IEwgdG9wXG4gICAgICB7IHgxOiAzLCB5MTogMCwgeDI6IDMsIHkyOiAzLCBseDogMi43MiwgbHk6IDEuNSwgY29sb3I6ICcjMTBCOTgxJywgdGFnOiAnQicgfSxcbiAgICAgIHsgeDE6IDAsIHkxOiAzLCB4MjogMywgeTI6IDMsIGx4OiAxLjUsIGx5OiAyLjc0LCBjb2xvcjogJyMxMEI5ODEnLCB0YWc6ICdCJyB9LFxuICAgICAgLy8gQzogVSByaWdodCA8LT4gUiB0b3BcbiAgICAgIHsgeDE6IDYsIHkxOiAwLCB4MjogNiwgeTI6IDMsIGx4OiA2LjI4LCBseTogMS41LCBjb2xvcjogJyNGNTlFMEInLCB0YWc6ICdDJyB9LFxuICAgICAgeyB4MTogNiwgeTE6IDMsIHgyOiA5LCB5MjogMywgbHg6IDcuNSwgbHk6IDIuNzQsIGNvbG9yOiAnI0Y1OUUwQicsIHRhZzogJ0MnIH0sXG4gICAgICAvLyBEOiBEIGJvdHRvbSA8LT4gQiBib3R0b21cbiAgICAgIHsgeDE6IDMsIHkxOiA5LCB4MjogNiwgeTI6IDksIGx4OiA0LjUsIGx5OiA5LjI4LCBjb2xvcjogJyNGNDNGNUUnLCB0YWc6ICdEJyB9LFxuICAgICAgeyB4MTogOSwgeTE6IDYsIHgyOiAxMiwgeTI6IDYsIGx4OiAxMC41LCBseTogNi4yOCwgY29sb3I6ICcjRjQzRjVFJywgdGFnOiAnRCcgfSxcbiAgICAgIC8vIEU6IEQgbGVmdCA8LT4gTCBib3R0b21cbiAgICAgIHsgeDE6IDMsIHkxOiA2LCB4MjogMywgeTI6IDksIGx4OiAyLjcyLCBseTogNy41LCBjb2xvcjogJyMwNkI2RDQnLCB0YWc6ICdFJyB9LFxuICAgICAgeyB4MTogMCwgeTE6IDYsIHgyOiAzLCB5MjogNiwgbHg6IDEuNSwgbHk6IDYuMjgsIGNvbG9yOiAnIzA2QjZENCcsIHRhZzogJ0UnIH0sXG4gICAgICAvLyBGOiBEIHJpZ2h0IDwtPiBSIGJvdHRvbVxuICAgICAgeyB4MTogNiwgeTE6IDYsIHgyOiA2LCB5MjogOSwgbHg6IDYuMjgsIGx5OiA3LjUsIGNvbG9yOiAnI0Y5NzMxNicsIHRhZzogJ0YnIH0sXG4gICAgICB7IHgxOiA2LCB5MTogNiwgeDI6IDksIHkyOiA2LCBseDogNy41LCBseTogNi4yOCwgY29sb3I6ICcjRjk3MzE2JywgdGFnOiAnRicgfSxcbiAgICAgIC8vIEc6IEwgbGVmdCA8LT4gQiByaWdodFxuICAgICAgeyB4MTogMCwgeTE6IDMsIHgyOiAwLCB5MjogNiwgbHg6IC0wLjI2LCBseTogNC41LCBjb2xvcjogJyMyNTYzRUInLCB0YWc6ICdHJyB9LFxuICAgICAgeyB4MTogMTIsIHkxOiAzLCB4MjogMTIsIHkyOiA2LCBseDogMTIuMjYsIGx5OiA0LjUsIGNvbG9yOiAnIzI1NjNFQicsIHRhZzogJ0cnIH0sXG4gICAgXTtcblxuICAgIGNvbnN0IGJhZGdlRm9udCA9IE1hdGgubWF4KDgsIE1hdGgucm91bmQoY2VsbCAqIDAuMykpO1xuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LmxpbmVDYXAgPSAncm91bmQnO1xuICAgIGN0eC5mb250ID0gYDcwMCAke2JhZGdlRm9udH1weCBcIlNwYWNlTW9ub1wiLCBtb25vc3BhY2VgO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG5cbiAgICBmb3IgKGNvbnN0IGUgb2YgZWRnZXMpIHtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9IGUuY29sb3I7XG4gICAgICBjdHgubGluZVdpZHRoID0gMy4yO1xuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4Lm1vdmVUbyhvcmlnaW5YICsgZS54MSAqIGNlbGwsIG9yaWdpblkgKyBlLnkxICogY2VsbCk7XG4gICAgICBjdHgubGluZVRvKG9yaWdpblggKyBlLngyICogY2VsbCwgb3JpZ2luWSArIGUueTIgKiBjZWxsKTtcbiAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgY29uc3QgYnggPSBvcmlnaW5YICsgZS5seCAqIGNlbGw7XG4gICAgICBjb25zdCBieSA9IG9yaWdpblkgKyBlLmx5ICogY2VsbDtcbiAgICAgIGN0eC5maWxsU3R5bGUgPSBlLmNvbG9yO1xuICAgICAgY3R4LmZpbGxUZXh0KGUudGFnLCBieCwgYnkpO1xuICAgIH1cbiAgICBjdHgucmVzdG9yZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJPZGRFdmVuTWFya2VycyhcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBwdXp6bGU6IFB1enpsZURhdGEsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgbWFwID0gcHV6emxlLm9kZEV2ZW5NYXAhO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgcHV6emxlLnJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBwdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgIGNvbnN0IG1hcmtlciA9IG1hcFtyXVtjXTtcbiAgICAgICAgaWYgKG1hcmtlciA9PT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGN4ID0gb3JpZ2luWCArIChjICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGNvbnN0IGN5ID0gb3JpZ2luWSArIChyICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGlmIChtYXJrZXIgPT09IDEpIHtcbiAgICAgICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICAgICAgY3R4LmFyYyhjeCwgY3ksIGNlbGwgKiAwLjM3LCAwLCBNYXRoLlBJICogMik7XG4gICAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDc5LCA3MCwgMjI5LCAwLjEzKSc7XG4gICAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgICBjdHguc3Ryb2tlU3R5bGUgPSAncmdiYSg3OSwgNzAsIDIyOSwgMC4zMiknO1xuICAgICAgICAgIGN0eC5saW5lV2lkdGggPSAxLjI1O1xuICAgICAgICAgIGN0eC5zdHJva2UoKTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBjb25zdCBzID0gY2VsbCAqIDAuNjg7XG4gICAgICAgICAgdGhpcy5yb3VuZFJlY3RQYXRoKGN0eCwgY3ggLSBzIC8gMiwgY3kgLSBzIC8gMiwgcywgcywgY2VsbCAqIDAuMTIpO1xuICAgICAgICAgIGN0eC5maWxsU3R5bGUgPSAncmdiYSgyMTcsIDExOSwgNiwgMC4xMyknO1xuICAgICAgICAgIGN0eC5maWxsKCk7XG4gICAgICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMjE3LCAxMTksIDYsIDAuMzIpJztcbiAgICAgICAgICBjdHgubGluZVdpZHRoID0gMS4yNTtcbiAgICAgICAgICBjdHguc3Ryb2tlKCk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHJlbmRlckNvbnNlY3V0aXZlQmFycyhcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBwdXp6bGU6IFB1enpsZURhdGEsXG4gICAgb3JpZ2luWDogbnVtYmVyLFxuICAgIG9yaWdpblk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgY0ggPSBwdXp6bGUuY29uc2VjdXRpdmVIITtcbiAgICBjb25zdCBjViA9IHB1enpsZS5jb25zZWN1dGl2ZVYhO1xuICAgIGNvbnN0IG4gPSBwdXp6bGUuc2l6ZTtcbiAgICBjb25zdCBiYXJMb25nID0gY2VsbCAqIDAuMzQ7XG4gICAgY29uc3QgYmFyVGhpY2sgPSBNYXRoLm1heCg1LCBjZWxsICogMC4xNCk7XG5cbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5maWxsU3R5bGUgPSAnI0ZGRkZGRic7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyMxRTI5M0InO1xuICAgIGN0eC5saW5lV2lkdGggPSAxLjY7XG5cbiAgICAvLyBIb3Jpem9udGFsIG5laWdoYm9ycyAtPiB2ZXJ0aWNhbCBiYXIgb24gc2hhcmVkIHZlcnRpY2FsIGVkZ2VcbiAgICBmb3IgKGxldCByID0gMDsgciA8IG47IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBuIC0gMTsgYysrKSB7XG4gICAgICAgIGlmICghY0hbcl1bY10pIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBleCA9IG9yaWdpblggKyAoYyArIDEpICogY2VsbDtcbiAgICAgICAgY29uc3QgZXkgPSBvcmlnaW5ZICsgKHIgKyAwLjUpICogY2VsbDtcbiAgICAgICAgdGhpcy5yb3VuZFJlY3RQYXRoKFxuICAgICAgICAgIGN0eCxcbiAgICAgICAgICBleCAtIGJhclRoaWNrIC8gMixcbiAgICAgICAgICBleSAtIGJhckxvbmcgLyAyLFxuICAgICAgICAgIGJhclRoaWNrLFxuICAgICAgICAgIGJhckxvbmcsXG4gICAgICAgICAgYmFyVGhpY2sgLyAyXG4gICAgICAgICk7XG4gICAgICAgIGN0eC5maWxsKCk7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBWZXJ0aWNhbCBuZWlnaGJvcnMgLT4gaG9yaXpvbnRhbCBiYXIgb24gc2hhcmVkIGhvcml6b250YWwgZWRnZVxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbiAtIDE7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBuOyBjKyspIHtcbiAgICAgICAgaWYgKCFjVltyXVtjXSkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGV4ID0gb3JpZ2luWCArIChjICsgMC41KSAqIGNlbGw7XG4gICAgICAgIGNvbnN0IGV5ID0gb3JpZ2luWSArIChyICsgMSkgKiBjZWxsO1xuICAgICAgICB0aGlzLnJvdW5kUmVjdFBhdGgoXG4gICAgICAgICAgY3R4LFxuICAgICAgICAgIGV4IC0gYmFyTG9uZyAvIDIsXG4gICAgICAgICAgZXkgLSBiYXJUaGljayAvIDIsXG4gICAgICAgICAgYmFyTG9uZyxcbiAgICAgICAgICBiYXJUaGljayxcbiAgICAgICAgICBiYXJUaGljayAvIDJcbiAgICAgICAgKTtcbiAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuICAgICAgfVxuICAgIH1cbiAgICBjdHgucmVzdG9yZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJTa3lzY3JhcGVyQ2x1ZXMoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgcHV6emxlOiBQdXp6bGVEYXRhLFxuICAgIHZhbHVlczogbnVtYmVyW11bXSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBza3kgPSBwdXp6bGUuc2t5c2NyYXBlcnMhO1xuICAgIGNvbnN0IG4gPSBwdXp6bGUuc2l6ZTtcbiAgICBjb25zdCBmb250UHggPSBNYXRoLm1heCgxMSwgTWF0aC5yb3VuZChjZWxsICogMC4zOCkpO1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguZm9udCA9IGA3MDAgJHtmb250UHh9cHggXCJTcGFjZU1vbm9cIiwgbW9ub3NwYWNlYDtcbiAgICBjdHgudGV4dEFsaWduID0gJ2NlbnRlcic7XG4gICAgY3R4LnRleHRCYXNlbGluZSA9ICdtaWRkbGUnO1xuXG4gICAgY29uc3QgY29sU29sdmVkID0gKGM6IG51bWJlcikgPT4ge1xuICAgICAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICAgICAgaWYgKHZhbHVlc1tyXVtjXSAhPT0gcHV6emxlLnNvbHV0aW9uW3JdW2NdKSByZXR1cm4gZmFsc2U7XG4gICAgICB9XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9O1xuICAgIGNvbnN0IHJvd1NvbHZlZCA9IChyOiBudW1iZXIpID0+IHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgICAgIGlmICh2YWx1ZXNbcl1bY10gIT09IHB1enpsZS5zb2x1dGlvbltyXVtjXSkgcmV0dXJuIGZhbHNlO1xuICAgICAgfVxuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfTtcblxuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgICBjb25zdCBkb25lID0gY29sU29sdmVkKGMpO1xuICAgICAgY29uc3QgY3ggPSBvcmlnaW5YICsgKGMgKyAwLjUpICogY2VsbDtcbiAgICAgIGlmIChza3kudG9wW2NdID4gMCkge1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gZG9uZSA/ICcjMDU5NjY5JyA6ICcjMkU1OEI4JztcbiAgICAgICAgY3R4LmZpbGxUZXh0KFN0cmluZyhza3kudG9wW2NdKSwgY3gsIG9yaWdpblkgLSBjZWxsICogMC40NCk7XG4gICAgICB9XG4gICAgICBpZiAoc2t5LmJvdHRvbVtjXSA+IDApIHtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGRvbmUgPyAnIzA1OTY2OScgOiAnIzJFNThCOCc7XG4gICAgICAgIGN0eC5maWxsVGV4dChTdHJpbmcoc2t5LmJvdHRvbVtjXSksIGN4LCBvcmlnaW5ZICsgbiAqIGNlbGwgKyBjZWxsICogMC40NCk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBuOyByKyspIHtcbiAgICAgIGNvbnN0IGRvbmUgPSByb3dTb2x2ZWQocik7XG4gICAgICBjb25zdCBjeSA9IG9yaWdpblkgKyAociArIDAuNSkgKiBjZWxsO1xuICAgICAgaWYgKHNreS5sZWZ0W3JdID4gMCkge1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gZG9uZSA/ICcjMDU5NjY5JyA6ICcjMkU1OEI4JztcbiAgICAgICAgY3R4LmZpbGxUZXh0KFN0cmluZyhza3kubGVmdFtyXSksIG9yaWdpblggLSBjZWxsICogMC40NCwgY3kpO1xuICAgICAgfVxuICAgICAgaWYgKHNreS5yaWdodFtyXSA+IDApIHtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGRvbmUgPyAnIzA1OTY2OScgOiAnIzJFNThCOCc7XG4gICAgICAgIGN0eC5maWxsVGV4dChTdHJpbmcoc2t5LnJpZ2h0W3JdKSwgb3JpZ2luWCArIG4gKiBjZWxsICsgY2VsbCAqIDAuNDQsIGN5KTtcbiAgICAgIH1cbiAgICB9XG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyQXJyb3dzKFxuICAgIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJELFxuICAgIHB1enpsZTogUHV6emxlRGF0YSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBhcnJvd3MgPSBwdXp6bGUuYXJyb3dzITtcbiAgICBjb25zdCBidWxiUiA9IGNlbGwgKiAwLjM3O1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHgubGluZUNhcCA9ICdyb3VuZCc7XG4gICAgY3R4LmxpbmVKb2luID0gJ3JvdW5kJztcblxuICAgIGZvciAoY29uc3QgYXJyb3cgb2YgYXJyb3dzKSB7XG4gICAgICBjb25zdCBbYnIsIGJjXSA9IGFycm93LmJ1bGI7XG4gICAgICBjb25zdCBieCA9IG9yaWdpblggKyAoYmMgKyAwLjUpICogY2VsbDtcbiAgICAgIGNvbnN0IGJ5ID0gb3JpZ2luWSArIChiciArIDAuNSkgKiBjZWxsO1xuXG4gICAgICAvLyBCdWxiIGNpcmNsZVxuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4LmFyYyhieCwgYnksIGJ1bGJSLCAwLCBNYXRoLlBJICogMik7XG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMTQsIDExNiwgMTQ0LCAwLjExKSc7XG4gICAgICBjdHguZmlsbCgpO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMTQsIDExNiwgMTQ0LCAwLjU1KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gMjtcbiAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgaWYgKGFycm93LnNoYWZ0Lmxlbmd0aCA9PT0gMCkgY29udGludWU7XG4gICAgICBjb25zdCBwdHMgPSBhcnJvdy5zaGFmdC5tYXAoKFtzciwgc2NdKSA9PiAoe1xuICAgICAgICB4OiBvcmlnaW5YICsgKHNjICsgMC41KSAqIGNlbGwsXG4gICAgICAgIHk6IG9yaWdpblkgKyAoc3IgKyAwLjUpICogY2VsbCxcbiAgICAgIH0pKTtcblxuICAgICAgLy8gU3RhcnQgc2hhZnQgYXQgdGhlIGNpcmN1bWZlcmVuY2Ugb2YgdGhlIGJ1bGIgY2lyY2xlXG4gICAgICBjb25zdCBkeDAgPSBwdHNbMF0ueCAtIGJ4O1xuICAgICAgY29uc3QgZHkwID0gcHRzWzBdLnkgLSBieTtcbiAgICAgIGNvbnN0IGxlbjAgPSBNYXRoLmh5cG90KGR4MCwgZHkwKSB8fCAxO1xuICAgICAgY29uc3Qgc3RhcnRYID0gYnggKyAoZHgwIC8gbGVuMCkgKiBidWxiUjtcbiAgICAgIGNvbnN0IHN0YXJ0WSA9IGJ5ICsgKGR5MCAvIGxlbjApICogYnVsYlI7XG5cbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5tb3ZlVG8oc3RhcnRYLCBzdGFydFkpO1xuICAgICAgZm9yIChjb25zdCBwdCBvZiBwdHMpIHtcbiAgICAgICAgY3R4LmxpbmVUbyhwdC54LCBwdC55KTtcbiAgICAgIH1cbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDE0LCAxMTYsIDE0NCwgMC40OCknO1xuICAgICAgY3R4LmxpbmVXaWR0aCA9IE1hdGgubWF4KDIuMiwgY2VsbCAqIDAuMDgpO1xuICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICAvLyBBcnJvd2hlYWQgYXQgdGhlIGxhc3Qgc2hhZnQgY2VsbFxuICAgICAgY29uc3QgdGlwID0gcHRzW3B0cy5sZW5ndGggLSAxXTtcbiAgICAgIGNvbnN0IHByZXYgPSBwdHMubGVuZ3RoID49IDIgPyBwdHNbcHRzLmxlbmd0aCAtIDJdIDogeyB4OiBieCwgeTogYnkgfTtcbiAgICAgIGNvbnN0IGFuZyA9IE1hdGguYXRhbjIodGlwLnkgLSBwcmV2LnksIHRpcC54IC0gcHJldi54KTtcbiAgICAgIGNvbnN0IGhlYWRMZW4gPSBjZWxsICogMC4yNDtcblxuICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgY3R4Lm1vdmVUbyhcbiAgICAgICAgdGlwLnggLSBNYXRoLmNvcyhhbmcgLSAwLjU1KSAqIGhlYWRMZW4sXG4gICAgICAgIHRpcC55IC0gTWF0aC5zaW4oYW5nIC0gMC41NSkgKiBoZWFkTGVuXG4gICAgICApO1xuICAgICAgY3R4LmxpbmVUbyh0aXAueCwgdGlwLnkpO1xuICAgICAgY3R4LmxpbmVUbyhcbiAgICAgICAgdGlwLnggLSBNYXRoLmNvcyhhbmcgKyAwLjU1KSAqIGhlYWRMZW4sXG4gICAgICAgIHRpcC55IC0gTWF0aC5zaW4oYW5nICsgMC41NSkgKiBoZWFkTGVuXG4gICAgICApO1xuICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMTQsIDExNiwgMTQ0LCAwLjY1KSc7XG4gICAgICBjdHgubGluZVdpZHRoID0gTWF0aC5tYXgoMi4yLCBjZWxsICogMC4wOCk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG4gICAgfVxuXG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyQ2VsbE5vdGVzKFxuICAgIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJELFxuICAgIGNlbGxOb3RlczogU2V0PG51bWJlcj4sXG4gICAgeDogbnVtYmVyLFxuICAgIHk6IG51bWJlcixcbiAgICBjZWxsOiBudW1iZXIsXG4gICAgbWF4RGlnaXQ6IG51bWJlcixcbiAgICBpc0tpbGxlcjogYm9vbGVhblxuICApOiB2b2lkIHtcbiAgICBjb25zdCBjb2xzID0gbWF4RGlnaXQgPT09IDQgPyAyIDogbWF4RGlnaXQgPT09IDYgPyAzIDogbWF4RGlnaXQgPT09IDkgPyAzIDogNDtcbiAgICBjb25zdCByb3dzID0gTWF0aC5jZWlsKG1heERpZ2l0IC8gY29scyk7XG4gICAgY29uc3QgdG9wSW5zZXQgPSBpc0tpbGxlciA/IGNlbGwgKiAwLjI0IDogY2VsbCAqIDAuMDg7XG4gICAgY29uc3QgcGFkWCA9IGNlbGwgKiAwLjA4O1xuICAgIGNvbnN0IHBhZEIgPSBjZWxsICogMC4wNjtcbiAgICBjb25zdCBhdmFpbFcgPSBjZWxsIC0gcGFkWCAqIDI7XG4gICAgY29uc3QgYXZhaWxIID0gY2VsbCAtIHRvcEluc2V0IC0gcGFkQjtcbiAgICBjb25zdCBzdWJXID0gYXZhaWxXIC8gY29scztcbiAgICBjb25zdCBzdWJIID0gYXZhaWxIIC8gcm93cztcbiAgICBjb25zdCBmb250UHggPSBNYXRoLm1heCg2LCBNYXRoLmZsb29yKE1hdGgubWluKHN1YlcsIHN1YkgpICogMC44NCkpO1xuXG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguZm9udCA9IGA2MDAgJHtmb250UHh9cHggXCJWYXJlbGFSb3VuZFwiLCBzYW5zLXNlcmlmYDtcbiAgICBjdHguZmlsbFN0eWxlID0gJyM2NDc0OEInO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG5cbiAgICBjZWxsTm90ZXMuZm9yRWFjaCgoZCkgPT4ge1xuICAgICAgY29uc3QgaWR4ID0gZCAtIDE7XG4gICAgICBjb25zdCBuciA9IE1hdGguZmxvb3IoaWR4IC8gY29scyk7XG4gICAgICBjb25zdCBuYyA9IGlkeCAlIGNvbHM7XG4gICAgICBjb25zdCBueCA9IHggKyBwYWRYICsgKG5jICsgMC41KSAqIHN1Ylc7XG4gICAgICBjb25zdCBueSA9IHkgKyB0b3BJbnNldCArIChuciArIDAuNSkgKiBzdWJIO1xuICAgICAgY3R4LmZpbGxUZXh0KGRpZ2l0VG9TeW1ib2woZCksIG54LCBueSk7XG4gICAgfSk7XG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyS2lsbGVyQ2FnZXMoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgcHV6emxlOiBQdXp6bGVEYXRhLFxuICAgIHZhbHVlczogbnVtYmVyW11bXSxcbiAgICBvcmlnaW5YOiBudW1iZXIsXG4gICAgb3JpZ2luWTogbnVtYmVyLFxuICAgIGNlbGw6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjb25zdCBjYWdlcyA9IHB1enpsZS5jYWdlcztcbiAgICBjb25zdCBpZEdyaWQgPSB0aGlzLmNhZ2VJZEdyaWQ7XG4gICAgaWYgKCFjYWdlcyB8fCAhaWRHcmlkKSByZXR1cm47XG5cbiAgICBjb25zdCBpbnNldCA9IE1hdGgubWF4KDIuNSwgY2VsbCAqIDAuMDg1KTtcbiAgICBjb25zdCBzaXplID0gcHV6emxlLnNpemU7XG5cbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjNjQ3NDhCJztcbiAgICBjdHgubGluZVdpZHRoID0gMS4xO1xuICAgIGN0eC5zZXRMaW5lRGFzaChbMy41LCAyLjVdKTtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBjb25zdCBjaWQgPSBpZEdyaWRbcl1bY107XG4gICAgICAgIGlmIChjaWQgPT09IC0xKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgeCA9IG9yaWdpblggKyBjICogY2VsbDtcbiAgICAgICAgY29uc3QgeSA9IG9yaWdpblkgKyByICogY2VsbDtcblxuICAgICAgICBjb25zdCBzYW1lVG9wID0gciA+IDAgJiYgaWRHcmlkW3IgLSAxXVtjXSA9PT0gY2lkO1xuICAgICAgICBjb25zdCBzYW1lQm90dG9tID0gciA8IHNpemUgLSAxICYmIGlkR3JpZFtyICsgMV1bY10gPT09IGNpZDtcbiAgICAgICAgY29uc3Qgc2FtZUxlZnQgPSBjID4gMCAmJiBpZEdyaWRbcl1bYyAtIDFdID09PSBjaWQ7XG4gICAgICAgIGNvbnN0IHNhbWVSaWdodCA9IGMgPCBzaXplIC0gMSAmJiBpZEdyaWRbcl1bYyArIDFdID09PSBjaWQ7XG5cbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBpZiAoIXNhbWVUb3ApIHtcbiAgICAgICAgICBjdHgubW92ZVRvKHNhbWVMZWZ0ID8geCA6IHggKyBpbnNldCwgeSArIGluc2V0KTtcbiAgICAgICAgICBjdHgubGluZVRvKHNhbWVSaWdodCA/IHggKyBjZWxsIDogeCArIGNlbGwgLSBpbnNldCwgeSArIGluc2V0KTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoIXNhbWVCb3R0b20pIHtcbiAgICAgICAgICBjdHgubW92ZVRvKHNhbWVMZWZ0ID8geCA6IHggKyBpbnNldCwgeSArIGNlbGwgLSBpbnNldCk7XG4gICAgICAgICAgY3R4LmxpbmVUbyhzYW1lUmlnaHQgPyB4ICsgY2VsbCA6IHggKyBjZWxsIC0gaW5zZXQsIHkgKyBjZWxsIC0gaW5zZXQpO1xuICAgICAgICB9XG4gICAgICAgIGlmICghc2FtZUxlZnQpIHtcbiAgICAgICAgICBjdHgubW92ZVRvKHggKyBpbnNldCwgc2FtZVRvcCA/IHkgOiB5ICsgaW5zZXQpO1xuICAgICAgICAgIGN0eC5saW5lVG8oeCArIGluc2V0LCBzYW1lQm90dG9tID8geSArIGNlbGwgOiB5ICsgY2VsbCAtIGluc2V0KTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoIXNhbWVSaWdodCkge1xuICAgICAgICAgIGN0eC5tb3ZlVG8oeCArIGNlbGwgLSBpbnNldCwgc2FtZVRvcCA/IHkgOiB5ICsgaW5zZXQpO1xuICAgICAgICAgIGN0eC5saW5lVG8oeCArIGNlbGwgLSBpbnNldCwgc2FtZUJvdHRvbSA/IHkgKyBjZWxsIDogeSArIGNlbGwgLSBpbnNldCk7XG4gICAgICAgIH1cbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuICAgICAgfVxuICAgIH1cblxuICAgIGN0eC5zZXRMaW5lRGFzaChbXSk7XG4gICAgY29uc3QgYmFkZ2VGb250ID0gTWF0aC5tYXgoOCwgTWF0aC5yb3VuZChjZWxsICogMC4yNSkpO1xuICAgIGN0eC5mb250ID0gYDcwMCAke2JhZGdlRm9udH1weCBcIlNwYWNlTW9ub1wiLCBtb25vc3BhY2VgO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnbGVmdCc7XG4gICAgY3R4LnRleHRCYXNlbGluZSA9ICd0b3AnO1xuXG4gICAgZm9yIChjb25zdCBjYWdlIG9mIGNhZ2VzKSB7XG4gICAgICBjb25zdCBbYXIsIGFjXSA9IGNhZ2UuYW5jaG9yO1xuICAgICAgY29uc3QgeCA9IG9yaWdpblggKyBhYyAqIGNlbGwgKyAyLjU7XG4gICAgICBjb25zdCB5ID0gb3JpZ2luWSArIGFyICogY2VsbCArIDI7XG5cbiAgICAgIGxldCBhbGxGaWxsZWQgPSB0cnVlO1xuICAgICAgbGV0IGN1cnJlbnRTdW0gPSAwO1xuICAgICAgZm9yIChjb25zdCBbY3IsIGNjXSBvZiBjYWdlLmNlbGxzKSB7XG4gICAgICAgIGlmICh2YWx1ZXNbY3JdW2NjXSA9PT0gMCkge1xuICAgICAgICAgIGFsbEZpbGxlZCA9IGZhbHNlO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIGN1cnJlbnRTdW0gKz0gdmFsdWVzW2NyXVtjY107XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGNvbnN0IHN1bVdyb25nID0gYWxsRmlsbGVkICYmIGN1cnJlbnRTdW0gIT09IGNhZ2Uuc3VtO1xuICAgICAgY29uc3QgbGFiZWwgPSBTdHJpbmcoY2FnZS5zdW0pO1xuICAgICAgY29uc3QgdHcgPSBjdHgubWVhc3VyZVRleHQobGFiZWwpLndpZHRoO1xuXG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMjU1LCAyNTUsIDI1NSwgMC44OCknO1xuICAgICAgY3R4LmZpbGxSZWN0KHggLSAxLCB5IC0gMC41LCB0dyArIDIuNSwgYmFkZ2VGb250ICsgMSk7XG4gICAgICBjdHguZmlsbFN0eWxlID0gc3VtV3JvbmcgPyAnI0RDMjYyNicgOiAnIzMzNDE1NSc7XG4gICAgICBjdHguZmlsbFRleHQobGFiZWwsIHgsIHkpO1xuICAgIH1cblxuICAgIGN0eC5yZXN0b3JlKCk7XG4gIH1cblxuICBwcml2YXRlIHJvdW5kUmVjdFBhdGgoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgeDogbnVtYmVyLFxuICAgIHk6IG51bWJlcixcbiAgICB3OiBudW1iZXIsXG4gICAgaDogbnVtYmVyLFxuICAgIHI6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbyh4ICsgciwgeSk7XG4gICAgY3R4LmFyY1RvKHggKyB3LCB5LCB4ICsgdywgeSArIGgsIHIpO1xuICAgIGN0eC5hcmNUbyh4ICsgdywgeSArIGgsIHgsIHkgKyBoLCByKTtcbiAgICBjdHguYXJjVG8oeCwgeSArIGgsIHgsIHksIHIpO1xuICAgIGN0eC5hcmNUbyh4LCB5LCB4ICsgdywgeSwgcik7XG4gICAgY3R4LmNsb3NlUGF0aCgpO1xuICB9XG59XG4iLCAiaW1wb3J0IHsgbG9hZFN0YXRlLCBzYXZlU3RhdGUgfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L3BsYXRmb3JtJztcbmltcG9ydCB7XG4gIERpZmZpY3VsdHlJZCxcbiAgR2FtZVNldHRpbmdzLFxuICBHcmlkU2l6ZSxcbiAgTGFuZ3VhZ2UsXG4gIExlYWRlcmJvYXJkRW50cnksXG4gIFNjb3JlQnJlYWtkb3duLFxuICBWYXJpYW50SWQsXG4gIGdldERpZmZpY3VsdHlDb25maWcsXG4gIGdldEdyaWRTaXplQ29uZmlnLFxuICBnZXRWYXJpYW50Q29uZmlnLFxufSBmcm9tICcuL3R5cGVzJztcblxuY29uc3QgS0VZX1NFVFRJTkdTID0gJ3N1ZG9rdV9zZXR0aW5nc192MSc7XG5jb25zdCBLRVlfTEVBREVSQk9BUkQgPSAnc3Vkb2t1X2xlYWRlcmJvYXJkX3YxJztcbmNvbnN0IEtFWV9OSUNLTkFNRSA9ICdzdWRva3Vfbmlja25hbWVfdjEnO1xuY29uc3QgS0VZX0JFU1RfU0NPUkUgPSAnc3Vkb2t1X2Jlc3Rfc2NvcmVfdjEnO1xuY29uc3QgS0VZX1BST0dSRVNTSU9OID0gJ3N1ZG9rdV9wcm9ncmVzc2lvbl92MSc7XG5jb25zdCBMT0NBTF9MQU5HX0tFWSA9ICdzdWRva3VfbGFuZ192MSc7XG5jb25zdCBMT0NBTF9QUk9HUkVTU0lPTl9LRVkgPSAnc3Vkb2t1X3Byb2dyZXNzaW9uX3YxJztcblxuZXhwb3J0IHR5cGUgRGlmZmljdWx0eVByb2dyZXNzaW9uID0gUmVjb3JkPHN0cmluZywgbnVtYmVyPjtcblxuZXhwb3J0IGZ1bmN0aW9uIG1ha2VQcm9ncmVzc2lvbktleShcbiAgdmFyaWFudDogVmFyaWFudElkLFxuICBzaXplOiBHcmlkU2l6ZSxcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkXG4pOiBzdHJpbmcge1xuICByZXR1cm4gYCR7dmFyaWFudH06JHtzaXplfToke2RpZmZpY3VsdHl9YDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRDYWNoZWRQcm9ncmVzc2lvbigpOiBEaWZmaWN1bHR5UHJvZ3Jlc3Npb24ge1xuICB0cnkge1xuICAgIGNvbnN0IHJhdyA9IHdpbmRvdy5sb2NhbFN0b3JhZ2UuZ2V0SXRlbShMT0NBTF9QUk9HUkVTU0lPTl9LRVkpO1xuICAgIGlmICghcmF3KSByZXR1cm4ge307XG4gICAgY29uc3QgcGFyc2VkID0gSlNPTi5wYXJzZShyYXcpIGFzIHVua25vd247XG4gICAgaWYgKHBhcnNlZCAmJiB0eXBlb2YgcGFyc2VkID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShwYXJzZWQpKSB7XG4gICAgICBjb25zdCBjbGVhbjogRGlmZmljdWx0eVByb2dyZXNzaW9uID0ge307XG4gICAgICBmb3IgKGNvbnN0IFtrLCB2XSBvZiBPYmplY3QuZW50cmllcyhwYXJzZWQgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pKSB7XG4gICAgICAgIGlmICh0eXBlb2YgdiA9PT0gJ251bWJlcicgJiYgTnVtYmVyLmlzRmluaXRlKHYpICYmIHYgPj0gMCkge1xuICAgICAgICAgIGNsZWFuW2tdID0gTWF0aC5mbG9vcih2KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIGNsZWFuO1xuICAgIH1cbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIHN0b3JhZ2UgYWNjZXNzIGVycm9ycyBpbiByZXN0cmljdGVkIGlmcmFtZXNcbiAgfVxuICByZXR1cm4ge307XG59XG5cbmV4cG9ydCBmdW5jdGlvbiB3cml0ZUNhY2hlZFByb2dyZXNzaW9uKHByb2c6IERpZmZpY3VsdHlQcm9ncmVzc2lvbik6IHZvaWQge1xuICB0cnkge1xuICAgIHdpbmRvdy5sb2NhbFN0b3JhZ2Uuc2V0SXRlbShMT0NBTF9QUk9HUkVTU0lPTl9LRVksIEpTT04uc3RyaW5naWZ5KHByb2cpKTtcbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIHN0b3JhZ2UgYWNjZXNzIGVycm9yc1xuICB9XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBsb2FkUHJvZ3Jlc3Npb24oKTogUHJvbWlzZTxEaWZmaWN1bHR5UHJvZ3Jlc3Npb24+IHtcbiAgY29uc3QgbG9jYWwgPSByZWFkQ2FjaGVkUHJvZ3Jlc3Npb24oKTtcbiAgY29uc3QgcmVtb3RlID0gYXdhaXQgbG9hZFN0YXRlPERpZmZpY3VsdHlQcm9ncmVzc2lvbiB8IG51bGw+KEtFWV9QUk9HUkVTU0lPTiwgbnVsbCk7XG4gIGNvbnN0IG1lcmdlZDogRGlmZmljdWx0eVByb2dyZXNzaW9uID0geyAuLi5sb2NhbCB9O1xuICBpZiAocmVtb3RlICYmIHR5cGVvZiByZW1vdGUgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KHJlbW90ZSkpIHtcbiAgICBmb3IgKGNvbnN0IFtrLCB2XSBvZiBPYmplY3QuZW50cmllcyhyZW1vdGUpKSB7XG4gICAgICBpZiAodHlwZW9mIHYgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2KSAmJiB2ID49IDApIHtcbiAgICAgICAgbWVyZ2VkW2tdID0gTWF0aC5tYXgobWVyZ2VkW2tdID8/IDAsIE1hdGguZmxvb3IodikpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuICB3cml0ZUNhY2hlZFByb2dyZXNzaW9uKG1lcmdlZCk7XG4gIHJldHVybiBtZXJnZWQ7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBzYXZlUHJvZ3Jlc3Npb24ocHJvZzogRGlmZmljdWx0eVByb2dyZXNzaW9uKTogUHJvbWlzZTx2b2lkPiB7XG4gIHdyaXRlQ2FjaGVkUHJvZ3Jlc3Npb24ocHJvZyk7XG4gIGF3YWl0IHNhdmVTdGF0ZShLRVlfUFJPR1JFU1NJT04sIHByb2cpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVhZENhY2hlZExhbmd1YWdlKCk6IExhbmd1YWdlIHtcbiAgdHJ5IHtcbiAgICBjb25zdCB2YWwgPSB3aW5kb3cubG9jYWxTdG9yYWdlLmdldEl0ZW0oTE9DQUxfTEFOR19LRVkpO1xuICAgIGlmICh2YWwgPT09ICd6aCcgfHwgdmFsID09PSAnZW4nKSByZXR1cm4gdmFsO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgc3RvcmFnZSBhY2Nlc3MgZXJyb3JzIGluIHJlc3RyaWN0ZWQgaWZyYW1lc1xuICB9XG4gIHJldHVybiAnZW4nO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gd3JpdGVDYWNoZWRMYW5ndWFnZShsYW5nOiBMYW5ndWFnZSk6IHZvaWQge1xuICB0cnkge1xuICAgIHdpbmRvdy5sb2NhbFN0b3JhZ2Uuc2V0SXRlbShMT0NBTF9MQU5HX0tFWSwgbGFuZyk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBzdG9yYWdlIGFjY2VzcyBlcnJvcnNcbiAgfVxufVxuXG5leHBvcnQgY29uc3QgREVGQVVMVF9TRVRUSU5HUzogR2FtZVNldHRpbmdzID0ge1xuICBsYW5ndWFnZTogJ2VuJyxcbiAgbXVzaWNFbmFibGVkOiB0cnVlLFxuICBzZnhFbmFibGVkOiB0cnVlLFxuICBhdXRvQ2xlYXJOb3RlczogdHJ1ZSxcbiAgaGlnaGxpZ2h0U2FtZURpZ2l0czogdHJ1ZSxcbn07XG5cbmNvbnN0IFNFRURfTEVBREVSQk9BUkQ6IExlYWRlcmJvYXJkRW50cnlbXSA9IFtcbiAge1xuICAgIGlkOiAnc2VlZC1leHBlcnQnLFxuICAgIG5pY2tuYW1lOiAnR1JBTkRNQVNURVInLFxuICAgIHZhcmlhbnQ6ICdjbGFzc2ljJyxcbiAgICBzaXplOiA5LFxuICAgIGRpZmZpY3VsdHk6ICdleHBlcnQnLFxuICAgIHNjb3JlOiAxMTY4MCxcbiAgICB0aW1lU2Vjb25kczogNDk1LFxuICAgIG1pc3Rha2VzOiAwLFxuICAgIGNyZWF0ZWRBdDogMTcwMDAwMDAxMTAwMCxcbiAgICBpc1NlZWQ6IHRydWUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NlZWQtc2FtdXJhaScsXG4gICAgbmlja25hbWU6ICdTSE9HVU5fNScsXG4gICAgdmFyaWFudDogJ3NhbXVyYWknLFxuICAgIHNpemU6IDksXG4gICAgZGlmZmljdWx0eTogJ21lZGl1bScsXG4gICAgc2NvcmU6IDc2ODAsXG4gICAgdGltZVNlY29uZHM6IDg0MCxcbiAgICBtaXN0YWtlczogMCxcbiAgICBjcmVhdGVkQXQ6IDE3MDAwMDAwMDkwMDAsXG4gICAgaXNTZWVkOiB0cnVlLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzZWVkLTEnLFxuICAgIG5pY2tuYW1lOiAnTE9HSUNfQUNFJyxcbiAgICB2YXJpYW50OiAnY2xhc3NpYycsXG4gICAgc2l6ZTogOSxcbiAgICBkaWZmaWN1bHR5OiAnaGFyZCcsXG4gICAgc2NvcmU6IDU4MjAsXG4gICAgdGltZVNlY29uZHM6IDMxOCxcbiAgICBtaXN0YWtlczogMCxcbiAgICBjcmVhdGVkQXQ6IDE3MDAwMDAwMDEwMDAsXG4gICAgaXNTZWVkOiB0cnVlLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzZWVkLTInLFxuICAgIG5pY2tuYW1lOiAnTk9WQV85JyxcbiAgICB2YXJpYW50OiAna2lsbGVyJyxcbiAgICBzaXplOiA5LFxuICAgIGRpZmZpY3VsdHk6ICdtZWRpdW0nLFxuICAgIHNjb3JlOiA1MTQwLFxuICAgIHRpbWVTZWNvbmRzOiAzOTIsXG4gICAgbWlzdGFrZXM6IDEsXG4gICAgY3JlYXRlZEF0OiAxNzAwMDAwMDAyMDAwLFxuICAgIGlzU2VlZDogdHJ1ZSxcbiAgfSxcbiAge1xuICAgIGlkOiAnc2VlZC1jdWJlJyxcbiAgICBuaWNrbmFtZTogJ0hZUEVSQ1VCRScsXG4gICAgdmFyaWFudDogJ2N1YmVuZXQnLFxuICAgIHNpemU6IDksXG4gICAgZGlmZmljdWx0eTogJ21lZGl1bScsXG4gICAgc2NvcmU6IDQ4NjAsXG4gICAgdGltZVNlY29uZHM6IDI5NSxcbiAgICBtaXN0YWtlczogMCxcbiAgICBjcmVhdGVkQXQ6IDE3MDAwMDAwMDgwMDAsXG4gICAgaXNTZWVkOiB0cnVlLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzZWVkLWppZ3NhdycsXG4gICAgbmlja25hbWU6ICdQT0xZX1BSTycsXG4gICAgdmFyaWFudDogJ2ppZ3NhdycsXG4gICAgc2l6ZTogOSxcbiAgICBkaWZmaWN1bHR5OiAnbWVkaXVtJyxcbiAgICBzY29yZTogNDUyMCxcbiAgICB0aW1lU2Vjb25kczogMzQwLFxuICAgIG1pc3Rha2VzOiAwLFxuICAgIGNyZWF0ZWRBdDogMTcwMDAwMDAwNzAwMCxcbiAgICBpc1NlZWQ6IHRydWUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NlZWQtMycsXG4gICAgbmlja25hbWU6ICdIRVhfTUlORCcsXG4gICAgdmFyaWFudDogJ2NsYXNzaWMnLFxuICAgIHNpemU6IDE2LFxuICAgIGRpZmZpY3VsdHk6ICdlYXN5JyxcbiAgICBzY29yZTogNDM4MCxcbiAgICB0aW1lU2Vjb25kczogNjE1LFxuICAgIG1pc3Rha2VzOiAwLFxuICAgIGNyZWF0ZWRBdDogMTcwMDAwMDAwMzAwMCxcbiAgICBpc1NlZWQ6IHRydWUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NlZWQtNCcsXG4gICAgbmlja25hbWU6ICdYX1NPTFZFUicsXG4gICAgdmFyaWFudDogJ2RpYWdvbmFsJyxcbiAgICBzaXplOiA5LFxuICAgIGRpZmZpY3VsdHk6ICdtZWRpdW0nLFxuICAgIHNjb3JlOiA0MTIwLFxuICAgIHRpbWVTZWNvbmRzOiAyODUsXG4gICAgbWlzdGFrZXM6IDAsXG4gICAgY3JlYXRlZEF0OiAxNzAwMDAwMDA0MDAwLFxuICAgIGlzU2VlZDogdHJ1ZSxcbiAgfSxcbiAge1xuICAgIGlkOiAnc2VlZC1za3knLFxuICAgIG5pY2tuYW1lOiAnU0tZTElORV82JyxcbiAgICB2YXJpYW50OiAnc2t5c2NyYXBlcicsXG4gICAgc2l6ZTogNixcbiAgICBkaWZmaWN1bHR5OiAnbWVkaXVtJyxcbiAgICBzY29yZTogMzY0MCxcbiAgICB0aW1lU2Vjb25kczogMTY4LFxuICAgIG1pc3Rha2VzOiAwLFxuICAgIGNyZWF0ZWRBdDogMTcwMDAwMDAxMDAwMCxcbiAgICBpc1NlZWQ6IHRydWUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NlZWQtNicsXG4gICAgbmlja25hbWU6ICdTV0lGVF82JyxcbiAgICB2YXJpYW50OiAnY2xhc3NpYycsXG4gICAgc2l6ZTogNixcbiAgICBkaWZmaWN1bHR5OiAnZWFzeScsXG4gICAgc2NvcmU6IDE0NjAsXG4gICAgdGltZVNlY29uZHM6IDc0LFxuICAgIG1pc3Rha2VzOiAwLFxuICAgIGNyZWF0ZWRBdDogMTcwMDAwMDAwNjAwMCxcbiAgICBpc1NlZWQ6IHRydWUsXG4gIH0sXG5dO1xuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gbG9hZFNldHRpbmdzKCk6IFByb21pc2U8R2FtZVNldHRpbmdzPiB7XG4gIGNvbnN0IGNhY2hlZExhbmcgPSByZWFkQ2FjaGVkTGFuZ3VhZ2UoKTtcbiAgY29uc3QgcmF3ID0gYXdhaXQgbG9hZFN0YXRlPFBhcnRpYWw8R2FtZVNldHRpbmdzPiB8IG51bGw+KEtFWV9TRVRUSU5HUywgbnVsbCk7XG4gIGlmICghcmF3IHx8IHR5cGVvZiByYXcgIT09ICdvYmplY3QnKSB7XG4gICAgcmV0dXJuIHsgLi4uREVGQVVMVF9TRVRUSU5HUywgbGFuZ3VhZ2U6IGNhY2hlZExhbmcgfTtcbiAgfVxuICBjb25zdCBsYW5ndWFnZTogTGFuZ3VhZ2UgPVxuICAgIHJhdy5sYW5ndWFnZSA9PT0gJ3poJyB8fCByYXcubGFuZ3VhZ2UgPT09ICdlbicgPyByYXcubGFuZ3VhZ2UgOiBjYWNoZWRMYW5nO1xuICB3cml0ZUNhY2hlZExhbmd1YWdlKGxhbmd1YWdlKTtcbiAgcmV0dXJuIHtcbiAgICBsYW5ndWFnZSxcbiAgICBtdXNpY0VuYWJsZWQ6XG4gICAgICB0eXBlb2YgcmF3Lm11c2ljRW5hYmxlZCA9PT0gJ2Jvb2xlYW4nXG4gICAgICAgID8gcmF3Lm11c2ljRW5hYmxlZFxuICAgICAgICA6IERFRkFVTFRfU0VUVElOR1MubXVzaWNFbmFibGVkLFxuICAgIHNmeEVuYWJsZWQ6XG4gICAgICB0eXBlb2YgcmF3LnNmeEVuYWJsZWQgPT09ICdib29sZWFuJ1xuICAgICAgICA/IHJhdy5zZnhFbmFibGVkXG4gICAgICAgIDogREVGQVVMVF9TRVRUSU5HUy5zZnhFbmFibGVkLFxuICAgIGF1dG9DbGVhck5vdGVzOlxuICAgICAgdHlwZW9mIHJhdy5hdXRvQ2xlYXJOb3RlcyA9PT0gJ2Jvb2xlYW4nXG4gICAgICAgID8gcmF3LmF1dG9DbGVhck5vdGVzXG4gICAgICAgIDogREVGQVVMVF9TRVRUSU5HUy5hdXRvQ2xlYXJOb3RlcyxcbiAgICBoaWdobGlnaHRTYW1lRGlnaXRzOlxuICAgICAgdHlwZW9mIHJhdy5oaWdobGlnaHRTYW1lRGlnaXRzID09PSAnYm9vbGVhbidcbiAgICAgICAgPyByYXcuaGlnaGxpZ2h0U2FtZURpZ2l0c1xuICAgICAgICA6IERFRkFVTFRfU0VUVElOR1MuaGlnaGxpZ2h0U2FtZURpZ2l0cyxcbiAgfTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNhdmVTZXR0aW5ncyhzZXR0aW5nczogR2FtZVNldHRpbmdzKTogUHJvbWlzZTx2b2lkPiB7XG4gIHdyaXRlQ2FjaGVkTGFuZ3VhZ2Uoc2V0dGluZ3MubGFuZ3VhZ2UpO1xuICBhd2FpdCBzYXZlU3RhdGUoS0VZX1NFVFRJTkdTLCBzZXR0aW5ncyk7XG59XG5cbmNvbnN0IExPQ0FMX05JQ0tOQU1FX0tFWSA9ICdzdWRva3Vfbmlja25hbWVfdjEnO1xuXG5leHBvcnQgZnVuY3Rpb24gcmVhZENhY2hlZE5pY2tuYW1lKCk6IHN0cmluZyB7XG4gIHRyeSB7XG4gICAgY29uc3QgdmFsID0gd2luZG93LmxvY2FsU3RvcmFnZS5nZXRJdGVtKExPQ0FMX05JQ0tOQU1FX0tFWSk7XG4gICAgaWYgKHR5cGVvZiB2YWwgPT09ICdzdHJpbmcnICYmIHZhbC50cmltKCkpIHtcbiAgICAgIHJldHVybiBzYW5pdGl6ZU5pY2tuYW1lKHZhbCk7XG4gICAgfVxuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgc3RvcmFnZSBhY2Nlc3MgZXJyb3JzIGluIHJlc3RyaWN0ZWQgaWZyYW1lc1xuICB9XG4gIHJldHVybiAnUExBWUVSIDEnO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gd3JpdGVDYWNoZWROaWNrbmFtZShuYW1lOiBzdHJpbmcpOiB2b2lkIHtcbiAgdHJ5IHtcbiAgICB3aW5kb3cubG9jYWxTdG9yYWdlLnNldEl0ZW0oTE9DQUxfTklDS05BTUVfS0VZLCBzYW5pdGl6ZU5pY2tuYW1lKG5hbWUpKTtcbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIHN0b3JhZ2UgYWNjZXNzIGVycm9yc1xuICB9XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBsb2FkTmlja25hbWUoKTogUHJvbWlzZTxzdHJpbmc+IHtcbiAgY29uc3QgY2FjaGVkID0gcmVhZENhY2hlZE5pY2tuYW1lKCk7XG4gIGNvbnN0IHJhdyA9IGF3YWl0IGxvYWRTdGF0ZTxzdHJpbmcgfCBudWxsPihLRVlfTklDS05BTUUsIG51bGwpO1xuICBpZiAodHlwZW9mIHJhdyA9PT0gJ3N0cmluZycgJiYgcmF3LnRyaW0oKSkge1xuICAgIGNvbnN0IGNsZWFuID0gc2FuaXRpemVOaWNrbmFtZShyYXcpO1xuICAgIHdyaXRlQ2FjaGVkTmlja25hbWUoY2xlYW4pO1xuICAgIHJldHVybiBjbGVhbjtcbiAgfVxuICByZXR1cm4gY2FjaGVkO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2F2ZU5pY2tuYW1lKG5hbWU6IHN0cmluZyk6IFByb21pc2U8c3RyaW5nPiB7XG4gIGNvbnN0IGNsZWFuID0gc2FuaXRpemVOaWNrbmFtZShuYW1lKTtcbiAgd3JpdGVDYWNoZWROaWNrbmFtZShjbGVhbik7XG4gIGF3YWl0IHNhdmVTdGF0ZShLRVlfTklDS05BTUUsIGNsZWFuKTtcbiAgcmV0dXJuIGNsZWFuO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gc2FuaXRpemVOaWNrbmFtZShyYXc6IHN0cmluZyk6IHN0cmluZyB7XG4gIGNvbnN0IGNsZWFuZWQgPSByYXdcbiAgICAucmVwbGFjZSgvW15cXHB7TH1cXHB7Tn0gXy1dL2d1LCAnJylcbiAgICAudHJpbSgpXG4gICAgLnNsaWNlKDAsIDE2KTtcbiAgcmV0dXJuIGNsZWFuZWQgfHwgJ1BMQVlFUiAxJztcbn1cblxuZnVuY3Rpb24gbWFrZUxlYWRlcmJvYXJkRGVkdXBLZXkoXG4gIGVudHJ5OiBQaWNrPExlYWRlcmJvYXJkRW50cnksICduaWNrbmFtZScgfCAndmFyaWFudCcgfCAnc2l6ZScgfCAnZGlmZmljdWx0eSc+XG4pOiBzdHJpbmcge1xuICByZXR1cm4gYCR7ZW50cnkubmlja25hbWUudHJpbSgpLnRvTG93ZXJDYXNlKCl9fCR7ZW50cnkudmFyaWFudH18JHtlbnRyeS5zaXplfXwke2VudHJ5LmRpZmZpY3VsdHl9YDtcbn1cblxuZnVuY3Rpb24gaXNCZXR0ZXJMZWFkZXJib2FyZEVudHJ5KFxuICBjYW5kaWRhdGU6IExlYWRlcmJvYXJkRW50cnksXG4gIGV4aXN0aW5nOiBMZWFkZXJib2FyZEVudHJ5XG4pOiBib29sZWFuIHtcbiAgaWYgKGNhbmRpZGF0ZS5zY29yZSAhPT0gZXhpc3Rpbmcuc2NvcmUpIHtcbiAgICByZXR1cm4gY2FuZGlkYXRlLnNjb3JlID4gZXhpc3Rpbmcuc2NvcmU7XG4gIH1cbiAgaWYgKGNhbmRpZGF0ZS50aW1lU2Vjb25kcyAhPT0gZXhpc3RpbmcudGltZVNlY29uZHMpIHtcbiAgICByZXR1cm4gY2FuZGlkYXRlLnRpbWVTZWNvbmRzIDwgZXhpc3RpbmcudGltZVNlY29uZHM7XG4gIH1cbiAgcmV0dXJuIGNhbmRpZGF0ZS5jcmVhdGVkQXQgPiBleGlzdGluZy5jcmVhdGVkQXQ7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBkZWR1cGxpY2F0ZUxlYWRlcmJvYXJkKFxuICBlbnRyaWVzOiBMZWFkZXJib2FyZEVudHJ5W11cbik6IExlYWRlcmJvYXJkRW50cnlbXSB7XG4gIGNvbnN0IGJlc3RCeUtleSA9IG5ldyBNYXA8c3RyaW5nLCBMZWFkZXJib2FyZEVudHJ5PigpO1xuICBmb3IgKGNvbnN0IGVudHJ5IG9mIGVudHJpZXMpIHtcbiAgICBjb25zdCBrZXkgPSBtYWtlTGVhZGVyYm9hcmREZWR1cEtleShlbnRyeSk7XG4gICAgY29uc3QgcHJldiA9IGJlc3RCeUtleS5nZXQoa2V5KTtcbiAgICBpZiAoIXByZXYgfHwgaXNCZXR0ZXJMZWFkZXJib2FyZEVudHJ5KGVudHJ5LCBwcmV2KSkge1xuICAgICAgYmVzdEJ5S2V5LnNldChrZXksIGVudHJ5KTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIEFycmF5LmZyb20oYmVzdEJ5S2V5LnZhbHVlcygpKS5zb3J0KFxuICAgIChhLCBiKSA9PiBiLnNjb3JlIC0gYS5zY29yZSB8fCBhLnRpbWVTZWNvbmRzIC0gYi50aW1lU2Vjb25kc1xuICApO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gbG9hZExlYWRlcmJvYXJkKCk6IFByb21pc2U8TGVhZGVyYm9hcmRFbnRyeVtdPiB7XG4gIGNvbnN0IHJhdyA9IGF3YWl0IGxvYWRTdGF0ZTxMZWFkZXJib2FyZEVudHJ5W10gfCBudWxsPihLRVlfTEVBREVSQk9BUkQsIG51bGwpO1xuICBpZiAoIUFycmF5LmlzQXJyYXkocmF3KSB8fCByYXcubGVuZ3RoID09PSAwKSB7XG4gICAgcmV0dXJuIFNFRURfTEVBREVSQk9BUkQuc2xpY2UoKS5zb3J0KChhLCBiKSA9PiBiLnNjb3JlIC0gYS5zY29yZSk7XG4gIH1cbiAgY29uc3QgdmFsaWQgPSByYXcuZmlsdGVyKFxuICAgIChlKSA9PlxuICAgICAgZSAmJlxuICAgICAgdHlwZW9mIGUubmlja25hbWUgPT09ICdzdHJpbmcnICYmXG4gICAgICBOdW1iZXIuaXNGaW5pdGUoZS5zY29yZSkgJiZcbiAgICAgIE51bWJlci5pc0Zpbml0ZShlLnRpbWVTZWNvbmRzKVxuICApO1xuICByZXR1cm4gZGVkdXBsaWNhdGVMZWFkZXJib2FyZCh2YWxpZCkuc2xpY2UoMCwgODApO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEFkZExlYWRlcmJvYXJkUmVzdWx0IHtcbiAgZW50cmllczogTGVhZGVyYm9hcmRFbnRyeVtdO1xuICBpc05ld1JlY29yZDogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGFkZExlYWRlcmJvYXJkRW50cnkoXG4gIGVudHJ5OiBPbWl0PExlYWRlcmJvYXJkRW50cnksICdpZCcgfCAnY3JlYXRlZEF0Jz5cbik6IFByb21pc2U8QWRkTGVhZGVyYm9hcmRSZXN1bHQ+IHtcbiAgY29uc3QgbGlzdCA9IGF3YWl0IGxvYWRMZWFkZXJib2FyZCgpO1xuICBjb25zdCBmdWxsRW50cnk6IExlYWRlcmJvYXJkRW50cnkgPSB7XG4gICAgLi4uZW50cnksXG4gICAgbmlja25hbWU6IHNhbml0aXplTmlja25hbWUoZW50cnkubmlja25hbWUpLFxuICAgIGlkOiBgcnVuLSR7RGF0ZS5ub3coKX0tJHtNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiAxMDAwMCl9YCxcbiAgICBjcmVhdGVkQXQ6IERhdGUubm93KCksXG4gIH07XG5cbiAgY29uc3Qga2V5ID0gbWFrZUxlYWRlcmJvYXJkRGVkdXBLZXkoZnVsbEVudHJ5KTtcbiAgY29uc3QgZXhpc3RpbmdJZHggPSBsaXN0LmZpbmRJbmRleCgoZSkgPT4gbWFrZUxlYWRlcmJvYXJkRGVkdXBLZXkoZSkgPT09IGtleSk7XG4gIGxldCBpc05ld1JlY29yZCA9IHRydWU7XG5cbiAgaWYgKGV4aXN0aW5nSWR4ID49IDApIHtcbiAgICBpZiAoaXNCZXR0ZXJMZWFkZXJib2FyZEVudHJ5KGZ1bGxFbnRyeSwgbGlzdFtleGlzdGluZ0lkeF0pKSB7XG4gICAgICBsaXN0W2V4aXN0aW5nSWR4XSA9IGZ1bGxFbnRyeTtcbiAgICAgIGlzTmV3UmVjb3JkID0gdHJ1ZTtcbiAgICB9IGVsc2Uge1xuICAgICAgaXNOZXdSZWNvcmQgPSBmYWxzZTtcbiAgICB9XG4gIH0gZWxzZSB7XG4gICAgbGlzdC5wdXNoKGZ1bGxFbnRyeSk7XG4gICAgaXNOZXdSZWNvcmQgPSB0cnVlO1xuICB9XG5cbiAgY29uc3QgdHJpbW1lZCA9IGRlZHVwbGljYXRlTGVhZGVyYm9hcmQobGlzdCkuc2xpY2UoMCwgODApO1xuICBhd2FpdCBzYXZlU3RhdGUoS0VZX0xFQURFUkJPQVJELCB0cmltbWVkKTtcbiAgY29uc3QgdG9wU2NvcmUgPSB0cmltbWVkLnJlZHVjZSgobSwgZSkgPT4gTWF0aC5tYXgobSwgZS5zY29yZSksIDApO1xuICBhd2FpdCBzYXZlU3RhdGUoS0VZX0JFU1RfU0NPUkUsIHRvcFNjb3JlKTtcbiAgcmV0dXJuIHsgZW50cmllczogdHJpbW1lZCwgaXNOZXdSZWNvcmQgfTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWRCZXN0U2NvcmUoKTogUHJvbWlzZTxudW1iZXI+IHtcbiAgY29uc3QgcmF3ID0gYXdhaXQgbG9hZFN0YXRlPG51bWJlcj4oS0VZX0JFU1RfU0NPUkUsIDApO1xuICBpZiAoTnVtYmVyLmlzRmluaXRlKHJhdykgJiYgcmF3ID4gMCkgcmV0dXJuIHJhdztcbiAgY29uc3QgbGlzdCA9IGF3YWl0IGxvYWRMZWFkZXJib2FyZCgpO1xuICByZXR1cm4gbGlzdC5yZWR1Y2UoKG0sIGUpID0+IE1hdGgubWF4KG0sIGUuc2NvcmUpLCAwKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbXB1dGVDb21wbGV0aW9uU2NvcmUocGFyYW1zOiB7XG4gIHZhcmlhbnQ6IFZhcmlhbnRJZDtcbiAgc2l6ZTogR3JpZFNpemU7XG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZDtcbiAgZWxhcHNlZFNlY29uZHM6IG51bWJlcjtcbiAgbWlzdGFrZXM6IG51bWJlcjtcbiAgaGludHNVc2VkOiBudW1iZXI7XG4gIGxpdmVTY29yZTogbnVtYmVyO1xufSk6IFNjb3JlQnJlYWtkb3duIHtcbiAgY29uc3QgdmFyaWFudENmZyA9IGdldFZhcmlhbnRDb25maWcocGFyYW1zLnZhcmlhbnQpO1xuICBjb25zdCBzaXplQ2ZnID0gZ2V0R3JpZFNpemVDb25maWcocGFyYW1zLnNpemUpO1xuICBjb25zdCBkaWZmQ2ZnID0gZ2V0RGlmZmljdWx0eUNvbmZpZyhwYXJhbXMuZGlmZmljdWx0eSk7XG5cbiAgY29uc3QgYmFzZVBvaW50cyA9IE1hdGgucm91bmQoXG4gICAgODAwICogdmFyaWFudENmZy5zY29yZU11bHRpcGxpZXIgKiBzaXplQ2ZnLnNjb3JlTXVsdGlwbGllciArIHBhcmFtcy5saXZlU2NvcmVcbiAgKTtcblxuICBjb25zdCBwYXIgPVxuICAgIHBhcmFtcy52YXJpYW50ID09PSAnc2FtdXJhaSdcbiAgICAgID8gc2l6ZUNmZy5wYXJTZWNvbmRzW3BhcmFtcy5kaWZmaWN1bHR5XSAqIDMuMlxuICAgICAgOiBzaXplQ2ZnLnBhclNlY29uZHNbcGFyYW1zLmRpZmZpY3VsdHldO1xuICBjb25zdCBzcGVlZFJhdGlvID0gTWF0aC5tYXgoMCwgTWF0aC5taW4oMSwgKHBhciAtIHBhcmFtcy5lbGFwc2VkU2Vjb25kcykgLyBwYXIpKTtcbiAgY29uc3QgdGltZUJvbnVzID0gTWF0aC5yb3VuZCg2MDAgKiBzcGVlZFJhdGlvICogc2l6ZUNmZy5zY29yZU11bHRpcGxpZXIgKiB2YXJpYW50Q2ZnLnNjb3JlTXVsdGlwbGllcik7XG5cbiAgY29uc3QgbWlzdGFrZVBlbmFsdHkgPSBwYXJhbXMubWlzdGFrZXMgKiAxMjA7XG4gIGNvbnN0IGhpbnRQZW5hbHR5ID0gcGFyYW1zLmhpbnRzVXNlZCAqIDkwO1xuICBjb25zdCBhY2N1cmFjeUJvbnVzID0gTWF0aC5tYXgoMCwgMzUwIC0gbWlzdGFrZVBlbmFsdHkgLSBoaW50UGVuYWx0eSk7XG5cbiAgY29uc3QgdG90YWxTY29yZSA9IE1hdGgucm91bmQoXG4gICAgKGJhc2VQb2ludHMgKyB0aW1lQm9udXMgKyBhY2N1cmFjeUJvbnVzKSAqIGRpZmZDZmcubXVsdGlwbGllclxuICApO1xuXG4gIHJldHVybiB7XG4gICAgYmFzZVBvaW50cyxcbiAgICB0aW1lQm9udXMsXG4gICAgYWNjdXJhY3lCb251cyxcbiAgICBkaWZmaWN1bHR5TXVsdGlwbGllcjogZGlmZkNmZy5tdWx0aXBsaWVyLFxuICAgIHRvdGFsU2NvcmUsXG4gIH07XG59XG4iLCAiaW1wb3J0IHtcbiAgQXJyb3dDbHVlLFxuICBEaWZmaWN1bHR5SWQsXG4gIEdyaWRTaXplLFxuICBLaWxsZXJDYWdlLFxuICBQdXp6bGVEYXRhLFxuICBTa3lzY3JhcGVyQ2x1ZXMsXG4gIFZhcmlhbnRJZCxcbiAgZ2V0R3JpZFNpemVDb25maWcsXG59IGZyb20gJy4uL3R5cGVzJztcbmltcG9ydCB7XG4gIENVQkVfRkFDRVMsXG4gIEpJR1NBV19URU1QTEFURVMsXG4gIFNBTVVSQUlfU1VCR1JJRFMsXG4gIGJ1aWxkQ3ViZU5ldEFjdGl2ZU1hc2ssXG4gIGJ1aWxkU2FtdXJhaUFjdGl2ZU1hc2ssXG4gIGdldEN1YmVOZXRQZWVycyxcbiAgZ2V0V2luZG93SW5kZXgsXG59IGZyb20gJy4vcnVsZXMnO1xuXG5mdW5jdGlvbiBzaHVmZmxlPFQ+KGFycjogVFtdKTogVFtdIHtcbiAgZm9yIChsZXQgaSA9IGFyci5sZW5ndGggLSAxOyBpID4gMDsgaS0tKSB7XG4gICAgY29uc3QgaiA9IE1hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIChpICsgMSkpO1xuICAgIGNvbnN0IHRtcCA9IGFycltpXTtcbiAgICBhcnJbaV0gPSBhcnJbal07XG4gICAgYXJyW2pdID0gdG1wO1xuICB9XG4gIHJldHVybiBhcnI7XG59XG5cbmZ1bmN0aW9uIG1ha2VFbXB0eUdyaWQocm93czogbnVtYmVyLCBjb2xzID0gcm93cyk6IG51bWJlcltdW10ge1xuICByZXR1cm4gQXJyYXkuZnJvbSh7IGxlbmd0aDogcm93cyB9LCAoKSA9PiBuZXcgQXJyYXk8bnVtYmVyPihjb2xzKS5maWxsKDApKTtcbn1cblxuZnVuY3Rpb24gY2xvbmVHcmlkKGdyaWQ6IG51bWJlcltdW10pOiBudW1iZXJbXVtdIHtcbiAgcmV0dXJuIGdyaWQubWFwKChyb3cpID0+IHJvdy5zbGljZSgpKTtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZXMgYSBtYXRoZW1hdGljYWxseSB2YWxpZCwgdGhvcm91Z2hseSByYW5kb21pemVkIHNvbHZlZCBib2FyZFxuICogZm9yIGFueSAoc2l6ZSwgYm94Um93cywgYm94Q29scykgaW4gPCAxbXMuXG4gKi9cbmZ1bmN0aW9uIGdlbmVyYXRlQmFzZUxhdGluQm94U29sdXRpb24oXG4gIHNpemU6IG51bWJlcixcbiAgYm94Um93czogbnVtYmVyLFxuICBib3hDb2xzOiBudW1iZXJcbik6IG51bWJlcltdW10ge1xuICBjb25zdCBncmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgZ3JpZFtyXVtjXSA9ICgociAlIGJveFJvd3MpICogYm94Q29scyArIE1hdGguZmxvb3IociAvIGJveFJvd3MpICsgYykgJSBzaXplICsgMTtcbiAgICB9XG4gIH1cblxuICBjb25zdCBkaWdpdHMgPSBzaHVmZmxlKEFycmF5LmZyb20oeyBsZW5ndGg6IHNpemUgfSwgKF8sIGkpID0+IGkgKyAxKSk7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgIGdyaWRbcl1bY10gPSBkaWdpdHNbZ3JpZFtyXVtjXSAtIDFdO1xuICAgIH1cbiAgfVxuXG4gIGNvbnN0IG51bUJhbmRzID0gc2l6ZSAvIGJveFJvd3M7XG4gIGNvbnN0IGJhbmRPcmRlciA9IHNodWZmbGUoQXJyYXkuZnJvbSh7IGxlbmd0aDogbnVtQmFuZHMgfSwgKF8sIGkpID0+IGkpKTtcbiAgY29uc3Qgcm93T3JkZXI6IG51bWJlcltdID0gW107XG4gIGZvciAoY29uc3QgYiBvZiBiYW5kT3JkZXIpIHtcbiAgICBjb25zdCByb3dzSW5CYW5kID0gc2h1ZmZsZShcbiAgICAgIEFycmF5LmZyb20oeyBsZW5ndGg6IGJveFJvd3MgfSwgKF8sIGkpID0+IGIgKiBib3hSb3dzICsgaSlcbiAgICApO1xuICAgIHJvd09yZGVyLnB1c2goLi4ucm93c0luQmFuZCk7XG4gIH1cbiAgY29uc3Qgcm93UGVybXV0ZWQgPSByb3dPcmRlci5tYXAoKHIpID0+IGdyaWRbcl0uc2xpY2UoKSk7XG5cbiAgY29uc3QgbnVtU3RhY2tzID0gc2l6ZSAvIGJveENvbHM7XG4gIGNvbnN0IHN0YWNrT3JkZXIgPSBzaHVmZmxlKEFycmF5LmZyb20oeyBsZW5ndGg6IG51bVN0YWNrcyB9LCAoXywgaSkgPT4gaSkpO1xuICBjb25zdCBjb2xPcmRlcjogbnVtYmVyW10gPSBbXTtcbiAgZm9yIChjb25zdCBzIG9mIHN0YWNrT3JkZXIpIHtcbiAgICBjb25zdCBjb2xzSW5TdGFjayA9IHNodWZmbGUoXG4gICAgICBBcnJheS5mcm9tKHsgbGVuZ3RoOiBib3hDb2xzIH0sIChfLCBpKSA9PiBzICogYm94Q29scyArIGkpXG4gICAgKTtcbiAgICBjb2xPcmRlci5wdXNoKC4uLmNvbHNJblN0YWNrKTtcbiAgfVxuICBjb25zdCBmaW5hbEdyaWQgPSBtYWtlRW1wdHlHcmlkKHNpemUpO1xuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICBmaW5hbEdyaWRbcl1bY10gPSByb3dQZXJtdXRlZFtyXVtjb2xPcmRlcltjXV07XG4gICAgfVxuICB9XG5cbiAgaWYgKGJveFJvd3MgPT09IGJveENvbHMgJiYgTWF0aC5yYW5kb20oKSA8IDAuNSkge1xuICAgIGNvbnN0IHRyYW5zcG9zZWQgPSBtYWtlRW1wdHlHcmlkKHNpemUpO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICB0cmFuc3Bvc2VkW3JdW2NdID0gZmluYWxHcmlkW2NdW3JdO1xuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gdHJhbnNwb3NlZDtcbiAgfVxuXG4gIHJldHVybiBmaW5hbEdyaWQ7XG59XG5cbmNvbnN0IERJQUdPTkFMX0ZBTExCQUNLXzlYOTogbnVtYmVyW11bXSA9IFtcbiAgWzEsIDIsIDMsIDQsIDUsIDYsIDcsIDgsIDldLFxuICBbNCwgNSwgNiwgNywgOCwgOSwgMSwgMiwgM10sXG4gIFs3LCA4LCA5LCAxLCAyLCAzLCA0LCA1LCA2XSxcbiAgWzIsIDMsIDEsIDUsIDYsIDQsIDgsIDksIDddLFxuICBbNSwgNiwgNCwgOCwgOSwgNywgMiwgMywgMV0sXG4gIFs4LCA5LCA3LCAyLCAzLCAxLCA1LCA2LCA0XSxcbiAgWzMsIDEsIDIsIDYsIDQsIDUsIDksIDcsIDhdLFxuICBbNiwgNCwgNSwgOSwgNywgOCwgMywgMSwgMl0sXG4gIFs5LCA3LCA4LCAzLCAxLCAyLCA2LCA0LCA1XSxcbl07XG5cbmNvbnN0IE5PTkNPTlNFQ19GQUxMQkFDS185WDk6IG51bWJlcltdW10gPSBbXG4gIFsxLCAzLCA1LCAyLCA3LCA5LCA0LCA2LCA4XSxcbiAgWzQsIDYsIDgsIDUsIDEsIDMsIDcsIDksIDJdLFxuICBbNywgOSwgMiwgOCwgNCwgNiwgMSwgMywgNV0sXG4gIFsyLCA0LCA2LCAzLCA4LCAxLCA1LCA3LCA5XSxcbiAgWzUsIDcsIDksIDYsIDIsIDQsIDgsIDEsIDNdLFxuICBbOCwgMSwgMywgOSwgNSwgNywgMiwgNCwgNl0sXG4gIFszLCA1LCAxLCA3LCA5LCAyLCA2LCA4LCA0XSxcbiAgWzYsIDgsIDQsIDEsIDMsIDUsIDksIDIsIDddLFxuICBbOSwgMiwgNywgNCwgNiwgOCwgMywgNSwgMV0sXG5dO1xuXG5mdW5jdGlvbiBhcHBseVNxdWFyZVN5bW1ldHJ5KGdyaWQ6IG51bWJlcltdW10pOiBudW1iZXJbXVtdIHtcbiAgY29uc3QgbiA9IGdyaWQubGVuZ3RoO1xuICBsZXQgY3VyID0gY2xvbmVHcmlkKGdyaWQpO1xuICBjb25zdCByb3QgPSBNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiA0KTtcbiAgZm9yIChsZXQgayA9IDA7IGsgPCByb3Q7IGsrKykge1xuICAgIGNvbnN0IG5leHQgPSBtYWtlRW1wdHlHcmlkKG4pO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IG47IGMrKykgbmV4dFtjXVtuIC0gMSAtIHJdID0gY3VyW3JdW2NdO1xuICAgIH1cbiAgICBjdXIgPSBuZXh0O1xuICB9XG4gIGlmIChNYXRoLnJhbmRvbSgpIDwgMC41KSB7XG4gICAgY3VyLnJldmVyc2UoKTtcbiAgfVxuICBpZiAoTWF0aC5yYW5kb20oKSA8IDAuNSkge1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSBjdXJbcl0ucmV2ZXJzZSgpO1xuICB9XG4gIHJldHVybiBjdXI7XG59XG5cbmZ1bmN0aW9uIGdlbmVyYXRlRGlhZ29uYWw5eDlTb2x1dGlvbigpOiBudW1iZXJbXVtdIHtcbiAgY29uc3Qgc2l6ZSA9IDk7XG4gIGNvbnN0IGdyaWQgPSBtYWtlRW1wdHlHcmlkKHNpemUpO1xuICBjb25zdCByb3dNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGNvbE1hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgYm94TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBsZXQgbWFpbkRpYWdNYXNrID0gMDtcbiAgbGV0IGFudGlEaWFnTWFzayA9IDA7XG4gIGNvbnN0IGZ1bGxNYXNrID0gKDEgPDwgc2l6ZSkgLSAxO1xuICBsZXQgc3RlcHMgPSAwO1xuXG4gIGZ1bmN0aW9uIHNvbHZlKCk6IGJvb2xlYW4ge1xuICAgIGlmICgrK3N0ZXBzID4gMjUwMDApIHJldHVybiBmYWxzZTtcbiAgICBsZXQgYmVzdFIgPSAtMTtcbiAgICBsZXQgYmVzdEMgPSAtMTtcbiAgICBsZXQgYmVzdENhbmRpZGF0ZXMgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSAxMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBpZiAoZ3JpZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKHIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGMgLyAzKTtcbiAgICAgICAgbGV0IHVzZWQgPSByb3dNYXNrW3JdIHwgY29sTWFza1tjXSB8IGJveE1hc2tbYl07XG4gICAgICAgIGlmIChyID09PSBjKSB1c2VkIHw9IG1haW5EaWFnTWFzaztcbiAgICAgICAgaWYgKHIgKyBjID09PSBzaXplIC0gMSkgdXNlZCB8PSBhbnRpRGlhZ01hc2s7XG4gICAgICAgIGNvbnN0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm4gZmFsc2U7XG4gICAgICAgIGxldCBjbnQgPSAwO1xuICAgICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICB0bXAgJj0gdG1wIC0gMTtcbiAgICAgICAgICBjbnQrKztcbiAgICAgICAgfVxuICAgICAgICBpZiAoY250IDwgYmVzdENvdW50KSB7XG4gICAgICAgICAgYmVzdENvdW50ID0gY250O1xuICAgICAgICAgIGJlc3RSID0gcjtcbiAgICAgICAgICBiZXN0QyA9IGM7XG4gICAgICAgICAgYmVzdENhbmRpZGF0ZXMgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuICAgIGlmIChiZXN0UiA9PT0gLTEpIHJldHVybiB0cnVlO1xuXG4gICAgY29uc3QgZGlnaXRzOiBudW1iZXJbXSA9IFtdO1xuICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICBpZiAoYmVzdENhbmRpZGF0ZXMgJiAoMSA8PCBkKSkgZGlnaXRzLnB1c2goZCk7XG4gICAgfVxuICAgIHNodWZmbGUoZGlnaXRzKTtcblxuICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKGJlc3RSIC8gMykgKiAzICsgTWF0aC5mbG9vcihiZXN0QyAvIDMpO1xuICAgIGNvbnN0IG9uTWFpbiA9IGJlc3RSID09PSBiZXN0QztcbiAgICBjb25zdCBvbkFudGkgPSBiZXN0UiArIGJlc3RDID09PSBzaXplIC0gMTtcblxuICAgIGZvciAoY29uc3QgZCBvZiBkaWdpdHMpIHtcbiAgICAgIGNvbnN0IGJpdCA9IDEgPDwgZDtcbiAgICAgIGdyaWRbYmVzdFJdW2Jlc3RDXSA9IGQgKyAxO1xuICAgICAgcm93TWFza1tiZXN0Ul0gfD0gYml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gfD0gYml0O1xuICAgICAgYm94TWFza1tiXSB8PSBiaXQ7XG4gICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgfD0gYml0O1xuICAgICAgaWYgKG9uQW50aSkgYW50aURpYWdNYXNrIHw9IGJpdDtcblxuICAgICAgaWYgKHNvbHZlKCkpIHJldHVybiB0cnVlO1xuXG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSAwO1xuICAgICAgcm93TWFza1tiZXN0Ul0gJj0gfmJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdICY9IH5iaXQ7XG4gICAgICBib3hNYXNrW2JdICY9IH5iaXQ7XG4gICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgJj0gfmJpdDtcbiAgICAgIGlmIChvbkFudGkpIGFudGlEaWFnTWFzayAmPSB+Yml0O1xuICAgIH1cbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICBpZiAoc29sdmUoKSkgcmV0dXJuIGdyaWQ7XG5cbiAgY29uc3QgZGlnaXRzID0gc2h1ZmZsZShbMSwgMiwgMywgNCwgNSwgNiwgNywgOCwgOV0pO1xuICBjb25zdCBmYWxsYmFjayA9IERJQUdPTkFMX0ZBTExCQUNLXzlYOS5tYXAoKHJvdykgPT4gcm93Lm1hcCgodikgPT4gZGlnaXRzW3YgLSAxXSkpO1xuICByZXR1cm4gYXBwbHlTcXVhcmVTeW1tZXRyeShmYWxsYmFjayk7XG59XG5cbmZ1bmN0aW9uIGdlbmVyYXRlV2luZG93OXg5U29sdXRpb24oKTogbnVtYmVyW11bXSB7XG4gIGNvbnN0IHNpemUgPSA5O1xuICBjb25zdCBncmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3Qgcm93TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBjb2xNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGJveE1hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3Qgd2luTWFzayA9IG5ldyBJbnQzMkFycmF5KDQpO1xuICBjb25zdCBmdWxsTWFzayA9ICgxIDw8IHNpemUpIC0gMTtcbiAgbGV0IHN0ZXBzID0gMDtcblxuICBmdW5jdGlvbiBzb2x2ZSgpOiBib29sZWFuIHtcbiAgICBpZiAoKytzdGVwcyA+IDMwMDAwKSByZXR1cm4gZmFsc2U7XG4gICAgbGV0IGJlc3RSID0gLTE7XG4gICAgbGV0IGJlc3RDID0gLTE7XG4gICAgbGV0IGJlc3RBdmFpbCA9IDA7XG4gICAgbGV0IGJlc3RDb3VudCA9IDEwO1xuXG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICAgIGlmIChncmlkW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgYiA9IE1hdGguZmxvb3IociAvIDMpICogMyArIE1hdGguZmxvb3IoYyAvIDMpO1xuICAgICAgICBjb25zdCB3ID0gZ2V0V2luZG93SW5kZXgociwgYyk7XG4gICAgICAgIGxldCB1c2VkID0gcm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCBib3hNYXNrW2JdO1xuICAgICAgICBpZiAodyAhPT0gLTEpIHVzZWQgfD0gd2luTWFza1t3XTtcbiAgICAgICAgY29uc3QgYXZhaWwgPSBmdWxsTWFzayAmIH51c2VkO1xuICAgICAgICBpZiAoYXZhaWwgPT09IDApIHJldHVybiBmYWxzZTtcbiAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgICAgd2hpbGUgKHRtcCkge1xuICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgIGNudCsrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChjbnQgPCBiZXN0Q291bnQpIHtcbiAgICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgICAgYmVzdFIgPSByO1xuICAgICAgICAgIGJlc3RDID0gYztcbiAgICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuICAgIGlmIChiZXN0UiA9PT0gLTEpIHJldHVybiB0cnVlO1xuXG4gICAgY29uc3QgZGlnaXRzOiBudW1iZXJbXSA9IFtdO1xuICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICBpZiAoYmVzdEF2YWlsICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG5cbiAgICBjb25zdCBiID0gTWF0aC5mbG9vcihiZXN0UiAvIDMpICogMyArIE1hdGguZmxvb3IoYmVzdEMgLyAzKTtcbiAgICBjb25zdCB3ID0gZ2V0V2luZG93SW5kZXgoYmVzdFIsIGJlc3RDKTtcblxuICAgIGZvciAoY29uc3QgZCBvZiBkaWdpdHMpIHtcbiAgICAgIGNvbnN0IGJpdCA9IDEgPDwgZDtcbiAgICAgIGdyaWRbYmVzdFJdW2Jlc3RDXSA9IGQgKyAxO1xuICAgICAgcm93TWFza1tiZXN0Ul0gfD0gYml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gfD0gYml0O1xuICAgICAgYm94TWFza1tiXSB8PSBiaXQ7XG4gICAgICBpZiAodyAhPT0gLTEpIHdpbk1hc2tbd10gfD0gYml0O1xuXG4gICAgICBpZiAoc29sdmUoKSkgcmV0dXJuIHRydWU7XG5cbiAgICAgIGdyaWRbYmVzdFJdW2Jlc3RDXSA9IDA7XG4gICAgICByb3dNYXNrW2Jlc3RSXSAmPSB+Yml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gJj0gfmJpdDtcbiAgICAgIGJveE1hc2tbYl0gJj0gfmJpdDtcbiAgICAgIGlmICh3ICE9PSAtMSkgd2luTWFza1t3XSAmPSB+Yml0O1xuICAgIH1cbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICBpZiAoc29sdmUoKSkgcmV0dXJuIGdyaWQ7XG4gIC8vIFJldHJ5IG9uY2UgbW9yZSB3aXRoIGZyZXNoIHJhbmRvbW5lc3MgaWYgdW5sdWNreVxuICBzdGVwcyA9IDA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZ3JpZFtyXS5maWxsKDApO1xuICAgIHJvd01hc2tbcl0gPSAwO1xuICAgIGNvbE1hc2tbcl0gPSAwO1xuICAgIGJveE1hc2tbcl0gPSAwO1xuICB9XG4gIHdpbk1hc2suZmlsbCgwKTtcbiAgaWYgKHNvbHZlKCkpIHJldHVybiBncmlkO1xuXG4gIC8vIERldGVybWluaXN0aWMgV2luZG93IGZhbGxiYWNrIChhbHdheXMgdmFsaWQpXG4gIGNvbnN0IGZhbGxiYWNrID0gW1xuICAgIFsxLCAyLCAzLCA0LCA1LCA2LCA3LCA4LCA5XSxcbiAgICBbNCwgNSwgNiwgNywgOCwgOSwgMSwgMiwgM10sXG4gICAgWzcsIDgsIDksIDEsIDIsIDMsIDQsIDUsIDZdLFxuICAgIFsyLCAzLCAxLCA2LCA0LCA1LCA5LCA3LCA4XSxcbiAgICBbNSwgNiwgNCwgOSwgNywgOCwgMywgMSwgMl0sXG4gICAgWzgsIDksIDcsIDMsIDEsIDIsIDYsIDQsIDVdLFxuICAgIFszLCAxLCAyLCA1LCA2LCA0LCA4LCA5LCA3XSxcbiAgICBbNiwgNCwgNSwgOCwgOSwgNywgMiwgMywgMV0sXG4gICAgWzksIDcsIDgsIDIsIDMsIDEsIDUsIDYsIDRdLFxuICBdO1xuICBjb25zdCBkaWdpdHMgPSBzaHVmZmxlKFsxLCAyLCAzLCA0LCA1LCA2LCA3LCA4LCA5XSk7XG4gIHJldHVybiBhcHBseVNxdWFyZVN5bW1ldHJ5KGZhbGxiYWNrLm1hcCgocm93KSA9PiByb3cubWFwKCh2KSA9PiBkaWdpdHNbdiAtIDFdKSkpO1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZU5vbkNvbnNlY3V0aXZlOXg5U29sdXRpb24oKTogbnVtYmVyW11bXSB7XG4gIGNvbnN0IHNpemUgPSA5O1xuICBjb25zdCBncmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3Qgcm93TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBjb2xNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGJveE1hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgZnVsbE1hc2sgPSAoMSA8PCBzaXplKSAtIDE7XG4gIGxldCBzdGVwcyA9IDA7XG5cbiAgZnVuY3Rpb24gc29sdmUoKTogYm9vbGVhbiB7XG4gICAgaWYgKCsrc3RlcHMgPiAzNTAwMCkgcmV0dXJuIGZhbHNlO1xuICAgIGxldCBiZXN0UiA9IC0xO1xuICAgIGxldCBiZXN0QyA9IC0xO1xuICAgIGxldCBiZXN0QXZhaWwgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSAxMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBpZiAoZ3JpZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKHIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGMgLyAzKTtcbiAgICAgICAgbGV0IHVzZWQgPSByb3dNYXNrW3JdIHwgY29sTWFza1tjXSB8IGJveE1hc2tbYl07XG4gICAgICAgIGlmIChyID4gMCAmJiBncmlkW3IgLSAxXVtjXSkge1xuICAgICAgICAgIGNvbnN0IHYgPSBncmlkW3IgLSAxXVtjXTtcbiAgICAgICAgICBpZiAodiA+IDEpIHVzZWQgfD0gMSA8PCAodiAtIDIpO1xuICAgICAgICAgIGlmICh2IDwgOSkgdXNlZCB8PSAxIDw8IHY7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHIgPCA4ICYmIGdyaWRbciArIDFdW2NdKSB7XG4gICAgICAgICAgY29uc3QgdiA9IGdyaWRbciArIDFdW2NdO1xuICAgICAgICAgIGlmICh2ID4gMSkgdXNlZCB8PSAxIDw8ICh2IC0gMik7XG4gICAgICAgICAgaWYgKHYgPCA5KSB1c2VkIHw9IDEgPDwgdjtcbiAgICAgICAgfVxuICAgICAgICBpZiAoYyA+IDAgJiYgZ3JpZFtyXVtjIC0gMV0pIHtcbiAgICAgICAgICBjb25zdCB2ID0gZ3JpZFtyXVtjIC0gMV07XG4gICAgICAgICAgaWYgKHYgPiAxKSB1c2VkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgICBpZiAodiA8IDkpIHVzZWQgfD0gMSA8PCB2O1xuICAgICAgICB9XG4gICAgICAgIGlmIChjIDwgOCAmJiBncmlkW3JdW2MgKyAxXSkge1xuICAgICAgICAgIGNvbnN0IHYgPSBncmlkW3JdW2MgKyAxXTtcbiAgICAgICAgICBpZiAodiA+IDEpIHVzZWQgfD0gMSA8PCAodiAtIDIpO1xuICAgICAgICAgIGlmICh2IDwgOSkgdXNlZCB8PSAxIDw8IHY7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgYXZhaWwgPSBmdWxsTWFzayAmIH51c2VkO1xuICAgICAgICBpZiAoYXZhaWwgPT09IDApIHJldHVybiBmYWxzZTtcbiAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgICAgd2hpbGUgKHRtcCkge1xuICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgIGNudCsrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChjbnQgPCBiZXN0Q291bnQpIHtcbiAgICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgICAgYmVzdFIgPSByO1xuICAgICAgICAgIGJlc3RDID0gYztcbiAgICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuICAgIGlmIChiZXN0UiA9PT0gLTEpIHJldHVybiB0cnVlO1xuXG4gICAgY29uc3QgZGlnaXRzOiBudW1iZXJbXSA9IFtdO1xuICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICBpZiAoYmVzdEF2YWlsICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG5cbiAgICBjb25zdCBiID0gTWF0aC5mbG9vcihiZXN0UiAvIDMpICogMyArIE1hdGguZmxvb3IoYmVzdEMgLyAzKTtcbiAgICBmb3IgKGNvbnN0IGQgb2YgZGlnaXRzKSB7XG4gICAgICBjb25zdCBiaXQgPSAxIDw8IGQ7XG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSBkICsgMTtcbiAgICAgIHJvd01hc2tbYmVzdFJdIHw9IGJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdIHw9IGJpdDtcbiAgICAgIGJveE1hc2tbYl0gfD0gYml0O1xuXG4gICAgICBpZiAoc29sdmUoKSkgcmV0dXJuIHRydWU7XG5cbiAgICAgIGdyaWRbYmVzdFJdW2Jlc3RDXSA9IDA7XG4gICAgICByb3dNYXNrW2Jlc3RSXSAmPSB+Yml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gJj0gfmJpdDtcbiAgICAgIGJveE1hc2tbYl0gJj0gfmJpdDtcbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgaWYgKHNvbHZlKCkpIHJldHVybiBncmlkO1xuXG4gIC8vIFN5bW1ldHJ5LXRyYW5zZm9ybWVkIHZlcmlmaWVkIE5vbi1Db25zZWN1dGl2ZSBmYWxsYmFjayAocHJlc2VydmVzIG5vbi1jb25zZWN1dGl2ZW5lc3MpXG4gIGxldCBmYiA9IGFwcGx5U3F1YXJlU3ltbWV0cnkoTk9OQ09OU0VDX0ZBTExCQUNLXzlYOSk7XG4gIGlmIChNYXRoLnJhbmRvbSgpIDwgMC41KSB7XG4gICAgZmIgPSBmYi5tYXAoKHJvdykgPT4gcm93Lm1hcCgodikgPT4gMTAgLSB2KSk7XG4gIH1cbiAgcmV0dXJuIGZiO1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZUppZ3Nhdzl4OSgpOiB7IHJlZ2lvbk1hcDogbnVtYmVyW11bXTsgc29sdXRpb246IG51bWJlcltdW10gfSB7XG4gIGNvbnN0IGJhc2VUZW1wbGF0ZSA9XG4gICAgSklHU0FXX1RFTVBMQVRFU1tNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiBKSUdTQVdfVEVNUExBVEVTLmxlbmd0aCldO1xuICBjb25zdCB0cmFuc2Zvcm1lZCA9IGFwcGx5U3F1YXJlU3ltbWV0cnkoYmFzZVRlbXBsYXRlKTtcbiAgY29uc3QgcGVybSA9IHNodWZmbGUoWzAsIDEsIDIsIDMsIDQsIDUsIDYsIDcsIDhdKTtcbiAgY29uc3QgcmVnaW9uTWFwID0gdHJhbnNmb3JtZWQubWFwKChyb3cpID0+IHJvdy5tYXAoKGlkKSA9PiBwZXJtW2lkXSkpO1xuXG4gIGNvbnN0IHNpemUgPSA5O1xuICBjb25zdCBncmlkID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3Qgcm93TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBjb2xNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IHJlZ01hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgZnVsbE1hc2sgPSAoMSA8PCBzaXplKSAtIDE7XG4gIGxldCBzdGVwcyA9IDA7XG5cbiAgZnVuY3Rpb24gc29sdmUoKTogYm9vbGVhbiB7XG4gICAgaWYgKCsrc3RlcHMgPiA0MDAwMCkgcmV0dXJuIGZhbHNlO1xuICAgIGxldCBiZXN0UiA9IC0xO1xuICAgIGxldCBiZXN0QyA9IC0xO1xuICAgIGxldCBiZXN0QXZhaWwgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSAxMDtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBpZiAoZ3JpZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IHJlZyA9IHJlZ2lvbk1hcFtyXVtjXTtcbiAgICAgICAgY29uc3QgYXZhaWwgPSBmdWxsTWFzayAmIH4ocm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCByZWdNYXNrW3JlZ10pO1xuICAgICAgICBpZiAoYXZhaWwgPT09IDApIHJldHVybiBmYWxzZTtcbiAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgICAgd2hpbGUgKHRtcCkge1xuICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgIGNudCsrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChjbnQgPCBiZXN0Q291bnQpIHtcbiAgICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgICAgYmVzdFIgPSByO1xuICAgICAgICAgIGJlc3RDID0gYztcbiAgICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuICAgIGlmIChiZXN0UiA9PT0gLTEpIHJldHVybiB0cnVlO1xuXG4gICAgY29uc3QgZGlnaXRzOiBudW1iZXJbXSA9IFtdO1xuICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICBpZiAoYmVzdEF2YWlsICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG5cbiAgICBjb25zdCByZWcgPSByZWdpb25NYXBbYmVzdFJdW2Jlc3RDXTtcbiAgICBmb3IgKGNvbnN0IGQgb2YgZGlnaXRzKSB7XG4gICAgICBjb25zdCBiaXQgPSAxIDw8IGQ7XG4gICAgICBncmlkW2Jlc3RSXVtiZXN0Q10gPSBkICsgMTtcbiAgICAgIHJvd01hc2tbYmVzdFJdIHw9IGJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdIHw9IGJpdDtcbiAgICAgIHJlZ01hc2tbcmVnXSB8PSBiaXQ7XG5cbiAgICAgIGlmIChzb2x2ZSgpKSByZXR1cm4gdHJ1ZTtcblxuICAgICAgZ3JpZFtiZXN0Ul1bYmVzdENdID0gMDtcbiAgICAgIHJvd01hc2tbYmVzdFJdICY9IH5iaXQ7XG4gICAgICBjb2xNYXNrW2Jlc3RDXSAmPSB+Yml0O1xuICAgICAgcmVnTWFza1tyZWddICY9IH5iaXQ7XG4gICAgfVxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIGZvciAobGV0IGF0dGVtcHQgPSAwOyBhdHRlbXB0IDwgMzsgYXR0ZW1wdCsrKSB7XG4gICAgc3RlcHMgPSAwO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBncmlkW3JdLmZpbGwoMCk7XG4gICAgICByb3dNYXNrW3JdID0gMDtcbiAgICAgIGNvbE1hc2tbcl0gPSAwO1xuICAgICAgcmVnTWFza1tyXSA9IDA7XG4gICAgfVxuICAgIGlmIChzb2x2ZSgpKSB7XG4gICAgICByZXR1cm4geyByZWdpb25NYXAsIHNvbHV0aW9uOiBncmlkIH07XG4gICAgfVxuICB9XG5cbiAgLy8gRmFsbGJhY2sgdG8gdGVtcGxhdGUgMCBpZiBzb21laG93IHVubHVja3lcbiAgY29uc3QgZmJNYXAgPSBjbG9uZUdyaWQoSklHU0FXX1RFTVBMQVRFU1swXSk7XG4gIHN0ZXBzID0gMDtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBncmlkW3JdLmZpbGwoMCk7XG4gICAgcm93TWFza1tyXSA9IDA7XG4gICAgY29sTWFza1tyXSA9IDA7XG4gICAgcmVnTWFza1tyXSA9IDA7XG4gIH1cbiAgY29uc3Qgc2F2ZWRSZWdpb25NYXAgPSByZWdpb25NYXA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHNhdmVkUmVnaW9uTWFwW3JdW2NdID0gZmJNYXBbcl1bY107XG4gIH1cbiAgc29sdmUoKTtcbiAgcmV0dXJuIHsgcmVnaW9uTWFwOiBzYXZlZFJlZ2lvbk1hcCwgc29sdXRpb246IGdyaWQgfTtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZXMgYSB2YWxpZCA5eDkgZ3JpZCB3aGVyZSBhIHN1YnNldCBvZiBjZWxscyBhcmUgcHJlLWZpbGxlZCAodXNlZCBmb3IgU2FtdXJhaSBjb3JuZXIgZ3JpZHMpLlxuICovXG5mdW5jdGlvbiBzb2x2ZVBhcnRpYWw5eDkocHJlZmlsbGVkOiBudW1iZXJbXVtdKTogbnVtYmVyW11bXSB8IG51bGwge1xuICBjb25zdCBncmlkID0gY2xvbmVHcmlkKHByZWZpbGxlZCk7XG4gIGNvbnN0IHJvd01hc2sgPSBuZXcgSW50MzJBcnJheSg5KTtcbiAgY29uc3QgY29sTWFzayA9IG5ldyBJbnQzMkFycmF5KDkpO1xuICBjb25zdCBib3hNYXNrID0gbmV3IEludDMyQXJyYXkoOSk7XG4gIGNvbnN0IGZ1bGxNYXNrID0gNTExO1xuXG4gIGZvciAobGV0IHIgPSAwOyByIDwgOTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHtcbiAgICAgIGNvbnN0IHYgPSBncmlkW3JdW2NdO1xuICAgICAgaWYgKHYgPT09IDApIGNvbnRpbnVlO1xuICAgICAgY29uc3QgYml0ID0gMSA8PCAodiAtIDEpO1xuICAgICAgY29uc3QgYiA9IE1hdGguZmxvb3IociAvIDMpICogMyArIE1hdGguZmxvb3IoYyAvIDMpO1xuICAgICAgaWYgKChyb3dNYXNrW3JdICYgYml0KSB8fCAoY29sTWFza1tjXSAmIGJpdCkgfHwgKGJveE1hc2tbYl0gJiBiaXQpKSByZXR1cm4gbnVsbDtcbiAgICAgIHJvd01hc2tbcl0gfD0gYml0O1xuICAgICAgY29sTWFza1tjXSB8PSBiaXQ7XG4gICAgICBib3hNYXNrW2JdIHw9IGJpdDtcbiAgICB9XG4gIH1cblxuICBsZXQgc3RlcHMgPSAwO1xuICBmdW5jdGlvbiBkZnMoKTogYm9vbGVhbiB7XG4gICAgaWYgKCsrc3RlcHMgPiAyMDAwMCkgcmV0dXJuIGZhbHNlO1xuICAgIGxldCBiciA9IC0xO1xuICAgIGxldCBiYyA9IC0xO1xuICAgIGxldCBiYSA9IDA7XG4gICAgbGV0IGJlc3QgPSAxMDtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHtcbiAgICAgICAgaWYgKGdyaWRbcl1bY10gIT09IDApIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBiID0gTWF0aC5mbG9vcihyIC8gMykgKiAzICsgTWF0aC5mbG9vcihjIC8gMyk7XG4gICAgICAgIGNvbnN0IGF2ID0gZnVsbE1hc2sgJiB+KHJvd01hc2tbcl0gfCBjb2xNYXNrW2NdIHwgYm94TWFza1tiXSk7XG4gICAgICAgIGlmIChhdiA9PT0gMCkgcmV0dXJuIGZhbHNlO1xuICAgICAgICBsZXQgY250ID0gMDtcbiAgICAgICAgbGV0IHRtcCA9IGF2O1xuICAgICAgICB3aGlsZSAodG1wKSB7XG4gICAgICAgICAgdG1wICY9IHRtcCAtIDE7XG4gICAgICAgICAgY250Kys7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGNudCA8IGJlc3QpIHtcbiAgICAgICAgICBiZXN0ID0gY250O1xuICAgICAgICAgIGJyID0gcjtcbiAgICAgICAgICBiYyA9IGM7XG4gICAgICAgICAgYmEgPSBhdjtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3QgPT09IDEpIGJyZWFrO1xuICAgIH1cbiAgICBpZiAoYnIgPT09IC0xKSByZXR1cm4gdHJ1ZTtcblxuICAgIGNvbnN0IGRpZ2l0czogbnVtYmVyW10gPSBbXTtcbiAgICBmb3IgKGxldCBkID0gMDsgZCA8IDk7IGQrKykge1xuICAgICAgaWYgKGJhICYgKDEgPDwgZCkpIGRpZ2l0cy5wdXNoKGQpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG4gICAgY29uc3QgYiA9IE1hdGguZmxvb3IoYnIgLyAzKSAqIDMgKyBNYXRoLmZsb29yKGJjIC8gMyk7XG4gICAgZm9yIChjb25zdCBkIG9mIGRpZ2l0cykge1xuICAgICAgY29uc3QgYml0ID0gMSA8PCBkO1xuICAgICAgZ3JpZFticl1bYmNdID0gZCArIDE7XG4gICAgICByb3dNYXNrW2JyXSB8PSBiaXQ7XG4gICAgICBjb2xNYXNrW2JjXSB8PSBiaXQ7XG4gICAgICBib3hNYXNrW2JdIHw9IGJpdDtcbiAgICAgIGlmIChkZnMoKSkgcmV0dXJuIHRydWU7XG4gICAgICBncmlkW2JyXVtiY10gPSAwO1xuICAgICAgcm93TWFza1ticl0gJj0gfmJpdDtcbiAgICAgIGNvbE1hc2tbYmNdICY9IH5iaXQ7XG4gICAgICBib3hNYXNrW2JdICY9IH5iaXQ7XG4gICAgfVxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIHJldHVybiBkZnMoKSA/IGdyaWQgOiBudWxsO1xufVxuXG4vKipcbiAqIE1hcHMgYSAxLWluZGV4ZWQgc3RhZ2UgY291bnRlciB0byBhIHNtb290aCBtb25vdG9uaWMgcHJvZ3Jlc3Npb24gdmFsdWUgaW4gWzAsIDEpLlxuICogRWFybHkgc3RhZ2VzIHN0ZXAgbm90aWNlYWJseSBoYXJkZXIgZWFjaCBwdXp6bGU7IGhpZ2hlciBzdGFnZXMgYXN5bXB0b3RpY2FsbHkgYXBwcm9hY2hcbiAqIHRoZSB0b3Agb2YgdGhlIGRpZmZpY3VsdHkgYmFuZCB3aXRob3V0IGV2ZXIgY3Jvc3NpbmcgaW50byB0aGUgbmV4dCBkaWZmaWN1bHR5IHRpZXIuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjb21wdXRlU3RhZ2VQcm9ncmVzcyhzdGFnZTogbnVtYmVyKTogbnVtYmVyIHtcbiAgY29uc3QgcyA9IE1hdGgubWF4KDEsIE1hdGguZmxvb3Ioc3RhZ2UpKTtcbiAgcmV0dXJuIDEgLSBNYXRoLmV4cCgtKHMgLSAxKSAvIDUuNSk7XG59XG5cbmZ1bmN0aW9uIGxlcnBCYW5kKHN0YXJ0OiBudW1iZXIsIGVuZDogbnVtYmVyLCBzdGFnZTogbnVtYmVyKTogbnVtYmVyIHtcbiAgY29uc3QgdCA9IGNvbXB1dGVTdGFnZVByb2dyZXNzKHN0YWdlKTtcbiAgcmV0dXJuIHN0YXJ0ICsgKGVuZCAtIHN0YXJ0KSAqIHQ7XG59XG5cbi8qKlxuICogR2VuZXJhdGVzIGEgZnVsbCAyMXgyMSBTYW11cmFpIFN1ZG9rdSAoNSBvdmVybGFwcGluZyA5eDkgZ3JpZHMpLlxuICovXG5mdW5jdGlvbiBnZW5lcmF0ZVNhbXVyYWlQdXp6bGUoZGlmZmljdWx0eTogRGlmZmljdWx0eUlkLCBzdGFnZTogbnVtYmVyKTogUHV6emxlRGF0YSB7XG4gIGNvbnN0IGFjdGl2ZU1hc2sgPSBidWlsZFNhbXVyYWlBY3RpdmVNYXNrKCk7XG4gIGNvbnN0IHNvbHV0aW9uID0gbWFrZUVtcHR5R3JpZCgyMSwgMjEpO1xuXG4gIC8vIDEuIENlbnRlciBncmlkIChyMD02LCBjMD02KVxuICBjb25zdCBjZW50ZXIgPSBnZW5lcmF0ZUJhc2VMYXRpbkJveFNvbHV0aW9uKDksIDMsIDMpO1xuICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgOTsgYysrKSB7XG4gICAgICBzb2x1dGlvbls2ICsgcl1bNiArIGNdID0gY2VudGVyW3JdW2NdO1xuICAgIH1cbiAgfVxuXG4gIC8vIDIuIFNvbHZlIGVhY2ggb2YgdGhlIDQgY29ybmVyIDl4OSBncmlkcyBhbmNob3JlZCBieSBpdHMgc2hhcmVkIDN4MyBib3ggd2l0aCBjZW50ZXJcbiAgY29uc3QgY29ybmVyRGVmcyA9IFtcbiAgICB7IHIwOiAwLCBjMDogMCwgb3ZlcmxhcFI6IDYsIG92ZXJsYXBDOiA2LCBjZW50ZXJSOiAwLCBjZW50ZXJDOiAwIH0sXG4gICAgeyByMDogMCwgYzA6IDEyLCBvdmVybGFwUjogNiwgb3ZlcmxhcEM6IDAsIGNlbnRlclI6IDAsIGNlbnRlckM6IDYgfSxcbiAgICB7IHIwOiAxMiwgYzA6IDAsIG92ZXJsYXBSOiAwLCBvdmVybGFwQzogNiwgY2VudGVyUjogNiwgY2VudGVyQzogMCB9LFxuICAgIHsgcjA6IDEyLCBjMDogMTIsIG92ZXJsYXBSOiAwLCBvdmVybGFwQzogMCwgY2VudGVyUjogNiwgY2VudGVyQzogNiB9LFxuICBdO1xuXG4gIGZvciAoY29uc3QgY2Qgb2YgY29ybmVyRGVmcykge1xuICAgIGNvbnN0IHByZSA9IG1ha2VFbXB0eUdyaWQoOSwgOSk7XG4gICAgZm9yIChsZXQgZHIgPSAwOyBkciA8IDM7IGRyKyspIHtcbiAgICAgIGZvciAobGV0IGRjID0gMDsgZGMgPCAzOyBkYysrKSB7XG4gICAgICAgIHByZVtjZC5vdmVybGFwUiArIGRyXVtjZC5vdmVybGFwQyArIGRjXSA9IGNlbnRlcltjZC5jZW50ZXJSICsgZHJdW2NkLmNlbnRlckMgKyBkY107XG4gICAgICB9XG4gICAgfVxuICAgIGNvbnN0IHNvbHZlZCA9IHNvbHZlUGFydGlhbDl4OShwcmUpID8/IGdlbmVyYXRlQmFzZUxhdGluQm94U29sdXRpb24oOSwgMywgMyk7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCA5OyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgOTsgYysrKSB7XG4gICAgICAgIHNvbHV0aW9uW2NkLnIwICsgcl1bY2QuYzAgKyBjXSA9IHNvbHZlZFtyXVtjXTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICAvLyAzLiBDYXJ2ZSBjbHVlcyBwZXIgOXg5IHN1YmdyaWQgd2l0aCBmYXN0IHVuaXF1ZW5lc3MgY2hlY2sgb24gZWFjaCBzdWJncmlkXG4gIGNvbnN0IGdpdmVucyA9IGNsb25lR3JpZChzb2x1dGlvbik7XG4gIGNvbnN0IHJhdGlvQmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgIGVhc3k6IFswLjU4LCAwLjUwXSxcbiAgICBtZWRpdW06IFswLjQ3LCAwLjQwXSxcbiAgICBoYXJkOiBbMC4zOCwgMC4zMl0sXG4gICAgZXhwZXJ0OiBbMC4zMCwgMC4yNV0sXG4gIH07XG4gIGNvbnN0IFtzdGFydFIsIGVuZFJdID0gcmF0aW9CYW5kc1tkaWZmaWN1bHR5XTtcbiAgY29uc3QgcmF0aW8gPSBsZXJwQmFuZChzdGFydFIsIGVuZFIsIHN0YWdlKTtcbiAgY29uc3Qgc3ViQnVkZ2V0ID0gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyAxNDAwIDogZGlmZmljdWx0eSA9PT0gJ2hhcmQnID8gMTAwMCA6IDcwMDtcblxuICAvLyBDYXJ2ZSBlYWNoIHN1YmdyaWQgaW5kZXBlbmRlbnRseSAoc2tpcHBpbmcgYWxyZWFkeS1jYXJ2ZWQgb3ZlcmxhcCBjZWxscylcbiAgZm9yIChjb25zdCBzZyBvZiBTQU1VUkFJX1NVQkdSSURTKSB7XG4gICAgY29uc3Qgc3ViID0gbWFrZUVtcHR5R3JpZCg5LCA5KTtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHN1YltyXVtjXSA9IGdpdmVuc1tzZy5yMCArIHJdW3NnLmMwICsgY107XG4gICAgfVxuXG4gICAgY29uc3QgY29vcmRzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICAgIGxldCBjdXJyZW50QmxhbmtzID0gMDtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCA5OyBjKyspIHtcbiAgICAgICAgaWYgKHN1YltyXVtjXSA9PT0gMCkgY3VycmVudEJsYW5rcysrO1xuICAgICAgICBlbHNlIGNvb3Jkcy5wdXNoKFtyLCBjXSk7XG4gICAgICB9XG4gICAgfVxuICAgIHNodWZmbGUoY29vcmRzKTtcblxuICAgIGNvbnN0IHRhcmdldEJsYW5rcyA9IE1hdGgucm91bmQoODEgKiAoMSAtIHJhdGlvKSk7XG4gICAgZm9yIChjb25zdCBbciwgY10gb2YgY29vcmRzKSB7XG4gICAgICBpZiAoY3VycmVudEJsYW5rcyA+PSB0YXJnZXRCbGFua3MpIGJyZWFrO1xuICAgICAgY29uc3QgYmFja3VwID0gc3ViW3JdW2NdO1xuICAgICAgc3ViW3JdW2NdID0gMDtcbiAgICAgIGNvbnN0IGNvdW50ID0gY291bnRTb2x1dGlvbnNCb3VuZGVkKGNsb25lR3JpZChzdWIpLCB7XG4gICAgICAgIHNpemU6IDksXG4gICAgICAgIGJveFJvd3M6IDMsXG4gICAgICAgIGJveENvbHM6IDMsXG4gICAgICAgIGxpbWl0OiAyLFxuICAgICAgICBub2RlQnVkZ2V0OiBzdWJCdWRnZXQsXG4gICAgICB9KTtcbiAgICAgIGlmIChjb3VudCA9PT0gMSkge1xuICAgICAgICBnaXZlbnNbc2cucjAgKyByXVtzZy5jMCArIGNdID0gMDtcbiAgICAgICAgY3VycmVudEJsYW5rcysrO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgc3ViW3JdW2NdID0gYmFja3VwO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGxldCB0b3RhbEJsYW5rcyA9IDA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgMjE7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgMjE7IGMrKykge1xuICAgICAgaWYgKGFjdGl2ZU1hc2tbcl1bY10gJiYgZ2l2ZW5zW3JdW2NdID09PSAwKSB0b3RhbEJsYW5rcysrO1xuICAgIH1cbiAgfVxuXG4gIGNvbnN0IGRpZmZpY3VsdHlSYXRpbmcgPSBNYXRoLnJvdW5kKHRvdGFsQmxhbmtzICogMiArIGNvbXB1dGVTdGFnZVByb2dyZXNzKHN0YWdlKSAqIDQwKTtcblxuICByZXR1cm4ge1xuICAgIHZhcmlhbnQ6ICdzYW11cmFpJyxcbiAgICBzaXplOiA5LFxuICAgIHJvd3M6IDIxLFxuICAgIGNvbHM6IDIxLFxuICAgIG1heERpZ2l0OiA5LFxuICAgIGJveFJvd3M6IDMsXG4gICAgYm94Q29sczogMyxcbiAgICBkaWZmaWN1bHR5LFxuICAgIHNvbHV0aW9uLFxuICAgIGdpdmVucyxcbiAgICBhY3RpdmVNYXNrLFxuICAgIHRvdGFsQmxhbmtzLFxuICAgIHN0YWdlOiBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHN0YWdlKSksXG4gICAgZGlmZmljdWx0eVJhdGluZyxcbiAgfTtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZXMgYSB2YWxpZCA2LWZhY2UgeCAoM3gzKSB1bmZvbGRlZCBDdWJlIE5ldCBTdWRva3UgKDl4MTIgZ3JpZCwgNTQgYWN0aXZlIGNlbGxzLCBkaWdpdHMgMS4uOSkuXG4gKi9cbmZ1bmN0aW9uIGdlbmVyYXRlQ3ViZU5ldFB1enpsZShkaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWQsIHN0YWdlOiBudW1iZXIpOiBQdXp6bGVEYXRhIHtcbiAgY29uc3QgYWN0aXZlTWFzayA9IGJ1aWxkQ3ViZU5ldEFjdGl2ZU1hc2soKTtcbiAgY29uc3Qgc29sdXRpb24gPSBtYWtlRW1wdHlHcmlkKDksIDEyKTtcbiAgY29uc3QgY2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gIGZvciAoY29uc3QgZiBvZiBDVUJFX0ZBQ0VTKSB7XG4gICAgZm9yIChsZXQgciA9IGYucjA7IHIgPCBmLnIwICsgMzsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gZi5jMDsgYyA8IGYuYzAgKyAzOyBjKyspIHtcbiAgICAgICAgY2VsbHMucHVzaChbciwgY10pO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIC8vIFNvbHZlIDU0LWNlbGwgY3ViZSBncmFwaCB3aXRoIE1SVlxuICBjb25zdCBmdWxsTWFzayA9IDUxMTtcbiAgbGV0IHN0ZXBzID0gMDtcbiAgZnVuY3Rpb24gc29sdmVDdWJlKCk6IGJvb2xlYW4ge1xuICAgIGlmICgrK3N0ZXBzID4gMzUwMDApIHJldHVybiBmYWxzZTtcbiAgICBsZXQgYmVzdElkeCA9IC0xO1xuICAgIGxldCBiZXN0QXZhaWwgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSAxMDtcblxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgY2VsbHMubGVuZ3RoOyBpKyspIHtcbiAgICAgIGNvbnN0IFtyLCBjXSA9IGNlbGxzW2ldO1xuICAgICAgaWYgKHNvbHV0aW9uW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgIGxldCB1c2VkID0gMDtcbiAgICAgIGZvciAoY29uc3QgW3ByLCBwY10gb2YgZ2V0Q3ViZU5ldFBlZXJzKHIsIGMpKSB7XG4gICAgICAgIGNvbnN0IHB2ID0gc29sdXRpb25bcHJdW3BjXTtcbiAgICAgICAgaWYgKHB2ID4gMCkgdXNlZCB8PSAxIDw8IChwdiAtIDEpO1xuICAgICAgfVxuICAgICAgY29uc3QgYXZhaWwgPSBmdWxsTWFzayAmIH51c2VkO1xuICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm4gZmFsc2U7XG4gICAgICBsZXQgY250ID0gMDtcbiAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgdG1wICY9IHRtcCAtIDE7XG4gICAgICAgIGNudCsrO1xuICAgICAgfVxuICAgICAgaWYgKGNudCA8IGJlc3RDb3VudCkge1xuICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgIGJlc3RJZHggPSBpO1xuICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgaWYgKGNudCA9PT0gMSkgYnJlYWs7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKGJlc3RJZHggPT09IC0xKSByZXR1cm4gdHJ1ZTtcbiAgICBjb25zdCBbciwgY10gPSBjZWxsc1tiZXN0SWR4XTtcbiAgICBjb25zdCBkaWdpdHM6IG51bWJlcltdID0gW107XG4gICAgZm9yIChsZXQgZCA9IDA7IGQgPCA5OyBkKyspIHtcbiAgICAgIGlmIChiZXN0QXZhaWwgJiAoMSA8PCBkKSkgZGlnaXRzLnB1c2goZCArIDEpO1xuICAgIH1cbiAgICBzaHVmZmxlKGRpZ2l0cyk7XG5cbiAgICBmb3IgKGNvbnN0IGQgb2YgZGlnaXRzKSB7XG4gICAgICBzb2x1dGlvbltyXVtjXSA9IGQ7XG4gICAgICBpZiAoc29sdmVDdWJlKCkpIHJldHVybiB0cnVlO1xuICAgICAgc29sdXRpb25bcl1bY10gPSAwO1xuICAgIH1cbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICBmb3IgKGxldCBhdHRlbXB0ID0gMDsgYXR0ZW1wdCA8IDU7IGF0dGVtcHQrKykge1xuICAgIHN0ZXBzID0gMDtcbiAgICBmb3IgKGxldCByID0gMDsgciA8IDk7IHIrKykgc29sdXRpb25bcl0uZmlsbCgwKTtcbiAgICBpZiAoc29sdmVDdWJlKCkpIGJyZWFrO1xuICB9XG5cbiAgLy8gQ2FydmUgY2x1ZXMgd2l0aCB1bmlxdWVuZXNzIHZlcmlmaWNhdGlvbiBvbiB0aGUgY3ViZSBwZWVyIGdyYXBoXG4gIGNvbnN0IHJhdGlvQmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgIGVhc3k6IFswLjU4LCAwLjUwXSxcbiAgICBtZWRpdW06IFswLjQ2LCAwLjM4XSxcbiAgICBoYXJkOiBbMC4zNiwgMC4zMF0sXG4gICAgZXhwZXJ0OiBbMC4yOCwgMC4yMl0sXG4gIH07XG4gIGNvbnN0IFtzdGFydFIsIGVuZFJdID0gcmF0aW9CYW5kc1tkaWZmaWN1bHR5XTtcbiAgY29uc3QgcmF0aW8gPSBsZXJwQmFuZChzdGFydFIsIGVuZFIsIHN0YWdlKTtcbiAgY29uc3QgdGFyZ2V0QmxhbmtzID0gTWF0aC5yb3VuZChjZWxscy5sZW5ndGggKiAoMSAtIHJhdGlvKSk7XG4gIGNvbnN0IGN1YmVCdWRnZXQgPSBkaWZmaWN1bHR5ID09PSAnZXhwZXJ0JyA/IDI0MDAgOiBkaWZmaWN1bHR5ID09PSAnaGFyZCcgPyAxNjAwIDogMTIwMDtcblxuICBmdW5jdGlvbiBjb3VudEN1YmVTb2x1dGlvbnMoYm9hcmQ6IG51bWJlcltdW10sIG5vZGVCdWRnZXQ6IG51bWJlcik6IG51bWJlciB7XG4gICAgbGV0IHNvbHMgPSAwO1xuICAgIGxldCBub2RlcyA9IDA7XG4gICAgbGV0IHRpbWVkT3V0ID0gZmFsc2U7XG5cbiAgICBmdW5jdGlvbiBkZnMoKTogdm9pZCB7XG4gICAgICBpZiAoc29scyA+PSAyIHx8IHRpbWVkT3V0KSByZXR1cm47XG4gICAgICBpZiAoKytub2RlcyA+IG5vZGVCdWRnZXQpIHtcbiAgICAgICAgdGltZWRPdXQgPSB0cnVlO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBsZXQgYnIgPSAtMTtcbiAgICAgIGxldCBiYyA9IC0xO1xuICAgICAgbGV0IGJhID0gMDtcbiAgICAgIGxldCBiZXN0ID0gMTA7XG5cbiAgICAgIGZvciAoY29uc3QgW3IsIGNdIG9mIGNlbGxzKSB7XG4gICAgICAgIGlmIChib2FyZFtyXVtjXSAhPT0gMCkgY29udGludWU7XG4gICAgICAgIGxldCB1c2VkID0gMDtcbiAgICAgICAgZm9yIChjb25zdCBbcHIsIHBjXSBvZiBnZXRDdWJlTmV0UGVlcnMociwgYykpIHtcbiAgICAgICAgICBjb25zdCBwdiA9IGJvYXJkW3ByXVtwY107XG4gICAgICAgICAgaWYgKHB2ID4gMCkgdXNlZCB8PSAxIDw8IChwdiAtIDEpO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgICAgaWYgKGF2YWlsID09PSAwKSByZXR1cm47XG4gICAgICAgIGxldCBjbnQgPSAwO1xuICAgICAgICBsZXQgdG1wID0gYXZhaWw7XG4gICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICB0bXAgJj0gdG1wIC0gMTtcbiAgICAgICAgICBjbnQrKztcbiAgICAgICAgfVxuICAgICAgICBpZiAoY250IDwgYmVzdCkge1xuICAgICAgICAgIGJlc3QgPSBjbnQ7XG4gICAgICAgICAgYnIgPSByO1xuICAgICAgICAgIGJjID0gYztcbiAgICAgICAgICBiYSA9IGF2YWlsO1xuICAgICAgICAgIGlmIChjbnQgPT09IDEpIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIGlmIChiciA9PT0gLTEpIHtcbiAgICAgICAgc29scysrO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG5cbiAgICAgIGxldCBtYXNrID0gYmE7XG4gICAgICB3aGlsZSAobWFzayAmJiBzb2xzIDwgMiAmJiAhdGltZWRPdXQpIHtcbiAgICAgICAgY29uc3QgYml0ID0gbWFzayAmIC1tYXNrO1xuICAgICAgICBtYXNrIF49IGJpdDtcbiAgICAgICAgY29uc3QgZGlnaXQgPSAoTWF0aC5jbHozMihiaXQpIF4gMzEpICsgMTtcbiAgICAgICAgYm9hcmRbYnJdW2JjXSA9IGRpZ2l0O1xuICAgICAgICBkZnMoKTtcbiAgICAgICAgYm9hcmRbYnJdW2JjXSA9IDA7XG4gICAgICB9XG4gICAgfVxuXG4gICAgZGZzKCk7XG4gICAgcmV0dXJuIHRpbWVkT3V0ID8gLTEgOiBzb2xzO1xuICB9XG5cbiAgbGV0IGJlc3RHaXZlbnMgPSBjbG9uZUdyaWQoc29sdXRpb24pO1xuICBsZXQgYmVzdEJsYW5rcyA9IDA7XG4gIGNvbnN0IGF0dGVtcHRzID0gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyA0IDogZGlmZmljdWx0eSA9PT0gJ2hhcmQnID8gMiA6IDE7XG5cbiAgZm9yIChsZXQgYSA9IDA7IGEgPCBhdHRlbXB0czsgYSsrKSB7XG4gICAgY29uc3QgZ2l2ZW5zID0gY2xvbmVHcmlkKHNvbHV0aW9uKTtcbiAgICBjb25zdCBvcmRlciA9IHNodWZmbGUoY2VsbHMuc2xpY2UoKSk7XG4gICAgbGV0IGJsYW5rcyA9IDA7XG4gICAgZm9yIChjb25zdCBbciwgY10gb2Ygb3JkZXIpIHtcbiAgICAgIGlmIChibGFua3MgPj0gdGFyZ2V0QmxhbmtzKSBicmVhaztcbiAgICAgIGNvbnN0IGJhY2t1cCA9IGdpdmVuc1tyXVtjXTtcbiAgICAgIGdpdmVuc1tyXVtjXSA9IDA7XG4gICAgICBpZiAoY291bnRDdWJlU29sdXRpb25zKGNsb25lR3JpZChnaXZlbnMpLCBjdWJlQnVkZ2V0KSA9PT0gMSkge1xuICAgICAgICBibGFua3MrKztcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGdpdmVuc1tyXVtjXSA9IGJhY2t1cDtcbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKGJsYW5rcyA+IGJlc3RCbGFua3MpIHtcbiAgICAgIGJlc3RCbGFua3MgPSBibGFua3M7XG4gICAgICBiZXN0R2l2ZW5zID0gZ2l2ZW5zO1xuICAgIH1cbiAgICBpZiAoYmVzdEJsYW5rcyA+PSB0YXJnZXRCbGFua3MpIGJyZWFrO1xuICB9XG5cbiAgY29uc3QgZGlmZmljdWx0eVJhdGluZyA9IE1hdGgucm91bmQoYmVzdEJsYW5rcyAqIDQgKyBjb21wdXRlU3RhZ2VQcm9ncmVzcyhzdGFnZSkgKiAzNSk7XG5cbiAgcmV0dXJuIHtcbiAgICB2YXJpYW50OiAnY3ViZW5ldCcsXG4gICAgc2l6ZTogOSxcbiAgICByb3dzOiA5LFxuICAgIGNvbHM6IDEyLFxuICAgIG1heERpZ2l0OiA5LFxuICAgIGJveFJvd3M6IDMsXG4gICAgYm94Q29sczogMyxcbiAgICBkaWZmaWN1bHR5LFxuICAgIHNvbHV0aW9uLFxuICAgIGdpdmVuczogYmVzdEdpdmVucyxcbiAgICBhY3RpdmVNYXNrLFxuICAgIHRvdGFsQmxhbmtzOiBiZXN0QmxhbmtzLFxuICAgIHN0YWdlOiBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHN0YWdlKSksXG4gICAgZGlmZmljdWx0eVJhdGluZyxcbiAgfTtcbn1cblxuaW50ZXJmYWNlIFNvbHZlck9wdGlvbnMge1xuICBzaXplOiBudW1iZXI7XG4gIGJveFJvd3M6IG51bWJlcjtcbiAgYm94Q29sczogbnVtYmVyO1xuICBkaWFnb25hbD86IGJvb2xlYW47XG4gIHdpbmRvdz86IGJvb2xlYW47XG4gIG5vbkNvbnNlY3V0aXZlPzogYm9vbGVhbjtcbiAgcmVnaW9uTWFwPzogbnVtYmVyW11bXTtcbiAgY29uc2VjdXRpdmVIPzogYm9vbGVhbltdW107XG4gIGNvbnNlY3V0aXZlVj86IGJvb2xlYW5bXVtdO1xuICBsaW1pdDogbnVtYmVyO1xuICBub2RlQnVkZ2V0OiBudW1iZXI7XG59XG5cbi8qKlxuICogQ291bnRzIHNvbHV0aW9ucyB1cCB0byBgbGltaXRgIHVzaW5nIE1SViBiYWNrdHJhY2tpbmcgd2l0aCBhIHN0cmljdCBub2RlIGJ1ZGdldC5cbiAqIFN1cHBvcnRzIENsYXNzaWMsIERpYWdvbmFsLCBXaW5kb3csIEppZ3NhdywgQ29uc2VjdXRpdmUsIGFuZCBOb24tQ29uc2VjdXRpdmUgY29uc3RyYWludHMuXG4gKi9cbmZ1bmN0aW9uIGNvdW50U29sdXRpb25zQm91bmRlZChib2FyZDogbnVtYmVyW11bXSwgb3B0czogU29sdmVyT3B0aW9ucyk6IG51bWJlciB7XG4gIGNvbnN0IHsgc2l6ZSwgYm94Um93cywgYm94Q29scywgZGlhZ29uYWwsIHdpbmRvdzogaXNXaW5kb3csIG5vbkNvbnNlY3V0aXZlLCByZWdpb25NYXAsIGNvbnNlY3V0aXZlSCwgY29uc2VjdXRpdmVWLCBsaW1pdCwgbm9kZUJ1ZGdldCB9ID0gb3B0cztcbiAgY29uc3Qgcm93TWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBjb2xNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IGJveE1hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3Qgd2luTWFzayA9IGlzV2luZG93ID8gbmV3IEludDMyQXJyYXkoNCkgOiBudWxsO1xuICBsZXQgbWFpbkRpYWdNYXNrID0gMDtcbiAgbGV0IGFudGlEaWFnTWFzayA9IDA7XG4gIGNvbnN0IGZ1bGxNYXNrID0gKDEgPDwgc2l6ZSkgLSAxO1xuICBjb25zdCBzdGFja3NQZXJSb3cgPSBzaXplIC8gYm94Q29scztcblxuICBjb25zdCBib3hPZiA9IChyOiBudW1iZXIsIGM6IG51bWJlcikgPT5cbiAgICByZWdpb25NYXBcbiAgICAgID8gcmVnaW9uTWFwW3JdW2NdXG4gICAgICA6IE1hdGguZmxvb3IociAvIGJveFJvd3MpICogc3RhY2tzUGVyUm93ICsgTWF0aC5mbG9vcihjIC8gYm94Q29scyk7XG5cbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgY29uc3QgdiA9IGJvYXJkW3JdW2NdO1xuICAgICAgaWYgKHYgPT09IDApIGNvbnRpbnVlO1xuICAgICAgY29uc3QgYml0ID0gMSA8PCAodiAtIDEpO1xuICAgICAgY29uc3QgYiA9IGJveE9mKHIsIGMpO1xuICAgICAgY29uc3QgdyA9IGlzV2luZG93ID8gZ2V0V2luZG93SW5kZXgociwgYykgOiAtMTtcbiAgICAgIGlmIChcbiAgICAgICAgKHJvd01hc2tbcl0gJiBiaXQpIHx8XG4gICAgICAgIChjb2xNYXNrW2NdICYgYml0KSB8fFxuICAgICAgICAoYm94TWFza1tiXSAmIGJpdCkgfHxcbiAgICAgICAgKHcgIT09IC0xICYmIHdpbk1hc2sgJiYgKHdpbk1hc2tbd10gJiBiaXQpKSB8fFxuICAgICAgICAoZGlhZ29uYWwgJiYgciA9PT0gYyAmJiAobWFpbkRpYWdNYXNrICYgYml0KSkgfHxcbiAgICAgICAgKGRpYWdvbmFsICYmIHIgKyBjID09PSBzaXplIC0gMSAmJiAoYW50aURpYWdNYXNrICYgYml0KSlcbiAgICAgICkge1xuICAgICAgICByZXR1cm4gMDtcbiAgICAgIH1cbiAgICAgIHJvd01hc2tbcl0gfD0gYml0O1xuICAgICAgY29sTWFza1tjXSB8PSBiaXQ7XG4gICAgICBib3hNYXNrW2JdIHw9IGJpdDtcbiAgICAgIGlmICh3ICE9PSAtMSAmJiB3aW5NYXNrKSB3aW5NYXNrW3ddIHw9IGJpdDtcbiAgICAgIGlmIChkaWFnb25hbCAmJiByID09PSBjKSBtYWluRGlhZ01hc2sgfD0gYml0O1xuICAgICAgaWYgKGRpYWdvbmFsICYmIHIgKyBjID09PSBzaXplIC0gMSkgYW50aURpYWdNYXNrIHw9IGJpdDtcbiAgICB9XG4gIH1cblxuICBsZXQgc29sdXRpb25zID0gMDtcbiAgbGV0IG5vZGVzID0gMDtcbiAgbGV0IHRpbWVkT3V0ID0gZmFsc2U7XG5cbiAgZnVuY3Rpb24gbmVpZ2hib3JNYXNrRm9yKHI6IG51bWJlciwgYzogbnVtYmVyKTogbnVtYmVyIHtcbiAgICBsZXQgYWxsb3dlZCA9IGZ1bGxNYXNrO1xuICAgIGlmIChub25Db25zZWN1dGl2ZSkge1xuICAgICAgbGV0IGZvcmJpZCA9IDA7XG4gICAgICBpZiAociA+IDAgJiYgYm9hcmRbciAtIDFdW2NdKSB7XG4gICAgICAgIGNvbnN0IHYgPSBib2FyZFtyIC0gMV1bY107XG4gICAgICAgIGlmICh2ID4gMSkgZm9yYmlkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgaWYgKHYgPCBzaXplKSBmb3JiaWQgfD0gMSA8PCB2O1xuICAgICAgfVxuICAgICAgaWYgKHIgPCBzaXplIC0gMSAmJiBib2FyZFtyICsgMV1bY10pIHtcbiAgICAgICAgY29uc3QgdiA9IGJvYXJkW3IgKyAxXVtjXTtcbiAgICAgICAgaWYgKHYgPiAxKSBmb3JiaWQgfD0gMSA8PCAodiAtIDIpO1xuICAgICAgICBpZiAodiA8IHNpemUpIGZvcmJpZCB8PSAxIDw8IHY7XG4gICAgICB9XG4gICAgICBpZiAoYyA+IDAgJiYgYm9hcmRbcl1bYyAtIDFdKSB7XG4gICAgICAgIGNvbnN0IHYgPSBib2FyZFtyXVtjIC0gMV07XG4gICAgICAgIGlmICh2ID4gMSkgZm9yYmlkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgaWYgKHYgPCBzaXplKSBmb3JiaWQgfD0gMSA8PCB2O1xuICAgICAgfVxuICAgICAgaWYgKGMgPCBzaXplIC0gMSAmJiBib2FyZFtyXVtjICsgMV0pIHtcbiAgICAgICAgY29uc3QgdiA9IGJvYXJkW3JdW2MgKyAxXTtcbiAgICAgICAgaWYgKHYgPiAxKSBmb3JiaWQgfD0gMSA8PCAodiAtIDIpO1xuICAgICAgICBpZiAodiA8IHNpemUpIGZvcmJpZCB8PSAxIDw8IHY7XG4gICAgICB9XG4gICAgICBhbGxvd2VkICY9IH5mb3JiaWQ7XG4gICAgfVxuXG4gICAgaWYgKGNvbnNlY3V0aXZlSCAmJiBjb25zZWN1dGl2ZVYpIHtcbiAgICAgIGNvbnN0IGNoZWNrUGFpciA9IChudjogbnVtYmVyLCBtdXN0Q29uc2VjOiBib29sZWFuKSA9PiB7XG4gICAgICAgIGlmIChudiA9PT0gMCkgcmV0dXJuO1xuICAgICAgICBsZXQgYWRqQml0cyA9IDA7XG4gICAgICAgIGlmIChudiA+IDEpIGFkakJpdHMgfD0gMSA8PCAobnYgLSAyKTtcbiAgICAgICAgaWYgKG52IDwgc2l6ZSkgYWRqQml0cyB8PSAxIDw8IG52O1xuICAgICAgICBpZiAobXVzdENvbnNlYykge1xuICAgICAgICAgIGFsbG93ZWQgJj0gYWRqQml0cztcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBhbGxvd2VkICY9IH5hZGpCaXRzO1xuICAgICAgICB9XG4gICAgICB9O1xuICAgICAgaWYgKGMgPiAwKSBjaGVja1BhaXIoYm9hcmRbcl1bYyAtIDFdLCBjb25zZWN1dGl2ZUhbcl1bYyAtIDFdKTtcbiAgICAgIGlmIChjIDwgc2l6ZSAtIDEpIGNoZWNrUGFpcihib2FyZFtyXVtjICsgMV0sIGNvbnNlY3V0aXZlSFtyXVtjXSk7XG4gICAgICBpZiAociA+IDApIGNoZWNrUGFpcihib2FyZFtyIC0gMV1bY10sIGNvbnNlY3V0aXZlVltyIC0gMV1bY10pO1xuICAgICAgaWYgKHIgPCBzaXplIC0gMSkgY2hlY2tQYWlyKGJvYXJkW3IgKyAxXVtjXSwgY29uc2VjdXRpdmVWW3JdW2NdKTtcbiAgICB9XG4gICAgcmV0dXJuIGFsbG93ZWQ7XG4gIH1cblxuICBmdW5jdGlvbiBkZnMoKTogdm9pZCB7XG4gICAgaWYgKHNvbHV0aW9ucyA+PSBsaW1pdCB8fCB0aW1lZE91dCkgcmV0dXJuO1xuICAgIGlmICgrK25vZGVzID4gbm9kZUJ1ZGdldCkge1xuICAgICAgdGltZWRPdXQgPSB0cnVlO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGxldCBiZXN0UiA9IC0xO1xuICAgIGxldCBiZXN0QyA9IC0xO1xuICAgIGxldCBiZXN0QXZhaWwgPSAwO1xuICAgIGxldCBiZXN0Q291bnQgPSBzaXplICsgMTtcblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICBpZiAoYm9hcmRbcl1bY10gIT09IDApIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBiID0gYm94T2YociwgYyk7XG4gICAgICAgIGNvbnN0IHcgPSBpc1dpbmRvdyA/IGdldFdpbmRvd0luZGV4KHIsIGMpIDogLTE7XG4gICAgICAgIGxldCB1c2VkID0gcm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCBib3hNYXNrW2JdO1xuICAgICAgICBpZiAodyAhPT0gLTEgJiYgd2luTWFzaykgdXNlZCB8PSB3aW5NYXNrW3ddO1xuICAgICAgICBpZiAoZGlhZ29uYWwpIHtcbiAgICAgICAgICBpZiAociA9PT0gYykgdXNlZCB8PSBtYWluRGlhZ01hc2s7XG4gICAgICAgICAgaWYgKHIgKyBjID09PSBzaXplIC0gMSkgdXNlZCB8PSBhbnRpRGlhZ01hc2s7XG4gICAgICAgIH1cbiAgICAgICAgbGV0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICAgICAgaWYgKG5vbkNvbnNlY3V0aXZlIHx8IChjb25zZWN1dGl2ZUggJiYgY29uc2VjdXRpdmVWKSkge1xuICAgICAgICAgIGF2YWlsICY9IG5laWdoYm9yTWFza0ZvcihyLCBjKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoYXZhaWwgPT09IDApIHJldHVybjtcbiAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgIGxldCB0bXAgPSBhdmFpbDtcbiAgICAgICAgd2hpbGUgKHRtcCkge1xuICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgIGNudCsrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChjbnQgPCBiZXN0Q291bnQpIHtcbiAgICAgICAgICBiZXN0Q291bnQgPSBjbnQ7XG4gICAgICAgICAgYmVzdFIgPSByO1xuICAgICAgICAgIGJlc3RDID0gYztcbiAgICAgICAgICBiZXN0QXZhaWwgPSBhdmFpbDtcbiAgICAgICAgICBpZiAoY250ID09PSAxKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGJlc3RDb3VudCA9PT0gMSkgYnJlYWs7XG4gICAgfVxuXG4gICAgaWYgKGJlc3RSID09PSAtMSkge1xuICAgICAgc29sdXRpb25zKys7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgYiA9IGJveE9mKGJlc3RSLCBiZXN0Qyk7XG4gICAgY29uc3QgdyA9IGlzV2luZG93ID8gZ2V0V2luZG93SW5kZXgoYmVzdFIsIGJlc3RDKSA6IC0xO1xuICAgIGNvbnN0IG9uTWFpbiA9IGRpYWdvbmFsICYmIGJlc3RSID09PSBiZXN0QztcbiAgICBjb25zdCBvbkFudGkgPSBkaWFnb25hbCAmJiBiZXN0UiArIGJlc3RDID09PSBzaXplIC0gMTtcblxuICAgIGxldCBtYXNrID0gYmVzdEF2YWlsO1xuICAgIHdoaWxlIChtYXNrICYmIHNvbHV0aW9ucyA8IGxpbWl0ICYmICF0aW1lZE91dCkge1xuICAgICAgY29uc3QgYml0ID0gbWFzayAmIC1tYXNrO1xuICAgICAgbWFzayBePSBiaXQ7XG4gICAgICBjb25zdCBkaWdpdCA9IE1hdGguY2x6MzIoYml0KSBeIDMxO1xuXG4gICAgICBib2FyZFtiZXN0Ul1bYmVzdENdID0gZGlnaXQgKyAxO1xuICAgICAgcm93TWFza1tiZXN0Ul0gfD0gYml0O1xuICAgICAgY29sTWFza1tiZXN0Q10gfD0gYml0O1xuICAgICAgYm94TWFza1tiXSB8PSBiaXQ7XG4gICAgICBpZiAodyAhPT0gLTEgJiYgd2luTWFzaykgd2luTWFza1t3XSB8PSBiaXQ7XG4gICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgfD0gYml0O1xuICAgICAgaWYgKG9uQW50aSkgYW50aURpYWdNYXNrIHw9IGJpdDtcblxuICAgICAgZGZzKCk7XG5cbiAgICAgIGJvYXJkW2Jlc3RSXVtiZXN0Q10gPSAwO1xuICAgICAgcm93TWFza1tiZXN0Ul0gJj0gfmJpdDtcbiAgICAgIGNvbE1hc2tbYmVzdENdICY9IH5iaXQ7XG4gICAgICBib3hNYXNrW2JdICY9IH5iaXQ7XG4gICAgICBpZiAodyAhPT0gLTEgJiYgd2luTWFzaykgd2luTWFza1t3XSAmPSB+Yml0O1xuICAgICAgaWYgKG9uTWFpbikgbWFpbkRpYWdNYXNrICY9IH5iaXQ7XG4gICAgICBpZiAob25BbnRpKSBhbnRpRGlhZ01hc2sgJj0gfmJpdDtcbiAgICB9XG4gIH1cblxuICBkZnMoKTtcbiAgcmV0dXJuIHRpbWVkT3V0ID8gLTEgOiBzb2x1dGlvbnM7XG59XG5cbmludGVyZmFjZSBEaWZmaWN1bHR5TWV0cmljcyB7XG4gIGJsYW5rczogbnVtYmVyO1xuICBoaWRkZW5TaW5nbGVzOiBudW1iZXI7XG4gIHVuc29sdmVkQWZ0ZXJTaW5nbGVzOiBudW1iZXI7XG4gIGJyYW5jaE5vZGVzOiBudW1iZXI7XG4gIHJhdGluZzogbnVtYmVyO1xufVxuXG4vKipcbiAqIFJhdGVzIGhvdyBtdWNoIGxvZ2ljYWwgZGVkdWN0aW9uIGEgYm9hcmQgcmVxdWlyZXMgYnkgcnVubmluZyBOYWtlZCBTaW5nbGVzICsgSGlkZGVuIFNpbmdsZXNcbiAqIHByb3BhZ2F0aW9uIGFuZCBtZWFzdXJpbmcgcmVtYWluaW5nIHVuc29sdmVkIGNlbGxzIGFuZCBNUlYgYnJhbmNoaW5nIGRlcHRoLlxuICovXG5mdW5jdGlvbiByYXRlQm9hcmREaWZmaWN1bHR5KFxuICBnaXZlbnM6IG51bWJlcltdW10sXG4gIG9wdHM6IE9taXQ8U29sdmVyT3B0aW9ucywgJ2xpbWl0JyB8ICdub2RlQnVkZ2V0Jz5cbik6IERpZmZpY3VsdHlNZXRyaWNzIHtcbiAgY29uc3QgeyBzaXplLCBib3hSb3dzLCBib3hDb2xzLCBkaWFnb25hbCwgd2luZG93OiBpc1dpbmRvdywgbm9uQ29uc2VjdXRpdmUsIHJlZ2lvbk1hcCwgY29uc2VjdXRpdmVILCBjb25zZWN1dGl2ZVYgfSA9IG9wdHM7XG4gIGNvbnN0IGJvYXJkID0gY2xvbmVHcmlkKGdpdmVucyk7XG4gIGNvbnN0IGZ1bGxNYXNrID0gKDEgPDwgc2l6ZSkgLSAxO1xuICBjb25zdCBzdGFja3NQZXJSb3cgPSBzaXplIC8gYm94Q29scztcbiAgY29uc3QgYm94T2YgPSAocjogbnVtYmVyLCBjOiBudW1iZXIpID0+XG4gICAgcmVnaW9uTWFwXG4gICAgICA/IHJlZ2lvbk1hcFtyXVtjXVxuICAgICAgOiBNYXRoLmZsb29yKHIgLyBib3hSb3dzKSAqIHN0YWNrc1BlclJvdyArIE1hdGguZmxvb3IoYyAvIGJveENvbHMpO1xuXG4gIGNvbnN0IHJvd01hc2sgPSBuZXcgSW50MzJBcnJheShzaXplKTtcbiAgY29uc3QgY29sTWFzayA9IG5ldyBJbnQzMkFycmF5KHNpemUpO1xuICBjb25zdCBib3hNYXNrID0gbmV3IEludDMyQXJyYXkoc2l6ZSk7XG4gIGNvbnN0IHdpbk1hc2sgPSBpc1dpbmRvdyA/IG5ldyBJbnQzMkFycmF5KDQpIDogbnVsbDtcbiAgbGV0IG1haW5EaWFnTWFzayA9IDA7XG4gIGxldCBhbnRpRGlhZ01hc2sgPSAwO1xuICBsZXQgYmxhbmtzID0gMDtcblxuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICBjb25zdCB2ID0gYm9hcmRbcl1bY107XG4gICAgICBpZiAodiA9PT0gMCkge1xuICAgICAgICBibGFua3MrKztcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG4gICAgICBjb25zdCBiaXQgPSAxIDw8ICh2IC0gMSk7XG4gICAgICBjb25zdCBiID0gYm94T2YociwgYyk7XG4gICAgICBjb25zdCB3ID0gaXNXaW5kb3cgPyBnZXRXaW5kb3dJbmRleChyLCBjKSA6IC0xO1xuICAgICAgcm93TWFza1tyXSB8PSBiaXQ7XG4gICAgICBjb2xNYXNrW2NdIHw9IGJpdDtcbiAgICAgIGJveE1hc2tbYl0gfD0gYml0O1xuICAgICAgaWYgKHcgIT09IC0xICYmIHdpbk1hc2spIHdpbk1hc2tbd10gfD0gYml0O1xuICAgICAgaWYgKGRpYWdvbmFsICYmIHIgPT09IGMpIG1haW5EaWFnTWFzayB8PSBiaXQ7XG4gICAgICBpZiAoZGlhZ29uYWwgJiYgciArIGMgPT09IHNpemUgLSAxKSBhbnRpRGlhZ01hc2sgfD0gYml0O1xuICAgIH1cbiAgfVxuXG4gIGNvbnN0IGdldENhbmRpZGF0ZXMgPSAocjogbnVtYmVyLCBjOiBudW1iZXIpOiBudW1iZXIgPT4ge1xuICAgIGNvbnN0IGIgPSBib3hPZihyLCBjKTtcbiAgICBjb25zdCB3ID0gaXNXaW5kb3cgPyBnZXRXaW5kb3dJbmRleChyLCBjKSA6IC0xO1xuICAgIGxldCB1c2VkID0gcm93TWFza1tyXSB8IGNvbE1hc2tbY10gfCBib3hNYXNrW2JdO1xuICAgIGlmICh3ICE9PSAtMSAmJiB3aW5NYXNrKSB1c2VkIHw9IHdpbk1hc2tbd107XG4gICAgaWYgKGRpYWdvbmFsKSB7XG4gICAgICBpZiAociA9PT0gYykgdXNlZCB8PSBtYWluRGlhZ01hc2s7XG4gICAgICBpZiAociArIGMgPT09IHNpemUgLSAxKSB1c2VkIHw9IGFudGlEaWFnTWFzaztcbiAgICB9XG4gICAgbGV0IGF2YWlsID0gZnVsbE1hc2sgJiB+dXNlZDtcbiAgICBpZiAobm9uQ29uc2VjdXRpdmUpIHtcbiAgICAgIGxldCBmb3JiaWQgPSAwO1xuICAgICAgY29uc3QgZGlycyA9IFtbLTEsIDBdLCBbMSwgMF0sIFswLCAtMV0sIFswLCAxXV07XG4gICAgICBmb3IgKGNvbnN0IFtkciwgZGNdIG9mIGRpcnMpIHtcbiAgICAgICAgY29uc3QgbnIgPSByICsgZHI7XG4gICAgICAgIGNvbnN0IG5jID0gYyArIGRjO1xuICAgICAgICBpZiAobnIgPj0gMCAmJiBuciA8IHNpemUgJiYgbmMgPj0gMCAmJiBuYyA8IHNpemUgJiYgYm9hcmRbbnJdW25jXSkge1xuICAgICAgICAgIGNvbnN0IHYgPSBib2FyZFtucl1bbmNdO1xuICAgICAgICAgIGlmICh2ID4gMSkgZm9yYmlkIHw9IDEgPDwgKHYgLSAyKTtcbiAgICAgICAgICBpZiAodiA8IHNpemUpIGZvcmJpZCB8PSAxIDw8IHY7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGF2YWlsICY9IH5mb3JiaWQ7XG4gICAgfVxuICAgIGlmIChjb25zZWN1dGl2ZUggJiYgY29uc2VjdXRpdmVWKSB7XG4gICAgICBjb25zdCBjaGVja1BhaXIgPSAobnY6IG51bWJlciwgbXVzdENvbnNlYzogYm9vbGVhbikgPT4ge1xuICAgICAgICBpZiAobnYgPT09IDApIHJldHVybjtcbiAgICAgICAgbGV0IGFkakJpdHMgPSAwO1xuICAgICAgICBpZiAobnYgPiAxKSBhZGpCaXRzIHw9IDEgPDwgKG52IC0gMik7XG4gICAgICAgIGlmIChudiA8IHNpemUpIGFkakJpdHMgfD0gMSA8PCBudjtcbiAgICAgICAgYXZhaWwgJj0gbXVzdENvbnNlYyA/IGFkakJpdHMgOiB+YWRqQml0cztcbiAgICAgIH07XG4gICAgICBpZiAoYyA+IDApIGNoZWNrUGFpcihib2FyZFtyXVtjIC0gMV0sIGNvbnNlY3V0aXZlSFtyXVtjIC0gMV0pO1xuICAgICAgaWYgKGMgPCBzaXplIC0gMSkgY2hlY2tQYWlyKGJvYXJkW3JdW2MgKyAxXSwgY29uc2VjdXRpdmVIW3JdW2NdKTtcbiAgICAgIGlmIChyID4gMCkgY2hlY2tQYWlyKGJvYXJkW3IgLSAxXVtjXSwgY29uc2VjdXRpdmVWW3IgLSAxXVtjXSk7XG4gICAgICBpZiAociA8IHNpemUgLSAxKSBjaGVja1BhaXIoYm9hcmRbciArIDFdW2NdLCBjb25zZWN1dGl2ZVZbcl1bY10pO1xuICAgIH1cbiAgICByZXR1cm4gYXZhaWw7XG4gIH07XG5cbiAgY29uc3QgcGxhY2UgPSAocjogbnVtYmVyLCBjOiBudW1iZXIsIGJpdDogbnVtYmVyKSA9PiB7XG4gICAgY29uc3QgZGlnaXQgPSAoTWF0aC5jbHozMihiaXQpIF4gMzEpICsgMTtcbiAgICBib2FyZFtyXVtjXSA9IGRpZ2l0O1xuICAgIHJvd01hc2tbcl0gfD0gYml0O1xuICAgIGNvbE1hc2tbY10gfD0gYml0O1xuICAgIGJveE1hc2tbYm94T2YociwgYyldIHw9IGJpdDtcbiAgICBjb25zdCB3ID0gaXNXaW5kb3cgPyBnZXRXaW5kb3dJbmRleChyLCBjKSA6IC0xO1xuICAgIGlmICh3ICE9PSAtMSAmJiB3aW5NYXNrKSB3aW5NYXNrW3ddIHw9IGJpdDtcbiAgICBpZiAoZGlhZ29uYWwgJiYgciA9PT0gYykgbWFpbkRpYWdNYXNrIHw9IGJpdDtcbiAgICBpZiAoZGlhZ29uYWwgJiYgciArIGMgPT09IHNpemUgLSAxKSBhbnRpRGlhZ01hc2sgfD0gYml0O1xuICB9O1xuXG4gIC8vIFByZS1idWlsZCBib3gvcmVnaW9uIGNlbGwgbGlzdHMgZm9yIGZhc3QgaGlkZGVuIHNpbmdsZSBzY2FuXG4gIGNvbnN0IGJveENlbGxzOiBBcnJheTxBcnJheTxbbnVtYmVyLCBudW1iZXJdPj4gPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBzaXplIH0sICgpID0+IFtdKTtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgYm94Q2VsbHNbYm94T2YociwgYyldLnB1c2goW3IsIGNdKTtcbiAgICB9XG4gIH1cblxuICBsZXQgaGlkZGVuU2luZ2xlcyA9IDA7XG4gIGxldCByZW1haW5pbmcgPSBibGFua3M7XG5cbiAgLy8gSXRlcmF0aXZlIE5ha2VkIFNpbmdsZXMgKyBIaWRkZW4gU2luZ2xlcyBzb2x2ZXJcbiAgd2hpbGUgKHJlbWFpbmluZyA+IDApIHtcbiAgICBsZXQgcHJvZ3Jlc3MgPSBmYWxzZTtcblxuICAgIC8vIDEuIE5ha2VkIHNpbmdsZXNcbiAgICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgICAgaWYgKGJvYXJkW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgYXZhaWwgPSBnZXRDYW5kaWRhdGVzKHIsIGMpO1xuICAgICAgICBpZiAoYXZhaWwgIT09IDAgJiYgKGF2YWlsICYgKGF2YWlsIC0gMSkpID09PSAwKSB7XG4gICAgICAgICAgcGxhY2UociwgYywgYXZhaWwpO1xuICAgICAgICAgIHJlbWFpbmluZy0tO1xuICAgICAgICAgIHByb2dyZXNzID0gdHJ1ZTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgICBpZiAocHJvZ3Jlc3MpIGNvbnRpbnVlO1xuXG4gICAgLy8gMi4gSGlkZGVuIHNpbmdsZXMgaW4gcm93c1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZSAmJiAhcHJvZ3Jlc3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgZCA9IDA7IGQgPCBzaXplOyBkKyspIHtcbiAgICAgICAgY29uc3QgYml0ID0gMSA8PCBkO1xuICAgICAgICBpZiAocm93TWFza1tyXSAmIGJpdCkgY29udGludWU7XG4gICAgICAgIGxldCBvbmx5QyA9IC0xO1xuICAgICAgICBsZXQgY291bnQgPSAwO1xuICAgICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgICAgIGlmIChib2FyZFtyXVtjXSA9PT0gMCAmJiAoZ2V0Q2FuZGlkYXRlcyhyLCBjKSAmIGJpdCkpIHtcbiAgICAgICAgICAgIG9ubHlDID0gYztcbiAgICAgICAgICAgIGlmICgrK2NvdW50ID4gMSkgYnJlYWs7XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICAgIGlmIChjb3VudCA9PT0gMSAmJiBvbmx5QyAhPT0gLTEpIHtcbiAgICAgICAgICBwbGFjZShyLCBvbmx5QywgYml0KTtcbiAgICAgICAgICByZW1haW5pbmctLTtcbiAgICAgICAgICBoaWRkZW5TaW5nbGVzKys7XG4gICAgICAgICAgcHJvZ3Jlc3MgPSB0cnVlO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIGlmIChwcm9ncmVzcykgY29udGludWU7XG5cbiAgICAvLyAzLiBIaWRkZW4gc2luZ2xlcyBpbiBjb2x1bW5zXG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplICYmICFwcm9ncmVzczsgYysrKSB7XG4gICAgICBmb3IgKGxldCBkID0gMDsgZCA8IHNpemU7IGQrKykge1xuICAgICAgICBjb25zdCBiaXQgPSAxIDw8IGQ7XG4gICAgICAgIGlmIChjb2xNYXNrW2NdICYgYml0KSBjb250aW51ZTtcbiAgICAgICAgbGV0IG9ubHlSID0gLTE7XG4gICAgICAgIGxldCBjb3VudCA9IDA7XG4gICAgICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICAgICAgaWYgKGJvYXJkW3JdW2NdID09PSAwICYmIChnZXRDYW5kaWRhdGVzKHIsIGMpICYgYml0KSkge1xuICAgICAgICAgICAgb25seVIgPSByO1xuICAgICAgICAgICAgaWYgKCsrY291bnQgPiAxKSBicmVhaztcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgICAgaWYgKGNvdW50ID09PSAxICYmIG9ubHlSICE9PSAtMSkge1xuICAgICAgICAgIHBsYWNlKG9ubHlSLCBjLCBiaXQpO1xuICAgICAgICAgIHJlbWFpbmluZy0tO1xuICAgICAgICAgIGhpZGRlblNpbmdsZXMrKztcbiAgICAgICAgICBwcm9ncmVzcyA9IHRydWU7XG4gICAgICAgICAgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKHByb2dyZXNzKSBjb250aW51ZTtcblxuICAgIC8vIDQuIEhpZGRlbiBzaW5nbGVzIGluIGJveGVzL3JlZ2lvbnNcbiAgICBmb3IgKGxldCBiID0gMDsgYiA8IHNpemUgJiYgIXByb2dyZXNzOyBiKyspIHtcbiAgICAgIGZvciAobGV0IGQgPSAwOyBkIDwgc2l6ZTsgZCsrKSB7XG4gICAgICAgIGNvbnN0IGJpdCA9IDEgPDwgZDtcbiAgICAgICAgaWYgKGJveE1hc2tbYl0gJiBiaXQpIGNvbnRpbnVlO1xuICAgICAgICBsZXQgb25seUNlbGw6IFtudW1iZXIsIG51bWJlcl0gfCBudWxsID0gbnVsbDtcbiAgICAgICAgbGV0IGNvdW50ID0gMDtcbiAgICAgICAgZm9yIChjb25zdCBbciwgY10gb2YgYm94Q2VsbHNbYl0pIHtcbiAgICAgICAgICBpZiAoYm9hcmRbcl1bY10gPT09IDAgJiYgKGdldENhbmRpZGF0ZXMociwgYykgJiBiaXQpKSB7XG4gICAgICAgICAgICBvbmx5Q2VsbCA9IFtyLCBjXTtcbiAgICAgICAgICAgIGlmICgrK2NvdW50ID4gMSkgYnJlYWs7XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICAgIGlmIChjb3VudCA9PT0gMSAmJiBvbmx5Q2VsbCkge1xuICAgICAgICAgIHBsYWNlKG9ubHlDZWxsWzBdLCBvbmx5Q2VsbFsxXSwgYml0KTtcbiAgICAgICAgICByZW1haW5pbmctLTtcbiAgICAgICAgICBoaWRkZW5TaW5nbGVzKys7XG4gICAgICAgICAgcHJvZ3Jlc3MgPSB0cnVlO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKCFwcm9ncmVzcykgYnJlYWs7XG4gIH1cblxuICAvLyBDb3VudCBNUlYgYnJhbmNoaW5nIG5vZGVzIG5lZWRlZCB0byBmaW5pc2ggdGhlIHJlbWFpbmluZyBjZWxsc1xuICBsZXQgYnJhbmNoTm9kZXMgPSAwO1xuICBpZiAocmVtYWluaW5nID4gMCkge1xuICAgIGxldCBub2RlcyA9IDA7XG4gICAgY29uc3QgbWF4Tm9kZXMgPSA4MDA7XG4gICAgZnVuY3Rpb24gY291bnRCcmFuY2hEZnMoKTogYm9vbGVhbiB7XG4gICAgICBpZiAoKytub2RlcyA+IG1heE5vZGVzKSByZXR1cm4gdHJ1ZTtcbiAgICAgIGxldCBiciA9IC0xO1xuICAgICAgbGV0IGJjID0gLTE7XG4gICAgICBsZXQgYmEgPSAwO1xuICAgICAgbGV0IGJlc3QgPSBzaXplICsgMTtcbiAgICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSB7XG4gICAgICAgICAgaWYgKGJvYXJkW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgICAgICBjb25zdCBhdiA9IGdldENhbmRpZGF0ZXMociwgYyk7XG4gICAgICAgICAgaWYgKGF2ID09PSAwKSByZXR1cm4gZmFsc2U7XG4gICAgICAgICAgbGV0IGNudCA9IDA7XG4gICAgICAgICAgbGV0IHRtcCA9IGF2O1xuICAgICAgICAgIHdoaWxlICh0bXApIHtcbiAgICAgICAgICAgIHRtcCAmPSB0bXAgLSAxO1xuICAgICAgICAgICAgY250Kys7XG4gICAgICAgICAgfVxuICAgICAgICAgIGlmIChjbnQgPCBiZXN0KSB7XG4gICAgICAgICAgICBiZXN0ID0gY250O1xuICAgICAgICAgICAgYnIgPSByO1xuICAgICAgICAgICAgYmMgPSBjO1xuICAgICAgICAgICAgYmEgPSBhdjtcbiAgICAgICAgICAgIGlmIChjbnQgPT09IDEpIGJyZWFrO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgICBpZiAoYmVzdCA9PT0gMSkgYnJlYWs7XG4gICAgICB9XG4gICAgICBpZiAoYnIgPT09IC0xKSByZXR1cm4gdHJ1ZTtcbiAgICAgIGlmIChiZXN0ID4gMSkgYnJhbmNoTm9kZXMgKz0gYmVzdCAtIDE7XG5cbiAgICAgIGNvbnN0IGIgPSBib3hPZihiciwgYmMpO1xuICAgICAgY29uc3QgdyA9IGlzV2luZG93ID8gZ2V0V2luZG93SW5kZXgoYnIsIGJjKSA6IC0xO1xuICAgICAgY29uc3Qgb25NYWluID0gZGlhZ29uYWwgJiYgYnIgPT09IGJjO1xuICAgICAgY29uc3Qgb25BbnRpID0gZGlhZ29uYWwgJiYgYnIgKyBiYyA9PT0gc2l6ZSAtIDE7XG5cbiAgICAgIGxldCBtYXNrID0gYmE7XG4gICAgICB3aGlsZSAobWFzaykge1xuICAgICAgICBjb25zdCBiaXQgPSBtYXNrICYgLW1hc2s7XG4gICAgICAgIG1hc2sgXj0gYml0O1xuICAgICAgICBjb25zdCBkaWdpdCA9IChNYXRoLmNsejMyKGJpdCkgXiAzMSkgKyAxO1xuICAgICAgICBib2FyZFticl1bYmNdID0gZGlnaXQ7XG4gICAgICAgIHJvd01hc2tbYnJdIHw9IGJpdDtcbiAgICAgICAgY29sTWFza1tiY10gfD0gYml0O1xuICAgICAgICBib3hNYXNrW2JdIHw9IGJpdDtcbiAgICAgICAgaWYgKHcgIT09IC0xICYmIHdpbk1hc2spIHdpbk1hc2tbd10gfD0gYml0O1xuICAgICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgfD0gYml0O1xuICAgICAgICBpZiAob25BbnRpKSBhbnRpRGlhZ01hc2sgfD0gYml0O1xuXG4gICAgICAgIGlmIChjb3VudEJyYW5jaERmcygpKSByZXR1cm4gdHJ1ZTtcblxuICAgICAgICBib2FyZFticl1bYmNdID0gMDtcbiAgICAgICAgcm93TWFza1ticl0gJj0gfmJpdDtcbiAgICAgICAgY29sTWFza1tiY10gJj0gfmJpdDtcbiAgICAgICAgYm94TWFza1tiXSAmPSB+Yml0O1xuICAgICAgICBpZiAodyAhPT0gLTEgJiYgd2luTWFzaykgd2luTWFza1t3XSAmPSB+Yml0O1xuICAgICAgICBpZiAob25NYWluKSBtYWluRGlhZ01hc2sgJj0gfmJpdDtcbiAgICAgICAgaWYgKG9uQW50aSkgYW50aURpYWdNYXNrICY9IH5iaXQ7XG4gICAgICB9XG4gICAgICByZXR1cm4gZmFsc2U7XG4gICAgfVxuICAgIGNvdW50QnJhbmNoRGZzKCk7XG4gIH1cblxuICBjb25zdCByYXRpbmcgPSBNYXRoLnJvdW5kKFxuICAgIGJsYW5rcyAqIDIgKyBoaWRkZW5TaW5nbGVzICogMyArIHJlbWFpbmluZyAqIDggKyBNYXRoLm1pbihicmFuY2hOb2RlcywgMjAwKSAqIDJcbiAgKTtcblxuICByZXR1cm4ge1xuICAgIGJsYW5rcyxcbiAgICBoaWRkZW5TaW5nbGVzLFxuICAgIHVuc29sdmVkQWZ0ZXJTaW5nbGVzOiByZW1haW5pbmcsXG4gICAgYnJhbmNoTm9kZXMsXG4gICAgcmF0aW5nLFxuICB9O1xufVxuXG5mdW5jdGlvbiBnZW5lcmF0ZUtpbGxlckNhZ2VzKFxuICBzb2x1dGlvbjogbnVtYmVyW11bXSxcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkLFxuICBzdGFnZTogbnVtYmVyXG4pOiBLaWxsZXJDYWdlW10ge1xuICBjb25zdCBzaXplID0gc29sdXRpb24ubGVuZ3RoO1xuICBjb25zdCBhc3NpZ25lZCA9IEFycmF5LmZyb20oeyBsZW5ndGg6IHNpemUgfSwgKCkgPT4gbmV3IEludDMyQXJyYXkoc2l6ZSkuZmlsbCgtMSkpO1xuICBjb25zdCBjYWdlczogS2lsbGVyQ2FnZVtdID0gW107XG4gIGNvbnN0IGRpcnMgPSBbXG4gICAgWy0xLCAwXSxcbiAgICBbMSwgMF0sXG4gICAgWzAsIC0xXSxcbiAgICBbMCwgMV0sXG4gIF07XG5cbiAgY29uc3QgY29vcmRzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICBmb3IgKGxldCByID0gMDsgciA8IHNpemU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSBjb29yZHMucHVzaChbciwgY10pO1xuICB9XG4gIHNodWZmbGUoY29vcmRzKTtcblxuICAvLyBIaWdoZXIgZGlmZmljdWx0eSAmIHN0YWdlIGZhdm9yIGxhcmdlciBjYWdlcyAobW9yZSBjb21iaW5hdGlvbnMgLT4gaGFyZGVyIGRlZHVjdGlvbilcbiAgY29uc3QgdCA9IGNvbXB1dGVTdGFnZVByb2dyZXNzKHN0YWdlKTtcbiAgY29uc3QgdHdvQ2VsbFByb2IgPVxuICAgIGRpZmZpY3VsdHkgPT09ICdlYXN5J1xuICAgICAgPyAwLjUyIC0gMC4wOCAqIHRcbiAgICAgIDogZGlmZmljdWx0eSA9PT0gJ21lZGl1bSdcbiAgICAgICAgPyAwLjQyIC0gMC4wOCAqIHRcbiAgICAgICAgOiBkaWZmaWN1bHR5ID09PSAnaGFyZCdcbiAgICAgICAgICA/IDAuMzAgLSAwLjA4ICogdFxuICAgICAgICAgIDogMC4xOCAtIDAuMDggKiB0O1xuICBjb25zdCBtYXhDYWdlTGVuID0gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyA1IDogNDtcblxuICBmb3IgKGNvbnN0IFtzciwgc2NdIG9mIGNvb3Jkcykge1xuICAgIGlmIChhc3NpZ25lZFtzcl1bc2NdICE9PSAtMSkgY29udGludWU7XG4gICAgY29uc3QgY2FnZUlkID0gY2FnZXMubGVuZ3RoO1xuICAgIGNvbnN0IHJvbGwgPSBNYXRoLnJhbmRvbSgpO1xuICAgIGNvbnN0IHRhcmdldExlbiA9XG4gICAgICByb2xsIDwgdHdvQ2VsbFByb2JcbiAgICAgICAgPyAyXG4gICAgICAgIDogcm9sbCA8IHR3b0NlbGxQcm9iICsgMC4zOFxuICAgICAgICAgID8gM1xuICAgICAgICAgIDogZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgJiYgTWF0aC5yYW5kb20oKSA8IDAuMzUgKyAwLjI1ICogdFxuICAgICAgICAgICAgPyA1XG4gICAgICAgICAgICA6IDQ7XG4gICAgY29uc3QgY2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW1tzciwgc2NdXTtcbiAgICBjb25zdCB1c2VkVmFscyA9IG5ldyBTZXQ8bnVtYmVyPihbc29sdXRpb25bc3JdW3NjXV0pO1xuICAgIGFzc2lnbmVkW3NyXVtzY10gPSBjYWdlSWQ7XG5cbiAgICB3aGlsZSAoY2VsbHMubGVuZ3RoIDwgdGFyZ2V0TGVuKSB7XG4gICAgICBjb25zdCBmcm9udGllcjogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgIGZvciAoY29uc3QgW2NyLCBjY10gb2YgY2VsbHMpIHtcbiAgICAgICAgZm9yIChjb25zdCBbZHIsIGRjXSBvZiBkaXJzKSB7XG4gICAgICAgICAgY29uc3QgbnIgPSBjciArIGRyO1xuICAgICAgICAgIGNvbnN0IG5jID0gY2MgKyBkYztcbiAgICAgICAgICBpZiAoXG4gICAgICAgICAgICBuciA+PSAwICYmXG4gICAgICAgICAgICBuciA8IHNpemUgJiZcbiAgICAgICAgICAgIG5jID49IDAgJiZcbiAgICAgICAgICAgIG5jIDwgc2l6ZSAmJlxuICAgICAgICAgICAgYXNzaWduZWRbbnJdW25jXSA9PT0gLTEgJiZcbiAgICAgICAgICAgICF1c2VkVmFscy5oYXMoc29sdXRpb25bbnJdW25jXSlcbiAgICAgICAgICApIHtcbiAgICAgICAgICAgIGZyb250aWVyLnB1c2goW25yLCBuY10pO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGZyb250aWVyLmxlbmd0aCA9PT0gMCkgYnJlYWs7XG4gICAgICBjb25zdCBbbnIsIG5jXSA9IGZyb250aWVyW01hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIGZyb250aWVyLmxlbmd0aCldO1xuICAgICAgYXNzaWduZWRbbnJdW25jXSA9IGNhZ2VJZDtcbiAgICAgIHVzZWRWYWxzLmFkZChzb2x1dGlvbltucl1bbmNdKTtcbiAgICAgIGNlbGxzLnB1c2goW25yLCBuY10pO1xuICAgIH1cblxuICAgIGlmIChjZWxscy5sZW5ndGggPT09IDEpIHtcbiAgICAgIGNvbnN0IHZhbCA9IHNvbHV0aW9uW3NyXVtzY107XG4gICAgICBsZXQgbWVyZ2VkID0gZmFsc2U7XG4gICAgICBmb3IgKGNvbnN0IFtkciwgZGNdIG9mIHNodWZmbGUoZGlycy5zbGljZSgpKSkge1xuICAgICAgICBjb25zdCBuciA9IHNyICsgZHI7XG4gICAgICAgIGNvbnN0IG5jID0gc2MgKyBkYztcbiAgICAgICAgaWYgKG5yIDwgMCB8fCBuciA+PSBzaXplIHx8IG5jIDwgMCB8fCBuYyA+PSBzaXplKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgbmVpZ2hib3JJZCA9IGFzc2lnbmVkW25yXVtuY107XG4gICAgICAgIGlmIChuZWlnaGJvcklkICE9PSAtMSAmJiBuZWlnaGJvcklkIDwgY2FnZXMubGVuZ3RoKSB7XG4gICAgICAgICAgY29uc3QgbmVpZ2hib3JDYWdlID0gY2FnZXNbbmVpZ2hib3JJZF07XG4gICAgICAgICAgaWYgKFxuICAgICAgICAgICAgbmVpZ2hib3JDYWdlLmNlbGxzLmxlbmd0aCA8IG1heENhZ2VMZW4gJiZcbiAgICAgICAgICAgICFuZWlnaGJvckNhZ2UuY2VsbHMuc29tZSgoW3IsIGNdKSA9PiBzb2x1dGlvbltyXVtjXSA9PT0gdmFsKVxuICAgICAgICAgICkge1xuICAgICAgICAgICAgbmVpZ2hib3JDYWdlLmNlbGxzLnB1c2goW3NyLCBzY10pO1xuICAgICAgICAgICAgbmVpZ2hib3JDYWdlLnN1bSArPSB2YWw7XG4gICAgICAgICAgICBuZWlnaGJvckNhZ2UuYW5jaG9yID0gcGlja0FuY2hvckNlbGwobmVpZ2hib3JDYWdlLmNlbGxzKTtcbiAgICAgICAgICAgIGFzc2lnbmVkW3NyXVtzY10gPSBuZWlnaGJvcklkO1xuICAgICAgICAgICAgbWVyZ2VkID0gdHJ1ZTtcbiAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKG1lcmdlZCkgY29udGludWU7XG4gICAgfVxuXG4gICAgY29uc3Qgc3VtID0gY2VsbHMucmVkdWNlKChhY2MsIFtyLCBjXSkgPT4gYWNjICsgc29sdXRpb25bcl1bY10sIDApO1xuICAgIGNhZ2VzLnB1c2goe1xuICAgICAgaWQ6IGNhZ2VJZCxcbiAgICAgIGNlbGxzLFxuICAgICAgc3VtLFxuICAgICAgYW5jaG9yOiBwaWNrQW5jaG9yQ2VsbChjZWxscyksXG4gICAgfSk7XG4gIH1cblxuICByZXR1cm4gY2FnZXM7XG59XG5cbmZ1bmN0aW9uIHBpY2tBbmNob3JDZWxsKGNlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPik6IFtudW1iZXIsIG51bWJlcl0ge1xuICBsZXQgYmVzdCA9IGNlbGxzWzBdO1xuICBmb3IgKGNvbnN0IGNlbGwgb2YgY2VsbHMpIHtcbiAgICBpZiAoY2VsbFswXSA8IGJlc3RbMF0gfHwgKGNlbGxbMF0gPT09IGJlc3RbMF0gJiYgY2VsbFsxXSA8IGJlc3RbMV0pKSB7XG4gICAgICBiZXN0ID0gY2VsbDtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIGJlc3Q7XG59XG5cbmZ1bmN0aW9uIGdlbmVyYXRlT2RkRXZlbk1hcChcbiAgc29sdXRpb246IG51bWJlcltdW10sXG4gIGdpdmVuczogbnVtYmVyW11bXSxcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eUlkLFxuICBzdGFnZTogbnVtYmVyXG4pOiBudW1iZXJbXVtdIHtcbiAgY29uc3Qgc2l6ZSA9IHNvbHV0aW9uLmxlbmd0aDtcbiAgY29uc3QgbWFwID0gbWFrZUVtcHR5R3JpZChzaXplKTtcbiAgY29uc3QgYmxhbmtzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICBjb25zdCBmaWxsZWQ6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG5cbiAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykge1xuICAgICAgaWYgKGdpdmVuc1tyXVtjXSA9PT0gMCkgYmxhbmtzLnB1c2goW3IsIGNdKTtcbiAgICAgIGVsc2UgZmlsbGVkLnB1c2goW3IsIGNdKTtcbiAgICB9XG4gIH1cbiAgc2h1ZmZsZShibGFua3MpO1xuICBzaHVmZmxlKGZpbGxlZCk7XG5cbiAgY29uc3QgbWFya2VyQmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgIGVhc3k6IFsyOSwgMjVdLFxuICAgIG1lZGl1bTogWzI0LCAyMF0sXG4gICAgaGFyZDogWzE5LCAxNV0sXG4gICAgZXhwZXJ0OiBbMTQsIDldLFxuICB9O1xuICBjb25zdCBbc3RhcnRNLCBlbmRNXSA9IG1hcmtlckJhbmRzW2RpZmZpY3VsdHldO1xuICBjb25zdCBibGFua1RhcmdldCA9IE1hdGgucm91bmQobGVycEJhbmQoc3RhcnRNLCBlbmRNLCBzdGFnZSkpO1xuICBjb25zdCBnaXZlblRhcmdldCA9IGRpZmZpY3VsdHkgPT09ICdleHBlcnQnID8gNCA6IDg7XG5cbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBNYXRoLm1pbihibGFua1RhcmdldCwgYmxhbmtzLmxlbmd0aCk7IGkrKykge1xuICAgIGNvbnN0IFtyLCBjXSA9IGJsYW5rc1tpXTtcbiAgICBtYXBbcl1bY10gPSBzb2x1dGlvbltyXVtjXSAlIDIgPT09IDEgPyAxIDogMjtcbiAgfVxuICBmb3IgKGxldCBpID0gMDsgaSA8IE1hdGgubWluKGdpdmVuVGFyZ2V0LCBmaWxsZWQubGVuZ3RoKTsgaSsrKSB7XG4gICAgY29uc3QgW3IsIGNdID0gZmlsbGVkW2ldO1xuICAgIG1hcFtyXVtjXSA9IHNvbHV0aW9uW3JdW2NdICUgMiA9PT0gMSA/IDEgOiAyO1xuICB9XG4gIHJldHVybiBtYXA7XG59XG5cbmZ1bmN0aW9uIGJ1aWxkQ29uc2VjdXRpdmVNYXJrZXJzKHNvbHV0aW9uOiBudW1iZXJbXVtdKToge1xuICBjb25zZWN1dGl2ZUg6IGJvb2xlYW5bXVtdO1xuICBjb25zZWN1dGl2ZVY6IGJvb2xlYW5bXVtdO1xufSB7XG4gIGNvbnN0IG4gPSBzb2x1dGlvbi5sZW5ndGg7XG4gIGNvbnN0IGNvbnNlY3V0aXZlSCA9IEFycmF5LmZyb20oeyBsZW5ndGg6IG4gfSwgKF8sIHIpID0+XG4gICAgQXJyYXkuZnJvbSh7IGxlbmd0aDogbiAtIDEgfSwgKF8sIGMpID0+IE1hdGguYWJzKHNvbHV0aW9uW3JdW2NdIC0gc29sdXRpb25bcl1bYyArIDFdKSA9PT0gMSlcbiAgKTtcbiAgY29uc3QgY29uc2VjdXRpdmVWID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogbiAtIDEgfSwgKF8sIHIpID0+XG4gICAgQXJyYXkuZnJvbSh7IGxlbmd0aDogbiB9LCAoXywgYykgPT4gTWF0aC5hYnMoc29sdXRpb25bcl1bY10gLSBzb2x1dGlvbltyICsgMV1bY10pID09PSAxKVxuICApO1xuICByZXR1cm4geyBjb25zZWN1dGl2ZUgsIGNvbnNlY3V0aXZlViB9O1xufVxuXG5mdW5jdGlvbiBjb3VudFZpc2libGVTa3lzY3JhcGVycyhsaW5lOiBudW1iZXJbXSk6IG51bWJlciB7XG4gIGxldCBtYXhIID0gMDtcbiAgbGV0IGNvdW50ID0gMDtcbiAgZm9yIChjb25zdCBoIG9mIGxpbmUpIHtcbiAgICBpZiAoaCA+IG1heEgpIHtcbiAgICAgIG1heEggPSBoO1xuICAgICAgY291bnQrKztcbiAgICB9XG4gIH1cbiAgcmV0dXJuIGNvdW50O1xufVxuXG5mdW5jdGlvbiBidWlsZFNreXNjcmFwZXJDbHVlcyhcbiAgc29sdXRpb246IG51bWJlcltdW10sXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZCxcbiAgc3RhZ2U6IG51bWJlclxuKTogU2t5c2NyYXBlckNsdWVzIHtcbiAgY29uc3QgbiA9IHNvbHV0aW9uLmxlbmd0aDtcbiAgY29uc3QgdG9wOiBudW1iZXJbXSA9IFtdO1xuICBjb25zdCBib3R0b206IG51bWJlcltdID0gW107XG4gIGNvbnN0IGxlZnQ6IG51bWJlcltdID0gW107XG4gIGNvbnN0IHJpZ2h0OiBudW1iZXJbXSA9IFtdO1xuXG4gIGZvciAobGV0IGMgPSAwOyBjIDwgbjsgYysrKSB7XG4gICAgY29uc3QgY29sID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogbiB9LCAoXywgcikgPT4gc29sdXRpb25bcl1bY10pO1xuICAgIHRvcC5wdXNoKGNvdW50VmlzaWJsZVNreXNjcmFwZXJzKGNvbCkpO1xuICAgIGJvdHRvbS5wdXNoKGNvdW50VmlzaWJsZVNreXNjcmFwZXJzKGNvbC5zbGljZSgpLnJldmVyc2UoKSkpO1xuICB9XG4gIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSB7XG4gICAgY29uc3Qgcm93ID0gc29sdXRpb25bcl07XG4gICAgbGVmdC5wdXNoKGNvdW50VmlzaWJsZVNreXNjcmFwZXJzKHJvdykpO1xuICAgIHJpZ2h0LnB1c2goY291bnRWaXNpYmxlU2t5c2NyYXBlcnMocm93LnNsaWNlKCkucmV2ZXJzZSgpKSk7XG4gIH1cblxuICAvLyBNYXNrIG91dGVyIGNsdWVzIHByb2dyZXNzaXZlbHkgcGVyIGRpZmZpY3VsdHkgYmFuZFxuICBjb25zdCBoaWRlQmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgIGVhc3k6IFswLCAyXSxcbiAgICBtZWRpdW06IFszLCA1XSxcbiAgICBoYXJkOiBbNiwgOF0sXG4gICAgZXhwZXJ0OiBbOSwgMTJdLFxuICB9O1xuICBjb25zdCBbc3RhcnRILCBlbmRIXSA9IGhpZGVCYW5kc1tkaWZmaWN1bHR5XTtcbiAgY29uc3QgaGlkZUNvdW50ID0gTWF0aC5yb3VuZChsZXJwQmFuZChzdGFydEgsIGVuZEgsIHN0YWdlKSk7XG4gIGNvbnN0IHNsb3RzOiBBcnJheTx7IGFycjogbnVtYmVyW107IGlkeDogbnVtYmVyIH0+ID0gW107XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgbjsgaSsrKSB7XG4gICAgc2xvdHMucHVzaCh7IGFycjogdG9wLCBpZHg6IGkgfSwgeyBhcnI6IGJvdHRvbSwgaWR4OiBpIH0sIHsgYXJyOiBsZWZ0LCBpZHg6IGkgfSwgeyBhcnI6IHJpZ2h0LCBpZHg6IGkgfSk7XG4gIH1cbiAgc2h1ZmZsZShzbG90cyk7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgTWF0aC5taW4oaGlkZUNvdW50LCBzbG90cy5sZW5ndGgpOyBpKyspIHtcbiAgICBzbG90c1tpXS5hcnJbc2xvdHNbaV0uaWR4XSA9IDA7XG4gIH1cblxuICByZXR1cm4geyB0b3AsIGJvdHRvbSwgbGVmdCwgcmlnaHQgfTtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZXMgNi4uOSBub24tb3ZlcmxhcHBpbmcgQXJyb3cgY2x1ZXMgd2hlcmUgc3VtKHNoYWZ0KSA9PT0gYnVsYi5cbiAqL1xuZnVuY3Rpb24gZ2VuZXJhdGVBcnJvd0NsdWVzKHNvbHV0aW9uOiBudW1iZXJbXVtdKTogQXJyb3dDbHVlW10ge1xuICBjb25zdCBuID0gc29sdXRpb24ubGVuZ3RoO1xuICBjb25zdCB1c2VkID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogbiB9LCAoKSA9PiBuZXcgQXJyYXk8Ym9vbGVhbj4obikuZmlsbChmYWxzZSkpO1xuICBjb25zdCBhcnJvd3M6IEFycm93Q2x1ZVtdID0gW107XG4gIGNvbnN0IGRpcnM4ID0gW1xuICAgIFstMSwgMF0sIFsxLCAwXSwgWzAsIC0xXSwgWzAsIDFdLFxuICAgIFstMSwgLTFdLCBbLTEsIDFdLCBbMSwgLTFdLCBbMSwgMV0sXG4gIF07XG5cbiAgY29uc3QgYnVsYnM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gIGZvciAobGV0IHIgPSAwOyByIDwgbjsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBuOyBjKyspIHtcbiAgICAgIGlmIChzb2x1dGlvbltyXVtjXSA+PSA0KSBidWxicy5wdXNoKFtyLCBjXSk7XG4gICAgfVxuICB9XG4gIHNodWZmbGUoYnVsYnMpO1xuXG4gIGZvciAoY29uc3QgW2JyLCBiY10gb2YgYnVsYnMpIHtcbiAgICBpZiAoYXJyb3dzLmxlbmd0aCA+PSA4KSBicmVhaztcbiAgICBpZiAodXNlZFticl1bYmNdKSBjb250aW51ZTtcbiAgICBjb25zdCB0YXJnZXQgPSBzb2x1dGlvblticl1bYmNdO1xuXG4gICAgLy8gVHJ5IHRvIGZpbmQgYSBjb25uZWN0ZWQgMi1jZWxsIG9yIDMtY2VsbCBzaGFmdCBzdW1taW5nIHRvIHRhcmdldFxuICAgIGxldCBiZXN0U2hhZnQ6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+IHwgbnVsbCA9IG51bGw7XG4gICAgY29uc3QgZDEgPSBzaHVmZmxlKGRpcnM4LnNsaWNlKCkpO1xuICAgIG91dGVyOiBmb3IgKGNvbnN0IFtkcjEsIGRjMV0gb2YgZDEpIHtcbiAgICAgIGNvbnN0IHIxID0gYnIgKyBkcjE7XG4gICAgICBjb25zdCBjMSA9IGJjICsgZGMxO1xuICAgICAgaWYgKHIxIDwgMCB8fCByMSA+PSBuIHx8IGMxIDwgMCB8fCBjMSA+PSBuIHx8IHVzZWRbcjFdW2MxXSkgY29udGludWU7XG4gICAgICBjb25zdCB2MSA9IHNvbHV0aW9uW3IxXVtjMV07XG4gICAgICBpZiAodjEgPj0gdGFyZ2V0KSBjb250aW51ZTtcblxuICAgICAgY29uc3QgZDIgPSBzaHVmZmxlKGRpcnM4LnNsaWNlKCkpO1xuICAgICAgZm9yIChjb25zdCBbZHIyLCBkYzJdIG9mIGQyKSB7XG4gICAgICAgIGNvbnN0IHIyID0gcjEgKyBkcjI7XG4gICAgICAgIGNvbnN0IGMyID0gYzEgKyBkYzI7XG4gICAgICAgIGlmIChcbiAgICAgICAgICByMiA8IDAgfHwgcjIgPj0gbiB8fCBjMiA8IDAgfHwgYzIgPj0gbiB8fFxuICAgICAgICAgIHVzZWRbcjJdW2MyXSB8fCAocjIgPT09IGJyICYmIGMyID09PSBiYylcbiAgICAgICAgKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgdjIgPSBzb2x1dGlvbltyMl1bYzJdO1xuICAgICAgICBpZiAodjEgKyB2MiA9PT0gdGFyZ2V0KSB7XG4gICAgICAgICAgYmVzdFNoYWZ0ID0gW1tyMSwgYzFdLCBbcjIsIGMyXV07XG4gICAgICAgICAgYnJlYWsgb3V0ZXI7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHYxICsgdjIgPCB0YXJnZXQpIHtcbiAgICAgICAgICBmb3IgKGNvbnN0IFtkcjMsIGRjM10gb2YgZGlyczgpIHtcbiAgICAgICAgICAgIGNvbnN0IHIzID0gcjIgKyBkcjM7XG4gICAgICAgICAgICBjb25zdCBjMyA9IGMyICsgZGMzO1xuICAgICAgICAgICAgaWYgKFxuICAgICAgICAgICAgICByMyA8IDAgfHwgcjMgPj0gbiB8fCBjMyA8IDAgfHwgYzMgPj0gbiB8fFxuICAgICAgICAgICAgICB1c2VkW3IzXVtjM10gfHxcbiAgICAgICAgICAgICAgKHIzID09PSBiciAmJiBjMyA9PT0gYmMpIHx8XG4gICAgICAgICAgICAgIChyMyA9PT0gcjEgJiYgYzMgPT09IGMxKVxuICAgICAgICAgICAgKSBjb250aW51ZTtcbiAgICAgICAgICAgIGlmICh2MSArIHYyICsgc29sdXRpb25bcjNdW2MzXSA9PT0gdGFyZ2V0KSB7XG4gICAgICAgICAgICAgIGJlc3RTaGFmdCA9IFtbcjEsIGMxXSwgW3IyLCBjMl0sIFtyMywgYzNdXTtcbiAgICAgICAgICAgICAgYnJlYWsgb3V0ZXI7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKGJlc3RTaGFmdCkge1xuICAgICAgdXNlZFticl1bYmNdID0gdHJ1ZTtcbiAgICAgIGZvciAoY29uc3QgW3NyLCBzY10gb2YgYmVzdFNoYWZ0KSB1c2VkW3NyXVtzY10gPSB0cnVlO1xuICAgICAgYXJyb3dzLnB1c2goeyBidWxiOiBbYnIsIGJjXSwgc2hhZnQ6IGJlc3RTaGFmdCB9KTtcbiAgICB9XG4gIH1cblxuICByZXR1cm4gYXJyb3dzO1xufVxuXG4vKipcbiAqIFJldHVybnMgc3RyaWN0bHkgbm9uLW92ZXJsYXBwaW5nIFtzdGFydFJhdGlvLCBlbmRSYXRpb10gY2x1ZSBiYW5kcyBmb3IgZXZlcnkgdmFyaWFudCxcbiAqIGdyaWQgc2l6ZSwgYW5kIGRpZmZpY3VsdHkgdGllciBzbyBFYXN5IDwgTWVkaXVtIDwgSGFyZCA8IEV4cGVydCBhbHdheXMgaG9sZHMuXG4gKi9cbmZ1bmN0aW9uIGdldENsdWVSYXRpb0JhbmQoXG4gIHNpemU6IEdyaWRTaXplLFxuICB2YXJpYW50OiBWYXJpYW50SWQsXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZFxuKTogW251bWJlciwgbnVtYmVyXSB7XG4gIGlmIChzaXplID09PSA0KSB7XG4gICAgY29uc3QgYmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgICAgZWFzeTogWzAuNjI1LCAwLjUyXSxcbiAgICAgIG1lZGl1bTogWzAuNDksIDAuNDFdLFxuICAgICAgaGFyZDogWzAuMzgsIDAuMzFdLFxuICAgICAgZXhwZXJ0OiBbMC4yOSwgMC4yNV0sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgaWYgKHNpemUgPT09IDYpIHtcbiAgICBpZiAodmFyaWFudCA9PT0gJ3NreXNjcmFwZXInKSB7XG4gICAgICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgICAgIGVhc3k6IFswLjQ2LCAwLjM4XSxcbiAgICAgICAgbWVkaXVtOiBbMC4zNSwgMC4yOF0sXG4gICAgICAgIGhhcmQ6IFswLjI2LCAwLjE5XSxcbiAgICAgICAgZXhwZXJ0OiBbMC4xNywgMC4xMV0sXG4gICAgICB9O1xuICAgICAgcmV0dXJuIGJhbmRzW2RpZmZpY3VsdHldO1xuICAgIH1cbiAgICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgICBlYXN5OiBbMC41OCwgMC41MF0sXG4gICAgICBtZWRpdW06IFswLjQ3LCAwLjM5XSxcbiAgICAgIGhhcmQ6IFswLjM2LCAwLjMwXSxcbiAgICAgIGV4cGVydDogWzAuMjcsIDAuMjJdLFxuICAgIH07XG4gICAgcmV0dXJuIGJhbmRzW2RpZmZpY3VsdHldO1xuICB9XG4gIGlmIChzaXplID09PSAxMikge1xuICAgIGNvbnN0IGJhbmRzOiBSZWNvcmQ8RGlmZmljdWx0eUlkLCBbbnVtYmVyLCBudW1iZXJdPiA9IHtcbiAgICAgIGVhc3k6IFswLjY0LCAwLjU2XSxcbiAgICAgIG1lZGl1bTogWzAuNTQsIDAuNDZdLFxuICAgICAgaGFyZDogWzAuNDQsIDAuMzhdLFxuICAgICAgZXhwZXJ0OiBbMC4zNSwgMC4yOV0sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgaWYgKHNpemUgPT09IDE2KSB7XG4gICAgY29uc3QgYmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgICAgZWFzeTogWzAuNjgsIDAuNjBdLFxuICAgICAgbWVkaXVtOiBbMC41OCwgMC41MV0sXG4gICAgICBoYXJkOiBbMC40OSwgMC40Ml0sXG4gICAgICBleHBlcnQ6IFswLjQwLCAwLjM0XSxcbiAgICB9O1xuICAgIHJldHVybiBiYW5kc1tkaWZmaWN1bHR5XTtcbiAgfVxuICBpZiAodmFyaWFudCA9PT0gJ2tpbGxlcicpIHtcbiAgICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgICBlYXN5OiBbMC4zNiwgMC4yOF0sXG4gICAgICBtZWRpdW06IFswLjI0LCAwLjE2XSxcbiAgICAgIGhhcmQ6IFswLjE0LCAwLjA4XSxcbiAgICAgIGV4cGVydDogWzAuMDYsIDAuMF0sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgaWYgKHZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScpIHtcbiAgICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgICBlYXN5OiBbMC40NiwgMC4zOF0sXG4gICAgICBtZWRpdW06IFswLjM1LCAwLjI4XSxcbiAgICAgIGhhcmQ6IFswLjI2LCAwLjIwXSxcbiAgICAgIGV4cGVydDogWzAuMTgsIDAuMTJdLFxuICAgIH07XG4gICAgcmV0dXJuIGJhbmRzW2RpZmZpY3VsdHldO1xuICB9XG4gIGlmICh2YXJpYW50ID09PSAnbm9uY29uc2VjdXRpdmUnIHx8IHZhcmlhbnQgPT09ICd3aW5kb3cnKSB7XG4gICAgY29uc3QgYmFuZHM6IFJlY29yZDxEaWZmaWN1bHR5SWQsIFtudW1iZXIsIG51bWJlcl0+ID0ge1xuICAgICAgZWFzeTogWzAuNDgsIDAuNDBdLFxuICAgICAgbWVkaXVtOiBbMC4zOCwgMC4zMV0sXG4gICAgICBoYXJkOiBbMC4yOSwgMC4yM10sXG4gICAgICBleHBlcnQ6IFswLjIxLCAwLjE1XSxcbiAgICB9O1xuICAgIHJldHVybiBiYW5kc1tkaWZmaWN1bHR5XTtcbiAgfVxuICBpZiAodmFyaWFudCA9PT0gJ2Fycm93Jykge1xuICAgIGNvbnN0IGJhbmRzOiBSZWNvcmQ8RGlmZmljdWx0eUlkLCBbbnVtYmVyLCBudW1iZXJdPiA9IHtcbiAgICAgIGVhc3k6IFswLjUwLCAwLjQyXSxcbiAgICAgIG1lZGl1bTogWzAuNDAsIDAuMzNdLFxuICAgICAgaGFyZDogWzAuMzEsIDAuMjVdLFxuICAgICAgZXhwZXJ0OiBbMC4yMywgMC4xN10sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgaWYgKHZhcmlhbnQgPT09ICdvZGRldmVuJykge1xuICAgIGNvbnN0IGJhbmRzOiBSZWNvcmQ8RGlmZmljdWx0eUlkLCBbbnVtYmVyLCBudW1iZXJdPiA9IHtcbiAgICAgIGVhc3k6IFswLjUyLCAwLjQ0XSxcbiAgICAgIG1lZGl1bTogWzAuNDIsIDAuMzVdLFxuICAgICAgaGFyZDogWzAuMzMsIDAuMjddLFxuICAgICAgZXhwZXJ0OiBbMC4yNSwgMC4xOV0sXG4gICAgfTtcbiAgICByZXR1cm4gYmFuZHNbZGlmZmljdWx0eV07XG4gIH1cbiAgLy8gQ2xhc3NpYyA5eDksIERpYWdvbmFsIDl4OSwgSmlnc2F3IDl4OVxuICBjb25zdCBiYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgZWFzeTogWzAuNTgsIDAuNDhdLFxuICAgIG1lZGl1bTogWzAuNDYsIDAuMzhdLFxuICAgIGhhcmQ6IFswLjM2LCAwLjMwXSxcbiAgICBleHBlcnQ6IFswLjI4LCAwLjIyXSxcbiAgfTtcbiAgcmV0dXJuIGJhbmRzW2RpZmZpY3VsdHldO1xufVxuXG5mdW5jdGlvbiBjYXJ2ZUNsdWVzKFxuICBzb2x1dGlvbjogbnVtYmVyW11bXSxcbiAgc2l6ZTogR3JpZFNpemUsXG4gIGJveFJvd3M6IG51bWJlcixcbiAgYm94Q29sczogbnVtYmVyLFxuICB2YXJpYW50OiBWYXJpYW50SWQsXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZCxcbiAgc3RhZ2U6IG51bWJlcixcbiAgZXh0cmE6IHtcbiAgICByZWdpb25NYXA/OiBudW1iZXJbXVtdO1xuICAgIGNvbnNlY3V0aXZlSD86IGJvb2xlYW5bXVtdO1xuICAgIGNvbnNlY3V0aXZlVj86IGJvb2xlYW5bXVtdO1xuICB9ID0ge31cbik6IHsgZ2l2ZW5zOiBudW1iZXJbXVtdOyByYXRpbmc6IG51bWJlciB9IHtcbiAgY29uc3QgdG90YWxDZWxscyA9IHNpemUgKiBzaXplO1xuICBjb25zdCBbc3RhcnRSYXRpbywgZW5kUmF0aW9dID0gZ2V0Q2x1ZVJhdGlvQmFuZChzaXplLCB2YXJpYW50LCBkaWZmaWN1bHR5KTtcbiAgY29uc3QgcHJvZ3Jlc3MgPSBjb21wdXRlU3RhZ2VQcm9ncmVzcyhzdGFnZSk7XG4gIGNvbnN0IHJhdGlvID0gc3RhcnRSYXRpbyArIChlbmRSYXRpbyAtIHN0YXJ0UmF0aW8pICogcHJvZ3Jlc3M7XG4gIGNvbnN0IG1pbkNsdWVzID0gdmFyaWFudCA9PT0gJ2tpbGxlcicgPyAoZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyAwIDogNikgOiBzaXplO1xuICBjb25zdCB0YXJnZXRDbHVlcyA9IE1hdGgubWF4KG1pbkNsdWVzLCBNYXRoLnJvdW5kKHRvdGFsQ2VsbHMgKiByYXRpbykpO1xuICBjb25zdCB0YXJnZXRCbGFua3MgPSB0b3RhbENlbGxzIC0gdGFyZ2V0Q2x1ZXM7XG5cbiAgaWYgKHNpemUgPiA5KSB7XG4gICAgY29uc3QgZ2l2ZW5zID0gY2xvbmVHcmlkKHNvbHV0aW9uKTtcbiAgICBjb25zdCBjb29yZHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSBjb29yZHMucHVzaChbciwgY10pO1xuICAgIH1cbiAgICBzaHVmZmxlKGNvb3Jkcyk7XG5cbiAgICBjb25zdCByb3dDbHVlcyA9IG5ldyBJbnQzMkFycmF5KHNpemUpLmZpbGwoc2l6ZSk7XG4gICAgY29uc3QgY29sQ2x1ZXMgPSBuZXcgSW50MzJBcnJheShzaXplKS5maWxsKHNpemUpO1xuICAgIGNvbnN0IGJveENsdWVzID0gbmV3IEludDMyQXJyYXkoc2l6ZSkuZmlsbChzaXplKTtcbiAgICBjb25zdCBzdGFja3NQZXJSb3cgPSBzaXplIC8gYm94Q29scztcbiAgICBjb25zdCBtaW5GYWN0b3IgPSBkaWZmaWN1bHR5ID09PSAnZXhwZXJ0JyA/IDAuNSA6IDAuNjU7XG4gICAgY29uc3QgbWluUGVyVW5pdCA9IE1hdGgubWF4KDIsIE1hdGguZmxvb3Ioc2l6ZSAqIHJhdGlvICogbWluRmFjdG9yKSk7XG4gICAgbGV0IGJsYW5rcyA9IDA7XG5cbiAgICBmb3IgKGNvbnN0IFtyLCBjXSBvZiBjb29yZHMpIHtcbiAgICAgIGlmIChibGFua3MgPj0gdGFyZ2V0QmxhbmtzKSBicmVhaztcbiAgICAgIGNvbnN0IGIgPSBNYXRoLmZsb29yKHIgLyBib3hSb3dzKSAqIHN0YWNrc1BlclJvdyArIE1hdGguZmxvb3IoYyAvIGJveENvbHMpO1xuICAgICAgaWYgKFxuICAgICAgICByb3dDbHVlc1tyXSA8PSBtaW5QZXJVbml0IHx8XG4gICAgICAgIGNvbENsdWVzW2NdIDw9IG1pblBlclVuaXQgfHxcbiAgICAgICAgYm94Q2x1ZXNbYl0gPD0gbWluUGVyVW5pdFxuICAgICAgKSB7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuICAgICAgZ2l2ZW5zW3JdW2NdID0gMDtcbiAgICAgIHJvd0NsdWVzW3JdLS07XG4gICAgICBjb2xDbHVlc1tjXS0tO1xuICAgICAgYm94Q2x1ZXNbYl0tLTtcbiAgICAgIGJsYW5rcysrO1xuICAgIH1cbiAgICBjb25zdCByYXRpbmcgPSBNYXRoLnJvdW5kKGJsYW5rcyAqIDIgKyBwcm9ncmVzcyAqIDUwKTtcbiAgICByZXR1cm4geyBnaXZlbnMsIHJhdGluZyB9O1xuICB9XG5cbiAgLy8gS2lsbGVyIGNhZ2VzIHByb3ZpZGUgc3Ryb25nIHN1bSBjb25zdHJhaW50czsgY2FydmUgZGlyZWN0bHkgdG8gdGFyZ2V0QmxhbmtzXG4gIGlmICh2YXJpYW50ID09PSAna2lsbGVyJykge1xuICAgIGNvbnN0IGdpdmVucyA9IGNsb25lR3JpZChzb2x1dGlvbik7XG4gICAgY29uc3QgY29vcmRzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtdO1xuICAgIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IHNpemU7IGMrKykgY29vcmRzLnB1c2goW3IsIGNdKTtcbiAgICB9XG4gICAgc2h1ZmZsZShjb29yZHMpO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgTWF0aC5taW4odGFyZ2V0QmxhbmtzLCBjb29yZHMubGVuZ3RoKTsgaSsrKSB7XG4gICAgICBjb25zdCBbciwgY10gPSBjb29yZHNbaV07XG4gICAgICBnaXZlbnNbcl1bY10gPSAwO1xuICAgIH1cbiAgICBjb25zdCByYXRpbmcgPSBNYXRoLnJvdW5kKHRhcmdldEJsYW5rcyAqIDQgKyAoZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyAxMjAgOiAwKSArIHByb2dyZXNzICogNDUpO1xuICAgIHJldHVybiB7IGdpdmVucywgcmF0aW5nIH07XG4gIH1cblxuICBjb25zdCBzb2x2ZXJCYXNlT3B0czogT21pdDxTb2x2ZXJPcHRpb25zLCAnbGltaXQnIHwgJ25vZGVCdWRnZXQnPiA9IHtcbiAgICBzaXplLFxuICAgIGJveFJvd3MsXG4gICAgYm94Q29scyxcbiAgICBkaWFnb25hbDogdmFyaWFudCA9PT0gJ2RpYWdvbmFsJyxcbiAgICB3aW5kb3c6IHZhcmlhbnQgPT09ICd3aW5kb3cnLFxuICAgIG5vbkNvbnNlY3V0aXZlOiB2YXJpYW50ID09PSAnbm9uY29uc2VjdXRpdmUnLFxuICAgIHJlZ2lvbk1hcDogZXh0cmEucmVnaW9uTWFwLFxuICAgIGNvbnNlY3V0aXZlSDogZXh0cmEuY29uc2VjdXRpdmVILFxuICAgIGNvbnNlY3V0aXZlVjogZXh0cmEuY29uc2VjdXRpdmVWLFxuICB9O1xuXG4gIGNvbnN0IG5vZGVCdWRnZXQgPVxuICAgIHNpemUgPT09IDlcbiAgICAgID8gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCdcbiAgICAgICAgPyA0MDAwXG4gICAgICAgIDogZGlmZmljdWx0eSA9PT0gJ2hhcmQnXG4gICAgICAgICAgPyAyNDAwXG4gICAgICAgICAgOiBkaWZmaWN1bHR5ID09PSAnbWVkaXVtJ1xuICAgICAgICAgICAgPyAxNjAwXG4gICAgICAgICAgICA6IDEyMDBcbiAgICAgIDogZGlmZmljdWx0eSA9PT0gJ2V4cGVydCdcbiAgICAgICAgPyAxNjAwXG4gICAgICAgIDogOTAwO1xuXG4gIC8vIFRhcmdldCBsb2dpY2FsIGRlZHVjdGlvbiByYXRpbmcgYmFuZHMgKHNjYWxlZCB0byA5eDksIHByb3BvcnRpb25hbGx5IHNjYWxlZCBmb3IgNHg0LzZ4NilcbiAgY29uc3Qgc2l6ZVNjYWxlID0gdG90YWxDZWxscyAvIDgxO1xuICBjb25zdCByYXRpbmdCYW5kczogUmVjb3JkPERpZmZpY3VsdHlJZCwgW251bWJlciwgbnVtYmVyXT4gPSB7XG4gICAgZWFzeTogWzc1ICogc2l6ZVNjYWxlLCAxMTggKiBzaXplU2NhbGVdLFxuICAgIG1lZGl1bTogWzEzMCAqIHNpemVTY2FsZSwgMjAwICogc2l6ZVNjYWxlXSxcbiAgICBoYXJkOiBbMjE1ICogc2l6ZVNjYWxlLCAzNDAgKiBzaXplU2NhbGVdLFxuICAgIGV4cGVydDogWzM4MCAqIHNpemVTY2FsZSwgNjgwICogc2l6ZVNjYWxlXSxcbiAgfTtcbiAgY29uc3QgW21pblJhdGluZywgbWF4UmF0aW5nXSA9IHJhdGluZ0JhbmRzW2RpZmZpY3VsdHldO1xuICBjb25zdCB0YXJnZXRSYXRpbmcgPSBtaW5SYXRpbmcgKyAobWF4UmF0aW5nIC0gbWluUmF0aW5nKSAqIHByb2dyZXNzO1xuXG4gIGNvbnN0IG1heEF0dGVtcHRzID1cbiAgICBkaWZmaWN1bHR5ID09PSAnZXhwZXJ0J1xuICAgICAgPyA2XG4gICAgICA6IGRpZmZpY3VsdHkgPT09ICdoYXJkJ1xuICAgICAgICA/IDNcbiAgICAgICAgOiBkaWZmaWN1bHR5ID09PSAnbWVkaXVtJ1xuICAgICAgICAgID8gMlxuICAgICAgICAgIDogMjtcbiAgY29uc3QgdGltZUJ1ZGdldE1zID0gZGlmZmljdWx0eSA9PT0gJ2V4cGVydCcgPyA5MCA6IGRpZmZpY3VsdHkgPT09ICdoYXJkJyA/IDQ1IDogMjU7XG4gIGNvbnN0IHQwID0gdHlwZW9mIHBlcmZvcm1hbmNlICE9PSAndW5kZWZpbmVkJyA/IHBlcmZvcm1hbmNlLm5vdygpIDogRGF0ZS5ub3coKTtcblxuICBsZXQgYmVzdEdpdmVuczogbnVtYmVyW11bXSB8IG51bGwgPSBudWxsO1xuICBsZXQgYmVzdE1ldHJpY3M6IERpZmZpY3VsdHlNZXRyaWNzIHwgbnVsbCA9IG51bGw7XG4gIGxldCBiZXN0U2NvcmUgPSAtSW5maW5pdHk7XG5cbiAgZm9yIChsZXQgYXR0ZW1wdCA9IDA7IGF0dGVtcHQgPCBtYXhBdHRlbXB0czsgYXR0ZW1wdCsrKSB7XG4gICAgaWYgKGF0dGVtcHQgPiAwKSB7XG4gICAgICBjb25zdCBlbGFwc2VkID0gKHR5cGVvZiBwZXJmb3JtYW5jZSAhPT0gJ3VuZGVmaW5lZCcgPyBwZXJmb3JtYW5jZS5ub3coKSA6IERhdGUubm93KCkpIC0gdDA7XG4gICAgICBpZiAoZWxhcHNlZCA+IHRpbWVCdWRnZXRNcykgYnJlYWs7XG4gICAgfVxuXG4gICAgY29uc3QgZ2l2ZW5zID0gY2xvbmVHcmlkKHNvbHV0aW9uKTtcbiAgICBjb25zdCBjb29yZHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCBzaXplOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgc2l6ZTsgYysrKSBjb29yZHMucHVzaChbciwgY10pO1xuICAgIH1cbiAgICBzaHVmZmxlKGNvb3Jkcyk7XG5cbiAgICBsZXQgYmxhbmtzID0gMDtcbiAgICBmb3IgKGNvbnN0IFtyLCBjXSBvZiBjb29yZHMpIHtcbiAgICAgIGlmIChibGFua3MgPj0gdGFyZ2V0QmxhbmtzKSBicmVhaztcbiAgICAgIGNvbnN0IGJhY2t1cCA9IGdpdmVuc1tyXVtjXTtcbiAgICAgIGdpdmVuc1tyXVtjXSA9IDA7XG5cbiAgICAgIGNvbnN0IGNvdW50ID0gY291bnRTb2x1dGlvbnNCb3VuZGVkKGNsb25lR3JpZChnaXZlbnMpLCB7XG4gICAgICAgIC4uLnNvbHZlckJhc2VPcHRzLFxuICAgICAgICBsaW1pdDogMixcbiAgICAgICAgbm9kZUJ1ZGdldCxcbiAgICAgIH0pO1xuICAgICAgaWYgKGNvdW50ID09PSAxKSB7XG4gICAgICAgIGJsYW5rcysrO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgZ2l2ZW5zW3JdW2NdID0gYmFja3VwO1xuICAgICAgfVxuICAgIH1cblxuICAgIGNvbnN0IG1ldHJpY3MgPSByYXRlQm9hcmREaWZmaWN1bHR5KGdpdmVucywgc29sdmVyQmFzZU9wdHMpO1xuXG4gICAgLy8gU2NvcmUgY2FuZGlkYXRlIHF1YWxpdHkgZm9yIHRoZSByZXF1ZXN0ZWQgZGlmZmljdWx0eSAmIHN0YWdlXG4gICAgbGV0IGNhbmRpZGF0ZVNjb3JlOiBudW1iZXI7XG4gICAgaWYgKGRpZmZpY3VsdHkgPT09ICdleHBlcnQnKSB7XG4gICAgICAvLyBFeHBlcnQ6IHByaW9yaXRpemUgZ2VudWluZWx5IGhhcmQgcHV6emxlcyAodW5zb2x2ZWRBZnRlclNpbmdsZXMgPiAwKSBhbmQgaGlnaCBkZWR1Y3Rpb24gcmF0aW5nXG4gICAgICAvLyBtYXRjaGluZyBvciBleGNlZWRpbmcgdGhlIHN0YWdlIHRhcmdldC5cbiAgICAgIGNvbnN0IGFkdmFuY2VkQm9udXMgPSBtZXRyaWNzLnVuc29sdmVkQWZ0ZXJTaW5nbGVzID4gMCA/IDUwMCA6IDA7XG4gICAgICBjb25zdCBibGFua1Njb3JlID0gbWV0cmljcy5ibGFua3MgKiAxMjtcbiAgICAgIGNvbnN0IHJhdGluZ0ZpdCA9IC1NYXRoLmFicyhtZXRyaWNzLnJhdGluZyAtIHRhcmdldFJhdGluZykgKiAwLjYgKyBNYXRoLm1pbihtZXRyaWNzLnJhdGluZywgbWF4UmF0aW5nICogMS40KSAqIDAuNTtcbiAgICAgIGNhbmRpZGF0ZVNjb3JlID0gYWR2YW5jZWRCb251cyArIGJsYW5rU2NvcmUgKyByYXRpbmdGaXQ7XG4gICAgfSBlbHNlIHtcbiAgICAgIC8vIEVhc3kgLyBNZWRpdW0gLyBIYXJkOiBzdGF5IHRpZ2h0bHkgaW5zaWRlIHRoZSBsZXZlbCdzIGJhbmQgYW5kIHRyYWNrIHRhcmdldFJhdGluZyBmb3IgdGhpcyBzdGFnZVxuICAgICAgY29uc3QgYmFuZFBlbmFsdHkgPVxuICAgICAgICBtZXRyaWNzLnJhdGluZyA8IG1pblJhdGluZyAqIDAuODVcbiAgICAgICAgICA/IChtaW5SYXRpbmcgKiAwLjg1IC0gbWV0cmljcy5yYXRpbmcpICogMlxuICAgICAgICAgIDogbWV0cmljcy5yYXRpbmcgPiBtYXhSYXRpbmcgKiAxLjE1XG4gICAgICAgICAgICA/IChtZXRyaWNzLnJhdGluZyAtIG1heFJhdGluZyAqIDEuMTUpICogMi41XG4gICAgICAgICAgICA6IDA7XG4gICAgICBjb25zdCBibGFua0RpZmYgPSBNYXRoLmFicyhtZXRyaWNzLmJsYW5rcyAtIHRhcmdldEJsYW5rcykgKiAxMDtcbiAgICAgIGNvbnN0IHJhdGluZ0RpZmYgPSBNYXRoLmFicyhtZXRyaWNzLnJhdGluZyAtIHRhcmdldFJhdGluZyk7XG4gICAgICBjYW5kaWRhdGVTY29yZSA9IC1iYW5kUGVuYWx0eSAtIGJsYW5rRGlmZiAtIHJhdGluZ0RpZmY7XG4gICAgfVxuXG4gICAgaWYgKGNhbmRpZGF0ZVNjb3JlID4gYmVzdFNjb3JlKSB7XG4gICAgICBiZXN0U2NvcmUgPSBjYW5kaWRhdGVTY29yZTtcbiAgICAgIGJlc3RHaXZlbnMgPSBnaXZlbnM7XG4gICAgICBiZXN0TWV0cmljcyA9IG1ldHJpY3M7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBnaXZlbnM6IGJlc3RHaXZlbnMgPz8gY2xvbmVHcmlkKHNvbHV0aW9uKSxcbiAgICByYXRpbmc6IGJlc3RNZXRyaWNzPy5yYXRpbmcgPz8gTWF0aC5yb3VuZCh0YXJnZXRSYXRpbmcpLFxuICB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2VuZXJhdGVQdXp6bGUoXG4gIHZhcmlhbnQ6IFZhcmlhbnRJZCxcbiAgcmVxdWVzdGVkU2l6ZTogR3JpZFNpemUsXG4gIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZCxcbiAgc3RhZ2UgPSAxXG4pOiBQdXp6bGVEYXRhIHtcbiAgY29uc3Qgc2FmZVN0YWdlID0gTWF0aC5tYXgoMSwgTWF0aC5mbG9vcihzdGFnZSkpO1xuICBpZiAodmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgcmV0dXJuIGdlbmVyYXRlU2FtdXJhaVB1enpsZShkaWZmaWN1bHR5LCBzYWZlU3RhZ2UpO1xuICB9XG4gIGlmICh2YXJpYW50ID09PSAnY3ViZW5ldCcpIHtcbiAgICByZXR1cm4gZ2VuZXJhdGVDdWJlTmV0UHV6emxlKGRpZmZpY3VsdHksIHNhZmVTdGFnZSk7XG4gIH1cblxuICBjb25zdCBzaXplOiBHcmlkU2l6ZSA9XG4gICAgdmFyaWFudCA9PT0gJ2NsYXNzaWMnXG4gICAgICA/IHJlcXVlc3RlZFNpemVcbiAgICAgIDogdmFyaWFudCA9PT0gJ3NreXNjcmFwZXInXG4gICAgICAgID8gNlxuICAgICAgICA6IDk7XG4gIGNvbnN0IHNpemVDZmcgPSBnZXRHcmlkU2l6ZUNvbmZpZyhzaXplKTtcbiAgY29uc3QgeyBib3hSb3dzLCBib3hDb2xzIH0gPSBzaXplQ2ZnO1xuXG4gIGxldCBzb2x1dGlvbjogbnVtYmVyW11bXTtcbiAgbGV0IHJlZ2lvbk1hcDogbnVtYmVyW11bXSB8IHVuZGVmaW5lZDtcbiAgbGV0IGNvbnNlY3V0aXZlSDogYm9vbGVhbltdW10gfCB1bmRlZmluZWQ7XG4gIGxldCBjb25zZWN1dGl2ZVY6IGJvb2xlYW5bXVtdIHwgdW5kZWZpbmVkO1xuXG4gIGlmICh2YXJpYW50ID09PSAnZGlhZ29uYWwnKSB7XG4gICAgc29sdXRpb24gPSBnZW5lcmF0ZURpYWdvbmFsOXg5U29sdXRpb24oKTtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnd2luZG93Jykge1xuICAgIHNvbHV0aW9uID0gZ2VuZXJhdGVXaW5kb3c5eDlTb2x1dGlvbigpO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdub25jb25zZWN1dGl2ZScpIHtcbiAgICBzb2x1dGlvbiA9IGdlbmVyYXRlTm9uQ29uc2VjdXRpdmU5eDlTb2x1dGlvbigpO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdqaWdzYXcnKSB7XG4gICAgY29uc3QgcmVzID0gZ2VuZXJhdGVKaWdzYXc5eDkoKTtcbiAgICByZWdpb25NYXAgPSByZXMucmVnaW9uTWFwO1xuICAgIHNvbHV0aW9uID0gcmVzLnNvbHV0aW9uO1xuICB9IGVsc2Uge1xuICAgIHNvbHV0aW9uID0gZ2VuZXJhdGVCYXNlTGF0aW5Cb3hTb2x1dGlvbihzaXplLCBib3hSb3dzLCBib3hDb2xzKTtcbiAgfVxuXG4gIGlmICh2YXJpYW50ID09PSAnY29uc2VjdXRpdmUnKSB7XG4gICAgY29uc3QgbWFya2VycyA9IGJ1aWxkQ29uc2VjdXRpdmVNYXJrZXJzKHNvbHV0aW9uKTtcbiAgICBjb25zZWN1dGl2ZUggPSBtYXJrZXJzLmNvbnNlY3V0aXZlSDtcbiAgICBjb25zZWN1dGl2ZVYgPSBtYXJrZXJzLmNvbnNlY3V0aXZlVjtcbiAgfVxuXG4gIGNvbnN0IHsgZ2l2ZW5zLCByYXRpbmcgfSA9IGNhcnZlQ2x1ZXMoXG4gICAgc29sdXRpb24sXG4gICAgc2l6ZSxcbiAgICBib3hSb3dzLFxuICAgIGJveENvbHMsXG4gICAgdmFyaWFudCxcbiAgICBkaWZmaWN1bHR5LFxuICAgIHNhZmVTdGFnZSxcbiAgICB7IHJlZ2lvbk1hcCwgY29uc2VjdXRpdmVILCBjb25zZWN1dGl2ZVYgfVxuICApO1xuXG4gIGxldCB0b3RhbEJsYW5rcyA9IDA7XG4gIGZvciAobGV0IHIgPSAwOyByIDwgc2l6ZTsgcisrKSB7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCBzaXplOyBjKyspIHtcbiAgICAgIGlmIChnaXZlbnNbcl1bY10gPT09IDApIHRvdGFsQmxhbmtzKys7XG4gICAgfVxuICB9XG5cbiAgY29uc3QgcHV6emxlOiBQdXp6bGVEYXRhID0ge1xuICAgIHZhcmlhbnQsXG4gICAgc2l6ZSxcbiAgICByb3dzOiBzaXplLFxuICAgIGNvbHM6IHNpemUsXG4gICAgbWF4RGlnaXQ6IHNpemUsXG4gICAgYm94Um93cyxcbiAgICBib3hDb2xzLFxuICAgIGRpZmZpY3VsdHksXG4gICAgc29sdXRpb24sXG4gICAgZ2l2ZW5zLFxuICAgIHRvdGFsQmxhbmtzLFxuICAgIHN0YWdlOiBzYWZlU3RhZ2UsXG4gICAgZGlmZmljdWx0eVJhdGluZzogcmF0aW5nLFxuICB9O1xuXG4gIGlmICh2YXJpYW50ID09PSAnb2RkZXZlbicpIHtcbiAgICBwdXp6bGUub2RkRXZlbk1hcCA9IGdlbmVyYXRlT2RkRXZlbk1hcChzb2x1dGlvbiwgZ2l2ZW5zLCBkaWZmaWN1bHR5LCBzYWZlU3RhZ2UpO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdraWxsZXInKSB7XG4gICAgcHV6emxlLmNhZ2VzID0gZ2VuZXJhdGVLaWxsZXJDYWdlcyhzb2x1dGlvbiwgZGlmZmljdWx0eSwgc2FmZVN0YWdlKTtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnamlnc2F3JyAmJiByZWdpb25NYXApIHtcbiAgICBwdXp6bGUucmVnaW9uTWFwID0gcmVnaW9uTWFwO1xuICB9IGVsc2UgaWYgKHZhcmlhbnQgPT09ICdjb25zZWN1dGl2ZScgJiYgY29uc2VjdXRpdmVIICYmIGNvbnNlY3V0aXZlVikge1xuICAgIHB1enpsZS5jb25zZWN1dGl2ZUggPSBjb25zZWN1dGl2ZUg7XG4gICAgcHV6emxlLmNvbnNlY3V0aXZlViA9IGNvbnNlY3V0aXZlVjtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnc2t5c2NyYXBlcicpIHtcbiAgICBwdXp6bGUuc2t5c2NyYXBlcnMgPSBidWlsZFNreXNjcmFwZXJDbHVlcyhzb2x1dGlvbiwgZGlmZmljdWx0eSwgc2FmZVN0YWdlKTtcbiAgfSBlbHNlIGlmICh2YXJpYW50ID09PSAnYXJyb3cnKSB7XG4gICAgcHV6emxlLmFycm93cyA9IGdlbmVyYXRlQXJyb3dDbHVlcyhzb2x1dGlvbik7XG4gIH1cblxuICByZXR1cm4gcHV6emxlO1xufVxuIiwgImltcG9ydCB7IFN1ZG9rdUF1ZGlvIH0gZnJvbSAnLi9hdWRpbyc7XG5pbXBvcnQgeyBCb2FyZENhbnZhcyB9IGZyb20gJy4vYm9hcmRDYW52YXMnO1xuaW1wb3J0IHtcbiAgZm9ybWF0QXV0b1NhdmVkLFxuICBmb3JtYXRTdGFnZSxcbiAgZm9ybWF0U3RhZ2VDb21wYWN0LFxuICBmb3JtYXRWYXJpYW50TW9kZVRhZyxcbiAgZ2V0QnVuZGxlLFxufSBmcm9tICcuL2kxOG4nO1xuaW1wb3J0IHtcbiAgREVGQVVMVF9TRVRUSU5HUyxcbiAgRGlmZmljdWx0eVByb2dyZXNzaW9uLFxuICBhZGRMZWFkZXJib2FyZEVudHJ5LFxuICBjb21wdXRlQ29tcGxldGlvblNjb3JlLFxuICBsb2FkQmVzdFNjb3JlLFxuICBsb2FkTGVhZGVyYm9hcmQsXG4gIGxvYWROaWNrbmFtZSxcbiAgbG9hZFByb2dyZXNzaW9uLFxuICBsb2FkU2V0dGluZ3MsXG4gIG1ha2VQcm9ncmVzc2lvbktleSxcbiAgcmVhZENhY2hlZExhbmd1YWdlLFxuICByZWFkQ2FjaGVkTmlja25hbWUsXG4gIHJlYWRDYWNoZWRQcm9ncmVzc2lvbixcbiAgc2FuaXRpemVOaWNrbmFtZSxcbiAgc2F2ZU5pY2tuYW1lLFxuICBzYXZlUHJvZ3Jlc3Npb24sXG4gIHNhdmVTZXR0aW5ncyxcbn0gZnJvbSAnLi9zdG9yYWdlJztcbmltcG9ydCB7IGdlbmVyYXRlUHV6emxlIH0gZnJvbSAnLi9zdWRva3UvZ2VuZXJhdG9yJztcbmltcG9ydCB7XG4gIENVQkVfRkFDRVMsXG4gIFNBTVVSQUlfU1VCR1JJRFMsXG4gIFdJTkRPV19CT1hFUyxcbiAgZ2V0UGVlcnMsXG4gIGdldFdpbmRvd0luZGV4LFxuICBpc0FjdGl2ZUNlbGwsXG59IGZyb20gJy4vc3Vkb2t1L3J1bGVzJztcbmltcG9ydCB7XG4gIERJRkZJQ1VMVElFUyxcbiAgRGlmZmljdWx0eUlkLFxuICBHUklEX1NJWkVTLFxuICBHYW1lU2V0dGluZ3MsXG4gIEdyaWRTaXplLFxuICBMYW5ndWFnZSxcbiAgTGVhZGVyYm9hcmRFbnRyeSxcbiAgTW92ZVJlY29yZCxcbiAgUHV6emxlRGF0YSxcbiAgU2NvcmVCcmVha2Rvd24sXG4gIFNjcmVlbklkLFxuICBWQVJJQU5UUyxcbiAgVmFyaWFudElkLFxuICBkaWdpdFRvU3ltYm9sLFxuICBmb3JtYXRUaW1lLFxuICBnZXREaWZmaWN1bHR5Q29uZmlnLFxuICBnZXRWYXJpYW50Q29uZmlnLFxufSBmcm9tICcuL3R5cGVzJztcblxuZnVuY3Rpb24gYnlJZDxUIGV4dGVuZHMgSFRNTEVsZW1lbnQ+KGlkOiBzdHJpbmcpOiBUIHtcbiAgY29uc3QgZWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZChpZCk7XG4gIGlmICghZWwpIHRocm93IG5ldyBFcnJvcihgTWlzc2luZyBlbGVtZW50ICMke2lkfWApO1xuICByZXR1cm4gZWwgYXMgVDtcbn1cblxuY2xhc3MgU3Vkb2t1QXBwIHtcbiAgcHJpdmF0ZSBhdWRpbyA9IG5ldyBTdWRva3VBdWRpbygpO1xuICBwcml2YXRlIGJvYXJkQ2FudmFzOiBCb2FyZENhbnZhcztcblxuICAvLyBQZXJzaXN0ZW50IHN0YXRlXG4gIHByaXZhdGUgc2V0dGluZ3M6IEdhbWVTZXR0aW5ncyA9IHtcbiAgICAuLi5ERUZBVUxUX1NFVFRJTkdTLFxuICAgIGxhbmd1YWdlOiByZWFkQ2FjaGVkTGFuZ3VhZ2UoKSxcbiAgfTtcbiAgcHJpdmF0ZSBsZWFkZXJib2FyZDogTGVhZGVyYm9hcmRFbnRyeVtdID0gW107XG4gIHByaXZhdGUgYmVzdFNjb3JlID0gMDtcbiAgcHJpdmF0ZSBuaWNrbmFtZSA9IHJlYWRDYWNoZWROaWNrbmFtZSgpO1xuICBwcml2YXRlIHByb2dyZXNzaW9uOiBEaWZmaWN1bHR5UHJvZ3Jlc3Npb24gPSByZWFkQ2FjaGVkUHJvZ3Jlc3Npb24oKTtcblxuICAvLyBOYXZpZ2F0aW9uIHN0YXRlXG4gIHByaXZhdGUgY3VycmVudFNjcmVlbjogU2NyZWVuSWQgPSAndGl0bGUnO1xuICBwcml2YXRlIHByZXZpb3VzU2NyZWVuOiBTY3JlZW5JZCA9ICd0aXRsZSc7XG4gIHByaXZhdGUgc2VsZWN0ZWRWYXJpYW50OiBWYXJpYW50SWQgPSAnY2xhc3NpYyc7XG4gIHByaXZhdGUgc2VsZWN0ZWRTaXplOiBHcmlkU2l6ZSA9IDk7XG4gIHByaXZhdGUgc2VsZWN0ZWREaWZmaWN1bHR5OiBEaWZmaWN1bHR5SWQgPSAnZWFzeSc7XG5cbiAgLy8gTGVhZGVyYm9hcmQgZmlsdGVyc1xuICBwcml2YXRlIGxiRmlsdGVyVmFyaWFudDogVmFyaWFudElkIHwgJ2FsbCcgPSAnYWxsJztcbiAgcHJpdmF0ZSBsYkZpbHRlckRpZmY6IERpZmZpY3VsdHlJZCB8ICdhbGwnID0gJ2FsbCc7XG5cbiAgLy8gQWN0aXZlIHB1enpsZSBzdGF0ZVxuICBwcml2YXRlIHB1enpsZTogUHV6emxlRGF0YSB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIHZhbHVlczogbnVtYmVyW11bXSA9IFtdO1xuICBwcml2YXRlIG5vdGVzOiBTZXQ8bnVtYmVyPltdW10gPSBbXTtcbiAgcHJpdmF0ZSB3cm9uZ01hc2s6IGJvb2xlYW5bXVtdID0gW107XG4gIHByaXZhdGUgaGlzdG9yeTogTW92ZVJlY29yZFtdID0gW107XG4gIHByaXZhdGUgc2VsZWN0ZWRSb3cgPSAwO1xuICBwcml2YXRlIHNlbGVjdGVkQ29sID0gMDtcbiAgcHJpdmF0ZSBub3Rlc01vZGUgPSBmYWxzZTtcbiAgcHJpdmF0ZSBoaW50c0xlZnQgPSAzO1xuICBwcml2YXRlIGhpbnRzVXNlZCA9IDA7XG4gIHByaXZhdGUgbWlzdGFrZXMgPSAwO1xuICBwcml2YXRlIG1heE1pc3Rha2VzID0gMztcbiAgcHJpdmF0ZSBsaXZlU2NvcmUgPSAwO1xuICBwcml2YXRlIGZpbmFsQnJlYWtkb3duOiBTY29yZUJyZWFrZG93biB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIHNjb3JlU2F2ZWRGb3JSdW4gPSBmYWxzZTtcbiAgcHJpdmF0ZSBsYXN0U2F2ZVdhc05ld1JlY29yZCA9IHRydWU7XG4gIHByaXZhdGUgZWxhcHNlZFNlY29uZHMgPSAwO1xuICBwcml2YXRlIGZpbGxlZENvdW50ID0gMDtcbiAgcHJpdmF0ZSBwYXVzZWQgPSBmYWxzZTtcbiAgcHJpdmF0ZSB3b24gPSBmYWxzZTtcbiAgcHJpdmF0ZSBnYW1lT3ZlciA9IGZhbHNlO1xuICBwcml2YXRlIGNvbXBsZXRlZFVuaXRzID0gbmV3IFNldDxzdHJpbmc+KCk7XG5cbiAgLy8gTG9vcCAmIERPTSByZWZzXG4gIHByaXZhdGUgbGFzdFRzID0gMDtcbiAgcHJpdmF0ZSByYWZJZCA9IDA7XG4gIHByaXZhdGUgZ2FtZXBhZENvb2xkb3duID0gMDtcblxuICBwcml2YXRlIHNjcmVlbnM6IFJlY29yZDxTY3JlZW5JZCwgSFRNTEVsZW1lbnQ+O1xuICBwcml2YXRlIG1vZGFsUGF1c2U6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIG1vZGFsU2V0dGluZ3M6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIG1vZGFsUmVzdWx0OiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBib2FyZFdyYXA6IEhUTUxFbGVtZW50O1xuXG4gIGNvbnN0cnVjdG9yKCkge1xuICAgIHRoaXMuc2NyZWVucyA9IHtcbiAgICAgIHRpdGxlOiBieUlkKCdzY3JlZW4tdGl0bGUnKSxcbiAgICAgIHNpemU6IGJ5SWQoJ3NjcmVlbi1zaXplJyksXG4gICAgICBkaWZmaWN1bHR5OiBieUlkKCdzY3JlZW4tZGlmZmljdWx0eScpLFxuICAgICAgcGxheWluZzogYnlJZCgnc2NyZWVuLXBsYXlpbmcnKSxcbiAgICAgIGdhbWVvdmVyOiBieUlkKCdzY3JlZW4tcGxheWluZycpLFxuICAgICAgbGVhZGVyYm9hcmQ6IGJ5SWQoJ3NjcmVlbi1sZWFkZXJib2FyZCcpLFxuICAgIH07XG4gICAgdGhpcy5tb2RhbFBhdXNlID0gYnlJZCgnbW9kYWwtcGF1c2UnKTtcbiAgICB0aGlzLm1vZGFsU2V0dGluZ3MgPSBieUlkKCdtb2RhbC1zZXR0aW5ncycpO1xuICAgIHRoaXMubW9kYWxSZXN1bHQgPSBieUlkKCdtb2RhbC1yZXN1bHQnKTtcbiAgICB0aGlzLmJvYXJkV3JhcCA9IGJ5SWQoJ2JvYXJkLXdyYXAnKTtcblxuICAgIGNvbnN0IGNhbnZhcyA9IGJ5SWQ8SFRNTENhbnZhc0VsZW1lbnQ+KCdzdWRva3UtY2FudmFzJyk7XG4gICAgdGhpcy5ib2FyZENhbnZhcyA9IG5ldyBCb2FyZENhbnZhcyhcbiAgICAgIGNhbnZhcyxcbiAgICAgIChyLCBjKSA9PiB0aGlzLnNlbGVjdENlbGwociwgYyksXG4gICAgICAoeikgPT4gdGhpcy5zeW5jWm9vbUxhYmVsKHopXG4gICAgKTtcblxuICAgIHRoaXMuYXBwbHlMYW5ndWFnZSgpO1xuICAgIHRoaXMuYmluZEV2ZW50cygpO1xuICAgIHRoaXMucmVnaXN0ZXJXaW5kb3dIYW5kbGUoKTtcblxuICAgIHZvaWQgdGhpcy5oeWRyYXRlKCk7XG4gICAgdGhpcy5zdGFydExvb3AoKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgaHlkcmF0ZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCBbc2V0dGluZ3MsIGxiLCBiZXN0LCBuaWNrLCBwcm9nXSA9IGF3YWl0IFByb21pc2UuYWxsKFtcbiAgICAgIGxvYWRTZXR0aW5ncygpLFxuICAgICAgbG9hZExlYWRlcmJvYXJkKCksXG4gICAgICBsb2FkQmVzdFNjb3JlKCksXG4gICAgICBsb2FkTmlja25hbWUoKSxcbiAgICAgIGxvYWRQcm9ncmVzc2lvbigpLFxuICAgIF0pO1xuICAgIHRoaXMuc2V0dGluZ3MgPSBzZXR0aW5ncztcbiAgICB0aGlzLmxlYWRlcmJvYXJkID0gbGI7XG4gICAgdGhpcy5iZXN0U2NvcmUgPSBiZXN0O1xuICAgIHRoaXMubmlja25hbWUgPSBuaWNrO1xuICAgIGZvciAoY29uc3QgW2ssIHZdIG9mIE9iamVjdC5lbnRyaWVzKHByb2cpKSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uW2tdID0gTWF0aC5tYXgodGhpcy5wcm9ncmVzc2lvbltrXSA/PyAwLCB2KTtcbiAgICB9XG5cbiAgICB0aGlzLmF1ZGlvLmFwcGx5U2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgdGhpcy5hcHBseUxhbmd1YWdlKCk7XG4gICAgdGhpcy5zeW5jU2V0dGluZ3NVSSgpO1xuICAgIHRoaXMuc3luY0hvbWVCZXN0KCk7XG4gICAgdGhpcy5yZW5kZXJMZWFkZXJib2FyZCgpO1xuICB9XG5cbiAgcHVibGljIHNldExhbmd1YWdlKGxhbmc6IExhbmd1YWdlKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UgPT09IGxhbmcpIHJldHVybjtcbiAgICB0aGlzLnNldHRpbmdzLmxhbmd1YWdlID0gbGFuZztcbiAgICB2b2lkIHNhdmVTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICB0aGlzLmFwcGx5TGFuZ3VhZ2UoKTtcbiAgICB0aGlzLnN5bmNTZXR0aW5nc1VJKCk7XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgdG9nZ2xlTGFuZ3VhZ2UoKTogdm9pZCB7XG4gICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgdGhpcy5zZXRMYW5ndWFnZSh0aGlzLnNldHRpbmdzLmxhbmd1YWdlID09PSAnZW4nID8gJ3poJyA6ICdlbicpO1xuICB9XG5cbiAgcHJpdmF0ZSBhcHBseUxhbmd1YWdlKCk6IHZvaWQge1xuICAgIGNvbnN0IGxhbmcgPSB0aGlzLnNldHRpbmdzLmxhbmd1YWdlO1xuICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUobGFuZyk7XG4gICAgZG9jdW1lbnQuZG9jdW1lbnRFbGVtZW50LmxhbmcgPSBsYW5nID09PSAnemgnID8gJ3poLUNOJyA6ICdlbic7XG4gICAgZG9jdW1lbnQudGl0bGUgPSBiLmFwcFRpdGxlO1xuXG4gICAgLy8gSG9tZSBoZWFkZXIgJiBiYW5uZXJcbiAgICBieUlkKCdicmFuZC10aXRsZScpLnRleHRDb250ZW50ID0gYi5hcHBUaXRsZTtcbiAgICBieUlkKCdicmFuZC1zdWInKS50ZXh0Q29udGVudCA9IGIuYXBwU3VidGl0bGU7XG4gICAgYnlJZCgnYnRuLWhvbWUtbGItbGFiZWwnKS50ZXh0Q29udGVudCA9IGIubGVhZGVyYm9hcmQ7XG4gICAgYnlJZCgnYnRuLWhvbWUtc291bmQnKS50aXRsZSA9IGIudG9nZ2xlU291bmQ7XG4gICAgYnlJZCgnYnRuLWhvbWUtc2V0dGluZ3MnKS50aXRsZSA9IGIuc2V0dGluZ3M7XG4gICAgYnlJZCgnYnRuLWhvbWUtc2V0dGluZ3MnKS5zZXRBdHRyaWJ1dGUoJ2FyaWEtbGFiZWwnLCBiLnNldHRpbmdzKTtcbiAgICBieUlkKCdidG4taG9tZS1sYW5nJykudGV4dENvbnRlbnQgPSBsYW5nID09PSAnZW4nID8gJ1x1NEUyRFx1NjU4NycgOiAnRU4nO1xuICAgIGJ5SWQoJ2J0bi1wbGF5LWxhbmcnKS50ZXh0Q29udGVudCA9IGxhbmcgPT09ICdlbicgPyAnXHU0RTJEXHU2NTg3JyA6ICdFTic7XG4gICAgYnlJZCgncXVpY2stYmFkZ2UnKS50ZXh0Q29udGVudCA9IGIuZmVhdHVyZWRNb2RlO1xuICAgIGJ5SWQoJ3F1aWNrLWRlc2MnKS50ZXh0Q29udGVudCA9IGIuZmVhdHVyZWREZXNjO1xuICAgIGJ5SWQoJ2J0bi1xdWljay1wbGF5JykudGV4dENvbnRlbnQgPSBiLnN0YXJ0R2FtZTtcbiAgICBieUlkKCd2YXJpYW50LWhlYWRpbmcnKS50ZXh0Q29udGVudCA9IGIuc2VsZWN0VmFyaWFudEhlYWRpbmc7XG4gICAgdGhpcy5zeW5jSG9tZUJlc3QoKTtcblxuICAgIC8vIFNpemUgJiBEaWZmaWN1bHR5IHNjcmVlbnNcbiAgICBieUlkKCdzaXplLWJhY2stbGFiZWwnKS50ZXh0Q29udGVudCA9IGIudmFyaWFudHNCYWNrO1xuICAgIGJ5SWQoJ3NpemUtc3RlcC1waWxsJykudGV4dENvbnRlbnQgPSBiLnN0ZXAyb2YzO1xuICAgIGJ5SWQoJ3NpemUtdGl0bGUnKS50ZXh0Q29udGVudCA9IGIuc2VsZWN0R3JpZFNpemU7XG4gICAgYnlJZCgnc2l6ZS1kZXNjJykudGV4dENvbnRlbnQgPSBiLnNlbGVjdEdyaWRTaXplRGVzYztcbiAgICBieUlkKCdkaWZmLXRpdGxlJykudGV4dENvbnRlbnQgPSBiLnNlbGVjdERpZmZpY3VsdHk7XG5cbiAgICAvLyBHYW1lcGxheSBIVUQgJiBUb29sYmFyXG4gICAgYnlJZCgnbGJsLWJlc3QnKS50ZXh0Q29udGVudCA9IGIuYmVzdDtcbiAgICBieUlkKCdsYmwtc2NvcmUnKS50ZXh0Q29udGVudCA9IGIuc2NvcmU7XG4gICAgYnlJZCgnbGJsLW1pc3Rha2VzJykudGV4dENvbnRlbnQgPSBiLm1pc3Rha2VzO1xuICAgIGJ5SWQoJ2xibC11bmRvJykudGV4dENvbnRlbnQgPSBiLnVuZG87XG4gICAgYnlJZCgnbGJsLWVyYXNlJykudGV4dENvbnRlbnQgPSBiLmVyYXNlO1xuICAgIGJ5SWQoJ2xibC1ub3RlcycpLnRleHRDb250ZW50ID0gYi5ub3RlcztcbiAgICBieUlkKCdsYmwtaGludCcpLnRleHRDb250ZW50ID0gYi5oaW50O1xuICAgIGJ5SWQoJ2J0bi16b29tLWZpdCcpLnRleHRDb250ZW50ID0gYi56b29tRml0O1xuICAgIHRoaXMuc3luY05vdGVzQnV0dG9uKCk7XG5cbiAgICAvLyBMZWFkZXJib2FyZCBzY3JlZW5cbiAgICBieUlkKCdsYi1iYWNrLWxhYmVsJykudGV4dENvbnRlbnQgPSBiLmJhY2s7XG4gICAgYnlJZCgnbGItYXJlbmEtcGlsbCcpLnRleHRDb250ZW50ID0gYi5sb2NhbEFyZW5hO1xuICAgIGJ5SWQoJ2xiLXRpdGxlJykudGV4dENvbnRlbnQgPSBiLmxlYWRlcmJvYXJkO1xuICAgIGJ5SWQoJ2xiLXN1YnRpdGxlJykudGV4dENvbnRlbnQgPSBiLmxiU3VidGl0bGU7XG5cbiAgICAvLyBQYXVzZSBtb2RhbFxuICAgIGJ5SWQoJ3BhdXNlLXRpdGxlJykudGV4dENvbnRlbnQgPSBiLmdhbWVQYXVzZWQ7XG4gICAgYnlJZCgnYnRuLXBhdXNlLXJlc3VtZScpLnRleHRDb250ZW50ID0gYi5yZXN1bWU7XG4gICAgYnlJZCgnYnRuLXBhdXNlLXJlc3RhcnQnKS50ZXh0Q29udGVudCA9IGIucmVzdGFydFB1enpsZTtcbiAgICBieUlkKCdidG4tcGF1c2UtbWVudScpLnRleHRDb250ZW50ID0gYi5jaGFuZ2VNb2RlO1xuXG4gICAgLy8gU2V0dGluZ3MgbW9kYWxcbiAgICBieUlkKCdzZXR0aW5ncy10aXRsZScpLnRleHRDb250ZW50ID0gYi5zZXR0aW5ncztcbiAgICBieUlkKCdsYmwtc2V0LXBsYXllci1uYW1lJykudGV4dENvbnRlbnQgPSBiLnBsYXllck5hbWVMYWJlbDtcbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCdpbnB1dC1wbGF5ZXItbmFtZScpLnBsYWNlaG9sZGVyID0gYi5wbGF5ZXJOYW1lUGxhY2Vob2xkZXI7XG4gICAgYnlJZCgnbGJsLXNldC1sYW5nJykudGV4dENvbnRlbnQgPSBiLmxhbmd1YWdlTGFiZWw7XG4gICAgYnlJZCgnbGJsLXNldC1tdXNpYycpLnRleHRDb250ZW50ID0gYi5iZ011c2ljO1xuICAgIGJ5SWQoJ2xibC1zZXQtc2Z4JykudGV4dENvbnRlbnQgPSBiLnNmeDtcbiAgICBieUlkKCdsYmwtc2V0LWF1dG9jbGVhcicpLnRleHRDb250ZW50ID0gYi5hdXRvQ2xlYXJOb3RlcztcbiAgICBieUlkKCdsYmwtc2V0LWhpZ2hsaWdodCcpLnRleHRDb250ZW50ID0gYi5oaWdobGlnaHRTYW1lO1xuICAgIGJ5SWQoJ2J0bi1zZXR0aW5ncy1kb25lJykudGV4dENvbnRlbnQgPSBiLmRvbmU7XG4gICAgYnlJZCgnYnRuLWxhbmctZW4nKS5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCBsYW5nID09PSAnZW4nKTtcbiAgICBieUlkKCdidG4tbGFuZy16aCcpLmNsYXNzTGlzdC50b2dnbGUoJ2FjdGl2ZScsIGxhbmcgPT09ICd6aCcpO1xuXG4gICAgLy8gUmVzdWx0IG1vZGFsIHN0YXRpYyBjb250cm9sc1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtY29udGludWUnKS50ZXh0Q29udGVudCA9IGIuc2Vjb25kQ2hhbmNlO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtYWdhaW4nKS50ZXh0Q29udGVudCA9IGIubmV3UHV6emxlO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtbGInKS50ZXh0Q29udGVudCA9IGIudmlld0xlYWRlcmJvYXJkO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtbWVudScpLnRleHRDb250ZW50ID0gYi5tYWluTWVudTtcblxuICAgIC8vIFJlYnVpbGQgZHluYW1pYyBtZW51cyAmIHZpZXdzXG4gICAgdGhpcy5idWlsZFN0YXRpY01lbnVzKCk7XG4gICAgdGhpcy51cGRhdGVEaWZmaWN1bHR5SGVhZGVyKCk7XG4gICAgdGhpcy5yZW5kZXJMZWFkZXJib2FyZCgpO1xuICAgIGlmICh0aGlzLnB1enpsZSkge1xuICAgICAgdGhpcy5zeW5jVmFyaWFudExlZ2VuZCgpO1xuICAgICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICAgICAgaWYgKHRoaXMucGF1c2VkKSB7XG4gICAgICAgIGNvbnN0IGRDZmcgPSBiLmRpZmZpY3VsdGllc1t0aGlzLnB1enpsZS5kaWZmaWN1bHR5XTtcbiAgICAgICAgYnlJZCgncGF1c2Utc3VtbWFyeScpLnRleHRDb250ZW50ID0gYCR7Zm9ybWF0VmFyaWFudE1vZGVUYWcobGFuZywgdGhpcy5wdXp6bGUudmFyaWFudCwgdGhpcy5wdXp6bGUuc2l6ZSl9IFx1MDBCNyAke2RDZmcubmFtZX0gJHtmb3JtYXRTdGFnZUNvbXBhY3QobGFuZywgdGhpcy5wdXp6bGUuc3RhZ2UpfWA7XG4gICAgICB9XG4gICAgICBpZiAodGhpcy5nYW1lT3Zlcikge1xuICAgICAgICB0aGlzLnNob3dSZXN1bHRNb2RhbCh0aGlzLndvbik7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBidWlsZFN0YXRpY01lbnVzKCk6IHZvaWQge1xuICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUodGhpcy5zZXR0aW5ncy5sYW5ndWFnZSk7XG5cbiAgICAvLyBMYXllciAxOiBWYXJpYW50IGNhcmRzXG4gICAgY29uc3QgdmFyaWFudEdyaWQgPSBieUlkKCd2YXJpYW50LWdyaWQnKTtcbiAgICB2YXJpYW50R3JpZC5pbm5lckhUTUwgPSAnJztcbiAgICBmb3IgKGNvbnN0IHYgb2YgVkFSSUFOVFMpIHtcbiAgICAgIGNvbnN0IHZ0ID0gYi52YXJpYW50c1t2LmlkXTtcbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLnR5cGUgPSAnYnV0dG9uJztcbiAgICAgIGJ0bi5jbGFzc05hbWUgPSAnc2VsZWN0LWNhcmQnO1xuICAgICAgYnRuLmRhdGFzZXQudmFyaWFudCA9IHYuaWQ7XG4gICAgICBidG4uaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1pY29uLWJveFwiIGFyaWEtaGlkZGVuPVwidHJ1ZVwiPiR7dGhpcy5nZXRWYXJpYW50U3ZnKHYuaWQpfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1ib2R5XCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtdGl0bGUtcm93XCI+XG4gICAgICAgICAgICA8c3BhbiBjbGFzcz1cImNhcmQtdGl0bGVcIj4ke3Z0Lm5hbWV9PC9zcGFuPlxuICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJjYXJkLWJhZGdlXCI+JHt2LnNjb3JlTXVsdGlwbGllci50b0ZpeGVkKDIpLnJlcGxhY2UoL1xcLjAwJC8sICcnKS5yZXBsYWNlKC8oXFwuXFxkKTAkLywgJyQxJyl9XHUwMEQ3PC9zcGFuPlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLXN1YlwiPiR7dnQudGFnbGluZX08L2Rpdj5cbiAgICAgICAgPC9kaXY+XG4gICAgICAgIDxzdmcgY2xhc3M9XCJjYXJkLWNoZXZyb25cIiB2aWV3Qm94PVwiMCAwIDI0IDI0XCIgd2lkdGg9XCIxOFwiIGhlaWdodD1cIjE4XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIyLjJcIiBzdHJva2UtbGluZWNhcD1cInJvdW5kXCIgc3Ryb2tlLWxpbmVqb2luPVwicm91bmRcIj48cG9seWxpbmUgcG9pbnRzPVwiOSAxOCAxNSAxMiA5IDZcIj48L3BvbHlsaW5lPjwvc3ZnPlxuICAgICAgYDtcbiAgICAgIGJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgICB0aGlzLnNlbGVjdGVkVmFyaWFudCA9IHYuaWQ7XG4gICAgICAgIGlmICh2LnN1cHBvcnRzU2l6ZXMpIHtcbiAgICAgICAgICB0aGlzLnNob3dTY3JlZW4oJ3NpemUnKTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICB0aGlzLnNlbGVjdGVkU2l6ZSA9IHYuZGVmYXVsdFNpemU7XG4gICAgICAgICAgdGhpcy51cGRhdGVEaWZmaWN1bHR5SGVhZGVyKCk7XG4gICAgICAgICAgdGhpcy5zaG93U2NyZWVuKCdkaWZmaWN1bHR5Jyk7XG4gICAgICAgIH1cbiAgICAgIH0pO1xuICAgICAgdmFyaWFudEdyaWQuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICB9XG5cbiAgICAvLyBMYXllciAyOiBHcmlkIHNpemVzXG4gICAgY29uc3Qgc2l6ZUdyaWQgPSBieUlkKCdzaXplLWdyaWQnKTtcbiAgICBzaXplR3JpZC5pbm5lckhUTUwgPSAnJztcbiAgICBmb3IgKGNvbnN0IGcgb2YgR1JJRF9TSVpFUykge1xuICAgICAgY29uc3Qgc3QgPSBiLnNpemVzW2cuc2l6ZV07XG4gICAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgIGJ0bi50eXBlID0gJ2J1dHRvbic7XG4gICAgICBidG4uY2xhc3NOYW1lID0gJ3NlbGVjdC1jYXJkJztcbiAgICAgIGJ0bi5kYXRhc2V0LnNpemUgPSBTdHJpbmcoZy5zaXplKTtcbiAgICAgIGJ0bi5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLWljb24tYm94XCIgYXJpYS1oaWRkZW49XCJ0cnVlXCI+XG4gICAgICAgICAgPHN0cm9uZyBzdHlsZT1cImZvbnQtZmFtaWx5OidTcGFjZU1vbm8nLG1vbm9zcGFjZTtmb250LXNpemU6MTVweDtcIj4ke2cuc2l6ZX1cdTAwRDcke2cuc2l6ZX08L3N0cm9uZz5cbiAgICAgICAgPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLWJvZHlcIj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC10aXRsZS1yb3dcIj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwiY2FyZC10aXRsZVwiPiR7c3QubGFiZWx9PC9zcGFuPlxuICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJjYXJkLWJhZGdlXCI+JHtnLnNjb3JlTXVsdGlwbGllcn1cdTAwRDc8L3NwYW4+XG4gICAgICAgICAgPC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtc3ViXCI+JHtzdC5zdWJ9PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgYDtcbiAgICAgIGJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgICB0aGlzLnNlbGVjdGVkU2l6ZSA9IGcuc2l6ZTtcbiAgICAgICAgdGhpcy51cGRhdGVEaWZmaWN1bHR5SGVhZGVyKCk7XG4gICAgICAgIHRoaXMuc2hvd1NjcmVlbignZGlmZmljdWx0eScpO1xuICAgICAgfSk7XG4gICAgICBzaXplR3JpZC5hcHBlbmRDaGlsZChidG4pO1xuICAgIH1cblxuICAgIHRoaXMucmVuZGVyRGlmZmljdWx0eUNhcmRzKCk7XG4gICAgdGhpcy5idWlsZExlYWRlcmJvYXJkRmlsdGVycygpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJEaWZmaWN1bHR5Q2FyZHMoKTogdm9pZCB7XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcbiAgICBjb25zdCB2Q2ZnID0gZ2V0VmFyaWFudENvbmZpZyh0aGlzLnNlbGVjdGVkVmFyaWFudCk7XG4gICAgY29uc3QgYWN0aXZlU2l6ZSA9IHZDZmcuc3VwcG9ydHNTaXplcyA/IHRoaXMuc2VsZWN0ZWRTaXplIDogdkNmZy5kZWZhdWx0U2l6ZTtcblxuICAgIGNvbnN0IGRpZmZHcmlkID0gYnlJZCgnZGlmZmljdWx0eS1ncmlkJyk7XG4gICAgZGlmZkdyaWQuaW5uZXJIVE1MID0gJyc7XG4gICAgZm9yIChjb25zdCBkIG9mIERJRkZJQ1VMVElFUykge1xuICAgICAgY29uc3QgZHQgPSBiLmRpZmZpY3VsdGllc1tkLmlkXTtcbiAgICAgIGNvbnN0IHByb2dLZXkgPSBtYWtlUHJvZ3Jlc3Npb25LZXkodGhpcy5zZWxlY3RlZFZhcmlhbnQsIGFjdGl2ZVNpemUsIGQuaWQpO1xuICAgICAgY29uc3QgbmV4dFN0YWdlID0gKHRoaXMucHJvZ3Jlc3Npb25bcHJvZ0tleV0gPz8gMCkgKyAxO1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4udHlwZSA9ICdidXR0b24nO1xuICAgICAgYnRuLmNsYXNzTmFtZSA9ICdzZWxlY3QtY2FyZCc7XG4gICAgICBidG4uZGF0YXNldC5kaWZmaWN1bHR5ID0gZC5pZDtcbiAgICAgIGJ0bi5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLWljb24tYm94JHtkLmlkID09PSAnZXhwZXJ0JyA/ICcgaWNvbi1leHBlcnQnIDogJyd9XCIgYXJpYS1oaWRkZW49XCJ0cnVlXCI+XG4gICAgICAgICAgPHN0cm9uZyBzdHlsZT1cImZvbnQtZmFtaWx5OidTcGFjZU1vbm8nLG1vbm9zcGFjZTtmb250LXNpemU6MTdweDtcIj4ke2QubXVsdGlwbGllcn1cdTAwRDc8L3N0cm9uZz5cbiAgICAgICAgPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJjYXJkLWJvZHlcIj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC10aXRsZS1yb3dcIj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwiY2FyZC10aXRsZVwiPiR7ZHQubmFtZX08L3NwYW4+XG4gICAgICAgICAgICA8c3BhbiBjbGFzcz1cImNhcmQtYmFkZ2UtZ3JvdXBcIj5cbiAgICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJzdGFnZS1waWxsXCI+JHtmb3JtYXRTdGFnZShsYW5nLCBuZXh0U3RhZ2UpfTwvc3Bhbj5cbiAgICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJjYXJkLWJhZGdlIGJhZGdlLSR7ZC5pZH1cIj4ke2R0LnBvaW50c0JhZGdlfTwvc3Bhbj5cbiAgICAgICAgICAgIDwvc3Bhbj5cbiAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC1zdWJcIj4ke2R0LnRhZ2xpbmV9PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8c3ZnIGNsYXNzPVwiY2FyZC1jaGV2cm9uXCIgdmlld0JveD1cIjAgMCAyNCAyNFwiIHdpZHRoPVwiMjBcIiBoZWlnaHQ9XCIyMFwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMi4yXCIgc3Ryb2tlLWxpbmVjYXA9XCJyb3VuZFwiIHN0cm9rZS1saW5lam9pbj1cInJvdW5kXCI+PHBvbHlsaW5lIHBvaW50cz1cIjkgMTggMTUgMTIgOSA2XCI+PC9wb2x5bGluZT48L3N2Zz5cbiAgICAgIGA7XG4gICAgICBidG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgICAgdGhpcy5zZWxlY3RlZERpZmZpY3VsdHkgPSBkLmlkO1xuICAgICAgICB0aGlzLnN0YXJ0TmV3R2FtZSh0aGlzLnNlbGVjdGVkVmFyaWFudCwgdGhpcy5zZWxlY3RlZFNpemUsIHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5KTtcbiAgICAgIH0pO1xuICAgICAgZGlmZkdyaWQuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGdldFZhcmlhbnRTdmcoaWQ6IFZhcmlhbnRJZCk6IHN0cmluZyB7XG4gICAgc3dpdGNoIChpZCkge1xuICAgICAgY2FzZSAnY2xhc3NpYyc6XG4gICAgICAgIHJldHVybiBgPHN2ZyB2aWV3Qm94PVwiMCAwIDI4IDI4XCIgd2lkdGg9XCIyNlwiIGhlaWdodD1cIjI2XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIxLjhcIj5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCIzXCIgd2lkdGg9XCIyMlwiIGhlaWdodD1cIjIyXCIgcng9XCIyXCIvPlxuICAgICAgICAgIDxsaW5lIHgxPVwiMTAuM1wiIHkxPVwiM1wiIHgyPVwiMTAuM1wiIHkyPVwiMjVcIi8+PGxpbmUgeDE9XCIxNy43XCIgeTE9XCIzXCIgeDI9XCIxNy43XCIgeTI9XCIyNVwiLz5cbiAgICAgICAgICA8bGluZSB4MT1cIjNcIiB5MT1cIjEwLjNcIiB4Mj1cIjI1XCIgeTI9XCIxMC4zXCIvPjxsaW5lIHgxPVwiM1wiIHkxPVwiMTcuN1wiIHgyPVwiMjVcIiB5Mj1cIjE3LjdcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdraWxsZXInOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiNlwiIHk9XCI2XCIgd2lkdGg9XCIxNlwiIGhlaWdodD1cIjlcIiByeD1cIjEuNVwiIHN0cm9rZS1kYXNoYXJyYXk9XCIzIDJcIi8+XG4gICAgICAgICAgPHRleHQgeD1cIjhcIiB5PVwiMTIuNVwiIGZvbnQtc2l6ZT1cIjYuNVwiIGZpbGw9XCJjdXJyZW50Q29sb3JcIiBzdHJva2U9XCJub25lXCIgZm9udC1mYW1pbHk9XCJTcGFjZU1vbm8sbW9ub3NwYWNlXCIgZm9udC13ZWlnaHQ9XCI3MDBcIj4xNDwvdGV4dD5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ2ppZ3Nhdyc6XG4gICAgICAgIHJldHVybiBgPHN2ZyB2aWV3Qm94PVwiMCAwIDI4IDI4XCIgd2lkdGg9XCIyNlwiIGhlaWdodD1cIjI2XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIxLjhcIj5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCIzXCIgd2lkdGg9XCIyMlwiIGhlaWdodD1cIjIyXCIgcng9XCIyXCIvPlxuICAgICAgICAgIDxwYXRoIGQ9XCJNMyAxMiBIMTIgVjggSDE4IFYxNiBIMjVcIiBzdHJva2UtbGluZWpvaW49XCJyb3VuZFwiLz5cbiAgICAgICAgICA8cGF0aCBkPVwiTTEyIDEyIFYyMCBIMTggVjI1XCIgc3Ryb2tlLWxpbmVqb2luPVwicm91bmRcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgICBjYXNlICdjb25zZWN1dGl2ZSc6XG4gICAgICAgIHJldHVybiBgPHN2ZyB2aWV3Qm94PVwiMCAwIDI4IDI4XCIgd2lkdGg9XCIyNlwiIGhlaWdodD1cIjI2XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIxLjhcIj5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCIzXCIgd2lkdGg9XCIyMlwiIGhlaWdodD1cIjIyXCIgcng9XCIyXCIvPlxuICAgICAgICAgIDxsaW5lIHgxPVwiMTRcIiB5MT1cIjNcIiB4Mj1cIjE0XCIgeTI9XCIyNVwiIHN0cm9rZS1vcGFjaXR5PVwiMC40XCIvPlxuICAgICAgICAgIDxsaW5lIHgxPVwiM1wiIHkxPVwiMTRcIiB4Mj1cIjI1XCIgeTI9XCIxNFwiIHN0cm9rZS1vcGFjaXR5PVwiMC40XCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxMlwiIHk9XCI2XCIgd2lkdGg9XCI0XCIgaGVpZ2h0PVwiNlwiIHJ4PVwiMlwiIGZpbGw9XCIjRkZGRkZGXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxNi41XCIgeT1cIjEyXCIgd2lkdGg9XCI2XCIgaGVpZ2h0PVwiNFwiIHJ4PVwiMlwiIGZpbGw9XCIjRkZGRkZGXCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgICAgY2FzZSAnbm9uY29uc2VjdXRpdmUnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8dGV4dCB4PVwiNi41XCIgeT1cIjE2LjVcIiBmb250LXNpemU9XCI4LjVcIiBmaWxsPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlPVwibm9uZVwiIGZvbnQtZmFtaWx5PVwiU3BhY2VNb25vLG1vbm9zcGFjZVwiIGZvbnQtd2VpZ2h0PVwiNzAwXCI+XHUyMjYwMTwvdGV4dD5cbiAgICAgICAgICA8bGluZSB4MT1cIjIxXCIgeTE9XCI3XCIgeDI9XCI3XCIgeTI9XCIyMVwiIHN0cm9rZS1vcGFjaXR5PVwiMC4yNVwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ3dpbmRvdyc6XG4gICAgICAgIHJldHVybiBgPHN2ZyB2aWV3Qm94PVwiMCAwIDI4IDI4XCIgd2lkdGg9XCIyNlwiIGhlaWdodD1cIjI2XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIxLjhcIj5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCIzXCIgd2lkdGg9XCIyMlwiIGhlaWdodD1cIjIyXCIgcng9XCIyXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCI2XCIgeT1cIjZcIiB3aWR0aD1cIjYuNVwiIGhlaWdodD1cIjYuNVwiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjIyKVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiMTUuNVwiIHk9XCI2XCIgd2lkdGg9XCI2LjVcIiBoZWlnaHQ9XCI2LjVcIiByeD1cIjFcIiBmaWxsPVwicmdiYSg0Niw4OCwxODQsMC4yMilcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjZcIiB5PVwiMTUuNVwiIHdpZHRoPVwiNi41XCIgaGVpZ2h0PVwiNi41XCIgcng9XCIxXCIgZmlsbD1cInJnYmEoNDYsODgsMTg0LDAuMjIpXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxNS41XCIgeT1cIjE1LjVcIiB3aWR0aD1cIjYuNVwiIGhlaWdodD1cIjYuNVwiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjIyKVwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ3NreXNjcmFwZXInOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjRcIiB5PVwiMTVcIiB3aWR0aD1cIjVcIiBoZWlnaHQ9XCI5XCIgcng9XCIxXCIgZmlsbD1cInJnYmEoNDYsODgsMTg0LDAuMTgpXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxMS41XCIgeT1cIjZcIiB3aWR0aD1cIjVcIiBoZWlnaHQ9XCIxOFwiIHJ4PVwiMVwiIGZpbGw9XCJyZ2JhKDQ2LDg4LDE4NCwwLjMpXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxOVwiIHk9XCIxMVwiIHdpZHRoPVwiNVwiIGhlaWdodD1cIjEzXCIgcng9XCIxXCIgZmlsbD1cInJnYmEoNDYsODgsMTg0LDAuMTgpXCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgICAgY2FzZSAnYXJyb3cnOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCIgc3Ryb2tlLWxpbmVjYXA9XCJyb3VuZFwiIHN0cm9rZS1saW5lam9pbj1cInJvdW5kXCI+XG4gICAgICAgICAgPGNpcmNsZSBjeD1cIjhcIiBjeT1cIjIwXCIgcj1cIjRcIiBmaWxsPVwicmdiYSgxNCwxMTYsMTQ0LDAuMTgpXCIvPlxuICAgICAgICAgIDxwYXRoIGQ9XCJNMTEgMTcgTDIxIDdcIi8+XG4gICAgICAgICAgPHBvbHlsaW5lIHBvaW50cz1cIjE1IDcgMjEgNyAyMSAxM1wiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ2RpYWdvbmFsJzpcbiAgICAgICAgcmV0dXJuIGA8c3ZnIHZpZXdCb3g9XCIwIDAgMjggMjhcIiB3aWR0aD1cIjI2XCIgaGVpZ2h0PVwiMjZcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjEuOFwiPlxuICAgICAgICAgIDxyZWN0IHg9XCIzXCIgeT1cIjNcIiB3aWR0aD1cIjIyXCIgaGVpZ2h0PVwiMjJcIiByeD1cIjJcIi8+XG4gICAgICAgICAgPGxpbmUgeDE9XCI0XCIgeTE9XCI0XCIgeDI9XCIyNFwiIHkyPVwiMjRcIiBzdHJva2UtZGFzaGFycmF5PVwiMyAyXCIvPlxuICAgICAgICAgIDxsaW5lIHgxPVwiMjRcIiB5MT1cIjRcIiB4Mj1cIjRcIiB5Mj1cIjI0XCIgc3Ryb2tlLWRhc2hhcnJheT1cIjMgMlwiLz5cbiAgICAgICAgPC9zdmc+YDtcbiAgICAgIGNhc2UgJ29kZGV2ZW4nOlxuICAgICAgICByZXR1cm4gYDxzdmcgdmlld0JveD1cIjAgMCAyOCAyOFwiIHdpZHRoPVwiMjZcIiBoZWlnaHQ9XCIyNlwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCIgc3Ryb2tlLXdpZHRoPVwiMS44XCI+XG4gICAgICAgICAgPHJlY3QgeD1cIjNcIiB5PVwiM1wiIHdpZHRoPVwiMjJcIiBoZWlnaHQ9XCIyMlwiIHJ4PVwiMlwiLz5cbiAgICAgICAgICA8Y2lyY2xlIGN4PVwiOS41XCIgY3k9XCI5LjVcIiByPVwiMy41XCIgZmlsbD1cInJnYmEoNzksNzAsMjI5LDAuMilcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjE1XCIgeT1cIjE1XCIgd2lkdGg9XCI3XCIgaGVpZ2h0PVwiN1wiIHJ4PVwiMS41XCIgZmlsbD1cInJnYmEoMjE3LDExOSw2LDAuMjIpXCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgICAgY2FzZSAnc2FtdXJhaSc6XG4gICAgICAgIHJldHVybiBgPHN2ZyB2aWV3Qm94PVwiMCAwIDI4IDI4XCIgd2lkdGg9XCIyNlwiIGhlaWdodD1cIjI2XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIxLjZcIj5cbiAgICAgICAgICA8cmVjdCB4PVwiM1wiIHk9XCIzXCIgd2lkdGg9XCIxMFwiIGhlaWdodD1cIjEwXCIgcng9XCIxXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxNVwiIHk9XCIzXCIgd2lkdGg9XCIxMFwiIGhlaWdodD1cIjEwXCIgcng9XCIxXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIzXCIgeT1cIjE1XCIgd2lkdGg9XCIxMFwiIGhlaWdodD1cIjEwXCIgcng9XCIxXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxNVwiIHk9XCIxNVwiIHdpZHRoPVwiMTBcIiBoZWlnaHQ9XCIxMFwiIHJ4PVwiMVwiLz5cbiAgICAgICAgICA8cmVjdCB4PVwiOVwiIHk9XCI5XCIgd2lkdGg9XCIxMFwiIGhlaWdodD1cIjEwXCIgcng9XCIxXCIgZmlsbD1cInJnYmEoNDYsODgsMTg0LDAuMTYpXCIvPlxuICAgICAgICA8L3N2Zz5gO1xuICAgICAgY2FzZSAnY3ViZW5ldCc6XG4gICAgICAgIHJldHVybiBgPHN2ZyB2aWV3Qm94PVwiMCAwIDI4IDI4XCIgd2lkdGg9XCIyNlwiIGhlaWdodD1cIjI2XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIxLjZcIj5cbiAgICAgICAgICA8cmVjdCB4PVwiOC41XCIgeT1cIjRcIiB3aWR0aD1cIjUuNVwiIGhlaWdodD1cIjUuNVwiIHJ4PVwiMC44XCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIzXCIgeT1cIjkuNVwiIHdpZHRoPVwiNS41XCIgaGVpZ2h0PVwiNS41XCIgcng9XCIwLjhcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjguNVwiIHk9XCI5LjVcIiB3aWR0aD1cIjUuNVwiIGhlaWdodD1cIjUuNVwiIHJ4PVwiMC44XCIgZmlsbD1cInJnYmEoNDYsODgsMTg0LDAuMjIpXCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxNFwiIHk9XCI5LjVcIiB3aWR0aD1cIjUuNVwiIGhlaWdodD1cIjUuNVwiIHJ4PVwiMC44XCIvPlxuICAgICAgICAgIDxyZWN0IHg9XCIxOS41XCIgeT1cIjkuNVwiIHdpZHRoPVwiNS41XCIgaGVpZ2h0PVwiNS41XCIgcng9XCIwLjhcIi8+XG4gICAgICAgICAgPHJlY3QgeD1cIjguNVwiIHk9XCIxNVwiIHdpZHRoPVwiNS41XCIgaGVpZ2h0PVwiNS41XCIgcng9XCIwLjhcIi8+XG4gICAgICAgIDwvc3ZnPmA7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBidWlsZExlYWRlcmJvYXJkRmlsdGVycygpOiB2b2lkIHtcbiAgICBjb25zdCBiID0gZ2V0QnVuZGxlKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UpO1xuICAgIGNvbnN0IHZhclJvdyA9IGJ5SWQoJ2xiLXZhcmlhbnQtZmlsdGVycycpO1xuICAgIGNvbnN0IGRpZmZSb3cgPSBieUlkKCdsYi1kaWZmLWZpbHRlcnMnKTtcbiAgICB2YXJSb3cuaW5uZXJIVE1MID0gJyc7XG4gICAgZGlmZlJvdy5pbm5lckhUTUwgPSAnJztcblxuICAgIGNvbnN0IHZhckl0ZW1zOiBBcnJheTx7IGlkOiBWYXJpYW50SWQgfCAnYWxsJzsgbGFiZWw6IHN0cmluZyB9PiA9IFtcbiAgICAgIHsgaWQ6ICdhbGwnLCBsYWJlbDogYi5hbGxNb2RlcyB9LFxuICAgICAgLi4uVkFSSUFOVFMubWFwKCh2KSA9PiAoeyBpZDogdi5pZCwgbGFiZWw6IGIudmFyaWFudHNbdi5pZF0uc2hvcnROYW1lIH0pKSxcbiAgICBdO1xuICAgIGZvciAoY29uc3QgaXRlbSBvZiB2YXJJdGVtcykge1xuICAgICAgY29uc3QgY2hpcCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgY2hpcC50eXBlID0gJ2J1dHRvbic7XG4gICAgICBjaGlwLmNsYXNzTmFtZSA9IGBmaWx0ZXItY2hpcCR7aXRlbS5pZCA9PT0gdGhpcy5sYkZpbHRlclZhcmlhbnQgPyAnIGFjdGl2ZScgOiAnJ31gO1xuICAgICAgY2hpcC50ZXh0Q29udGVudCA9IGl0ZW0ubGFiZWw7XG4gICAgICBjaGlwLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgICB0aGlzLmxiRmlsdGVyVmFyaWFudCA9IGl0ZW0uaWQ7XG4gICAgICAgIHRoaXMuYnVpbGRMZWFkZXJib2FyZEZpbHRlcnMoKTtcbiAgICAgICAgdGhpcy5yZW5kZXJMZWFkZXJib2FyZCgpO1xuICAgICAgfSk7XG4gICAgICB2YXJSb3cuYXBwZW5kQ2hpbGQoY2hpcCk7XG4gICAgfVxuXG4gICAgY29uc3QgZGlmZkl0ZW1zOiBBcnJheTx7IGlkOiBEaWZmaWN1bHR5SWQgfCAnYWxsJzsgbGFiZWw6IHN0cmluZyB9PiA9IFtcbiAgICAgIHsgaWQ6ICdhbGwnLCBsYWJlbDogYi5hbGxEaWZmaWN1bHRpZXMgfSxcbiAgICAgIC4uLkRJRkZJQ1VMVElFUy5tYXAoKGQpID0+ICh7IGlkOiBkLmlkLCBsYWJlbDogYi5kaWZmaWN1bHRpZXNbZC5pZF0ubmFtZSB9KSksXG4gICAgXTtcbiAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgZGlmZkl0ZW1zKSB7XG4gICAgICBjb25zdCBjaGlwID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBjaGlwLnR5cGUgPSAnYnV0dG9uJztcbiAgICAgIGNoaXAuY2xhc3NOYW1lID0gYGZpbHRlci1jaGlwJHtpdGVtLmlkID09PSB0aGlzLmxiRmlsdGVyRGlmZiA/ICcgYWN0aXZlJyA6ICcnfWA7XG4gICAgICBjaGlwLnRleHRDb250ZW50ID0gaXRlbS5sYWJlbDtcbiAgICAgIGNoaXAuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICAgIHRoaXMubGJGaWx0ZXJEaWZmID0gaXRlbS5pZDtcbiAgICAgICAgdGhpcy5idWlsZExlYWRlcmJvYXJkRmlsdGVycygpO1xuICAgICAgICB0aGlzLnJlbmRlckxlYWRlcmJvYXJkKCk7XG4gICAgICB9KTtcbiAgICAgIGRpZmZSb3cuYXBwZW5kQ2hpbGQoY2hpcCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBiaW5kRXZlbnRzKCk6IHZvaWQge1xuICAgIGNvbnN0IG9uRmlyc3RHZXN0dXJlID0gKCkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgIH07XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJkb3duJywgb25GaXJzdEdlc3R1cmUsIHsgb25jZTogdHJ1ZSB9KTtcbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigna2V5ZG93bicsIG9uRmlyc3RHZXN0dXJlLCB7IG9uY2U6IHRydWUgfSk7XG5cbiAgICAvLyBMYW5ndWFnZSBzd2l0Y2hlcnNcbiAgICBieUlkKCdidG4taG9tZS1sYW5nJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLnRvZ2dsZUxhbmd1YWdlKCkpO1xuICAgIGJ5SWQoJ2J0bi1wbGF5LWxhbmcnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMudG9nZ2xlTGFuZ3VhZ2UoKSk7XG4gICAgYnlJZCgnYnRuLWxhbmctZW4nKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLnNldExhbmd1YWdlKCdlbicpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ2J0bi1sYW5nLXpoJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5zZXRMYW5ndWFnZSgnemgnKTtcbiAgICB9KTtcblxuICAgIC8vIEhvbWUgLyBMYXllciAxIGJ1dHRvbnNcbiAgICBjb25zdCBsYXVuY2hRdWlja1BsYXkgPSAoKSA9PiB7XG4gICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5zZWxlY3RlZFZhcmlhbnQgPSAnY2xhc3NpYyc7XG4gICAgICB0aGlzLnNlbGVjdGVkU2l6ZSA9IDk7XG4gICAgICB0aGlzLnNlbGVjdGVkRGlmZmljdWx0eSA9ICdlYXN5JztcbiAgICAgIHRoaXMuc3RhcnROZXdHYW1lKCdjbGFzc2ljJywgOSwgJ2Vhc3knKTtcbiAgICB9O1xuICAgIGJ5SWQoJ2J0bi1xdWljay1wbGF5JykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoZSkgPT4ge1xuICAgICAgZS5zdG9wUHJvcGFnYXRpb24oKTtcbiAgICAgIGxhdW5jaFF1aWNrUGxheSgpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ3F1aWNrLXBsYXktYmFubmVyJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCBsYXVuY2hRdWlja1BsYXkpO1xuXG4gICAgYnlJZCgnYnRuLWhvbWUtbGVhZGVyYm9hcmQnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLm9wZW5MZWFkZXJib2FyZCgndGl0bGUnKTtcbiAgICB9KTtcblxuICAgIGJ5SWQoJ2J0bi1ob21lLXNldHRpbmdzJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5vcGVuU2V0dGluZ3MoKTtcbiAgICB9KTtcblxuICAgIGJ5SWQoJ2J0bi1ob21lLXNvdW5kJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICBjb25zdCBhbnlPbiA9IHRoaXMuc2V0dGluZ3MubXVzaWNFbmFibGVkIHx8IHRoaXMuc2V0dGluZ3Muc2Z4RW5hYmxlZDtcbiAgICAgIHRoaXMuc2V0dGluZ3MubXVzaWNFbmFibGVkID0gIWFueU9uO1xuICAgICAgdGhpcy5zZXR0aW5ncy5zZnhFbmFibGVkID0gIWFueU9uO1xuICAgICAgdGhpcy5hdWRpby5hcHBseVNldHRpbmdzKHRoaXMuc2V0dGluZ3MpO1xuICAgICAgdm9pZCBzYXZlU2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgICB0aGlzLnN5bmNTZXR0aW5nc1VJKCk7XG4gICAgICBpZiAoIWFueU9uKSB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgIH0pO1xuXG4gICAgLy8gTGF5ZXIgMiAmIDMgYmFjayBidXR0b25zXG4gICAgYnlJZCgnYnRuLXNpemUtYmFjaycpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuc2hvd1NjcmVlbigndGl0bGUnKTtcbiAgICB9KTtcblxuICAgIGJ5SWQoJ2J0bi1kaWZmLWJhY2snKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICBpZiAoZ2V0VmFyaWFudENvbmZpZyh0aGlzLnNlbGVjdGVkVmFyaWFudCkuc3VwcG9ydHNTaXplcykge1xuICAgICAgICB0aGlzLnNob3dTY3JlZW4oJ3NpemUnKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRoaXMuc2hvd1NjcmVlbigndGl0bGUnKTtcbiAgICAgIH1cbiAgICB9KTtcblxuICAgIGJ5SWQoJ2J0bi1sYi1iYWNrJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5zaG93U2NyZWVuKHRoaXMucHJldmlvdXNTY3JlZW4gPT09ICdsZWFkZXJib2FyZCcgPyAndGl0bGUnIDogdGhpcy5wcmV2aW91c1NjcmVlbik7XG4gICAgfSk7XG5cbiAgICAvLyBHYW1lcGxheSB0b3BiYXJcbiAgICBieUlkKCdidG4tcGxheS1iYWNrJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5jbG9zZUFsbE1vZGFscygpO1xuICAgICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICAgIHRoaXMuc2hvd1NjcmVlbigndGl0bGUnKTtcbiAgICB9KTtcblxuICAgIGJ5SWQoJ2J0bi1wbGF5LXJlc3RhcnQnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLnJlc3RhcnRDdXJyZW50UHV6emxlKCk7XG4gICAgfSk7XG5cbiAgICBieUlkKCdidG4tcGxheS1wYXVzZScpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMudG9nZ2xlUGF1c2UoKTtcbiAgICB9KTtcblxuICAgIGJ5SWQoJ2J0bi1wbGF5LXNldHRpbmdzJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5vcGVuU2V0dGluZ3MoKTtcbiAgICB9KTtcblxuICAgIC8vIFNhbXVyYWkgem9vbSBidXR0b25zXG4gICAgYnlJZCgnYnRuLXpvb20taW4nKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLmJvYXJkQ2FudmFzLnpvb21JbigpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ2J0bi16b29tLW91dCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMuem9vbU91dCgpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ2J0bi16b29tLWZpdCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMucmVzZXRWaWV3KCk7XG4gICAgfSk7XG5cbiAgICAvLyBCb3R0b20gdG9vbGJhclxuICAgIGJ5SWQoJ2J0bi11bmRvJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLnVuZG9Nb3ZlKCkpO1xuICAgIGJ5SWQoJ2J0bi1lcmFzZScpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy5lcmFzZVNlbGVjdGVkKCkpO1xuICAgIGJ5SWQoJ2J0bi1ub3RlcycpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy50b2dnbGVOb3Rlc01vZGUoKSk7XG4gICAgYnlJZCgnYnRuLWhpbnQnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMudXNlSGludCgpKTtcblxuICAgIC8vIFBhdXNlIG1vZGFsXG4gICAgYnlJZCgnYnRuLXBhdXNlLXJlc3VtZScpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMucmVzdW1lR2FtZSgpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ2J0bi1wYXVzZS1yZXN0YXJ0JykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5jbG9zZUFsbE1vZGFscygpO1xuICAgICAgdGhpcy5yZXN0YXJ0Q3VycmVudFB1enpsZSgpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ2J0bi1wYXVzZS1tZW51JykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5jbG9zZUFsbE1vZGFscygpO1xuICAgICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICAgIHRoaXMuc2hvd1NjcmVlbigndGl0bGUnKTtcbiAgICB9KTtcblxuICAgIC8vIFNldHRpbmdzIG1vZGFsXG4gICAgY29uc3QgcGxheWVyTmFtZUlucHV0ID0gYnlJZDxIVE1MSW5wdXRFbGVtZW50PignaW5wdXQtcGxheWVyLW5hbWUnKTtcbiAgICBjb25zdCBjb21taXRQbGF5ZXJOYW1lID0gKG5vcm1hbGl6ZUlucHV0OiBib29sZWFuKSA9PiB7XG4gICAgICBjb25zdCBjbGVhbmVkID0gc2FuaXRpemVOaWNrbmFtZShwbGF5ZXJOYW1lSW5wdXQudmFsdWUpO1xuICAgICAgdGhpcy5uaWNrbmFtZSA9IGNsZWFuZWQ7XG4gICAgICBpZiAobm9ybWFsaXplSW5wdXQpIHtcbiAgICAgICAgcGxheWVyTmFtZUlucHV0LnZhbHVlID0gY2xlYW5lZDtcbiAgICAgIH1cbiAgICAgIHZvaWQgc2F2ZU5pY2tuYW1lKGNsZWFuZWQpO1xuICAgICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgICB9O1xuICAgIHBsYXllck5hbWVJbnB1dC5hZGRFdmVudExpc3RlbmVyKCdpbnB1dCcsICgpID0+IHtcbiAgICAgIGlmIChwbGF5ZXJOYW1lSW5wdXQudmFsdWUudHJpbSgpKSB7XG4gICAgICAgIGNvbW1pdFBsYXllck5hbWUoZmFsc2UpO1xuICAgICAgfVxuICAgIH0pO1xuICAgIHBsYXllck5hbWVJbnB1dC5hZGRFdmVudExpc3RlbmVyKCdjaGFuZ2UnLCAoKSA9PiBjb21taXRQbGF5ZXJOYW1lKHRydWUpKTtcbiAgICBwbGF5ZXJOYW1lSW5wdXQuYWRkRXZlbnRMaXN0ZW5lcignYmx1cicsICgpID0+IGNvbW1pdFBsYXllck5hbWUodHJ1ZSkpO1xuICAgIHBsYXllck5hbWVJbnB1dC5hZGRFdmVudExpc3RlbmVyKCdrZXlkb3duJywgKGUpID0+IHtcbiAgICAgIGlmIChlLmtleSA9PT0gJ0VudGVyJykge1xuICAgICAgICBlLnByZXZlbnREZWZhdWx0KCk7XG4gICAgICAgIHBsYXllck5hbWVJbnB1dC5ibHVyKCk7XG4gICAgICB9XG4gICAgfSk7XG5cbiAgICBjb25zdCBjbG9zZVNldHRpbmdzID0gKCkgPT4ge1xuICAgICAgY29tbWl0UGxheWVyTmFtZSh0cnVlKTtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLm1vZGFsU2V0dGluZ3MuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgICBpZiAodGhpcy5jdXJyZW50U2NyZWVuID09PSAncGxheWluZycgJiYgIXRoaXMuZ2FtZU92ZXIpIHtcbiAgICAgICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICAgIH1cbiAgICB9O1xuICAgIGJ5SWQoJ2J0bi1zZXR0aW5ncy1jbG9zZScpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgY2xvc2VTZXR0aW5ncyk7XG4gICAgYnlJZCgnYnRuLXNldHRpbmdzLWRvbmUnKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsIGNsb3NlU2V0dGluZ3MpO1xuXG4gICAgYnlJZDxIVE1MSW5wdXRFbGVtZW50PigndG9nZ2xlLW11c2ljJykuYWRkRXZlbnRMaXN0ZW5lcignY2hhbmdlJywgKGUpID0+IHtcbiAgICAgIHRoaXMuc2V0dGluZ3MubXVzaWNFbmFibGVkID0gKGUudGFyZ2V0IGFzIEhUTUxJbnB1dEVsZW1lbnQpLmNoZWNrZWQ7XG4gICAgICB0aGlzLmF1ZGlvLmFwcGx5U2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgICB2b2lkIHNhdmVTZXR0aW5ncyh0aGlzLnNldHRpbmdzKTtcbiAgICAgIHRoaXMuc3luY1NldHRpbmdzVUkoKTtcbiAgICB9KTtcbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCd0b2dnbGUtc2Z4JykuYWRkRXZlbnRMaXN0ZW5lcignY2hhbmdlJywgKGUpID0+IHtcbiAgICAgIHRoaXMuc2V0dGluZ3Muc2Z4RW5hYmxlZCA9IChlLnRhcmdldCBhcyBIVE1MSW5wdXRFbGVtZW50KS5jaGVja2VkO1xuICAgICAgdGhpcy5hdWRpby5hcHBseVNldHRpbmdzKHRoaXMuc2V0dGluZ3MpO1xuICAgICAgdm9pZCBzYXZlU2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgICB0aGlzLnN5bmNTZXR0aW5nc1VJKCk7XG4gICAgICBpZiAodGhpcy5zZXR0aW5ncy5zZnhFbmFibGVkKSB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgIH0pO1xuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ3RvZ2dsZS1hdXRvY2xlYXInKS5hZGRFdmVudExpc3RlbmVyKCdjaGFuZ2UnLCAoZSkgPT4ge1xuICAgICAgdGhpcy5zZXR0aW5ncy5hdXRvQ2xlYXJOb3RlcyA9IChlLnRhcmdldCBhcyBIVE1MSW5wdXRFbGVtZW50KS5jaGVja2VkO1xuICAgICAgdm9pZCBzYXZlU2V0dGluZ3ModGhpcy5zZXR0aW5ncyk7XG4gICAgfSk7XG4gICAgYnlJZDxIVE1MSW5wdXRFbGVtZW50PigndG9nZ2xlLWhpZ2hsaWdodCcpLmFkZEV2ZW50TGlzdGVuZXIoJ2NoYW5nZScsIChlKSA9PiB7XG4gICAgICB0aGlzLnNldHRpbmdzLmhpZ2hsaWdodFNhbWVEaWdpdHMgPSAoZS50YXJnZXQgYXMgSFRNTElucHV0RWxlbWVudCkuY2hlY2tlZDtcbiAgICAgIHZvaWQgc2F2ZVNldHRpbmdzKHRoaXMuc2V0dGluZ3MpO1xuICAgIH0pO1xuXG4gICAgLy8gUmVzdWx0IG1vZGFsXG4gICAgYnlJZCgnYnRuLXJlc3VsdC1jb250aW51ZScpLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5hdWRpby5wbGF5KCdidG4nKTtcbiAgICAgIHRoaXMubWF4TWlzdGFrZXMgKz0gMTtcbiAgICAgIHRoaXMuZ2FtZU92ZXIgPSBmYWxzZTtcbiAgICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgICB0aGlzLm1vZGFsUmVzdWx0LmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICAgIH0pO1xuICAgIGJ5SWQoJ2J0bi1yZXN1bHQtYWdhaW4nKS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnYnRuJyk7XG4gICAgICB0aGlzLmNsb3NlQWxsTW9kYWxzKCk7XG4gICAgICB0aGlzLnN0YXJ0TmV3R2FtZSh0aGlzLnNlbGVjdGVkVmFyaWFudCwgdGhpcy5zZWxlY3RlZFNpemUsIHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5KTtcbiAgICB9KTtcbiAgICBieUlkKCdidG4tcmVzdWx0LWxiJykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5jbG9zZUFsbE1vZGFscygpO1xuICAgICAgdGhpcy5vcGVuTGVhZGVyYm9hcmQoJ3RpdGxlJyk7XG4gICAgfSk7XG4gICAgYnlJZCgnYnRuLXJlc3VsdC1tZW51JykuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgICAgdGhpcy5jbG9zZUFsbE1vZGFscygpO1xuICAgICAgdGhpcy5zaG93U2NyZWVuKCd0aXRsZScpO1xuICAgIH0pO1xuXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCAoZXYpID0+IHRoaXMuaGFuZGxlS2V5RG93bihldikpO1xuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdyZXNpemUnLCAoKSA9PiB0aGlzLnJlc2l6ZUJvYXJkKCkpO1xuICAgIGlmICh0eXBlb2YgUmVzaXplT2JzZXJ2ZXIgIT09ICd1bmRlZmluZWQnKSB7XG4gICAgICBjb25zdCBybyA9IG5ldyBSZXNpemVPYnNlcnZlcigoKSA9PiB0aGlzLnJlc2l6ZUJvYXJkKCkpO1xuICAgICAgcm8ub2JzZXJ2ZSh0aGlzLmJvYXJkV3JhcCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSB1bmxvY2tBdWRpbygpOiB2b2lkIHtcbiAgICB0aGlzLmF1ZGlvLnVubG9ja0FuZExvYWQoKTtcbiAgfVxuXG4gIHByaXZhdGUgc2hvd1NjcmVlbihzY3JlZW46IFNjcmVlbklkKTogdm9pZCB7XG4gICAgdGhpcy5jdXJyZW50U2NyZWVuID0gc2NyZWVuO1xuICAgIGZvciAoY29uc3Qga2V5IG9mIE9iamVjdC5rZXlzKHRoaXMuc2NyZWVucykgYXMgU2NyZWVuSWRbXSkge1xuICAgICAgaWYgKGtleSA9PT0gJ2dhbWVvdmVyJykgY29udGludWU7XG4gICAgICB0aGlzLnNjcmVlbnNba2V5XS5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCBrZXkgPT09IHNjcmVlbik7XG4gICAgfVxuICAgIGlmIChzY3JlZW4gPT09ICdwbGF5aW5nJykge1xuICAgICAgcmVxdWVzdEFuaW1hdGlvbkZyYW1lKCgpID0+IHRoaXMucmVzaXplQm9hcmQoKSk7XG4gICAgfVxuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIG9wZW5MZWFkZXJib2FyZChyZXR1cm5UbzogU2NyZWVuSWQpOiB2b2lkIHtcbiAgICB0aGlzLnByZXZpb3VzU2NyZWVuID0gcmV0dXJuVG87XG4gICAgdGhpcy5yZW5kZXJMZWFkZXJib2FyZCgpO1xuICAgIHRoaXMuc2hvd1NjcmVlbignbGVhZGVyYm9hcmQnKTtcbiAgfVxuXG4gIHByaXZhdGUgdXBkYXRlRGlmZmljdWx0eUhlYWRlcigpOiB2b2lkIHtcbiAgICBjb25zdCBiID0gZ2V0QnVuZGxlKHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UpO1xuICAgIGNvbnN0IHZDZmcgPSBnZXRWYXJpYW50Q29uZmlnKHRoaXMuc2VsZWN0ZWRWYXJpYW50KTtcbiAgICBjb25zdCB2dCA9IGIudmFyaWFudHNbdGhpcy5zZWxlY3RlZFZhcmlhbnRdO1xuICAgIGNvbnN0IGJhY2tMYWJlbCA9IGJ5SWQoJ2RpZmYtYmFjay1sYWJlbCcpO1xuICAgIGNvbnN0IHN0ZXBQaWxsID0gYnlJZCgnZGlmZi1zdGVwLXBpbGwnKTtcbiAgICBjb25zdCBzZWxQaWxsID0gYnlJZCgnZGlmZi1zZWxlY3Rpb24tcGlsbCcpO1xuICAgIGNvbnN0IHJ1bGVFbCA9IGJ5SWQoJ2RpZmYtcnVsZS1zdW1tYXJ5Jyk7XG5cbiAgICBpZiAodkNmZy5zdXBwb3J0c1NpemVzKSB7XG4gICAgICBiYWNrTGFiZWwudGV4dENvbnRlbnQgPSBiLmdyaWRTaXplQmFjaztcbiAgICAgIHN0ZXBQaWxsLnRleHRDb250ZW50ID0gYi5zdGVwM29mMztcbiAgICAgIHNlbFBpbGwudGV4dENvbnRlbnQgPSBgJHt2dC5zaG9ydE5hbWV9IFx1MDBCNyAke3RoaXMuc2VsZWN0ZWRTaXplfVx1MDBENyR7dGhpcy5zZWxlY3RlZFNpemV9YDtcbiAgICB9IGVsc2Uge1xuICAgICAgYmFja0xhYmVsLnRleHRDb250ZW50ID0gYi52YXJpYW50c0JhY2s7XG4gICAgICBzdGVwUGlsbC50ZXh0Q29udGVudCA9IGIuc3RlcDJvZjI7XG4gICAgICBzZWxQaWxsLnRleHRDb250ZW50ID0gYCR7dnQubmFtZX0gXHUwMEI3ICR7dnQuc2l6ZVRhZ31gO1xuICAgIH1cbiAgICBydWxlRWwudGV4dENvbnRlbnQgPSB2dC5ydWxlU3VtbWFyeTtcbiAgICB0aGlzLnJlbmRlckRpZmZpY3VsdHlDYXJkcygpO1xuICB9XG5cbiAgcHJpdmF0ZSBzdGFydE5ld0dhbWUoXG4gICAgdmFyaWFudDogVmFyaWFudElkLFxuICAgIHNpemU6IEdyaWRTaXplLFxuICAgIGRpZmZpY3VsdHk6IERpZmZpY3VsdHlJZFxuICApOiB2b2lkIHtcbiAgICBjb25zdCB2Q2ZnID0gZ2V0VmFyaWFudENvbmZpZyh2YXJpYW50KTtcbiAgICB0aGlzLnNlbGVjdGVkVmFyaWFudCA9IHZhcmlhbnQ7XG4gICAgdGhpcy5zZWxlY3RlZFNpemUgPSB2Q2ZnLnN1cHBvcnRzU2l6ZXMgPyBzaXplIDogdkNmZy5kZWZhdWx0U2l6ZTtcbiAgICB0aGlzLnNlbGVjdGVkRGlmZmljdWx0eSA9IGRpZmZpY3VsdHk7XG5cbiAgICBjb25zdCBwcm9nS2V5ID0gbWFrZVByb2dyZXNzaW9uS2V5KFxuICAgICAgdGhpcy5zZWxlY3RlZFZhcmlhbnQsXG4gICAgICB0aGlzLnNlbGVjdGVkU2l6ZSxcbiAgICAgIHRoaXMuc2VsZWN0ZWREaWZmaWN1bHR5XG4gICAgKTtcbiAgICBjb25zdCBuZXh0U3RhZ2UgPSAodGhpcy5wcm9ncmVzc2lvbltwcm9nS2V5XSA/PyAwKSArIDE7XG4gICAgdGhpcy5wcm9ncmVzc2lvbltwcm9nS2V5XSA9IG5leHRTdGFnZTtcbiAgICB2b2lkIHNhdmVQcm9ncmVzc2lvbih0aGlzLnByb2dyZXNzaW9uKTtcblxuICAgIHRoaXMucHV6emxlID0gZ2VuZXJhdGVQdXp6bGUoXG4gICAgICB0aGlzLnNlbGVjdGVkVmFyaWFudCxcbiAgICAgIHRoaXMuc2VsZWN0ZWRTaXplLFxuICAgICAgdGhpcy5zZWxlY3RlZERpZmZpY3VsdHksXG4gICAgICBuZXh0U3RhZ2VcbiAgICApO1xuICAgIHRoaXMucmVuZGVyRGlmZmljdWx0eUNhcmRzKCk7XG4gICAgdGhpcy5yZXNldEJvYXJkRnJvbVB1enpsZSgpO1xuICAgIHRoaXMuYm9hcmRDYW52YXMucmVzZXRWaWV3KCk7XG4gICAgdGhpcy5jbG9zZUFsbE1vZGFscygpO1xuICAgIHRoaXMuc2hvd1NjcmVlbigncGxheWluZycpO1xuICAgIHRoaXMuYnVpbGROdW1wYWQoKTtcbiAgICB0aGlzLnN5bmNWYXJpYW50TGVnZW5kKCk7XG4gICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICAgIHRoaXMucmVzaXplQm9hcmQoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVzdGFydEN1cnJlbnRQdXp6bGUoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIHRoaXMucmVzZXRCb2FyZEZyb21QdXp6bGUoKTtcbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG4gIH1cblxuICBwcml2YXRlIHJlc2V0Qm9hcmRGcm9tUHV6emxlKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBjb25zdCB7IHJvd3MsIGNvbHMgfSA9IHRoaXMucHV6emxlO1xuICAgIHRoaXMudmFsdWVzID0gdGhpcy5wdXp6bGUuZ2l2ZW5zLm1hcCgocm93KSA9PiByb3cuc2xpY2UoKSk7XG4gICAgdGhpcy5ub3RlcyA9IEFycmF5LmZyb20oeyBsZW5ndGg6IHJvd3MgfSwgKCkgPT5cbiAgICAgIEFycmF5LmZyb20oeyBsZW5ndGg6IGNvbHMgfSwgKCkgPT4gbmV3IFNldDxudW1iZXI+KCkpXG4gICAgKTtcbiAgICB0aGlzLndyb25nTWFzayA9IEFycmF5LmZyb20oeyBsZW5ndGg6IHJvd3MgfSwgKCkgPT5cbiAgICAgIG5ldyBBcnJheTxib29sZWFuPihjb2xzKS5maWxsKGZhbHNlKVxuICAgICk7XG4gICAgdGhpcy5oaXN0b3J5ID0gW107XG4gICAgdGhpcy5ub3Rlc01vZGUgPSBmYWxzZTtcbiAgICB0aGlzLmhpbnRzTGVmdCA9IHRoaXMucHV6emxlLnZhcmlhbnQgPT09ICdzYW11cmFpJyA/IDUgOiAzO1xuICAgIHRoaXMuaGludHNVc2VkID0gMDtcbiAgICB0aGlzLm1pc3Rha2VzID0gMDtcbiAgICB0aGlzLm1heE1pc3Rha2VzID0gdGhpcy5wdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknID8gNSA6IDM7XG4gICAgdGhpcy5saXZlU2NvcmUgPSAwO1xuICAgIHRoaXMuZmluYWxCcmVha2Rvd24gPSBudWxsO1xuICAgIHRoaXMuc2NvcmVTYXZlZEZvclJ1biA9IGZhbHNlO1xuICAgIHRoaXMuZWxhcHNlZFNlY29uZHMgPSAwO1xuICAgIHRoaXMuZmlsbGVkQ291bnQgPSAwO1xuICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgdGhpcy53b24gPSBmYWxzZTtcbiAgICB0aGlzLmdhbWVPdmVyID0gZmFsc2U7XG4gICAgdGhpcy5jb21wbGV0ZWRVbml0cy5jbGVhcigpO1xuICAgIHRoaXMuYm9hcmRDYW52YXMuY2xlYXJBbmltYXRpb25zKCk7XG5cbiAgICAvLyBTZWxlY3QgZmlyc3QgZW1wdHkgYWN0aXZlIGNlbGxcbiAgICB0aGlzLnNlbGVjdGVkUm93ID0gMDtcbiAgICB0aGlzLnNlbGVjdGVkQ29sID0gMDtcbiAgICBvdXRlcjogZm9yIChsZXQgciA9IDA7IHIgPCByb3dzOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgY29sczsgYysrKSB7XG4gICAgICAgIGlmIChpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpICYmIHRoaXMucHV6emxlLmdpdmVuc1tyXVtjXSA9PT0gMCkge1xuICAgICAgICAgIHRoaXMuc2VsZWN0ZWRSb3cgPSByO1xuICAgICAgICAgIHRoaXMuc2VsZWN0ZWRDb2wgPSBjO1xuICAgICAgICAgIGJyZWFrIG91dGVyO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIHRoaXMuc3luY05vdGVzQnV0dG9uKCk7XG4gIH1cblxuICBwcml2YXRlIGJ1aWxkTnVtcGFkKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBjb25zdCBtYXhEaWdpdCA9IHRoaXMucHV6emxlLm1heERpZ2l0O1xuICAgIGNvbnN0IHBhZCA9IGJ5SWQoJ251bXBhZCcpO1xuICAgIHBhZC5pbm5lckhUTUwgPSAnJztcbiAgICBwYWQuY2xhc3NOYW1lID0gJ251bXBhZCc7XG4gICAgaWYgKG1heERpZ2l0ID09PSA0KSBwYWQuY2xhc3NMaXN0LmFkZCgnY29scy00Jyk7XG4gICAgZWxzZSBpZiAobWF4RGlnaXQgPT09IDYpIHBhZC5jbGFzc0xpc3QuYWRkKCdjb2xzLTYnKTtcbiAgICBlbHNlIGlmIChtYXhEaWdpdCA9PT0gOSkgcGFkLmNsYXNzTGlzdC5hZGQoJ2NvbHMtOScpO1xuICAgIGVsc2UgaWYgKG1heERpZ2l0ID09PSAxMikgcGFkLmNsYXNzTGlzdC5hZGQoJ2NvbHMtNi0ycm93Jyk7XG4gICAgZWxzZSBwYWQuY2xhc3NMaXN0LmFkZCgnY29scy04LTJyb3cnKTtcblxuICAgIGZvciAobGV0IGQgPSAxOyBkIDw9IG1heERpZ2l0OyBkKyspIHtcbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLnR5cGUgPSAnYnV0dG9uJztcbiAgICAgIGJ0bi5jbGFzc05hbWUgPSAnbnVtLWJ0bic7XG4gICAgICBidG4uZGF0YXNldC5kaWdpdCA9IFN0cmluZyhkKTtcbiAgICAgIGJ0bi5pbm5lckhUTUwgPSBgPHNwYW4+JHtkaWdpdFRvU3ltYm9sKGQpfTwvc3Bhbj48c3BhbiBjbGFzcz1cIm51bS1yZW1cIiBpZD1cIm51bS1yZW0tJHtkfVwiPjwvc3Bhbj5gO1xuICAgICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICAgIHRoaXMuZW50ZXJEaWdpdChkKTtcbiAgICAgIH0pO1xuICAgICAgcGFkLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgfVxuICAgIHRoaXMudXBkYXRlTnVtcGFkQ291bnRzKCk7XG4gIH1cblxuICBwcml2YXRlIHVwZGF0ZU51bXBhZENvdW50cygpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgY29uc3QgeyByb3dzLCBjb2xzLCBtYXhEaWdpdCB9ID0gdGhpcy5wdXp6bGU7XG4gICAgY29uc3QgdG90YWxOZWVkZWQgPSBuZXcgSW50MzJBcnJheShtYXhEaWdpdCArIDEpO1xuICAgIGNvbnN0IHBsYWNlZCA9IG5ldyBJbnQzMkFycmF5KG1heERpZ2l0ICsgMSk7XG5cbiAgICBmb3IgKGxldCByID0gMDsgciA8IHJvd3M7IHIrKykge1xuICAgICAgZm9yIChsZXQgYyA9IDA7IGMgPCBjb2xzOyBjKyspIHtcbiAgICAgICAgaWYgKCFpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpKSBjb250aW51ZTtcbiAgICAgICAgY29uc3Qgc29sID0gdGhpcy5wdXp6bGUuc29sdXRpb25bcl1bY107XG4gICAgICAgIGlmIChzb2wgPj0gMSAmJiBzb2wgPD0gbWF4RGlnaXQpIHRvdGFsTmVlZGVkW3NvbF0rKztcbiAgICAgICAgY29uc3QgdiA9IHRoaXMudmFsdWVzW3JdW2NdO1xuICAgICAgICBpZiAodiA+PSAxICYmIHYgPD0gbWF4RGlnaXQgJiYgIXRoaXMud3JvbmdNYXNrW3JdW2NdKSB7XG4gICAgICAgICAgcGxhY2VkW3ZdKys7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICBjb25zdCBwYWQgPSBieUlkKCdudW1wYWQnKTtcbiAgICBmb3IgKGxldCBkID0gMTsgZCA8PSBtYXhEaWdpdDsgZCsrKSB7XG4gICAgICBjb25zdCByZW0gPSBNYXRoLm1heCgwLCB0b3RhbE5lZWRlZFtkXSAtIHBsYWNlZFtkXSk7XG4gICAgICBjb25zdCBidG4gPSBwYWQucXVlcnlTZWxlY3RvcjxIVE1MQnV0dG9uRWxlbWVudD4oYFtkYXRhLWRpZ2l0PVwiJHtkfVwiXWApO1xuICAgICAgaWYgKCFidG4pIGNvbnRpbnVlO1xuICAgICAgYnRuLmNsYXNzTGlzdC50b2dnbGUoJ2NvbXBsZXRlZCcsIHJlbSA9PT0gMCk7XG4gICAgICBjb25zdCByZW1FbCA9IGJ0bi5xdWVyeVNlbGVjdG9yPEhUTUxFbGVtZW50PignLm51bS1yZW0nKTtcbiAgICAgIGlmIChyZW1FbCkgcmVtRWwudGV4dENvbnRlbnQgPSByZW0gPiAwID8gU3RyaW5nKHJlbSkgOiAnJztcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHN5bmNWYXJpYW50TGVnZW5kKCk6IHZvaWQge1xuICAgIGNvbnN0IGVsID0gYnlJZCgndmFyaWFudC1sZWdlbmQnKTtcbiAgICBjb25zdCB6b29tQmFyID0gYnlJZCgnem9vbS1iYXInKTtcbiAgICBpZiAoIXRoaXMucHV6emxlKSB7XG4gICAgICBlbC5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIHpvb21CYXIuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgaXNTYW11cmFpID0gdGhpcy5wdXp6bGUudmFyaWFudCA9PT0gJ3NhbXVyYWknO1xuICAgIHpvb21CYXIuY2xhc3NMaXN0LnRvZ2dsZSgnaGlkZGVuJywgIWlzU2FtdXJhaSk7XG4gICAgdGhpcy5zeW5jWm9vbUxhYmVsKHRoaXMuYm9hcmRDYW52YXMuZ2V0Wm9vbSgpKTtcblxuICAgIGNvbnN0IGxlZ2VuZEh0bWwgPSBnZXRCdW5kbGUodGhpcy5zZXR0aW5ncy5sYW5ndWFnZSkudmFyaWFudHNbdGhpcy5wdXp6bGUudmFyaWFudF0ubGVnZW5kSHRtbDtcbiAgICBpZiAoIWxlZ2VuZEh0bWwpIHtcbiAgICAgIGVsLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBlbC5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICBlbC5pbm5lckhUTUwgPSBsZWdlbmRIdG1sO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jWm9vbUxhYmVsKHo6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IGxhYmVsID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3pvb20tbGFiZWwnKTtcbiAgICBpZiAobGFiZWwpIGxhYmVsLnRleHRDb250ZW50ID0gYCR7TWF0aC5yb3VuZCh6ICogMTAwKX0lYDtcbiAgfVxuXG4gIHB1YmxpYyBzZWxlY3RDZWxsKHJvdzogbnVtYmVyLCBjb2w6IG51bWJlcik6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgdGhpcy5wYXVzZWQgfHwgdGhpcy5nYW1lT3ZlcikgcmV0dXJuO1xuICAgIGlmICghaXNBY3RpdmVDZWxsKHRoaXMucHV6emxlLCByb3csIGNvbCkpIHJldHVybjtcbiAgICB0aGlzLnNlbGVjdGVkUm93ID0gcm93O1xuICAgIHRoaXMuc2VsZWN0ZWRDb2wgPSBjb2w7XG4gICAgdGhpcy5hdWRpby5wbGF5KCd0YXAnKTtcbiAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICB9XG5cbiAgcHVibGljIGVudGVyRGlnaXQoZGlnaXQ6IG51bWJlcik6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgdGhpcy5wYXVzZWQgfHwgdGhpcy5nYW1lT3ZlcikgcmV0dXJuO1xuICAgIGlmIChkaWdpdCA8IDEgfHwgZGlnaXQgPiB0aGlzLnB1enpsZS5tYXhEaWdpdCkgcmV0dXJuO1xuICAgIGNvbnN0IHIgPSB0aGlzLnNlbGVjdGVkUm93O1xuICAgIGNvbnN0IGMgPSB0aGlzLnNlbGVjdGVkQ29sO1xuICAgIGlmICghaXNBY3RpdmVDZWxsKHRoaXMucHV6emxlLCByLCBjKSkgcmV0dXJuO1xuXG4gICAgaWYgKHRoaXMucHV6emxlLmdpdmVuc1tyXVtjXSA+IDApIHJldHVybjtcbiAgICBpZiAodGhpcy52YWx1ZXNbcl1bY10gPT09IHRoaXMucHV6emxlLnNvbHV0aW9uW3JdW2NdICYmICF0aGlzLndyb25nTWFza1tyXVtjXSkge1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IHByZXZWYWx1ZSA9IHRoaXMudmFsdWVzW3JdW2NdO1xuICAgIGNvbnN0IHByZXZOb3RlcyA9IEFycmF5LmZyb20odGhpcy5ub3Rlc1tyXVtjXSk7XG5cbiAgICBpZiAodGhpcy5ub3Rlc01vZGUpIHtcbiAgICAgIGlmIChwcmV2VmFsdWUgPiAwKSB7XG4gICAgICAgIHRoaXMudmFsdWVzW3JdW2NdID0gMDtcbiAgICAgICAgdGhpcy53cm9uZ01hc2tbcl1bY10gPSBmYWxzZTtcbiAgICAgIH1cbiAgICAgIGlmICh0aGlzLm5vdGVzW3JdW2NdLmhhcyhkaWdpdCkpIHtcbiAgICAgICAgdGhpcy5ub3Rlc1tyXVtjXS5kZWxldGUoZGlnaXQpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5ub3Rlc1tyXVtjXS5hZGQoZGlnaXQpO1xuICAgICAgfVxuICAgICAgdGhpcy5oaXN0b3J5LnB1c2goe1xuICAgICAgICByb3c6IHIsXG4gICAgICAgIGNvbDogYyxcbiAgICAgICAgcHJldlZhbHVlLFxuICAgICAgICBwcmV2Tm90ZXMsXG4gICAgICAgIG5ld1ZhbHVlOiAwLFxuICAgICAgICBuZXdOb3RlczogQXJyYXkuZnJvbSh0aGlzLm5vdGVzW3JdW2NdKSxcbiAgICAgICAgd2FzQ29ycmVjdDogZmFsc2UsXG4gICAgICAgIGNsZWFyZWRQZWVyTm90ZXM6IFtdLFxuICAgICAgfSk7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ25vdGUnKTtcbiAgICAgIHRoaXMuc3luY1BsYXlpbmdIVUQoKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCBpc0NvcnJlY3QgPSB0aGlzLnB1enpsZS5zb2x1dGlvbltyXVtjXSA9PT0gZGlnaXQ7XG4gICAgdGhpcy52YWx1ZXNbcl1bY10gPSBkaWdpdDtcbiAgICB0aGlzLm5vdGVzW3JdW2NdLmNsZWFyKCk7XG4gICAgdGhpcy53cm9uZ01hc2tbcl1bY10gPSAhaXNDb3JyZWN0O1xuXG4gICAgY29uc3QgY2xlYXJlZFBlZXJOb3RlczogQXJyYXk8eyByb3c6IG51bWJlcjsgY29sOiBudW1iZXI7IGRpZ2l0OiBudW1iZXIgfT4gPSBbXTtcblxuICAgIGlmIChpc0NvcnJlY3QpIHtcbiAgICAgIHRoaXMuZmlsbGVkQ291bnQgPSB0aGlzLmNvdW50Q29ycmVjdEZpbGxlZCgpO1xuICAgICAgY29uc3QgZGlmZk11bHQgPSBnZXREaWZmaWN1bHR5Q29uZmlnKHRoaXMucHV6emxlLmRpZmZpY3VsdHkpLm11bHRpcGxpZXI7XG4gICAgICB0aGlzLmxpdmVTY29yZSArPSAyMCAqIGRpZmZNdWx0O1xuXG4gICAgICBpZiAodGhpcy5zZXR0aW5ncy5hdXRvQ2xlYXJOb3Rlcykge1xuICAgICAgICB0aGlzLmNsZWFyUGVlck5vdGVzKHIsIGMsIGRpZ2l0LCBjbGVhcmVkUGVlck5vdGVzKTtcbiAgICAgIH1cblxuICAgICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyUHVsc2UociwgYywgJ3BsYWNlJyk7XG4gICAgICB0aGlzLmNoZWNrTmV3bHlDb21wbGV0ZWRVbml0cyhyLCBjLCBkaWZmTXVsdCk7XG4gICAgICB0aGlzLmF1ZGlvLnBsYXkoJ3BsYWNlJyk7XG4gICAgICBuYXZpZ2F0b3IudmlicmF0ZT8uKDEyKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5taXN0YWtlcysrO1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyUHVsc2UociwgYywgJ21pc3Rha2UnKTtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnbWlzdGFrZScpO1xuICAgICAgbmF2aWdhdG9yLnZpYnJhdGU/LihbMjAsIDMwLCAyMF0pO1xuICAgIH1cblxuICAgIHRoaXMuaGlzdG9yeS5wdXNoKHtcbiAgICAgIHJvdzogcixcbiAgICAgIGNvbDogYyxcbiAgICAgIHByZXZWYWx1ZSxcbiAgICAgIHByZXZOb3RlcyxcbiAgICAgIG5ld1ZhbHVlOiBkaWdpdCxcbiAgICAgIG5ld05vdGVzOiBbXSxcbiAgICAgIHdhc0NvcnJlY3Q6IGlzQ29ycmVjdCxcbiAgICAgIGNsZWFyZWRQZWVyTm90ZXMsXG4gICAgfSk7XG5cbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG5cbiAgICBpZiAoaXNDb3JyZWN0ICYmIHRoaXMuZmlsbGVkQ291bnQgPj0gdGhpcy5wdXp6bGUudG90YWxCbGFua3MpIHtcbiAgICAgIHRoaXMuaGFuZGxlVmljdG9yeSgpO1xuICAgIH0gZWxzZSBpZiAoIWlzQ29ycmVjdCAmJiB0aGlzLm1pc3Rha2VzID49IHRoaXMubWF4TWlzdGFrZXMpIHtcbiAgICAgIHRoaXMuaGFuZGxlTWlzdGFrZUxpbWl0KCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBjbGVhclBlZXJOb3RlcyhcbiAgICByOiBudW1iZXIsXG4gICAgYzogbnVtYmVyLFxuICAgIGRpZ2l0OiBudW1iZXIsXG4gICAgb3V0OiBBcnJheTx7IHJvdzogbnVtYmVyOyBjb2w6IG51bWJlcjsgZGlnaXQ6IG51bWJlciB9PlxuICApOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgZm9yIChjb25zdCBbcHIsIHBjXSBvZiBnZXRQZWVycyh0aGlzLnB1enpsZSwgciwgYykpIHtcbiAgICAgIGlmICh0aGlzLm5vdGVzW3ByXVtwY10uaGFzKGRpZ2l0KSkge1xuICAgICAgICB0aGlzLm5vdGVzW3ByXVtwY10uZGVsZXRlKGRpZ2l0KTtcbiAgICAgICAgb3V0LnB1c2goeyByb3c6IHByLCBjb2w6IHBjLCBkaWdpdCB9KTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGNoZWNrVW5pdENlbGxzKFxuICAgIGtleTogc3RyaW5nLFxuICAgIGNlbGxzOiBBcnJheTxbbnVtYmVyLCBudW1iZXJdPixcbiAgICBib251czogbnVtYmVyXG4gICk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgdGhpcy5jb21wbGV0ZWRVbml0cy5oYXMoa2V5KSkgcmV0dXJuO1xuICAgIGZvciAoY29uc3QgW3JyLCBjY10gb2YgY2VsbHMpIHtcbiAgICAgIGlmICh0aGlzLnZhbHVlc1tycl1bY2NdICE9PSB0aGlzLnB1enpsZS5zb2x1dGlvbltycl1bY2NdKSByZXR1cm47XG4gICAgfVxuICAgIHRoaXMuY29tcGxldGVkVW5pdHMuYWRkKGtleSk7XG4gICAgdGhpcy5saXZlU2NvcmUgKz0gYm9udXM7XG4gICAgZm9yIChjb25zdCBbcnIsIGNjXSBvZiBjZWxscykge1xuICAgICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyUHVsc2UocnIsIGNjLCAndW5pdCcpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgY2hlY2tOZXdseUNvbXBsZXRlZFVuaXRzKHI6IG51bWJlciwgYzogbnVtYmVyLCBkaWZmTXVsdDogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIGNvbnN0IHsgdmFyaWFudCwgc2l6ZSwgYm94Um93cywgYm94Q29scyB9ID0gdGhpcy5wdXp6bGU7XG5cbiAgICBpZiAodmFyaWFudCA9PT0gJ2N1YmVuZXQnKSB7XG4gICAgICBmb3IgKGNvbnN0IGYgb2YgQ1VCRV9GQUNFUykge1xuICAgICAgICBpZiAociA+PSBmLnIwICYmIHIgPCBmLnIwICsgMyAmJiBjID49IGYuYzAgJiYgYyA8IGYuYzAgKyAzKSB7XG4gICAgICAgICAgY29uc3QgY2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICAgICAgZm9yIChsZXQgcnIgPSBmLnIwOyByciA8IGYucjAgKyAzOyBycisrKSB7XG4gICAgICAgICAgICBmb3IgKGxldCBjYyA9IGYuYzA7IGNjIDwgZi5jMCArIDM7IGNjKyspIGNlbGxzLnB1c2goW3JyLCBjY10pO1xuICAgICAgICAgIH1cbiAgICAgICAgICB0aGlzLmNoZWNrVW5pdENlbGxzKGBmYWNlLSR7Zi5pZH1gLCBjZWxscywgNzAgKiBkaWZmTXVsdCk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBpZiAodmFyaWFudCA9PT0gJ3NhbXVyYWknKSB7XG4gICAgICBmb3IgKGNvbnN0IHNnIG9mIFNBTVVSQUlfU1VCR1JJRFMpIHtcbiAgICAgICAgaWYgKHIgPj0gc2cucjAgJiYgciA8IHNnLnIwICsgOSAmJiBjID49IHNnLmMwICYmIGMgPCBzZy5jMCArIDkpIHtcbiAgICAgICAgICBjb25zdCByb3dDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgICAgICBjb25zdCBjb2xDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDk7IGkrKykge1xuICAgICAgICAgICAgcm93Q2VsbHMucHVzaChbciwgc2cuYzAgKyBpXSk7XG4gICAgICAgICAgICBjb2xDZWxscy5wdXNoKFtzZy5yMCArIGksIGNdKTtcbiAgICAgICAgICB9XG4gICAgICAgICAgdGhpcy5jaGVja1VuaXRDZWxscyhgcyR7c2cuaWR9LXIke3J9YCwgcm93Q2VsbHMsIDUwICogZGlmZk11bHQpO1xuICAgICAgICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYHMke3NnLmlkfS1jJHtjfWAsIGNvbENlbGxzLCA1MCAqIGRpZmZNdWx0KTtcblxuICAgICAgICAgIGNvbnN0IGJyMCA9IHNnLnIwICsgTWF0aC5mbG9vcigociAtIHNnLnIwKSAvIDMpICogMztcbiAgICAgICAgICBjb25zdCBiYzAgPSBzZy5jMCArIE1hdGguZmxvb3IoKGMgLSBzZy5jMCkgLyAzKSAqIDM7XG4gICAgICAgICAgY29uc3QgYm94Q2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICAgICAgZm9yIChsZXQgcnIgPSBicjA7IHJyIDwgYnIwICsgMzsgcnIrKykge1xuICAgICAgICAgICAgZm9yIChsZXQgY2MgPSBiYzA7IGNjIDwgYmMwICsgMzsgY2MrKykgYm94Q2VsbHMucHVzaChbcnIsIGNjXSk7XG4gICAgICAgICAgfVxuICAgICAgICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYHMtYm94LSR7YnIwfS0ke2JjMH1gLCBib3hDZWxscywgNjAgKiBkaWZmTXVsdCk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICAvLyBTdGFuZGFyZCByZWN0YW5ndWxhci9zcXVhcmUgdmFyaWFudHNcbiAgICBjb25zdCByb3dDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICBjb25zdCBjb2xDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHNpemU7IGkrKykge1xuICAgICAgcm93Q2VsbHMucHVzaChbciwgaV0pO1xuICAgICAgY29sQ2VsbHMucHVzaChbaSwgY10pO1xuICAgIH1cbiAgICB0aGlzLmNoZWNrVW5pdENlbGxzKGByLSR7cn1gLCByb3dDZWxscywgNTAgKiBkaWZmTXVsdCk7XG4gICAgdGhpcy5jaGVja1VuaXRDZWxscyhgYy0ke2N9YCwgY29sQ2VsbHMsIDUwICogZGlmZk11bHQpO1xuXG4gICAgaWYgKHZhcmlhbnQgPT09ICdqaWdzYXcnICYmIHRoaXMucHV6emxlLnJlZ2lvbk1hcCkge1xuICAgICAgY29uc3QgcmVnID0gdGhpcy5wdXp6bGUucmVnaW9uTWFwW3JdW2NdO1xuICAgICAgY29uc3QgcmVnQ2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICBmb3IgKGxldCByciA9IDA7IHJyIDwgc2l6ZTsgcnIrKykge1xuICAgICAgICBmb3IgKGxldCBjYyA9IDA7IGNjIDwgc2l6ZTsgY2MrKykge1xuICAgICAgICAgIGlmICh0aGlzLnB1enpsZS5yZWdpb25NYXBbcnJdW2NjXSA9PT0gcmVnKSByZWdDZWxscy5wdXNoKFtyciwgY2NdKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgdGhpcy5jaGVja1VuaXRDZWxscyhgcmVnLSR7cmVnfWAsIHJlZ0NlbGxzLCA2MCAqIGRpZmZNdWx0KTtcbiAgICB9IGVsc2Uge1xuICAgICAgY29uc3QgYnIgPSBNYXRoLmZsb29yKHIgLyBib3hSb3dzKTtcbiAgICAgIGNvbnN0IGJjID0gTWF0aC5mbG9vcihjIC8gYm94Q29scyk7XG4gICAgICBjb25zdCBib3hDZWxsczogQXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXTtcbiAgICAgIGZvciAobGV0IHJyID0gYnIgKiBib3hSb3dzOyByciA8IChiciArIDEpICogYm94Um93czsgcnIrKykge1xuICAgICAgICBmb3IgKGxldCBjYyA9IGJjICogYm94Q29sczsgY2MgPCAoYmMgKyAxKSAqIGJveENvbHM7IGNjKyspIHtcbiAgICAgICAgICBib3hDZWxscy5wdXNoKFtyciwgY2NdKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgdGhpcy5jaGVja1VuaXRDZWxscyhgYi0ke2JyfS0ke2JjfWAsIGJveENlbGxzLCA2MCAqIGRpZmZNdWx0KTtcbiAgICB9XG5cbiAgICBpZiAodmFyaWFudCA9PT0gJ3dpbmRvdycpIHtcbiAgICAgIGNvbnN0IHdJZHggPSBnZXRXaW5kb3dJbmRleChyLCBjKTtcbiAgICAgIGlmICh3SWR4ICE9PSAtMSkge1xuICAgICAgICBjb25zdCB3ID0gV0lORE9XX0JPWEVTW3dJZHhdO1xuICAgICAgICBjb25zdCB3Q2VsbHM6IEFycmF5PFtudW1iZXIsIG51bWJlcl0+ID0gW107XG4gICAgICAgIGZvciAobGV0IHJyID0gdy5yMDsgcnIgPCB3LnIwICsgMzsgcnIrKykge1xuICAgICAgICAgIGZvciAobGV0IGNjID0gdy5jMDsgY2MgPCB3LmMwICsgMzsgY2MrKykgd0NlbGxzLnB1c2goW3JyLCBjY10pO1xuICAgICAgICB9XG4gICAgICAgIHRoaXMuY2hlY2tVbml0Q2VsbHMoYHdpbi0ke3dJZHh9YCwgd0NlbGxzLCA3MCAqIGRpZmZNdWx0KTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGNvdW50Q29ycmVjdEZpbGxlZCgpOiBudW1iZXIge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybiAwO1xuICAgIGxldCBjb3VudCA9IDA7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCB0aGlzLnB1enpsZS5yb3dzOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgdGhpcy5wdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgIGlmIChcbiAgICAgICAgICBpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpICYmXG4gICAgICAgICAgdGhpcy5wdXp6bGUuZ2l2ZW5zW3JdW2NdID09PSAwICYmXG4gICAgICAgICAgdGhpcy52YWx1ZXNbcl1bY10gPT09IHRoaXMucHV6emxlLnNvbHV0aW9uW3JdW2NdICYmXG4gICAgICAgICAgIXRoaXMud3JvbmdNYXNrW3JdW2NdXG4gICAgICAgICkge1xuICAgICAgICAgIGNvdW50Kys7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIGNvdW50O1xuICB9XG5cbiAgcHJpdmF0ZSB1bmRvTW92ZSgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlIHx8IHRoaXMucGF1c2VkIHx8IHRoaXMuZ2FtZU92ZXIpIHJldHVybjtcbiAgICBjb25zdCBsYXN0ID0gdGhpcy5oaXN0b3J5LnBvcCgpO1xuICAgIGlmICghbGFzdCkgcmV0dXJuO1xuXG4gICAgdGhpcy52YWx1ZXNbbGFzdC5yb3ddW2xhc3QuY29sXSA9IGxhc3QucHJldlZhbHVlO1xuICAgIHRoaXMubm90ZXNbbGFzdC5yb3ddW2xhc3QuY29sXSA9IG5ldyBTZXQobGFzdC5wcmV2Tm90ZXMpO1xuICAgIHRoaXMud3JvbmdNYXNrW2xhc3Qucm93XVtsYXN0LmNvbF0gPVxuICAgICAgbGFzdC5wcmV2VmFsdWUgPiAwICYmIGxhc3QucHJldlZhbHVlICE9PSB0aGlzLnB1enpsZS5zb2x1dGlvbltsYXN0LnJvd11bbGFzdC5jb2xdO1xuXG4gICAgZm9yIChjb25zdCBpdGVtIG9mIGxhc3QuY2xlYXJlZFBlZXJOb3Rlcykge1xuICAgICAgdGhpcy5ub3Rlc1tpdGVtLnJvd11baXRlbS5jb2xdLmFkZChpdGVtLmRpZ2l0KTtcbiAgICB9XG5cbiAgICB0aGlzLnNlbGVjdGVkUm93ID0gbGFzdC5yb3c7XG4gICAgdGhpcy5zZWxlY3RlZENvbCA9IGxhc3QuY29sO1xuICAgIHRoaXMuZmlsbGVkQ291bnQgPSB0aGlzLmNvdW50Q29ycmVjdEZpbGxlZCgpO1xuICAgIHRoaXMuYXVkaW8ucGxheSgnZXJhc2UnKTtcbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG4gIH1cblxuICBwcml2YXRlIGVyYXNlU2VsZWN0ZWQoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSB8fCB0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG4gICAgY29uc3QgciA9IHRoaXMuc2VsZWN0ZWRSb3c7XG4gICAgY29uc3QgYyA9IHRoaXMuc2VsZWN0ZWRDb2w7XG4gICAgaWYgKCFpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpIHx8IHRoaXMucHV6emxlLmdpdmVuc1tyXVtjXSA+IDApIHJldHVybjtcbiAgICBjb25zdCBwcmV2VmFsdWUgPSB0aGlzLnZhbHVlc1tyXVtjXTtcbiAgICBjb25zdCBwcmV2Tm90ZXMgPSBBcnJheS5mcm9tKHRoaXMubm90ZXNbcl1bY10pO1xuICAgIGlmIChwcmV2VmFsdWUgPT09IDAgJiYgcHJldk5vdGVzLmxlbmd0aCA9PT0gMCkgcmV0dXJuO1xuXG4gICAgdGhpcy52YWx1ZXNbcl1bY10gPSAwO1xuICAgIHRoaXMud3JvbmdNYXNrW3JdW2NdID0gZmFsc2U7XG4gICAgdGhpcy5ub3Rlc1tyXVtjXS5jbGVhcigpO1xuICAgIHRoaXMuaGlzdG9yeS5wdXNoKHtcbiAgICAgIHJvdzogcixcbiAgICAgIGNvbDogYyxcbiAgICAgIHByZXZWYWx1ZSxcbiAgICAgIHByZXZOb3RlcyxcbiAgICAgIG5ld1ZhbHVlOiAwLFxuICAgICAgbmV3Tm90ZXM6IFtdLFxuICAgICAgd2FzQ29ycmVjdDogZmFsc2UsXG4gICAgICBjbGVhcmVkUGVlck5vdGVzOiBbXSxcbiAgICB9KTtcbiAgICB0aGlzLmZpbGxlZENvdW50ID0gdGhpcy5jb3VudENvcnJlY3RGaWxsZWQoKTtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ2VyYXNlJyk7XG4gICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICB9XG5cbiAgcHJpdmF0ZSB0b2dnbGVOb3Rlc01vZGUoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMucGF1c2VkIHx8IHRoaXMuZ2FtZU92ZXIpIHJldHVybjtcbiAgICB0aGlzLm5vdGVzTW9kZSA9ICF0aGlzLm5vdGVzTW9kZTtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ2J0bicpO1xuICAgIHRoaXMuc3luY05vdGVzQnV0dG9uKCk7XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgc3luY05vdGVzQnV0dG9uKCk6IHZvaWQge1xuICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUodGhpcy5zZXR0aW5ncy5sYW5ndWFnZSk7XG4gICAgY29uc3QgYnRuID0gYnlJZCgnYnRuLW5vdGVzJyk7XG4gICAgY29uc3QgYmFkZ2UgPSBieUlkKCdub3Rlcy1iYWRnZScpO1xuICAgIGJ0bi5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCB0aGlzLm5vdGVzTW9kZSk7XG4gICAgYnRuLnNldEF0dHJpYnV0ZSgnYXJpYS1wcmVzc2VkJywgU3RyaW5nKHRoaXMubm90ZXNNb2RlKSk7XG4gICAgYmFkZ2UudGV4dENvbnRlbnQgPSB0aGlzLm5vdGVzTW9kZSA/IGIubm90ZXNPbiA6IGIubm90ZXNPZmY7XG4gIH1cblxuICBwcml2YXRlIHVzZUhpbnQoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSB8fCB0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm47XG4gICAgaWYgKHRoaXMuaGludHNMZWZ0IDw9IDApIHtcbiAgICAgIHRoaXMuYXVkaW8ucGxheSgnbWlzdGFrZScpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGxldCB0YXJnZXRSID0gdGhpcy5zZWxlY3RlZFJvdztcbiAgICBsZXQgdGFyZ2V0QyA9IHRoaXMuc2VsZWN0ZWRDb2w7XG4gICAgY29uc3QgaXNVbnNvbHZlZCA9IChyOiBudW1iZXIsIGM6IG51bWJlcikgPT5cbiAgICAgIGlzQWN0aXZlQ2VsbCh0aGlzLnB1enpsZSEsIHIsIGMpICYmXG4gICAgICB0aGlzLnB1enpsZSEuZ2l2ZW5zW3JdW2NdID09PSAwICYmXG4gICAgICAodGhpcy52YWx1ZXNbcl1bY10gIT09IHRoaXMucHV6emxlIS5zb2x1dGlvbltyXVtjXSB8fCB0aGlzLndyb25nTWFza1tyXVtjXSk7XG5cbiAgICBpZiAoIWlzVW5zb2x2ZWQodGFyZ2V0UiwgdGFyZ2V0QykpIHtcbiAgICAgIGxldCBmb3VuZCA9IGZhbHNlO1xuICAgICAgZm9yIChsZXQgciA9IDA7IHIgPCB0aGlzLnB1enpsZS5yb3dzICYmICFmb3VuZDsgcisrKSB7XG4gICAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgdGhpcy5wdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgICAgaWYgKGlzVW5zb2x2ZWQociwgYykpIHtcbiAgICAgICAgICAgIHRhcmdldFIgPSByO1xuICAgICAgICAgICAgdGFyZ2V0QyA9IGM7XG4gICAgICAgICAgICBmb3VuZCA9IHRydWU7XG4gICAgICAgICAgICBicmVhaztcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmICghZm91bmQpIHJldHVybjtcbiAgICB9XG5cbiAgICB0aGlzLmhpbnRzTGVmdC0tO1xuICAgIHRoaXMuaGludHNVc2VkKys7XG4gICAgdGhpcy5zZWxlY3RlZFJvdyA9IHRhcmdldFI7XG4gICAgdGhpcy5zZWxlY3RlZENvbCA9IHRhcmdldEM7XG4gICAgY29uc3QgY29ycmVjdERpZ2l0ID0gdGhpcy5wdXp6bGUuc29sdXRpb25bdGFyZ2V0Ul1bdGFyZ2V0Q107XG4gICAgdGhpcy52YWx1ZXNbdGFyZ2V0Ul1bdGFyZ2V0Q10gPSBjb3JyZWN0RGlnaXQ7XG4gICAgdGhpcy53cm9uZ01hc2tbdGFyZ2V0Ul1bdGFyZ2V0Q10gPSBmYWxzZTtcbiAgICB0aGlzLm5vdGVzW3RhcmdldFJdW3RhcmdldENdLmNsZWFyKCk7XG4gICAgaWYgKHRoaXMuc2V0dGluZ3MuYXV0b0NsZWFyTm90ZXMpIHtcbiAgICAgIHRoaXMuY2xlYXJQZWVyTm90ZXModGFyZ2V0UiwgdGFyZ2V0QywgY29ycmVjdERpZ2l0LCBbXSk7XG4gICAgfVxuXG4gICAgdGhpcy5maWxsZWRDb3VudCA9IHRoaXMuY291bnRDb3JyZWN0RmlsbGVkKCk7XG4gICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyUHVsc2UodGFyZ2V0UiwgdGFyZ2V0QywgJ2hpbnQnKTtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ2hpbnQnKTtcbiAgICB0aGlzLnN5bmNQbGF5aW5nSFVEKCk7XG5cbiAgICBpZiAodGhpcy5maWxsZWRDb3VudCA+PSB0aGlzLnB1enpsZS50b3RhbEJsYW5rcykge1xuICAgICAgdGhpcy5oYW5kbGVWaWN0b3J5KCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVWaWN0b3J5KCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICB0aGlzLndvbiA9IHRydWU7XG4gICAgdGhpcy5nYW1lT3ZlciA9IHRydWU7XG4gICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICB0aGlzLmF1ZGlvLnBsYXkoJ2NvbXBsZXRlJyk7XG4gICAgdGhpcy5ib2FyZENhbnZhcy50cmlnZ2VyVmljdG9yeUJ1cnN0KCk7XG5cbiAgICBjb25zdCBicmVha2Rvd24gPSBjb21wdXRlQ29tcGxldGlvblNjb3JlKHtcbiAgICAgIHZhcmlhbnQ6IHRoaXMucHV6emxlLnZhcmlhbnQsXG4gICAgICBzaXplOiB0aGlzLnB1enpsZS5zaXplLFxuICAgICAgZGlmZmljdWx0eTogdGhpcy5wdXp6bGUuZGlmZmljdWx0eSxcbiAgICAgIGVsYXBzZWRTZWNvbmRzOiB0aGlzLmVsYXBzZWRTZWNvbmRzLFxuICAgICAgbWlzdGFrZXM6IHRoaXMubWlzdGFrZXMsXG4gICAgICBoaW50c1VzZWQ6IHRoaXMuaGludHNVc2VkLFxuICAgICAgbGl2ZVNjb3JlOiB0aGlzLmxpdmVTY29yZSxcbiAgICB9KTtcbiAgICB0aGlzLmZpbmFsQnJlYWtkb3duID0gYnJlYWtkb3duO1xuICAgIHRoaXMubGl2ZVNjb3JlID0gYnJlYWtkb3duLnRvdGFsU2NvcmU7XG4gICAgaWYgKGJyZWFrZG93bi50b3RhbFNjb3JlID4gdGhpcy5iZXN0U2NvcmUpIHtcbiAgICAgIHRoaXMuYmVzdFNjb3JlID0gYnJlYWtkb3duLnRvdGFsU2NvcmU7XG4gICAgICB0aGlzLnN5bmNIb21lQmVzdCgpO1xuICAgIH1cblxuICAgIHRoaXMubGFzdFNhdmVXYXNOZXdSZWNvcmQgPSB0cnVlO1xuICAgIHRoaXMuc2hvd1Jlc3VsdE1vZGFsKHRydWUpO1xuICAgIHRoaXMuc3luY1BsYXlpbmdIVUQoKTtcbiAgICB2b2lkIHRoaXMuYXV0b1NhdmVWaWN0b3J5U2NvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgaGFuZGxlTWlzdGFrZUxpbWl0KCk6IHZvaWQge1xuICAgIHRoaXMud29uID0gZmFsc2U7XG4gICAgdGhpcy5nYW1lT3ZlciA9IHRydWU7XG4gICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICB0aGlzLnNob3dSZXN1bHRNb2RhbChmYWxzZSk7XG4gICAgdGhpcy5zeW5jUGxheWluZ0hVRCgpO1xuICB9XG5cbiAgcHJpdmF0ZSBzaG93UmVzdWx0TW9kYWwoaXNXaW46IGJvb2xlYW4pOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlKSByZXR1cm47XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcbiAgICBjb25zdCBkTmFtZSA9IGIuZGlmZmljdWx0aWVzW3RoaXMucHV6emxlLmRpZmZpY3VsdHldLm5hbWU7XG5cbiAgICBjb25zdCBpY29uID0gYnlJZCgncmVzdWx0LWljb24nKTtcbiAgICBjb25zdCB0aXRsZSA9IGJ5SWQoJ3Jlc3VsdC10aXRsZScpO1xuICAgIGNvbnN0IHN1YnRpdGxlID0gYnlJZCgncmVzdWx0LXN1YnRpdGxlJyk7XG4gICAgY29uc3QgYnJlYWtkb3duRWwgPSBieUlkKCdyZXN1bHQtYnJlYWtkb3duJyk7XG4gICAgY29uc3QgYXV0b3NhdmVCYW5uZXIgPSBieUlkKCdhdXRvc2F2ZS1iYW5uZXInKTtcbiAgICBjb25zdCBhdXRvc2F2ZVRleHQgPSBieUlkKCdhdXRvc2F2ZS10ZXh0Jyk7XG4gICAgY29uc3QgY29udGludWVCdG4gPSBieUlkKCdidG4tcmVzdWx0LWNvbnRpbnVlJyk7XG5cbiAgICBzdWJ0aXRsZS50ZXh0Q29udGVudCA9IGAke2Zvcm1hdFZhcmlhbnRNb2RlVGFnKGxhbmcsIHRoaXMucHV6emxlLnZhcmlhbnQsIHRoaXMucHV6emxlLnNpemUpfSBcdTAwQjcgJHtkTmFtZX0gJHtmb3JtYXRTdGFnZUNvbXBhY3QobGFuZywgdGhpcy5wdXp6bGUuc3RhZ2UpfSBcdTAwQjcgJHtmb3JtYXRUaW1lKHRoaXMuZWxhcHNlZFNlY29uZHMpfWA7XG5cbiAgICBpZiAoaXNXaW4gJiYgdGhpcy5maW5hbEJyZWFrZG93bikge1xuICAgICAgaWNvbi50ZXh0Q29udGVudCA9ICdcdTI2MDUnO1xuICAgICAgaWNvbi5jbGFzc05hbWUgPSAncmVzdWx0LWljb24nO1xuICAgICAgdGl0bGUudGV4dENvbnRlbnQgPSBiLnB1enpsZVNvbHZlZDtcbiAgICAgIGNvbnN0IGJkID0gdGhpcy5maW5hbEJyZWFrZG93bjtcbiAgICAgIGJyZWFrZG93bkVsLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2IuYmFzZVBsYWNlbWVudH08L3NwYW4+PHN0cm9uZz4rJHtiZC5iYXNlUG9pbnRzLnRvTG9jYWxlU3RyaW5nKCl9PC9zdHJvbmc+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJzY29yZS1saW5lXCI+PHNwYW4+JHtiLnRpbWVCb251c308L3NwYW4+PHN0cm9uZz4rJHtiZC50aW1lQm9udXMudG9Mb2NhbGVTdHJpbmcoKX08L3N0cm9uZz48L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2IuYWNjdXJhY3lCb251c308L3NwYW4+PHN0cm9uZz4rJHtiZC5hY2N1cmFjeUJvbnVzLnRvTG9jYWxlU3RyaW5nKCl9PC9zdHJvbmc+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJzY29yZS1saW5lXCI+PHNwYW4+JHtiLmRpZmZNdWx0aXBsaWVyfTwvc3Bhbj48c3Ryb25nPlx1MDBENyR7YmQuZGlmZmljdWx0eU11bHRpcGxpZXJ9PC9zdHJvbmc+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJzY29yZS1saW5lIHRvdGFsXCI+PHNwYW4+JHtiLmZpbmFsU2NvcmV9PC9zcGFuPjxzdHJvbmc+JHtiZC50b3RhbFNjb3JlLnRvTG9jYWxlU3RyaW5nKCl9PC9zdHJvbmc+PC9kaXY+XG4gICAgICBgO1xuICAgICAgYXV0b3NhdmVUZXh0LnRleHRDb250ZW50ID0gZm9ybWF0QXV0b1NhdmVkKFxuICAgICAgICBsYW5nLFxuICAgICAgICB0aGlzLm5pY2tuYW1lLFxuICAgICAgICB0aGlzLmxhc3RTYXZlV2FzTmV3UmVjb3JkXG4gICAgICApO1xuICAgICAgYXV0b3NhdmVCYW5uZXIuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgICBjb250aW51ZUJ0bi5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB9IGVsc2Uge1xuICAgICAgaWNvbi50ZXh0Q29udGVudCA9ICchJztcbiAgICAgIGljb24uY2xhc3NOYW1lID0gJ3Jlc3VsdC1pY29uIGxvc3MnO1xuICAgICAgdGl0bGUudGV4dENvbnRlbnQgPSBiLm1pc3Rha2VMaW1pdDtcbiAgICAgIGJyZWFrZG93bkVsLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2IucHJvZ3Jlc3N9PC9zcGFuPjxzdHJvbmc+JHt0aGlzLmZpbGxlZENvdW50fS8ke3RoaXMucHV6emxlLnRvdGFsQmxhbmtzfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwic2NvcmUtbGluZVwiPjxzcGFuPiR7Yi5taXN0YWtlc308L3NwYW4+PHN0cm9uZz4ke3RoaXMubWlzdGFrZXN9LyR7dGhpcy5tYXhNaXN0YWtlc308L3N0cm9uZz48L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInNjb3JlLWxpbmVcIj48c3Bhbj4ke2Iuc2NvcmVTb0Zhcn08L3NwYW4+PHN0cm9uZz4ke3RoaXMubGl2ZVNjb3JlLnRvTG9jYWxlU3RyaW5nKCl9PC9zdHJvbmc+PC9kaXY+XG4gICAgICBgO1xuICAgICAgYXV0b3NhdmVCYW5uZXIuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgICBjb250aW51ZUJ0bi5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICB9XG5cbiAgICB0aGlzLm1vZGFsUmVzdWx0LmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGF1dG9TYXZlVmljdG9yeVNjb3JlKCk6IFByb21pc2U8dm9pZD4ge1xuICAgIGlmICghdGhpcy5wdXp6bGUgfHwgIXRoaXMuZmluYWxCcmVha2Rvd24gfHwgdGhpcy5zY29yZVNhdmVkRm9yUnVuKSByZXR1cm47XG4gICAgdGhpcy5zY29yZVNhdmVkRm9yUnVuID0gdHJ1ZTtcblxuICAgIGNvbnN0IGNsZWFuZWQgPSBzYW5pdGl6ZU5pY2tuYW1lKHRoaXMubmlja25hbWUpO1xuICAgIHRoaXMubmlja25hbWUgPSBjbGVhbmVkO1xuXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgYWRkTGVhZGVyYm9hcmRFbnRyeSh7XG4gICAgICBuaWNrbmFtZTogY2xlYW5lZCxcbiAgICAgIHZhcmlhbnQ6IHRoaXMucHV6emxlLnZhcmlhbnQsXG4gICAgICBzaXplOiB0aGlzLnB1enpsZS5zaXplLFxuICAgICAgZGlmZmljdWx0eTogdGhpcy5wdXp6bGUuZGlmZmljdWx0eSxcbiAgICAgIHNjb3JlOiB0aGlzLmZpbmFsQnJlYWtkb3duLnRvdGFsU2NvcmUsXG4gICAgICB0aW1lU2Vjb25kczogTWF0aC5yb3VuZCh0aGlzLmVsYXBzZWRTZWNvbmRzKSxcbiAgICAgIG1pc3Rha2VzOiB0aGlzLm1pc3Rha2VzLFxuICAgIH0pO1xuICAgIHRoaXMubGVhZGVyYm9hcmQgPSByZXN1bHQuZW50cmllcztcbiAgICB0aGlzLmxhc3RTYXZlV2FzTmV3UmVjb3JkID0gcmVzdWx0LmlzTmV3UmVjb3JkO1xuICAgIHRoaXMuYmVzdFNjb3JlID0gTWF0aC5tYXgodGhpcy5iZXN0U2NvcmUsIHRoaXMuZmluYWxCcmVha2Rvd24udG90YWxTY29yZSk7XG4gICAgdGhpcy5zeW5jSG9tZUJlc3QoKTtcbiAgICB0aGlzLnJlbmRlckxlYWRlcmJvYXJkKCk7XG5cbiAgICBpZiAodGhpcy53b24gJiYgdGhpcy5nYW1lT3Zlcikge1xuICAgICAgYnlJZCgnYXV0b3NhdmUtdGV4dCcpLnRleHRDb250ZW50ID0gZm9ybWF0QXV0b1NhdmVkKFxuICAgICAgICB0aGlzLnNldHRpbmdzLmxhbmd1YWdlLFxuICAgICAgICB0aGlzLm5pY2tuYW1lLFxuICAgICAgICB0aGlzLmxhc3RTYXZlV2FzTmV3UmVjb3JkXG4gICAgICApO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyTGVhZGVyYm9hcmQoKTogdm9pZCB7XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZShsYW5nKTtcbiAgICBjb25zdCBsaXN0RWwgPSBieUlkKCdsYi1saXN0Jyk7XG4gICAgY29uc3QgZmlsdGVyZWQgPSB0aGlzLmxlYWRlcmJvYXJkLmZpbHRlcigoZW50cnkpID0+IHtcbiAgICAgIGlmICh0aGlzLmxiRmlsdGVyVmFyaWFudCAhPT0gJ2FsbCcgJiYgZW50cnkudmFyaWFudCAhPT0gdGhpcy5sYkZpbHRlclZhcmlhbnQpIHtcbiAgICAgICAgcmV0dXJuIGZhbHNlO1xuICAgICAgfVxuICAgICAgaWYgKHRoaXMubGJGaWx0ZXJEaWZmICE9PSAnYWxsJyAmJiBlbnRyeS5kaWZmaWN1bHR5ICE9PSB0aGlzLmxiRmlsdGVyRGlmZikge1xuICAgICAgICByZXR1cm4gZmFsc2U7XG4gICAgICB9XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9KTtcblxuICAgIGxpc3RFbC5pbm5lckhUTUwgPSAnJztcbiAgICBpZiAoZmlsdGVyZWQubGVuZ3RoID09PSAwKSB7XG4gICAgICBsaXN0RWwuaW5uZXJIVE1MID0gYDxkaXYgY2xhc3M9XCJsYi1lbXB0eVwiPiR7Yi5sYkVtcHR5fTwvZGl2PmA7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgZmlsdGVyZWQuZm9yRWFjaCgoZW50cnksIGlkeCkgPT4ge1xuICAgICAgY29uc3Qgcm93ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICByb3cuY2xhc3NOYW1lID0gYGxiLXJvdyR7aWR4ID09PSAwID8gJyB0b3AtMScgOiAnJ31gO1xuICAgICAgY29uc3QgZE5hbWUgPSBiLmRpZmZpY3VsdGllc1tlbnRyeS5kaWZmaWN1bHR5XT8ubmFtZSA/PyBlbnRyeS5kaWZmaWN1bHR5O1xuICAgICAgY29uc3QgbW9kZVRhZyA9IGZvcm1hdFZhcmlhbnRNb2RlVGFnKGxhbmcsIGVudHJ5LnZhcmlhbnQsIGVudHJ5LnNpemUpO1xuICAgICAgcm93LmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cImxiLXJhbmtcIj4jJHtpZHggKyAxfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwibGItbWFpblwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi1uYW1lXCI+JHtlbnRyeS5uaWNrbmFtZX08L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwibGItdGFnc1wiPiR7bW9kZVRhZ30gXHUwMEI3ICR7ZE5hbWV9PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwibGItc2NvcmUtY29sXCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImxiLXNjb3JlXCI+JHtlbnRyeS5zY29yZS50b0xvY2FsZVN0cmluZygpfTwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJsYi10aW1lXCI+JHtmb3JtYXRUaW1lKGVudHJ5LnRpbWVTZWNvbmRzKX08L2Rpdj5cbiAgICAgICAgPC9kaXY+XG4gICAgICBgO1xuICAgICAgbGlzdEVsLmFwcGVuZENoaWxkKHJvdyk7XG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIHRvZ2dsZVBhdXNlKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLmdhbWVPdmVyIHx8ICF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIGlmICh0aGlzLnBhdXNlZCkge1xuICAgICAgdGhpcy5yZXN1bWVHYW1lKCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMucGF1c2VHYW1lKCk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHBhdXNlR2FtZSgpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHV6emxlIHx8IHRoaXMuZ2FtZU92ZXIpIHJldHVybjtcbiAgICB0aGlzLnBhdXNlZCA9IHRydWU7XG4gICAgY29uc3QgbGFuZyA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgY29uc3QgZE5hbWUgPSBnZXRCdW5kbGUobGFuZykuZGlmZmljdWx0aWVzW3RoaXMucHV6emxlLmRpZmZpY3VsdHldLm5hbWU7XG4gICAgYnlJZCgncGF1c2Utc3VtbWFyeScpLnRleHRDb250ZW50ID0gYCR7Zm9ybWF0VmFyaWFudE1vZGVUYWcobGFuZywgdGhpcy5wdXp6bGUudmFyaWFudCwgdGhpcy5wdXp6bGUuc2l6ZSl9IFx1MDBCNyAke2ROYW1lfSAke2Zvcm1hdFN0YWdlQ29tcGFjdChsYW5nLCB0aGlzLnB1enpsZS5zdGFnZSl9YDtcbiAgICB0aGlzLm1vZGFsUGF1c2UuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHB1YmxpYyByZXN1bWVHYW1lKCk6IHZvaWQge1xuICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgdGhpcy5tb2RhbFBhdXNlLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIG9wZW5TZXR0aW5ncygpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5jdXJyZW50U2NyZWVuID09PSAncGxheWluZycgJiYgIXRoaXMuZ2FtZU92ZXIpIHtcbiAgICAgIHRoaXMucGF1c2VkID0gdHJ1ZTtcbiAgICB9XG4gICAgdGhpcy5zeW5jU2V0dGluZ3NVSSgpO1xuICAgIHRoaXMubW9kYWxTZXR0aW5ncy5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgfVxuXG4gIHByaXZhdGUgY2xvc2VBbGxNb2RhbHMoKTogdm9pZCB7XG4gICAgdGhpcy5tb2RhbFBhdXNlLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIHRoaXMubW9kYWxTZXR0aW5ncy5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB0aGlzLm1vZGFsUmVzdWx0LmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jU2V0dGluZ3NVSSgpOiB2b2lkIHtcbiAgICBjb25zdCBuYW1lSW5wdXQgPSBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCdpbnB1dC1wbGF5ZXItbmFtZScpO1xuICAgIGlmIChkb2N1bWVudC5hY3RpdmVFbGVtZW50ICE9PSBuYW1lSW5wdXQpIHtcbiAgICAgIG5hbWVJbnB1dC52YWx1ZSA9IHRoaXMubmlja25hbWU7XG4gICAgfVxuICAgIGJ5SWQ8SFRNTElucHV0RWxlbWVudD4oJ3RvZ2dsZS1tdXNpYycpLmNoZWNrZWQgPSB0aGlzLnNldHRpbmdzLm11c2ljRW5hYmxlZDtcbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCd0b2dnbGUtc2Z4JykuY2hlY2tlZCA9IHRoaXMuc2V0dGluZ3Muc2Z4RW5hYmxlZDtcbiAgICBieUlkPEhUTUxJbnB1dEVsZW1lbnQ+KCd0b2dnbGUtYXV0b2NsZWFyJykuY2hlY2tlZCA9IHRoaXMuc2V0dGluZ3MuYXV0b0NsZWFyTm90ZXM7XG4gICAgYnlJZDxIVE1MSW5wdXRFbGVtZW50PigndG9nZ2xlLWhpZ2hsaWdodCcpLmNoZWNrZWQgPSB0aGlzLnNldHRpbmdzLmhpZ2hsaWdodFNhbWVEaWdpdHM7XG4gICAgYnlJZCgnYnRuLWxhbmctZW4nKS5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCB0aGlzLnNldHRpbmdzLmxhbmd1YWdlID09PSAnZW4nKTtcbiAgICBieUlkKCdidG4tbGFuZy16aCcpLmNsYXNzTGlzdC50b2dnbGUoJ2FjdGl2ZScsIHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UgPT09ICd6aCcpO1xuICAgIGNvbnN0IGhvbWVTb3VuZCA9IGJ5SWQoJ2J0bi1ob21lLXNvdW5kJyk7XG4gICAgaG9tZVNvdW5kLmNsYXNzTGlzdC50b2dnbGUoXG4gICAgICAnbXV0ZWQnLFxuICAgICAgIXRoaXMuc2V0dGluZ3MubXVzaWNFbmFibGVkICYmICF0aGlzLnNldHRpbmdzLnNmeEVuYWJsZWRcbiAgICApO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jSG9tZUJlc3QoKTogdm9pZCB7XG4gICAgY29uc3QgYiA9IGdldEJ1bmRsZSh0aGlzLnNldHRpbmdzLmxhbmd1YWdlKTtcbiAgICBieUlkKCdob21lLWJlc3QtY2hpcCcpLnRleHRDb250ZW50ID0gYCR7Yi5iZXN0UHJlZml4fSAke3RoaXMuYmVzdFNjb3JlLnRvTG9jYWxlU3RyaW5nKCl9YDtcbiAgfVxuXG4gIHByaXZhdGUgc3luY1BsYXlpbmdIVUQoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIGNvbnN0IGxhbmcgPSB0aGlzLnNldHRpbmdzLmxhbmd1YWdlO1xuICAgIGNvbnN0IGIgPSBnZXRCdW5kbGUobGFuZyk7XG5cbiAgICBieUlkKCdodWQtcHJvZ3Jlc3MnKS50ZXh0Q29udGVudCA9IGAke3RoaXMuZmlsbGVkQ291bnR9LyR7dGhpcy5wdXp6bGUudG90YWxCbGFua3N9YDtcbiAgICBieUlkKCdodWQtdGltZXInKS50ZXh0Q29udGVudCA9IGZvcm1hdFRpbWUodGhpcy5lbGFwc2VkU2Vjb25kcyk7XG4gICAgYnlJZCgnaHVkLWJlc3QnKS50ZXh0Q29udGVudCA9IHRoaXMuYmVzdFNjb3JlLnRvTG9jYWxlU3RyaW5nKCk7XG4gICAgYnlJZCgnaHVkLXZhcmlhbnQtbGFiZWwnKS50ZXh0Q29udGVudCA9IGZvcm1hdFZhcmlhbnRNb2RlVGFnKFxuICAgICAgbGFuZyxcbiAgICAgIHRoaXMucHV6emxlLnZhcmlhbnQsXG4gICAgICB0aGlzLnB1enpsZS5zaXplXG4gICAgKTtcbiAgICBjb25zdCBkaWZmRWwgPSBieUlkKCdodWQtZGlmZicpO1xuICAgIGRpZmZFbC50ZXh0Q29udGVudCA9IGAke2IuZGlmZmljdWx0aWVzW3RoaXMucHV6emxlLmRpZmZpY3VsdHldLm5hbWV9ICR7Zm9ybWF0U3RhZ2VDb21wYWN0KGxhbmcsIHRoaXMucHV6emxlLnN0YWdlKX1gO1xuICAgIGRpZmZFbC5jbGFzc0xpc3QudG9nZ2xlKCdkaWZmLWV4cGVydCcsIHRoaXMucHV6emxlLmRpZmZpY3VsdHkgPT09ICdleHBlcnQnKTtcbiAgICBieUlkKCdodWQtc2NvcmUnKS50ZXh0Q29udGVudCA9IHRoaXMubGl2ZVNjb3JlLnRvTG9jYWxlU3RyaW5nKCk7XG5cbiAgICBjb25zdCBtRWwgPSBieUlkKCdodWQtbWlzdGFrZXMnKTtcbiAgICBtRWwudGV4dENvbnRlbnQgPSBgJHt0aGlzLm1pc3Rha2VzfS8ke3RoaXMubWF4TWlzdGFrZXN9YDtcbiAgICBtRWwuY2xhc3NMaXN0LnRvZ2dsZSgnZGFuZ2VyJywgdGhpcy5taXN0YWtlcyA+IDApO1xuXG4gICAgYnlJZCgnaGludC1iYWRnZScpLnRleHRDb250ZW50ID0gU3RyaW5nKHRoaXMuaGludHNMZWZ0KTtcbiAgICB0aGlzLnVwZGF0ZU51bXBhZENvdW50cygpO1xuICAgIHRoaXMuc3luY1dpbmRvd1N0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIG1vdmVTZWxlY3Rpb24oZHI6IG51bWJlciwgZGM6IG51bWJlcik6IHZvaWQge1xuICAgIGlmICghdGhpcy5wdXp6bGUpIHJldHVybjtcbiAgICBsZXQgciA9IHRoaXMuc2VsZWN0ZWRSb3c7XG4gICAgbGV0IGMgPSB0aGlzLnNlbGVjdGVkQ29sO1xuICAgIGNvbnN0IHsgcm93cywgY29scyB9ID0gdGhpcy5wdXp6bGU7XG4gICAgZm9yIChsZXQgc3RlcCA9IDA7IHN0ZXAgPCBNYXRoLm1heChyb3dzLCBjb2xzKTsgc3RlcCsrKSB7XG4gICAgICByID0gKHIgKyBkciArIHJvd3MpICUgcm93cztcbiAgICAgIGMgPSAoYyArIGRjICsgY29scykgJSBjb2xzO1xuICAgICAgaWYgKGlzQWN0aXZlQ2VsbCh0aGlzLnB1enpsZSwgciwgYykpIHtcbiAgICAgICAgdGhpcy5zZWxlY3RDZWxsKHIsIGMpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVLZXlEb3duKGV2OiBLZXlib2FyZEV2ZW50KTogdm9pZCB7XG4gICAgaWYgKHRoaXMuY3VycmVudFNjcmVlbiAhPT0gJ3BsYXlpbmcnIHx8ICF0aGlzLnB1enpsZSkgcmV0dXJuO1xuICAgIGlmIChkb2N1bWVudC5hY3RpdmVFbGVtZW50ICYmIGRvY3VtZW50LmFjdGl2ZUVsZW1lbnQudGFnTmFtZSA9PT0gJ0lOUFVUJykge1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGlmIChldi5rZXkgPT09ICdFc2NhcGUnIHx8IGV2LmtleSA9PT0gJ3AnIHx8IGV2LmtleSA9PT0gJ1AnKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy50b2dnbGVQYXVzZSgpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBpZiAodGhpcy5wYXVzZWQgfHwgdGhpcy5nYW1lT3ZlcikgcmV0dXJuO1xuXG4gICAgaWYgKGV2LmtleSA9PT0gJ0Fycm93VXAnIHx8IGV2LmtleSA9PT0gJ3cnIHx8IGV2LmtleSA9PT0gJ1cnKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy5tb3ZlU2VsZWN0aW9uKC0xLCAwKTtcbiAgICB9IGVsc2UgaWYgKGV2LmtleSA9PT0gJ0Fycm93RG93bicgfHwgZXYua2V5ID09PSAncycgfHwgZXYua2V5ID09PSAnUycpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLm1vdmVTZWxlY3Rpb24oMSwgMCk7XG4gICAgfSBlbHNlIGlmIChldi5rZXkgPT09ICdBcnJvd0xlZnQnIHx8IGV2LmtleSA9PT0gJ2EnIHx8IGV2LmtleSA9PT0gJ0EnKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy5tb3ZlU2VsZWN0aW9uKDAsIC0xKTtcbiAgICB9IGVsc2UgaWYgKGV2LmtleSA9PT0gJ0Fycm93UmlnaHQnIHx8IGV2LmtleSA9PT0gJ2QnIHx8IGV2LmtleSA9PT0gJ0QnKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy5tb3ZlU2VsZWN0aW9uKDAsIDEpO1xuICAgIH0gZWxzZSBpZiAoZXYua2V5ID09PSAnQmFja3NwYWNlJyB8fCBldi5rZXkgPT09ICdEZWxldGUnIHx8IGV2LmtleSA9PT0gJzAnKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy5lcmFzZVNlbGVjdGVkKCk7XG4gICAgfSBlbHNlIGlmIChldi5rZXkgPT09ICduJyB8fCBldi5rZXkgPT09ICdOJykge1xuICAgICAgZXYucHJldmVudERlZmF1bHQoKTtcbiAgICAgIHRoaXMudG9nZ2xlTm90ZXNNb2RlKCk7XG4gICAgfSBlbHNlIGlmIChldi5rZXkgPT09ICd6JyB8fCBldi5rZXkgPT09ICdaJykge1xuICAgICAgZXYucHJldmVudERlZmF1bHQoKTtcbiAgICAgIHRoaXMudW5kb01vdmUoKTtcbiAgICB9IGVsc2UgaWYgKGV2LmtleSA9PT0gJ2gnIHx8IGV2LmtleSA9PT0gJ0gnKSB7XG4gICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy51c2VIaW50KCk7XG4gICAgfSBlbHNlIGlmICh0aGlzLnB1enpsZS52YXJpYW50ID09PSAnc2FtdXJhaScgJiYgKGV2LmtleSA9PT0gJysnIHx8IGV2LmtleSA9PT0gJz0nKSkge1xuICAgICAgZXYucHJldmVudERlZmF1bHQoKTtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMuem9vbUluKCk7XG4gICAgfSBlbHNlIGlmICh0aGlzLnB1enpsZS52YXJpYW50ID09PSAnc2FtdXJhaScgJiYgZXYua2V5ID09PSAnLScpIHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLmJvYXJkQ2FudmFzLnpvb21PdXQoKTtcbiAgICB9IGVsc2Uge1xuICAgICAgY29uc3QgdXBwZXIgPSBldi5rZXkudG9VcHBlckNhc2UoKTtcbiAgICAgIGlmICh1cHBlci5sZW5ndGggPT09IDEpIHtcbiAgICAgICAgY29uc3QgaWR4ID0gJzEyMzQ1Njc4OUFCQ0RFRkcnLmluZGV4T2YodXBwZXIpO1xuICAgICAgICBpZiAoaWR4ID49IDAgJiYgaWR4IDwgdGhpcy5wdXp6bGUubWF4RGlnaXQpIHtcbiAgICAgICAgICBldi5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgICAgIHRoaXMuZW50ZXJEaWdpdChpZHggKyAxKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcG9sbEhhcmR3YXJlR2FtZXBhZChkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuY3VycmVudFNjcmVlbiAhPT0gJ3BsYXlpbmcnIHx8ICF0aGlzLnB1enpsZSB8fCB0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSB7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGlmICghbmF2aWdhdG9yLmdldEdhbWVwYWRzKSByZXR1cm47XG4gICAgdGhpcy5nYW1lcGFkQ29vbGRvd24gPSBNYXRoLm1heCgwLCB0aGlzLmdhbWVwYWRDb29sZG93biAtIGR0KTtcbiAgICBpZiAodGhpcy5nYW1lcGFkQ29vbGRvd24gPiAwKSByZXR1cm47XG5cbiAgICBjb25zdCBwYWRzID0gbmF2aWdhdG9yLmdldEdhbWVwYWRzKCk7XG4gICAgY29uc3QgZ3AgPSBwYWRzWzBdO1xuICAgIGlmICghZ3ApIHJldHVybjtcblxuICAgIGNvbnN0IGF4WCA9IGdwLmF4ZXNbMF0gPz8gMDtcbiAgICBjb25zdCBheFkgPSBncC5heGVzWzFdID8/IDA7XG4gICAgY29uc3QgdXAgPSBncC5idXR0b25zWzEyXT8ucHJlc3NlZCB8fCBheFkgPCAtMC41O1xuICAgIGNvbnN0IGRvd24gPSBncC5idXR0b25zWzEzXT8ucHJlc3NlZCB8fCBheFkgPiAwLjU7XG4gICAgY29uc3QgbGVmdCA9IGdwLmJ1dHRvbnNbMTRdPy5wcmVzc2VkIHx8IGF4WCA8IC0wLjU7XG4gICAgY29uc3QgcmlnaHQgPSBncC5idXR0b25zWzE1XT8ucHJlc3NlZCB8fCBheFggPiAwLjU7XG5cbiAgICBpZiAodXApIHtcbiAgICAgIHRoaXMubW92ZVNlbGVjdGlvbigtMSwgMCk7XG4gICAgICB0aGlzLmdhbWVwYWRDb29sZG93biA9IDAuMTY7XG4gICAgfSBlbHNlIGlmIChkb3duKSB7XG4gICAgICB0aGlzLm1vdmVTZWxlY3Rpb24oMSwgMCk7XG4gICAgICB0aGlzLmdhbWVwYWRDb29sZG93biA9IDAuMTY7XG4gICAgfSBlbHNlIGlmIChsZWZ0KSB7XG4gICAgICB0aGlzLm1vdmVTZWxlY3Rpb24oMCwgLTEpO1xuICAgICAgdGhpcy5nYW1lcGFkQ29vbGRvd24gPSAwLjE2O1xuICAgIH0gZWxzZSBpZiAocmlnaHQpIHtcbiAgICAgIHRoaXMubW92ZVNlbGVjdGlvbigwLCAxKTtcbiAgICAgIHRoaXMuZ2FtZXBhZENvb2xkb3duID0gMC4xNjtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHJlc2l6ZUJvYXJkKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLmN1cnJlbnRTY3JlZW4gIT09ICdwbGF5aW5nJykgcmV0dXJuO1xuICAgIGNvbnN0IHJlY3QgPSB0aGlzLmJvYXJkV3JhcC5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgICBpZiAocmVjdC53aWR0aCA8PSAwIHx8IHJlY3QuaGVpZ2h0IDw9IDApIHJldHVybjtcblxuICAgIGlmICh0aGlzLnB1enpsZT8udmFyaWFudCA9PT0gJ2N1YmVuZXQnKSB7XG4gICAgICAvLyA0OjMgcmVjdGFuZ3VsYXIgYXNwZWN0IGZvciA5eDEyIHVuZm9sZGVkIGN1YmUgbmV0XG4gICAgICBjb25zdCBtYXhXID0gTWF0aC5taW4ocmVjdC53aWR0aCwgNTgwKTtcbiAgICAgIGNvbnN0IG1heEggPSBNYXRoLm1pbihyZWN0LmhlaWdodCwgNDgwKTtcbiAgICAgIGNvbnN0IHJhdGlvID0gMTMgLyAxMDtcbiAgICAgIGxldCB3ID0gbWF4VztcbiAgICAgIGxldCBoID0gTWF0aC5mbG9vcih3IC8gcmF0aW8pO1xuICAgICAgaWYgKGggPiBtYXhIKSB7XG4gICAgICAgIGggPSBtYXhIO1xuICAgICAgICB3ID0gTWF0aC5mbG9vcihoICogcmF0aW8pO1xuICAgICAgfVxuICAgICAgaWYgKHcgPj0gMTgwICYmIGggPj0gMTUwKSB7XG4gICAgICAgIHRoaXMuYm9hcmRDYW52YXMucmVzaXplKHcsIGgpO1xuICAgICAgfVxuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IHRhcmdldCA9IE1hdGguZmxvb3IoTWF0aC5taW4ocmVjdC53aWR0aCwgcmVjdC5oZWlnaHQsIDU2MCkpO1xuICAgIGlmICh0YXJnZXQgPj0gMTgwKSB7XG4gICAgICB0aGlzLmJvYXJkQ2FudmFzLnJlc2l6ZSh0YXJnZXQsIHRhcmdldCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzdGVwU2ltdWxhdGlvbihkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuY3VycmVudFNjcmVlbiA9PT0gJ3BsYXlpbmcnICYmIHRoaXMucHV6emxlKSB7XG4gICAgICBpZiAoIXRoaXMucGF1c2VkICYmICF0aGlzLmdhbWVPdmVyKSB7XG4gICAgICAgIGNvbnN0IHByZXZTZWMgPSBNYXRoLmZsb29yKHRoaXMuZWxhcHNlZFNlY29uZHMpO1xuICAgICAgICB0aGlzLmVsYXBzZWRTZWNvbmRzICs9IGR0O1xuICAgICAgICBpZiAoTWF0aC5mbG9vcih0aGlzLmVsYXBzZWRTZWNvbmRzKSAhPT0gcHJldlNlYykge1xuICAgICAgICAgIGJ5SWQoJ2h1ZC10aW1lcicpLnRleHRDb250ZW50ID0gZm9ybWF0VGltZSh0aGlzLmVsYXBzZWRTZWNvbmRzKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgdGhpcy5wb2xsSGFyZHdhcmVHYW1lcGFkKGR0KTtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMudXBkYXRlKGR0KTtcbiAgICAgIHRoaXMuYm9hcmRDYW52YXMucmVuZGVyKHtcbiAgICAgICAgcHV6emxlOiB0aGlzLnB1enpsZSxcbiAgICAgICAgdmFsdWVzOiB0aGlzLnZhbHVlcyxcbiAgICAgICAgbm90ZXM6IHRoaXMubm90ZXMsXG4gICAgICAgIHdyb25nTWFzazogdGhpcy53cm9uZ01hc2ssXG4gICAgICAgIHNlbGVjdGVkUm93OiB0aGlzLnNlbGVjdGVkUm93LFxuICAgICAgICBzZWxlY3RlZENvbDogdGhpcy5zZWxlY3RlZENvbCxcbiAgICAgICAgaGlnaGxpZ2h0U2FtZURpZ2l0czogdGhpcy5zZXR0aW5ncy5oaWdobGlnaHRTYW1lRGlnaXRzLFxuICAgICAgICBwYXVzZWQ6IHRoaXMucGF1c2VkLFxuICAgICAgICBsYW5ndWFnZTogdGhpcy5zZXR0aW5ncy5sYW5ndWFnZSxcbiAgICAgIH0pO1xuICAgIH1cbiAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBzdGFydExvb3AoKTogdm9pZCB7XG4gICAgY29uc3QgdGljayA9ICh0czogbnVtYmVyKSA9PiB7XG4gICAgICBpZiAodGhpcy5sYXN0VHMgPT09IDApIHRoaXMubGFzdFRzID0gdHM7XG4gICAgICBjb25zdCBkdCA9IE1hdGgubWluKDAuMSwgTWF0aC5tYXgoMCwgKHRzIC0gdGhpcy5sYXN0VHMpIC8gMTAwMCkpO1xuICAgICAgdGhpcy5sYXN0VHMgPSB0cztcbiAgICAgIHRoaXMuc3RlcFNpbXVsYXRpb24oZHQpO1xuICAgICAgdGhpcy5yYWZJZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSh0aWNrKTtcbiAgICB9O1xuICAgIHRoaXMucmFmSWQgPSByZXF1ZXN0QW5pbWF0aW9uRnJhbWUodGljayk7XG4gIH1cblxuICBwcml2YXRlIHNvbHZlTmV4dENlbGwoKTogYm9vbGVhbiB7XG4gICAgaWYgKCF0aGlzLnB1enpsZSB8fCB0aGlzLnBhdXNlZCB8fCB0aGlzLmdhbWVPdmVyKSByZXR1cm4gZmFsc2U7XG4gICAgZm9yIChsZXQgciA9IDA7IHIgPCB0aGlzLnB1enpsZS5yb3dzOyByKyspIHtcbiAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgdGhpcy5wdXp6bGUuY29sczsgYysrKSB7XG4gICAgICAgIGlmIChcbiAgICAgICAgICBpc0FjdGl2ZUNlbGwodGhpcy5wdXp6bGUsIHIsIGMpICYmXG4gICAgICAgICAgdGhpcy5wdXp6bGUuZ2l2ZW5zW3JdW2NdID09PSAwICYmXG4gICAgICAgICAgKHRoaXMudmFsdWVzW3JdW2NdICE9PSB0aGlzLnB1enpsZS5zb2x1dGlvbltyXVtjXSB8fCB0aGlzLndyb25nTWFza1tyXVtjXSlcbiAgICAgICAgKSB7XG4gICAgICAgICAgdGhpcy5zZWxlY3RlZFJvdyA9IHI7XG4gICAgICAgICAgdGhpcy5zZWxlY3RlZENvbCA9IGM7XG4gICAgICAgICAgdGhpcy5ub3Rlc01vZGUgPSBmYWxzZTtcbiAgICAgICAgICB0aGlzLmVudGVyRGlnaXQodGhpcy5wdXp6bGUuc29sdXRpb25bcl1bY10pO1xuICAgICAgICAgIHJldHVybiB0cnVlO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIHByaXZhdGUgcmVnaXN0ZXJXaW5kb3dIYW5kbGUoKTogdm9pZCB7XG4gICAgd2luZG93LmdhbWUgPSB7XG4gICAgICBzdGF0ZToge1xuICAgICAgICBzY3JlZW46ICd0aXRsZScsXG4gICAgICAgIHN1YlNjcmVlbjogJ3RpdGxlJyxcbiAgICAgICAgbGFuZ3VhZ2U6IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2UsXG4gICAgICAgIHNjb3JlOiAwLFxuICAgICAgICBsaXZlczogMyxcbiAgICAgICAgbWlzdGFrZXM6IDAsXG4gICAgICAgIG1heE1pc3Rha2VzOiAzLFxuICAgICAgICB2YXJpYW50OiAnY2xhc3NpYycsXG4gICAgICAgIHNpemU6IDksXG4gICAgICAgIGRpZmZpY3VsdHk6ICdlYXN5JyxcbiAgICAgICAgcHV6emxlU3RhZ2U6IDEsXG4gICAgICAgIGRpZmZpY3VsdHlSYXRpbmc6IDAsXG4gICAgICAgIGVsYXBzZWRTZWNvbmRzOiAwLFxuICAgICAgICBmaWxsZWRDb3VudDogMCxcbiAgICAgICAgdG90YWxCbGFua3M6IDAsXG4gICAgICAgIGhpbnRzTGVmdDogMyxcbiAgICAgICAgbm90ZXNNb2RlOiBmYWxzZSxcbiAgICAgICAgcGF1c2VkOiBmYWxzZSxcbiAgICAgICAgd29uOiBmYWxzZSxcbiAgICAgICAgcGxheWVyTmFtZTogdGhpcy5uaWNrbmFtZSxcbiAgICAgICAgcGxheWVyOiB7IHJvdzogMCwgY29sOiAwIH0sXG4gICAgICB9LFxuICAgICAgc2ltOiAoc2Vjb25kczogbnVtYmVyKSA9PiB7XG4gICAgICAgIGNvbnN0IHN0ZXBzID0gTWF0aC5tYXgoMSwgTWF0aC5yb3VuZChzZWNvbmRzICogNjApKTtcbiAgICAgICAgY29uc3QgZHQgPSBzZWNvbmRzIC8gc3RlcHM7XG4gICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgc3RlcHM7IGkrKykge1xuICAgICAgICAgIHRoaXMuc3RlcFNpbXVsYXRpb24oZHQpO1xuICAgICAgICB9XG4gICAgICB9LFxuICAgICAgcGF1c2U6ICgpID0+IHRoaXMucGF1c2VHYW1lKCksXG4gICAgICByZXN1bWU6ICgpID0+IHRoaXMucmVzdW1lR2FtZSgpLFxuICAgICAgc2V0TGFuZ3VhZ2U6IChsYW5nOiBMYW5ndWFnZSkgPT4gdGhpcy5zZXRMYW5ndWFnZShsYW5nKSxcbiAgICAgIHN0YXJ0UXVpY2tHYW1lOiAodmFyaWFudCA9ICdjbGFzc2ljJywgc2l6ZSA9IDksIGRpZmZpY3VsdHkgPSAnZWFzeScpID0+IHtcbiAgICAgICAgdGhpcy5zdGFydE5ld0dhbWUodmFyaWFudCwgc2l6ZSwgZGlmZmljdWx0eSk7XG4gICAgICB9LFxuICAgICAgc2VsZWN0Q2VsbDogKHJvdzogbnVtYmVyLCBjb2w6IG51bWJlcikgPT4gdGhpcy5zZWxlY3RDZWxsKHJvdywgY29sKSxcbiAgICAgIGVudGVyRGlnaXQ6IChkaWdpdDogbnVtYmVyKSA9PiB0aGlzLmVudGVyRGlnaXQoZGlnaXQpLFxuICAgICAgc29sdmVOZXh0Q2VsbDogKCkgPT4gdGhpcy5zb2x2ZU5leHRDZWxsKCksXG4gICAgfTtcbiAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jV2luZG93U3RhdGUoKTogdm9pZCB7XG4gICAgaWYgKCF3aW5kb3cuZ2FtZSkgcmV0dXJuO1xuICAgIGNvbnN0IHMgPSB3aW5kb3cuZ2FtZS5zdGF0ZTtcbiAgICBzLnNjcmVlbiA9XG4gICAgICB0aGlzLmN1cnJlbnRTY3JlZW4gPT09ICdwbGF5aW5nJ1xuICAgICAgICA/IHRoaXMuZ2FtZU92ZXJcbiAgICAgICAgICA/ICdnYW1lb3ZlcidcbiAgICAgICAgICA6ICdwbGF5aW5nJ1xuICAgICAgICA6ICd0aXRsZSc7XG4gICAgcy5zdWJTY3JlZW4gPSB0aGlzLmN1cnJlbnRTY3JlZW47XG4gICAgcy5sYW5ndWFnZSA9IHRoaXMuc2V0dGluZ3MubGFuZ3VhZ2U7XG4gICAgcy5zY29yZSA9IHRoaXMubGl2ZVNjb3JlO1xuICAgIHMubGl2ZXMgPSBNYXRoLm1heCgwLCB0aGlzLm1heE1pc3Rha2VzIC0gdGhpcy5taXN0YWtlcyk7XG4gICAgcy5taXN0YWtlcyA9IHRoaXMubWlzdGFrZXM7XG4gICAgcy5tYXhNaXN0YWtlcyA9IHRoaXMubWF4TWlzdGFrZXM7XG4gICAgcy52YXJpYW50ID0gdGhpcy5zZWxlY3RlZFZhcmlhbnQ7XG4gICAgcy5zaXplID0gdGhpcy5zZWxlY3RlZFNpemU7XG4gICAgcy5kaWZmaWN1bHR5ID0gdGhpcy5zZWxlY3RlZERpZmZpY3VsdHk7XG4gICAgcy5wdXp6bGVTdGFnZSA9IHRoaXMucHV6emxlPy5zdGFnZSA/PyAxO1xuICAgIHMuZGlmZmljdWx0eVJhdGluZyA9IHRoaXMucHV6emxlPy5kaWZmaWN1bHR5UmF0aW5nID8/IDA7XG4gICAgcy5lbGFwc2VkU2Vjb25kcyA9IE1hdGgucm91bmQodGhpcy5lbGFwc2VkU2Vjb25kcyAqIDEwMCkgLyAxMDA7XG4gICAgcy5maWxsZWRDb3VudCA9IHRoaXMuZmlsbGVkQ291bnQ7XG4gICAgcy50b3RhbEJsYW5rcyA9IHRoaXMucHV6emxlPy50b3RhbEJsYW5rcyA/PyAwO1xuICAgIHMuaGludHNMZWZ0ID0gdGhpcy5oaW50c0xlZnQ7XG4gICAgcy5ub3Rlc01vZGUgPSB0aGlzLm5vdGVzTW9kZTtcbiAgICBzLnBhdXNlZCA9IHRoaXMucGF1c2VkO1xuICAgIHMud29uID0gdGhpcy53b247XG4gICAgcy5wbGF5ZXJOYW1lID0gdGhpcy5uaWNrbmFtZTtcbiAgICBzLnBsYXllciA9IHsgcm93OiB0aGlzLnNlbGVjdGVkUm93LCBjb2w6IHRoaXMuc2VsZWN0ZWRDb2wgfTtcbiAgfVxufVxuXG5kb2N1bWVudC5hZGRFdmVudExpc3RlbmVyKCdET01Db250ZW50TG9hZGVkJywgKCkgPT4ge1xuICB2b2lkIGRvY3VtZW50LmZvbnRzPy5yZWFkeS50aGVuKCgpID0+IHtcbiAgICB3aW5kb3cuZGlzcGF0Y2hFdmVudChuZXcgRXZlbnQoJ3Jlc2l6ZScpKTtcbiAgfSk7XG4gIG5ldyBTdWRva3VBcHAoKTtcbn0pO1xuIl0sCiAgIm1hcHBpbmdzIjogIjs7QUE0REEsTUFBTSwwQkFBMEI7QUFHaEMsTUFBTSxtQkFBbUIsb0JBQUksUUFBMkI7QUFFeEQsV0FBUyxnQkFBOEM7QUFDckQsV0FBUSxXQUErQztBQUFBLEVBQ3pEO0FBRUEsV0FBUyxnQkFDUCxTQUNBLElBQ1k7QUFDWixRQUFJLGlCQUFpQixJQUFJLE9BQU8sR0FBRztBQUNqQyxhQUFPLFFBQVEsT0FBTyxJQUFJLE1BQU0sd0JBQXdCLENBQUM7QUFBQSxJQUMzRDtBQUNBLFdBQU8sSUFBSSxRQUFXLENBQUMsU0FBUyxXQUFXO0FBQ3pDLFVBQUksVUFBVTtBQUNkLFlBQU0sUUFBUSxXQUFXLE1BQU07QUFDN0IsWUFBSSxRQUFTO0FBQ2Isa0JBQVU7QUFDVix5QkFBaUIsSUFBSSxPQUFPO0FBQzVCLGdCQUFRO0FBQUEsVUFDTjtBQUFBLFFBQ0Y7QUFDQSxlQUFPLElBQUksTUFBTSx3QkFBd0IsQ0FBQztBQUFBLE1BQzVDLEdBQUcsdUJBQXVCO0FBRTFCLGNBQVEsUUFBUSxFQUNiLEtBQUssRUFBRSxFQUNQO0FBQUEsUUFDQyxDQUFDLFVBQVU7QUFDVCx1QkFBYSxLQUFLO0FBQ2xCLGNBQUksQ0FBQyxTQUFTO0FBQ1osc0JBQVU7QUFDVixvQkFBUSxLQUFLO0FBQUEsVUFDZjtBQUFBLFFBQ0Y7QUFBQSxRQUNBLENBQUMsUUFBUTtBQUNQLHVCQUFhLEtBQUs7QUFDbEIsY0FBSSxDQUFDLFNBQVM7QUFDWixzQkFBVTtBQUNWLG1CQUFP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WTtBQUFBLE1BQ1osY0FBYztBQUFBLE1BQ2QsY0FBYztBQUFBLE1BQ2QsTUFBTTtBQUFBLE1BQ04sVUFBVTtBQUFBLE1BQ1YsVUFBVTtBQUFBLE1BQ1YsVUFBVTtBQUFBLE1BQ1YsZ0JBQWdCO0FBQUEsTUFDaEIsb0JBQW9CO0FBQUEsTUFDcEIsa0JBQWtCO0FBQUEsTUFDbEIsTUFBTTtBQUFBLE1BQ04sT0FBTztBQUFBLE1BQ1AsVUFBVTtBQUFBLE1BQ1YsTUFBTTtBQUFBLE1BQ04sT0FBTztBQUFBLE1BQ1AsT0FBTztBQUFBLE1BQ1AsU0FBUztBQUFBLE1BQ1QsVUFBVTtBQUFBLE1BQ1YsTUFBTTtBQUFBLE1BQ04sZUFBZTtBQUFBLE1BQ2YsWUFBWTtBQUFBLE1BQ1osWUFBWTtBQUFBLE1BQ1osVUFBVTtBQUFBLE1BQ1YsaUJBQWlCO0FBQUEsTUFDakIsU0FBUztBQUFBLE1BQ1QsWUFBWTtBQUFBLE1BQ1osUUFBUTtBQUFBLE1BQ1IsZUFBZTtBQUFBLE1BQ2YsWUFBWTtBQUFBLE1BQ1osVUFBVTtBQUFBLE1BQ1YsaUJBQWlCO0FBQUEsTUFDakIsdUJBQXVCO0FBQUEsTUFDdkIsZUFBZTtBQUFBLE1BQ2YsU0FBUztBQUFBLE1BQ1QsS0FBSztBQUFBLE1BQ0wsZ0JBQWdCO0FBQUEsTUFDaEIsZUFBZTtBQUFBLE1BQ2YsTUFBTTtBQUFBLE1BQ04sY0FBYztBQUFBLE1BQ2QsY0FBYztBQUFBLE1BQ2QsZUFBZTtBQUFBLE1BQ2YsV0FBVztBQUFBLE1BQ1gsZUFBZTtBQUFBLE1BQ2YsZ0JBQWdCO0FBQUEsTUFDaEIsWUFBWTtBQUFBLE1BQ1osVUFBVTtBQUFBLE1BQ1YsWUFBWTtBQUFBLE1BQ1osZ0JBQWdCO0FBQUEsTUFDaEIscUJBQXFCO0FBQUEsTUFDckIsTUFBTTtBQUFBLE1BQ04sT0FBTztBQUFBLE1BQ1AsV0FBVztBQUFBLE1BQ1gsY0FBYztBQUFBLE1BQ2QsV0FBVztBQUFBLE1BQ1gsaUJBQWlCO0FBQUEsTUFDakIsVUFBVTtBQUFBLE1BQ1YsU0FBUztBQUFBLE1BQ1QsYUFBYTtBQUFBLE1BQ2Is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RyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLElBQzVCO0FBQUE7QUFBQSxJQUVBO0FBQUEsTUFDRSxDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDMUIsQ0FBQyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzFCLENBQUMsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLENBQUM7QUFBQSxNQUMxQixDQUFDLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxHQUFHLEdBQUcsR0FBRyxDQUFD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RyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEtBQUssSUFBSSxNQUFNLE9BQU8sV0FBVyxLQUFLLElBQUk7QUFBQTtBQUFBLFFBRTVFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksTUFBTSxJQUFJLEtBQUssT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBLFFBQzVFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksS0FBSyxJQUFJLE1BQU0sT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBO0FBQUEsUUFFNUUsRUFBRSxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxLQUFLLElBQUksTUFBTSxPQUFPLFdBQVcsS0FBSyxJQUFJO0FBQUEsUUFDNUUsRUFBRSxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksSUFBSSxJQUFJLEdBQUcsSUFBSSxNQUFNLElBQUksTUFBTSxPQUFPLFdBQVcsS0FBSyxJQUFJO0FBQUE7QUFBQSxRQUU5RSxFQUFFLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLE1BQU0sSUFBSSxLQUFLLE9BQU8sV0FBVyxLQUFLLElBQUk7QUFBQSxRQUM1RSxFQUFFLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEtBQUssSUFBSSxNQUFNLE9BQU8sV0FBVyxLQUFLLElBQUk7QUFBQTtBQUFBLFFBRTVFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksTUFBTSxJQUFJLEtBQUssT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBLFFBQzVFLEVBQUUsSUFBSSxHQUFHLElBQUksR0FBRyxJQUFJLEdBQUcsSUFBSSxHQUFHLElBQUksS0FBSyxJQUFJLE1BQU0sT0FBTyxXQUFXLEtBQUssSUFBSTtBQUFBO0FBQUEsUUFFNUUsRUFBRSxJQUFJLEdBQUcsSUFBSSxHQUFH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LElBQUksSUFBSSxZQUFZLFVBQVU7QUFDN0MsVUFBTSxjQUFjLEtBQUssTUFBTSxTQUFTLFFBQVEsTUFBTSxLQUFLLENBQUM7QUFDNUQsVUFBTSxjQUFjLGVBQWUsV0FBVyxJQUFJO0FBRWxELGFBQVMsSUFBSSxHQUFHLElBQUksS0FBSyxJQUFJLGFBQWEsT0FBTyxNQUFNLEdBQUcsS0FBSztBQUM3RCxZQUFNLENBQUMsR0FBRyxDQUFDLElBQUksT0FBTyxDQUFDO0FBQ3ZCLFVBQUksQ0FBQyxFQUFFLENBQUMsSUFBSSxTQUFTLENBQUMsRUFBRSxDQUFDLElBQUksTUFBTSxJQUFJLElBQUk7QUFBQSxJQUM3QztBQUNBLGFBQVMsSUFBSSxHQUFHLElBQUksS0FBSyxJQUFJLGFBQWEsT0FBTyxNQUFNLEdBQUcsS0FBSztBQUM3RCxZQUFNLENBQUMsR0FBRyxDQUFDLElBQUksT0FBTyxDQUFDO0FBQ3ZCLFVBQUksQ0FBQyxFQUFFLENBQUMsSUFBSSxTQUFTLENBQUMsRUFBRSxDQUFDLElBQUksTUFBTSxJQUFJLElBQUk7QUFBQSxJQUM3QztBQUNBLFdBQU87QUFBQSxFQUNUO0FBRUEsV0FBUyx3QkFBd0IsVUFHL0I7QUFDQSxVQUFNLElBQUksU0FBUztBQUNuQixVQUFNLGVBQWUsTUFBTTtBQUFBLE1BQUssRUFBRSxRQUFRLEVBQUU7QUFBQSxNQUFHLENBQUMsR0FBRyxNQUNqRCxNQUFNLEtBQUssRUFBRSxRQUFRLElBQUksRUFBRSxHQUFHLENBQUNDLElBQUcsTUFBTSxLQUFLLElBQUksU0FBUyxDQUFDLEVBQUUsQ0FBQyxJQUFJLFNBQVMsQ0FBQyxFQUFFLElBQUksQ0FBQyxDQUFDLE1BQU0sQ0FBQztBQUFBLElBQzdGO0FBQ0EsVUFBTSxlQUFlLE1BQU07QUFBQSxNQUFLLEVBQUUsUUFBUSxJQUFJLEVBQUU7QUFBQSxNQUFHLENBQUMsR0FBRyxNQUNyRCxNQUFNLEtBQUssRUFBRSxRQUFRLEVBQUUsR0FBRyxDQUFDQSxJQUFHLE1BQU0sS0FBSyxJQUFJLFNBQVMsQ0FBQyxFQUFFLENBQUMsSUFBSSxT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TyxLQUFNO0FBQ2xCLFlBQU0sSUFBSSxPQUFPLEtBQUs7QUFDdEIsUUFBRSxTQUNBLEtBQUssa0JBQWtCLFlBQ25CLEtBQUssV0FDSCxhQUNBLFlBQ0Y7QUFDTixRQUFFLFlBQVksS0FBSztBQUNuQixRQUFFLFdBQVcsS0FBSyxTQUFTO0FBQzNCLFFBQUUsUUFBUSxLQUFLO0FBQ2YsUUFBRSxRQUFRLEtBQUssSUFBSSxHQUFHLEtBQUssY0FBYyxLQUFLLFFBQVE7QUFDdEQsUUFBRSxXQUFXLEtBQUs7QUFDbEIsUUFBRSxjQUFjLEtBQUs7QUFDckIsUUFBRSxVQUFVLEtBQUs7QUFDakIsUUFBRSxPQUFPLEtBQUs7QUFDZCxRQUFFLGFBQWEsS0FBSztBQUNwQixRQUFFLGNBQWMsS0FBSyxRQUFRLFNBQVM7QUFDdEMsUUFBRSxtQkFBbUIsS0FBSyxRQUFRLG9CQUFvQjtBQUN0RCxRQUFFLGlCQUFpQixLQUFLLE1BQU0sS0FBSyxpQkFBaUIsR0FBRyxJQUFJO0FBQzNELFFBQUUsY0FBYyxLQUFLO0FBQ3JCLFFBQUUsY0FBYyxLQUFLLFFBQVEsZUFBZTtBQUM1QyxRQUFFLFlBQVksS0FBSztBQUNuQixRQUFFLFlBQVksS0FBSztBQUNuQixRQUFFLFNBQVMsS0FBSztBQUNoQixRQUFFLE1BQU0sS0FBSztBQUNiLFFBQUUsYUFBYSxLQUFLO0FBQ3BCLFFBQUUsU0FBUyxFQUFFLEtBQUssS0FBSyxhQUFhLEtBQUssS0FBSyxZQUFZO0FBQUEsSUFDNUQ7QUFBQSxFQUNGO0FBRUEsV0FBUyxpQkFBaUIsb0JBQW9CLE1BQU07QUFDbEQsU0FBSyxTQUFTLE9BQU8sTUFBTSxLQUFLLE1BQU07QUFDcEMsYUFBTyxjQUFjLElBQUksTUFBTSxRQUFRLENBQUM7QUFBQSxJQUMxQyxDQUFDO0FBQ0QsUUFBSSxVQUFVO0FBQUEsRUFDaEIsQ0FBQzsiLAogICJuYW1lcyI6IFsiYiIsICJkaWdpdHMiLCAidyIsICJyZWciLCAiciIsICJjIiwgIm5yIiwgIm5jIiwgIl8iLCAiYmFuZHMiLCAicm93Q2VsbHMiLCAiY29sQ2VsbHMiXQp9Cg==
