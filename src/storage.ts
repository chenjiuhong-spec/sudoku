import { deleteState, loadState, saveState } from '@pillowfort/web-kit/platform';
import {
  COUNTRIES,
  DIFFICULTIES,
  DailyCompletionRecord,
  DifficultyId,
  FeaturedMode,
  GRID_SIZES,
  GameSettings,
  GridSize,
  Language,
  LeaderboardEntry,
  MoveRecord,
  PuzzleData,
  SavedGameState,
  ScoreBreakdown,
  VARIANTS,
  VariantId,
  getCurrentWeekKey,
  getDifficultyConfig,
  getEffectiveWeeklyScore,
  getGridSizeConfig,
  getVariantConfig,
  normalizeLanguage,
} from './types';

const KEY_SETTINGS = 'sudoku_settings_v1';
const KEY_LEADERBOARD = 'sudoku_leaderboard_v2';
const KEY_NICKNAME = 'sudoku_nickname_v1';
const KEY_COUNTRY = 'sudoku_country_v2';
const KEY_BEST_SCORE = 'sudoku_best_score_v2';
const KEY_PROGRESSION = 'sudoku_progression_v1';
const KEY_FEATURED_MODE = 'sudoku_featured_mode_v1';
const LOCAL_LANG_KEY = 'sudoku_lang_v1';
const LOCAL_PROGRESSION_KEY = 'sudoku_progression_v1';
const LOCAL_FEATURED_MODE_KEY = 'sudoku_featured_mode';
const LOCAL_COUNTRY_KEY = 'sudoku_country_v1';
const LOCAL_COUNTRY_MANUAL_KEY = 'sudoku_country_manual_v1';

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
    const normalized = normalizeLanguage(val);
    if (normalized) {
      if (val !== normalized) {
        writeCachedLanguage(normalized);
      }
      return normalized;
    }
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
  const language: Language = normalizeLanguage(raw.language) ?? cachedLang;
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
// Keep platform storage key distinct from LOCAL_PLAYER_ID_KEY so saveState's
// localStorage fallback (which JSON.stringify's values) never overwrites the
// plain-string localStorage cache with quoted/escaped JSON.
const KEY_PLAYER_ID = 'sudoku_player_id_v2';
const KEY_PLAYER_ID_LEGACY = 'sudoku_player_id_v1';
const LEGACY_GENERIC_PLAYER_RE = /^(?:player|玩家)(?:[\s_#-]*\d{1,6})?$/i;
const MAX_NICKNAME_LEN = 20;
const SYNC_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUDO_CODE_COMPACT_RE = /^SUDO([A-Z0-9]{8})$/;
const SUDO_LEGACY_SHORT_COMPACT_RE = /^SUDO([A-Z0-9]{6})$/;
const LEGACY_LONG_ID_RE = /^(?!SUDO)[a-z0-9][a-z0-9_-]{15,63}$/i;

const CUTE_ADJECTIVES_ZH = [
  '灵动', '聪明', '机智', '软萌', '元气', '闪亮', '星光', '绒毛',
  '轻盈', '悠闲', '呆萌', '暖心', '奇思', '妙算', '萌趣', '晴空',
];
const CUTE_NOUNS_ZH = [
  '小狐', '柴犬', '企鹅', '熊猫', '仓鼠', '橘猫', '小鹿', '刺猬',
  '海獭', '考拉', '九宫', '数独', '星格', '方阵', '小兔', '松鼠',
];

const CUTE_ADJECTIVES_EN = [
  'Clever', 'Swift', 'Sunny', 'Lucky', 'Cozy', 'Breezy', 'Nimble', 'Minty',
  'Starry', 'Zippy', 'Fluffy', 'Mellow', 'Witty', 'Peachy', 'Bright', 'Happy',
];
const CUTE_NOUNS_EN = [
  'Fox', 'Panda', 'Otter', 'Cat', 'Owl', 'Bunny', 'Koala', 'Corgi',
  'Puffin', 'Deer', 'Grid', 'Logic', 'Nine', 'Cube', 'Matrix', 'Solver',
];

const VALID_COUNTRY_CODES = new Set<string>(COUNTRIES.map((c) => c.code));

let memoryDeviceDefaultName: string | null = null;
let memoryPlayerId: string | null = null;

function randomUint32(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return arr[0];
  }
  return Math.floor(Math.random() * 0xffffffff);
}

function hashString32(str: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Repeatedly unwraps JSON-stringified / backslash-escaped player IDs or sync
 * codes (e.g. `"\"\\\"0d099cd0-...\\\"\""`) back to the underlying raw string.
 */
export function unwrapSyncCodeString(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let cur = raw.trim();
  for (let i = 0; i < 32; i++) {
    if (!cur) return '';
    if (cur.length >= 2 && cur.startsWith('"') && cur.endsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(cur);
        if (typeof parsed === 'string') {
          const next = parsed.trim();
          if (next === cur) break;
          cur = next;
          continue;
        }
      } catch {
        // Fall through to manual unwrapping if outer quotes were mismatched
      }
    }
    if (
      cur.length >= 2 &&
      ((cur.startsWith('"') && cur.endsWith('"')) ||
        (cur.startsWith("'") && cur.endsWith("'")))
    ) {
      const inner = cur
        .slice(1, -1)
        .replace(/\\+"/g, '"')
        .replace(/\\\\/g, '\\')
        .trim();
      if (inner !== cur) {
        cur = inner;
        continue;
      }
    }
    if (/^[\\"'`]+/.test(cur) || /[\\"'`]+$/.test(cur)) {
      const stripped = cur.replace(/^[\\"'`\s]+|[\\"'`\s]+$/g, '').trim();
      if (stripped !== cur) {
        cur = stripped;
        continue;
      }
    }
    break;
  }
  return cur.trim();
}

export function generateSyncCode(): string {
  const chars: string[] = [];
  for (let i = 0; i < 8; i++) {
    chars.push(SYNC_CODE_ALPHABET[randomUint32() % SYNC_CODE_ALPHABET.length]);
  }
  return `SUDO-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
}

export function migrateLegacySyncCode(raw: string): string {
  const trimmed = unwrapSyncCodeString(raw);
  if (!trimmed) return generateSyncCode();

  const compact = trimmed.replace(/[\s-]+/g, '').toUpperCase();
  const modernMatch = SUDO_CODE_COMPACT_RE.exec(compact);
  if (modernMatch) {
    const body = modernMatch[1];
    return `SUDO-${body.slice(0, 4)}-${body.slice(4, 8)}`;
  }

  const shortMatch = SUDO_LEGACY_SHORT_COMPACT_RE.exec(compact);
  const seedInput = shortMatch
    ? `SUDO-${shortMatch[1]}`
    : UUID_RE.test(trimmed)
      ? trimmed.toLowerCase()
      : trimmed;

  let h1 = hashString32(seedInput, 0x811c9dc5);
  let h2 = hashString32(seedInput, 0x9e3779b1);
  const chars: string[] = [];
  for (let i = 0; i < 4; i++) {
    chars.push(SYNC_CODE_ALPHABET[h1 & 31]);
    h1 >>>= 5;
  }
  for (let i = 0; i < 4; i++) {
    chars.push(SYNC_CODE_ALPHABET[h2 & 31]);
    h2 >>>= 5;
  }
  return `SUDO-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
}

export function extractLegacySyncCode(raw: string): string | null {
  const trimmed = unwrapSyncCodeString(raw);
  if (!trimmed) return null;

  const compact = trimmed.replace(/[\s-]+/g, '').toUpperCase();
  if (SUDO_CODE_COMPACT_RE.test(compact)) {
    return null;
  }

  const shortMatch = SUDO_LEGACY_SHORT_COMPACT_RE.exec(compact);
  if (shortMatch) {
    return `SUDO-${shortMatch[1]}`;
  }

  if (UUID_RE.test(trimmed)) {
    return trimmed.toLowerCase();
  }

  if (LEGACY_LONG_ID_RE.test(trimmed)) {
    return trimmed;
  }

  return null;
}

export function normalizeSyncCode(raw: string): string | null {
  const trimmed = unwrapSyncCodeString(raw);
  if (!trimmed) return null;

  // Match canonical format SUDO-XXXX-XXXX (case-insensitive, optional dashes/spaces)
  const compact = trimmed.replace(/[\s-]+/g, '').toUpperCase();
  const modernMatch = SUDO_CODE_COMPACT_RE.exec(compact);
  if (modernMatch) {
    const body = modernMatch[1];
    return `SUDO-${body.slice(0, 4)}-${body.slice(4, 8)}`;
  }

  // Gracefully migrate legacy SUDO-XXXXXX, UUID, or legacy long player IDs into SUDO-XXXX-XXXX
  if (
    SUDO_LEGACY_SHORT_COMPACT_RE.test(compact) ||
    UUID_RE.test(trimmed) ||
    LEGACY_LONG_ID_RE.test(trimmed)
  ) {
    return migrateLegacySyncCode(trimmed);
  }

  return null;
}

export function hasCachedPlayerId(): boolean {
  try {
    const stored = window.localStorage.getItem(LOCAL_PLAYER_ID_KEY);
    return unwrapSyncCodeString(stored).length >= 8;
  } catch {
    return false;
  }
}

export function getOrCreatePlayerId(): string {
  if (memoryPlayerId) {
    return memoryPlayerId;
  }
  try {
    const stored = window.localStorage.getItem(LOCAL_PLAYER_ID_KEY);
    const unwrapped = unwrapSyncCodeString(stored);
    if (unwrapped.length >= 8) {
      const migrated = migrateLegacySyncCode(unwrapped);
      memoryPlayerId = migrated;
      if (stored !== migrated) {
        try {
          window.localStorage.setItem(LOCAL_PLAYER_ID_KEY, migrated);
        } catch {
          // Ignore storage access errors
        }
      }
      return memoryPlayerId;
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  const generated = generateSyncCode();
  memoryPlayerId = generated;
  try {
    window.localStorage.setItem(LOCAL_PLAYER_ID_KEY, generated);
  } catch {
    // Ignore storage access errors
  }
  return generated;
}

export function writeCachedPlayerId(playerId: string): string {
  const clean = migrateLegacySyncCode(playerId);
  memoryPlayerId = clean;
  try {
    window.localStorage.setItem(LOCAL_PLAYER_ID_KEY, clean);
  } catch {
    // Ignore storage access errors
  }
  return clean;
}

export async function loadPlayerId(hadLocalAtBoot: boolean): Promise<string> {
  const current = getOrCreatePlayerId();
  const remoteV2 = await loadState<string | null>(KEY_PLAYER_ID, null);
  const remoteLegacy =
    remoteV2 === null
      ? await loadState<string | null>(KEY_PLAYER_ID_LEGACY, null)
      : null;
  const remoteUnwrapped = unwrapSyncCodeString(remoteV2 ?? remoteLegacy);
  if (!hadLocalAtBoot && remoteUnwrapped.length >= 8) {
    const migratedRemote = writeCachedPlayerId(remoteUnwrapped);
    if (remoteV2 !== migratedRemote) {
      await saveState(KEY_PLAYER_ID, migratedRemote);
    }
    return migratedRemote;
  }
  if (remoteV2 !== current) {
    await saveState(KEY_PLAYER_ID, current);
  }
  return current;
}

export async function savePlayerId(playerId: string): Promise<string> {
  const clean = writeCachedPlayerId(playerId);
  await saveState(KEY_PLAYER_ID, clean);
  return clean;
}

export function isLegacyDefaultName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  return LEGACY_GENERIC_PLAYER_RE.test(trimmed);
}

export function hasCachedCustomNickname(): boolean {
  try {
    const val = window.localStorage.getItem(LOCAL_NICKNAME_KEY);
    return typeof val === 'string' && val.trim().length > 0 && !isLegacyDefaultName(val);
  } catch {
    return false;
  }
}

const CUTE_ADJECTIVES_ZH_TW = [
  '靈動', '聰明', '機智', '軟萌', '元氣', '閃亮', '星光', '絨毛',
  '輕盈', '悠閒', '呆萌', '暖心', '奇思', '妙算', '萌趣', '晴空',
];
const CUTE_NOUNS_ZH_TW = [
  '小狐', '柴犬', '企鵝', '熊貓', '倉鼠', '橘貓', '小鹿', '刺蝟',
  '海獺', '無尾熊', '九宮', '數獨', '星格', '方陣', '小兔', '松鼠',
];

export function generateCuteDefaultNickname(lang?: Language): string {
  const activeLang = lang ?? readCachedLanguage();
  const adjectives =
    activeLang === 'zh-CN'
      ? CUTE_ADJECTIVES_ZH
      : activeLang === 'zh-TW'
        ? CUTE_ADJECTIVES_ZH_TW
        : CUTE_ADJECTIVES_EN;
  const nouns =
    activeLang === 'zh-CN'
      ? CUTE_NOUNS_ZH
      : activeLang === 'zh-TW'
        ? CUTE_NOUNS_ZH_TW
        : CUTE_NOUNS_EN;
  const adj = adjectives[randomUint32() % adjectives.length];
  const noun = nouns[randomUint32() % nouns.length];
  const num = String(1000 + (randomUint32() % 9000));
  return `${adj}${noun}#${num}`;
}

export function resetDeviceDefaultNickname(lang?: Language): string {
  const generated = generateCuteDefaultNickname(lang);
  memoryDeviceDefaultName = generated;
  try {
    window.localStorage.setItem(LOCAL_DEVICE_DEFAULT_NAME_KEY, generated);
    window.localStorage.setItem(LOCAL_NICKNAME_KEY, generated);
  } catch {
    // Ignore storage access errors
  }
  return generated;
}

export function getOrCreateDefaultNickname(lang?: Language): string {
  if (memoryDeviceDefaultName && !isLegacyDefaultName(memoryDeviceDefaultName)) {
    return memoryDeviceDefaultName;
  }
  try {
    const stored = window.localStorage.getItem(LOCAL_DEVICE_DEFAULT_NAME_KEY);
    if (typeof stored === 'string' && stored.trim()) {
      const clean = stored.replace(/[^\p{L}\p{N} _#-]/gu, '').trim().slice(0, MAX_NICKNAME_LEN);
      if (clean && !isLegacyDefaultName(clean)) {
        memoryDeviceDefaultName = clean;
        return clean;
      }
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  const generated = generateCuteDefaultNickname(lang);
  memoryDeviceDefaultName = generated;
  try {
    window.localStorage.setItem(LOCAL_DEVICE_DEFAULT_NAME_KEY, generated);
  } catch {
    // Ignore storage access errors
  }
  return generated;
}

export function readCachedNickname(lang?: Language): string {
  try {
    const val = window.localStorage.getItem(LOCAL_NICKNAME_KEY);
    if (typeof val === 'string' && val.trim() && !isLegacyDefaultName(val)) {
      return sanitizeNickname(val, lang);
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  const def = getOrCreateDefaultNickname(lang);
  writeCachedNickname(def, lang);
  return def;
}

export function writeCachedNickname(name: string, lang?: Language): void {
  try {
    window.localStorage.setItem(LOCAL_NICKNAME_KEY, sanitizeNickname(name, lang));
  } catch {
    // Ignore storage access errors
  }
}

export async function loadNickname(lang?: Language): Promise<string> {
  const cached = readCachedNickname(lang);
  const raw = await loadState<string | null>(KEY_NICKNAME, null);
  if (typeof raw === 'string' && raw.trim() && !isLegacyDefaultName(raw)) {
    const clean = sanitizeNickname(raw, lang);
    writeCachedNickname(clean, lang);
    return clean;
  }
  await saveState(KEY_NICKNAME, cached);
  return cached;
}

export async function saveNickname(name: string, lang?: Language): Promise<string> {
  const clean = sanitizeNickname(name, lang);
  writeCachedNickname(clean, lang);
  await saveState(KEY_NICKNAME, clean);
  return clean;
}

export function sanitizeNickname(raw: string, lang?: Language): string {
  const cleaned = raw
    .replace(/[^\p{L}\p{N} _#-]/gu, '')
    .trim()
    .slice(0, MAX_NICKNAME_LEN);
  return cleaned || getOrCreateDefaultNickname(lang);
}

const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  // China
  'Asia/Shanghai': 'CN',
  'Asia/Chongqing': 'CN',
  'Asia/Chungking': 'CN',
  'Asia/Harbin': 'CN',
  'Asia/Urumqi': 'CN',
  'Asia/Kashgar': 'CN',
  'Asia/Beijing': 'CN',
  PRC: 'CN',
  // Hong Kong, Macao & Taiwan
  'Asia/Hong_Kong': 'HK',
  Hongkong: 'HK',
  'Asia/Macau': 'MO',
  'Asia/Macao': 'MO',
  'Asia/Taipei': 'TW',
  ROC: 'TW',
  // Japan & South Korea
  'Asia/Tokyo': 'JP',
  Japan: 'JP',
  'Asia/Seoul': 'KR',
  ROK: 'KR',
  // Southeast, South & West Asia
  'Asia/Singapore': 'SG',
  Singapore: 'SG',
  'Asia/Kuala_Lumpur': 'MY',
  'Asia/Kuching': 'MY',
  'Asia/Kolkata': 'IN',
  'Asia/Calcutta': 'IN',
  'Asia/Bangkok': 'TH',
  'Asia/Ho_Chi_Minh': 'VN',
  'Asia/Saigon': 'VN',
  'Asia/Jakarta': 'ID',
  'Asia/Makassar': 'ID',
  'Asia/Jayapura': 'ID',
  'Asia/Manila': 'PH',
  'Asia/Karachi': 'PK',
  'Asia/Dhaka': 'BD',
  'Asia/Colombo': 'LK',
  'Asia/Kathmandu': 'NP',
  'Asia/Yangon': 'MM',
  'Asia/Phnom_Penh': 'KH',
  'Asia/Vientiane': 'LA',
  'Asia/Brunei': 'BN',
  'Asia/Dubai': 'AE',
  'Asia/Riyadh': 'SA',
  'Asia/Qatar': 'QA',
  'Asia/Kuwait': 'KW',
  'Asia/Bahrain': 'BH',
  'Asia/Muscat': 'OM',
  'Asia/Jerusalem': 'IL',
  'Asia/Tel_Aviv': 'IL',
  'Asia/Amman': 'JO',
  'Asia/Beirut': 'LB',
  'Asia/Tehran': 'IR',
  'Asia/Baghdad': 'IQ',
  'Asia/Almaty': 'KZ',
  'Asia/Tashkent': 'UZ',
  'Asia/Ulaanbaatar': 'MN',
  // Europe
  'Europe/London': 'GB',
  'Europe/Belfast': 'GB',
  GB: 'GB',
  'GB-Eire': 'GB',
  'Europe/Berlin': 'DE',
  'Europe/Busingen': 'DE',
  'Europe/Paris': 'FR',
  'Europe/Madrid': 'ES',
  'Atlantic/Canary': 'ES',
  'Africa/Ceuta': 'ES',
  'Europe/Rome': 'IT',
  'Europe/Amsterdam': 'NL',
  'Europe/Stockholm': 'SE',
  'Europe/Zurich': 'CH',
  'Europe/Vienna': 'AT',
  'Europe/Brussels': 'BE',
  'Europe/Luxembourg': 'LU',
  'Europe/Dublin': 'IE',
  'Europe/Lisbon': 'PT',
  'Europe/Warsaw': 'PL',
  'Europe/Prague': 'CZ',
  'Europe/Budapest': 'HU',
  'Europe/Bucharest': 'RO',
  'Europe/Sofia': 'BG',
  'Europe/Athens': 'GR',
  'Europe/Istanbul': 'TR',
  'Asia/Istanbul': 'TR',
  'Europe/Oslo': 'NO',
  'Europe/Copenhagen': 'DK',
  'Europe/Helsinki': 'FI',
  'Atlantic/Reykjavik': 'IS',
  'Europe/Moscow': 'RU',
  'Europe/Kyiv': 'UA',
  'Europe/Kiev': 'UA',
  'Europe/Minsk': 'BY',
  'Europe/Belgrade': 'RS',
  'Europe/Zagreb': 'HR',
  'Europe/Ljubljana': 'SI',
  'Europe/Bratislava': 'SK',
  'Europe/Tallinn': 'EE',
  'Europe/Riga': 'LV',
  'Europe/Vilnius': 'LT',
  // Oceania
  'Antarctica/Macquarie': 'AU',
  'Pacific/Auckland': 'NZ',
  'Pacific/Fiji': 'FJ',
  // Canada
  'America/Toronto': 'CA',
  'America/Vancouver': 'CA',
  'America/Montreal': 'CA',
  'America/Edmonton': 'CA',
  'America/Winnipeg': 'CA',
  'America/Halifax': 'CA',
  'America/St_Johns': 'CA',
  'America/Regina': 'CA',
  'America/Moncton': 'CA',
  'America/Glace_Bay': 'CA',
  'America/Goose_Bay': 'CA',
  'America/Yellowknife': 'CA',
  'America/Whitehorse': 'CA',
  'America/Iqaluit': 'CA',
  'America/Dawson': 'CA',
  'America/Dawson_Creek': 'CA',
  'America/Fort_Nelson': 'CA',
  'America/Thunder_Bay': 'CA',
  'America/Nipigon': 'CA',
  'America/Rainy_River': 'CA',
  'America/Atikokan': 'CA',
  'America/Cambridge_Bay': 'CA',
  'America/Inuvik': 'CA',
  'America/Rankin_Inlet': 'CA',
  'America/Resolute': 'CA',
  'America/Swift_Current': 'CA',
  'America/Creston': 'CA',
  'America/Blanc-Sablon': 'CA',
  // Brazil
  'America/Sao_Paulo': 'BR',
  'America/Fortaleza': 'BR',
  'America/Recife': 'BR',
  'America/Manaus': 'BR',
  'America/Belem': 'BR',
  'America/Bahia': 'BR',
  'America/Araguaina': 'BR',
  'America/Boa_Vista': 'BR',
  'America/Campo_Grande': 'BR',
  'America/Cuiaba': 'BR',
  'America/Eirunepe': 'BR',
  'America/Maceio': 'BR',
  'America/Noronha': 'BR',
  'America/Porto_Velho': 'BR',
  'America/Rio_Branco': 'BR',
  'America/Santarem': 'BR',
  // Latin America & Caribbean
  'America/Mexico_City': 'MX',
  'America/Cancun': 'MX',
  'America/Monterrey': 'MX',
  'America/Tijuana': 'MX',
  'America/Argentina/Buenos_Aires': 'AR',
  'America/Buenos_Aires': 'AR',
  'America/Santiago': 'CL',
  'America/Bogota': 'CO',
  'America/Lima': 'PE',
  'America/Caracas': 'VE',
  'America/Guayaquil': 'EC',
  'America/Montevideo': 'UY',
  'America/Asuncion': 'PY',
  'America/La_Paz': 'BO',
  'America/Panama': 'PA',
  'America/Costa_Rica': 'CR',
  'America/Guatemala': 'GT',
  'America/Havana': 'CU',
  'America/Santo_Domingo': 'DO',
  'America/Puerto_Rico': 'PR',
  'America/Jamaica': 'JM',
  // Africa
  'Africa/Cairo': 'EG',
  'Africa/Johannesburg': 'ZA',
  'Africa/Lagos': 'NG',
  'Africa/Nairobi': 'KE',
  'Africa/Casablanca': 'MA',
  'Africa/Algiers': 'DZ',
  'Africa/Tunis': 'TN',
  'Africa/Accra': 'GH',
  'Africa/Addis_Ababa': 'ET',
  'Africa/Dar_es_Salaam': 'TZ',
  // United States
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Los_Angeles': 'US',
  'America/Phoenix': 'US',
  'America/Anchorage': 'US',
  'America/Detroit': 'US',
  'America/Boise': 'US',
  'America/Juneau': 'US',
  'America/Sitka': 'US',
  'America/Metlakatla': 'US',
  'America/Yakutat': 'US',
  'America/Nome': 'US',
  'America/Adak': 'US',
  'America/Menominee': 'US',
  'Pacific/Honolulu': 'US',
  HST: 'US',
  EST5EDT: 'US',
  CST6CDT: 'US',
  MST7MDT: 'US',
  PST8PDT: 'US',
};

export function mapTimeZoneToCountry(tz: string): string | null {
  const cleaned = tz.trim();
  if (!cleaned) return null;
  if (TIMEZONE_TO_COUNTRY[cleaned]) return TIMEZONE_TO_COUNTRY[cleaned];
  if (cleaned.startsWith('Australia/')) return 'AU';
  if (cleaned.startsWith('Canada/')) return 'CA';
  if (cleaned.startsWith('Brazil/')) return 'BR';
  if (
    cleaned.startsWith('US/') ||
    cleaned.startsWith('America/Indiana/') ||
    cleaned.startsWith('America/Kentucky/') ||
    cleaned.startsWith('America/North_Dakota/')
  ) {
    return 'US';
  }
  return null;
}

export function detectDefaultCountryCode(timeZoneOverride?: string): string {
  try {
    const tz =
      typeof timeZoneOverride === 'string' && timeZoneOverride.trim()
        ? timeZoneOverride.trim()
        : Intl.DateTimeFormat().resolvedOptions().timeZone;
    const tzCountry = mapTimeZoneToCountry(tz);
    if (tzCountry && VALID_COUNTRY_CODES.has(tzCountry)) {
      return tzCountry;
    }
  } catch {
    // Ignore Intl errors in restricted runtimes
  }
  return 'UN';
}

export function sanitizeCountryCode(raw: unknown): string {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase();
    if (VALID_COUNTRY_CODES.has(upper)) {
      return upper;
    }
  }
  return detectDefaultCountryCode();
}

function readManualLocalCountry(): string | null {
  try {
    const isManual = window.localStorage.getItem(LOCAL_COUNTRY_MANUAL_KEY) === '1';
    if (!isManual) return null;
    const val = window.localStorage.getItem(LOCAL_COUNTRY_KEY);
    if (val && VALID_COUNTRY_CODES.has(val.trim().toUpperCase())) {
      return val.trim().toUpperCase();
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  return null;
}

export function readCachedCountry(): string {
  const manual = readManualLocalCountry();
  if (manual) return manual;
  const detected = detectDefaultCountryCode();
  try {
    window.localStorage.setItem(LOCAL_COUNTRY_KEY, detected);
  } catch {
    // Ignore storage access errors
  }
  return detected;
}

export function writeCachedCountry(code: string, isManual = true): void {
  const clean = sanitizeCountryCode(code);
  try {
    window.localStorage.setItem(LOCAL_COUNTRY_KEY, clean);
    if (isManual) {
      window.localStorage.setItem(LOCAL_COUNTRY_MANUAL_KEY, '1');
    }
  } catch {
    // Ignore storage access errors
  }
}

export async function loadCountry(): Promise<string> {
  const localManual = readManualLocalCountry();
  if (localManual) {
    return localManual;
  }
  const remote = await loadState<string | null>(KEY_COUNTRY, null);
  if (typeof remote === 'string' && VALID_COUNTRY_CODES.has(remote.trim().toUpperCase())) {
    const clean = remote.trim().toUpperCase();
    writeCachedCountry(clean, true);
    return clean;
  }
  const detected = detectDefaultCountryCode();
  writeCachedCountry(detected, false);
  return detected;
}

export async function saveCountry(code: string): Promise<string> {
  const clean = sanitizeCountryCode(code);
  writeCachedCountry(clean, true);
  await saveState(KEY_COUNTRY, clean);
  return clean;
}

function makeLeaderboardVariantKey(
  entry: Pick<LeaderboardEntry, 'nickname' | 'variant'>
): string {
  return `${entry.nickname.trim().toLowerCase()}|${entry.variant}`;
}

export function mergeLeaderboardByVariant(
  entries: LeaderboardEntry[],
  currentWeekKey: string = getCurrentWeekKey()
): LeaderboardEntry[] {
  const byKey = new Map<string, LeaderboardEntry>();
  for (const entry of entries) {
    const key = makeLeaderboardVariantKey(entry);
    const prev = byKey.get(key);
    const entryGames =
      typeof entry.gamesPlayed === 'number' && Number.isFinite(entry.gamesPlayed) && entry.gamesPlayed > 0
        ? Math.floor(entry.gamesPlayed)
        : 1;
    const entryWeekly = getEffectiveWeeklyScore(entry, currentWeekKey);
    if (!prev) {
      byKey.set(key, {
        ...entry,
        weeklyScore: entryWeekly,
        weekKey: currentWeekKey,
        gamesPlayed: entryGames,
      });
    } else {
      const prevGames = prev.gamesPlayed ?? 1;
      const prevWeekly = getEffectiveWeeklyScore(prev, currentWeekKey);
      const newer = entry.createdAt >= prev.createdAt ? entry : prev;
      byKey.set(key, {
        ...newer,
        playerId: newer.playerId ?? prev.playerId ?? entry.playerId,
        countryCode: newer.countryCode ?? prev.countryCode ?? entry.countryCode,
        score: prev.score + entry.score,
        weeklyScore: prevWeekly + entryWeekly,
        weekKey: currentWeekKey,
        timeSeconds: prev.timeSeconds + entry.timeSeconds,
        mistakes: prev.mistakes + entry.mistakes,
        gamesPlayed: prevGames + entryGames,
        isSeed: Boolean(prev.isSeed && entry.isSeed),
      });
    }
  }
  return Array.from(byKey.values()).sort(
    (a, b) =>
      getEffectiveWeeklyScore(b, currentWeekKey) - getEffectiveWeeklyScore(a, currentWeekKey) ||
      b.score - a.score ||
      a.timeSeconds - b.timeSeconds ||
      b.createdAt - a.createdAt
  );
}

export function aggregateLeaderboardAllModes(
  entries: LeaderboardEntry[],
  currentWeekKey: string = getCurrentWeekKey()
): LeaderboardEntry[] {
  const byPlayer = new Map<string, LeaderboardEntry>();
  for (const entry of entries) {
    const key = entry.nickname.trim().toLowerCase();
    const prev = byPlayer.get(key);
    const entryGames =
      typeof entry.gamesPlayed === 'number' && Number.isFinite(entry.gamesPlayed) && entry.gamesPlayed > 0
        ? Math.floor(entry.gamesPlayed)
        : 1;
    const entryWeekly = getEffectiveWeeklyScore(entry, currentWeekKey);
    if (!prev) {
      byPlayer.set(key, {
        ...entry,
        weeklyScore: entryWeekly,
        weekKey: currentWeekKey,
        gamesPlayed: entryGames,
      });
    } else {
      const prevGames = prev.gamesPlayed ?? 1;
      const prevWeekly = getEffectiveWeeklyScore(prev, currentWeekKey);
      const newer = entry.createdAt >= prev.createdAt ? entry : prev;
      byPlayer.set(key, {
        ...newer,
        playerId: newer.playerId ?? prev.playerId ?? entry.playerId,
        countryCode: newer.countryCode ?? prev.countryCode ?? entry.countryCode,
        score: prev.score + entry.score,
        weeklyScore: prevWeekly + entryWeekly,
        weekKey: currentWeekKey,
        timeSeconds: prev.timeSeconds + entry.timeSeconds,
        mistakes: prev.mistakes + entry.mistakes,
        gamesPlayed: prevGames + entryGames,
        isSeed: Boolean(prev.isSeed && entry.isSeed),
      });
    }
  }
  return Array.from(byPlayer.values()).sort(
    (a, b) =>
      getEffectiveWeeklyScore(b, currentWeekKey) - getEffectiveWeeklyScore(a, currentWeekKey) ||
      b.score - a.score ||
      a.timeSeconds - b.timeSeconds ||
      b.createdAt - a.createdAt
  );
}

export async function updatePlayerLeaderboardProfile(
  playerId: string,
  oldNickname: string,
  newNickname: string,
  countryCode: string
): Promise<LeaderboardEntry[]> {
  const list = await loadLeaderboard();
  const oldKey = oldNickname.trim().toLowerCase();
  const cleanNew = sanitizeNickname(newNickname);
  const cleanCountry = sanitizeCountryCode(countryCode);
  let changed = false;

  const updated = list.map((entry) => {
    const matchesPlayer =
      (entry.playerId && entry.playerId === playerId) ||
      entry.nickname.trim().toLowerCase() === oldKey;
    if (!matchesPlayer) return entry;
    if (
      entry.nickname !== cleanNew ||
      entry.countryCode !== cleanCountry ||
      entry.playerId !== playerId
    ) {
      changed = true;
      return {
        ...entry,
        playerId,
        nickname: cleanNew,
        countryCode: cleanCountry,
      };
    }
    return entry;
  });

  if (!changed) return list;
  const merged = mergeLeaderboardByVariant(updated).slice(0, 120);
  await saveState(KEY_LEADERBOARD, merged);
  return merged;
}

export async function syncCloudProfileToLocalLeaderboard(params: {
  playerId: string;
  nickname: string;
  countryCode: string;
  cloudTotalScore: number;
  cloudWeeklyScore: number;
  cloudGamesCleared: number;
  weekKey?: string;
}): Promise<LeaderboardEntry[]> {
  const list = await loadLeaderboard();
  const currentWeekKey = params.weekKey || getCurrentWeekKey();
  const cleanName = sanitizeNickname(params.nickname);
  const cleanCountry = sanitizeCountryCode(params.countryCode);
  const nameKey = cleanName.trim().toLowerCase();

  let changed = false;
  let localTotal = 0;
  let localWeekly = 0;

  const updated = list.map((entry) => {
    const matchesPlayer =
      (entry.playerId && entry.playerId === params.playerId) ||
      (!entry.playerId && entry.nickname.trim().toLowerCase() === nameKey);
    if (!matchesPlayer) return entry;
    localTotal += entry.score;
    localWeekly += getEffectiveWeeklyScore(entry, currentWeekKey);
    if (
      entry.nickname !== cleanName ||
      entry.countryCode !== cleanCountry ||
      entry.playerId !== params.playerId
    ) {
      changed = true;
      return {
        ...entry,
        playerId: params.playerId,
        nickname: cleanName,
        countryCode: cleanCountry,
      };
    }
    return entry;
  });

  const targetTotal = Math.max(0, Math.round(params.cloudTotalScore));
  const targetWeekly = Math.max(0, Math.round(params.cloudWeeklyScore));
  const deltaTotal = Math.max(0, targetTotal - localTotal);
  const deltaWeekly = Math.max(0, targetWeekly - localWeekly);

  if (deltaTotal > 0 || deltaWeekly > 0) {
    changed = true;
    const existingClassicIdx = updated.findIndex(
      (e) =>
        e.variant === 'classic' &&
        ((e.playerId && e.playerId === params.playerId) ||
          e.nickname.trim().toLowerCase() === nameKey)
    );
    if (existingClassicIdx >= 0) {
      const existing = updated[existingClassicIdx];
      const prevWeekly = getEffectiveWeeklyScore(existing, currentWeekKey);
      updated[existingClassicIdx] = {
        ...existing,
        playerId: params.playerId,
        nickname: cleanName,
        countryCode: cleanCountry,
        score: existing.score + deltaTotal,
        weeklyScore: prevWeekly + deltaWeekly,
        weekKey: currentWeekKey,
        gamesPlayed: Math.max(existing.gamesPlayed ?? 1, Math.max(1, params.cloudGamesCleared)),
        createdAt: Date.now(),
      };
    } else {
      updated.push({
        id: `sync-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        nickname: cleanName,
        playerId: params.playerId,
        countryCode: cleanCountry,
        variant: 'classic',
        size: 9,
        difficulty: 'medium',
        score: deltaTotal,
        weeklyScore: deltaWeekly,
        weekKey: currentWeekKey,
        timeSeconds: 0,
        mistakes: 0,
        gamesPlayed: Math.max(1, params.cloudGamesCleared),
        createdAt: Date.now(),
        isSeed: false,
      });
    }
  }

  if (!changed) return list;
  const merged = mergeLeaderboardByVariant(updated, currentWeekKey).slice(0, 120);
  await saveState(KEY_LEADERBOARD, merged);
  const topScore = merged.reduce((m, e) => Math.max(m, e.score), 0);
  await saveState(KEY_BEST_SCORE, topScore);
  return merged;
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
  weeklyVariantScore: number;
  gamesPlayed: number;
}

export async function addLeaderboardEntry(
  entry: Omit<LeaderboardEntry, 'id' | 'createdAt'>
): Promise<AddLeaderboardResult> {
  const list = await loadLeaderboard();
  const cleanName = sanitizeNickname(entry.nickname);
  const currentWeekKey = entry.weekKey || getCurrentWeekKey();
  const delta = Math.max(0, Math.round(entry.score));
  const fullEntry: LeaderboardEntry = {
    ...entry,
    nickname: cleanName,
    score: delta,
    weeklyScore: delta,
    weekKey: currentWeekKey,
    gamesPlayed: 1,
    id: `run-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    createdAt: Date.now(),
    isSeed: false,
  };

  const key = makeLeaderboardVariantKey(fullEntry);
  const existingIdx = list.findIndex((e) => makeLeaderboardVariantKey(e) === key);
  let totalVariantScore = fullEntry.score;
  let weeklyVariantScore = delta;
  let gamesPlayed = 1;

  if (existingIdx >= 0) {
    const existing = list[existingIdx];
    const prevWeekly = getEffectiveWeeklyScore(existing, currentWeekKey);
    totalVariantScore = existing.score + delta;
    weeklyVariantScore = prevWeekly + delta;
    gamesPlayed = (existing.gamesPlayed ?? 1) + 1;
    list[existingIdx] = {
      ...existing,
      nickname: cleanName,
      playerId: fullEntry.playerId ?? existing.playerId,
      countryCode: fullEntry.countryCode ?? existing.countryCode,
      size: fullEntry.size,
      difficulty: fullEntry.difficulty,
      score: totalVariantScore,
      weeklyScore: weeklyVariantScore,
      weekKey: currentWeekKey,
      timeSeconds: existing.timeSeconds + fullEntry.timeSeconds,
      mistakes: existing.mistakes + fullEntry.mistakes,
      gamesPlayed,
      createdAt: fullEntry.createdAt,
      isSeed: false,
    };
  } else {
    list.push(fullEntry);
  }

  const trimmed = mergeLeaderboardByVariant(list, currentWeekKey).slice(0, 120);
  await saveState(KEY_LEADERBOARD, trimmed);
  const topScore = trimmed.reduce((m, e) => Math.max(m, e.score), 0);
  await saveState(KEY_BEST_SCORE, topScore);
  return { entries: trimmed, totalVariantScore, weeklyVariantScore, gamesPlayed };
}

export async function loadBestScore(): Promise<number> {
  const list = await loadLeaderboard();
  return list.reduce((m, e) => Math.max(m, e.score), 0);
}

export function computeModeBonus(variant: VariantId, size: GridSize): number {
  const variantCfg = getVariantConfig(variant);
  const sizeCfg = getGridSizeConfig(size);
  if (variantCfg.supportsSizes) {
    return sizeCfg.bonusPoints;
  }
  return variantCfg.bonusPoints;
}

export function computeLiveScore(params: {
  variant: VariantId;
  size: GridSize;
  difficulty: DifficultyId;
  filledCount: number;
  totalBlanks: number;
}): number {
  if (params.totalBlanks <= 0 || params.filledCount <= 0) return 0;
  const diffCfg = getDifficultyConfig(params.difficulty);
  const puzzleBase = diffCfg.basePoints + computeModeBonus(params.variant, params.size);
  const progress = Math.min(1, Math.max(0, params.filledCount / params.totalBlanks));
  return Math.round(puzzleBase * progress);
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
  const diffCfg = getDifficultyConfig(params.difficulty);
  const basePoints = diffCfg.basePoints;
  const modeBonus = computeModeBonus(params.variant, params.size);
  const puzzleBaseScore = basePoints + modeBonus;

  return {
    basePoints,
    modeBonus,
    puzzleBaseScore,
    perfectBonus: 0,
    isPerfect: params.mistakes === 0 && params.hintsUsed === 0,
    streakCount: 0,
    streakBonus: 0,
    dailyFirstWinBonus: 0,
    isDailyFirstWin: false,
    achievementBonus: 0,
    newlyUnlockedAchievements: [],
    totalScore: puzzleBaseScore,
  };
}

// ============================================================================
// Mid-game Auto-Save & Multi-Mode Resume ("断点续玩")
// Keyed by `${variant}_${size}_${difficulty}` (e.g. `classic_9_easy`)
// ============================================================================

const LOCAL_SAVE_PREFIX = 'sudoku_save_';
const LOCAL_SAVE_INDEX_KEY = 'sudoku_save_index_v1';
const KEY_SAVE_INDEX = 'sudoku_save_index_v1';
const MAX_HISTORY_SAVED = 200;

export function makeSaveModeKey(
  variant: VariantId,
  size: GridSize,
  difficulty: DifficultyId
): string {
  const vCfg = getVariantConfig(variant);
  const effectiveSize = vCfg.supportsSizes ? size : vCfg.defaultSize;
  return `${variant}_${effectiveSize}_${difficulty}`;
}

export function makeDailySaveModeKey(dateStr: string): string {
  return `daily_${dateStr}`;
}

function isValidNumberGrid(raw: unknown, rows: number, cols: number): raw is number[][] {
  if (!Array.isArray(raw) || raw.length !== rows) return false;
  for (let r = 0; r < rows; r++) {
    const row = raw[r];
    if (!Array.isArray(row) || row.length !== cols) return false;
    for (let c = 0; c < cols; c++) {
      if (typeof row[c] !== 'number' || !Number.isFinite(row[c])) return false;
    }
  }
  return true;
}

function sanitizeNotesGrid(
  raw: unknown,
  rows: number,
  cols: number,
  maxDigit: number
): number[][][] {
  const out: number[][][] = [];
  for (let r = 0; r < rows; r++) {
    const rowOut: number[][] = [];
    const rawRow = Array.isArray(raw) && Array.isArray(raw[r]) ? (raw[r] as unknown[]) : [];
    for (let c = 0; c < cols; c++) {
      const cell = rawRow[c];
      if (Array.isArray(cell)) {
        const cleanCell: number[] = [];
        for (const n of cell) {
          if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= maxDigit) {
            if (!cleanCell.includes(n)) cleanCell.push(n);
          }
        }
        rowOut.push(cleanCell);
      } else {
        rowOut.push([]);
      }
    }
    out.push(rowOut);
  }
  return out;
}

function sanitizeWrongMask(
  raw: unknown,
  board: number[][],
  solution: number[][],
  rows: number,
  cols: number
): boolean[][] {
  const out: boolean[][] = [];
  for (let r = 0; r < rows; r++) {
    const rowOut: boolean[] = [];
    const rawRow = Array.isArray(raw) && Array.isArray(raw[r]) ? (raw[r] as unknown[]) : null;
    for (let c = 0; c < cols; c++) {
      if (rawRow && typeof rawRow[c] === 'boolean') {
        rowOut.push(rawRow[c] as boolean);
      } else {
        const v = board[r][c];
        rowOut.push(v > 0 && v !== solution[r][c]);
      }
    }
    out.push(rowOut);
  }
  return out;
}

function sanitizeHistory(raw: unknown, rows: number, cols: number): MoveRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: MoveRecord[] = [];
  const slice = raw.slice(-MAX_HISTORY_SAVED);
  for (const item of slice) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.row !== 'number' ||
      typeof rec.col !== 'number' ||
      rec.row < 0 ||
      rec.row >= rows ||
      rec.col < 0 ||
      rec.col >= cols ||
      typeof rec.prevValue !== 'number' ||
      typeof rec.newValue !== 'number'
    ) {
      continue;
    }
    const prevNotes = Array.isArray(rec.prevNotes)
      ? rec.prevNotes.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
      : [];
    const newNotes = Array.isArray(rec.newNotes)
      ? rec.newNotes.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
      : [];
    const clearedPeerNotes: Array<{ row: number; col: number; digit: number }> = [];
    if (Array.isArray(rec.clearedPeerNotes)) {
      for (const p of rec.clearedPeerNotes) {
        if (
          p &&
          typeof p === 'object' &&
          typeof (p as Record<string, unknown>).row === 'number' &&
          typeof (p as Record<string, unknown>).col === 'number' &&
          typeof (p as Record<string, unknown>).digit === 'number'
        ) {
          const pr = (p as { row: number; col: number; digit: number }).row;
          const pc = (p as { row: number; col: number; digit: number }).col;
          const pd = (p as { row: number; col: number; digit: number }).digit;
          if (pr >= 0 && pr < rows && pc >= 0 && pc < cols) {
            clearedPeerNotes.push({ row: pr, col: pc, digit: pd });
          }
        }
      }
    }
    out.push({
      row: Math.floor(rec.row),
      col: Math.floor(rec.col),
      prevValue: Math.floor(rec.prevValue),
      prevNotes,
      newValue: Math.floor(rec.newValue),
      newNotes,
      wasCorrect: Boolean(rec.wasCorrect),
      clearedPeerNotes,
    });
  }
  return out;
}

export function sanitizeSavedGame(raw: unknown): SavedGameState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.variant !== 'string' || !VALID_VARIANT_IDS.has(obj.variant)) return null;
  if (typeof obj.difficulty !== 'string' || !VALID_DIFFICULTY_IDS.has(obj.difficulty)) return null;
  const variant = obj.variant as VariantId;
  const difficulty = obj.difficulty as DifficultyId;
  const vCfg = getVariantConfig(variant);
  const size: GridSize =
    vCfg.supportsSizes && typeof obj.size === 'number' && VALID_GRID_SIZES.has(obj.size)
      ? (obj.size as GridSize)
      : vCfg.defaultSize;

  const rawPuzzle = obj.puzzle;
  if (!rawPuzzle || typeof rawPuzzle !== 'object' || Array.isArray(rawPuzzle)) return null;
  const p = rawPuzzle as Partial<PuzzleData>;
  const rows = typeof p.rows === 'number' && Number.isInteger(p.rows) && p.rows >= 4 && p.rows <= 25 ? p.rows : 0;
  const cols = typeof p.cols === 'number' && Number.isInteger(p.cols) && p.cols >= 4 && p.cols <= 25 ? p.cols : 0;
  if (rows === 0 || cols === 0) return null;

  if (!isValidNumberGrid(p.solution, rows, cols)) return null;
  if (!isValidNumberGrid(p.givens, rows, cols)) return null;
  if (!isValidNumberGrid(obj.board, rows, cols)) return null;

  const maxDigit =
    typeof p.maxDigit === 'number' && Number.isInteger(p.maxDigit) && p.maxDigit >= 4 && p.maxDigit <= 16
      ? p.maxDigit
      : size;
  const boxRows =
    typeof p.boxRows === 'number' && Number.isInteger(p.boxRows) && p.boxRows >= 1 ? p.boxRows : 3;
  const boxCols =
    typeof p.boxCols === 'number' && Number.isInteger(p.boxCols) && p.boxCols >= 1 ? p.boxCols : 3;
  const totalBlanks =
    typeof p.totalBlanks === 'number' && Number.isFinite(p.totalBlanks) && p.totalBlanks > 0
      ? Math.floor(p.totalBlanks)
      : Math.max(1, rows * cols);

  const stage =
    typeof p.stage === 'number' && Number.isFinite(p.stage) && p.stage >= 1
      ? Math.floor(p.stage)
      : typeof obj.stage === 'number' && Number.isFinite(obj.stage) && obj.stage >= 1
        ? Math.floor(obj.stage)
        : 1;

  const rawDailyDate =
    typeof obj.dailyDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dailyDate)
      ? obj.dailyDate
      : typeof p.dailyDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.dailyDate)
        ? p.dailyDate
        : undefined;

  const puzzle: PuzzleData = {
    ...(p as PuzzleData),
    variant,
    size,
    rows,
    cols,
    maxDigit,
    boxRows,
    boxCols,
    difficulty,
    solution: p.solution.map((r) => r.slice()),
    givens: p.givens.map((r) => r.slice()),
    totalBlanks,
    stage,
    difficultyRating:
      typeof p.difficultyRating === 'number' && Number.isFinite(p.difficultyRating)
        ? p.difficultyRating
        : 0,
    ...(rawDailyDate ? { dailyDate: rawDailyDate } : {}),
  };

  const board = obj.board.map((r) => r.slice());
  const notes = sanitizeNotesGrid(obj.notes, rows, cols, maxDigit);
  const wrongMask = sanitizeWrongMask(obj.wrongMask, board, puzzle.solution, rows, cols);
  const history = sanitizeHistory(obj.history, rows, cols);

  // Recompute filledCount accurately from board/givens/solution
  let filledCount = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (puzzle.activeMask && !puzzle.activeMask[r]?.[c]) continue;
      if (
        puzzle.givens[r][c] === 0 &&
        board[r][c] === puzzle.solution[r][c] &&
        !wrongMask[r][c]
      ) {
        filledCount++;
      }
    }
  }

  // If already completely solved, do not treat as an unfinished save
  if (filledCount >= totalBlanks) return null;

  const defaultMaxMistakes = variant === 'samurai' ? 5 : 3;
  const defaultHints = variant === 'samurai' ? 5 : 3;

  const mistakes =
    typeof obj.mistakes === 'number' && Number.isFinite(obj.mistakes) && obj.mistakes >= 0
      ? Math.floor(obj.mistakes)
      : 0;
  const maxMistakes =
    typeof obj.maxMistakes === 'number' &&
    Number.isFinite(obj.maxMistakes) &&
    obj.maxMistakes >= defaultMaxMistakes
      ? Math.floor(obj.maxMistakes)
      : defaultMaxMistakes;
  if (mistakes >= maxMistakes) return null;

  const elapsedSeconds =
    typeof obj.elapsedSeconds === 'number' &&
    Number.isFinite(obj.elapsedSeconds) &&
    obj.elapsedSeconds >= 0
      ? obj.elapsedSeconds
      : 0;
  const hintsLeft =
    typeof obj.hintsLeft === 'number' && Number.isFinite(obj.hintsLeft) && obj.hintsLeft >= 0
      ? Math.floor(obj.hintsLeft)
      : defaultHints;
  const hintsUsed =
    typeof obj.hintsUsed === 'number' && Number.isFinite(obj.hintsUsed) && obj.hintsUsed >= 0
      ? Math.floor(obj.hintsUsed)
      : 0;
  const selectedRow =
    typeof obj.selectedRow === 'number' &&
    Number.isInteger(obj.selectedRow) &&
    obj.selectedRow >= 0 &&
    obj.selectedRow < rows
      ? obj.selectedRow
      : 0;
  const selectedCol =
    typeof obj.selectedCol === 'number' &&
    Number.isInteger(obj.selectedCol) &&
    obj.selectedCol >= 0 &&
    obj.selectedCol < cols
      ? obj.selectedCol
      : 0;
  const completedUnits = Array.isArray(obj.completedUnits)
    ? obj.completedUnits.filter((u): u is string => typeof u === 'string')
    : [];
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
      ? obj.updatedAt
      : Date.now();
  const progressPercent = Math.min(
    99,
    Math.max(0, Math.round((filledCount / Math.max(1, totalBlanks)) * 100))
  );
  const modeKey = rawDailyDate
    ? makeDailySaveModeKey(rawDailyDate)
    : makeSaveModeKey(variant, size, difficulty);

  return {
    version: 1,
    modeKey,
    ...(rawDailyDate ? { dailyDate: rawDailyDate } : {}),
    variant,
    size,
    difficulty,
    stage,
    puzzle,
    board,
    notes,
    wrongMask,
    history,
    elapsedSeconds,
    mistakes,
    maxMistakes,
    hintsLeft,
    hintsUsed,
    selectedRow,
    selectedCol,
    completedUnits,
    filledCount,
    totalBlanks,
    progressPercent,
    updatedAt,
  };
}

function readLocalSaveIndex(): string[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_SAVE_INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((k): k is string => typeof k === 'string' && k.length > 0);
    }
  } catch {
    // Ignore storage errors
  }
  return [];
}

function writeLocalSaveIndex(keys: string[]): void {
  const unique = Array.from(new Set(keys));
  try {
    window.localStorage.setItem(LOCAL_SAVE_INDEX_KEY, JSON.stringify(unique));
  } catch {
    // Ignore storage errors
  }
}

export function readLocalSavedGame(modeKey: string): SavedGameState | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_SAVE_PREFIX + modeKey);
    if (!raw) return null;
    return sanitizeSavedGame(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

export function readAllLocalSavedGames(): SavedGameState[] {
  const foundKeys = new Set<string>(readLocalSaveIndex());
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(LOCAL_SAVE_PREFIX) && k !== LOCAL_SAVE_INDEX_KEY) {
        foundKeys.add(k.slice(LOCAL_SAVE_PREFIX.length));
      }
    }
  } catch {
    // Ignore storage errors
  }

  const saves: SavedGameState[] = [];
  const validKeys: string[] = [];
  for (const modeKey of foundKeys) {
    const save = readLocalSavedGame(modeKey);
    if (save) {
      saves.push(save);
      validKeys.push(save.modeKey);
    }
  }
  if (validKeys.length !== foundKeys.size) {
    writeLocalSaveIndex(validKeys);
  }
  return saves.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function writeLocalSavedGame(save: SavedGameState): void {
  const trimmed: SavedGameState = {
    ...save,
    history: save.history.slice(-MAX_HISTORY_SAVED),
  };
  const storageKey = LOCAL_SAVE_PREFIX + trimmed.modeKey;
  const index = readLocalSaveIndex();
  if (!index.includes(trimmed.modeKey)) {
    index.push(trimmed.modeKey);
  }
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(trimmed));
    writeLocalSaveIndex(index);
  } catch {
    // Ignore storage quota or sandbox errors
  }
  void saveState(storageKey, trimmed);
  void saveState(KEY_SAVE_INDEX, index);
}

export function deleteLocalSavedGame(modeKey: string): void {
  const storageKey = LOCAL_SAVE_PREFIX + modeKey;
  const index = readLocalSaveIndex().filter((k) => k !== modeKey);
  try {
    window.localStorage.removeItem(storageKey);
    writeLocalSaveIndex(index);
  } catch {
    // Ignore storage errors
  }
  void deleteState(storageKey);
  void saveState(KEY_SAVE_INDEX, index);
}

export async function loadAllSavedGames(): Promise<SavedGameState[]> {
  const byKey = new Map<string, SavedGameState>();
  for (const local of readAllLocalSavedGames()) {
    byKey.set(local.modeKey, local);
  }

  try {
    const remoteIndex = await loadState<string[] | null>(KEY_SAVE_INDEX, null);
    if (Array.isArray(remoteIndex) && remoteIndex.length > 0) {
      const uniqueKeys = Array.from(
        new Set(remoteIndex.filter((k): k is string => typeof k === 'string' && k.length > 0))
      ).slice(0, 32);
      const loaded = await Promise.all(
        uniqueKeys.map((k) => loadState<unknown>(LOCAL_SAVE_PREFIX + k, null))
      );
      for (const raw of loaded) {
        const clean = sanitizeSavedGame(raw);
        if (!clean) continue;
        const existing = byKey.get(clean.modeKey);
        if (!existing || clean.updatedAt > existing.updatedAt) {
          byKey.set(clean.modeKey, clean);
          try {
            window.localStorage.setItem(
              LOCAL_SAVE_PREFIX + clean.modeKey,
              JSON.stringify(clean)
            );
          } catch {
            // Ignore local cache write errors
          }
        }
      }
      writeLocalSaveIndex(Array.from(byKey.keys()));
    }
  } catch {
    // Fall back cleanly to local saves
  }

  return Array.from(byKey.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

// ============================================================================
// Daily Challenge Completions
// ============================================================================

const KEY_DAILY_COMPLETIONS = 'sudoku_daily_completions_v1';
const LOCAL_DAILY_COMPLETIONS_KEY = 'sudoku_daily_completions_v1';
const MAX_DAILY_RECORDS = 60;

export type DailyCompletionsMap = Record<string, DailyCompletionRecord>;

function sanitizeDailyCompletionRecord(
  dateKey: string,
  raw: unknown
): DailyCompletionRecord | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const variant =
    typeof obj.variant === 'string' && VALID_VARIANT_IDS.has(obj.variant)
      ? (obj.variant as VariantId)
      : 'classic';
  const difficulty =
    typeof obj.difficulty === 'string' && VALID_DIFFICULTY_IDS.has(obj.difficulty)
      ? (obj.difficulty as DifficultyId)
      : 'medium';
  const bestTimeSeconds =
    typeof obj.bestTimeSeconds === 'number' &&
    Number.isFinite(obj.bestTimeSeconds) &&
    obj.bestTimeSeconds > 0
      ? Math.max(1, Math.round(obj.bestTimeSeconds))
      : 1;
  const mistakes =
    typeof obj.mistakes === 'number' && Number.isFinite(obj.mistakes) && obj.mistakes >= 0
      ? Math.floor(obj.mistakes)
      : 0;
  const hintsUsed =
    typeof obj.hintsUsed === 'number' && Number.isFinite(obj.hintsUsed) && obj.hintsUsed >= 0
      ? Math.floor(obj.hintsUsed)
      : 0;
  const completedAt =
    typeof obj.completedAt === 'number' && Number.isFinite(obj.completedAt) && obj.completedAt > 0
      ? obj.completedAt
      : Date.now();
  return {
    date: dateKey,
    variant,
    difficulty,
    bestTimeSeconds,
    mistakes,
    hintsUsed,
    completedAt,
  };
}

function sanitizeDailyCompletionsMap(raw: unknown): DailyCompletionsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: Array<[string, DailyCompletionRecord]> = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const clean = sanitizeDailyCompletionRecord(k, v);
    if (clean) entries.push([k, clean]);
  }
  entries.sort((a, b) => b[0].localeCompare(a[0]));
  const out: DailyCompletionsMap = {};
  for (const [k, v] of entries.slice(0, MAX_DAILY_RECORDS)) {
    out[k] = v;
  }
  return out;
}

export function readCachedDailyCompletions(): DailyCompletionsMap {
  try {
    const raw = window.localStorage.getItem(LOCAL_DAILY_COMPLETIONS_KEY);
    if (!raw) return {};
    return sanitizeDailyCompletionsMap(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

export function writeCachedDailyCompletions(map: DailyCompletionsMap): void {
  try {
    window.localStorage.setItem(LOCAL_DAILY_COMPLETIONS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export async function loadDailyCompletions(): Promise<DailyCompletionsMap> {
  const local = readCachedDailyCompletions();
  const remote = sanitizeDailyCompletionsMap(
    await loadState<unknown>(KEY_DAILY_COMPLETIONS, null)
  );
  const merged: DailyCompletionsMap = { ...local };
  for (const [date, rec] of Object.entries(remote)) {
    const prev = merged[date];
    if (!prev || rec.bestTimeSeconds < prev.bestTimeSeconds) {
      merged[date] = rec;
    }
  }
  const clean = sanitizeDailyCompletionsMap(merged);
  writeCachedDailyCompletions(clean);
  return clean;
}

export async function saveDailyCompletion(
  current: DailyCompletionsMap,
  record: DailyCompletionRecord
): Promise<{ completions: DailyCompletionsMap; isNewBest: boolean; isFirstClearToday: boolean }> {
  const prev = current[record.date];
  const isFirstClearToday = !prev;
  const isNewBest = !prev || record.bestTimeSeconds < prev.bestTimeSeconds;
  const nextRecord: DailyCompletionRecord = prev
    ? {
        ...prev,
        bestTimeSeconds: Math.min(prev.bestTimeSeconds, record.bestTimeSeconds),
        mistakes: record.bestTimeSeconds < prev.bestTimeSeconds ? record.mistakes : prev.mistakes,
        hintsUsed: record.bestTimeSeconds < prev.bestTimeSeconds ? record.hintsUsed : prev.hintsUsed,
        completedAt: Math.max(prev.completedAt, record.completedAt),
      }
    : record;

  const nextMap = sanitizeDailyCompletionsMap({
    ...current,
    [record.date]: nextRecord,
  });
  writeCachedDailyCompletions(nextMap);
  void saveState(KEY_DAILY_COMPLETIONS, nextMap);
  return { completions: nextMap, isNewBest, isFirstClearToday };
}
