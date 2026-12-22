import { PuzzleData } from '../types';

/** 4 overlapping 3x3 inner windows for Window (Hyper) Sudoku */
export const WINDOW_BOXES: Array<{ r0: number; c0: number }> = [
  { r0: 1, c0: 1 },
  { r0: 1, c0: 5 },
  { r0: 5, c0: 1 },
  { r0: 5, c0: 5 },
];

/** 5 overlapping 9x9 subgrids for Samurai Sudoku on a 21x21 coordinate space */
export const SAMURAI_SUBGRIDS: Array<{ id: number; r0: number; c0: number }> = [
  { id: 0, r0: 0, c0: 0 },   // Top-Left
  { id: 1, r0: 0, c0: 12 },  // Top-Right
  { id: 2, r0: 6, c0: 6 },   // Center
  { id: 3, r0: 12, c0: 0 },  // Bottom-Left
  { id: 4, r0: 12, c0: 12 }, // Bottom-Right
];

export type CubeFaceId = 'U' | 'L' | 'F' | 'R' | 'B' | 'D';

export interface CubeFaceDef {
  id: CubeFaceId;
  r0: number;
  c0: number;
}

/** 6 faces of an unfolded 3x3-per-face cube net on a 9x12 grid */
export const CUBE_FACES: CubeFaceDef[] = [
  { id: 'U', r0: 0, c0: 3 },
  { id: 'L', r0: 3, c0: 0 },
  { id: 'F', r0: 3, c0: 3 },
  { id: 'R', r0: 3, c0: 6 },
  { id: 'B', r0: 3, c0: 9 },
  { id: 'D', r0: 6, c0: 3 },
];

export function isActiveCell(puzzle: PuzzleData, r: number, c: number): boolean {
  if (r < 0 || r >= puzzle.rows || c < 0 || c >= puzzle.cols) return false;
  if (!puzzle.activeMask) return true;
  return puzzle.activeMask[r][c];
}

export function buildSamuraiActiveMask(): boolean[][] {
  const mask = Array.from({ length: 21 }, () => new Array<boolean>(21).fill(false));
  for (const sg of SAMURAI_SUBGRIDS) {
    for (let r = sg.r0; r < sg.r0 + 9; r++) {
      for (let c = sg.c0; c < sg.c0 + 9; c++) {
        mask[r][c] = true;
      }
    }
  }
  return mask;
}

export function buildCubeNetActiveMask(): boolean[][] {
  const mask = Array.from({ length: 9 }, () => new Array<boolean>(12).fill(false));
  for (const f of CUBE_FACES) {
    for (let r = f.r0; r < f.r0 + 3; r++) {
      for (let c = f.c0; c < f.c0 + 3; c++) {
        mask[r][c] = true;
      }
    }
  }
  return mask;
}

export function isSamuraiOverlapCell(r: number, c: number): boolean {
  let count = 0;
  for (const sg of SAMURAI_SUBGRIDS) {
    if (r >= sg.r0 && r < sg.r0 + 9 && c >= sg.c0 && c < sg.c0 + 9) count++;
  }
  return count > 1;
}

export function getWindowIndex(r: number, c: number): number {
  for (let i = 0; i < WINDOW_BOXES.length; i++) {
    const w = WINDOW_BOXES[i];
    if (r >= w.r0 && r < w.r0 + 3 && c >= w.c0 && c < w.c0 + 3) {
      return i;
    }
  }
  return -1;
}

export function getCubeFaceAt(r: number, c: number): CubeFaceDef | null {
  for (const f of CUBE_FACES) {
    if (r >= f.r0 && r < f.r0 + 3 && c >= f.c0 && c < f.c0 + 3) {
      return f;
    }
  }
  return null;
}

/**
 * A 3D cube ring slice is an ordered cycle of 4 face-segments (each 3 cells).
 * Adjacent segments in the cycle share a folded cube edge and cannot repeat digits.
 */
export interface CubeRingSlice {
  id: string;
  /** 4 segments in cyclic order around the cube, each containing 3 [r, c] cells */
  segments: Array<Array<[number, number]>>;
}

let cachedCubeRings: CubeRingSlice[] | null = null;

export function getCubeRings(): CubeRingSlice[] {
  if (cachedCubeRings) return cachedCubeRings;
  const rings: CubeRingSlice[] = [];

  // 1. Equatorial rings (L -> F -> R -> B), k = 0,1,2
  for (let k = 0; k < 3; k++) {
    rings.push({
      id: `eq-${k}`,
      segments: [
        [[3 + k, 0], [3 + k, 1], [3 + k, 2]],     // L row k
        [[3 + k, 3], [3 + k, 4], [3 + k, 5]],     // F row k
        [[3 + k, 6], [3 + k, 7], [3 + k, 8]],     // R row k
        [[3 + k, 9], [3 + k, 10], [3 + k, 11]],   // B row k
      ],
    });
  }

  // 2. Front-Back meridian rings (U -> F -> D -> B), k = 0,1,2
  for (let k = 0; k < 3; k++) {
    const bk = 2 - k;
    rings.push({
      id: `fb-${k}`,
      segments: [
        [[0, 3 + k], [1, 3 + k], [2, 3 + k]],       // U col k
        [[3, 3 + k], [4, 3 + k], [5, 3 + k]],       // F col k
        [[6, 3 + k], [7, 3 + k], [8, 3 + k]],       // D col k
        [[5, 9 + bk], [4, 9 + bk], [3, 9 + bk]],    // B col 2-k (bottom to top)
      ],
    });
  }

  // 3. Left-Right meridian rings (U -> R -> D -> L), k = 0,1,2
  for (let k = 0; k < 3; k++) {
    const rk = 2 - k;
    rings.push({
      id: `lr-${k}`,
      segments: [
        [[k, 3], [k, 4], [k, 5]],                   // U row k
        [[3, 6 + rk], [4, 6 + rk], [5, 6 + rk]],    // R col 2-k
        [[6 + rk, 5], [6 + rk, 4], [6 + rk, 3]],    // D row 2-k
        [[5, k], [4, k], [3, k]],                   // L col k
      ],
    });
  }

  cachedCubeRings = rings;
  return rings;
}

/**
 * Precomputed peer map for the 54 cells of the 3x3-per-face Cube Net.
 * Every cell has exactly 20 peers: 8 on its own 3x3 face + 6 on each of its 2 wrapping rings
 * (the 2 adjacent faces along each ring).
 */
let cachedCubePeers: Map<string, Array<[number, number]>> | null = null;

export function getCubeNetPeers(r: number, c: number): Array<[number, number]> {
  if (!cachedCubePeers) {
    cachedCubePeers = new Map();
    const rings = getCubeRings();
    for (const face of CUBE_FACES) {
      for (let rr = face.r0; rr < face.r0 + 3; rr++) {
        for (let cc = face.c0; cc < face.c0 + 3; cc++) {
          const peerSet = new Set<string>();
          // Same 3x3 face
          for (let fr = face.r0; fr < face.r0 + 3; fr++) {
            for (let fc = face.c0; fc < face.c0 + 3; fc++) {
              if (fr !== rr || fc !== cc) peerSet.add(`${fr},${fc}`);
            }
          }
          // Adjacent segments on each ring containing (rr, cc)
          for (const ring of rings) {
            const segIdx = ring.segments.findIndex((seg) =>
              seg.some(([sr, sc]) => sr === rr && sc === cc)
            );
            if (segIdx !== -1) {
              const prevSeg = ring.segments[(segIdx + 3) % 4];
              const nextSeg = ring.segments[(segIdx + 1) % 4];
              for (const [pr, pc] of prevSeg) peerSet.add(`${pr},${pc}`);
              for (const [nr, nc] of nextSeg) peerSet.add(`${nr},${nc}`);
            }
          }
          const arr: Array<[number, number]> = [];
          peerSet.forEach((key) => {
            const [pr, pc] = key.split(',').map(Number);
            arr.push([pr, pc]);
          });
          cachedCubePeers.set(`${rr},${cc}`, arr);
        }
      }
    }
  }
  return cachedCubePeers.get(`${r},${c}`) ?? [];
}

/**
 * Returns all constraint peer cells of (r, c) for any Sudoku variant.
 * Used consistently by board highlighting, auto-clear notes, and validation.
 */
export function getPeers(
  puzzle: PuzzleData,
  r: number,
  c: number
): Array<[number, number]> {
  if (!isActiveCell(puzzle, r, c)) return [];

  if (puzzle.variant === 'cubenet') {
    return getCubeNetPeers(r, c);
  }

  const peerSet = new Set<string>();
  const add = (rr: number, cc: number) => {
    if (rr === r && cc === c) return;
    peerSet.add(`${rr},${cc}`);
  };

  if (puzzle.variant === 'samurai') {
    for (const sg of SAMURAI_SUBGRIDS) {
      if (r >= sg.r0 && r < sg.r0 + 9 && c >= sg.c0 && c < sg.c0 + 9) {
        for (let i = 0; i < 9; i++) {
          add(r, sg.c0 + i);
          add(sg.r0 + i, c);
        }
        const br0 = sg.r0 + Math.floor((r - sg.r0) / 3) * 3;
        const bc0 = sg.c0 + Math.floor((c - sg.c0) / 3) * 3;
        for (let rr = br0; rr < br0 + 3; rr++) {
          for (let cc = bc0; cc < bc0 + 3; cc++) add(rr, cc);
        }
      }
    }
  } else {
    const { size, boxRows, boxCols, variant } = puzzle;
    for (let i = 0; i < size; i++) {
      add(r, i);
      add(i, c);
    }

    if (variant === 'jigsaw' && puzzle.regionMap) {
      const reg = puzzle.regionMap[r][c];
      for (let rr = 0; rr < size; rr++) {
        for (let cc = 0; cc < size; cc++) {
          if (puzzle.regionMap[rr][cc] === reg) add(rr, cc);
        }
      }
    } else {
      const br0 = Math.floor(r / boxRows) * boxRows;
      const bc0 = Math.floor(c / boxCols) * boxCols;
      for (let rr = br0; rr < br0 + boxRows; rr++) {
        for (let cc = bc0; cc < bc0 + boxCols; cc++) add(rr, cc);
      }
    }

    if (variant === 'diagonal') {
      if (r === c) {
        for (let i = 0; i < size; i++) add(i, i);
      }
      if (r + c === size - 1) {
        for (let i = 0; i < size; i++) add(i, size - 1 - i);
      }
    }

    if (variant === 'window') {
      const wIdx = getWindowIndex(r, c);
      if (wIdx !== -1) {
        const w = WINDOW_BOXES[wIdx];
        for (let rr = w.r0; rr < w.r0 + 3; rr++) {
          for (let cc = w.c0; cc < w.c0 + 3; cc++) add(rr, cc);
        }
      }
    }

    if (variant === 'killer' && puzzle.cages) {
      const cage = puzzle.cages.find((cg) =>
        cg.cells.some(([cr, cc]) => cr === r && cc === c)
      );
      if (cage) {
        for (const [cr, cc] of cage.cells) add(cr, cc);
      }
    }
  }

  const out: Array<[number, number]> = [];
  peerSet.forEach((key) => {
    const [pr, pc] = key.split(',').map(Number);
    out.push([pr, pc]);
  });
  return out;
}

/**
 * Curated 9x9 Jigsaw (Irregular) region templates.
 * Each template has 9 orthogonally connected regions of exactly 9 cells each,
 * and is randomly rotated/flipped/relabeled on every puzzle generation.
 */
export const JIGSAW_TEMPLATES: number[][][] = [
  // Template 0: Sweeping stepped waves
  [
    [0, 0, 0, 0, 1, 1, 1, 2, 2],
    [0, 0, 0, 1, 1, 1, 2, 2, 2],
    [0, 0, 3, 1, 1, 2, 2, 2, 5],
    [3, 3, 3, 1, 4, 4, 2, 5, 5],
    [3, 3, 3, 4, 4, 4, 5, 5, 5],
    [3, 3, 6, 4, 4, 7, 5, 5, 5],
    [6, 6, 6, 4, 4, 7, 7, 8, 8],
    [6, 6, 6, 7, 7, 7, 8, 8, 8],
    [6, 6, 7, 7, 7, 8, 8, 8, 8],
  ],
  // Template 1: Pinwheel symmetry
  [
    [0, 0, 0, 0, 0, 1, 1, 1, 1],
    [0, 0, 2, 2, 0, 1, 1, 1, 1],
    [0, 2, 2, 2, 2, 2, 1, 3, 3],
    [4, 2, 2, 5, 5, 5, 3, 3, 3],
    [4, 4, 5, 5, 5, 5, 5, 3, 3],
    [4, 4, 4, 5, 6, 6, 6, 3, 3],
    [4, 4, 7, 6, 6, 6, 6, 6, 8],
    [4, 7, 7, 7, 7, 8, 6, 8, 8],
    [7, 7, 7, 7, 8, 8, 8, 8, 8],
  ],
  // Template 2: Interlocking L-blocks & center cross
  [
    [0, 0, 0, 0, 1, 1, 1, 1, 2],
    [0, 0, 0, 1, 1, 1, 2, 2, 2],
    [0, 0, 3, 3, 1, 1, 2, 2, 2],
    [3, 3, 3, 3, 4, 2, 2, 5, 5],
    [3, 3, 3, 4, 4, 4, 5, 5, 5],
    [6, 6, 4, 4, 4, 4, 4, 5, 8],
    [6, 6, 6, 7, 7, 5, 5, 5, 8],
    [6, 6, 6, 7, 7, 7, 8, 8, 8],
    [6, 7, 7, 7, 7, 8, 8, 8, 8],
  ],
];
