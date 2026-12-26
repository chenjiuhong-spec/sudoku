export interface FireworksOptions {
  onBurst?: (intensity: number) => void;
}

type BurstStyle = 'peony' | 'willow' | 'ring' | 'chrysanthemum';

interface Rocket {
  x: number;
  y: number;
  vx: number;
  vy: number;
  targetY: number;
  color: string;
  secondaryColor: string;
  style: BurstStyle;
  intensity: number;
  trail: Array<{ x: number; y: number }>;
}

interface Spark {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  color: string;
  size: number;
  life: number;
  maxLife: number;
  drag: number;
  gravity: number;
  twinkle: boolean;
  twinklePhase: number;
}

interface Confetti {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  color: string;
  angle: number;
  spin: number;
  flipPhase: number;
  flipSpeed: number;
  swayPhase: number;
  swayAmp: number;
  life: number;
  maxLife: number;
}

interface Flash {
  x: number;
  y: number;
  radius: number;
  color: string;
  life: number;
  maxLife: number;
}

interface ScheduledLaunch {
  delay: number;
  fromX: number; // normalized 0..1
  targetX: number; // normalized 0..1
  targetY: number; // normalized 0..1
  style: BurstStyle;
  intensity: number;
  paletteIndex: number;
}

const FIREWORK_PALETTES: Array<[string, string]> = [
  ['#60A5FA', '#FEF08A'], // Sky blue + warm gold
  ['#F59E0B', '#FDE68A'], // Amber gold + champagne
  ['#F43F5E', '#FDA4AF'], // Rose crimson + blush pink
  ['#34D399', '#A7F3D0'], // Emerald + mint
  ['#A78BFA', '#F472B6'], // Violet + magenta
  ['#38BDF8', '#FFFFFF'], // Cyan + bright starlight
];

const CONFETTI_COLORS = [
  '#3B82F6',
  '#F59E0B',
  '#10B981',
  '#F43F5E',
  '#8B5CF6',
  '#06B6D4',
  '#FBBF24',
  '#EC4899',
];

const MAX_SPARKS = 340;
const MAX_CONFETTI = 90;

export class FireworksOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private container: HTMLElement;
  private onBurst?: (intensity: number) => void;

  private width = 360;
  private height = 640;
  private dpr = 1;

  private active = false;
  private elapsed = 0;
  private nextAmbientBurst = 0;
  private queue: ScheduledLaunch[] = [];

  private rockets: Rocket[] = [];
  private sparks: Spark[] = [];
  private confetti: Confetti[] = [];
  private flashes: Flash[] = [];

  constructor(
    canvas: HTMLCanvasElement,
    container: HTMLElement,
    options?: FireworksOptions
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize fireworks 2D context');
    this.ctx = ctx;
    this.container = container;
    this.onBurst = options?.onBurst;
  }

  public isActive(): boolean {
    return (
      this.active ||
      this.rockets.length > 0 ||
      this.sparks.length > 0 ||
      this.confetti.length > 0 ||
      this.flashes.length > 0
    );
  }

  public resize(): void {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(200, Math.round(rect.width || window.innerWidth));
    const h = Math.max(300, Math.round(rect.height || window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.width === w && this.height === h && this.dpr === dpr) return;

    this.width = w;
    this.height = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
  }

  public start(): void {
    this.resize();
    this.active = true;
    this.elapsed = 0;
    this.rockets = [];
    this.sparks = [];
    this.confetti = [];
    this.flashes = [];
    this.canvas.classList.remove('hidden');

    // Immediate celebratory twin burst in upper & lower sky + confetti shower
    this.detonate(
      this.width * 0.5,
      this.height * 0.10,
      FIREWORK_PALETTES[1][0],
      FIREWORK_PALETTES[1][1],
      'chrysanthemum',
      1.15
    );
    this.detonate(
      this.width * 0.22,
      this.height * 0.12,
      FIREWORK_PALETTES[0][0],
      FIREWORK_PALETTES[0][1],
      'peony',
      0.95
    );
    this.spawnConfettiWave(38);

    // Choreographed rockets aimed into the open upper & lower sky around the result card
    this.queue = [
      { delay: 0.12, fromX: 0.84, targetX: 0.78, targetY: 0.11, style: 'ring', intensity: 1.05, paletteIndex: 2 },
      { delay: 0.34, fromX: 0.18, targetX: 0.24, targetY: 0.90, style: 'peony', intensity: 0.95, paletteIndex: 3 },
      { delay: 0.55, fromX: 0.50, targetX: 0.52, targetY: 0.09, style: 'willow', intensity: 1.2, paletteIndex: 1 },
      { delay: 0.85, fromX: 0.82, targetX: 0.76, targetY: 0.90, style: 'chrysanthemum', intensity: 0.95, paletteIndex: 4 },
      { delay: 1.15, fromX: 0.16, targetX: 0.22, targetY: 0.10, style: 'chrysanthemum', intensity: 1.05, paletteIndex: 0 },
      { delay: 1.50, fromX: 0.78, targetX: 0.80, targetY: 0.10, style: 'peony', intensity: 1.05, paletteIndex: 5 },
      { delay: 1.95, fromX: 0.38, targetX: 0.44, targetY: 0.11, style: 'ring', intensity: 1.1, paletteIndex: 2 },
      { delay: 2.40, fromX: 0.68, targetX: 0.72, targetY: 0.89, style: 'willow', intensity: 1.0, paletteIndex: 1 },
      { delay: 2.85, fromX: 0.26, targetX: 0.28, targetY: 0.09, style: 'chrysanthemum', intensity: 1.05, paletteIndex: 3 },
    ];
    this.nextAmbientBurst = 3.6;
  }

  public stop(): void {
    this.active = false;
    this.elapsed = 0;
    this.queue = [];
    this.rockets = [];
    this.sparks = [];
    this.confetti = [];
    this.flashes = [];
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.canvas.classList.add('hidden');
  }

  private launchRocket(spec: ScheduledLaunch): void {
    const startX = this.width * spec.fromX;
    const startY = this.height * 0.99;
    const tx = this.width * spec.targetX;
    const ty = this.height * spec.targetY;
    const flightTime = spec.targetY > 0.6 ? 0.22 : 0.46 + Math.random() * 0.12;
    const gravity = 280;
    const vx = (tx - startX) / flightTime;
    const vy = (ty - startY - 0.5 * gravity * flightTime * flightTime) / flightTime;
    const [primary, secondary] =
      FIREWORK_PALETTES[spec.paletteIndex % FIREWORK_PALETTES.length];

    this.rockets.push({
      x: startX,
      y: startY,
      vx,
      vy,
      targetY: ty,
      color: primary,
      secondaryColor: secondary,
      style: spec.style,
      intensity: spec.intensity,
      trail: [{ x: startX, y: startY }],
    });
  }

  private detonate(
    x: number,
    y: number,
    primary: string,
    secondary: string,
    style: BurstStyle,
    intensity: number
  ): void {
    this.onBurst?.(intensity);

    this.flashes.push({
      x,
      y,
      radius: (58 + Math.random() * 20) * intensity,
      color: secondary,
      life: 0,
      maxLife: 0.34,
    });

    const baseCount =
      style === 'chrysanthemum' ? 50 : style === 'willow' ? 44 : style === 'ring' ? 36 : 42;
    const room = Math.max(0, MAX_SPARKS - this.sparks.length);
    const count = Math.min(baseCount, room);

    for (let i = 0; i < count; i++) {
      const frac = i / Math.max(1, count);
      const angle = frac * Math.PI * 2 + (Math.random() - 0.5) * (style === 'ring' ? 0.05 : 0.2);
      let speed: number;
      if (style === 'ring') {
        speed = (145 + Math.random() * 18) * intensity;
      } else if (style === 'chrysanthemum') {
        const inner = i % 3 === 0;
        speed = (inner ? 70 + Math.random() * 38 : 135 + Math.random() * 75) * intensity;
      } else if (style === 'willow') {
        speed = (90 + Math.random() * 95) * intensity;
      } else {
        speed = (80 + Math.random() * 125) * intensity;
      }

      const useSecondary = style === 'chrysanthemum' ? i % 3 === 0 : Math.random() < 0.35;
      const color = useSecondary ? secondary : primary;
      const maxLife =
        style === 'willow'
          ? 1.15 + Math.random() * 0.45
          : 0.72 + Math.random() * 0.45;

      this.sparks.push({
        x,
        y,
        prevX: x,
        prevY: y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        color,
        size: style === 'willow' ? 2.4 + Math.random() * 1.4 : 2.6 + Math.random() * 1.8,
        life: 0,
        maxLife,
        drag: style === 'willow' ? 0.948 : 0.954,
        gravity: style === 'willow' ? 185 : 125,
        twinkle: Math.random() < 0.55,
        twinklePhase: Math.random() * Math.PI * 2,
      });
    }

    // Extra inner gold glints for crisp sparkle punch
    const glints = Math.min(10, Math.max(0, MAX_SPARKS - this.sparks.length));
    for (let i = 0; i < glints; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (24 + Math.random() * 44) * intensity;
      this.sparks.push({
        x,
        y,
        prevX: x,
        prevY: y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        color: '#FFFFFF',
        size: 1.8 + Math.random() * 1.2,
        life: 0,
        maxLife: 0.35 + Math.random() * 0.25,
        drag: 0.93,
        gravity: 65,
        twinkle: true,
        twinklePhase: Math.random() * Math.PI * 2,
      });
    }
  }

  private spawnConfettiWave(count: number): void {
    const room = Math.max(0, MAX_CONFETTI - this.confetti.length);
    const n = Math.min(count, room);
    for (let i = 0; i < n; i++) {
      const fromLeft = i % 2 === 0;
      const x = fromLeft
        ? this.width * (0.04 + Math.random() * 0.34)
        : this.width * (0.62 + Math.random() * 0.34);
      const y = -12 - Math.random() * 48;
      this.confetti.push({
        x,
        y,
        vx: (fromLeft ? 1 : -1) * (18 + Math.random() * 52) + (Math.random() - 0.5) * 30,
        vy: 55 + Math.random() * 85,
        w: 5.5 + Math.random() * 4.5,
        h: 3.5 + Math.random() * 3.5,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
        angle: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 7.5,
        flipPhase: Math.random() * Math.PI * 2,
        flipSpeed: 4 + Math.random() * 6,
        swayPhase: Math.random() * Math.PI * 2,
        swayAmp: 18 + Math.random() * 28,
        life: 0,
        maxLife: 3.2 + Math.random() * 2.0,
      });
    }
  }

  public update(dt: number): void {
    if (!this.isActive()) return;
    const clampedDt = Math.min(0.05, Math.max(0, dt));
    if (clampedDt <= 0) return;

    if (this.active) {
      this.elapsed += clampedDt;

      // Launch queued rockets
      for (let i = this.queue.length - 1; i >= 0; i--) {
        if (this.elapsed >= this.queue[i].delay) {
          this.launchRocket(this.queue[i]);
          this.queue.splice(i, 1);
        }
      }

      // Second confetti shower near climax
      if (this.elapsed >= 1.15 && this.elapsed - clampedDt < 1.15) {
        this.spawnConfettiWave(26);
      }

      // Gentle ongoing celebratory bursts while the victory modal remains open
      if (this.elapsed >= this.nextAmbientBurst && this.elapsed < 18) {
        const styles: BurstStyle[] = ['peony', 'willow', 'ring', 'chrysanthemum'];
        const isLeft = Math.random() < 0.5;
        this.launchRocket({
          delay: 0,
          fromX: isLeft ? 0.14 + Math.random() * 0.16 : 0.7 + Math.random() * 0.16,
          targetX: isLeft ? 0.18 + Math.random() * 0.24 : 0.58 + Math.random() * 0.24,
          targetY: 0.08 + Math.random() * 0.05,
          style: styles[Math.floor(Math.random() * styles.length)],
          intensity: 0.95 + Math.random() * 0.2,
          paletteIndex: Math.floor(Math.random() * FIREWORK_PALETTES.length),
        });
        if (this.confetti.length < 28) {
          this.spawnConfettiWave(12);
        }
        this.nextAmbientBurst = this.elapsed + 1.35 + Math.random() * 0.95;
      }
    }

    // Update rockets
    const rocketGravity = 280;
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i];
      r.x += r.vx * clampedDt;
      r.y += r.vy * clampedDt;
      r.vy += rocketGravity * clampedDt;
      r.trail.push({ x: r.x, y: r.y });
      if (r.trail.length > 9) r.trail.shift();

      if (r.vy >= -25 || r.y <= r.targetY) {
        this.detonate(
          r.x,
          r.y,
          r.color,
          r.secondaryColor,
          r.style,
          r.intensity
        );
        this.rockets.splice(i, 1);
      }
    }

    // Update flashes
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.life += clampedDt;
      if (f.life >= f.maxLife) this.flashes.splice(i, 1);
    }

    // Update sparks
    const dragStep = clampedDt * 60;
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.prevX = s.x;
      s.prevY = s.y;
      const damp = Math.pow(s.drag, dragStep);
      s.vx *= damp;
      s.vy = s.vy * damp + s.gravity * clampedDt;
      s.x += s.vx * clampedDt;
      s.y += s.vy * clampedDt;
      s.life += clampedDt;
      s.twinklePhase += clampedDt * 24;
      if (s.life >= s.maxLife) this.sparks.splice(i, 1);
    }

    // Update confetti
    for (let i = this.confetti.length - 1; i >= 0; i--) {
      const c = this.confetti[i];
      c.life += clampedDt;
      c.vx *= Math.pow(0.985, dragStep);
      c.vy = Math.min(145, c.vy + 45 * clampedDt);
      c.swayPhase += clampedDt * 3.1;
      c.x += (c.vx + Math.sin(c.swayPhase) * c.swayAmp) * clampedDt;
      c.y += c.vy * clampedDt;
      c.angle += c.spin * clampedDt;
      c.flipPhase += c.flipSpeed * clampedDt;
      if (c.life >= c.maxLife || c.y > this.height + 24) {
        this.confetti.splice(i, 1);
      }
    }
  }

  public render(): void {
    if (!this.isActive()) return;
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    // 1. Confetti ribbons (normal blending for crisp vibrant color)
    ctx.save();
    for (const c of this.confetti) {
      const fadeStart = c.maxLife * 0.72;
      const alpha =
        c.life < fadeStart
          ? 0.92
          : Math.max(0, 0.92 * (1 - (c.life - fadeStart) / (c.maxLife - fadeStart)));
      if (alpha <= 0.01) continue;
      const scaleX = Math.max(0.18, Math.abs(Math.cos(c.flipPhase)));
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.angle);
      ctx.scale(scaleX, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = c.color;
      ctx.fillRect(-c.w * 0.5, -c.h * 0.5, c.w, c.h);
      ctx.restore();
    }
    ctx.restore();

    // 2. Additive glowing fireworks layer
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // Detonation glow halos
    for (const f of this.flashes) {
      const p = f.life / f.maxLife;
      const alpha = (1 - p) * (1 - p) * 0.65;
      const rad = f.radius * (0.45 + p * 0.9);
      const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);
      grad.addColorStop(0, '#FFFFFF');
      grad.addColorStop(0.35, f.color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = alpha;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(f.x, f.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // Rising rocket trails
    ctx.lineCap = 'round';
    for (const r of this.rockets) {
      for (let i = 1; i < r.trail.length; i++) {
        const tFrac = i / r.trail.length;
        ctx.globalAlpha = tFrac * 0.85;
        ctx.strokeStyle = i === r.trail.length - 1 ? '#FFFFFF' : r.secondaryColor;
        ctx.lineWidth = 1.4 + tFrac * 2.4;
        ctx.beginPath();
        ctx.moveTo(r.trail[i - 1].x, r.trail[i - 1].y);
        ctx.lineTo(r.trail[i].x, r.trail[i].y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(r.x, r.y, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Burst sparks with luminous velocity-streaked tails & crisp glowing heads
    for (const s of this.sparks) {
      const p = s.life / s.maxLife;
      let alpha = 1 - p * p;
      if (s.twinkle && p > 0.35) {
        alpha *= 0.55 + 0.45 * Math.sin(s.twinklePhase);
      }
      if (alpha <= 0.02) continue;

      const tailX = s.x - s.vx * 0.068;
      const tailY = s.y - s.vy * 0.068;

      // Soft luminous outer ray
      ctx.globalAlpha = alpha * 0.38;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = Math.max(2.2, s.size * 1.9 * (1 - p * 0.35));
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();

      // Crisp inner streak
      ctx.globalAlpha = alpha * 0.92;
      ctx.strokeStyle = p < 0.22 ? '#FFFFFF' : s.color;
      ctx.lineWidth = Math.max(1.1, s.size * 0.85 * (1 - p * 0.4));
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();

      // Bright star head
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p < 0.3 ? '#FFFFFF' : s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, Math.max(1.1, s.size * 0.65 * (1 - p * 0.35)), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}
