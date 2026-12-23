import { loadState, saveState } from '@pillowfort/web-kit/platform';
import {
  DifficultyId,
  GameSettings,
  GridSize,
  Language,
  LeaderboardEntry,
  ScoreBreakdown,
  VariantId,
  getDifficultyConfig,
  getGridSizeConfig,
  getVariantConfig,
} from './types';

const KEY_SETTINGS = 'sudoku_settings_v1';
const KEY_LEADERBOARD = 'sudoku_leaderboard_v1';
const KEY_NICKNAME = 'sudoku_nickname_v1';
const KEY_BEST_SCORE = 'sudoku_best_score_v1';
const KEY_PROGRESSION = 'sudoku_progression_v1';
const LOCAL_LANG_KEY = 'sudoku_lang_v1';
const LOCAL_PROGRESSION_KEY = 'sudoku_progression_v1';

export type DifficultyProgression = Record<string, number>;

export function makeProgressionKey(
  variant: VariantId,
  size: GridSize,
  difficulty: DifficultyId
): string {
  return `${variant}:${size}:${difficulty}`;
}

export function readCachedProgression(): DifficultyProgression {
  try {
    const raw = window.localStorage.getItem(LOCAL_PROGRESSION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const clean: DifficultyProgression = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
          clean[k] = Math.floor(v);
        }
      }
      return clean;
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  return {};
}

export function writeCachedProgression(prog: DifficultyProgression): void {
  try {
    window.localStorage.setItem(LOCAL_PROGRESSION_KEY, JSON.stringify(prog));
  } catch {
    // Ignore storage access errors
  }
}

export async function loadProgression(): Promise<DifficultyProgression> {
  const local = readCachedProgression();
  const remote = await loadState<DifficultyProgression | null>(KEY_PROGRESSION, null);
  const merged: DifficultyProgression = { ...local };
  if (remote && typeof remote === 'object' && !Array.isArray(remote)) {
    for (const [k, v] of Object.entries(remote)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        merged[k] = Math.max(merged[k] ?? 0, Math.floor(v));
      }
    }
  }
  writeCachedProgression(merged);
  return merged;
}

export async function saveProgression(prog: DifficultyProgression): Promise<void> {
  writeCachedProgression(prog);
  await saveState(KEY_PROGRESSION, prog);
}

export function readCachedLanguage(): Language {
  try {
    const val = window.localStorage.getItem(LOCAL_LANG_KEY);
    if (val === 'zh' || val === 'en') return val;
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  return 'en';
}

export function writeCachedLanguage(lang: Language): void {
  try {
    window.localStorage.setItem(LOCAL_LANG_KEY, lang);
  } catch {
    // Ignore storage access errors
  }
}

export const DEFAULT_SETTINGS: GameSettings = {
  language: 'en',
  musicEnabled: true,
  sfxEnabled: true,
  autoClearNotes: true,
  highlightSameDigits: true,
};

const SEED_LEADERBOARD: LeaderboardEntry[] = [
  {
    id: 'seed-expert',
    nickname: 'GRANDMASTER',
    variant: 'classic',
    size: 9,
    difficulty: 'expert',
    score: 11680,
    timeSeconds: 495,
    mistakes: 0,
    createdAt: 1700000011000,
    isSeed: true,
  },
  {
    id: 'seed-samurai',
    nickname: 'SHOGUN_5',
    variant: 'samurai',
    size: 9,
    difficulty: 'medium',
    score: 7680,
    timeSeconds: 840,
    mistakes: 0,
    createdAt: 1700000009000,
    isSeed: true,
  },
  {
    id: 'seed-1',
    nickname: 'LOGIC_ACE',
    variant: 'classic',
    size: 9,
    difficulty: 'hard',
    score: 5820,
    timeSeconds: 318,
    mistakes: 0,
    createdAt: 1700000001000,
    isSeed: true,
  },
  {
    id: 'seed-2',
    nickname: 'NOVA_9',
    variant: 'killer',
    size: 9,
    difficulty: 'medium',
    score: 5140,
    timeSeconds: 392,
    mistakes: 1,
    createdAt: 1700000002000,
    isSeed: true,
  },
  {
    id: 'seed-cube',
    nickname: 'HYPERCUBE',
    variant: 'cubenet',
    size: 9,
    difficulty: 'medium',
    score: 4860,
    timeSeconds: 295,
    mistakes: 0,
    createdAt: 1700000008000,
    isSeed: true,
  },
  {
    id: 'seed-jigsaw',
    nickname: 'POLY_PRO',
    variant: 'jigsaw',
    size: 9,
    difficulty: 'medium',
    score: 4520,
    timeSeconds: 340,
    mistakes: 0,
    createdAt: 1700000007000,
    isSeed: true,
  },
  {
    id: 'seed-3',
    nickname: 'HEX_MIND',
    variant: 'classic',
    size: 16,
    difficulty: 'easy',
    score: 4380,
    timeSeconds: 615,
    mistakes: 0,
    createdAt: 1700000003000,
    isSeed: true,
  },
  {
    id: 'seed-4',
    nickname: 'X_SOLVER',
    variant: 'diagonal',
    size: 9,
    difficulty: 'medium',
    score: 4120,
    timeSeconds: 285,
    mistakes: 0,
    createdAt: 1700000004000,
    isSeed: true,
  },
  {
    id: 'seed-sky',
    nickname: 'SKYLINE_6',
    variant: 'skyscraper',
    size: 6,
    difficulty: 'medium',
    score: 3640,
    timeSeconds: 168,
    mistakes: 0,
    createdAt: 1700000010000,
    isSeed: true,
  },
  {
    id: 'seed-6',
    nickname: 'SWIFT_6',
    variant: 'classic',
    size: 6,
    difficulty: 'easy',
    score: 1460,
    timeSeconds: 74,
    mistakes: 0,
    createdAt: 1700000006000,
    isSeed: true,
  },
];

export async function loadSettings(): Promise<GameSettings> {
  const cachedLang = readCachedLanguage();
  const raw = await loadState<Partial<GameSettings> | null>(KEY_SETTINGS, null);
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETTINGS, language: cachedLang };
  }
  const language: Language =
    raw.language === 'zh' || raw.language === 'en' ? raw.language : cachedLang;
  writeCachedLanguage(language);
  return {
    language,
    musicEnabled:
      typeof raw.musicEnabled === 'boolean'
        ? raw.musicEnabled
        : DEFAULT_SETTINGS.musicEnabled,
    sfxEnabled:
      typeof raw.sfxEnabled === 'boolean'
        ? raw.sfxEnabled
        : DEFAULT_SETTINGS.sfxEnabled,
    autoClearNotes:
      typeof raw.autoClearNotes === 'boolean'
        ? raw.autoClearNotes
        : DEFAULT_SETTINGS.autoClearNotes,
    highlightSameDigits:
      typeof raw.highlightSameDigits === 'boolean'
        ? raw.highlightSameDigits
        : DEFAULT_SETTINGS.highlightSameDigits,
  };
}

export async function saveSettings(settings: GameSettings): Promise<void> {
  writeCachedLanguage(settings.language);
  await saveState(KEY_SETTINGS, settings);
}

const LOCAL_NICKNAME_KEY = 'sudoku_nickname_v1';

export function readCachedNickname(): string {
  try {
    const val = window.localStorage.getItem(LOCAL_NICKNAME_KEY);
    if (typeof val === 'string' && val.trim()) {
      return sanitizeNickname(val);
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  return 'PLAYER 1';
}

export function writeCachedNickname(name: string): void {
  try {
    window.localStorage.setItem(LOCAL_NICKNAME_KEY, sanitizeNickname(name));
  } catch {
    // Ignore storage access errors
  }
}

export async function loadNickname(): Promise<string> {
  const cached = readCachedNickname();
  const raw = await loadState<string | null>(KEY_NICKNAME, null);
  if (typeof raw === 'string' && raw.trim()) {
    const clean = sanitizeNickname(raw);
    writeCachedNickname(clean);
    return clean;
  }
  return cached;
}

export async function saveNickname(name: string): Promise<string> {
  const clean = sanitizeNickname(name);
  writeCachedNickname(clean);
  await saveState(KEY_NICKNAME, clean);
  return clean;
}

export function sanitizeNickname(raw: string): string {
  const cleaned = raw
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .trim()
    .slice(0, 16);
  return cleaned || 'PLAYER 1';
}

function makeLeaderboardDedupKey(
  entry: Pick<LeaderboardEntry, 'nickname' | 'variant' | 'size' | 'difficulty'>
): string {
  return `${entry.nickname.trim().toLowerCase()}|${entry.variant}|${entry.size}|${entry.difficulty}`;
}

function isBetterLeaderboardEntry(
  candidate: LeaderboardEntry,
  existing: LeaderboardEntry
): boolean {
  if (candidate.score !== existing.score) {
    return candidate.score > existing.score;
  }
  if (candidate.timeSeconds !== existing.timeSeconds) {
    return candidate.timeSeconds < existing.timeSeconds;
  }
  return candidate.createdAt > existing.createdAt;
}

export function deduplicateLeaderboard(
  entries: LeaderboardEntry[]
): LeaderboardEntry[] {
  const bestByKey = new Map<string, LeaderboardEntry>();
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

export async function loadLeaderboard(): Promise<LeaderboardEntry[]> {
  const raw = await loadState<LeaderboardEntry[] | null>(KEY_LEADERBOARD, null);
  if (!Array.isArray(raw) || raw.length === 0) {
    return SEED_LEADERBOARD.slice().sort((a, b) => b.score - a.score);
  }
  const valid = raw.filter(
    (e) =>
      e &&
      typeof e.nickname === 'string' &&
      Number.isFinite(e.score) &&
      Number.isFinite(e.timeSeconds)
  );
  return deduplicateLeaderboard(valid).slice(0, 80);
}

export interface AddLeaderboardResult {
  entries: LeaderboardEntry[];
  isNewRecord: boolean;
}

export async function addLeaderboardEntry(
  entry: Omit<LeaderboardEntry, 'id' | 'createdAt'>
): Promise<AddLeaderboardResult> {
  const list = await loadLeaderboard();
  const fullEntry: LeaderboardEntry = {
    ...entry,
    nickname: sanitizeNickname(entry.nickname),
    id: `run-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    createdAt: Date.now(),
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

export async function loadBestScore(): Promise<number> {
  const raw = await loadState<number>(KEY_BEST_SCORE, 0);
  if (Number.isFinite(raw) && raw > 0) return raw;
  const list = await loadLeaderboard();
  return list.reduce((m, e) => Math.max(m, e.score), 0);
}

export function computeCompletionScore(params: {
  variant: VariantId;
  size: GridSize;
  difficulty: DifficultyId;
  elapsedSeconds: number;
  mistakes: number;
  hintsUsed: number;
  liveScore: number;
}): ScoreBreakdown {
  const variantCfg = getVariantConfig(params.variant);
  const sizeCfg = getGridSizeConfig(params.size);
  const diffCfg = getDifficultyConfig(params.difficulty);

  const basePoints = Math.round(
    800 * variantCfg.scoreMultiplier * sizeCfg.scoreMultiplier + params.liveScore
  );

  const par =
    params.variant === 'samurai'
      ? sizeCfg.parSeconds[params.difficulty] * 3.2
      : sizeCfg.parSeconds[params.difficulty];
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
    totalScore,
  };
}
