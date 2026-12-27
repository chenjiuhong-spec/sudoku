export type Language = 'en' | 'zh';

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
}

export interface GridSizeConfig {
  size: GridSize;
  label: string;
  boxRows: number;
  boxCols: number;
  symbolsDesc: string;
  scoreMultiplier: number;
  parSeconds: Record<DifficultyId, number>;
}

export interface DifficultyConfig {
  id: DifficultyId;
  name: string;
  multiplier: number;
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
  { code: 'BR', flag: '🇧🇷', nameEn: 'Brazil', nameZh: '巴西' },
  { code: 'IN', flag: '🇮🇳', nameEn: 'India', nameZh: '印度' },
  { code: 'NL', flag: '🇳🇱', nameEn: 'Netherlands', nameZh: '荷兰' },
  { code: 'SE', flag: '🇸🇪', nameEn: 'Sweden', nameZh: '瑞典' },
  { code: 'UN', flag: '🌍', nameEn: 'Global', nameZh: '全球' },
];

export function getCountryByCode(code?: string | null): CountryOption {
  const upper = (code ?? '').trim().toUpperCase();
  return COUNTRIES.find((c) => c.code === upper) ?? COUNTRIES[COUNTRIES.length - 1];
}

export interface LeaderboardEntry {
  id: string;
  nickname: string;
  playerId?: string;
  countryCode?: string;
  variant: VariantId;
  size: GridSize;
  difficulty: DifficultyId;
  score: number;
  timeSeconds: number;
  mistakes: number;
  gamesPlayed?: number;
  createdAt: number;
  isSeed?: boolean;
}

export type LeaderboardTab = 'global' | 'local';
export type LeaderboardMode = VariantId | 'all';

export interface GlobalLeaderboardEntry {
  rank: number;
  player_id: string;
  player_name: string;
  country?: string;
  mode: LeaderboardMode;
  total_score: number;
  games_cleared: number;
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

export interface ScoreBreakdown {
  basePoints: number;
  timeBonus: number;
  accuracyBonus: number;
  difficultyMultiplier: number;
  totalScore: number;
}

export interface GameHandle {
  state: {
    screen: 'title' | 'playing' | 'gameover';
    subScreen: ScreenId;
    language: Language;
    score: number;
    totalScore: number;
    lives: number;
    mistakes: number;
    maxMistakes: number;
    variant: VariantId;
    size: GridSize;
    difficulty: DifficultyId;
    featuredMode: FeaturedMode;
    puzzleStage: number;
    difficultyRating: number;
    elapsedSeconds: number;
    filledCount: number;
    totalBlanks: number;
    hintsLeft: number;
    notesMode: boolean;
    paused: boolean;
    won: boolean;
    playerId: string;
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
  selectCell(row: number, col: number): void;
  enterDigit(digit: number): void;
  solveNextCell(): boolean;
  getLeaderboard(): LeaderboardEntry[];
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
    parSeconds: { easy: 45, medium: 75, hard: 110, expert: 150 },
  },
  {
    size: 6,
    label: '6×6 Swift',
    boxRows: 2,
    boxCols: 3,
    symbolsDesc: '1 – 6',
    scoreMultiplier: 0.85,
    parSeconds: { easy: 120, medium: 180, hard: 260, expert: 360 },
  },
  {
    size: 9,
    label: '9×9 Standard',
    boxRows: 3,
    boxCols: 3,
    symbolsDesc: '1 – 9',
    scoreMultiplier: 1.0,
    parSeconds: { easy: 300, medium: 480, hard: 720, expert: 1020 },
  },
  {
    size: 12,
    label: '12×12 Grand',
    boxRows: 3,
    boxCols: 4,
    symbolsDesc: '1–9, A–C',
    scoreMultiplier: 1.6,
    parSeconds: { easy: 600, medium: 900, hard: 1200, expert: 1650 },
  },
  {
    size: 16,
    label: '16×16 Master',
    boxRows: 4,
    boxCols: 4,
    symbolsDesc: '1–9, A–G',
    scoreMultiplier: 2.4,
    parSeconds: { easy: 960, medium: 1400, hard: 1800, expert: 2400 },
  },
];

export const DIFFICULTIES: DifficultyConfig[] = [
  {
    id: 'easy',
    name: 'Easy',
    multiplier: 1,
    tagline: 'Relaxed logic · Generous clues',
    clueRatio: 0.56,
  },
  {
    id: 'medium',
    name: 'Medium',
    multiplier: 2,
    tagline: 'Balanced challenge · 2× Score',
    clueRatio: 0.44,
  },
  {
    id: 'hard',
    name: 'Hard',
    multiplier: 3,
    tagline: 'Deep deduction · 3× Score',
    clueRatio: 0.34,
  },
  {
    id: 'expert',
    name: 'Expert',
    multiplier: 5,
    tagline: 'Extreme deduction · 5× Score',
    clueRatio: 0.25,
  },
];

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
