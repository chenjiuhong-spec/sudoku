import { registerAutoSave } from '@pillowfort/web-kit/platform';
import { SudokuAudio } from './audio';
import { BoardCanvas } from './boardCanvas';
import {
  generateDailyPuzzle,
  getDailyChallengeSpec,
  getTodayUtcDateString,
} from './daily';
import { FireworksOverlay } from './fireworks';
import { renderFlagSvg } from './flags';
import {
  GlobalLeaderboardErrorReason,
  fetchCloudPlayerProfile,
  fetchGlobalLeaderboard,
  submitGlobalScore,
} from './globalLeaderboard';
import {
  formatAutoSaved,
  formatFeaturedModeDesc,
  formatGamesCleared,
  formatGamesCount,
  formatSavedCount,
  formatStage,
  formatStageCompact,
  formatStreakNextHint,
  formatSyncRestored,
  formatVariantModeTag,
  formatVariantSavedBadge,
  formatWeeklyResetCountdown,
  formatWeeklyResetLocalHint,
  getBundle,
  getLocalizedCountryName,
} from './i18n';
import {
  DEFAULT_SETTINGS,
  DailyCompletionsMap,
  DifficultyProgression,
  addLeaderboardEntry,
  aggregateLeaderboardAllModes,
  computeCompletionScore,
  computeLiveScore,
  deleteLocalSavedGame,
  extractLegacySyncCode,
  getOrCreateDefaultNickname,
  getOrCreatePlayerId,
  hasCachedCustomNickname,
  hasCachedPlayerId,
  isLegacyDefaultName,
  loadAllSavedGames,
  loadBestScore,
  loadCountry,
  loadDailyCompletions,
  loadFeaturedMode,
  loadLeaderboard,
  loadNickname,
  loadPlayerId,
  loadProgression,
  loadSettings,
  makeDailySaveModeKey,
  makeProgressionKey,
  makeSaveModeKey,
  normalizeSyncCode,
  readAllLocalSavedGames,
  readCachedCountry,
  readCachedDailyCompletions,
  readCachedFeaturedMode,
  readCachedLanguage,
  readCachedNickname,
  readCachedProgression,
  resetDeviceDefaultNickname,
  sanitizeCountryCode,
  sanitizeNickname,
  saveCountry,
  saveDailyCompletion,
  saveFeaturedMode,
  saveNickname,
  savePlayerId,
  saveProgression,
  saveSettings,
  syncCloudProfileToLocalLeaderboard,
  updatePlayerLeaderboardProfile,
  writeLocalSavedGame,
} from './storage';
import { generatePuzzle } from './sudoku/generator';
import {
  CUBE_FACES,
  SAMURAI_SUBGRIDS,
  WINDOW_BOXES,
  getPeers,
  getWindowIndex,
  isActiveCell,
} from './sudoku/rules';
import {
  ACHIEVEMENTS,
  applyVictoryRewards,
  getAchievementDef,
  getStreakBonusPoints,
  getUnlockedAchievementIds,
  isDailyWinClaimedToday,
  loadRewards,
  mergeRewardsStates,
  readCachedRewards,
  resetWinStreak,
  saveRewards,
} from './rewards';
import {
  AchievementId,
  COUNTRIES,
  DIFFICULTIES,
  DifficultyId,
  FeaturedMode,
  GRID_SIZES,
  GameSettings,
  GlobalLeaderboardEntry,
  GridSize,
  LANGUAGE_OPTIONS,
  Language,
  LeaderboardEntry,
  LeaderboardMode,
  LeaderboardTab,
  MoveRecord,
  PuzzleData,
  RewardsState,
  SavedGameState,
  ScoreBreakdown,
  ScreenId,
  VARIANTS,
  VariantId,
  digitToSymbol,
  formatTime,
  getCountryByCode,
  getCurrentWeekKey,
  getDifficultyConfig,
  getEffectiveWeeklyScore,
  getLanguageOption,
  getNextWeeklyResetDate,
  getVariantConfig,
  normalizeLanguage,
} from './types';

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

class SudokuApp {
  private audio = new SudokuAudio();
  private boardCanvas: BoardCanvas;
  private fireworks: FireworksOverlay;

  // Persistent state
  private settings: GameSettings = {
    ...DEFAULT_SETTINGS,
    language: readCachedLanguage(),
  };
  private leaderboard: LeaderboardEntry[] = [];
  private dailyCompletions: DailyCompletionsMap = readCachedDailyCompletions();
  private bestScore = 0;
  private hadCachedPlayerIdAtBoot = hasCachedPlayerId();
  private playerId = getOrCreatePlayerId();
  private hadCachedNicknameAtBoot = hasCachedCustomNickname();
  private initialBootLanguage: Language = this.settings.language;
  private nickname = readCachedNickname(this.settings.language);
  private countryCode = readCachedCountry();
  private progression: DifficultyProgression = readCachedProgression();
  private featuredMode: FeaturedMode = readCachedFeaturedMode();
  private featuredModeTouched = false;
  private savedGames = new Map<string, SavedGameState>();
  private pendingResumeChoice: SavedGameState | null = null;
  private rewards: RewardsState = readCachedRewards();
  private toastQueue: AchievementId[] = [];
  private toastTimer: number | null = null;
  private activeToastId: AchievementId | null = null;
  private syncCopyTimer: number | null = null;
  private syncBindingInProgress = false;
  private lastSyncStatus: {
    kind: 'invalid' | 'binding' | 'restored' | 'bound' | 'offline' | 'already';
    tone: 'success' | 'error' | 'info';
    name?: string;
    totalScore?: number;
  } | null = null;

  // Navigation state
  private currentScreen: ScreenId = 'title';
  private previousScreen: ScreenId = 'title';
  private selectedVariant: VariantId = this.featuredMode.variant;
  private selectedSize: GridSize = this.featuredMode.size;
  private selectedDifficulty: DifficultyId = this.featuredMode.difficulty;

  // Leaderboard state (Global Workers + D1 & Local fallback)
  private lbTab: LeaderboardTab = 'global';
  private lbFilterVariant: LeaderboardMode = 'all';
  private lbGlobalVariant: LeaderboardMode = 'all';
  private globalEntries: GlobalLeaderboardEntry[] = [];
  private globalLoading = false;
  private globalError = false;
  private globalErrorReason: GlobalLeaderboardErrorReason | null = null;
  private globalErrorDetail = '';
  private globalFetchSeq = 0;
  private globalSyncedForRun = false;
  private dailyNewBestForRun = false;
  private lbResetTimer: number | null = null;
  private lastLbWeekKey = getCurrentWeekKey();

  // Active puzzle state
  private puzzle: PuzzleData | null = null;
  private values: number[][] = [];
  private notes: Set<number>[][] = [];
  private wrongMask: boolean[][] = [];
  private history: MoveRecord[] = [];
  private selectedRow = 0;
  private selectedCol = 0;
  private notesMode = false;
  private hintsLeft = 3;
  private hintsUsed = 0;
  private mistakes = 0;
  private maxMistakes = 3;
  private liveScore = 0;
  private finalBreakdown: ScoreBreakdown | null = null;
  private scoreSavedForRun = false;
  private lastSavedVariantTotal = 0;
  private lastSavedWeeklyTotal = 0;
  private lastSavedAllTimeTotal = 0;
  private elapsedSeconds = 0;
  private filledCount = 0;
  private paused = false;
  private won = false;
  private gameOver = false;
  private completedUnits = new Set<string>();

  // Loop & DOM refs
  private lastTs = 0;
  private rafId = 0;
  private gamepadCooldown = 0;

  private screens: Record<ScreenId, HTMLElement>;
  private modalPause: HTMLElement;
  private modalSettings: HTMLElement;
  private modalResult: HTMLElement;
  private modalSaves: HTMLElement;
  private modalResumeChoice: HTMLElement;
  private modalRewards: HTMLElement;
  private langPopoverBackdrop: HTMLElement;
  private boardWrap: HTMLElement;

  constructor() {
    this.screens = {
      title: byId('screen-title'),
      size: byId('screen-size'),
      difficulty: byId('screen-difficulty'),
      playing: byId('screen-playing'),
      gameover: byId('screen-playing'),
      leaderboard: byId('screen-leaderboard'),
    };
    this.modalPause = byId('modal-pause');
    this.modalSettings = byId('modal-settings');
    this.modalResult = byId('modal-result');
    this.modalSaves = byId('modal-saves');
    this.modalResumeChoice = byId('modal-resume-choice');
    this.modalRewards = byId('modal-rewards');
    this.langPopoverBackdrop = byId('lang-popover-backdrop');
    this.boardWrap = byId('board-wrap');

    // Hydrate local mid-game saves synchronously so Home UI renders immediately
    for (const save of readAllLocalSavedGames()) {
      this.savedGames.set(save.modeKey, save);
    }

    const canvas = byId<HTMLCanvasElement>('sudoku-canvas');
    this.boardCanvas = new BoardCanvas(
      canvas,
      (r, c) => this.selectCell(r, c),
      (z) => this.syncZoomLabel(z)
    );

    const fxCanvas = byId<HTMLCanvasElement>('victory-fx-canvas');
    this.fireworks = new FireworksOverlay(fxCanvas, byId('app'), {
      onBurst: (intensity) => this.audio.playFireworkPop(intensity),
    });

    this.buildLanguageSelectors();
    this.applyLanguage();
    this.bindEvents();
    this.registerWindowHandle();

    void this.hydrate();
    this.startLoop();
  }

  private async hydrate(): Promise<void> {
    const [
      settings,
      lb,
      country,
      prog,
      featured,
      remoteSaves,
      loadedRewards,
      dailyComps,
      hydratedPlayerId,
    ] = await Promise.all([
      loadSettings(),
      loadLeaderboard(),
      loadCountry(),
      loadProgression(),
      loadFeaturedMode(),
      loadAllSavedGames(),
      loadRewards(),
      loadDailyCompletions(),
      loadPlayerId(this.hadCachedPlayerIdAtBoot),
    ]);
    this.playerId = hydratedPlayerId;
    this.settings = settings;
    if (!this.hadCachedNicknameAtBoot && settings.language !== this.initialBootLanguage) {
      resetDeviceDefaultNickname(settings.language);
    }
    const nick = await loadNickname(settings.language);
    this.leaderboard = lb;
    this.dailyCompletions = dailyComps;
    this.nickname = nick;
    this.countryCode = country;
    const legacyEntry = lb.find(
      (e) => e.playerId === this.playerId && isLegacyDefaultName(e.nickname)
    );
    if (legacyEntry && legacyEntry.nickname !== nick) {
      this.leaderboard = await updatePlayerLeaderboardProfile(
        this.playerId,
        legacyEntry.nickname,
        nick,
        country
      );
    }
    this.bestScore = this.leaderboard.reduce((m, e) => Math.max(m, e.score), 0);
    for (const [k, v] of Object.entries(prog)) {
      this.progression[k] = Math.max(this.progression[k] ?? 0, v);
    }
    if (!this.featuredModeTouched) {
      this.featuredMode = featured;
    }
    for (const save of remoteSaves) {
      const existing = this.savedGames.get(save.modeKey);
      if (!existing || save.updatedAt > existing.updatedAt) {
        this.savedGames.set(save.modeKey, save);
      }
    }
    this.rewards = mergeRewardsStates(this.rewards, loadedRewards);

    this.audio.applySettings(this.settings);
    this.applyLanguage();
    this.syncSettingsUI();
    this.syncHomeProfileBar();
    this.syncRewardsUI();
    this.syncDailyChallengeCard();
    this.renderLeaderboard();
    this.syncWindowState();
  }

  private getPlayerTotalScore(): number {
    const keyName = sanitizeNickname(this.nickname, this.settings.language).trim().toLowerCase();
    let total = 0;
    for (const entry of this.leaderboard) {
      const matchesPlayer =
        (entry.playerId && entry.playerId === this.playerId) ||
        entry.nickname.trim().toLowerCase() === keyName;
      if (matchesPlayer) {
        total += entry.score;
      }
    }
    return total;
  }

  private getPlayerWeeklyScore(currentWeekKey: string = getCurrentWeekKey()): number {
    const keyName = sanitizeNickname(this.nickname, this.settings.language).trim().toLowerCase();
    let total = 0;
    for (const entry of this.leaderboard) {
      const matchesPlayer =
        (entry.playerId && entry.playerId === this.playerId) ||
        entry.nickname.trim().toLowerCase() === keyName;
      if (matchesPlayer) {
        total += getEffectiveWeeklyScore(entry, currentWeekKey);
      }
    }
    return total;
  }

  private syncHomeProfileBar(): void {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const country = getCountryByCode(this.countryCode);
    const countryLabel = getLocalizedCountryName(country, lang);
    const weeklyScore = this.getPlayerWeeklyScore();
    const totalScore = this.getPlayerTotalScore();

    const flagEl = byId('home-player-flag');
    flagEl.innerHTML = renderFlagSvg(country.code, {
      className: 'flag-svg flag-svg-profile',
      width: 22,
      height: 15,
    });
    flagEl.title = countryLabel;
    byId('home-player-name').textContent = this.nickname;
    byId('home-player-edit-hint').textContent = b.profileEditHint;
    byId('home-weekly-score-label').textContent = b.weeklyScoreShort;
    byId('home-weekly-score').textContent = weeklyScore.toLocaleString();
    byId('home-total-score-label').textContent = b.totalScoreShort;
    byId('home-total-score').textContent = totalScore.toLocaleString();
    byId('btn-home-profile').setAttribute(
      'aria-label',
      `${countryLabel} · ${this.nickname} · ${b.profileEditHint}`
    );
    const totalScoreBtn = byId('btn-home-total-score');
    totalScoreBtn.title = `${b.weeklyScoreLabel}: ${weeklyScore.toLocaleString()} · ${b.totalScoreLabel}: ${totalScore.toLocaleString()}`;
    totalScoreBtn.setAttribute(
      'aria-label',
      `${b.weeklyScoreLabel}: ${weeklyScore.toLocaleString()} · ${b.totalScoreLabel}: ${totalScore.toLocaleString()} · ${b.lbTabGlobal}`
    );
  }

  private syncRewardsUI(): void {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const streak = this.rewards.currentStreak;
    const dailyClaimed = isDailyWinClaimedToday(this.rewards);
    const unlockedCount = getUnlockedAchievementIds(this.rewards).length;
    const totalAchievements = ACHIEVEMENTS.length;

    const streakBtn = byId('btn-home-streak');
    streakBtn.classList.toggle('active-streak', streak > 0);
    byId('home-streak-text').textContent = `${b.streakPillPrefix} ${streak}`;
    streakBtn.setAttribute('aria-label', `${b.rewardsSummaryStreak}: ${streak}`);

    const dailyBtn = byId('btn-home-daily');
    dailyBtn.classList.toggle('available', !dailyClaimed);
    dailyBtn.classList.toggle('claimed', dailyClaimed);
    byId('home-daily-icon').textContent = dailyClaimed ? '✓' : '☀️';
    byId('home-daily-text').textContent = dailyClaimed ? b.dailyClaimedPill : b.dailyAvailablePill;
    dailyBtn.setAttribute(
      'aria-label',
      `${b.rewardsSummaryDaily}: ${dailyClaimed ? b.rewardsDailyClaimed : b.rewardsDailyAvailable}`
    );

    const rewardsBtn = byId('btn-home-rewards');
    byId('home-rewards-text').textContent = `${unlockedCount}/${totalAchievements}`;
    rewardsBtn.title = `${b.rewardsModalTitle} (${unlockedCount}/${totalAchievements})`;
    rewardsBtn.setAttribute(
      'aria-label',
      `${b.rewardsModalTitle} (${unlockedCount}/${totalAchievements})`
    );
  }

  private openRewardsModal(): void {
    this.renderRewardsModal();
    this.modalRewards.classList.remove('hidden');
  }

  private renderRewardsModal(): void {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const streak = this.rewards.currentStreak;
    const bestStreak = this.rewards.bestStreak;
    const nextStreakPts = getStreakBonusPoints(streak + 1);
    const dailyClaimed = isDailyWinClaimedToday(this.rewards);
    const unlockedIds = getUnlockedAchievementIds(this.rewards);

    byId('rewards-modal-title').textContent = b.rewardsModalTitle;
    byId('rewards-modal-sub').textContent = b.rewardsModalSub;
    byId('rewards-rules-heading').textContent = b.rewardsRulesHeading;
    byId('rewards-achievements-heading').textContent = b.achievementsHeading;
    byId('rewards-achievements-count').textContent = `${unlockedIds.length}/${ACHIEVEMENTS.length}`;
    byId('btn-rewards-done').textContent = b.done;

    const streakNextText = formatStreakNextHint(lang, bestStreak, nextStreakPts);

    byId('rewards-summary-grid').innerHTML = `
      <div class="rewards-stat-card${streak > 0 ? ' streak-hot' : ''}">
        <span class="rewards-stat-label">${escapeHtml(b.rewardsSummaryStreak)}</span>
        <span class="rewards-stat-value">🔥 ${streak}</span>
        <span class="rewards-stat-sub">${escapeHtml(streakNextText)}</span>
      </div>
      <div class="rewards-stat-card ${dailyClaimed ? 'daily-done' : 'daily-ready'}">
        <span class="rewards-stat-label">${escapeHtml(b.rewardsSummaryDaily)}</span>
        <span class="rewards-stat-value">${dailyClaimed ? '✓ ' : '☀️ '}${escapeHtml(
          dailyClaimed ? b.rewardsDailyClaimed : b.rewardsDailyAvailable
        )}</span>
        <span class="rewards-stat-sub">${escapeHtml(b.ruleDailyDesc)}</span>
      </div>
    `;

    byId('rewards-rules-list').innerHTML = `
      <div class="reward-rule-row">
        <div class="reward-rule-copy">
          <div class="reward-rule-title">${escapeHtml(b.rulePerfectTitle)}</div>
          <div class="reward-rule-desc">${escapeHtml(b.rulePerfectDesc)}</div>
        </div>
        <span class="reward-rule-badge">${escapeHtml(b.rulePerfectBadge)}</span>
      </div>
      <div class="reward-rule-row">
        <div class="reward-rule-copy">
          <div class="reward-rule-title">${escapeHtml(b.ruleStreakTitle)}</div>
          <div class="reward-rule-desc">${escapeHtml(b.ruleStreakDesc)}</div>
        </div>
        <span class="reward-rule-badge">${escapeHtml(b.ruleStreakBadge)}</span>
      </div>
      <div class="reward-rule-row">
        <div class="reward-rule-copy">
          <div class="reward-rule-title">${escapeHtml(b.ruleDailyTitle)}</div>
          <div class="reward-rule-desc">${escapeHtml(b.ruleDailyDesc)}</div>
        </div>
        <span class="reward-rule-badge">${escapeHtml(b.ruleDailyBadge)}</span>
      </div>
    `;

    const listEl = byId('rewards-achievements-list');
    listEl.innerHTML = '';
    for (const def of ACHIEVEMENTS) {
      const unlocked = Boolean(this.rewards.unlockedAchievements[def.id]);
      const text = b.achievements[def.id];
      let progressNote = '';
      if (!unlocked) {
        if (def.id === 'streak_master') {
          progressNote = ` (${Math.min(3, this.rewards.bestStreak)}/3)`;
        } else if (def.id === 'versatile_player') {
          progressNote = ` (${Math.min(3, this.rewards.clearedVariants.length)}/3)`;
        }
      }
      const row = document.createElement('div');
      row.className = `achievement-row ${unlocked ? 'unlocked' : 'locked'}`;
      row.innerHTML = `
        <div class="achievement-icon" aria-hidden="true">${def.iconSvg}</div>
        <div class="achievement-body">
          <div class="achievement-title">${escapeHtml(text.title)}</div>
          <div class="achievement-desc">${escapeHtml(text.desc)}${escapeHtml(progressNote)}</div>
        </div>
        <div class="achievement-meta">
          <span class="achievement-pts">+${def.bonusPoints} ${escapeHtml(b.ptsUnit)}</span>
          <span class="achievement-status">${escapeHtml(
            unlocked ? `✓ ${b.achievementUnlockedTag}` : b.achievementLockedTag
          )}</span>
        </div>
      `;
      listEl.appendChild(row);
    }
  }

  private enqueueAchievementToasts(ids: AchievementId[]): void {
    if (ids.length === 0) return;
    this.toastQueue.push(...ids);
    if (!this.activeToastId) {
      this.showNextAchievementToast();
    }
  }

  private renderActiveToast(): void {
    const toastEl = byId('achievement-toast');
    if (!this.activeToastId) {
      toastEl.classList.add('hidden');
      return;
    }
    const b = getBundle(this.settings.language);
    const def = getAchievementDef(this.activeToastId);
    const text = b.achievements[this.activeToastId];
    byId('achievement-toast-icon').innerHTML = def.iconSvg;
    byId('achievement-toast-kicker').textContent = b.achievementToastTitle;
    byId('achievement-toast-title').textContent = text.title;
    byId('achievement-toast-pts').textContent = `+${def.bonusPoints} ${b.ptsUnit}`;
    toastEl.classList.remove('hidden');
  }

  private showNextAchievementToast(): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    const next = this.toastQueue.shift() ?? null;
    this.activeToastId = next;
    const toastEl = byId('achievement-toast');
    if (!next) {
      toastEl.classList.add('hidden');
      return;
    }
    // Restart slide-down animation cleanly for consecutive toasts
    toastEl.classList.add('hidden');
    void toastEl.offsetWidth;
    this.renderActiveToast();
    this.toastTimer = window.setTimeout(() => {
      this.toastTimer = null;
      this.showNextAchievementToast();
    }, 3200);
  }

  private resetStreakOnFail(): void {
    const next = resetWinStreak(this.rewards);
    if (next !== this.rewards) {
      this.rewards = next;
      void saveRewards(this.rewards);
      this.syncRewardsUI();
      this.syncWindowState();
    }
  }

  private buildCountryPicker(): void {
    const lang = this.settings.language;
    const grid = byId('country-picker-grid');
    grid.innerHTML = '';
    for (const c of COUNTRIES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `country-btn${c.code === this.countryCode ? ' active' : ''}`;
      btn.dataset.country = c.code;
      const label = getLocalizedCountryName(c, lang);
      btn.innerHTML = `${renderFlagSvg(c.code, {
        className: 'flag-svg flag-svg-picker',
        width: 24,
        height: 16,
      })}<span class="country-btn-name">${escapeHtml(label)}</span>`;
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(c.code === this.countryCode));
      btn.addEventListener('click', () => {
        this.unlockAudio();
        this.audio.play('btn');
        this.selectCountry(c.code);
      });
      grid.appendChild(btn);
    }
    this.syncCountryPickerSelection();
  }

  private syncCountryPickerSelection(): void {
    const lang = this.settings.language;
    const current = getCountryByCode(this.countryCode);
    const currentLabel = getLocalizedCountryName(current, lang);
    byId('settings-country-current').innerHTML = `${renderFlagSvg(current.code, {
      className: 'flag-svg flag-svg-inline',
      width: 18,
      height: 12,
    })}<span>${escapeHtml(currentLabel)}</span>`;
    const buttons = byId('country-picker-grid').querySelectorAll<HTMLButtonElement>('.country-btn');
    buttons.forEach((btn) => {
      const active = btn.dataset.country === this.countryCode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });
  }

  private selectCountry(code: string): void {
    const clean = sanitizeCountryCode(code);
    if (this.countryCode === clean) return;
    this.countryCode = clean;
    void saveCountry(clean);
    void updatePlayerLeaderboardProfile(this.playerId, this.nickname, this.nickname, clean).then(
      (updated) => {
        this.leaderboard = updated;
        this.syncHomeProfileBar();
        if (this.lbTab === 'local') {
          this.renderLeaderboard();
        }
      }
    );
    this.syncCountryPickerSelection();
    this.syncHomeProfileBar();
    this.renderLeaderboard();
    this.syncWindowState();
  }

  private syncDailyChallengeCard(): void {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const spec = getDailyChallengeSpec();
    const completion = this.dailyCompletions[spec.date];
    const inProgress = this.savedGames.get(makeDailySaveModeKey(spec.date));

    const modeDesc = formatFeaturedModeDesc(
      lang,
      spec.variant,
      spec.size,
      spec.difficulty
    );

    const btn = byId('btn-daily-play');
    const iconEl = byId('home-daily-challenge-icon');
    const textEl = byId('home-daily-challenge-text');

    let statusSummary: string;
    if (inProgress) {
      btn.classList.remove('completed');
      btn.classList.add('in-progress');
      iconEl.textContent = '▶';
      textEl.textContent = b.dailyChallengePill;
      statusSummary = `${b.dailyInProgressPrefix} · ${inProgress.progressPercent}% · ${formatTime(inProgress.elapsedSeconds)}`;
    } else if (completion) {
      btn.classList.add('completed');
      btn.classList.remove('in-progress');
      iconEl.textContent = '✓';
      textEl.textContent = b.dailyChallengePill;
      statusSummary = `${b.dailyCompletedPrefix} · ${formatTime(completion.bestTimeSeconds)}`;
    } else {
      btn.classList.remove('completed', 'in-progress');
      iconEl.textContent = '📅';
      textEl.textContent = b.dailyChallengePill;
      statusSummary = b.dailyPlayToday;
    }

    const fullLabel = `${b.dailyChallengeTitle} ${spec.date} · ${modeDesc} · ${statusSummary}`;
    btn.title = fullLabel;
    btn.setAttribute('aria-label', fullLabel);
  }

  private syncFeaturedBanner(): void {
    byId('quick-desc').textContent = formatFeaturedModeDesc(
      this.settings.language,
      this.featuredMode.variant,
      this.featuredMode.size,
      this.featuredMode.difficulty
    );
  }

  private buildLanguageSelectors(): void {
    const grid = byId('lang-popover-grid');
    grid.innerHTML = '';
    for (const opt of LANGUAGE_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lang-option-btn';
      btn.dataset.lang = opt.code;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(opt.code === this.settings.language));
      btn.innerHTML = `<span class="lang-option-name">${escapeHtml(opt.nativeName)}</span><span class="lang-option-check" aria-hidden="true">✓</span>`;
      btn.addEventListener('click', () => {
        this.unlockAudio();
        this.audio.play('btn');
        this.closeLanguagePopover();
        this.setLanguage(opt.code);
      });
      grid.appendChild(btn);
    }

    const select = byId<HTMLSelectElement>('select-language');
    select.innerHTML = '';
    for (const opt of LANGUAGE_OPTIONS) {
      const optionEl = document.createElement('option');
      optionEl.value = opt.code;
      optionEl.textContent = opt.nativeName;
      select.appendChild(optionEl);
    }
  }

  private syncLanguageSelectors(): void {
    const lang = this.settings.language;
    const langOpt = getLanguageOption(lang);
    const b = getBundle(lang);
    byId('home-lang-label').textContent = langOpt.shortLabel;
    byId('play-lang-label').textContent = langOpt.shortLabel;
    const tooltip = `${b.languageLabel}: ${langOpt.nativeName}`;
    byId('btn-home-lang').title = tooltip;
    byId('btn-home-lang').setAttribute('aria-label', tooltip);
    byId('btn-play-lang').title = tooltip;
    byId('btn-play-lang').setAttribute('aria-label', tooltip);
    byId('lang-popover-title').textContent = b.languageLabel;

    const buttons = byId('lang-popover-grid').querySelectorAll<HTMLButtonElement>('.lang-option-btn');
    buttons.forEach((btn) => {
      const active = btn.dataset.lang === lang;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    const select = byId<HTMLSelectElement>('select-language');
    if (select.value !== lang) {
      select.value = lang;
    }
  }

  private openLanguagePopover(): void {
    this.syncLanguageSelectors();
    this.langPopoverBackdrop.classList.remove('hidden');
    byId('btn-home-lang').setAttribute('aria-expanded', 'true');
    byId('btn-play-lang').setAttribute('aria-expanded', 'true');
  }

  private closeLanguagePopover(): void {
    if (!this.langPopoverBackdrop.classList.contains('hidden')) {
      this.langPopoverBackdrop.classList.add('hidden');
    }
    byId('btn-home-lang').setAttribute('aria-expanded', 'false');
    byId('btn-play-lang').setAttribute('aria-expanded', 'false');
  }

  private toggleLanguagePopover(): void {
    this.unlockAudio();
    this.audio.play('btn');
    if (this.langPopoverBackdrop.classList.contains('hidden')) {
      this.openLanguagePopover();
    } else {
      this.closeLanguagePopover();
    }
  }

  public setLanguage(lang: Language): void {
    const cleanLang: Language = normalizeLanguage(lang) ?? 'en';
    if (this.settings.language === cleanLang) {
      this.syncLanguageSelectors();
      return;
    }
    this.settings.language = cleanLang;
    void saveSettings(this.settings);
    this.applyLanguage();
    this.syncSettingsUI();
    this.syncWindowState();
  }

  private applyLanguage(): void {
    const lang = this.settings.language;
    const langOpt = getLanguageOption(lang);
    const b = getBundle(lang);
    document.documentElement.lang = langOpt.htmlLang;
    document.title = b.appTitle;

    // Home header & banner
    this.syncHomeProfileBar();
    this.syncRewardsUI();
    this.syncDailyChallengeCard();
    byId('brand-title').textContent = b.appTitle;
    byId('brand-sub').textContent = b.appSubtitle;
    byId('btn-home-lb-label').textContent = b.leaderboard;
    byId('btn-home-leaderboard').title = b.leaderboard;
    byId('btn-home-leaderboard').setAttribute('aria-label', b.leaderboard);
    byId('btn-home-sound').title = b.toggleSound;
    byId('btn-home-settings').title = b.settings;
    byId('btn-home-settings').setAttribute('aria-label', b.settings);
    this.syncLanguageSelectors();
    byId('quick-badge').textContent = b.featuredMode;
    this.syncFeaturedBanner();
    byId('btn-quick-play').textContent = b.startGame;
    byId('variant-heading').textContent = b.selectVariantHeading;

    // Size & Difficulty screens
    byId('size-back-label').textContent = b.variantsBack;
    byId('size-step-pill').textContent = b.step2of3;
    byId('size-title').textContent = b.selectGridSize;
    byId('size-desc').textContent = b.selectGridSizeDesc;
    byId('diff-title').textContent = b.selectDifficulty;

    // Gameplay HUD & Toolbar
    byId('lbl-best').textContent = this.puzzle?.dailyDate ? b.dailyBestTimeLabel : b.best;
    byId('lbl-score').textContent = b.score;
    byId('lbl-mistakes').textContent = b.mistakes;
    byId('lbl-undo').textContent = b.undo;
    byId('lbl-erase').textContent = b.erase;
    byId('lbl-notes').textContent = b.notes;
    byId('lbl-hint').textContent = b.hint;
    byId('btn-zoom-fit').textContent = b.zoomFit;
    this.syncNotesButton();

    // Leaderboard screen
    byId('lb-back-label').textContent = b.back;
    byId('lb-title').textContent = b.leaderboard;
    this.syncLeaderboardHeader();

    // Pause modal
    byId('pause-title').textContent = b.gamePaused;
    byId('btn-pause-resume').textContent = b.resume;
    byId('btn-pause-restart').textContent = b.restartPuzzle;
    byId('btn-pause-menu').textContent = b.changeMode;

    // Settings modal
    byId('settings-title').textContent = b.settings;
    byId('lbl-set-player-name').textContent = b.playerNameLabel;
    byId<HTMLInputElement>('input-player-name').placeholder = getOrCreateDefaultNickname(lang);
    byId('lbl-set-nationality').textContent = b.nationalityLabel;
    this.buildCountryPicker();
    byId('lbl-set-sync-title').textContent = b.syncSectionTitle;
    byId('lbl-set-sync-hint').textContent = b.syncSectionHint;
    byId('lbl-set-sync-my-code').textContent = b.syncMyCodeLabel;
    byId<HTMLInputElement>('input-sync-code').placeholder = b.syncInputPlaceholder;
    this.syncCrossDeviceUI();
    byId('lbl-set-lang').textContent = b.languageLabel;
    byId('lbl-set-music').textContent = b.bgMusic;
    byId('lbl-set-sfx').textContent = b.sfx;
    byId('lbl-set-autoclear').textContent = b.autoClearNotes;
    byId('lbl-set-highlight').textContent = b.highlightSame;
    byId('btn-settings-done').textContent = b.done;

    // Result modal static controls
    byId('btn-result-continue').textContent = b.secondChance;
    byId('btn-result-again').textContent = this.puzzle?.dailyDate ? b.dailyReplayCta : b.newPuzzle;
    byId('btn-result-lb').textContent = b.viewLeaderboard;
    byId('btn-result-menu').textContent = b.mainMenu;

    // Saved games & Resume choice modals
    byId('continue-heading').textContent = b.continueSectionTitle;
    byId('saves-modal-title').textContent = b.savedGamesModalTitle;
    byId('saves-modal-sub').textContent = b.savedGamesModalSub;
    byId('btn-saves-done').textContent = b.close;
    byId('resume-choice-title').textContent = b.resumeChoiceTitle;
    byId('resume-choice-desc').textContent = b.resumeChoiceDesc;
    byId('btn-resume-choice-continue').textContent = b.continueSavedGame;
    byId('btn-resume-choice-new').textContent = b.startNewGameChoice;
    byId('btn-resume-choice-cancel').textContent = b.cancel;

    // Rebuild dynamic menus & views
    this.renderContinueSection();
    this.buildStaticMenus();
    this.updateDifficultyHeader();
    this.renderLeaderboard();
    if (!this.modalSaves.classList.contains('hidden')) {
      this.renderSavesModalList();
    }
    if (!this.modalRewards.classList.contains('hidden')) {
      this.renderRewardsModal();
    }
    if (this.activeToastId) {
      this.renderActiveToast();
    }
    if (!this.modalResumeChoice.classList.contains('hidden') && this.pendingResumeChoice) {
      this.renderResumeChoicePreview(this.pendingResumeChoice);
    }
    if (this.puzzle) {
      this.syncVariantLegend();
      this.syncPlayingHUD();
      if (this.currentScreen === 'playing' && this.paused) {
        const dCfg = b.difficulties[this.puzzle.difficulty];
        byId('pause-summary').textContent = this.puzzle.dailyDate
          ? `${b.dailyChallengeTitle} · ${this.puzzle.dailyDate} · ${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)}`
          : `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} · ${dCfg.name} ${formatStageCompact(lang, this.puzzle.stage)}`;
      }
      if (
        this.currentScreen === 'playing' &&
        this.gameOver &&
        !this.modalResult.classList.contains('hidden')
      ) {
        this.showResultModal(this.won);
      }
    }
  }

  private getSortedSavedGames(): SavedGameState[] {
    return Array.from(this.savedGames.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private getSavedGame(
    variant: VariantId,
    size: GridSize,
    difficulty: DifficultyId
  ): SavedGameState | undefined {
    return this.savedGames.get(makeSaveModeKey(variant, size, difficulty));
  }

  private formatSaveTitle(save: SavedGameState): string {
    const lang = this.settings.language;
    const b = getBundle(lang);
    if (save.dailyDate) {
      return `${b.dailyChallengeTitle} · ${save.dailyDate}`;
    }
    const modeTag = formatVariantModeTag(lang, save.variant, save.size);
    const diffName = b.difficulties[save.difficulty].name;
    const stageTag = formatStageCompact(lang, save.puzzle.stage);
    return `${modeTag} · ${diffName} ${stageTag}`;
  }

  private getTrashIconSvg(): string {
    return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polyline points="3 6 5 6 21 6"></polyline>
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
      <path d="M10 11v6"></path>
      <path d="M14 11v6"></path>
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
    </svg>`;
  }

  private renderContinueSection(): void {
    const section = byId('continue-section');
    const slot = byId('continue-card-slot');
    const allBtn = byId('btn-all-saves');
    const saves = this.getSortedSavedGames();

    if (saves.length === 0) {
      section.classList.add('hidden');
      slot.innerHTML = '';
      allBtn.classList.add('hidden');
      return;
    }

    const lang = this.settings.language;
    const b = getBundle(lang);
    const latest = saves[0];
    const title = this.formatSaveTitle(latest);
    const metaText = `${latest.progressPercent}% · ${formatTime(latest.elapsedSeconds)}`;

    section.classList.remove('hidden');
    byId('continue-heading').textContent = b.continueSectionTitle;
    if (saves.length > 1) {
      allBtn.textContent = formatSavedCount(lang, saves.length);
      allBtn.classList.remove('hidden');
    } else {
      allBtn.classList.add('hidden');
    }

    slot.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'continue-card';
    card.dataset.modeKey = latest.modeKey;
    card.innerHTML = `
      <div class="continue-card-icon" aria-hidden="true">${this.getVariantSvg(latest.variant)}</div>
      <div class="continue-card-body">
        <div class="continue-card-title">${escapeHtml(title)}</div>
        <div class="continue-card-meta-row">
          <div class="save-progress-track" aria-hidden="true">
            <div class="save-progress-fill" style="width:${latest.progressPercent}%"></div>
          </div>
          <span class="save-meta-text">${escapeHtml(metaText)}</span>
        </div>
      </div>
      <div class="continue-card-actions">
        <button class="continue-cta" type="button">${escapeHtml(b.continueBtn)}</button>
        <button class="save-delete-btn continue-delete-btn" type="button" aria-label="${escapeHtml(b.deleteSaveLabel)}" title="${escapeHtml(b.deleteSaveLabel)}">
          ${this.getTrashIconSvg()}
        </button>
      </div>
    `;
    const launchResume = () => {
      this.unlockAudio();
      this.audio.play('btn');
      this.resumeGameFromSave(latest);
    };
    card.addEventListener('click', launchResume);
    card.querySelector('.continue-cta')?.addEventListener('click', (e) => {
      e.stopPropagation();
      launchResume();
    });
    card.querySelector('.continue-delete-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.unlockAudio();
      this.audio.play('erase');
      this.deleteSavedGame(latest.modeKey);
    });
    slot.appendChild(card);
  }

  private openSavesModal(): void {
    this.renderSavesModalList();
    this.modalSaves.classList.remove('hidden');
  }

  private renderSavesModalList(): void {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const listEl = byId('saves-list');
    const saves = this.getSortedSavedGames();
    listEl.innerHTML = '';

    if (saves.length === 0) {
      listEl.innerHTML = `<div class="lb-empty">${escapeHtml(b.savedGamesEmpty)}</div>`;
      return;
    }

    for (const save of saves) {
      const row = document.createElement('div');
      row.className = 'save-row';
      row.dataset.modeKey = save.modeKey;
      const title = this.formatSaveTitle(save);
      const metaText = `${save.progressPercent}% · ${formatTime(save.elapsedSeconds)}`;

      row.innerHTML = `
        <div class="continue-card-icon" aria-hidden="true">${this.getVariantSvg(save.variant)}</div>
        <button class="save-row-main" type="button">
          <span class="save-row-title">${escapeHtml(title)}</span>
          <span class="continue-card-meta-row">
            <span class="save-progress-track" aria-hidden="true">
              <span class="save-progress-fill" style="width:${save.progressPercent}%"></span>
            </span>
            <span class="save-meta-text">${escapeHtml(metaText)}</span>
          </span>
        </button>
        <div class="save-row-actions">
          <button class="save-row-resume-btn" type="button">${escapeHtml(b.continueBtn)}</button>
          <button class="save-delete-btn" type="button" aria-label="${escapeHtml(b.deleteSaveLabel)}" title="${escapeHtml(b.deleteSaveLabel)}">
            ${this.getTrashIconSvg()}
          </button>
        </div>
      `;

      const doResume = () => {
        this.unlockAudio();
        this.audio.play('btn');
        this.modalSaves.classList.add('hidden');
        this.resumeGameFromSave(save);
      };
      row.querySelector('.save-row-main')?.addEventListener('click', doResume);
      row.querySelector('.save-row-resume-btn')?.addEventListener('click', doResume);
      row.querySelector('.save-delete-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.audio.play('erase');
        this.deleteSavedGame(save.modeKey);
        this.renderSavesModalList();
        if (this.savedGames.size === 0) {
          this.modalSaves.classList.add('hidden');
        }
      });

      listEl.appendChild(row);
    }
  }

  private renderResumeChoicePreview(save: SavedGameState): void {
    const title = this.formatSaveTitle(save);
    const metaText = `${save.progressPercent}% · ${formatTime(save.elapsedSeconds)}`;
    byId('resume-choice-preview').innerHTML = `
      <div class="resume-choice-mode">${escapeHtml(title)}</div>
      <div class="continue-card-meta-row">
        <div class="save-progress-track" aria-hidden="true">
          <div class="save-progress-fill" style="width:${save.progressPercent}%"></div>
        </div>
        <span class="save-meta-text">${escapeHtml(metaText)}</span>
      </div>
    `;
  }

  private openResumeChoiceModal(save: SavedGameState): void {
    this.pendingResumeChoice = save;
    this.renderResumeChoicePreview(save);
    this.modalResumeChoice.classList.remove('hidden');
  }

  private buildStaticMenus(): void {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const allSaves = this.getSortedSavedGames().filter((s) => !s.dailyDate);

    // Layer 1: Variant cards
    const variantGrid = byId('variant-grid');
    variantGrid.innerHTML = '';
    for (const v of VARIANTS) {
      const vt = b.variants[v.id];
      const variantSaves = allSaves.filter((s) => s.variant === v.id);
      const savePillHtml =
        variantSaves.length > 0
          ? `<div class="card-continue-pill"><span class="card-continue-dot" aria-hidden="true"></span><span>${escapeHtml(formatVariantSavedBadge(lang, variantSaves.length, variantSaves[0].progressPercent))}</span></div>`
          : '';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'select-card';
      btn.dataset.variant = v.id;
      const variantBadgeText =
        v.bonusPoints > 0 ? `+${v.bonusPoints}` : vt.sizeTag;
      btn.innerHTML = `
        <div class="card-icon-box" aria-hidden="true">${this.getVariantSvg(v.id)}</div>
        <div class="card-body">
          <div class="card-title-row">
            <span class="card-title">${vt.name}</span>
            <span class="card-badge">${variantBadgeText}</span>
          </div>
          <div class="card-sub">${vt.tagline}</div>
          ${savePillHtml}
        </div>
        <svg class="card-chevron" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
      `;
      btn.addEventListener('click', () => {
        this.unlockAudio();
        this.audio.play('btn');
        this.selectedVariant = v.id;
        if (v.supportsSizes) {
          this.showScreen('size');
        } else {
          this.selectedSize = v.defaultSize;
          this.updateDifficultyHeader();
          this.showScreen('difficulty');
        }
      });
      variantGrid.appendChild(btn);
    }

    // Layer 2: Grid sizes
    const sizeGrid = byId('size-grid');
    sizeGrid.innerHTML = '';
    for (const g of GRID_SIZES) {
      const st = b.sizes[g.size];
      const sizeSaves = allSaves.filter((s) => s.variant === 'classic' && s.size === g.size);
      const sizePillHtml =
        sizeSaves.length > 0
          ? `<div class="card-continue-pill"><span class="card-continue-dot" aria-hidden="true"></span><span>${escapeHtml(formatVariantSavedBadge(lang, sizeSaves.length, sizeSaves[0].progressPercent))}</span></div>`
          : '';
      const sizeBadgeText =
        g.bonusPoints > 0 ? `+${g.bonusPoints} ${b.ptsUnit}` : b.sizeBaseBadge;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'select-card';
      btn.dataset.size = String(g.size);
      btn.innerHTML = `
        <div class="card-icon-box" aria-hidden="true">
          <strong style="font-family:'SpaceMono',monospace;font-size:15px;">${g.size}×${g.size}</strong>
        </div>
        <div class="card-body">
          <div class="card-title-row">
            <span class="card-title">${st.label}</span>
            <span class="card-badge">${sizeBadgeText}</span>
          </div>
          <div class="card-sub">${st.sub}</div>
          ${sizePillHtml}
        </div>
      `;
      btn.addEventListener('click', () => {
        this.unlockAudio();
        this.audio.play('btn');
        this.selectedSize = g.size;
        this.updateDifficultyHeader();
        this.showScreen('difficulty');
      });
      sizeGrid.appendChild(btn);
    }

    this.renderDifficultyCards();
    this.buildLeaderboardFilters();
  }

  private renderDifficultyCards(): void {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const vCfg = getVariantConfig(this.selectedVariant);
    const activeSize = vCfg.supportsSizes ? this.selectedSize : vCfg.defaultSize;

    const diffGrid = byId('difficulty-grid');
    diffGrid.innerHTML = '';
    for (const d of DIFFICULTIES) {
      const dt = b.difficulties[d.id];
      const progKey = makeProgressionKey(this.selectedVariant, activeSize, d.id);
      const nextStage = (this.progression[progKey] ?? 0) + 1;
      const existingSave = this.getSavedGame(this.selectedVariant, activeSize, d.id);
      const savePillHtml = existingSave
        ? `<div class="card-continue-pill"><span class="card-continue-dot" aria-hidden="true"></span><span>${escapeHtml(`${b.continueBadge} · ${existingSave.progressPercent}% · ${formatTime(existingSave.elapsedSeconds)}`)}</span></div>`
        : '';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'select-card';
      btn.dataset.difficulty = d.id;
      btn.innerHTML = `
        <div class="card-icon-box${d.id === 'expert' ? ' icon-expert' : ''}" aria-hidden="true">
          <strong style="font-family:'SpaceMono',monospace;font-size:17px;">+${d.basePoints}</strong>
        </div>
        <div class="card-body">
          <div class="card-title-row">
            <span class="card-title">${dt.name}</span>
            <span class="card-badge-group">
              <span class="stage-pill">${formatStage(lang, existingSave ? existingSave.puzzle.stage : nextStage)}</span>
              <span class="card-badge badge-${d.id}">${dt.pointsBadge}</span>
            </span>
          </div>
          <div class="card-sub">${dt.tagline}</div>
          ${savePillHtml}
        </div>
        <svg class="card-chevron" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
      `;
      btn.addEventListener('click', () => {
        this.unlockAudio();
        this.audio.play('btn');
        this.selectedDifficulty = d.id;
        const saved = this.getSavedGame(this.selectedVariant, activeSize, d.id);
        if (saved) {
          this.openResumeChoiceModal(saved);
        } else {
          this.startNewGame(this.selectedVariant, this.selectedSize, this.selectedDifficulty);
        }
      });
      diffGrid.appendChild(btn);
    }
  }

  private getVariantSvg(id: VariantId): string {
    switch (id) {
      case 'classic':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <line x1="10.3" y1="3" x2="10.3" y2="25"/><line x1="17.7" y1="3" x2="17.7" y2="25"/>
          <line x1="3" y1="10.3" x2="25" y2="10.3"/><line x1="3" y1="17.7" x2="25" y2="17.7"/>
        </svg>`;
      case 'killer':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <rect x="6" y="6" width="16" height="9" rx="1.5" stroke-dasharray="3 2"/>
          <text x="8" y="12.5" font-size="6.5" fill="currentColor" stroke="none" font-family="SpaceMono,monospace" font-weight="700">14</text>
        </svg>`;
      case 'jigsaw':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <path d="M3 12 H12 V8 H18 V16 H25" stroke-linejoin="round"/>
          <path d="M12 12 V20 H18 V25" stroke-linejoin="round"/>
        </svg>`;
      case 'consecutive':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <line x1="14" y1="3" x2="14" y2="25" stroke-opacity="0.4"/>
          <line x1="3" y1="14" x2="25" y2="14" stroke-opacity="0.4"/>
          <rect x="12" y="6" width="4" height="6" rx="2" fill="#FFFFFF"/>
          <rect x="16.5" y="12" width="6" height="4" rx="2" fill="#FFFFFF"/>
        </svg>`;
      case 'nonconsecutive':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <text x="6.5" y="16.5" font-size="8.5" fill="currentColor" stroke="none" font-family="SpaceMono,monospace" font-weight="700">≠1</text>
          <line x1="21" y1="7" x2="7" y2="21" stroke-opacity="0.25"/>
        </svg>`;
      case 'window':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <rect x="6" y="6" width="6.5" height="6.5" rx="1" fill="rgba(46,88,184,0.22)"/>
          <rect x="15.5" y="6" width="6.5" height="6.5" rx="1" fill="rgba(46,88,184,0.22)"/>
          <rect x="6" y="15.5" width="6.5" height="6.5" rx="1" fill="rgba(46,88,184,0.22)"/>
          <rect x="15.5" y="15.5" width="6.5" height="6.5" rx="1" fill="rgba(46,88,184,0.22)"/>
        </svg>`;
      case 'skyscraper':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="4" y="15" width="5" height="9" rx="1" fill="rgba(46,88,184,0.18)"/>
          <rect x="11.5" y="6" width="5" height="18" rx="1" fill="rgba(46,88,184,0.3)"/>
          <rect x="19" y="11" width="5" height="13" rx="1" fill="rgba(46,88,184,0.18)"/>
        </svg>`;
      case 'arrow':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="8" cy="20" r="4" fill="rgba(14,116,144,0.18)"/>
          <path d="M11 17 L21 7"/>
          <polyline points="15 7 21 7 21 13"/>
        </svg>`;
      case 'diagonal':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <line x1="4" y1="4" x2="24" y2="24" stroke-dasharray="3 2"/>
          <line x1="24" y1="4" x2="4" y2="24" stroke-dasharray="3 2"/>
        </svg>`;
      case 'oddeven':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8">
          <rect x="3" y="3" width="22" height="22" rx="2"/>
          <circle cx="9.5" cy="9.5" r="3.5" fill="rgba(79,70,229,0.2)"/>
          <rect x="15" y="15" width="7" height="7" rx="1.5" fill="rgba(217,119,6,0.22)"/>
        </svg>`;
      case 'samurai':
        return `<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6">
          <rect x="3" y="3" width="10" height="10" rx="1"/>
          <rect x="15" y="3" width="10" height="10" rx="1"/>
          <rect x="3" y="15" width="10" height="10" rx="1"/>
          <rect x="15" y="15" width="10" height="10" rx="1"/>
          <rect x="9" y="9" width="10" height="10" rx="1" fill="rgba(46,88,184,0.16)"/>
        </svg>`;
      case 'cubenet':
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

  private syncLeaderboardResetBanner(now: Date = new Date()): string {
    const lang = this.settings.language;
    const weekKey = getCurrentWeekKey(now);
    const resetDate = getNextWeeklyResetDate(now);
    byId('lb-reset-countdown').textContent = formatWeeklyResetCountdown(lang, resetDate, now);
    byId('lb-reset-week').textContent = weekKey;
    byId('lb-reset-local').textContent = formatWeeklyResetLocalHint(lang, resetDate);
    return weekKey;
  }

  private syncLeaderboardHeader(): void {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const isGlobal = this.lbTab === 'global';
    const isLocal = this.lbTab === 'local';
    const isAll = isGlobal ? this.lbGlobalVariant === 'all' : this.lbFilterVariant === 'all';
    const weekKey = this.syncLeaderboardResetBanner();
    this.lastLbWeekKey = weekKey;

    byId('lb-arena-pill').textContent = isGlobal ? b.globalArena : b.localArena;
    const baseSub = isGlobal
      ? isAll
        ? b.lbGlobalSubtitleAll
        : b.lbGlobalSubtitle
      : isAll
        ? b.lbSubtitleAll
        : b.lbSubtitle;
    byId('lb-subtitle').textContent = baseSub;

    const globalBtn = byId('btn-lb-tab-global');
    const localBtn = byId('btn-lb-tab-local');
    globalBtn.textContent = b.lbTabGlobal;
    localBtn.textContent = b.lbTabLocal;
    globalBtn.classList.toggle('active', isGlobal);
    localBtn.classList.toggle('active', isLocal);
    globalBtn.setAttribute('aria-selected', String(isGlobal));
    localBtn.setAttribute('aria-selected', String(isLocal));
  }

  private setLeaderboardTab(tab: LeaderboardTab): void {
    if (this.lbTab === tab) {
      if (tab === 'global' && (this.globalError || this.globalEntries.length === 0)) {
        void this.loadGlobalLeaderboard();
      }
      return;
    }
    this.lbTab = tab;
    this.syncLeaderboardHeader();
    this.buildLeaderboardFilters();
    if (tab === 'global') {
      void this.loadGlobalLeaderboard();
    } else {
      this.renderLeaderboard();
    }
  }

  private buildLeaderboardFilters(): void {
    const b = getBundle(this.settings.language);
    const varRow = byId('lb-variant-filters');
    varRow.innerHTML = '';

    const varItems: Array<{ id: LeaderboardMode; label: string }> = [
      { id: 'all', label: b.allModes },
      ...VARIANTS.map((v) => ({ id: v.id, label: b.variants[v.id].shortName })),
    ];

    if (this.lbTab === 'global') {
      for (const item of varItems) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `filter-chip${item.id === this.lbGlobalVariant ? ' active' : ''}`;
        chip.textContent = item.label;
        chip.addEventListener('click', () => {
          this.audio.play('btn');
          if (this.lbGlobalVariant === item.id && !this.globalError) return;
          this.lbGlobalVariant = item.id;
          this.syncLeaderboardHeader();
          this.buildLeaderboardFilters();
          void this.loadGlobalLeaderboard();
        });
        varRow.appendChild(chip);
      }
      return;
    }

    for (const item of varItems) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `filter-chip${item.id === this.lbFilterVariant ? ' active' : ''}`;
      chip.textContent = item.label;
      chip.addEventListener('click', () => {
        this.audio.play('btn');
        this.lbFilterVariant = item.id;
        this.syncLeaderboardHeader();
        this.buildLeaderboardFilters();
        this.renderLeaderboard();
      });
      varRow.appendChild(chip);
    }
  }

  private bindEvents(): void {
    const onFirstGesture = () => {
      this.unlockAudio();
    };
    window.addEventListener('pointerdown', onFirstGesture, { once: true });
    window.addEventListener('keydown', onFirstGesture, { once: true });

    // Language switchers
    byId('btn-home-lang').addEventListener('click', () => this.toggleLanguagePopover());
    byId('btn-play-lang').addEventListener('click', () => this.toggleLanguagePopover());
    this.langPopoverBackdrop.addEventListener('click', (e) => {
      if (e.target === this.langPopoverBackdrop) {
        this.closeLanguagePopover();
      }
    });
    byId<HTMLSelectElement>('select-language').addEventListener('change', (e) => {
      this.unlockAudio();
      this.audio.play('btn');
      const val = normalizeLanguage((e.target as HTMLSelectElement).value);
      if (val) {
        this.setLanguage(val);
      }
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.langPopoverBackdrop.classList.contains('hidden')) {
        this.closeLanguagePopover();
      }
    });

    // Home / Layer 1 buttons
    byId('btn-daily-play').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      this.startDailyChallenge();
    });

    const launchQuickPlay = () => {
      this.unlockAudio();
      this.audio.play('btn');
      const { variant, size, difficulty } = this.featuredMode;
      this.selectedVariant = variant;
      this.selectedSize = size;
      this.selectedDifficulty = difficulty;
      const existing = this.getSavedGame(variant, size, difficulty);
      if (existing) {
        this.openResumeChoiceModal(existing);
      } else {
        this.startNewGame(variant, size, difficulty);
      }
    };
    byId('btn-quick-play').addEventListener('click', (e) => {
      e.stopPropagation();
      launchQuickPlay();
    });
    byId('quick-play-banner').addEventListener('click', launchQuickPlay);

    byId('btn-all-saves').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      this.openSavesModal();
    });

    const closeSavesModal = () => {
      this.audio.play('btn');
      this.modalSaves.classList.add('hidden');
    };
    byId('btn-saves-close').addEventListener('click', closeSavesModal);
    byId('btn-saves-done').addEventListener('click', closeSavesModal);

    byId('btn-resume-choice-continue').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      const save = this.pendingResumeChoice;
      this.pendingResumeChoice = null;
      this.modalResumeChoice.classList.add('hidden');
      if (save) {
        this.resumeGameFromSave(save);
      }
    });
    byId('btn-resume-choice-new').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      const save = this.pendingResumeChoice;
      this.pendingResumeChoice = null;
      this.modalResumeChoice.classList.add('hidden');
      if (save) {
        this.deleteSavedGame(save.modeKey);
        this.startNewGame(save.variant, save.size, save.difficulty);
      } else {
        this.startNewGame(this.selectedVariant, this.selectedSize, this.selectedDifficulty);
      }
    });
    byId('btn-resume-choice-cancel').addEventListener('click', () => {
      this.audio.play('btn');
      this.pendingResumeChoice = null;
      this.modalResumeChoice.classList.add('hidden');
    });

    byId('btn-home-profile').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      this.openSettings();
    });

    byId('btn-home-total-score').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      this.openLeaderboard('title', { tab: 'global', mode: 'all' });
    });

    const openRewards = () => {
      this.unlockAudio();
      this.audio.play('btn');
      this.openRewardsModal();
    };
    byId('btn-home-streak').addEventListener('click', openRewards);
    byId('btn-home-daily').addEventListener('click', openRewards);
    byId('btn-home-rewards').addEventListener('click', openRewards);

    const closeRewards = () => {
      this.audio.play('btn');
      this.modalRewards.classList.add('hidden');
    };
    byId('btn-rewards-close').addEventListener('click', closeRewards);
    byId('btn-rewards-done').addEventListener('click', closeRewards);

    byId('btn-home-leaderboard').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      this.openLeaderboard('title');
    });

    byId('btn-home-settings').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      this.openSettings();
    });

    byId('btn-home-sound').addEventListener('click', () => {
      this.unlockAudio();
      const anyOn = this.settings.musicEnabled || this.settings.sfxEnabled;
      this.settings.musicEnabled = !anyOn;
      this.settings.sfxEnabled = !anyOn;
      this.audio.applySettings(this.settings);
      void saveSettings(this.settings);
      this.syncSettingsUI();
      if (!anyOn) this.audio.play('btn');
    });

    // Layer 2 & 3 back buttons
    byId('btn-size-back').addEventListener('click', () => {
      this.audio.play('btn');
      this.showScreen('title');
    });

    byId('btn-diff-back').addEventListener('click', () => {
      this.audio.play('btn');
      if (getVariantConfig(this.selectedVariant).supportsSizes) {
        this.showScreen('size');
      } else {
        this.showScreen('title');
      }
    });

    byId('btn-lb-back').addEventListener('click', () => {
      this.audio.play('btn');
      this.showScreen(this.previousScreen === 'leaderboard' ? 'title' : this.previousScreen);
    });

    byId('btn-lb-tab-global').addEventListener('click', () => {
      this.audio.play('btn');
      this.setLeaderboardTab('global');
    });

    byId('btn-lb-tab-local').addEventListener('click', () => {
      this.audio.play('btn');
      this.setLeaderboardTab('local');
    });

    // Gameplay topbar
    byId('btn-play-back').addEventListener('click', () => {
      this.audio.play('btn');
      this.saveCurrentGame();
      this.closeAllModals();
      this.paused = false;
      this.showScreen('title');
    });

    byId('btn-play-restart').addEventListener('click', () => {
      this.audio.play('btn');
      this.restartCurrentPuzzle();
    });

    byId('btn-play-pause').addEventListener('click', () => {
      this.audio.play('btn');
      this.togglePause();
    });

    byId('btn-play-settings').addEventListener('click', () => {
      this.audio.play('btn');
      this.openSettings();
    });

    // Samurai zoom buttons
    byId('btn-zoom-in').addEventListener('click', () => {
      this.audio.play('btn');
      this.boardCanvas.zoomIn();
    });
    byId('btn-zoom-out').addEventListener('click', () => {
      this.audio.play('btn');
      this.boardCanvas.zoomOut();
    });
    byId('btn-zoom-fit').addEventListener('click', () => {
      this.audio.play('btn');
      this.boardCanvas.resetView();
    });

    // Bottom toolbar
    byId('btn-undo').addEventListener('click', () => this.undoMove());
    byId('btn-erase').addEventListener('click', () => this.eraseSelected());
    byId('btn-notes').addEventListener('click', () => this.toggleNotesMode());
    byId('btn-hint').addEventListener('click', () => this.useHint());

    // Pause modal
    byId('btn-pause-resume').addEventListener('click', () => {
      this.audio.play('btn');
      this.resumeGame();
    });
    byId('btn-pause-restart').addEventListener('click', () => {
      this.audio.play('btn');
      this.closeAllModals();
      this.restartCurrentPuzzle();
    });
    byId('btn-pause-menu').addEventListener('click', () => {
      this.audio.play('btn');
      this.saveCurrentGame();
      this.closeAllModals();
      this.paused = false;
      this.showScreen('title');
    });

    // Settings modal
    const playerNameInput = byId<HTMLInputElement>('input-player-name');
    const commitPlayerName = (normalizeInput: boolean) => {
      const prevName = this.nickname;
      const cleaned = sanitizeNickname(playerNameInput.value, this.settings.language);
      this.nickname = cleaned;
      if (normalizeInput) {
        playerNameInput.value = cleaned;
      }
      void saveNickname(cleaned, this.settings.language);
      if (prevName !== cleaned) {
        void updatePlayerLeaderboardProfile(
          this.playerId,
          prevName,
          cleaned,
          this.countryCode
        ).then((updated) => {
          this.leaderboard = updated;
          this.syncHomeProfileBar();
          if (this.lbTab === 'local') {
            this.renderLeaderboard();
          }
        });
      }
      this.syncHomeProfileBar();
      this.syncWindowState();
    };
    playerNameInput.addEventListener('input', () => {
      if (playerNameInput.value.trim()) {
        commitPlayerName(false);
      }
    });
    playerNameInput.addEventListener('change', () => commitPlayerName(true));
    playerNameInput.addEventListener('blur', () => commitPlayerName(true));
    playerNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        playerNameInput.blur();
      }
    });

    const closeSettings = () => {
      commitPlayerName(true);
      this.audio.play('btn');
      this.modalSettings.classList.add('hidden');
      if (this.currentScreen === 'playing' && !this.gameOver) {
        this.paused = false;
      }
    };
    byId('btn-settings-close').addEventListener('click', closeSettings);
    byId('btn-settings-done').addEventListener('click', closeSettings);

    byId('btn-sync-copy').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      void this.copySyncCode();
    });

    const syncCodeInput = byId<HTMLInputElement>('input-sync-code');
    byId('btn-sync-bind').addEventListener('click', () => {
      this.unlockAudio();
      this.audio.play('btn');
      void this.bindSyncCode(syncCodeInput.value);
    });
    syncCodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.unlockAudio();
        this.audio.play('btn');
        void this.bindSyncCode(syncCodeInput.value);
      }
    });

    byId<HTMLInputElement>('toggle-music').addEventListener('change', (e) => {
      this.settings.musicEnabled = (e.target as HTMLInputElement).checked;
      this.audio.applySettings(this.settings);
      void saveSettings(this.settings);
      this.syncSettingsUI();
    });
    byId<HTMLInputElement>('toggle-sfx').addEventListener('change', (e) => {
      this.settings.sfxEnabled = (e.target as HTMLInputElement).checked;
      this.audio.applySettings(this.settings);
      void saveSettings(this.settings);
      this.syncSettingsUI();
      if (this.settings.sfxEnabled) this.audio.play('btn');
    });
    byId<HTMLInputElement>('toggle-autoclear').addEventListener('change', (e) => {
      this.settings.autoClearNotes = (e.target as HTMLInputElement).checked;
      void saveSettings(this.settings);
    });
    byId<HTMLInputElement>('toggle-highlight').addEventListener('change', (e) => {
      this.settings.highlightSameDigits = (e.target as HTMLInputElement).checked;
      void saveSettings(this.settings);
    });

    // Result modal
    byId('btn-result-continue').addEventListener('click', () => {
      this.audio.play('btn');
      this.maxMistakes += 1;
      this.gameOver = false;
      this.paused = false;
      this.modalResult.classList.add('hidden');
      this.syncPlayingHUD();
      this.saveCurrentGame();
    });
    byId('btn-result-again').addEventListener('click', () => {
      this.audio.play('btn');
      this.closeAllModals();
      if (this.puzzle?.dailyDate) {
        this.startDailyChallenge(this.puzzle.dailyDate, true);
      } else {
        this.startNewGame(this.selectedVariant, this.selectedSize, this.selectedDifficulty);
      }
    });
    byId('btn-result-lb').addEventListener('click', () => {
      this.audio.play('btn');
      this.closeAllModals();
      this.openLeaderboard('title');
    });
    byId('btn-result-menu').addEventListener('click', () => {
      this.audio.play('btn');
      this.closeAllModals();
      this.showScreen('title');
    });

    // Auto-save on page hide, close, tab switch, and periodic platform hook
    window.addEventListener('pagehide', () => this.saveCurrentGame());
    window.addEventListener('beforeunload', () => this.saveCurrentGame());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.saveCurrentGame();
      }
    });
    registerAutoSave(
      () => {
        if (this.currentScreen === 'playing' && this.puzzle && !this.won && !this.gameOver) {
          this.saveCurrentGame();
        }
        return {};
      },
      { intervalMs: 15000 }
    );

    window.addEventListener('keydown', (ev) => this.handleKeyDown(ev));
    window.addEventListener('resize', () => {
      this.resizeBoard();
      this.fireworks.resize();
    });
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.resizeBoard());
      ro.observe(this.boardWrap);
    }
  }

  private unlockAudio(): void {
    this.audio.unlockAndLoad();
  }

  private stopLeaderboardResetTimer(): void {
    if (this.lbResetTimer !== null) {
      window.clearInterval(this.lbResetTimer);
      this.lbResetTimer = null;
    }
  }

  private startLeaderboardResetTimer(): void {
    this.stopLeaderboardResetTimer();
    this.lbResetTimer = window.setInterval(() => {
      if (this.currentScreen !== 'leaderboard') {
        this.stopLeaderboardResetTimer();
        return;
      }
      const nextWeekKey = this.syncLeaderboardResetBanner();
      if (nextWeekKey !== this.lastLbWeekKey) {
        this.lastLbWeekKey = nextWeekKey;
        this.syncHomeProfileBar();
        if (this.lbTab === 'global') {
          void this.loadGlobalLeaderboard();
        } else {
          this.renderLeaderboard();
        }
        this.syncWindowState();
      }
    }, 30000);
  }

  private showScreen(screen: ScreenId): void {
    this.currentScreen = screen;
    for (const key of Object.keys(this.screens) as ScreenId[]) {
      if (key === 'gameover') continue;
      this.screens[key].classList.toggle('active', key === screen);
    }
    if (screen === 'leaderboard') {
      this.startLeaderboardResetTimer();
    } else {
      this.stopLeaderboardResetTimer();
    }
    if (screen === 'title' || screen === 'size' || screen === 'difficulty') {
      this.syncDailyChallengeCard();
      this.renderContinueSection();
      this.buildStaticMenus();
      if (screen === 'difficulty') {
        this.updateDifficultyHeader();
      }
    } else if (screen === 'playing') {
      requestAnimationFrame(() => this.resizeBoard());
    }
    this.syncWindowState();
  }

  private openLeaderboard(
    returnTo: ScreenId,
    opts?: { tab?: LeaderboardTab; mode?: LeaderboardMode }
  ): void {
    this.previousScreen = returnTo;
    if (opts?.tab) {
      this.lbTab = opts.tab;
    }
    if (opts?.mode) {
      if (this.lbTab === 'global') {
        this.lbGlobalVariant = opts.mode;
      } else {
        this.lbFilterVariant = opts.mode;
      }
    }
    this.syncLeaderboardHeader();
    this.buildLeaderboardFilters();
    this.showScreen('leaderboard');
    if (this.lbTab === 'global') {
      void this.loadGlobalLeaderboard();
    } else {
      this.renderLeaderboard();
    }
  }

  private async loadGlobalLeaderboard(): Promise<void> {
    const seq = ++this.globalFetchSeq;
    const mode = this.lbGlobalVariant;
    this.globalLoading = true;
    this.globalError = false;
    this.globalErrorReason = null;
    this.globalErrorDetail = '';
    this.renderLeaderboard();

    const result = await fetchGlobalLeaderboard(mode, 50);
    if (seq !== this.globalFetchSeq) return;

    this.globalLoading = false;
    if (result.ok) {
      this.globalEntries = result.entries;
      this.globalError = false;
      this.globalErrorReason = null;
      this.globalErrorDetail = '';
    } else {
      this.globalEntries = [];
      this.globalError = true;
      this.globalErrorReason = result.reason ?? 'network';
      this.globalErrorDetail = result.error ?? '';
    }
    this.renderLeaderboard();
  }

  private updateDifficultyHeader(): void {
    const b = getBundle(this.settings.language);
    const vCfg = getVariantConfig(this.selectedVariant);
    const vt = b.variants[this.selectedVariant];
    const backLabel = byId('diff-back-label');
    const stepPill = byId('diff-step-pill');
    const selPill = byId('diff-selection-pill');
    const ruleEl = byId('diff-rule-summary');

    if (vCfg.supportsSizes) {
      backLabel.textContent = b.gridSizeBack;
      stepPill.textContent = b.step3of3;
      selPill.textContent = `${vt.shortName} · ${this.selectedSize}×${this.selectedSize}`;
    } else {
      backLabel.textContent = b.variantsBack;
      stepPill.textContent = b.step2of2;
      selPill.textContent = `${vt.name} · ${vt.sizeTag}`;
    }
    ruleEl.textContent = vt.ruleSummary;
    this.renderDifficultyCards();
  }

  private getActiveSaveModeKey(puzzle: PuzzleData): string {
    return puzzle.dailyDate
      ? makeDailySaveModeKey(puzzle.dailyDate)
      : makeSaveModeKey(puzzle.variant, puzzle.size, puzzle.difficulty);
  }

  private buildCurrentSaveSnapshot(): SavedGameState | null {
    if (this.currentScreen !== 'playing' || !this.puzzle || this.won || this.gameOver) return null;
    const { variant, size, difficulty, totalBlanks, dailyDate } = this.puzzle;
    const modeKey = this.getActiveSaveModeKey(this.puzzle);
    const filledCount = this.countCorrectFilled();
    if (filledCount >= totalBlanks) return null;
    const progressPercent = Math.min(
      99,
      Math.max(0, Math.round((filledCount / Math.max(1, totalBlanks)) * 100))
    );

    return {
      version: 1,
      modeKey,
      ...(dailyDate ? { dailyDate } : {}),
      variant,
      size,
      difficulty,
      stage: this.puzzle.stage,
      puzzle: this.puzzle,
      board: this.values.map((r) => r.slice()),
      notes: this.notes.map((row) => row.map((cell) => Array.from(cell))),
      wrongMask: this.wrongMask.map((r) => r.slice()),
      history: this.history.slice(-200),
      elapsedSeconds: Math.round(this.elapsedSeconds * 100) / 100,
      mistakes: this.mistakes,
      maxMistakes: this.maxMistakes,
      hintsLeft: this.hintsLeft,
      hintsUsed: this.hintsUsed,
      selectedRow: this.selectedRow,
      selectedCol: this.selectedCol,
      completedUnits: Array.from(this.completedUnits),
      filledCount,
      totalBlanks,
      progressPercent,
      updatedAt: Date.now(),
    };
  }

  private saveCurrentGame(): void {
    const snap = this.buildCurrentSaveSnapshot();
    if (!snap) return;
    this.savedGames.set(snap.modeKey, snap);
    writeLocalSavedGame(snap);
    this.syncWindowState();
  }

  private deleteSavedGame(modeKey: string, opts?: { won?: boolean }): void {
    const existing = this.savedGames.get(modeKey);
    if (existing && !opts?.won) {
      if (existing.filledCount > 0 || existing.mistakes > 0) {
        this.resetStreakOnFail();
      }
      if (!existing.dailyDate) {
        const progKey = makeProgressionKey(
          existing.variant,
          existing.size,
          existing.difficulty
        );
        const savedStage = existing.puzzle.stage ?? existing.stage ?? 1;
        if ((this.progression[progKey] ?? 0) === savedStage) {
          this.progression[progKey] = Math.max(0, savedStage - 1);
          void saveProgression(this.progression);
        }
      }
    }
    if (
      this.currentScreen !== 'playing' &&
      this.puzzle &&
      this.getActiveSaveModeKey(this.puzzle) === modeKey
    ) {
      this.puzzle = null;
    }
    this.savedGames.delete(modeKey);
    deleteLocalSavedGame(modeKey);
    this.syncDailyChallengeCard();
    this.renderContinueSection();
    this.buildStaticMenus();
    this.syncWindowState();
  }

  private resumeGameFromSave(save: SavedGameState): void {
    const vCfg = getVariantConfig(save.variant);
    this.selectedVariant = save.variant;
    this.selectedSize = vCfg.supportsSizes ? save.size : vCfg.defaultSize;
    this.selectedDifficulty = save.difficulty;

    if (!save.dailyDate) {
      this.featuredMode = {
        variant: this.selectedVariant,
        size: this.selectedSize,
        difficulty: this.selectedDifficulty,
      };
      this.featuredModeTouched = true;
      void saveFeaturedMode(this.featuredMode);
      this.syncFeaturedBanner();
    }

    const restoredStage =
      typeof save.puzzle.stage === 'number' && Number.isFinite(save.puzzle.stage) && save.puzzle.stage >= 1
        ? Math.floor(save.puzzle.stage)
        : typeof save.stage === 'number' && Number.isFinite(save.stage) && save.stage >= 1
          ? Math.floor(save.stage)
          : 1;

    this.puzzle = {
      ...save.puzzle,
      stage: restoredStage,
      solution: save.puzzle.solution.map((r) => r.slice()),
      givens: save.puzzle.givens.map((r) => r.slice()),
      ...(save.dailyDate ? { dailyDate: save.dailyDate } : {}),
    };
    this.values = save.board.map((r) => r.slice());
    this.notes = save.notes.map((row) => row.map((cell) => new Set<number>(cell)));
    this.wrongMask = save.wrongMask.map((r) => r.slice());
    this.history = save.history.map((h) => ({
      ...h,
      prevNotes: h.prevNotes.slice(),
      newNotes: h.newNotes.slice(),
      clearedPeerNotes: h.clearedPeerNotes.map((p) => ({ ...p })),
    }));
    this.notesMode = false;
    this.hintsLeft = save.hintsLeft;
    this.hintsUsed = save.hintsUsed;
    this.mistakes = save.mistakes;
    this.maxMistakes = save.maxMistakes;
    this.elapsedSeconds = save.elapsedSeconds;
    this.selectedRow = save.selectedRow;
    this.selectedCol = save.selectedCol;
    this.completedUnits = new Set<string>(save.completedUnits);
    this.finalBreakdown = null;
    this.scoreSavedForRun = false;
    this.globalSyncedForRun = false;
    this.dailyNewBestForRun = false;
    this.paused = false;
    this.won = false;
    this.gameOver = false;

    this.filledCount = this.countCorrectFilled();
    this.refreshLiveScore();
    this.boardCanvas.clearAnimations();
    this.boardCanvas.resetView();
    this.fireworks.stop();
    this.syncNotesButton();
    this.closeAllModals();
    this.showScreen('playing');
    this.buildNumpad();
    this.syncVariantLegend();
    this.syncPlayingHUD();
    this.resizeBoard();
    this.saveCurrentGame();
  }

  public startDailyChallenge(dateOverride?: string, forceFresh = false): void {
    const spec = getDailyChallengeSpec(dateOverride);
    const saveKey = makeDailySaveModeKey(spec.date);
    if (!forceFresh) {
      const existing = this.savedGames.get(saveKey);
      if (existing) {
        this.resumeGameFromSave(existing);
        return;
      }
    } else {
      this.savedGames.delete(saveKey);
      deleteLocalSavedGame(saveKey);
    }

    const { puzzle } = generateDailyPuzzle(spec.date);
    this.selectedVariant = puzzle.variant;
    this.selectedSize = puzzle.size;
    this.selectedDifficulty = puzzle.difficulty;
    this.puzzle = puzzle;

    this.resetBoardFromPuzzle();
    this.boardCanvas.resetView();
    this.closeAllModals();
    this.showScreen('playing');
    this.buildNumpad();
    this.syncVariantLegend();
    this.syncPlayingHUD();
    this.resizeBoard();
    this.saveCurrentGame();
  }

  private startNewGame(
    variant: VariantId,
    size: GridSize,
    difficulty: DifficultyId
  ): void {
    const vCfg = getVariantConfig(variant);
    this.selectedVariant = variant;
    this.selectedSize = vCfg.supportsSizes ? size : vCfg.defaultSize;
    this.selectedDifficulty = difficulty;

    this.featuredMode = {
      variant: this.selectedVariant,
      size: this.selectedSize,
      difficulty: this.selectedDifficulty,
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
    this.showScreen('playing');
    this.buildNumpad();
    this.syncVariantLegend();
    this.syncPlayingHUD();
    this.resizeBoard();
    this.saveCurrentGame();
  }

  private restartCurrentPuzzle(): void {
    if (!this.puzzle) return;
    if (this.filledCount > 0 || this.mistakes > 0) {
      this.resetStreakOnFail();
    }
    this.resetBoardFromPuzzle();
    this.syncPlayingHUD();
    this.saveCurrentGame();
  }

  private resetBoardFromPuzzle(): void {
    if (!this.puzzle) return;
    const { rows, cols } = this.puzzle;
    this.values = this.puzzle.givens.map((row) => row.slice());
    this.notes = Array.from({ length: rows }, () =>
      Array.from({ length: cols }, () => new Set<number>())
    );
    this.wrongMask = Array.from({ length: rows }, () =>
      new Array<boolean>(cols).fill(false)
    );
    this.history = [];
    this.notesMode = false;
    this.hintsLeft = this.puzzle.variant === 'samurai' ? 5 : 3;
    this.hintsUsed = 0;
    this.mistakes = 0;
    this.maxMistakes = this.puzzle.variant === 'samurai' ? 5 : 3;
    this.liveScore = 0;
    this.finalBreakdown = null;
    this.scoreSavedForRun = false;
    this.globalSyncedForRun = false;
    this.dailyNewBestForRun = false;
    this.elapsedSeconds = 0;
    this.filledCount = 0;
    this.paused = false;
    this.won = false;
    this.gameOver = false;
    this.completedUnits.clear();
    this.boardCanvas.clearAnimations();
    this.fireworks.stop();

    // Select first empty active cell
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

  private buildNumpad(): void {
    if (!this.puzzle) return;
    const maxDigit = this.puzzle.maxDigit;
    const pad = byId('numpad');
    pad.innerHTML = '';
    pad.className = 'numpad';
    if (maxDigit === 4) pad.classList.add('cols-4');
    else if (maxDigit === 6) pad.classList.add('cols-6');
    else if (maxDigit === 9) pad.classList.add('cols-9');
    else if (maxDigit === 12) pad.classList.add('cols-6-2row');
    else pad.classList.add('cols-8-2row');

    for (let d = 1; d <= maxDigit; d++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'num-btn';
      btn.dataset.digit = String(d);
      btn.innerHTML = `<span class="num-digit">${digitToSymbol(d)}</span><span class="num-rem" id="num-rem-${d}"></span>`;
      btn.addEventListener('click', () => {
        this.unlockAudio();
        this.enterDigit(d);
      });
      pad.appendChild(btn);
    }
    this.updateNumpadCounts();
  }

  private updateNumpadCounts(): void {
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

    const pad = byId('numpad');
    for (let d = 1; d <= maxDigit; d++) {
      const rem = Math.max(0, totalNeeded[d] - placed[d]);
      const btn = pad.querySelector<HTMLButtonElement>(`[data-digit="${d}"]`);
      if (!btn) continue;
      btn.classList.toggle('completed', rem === 0);
      const remEl = btn.querySelector<HTMLElement>('.num-rem');
      if (remEl) remEl.textContent = rem > 0 ? String(rem) : '';
    }
  }

  private syncVariantLegend(): void {
    const el = byId('variant-legend');
    const zoomBar = byId('zoom-bar');
    if (!this.puzzle) {
      el.classList.add('hidden');
      zoomBar.classList.add('hidden');
      return;
    }

    const isSamurai = this.puzzle.variant === 'samurai';
    zoomBar.classList.toggle('hidden', !isSamurai);
    this.syncZoomLabel(this.boardCanvas.getZoom());

    const legendHtml = getBundle(this.settings.language).variants[this.puzzle.variant].legendHtml;
    if (!legendHtml) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.innerHTML = legendHtml;
  }

  private syncZoomLabel(z: number): void {
    const label = document.getElementById('zoom-label');
    if (label) label.textContent = `${Math.round(z * 100)}%`;
  }

  public selectCell(row: number, col: number): void {
    if (!this.puzzle || this.paused || this.gameOver) return;
    if (!isActiveCell(this.puzzle, row, col)) return;
    this.selectedRow = row;
    this.selectedCol = col;
    this.audio.play('tap');
    this.syncWindowState();
  }

  public enterDigit(digit: number): void {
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
        clearedPeerNotes: [],
      });
      this.audio.play('note');
      this.syncPlayingHUD();
      this.saveCurrentGame();
      return;
    }

    const isCorrect = this.puzzle.solution[r][c] === digit;
    this.values[r][c] = digit;
    this.notes[r][c].clear();
    this.wrongMask[r][c] = !isCorrect;

    const clearedPeerNotes: Array<{ row: number; col: number; digit: number }> = [];

    if (isCorrect) {
      this.filledCount = this.countCorrectFilled();
      this.refreshLiveScore();

      if (this.settings.autoClearNotes) {
        this.clearPeerNotes(r, c, digit, clearedPeerNotes);
      }

      this.boardCanvas.triggerPulse(r, c, 'place');
      this.checkNewlyCompletedUnits(r, c);
      this.audio.play('place');
      navigator.vibrate?.(12);
    } else {
      this.mistakes++;
      this.boardCanvas.triggerPulse(r, c, 'mistake');
      this.audio.play('mistake');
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
      clearedPeerNotes,
    });

    this.syncPlayingHUD();

    if (isCorrect && this.filledCount >= this.puzzle.totalBlanks) {
      this.handleVictory();
    } else if (!isCorrect && this.mistakes >= this.maxMistakes) {
      this.handleMistakeLimit();
    } else {
      this.saveCurrentGame();
    }
  }

  private refreshLiveScore(): void {
    if (!this.puzzle) {
      this.liveScore = 0;
      return;
    }
    this.liveScore = computeLiveScore({
      variant: this.puzzle.variant,
      size: this.puzzle.size,
      difficulty: this.puzzle.difficulty,
      filledCount: this.filledCount,
      totalBlanks: this.puzzle.totalBlanks,
    });
  }

  private clearPeerNotes(
    r: number,
    c: number,
    digit: number,
    out: Array<{ row: number; col: number; digit: number }>
  ): void {
    if (!this.puzzle) return;
    for (const [pr, pc] of getPeers(this.puzzle, r, c)) {
      if (this.notes[pr][pc].has(digit)) {
        this.notes[pr][pc].delete(digit);
        out.push({ row: pr, col: pc, digit });
      }
    }
  }

  private checkUnitCells(
    key: string,
    cells: Array<[number, number]>
  ): void {
    if (!this.puzzle || this.completedUnits.has(key)) return;
    for (const [rr, cc] of cells) {
      if (this.values[rr][cc] !== this.puzzle.solution[rr][cc]) return;
    }
    this.completedUnits.add(key);
    for (const [rr, cc] of cells) {
      this.boardCanvas.triggerPulse(rr, cc, 'unit');
    }
  }

  private checkNewlyCompletedUnits(r: number, c: number): void {
    if (!this.puzzle) return;
    const { variant, size, boxRows, boxCols } = this.puzzle;

    if (variant === 'cubenet') {
      for (const f of CUBE_FACES) {
        if (r >= f.r0 && r < f.r0 + 3 && c >= f.c0 && c < f.c0 + 3) {
          const cells: Array<[number, number]> = [];
          for (let rr = f.r0; rr < f.r0 + 3; rr++) {
            for (let cc = f.c0; cc < f.c0 + 3; cc++) cells.push([rr, cc]);
          }
          this.checkUnitCells(`face-${f.id}`, cells);
        }
      }
      return;
    }

    if (variant === 'samurai') {
      for (const sg of SAMURAI_SUBGRIDS) {
        if (r >= sg.r0 && r < sg.r0 + 9 && c >= sg.c0 && c < sg.c0 + 9) {
          const rowCells: Array<[number, number]> = [];
          const colCells: Array<[number, number]> = [];
          for (let i = 0; i < 9; i++) {
            rowCells.push([r, sg.c0 + i]);
            colCells.push([sg.r0 + i, c]);
          }
          this.checkUnitCells(`s${sg.id}-r${r}`, rowCells);
          this.checkUnitCells(`s${sg.id}-c${c}`, colCells);

          const br0 = sg.r0 + Math.floor((r - sg.r0) / 3) * 3;
          const bc0 = sg.c0 + Math.floor((c - sg.c0) / 3) * 3;
          const boxCells: Array<[number, number]> = [];
          for (let rr = br0; rr < br0 + 3; rr++) {
            for (let cc = bc0; cc < bc0 + 3; cc++) boxCells.push([rr, cc]);
          }
          this.checkUnitCells(`s-box-${br0}-${bc0}`, boxCells);
        }
      }
      return;
    }

    // Standard rectangular/square variants
    const rowCells: Array<[number, number]> = [];
    const colCells: Array<[number, number]> = [];
    for (let i = 0; i < size; i++) {
      rowCells.push([r, i]);
      colCells.push([i, c]);
    }
    this.checkUnitCells(`r-${r}`, rowCells);
    this.checkUnitCells(`c-${c}`, colCells);

    if (variant === 'jigsaw' && this.puzzle.regionMap) {
      const reg = this.puzzle.regionMap[r][c];
      const regCells: Array<[number, number]> = [];
      for (let rr = 0; rr < size; rr++) {
        for (let cc = 0; cc < size; cc++) {
          if (this.puzzle.regionMap[rr][cc] === reg) regCells.push([rr, cc]);
        }
      }
      this.checkUnitCells(`reg-${reg}`, regCells);
    } else {
      const br = Math.floor(r / boxRows);
      const bc = Math.floor(c / boxCols);
      const boxCells: Array<[number, number]> = [];
      for (let rr = br * boxRows; rr < (br + 1) * boxRows; rr++) {
        for (let cc = bc * boxCols; cc < (bc + 1) * boxCols; cc++) {
          boxCells.push([rr, cc]);
        }
      }
      this.checkUnitCells(`b-${br}-${bc}`, boxCells);
    }

    if (variant === 'window') {
      const wIdx = getWindowIndex(r, c);
      if (wIdx !== -1) {
        const w = WINDOW_BOXES[wIdx];
        const wCells: Array<[number, number]> = [];
        for (let rr = w.r0; rr < w.r0 + 3; rr++) {
          for (let cc = w.c0; cc < w.c0 + 3; cc++) wCells.push([rr, cc]);
        }
        this.checkUnitCells(`win-${wIdx}`, wCells);
      }
    }
  }

  private countCorrectFilled(): number {
    if (!this.puzzle) return 0;
    let count = 0;
    for (let r = 0; r < this.puzzle.rows; r++) {
      for (let c = 0; c < this.puzzle.cols; c++) {
        if (
          isActiveCell(this.puzzle, r, c) &&
          this.puzzle.givens[r][c] === 0 &&
          this.values[r][c] === this.puzzle.solution[r][c] &&
          !this.wrongMask[r][c]
        ) {
          count++;
        }
      }
    }
    return count;
  }

  private undoMove(): void {
    if (!this.puzzle || this.paused || this.gameOver) return;
    const last = this.history.pop();
    if (!last) return;

    this.values[last.row][last.col] = last.prevValue;
    this.notes[last.row][last.col] = new Set(last.prevNotes);
    this.wrongMask[last.row][last.col] =
      last.prevValue > 0 && last.prevValue !== this.puzzle.solution[last.row][last.col];

    for (const item of last.clearedPeerNotes) {
      this.notes[item.row][item.col].add(item.digit);
    }

    this.selectedRow = last.row;
    this.selectedCol = last.col;
    this.filledCount = this.countCorrectFilled();
    this.refreshLiveScore();
    this.audio.play('erase');
    this.syncPlayingHUD();
    this.saveCurrentGame();
  }

  private eraseSelected(): void {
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
      clearedPeerNotes: [],
    });
    this.filledCount = this.countCorrectFilled();
    this.refreshLiveScore();
    this.audio.play('erase');
    this.syncPlayingHUD();
    this.saveCurrentGame();
  }

  private toggleNotesMode(): void {
    if (this.paused || this.gameOver) return;
    this.notesMode = !this.notesMode;
    this.audio.play('btn');
    this.syncNotesButton();
    this.syncWindowState();
  }

  private syncNotesButton(): void {
    const b = getBundle(this.settings.language);
    const btn = byId('btn-notes');
    const badge = byId('notes-badge');
    btn.classList.toggle('active', this.notesMode);
    btn.setAttribute('aria-pressed', String(this.notesMode));
    badge.textContent = this.notesMode ? b.notesOn : b.notesOff;
  }

  private useHint(): void {
    if (!this.puzzle || this.paused || this.gameOver) return;
    if (this.hintsLeft <= 0) {
      this.audio.play('mistake');
      return;
    }

    let targetR = this.selectedRow;
    let targetC = this.selectedCol;
    const isUnsolved = (r: number, c: number) =>
      isActiveCell(this.puzzle!, r, c) &&
      this.puzzle!.givens[r][c] === 0 &&
      (this.values[r][c] !== this.puzzle!.solution[r][c] || this.wrongMask[r][c]);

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
    this.boardCanvas.triggerPulse(targetR, targetC, 'hint');
    this.audio.play('hint');
    this.syncPlayingHUD();

    if (this.filledCount >= this.puzzle.totalBlanks) {
      this.handleVictory();
    } else {
      this.saveCurrentGame();
    }
  }

  private getPlayerVariantTotal(variant: VariantId): number {
    const keyName = sanitizeNickname(this.nickname, this.settings.language).trim().toLowerCase();
    const existing = this.leaderboard.find(
      (e) => e.variant === variant && e.nickname.trim().toLowerCase() === keyName
    );
    return existing ? existing.score : 0;
  }

  private getVariantTopScore(variant: VariantId): number {
    let top = 0;
    for (const e of this.leaderboard) {
      if (e.variant === variant && e.score > top) {
        top = e.score;
      }
    }
    return top;
  }

  private handleVictory(): void {
    if (!this.puzzle) return;
    this.won = true;
    this.gameOver = true;
    this.paused = false;

    const isDaily = Boolean(this.puzzle.dailyDate);
    if (!isDaily) {
      const progKey = makeProgressionKey(
        this.puzzle.variant,
        this.puzzle.size,
        this.puzzle.difficulty
      );
      const completedStage = Math.max(this.progression[progKey] ?? 0, this.puzzle.stage);
      this.progression[progKey] = completedStage;
      void saveProgression(this.progression);
    } else if (this.puzzle.dailyDate) {
      const prevDaily = this.dailyCompletions[this.puzzle.dailyDate];
      const clearSec = Math.max(1, Math.round(this.elapsedSeconds));
      this.dailyNewBestForRun = !prevDaily || clearSec < prevDaily.bestTimeSeconds;
    }

    this.deleteSavedGame(this.getActiveSaveModeKey(this.puzzle), { won: true });
    this.audio.playVictoryFanfare();
    this.boardCanvas.triggerVictoryBurst();
    navigator.vibrate?.([15, 40, 25, 40, 45]);

    const baseBreakdown = computeCompletionScore({
      variant: this.puzzle.variant,
      size: this.puzzle.size,
      difficulty: this.puzzle.difficulty,
      elapsedSeconds: this.elapsedSeconds,
      mistakes: this.mistakes,
      hintsUsed: this.hintsUsed,
      liveScore: this.liveScore,
    });

    const rewardEval = applyVictoryRewards(this.rewards, {
      variant: this.puzzle.variant,
      size: this.puzzle.size,
      difficulty: this.puzzle.difficulty,
      elapsedSeconds: this.elapsedSeconds,
      mistakes: this.mistakes,
      hintsUsed: this.hintsUsed,
    });
    this.rewards = rewardEval.nextState;
    void saveRewards(this.rewards);
    this.syncRewardsUI();

    const totalScore =
      baseBreakdown.puzzleBaseScore +
      rewardEval.perfectBonus +
      rewardEval.streakBonus +
      rewardEval.dailyFirstWinBonus +
      rewardEval.achievementBonus;

    const breakdown: ScoreBreakdown = {
      ...baseBreakdown,
      perfectBonus: rewardEval.perfectBonus,
      isPerfect: rewardEval.isPerfect,
      streakCount: rewardEval.streakCount,
      streakBonus: rewardEval.streakBonus,
      dailyFirstWinBonus: rewardEval.dailyFirstWinBonus,
      isDailyFirstWin: rewardEval.isDailyFirstWin,
      achievementBonus: rewardEval.achievementBonus,
      newlyUnlockedAchievements: rewardEval.newlyUnlockedAchievements,
      totalScore,
    };

    this.finalBreakdown = breakdown;
    this.liveScore = breakdown.totalScore;
    this.lastSavedVariantTotal =
      this.getPlayerVariantTotal(this.puzzle.variant) + breakdown.totalScore;
    this.lastSavedWeeklyTotal = this.getPlayerWeeklyScore() + breakdown.totalScore;
    this.lastSavedAllTimeTotal = this.getPlayerTotalScore() + breakdown.totalScore;
    if (this.lastSavedVariantTotal > this.bestScore) {
      this.bestScore = this.lastSavedVariantTotal;
    }

    this.showResultModal(true);
    this.fireworks.start();
    if (rewardEval.newlyUnlockedAchievements.length > 0) {
      this.enqueueAchievementToasts(rewardEval.newlyUnlockedAchievements);
    }
    this.syncPlayingHUD();
    void this.autoSaveVictoryScore();
  }

  private handleMistakeLimit(): void {
    this.won = false;
    this.gameOver = true;
    this.paused = false;
    this.resetStreakOnFail();
    if (this.puzzle) {
      this.deleteSavedGame(this.getActiveSaveModeKey(this.puzzle));
    }
    this.fireworks.stop();
    this.showResultModal(false);
    this.syncPlayingHUD();
  }

  private formatVictoryBannerText(): string {
    if (!this.puzzle || !this.finalBreakdown) return '';
    const lang = this.settings.language;
    const b = getBundle(lang);
    return (
      formatAutoSaved(
        lang,
        this.finalBreakdown.totalScore,
        this.lastSavedWeeklyTotal,
        this.lastSavedAllTimeTotal
      ) + (this.globalSyncedForRun ? ` ${b.lbGlobalSyncedSuffix}` : '')
    );
  }

  private showResultModal(isWin: boolean): void {
    if (!this.puzzle) return;
    const lang = this.settings.language;
    const b = getBundle(lang);
    const dName = b.difficulties[this.puzzle.difficulty].name;
    const isDaily = Boolean(this.puzzle.dailyDate);

    const icon = byId('result-icon');
    const title = byId('result-title');
    const subtitle = byId('result-subtitle');
    const breakdownEl = byId('result-breakdown');
    const autosaveBanner = byId('autosave-banner');
    const autosaveText = byId('autosave-text');
    const continueBtn = byId('btn-result-continue');
    const againBtn = byId('btn-result-again');
    const lbBtn = byId('btn-result-lb');

    againBtn.textContent = isDaily ? b.dailyReplayCta : b.newPuzzle;
    lbBtn.textContent = b.viewLeaderboard;

    subtitle.textContent = isDaily
      ? `${this.puzzle.dailyDate} · ${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} · ${dName}`
      : `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} · ${dName} ${formatStageCompact(lang, this.puzzle.stage)} · ${formatTime(this.elapsedSeconds)}`;
    this.modalResult.classList.toggle('victory-mode', isWin);

    if (isWin && this.finalBreakdown) {
      icon.textContent = '★';
      icon.className = 'result-icon victory';
      title.textContent = isDaily ? b.dailyVictoryTitle : b.puzzleSolved;
      const bd = this.finalBreakdown;
      const dailyHeroLine = isDaily
        ? `<div class="score-line daily-time-hero"><span class="score-line-label">⏱ ${escapeHtml(b.dailyClearTimeLabel)}${this.dailyNewBestForRun ? ` <span class="score-line-tag">${escapeHtml(b.dailyNewBestTag)}</span>` : ''}</span><strong>${formatTime(this.elapsedSeconds)}</strong></div>`
        : '';
      const modeBonusLine =
        bd.modeBonus > 0
          ? `<div class="score-line bonus-earned"><span class="score-line-label">${escapeHtml(b.modeBonusLabel)} <span class="score-line-tag">${escapeHtml(formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size))}</span></span><strong>+${bd.modeBonus}</strong></div>`
          : '';
      const perfectLine = bd.perfectBonus > 0
        ? `<div class="score-line bonus-earned"><span class="score-line-label">${escapeHtml(b.perfectBonusLabel)}</span><strong>+${bd.perfectBonus}</strong></div>`
        : `<div class="score-line bonus-muted"><span class="score-line-label">${escapeHtml(b.perfectBonusLabel)}</span><strong>—</strong></div>`;
      const streakLine = bd.streakBonus > 0
        ? `<div class="score-line bonus-highlight"><span class="score-line-label">${escapeHtml(b.streakBonusLabel)} <span class="score-line-tag">🔥${bd.streakCount}</span></span><strong>+${bd.streakBonus}</strong></div>`
        : `<div class="score-line bonus-muted"><span class="score-line-label">${escapeHtml(b.streakBonusLabel)} (🔥${bd.streakCount})</span><strong>—</strong></div>`;
      const dailyLine = bd.dailyFirstWinBonus > 0
        ? `<div class="score-line bonus-highlight"><span class="score-line-label">☀️ ${escapeHtml(b.dailyFirstWinLabel)}</span><strong>+${bd.dailyFirstWinBonus}</strong></div>`
        : `<div class="score-line bonus-muted"><span class="score-line-label">${escapeHtml(b.dailyFirstWinLabel)}</span><strong>${escapeHtml(b.claimedShort)}</strong></div>`;
      const achChipsHtml =
        bd.newlyUnlockedAchievements.length > 0
          ? `<div class="score-ach-chips">${bd.newlyUnlockedAchievements
              .map((id) => `<span class="score-ach-chip">🏅 ${escapeHtml(b.achievements[id].title)}</span>`)
              .join('')}</div>`
          : '';
      const achLine =
        bd.achievementBonus > 0
          ? `<div class="score-line bonus-highlight"><span class="score-line-label">🏅 ${escapeHtml(b.achievementBonusLabel)}</span><strong>+${bd.achievementBonus}</strong></div>${achChipsHtml}`
          : '';

      breakdownEl.innerHTML = `
        ${dailyHeroLine}
        <div class="score-line"><span class="score-line-label">${escapeHtml(b.basePlacement)} <span class="score-line-tag">${escapeHtml(dName)}</span></span><strong>+${bd.basePoints}</strong></div>
        ${modeBonusLine}
        ${perfectLine}
        ${streakLine}
        ${dailyLine}
        ${achLine}
        <div class="score-line total"><span>${escapeHtml(b.totalEarnedLabel)}</span><strong>+${bd.totalScore} ${escapeHtml(b.ptsUnit)}</strong></div>
      `;
      autosaveText.textContent = this.formatVictoryBannerText();
      autosaveBanner.classList.remove('hidden');
      continueBtn.classList.add('hidden');
    } else {
      icon.textContent = '!';
      icon.className = 'result-icon loss';
      title.textContent = b.mistakeLimit;
      breakdownEl.innerHTML = `
        <div class="score-line"><span>${b.progress}</span><strong>${this.filledCount}/${this.puzzle.totalBlanks}</strong></div>
        <div class="score-line"><span>${b.mistakes}</span><strong>${this.mistakes}/${this.maxMistakes}</strong></div>
        <div class="score-line"><span>${b.scoreSoFar}</span><strong>${this.liveScore.toLocaleString()}</strong></div>
      `;
      autosaveBanner.classList.add('hidden');
      continueBtn.classList.remove('hidden');
    }

    this.modalResult.classList.remove('hidden');
    this.syncWindowState();
  }

  private async autoSaveVictoryScore(): Promise<void> {
    if (!this.puzzle || !this.finalBreakdown || this.scoreSavedForRun) return;
    this.scoreSavedForRun = true;

    const puzzleVariant = this.puzzle.variant;
    const puzzleSize = this.puzzle.size;
    const puzzleDifficulty = this.puzzle.difficulty;
    const puzzleDailyDate = this.puzzle.dailyDate;
    const scoreDelta = this.finalBreakdown.totalScore;
    const clearTimeSeconds = Math.max(1, Math.round(this.elapsedSeconds));
    const mistakes = this.mistakes;
    const hintsUsed = this.hintsUsed;
    const cleaned = sanitizeNickname(this.nickname, this.settings.language);
    this.nickname = cleaned;
    const currentWeekKey = getCurrentWeekKey();

    const result = await addLeaderboardEntry({
      nickname: cleaned,
      playerId: this.playerId,
      countryCode: this.countryCode,
      variant: puzzleVariant,
      size: puzzleSize,
      difficulty: puzzleDifficulty,
      score: scoreDelta,
      weeklyScore: scoreDelta,
      weekKey: currentWeekKey,
      timeSeconds: clearTimeSeconds,
      mistakes,
    });
    this.leaderboard = result.entries;
    this.lastSavedVariantTotal = result.totalVariantScore;
    this.lastSavedWeeklyTotal = this.getPlayerWeeklyScore(currentWeekKey);
    this.lastSavedAllTimeTotal = this.getPlayerTotalScore();
    this.bestScore = Math.max(this.bestScore, result.totalVariantScore);

    if (puzzleDailyDate) {
      const compRes = await saveDailyCompletion(this.dailyCompletions, {
        date: puzzleDailyDate,
        variant: puzzleVariant,
        difficulty: puzzleDifficulty,
        bestTimeSeconds: clearTimeSeconds,
        mistakes,
        hintsUsed,
        completedAt: Date.now(),
      });
      this.dailyCompletions = compRes.completions;
      this.dailyNewBestForRun = compRes.isNewBest;
      this.syncDailyChallengeCard();
    }

    this.syncHomeProfileBar();
    if (this.lbTab === 'local') {
      this.renderLeaderboard();
    }
    this.syncPlayingHUD();

    const updateVictoryBanner = () => {
      if (this.won && this.gameOver && this.puzzle && this.finalBreakdown) {
        byId('autosave-text').textContent = this.formatVictoryBannerText();
      }
    };
    updateVictoryBanner();

    // Submit score asynchronously to Cloudflare Workers + D1 global leaderboard
    const remoteRes = await submitGlobalScore({
      player_id: this.playerId,
      player_name: cleaned,
      country: this.countryCode,
      mode: puzzleVariant,
      score_delta: scoreDelta,
      week_key: currentWeekKey,
    });
    if (remoteRes.ok) {
      this.globalSyncedForRun = true;
      updateVictoryBanner();
    }
  }

  private renderLeaderboard(): void {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const listEl = byId('lb-list');
    listEl.innerHTML = '';

    if (this.lbTab === 'global') {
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
        const isCsp = this.globalErrorReason === 'csp';
        const titleText = isCsp ? b.lbCspTitle : b.lbOfflineTitle;
        const descText = isCsp ? b.lbCspDesc : b.lbOfflineDesc;
        const detailHtml =
          !isCsp && this.globalErrorDetail
            ? `<div class="lb-state-detail">${escapeHtml(this.globalErrorDetail)}</div>`
            : '';
        const box = document.createElement('div');
        box.className = 'lb-state-box';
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
        box.querySelector('#btn-lb-retry')?.addEventListener('click', () => {
          this.audio.play('btn');
          void this.loadGlobalLeaderboard();
        });
        box.querySelector('#btn-lb-fallback-local')?.addEventListener('click', () => {
          this.audio.play('btn');
          this.setLeaderboardTab('local');
        });
        return;
      }

      if (this.globalEntries.length === 0) {
        const emptyMsg =
          this.lbGlobalVariant === 'all' ? b.lbGlobalEmptyAll : b.lbGlobalEmpty;
        listEl.innerHTML = `<div class="lb-empty">${emptyMsg}</div>`;
        return;
      }

      const variantName =
        this.lbGlobalVariant === 'all'
          ? b.allModesTag
          : (b.variants[this.lbGlobalVariant]?.shortName ?? this.lbGlobalVariant);
      this.globalEntries.forEach((entry, idx) => {
        const rank = entry.rank || idx + 1;
        const isMe = entry.player_id !== '' && entry.player_id === this.playerId;
        const row = document.createElement('div');
        row.className = `lb-row${rank === 1 ? ' top-1' : ''}${isMe ? ' is-me' : ''}`;
        const clearedTag = formatGamesCleared(lang, entry.games_cleared);
        const safeName = escapeHtml(entry.player_name);
        const flagCode = entry.country ?? (isMe ? this.countryCode : undefined);
        const flagCountry = flagCode ? getCountryByCode(flagCode) : null;
        const flagLabel = flagCountry ? getLocalizedCountryName(flagCountry, lang) : '';
        const flagHtml = flagCountry
          ? `<span class="lb-flag" title="${escapeHtml(flagLabel)}" aria-label="${escapeHtml(flagLabel)}">${renderFlagSvg(flagCountry.code, { className: 'flag-svg flag-svg-lb', width: 18, height: 12 })}</span>`
          : '';
        row.innerHTML = `
          <div class="lb-rank">#${rank}</div>
          <div class="lb-main">
            <div class="lb-name-row">
              ${flagHtml}
              <div class="lb-name">${safeName}</div>
              ${isMe ? `<span class="lb-you-badge">${b.lbYouBadge}</span>` : ''}
            </div>
            <div class="lb-tags">${variantName} · ${clearedTag}</div>
          </div>
          <div class="lb-score-col">
            <div class="lb-score-weekly">
              <span class="lb-score-tag">${escapeHtml(b.weeklyScoreShort)}</span>
              <span class="lb-score">${entry.weekly_score.toLocaleString()}</span>
            </div>
            <div class="lb-score-total">
              <span>${escapeHtml(b.totalScoreShort)}</span>
              <span class="lb-score-total-val">${entry.total_score.toLocaleString()}</span>
            </div>
          </div>
        `;
        listEl.appendChild(row);
      });
      return;
    }

    const currentWeekKey = getCurrentWeekKey();
    const isAllLocal = this.lbFilterVariant === 'all';
    const filtered = isAllLocal
      ? aggregateLeaderboardAllModes(this.leaderboard, currentWeekKey)
      : this.leaderboard
          .filter((entry) => entry.variant === this.lbFilterVariant)
          .slice()
          .sort(
            (a, b) =>
              getEffectiveWeeklyScore(b, currentWeekKey) -
                getEffectiveWeeklyScore(a, currentWeekKey) ||
              b.score - a.score ||
              a.timeSeconds - b.timeSeconds ||
              b.createdAt - a.createdAt
          );

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="lb-empty">${isAllLocal ? b.lbEmptyAll : b.lbEmpty}</div>`;
      return;
    }

    const myNameKey = sanitizeNickname(this.nickname, this.settings.language).trim().toLowerCase();
    filtered.forEach((entry, idx) => {
      const isMe =
        (entry.playerId && entry.playerId === this.playerId) ||
        entry.nickname.trim().toLowerCase() === myNameKey;
      const row = document.createElement('div');
      row.className = `lb-row${idx === 0 ? ' top-1' : ''}${isMe ? ' is-me' : ''}`;
      const variantName = isAllLocal
        ? b.allModesTag
        : (b.variants[entry.variant]?.name ?? entry.variant);
      const gamesTag = formatGamesCount(lang, entry.gamesPlayed ?? 1);
      const safeName = escapeHtml(entry.nickname);
      const flagCode = entry.countryCode ?? (isMe ? this.countryCode : undefined);
      const flagCountry = flagCode ? getCountryByCode(flagCode) : null;
      const flagLabel = flagCountry ? getLocalizedCountryName(flagCountry, lang) : '';
      const flagHtml = flagCountry
        ? `<span class="lb-flag" title="${escapeHtml(flagLabel)}" aria-label="${escapeHtml(flagLabel)}">${renderFlagSvg(flagCountry.code, { className: 'flag-svg flag-svg-lb', width: 18, height: 12 })}</span>`
        : '';
      const weeklyVal = getEffectiveWeeklyScore(entry, currentWeekKey);
      row.innerHTML = `
        <div class="lb-rank">#${idx + 1}</div>
        <div class="lb-main">
          <div class="lb-name-row">
            ${flagHtml}
            <div class="lb-name">${safeName}</div>
            ${isMe ? `<span class="lb-you-badge">${b.lbYouBadge}</span>` : ''}
          </div>
          <div class="lb-tags">${variantName} · ${gamesTag} · ${formatTime(entry.timeSeconds)}</div>
        </div>
        <div class="lb-score-col">
          <div class="lb-score-weekly">
            <span class="lb-score-tag">${escapeHtml(b.weeklyScoreShort)}</span>
            <span class="lb-score">${weeklyVal.toLocaleString()}</span>
          </div>
          <div class="lb-score-total">
            <span>${escapeHtml(b.totalScoreShort)}</span>
            <span class="lb-score-total-val">${entry.score.toLocaleString()}</span>
          </div>
        </div>
      `;
      listEl.appendChild(row);
    });
  }

  private togglePause(): void {
    if (this.gameOver || !this.puzzle) return;
    if (this.paused) {
      this.resumeGame();
    } else {
      this.pauseGame();
    }
  }

  public pauseGame(): void {
    if (!this.puzzle || this.gameOver) return;
    this.paused = true;
    this.saveCurrentGame();
    const lang = this.settings.language;
    const b = getBundle(lang);
    const dName = b.difficulties[this.puzzle.difficulty].name;
    byId('pause-summary').textContent = this.puzzle.dailyDate
      ? `${b.dailyChallengeTitle} · ${this.puzzle.dailyDate} · ${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)}`
      : `${formatVariantModeTag(lang, this.puzzle.variant, this.puzzle.size)} · ${dName} ${formatStageCompact(lang, this.puzzle.stage)}`;
    this.modalPause.classList.remove('hidden');
    this.syncWindowState();
  }

  public resumeGame(): void {
    this.paused = false;
    this.modalPause.classList.add('hidden');
    this.syncWindowState();
  }

  private openSettings(): void {
    if (this.currentScreen === 'playing' && !this.gameOver) {
      this.paused = true;
      this.saveCurrentGame();
    }
    this.setSyncStatus(null);
    this.syncSettingsUI();
    this.modalSettings.classList.remove('hidden');
    const grid = byId('country-picker-grid');
    if (this.countryCode === 'UN') {
      grid.scrollTop = 0;
    } else {
      const activeCountryBtn = grid.querySelector<HTMLElement>('.country-btn.active');
      activeCountryBtn?.scrollIntoView({ block: 'center' });
    }
  }

  private renderSyncStatus(): void {
    const el = byId('sync-status-msg');
    if (!this.lastSyncStatus) {
      el.textContent = '';
      el.className = 'sync-status hidden';
      return;
    }
    const lang = this.settings.language;
    const b = getBundle(lang);
    let msg = '';
    switch (this.lastSyncStatus.kind) {
      case 'invalid':
        msg = b.syncErrInvalid;
        break;
      case 'binding':
        msg = b.syncBindingBtn;
        break;
      case 'restored':
        msg = formatSyncRestored(
          lang,
          this.lastSyncStatus.name ?? this.nickname,
          this.lastSyncStatus.totalScore ?? 0
        );
        break;
      case 'bound':
        msg = b.syncOkBound;
        break;
      case 'offline':
        msg = b.syncOkOffline;
        break;
      case 'already':
        msg = b.syncOkAlready;
        break;
    }
    el.textContent = msg;
    el.className = `sync-status ${this.lastSyncStatus.tone}`;
  }

  private setSyncStatus(
    status: {
      kind: 'invalid' | 'binding' | 'restored' | 'bound' | 'offline' | 'already';
      tone: 'success' | 'error' | 'info';
      name?: string;
      totalScore?: number;
    } | null
  ): void {
    this.lastSyncStatus = status;
    this.renderSyncStatus();
  }

  private syncCrossDeviceUI(): void {
    const b = getBundle(this.settings.language);
    const codeEl = byId('sync-code-display');
    codeEl.textContent = this.playerId;
    codeEl.classList.toggle('is-legacy', this.playerId.length > 18);

    const copyBtn = byId('btn-sync-copy');
    if (this.syncCopyTimer === null) {
      copyBtn.textContent = b.syncCopyBtn;
      copyBtn.classList.remove('copied');
    } else {
      copyBtn.textContent = `✓ ${b.syncCopiedBtn}`;
      copyBtn.classList.add('copied');
    }

    const bindBtn = byId<HTMLButtonElement>('btn-sync-bind');
    bindBtn.disabled = this.syncBindingInProgress;
    bindBtn.textContent = this.syncBindingInProgress ? b.syncBindingBtn : b.syncBindBtn;
    this.renderSyncStatus();
  }

  private async copySyncCode(): Promise<void> {
    const text = this.playerId;
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        document.execCommand('copy');
        document.body.removeChild(ta);
        copied = true;
      } catch {
        // Ignore clipboard fallback errors
      }
    }

    if (this.syncCopyTimer !== null) {
      window.clearTimeout(this.syncCopyTimer);
    }
    const b = getBundle(this.settings.language);
    const copyBtn = byId('btn-sync-copy');
    copyBtn.textContent = `✓ ${b.syncCopiedBtn}`;
    copyBtn.classList.add('copied');
    this.syncCopyTimer = window.setTimeout(() => {
      this.syncCopyTimer = null;
      this.syncCrossDeviceUI();
    }, 2000);
  }

  public async bindSyncCode(
    rawInput: string
  ): Promise<{ ok: boolean; restored: boolean; message: string }> {
    const lang = this.settings.language;
    const b = getBundle(lang);
    const normalized = normalizeSyncCode(rawInput);
    const legacyId = extractLegacySyncCode(rawInput);
    if (!normalized) {
      this.setSyncStatus({ kind: 'invalid', tone: 'error' });
      this.audio.play('mistake');
      return { ok: false, restored: false, message: b.syncErrInvalid };
    }

    if (this.syncBindingInProgress) {
      return { ok: false, restored: false, message: b.syncBindingBtn };
    }

    const wasSameCode = normalized === this.playerId;
    this.syncBindingInProgress = true;
    this.setSyncStatus({ kind: 'binding', tone: 'info' });
    this.syncCrossDeviceUI();

    try {
      this.playerId = await savePlayerId(normalized);
      const inputEl = byId<HTMLInputElement>('input-sync-code');
      inputEl.value = '';

      let cloudRes = await fetchCloudPlayerProfile(this.playerId);
      if (cloudRes.ok && !cloudRes.found && legacyId && legacyId !== this.playerId) {
        const legacyRes = await fetchCloudPlayerProfile(legacyId);
        if (legacyRes.ok && legacyRes.found && legacyRes.profile) {
          cloudRes = legacyRes;
        }
      }
      let restored = false;
      let message: string;
      let statusDesc: {
        kind: 'restored' | 'bound' | 'offline' | 'already';
        tone: 'success' | 'info';
        name?: string;
        totalScore?: number;
      };

      if (cloudRes.ok && cloudRes.found && cloudRes.profile) {
        const prof = cloudRes.profile;
        restored = true;
        if (prof.player_name && !isLegacyDefaultName(prof.player_name)) {
          const cleanName = sanitizeNickname(prof.player_name, lang);
          this.nickname = cleanName;
          await saveNickname(cleanName, lang);
        }
        if (prof.country) {
          const cleanCountry = sanitizeCountryCode(prof.country);
          this.countryCode = cleanCountry;
          await saveCountry(cleanCountry);
        }
        this.leaderboard = await syncCloudProfileToLocalLeaderboard({
          playerId: this.playerId,
          nickname: this.nickname,
          countryCode: this.countryCode,
          cloudTotalScore: prof.total_score,
          cloudWeeklyScore: prof.weekly_score,
          cloudGamesCleared: prof.games_cleared,
          weekKey: prof.week_key,
        });
        this.bestScore = this.leaderboard.reduce((m, e) => Math.max(m, e.score), 0);
        message = formatSyncRestored(lang, this.nickname, prof.total_score);
        statusDesc = {
          kind: 'restored',
          tone: 'success',
          name: this.nickname,
          totalScore: prof.total_score,
        };
      } else if (cloudRes.ok) {
        message = wasSameCode ? b.syncOkAlready : b.syncOkBound;
        statusDesc = wasSameCode
          ? { kind: 'already', tone: 'info' }
          : { kind: 'bound', tone: 'success' };
      } else {
        message = b.syncOkOffline;
        statusDesc = { kind: 'offline', tone: 'info' };
      }

      this.setSyncStatus(statusDesc);
      this.syncSettingsUI();
      this.syncHomeProfileBar();
      this.renderLeaderboard();
      this.syncWindowState();
      this.audio.play('place');
      return { ok: true, restored, message };
    } finally {
      this.syncBindingInProgress = false;
      this.syncCrossDeviceUI();
    }
  }

  private closeAllModals(): void {
    this.modalPause.classList.add('hidden');
    this.modalSettings.classList.add('hidden');
    this.modalResult.classList.add('hidden');
    this.modalResult.classList.remove('victory-mode');
    this.modalSaves.classList.add('hidden');
    this.modalResumeChoice.classList.add('hidden');
    this.modalRewards.classList.add('hidden');
    this.closeLanguagePopover();
    this.pendingResumeChoice = null;
    this.fireworks.stop();
  }

  private syncSettingsUI(): void {
    const nameInput = byId<HTMLInputElement>('input-player-name');
    if (document.activeElement !== nameInput) {
      nameInput.value = this.nickname;
    }
    this.syncCountryPickerSelection();
    this.syncCrossDeviceUI();
    byId<HTMLInputElement>('toggle-music').checked = this.settings.musicEnabled;
    byId<HTMLInputElement>('toggle-sfx').checked = this.settings.sfxEnabled;
    byId<HTMLInputElement>('toggle-autoclear').checked = this.settings.autoClearNotes;
    byId<HTMLInputElement>('toggle-highlight').checked = this.settings.highlightSameDigits;
    this.syncLanguageSelectors();
    const homeSound = byId('btn-home-sound');
    homeSound.classList.toggle(
      'muted',
      !this.settings.musicEnabled && !this.settings.sfxEnabled
    );
  }

  private syncPlayingHUD(): void {
    if (!this.puzzle) return;
    const lang = this.settings.language;
    const b = getBundle(lang);
    const isDaily = Boolean(this.puzzle.dailyDate);

    const dailyBadge = byId('hud-daily-badge');
    if (isDaily && this.puzzle.dailyDate) {
      dailyBadge.textContent = `${b.dailyChallengeTitle} · ${this.puzzle.dailyDate}`;
      dailyBadge.classList.remove('hidden');
    } else {
      dailyBadge.classList.add('hidden');
    }

    byId('hud-progress').textContent = `${this.filledCount}/${this.puzzle.totalBlanks}`;
    byId('hud-timer').textContent = formatTime(this.elapsedSeconds);
    byId('lbl-best').textContent = isDaily ? b.dailyBestTimeLabel : b.best;
    if (isDaily && this.puzzle.dailyDate) {
      const comp = this.dailyCompletions[this.puzzle.dailyDate];
      byId('hud-best').textContent = comp ? formatTime(comp.bestTimeSeconds) : '--:--';
    } else {
      byId('hud-best').textContent = this.getVariantTopScore(this.puzzle.variant).toLocaleString();
    }
    byId('hud-variant-label').textContent = formatVariantModeTag(
      lang,
      this.puzzle.variant,
      this.puzzle.size
    );
    const diffEl = byId('hud-diff');
    diffEl.textContent = isDaily
      ? b.difficulties[this.puzzle.difficulty].name
      : `${b.difficulties[this.puzzle.difficulty].name} ${formatStageCompact(lang, this.puzzle.stage)}`;
    diffEl.classList.toggle('diff-expert', this.puzzle.difficulty === 'expert');
    byId('hud-score').textContent = this.liveScore.toLocaleString();

    const mEl = byId('hud-mistakes');
    mEl.textContent = `${this.mistakes}/${this.maxMistakes}`;
    mEl.classList.toggle('danger', this.mistakes > 0);

    byId('hint-badge').textContent = String(this.hintsLeft);
    this.updateNumpadCounts();
    this.syncWindowState();
  }

  private moveSelection(dr: number, dc: number): void {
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

  private handleKeyDown(ev: KeyboardEvent): void {
    if (this.currentScreen !== 'playing' || !this.puzzle) return;
    if (document.activeElement && document.activeElement.tagName === 'INPUT') {
      return;
    }

    if (ev.key === 'Escape' || ev.key === 'p' || ev.key === 'P') {
      ev.preventDefault();
      this.togglePause();
      return;
    }
    if (this.paused || this.gameOver) return;

    if (ev.key === 'ArrowUp' || ev.key === 'w' || ev.key === 'W') {
      ev.preventDefault();
      this.moveSelection(-1, 0);
    } else if (ev.key === 'ArrowDown' || ev.key === 's' || ev.key === 'S') {
      ev.preventDefault();
      this.moveSelection(1, 0);
    } else if (ev.key === 'ArrowLeft' || ev.key === 'a' || ev.key === 'A') {
      ev.preventDefault();
      this.moveSelection(0, -1);
    } else if (ev.key === 'ArrowRight' || ev.key === 'd' || ev.key === 'D') {
      ev.preventDefault();
      this.moveSelection(0, 1);
    } else if (ev.key === 'Backspace' || ev.key === 'Delete' || ev.key === '0') {
      ev.preventDefault();
      this.eraseSelected();
    } else if (ev.key === 'n' || ev.key === 'N') {
      ev.preventDefault();
      this.toggleNotesMode();
    } else if (ev.key === 'z' || ev.key === 'Z') {
      ev.preventDefault();
      this.undoMove();
    } else if (ev.key === 'h' || ev.key === 'H') {
      ev.preventDefault();
      this.useHint();
    } else if (this.puzzle.variant === 'samurai' && (ev.key === '+' || ev.key === '=')) {
      ev.preventDefault();
      this.boardCanvas.zoomIn();
    } else if (this.puzzle.variant === 'samurai' && ev.key === '-') {
      ev.preventDefault();
      this.boardCanvas.zoomOut();
    } else {
      const upper = ev.key.toUpperCase();
      if (upper.length === 1) {
        const idx = '123456789ABCDEFG'.indexOf(upper);
        if (idx >= 0 && idx < this.puzzle.maxDigit) {
          ev.preventDefault();
          this.enterDigit(idx + 1);
        }
      }
    }
  }

  private pollHardwareGamepad(dt: number): void {
    if (this.currentScreen !== 'playing' || !this.puzzle || this.paused || this.gameOver) {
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

  private resizeBoard(): void {
    if (this.currentScreen !== 'playing') return;
    const rect = this.boardWrap.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    if (this.puzzle?.variant === 'cubenet') {
      // 4:3 rectangular aspect for 9x12 unfolded cube net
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

  private stepSimulation(dt: number): void {
    if (this.currentScreen === 'playing' && this.puzzle) {
      if (!this.paused && !this.gameOver) {
        const prevSec = Math.floor(this.elapsedSeconds);
        this.elapsedSeconds += dt;
        if (Math.floor(this.elapsedSeconds) !== prevSec) {
          byId('hud-timer').textContent = formatTime(this.elapsedSeconds);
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
        language: this.settings.language,
      });
    }
    if (this.fireworks.isActive()) {
      this.fireworks.update(dt);
      this.fireworks.render();
    }
    this.syncWindowState();
  }

  private startLoop(): void {
    const tick = (ts: number) => {
      if (this.lastTs === 0) this.lastTs = ts;
      const dt = Math.min(0.1, Math.max(0, (ts - this.lastTs) / 1000));
      this.lastTs = ts;
      this.stepSimulation(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private solveNextCell(): boolean {
    if (!this.puzzle || this.paused || this.gameOver) return false;
    for (let r = 0; r < this.puzzle.rows; r++) {
      for (let c = 0; c < this.puzzle.cols; c++) {
        if (
          isActiveCell(this.puzzle, r, c) &&
          this.puzzle.givens[r][c] === 0 &&
          (this.values[r][c] !== this.puzzle.solution[r][c] || this.wrongMask[r][c])
        ) {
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

  private registerWindowHandle(): void {
    const todayDate = getTodayUtcDateString();
    const todayComp = this.dailyCompletions[todayDate];
    const currentWeekKey = getCurrentWeekKey();
    const initialWeeklyScore = this.getPlayerWeeklyScore(currentWeekKey);
    const initialTotalScore = this.getPlayerTotalScore();
    window.game = {
      state: {
        screen: 'title',
        subScreen: 'title',
        language: this.settings.language,
        score: 0,
        weeklyScore: initialWeeklyScore,
        totalScore: initialTotalScore,
        weekKey: currentWeekKey,
        lives: 3,
        mistakes: 0,
        maxMistakes: 3,
        variant: this.selectedVariant,
        size: this.selectedSize,
        difficulty: this.selectedDifficulty,
        featuredMode: { ...this.featuredMode },
        isDailyChallenge: false,
        dailyDate: todayDate,
        dailyCompleted: Boolean(todayComp),
        dailyBestTime: todayComp ? todayComp.bestTimeSeconds : null,
        puzzleStage: 1,
        difficultyRating: 0,
        elapsedSeconds: 0,
        filledCount: 0,
        totalBlanks: 0,
        hintsLeft: 3,
        notesMode: false,
        paused: false,
        won: false,
        savedGamesCount: this.savedGames.size,
        currentStreak: this.rewards.currentStreak,
        bestStreak: this.rewards.bestStreak,
        dailyWinClaimed: isDailyWinClaimedToday(this.rewards),
        unlockedAchievementsCount: getUnlockedAchievementIds(this.rewards).length,
        unlockedAchievements: getUnlockedAchievementIds(this.rewards),
        playerId: this.playerId,
        syncCode: this.playerId,
        playerName: this.nickname,
        playerCountry: this.countryCode,
        playerFlag: getCountryByCode(this.countryCode).flag,
        player: { row: 0, col: 0 },
      },
      sim: (seconds: number) => {
        const steps = Math.max(1, Math.round(seconds * 60));
        const dt = seconds / steps;
        for (let i = 0; i < steps; i++) {
          this.stepSimulation(dt);
        }
      },
      pause: () => this.pauseGame(),
      resume: () => this.resumeGame(),
      setLanguage: (lang: Language) => this.setLanguage(lang),
      startQuickGame: (
        variant = this.featuredMode.variant,
        size = this.featuredMode.size,
        difficulty = this.featuredMode.difficulty
      ) => {
        this.startNewGame(variant, size, difficulty);
      },
      startDailyChallenge: (dateOverride?: string) => {
        this.startDailyChallenge(dateOverride);
      },
      selectCell: (row: number, col: number) => this.selectCell(row, col),
      enterDigit: (digit: number) => this.enterDigit(digit),
      solveNextCell: () => this.solveNextCell(),
      getLeaderboard: () => this.leaderboard.slice(),
      getSavedGames: () => this.getSortedSavedGames(),
      resumeSavedGame: (modeKey: string) => {
        const save = this.savedGames.get(modeKey);
        if (!save) return false;
        this.resumeGameFromSave(save);
        return true;
      },
      getRewardsState: () => ({
        ...this.rewards,
        clearedVariants: this.rewards.clearedVariants.slice(),
        unlockedAchievements: { ...this.rewards.unlockedAchievements },
      }),
      bindSyncCode: (code: string) => this.bindSyncCode(code),
    };
    this.syncWindowState();
  }

  private syncWindowState(): void {
    if (!window.game) return;
    const s = window.game.state;
    const todayDate = getTodayUtcDateString();
    const activeDailyDate = this.puzzle?.dailyDate ?? todayDate;
    const todayComp = this.dailyCompletions[todayDate];
    const currentWeekKey = getCurrentWeekKey();
    const weeklyScore = this.getPlayerWeeklyScore(currentWeekKey);
    const totalScore = this.getPlayerTotalScore();
    s.screen =
      this.currentScreen === 'playing'
        ? this.gameOver
          ? 'gameover'
          : 'playing'
        : 'title';
    s.subScreen = this.currentScreen;
    s.language = this.settings.language;
    s.score = this.liveScore;
    s.weeklyScore = weeklyScore;
    s.totalScore = totalScore;
    s.weekKey = currentWeekKey;
    s.lives = Math.max(0, this.maxMistakes - this.mistakes);
    s.mistakes = this.mistakes;
    s.maxMistakes = this.maxMistakes;
    s.variant = this.selectedVariant;
    s.size = this.selectedSize;
    s.difficulty = this.selectedDifficulty;
    s.featuredMode = { ...this.featuredMode };
    s.isDailyChallenge = Boolean(this.puzzle?.dailyDate);
    s.dailyDate = activeDailyDate;
    s.dailyCompleted = Boolean(todayComp);
    s.dailyBestTime = todayComp ? todayComp.bestTimeSeconds : null;
    s.puzzleStage = this.puzzle?.stage ?? 1;
    s.difficultyRating = this.puzzle?.difficultyRating ?? 0;
    s.elapsedSeconds = Math.round(this.elapsedSeconds * 100) / 100;
    s.filledCount = this.filledCount;
    s.totalBlanks = this.puzzle?.totalBlanks ?? 0;
    s.hintsLeft = this.hintsLeft;
    s.notesMode = this.notesMode;
    s.paused = this.paused;
    s.won = this.won;
    s.savedGamesCount = this.savedGames.size;
    const unlockedIds = getUnlockedAchievementIds(this.rewards);
    s.currentStreak = this.rewards.currentStreak;
    s.bestStreak = this.rewards.bestStreak;
    s.dailyWinClaimed = isDailyWinClaimedToday(this.rewards);
    s.unlockedAchievementsCount = unlockedIds.length;
    s.unlockedAchievements = unlockedIds;
    s.playerId = this.playerId;
    s.syncCode = this.playerId;
    s.playerName = this.nickname;
    s.playerCountry = this.countryCode;
    s.playerFlag = getCountryByCode(this.countryCode).flag;
    s.player = { row: this.selectedRow, col: this.selectedCol };
  }
}

document.addEventListener('DOMContentLoaded', () => {
  void document.fonts?.ready.then(() => {
    window.dispatchEvent(new Event('resize'));
  });
  new SudokuApp();
});
