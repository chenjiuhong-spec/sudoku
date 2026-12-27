import { Language, PuzzleData, digitToSymbol } from './types';
import { getBundle } from './i18n';
import {
  CUBE_FACES,
  SAMURAI_SUBGRIDS,
  WINDOW_BOXES,
  getPeers,
  isActiveCell,
  isSamuraiOverlapCell,
} from './sudoku/rules';

export interface BoardRenderState {
  puzzle: PuzzleData;
  values: number[][];
  notes: Set<number>[][];
  wrongMask: boolean[][];
  selectedRow: number;
  selectedCol: number;
  highlightSameDigits: boolean;
  paused: boolean;
  language: Language;
}

interface CellPulse {
  row: number;
  col: number;
  t: number; // 0..1
  kind: 'place' | 'mistake' | 'hint' | 'unit';
}

interface Sparkle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

const JIGSAW_PALETTE = [
  'rgba(254, 243, 199, 0.55)',
  'rgba(219, 234, 254, 0.50)',
  'rgba(220, 252, 231, 0.55)',
  'rgba(252, 231, 243, 0.52)',
  'rgba(237, 233, 254, 0.55)',
  'rgba(255, 237, 213, 0.55)',
  'rgba(207, 250, 254, 0.55)',
  'rgba(241, 245, 249, 0.72)',
  'rgba(236, 252, 203, 0.55)',
];

export class BoardCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private onSelectCell: (row: number, col: number) => void;
  private onZoomChange?: (zoom: number) => void;

  private cssWidth = 360;
  private cssHeight = 360;
  private dpr = 1;
  private pulses: CellPulse[] = [];
  private sparkles: Sparkle[] = [];
  private cageIdGrid: number[][] | null = null;
  private lastPuzzleRef: PuzzleData | null = null;

  // Pan & zoom (used primarily for Samurai 21x21)
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private dragging = false;
  private dragMoved = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private panStartX = 0;
  private panStartY = 0;

  constructor(
    canvas: HTMLCanvasElement,
    onSelectCell: (row: number, col: number) => void,
    onZoomChange?: (zoom: number) => void
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D context');
    this.ctx = ctx;
    this.onSelectCell = onSelectCell;
    this.onZoomChange = onZoomChange;

    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointercancel', this.handlePointerUp);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  public destroy(): void {
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerUp);
    this.canvas.removeEventListener('wheel', this.handleWheel);
  }

  public resize(targetW: number, targetH: number): void {
    const w = Math.max(200, Math.floor(targetW));
    const h = Math.max(180, Math.floor(targetH));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.cssWidth === w && this.cssHeight === h && this.dpr === dpr) return;
    this.cssWidth = w;
    this.cssHeight = h;
    this.dpr = dpr;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.clampPan();
  }

  public resetView(): void {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.onZoomChange?.(this.zoom);
  }

  public setZoom(nextZoom: number): void {
    const clamped = Math.max(1, Math.min(2.6, Math.round(nextZoom * 100) / 100));
    if (clamped === this.zoom) return;
    this.zoom = clamped;
    this.clampPan();
    this.onZoomChange?.(this.zoom);
  }

  public zoomIn(): void {
    this.setZoom(this.zoom + 0.4);
  }

  public zoomOut(): void {
    this.setZoom(this.zoom - 0.4);
  }

  public getZoom(): number {
    return this.zoom;
  }

  private clampPan(): void {
    if (this.zoom <= 1.001) {
      this.panX = 0;
      this.panY = 0;
      return;
    }
    const maxPanX = (this.cssWidth * (this.zoom - 1)) / 2;
    const maxPanY = (this.cssHeight * (this.zoom - 1)) / 2;
    this.panX = Math.max(-maxPanX, Math.min(maxPanX, this.panX));
    this.panY = Math.max(-maxPanY, Math.min(maxPanY, this.panY));
  }

  public triggerPulse(
    row: number,
    col: number,
    kind: 'place' | 'mistake' | 'hint' | 'unit'
  ): void {
    this.pulses.push({ row, col, t: 0, kind });
  }

  public triggerVictoryBurst(): void {
    const colors = ['#2E58B8', '#3B82F6', '#60A5FA', '#10B981', '#F59E0B'];
    for (let i = 0; i < 42; i++) {
      const angle = (Math.PI * 2 * i) / 42 + Math.random() * 0.25;
      const speed = 70 + Math.random() * 160;
      this.sparkles.push({
        x: this.cssWidth * 0.5,
        y: this.cssHeight * 0.5,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 40,
        size: 3 + Math.random() * 4,
        color: colors[i % colors.length],
        life: 0,
        maxLife: 0.75 + Math.random() * 0.5,
      });
    }
  }

  public clearAnimations(): void {
    this.pulses = [];
    this.sparkles = [];
  }

  public update(dt: number): void {
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i];
      const speed = p.kind === 'unit' ? 2.4 : 3.2;
      p.t += dt * speed;
      if (p.t >= 1) this.pulses.splice(i, 1);
    }

    for (let i = this.sparkles.length - 1; i >= 0; i--) {
      const s = this.sparkles[i];
      s.life += dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vy += 260 * dt;
      if (s.life >= s.maxLife) this.sparkles.splice(i, 1);
    }
  }

  private computeLayout(puzzle: PuzzleData): {
    originX: number;
    originY: number;
    cell: number;
    boardW: number;
    boardH: number;
  } {
    const isSky = puzzle.variant === 'skyscraper';
    const isCube = puzzle.variant === 'cubenet';
    const marginCells = isSky ? 0.92 : isCube ? 0.52 : 0;
    const pad = 4;
    const effCols = puzzle.cols + marginCells * 2;
    const effRows = puzzle.rows + marginCells * 2;
    const cell = Math.min(
      (this.cssWidth - pad * 2) / effCols,
      (this.cssHeight - pad * 2) / effRows
    );
    const boardW = cell * puzzle.cols;
    const boardH = cell * puzzle.rows;
    const originX = (this.cssWidth - boardW) / 2;
    const originY = (this.cssHeight - boardH) / 2;
    return { originX, originY, cell, boardW, boardH };
  }

  private screenToBoard(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const cx = this.cssWidth / 2;
    const cy = this.cssHeight / 2;
    const bx = (sx - cx - this.panX) / this.zoom + cx;
    const by = (sy - cy - this.panY) / this.zoom + cy;
    return { x: bx, y: by };
  }

  private handlePointerDown = (ev: PointerEvent): void => {
    if (!this.lastPuzzleRef) return;
    if (this.lastPuzzleRef.variant === 'samurai' && this.zoom > 1.01) {
      this.dragging = true;
      this.dragMoved = false;
      this.dragStartX = ev.clientX;
      this.dragStartY = ev.clientY;
      this.panStartX = this.panX;
      this.panStartY = this.panY;
      try {
        this.canvas.setPointerCapture(ev.pointerId);
      } catch {
        // Ignore capture failures
      }
      return;
    }
    this.selectCellAtPointer(ev.clientX, ev.clientY);
  };

  private handlePointerMove = (ev: PointerEvent): void => {
    if (!this.dragging) return;
    const dx = ev.clientX - this.dragStartX;
    const dy = ev.clientY - this.dragStartY;
    if (Math.hypot(dx, dy) > 6) {
      this.dragMoved = true;
    }
    if (this.dragMoved) {
      this.panX = this.panStartX + dx;
      this.panY = this.panStartY + dy;
      this.clampPan();
    }
  };

  private handlePointerUp = (ev: PointerEvent): void => {
    if (!this.dragging) return;
    const wasTap = !this.dragMoved;
    this.dragging = false;
    this.dragMoved = false;
    try {
      this.canvas.releasePointerCapture(ev.pointerId);
    } catch {
      // Ignore
    }
    if (wasTap) {
      this.selectCellAtPointer(ev.clientX, ev.clientY);
    }
  };

  private handleWheel = (ev: WheelEvent): void => {
    if (!this.lastPuzzleRef || this.lastPuzzleRef.variant !== 'samurai') return;
    ev.preventDefault();
    const delta = ev.deltaY < 0 ? 0.25 : -0.25;
    this.setZoom(this.zoom + delta);
  };

  private selectCellAtPointer(clientX: number, clientY: number): void {
    const puzzle = this.lastPuzzleRef;
    if (!puzzle) return;
    const { x, y } = this.screenToBoard(clientX, clientY);
    const { originX, originY, cell } = this.computeLayout(puzzle);
    const col = Math.floor((x - originX) / cell);
    const row = Math.floor((y - originY) / cell);
    if (isActiveCell(puzzle, row, col)) {
      this.onSelectCell(row, col);
    }
  }

  private ensureCageLookup(puzzle: PuzzleData): void {
    if (this.lastPuzzleRef === puzzle) return;
    this.lastPuzzleRef = puzzle;
    if (puzzle.variant !== 'samurai') {
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
    }
    if (puzzle.variant === 'killer' && puzzle.cages) {
      const grid = Array.from({ length: puzzle.rows }, () =>
        new Array<number>(puzzle.cols).fill(-1)
      );
      for (const cage of puzzle.cages) {
        for (const [r, c] of cage.cells) {
          grid[r][c] = cage.id;
        }
      }
      this.cageIdGrid = grid;
    } else {
      this.cageIdGrid = null;
    }
  }

  public render(state: BoardRenderState): void {
    const { puzzle, values, notes, wrongMask, selectedRow, selectedCol, language } = state;
    this.ensureCageLookup(puzzle);

    const ctx = this.ctx;
    const bundle = getBundle(language);
    const { originX, originY, cell, boardW, boardH } = this.computeLayout(puzzle);

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // Base crisp white card fill
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

    if (state.paused) {
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(4, 4, this.cssWidth - 8, this.cssHeight - 8);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.strokeRect(4, 4, this.cssWidth - 8, this.cssHeight - 8);

      ctx.fillStyle = '#64748B';
      ctx.font = `600 ${Math.round(Math.min(this.cssWidth, this.cssHeight) * 0.065)}px "VarelaRound", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(bundle.pausedOverlay, this.cssWidth / 2, this.cssHeight / 2);
      ctx.restore();
      return;
    }

    // Apply pan & zoom transform around canvas center
    ctx.save();
    if (this.zoom !== 1 || this.panX !== 0 || this.panY !== 0) {
      ctx.translate(this.cssWidth / 2 + this.panX, this.cssHeight / 2 + this.panY);
      ctx.scale(this.zoom, this.zoom);
      ctx.translate(-this.cssWidth / 2, -this.cssHeight / 2);
    }

    // Build peer lookup set for selected cell
    const peerKeys = new Set<string>();
    if (selectedRow >= 0 && selectedCol >= 0 && isActiveCell(puzzle, selectedRow, selectedCol)) {
      for (const [pr, pc] of getPeers(puzzle, selectedRow, selectedCol)) {
        peerKeys.add(`${pr},${pc}`);
      }
    }
    const selVal =
      selectedRow >= 0 && selectedCol >= 0 && isActiveCell(puzzle, selectedRow, selectedCol)
        ? values[selectedRow][selectedCol]
        : 0;

    // 1. Cell background fills
    for (let r = 0; r < puzzle.rows; r++) {
      for (let c = 0; c < puzzle.cols; c++) {
        if (!isActiveCell(puzzle, r, c)) continue;
        const x = originX + c * cell;
        const y = originY + r * cell;

        // Variant base tints
        if (puzzle.variant === 'jigsaw' && puzzle.regionMap) {
          ctx.fillStyle = JIGSAW_PALETTE[puzzle.regionMap[r][c] % JIGSAW_PALETTE.length];
          ctx.fillRect(x, y, cell, cell);
        } else if (puzzle.variant === 'diagonal' && (r === c || r + c === puzzle.size - 1)) {
          ctx.fillStyle = '#F2F6FF';
          ctx.fillRect(x, y, cell, cell);
        } else if (puzzle.variant === 'samurai' && isSamuraiOverlapCell(r, c)) {
          ctx.fillStyle = '#FFFBEB';
          ctx.fillRect(x, y, cell, cell);
        } else if (puzzle.variant === 'cubenet') {
          ctx.fillStyle = '#F8FAFC';
          ctx.fillRect(x, y, cell, cell);
        }

        // Window (Hyper) 4 shaded 3x3 boxes
        if (puzzle.variant === 'window') {
          const inWin = WINDOW_BOXES.some(
            (w) => r >= w.r0 && r < w.r0 + 3 && c >= w.c0 && c < w.c0 + 3
          );
          if (inWin) {
            ctx.fillStyle = '#EEF2FF';
            ctx.fillRect(x, y, cell, cell);
          }
        }

        const isSelected = r === selectedRow && c === selectedCol;
        const isPeer = peerKeys.has(`${r},${c}`);
        const isSameDigit =
          state.highlightSameDigits &&
          selVal > 0 &&
          values[r][c] === selVal &&
          !isSelected;
        const isWrong = wrongMask[r][c];

        if (isPeer) {
          ctx.fillStyle = 'rgba(219, 234, 254, 0.72)';
          ctx.fillRect(x, y, cell, cell);
        }
        if (isSameDigit) {
          ctx.fillStyle = '#C7E0FC';
          ctx.fillRect(x, y, cell, cell);
        }
        if (isSelected) {
          ctx.fillStyle = '#A9D6FF';
          ctx.fillRect(x, y, cell, cell);
        }
        if (isWrong) {
          ctx.fillStyle = isSelected ? '#FCA5A5' : '#FEE2E2';
          ctx.fillRect(x, y, cell, cell);
        }
      }
    }

    // 2. Unit & cell pulse overlays
    for (const p of this.pulses) {
      if (!isActiveCell(puzzle, p.row, p.col)) continue;
      const x = originX + p.col * cell;
      const y = originY + p.row * cell;
      const alpha = (1 - p.t) * (p.kind === 'unit' ? 0.35 : 0.45);
      if (p.kind === 'mistake') {
        ctx.fillStyle = `rgba(239, 68, 68, ${alpha})`;
      } else if (p.kind === 'hint') {
        ctx.fillStyle = `rgba(16, 185, 129, ${alpha})`;
      } else {
        ctx.fillStyle = `rgba(59, 130, 246, ${alpha})`;
      }
      ctx.fillRect(x, y, cell, cell);
    }

    // 3. Variant under-digit overlays: Odd-Even, Diagonal, Window frames, Arrows
    if (puzzle.variant === 'oddeven' && puzzle.oddEvenMap) {
      this.renderOddEvenMarkers(ctx, puzzle, originX, originY, cell);
    }
    if (puzzle.variant === 'diagonal') {
      ctx.save();
      ctx.strokeStyle = 'rgba(46, 88, 184, 0.18)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(originX + 4, originY + 4);
      ctx.lineTo(originX + boardW - 4, originY + boardH - 4);
      ctx.moveTo(originX + boardW - 4, originY + 4);
      ctx.lineTo(originX + 4, originY + boardH - 4);
      ctx.stroke();
      ctx.restore();
    }
    if (puzzle.variant === 'window') {
      ctx.save();
      ctx.strokeStyle = 'rgba(99, 102, 241, 0.55)';
      ctx.lineWidth = 1.6;
      for (const w of WINDOW_BOXES) {
        ctx.strokeRect(
          originX + w.c0 * cell + 1.5,
          originY + w.r0 * cell + 1.5,
          cell * 3 - 3,
          cell * 3 - 3
        );
      }
      ctx.restore();
    }
    if (puzzle.variant === 'arrow' && puzzle.arrows) {
      this.renderArrows(ctx, puzzle, originX, originY, cell);
    }

    // 4. Grid lines & variant boundaries
    if (puzzle.variant === 'jigsaw' && puzzle.regionMap) {
      this.renderJigsawGrid(ctx, puzzle, originX, originY, cell, boardW, boardH);
    } else if (puzzle.variant === 'samurai') {
      this.renderSamuraiGrid(ctx, originX, originY, cell);
    } else if (puzzle.variant === 'cubenet') {
      this.renderCubeNetGrid(ctx, originX, originY, cell, bundle.cubeFaces);
    } else {
      this.renderStandardGrid(ctx, puzzle, originX, originY, cell, boardW, boardH);
    }

    // 5. Over-grid variant markers: Killer cages, Consecutive bars, Skyscraper outer clues
    if (puzzle.variant === 'killer' && puzzle.cages && this.cageIdGrid) {
      this.renderKillerCages(ctx, puzzle, values, originX, originY, cell);
    }
    if (puzzle.variant === 'consecutive' && puzzle.consecutiveH && puzzle.consecutiveV) {
      this.renderConsecutiveBars(ctx, puzzle, originX, originY, cell);
    }
    if (puzzle.variant === 'skyscraper' && puzzle.skyscrapers) {
      this.renderSkyscraperClues(ctx, puzzle, values, originX, originY, cell);
    }

    // 6. Digits & Pencil Notes
    const isKiller = puzzle.variant === 'killer';
    const sizeScale = isKiller
      ? 0.53
      : puzzle.variant === 'samurai'
        ? 0.62
        : puzzle.maxDigit <= 6
          ? 0.62
          : puzzle.maxDigit === 9
            ? 0.6
            : puzzle.maxDigit === 12
              ? 0.58
              : 0.56;
    const digitFontPx = Math.max(8, Math.round(cell * sizeScale));
    const killerOffsetY = isKiller ? cell * 0.13 : 0;

    for (let r = 0; r < puzzle.rows; r++) {
      for (let c = 0; c < puzzle.cols; c++) {
        if (!isActiveCell(puzzle, r, c)) continue;
        const val = values[r][c];
        const cx = originX + (c + 0.5) * cell;
        const cy = originY + (r + 0.5) * cell + killerOffsetY;

        if (val > 0) {
          const isGiven = puzzle.givens[r][c] > 0;
          const isWrong = wrongMask[r][c];
          let shakeX = 0;
          let scale = 1;
          for (const p of this.pulses) {
            if (p.row === r && p.col === c) {
              if (p.kind === 'mistake') {
                shakeX = Math.sin(p.t * Math.PI * 5) * (1 - p.t) * 4;
              } else if (p.kind === 'place' || p.kind === 'hint') {
                scale = 1 + Math.sin(p.t * Math.PI) * 0.16;
              }
            }
          }

          ctx.save();
          ctx.translate(cx + shakeX, cy);
          if (scale !== 1) ctx.scale(scale, scale);
          ctx.font = `${isGiven ? '600' : '500'} ${digitFontPx}px "VarelaRound", -apple-system, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = isWrong
            ? '#DC2626'
            : isGiven
              ? '#111827'
              : '#2E58B8';
          ctx.fillText(digitToSymbol(val), 0, 1);
          ctx.restore();
        } else if (notes[r][c].size > 0) {
          this.renderCellNotes(
            ctx,
            notes[r][c],
            originX + c * cell,
            originY + r * cell,
            cell,
            puzzle.maxDigit,
            isKiller
          );
        }
      }
    }

    ctx.restore(); // end pan/zoom

    // 7. Victory sparkles (screen space)
    for (const s of this.sparkles) {
      const alpha = Math.max(0, 1 - s.life / s.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }

  private renderStandardGrid(
    ctx: CanvasRenderingContext2D,
    puzzle: PuzzleData,
    originX: number,
    originY: number,
    cell: number,
    boardW: number,
    boardH: number
  ): void {
    const size = puzzle.size;
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < size; i++) {
      if (i % puzzle.boxCols !== 0) {
        const x = Math.round(originX + i * cell) + 0.5;
        ctx.moveTo(x, originY);
        ctx.lineTo(x, originY + boardH);
      }
      if (i % puzzle.boxRows !== 0) {
        const y = Math.round(originY + i * cell) + 0.5;
        ctx.moveTo(originX, y);
        ctx.lineTo(originX + boardW, y);
      }
    }
    ctx.stroke();

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = size >= 12 ? 1.8 : 2.1;
    ctx.beginPath();
    for (let c = puzzle.boxCols; c < size; c += puzzle.boxCols) {
      const x = Math.round(originX + c * cell);
      ctx.moveTo(x, originY);
      ctx.lineTo(x, originY + boardH);
    }
    for (let r = puzzle.boxRows; r < size; r += puzzle.boxRows) {
      const y = Math.round(originY + r * cell);
      ctx.moveTo(originX, y);
      ctx.lineTo(originX + boardW, y);
    }
    ctx.stroke();

    ctx.strokeStyle = puzzle.variant === 'nonconsecutive' ? '#4338CA' : '#1E293B';
    ctx.lineWidth = 2.4;
    ctx.strokeRect(originX, originY, boardW, boardH);
  }

  private renderJigsawGrid(
    ctx: CanvasRenderingContext2D,
    puzzle: PuzzleData,
    originX: number,
    originY: number,
    cell: number,
    boardW: number,
    boardH: number
  ): void {
    const reg = puzzle.regionMap!;
    const n = puzzle.size;

    // Thin inner lines
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const x = originX + c * cell;
        const y = originY + r * cell;
        if (c < n - 1 && reg[r][c] === reg[r][c + 1]) {
          const lx = Math.round(x + cell) + 0.5;
          ctx.moveTo(lx, y);
          ctx.lineTo(lx, y + cell);
        }
        if (r < n - 1 && reg[r][c] === reg[r + 1][c]) {
          const ly = Math.round(y + cell) + 0.5;
          ctx.moveTo(x, ly);
          ctx.lineTo(x + cell, ly);
        }
      }
    }
    ctx.stroke();

    // Bold irregular region dividers
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const x = originX + c * cell;
        const y = originY + r * cell;
        if (c < n - 1 && reg[r][c] !== reg[r][c + 1]) {
          const lx = Math.round(x + cell);
          ctx.moveTo(lx, y);
          ctx.lineTo(lx, y + cell);
        }
        if (r < n - 1 && reg[r][c] !== reg[r + 1][c]) {
          const ly = Math.round(y + cell);
          ctx.moveTo(x, ly);
          ctx.lineTo(x + cell, ly);
        }
      }
    }
    ctx.stroke();

    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 2.6;
    ctx.strokeRect(originX, originY, boardW, boardH);
  }

  private renderSamuraiGrid(
    ctx: CanvasRenderingContext2D,
    originX: number,
    originY: number,
    cell: number
  ): void {
    // Draw each 9x9 subgrid cleanly
    for (const sg of SAMURAI_SUBGRIDS) {
      const gx = originX + sg.c0 * cell;
      const gy = originY + sg.r0 * cell;
      const gw = cell * 9;
      const gh = cell * 9;

      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      for (let i = 1; i < 9; i++) {
        if (i % 3 !== 0) {
          const x = gx + i * cell;
          ctx.moveTo(x, gy);
          ctx.lineTo(x, gy + gh);
          const y = gy + i * cell;
          ctx.moveTo(gx, y);
          ctx.lineTo(gx + gw, y);
        }
      }
      ctx.stroke();

      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 3; i < 9; i += 3) {
        const x = gx + i * cell;
        ctx.moveTo(x, gy);
        ctx.lineTo(x, gy + gh);
        const y = gy + i * cell;
        ctx.moveTo(gx, y);
        ctx.lineTo(gx + gw, y);
      }
      ctx.stroke();

      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 2.1;
      ctx.strokeRect(gx, gy, gw, gh);
    }
  }

  private renderCubeNetGrid(
    ctx: CanvasRenderingContext2D,
    originX: number,
    originY: number,
    cell: number,
    faceLabels: { U: string; L: string; F: string; R: string; B: string; D: string }
  ): void {
    // Thin inner lines & bold face outlines
    for (const f of CUBE_FACES) {
      const fx = originX + f.c0 * cell;
      const fy = originY + f.r0 * cell;
      const fw = cell * 3;
      const fh = cell * 3;

      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < 3; i++) {
        ctx.moveTo(fx + i * cell, fy);
        ctx.lineTo(fx + i * cell, fy + fh);
        ctx.moveTo(fx, fy + i * cell);
        ctx.lineTo(fx + fw, fy + i * cell);
      }
      ctx.stroke();

      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 2.2;
      ctx.strokeRect(fx, fy, fw, fh);

      // Subtle watermark face tag in top-right corner of the face
      const tagPx = Math.max(6, Math.round(cell * 0.20));
      ctx.save();
      ctx.font = `700 ${tagPx}px "VarelaRound", sans-serif`;
      ctx.fillStyle = 'rgba(100, 116, 139, 0.55)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(faceLabels[f.id], fx + fw - 2.5, fy + 1.5);
      ctx.restore();
    }

    // Color-coded 3D wrap-around fold edge bars + pair letters (A..G)
    const edges: Array<{
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      lx: number;
      ly: number;
      color: string;
      tag: string;
    }> = [
      // A: U top <-> B top
      { x1: 3, y1: 0, x2: 6, y2: 0, lx: 4.5, ly: -0.26, color: '#8B5CF6', tag: 'A' },
      { x1: 9, y1: 3, x2: 12, y2: 3, lx: 10.5, ly: 2.74, color: '#8B5CF6', tag: 'A' },
      // B: U left <-> L top
      { x1: 3, y1: 0, x2: 3, y2: 3, lx: 2.72, ly: 1.5, color: '#10B981', tag: 'B' },
      { x1: 0, y1: 3, x2: 3, y2: 3, lx: 1.5, ly: 2.74, color: '#10B981', tag: 'B' },
      // C: U right <-> R top
      { x1: 6, y1: 0, x2: 6, y2: 3, lx: 6.28, ly: 1.5, color: '#F59E0B', tag: 'C' },
      { x1: 6, y1: 3, x2: 9, y2: 3, lx: 7.5, ly: 2.74, color: '#F59E0B', tag: 'C' },
      // D: D bottom <-> B bottom
      { x1: 3, y1: 9, x2: 6, y2: 9, lx: 4.5, ly: 9.28, color: '#F43F5E', tag: 'D' },
      { x1: 9, y1: 6, x2: 12, y2: 6, lx: 10.5, ly: 6.28, color: '#F43F5E', tag: 'D' },
      // E: D left <-> L bottom
      { x1: 3, y1: 6, x2: 3, y2: 9, lx: 2.72, ly: 7.5, color: '#06B6D4', tag: 'E' },
      { x1: 0, y1: 6, x2: 3, y2: 6, lx: 1.5, ly: 6.28, color: '#06B6D4', tag: 'E' },
      // F: D right <-> R bottom
      { x1: 6, y1: 6, x2: 6, y2: 9, lx: 6.28, ly: 7.5, color: '#F97316', tag: 'F' },
      { x1: 6, y1: 6, x2: 9, y2: 6, lx: 7.5, ly: 6.28, color: '#F97316', tag: 'F' },
      // G: L left <-> B right
      { x1: 0, y1: 3, x2: 0, y2: 6, lx: -0.26, ly: 4.5, color: '#2563EB', tag: 'G' },
      { x1: 12, y1: 3, x2: 12, y2: 6, lx: 12.26, ly: 4.5, color: '#2563EB', tag: 'G' },
    ];

    const badgeFont = Math.max(8, Math.round(cell * 0.3));
    ctx.save();
    ctx.lineCap = 'round';
    ctx.font = `700 ${badgeFont}px "SpaceMono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const e of edges) {
      ctx.strokeStyle = e.color;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(originX + e.x1 * cell, originY + e.y1 * cell);
      ctx.lineTo(originX + e.x2 * cell, originY + e.y2 * cell);
      ctx.stroke();

      const bx = originX + e.lx * cell;
      const by = originY + e.ly * cell;
      ctx.fillStyle = e.color;
      ctx.fillText(e.tag, bx, by);
    }
    ctx.restore();
  }

  private renderOddEvenMarkers(
    ctx: CanvasRenderingContext2D,
    puzzle: PuzzleData,
    originX: number,
    originY: number,
    cell: number
  ): void {
    const map = puzzle.oddEvenMap!;
    for (let r = 0; r < puzzle.rows; r++) {
      for (let c = 0; c < puzzle.cols; c++) {
        const marker = map[r][c];
        if (marker === 0) continue;
        const cx = originX + (c + 0.5) * cell;
        const cy = originY + (r + 0.5) * cell;
        if (marker === 1) {
          ctx.beginPath();
          ctx.arc(cx, cy, cell * 0.37, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(79, 70, 229, 0.13)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(79, 70, 229, 0.32)';
          ctx.lineWidth = 1.25;
          ctx.stroke();
        } else {
          const s = cell * 0.68;
          this.roundRectPath(ctx, cx - s / 2, cy - s / 2, s, s, cell * 0.12);
          ctx.fillStyle = 'rgba(217, 119, 6, 0.13)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(217, 119, 6, 0.32)';
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }
      }
    }
  }

  private renderConsecutiveBars(
    ctx: CanvasRenderingContext2D,
    puzzle: PuzzleData,
    originX: number,
    originY: number,
    cell: number
  ): void {
    const cH = puzzle.consecutiveH!;
    const cV = puzzle.consecutiveV!;
    const n = puzzle.size;
    const barLong = cell * 0.34;
    const barThick = Math.max(5, cell * 0.14);

    ctx.save();
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1.6;

    // Horizontal neighbors -> vertical bar on shared vertical edge
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n - 1; c++) {
        if (!cH[r][c]) continue;
        const ex = originX + (c + 1) * cell;
        const ey = originY + (r + 0.5) * cell;
        this.roundRectPath(
          ctx,
          ex - barThick / 2,
          ey - barLong / 2,
          barThick,
          barLong,
          barThick / 2
        );
        ctx.fill();
        ctx.stroke();
      }
    }

    // Vertical neighbors -> horizontal bar on shared horizontal edge
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n; c++) {
        if (!cV[r][c]) continue;
        const ex = originX + (c + 0.5) * cell;
        const ey = originY + (r + 1) * cell;
        this.roundRectPath(
          ctx,
          ex - barLong / 2,
          ey - barThick / 2,
          barLong,
          barThick,
          barThick / 2
        );
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private renderSkyscraperClues(
    ctx: CanvasRenderingContext2D,
    puzzle: PuzzleData,
    values: number[][],
    originX: number,
    originY: number,
    cell: number
  ): void {
    const sky = puzzle.skyscrapers!;
    const n = puzzle.size;
    const fontPx = Math.max(11, Math.round(cell * 0.38));

    ctx.save();
    ctx.font = `700 ${fontPx}px "SpaceMono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const colSolved = (c: number) => {
      for (let r = 0; r < n; r++) {
        if (values[r][c] !== puzzle.solution[r][c]) return false;
      }
      return true;
    };
    const rowSolved = (r: number) => {
      for (let c = 0; c < n; c++) {
        if (values[r][c] !== puzzle.solution[r][c]) return false;
      }
      return true;
    };

    for (let c = 0; c < n; c++) {
      const done = colSolved(c);
      const cx = originX + (c + 0.5) * cell;
      if (sky.top[c] > 0) {
        ctx.fillStyle = done ? '#059669' : '#2E58B8';
        ctx.fillText(String(sky.top[c]), cx, originY - cell * 0.44);
      }
      if (sky.bottom[c] > 0) {
        ctx.fillStyle = done ? '#059669' : '#2E58B8';
        ctx.fillText(String(sky.bottom[c]), cx, originY + n * cell + cell * 0.44);
      }
    }

    for (let r = 0; r < n; r++) {
      const done = rowSolved(r);
      const cy = originY + (r + 0.5) * cell;
      if (sky.left[r] > 0) {
        ctx.fillStyle = done ? '#059669' : '#2E58B8';
        ctx.fillText(String(sky.left[r]), originX - cell * 0.44, cy);
      }
      if (sky.right[r] > 0) {
        ctx.fillStyle = done ? '#059669' : '#2E58B8';
        ctx.fillText(String(sky.right[r]), originX + n * cell + cell * 0.44, cy);
      }
    }
    ctx.restore();
  }

  private renderArrows(
    ctx: CanvasRenderingContext2D,
    puzzle: PuzzleData,
    originX: number,
    originY: number,
    cell: number
  ): void {
    const arrows = puzzle.arrows!;
    const bulbR = cell * 0.37;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const arrow of arrows) {
      const [br, bc] = arrow.bulb;
      const bx = originX + (bc + 0.5) * cell;
      const by = originY + (br + 0.5) * cell;

      // Bulb circle
      ctx.beginPath();
      ctx.arc(bx, by, bulbR, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(14, 116, 144, 0.11)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(14, 116, 144, 0.55)';
      ctx.lineWidth = 2;
      ctx.stroke();

      if (arrow.shaft.length === 0) continue;
      const pts = arrow.shaft.map(([sr, sc]) => ({
        x: originX + (sc + 0.5) * cell,
        y: originY + (sr + 0.5) * cell,
      }));

      // Start shaft at the circumference of the bulb circle
      const dx0 = pts[0].x - bx;
      const dy0 = pts[0].y - by;
      const len0 = Math.hypot(dx0, dy0) || 1;
      const startX = bx + (dx0 / len0) * bulbR;
      const startY = by + (dy0 / len0) * bulbR;

      ctx.beginPath();
      ctx.moveTo(startX, startY);
      for (const pt of pts) {
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.strokeStyle = 'rgba(14, 116, 144, 0.48)';
      ctx.lineWidth = Math.max(2.2, cell * 0.08);
      ctx.stroke();

      // Arrowhead at the last shaft cell
      const tip = pts[pts.length - 1];
      const prev = pts.length >= 2 ? pts[pts.length - 2] : { x: bx, y: by };
      const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
      const headLen = cell * 0.24;

      ctx.beginPath();
      ctx.moveTo(
        tip.x - Math.cos(ang - 0.55) * headLen,
        tip.y - Math.sin(ang - 0.55) * headLen
      );
      ctx.lineTo(tip.x, tip.y);
      ctx.lineTo(
        tip.x - Math.cos(ang + 0.55) * headLen,
        tip.y - Math.sin(ang + 0.55) * headLen
      );
      ctx.strokeStyle = 'rgba(14, 116, 144, 0.65)';
      ctx.lineWidth = Math.max(2.2, cell * 0.08);
      ctx.stroke();
    }

    ctx.restore();
  }

  private renderCellNotes(
    ctx: CanvasRenderingContext2D,
    cellNotes: Set<number>,
    x: number,
    y: number,
    cell: number,
    maxDigit: number,
    isKiller: boolean
  ): void {
    const cols = maxDigit === 4 ? 2 : maxDigit === 6 ? 3 : maxDigit === 9 ? 3 : 4;
    const rows = Math.ceil(maxDigit / cols);
    const topInset = isKiller ? cell * 0.24 : cell * 0.08;
    const padX = cell * 0.08;
    const padB = cell * 0.06;
    const availW = cell - padX * 2;
    const availH = cell - topInset - padB;
    const subW = availW / cols;
    const subH = availH / rows;
    const fontPx = Math.max(6, Math.floor(Math.min(subW, subH) * 0.84));

    ctx.save();
    ctx.font = `600 ${fontPx}px "VarelaRound", sans-serif`;
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    cellNotes.forEach((d) => {
      const idx = d - 1;
      const nr = Math.floor(idx / cols);
      const nc = idx % cols;
      const nx = x + padX + (nc + 0.5) * subW;
      const ny = y + topInset + (nr + 0.5) * subH;
      ctx.fillText(digitToSymbol(d), nx, ny);
    });
    ctx.restore();
  }

  private renderKillerCages(
    ctx: CanvasRenderingContext2D,
    puzzle: PuzzleData,
    values: number[][],
    originX: number,
    originY: number,
    cell: number
  ): void {
    const cages = puzzle.cages;
    const idGrid = this.cageIdGrid;
    if (!cages || !idGrid) return;

    const inset = Math.max(2.5, cell * 0.085);
    const size = puzzle.size;

    ctx.save();
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 1.1;
    ctx.setLineDash([3.5, 2.5]);

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const cid = idGrid[r][c];
        if (cid === -1) continue;
        const x = originX + c * cell;
        const y = originY + r * cell;

        const sameTop = r > 0 && idGrid[r - 1][c] === cid;
        const sameBottom = r < size - 1 && idGrid[r + 1][c] === cid;
        const sameLeft = c > 0 && idGrid[r][c - 1] === cid;
        const sameRight = c < size - 1 && idGrid[r][c + 1] === cid;

        ctx.beginPath();
        if (!sameTop) {
          ctx.moveTo(sameLeft ? x : x + inset, y + inset);
          ctx.lineTo(sameRight ? x + cell : x + cell - inset, y + inset);
        }
        if (!sameBottom) {
          ctx.moveTo(sameLeft ? x : x + inset, y + cell - inset);
          ctx.lineTo(sameRight ? x + cell : x + cell - inset, y + cell - inset);
        }
        if (!sameLeft) {
          ctx.moveTo(x + inset, sameTop ? y : y + inset);
          ctx.lineTo(x + inset, sameBottom ? y + cell : y + cell - inset);
        }
        if (!sameRight) {
          ctx.moveTo(x + cell - inset, sameTop ? y : y + inset);
          ctx.lineTo(x + cell - inset, sameBottom ? y + cell : y + cell - inset);
        }
        ctx.stroke();
      }
    }

    ctx.setLineDash([]);
    const badgeFont = Math.max(8, Math.round(cell * 0.25));
    ctx.font = `700 ${badgeFont}px "SpaceMono", monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    for (const cage of cages) {
      const [ar, ac] = cage.anchor;
      const x = originX + ac * cell + 2.5;
      const y = originY + ar * cell + 2;

      let allFilled = true;
      let currentSum = 0;
      for (const [cr, cc] of cage.cells) {
        if (values[cr][cc] === 0) {
          allFilled = false;
        } else {
          currentSum += values[cr][cc];
        }
      }
      const sumWrong = allFilled && currentSum !== cage.sum;
      const label = String(cage.sum);
      const tw = ctx.measureText(label).width;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fillRect(x - 1, y - 0.5, tw + 2.5, badgeFont + 1);
      ctx.fillStyle = sumWrong ? '#DC2626' : '#334155';
      ctx.fillText(label, x, y);
    }

    ctx.restore();
  }

  private roundRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}
