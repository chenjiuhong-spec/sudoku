import { loadState, saveState } from '@pillowfort/web-kit/platform';
import {
  AchievementId,
  DifficultyId,
  GridSize,
  RewardsState,
  VARIANTS,
  VariantId,
} from './types';

const KEY_REWARDS = 'sudoku_rewards_v1';
const LOCAL_REWARDS_KEY = 'sudoku_rewards_v1';

export const DAILY_FIRST_WIN_BONUS = 20;
export const PERFECT_CLEAR_BONUS_RATE = 0.5;
export const STREAK_STEP_PERCENT = 10;
export const STREAK_MAX_PERCENT = 50;

export interface AchievementDefinition {
  id: AchievementId;
  bonusPoints: number;
  iconSvg: string;
}

export const ACHIEVEMENTS: AchievementDefinition[] = [
  {
    id: 'first_clear',
    bonusPoints: 15,
    iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"></path></svg>`,
  },
  {
    id: 'perfect_tactician',
    bonusPoints: 25,
    iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><polyline points="9 12 11 14 15 10"></polyline></svg>`,
  },
  {
    id: 'speed_solver',
    bonusPoints: 25,
    iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>`,
  },
  {
    id: 'streak_master',
    bonusPoints: 30,
    iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"></path></svg>`,
  },
  {
    id: 'versatile_player',
    bonusPoints: 35,
    iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect></svg>`,
  },
  {
    id: 'expert_challenger',
    bonusPoints: 40,
    iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"></path><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"></path><path d="M4 22h16"></path><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"></path><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"></path><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"></path></svg>`,
  },
];

const VALID_VARIANT_IDS = new Set<string>(VARIANTS.map((v) => v.id));
const VALID_ACHIEVEMENT_IDS = new Set<string>(ACHIEVEMENTS.map((a) => a.id));
const DATE_STR_RE = /^\d{4}-\d{2}-\d{2}$/;

export function getAchievementDef(id: AchievementId): AchievementDefinition {
  return ACHIEVEMENTS.find((a) => a.id === id) ?? ACHIEVEMENTS[0];
}

export function getLocalDateString(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isDailyWinClaimedToday(state: RewardsState, today = getLocalDateString()): boolean {
  return state.lastDailyWinDate === today;
}

export function getStreakBonusPercent(streakCount: number): number {
  if (streakCount <= 1) return 0;
  return Math.min(STREAK_MAX_PERCENT, (streakCount - 1) * STREAK_STEP_PERCENT);
}

export function getSpeedThresholdSeconds(variant: VariantId, size: GridSize): number {
  if (variant === 'samurai') return 600;
  if (size <= 6) return 90;
  if (size <= 9) return 180;
  if (size <= 12) return 360;
  return 600;
}

export function createDefaultRewardsState(): RewardsState {
  return {
    currentStreak: 0,
    bestStreak: 0,
    lastDailyWinDate: null,
    totalClears: 0,
    clearedVariants: [],
    unlockedAchievements: {},
  };
}

export function sanitizeRewardsState(raw: unknown): RewardsState {
  const base = createDefaultRewardsState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Record<string, unknown>;
  const currentStreak =
    typeof obj.currentStreak === 'number' && Number.isFinite(obj.currentStreak) && obj.currentStreak >= 0
      ? Math.floor(obj.currentStreak)
      : 0;
  const bestStreak = Math.max(
    currentStreak,
    typeof obj.bestStreak === 'number' && Number.isFinite(obj.bestStreak) && obj.bestStreak >= 0
      ? Math.floor(obj.bestStreak)
      : 0
  );
  const lastDailyWinDate =
    typeof obj.lastDailyWinDate === 'string' && DATE_STR_RE.test(obj.lastDailyWinDate)
      ? obj.lastDailyWinDate
      : null;
  const totalClears =
    typeof obj.totalClears === 'number' && Number.isFinite(obj.totalClears) && obj.totalClears >= 0
      ? Math.floor(obj.totalClears)
      : 0;

  const clearedSet = new Set<VariantId>();
  if (Array.isArray(obj.clearedVariants)) {
    for (const v of obj.clearedVariants) {
      if (typeof v === 'string' && VALID_VARIANT_IDS.has(v)) {
        clearedSet.add(v as VariantId);
      }
    }
  }

  const unlockedAchievements: Partial<Record<AchievementId, number>> = {};
  if (obj.unlockedAchievements && typeof obj.unlockedAchievements === 'object' && !Array.isArray(obj.unlockedAchievements)) {
    for (const [k, v] of Object.entries(obj.unlockedAchievements as Record<string, unknown>)) {
      if (VALID_ACHIEVEMENT_IDS.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        unlockedAchievements[k as AchievementId] = Math.floor(v);
      }
    }
  }

  return {
    currentStreak,
    bestStreak,
    lastDailyWinDate,
    totalClears,
    clearedVariants: Array.from(clearedSet),
    unlockedAchievements,
  };
}

export function mergeRewardsStates(local: RewardsState, remote: RewardsState): RewardsState {
  const clearedSet = new Set<VariantId>([...local.clearedVariants, ...remote.clearedVariants]);
  const unlocked: Partial<Record<AchievementId, number>> = { ...remote.unlockedAchievements };
  for (const [k, v] of Object.entries(local.unlockedAchievements) as Array<[AchievementId, number]>) {
    if (typeof v === 'number' && v > 0) {
      const prev = unlocked[k];
      unlocked[k] = prev ? Math.min(prev, v) : v;
    }
  }
  const latestDaily =
    local.lastDailyWinDate && remote.lastDailyWinDate
      ? local.lastDailyWinDate >= remote.lastDailyWinDate
        ? local.lastDailyWinDate
        : remote.lastDailyWinDate
      : local.lastDailyWinDate ?? remote.lastDailyWinDate;

  return {
    currentStreak: Math.max(local.currentStreak, remote.currentStreak),
    bestStreak: Math.max(local.bestStreak, remote.bestStreak, local.currentStreak, remote.currentStreak),
    lastDailyWinDate: latestDaily,
    totalClears: Math.max(local.totalClears, remote.totalClears),
    clearedVariants: Array.from(clearedSet),
    unlockedAchievements: unlocked,
  };
}

export function readCachedRewards(): RewardsState {
  try {
    const raw = window.localStorage.getItem(LOCAL_REWARDS_KEY);
    if (!raw) return createDefaultRewardsState();
    return sanitizeRewardsState(JSON.parse(raw) as unknown);
  } catch {
    return createDefaultRewardsState();
  }
}

export function writeCachedRewards(state: RewardsState): void {
  const clean = sanitizeRewardsState(state);
  try {
    window.localStorage.setItem(LOCAL_REWARDS_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota or sandbox errors
  }
}

export async function loadRewards(): Promise<RewardsState> {
  const local = readCachedRewards();
  const remoteRaw = await loadState<RewardsState | null>(KEY_REWARDS, null);
  if (!remoteRaw) {
    return local;
  }
  const merged = mergeRewardsStates(local, sanitizeRewardsState(remoteRaw));
  writeCachedRewards(merged);
  return merged;
}

export async function saveRewards(state: RewardsState): Promise<RewardsState> {
  const clean = sanitizeRewardsState(state);
  writeCachedRewards(clean);
  await saveState(KEY_REWARDS, clean);
  return clean;
}

export interface VictoryRewardEvaluation {
  nextState: RewardsState;
  isPerfect: boolean;
  perfectBonus: number;
  streakCount: number;
  streakBonusPercent: number;
  streakBonus: number;
  isDailyFirstWin: boolean;
  dailyFirstWinBonus: number;
  newlyUnlockedAchievements: AchievementId[];
  achievementBonus: number;
}

export function applyVictoryRewards(
  current: RewardsState,
  params: {
    variant: VariantId;
    size: GridSize;
    difficulty: DifficultyId;
    elapsedSeconds: number;
    mistakes: number;
    hintsUsed: number;
    puzzleBaseScore: number;
    today?: string;
  }
): VictoryRewardEvaluation {
  const today = params.today ?? getLocalDateString();
  const now = Date.now();

  const isPerfect = params.mistakes === 0 && params.hintsUsed === 0;
  const perfectBonus = isPerfect
    ? Math.max(1, Math.round(params.puzzleBaseScore * PERFECT_CLEAR_BONUS_RATE))
    : 0;

  const streakCount = current.currentStreak + 1;
  const bestStreak = Math.max(current.bestStreak, streakCount);
  const streakBonusPercent = getStreakBonusPercent(streakCount);
  const streakBonus =
    streakBonusPercent > 0
      ? Math.max(1, Math.round(params.puzzleBaseScore * (streakBonusPercent / 100)))
      : 0;

  const isDailyFirstWin = current.lastDailyWinDate !== today;
  const dailyFirstWinBonus = isDailyFirstWin ? DAILY_FIRST_WIN_BONUS : 0;

  const totalClears = current.totalClears + 1;
  const clearedSet = new Set<VariantId>(current.clearedVariants);
  clearedSet.add(params.variant);
  const clearedVariants = Array.from(clearedSet);

  const unlocked: Partial<Record<AchievementId, number>> = { ...current.unlockedAchievements };
  const newlyUnlockedAchievements: AchievementId[] = [];

  const checkUnlock = (id: AchievementId, condition: boolean) => {
    if (condition && !unlocked[id]) {
      unlocked[id] = now;
      newlyUnlockedAchievements.push(id);
    }
  };

  checkUnlock('first_clear', totalClears >= 1);
  checkUnlock('perfect_tactician', isPerfect);
  checkUnlock(
    'speed_solver',
    params.elapsedSeconds < getSpeedThresholdSeconds(params.variant, params.size)
  );
  checkUnlock('streak_master', streakCount >= 3);
  checkUnlock('versatile_player', clearedVariants.length >= 3);
  checkUnlock('expert_challenger', params.difficulty === 'expert');

  let achievementBonus = 0;
  for (const id of newlyUnlockedAchievements) {
    achievementBonus += getAchievementDef(id).bonusPoints;
  }

  const nextState: RewardsState = {
    currentStreak: streakCount,
    bestStreak,
    lastDailyWinDate: today,
    totalClears,
    clearedVariants,
    unlockedAchievements: unlocked,
  };

  return {
    nextState,
    isPerfect,
    perfectBonus,
    streakCount,
    streakBonusPercent,
    streakBonus,
    isDailyFirstWin,
    dailyFirstWinBonus,
    newlyUnlockedAchievements,
    achievementBonus,
  };
}

export function resetWinStreak(current: RewardsState): RewardsState {
  if (current.currentStreak === 0) return current;
  return {
    ...current,
    currentStreak: 0,
  };
}

export function getUnlockedAchievementIds(state: RewardsState): AchievementId[] {
  return ACHIEVEMENTS.filter((a) => Boolean(state.unlockedAchievements[a.id])).map((a) => a.id);
}
