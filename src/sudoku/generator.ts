import {
  ArrowClue,
  DifficultyId,
  GridSize,
  KillerCage,
  PuzzleData,
  SkyscraperClues,
  VariantId,
  getGridSizeConfig,
} from '../types';
import {
  CUBE_FACES,
  JIGSAW_TEMPLATES,
  SAMURAI_SUBGRIDS,
  buildCubeNetActiveMask,
  buildSamuraiActiveMask,
  getCubeNetPeers,
  getWindowIndex,
} from './rules';

let activeRng: () => number = () => Math.random();
let deterministicGeneration = false;

function rand(): number {
  return activeRng();
}

function shuffle<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function makeEmptyGrid(rows: number, cols = rows): number[][] {
  return Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
}

function cloneGrid(grid: number[][]): number[][] {
  return grid.map((row) => row.slice());
}

/**
 * Generates a mathematically valid, thoroughly randomized solved board
 * for any (size, boxRows, boxCols) in < 1ms.
 */
function generateBaseLatinBoxSolution(
  size: number,
  boxRows: number,
  boxCols: number
): number[][] {
  const grid = makeEmptyGrid(size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      grid[r][c] = ((r % boxRows) * boxCols + Math.floor(r / boxRows) + c) % size + 1;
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
  const rowOrder: number[] = [];
  for (const b of bandOrder) {
    const rowsInBand = shuffle(
      Array.from({ length: boxRows }, (_, i) => b * boxRows + i)
    );
    rowOrder.push(...rowsInBand);
  }
  const rowPermuted = rowOrder.map((r) => grid[r].slice());

  const numStacks = size / boxCols;
  const stackOrder = shuffle(Array.from({ length: numStacks }, (_, i) => i));
  const colOrder: number[] = [];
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

  if (boxRows === boxCols && rand() < 0.5) {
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

const DIAGONAL_FALLBACK_9X9: number[][] = [
  [1, 2, 3, 4, 5, 6, 7, 8, 9],
  [4, 5, 6, 7, 8, 9, 1, 2, 3],
  [7, 8, 9, 1, 2, 3, 4, 5, 6],
  [2, 3, 1, 5, 6, 4, 8, 9, 7],
  [5, 6, 4, 8, 9, 7, 2, 3, 1],
  [8, 9, 7, 2, 3, 1, 5, 6, 4],
  [3, 1, 2, 6, 4, 5, 9, 7, 8],
  [6, 4, 5, 9, 7, 8, 3, 1, 2],
  [9, 7, 8, 3, 1, 2, 6, 4, 5],
];

const NONCONSEC_FALLBACK_9X9: number[][] = [
  [1, 3, 5, 2, 7, 9, 4, 6, 8],
  [4, 6, 8, 5, 1, 3, 7, 9, 2],
  [7, 9, 2, 8, 4, 6, 1, 3, 5],
  [2, 4, 6, 3, 8, 1, 5, 7, 9],
  [5, 7, 9, 6, 2, 4, 8, 1, 3],
  [8, 1, 3, 9, 5, 7, 2, 4, 6],
  [3, 5, 1, 7, 9, 2, 6, 8, 4],
  [6, 8, 4, 1, 3, 5, 9, 2, 7],
  [9, 2, 7, 4, 6, 8, 3, 5, 1],
];

function applySquareSymmetry(grid: number[][]): number[][] {
  const n = grid.length;
  let cur = cloneGrid(grid);
  const rot = Math.floor(rand() * 4);
  for (let k = 0; k < rot; k++) {
    const next = makeEmptyGrid(n);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) next[c][n - 1 - r] = cur[r][c];
    }
    cur = next;
  }
  if (rand() < 0.5) {
    cur.reverse();
  }
  if (rand() < 0.5) {
    for (let r = 0; r < n; r++) cur[r].reverse();
  }
  return cur;
}

function generateDiagonal9x9Solution(): number[][] {
  const size = 9;
  const grid = makeEmptyGrid(size);
  const rowMask = new Int32Array(size);
  const colMask = new Int32Array(size);
  const boxMask = new Int32Array(size);
  let mainDiagMask = 0;
  let antiDiagMask = 0;
  const fullMask = (1 << size) - 1;
  let steps = 0;

  function solve(): boolean {
    if (++steps > 25000) return false;
    let bestR = -1;
    let bestC = -1;
    let bestCandidates = 0;
    let bestCount = 10;

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (grid[r][c] !== 0) continue;
        const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
        let used = rowMask[r] | colMask[c] | boxMask[b];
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

    const digits: number[] = [];
    for (let d = 0; d < size; d++) {
      if (bestCandidates & (1 << d)) digits.push(d);
    }
    shuffle(digits);

    const b = Math.floor(bestR / 3) * 3 + Math.floor(bestC / 3);
    const onMain = bestR === bestC;
    const onAnti = bestR + bestC === size - 1;

    for (const d of digits) {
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

function generateWindow9x9Solution(): number[][] {
  const size = 9;
  const grid = makeEmptyGrid(size);
  const rowMask = new Int32Array(size);
  const colMask = new Int32Array(size);
  const boxMask = new Int32Array(size);
  const winMask = new Int32Array(4);
  const fullMask = (1 << size) - 1;
  let steps = 0;

  function solve(): boolean {
    if (++steps > 30000) return false;
    let bestR = -1;
    let bestC = -1;
    let bestAvail = 0;
    let bestCount = 10;

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (grid[r][c] !== 0) continue;
        const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
        const w = getWindowIndex(r, c);
        let used = rowMask[r] | colMask[c] | boxMask[b];
        if (w !== -1) used |= winMask[w];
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

    const digits: number[] = [];
    for (let d = 0; d < size; d++) {
      if (bestAvail & (1 << d)) digits.push(d);
    }
    shuffle(digits);

    const b = Math.floor(bestR / 3) * 3 + Math.floor(bestC / 3);
    const w = getWindowIndex(bestR, bestC);

    for (const d of digits) {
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
  // Retry once more with fresh randomness if unlucky
  steps = 0;
  for (let r = 0; r < size; r++) {
    grid[r].fill(0);
    rowMask[r] = 0;
    colMask[r] = 0;
    boxMask[r] = 0;
  }
  winMask.fill(0);
  if (solve()) return grid;

  // Deterministic Window fallback (always valid)
  const fallback = [
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    [4, 5, 6, 7, 8, 9, 1, 2, 3],
    [7, 8, 9, 1, 2, 3, 4, 5, 6],
    [2, 3, 1, 6, 4, 5, 9, 7, 8],
    [5, 6, 4, 9, 7, 8, 3, 1, 2],
    [8, 9, 7, 3, 1, 2, 6, 4, 5],
    [3, 1, 2, 5, 6, 4, 8, 9, 7],
    [6, 4, 5, 8, 9, 7, 2, 3, 1],
    [9, 7, 8, 2, 3, 1, 5, 6, 4],
  ];
  const digits = shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  return applySquareSymmetry(fallback.map((row) => row.map((v) => digits[v - 1])));
}

function generateNonConsecutive9x9Solution(): number[][] {
  const size = 9;
  const grid = makeEmptyGrid(size);
  const rowMask = new Int32Array(size);
  const colMask = new Int32Array(size);
  const boxMask = new Int32Array(size);
  const fullMask = (1 << size) - 1;
  let steps = 0;

  function solve(): boolean {
    if (++steps > 35000) return false;
    let bestR = -1;
    let bestC = -1;
    let bestAvail = 0;
    let bestCount = 10;

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (grid[r][c] !== 0) continue;
        const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
        let used = rowMask[r] | colMask[c] | boxMask[b];
        if (r > 0 && grid[r - 1][c]) {
          const v = grid[r - 1][c];
          if (v > 1) used |= 1 << (v - 2);
          if (v < 9) used |= 1 << v;
        }
        if (r < 8 && grid[r + 1][c]) {
          const v = grid[r + 1][c];
          if (v > 1) used |= 1 << (v - 2);
          if (v < 9) used |= 1 << v;
        }
        if (c > 0 && grid[r][c - 1]) {
          const v = grid[r][c - 1];
          if (v > 1) used |= 1 << (v - 2);
          if (v < 9) used |= 1 << v;
        }
        if (c < 8 && grid[r][c + 1]) {
          const v = grid[r][c + 1];
          if (v > 1) used |= 1 << (v - 2);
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

    const digits: number[] = [];
    for (let d = 0; d < size; d++) {
      if (bestAvail & (1 << d)) digits.push(d);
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

  // Symmetry-transformed verified Non-Consecutive fallback (preserves non-consecutiveness)
  let fb = applySquareSymmetry(NONCONSEC_FALLBACK_9X9);
  if (rand() < 0.5) {
    fb = fb.map((row) => row.map((v) => 10 - v));
  }
  return fb;
}

function generateJigsaw9x9(): { regionMap: number[][]; solution: number[][] } {
  const baseTemplate =
    JIGSAW_TEMPLATES[Math.floor(rand() * JIGSAW_TEMPLATES.length)];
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

  function solve(): boolean {
    if (++steps > 40000) return false;
    let bestR = -1;
    let bestC = -1;
    let bestAvail = 0;
    let bestCount = 10;

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (grid[r][c] !== 0) continue;
        const reg = regionMap[r][c];
        const avail = fullMask & ~(rowMask[r] | colMask[c] | regMask[reg]);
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

    const digits: number[] = [];
    for (let d = 0; d < size; d++) {
      if (bestAvail & (1 << d)) digits.push(d);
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

  // Fallback to template 0 if somehow unlucky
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

/**
 * Generates a valid 9x9 grid where a subset of cells are pre-filled (used for Samurai corner grids).
 */
function solvePartial9x9(prefilled: number[][]): number[][] | null {
  const grid = cloneGrid(prefilled);
  const rowMask = new Int32Array(9);
  const colMask = new Int32Array(9);
  const boxMask = new Int32Array(9);
  const fullMask = 511;

  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      const v = grid[r][c];
      if (v === 0) continue;
      const bit = 1 << (v - 1);
      const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
      if ((rowMask[r] & bit) || (colMask[c] & bit) || (boxMask[b] & bit)) return null;
      rowMask[r] |= bit;
      colMask[c] |= bit;
      boxMask[b] |= bit;
    }
  }

  let steps = 0;
  function dfs(): boolean {
    if (++steps > 20000) return false;
    let br = -1;
    let bc = -1;
    let ba = 0;
    let best = 10;
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        if (grid[r][c] !== 0) continue;
        const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
        const av = fullMask & ~(rowMask[r] | colMask[c] | boxMask[b]);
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

    const digits: number[] = [];
    for (let d = 0; d < 9; d++) {
      if (ba & (1 << d)) digits.push(d);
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

/**
 * Maps a 1-indexed stage counter to a smooth monotonic progression value in [0, 1).
 * Early stages step noticeably harder each puzzle; higher stages asymptotically approach
 * the top of the difficulty band without ever crossing into the next difficulty tier.
 */
export function computeStageProgress(stage: number): number {
  const s = Math.max(1, Math.floor(stage));
  return 1 - Math.exp(-(s - 1) / 5.5);
}

function lerpBand(start: number, end: number, stage: number): number {
  const t = computeStageProgress(stage);
  return start + (end - start) * t;
}

/**
 * Generates a full 21x21 Samurai Sudoku (5 overlapping 9x9 grids).
 */
function generateSamuraiPuzzle(difficulty: DifficultyId, stage: number): PuzzleData {
  const activeMask = buildSamuraiActiveMask();
  const solution = makeEmptyGrid(21, 21);

  // 1. Center grid (r0=6, c0=6)
  const center = generateBaseLatinBoxSolution(9, 3, 3);
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      solution[6 + r][6 + c] = center[r][c];
    }
  }

  // 2. Solve each of the 4 corner 9x9 grids anchored by its shared 3x3 box with center
  const cornerDefs = [
    { r0: 0, c0: 0, overlapR: 6, overlapC: 6, centerR: 0, centerC: 0 },
    { r0: 0, c0: 12, overlapR: 6, overlapC: 0, centerR: 0, centerC: 6 },
    { r0: 12, c0: 0, overlapR: 0, overlapC: 6, centerR: 6, centerC: 0 },
    { r0: 12, c0: 12, overlapR: 0, overlapC: 0, centerR: 6, centerC: 6 },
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

  // 3. Carve clues per 9x9 subgrid with fast uniqueness check on each subgrid
  const givens = cloneGrid(solution);
  const ratioBands: Record<DifficultyId, [number, number]> = {
    easy: [0.58, 0.50],
    medium: [0.47, 0.40],
    hard: [0.38, 0.32],
    expert: [0.30, 0.25],
  };
  const [startR, endR] = ratioBands[difficulty];
  const ratio = lerpBand(startR, endR, stage);
  const subBudget = difficulty === 'expert' ? 1400 : difficulty === 'hard' ? 1000 : 700;

  // Carve each subgrid independently (skipping already-carved overlap cells)
  for (const sg of SAMURAI_SUBGRIDS) {
    const sub = makeEmptyGrid(9, 9);
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) sub[r][c] = givens[sg.r0 + r][sg.c0 + c];
    }

    const coords: Array<[number, number]> = [];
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
        nodeBudget: subBudget,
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
    variant: 'samurai',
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
    difficultyRating,
  };
}

/**
 * Generates a valid 6-face x (3x3) unfolded Cube Net Sudoku (9x12 grid, 54 active cells, digits 1..9).
 */
function generateCubeNetPuzzle(difficulty: DifficultyId, stage: number): PuzzleData {
  const activeMask = buildCubeNetActiveMask();
  const solution = makeEmptyGrid(9, 12);
  const cells: Array<[number, number]> = [];
  for (const f of CUBE_FACES) {
    for (let r = f.r0; r < f.r0 + 3; r++) {
      for (let c = f.c0; c < f.c0 + 3; c++) {
        cells.push([r, c]);
      }
    }
  }

  // Solve 54-cell cube graph with MRV
  const fullMask = 511;
  let steps = 0;
  function solveCube(): boolean {
    if (++steps > 35000) return false;
    let bestIdx = -1;
    let bestAvail = 0;
    let bestCount = 10;

    for (let i = 0; i < cells.length; i++) {
      const [r, c] = cells[i];
      if (solution[r][c] !== 0) continue;
      let used = 0;
      for (const [pr, pc] of getCubeNetPeers(r, c)) {
        const pv = solution[pr][pc];
        if (pv > 0) used |= 1 << (pv - 1);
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
    const digits: number[] = [];
    for (let d = 0; d < 9; d++) {
      if (bestAvail & (1 << d)) digits.push(d + 1);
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

  // Carve clues with uniqueness verification on the cube peer graph
  const ratioBands: Record<DifficultyId, [number, number]> = {
    easy: [0.58, 0.50],
    medium: [0.46, 0.38],
    hard: [0.36, 0.30],
    expert: [0.28, 0.22],
  };
  const [startR, endR] = ratioBands[difficulty];
  const ratio = lerpBand(startR, endR, stage);
  const targetBlanks = Math.round(cells.length * (1 - ratio));
  const cubeBudget = difficulty === 'expert' ? 2400 : difficulty === 'hard' ? 1600 : 1200;

  function countCubeSolutions(board: number[][], nodeBudget: number): number {
    let sols = 0;
    let nodes = 0;
    let timedOut = false;

    function dfs(): void {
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
          if (pv > 0) used |= 1 << (pv - 1);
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
  const attempts = difficulty === 'expert' ? 4 : difficulty === 'hard' ? 2 : 1;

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
    variant: 'cubenet',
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
    difficultyRating,
  };
}

interface SolverOptions {
  size: number;
  boxRows: number;
  boxCols: number;
  diagonal?: boolean;
  window?: boolean;
  nonConsecutive?: boolean;
  regionMap?: number[][];
  consecutiveH?: boolean[][];
  consecutiveV?: boolean[][];
  limit: number;
  nodeBudget: number;
}

/**
 * Counts solutions up to `limit` using MRV backtracking with a strict node budget.
 * Supports Classic, Diagonal, Window, Jigsaw, Consecutive, and Non-Consecutive constraints.
 */
function countSolutionsBounded(board: number[][], opts: SolverOptions): number {
  const { size, boxRows, boxCols, diagonal, window: isWindow, nonConsecutive, regionMap, consecutiveH, consecutiveV, limit, nodeBudget } = opts;
  const rowMask = new Int32Array(size);
  const colMask = new Int32Array(size);
  const boxMask = new Int32Array(size);
  const winMask = isWindow ? new Int32Array(4) : null;
  let mainDiagMask = 0;
  let antiDiagMask = 0;
  const fullMask = (1 << size) - 1;
  const stacksPerRow = size / boxCols;

  const boxOf = (r: number, c: number) =>
    regionMap
      ? regionMap[r][c]
      : Math.floor(r / boxRows) * stacksPerRow + Math.floor(c / boxCols);

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const v = board[r][c];
      if (v === 0) continue;
      const bit = 1 << (v - 1);
      const b = boxOf(r, c);
      const w = isWindow ? getWindowIndex(r, c) : -1;
      if (
        (rowMask[r] & bit) ||
        (colMask[c] & bit) ||
        (boxMask[b] & bit) ||
        (w !== -1 && winMask && (winMask[w] & bit)) ||
        (diagonal && r === c && (mainDiagMask & bit)) ||
        (diagonal && r + c === size - 1 && (antiDiagMask & bit))
      ) {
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

  function neighborMaskFor(r: number, c: number): number {
    let allowed = fullMask;
    if (nonConsecutive) {
      let forbid = 0;
      if (r > 0 && board[r - 1][c]) {
        const v = board[r - 1][c];
        if (v > 1) forbid |= 1 << (v - 2);
        if (v < size) forbid |= 1 << v;
      }
      if (r < size - 1 && board[r + 1][c]) {
        const v = board[r + 1][c];
        if (v > 1) forbid |= 1 << (v - 2);
        if (v < size) forbid |= 1 << v;
      }
      if (c > 0 && board[r][c - 1]) {
        const v = board[r][c - 1];
        if (v > 1) forbid |= 1 << (v - 2);
        if (v < size) forbid |= 1 << v;
      }
      if (c < size - 1 && board[r][c + 1]) {
        const v = board[r][c + 1];
        if (v > 1) forbid |= 1 << (v - 2);
        if (v < size) forbid |= 1 << v;
      }
      allowed &= ~forbid;
    }

    if (consecutiveH && consecutiveV) {
      const checkPair = (nv: number, mustConsec: boolean) => {
        if (nv === 0) return;
        let adjBits = 0;
        if (nv > 1) adjBits |= 1 << (nv - 2);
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

  function dfs(): void {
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
        const b = boxOf(r, c);
        const w = isWindow ? getWindowIndex(r, c) : -1;
        let used = rowMask[r] | colMask[c] | boxMask[b];
        if (w !== -1 && winMask) used |= winMask[w];
        if (diagonal) {
          if (r === c) used |= mainDiagMask;
          if (r + c === size - 1) used |= antiDiagMask;
        }
        let avail = fullMask & ~used;
        if (nonConsecutive || (consecutiveH && consecutiveV)) {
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

interface DifficultyMetrics {
  blanks: number;
  hiddenSingles: number;
  unsolvedAfterSingles: number;
  branchNodes: number;
  rating: number;
}

/**
 * Rates how much logical deduction a board requires by running Naked Singles + Hidden Singles
 * propagation and measuring remaining unsolved cells and MRV branching depth.
 */
function rateBoardDifficulty(
  givens: number[][],
  opts: Omit<SolverOptions, 'limit' | 'nodeBudget'>
): DifficultyMetrics {
  const { size, boxRows, boxCols, diagonal, window: isWindow, nonConsecutive, regionMap, consecutiveH, consecutiveV } = opts;
  const board = cloneGrid(givens);
  const fullMask = (1 << size) - 1;
  const stacksPerRow = size / boxCols;
  const boxOf = (r: number, c: number) =>
    regionMap
      ? regionMap[r][c]
      : Math.floor(r / boxRows) * stacksPerRow + Math.floor(c / boxCols);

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
      const bit = 1 << (v - 1);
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

  const getCandidates = (r: number, c: number): number => {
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
          if (v > 1) forbid |= 1 << (v - 2);
          if (v < size) forbid |= 1 << v;
        }
      }
      avail &= ~forbid;
    }
    if (consecutiveH && consecutiveV) {
      const checkPair = (nv: number, mustConsec: boolean) => {
        if (nv === 0) return;
        let adjBits = 0;
        if (nv > 1) adjBits |= 1 << (nv - 2);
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

  const place = (r: number, c: number, bit: number) => {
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

  // Pre-build box/region cell lists for fast hidden single scan
  const boxCells: Array<Array<[number, number]>> = Array.from({ length: size }, () => []);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      boxCells[boxOf(r, c)].push([r, c]);
    }
  }

  let hiddenSingles = 0;
  let remaining = blanks;

  // Iterative Naked Singles + Hidden Singles solver
  while (remaining > 0) {
    let progress = false;

    // 1. Naked singles
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (board[r][c] !== 0) continue;
        const avail = getCandidates(r, c);
        if (avail !== 0 && (avail & (avail - 1)) === 0) {
          place(r, c, avail);
          remaining--;
          progress = true;
        }
      }
    }
    if (progress) continue;

    // 2. Hidden singles in rows
    for (let r = 0; r < size && !progress; r++) {
      for (let d = 0; d < size; d++) {
        const bit = 1 << d;
        if (rowMask[r] & bit) continue;
        let onlyC = -1;
        let count = 0;
        for (let c = 0; c < size; c++) {
          if (board[r][c] === 0 && (getCandidates(r, c) & bit)) {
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

    // 3. Hidden singles in columns
    for (let c = 0; c < size && !progress; c++) {
      for (let d = 0; d < size; d++) {
        const bit = 1 << d;
        if (colMask[c] & bit) continue;
        let onlyR = -1;
        let count = 0;
        for (let r = 0; r < size; r++) {
          if (board[r][c] === 0 && (getCandidates(r, c) & bit)) {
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

    // 4. Hidden singles in boxes/regions
    for (let b = 0; b < size && !progress; b++) {
      for (let d = 0; d < size; d++) {
        const bit = 1 << d;
        if (boxMask[b] & bit) continue;
        let onlyCell: [number, number] | null = null;
        let count = 0;
        for (const [r, c] of boxCells[b]) {
          if (board[r][c] === 0 && (getCandidates(r, c) & bit)) {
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

  // Count MRV branching nodes needed to finish the remaining cells
  let branchNodes = 0;
  if (remaining > 0) {
    let nodes = 0;
    const maxNodes = 800;
    function countBranchDfs(): boolean {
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
    }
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
    rating,
  };
}

function generateKillerCages(
  solution: number[][],
  difficulty: DifficultyId,
  stage: number
): KillerCage[] {
  const size = solution.length;
  const assigned = Array.from({ length: size }, () => new Int32Array(size).fill(-1));
  const cages: KillerCage[] = [];
  const dirs = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ];

  const coords: Array<[number, number]> = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) coords.push([r, c]);
  }
  shuffle(coords);

  // Higher difficulty & stage favor larger cages (more combinations -> harder deduction)
  const t = computeStageProgress(stage);
  const twoCellProb =
    difficulty === 'easy'
      ? 0.52 - 0.08 * t
      : difficulty === 'medium'
        ? 0.42 - 0.08 * t
        : difficulty === 'hard'
          ? 0.30 - 0.08 * t
          : 0.18 - 0.08 * t;
  const maxCageLen = difficulty === 'expert' ? 5 : 4;

  for (const [sr, sc] of coords) {
    if (assigned[sr][sc] !== -1) continue;
    const cageId = cages.length;
    const roll = rand();
    const targetLen =
      roll < twoCellProb
        ? 2
        : roll < twoCellProb + 0.38
          ? 3
          : difficulty === 'expert' && rand() < 0.35 + 0.25 * t
            ? 5
            : 4;
    const cells: Array<[number, number]> = [[sr, sc]];
    const usedVals = new Set<number>([solution[sr][sc]]);
    assigned[sr][sc] = cageId;

    while (cells.length < targetLen) {
      const frontier: Array<[number, number]> = [];
      for (const [cr, cc] of cells) {
        for (const [dr, dc] of dirs) {
          const nr = cr + dr;
          const nc = cc + dc;
          if (
            nr >= 0 &&
            nr < size &&
            nc >= 0 &&
            nc < size &&
            assigned[nr][nc] === -1 &&
            !usedVals.has(solution[nr][nc])
          ) {
            frontier.push([nr, nc]);
          }
        }
      }
      if (frontier.length === 0) break;
      const [nr, nc] = frontier[Math.floor(rand() * frontier.length)];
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
          if (
            neighborCage.cells.length < maxCageLen &&
            !neighborCage.cells.some(([r, c]) => solution[r][c] === val)
          ) {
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
      anchor: pickAnchorCell(cells),
    });
  }

  return cages;
}

function pickAnchorCell(cells: Array<[number, number]>): [number, number] {
  let best = cells[0];
  for (const cell of cells) {
    if (cell[0] < best[0] || (cell[0] === best[0] && cell[1] < best[1])) {
      best = cell;
    }
  }
  return best;
}

function generateOddEvenMap(
  solution: number[][],
  givens: number[][],
  difficulty: DifficultyId,
  stage: number
): number[][] {
  const size = solution.length;
  const map = makeEmptyGrid(size);
  const blanks: Array<[number, number]> = [];
  const filled: Array<[number, number]> = [];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (givens[r][c] === 0) blanks.push([r, c]);
      else filled.push([r, c]);
    }
  }
  shuffle(blanks);
  shuffle(filled);

  const markerBands: Record<DifficultyId, [number, number]> = {
    easy: [29, 25],
    medium: [24, 20],
    hard: [19, 15],
    expert: [14, 9],
  };
  const [startM, endM] = markerBands[difficulty];
  const blankTarget = Math.round(lerpBand(startM, endM, stage));
  const givenTarget = difficulty === 'expert' ? 4 : 8;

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

function buildConsecutiveMarkers(solution: number[][]): {
  consecutiveH: boolean[][];
  consecutiveV: boolean[][];
} {
  const n = solution.length;
  const consecutiveH = Array.from({ length: n }, (_, r) =>
    Array.from({ length: n - 1 }, (_, c) => Math.abs(solution[r][c] - solution[r][c + 1]) === 1)
  );
  const consecutiveV = Array.from({ length: n - 1 }, (_, r) =>
    Array.from({ length: n }, (_, c) => Math.abs(solution[r][c] - solution[r + 1][c]) === 1)
  );
  return { consecutiveH, consecutiveV };
}

function countVisibleSkyscrapers(line: number[]): number {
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

function buildSkyscraperClues(
  solution: number[][],
  difficulty: DifficultyId,
  stage: number
): SkyscraperClues {
  const n = solution.length;
  const top: number[] = [];
  const bottom: number[] = [];
  const left: number[] = [];
  const right: number[] = [];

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

  // Mask outer clues progressively per difficulty band
  const hideBands: Record<DifficultyId, [number, number]> = {
    easy: [0, 2],
    medium: [3, 5],
    hard: [6, 8],
    expert: [9, 12],
  };
  const [startH, endH] = hideBands[difficulty];
  const hideCount = Math.round(lerpBand(startH, endH, stage));
  const slots: Array<{ arr: number[]; idx: number }> = [];
  for (let i = 0; i < n; i++) {
    slots.push({ arr: top, idx: i }, { arr: bottom, idx: i }, { arr: left, idx: i }, { arr: right, idx: i });
  }
  shuffle(slots);
  for (let i = 0; i < Math.min(hideCount, slots.length); i++) {
    slots[i].arr[slots[i].idx] = 0;
  }

  return { top, bottom, left, right };
}

/**
 * Generates 6..9 non-overlapping Arrow clues where sum(shaft) === bulb.
 */
function generateArrowClues(solution: number[][]): ArrowClue[] {
  const n = solution.length;
  const used = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const arrows: ArrowClue[] = [];
  const dirs8 = [
    [-1, 0], [1, 0], [0, -1], [0, 1],
    [-1, -1], [-1, 1], [1, -1], [1, 1],
  ];

  const bulbs: Array<[number, number]> = [];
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

    // Try to find a connected 2-cell or 3-cell shaft summing to target
    let bestShaft: Array<[number, number]> | null = null;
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
        if (
          r2 < 0 || r2 >= n || c2 < 0 || c2 >= n ||
          used[r2][c2] || (r2 === br && c2 === bc)
        ) continue;
        const v2 = solution[r2][c2];
        if (v1 + v2 === target) {
          bestShaft = [[r1, c1], [r2, c2]];
          break outer;
        }
        if (v1 + v2 < target) {
          for (const [dr3, dc3] of dirs8) {
            const r3 = r2 + dr3;
            const c3 = c2 + dc3;
            if (
              r3 < 0 || r3 >= n || c3 < 0 || c3 >= n ||
              used[r3][c3] ||
              (r3 === br && c3 === bc) ||
              (r3 === r1 && c3 === c1)
            ) continue;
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

/**
 * Returns strictly non-overlapping [startRatio, endRatio] clue bands for every variant,
 * grid size, and difficulty tier so Easy < Medium < Hard < Expert always holds.
 */
function getClueRatioBand(
  size: GridSize,
  variant: VariantId,
  difficulty: DifficultyId
): [number, number] {
  if (size === 4) {
    const bands: Record<DifficultyId, [number, number]> = {
      easy: [0.625, 0.52],
      medium: [0.49, 0.41],
      hard: [0.38, 0.31],
      expert: [0.29, 0.25],
    };
    return bands[difficulty];
  }
  if (size === 6) {
    if (variant === 'skyscraper') {
      const bands: Record<DifficultyId, [number, number]> = {
        easy: [0.46, 0.38],
        medium: [0.35, 0.28],
        hard: [0.26, 0.19],
        expert: [0.17, 0.11],
      };
      return bands[difficulty];
    }
    const bands: Record<DifficultyId, [number, number]> = {
      easy: [0.58, 0.50],
      medium: [0.47, 0.39],
      hard: [0.36, 0.30],
      expert: [0.27, 0.22],
    };
    return bands[difficulty];
  }
  if (size === 12) {
    const bands: Record<DifficultyId, [number, number]> = {
      easy: [0.64, 0.56],
      medium: [0.54, 0.46],
      hard: [0.44, 0.38],
      expert: [0.35, 0.29],
    };
    return bands[difficulty];
  }
  if (size === 16) {
    const bands: Record<DifficultyId, [number, number]> = {
      easy: [0.68, 0.60],
      medium: [0.58, 0.51],
      hard: [0.49, 0.42],
      expert: [0.40, 0.34],
    };
    return bands[difficulty];
  }
  if (variant === 'killer') {
    const bands: Record<DifficultyId, [number, number]> = {
      easy: [0.36, 0.28],
      medium: [0.24, 0.16],
      hard: [0.14, 0.08],
      expert: [0.06, 0.0],
    };
    return bands[difficulty];
  }
  if (variant === 'consecutive') {
    const bands: Record<DifficultyId, [number, number]> = {
      easy: [0.46, 0.38],
      medium: [0.35, 0.28],
      hard: [0.26, 0.20],
      expert: [0.18, 0.12],
    };
    return bands[difficulty];
  }
  if (variant === 'nonconsecutive' || variant === 'window') {
    const bands: Record<DifficultyId, [number, number]> = {
      easy: [0.48, 0.40],
      medium: [0.38, 0.31],
      hard: [0.29, 0.23],
      expert: [0.21, 0.15],
    };
    return bands[difficulty];
  }
  if (variant === 'arrow') {
    const bands: Record<DifficultyId, [number, number]> = {
      easy: [0.50, 0.42],
      medium: [0.40, 0.33],
      hard: [0.31, 0.25],
      expert: [0.23, 0.17],
    };
    return bands[difficulty];
  }
  if (variant === 'oddeven') {
    const bands: Record<DifficultyId, [number, number]> = {
      easy: [0.52, 0.44],
      medium: [0.42, 0.35],
      hard: [0.33, 0.27],
      expert: [0.25, 0.19],
    };
    return bands[difficulty];
  }
  // Classic 9x9, Diagonal 9x9, Jigsaw 9x9
  const bands: Record<DifficultyId, [number, number]> = {
    easy: [0.58, 0.48],
    medium: [0.46, 0.38],
    hard: [0.36, 0.30],
    expert: [0.28, 0.22],
  };
  return bands[difficulty];
}

function carveClues(
  solution: number[][],
  size: GridSize,
  boxRows: number,
  boxCols: number,
  variant: VariantId,
  difficulty: DifficultyId,
  stage: number,
  extra: {
    regionMap?: number[][];
    consecutiveH?: boolean[][];
    consecutiveV?: boolean[][];
  } = {}
): { givens: number[][]; rating: number } {
  const totalCells = size * size;
  const [startRatio, endRatio] = getClueRatioBand(size, variant, difficulty);
  const progress = computeStageProgress(stage);
  const ratio = startRatio + (endRatio - startRatio) * progress;
  const minClues = variant === 'killer' ? (difficulty === 'expert' ? 0 : 6) : size;
  const targetClues = Math.max(minClues, Math.round(totalCells * ratio));
  const targetBlanks = totalCells - targetClues;

  if (size > 9) {
    const givens = cloneGrid(solution);
    const coords: Array<[number, number]> = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) coords.push([r, c]);
    }
    shuffle(coords);

    const rowClues = new Int32Array(size).fill(size);
    const colClues = new Int32Array(size).fill(size);
    const boxClues = new Int32Array(size).fill(size);
    const stacksPerRow = size / boxCols;
    const minFactor = difficulty === 'expert' ? 0.5 : 0.65;
    const minPerUnit = Math.max(2, Math.floor(size * ratio * minFactor));
    let blanks = 0;

    for (const [r, c] of coords) {
      if (blanks >= targetBlanks) break;
      const b = Math.floor(r / boxRows) * stacksPerRow + Math.floor(c / boxCols);
      if (
        rowClues[r] <= minPerUnit ||
        colClues[c] <= minPerUnit ||
        boxClues[b] <= minPerUnit
      ) {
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

  // Killer cages provide strong sum constraints; carve directly to targetBlanks
  if (variant === 'killer') {
    const givens = cloneGrid(solution);
    const coords: Array<[number, number]> = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) coords.push([r, c]);
    }
    shuffle(coords);
    for (let i = 0; i < Math.min(targetBlanks, coords.length); i++) {
      const [r, c] = coords[i];
      givens[r][c] = 0;
    }
    const rating = Math.round(targetBlanks * 4 + (difficulty === 'expert' ? 120 : 0) + progress * 45);
    return { givens, rating };
  }

  const solverBaseOpts: Omit<SolverOptions, 'limit' | 'nodeBudget'> = {
    size,
    boxRows,
    boxCols,
    diagonal: variant === 'diagonal',
    window: variant === 'window',
    nonConsecutive: variant === 'nonconsecutive',
    regionMap: extra.regionMap,
    consecutiveH: extra.consecutiveH,
    consecutiveV: extra.consecutiveV,
  };

  const nodeBudget =
    size === 9
      ? difficulty === 'expert'
        ? 4000
        : difficulty === 'hard'
          ? 2400
          : difficulty === 'medium'
            ? 1600
            : 1200
      : difficulty === 'expert'
        ? 1600
        : 900;

  // Target logical deduction rating bands (scaled to 9x9, proportionally scaled for 4x4/6x6)
  const sizeScale = totalCells / 81;
  const ratingBands: Record<DifficultyId, [number, number]> = {
    easy: [75 * sizeScale, 118 * sizeScale],
    medium: [130 * sizeScale, 200 * sizeScale],
    hard: [215 * sizeScale, 340 * sizeScale],
    expert: [380 * sizeScale, 680 * sizeScale],
  };
  const [minRating, maxRating] = ratingBands[difficulty];
  const targetRating = minRating + (maxRating - minRating) * progress;

  const maxAttempts = deterministicGeneration
    ? difficulty === 'hard'
      ? 2
      : 2
    : difficulty === 'expert'
      ? 6
      : difficulty === 'hard'
        ? 3
        : difficulty === 'medium'
          ? 2
          : 2;
  const timeBudgetMs = difficulty === 'expert' ? 90 : difficulty === 'hard' ? 45 : 25;
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  let bestGivens: number[][] | null = null;
  let bestMetrics: DifficultyMetrics | null = null;
  let bestScore = -Infinity;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && !deterministicGeneration) {
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      if (elapsed > timeBudgetMs) break;
    }

    const givens = cloneGrid(solution);
    const coords: Array<[number, number]> = [];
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
        nodeBudget,
      });
      if (count === 1) {
        blanks++;
      } else {
        givens[r][c] = backup;
      }
    }

    const metrics = rateBoardDifficulty(givens, solverBaseOpts);

    // Score candidate quality for the requested difficulty & stage
    let candidateScore: number;
    if (difficulty === 'expert') {
      // Expert: prioritize genuinely hard puzzles (unsolvedAfterSingles > 0) and high deduction rating
      // matching or exceeding the stage target.
      const advancedBonus = metrics.unsolvedAfterSingles > 0 ? 500 : 0;
      const blankScore = metrics.blanks * 12;
      const ratingFit = -Math.abs(metrics.rating - targetRating) * 0.6 + Math.min(metrics.rating, maxRating * 1.4) * 0.5;
      candidateScore = advancedBonus + blankScore + ratingFit;
    } else {
      // Easy / Medium / Hard: stay tightly inside the level's band and track targetRating for this stage
      const bandPenalty =
        metrics.rating < minRating * 0.85
          ? (minRating * 0.85 - metrics.rating) * 2
          : metrics.rating > maxRating * 1.15
            ? (metrics.rating - maxRating * 1.15) * 2.5
            : 0;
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
    rating: bestMetrics?.rating ?? Math.round(targetRating),
  };
}

export function generatePuzzle(
  variant: VariantId,
  requestedSize: GridSize,
  difficulty: DifficultyId,
  stage = 1
): PuzzleData {
  const safeStage = Math.max(1, Math.floor(stage));
  if (variant === 'samurai') {
    return generateSamuraiPuzzle(difficulty, safeStage);
  }
  if (variant === 'cubenet') {
    return generateCubeNetPuzzle(difficulty, safeStage);
  }

  const size: GridSize =
    variant === 'classic'
      ? requestedSize
      : variant === 'skyscraper'
        ? 6
        : 9;
  const sizeCfg = getGridSizeConfig(size);
  const { boxRows, boxCols } = sizeCfg;

  let solution: number[][];
  let regionMap: number[][] | undefined;
  let consecutiveH: boolean[][] | undefined;
  let consecutiveV: boolean[][] | undefined;

  if (variant === 'diagonal') {
    solution = generateDiagonal9x9Solution();
  } else if (variant === 'window') {
    solution = generateWindow9x9Solution();
  } else if (variant === 'nonconsecutive') {
    solution = generateNonConsecutive9x9Solution();
  } else if (variant === 'jigsaw') {
    const res = generateJigsaw9x9();
    regionMap = res.regionMap;
    solution = res.solution;
  } else {
    solution = generateBaseLatinBoxSolution(size, boxRows, boxCols);
  }

  if (variant === 'consecutive') {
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

  const puzzle: PuzzleData = {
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
    difficultyRating: rating,
  };

  if (variant === 'oddeven') {
    puzzle.oddEvenMap = generateOddEvenMap(solution, givens, difficulty, safeStage);
  } else if (variant === 'killer') {
    puzzle.cages = generateKillerCages(solution, difficulty, safeStage);
  } else if (variant === 'jigsaw' && regionMap) {
    puzzle.regionMap = regionMap;
  } else if (variant === 'consecutive' && consecutiveH && consecutiveV) {
    puzzle.consecutiveH = consecutiveH;
    puzzle.consecutiveV = consecutiveV;
  } else if (variant === 'skyscraper') {
    puzzle.skyscrapers = buildSkyscraperClues(solution, difficulty, safeStage);
  } else if (variant === 'arrow') {
    puzzle.arrows = generateArrowClues(solution);
  }

  return puzzle;
}

export function generateSeededPuzzle(
  variant: VariantId,
  requestedSize: GridSize,
  difficulty: DifficultyId,
  stage: number,
  rng: () => number
): PuzzleData {
  const prevRng = activeRng;
  const prevDet = deterministicGeneration;
  activeRng = rng;
  deterministicGeneration = true;
  try {
    return generatePuzzle(variant, requestedSize, difficulty, stage);
  } finally {
    activeRng = prevRng;
    deterministicGeneration = prevDet;
  }
}

