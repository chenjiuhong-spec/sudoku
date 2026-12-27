import { getCountryByCode } from './types';

export interface FlagSvgOptions {
  className?: string;
  width?: number;
  height?: number;
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function starPath(cx: number, cy: number, rOuter: number, rInner: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? rOuter : rInner;
    const x = (cx + Math.cos(angle) * r).toFixed(2);
    const y = (cy + Math.sin(angle) * r).toFixed(2);
    pts.push(`${x},${y}`);
  }
  return pts.join(' ');
}

const FLAG_BODIES: Record<string, string> = {
  // China
  CN: [
    '<rect width="24" height="16" fill="#DE2910"/>',
    `<polygon points="${starPath(4.6, 4.6, 2.2, 0.88)}" fill="#FFDE00"/>`,
    `<polygon points="${starPath(8.5, 2.2, 0.75, 0.3)}" fill="#FFDE00"/>`,
    `<polygon points="${starPath(9.8, 3.8, 0.75, 0.3)}" fill="#FFDE00"/>`,
    `<polygon points="${starPath(9.7, 5.9, 0.75, 0.3)}" fill="#FFDE00"/>`,
    `<polygon points="${starPath(8.4, 7.4, 0.75, 0.3)}" fill="#FFDE00"/>`,
  ].join(''),

  // United States
  US: [
    '<rect width="24" height="16" fill="#FFFFFF"/>',
    '<rect y="0" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="2.46" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="4.92" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="7.38" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="9.85" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="12.31" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="14.77" width="24" height="1.23" fill="#B22234"/>',
    '<rect width="10.4" height="8.62" fill="#3C3B6E"/>',
    '<g fill="#FFFFFF">',
    '<circle cx="1.6" cy="1.5" r="0.52"/><circle cx="3.8" cy="1.5" r="0.52"/><circle cx="6.0" cy="1.5" r="0.52"/><circle cx="8.2" cy="1.5" r="0.52"/>',
    '<circle cx="2.7" cy="3.1" r="0.52"/><circle cx="4.9" cy="3.1" r="0.52"/><circle cx="7.1" cy="3.1" r="0.52"/><circle cx="9.3" cy="3.1" r="0.52"/>',
    '<circle cx="1.6" cy="4.7" r="0.52"/><circle cx="3.8" cy="4.7" r="0.52"/><circle cx="6.0" cy="4.7" r="0.52"/><circle cx="8.2" cy="4.7" r="0.52"/>',
    '<circle cx="2.7" cy="6.3" r="0.52"/><circle cx="4.9" cy="6.3" r="0.52"/><circle cx="7.1" cy="6.3" r="0.52"/><circle cx="9.3" cy="6.3" r="0.52"/>',
    '<circle cx="1.6" cy="7.6" r="0.52"/><circle cx="3.8" cy="7.6" r="0.52"/><circle cx="6.0" cy="7.6" r="0.52"/><circle cx="8.2" cy="7.6" r="0.52"/>',
    '</g>',
  ].join(''),

  // Japan
  JP: [
    '<rect width="24" height="16" fill="#FFFFFF"/>',
    '<circle cx="12" cy="8" r="4.6" fill="#BC002D"/>',
  ].join(''),

  // South Korea
  KR: [
    '<rect width="24" height="16" fill="#FFFFFF"/>',
    '<circle cx="12" cy="8" r="3.6" fill="#0047A0"/>',
    '<path d="M8.4,8 A3.6,3.6 0 0,1 15.6,8 A1.8,1.8 0 0,1 12,8 A1.8,1.8 0 0,0 8.4,8 Z" fill="#CD2E3A"/>',
    '<g stroke="#111827" stroke-width="0.95" stroke-linecap="butt">',
    '<line x1="3.4" y1="5.2" x2="6.2" y2="2.4"/>',
    '<line x1="4.4" y1="6.2" x2="7.2" y2="3.4"/>',
    '<line x1="5.4" y1="7.2" x2="8.2" y2="4.4"/>',
    '<line x1="17.8" y1="2.4" x2="20.6" y2="5.2"/>',
    '<line x1="16.8" y1="3.4" x2="19.6" y2="6.2"/>',
    '<line x1="15.8" y1="4.4" x2="18.6" y2="7.2"/>',
    '<line x1="3.4" y1="10.8" x2="6.2" y2="13.6"/>',
    '<line x1="4.4" y1="9.8" x2="7.2" y2="12.6"/>',
    '<line x1="5.4" y1="8.8" x2="8.2" y2="11.6"/>',
    '<line x1="17.8" y1="13.6" x2="20.6" y2="10.8"/>',
    '<line x1="16.8" y1="12.6" x2="19.6" y2="9.8"/>',
    '<line x1="15.8" y1="11.6" x2="18.6" y2="8.8"/>',
    '</g>',
  ].join(''),

  // United Kingdom
  GB: [
    '<rect width="24" height="16" fill="#012169"/>',
    '<path d="M0,0 L24,16 M24,0 L0,16" stroke="#FFFFFF" stroke-width="3.2"/>',
    '<path d="M0,0 L24,16 M24,0 L0,16" stroke="#C8102E" stroke-width="1.3"/>',
    '<path d="M12,0 V16 M0,8 H24" stroke="#FFFFFF" stroke-width="4.6"/>',
    '<path d="M12,0 V16 M0,8 H24" stroke="#C8102E" stroke-width="2.6"/>',
  ].join(''),

  // Canada
  CA: [
    '<rect width="24" height="16" fill="#FFFFFF"/>',
    '<rect x="0" y="0" width="6" height="16" fill="#D80621"/>',
    '<rect x="18" y="0" width="6" height="16" fill="#D80621"/>',
    '<path d="M12,3.1 L13.0,5.8 L14.8,5.1 L14.2,7.3 L16.2,7.8 L14.6,9.2 L15.1,10.5 L12.6,10.2 L12.6,12.8 L11.4,12.8 L11.4,10.2 L8.9,10.5 L9.4,9.2 L7.8,7.8 L9.8,7.3 L9.2,5.1 L11.0,5.8 Z" fill="#D80621"/>',
  ].join(''),

  // Australia
  AU: [
    '<rect width="24" height="16" fill="#00008B"/>',
    // Mini Union Jack canton
    '<path d="M0,0 L11,7.5 M11,0 L0,7.5" stroke="#FFFFFF" stroke-width="1.7"/>',
    '<path d="M0,0 L11,7.5 M11,0 L0,7.5" stroke="#C8102E" stroke-width="0.7"/>',
    '<path d="M5.5,0 V7.5 M0,3.75 H11" stroke="#FFFFFF" stroke-width="2.5"/>',
    '<path d="M5.5,0 V7.5 M0,3.75 H11" stroke="#C8102E" stroke-width="1.35"/>',
    // Commonwealth star & Southern Cross
    `<polygon points="${starPath(5.5, 11.8, 1.85, 0.8)}" fill="#FFFFFF"/>`,
    `<polygon points="${starPath(17.8, 3.2, 1.05, 0.45)}" fill="#FFFFFF"/>`,
    `<polygon points="${starPath(15.2, 6.7, 1.05, 0.45)}" fill="#FFFFFF"/>`,
    `<polygon points="${starPath(20.4, 6.2, 1.05, 0.45)}" fill="#FFFFFF"/>`,
    `<polygon points="${starPath(17.9, 12.2, 1.15, 0.5)}" fill="#FFFFFF"/>`,
    '<circle cx="19.3" cy="9.2" r="0.65" fill="#FFFFFF"/>',
  ].join(''),

  // Germany
  DE: [
    '<rect width="24" height="5.34" y="0" fill="#111111"/>',
    '<rect width="24" height="5.34" y="5.33" fill="#DD0000"/>',
    '<rect width="24" height="5.34" y="10.66" fill="#FFCE00"/>',
  ].join(''),

  // France
  FR: [
    '<rect width="8" height="16" x="0" fill="#0055A4"/>',
    '<rect width="8" height="16" x="8" fill="#FFFFFF"/>',
    '<rect width="8" height="16" x="16" fill="#EF4135"/>',
  ].join(''),

  // Singapore
  SG: [
    '<rect width="24" height="8" y="0" fill="#EF3340"/>',
    '<rect width="24" height="8" y="8" fill="#FFFFFF"/>',
    '<circle cx="5.2" cy="4" r="2.6" fill="#FFFFFF"/>',
    '<circle cx="6.25" cy="4" r="2.15" fill="#EF3340"/>',
    '<g fill="#FFFFFF">',
    '<circle cx="8.1" cy="2.3" r="0.55"/>',
    '<circle cx="9.6" cy="3.4" r="0.55"/>',
    '<circle cx="9.1" cy="5.2" r="0.55"/>',
    '<circle cx="7.2" cy="5.2" r="0.55"/>',
    '<circle cx="6.7" cy="3.4" r="0.55"/>',
    '</g>',
  ].join(''),

  // Hong Kong
  HK: [
    '<rect width="24" height="16" fill="#DE2910"/>',
    '<g transform="translate(12,8)" fill="#FFFFFF">',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(0)"/>',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(72)"/>',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(144)"/>',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(216)"/>',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(288)"/>',
    '<circle cx="0" cy="0" r="0.9" fill="#DE2910"/>',
    '</g>',
  ].join(''),

  // Taiwan
  TW: [
    '<rect width="24" height="16" fill="#FE0000"/>',
    '<rect width="12" height="8" fill="#000095"/>',
    `<polygon points="${starPath(6, 4, 2.7, 1.5)}" fill="#FFFFFF"/>`,
    '<circle cx="6" cy="4" r="1.45" fill="#000095"/>',
    '<circle cx="6" cy="4" r="1.15" fill="#FFFFFF"/>',
  ].join(''),

  // Malaysia
  MY: [
    '<rect width="24" height="16" fill="#FFFFFF"/>',
    '<rect y="0" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="2.3" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="4.6" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="6.9" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="9.2" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="11.5" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="13.8" width="24" height="1.15" fill="#CC0001"/>',
    '<rect width="12" height="9.2" fill="#010066"/>',
    '<circle cx="5.2" cy="4.6" r="2.7" fill="#FFCC00"/>',
    '<circle cx="6.2" cy="4.6" r="2.2" fill="#010066"/>',
    `<polygon points="${starPath(8.7, 4.6, 1.7, 0.72)}" fill="#FFCC00"/>`,
  ].join(''),

  // Spain
  ES: [
    '<rect width="24" height="4" y="0" fill="#AA151B"/>',
    '<rect width="24" height="8" y="4" fill="#F1BF00"/>',
    '<rect width="24" height="4" y="12" fill="#AA151B"/>',
    '<rect x="5.4" y="5.7" width="3.2" height="4.4" rx="1" fill="#AA151B"/>',
    '<rect x="6.1" y="6.5" width="1.8" height="2.6" rx="0.5" fill="#F1BF00"/>',
  ].join(''),

  // Italy
  IT: [
    '<rect width="8" height="16" x="0" fill="#009246"/>',
    '<rect width="8" height="16" x="8" fill="#FFFFFF"/>',
    '<rect width="8" height="16" x="16" fill="#CE2B37"/>',
  ].join(''),

  // Brazil
  BR: [
    '<rect width="24" height="16" fill="#009B3A"/>',
    '<polygon points="12,2 21.5,8 12,14 2.5,8" fill="#FEDF00"/>',
    '<circle cx="12" cy="8" r="3.4" fill="#002776"/>',
    '<path d="M8.8,7.3 Q12,6.3 15.2,8.5" fill="none" stroke="#FFFFFF" stroke-width="0.85"/>',
  ].join(''),

  // India
  IN: [
    '<rect width="24" height="5.34" y="0" fill="#FF9933"/>',
    '<rect width="24" height="5.34" y="5.33" fill="#FFFFFF"/>',
    '<rect width="24" height="5.34" y="10.66" fill="#138808"/>',
    '<circle cx="12" cy="8" r="2.0" fill="none" stroke="#000080" stroke-width="0.65"/>',
    '<circle cx="12" cy="8" r="0.5" fill="#000080"/>',
  ].join(''),

  // Netherlands
  NL: [
    '<rect width="24" height="5.34" y="0" fill="#AE1C28"/>',
    '<rect width="24" height="5.34" y="5.33" fill="#FFFFFF"/>',
    '<rect width="24" height="5.34" y="10.66" fill="#21468B"/>',
  ].join(''),

  // Sweden
  SE: [
    '<rect width="24" height="16" fill="#006AA7"/>',
    '<rect x="7" y="0" width="3.2" height="16" fill="#FECC00"/>',
    '<rect x="0" y="6.4" width="24" height="3.2" fill="#FECC00"/>',
  ].join(''),

  // Global / UN fallback
  UN: [
    '<rect width="24" height="16" fill="#2E58B8"/>',
    '<circle cx="12" cy="8" r="5.2" fill="none" stroke="#FFFFFF" stroke-width="1.05"/>',
    '<ellipse cx="12" cy="8" rx="2.5" ry="5.2" fill="none" stroke="#FFFFFF" stroke-width="0.9"/>',
    '<line x1="6.8" y1="8" x2="17.2" y2="8" stroke="#FFFFFF" stroke-width="0.9"/>',
    '<line x1="7.8" y1="5.2" x2="16.2" y2="5.2" stroke="#FFFFFF" stroke-width="0.75"/>',
    '<line x1="7.8" y1="10.8" x2="16.2" y2="10.8" stroke="#FFFFFF" stroke-width="0.75"/>',
  ].join(''),
};

export function renderFlagSvg(code?: string | null, opts?: FlagSvgOptions): string {
  const country = getCountryByCode(code);
  const body = FLAG_BODIES[country.code] ?? FLAG_BODIES.UN;
  const cls = opts?.className ? ` class="${escapeAttr(opts.className)}"` : ' class="flag-svg"';
  const w = opts?.width ?? 20;
  const h = opts?.height ?? 14;
  return `<svg${cls} viewBox="0 0 24 16" width="${w}" height="${h}" role="img" aria-hidden="true" focusable="false" data-flag="${country.code}">${body}</svg>`;
}
