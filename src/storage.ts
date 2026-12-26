import { loadState, saveState } from '@pillowfort/web-kit/platform';
import {
  DIFFICULTIES,
  DifficultyId,
  FeaturedMode,
  GRID_SIZES,
  GameSettings,
  GridSize,
  Language,
  LeaderboardEntry,
  ScoreBreakdown,
  VARIANTS,
  VariantId,
  getDifficultyConfig,
  getGridSizeConfig,
  getVariantConfig,
} from './types';

const KEY_SETTINGS = 'sudoku_settings_v1';
const KEY_LEADERBOARD = 'sudoku_leaderboard_v2';
const KEY_NICKNAME = 'sudoku_nickname_v1';
const KEY_BEST_SCORE = 'sudoku_best_score_v2';
const KEY_PROGRESSION = 'sudoku_progression_v1';
const KEY_FEATURED_MODE = 'sudoku_featured_mode_v1';
const LOCAL_LANG_KEY = 'sudoku_lang_v1';
const LOCAL_PROGRESSION_KEY = 'sudoku_progression_v1';
const LOCAL_FEATURED_MODE_KEY = 'sudoku_featured_mode';

export const DEFAULT_FEATURED_MODE: FeaturedMode = {
  variant: 'classic',
  size: 9,
  difficulty: 'easy',
};

const VALID_VARIANT_IDS = new Set<string>(VARIANTS.map((v) => v.id));
const VALID_GRID_SIZES = new Set<number>(GRID_SIZES.map((g) => g.size));
const VALID_DIFFICULTY_IDS = new Set<string>(DIFFICULTIES.map((d) => d.id));

function sanitizeFeaturedMode(raw: unknown): FeaturedMode | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.variant !== 'string' || !VALID_VARIANT_IDS.has(obj.variant)) {
    return null;
  }
  if (typeof obj.difficulty !== 'string' || !VALID_DIFFICULTY_IDS.has(obj.difficulty)) {
    return null;
  }
  const variant = obj.variant as VariantId;
  const difficulty = obj.difficulty as DifficultyId;
  const vCfg = getVariantConfig(variant);
  const size: GridSize =
    vCfg.supportsSizes && typeof obj.size === 'number' && VALID_GRID_SIZES.has(obj.size)
      ? (obj.size as GridSize)
      : vCfg.defaultSize;
  return { variant, size, difficulty };
}

function readRawCachedFeaturedMode(): FeaturedMode | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_FEATURED_MODE_KEY);
    if (!raw) return null;
    return sanitizeFeaturedMode(JSON.parse(raw) as unknown);
  } catch {
    // Ignore storage access errors in restricted iframes
    return null;
  }
}

export function readCachedFeaturedMode(): FeaturedMode {
  return readRawCachedFeaturedMode() ?? { ...DEFAULT_FEATURED_MODE };
}

export function writeCachedFeaturedMode(mode: FeaturedMode): void {
  const clean = sanitizeFeaturedMode(mode) ?? DEFAULT_FEATURED_MODE;
  try {
    window.localStorage.setItem(LOCAL_FEATURED_MODE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage access errors
  }
}

export async function loadFeaturedMode(): Promise<FeaturedMode> {
  const local = readRawCachedFeaturedMode();
  const remote = sanitizeFeaturedMode(
    await loadState<FeaturedMode | null>(KEY_FEATURED_MODE, null)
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

export async function saveFeaturedMode(mode: FeaturedMode): Promise<FeaturedMode> {
  const clean = sanitizeFeaturedMode(mode) ?? { ...DEFAULT_FEATURED_MODE };
  writeCachedFeaturedMode(clean);
  await saveState(KEY_FEATURED_MODE, clean);
  return clean;
}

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

const LEGACY_SEED_IDS = new Set([
  'seed-expert',
  'seed-samurai',
  'seed-1',
  'seed-2',
  'seed-cube',
  'seed-jigsaw',
  'seed-4',
  'seed-sky',
  'seed-6',
]);

function isSeededEntry(entry: Partial<LeaderboardEntry> | null | undefined): boolean {
  if (!entry) return true;
  if (entry.isSeed === true) return true;
  if (
    typeof entry.id === 'string' &&
    (entry.id.startsWith('seed-') || LEGACY_SEED_IDS.has(entry.id))
  ) {
    return true;
  }
  return false;
}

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
const LOCAL_DEVICE_DEFAULT_NAME_KEY = 'sudoku_device_default_name_v1';
const LOCAL_PLAYER_ID_KEY = 'sudoku_player_id_v1';
const LEGACY_DEFAULT_NAME = 'PLAYER 1';
const DEFAULT_NAME_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

let memoryDeviceDefaultName: string | null = null;
let memoryPlayerId: string | null = null;

function generatePlayerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getOrCreatePlayerId(): string {
  if (memoryPlayerId) {
    return memoryPlayerId;
  }
  try {
    const stored = window.localStorage.getItem(LOCAL_PLAYER_ID_KEY);
    if (typeof stored === 'string' && stored.trim().length >= 8) {
      memoryPlayerId = stored.trim();
      return memoryPlayerId;
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  const generated = generatePlayerId();
  memoryPlayerId = generated;
  try {
    window.localStorage.setItem(LOCAL_PLAYER_ID_KEY, generated);
  } catch {
    // Ignore storage access errors
  }
  return generated;
}

function generateUniqueDefaultNickname(): string {
  const bytes = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += DEFAULT_NAME_ALPHABET[bytes[i] % DEFAULT_NAME_ALPHABET.length];
  }
  return `Player-${suffix}`;
}

export function getOrCreateDefaultNickname(): string {
  if (memoryDeviceDefaultName) {
    return memoryDeviceDefaultName;
  }
  try {
    const stored = window.localStorage.getItem(LOCAL_DEVICE_DEFAULT_NAME_KEY);
    if (typeof stored === 'string' && stored.trim()) {
      const clean = stored.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 16);
      if (clean && clean.toUpperCase() !== LEGACY_DEFAULT_NAME) {
        memoryDeviceDefaultName = clean;
        return clean;
      }
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  const generated = generateUniqueDefaultNickname();
  memoryDeviceDefaultName = generated;
  try {
    window.localStorage.setItem(LOCAL_DEVICE_DEFAULT_NAME_KEY, generated);
  } catch {
    // Ignore storage access errors
  }
  return generated;
}

function isLegacyDefaultName(name: string): boolean {
  return name.trim().toUpperCase() === LEGACY_DEFAULT_NAME;
}

export function readCachedNickname(): string {
  try {
    const val = window.localStorage.getItem(LOCAL_NICKNAME_KEY);
    if (typeof val === 'string' && val.trim() && !isLegacyDefaultName(val)) {
      return sanitizeNickname(val);
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  const def = getOrCreateDefaultNickname();
  writeCachedNickname(def);
  return def;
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
  if (typeof raw === 'string' && raw.trim() && !isLegacyDefaultName(raw)) {
    const clean = sanitizeNickname(raw);
    writeCachedNickname(clean);
    return clean;
  }
  await saveState(KEY_NICKNAME, cached);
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
  return cleaned || getOrCreateDefaultNickname();
}

function makeLeaderboardVariantKey(
  entry: Pick<LeaderboardEntry, 'nickname' | 'variant'>
): string {
  return `${entry.nickname.trim().toLowerCase()}|${entry.variant}`;
}

export function mergeLeaderboardByVariant(
  entries: LeaderboardEntry[]
): LeaderboardEntry[] {
  const byKey = new Map<string, LeaderboardEntry>();
  for (const entry of entries) {
    const key = makeLeaderboardVariantKey(entry);
    const prev = byKey.get(key);
    const entryGames =
      typeof entry.gamesPlayed === 'number' && Number.isFinite(entry.gamesPlayed) && entry.gamesPlayed > 0
        ? Math.floor(entry.gamesPlayed)
        : 1;
    if (!prev) {
      byKey.set(key, {
        ...entry,
        gamesPlayed: entryGames,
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
        isSeed: Boolean(prev.isSeed && entry.isSeed),
      });
    }
  }
  return Array.from(byKey.values()).sort(
    (a, b) => b.score - a.score || a.timeSeconds - b.timeSeconds || b.createdAt - a.createdAt
  );
}

export async function loadLeaderboard(): Promise<LeaderboardEntry[]> {
  const raw = await loadState<LeaderboardEntry[] | null>(KEY_LEADERBOARD, null);
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }
  let removedSeed = false;
  const valid = raw.filter((e) => {
    if (isSeededEntry(e)) {
      removedSeed = true;
      return false;
    }
    return (
      typeof e.nickname === 'string' &&
      Number.isFinite(e.score) &&
      Number.isFinite(e.timeSeconds)
    );
  });
  const cleaned = mergeLeaderboardByVariant(valid).slice(0, 120);
  if (removedSeed) {
    await saveState(KEY_LEADERBOARD, cleaned);
    const topScore = cleaned.reduce((m, e) => Math.max(m, e.score), 0);
    await saveState(KEY_BEST_SCORE, topScore);
  }
  return cleaned;
}

export interface AddLeaderboardResult {
  entries: LeaderboardEntry[];
  totalVariantScore: number;
  gamesPlayed: number;
}

export async function addLeaderboardEntry(
  entry: Omit<LeaderboardEntry, 'id' | 'createdAt'>
): Promise<AddLeaderboardResult> {
  const list = await loadLeaderboard();
  const cleanName = sanitizeNickname(entry.nickname);
  const fullEntry: LeaderboardEntry = {
    ...entry,
    nickname: cleanName,
    gamesPlayed: 1,
    id: `run-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    createdAt: Date.now(),
    isSeed: false,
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
      isSeed: false,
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

export async function loadBestScore(): Promise<number> {
  const list = await loadLeaderboard();
  return list.reduce((m, e) => Math.max(m, e.score), 0);
}

export function computeBasePoints(variant: VariantId, size: GridSize): number {
  const variantCfg = getVariantConfig(variant);
  const sizeCfg = getGridSizeConfig(size);
  return Math.max(1, Math.round(14 * variantCfg.scoreMultiplier * sizeCfg.scoreMultiplier));
}

export function computeLiveScore(params: {
  variant: VariantId;
  size: GridSize;
  difficulty: DifficultyId;
  filledCount: number;
  totalBlanks: number;
}): number {
  if (params.totalBlanks <= 0 || params.filledCount <= 0) return 0;
  const basePoints = computeBasePoints(params.variant, params.size);
  const diffCfg = getDifficultyConfig(params.difficulty);
  const progress = Math.min(1, Math.max(0, params.filledCount / params.totalBlanks));
  return Math.round(basePoints * diffCfg.multiplier * progress);
}

export function computeCompletionScore(params: {
  variant: VariantId;
  size: GridSize;
  difficulty: DifficultyId;
  elapsedSeconds: number;
  mistakes: number;
  hintsUsed: number;
  liveScore?: number;
}): ScoreBreakdown {
  const variantCfg = getVariantConfig(params.variant);
  const sizeCfg = getGridSizeConfig(params.size);
  const diffCfg = getDifficultyConfig(params.difficulty);

  const basePoints = computeBasePoints(params.variant, params.size);

  const par =
    params.variant === 'samurai'
      ? sizeCfg.parSeconds[params.difficulty] * 3.2
      : sizeCfg.parSeconds[params.difficulty];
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
    totalScore,
  };
}
