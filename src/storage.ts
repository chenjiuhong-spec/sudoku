import { loadState, saveState } from '@pillowfort/web-kit/platform';
import {
  COUNTRIES,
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
const MAX_NICKNAME_LEN = 20;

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

export function generateCuteDefaultNickname(lang?: Language): string {
  const activeLang = lang ?? readCachedLanguage();
  const adjectives = activeLang === 'zh' ? CUTE_ADJECTIVES_ZH : CUTE_ADJECTIVES_EN;
  const nouns = activeLang === 'zh' ? CUTE_NOUNS_ZH : CUTE_NOUNS_EN;
  const adj = adjectives[randomUint32() % adjectives.length];
  const noun = nouns[randomUint32() % nouns.length];
  const num = String(1000 + (randomUint32() % 9000));
  return `${adj}${noun}#${num}`;
}

export function getOrCreateDefaultNickname(lang?: Language): string {
  if (memoryDeviceDefaultName) {
    return memoryDeviceDefaultName;
  }
  try {
    const stored = window.localStorage.getItem(LOCAL_DEVICE_DEFAULT_NAME_KEY);
    if (typeof stored === 'string' && stored.trim()) {
      const clean = stored.replace(/[^\p{L}\p{N} _#-]/gu, '').trim().slice(0, MAX_NICKNAME_LEN);
      if (clean && clean.toUpperCase() !== LEGACY_DEFAULT_NAME) {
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

function isLegacyDefaultName(name: string): boolean {
  return name.trim().toUpperCase() === LEGACY_DEFAULT_NAME;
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

export async function loadNickname(lang?: Language): Promise<string> {
  const cached = readCachedNickname(lang);
  const raw = await loadState<string | null>(KEY_NICKNAME, null);
  if (typeof raw === 'string' && raw.trim() && !isLegacyDefaultName(raw)) {
    const clean = sanitizeNickname(raw, lang);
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
  'Asia/Macau': 'CN',
  'Asia/Macao': 'CN',
  PRC: 'CN',
  // Hong Kong & Taiwan
  'Asia/Hong_Kong': 'HK',
  Hongkong: 'HK',
  'Asia/Taipei': 'TW',
  ROC: 'TW',
  // Japan & South Korea
  'Asia/Tokyo': 'JP',
  Japan: 'JP',
  'Asia/Seoul': 'KR',
  ROK: 'KR',
  // Singapore, Malaysia, India
  'Asia/Singapore': 'SG',
  Singapore: 'SG',
  'Asia/Kuala_Lumpur': 'MY',
  'Asia/Kuching': 'MY',
  'Asia/Kolkata': 'IN',
  'Asia/Calcutta': 'IN',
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
  // Australia
  'Antarctica/Macquarie': 'AU',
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
        playerId: newer.playerId ?? prev.playerId ?? entry.playerId,
        countryCode: newer.countryCode ?? prev.countryCode ?? entry.countryCode,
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

export function aggregateLeaderboardAllModes(
  entries: LeaderboardEntry[]
): LeaderboardEntry[] {
  const byPlayer = new Map<string, LeaderboardEntry>();
  for (const entry of entries) {
    const key = entry.nickname.trim().toLowerCase();
    const prev = byPlayer.get(key);
    const entryGames =
      typeof entry.gamesPlayed === 'number' && Number.isFinite(entry.gamesPlayed) && entry.gamesPlayed > 0
        ? Math.floor(entry.gamesPlayed)
        : 1;
    if (!prev) {
      byPlayer.set(key, {
        ...entry,
        gamesPlayed: entryGames,
      });
    } else {
      const prevGames = prev.gamesPlayed ?? 1;
      const newer = entry.createdAt >= prev.createdAt ? entry : prev;
      byPlayer.set(key, {
        ...newer,
        playerId: newer.playerId ?? prev.playerId ?? entry.playerId,
        countryCode: newer.countryCode ?? prev.countryCode ?? entry.countryCode,
        score: prev.score + entry.score,
        timeSeconds: prev.timeSeconds + entry.timeSeconds,
        mistakes: prev.mistakes + entry.mistakes,
        gamesPlayed: prevGames + entryGames,
        isSeed: Boolean(prev.isSeed && entry.isSeed),
      });
    }
  }
  return Array.from(byPlayer.values()).sort(
    (a, b) => b.score - a.score || a.timeSeconds - b.timeSeconds || b.createdAt - a.createdAt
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
      playerId: fullEntry.playerId ?? existing.playerId,
      countryCode: fullEntry.countryCode ?? existing.countryCode,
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
