import {
  DailyChallengeSpec,
  DifficultyId,
  PuzzleData,
  VariantId,
} from './types';
import { generateSeededPuzzle } from './sudoku/generator';

/**
 * Curated pool of 9x9 Sudoku variants for Daily Challenge rotation.
 * All variants in this pool are 9x9, rich in deduction, and generate fast deterministically.
 */
export const DAILY_VARIANTS: VariantId[] = [
  'classic',
  'diagonal',
  'oddeven',
  'window',
  'jigsaw',
  'killer',
  'consecutive',
  'nonconsecutive',
  'arrow',
];

const DAILY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Returns the current UTC date formatted as YYYY-MM-DD so players worldwide
 * share the exact same daily puzzle schedule.
 */
export function getTodayUtcDateString(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidDailyDate(dateStr: unknown): dateStr is string {
  if (typeof dateStr !== 'string' || !DAILY_DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Returns a stable integer day index since Unix epoch (1970-01-01 UTC) for a YYYY-MM-DD string.
 */
function dateToUtcDayIndex(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

/**
 * Deterministic 32-bit hash (FNV-1a mixed) for seed strings.
 */
export function hashSeedString(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Mulberry32 deterministic PRNG returning values in [0, 1).
 */
export function createSeededRng(seedStr: string): () => number {
  let a = hashSeedString(seedStr) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministically selects today's 9x9 Daily Challenge variant and difficulty
 * from the UTC date string. Consecutive days always rotate to a different variant.
 */
export function getDailyChallengeSpec(dateStr?: string): DailyChallengeSpec {
  const cleanDate = isValidDailyDate(dateStr) ? dateStr : getTodayUtcDateString();
  const dayIdx = dateToUtcDayIndex(cleanDate);
  const poolLen = DAILY_VARIANTS.length;
  // Step by 4 (coprime with 9) so consecutive days feel varied and never repeat
  const variantIdx = (((dayIdx * 4 + 1) % poolLen) + poolLen) % poolLen;
  const variant = DAILY_VARIANTS[variantIdx];

  // Alternate Medium and Hard with subtle weekly variation
  const diffHash = hashSeedString(`daily-diff:${cleanDate}`);
  const difficulty: DifficultyId = (dayIdx + (diffHash & 1)) % 2 === 0 ? 'medium' : 'hard';

  // Deterministic stage 1..3 for slight clue-density variation within the tier
  const stage = ((dayIdx % 3) + 3) % 3 + 1;

  return {
    date: cleanDate,
    variant,
    size: 9,
    difficulty,
    stage,
  };
}

/**
 * Generates the exact deterministic 9x9 Daily Challenge puzzle for a given UTC date.
 * All players worldwide receive the identical board, givens, and variant clues.
 */
export function generateDailyPuzzle(dateStr?: string): {
  puzzle: PuzzleData;
  spec: DailyChallengeSpec;
} {
  const spec = getDailyChallengeSpec(dateStr);
  const seed = `sudoku-logic-arena:daily:v1:${spec.date}:${spec.variant}:${spec.difficulty}`;
  const rng = createSeededRng(seed);
  const puzzle = generateSeededPuzzle(
    spec.variant,
    spec.size,
    spec.difficulty,
    spec.stage,
    rng
  );
  puzzle.dailyDate = spec.date;
  return { puzzle, spec };
}
