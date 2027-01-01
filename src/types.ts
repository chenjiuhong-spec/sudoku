export type Language =
  | 'en'
  | 'zh-CN'
  | 'zh-TW'
  | 'ja'
  | 'ko'
  | 'es'
  | 'fr'
  | 'de'
  | 'pt'
  | 'it'
  | 'ru'
  | 'id'
  | 'th'
  | 'vi'
  | 'ar'
  | 'hi'
  | 'tr'
  | 'nl'
  | 'pl'
  | 'uk';

export interface LanguageOption {
  code: Language;
  htmlLang: string;
  shortLabel: string;
  nativeName: string;
}

export const LANGUAGE_OPTIONS: readonly LanguageOption[] = [
  { code: 'en', htmlLang: 'en', shortLabel: 'EN', nativeName: 'English' },
  { code: 'zh-CN', htmlLang: 'zh-CN', shortLabel: '简中', nativeName: '简体中文' },
  { code: 'zh-TW', htmlLang: 'zh-TW', shortLabel: '繁中', nativeName: '繁體中文' },
  { code: 'ja', htmlLang: 'ja', shortLabel: '日本語', nativeName: '日本語' },
  { code: 'ko', htmlLang: 'ko', shortLabel: '한국어', nativeName: '한국어' },
  { code: 'es', htmlLang: 'es', shortLabel: 'ES', nativeName: 'Español' },
  { code: 'fr', htmlLang: 'fr', shortLabel: 'FR', nativeName: 'Français' },
  { code: 'de', htmlLang: 'de', shortLabel: 'DE', nativeName: 'Deutsch' },
  { code: 'pt', htmlLang: 'pt', shortLabel: 'PT', nativeName: 'Português' },
  { code: 'it', htmlLang: 'it', shortLabel: 'IT', nativeName: 'Italiano' },
  { code: 'ru', htmlLang: 'ru', shortLabel: 'RU', nativeName: 'Русский' },
  { code: 'id', htmlLang: 'id', shortLabel: 'ID', nativeName: 'Bahasa Indonesia' },
  { code: 'th', htmlLang: 'th', shortLabel: 'ไทย', nativeName: 'ไทย' },
  { code: 'vi', htmlLang: 'vi', shortLabel: 'VI', nativeName: 'Tiếng Việt' },
  { code: 'ar', htmlLang: 'ar', shortLabel: 'AR', nativeName: 'العربية' },
  { code: 'hi', htmlLang: 'hi', shortLabel: 'HI', nativeName: 'हिन्दी' },
  { code: 'tr', htmlLang: 'tr', shortLabel: 'TR', nativeName: 'Türkçe' },
  { code: 'nl', htmlLang: 'nl', shortLabel: 'NL', nativeName: 'Nederlands' },
  { code: 'pl', htmlLang: 'pl', shortLabel: 'PL', nativeName: 'Polski' },
  { code: 'uk', htmlLang: 'uk', shortLabel: 'UK', nativeName: 'Українська' },
] as const;

const VALID_LANGUAGE_CODES = new Set<string>(LANGUAGE_OPTIONS.map((o) => o.code));

export function isValidLanguage(val: unknown): val is Language {
  return typeof val === 'string' && VALID_LANGUAGE_CODES.has(val);
}

export function normalizeLanguage(val: unknown): Language | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (VALID_LANGUAGE_CODES.has(trimmed)) {
    return trimmed as Language;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'zh' || lower === 'zh-cn' || lower === 'zh-hans' || lower === 'zh-sg') {
    return 'zh-CN';
  }
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-mo' || lower === 'zh-hant') {
    return 'zh-TW';
  }
  if (VALID_LANGUAGE_CODES.has(lower)) {
    return lower as Language;
  }
  const base = lower.split(/[-_]/)[0];
  if (base && VALID_LANGUAGE_CODES.has(base)) {
    return base as Language;
  }
  return null;
}

export function getLanguageOption(lang: Language): LanguageOption {
  const normalized = normalizeLanguage(lang) ?? 'en';
  return LANGUAGE_OPTIONS.find((o) => o.code === normalized) ?? LANGUAGE_OPTIONS[0];
}

export type VariantId =
  | 'classic'
  | 'killer'
  | 'jigsaw'
  | 'consecutive'
  | 'nonconsecutive'
  | 'window'
  | 'skyscraper'
  | 'arrow'
  | 'diagonal'
  | 'oddeven'
  | 'samurai'
  | 'cubenet';

export type GridSize = 4 | 6 | 9 | 12 | 16;
export type DifficultyId = 'easy' | 'medium' | 'hard' | 'expert';
export type ScreenId =
  | 'title'
  | 'size'
  | 'difficulty'
  | 'playing'
  | 'gameover'
  | 'leaderboard';

export interface VariantConfig {
  id: VariantId;
  name: string;
  shortName: string;
  tagline: string;
  ruleSummary: string;
  supportsSizes: boolean;
  defaultSize: GridSize;
  scoreMultiplier: number;
  bonusPoints: number;
}

export interface GridSizeConfig {
  size: GridSize;
  label: string;
  boxRows: number;
  boxCols: number;
  symbolsDesc: string;
  scoreMultiplier: number;
  bonusPoints: number;
  parSeconds: Record<DifficultyId, number>;
}

export interface DifficultyConfig {
  id: DifficultyId;
  name: string;
  multiplier: number;
  basePoints: number;
  tagline: string;
  clueRatio: number;
}

export interface KillerCage {
  id: number;
  cells: Array<[number, number]>;
  sum: number;
  anchor: [number, number];
}

export interface ArrowClue {
  bulb: [number, number];
  shaft: Array<[number, number]>;
}

export interface SkyscraperClues {
  top: number[];
  bottom: number[];
  left: number[];
  right: number[];
}

export interface PuzzleData {
  variant: VariantId;
  /** Primary symbol size / nominal size (e.g. 9 for 9x9, Samurai, CubeNet; 6 for Skyscraper) */
  size: GridSize;
  /** Actual grid dimensions (rows x cols). Equals size x size for standard boards; 21x21 for Samurai; 9x12 for CubeNet */
  rows: number;
  cols: number;
  /** Highest digit (1..maxDigit) */
  maxDigit: number;
  boxRows: number;
  boxCols: number;
  difficulty: DifficultyId;
  solution: number[][];
  givens: number[][];
  /** Optional mask of playable cells for non-rectangular boards (Samurai, CubeNet) */
  activeMask?: boolean[][];
  /** For odd-even variant: 0 = unmarked, 1 = odd (circle), 2 = even (square) */
  oddEvenMap?: number[][];
  /** For killer variant */
  cages?: KillerCage[];
  /** For jigsaw variant: region id 0..8 per cell */
  regionMap?: number[][];
  /** For consecutive variant: horizontal markers between (r,c) and (r,c+1) */
  consecutiveH?: boolean[][];
  /** For consecutive variant: vertical markers between (r,c) and (r+1,c) */
  consecutiveV?: boolean[][];
  /** For skyscraper variant: outer visibility clues (0 = hidden) */
  skyscrapers?: SkyscraperClues;
  /** For arrow variant */
  arrows?: ArrowClue[];
  totalBlanks: number;
  /** 1-indexed progressive puzzle stage within this (variant, size, difficulty) */
  stage: number;
  /** Estimated logical deduction difficulty rating */
  difficultyRating: number;
  /** UTC YYYY-MM-DD date string when this puzzle is a Daily Challenge */
  dailyDate?: string;
}

export interface MoveRecord {
  row: number;
  col: number;
  prevValue: number;
  prevNotes: number[];
  newValue: number;
  newNotes: number[];
  wasCorrect: boolean;
  /** Notes cleared from peer cells when a correct digit was placed */
  clearedPeerNotes: Array<{ row: number; col: number; digit: number }>;
}

export interface CountryOption {
  code: string;
  flag: string;
  nameEn: string;
  nameZh: string;
}

export const COUNTRIES: CountryOption[] = [
  // Featured / popular Sudoku regions & all 20 language-matched countries first
  { code: 'CN', flag: '🇨🇳', nameEn: 'China', nameZh: '中国' },
  { code: 'US', flag: '🇺🇸', nameEn: 'United States', nameZh: '美国' },
  { code: 'JP', flag: '🇯🇵', nameEn: 'Japan', nameZh: '日本' },
  { code: 'KR', flag: '🇰🇷', nameEn: 'South Korea', nameZh: '韩国' },
  { code: 'GB', flag: '🇬🇧', nameEn: 'United Kingdom', nameZh: '英国' },
  { code: 'CA', flag: '🇨🇦', nameEn: 'Canada', nameZh: '加拿大' },
  { code: 'AU', flag: '🇦🇺', nameEn: 'Australia', nameZh: '澳大利亚' },
  { code: 'DE', flag: '🇩🇪', nameEn: 'Germany', nameZh: '德国' },
  { code: 'FR', flag: '🇫🇷', nameEn: 'France', nameZh: '法国' },
  { code: 'SG', flag: '🇸🇬', nameEn: 'Singapore', nameZh: '新加坡' },
  { code: 'HK', flag: '🇭🇰', nameEn: 'Hong Kong', nameZh: '中国香港' },
  { code: 'TW', flag: '🇹🇼', nameEn: 'Taiwan', nameZh: '中国台湾' },
  { code: 'MY', flag: '🇲🇾', nameEn: 'Malaysia', nameZh: '马来西亚' },
  { code: 'ES', flag: '🇪🇸', nameEn: 'Spain', nameZh: '西班牙' },
  { code: 'IT', flag: '🇮🇹', nameEn: 'Italy', nameZh: '意大利' },
  { code: 'PT', flag: '🇵🇹', nameEn: 'Portugal', nameZh: '葡萄牙' },
  { code: 'BR', flag: '🇧🇷', nameEn: 'Brazil', nameZh: '巴西' },
  { code: 'RU', flag: '🇷🇺', nameEn: 'Russia', nameZh: '俄罗斯' },
  { code: 'ID', flag: '🇮🇩', nameEn: 'Indonesia', nameZh: '印度尼西亚' },
  { code: 'TH', flag: '🇹🇭', nameEn: 'Thailand', nameZh: '泰国' },
  { code: 'VN', flag: '🇻🇳', nameEn: 'Vietnam', nameZh: '越南' },
  { code: 'SA', flag: '🇸🇦', nameEn: 'Saudi Arabia', nameZh: '沙特阿拉伯' },
  { code: 'IN', flag: '🇮🇳', nameEn: 'India', nameZh: '印度' },
  { code: 'TR', flag: '🇹🇷', nameEn: 'Türkiye', nameZh: '土耳其' },
  { code: 'NL', flag: '🇳🇱', nameEn: 'Netherlands', nameZh: '荷兰' },
  { code: 'PL', flag: '🇵🇱', nameEn: 'Poland', nameZh: '波兰' },
  { code: 'UA', flag: '🇺🇦', nameEn: 'Ukraine', nameZh: '乌克兰' },
  { code: 'SE', flag: '🇸🇪', nameEn: 'Sweden', nameZh: '瑞典' },
  // All other countries and regions (A–Z)
  { code: 'AF', flag: '🇦🇫', nameEn: 'Afghanistan', nameZh: '阿富汗' },
  { code: 'AL', flag: '🇦🇱', nameEn: 'Albania', nameZh: '阿尔巴尼亚' },
  { code: 'DZ', flag: '🇩🇿', nameEn: 'Algeria', nameZh: '阿尔及利亚' },
  { code: 'AD', flag: '🇦🇩', nameEn: 'Andorra', nameZh: '安道尔' },
  { code: 'AO', flag: '🇦🇴', nameEn: 'Angola', nameZh: '安哥拉' },
  { code: 'AG', flag: '🇦🇬', nameEn: 'Antigua & Barbuda', nameZh: '安提瓜和巴布达' },
  { code: 'AR', flag: '🇦🇷', nameEn: 'Argentina', nameZh: '阿根廷' },
  { code: 'AM', flag: '🇦🇲', nameEn: 'Armenia', nameZh: '亚美尼亚' },
  { code: 'AT', flag: '🇦🇹', nameEn: 'Austria', nameZh: '奥地利' },
  { code: 'AZ', flag: '🇦🇿', nameEn: 'Azerbaijan', nameZh: '阿塞拜疆' },
  { code: 'BS', flag: '🇧🇸', nameEn: 'Bahamas', nameZh: '巴哈马' },
  { code: 'BH', flag: '🇧🇭', nameEn: 'Bahrain', nameZh: '巴林' },
  { code: 'BD', flag: '🇧🇩', nameEn: 'Bangladesh', nameZh: '孟加拉国' },
  { code: 'BB', flag: '🇧🇧', nameEn: 'Barbados', nameZh: '巴巴多斯' },
  { code: 'BY', flag: '🇧🇾', nameEn: 'Belarus', nameZh: '白俄罗斯' },
  { code: 'BE', flag: '🇧🇪', nameEn: 'Belgium', nameZh: '比利时' },
  { code: 'BZ', flag: '🇧🇿', nameEn: 'Belize', nameZh: '伯利兹' },
  { code: 'BJ', flag: '🇧🇯', nameEn: 'Benin', nameZh: '贝宁' },
  { code: 'BT', flag: '🇧🇹', nameEn: 'Bhutan', nameZh: '不丹' },
  { code: 'BO', flag: '🇧🇴', nameEn: 'Bolivia', nameZh: '玻利维亚' },
  { code: 'BA', flag: '🇧🇦', nameEn: 'Bosnia & Herz.', nameZh: '波黑' },
  { code: 'BW', flag: '🇧🇼', nameEn: 'Botswana', nameZh: '博茨瓦纳' },
  { code: 'BN', flag: '🇧🇳', nameEn: 'Brunei', nameZh: '文莱' },
  { code: 'BG', flag: '🇧🇬', nameEn: 'Bulgaria', nameZh: '保加利亚' },
  { code: 'BF', flag: '🇧🇫', nameEn: 'Burkina Faso', nameZh: '布基纳法索' },
  { code: 'BI', flag: '🇧🇮', nameEn: 'Burundi', nameZh: '布隆迪' },
  { code: 'CV', flag: '🇨🇻', nameEn: 'Cabo Verde', nameZh: '佛得角' },
  { code: 'KH', flag: '🇰🇭', nameEn: 'Cambodia', nameZh: '柬埔寨' },
  { code: 'CM', flag: '🇨🇲', nameEn: 'Cameroon', nameZh: '喀麦隆' },
  { code: 'CF', flag: '🇨🇫', nameEn: 'Central African Rep.', nameZh: '中非' },
  { code: 'TD', flag: '🇹🇩', nameEn: 'Chad', nameZh: '乍得' },
  { code: 'CL', flag: '🇨🇱', nameEn: 'Chile', nameZh: '智利' },
  { code: 'CO', flag: '🇨🇴', nameEn: 'Colombia', nameZh: '哥伦比亚' },
  { code: 'KM', flag: '🇰🇲', nameEn: 'Comoros', nameZh: '科摩罗' },
  { code: 'CG', flag: '🇨🇬', nameEn: 'Congo', nameZh: '刚果（布）' },
  { code: 'CD', flag: '🇨🇩', nameEn: 'DR Congo', nameZh: '刚果（金）' },
  { code: 'CR', flag: '🇨🇷', nameEn: 'Costa Rica', nameZh: '哥斯达黎加' },
  { code: 'CI', flag: '🇨🇮', nameEn: "Côte d'Ivoire", nameZh: '科特迪瓦' },
  { code: 'HR', flag: '🇭🇷', nameEn: 'Croatia', nameZh: '克罗地亚' },
  { code: 'CU', flag: '🇨🇺', nameEn: 'Cuba', nameZh: '古巴' },
  { code: 'CY', flag: '🇨🇾', nameEn: 'Cyprus', nameZh: '塞浦路斯' },
  { code: 'CZ', flag: '🇨🇿', nameEn: 'Czechia', nameZh: '捷克' },
  { code: 'DK', flag: '🇩🇰', nameEn: 'Denmark', nameZh: '丹麦' },
  { code: 'DJ', flag: '🇩🇯', nameEn: 'Djibouti', nameZh: '吉布提' },
  { code: 'DM', flag: '🇩🇲', nameEn: 'Dominica', nameZh: '多米尼克' },
  { code: 'DO', flag: '🇩🇴', nameEn: 'Dominican Rep.', nameZh: '多米尼加' },
  { code: 'EC', flag: '🇪🇨', nameEn: 'Ecuador', nameZh: '厄瓜多尔' },
  { code: 'EG', flag: '🇪🇬', nameEn: 'Egypt', nameZh: '埃及' },
  { code: 'SV', flag: '🇸🇻', nameEn: 'El Salvador', nameZh: '萨尔瓦多' },
  { code: 'GQ', flag: '🇬🇶', nameEn: 'Equatorial Guinea', nameZh: '赤道几内亚' },
  { code: 'ER', flag: '🇪🇷', nameEn: 'Eritrea', nameZh: '厄立特里亚' },
  { code: 'EE', flag: '🇪🇪', nameEn: 'Estonia', nameZh: '爱沙尼亚' },
  { code: 'SZ', flag: '🇸🇿', nameEn: 'Eswatini', nameZh: '斯威士兰' },
  { code: 'ET', flag: '🇪🇹', nameEn: 'Ethiopia', nameZh: '埃塞俄比亚' },
  { code: 'FJ', flag: '🇫🇯', nameEn: 'Fiji', nameZh: '斐济' },
  { code: 'FI', flag: '🇫🇮', nameEn: 'Finland', nameZh: '芬兰' },
  { code: 'GA', flag: '🇬🇦', nameEn: 'Gabon', nameZh: '加蓬' },
  { code: 'GM', flag: '🇬🇲', nameEn: 'Gambia', nameZh: '冈比亚' },
  { code: 'GE', flag: '🇬🇪', nameEn: 'Georgia', nameZh: '格鲁吉亚' },
  { code: 'GH', flag: '🇬🇭', nameEn: 'Ghana', nameZh: '加纳' },
  { code: 'GR', flag: '🇬🇷', nameEn: 'Greece', nameZh: '希腊' },
  { code: 'GD', flag: '🇬🇩', nameEn: 'Grenada', nameZh: '格林纳达' },
  { code: 'GT', flag: '🇬🇹', nameEn: 'Guatemala', nameZh: '危地马拉' },
  { code: 'GN', flag: '🇬🇳', nameEn: 'Guinea', nameZh: '几内亚' },
  { code: 'GW', flag: '🇬🇼', nameEn: 'Guinea-Bissau', nameZh: '几内亚比绍' },
  { code: 'GY', flag: '🇬🇾', nameEn: 'Guyana', nameZh: '圭亚那' },
  { code: 'HT', flag: '🇭🇹', nameEn: 'Haiti', nameZh: '海地' },
  { code: 'HN', flag: '🇭🇳', nameEn: 'Honduras', nameZh: '洪都拉斯' },
  { code: 'HU', flag: '🇭🇺', nameEn: 'Hungary', nameZh: '匈牙利' },
  { code: 'IS', flag: '🇮🇸', nameEn: 'Iceland', nameZh: '冰岛' },
  { code: 'IR', flag: '🇮🇷', nameEn: 'Iran', nameZh: '伊朗' },
  { code: 'IQ', flag: '🇮🇶', nameEn: 'Iraq', nameZh: '伊拉克' },
  { code: 'IE', flag: '🇮🇪', nameEn: 'Ireland', nameZh: '爱尔兰' },
  { code: 'IL', flag: '🇮🇱', nameEn: 'Israel', nameZh: '以色列' },
  { code: 'JM', flag: '🇯🇲', nameEn: 'Jamaica', nameZh: '牙买加' },
  { code: 'JO', flag: '🇯🇴', nameEn: 'Jordan', nameZh: '约旦' },
  { code: 'KZ', flag: '🇰🇿', nameEn: 'Kazakhstan', nameZh: '哈萨克斯坦' },
  { code: 'KE', flag: '🇰🇪', nameEn: 'Kenya', nameZh: '肯尼亚' },
  { code: 'KI', flag: '🇰🇮', nameEn: 'Kiribati', nameZh: '基里巴斯' },
  { code: 'KP', flag: '🇰🇵', nameEn: 'North Korea', nameZh: '朝鲜' },
  { code: 'KW', flag: '🇰🇼', nameEn: 'Kuwait', nameZh: '科威特' },
  { code: 'KG', flag: '🇰🇬', nameEn: 'Kyrgyzstan', nameZh: '吉尔吉斯斯坦' },
  { code: 'LA', flag: '🇱🇦', nameEn: 'Laos', nameZh: '老挝' },
  { code: 'LV', flag: '🇱🇻', nameEn: 'Latvia', nameZh: '拉脱维亚' },
  { code: 'LB', flag: '🇱🇧', nameEn: 'Lebanon', nameZh: '黎巴嫩' },
  { code: 'LS', flag: '🇱🇸', nameEn: 'Lesotho', nameZh: '莱索托' },
  { code: 'LR', flag: '🇱🇷', nameEn: 'Liberia', nameZh: '利比里亚' },
  { code: 'LY', flag: '🇱🇾', nameEn: 'Libya', nameZh: '利比亚' },
  { code: 'LI', flag: '🇱🇮', nameEn: 'Liechtenstein', nameZh: '列支敦士登' },
  { code: 'LT', flag: '🇱🇹', nameEn: 'Lithuania', nameZh: '立陶宛' },
  { code: 'LU', flag: '🇱🇺', nameEn: 'Luxembourg', nameZh: '卢森堡' },
  { code: 'MO', flag: '🇲🇴', nameEn: 'Macao', nameZh: '中国澳门' },
  { code: 'MG', flag: '🇲🇬', nameEn: 'Madagascar', nameZh: '马达加斯加' },
  { code: 'MW', flag: '🇲🇼', nameEn: 'Malawi', nameZh: '马拉维' },
  { code: 'MV', flag: '🇲🇻', nameEn: 'Maldives', nameZh: '马尔代夫' },
  { code: 'ML', flag: '🇲🇱', nameEn: 'Mali', nameZh: '马里' },
  { code: 'MT', flag: '🇲🇹', nameEn: 'Malta', nameZh: '马耳他' },
  { code: 'MH', flag: '🇲🇭', nameEn: 'Marshall Islands', nameZh: '马绍尔群岛' },
  { code: 'MR', flag: '🇲🇷', nameEn: 'Mauritania', nameZh: '毛里塔尼亚' },
  { code: 'MU', flag: '🇲🇺', nameEn: 'Mauritius', nameZh: '毛里求斯' },
  { code: 'MX', flag: '🇲🇽', nameEn: 'Mexico', nameZh: '墨西哥' },
  { code: 'FM', flag: '🇫🇲', nameEn: 'Micronesia', nameZh: '密克罗尼西亚' },
  { code: 'MD', flag: '🇲🇩', nameEn: 'Moldova', nameZh: '摩尔多瓦' },
  { code: 'MC', flag: '🇲🇨', nameEn: 'Monaco', nameZh: '摩纳哥' },
  { code: 'MN', flag: '🇲🇳', nameEn: 'Mongolia', nameZh: '蒙古' },
  { code: 'ME', flag: '🇲🇪', nameEn: 'Montenegro', nameZh: '黑山' },
  { code: 'MA', flag: '🇲🇦', nameEn: 'Morocco', nameZh: '摩洛哥' },
  { code: 'MZ', flag: '🇲🇿', nameEn: 'Mozambique', nameZh: '莫桑比克' },
  { code: 'MM', flag: '🇲🇲', nameEn: 'Myanmar', nameZh: '缅甸' },
  { code: 'NA', flag: '🇳🇦', nameEn: 'Namibia', nameZh: '纳米比亚' },
  { code: 'NR', flag: '🇳🇷', nameEn: 'Nauru', nameZh: '瑙鲁' },
  { code: 'NP', flag: '🇳🇵', nameEn: 'Nepal', nameZh: '尼泊尔' },
  { code: 'NZ', flag: '🇳🇿', nameEn: 'New Zealand', nameZh: '新西兰' },
  { code: 'NI', flag: '🇳🇮', nameEn: 'Nicaragua', nameZh: '尼加拉瓜' },
  { code: 'NE', flag: '🇳🇪', nameEn: 'Niger', nameZh: '尼日尔' },
  { code: 'NG', flag: '🇳🇬', nameEn: 'Nigeria', nameZh: '尼日利亚' },
  { code: 'MK', flag: '🇲🇰', nameEn: 'North Macedonia', nameZh: '北马其顿' },
  { code: 'NO', flag: '🇳🇴', nameEn: 'Norway', nameZh: '挪威' },
  { code: 'OM', flag: '🇴🇲', nameEn: 'Oman', nameZh: '阿曼' },
  { code: 'PK', flag: '🇵🇰', nameEn: 'Pakistan', nameZh: '巴基斯坦' },
  { code: 'PW', flag: '🇵🇼', nameEn: 'Palau', nameZh: '帕劳' },
  { code: 'PS', flag: '🇵🇸', nameEn: 'Palestine', nameZh: '巴勒斯坦' },
  { code: 'PA', flag: '🇵🇦', nameEn: 'Panama', nameZh: '巴拿马' },
  { code: 'PG', flag: '🇵🇬', nameEn: 'Papua New Guinea', nameZh: '巴布亚新几内亚' },
  { code: 'PY', flag: '🇵🇾', nameEn: 'Paraguay', nameZh: '巴拉圭' },
  { code: 'PE', flag: '🇵🇪', nameEn: 'Peru', nameZh: '秘鲁' },
  { code: 'PH', flag: '🇵🇭', nameEn: 'Philippines', nameZh: '菲律宾' },
  { code: 'PR', flag: '🇵🇷', nameEn: 'Puerto Rico', nameZh: '波多黎各' },
  { code: 'QA', flag: '🇶🇦', nameEn: 'Qatar', nameZh: '卡塔尔' },
  { code: 'RO', flag: '🇷🇴', nameEn: 'Romania', nameZh: '罗马尼亚' },
  { code: 'RW', flag: '🇷🇼', nameEn: 'Rwanda', nameZh: '卢旺达' },
  { code: 'KN', flag: '🇰🇳', nameEn: 'St. Kitts & Nevis', nameZh: '圣基茨和尼维斯' },
  { code: 'LC', flag: '🇱🇨', nameEn: 'Saint Lucia', nameZh: '圣卢西亚' },
  { code: 'VC', flag: '🇻🇨', nameEn: 'St. Vincent', nameZh: '圣文森特和格林纳丁斯' },
  { code: 'WS', flag: '🇼🇸', nameEn: 'Samoa', nameZh: '萨摩亚' },
  { code: 'SM', flag: '🇸🇲', nameEn: 'San Marino', nameZh: '圣马力诺' },
  { code: 'ST', flag: '🇸🇹', nameEn: 'São Tomé & Príncipe', nameZh: '圣多美和普林西比' },
  { code: 'SN', flag: '🇸🇳', nameEn: 'Senegal', nameZh: '塞内加尔' },
  { code: 'RS', flag: '🇷🇸', nameEn: 'Serbia', nameZh: '塞尔维亚' },
  { code: 'SC', flag: '🇸🇨', nameEn: 'Seychelles', nameZh: '塞舌尔' },
  { code: 'SL', flag: '🇸🇱', nameEn: 'Sierra Leone', nameZh: '塞拉利昂' },
  { code: 'SK', flag: '🇸🇰', nameEn: 'Slovakia', nameZh: '斯洛伐克' },
  { code: 'SI', flag: '🇸🇮', nameEn: 'Slovenia', nameZh: '斯洛文尼亚' },
  { code: 'SB', flag: '🇸🇧', nameEn: 'Solomon Islands', nameZh: '所罗门群岛' },
  { code: 'SO', flag: '🇸🇴', nameEn: 'Somalia', nameZh: '索马里' },
  { code: 'ZA', flag: '🇿🇦', nameEn: 'South Africa', nameZh: '南非' },
  { code: 'SS', flag: '🇸🇸', nameEn: 'South Sudan', nameZh: '南苏丹' },
  { code: 'LK', flag: '🇱🇰', nameEn: 'Sri Lanka', nameZh: '斯里兰卡' },
  { code: 'SD', flag: '🇸🇩', nameEn: 'Sudan', nameZh: '苏丹' },
  { code: 'SR', flag: '🇸🇷', nameEn: 'Suriname', nameZh: '苏里南' },
  { code: 'CH', flag: '🇨🇭', nameEn: 'Switzerland', nameZh: '瑞士' },
  { code: 'SY', flag: '🇸🇾', nameEn: 'Syria', nameZh: '叙利亚' },
  { code: 'TJ', flag: '🇹🇯', nameEn: 'Tajikistan', nameZh: '塔吉克斯坦' },
  { code: 'TZ', flag: '🇹🇿', nameEn: 'Tanzania', nameZh: '坦桑尼亚' },
  { code: 'TL', flag: '🇹🇱', nameEn: 'Timor-Leste', nameZh: '东帝汶' },
  { code: 'TG', flag: '🇹🇬', nameEn: 'Togo', nameZh: '多哥' },
  { code: 'TO', flag: '🇹🇴', nameEn: 'Tonga', nameZh: '汤加' },
  { code: 'TT', flag: '🇹🇹', nameEn: 'Trinidad & Tobago', nameZh: '特立尼达和多巴哥' },
  { code: 'TN', flag: '🇹🇳', nameEn: 'Tunisia', nameZh: '突尼斯' },
  { code: 'TM', flag: '🇹🇲', nameEn: 'Turkmenistan', nameZh: '土库曼斯坦' },
  { code: 'TV', flag: '🇹🇻', nameEn: 'Tuvalu', nameZh: '图瓦卢' },
  { code: 'UG', flag: '🇺🇬', nameEn: 'Uganda', nameZh: '乌干达' },
  { code: 'AE', flag: '🇦🇪', nameEn: 'UAE', nameZh: '阿联酋' },
  { code: 'UY', flag: '🇺🇾', nameEn: 'Uruguay', nameZh: '乌拉圭' },
  { code: 'UZ', flag: '🇺🇿', nameEn: 'Uzbekistan', nameZh: '乌兹别克斯坦' },
  { code: 'VU', flag: '🇻🇺', nameEn: 'Vanuatu', nameZh: '瓦努阿图' },
  { code: 'VA', flag: '🇻🇦', nameEn: 'Vatican City', nameZh: '梵蒂冈' },
  { code: 'VE', flag: '🇻🇪', nameEn: 'Venezuela', nameZh: '委内瑞拉' },
  { code: 'YE', flag: '🇾🇪', nameEn: 'Yemen', nameZh: '也门' },
  { code: 'ZM', flag: '🇿🇲', nameEn: 'Zambia', nameZh: '赞比亚' },
  { code: 'ZW', flag: '🇿🇼', nameEn: 'Zimbabwe', nameZh: '津巴布韦' },
  { code: 'UN', flag: '🌍', nameEn: 'Global', nameZh: '全球' },
];

const COUNTRY_BY_CODE = new Map<string, CountryOption>(
  COUNTRIES.map((c) => [c.code, c])
);

export function getCountryByCode(code?: string | null): CountryOption {
  const upper = (code ?? '').trim().toUpperCase();
  return COUNTRY_BY_CODE.get(upper) ?? COUNTRIES[COUNTRIES.length - 1];
}

export interface LeaderboardEntry {
  id: string;
  nickname: string;
  playerId?: string;
  countryCode?: string;
  variant: VariantId;
  size: GridSize;
  difficulty: DifficultyId;
  /** All-time cumulative score */
  score: number;
  /** Cumulative score within the America/New_York ISO week identified by weekKey */
  weeklyScore?: number;
  /** ISO week key anchored to Monday 00:00 America/New_York (e.g. "2026-W53") */
  weekKey?: string;
  timeSeconds: number;
  mistakes: number;
  gamesPlayed?: number;
  createdAt: number;
  isSeed?: boolean;
}

export type LeaderboardTab = 'global' | 'local';
export type LeaderboardMode = VariantId | 'all';

export interface DailyChallengeSpec {
  date: string;
  variant: VariantId;
  size: GridSize;
  difficulty: DifficultyId;
  stage: number;
}

export interface DailyCompletionRecord {
  date: string;
  variant: VariantId;
  difficulty: DifficultyId;
  bestTimeSeconds: number;
  mistakes: number;
  hintsUsed: number;
  completedAt: number;
}

export interface GlobalLeaderboardEntry {
  rank: number;
  player_id: string;
  player_name: string;
  country?: string;
  mode: LeaderboardMode;
  weekly_score: number;
  total_score: number;
  games_cleared: number;
  week_key?: string;
}

export interface GameSettings {
  language: Language;
  musicEnabled: boolean;
  sfxEnabled: boolean;
  autoClearNotes: boolean;
  highlightSameDigits: boolean;
}

export interface FeaturedMode {
  variant: VariantId;
  size: GridSize;
  difficulty: DifficultyId;
}

export type AchievementId =
  | 'first_clear'
  | 'perfect_tactician'
  | 'speed_solver'
  | 'streak_master'
  | 'versatile_player'
  | 'expert_challenger';

export interface RewardsState {
  currentStreak: number;
  bestStreak: number;
  lastDailyWinDate: string | null;
  totalClears: number;
  clearedVariants: VariantId[];
  unlockedAchievements: Partial<Record<AchievementId, number>>;
}

export interface ScoreBreakdown {
  basePoints: number;
  modeBonus: number;
  puzzleBaseScore: number;
  perfectBonus: number;
  isPerfect: boolean;
  streakCount: number;
  streakBonus: number;
  dailyFirstWinBonus: number;
  isDailyFirstWin: boolean;
  achievementBonus: number;
  newlyUnlockedAchievements: AchievementId[];
  totalScore: number;
}

export interface SavedGameState {
  version: 1;
  modeKey: string;
  dailyDate?: string;
  variant: VariantId;
  size: GridSize;
  difficulty: DifficultyId;
  stage?: number;
  puzzle: PuzzleData;
  board: number[][];
  notes: number[][][];
  wrongMask: boolean[][];
  history: MoveRecord[];
  elapsedSeconds: number;
  mistakes: number;
  maxMistakes: number;
  hintsLeft: number;
  hintsUsed: number;
  selectedRow: number;
  selectedCol: number;
  completedUnits: string[];
  filledCount: number;
  totalBlanks: number;
  progressPercent: number;
  updatedAt: number;
}

export interface GameHandle {
  state: {
    screen: 'title' | 'playing' | 'gameover';
    subScreen: ScreenId;
    language: Language;
    score: number;
    weeklyScore: number;
    totalScore: number;
    weekKey: string;
    lives: number;
    mistakes: number;
    maxMistakes: number;
    variant: VariantId;
    size: GridSize;
    difficulty: DifficultyId;
    featuredMode: FeaturedMode;
    isDailyChallenge: boolean;
    dailyDate: string;
    dailyCompleted: boolean;
    dailyBestTime: number | null;
    puzzleStage: number;
    difficultyRating: number;
    elapsedSeconds: number;
    filledCount: number;
    totalBlanks: number;
    hintsLeft: number;
    notesMode: boolean;
    paused: boolean;
    won: boolean;
    savedGamesCount: number;
    currentStreak: number;
    bestStreak: number;
    dailyWinClaimed: boolean;
    unlockedAchievementsCount: number;
    unlockedAchievements: AchievementId[];
    playerId: string;
    syncCode: string;
    playerName: string;
    playerCountry: string;
    playerFlag: string;
    player: { row: number; col: number };
  };
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  setLanguage(lang: Language): void;
  startQuickGame(variant?: VariantId, size?: GridSize, difficulty?: DifficultyId): void;
  startDailyChallenge(dateOverride?: string): void;
  selectCell(row: number, col: number): void;
  enterDigit(digit: number): void;
  solveNextCell(): boolean;
  getLeaderboard(): LeaderboardEntry[];
  getSavedGames(): SavedGameState[];
  resumeSavedGame(modeKey: string): boolean;
  getRewardsState(): RewardsState;
  bindSyncCode(code: string): Promise<{ ok: boolean; restored: boolean; message: string }>;
}

declare global {
  interface Window {
    game?: GameHandle;
  }
}

export const VARIANTS: VariantConfig[] = [
  {
    id: 'classic',
    name: 'Classic Sudoku',
    shortName: 'Classic',
    tagline: '4×4 to 16×16 grids',
    ruleSummary: 'Every row, column, and box contains each symbol once.',
    supportsSizes: true,
    defaultSize: 9,
    scoreMultiplier: 1.0,
    bonusPoints: 0,
  },
  {
    id: 'killer',
    name: 'Killer Sudoku',
    shortName: 'Killer',
    tagline: '9×9 Sum Cages',
    ruleSummary: 'Digits inside each dashed cage cannot repeat and must sum to the corner clue.',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 1.45,
    bonusPoints: 1,
  },
  {
    id: 'jigsaw',
    name: 'Jigsaw Sudoku',
    shortName: 'Jigsaw',
    tagline: '9×9 Irregular Regions',
    ruleSummary: 'Standard 3×3 boxes are replaced by 9 irregular connected regions.',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 1.35,
    bonusPoints: 0,
  },
  {
    id: 'consecutive',
    name: 'Consecutive Sudoku',
    shortName: 'Consecutive',
    tagline: '9×9 Adjacent ±1 Bars',
    ruleSummary: 'Bars mark all orthogonally adjacent cells whose digits differ by 1.',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 1.35,
    bonusPoints: 0,
  },
  {
    id: 'nonconsecutive',
    name: 'Non-Consecutive',
    shortName: 'Non-Consec',
    tagline: '9×9 No Adjacent ±1',
    ruleSummary: 'No two orthogonally adjacent cells may contain consecutive digits.',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 1.4,
    bonusPoints: 1,
  },
  {
    id: 'window',
    name: 'Window (Hyper)',
    shortName: 'Window',
    tagline: '9×9 + 4 Inner Windows',
    ruleSummary: 'The 4 shaded overlapping 3×3 inner windows must also contain 1–9.',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 1.35,
    bonusPoints: 0,
  },
  {
    id: 'skyscraper',
    name: 'Skyscraper Sudoku',
    shortName: 'Skyscraper',
    tagline: '6×6 Visibility Clues',
    ruleSummary: 'Outer numbers tell how many taller digits are visible from that edge.',
    supportsSizes: false,
    defaultSize: 6,
    scoreMultiplier: 1.3,
    bonusPoints: 0,
  },
  {
    id: 'arrow',
    name: 'Arrow Sudoku',
    shortName: 'Arrow',
    tagline: '9×9 Sum Arrows',
    ruleSummary: 'Digits along each arrow shaft must add up to the digit in its circle.',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 1.4,
    bonusPoints: 1,
  },
  {
    id: 'diagonal',
    name: 'Diagonal (X-Sudoku)',
    shortName: 'Diagonal',
    tagline: '9×9 + Both Diagonals',
    ruleSummary: 'Both main X-diagonals must also contain digits 1–9.',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 1.25,
    bonusPoints: 0,
  },
  {
    id: 'oddeven',
    name: 'Odd-Even Sudoku',
    shortName: 'Odd-Even',
    tagline: '9×9 Parity Markers',
    ruleSummary: 'Circles hold odd digits (1,3,5,7,9); squares hold even (2,4,6,8).',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 1.2,
    bonusPoints: 0,
  },
  {
    id: 'samurai',
    name: 'Samurai Sudoku',
    shortName: 'Samurai',
    tagline: '5 Overlapping 9×9 Grids',
    ruleSummary: 'Five 9×9 grids share four 3×3 corner boxes. Pinch/buttons to zoom.',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 2.2,
    bonusPoints: 2,
  },
  {
    id: 'cubenet',
    name: 'Cube Net 3D Sudoku',
    shortName: 'Cube Net',
    tagline: '6-Face Unfolded Cube',
    ruleSummary: 'Each 3×3 face holds 1–9; rows and columns wrap across adjacent faces.',
    supportsSizes: false,
    defaultSize: 9,
    scoreMultiplier: 1.6,
    bonusPoints: 1,
  },
];

export const GRID_SIZES: GridSizeConfig[] = [
  {
    size: 4,
    label: '4×4 Mini',
    boxRows: 2,
    boxCols: 2,
    symbolsDesc: '1 – 4',
    scoreMultiplier: 0.6,
    bonusPoints: 0,
    parSeconds: { easy: 45, medium: 75, hard: 110, expert: 150 },
  },
  {
    size: 6,
    label: '6×6 Swift',
    boxRows: 2,
    boxCols: 3,
    symbolsDesc: '1 – 6',
    scoreMultiplier: 0.85,
    bonusPoints: 0,
    parSeconds: { easy: 120, medium: 180, hard: 260, expert: 360 },
  },
  {
    size: 9,
    label: '9×9 Standard',
    boxRows: 3,
    boxCols: 3,
    symbolsDesc: '1 – 9',
    scoreMultiplier: 1.0,
    bonusPoints: 0,
    parSeconds: { easy: 300, medium: 480, hard: 720, expert: 1020 },
  },
  {
    size: 12,
    label: '12×12 Grand',
    boxRows: 3,
    boxCols: 4,
    symbolsDesc: '1–9, A–C',
    scoreMultiplier: 1.6,
    bonusPoints: 1,
    parSeconds: { easy: 600, medium: 900, hard: 1200, expert: 1650 },
  },
  {
    size: 16,
    label: '16×16 Master',
    boxRows: 4,
    boxCols: 4,
    symbolsDesc: '1–9, A–G',
    scoreMultiplier: 2.4,
    bonusPoints: 2,
    parSeconds: { easy: 960, medium: 1400, hard: 1800, expert: 2400 },
  },
];

export const DIFFICULTIES: DifficultyConfig[] = [
  {
    id: 'easy',
    name: 'Easy',
    multiplier: 1,
    basePoints: 1,
    tagline: 'Relaxed logic · +1 pt',
    clueRatio: 0.56,
  },
  {
    id: 'medium',
    name: 'Medium',
    multiplier: 2,
    basePoints: 3,
    tagline: 'Balanced challenge · +3 pts',
    clueRatio: 0.44,
  },
  {
    id: 'hard',
    name: 'Hard',
    multiplier: 3,
    basePoints: 5,
    tagline: 'Deep deduction · +5 pts',
    clueRatio: 0.34,
  },
  {
    id: 'expert',
    name: 'Expert',
    multiplier: 5,
    basePoints: 8,
    tagline: 'Extreme deduction · +8 pts',
    clueRatio: 0.25,
  },
];

export const WEEKLY_RESET_TIMEZONE = 'America/New_York';

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

let nyDateTimeFormatter: Intl.DateTimeFormat | null = null;

function getNyFormatter(): Intl.DateTimeFormat | null {
  if (nyDateTimeFormatter) return nyDateTimeFormatter;
  try {
    nyDateTimeFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: WEEKLY_RESET_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    return nyDateTimeFormatter;
  } catch {
    return null;
  }
}

function getNewYorkDateParts(date: Date): ZonedDateParts {
  const formatter = getNyFormatter();
  if (formatter) {
    try {
      const parts = formatter.formatToParts(date);
      let year = 0;
      let month = 0;
      let day = 0;
      let hour = 0;
      let minute = 0;
      let second = 0;
      for (const p of parts) {
        if (p.type === 'year') year = Number(p.value);
        else if (p.type === 'month') month = Number(p.value);
        else if (p.type === 'day') day = Number(p.value);
        else if (p.type === 'hour') hour = Number(p.value) % 24;
        else if (p.type === 'minute') minute = Number(p.value);
        else if (p.type === 'second') second = Number(p.value);
      }
      if (year > 0 && month > 0 && day > 0) {
        return { year, month, day, hour, minute, second };
      }
    } catch {
      // Fall through to EST fallback
    }
  }
  // Fallback: fixed UTC-5 (EST) if Intl timezone data is unavailable
  const est = new Date(date.getTime() - 5 * 3600000);
  return {
    year: est.getUTCFullYear(),
    month: est.getUTCMonth() + 1,
    day: est.getUTCDate(),
    hour: est.getUTCHours(),
    minute: est.getUTCMinutes(),
    second: est.getUTCSeconds(),
  };
}

function newYorkWallTimeToUtcDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): Date {
  const desiredAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  // Start with standard EST offset (+5h from wall time to UTC) and refine via Intl
  let guessMs = desiredAsUtcMs + 5 * 3600000;
  for (let i = 0; i < 3; i++) {
    const actual = getNewYorkDateParts(new Date(guessMs));
    const actualAsUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second
    );
    const diffMs = desiredAsUtcMs - actualAsUtcMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }
  return new Date(guessMs);
}

/**
 * Returns the ISO-8601 week key (e.g. "2026-W53") anchored to Monday 00:00
 * in America/New_York (automatically handling EST/EDT).
 */
export function getCurrentWeekKey(date: Date = new Date()): string {
  const ny = getNewYorkDateParts(date);
  const nyDateUtc = new Date(Date.UTC(ny.year, ny.month - 1, ny.day));
  // ISO-8601 week day: Monday = 1 ... Sunday = 7
  const dayNum = nyDateUtc.getUTCDay() || 7;
  // Shift to Thursday of the same ISO week to determine ISO week-year
  nyDateUtc.setUTCDate(nyDateUtc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(nyDateUtc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((nyDateUtc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${nyDateUtc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Returns the exact UTC Date corresponding to the next Monday 00:00:00
 * in America/New_York (EST/EDT aware).
 */
export function getNextWeeklyResetDate(now: Date = new Date()): Date {
  const ny = getNewYorkDateParts(now);
  const nyDateUtc = new Date(Date.UTC(ny.year, ny.month - 1, ny.day));
  const isoDay = nyDateUtc.getUTCDay() || 7; // Monday = 1 ... Sunday = 7
  const daysUntilNextMonday = 8 - isoDay;
  nyDateUtc.setUTCDate(nyDateUtc.getUTCDate() + daysUntilNextMonday);
  return newYorkWallTimeToUtcDate(
    nyDateUtc.getUTCFullYear(),
    nyDateUtc.getUTCMonth() + 1,
    nyDateUtc.getUTCDate(),
    0,
    0,
    0
  );
}

export function getEffectiveWeeklyScore(
  entry: Pick<LeaderboardEntry, 'score' | 'weeklyScore' | 'weekKey' | 'createdAt'>,
  currentWeekKey: string = getCurrentWeekKey()
): number {
  if (typeof entry.weekKey === 'string' && entry.weekKey.trim() !== '') {
    if (entry.weekKey !== currentWeekKey) return 0;
    const raw = entry.weeklyScore;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  }
  // Legacy entries saved before weekly tracking: credit toward current week only if created in this week
  if (
    typeof entry.createdAt === 'number' &&
    Number.isFinite(entry.createdAt) &&
    entry.createdAt > 0 &&
    getCurrentWeekKey(new Date(entry.createdAt)) === currentWeekKey
  ) {
    const raw = entry.weeklyScore ?? entry.score;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  }
  return 0;
}

const SYMBOLS = '123456789ABCDEFG';

export function digitToSymbol(val: number): string {
  if (val < 1 || val > SYMBOLS.length) return '';
  return SYMBOLS[val - 1];
}

export function getVariantConfig(id: VariantId): VariantConfig {
  return VARIANTS.find((v) => v.id === id) ?? VARIANTS[0];
}

export function getGridSizeConfig(size: GridSize): GridSizeConfig {
  return GRID_SIZES.find((g) => g.size === size) ?? GRID_SIZES[2];
}

export function getDifficultyConfig(id: DifficultyId): DifficultyConfig {
  return DIFFICULTIES.find((d) => d.id === id) ?? DIFFICULTIES[0];
}

export function formatTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
