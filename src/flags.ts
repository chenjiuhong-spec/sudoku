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

function star(cx: number, cy: number, r: number, fill: string): string {
  return `<polygon points="${starPath(cx, cy, r, r * 0.4)}" fill="${fill}"/>`;
}

function rect(x: number, y: number, w: number, h: number, fill: string): string {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
}

function circ(cx: number, cy: number, r: number, fill: string): string {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`;
}

function hBi(top: string, bot: string, extra = ''): string {
  return rect(0, 0, 24, 8, top) + rect(0, 8, 24, 8, bot) + extra;
}

function hTri(c1: string, c2: string, c3: string, extra = ''): string {
  return (
    rect(0, 0, 24, 5.34, c1) +
    rect(0, 5.33, 24, 5.34, c2) +
    rect(0, 10.66, 24, 5.34, c3) +
    extra
  );
}

function vBi(left: string, right: string, extra = ''): string {
  return rect(0, 0, 12, 16, left) + rect(12, 0, 12, 16, right) + extra;
}

function vTri(c1: string, c2: string, c3: string, extra = ''): string {
  return rect(0, 0, 8, 16, c1) + rect(8, 0, 8, 16, c2) + rect(16, 0, 8, 16, c3) + extra;
}

function hStripes(colors: string[], extra = ''): string {
  const h = 16 / colors.length;
  return (
    colors
      .map((c, i) => `<rect y="${(i * h).toFixed(2)}" width="24" height="${(h + 0.08).toFixed(2)}" fill="${c}"/>`)
      .join('') + extra
  );
}

function nordic(bg: string, cross: string, inner?: string): string {
  let out = rect(0, 0, 24, 16, bg) + rect(7, 0, 3.6, 16, cross) + rect(0, 6.2, 24, 3.6, cross);
  if (inner) {
    out += rect(7.9, 0, 1.8, 16, inner) + rect(0, 7.1, 24, 1.8, inner);
  }
  return out;
}

function panArab(c1: string, c2: string, c3: string, tri: string, extra = ''): string {
  return hTri(c1, c2, c3) + `<polygon points="0,0 10.2,8 0,16" fill="${tri}"/>` + extra;
}

function crescent(cx: number, cy: number, r: number, dx: number, fill: string, cut: string): string {
  return circ(cx, cy, r, fill) + circ(cx + dx, cy, r * 0.82, cut);
}

function unionJackCanton(bg: string, extra = ''): string {
  return (
    rect(0, 0, 24, 16, bg) +
    '<rect width="11" height="7.5" fill="#012169"/>' +
    '<path d="M0,0 L11,7.5 M11,0 L0,7.5" stroke="#FFFFFF" stroke-width="1.7"/>' +
    '<path d="M0,0 L11,7.5 M11,0 L0,7.5" stroke="#C8102E" stroke-width="0.7"/>' +
    '<path d="M5.5,0 V7.5 M0,3.75 H11" stroke="#FFFFFF" stroke-width="2.5"/>' +
    '<path d="M5.5,0 V7.5 M0,3.75 H11" stroke="#C8102E" stroke-width="1.35"/>' +
    extra
  );
}

function diagBand(topLeft: string, botRight: string, band: string, border?: string, extra = ''): string {
  let out =
    `<polygon points="0,0 24,0 0,16" fill="${topLeft}"/>` +
    `<polygon points="24,0 24,16 0,16" fill="${botRight}"/>`;
  if (border) {
    out += `<path d="M0,16 L24,0" stroke="${border}" stroke-width="5.6"/>`;
  }
  out += `<path d="M0,16 L24,0" stroke="${band}" stroke-width="3.8"/>` + extra;
  return out;
}

function emblem(cx: number, cy: number, r: number, outer: string, inner?: string): string {
  return (
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${outer}"/>` +
    (inner ? `<circle cx="${cx}" cy="${cy}" r="${(r * 0.52).toFixed(2)}" fill="${inner}"/>` : '')
  );
}

function shield(cx: number, cy: number, w: number, h: number, fill: string, inner?: string): string {
  const x = (cx - w / 2).toFixed(2);
  const y = (cy - h / 2).toFixed(2);
  let out = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${(w * 0.28).toFixed(2)}" fill="${fill}"/>`;
  if (inner) {
    const iw = w * 0.56;
    const ih = h * 0.56;
    out += `<rect x="${(cx - iw / 2).toFixed(2)}" y="${(cy - ih / 2).toFixed(2)}" width="${iw.toFixed(2)}" height="${ih.toFixed(2)}" rx="${(iw * 0.25).toFixed(2)}" fill="${inner}"/>`;
  }
  return out;
}

const FLAG_BODIES: Record<string, string> = {
  // === Featured / Popular 19 ===
  CN: [
    rect(0, 0, 24, 16, '#DE2910'),
    star(4.6, 4.6, 2.2, '#FFDE00'),
    star(8.5, 2.2, 0.75, '#FFDE00'),
    star(9.8, 3.8, 0.75, '#FFDE00'),
    star(9.7, 5.9, 0.75, '#FFDE00'),
    star(8.4, 7.4, 0.75, '#FFDE00'),
  ].join(''),

  US: [
    rect(0, 0, 24, 16, '#FFFFFF'),
    '<rect y="0" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="2.46" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="4.92" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="7.38" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="9.85" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="12.31" width="24" height="1.23" fill="#B22234"/>',
    '<rect y="14.77" width="24" height="1.23" fill="#B22234"/>',
    rect(0, 0, 10.4, 8.62, '#3C3B6E'),
    '<g fill="#FFFFFF">',
    '<circle cx="1.6" cy="1.5" r="0.52"/><circle cx="3.8" cy="1.5" r="0.52"/><circle cx="6.0" cy="1.5" r="0.52"/><circle cx="8.2" cy="1.5" r="0.52"/>',
    '<circle cx="2.7" cy="3.1" r="0.52"/><circle cx="4.9" cy="3.1" r="0.52"/><circle cx="7.1" cy="3.1" r="0.52"/><circle cx="9.3" cy="3.1" r="0.52"/>',
    '<circle cx="1.6" cy="4.7" r="0.52"/><circle cx="3.8" cy="4.7" r="0.52"/><circle cx="6.0" cy="4.7" r="0.52"/><circle cx="8.2" cy="4.7" r="0.52"/>',
    '<circle cx="2.7" cy="6.3" r="0.52"/><circle cx="4.9" cy="6.3" r="0.52"/><circle cx="7.1" cy="6.3" r="0.52"/><circle cx="9.3" cy="6.3" r="0.52"/>',
    '<circle cx="1.6" cy="7.6" r="0.52"/><circle cx="3.8" cy="7.6" r="0.52"/><circle cx="6.0" cy="7.6" r="0.52"/><circle cx="8.2" cy="7.6" r="0.52"/>',
    '</g>',
  ].join(''),

  JP: rect(0, 0, 24, 16, '#FFFFFF') + circ(12, 8, 4.6, '#BC002D'),

  KR: [
    rect(0, 0, 24, 16, '#FFFFFF'),
    circ(12, 8, 3.6, '#0047A0'),
    '<path d="M8.4,8 A3.6,3.6 0 0,1 15.6,8 A1.8,1.8 0 0,1 12,8 A1.8,1.8 0 0,0 8.4,8 Z" fill="#CD2E3A"/>',
    '<g stroke="#111827" stroke-width="0.95" stroke-linecap="butt">',
    '<line x1="3.4" y1="5.2" x2="6.2" y2="2.4"/><line x1="4.4" y1="6.2" x2="7.2" y2="3.4"/><line x1="5.4" y1="7.2" x2="8.2" y2="4.4"/>',
    '<line x1="17.8" y1="2.4" x2="20.6" y2="5.2"/><line x1="16.8" y1="3.4" x2="19.6" y2="6.2"/><line x1="15.8" y1="4.4" x2="18.6" y2="7.2"/>',
    '<line x1="3.4" y1="10.8" x2="6.2" y2="13.6"/><line x1="4.4" y1="9.8" x2="7.2" y2="12.6"/><line x1="5.4" y1="8.8" x2="8.2" y2="11.6"/>',
    '<line x1="17.8" y1="13.6" x2="20.6" y2="10.8"/><line x1="16.8" y1="12.6" x2="19.6" y2="9.8"/><line x1="15.8" y1="11.6" x2="18.6" y2="8.8"/>',
    '</g>',
  ].join(''),

  GB: [
    rect(0, 0, 24, 16, '#012169'),
    '<path d="M0,0 L24,16 M24,0 L0,16" stroke="#FFFFFF" stroke-width="3.2"/>',
    '<path d="M0,0 L24,16 M24,0 L0,16" stroke="#C8102E" stroke-width="1.3"/>',
    '<path d="M12,0 V16 M0,8 H24" stroke="#FFFFFF" stroke-width="4.6"/>',
    '<path d="M12,0 V16 M0,8 H24" stroke="#C8102E" stroke-width="2.6"/>',
  ].join(''),

  CA: [
    rect(0, 0, 24, 16, '#FFFFFF'),
    rect(0, 0, 6, 16, '#D80621'),
    rect(18, 0, 6, 16, '#D80621'),
    '<path d="M12,3.1 L13.0,5.8 L14.8,5.1 L14.2,7.3 L16.2,7.8 L14.6,9.2 L15.1,10.5 L12.6,10.2 L12.6,12.8 L11.4,12.8 L11.4,10.2 L8.9,10.5 L9.4,9.2 L7.8,7.8 L9.8,7.3 L9.2,5.1 L11.0,5.8 Z" fill="#D80621"/>',
  ].join(''),

  AU: unionJackCanton(
    '#00008B',
    star(5.5, 11.8, 1.85, '#FFFFFF') +
      star(17.8, 3.2, 1.05, '#FFFFFF') +
      star(15.2, 6.7, 1.05, '#FFFFFF') +
      star(20.4, 6.2, 1.05, '#FFFFFF') +
      star(17.9, 12.2, 1.15, '#FFFFFF') +
      circ(19.3, 9.2, 0.65, '#FFFFFF')
  ),

  DE: hTri('#111111', '#DD0000', '#FFCE00'),
  FR: vTri('#0055A4', '#FFFFFF', '#EF4135'),

  SG: hBi(
    '#EF3340',
    '#FFFFFF',
    crescent(5.2, 4, 2.6, 1.05, '#FFFFFF', '#EF3340') +
      '<g fill="#FFFFFF"><circle cx="8.1" cy="2.3" r="0.55"/><circle cx="9.6" cy="3.4" r="0.55"/><circle cx="9.1" cy="5.2" r="0.55"/><circle cx="7.2" cy="5.2" r="0.55"/><circle cx="6.7" cy="3.4" r="0.55"/></g>'
  ),

  HK: [
    rect(0, 0, 24, 16, '#DE2910'),
    '<g transform="translate(12,8)" fill="#FFFFFF">',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(0)"/>',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(72)"/>',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(144)"/>',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(216)"/>',
    '<ellipse cx="0" cy="-2.7" rx="1.15" ry="2.2" transform="rotate(288)"/>',
    '<circle cx="0" cy="0" r="0.9" fill="#DE2910"/></g>',
  ].join(''),

  TW: [
    rect(0, 0, 24, 16, '#FE0000'),
    rect(0, 0, 12, 8, '#000095'),
    `<polygon points="${starPath(6, 4, 2.7, 1.5)}" fill="#FFFFFF"/>`,
    circ(6, 4, 1.45, '#000095'),
    circ(6, 4, 1.15, '#FFFFFF'),
  ].join(''),

  MY: [
    rect(0, 0, 24, 16, '#FFFFFF'),
    '<rect y="0" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="2.3" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="4.6" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="6.9" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="9.2" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="11.5" width="24" height="1.15" fill="#CC0001"/>',
    '<rect y="13.8" width="24" height="1.15" fill="#CC0001"/>',
    rect(0, 0, 12, 9.2, '#010066'),
    crescent(5.2, 4.6, 2.7, 1.0, '#FFCC00', '#010066'),
    star(8.7, 4.6, 1.7, '#FFCC00'),
  ].join(''),

  ES:
    rect(0, 0, 24, 4, '#AA151B') +
    rect(0, 4, 24, 8, '#F1BF00') +
    rect(0, 12, 24, 4, '#AA151B') +
    shield(7, 7.9, 3.2, 4.4, '#AA151B', '#F1BF00'),

  IT: vTri('#009246', '#FFFFFF', '#CE2B37'),

  BR: [
    rect(0, 0, 24, 16, '#009B3A'),
    '<polygon points="12,2 21.5,8 12,14 2.5,8" fill="#FEDF00"/>',
    circ(12, 8, 3.4, '#002776'),
    '<path d="M8.8,7.3 Q12,6.3 15.2,8.5" fill="none" stroke="#FFFFFF" stroke-width="0.85"/>',
  ].join(''),

  IN: hTri(
    '#FF9933',
    '#FFFFFF',
    '#138808',
    '<circle cx="12" cy="8" r="2.0" fill="none" stroke="#000080" stroke-width="0.65"/>' +
      circ(12, 8, 0.5, '#000080')
  ),

  NL: hTri('#AE1C28', '#FFFFFF', '#21468B'),
  SE: nordic('#006AA7', '#FECC00'),

  // === A ===
  AF: vTri('#111111', '#D32011', '#007A36', emblem(12, 8, 2.1, '#FFFFFF', '#D32011')),
  AL:
    rect(0, 0, 24, 16, '#E41E20') +
    '<path d="M12,4.4 L13.8,6.4 L16,5.8 L14.5,8.2 L16,10.2 L13.4,9.8 L12,12.2 L10.6,9.8 L8,10.2 L9.5,8.2 L8,5.8 L10.2,6.4 Z" fill="#111111"/>',
  DZ: vBi(
    '#006233',
    '#FFFFFF',
    '<path d="M13.6,5.1 A3.6,3.6 0 1,0 13.6,10.9 A2.9,2.9 0 1,1 13.6,5.1 Z" fill="#D21034"/>' +
      star(13.5, 8, 1.35, '#D21034')
  ),
  AD: vTri('#0018A8', '#FEDF00', '#D52B1E', shield(12, 8, 3.2, 4, '#C8102E', '#FEDF00')),
  AO: hBi(
    '#CC092F',
    '#111111',
    '<path d="M11.6,5.2 A3.2,3.2 0 1,1 10.2,11.0" fill="none" stroke="#FFCB00" stroke-width="1.2"/>' +
      star(12, 7.6, 1.15, '#FFCB00')
  ),
  AG: [
    rect(0, 0, 24, 16, '#CE1126'),
    '<polygon points="0,0 24,0 12,16" fill="#111111"/>',
    '<polygon points="4.5,6 19.5,6 12,16" fill="#0072C6"/>',
    '<polygon points="7.5,10 16.5,10 12,16" fill="#FFFFFF"/>',
    '<path d="M8.8,6 A3.2,3.2 0 0,1 15.2,6 Z" fill="#FCD116"/>',
  ].join(''),
  AR: hTri('#75AADB', '#FFFFFF', '#75AADB', circ(12, 8, 1.9, '#F6B40E')),
  AM: hTri('#D90012', '#0033A0', '#F2A800'),
  AT: hTri('#ED2939', '#FFFFFF', '#ED2939'),
  AZ: hTri(
    '#00B5E2',
    '#EF3340',
    '#509E2F',
    crescent(11.3, 8, 2.0, 0.65, '#FFFFFF', '#EF3340') + star(13.6, 8, 0.9, '#FFFFFF')
  ),

  // === B ===
  BS: hTri('#00778B', '#FFC72C', '#00778B', '<polygon points="0,0 10.2,8 0,16" fill="#111111"/>'),
  BH:
    rect(0, 0, 24, 16, '#CE1126') +
    '<polygon points="0,0 6.8,0 9.4,1.6 6.8,3.2 9.4,4.8 6.8,6.4 9.4,8 6.8,9.6 9.4,11.2 6.8,12.8 9.4,14.4 6.8,16 0,16" fill="#FFFFFF"/>',
  BD: rect(0, 0, 24, 16, '#006A4E') + circ(10.8, 8, 4.4, '#F42A41'),
  BB: vTri(
    '#00267F',
    '#FFC726',
    '#00267F',
    '<path d="M12,4.6 V11.4 M10,6.2 L10.3,9.2 H13.7 L14,6.2" fill="none" stroke="#111111" stroke-width="1.1" stroke-linecap="round"/>'
  ),
  BY:
    rect(0, 0, 24, 10.7, '#C8313E') +
    rect(0, 10.7, 24, 5.3, '#4AA657') +
    rect(0, 0, 3.2, 16, '#FFFFFF') +
    '<path d="M1.6,1 V15" stroke="#C8313E" stroke-width="1.4" stroke-dasharray="1.5 1.2"/>',
  BE: vTri('#111111', '#FDDA24', '#EF3340'),
  BZ:
    rect(0, 0, 24, 16, '#171696') +
    rect(0, 0, 24, 1.8, '#D90F19') +
    rect(0, 14.2, 24, 1.8, '#D90F19') +
    emblem(12, 8, 3.8, '#FFFFFF', '#2B8A3E'),
  BJ: rect(0, 0, 9.6, 16, '#008751') + rect(9.6, 0, 14.4, 8, '#FCD116') + rect(9.6, 8, 14.4, 8, '#E8112D'),
  BT:
    '<polygon points="0,0 24,0 0,16" fill="#FFCC33"/>' +
    '<polygon points="24,0 24,16 0,16" fill="#FF4E12"/>' +
    '<path d="M7.5,11.5 Q12,6 16.5,4.5" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round"/>',
  BO: hTri('#D52B1E', '#F9E300', '#007934'),
  BA:
    rect(0, 0, 24, 16, '#002395') +
    '<polygon points="7,0 19,0 19,16" fill="#FECB00"/>' +
    star(6.5, 2.2, 0.9, '#FFFFFF') +
    star(8.5, 5.1, 0.9, '#FFFFFF') +
    star(10.5, 8.0, 0.9, '#FFFFFF') +
    star(12.5, 10.9, 0.9, '#FFFFFF') +
    star(14.5, 13.8, 0.9, '#FFFFFF'),
  BW:
    rect(0, 0, 24, 16, '#6DA9D2') +
    rect(0, 5.5, 24, 5, '#FFFFFF') +
    rect(0, 6.4, 24, 3.2, '#111111'),
  BN:
    rect(0, 0, 24, 16, '#F7E017') +
    '<polygon points="0,2.5 24,10.5 24,13.5 0,5.5" fill="#FFFFFF"/>' +
    '<polygon points="0,5.5 24,13.5 24,16 0,8" fill="#111111"/>' +
    emblem(12, 8, 2.4, '#CF1126', '#F7E017'),
  BG: hTri('#FFFFFF', '#00966E', '#D62612'),
  BF: hBi('#EF2B2D', '#009E49', star(12, 8, 2.4, '#FCD116')),
  BI: [
    rect(0, 0, 24, 16, '#1EB53A'),
    '<polygon points="0,0 12,8 24,0" fill="#CE1126"/>',
    '<polygon points="0,16 12,8 24,16" fill="#CE1126"/>',
    '<path d="M0,0 L24,16 M24,0 L0,16" stroke="#FFFFFF" stroke-width="2.2"/>',
    circ(12, 8, 3.4, '#FFFFFF'),
    star(12, 6.4, 0.9, '#CE1126'),
    star(10.6, 9.0, 0.9, '#CE1126'),
    star(13.4, 9.0, 0.9, '#CE1126'),
  ].join(''),

  // === C ===
  CV:
    rect(0, 0, 24, 16, '#003893') +
    rect(0, 8.8, 24, 3.2, '#FFFFFF') +
    rect(0, 9.8, 24, 1.2, '#CF2027') +
    '<circle cx="9.2" cy="10.4" r="3.1" fill="none" stroke="#F7D116" stroke-width="1.1" stroke-dasharray="1.1 1.1"/>',
  KH:
    rect(0, 0, 24, 4, '#032EA1') +
    rect(0, 4, 24, 8, '#E00025') +
    rect(0, 12, 24, 4, '#032EA1') +
    '<path d="M8.4,10.8 H15.6 V9.2 H14.5 V7.4 L13.8,6.5 L13.1,7.4 V8.2 H12.6 V6.2 L12,5.0 L11.4,6.2 V8.2 H10.9 V7.4 L10.2,6.5 L9.5,7.4 V9.2 H8.4 Z" fill="#FFFFFF"/>',
  CM: vTri('#007A5E', '#CE1126', '#FCD116', star(12, 8, 2.0, '#FCD116')),
  CF:
    hStripes(['#003082', '#FFFFFF', '#289728', '#FFCE00']) +
    rect(10.2, 0, 3.6, 16, '#D21034') +
    star(4, 2.1, 1.3, '#FFCE00'),
  TD: vTri('#002664', '#FECB00', '#C60C30'),
  CL: hBi('#FFFFFF', '#D52B1E', rect(0, 0, 8, 8, '#0039A6') + star(4, 4, 2.1, '#FFFFFF')),
  CO: rect(0, 0, 24, 8, '#FCD116') + rect(0, 8, 24, 4, '#003893') + rect(0, 12, 24, 4, '#CE1126'),
  KM:
    hStripes(['#FFC61E', '#FFFFFF', '#CE1126', '#3A75C4']) +
    '<polygon points="0,0 10.5,8 0,16" fill="#3D8E33"/>' +
    crescent(4.1, 8, 2.2, 0.85, '#FFFFFF', '#3D8E33'),
  CG: diagBand('#009543', '#DC241F', '#FBDE4A'),
  CD:
    rect(0, 0, 24, 16, '#007FFF') +
    '<path d="M0,16 L24,0" stroke="#F7D618" stroke-width="5.2"/>' +
    '<path d="M0,16 L24,0" stroke="#CE1021" stroke-width="3.4"/>' +
    star(4.4, 3.8, 2.1, '#F7D618'),
  CR:
    rect(0, 0, 24, 2.6, '#002B7F') +
    rect(0, 2.6, 24, 2.6, '#FFFFFF') +
    rect(0, 5.2, 24, 5.6, '#CE1126') +
    rect(0, 10.8, 24, 2.6, '#FFFFFF') +
    rect(0, 13.4, 24, 2.6, '#002B7F'),
  CI: vTri('#F77F00', '#FFFFFF', '#009E60'),
  HR: hTri('#FF0000', '#FFFFFF', '#171796', shield(12, 8, 3.4, 4.2, '#FF0000', '#FFFFFF')),
  CU:
    hStripes(['#002A8F', '#FFFFFF', '#002A8F', '#FFFFFF', '#002A8F']) +
    '<polygon points="0,0 11,8 0,16" fill="#CF142B"/>' +
    star(4.0, 8, 2.1, '#FFFFFF'),
  CY:
    rect(0, 0, 24, 16, '#FFFFFF') +
    '<path d="M8,9.2 Q11.5,6.5 16.5,5.5 Q14.5,9 12,10 Q9.5,10.5 8,9.2 Z" fill="#D57800"/>' +
    '<path d="M9.5,11.5 Q12,12.8 14.5,11.5" fill="none" stroke="#4E5B31" stroke-width="0.9"/>',
  CZ: hBi('#FFFFFF', '#D7141A', '<polygon points="0,0 11,8 0,16" fill="#11457E"/>'),

  // === D ===
  DK: nordic('#C8102E', '#FFFFFF'),
  DJ: hBi('#6AB2E7', '#12AD2B', '<polygon points="0,0 10.8,8 0,16" fill="#FFFFFF"/>' + star(4.0, 8, 1.8, '#D7141A')),
  DM:
    rect(0, 0, 24, 16, '#006B3F') +
    rect(10.2, 0, 3.6, 16, '#FCD116') +
    rect(0, 6.2, 24, 3.6, '#FCD116') +
    rect(11.1, 0, 1.8, 16, '#111111') +
    rect(0, 7.1, 24, 1.8, '#111111') +
    rect(11.7, 0, 0.6, 16, '#FFFFFF') +
    rect(0, 7.7, 24, 0.6, '#FFFFFF') +
    emblem(12, 8, 2.8, '#D41C30', '#7B2CBF'),
  DO:
    rect(0, 0, 12, 8, '#002D62') +
    rect(12, 0, 12, 8, '#CE1126') +
    rect(0, 8, 12, 8, '#CE1126') +
    rect(12, 8, 12, 8, '#002D62') +
    rect(10.5, 0, 3, 16, '#FFFFFF') +
    rect(0, 6.5, 24, 3, '#FFFFFF') +
    emblem(12, 8, 1.3, '#007A3D', '#FCD116'),

  // === E ===
  EC:
    rect(0, 0, 24, 8, '#FFDD00') +
    rect(0, 8, 24, 4, '#034EA2') +
    rect(0, 12, 24, 4, '#ED1C24') +
    emblem(12, 8, 2.0, '#78512A', '#FFDD00'),
  EG: hTri('#CE1126', '#FFFFFF', '#111111', shield(12, 8, 2.2, 2.8, '#C09300', '#FFFFFF')),
  SV: hTri('#0F47AF', '#FFFFFF', '#0F47AF', emblem(12, 8, 1.7, '#D4AF37', '#0F47AF')),
  GQ: panArab('#3E9A00', '#FFFFFF', '#E32118', '#0073CE', shield(12, 8, 2.0, 2.5, '#C0C0C0', '#3E9A00')),
  ER: [
    '<polygon points="0,0 24,0 24,8 0,8" fill="#12AD2B"/>',
    '<polygon points="0,8 24,8 24,16 0,16" fill="#4189DD"/>',
    '<polygon points="0,0 24,8 0,16" fill="#EA0437"/>',
    emblem(5.2, 8, 2.2, '#FFC726', '#EA0437'),
  ].join(''),
  EE: hTri('#0072CE', '#111111', '#FFFFFF'),
  SZ:
    rect(0, 0, 24, 3, '#3E5EB9') +
    rect(0, 3, 24, 1, '#FFD900') +
    rect(0, 4, 24, 8, '#B10C0C') +
    rect(0, 12, 24, 1, '#FFD900') +
    rect(0, 13, 24, 3, '#3E5EB9') +
    '<ellipse cx="12" cy="8" rx="4.2" ry="2.2" fill="#FFFFFF"/>' +
    '<path d="M12,5.8 A4.2,2.2 0 0,0 12,10.2 Z" fill="#111111"/>',
  ET: hTri('#078930', '#FCDD09', '#DA121A', circ(12, 8, 3.0, '#0F47AF') + star(12, 8, 2.0, '#FCDD09')),

  // === F ===
  FJ: unionJackCanton('#68BFE5', shield(18.2, 9.2, 3.4, 4.4, '#FFFFFF', '#CE1126')),
  FI: nordic('#FFFFFF', '#003580'),

  // === G ===
  GA: hTri('#009E60', '#FCD116', '#3A75C4'),
  GM:
    rect(0, 0, 24, 5.2, '#CE1126') +
    rect(0, 5.2, 24, 1, '#FFFFFF') +
    rect(0, 6.2, 24, 3.6, '#0C1C8C') +
    rect(0, 9.8, 24, 1, '#FFFFFF') +
    rect(0, 10.8, 24, 5.2, '#3A7728'),
  GE: [
    rect(0, 0, 24, 16, '#FFFFFF'),
    rect(10.5, 0, 3, 16, '#FF0000'),
    rect(0, 6.5, 24, 3, '#FF0000'),
    '<g fill="#FF0000">',
    '<rect x="4.6" y="1.6" width="1.2" height="3.4"/><rect x="3.5" y="2.7" width="3.4" height="1.2"/>',
    '<rect x="18.2" y="1.6" width="1.2" height="3.4"/><rect x="17.1" y="2.7" width="3.4" height="1.2"/>',
    '<rect x="4.6" y="11" width="1.2" height="3.4"/><rect x="3.5" y="12.1" width="3.4" height="1.2"/>',
    '<rect x="18.2" y="11" width="1.2" height="3.4"/><rect x="17.1" y="12.1" width="3.4" height="1.2"/>',
    '</g>',
  ].join(''),
  GH: hTri('#CE1126', '#FCD116', '#006B3F', star(12, 8, 2.2, '#111111')),
  GR:
    hStripes([
      '#0D5EAF', '#FFFFFF', '#0D5EAF', '#FFFFFF', '#0D5EAF',
      '#FFFFFF', '#0D5EAF', '#FFFFFF', '#0D5EAF',
    ]) +
    rect(0, 0, 9.5, 8.9, '#0D5EAF') +
    rect(3.9, 0, 1.7, 8.9, '#FFFFFF') +
    rect(0, 3.6, 9.5, 1.7, '#FFFFFF'),
  GD: [
    rect(0, 0, 24, 16, '#CE1126'),
    '<polygon points="2.2,2.2 21.8,2.2 12,8" fill="#FCD116"/>',
    '<polygon points="2.2,13.8 21.8,13.8 12,8" fill="#FCD116"/>',
    '<polygon points="2.2,2.2 2.2,13.8 12,8" fill="#007A5E"/>',
    '<polygon points="21.8,2.2 21.8,13.8 12,8" fill="#007A5E"/>',
    circ(12, 8, 2.4, '#CE1126'),
    star(12, 8, 1.6, '#FCD116'),
  ].join(''),
  GT: vTri('#4997D0', '#FFFFFF', '#4997D0', emblem(12, 8, 1.9, '#2B8A3E', '#FCD116')),
  GN: vTri('#CE1126', '#FCD116', '#009460'),
  GW:
    rect(0, 0, 8.4, 16, '#CE1126') +
    rect(8.4, 0, 15.6, 8, '#FCD116') +
    rect(8.4, 8, 15.6, 8, '#009E49') +
    star(4.2, 8, 2.1, '#111111'),
  GY: [
    rect(0, 0, 24, 16, '#009E49'),
    '<polygon points="0,0 24,8 0,16" fill="#FFFFFF"/>',
    '<polygon points="0,1.2 21.2,8 0,14.8" fill="#FCD116"/>',
    '<polygon points="0,0 11.4,8 0,16" fill="#111111"/>',
    '<polygon points="0,1.4 9.5,8 0,14.6" fill="#CE1126"/>',
  ].join(''),

  // === H ===
  HT: hBi('#00209F', '#D21034', rect(9.5, 6.0, 5, 4, '#FFFFFF') + emblem(12, 8, 1.3, '#007A3D', '#D21034')),
  HN: hTri(
    '#00BCE4',
    '#FFFFFF',
    '#00BCE4',
    '<g fill="#00BCE4"><circle cx="12" cy="8" r="0.65"/><circle cx="9.6" cy="6.8" r="0.6"/><circle cx="14.4" cy="6.8" r="0.6"/><circle cx="9.6" cy="9.2" r="0.6"/><circle cx="14.4" cy="9.2" r="0.6"/></g>'
  ),
  HU: hTri('#CD2A3E', '#FFFFFF', '#436F4D'),

  // === I ===
  IS: nordic('#02529C', '#FFFFFF', '#DC1E35'),
  ID: hBi('#CE1126', '#FFFFFF'),
  IR: hTri('#239F40', '#FFFFFF', '#DA0000', emblem(12, 8, 1.5, '#DA0000', '#FFFFFF')),
  IQ: hTri('#CE1126', '#FFFFFF', '#111111', rect(8.5, 7.2, 7, 1.6, '#007A3D')),
  IE: vTri('#169B62', '#FFFFFF', '#FF883E'),
  IL: [
    rect(0, 0, 24, 16, '#FFFFFF'),
    rect(0, 1.8, 24, 2.0, '#0038B8'),
    rect(0, 12.2, 24, 2.0, '#0038B8'),
    '<polygon points="12,5.0 14.6,9.5 9.4,9.5" fill="none" stroke="#0038B8" stroke-width="0.9"/>',
    '<polygon points="12,11.0 14.6,6.5 9.4,6.5" fill="none" stroke="#0038B8" stroke-width="0.9"/>',
  ].join(''),

  // === J ===
  JM: [
    rect(0, 0, 24, 16, '#009B3A'),
    '<polygon points="0,0 12,8 0,16" fill="#111111"/>',
    '<polygon points="24,0 12,8 24,16" fill="#111111"/>',
    '<path d="M0,0 L24,16 M24,0 L0,16" stroke="#FED100" stroke-width="2.6"/>',
  ].join(''),
  JO: panArab('#111111', '#FFFFFF', '#007A3D', '#CE1126', star(3.6, 8, 1.3, '#FFFFFF')),

  // === K ===
  KZ:
    rect(0, 0, 24, 16, '#00AFCA') +
    circ(12.5, 7.6, 2.6, '#FEC50C') +
    '<path d="M9.5,11.2 Q12.5,12.5 15.5,11.2" fill="none" stroke="#FEC50C" stroke-width="1.0"/>' +
    rect(1.4, 1.2, 1.4, 13.6, '#FEC50C'),
  KE: [
    rect(0, 0, 24, 4.8, '#111111'),
    rect(0, 4.8, 24, 0.9, '#FFFFFF'),
    rect(0, 5.7, 24, 4.6, '#BB0000'),
    rect(0, 10.3, 24, 0.9, '#FFFFFF'),
    rect(0, 11.2, 24, 4.8, '#006600'),
    '<ellipse cx="12" cy="8" rx="2.1" ry="3.8" fill="#BB0000" stroke="#FFFFFF" stroke-width="0.6"/>',
    '<ellipse cx="12" cy="8" rx="0.8" ry="2.6" fill="#111111"/>',
  ].join(''),
  KI:
    rect(0, 0, 24, 9.6, '#CE1126') +
    '<path d="M8.4,9.6 A3.6,3.6 0 0,1 15.6,9.6 Z" fill="#FCD116"/>' +
    rect(0, 9.6, 24, 6.4, '#003F87') +
    '<path d="M0,11.2 Q3,10.2 6,11.2 T12,11.2 T18,11.2 T24,11.2 M0,13.6 Q3,12.6 6,13.6 T12,13.6 T18,13.6 T24,13.6" fill="none" stroke="#FFFFFF" stroke-width="1.1"/>',
  KP:
    rect(0, 0, 24, 2.6, '#024FA2') +
    rect(0, 2.6, 24, 0.9, '#FFFFFF') +
    rect(0, 3.5, 24, 9.0, '#ED1C27') +
    rect(0, 12.5, 24, 0.9, '#FFFFFF') +
    rect(0, 13.4, 24, 2.6, '#024FA2') +
    circ(8, 8, 3.1, '#FFFFFF') +
    star(8, 8, 2.4, '#ED1C27'),
  KW:
    hTri('#007A3D', '#FFFFFF', '#CE1126') +
    '<polygon points="0,0 6.5,5.33 6.5,10.67 0,16" fill="#111111"/>',
  KG:
    rect(0, 0, 24, 16, '#E8112D') +
    circ(12, 8, 3.6, '#FFEF00') +
    '<circle cx="12" cy="8" r="2.2" fill="none" stroke="#E8112D" stroke-width="0.9"/>',

  // === L ===
  LA:
    rect(0, 0, 24, 4, '#CE1126') +
    rect(0, 4, 24, 8, '#002868') +
    rect(0, 12, 24, 4, '#CE1126') +
    circ(12, 8, 3.1, '#FFFFFF'),
  LV: rect(0, 0, 24, 6.4, '#9E3039') + rect(0, 6.4, 24, 3.2, '#FFFFFF') + rect(0, 9.6, 24, 6.4, '#9E3039'),
  LB:
    rect(0, 0, 24, 4, '#EE161F') +
    rect(0, 4, 24, 8, '#FFFFFF') +
    rect(0, 12, 24, 4, '#EE161F') +
    '<polygon points="12,4.7 14.8,10.3 9.2,10.3" fill="#00A651"/>' +
    rect(11.4, 10.2, 1.2, 1.2, '#00A651'),
  LS: hTri('#00209F', '#FFFFFF', '#009543', '<path d="M12,5.8 L13.8,9.8 H10.2 Z" fill="#111111"/>'),
  LR:
    hStripes([
      '#BF0A30', '#FFFFFF', '#BF0A30', '#FFFFFF', '#BF0A30',
      '#FFFFFF', '#BF0A30', '#FFFFFF', '#BF0A30', '#FFFFFF', '#BF0A30',
    ]) +
    rect(0, 0, 8.2, 7.4, '#002868') +
    star(4.1, 3.7, 2.0, '#FFFFFF'),
  LY:
    rect(0, 0, 24, 4, '#E70013') +
    rect(0, 4, 24, 8, '#111111') +
    rect(0, 12, 24, 4, '#239E46') +
    crescent(11.3, 8, 2.3, 0.75, '#FFFFFF', '#111111') +
    star(13.8, 8, 1.0, '#FFFFFF'),
  LI: hBi('#002B7F', '#CE1126', '<path d="M3.2,5.2 H6.8 L6.2,3.4 L5,4.2 L3.8,3.4 Z" fill="#FFD83D"/>'),
  LT: hTri('#FDB913', '#006A44', '#C1272D'),
  LU: hTri('#EA141D', '#FFFFFF', '#00A1DE'),

  // === M ===
  MO:
    rect(0, 0, 24, 16, '#00785E') +
    '<path d="M9,9.6 Q12,5.6 15,9.6 Q12,11.2 9,9.6 Z" fill="#FFFFFF"/>' +
    '<path d="M8.5,11.6 H15.5" stroke="#FFFFFF" stroke-width="0.9"/>' +
    star(12, 4.2, 1.1, '#FFDE00') +
    '<g fill="#FFDE00"><circle cx="9.2" cy="5.0" r="0.5"/><circle cx="14.8" cy="5.0" r="0.5"/><circle cx="7.4" cy="6.6" r="0.5"/><circle cx="16.6" cy="6.6" r="0.5"/></g>',
  MG: rect(0, 0, 8, 16, '#FFFFFF') + rect(8, 0, 16, 8, '#FC3D32') + rect(8, 8, 16, 8, '#007E3A'),
  MW: hTri('#111111', '#CE1126', '#339E35', '<path d="M8.6,5.3 A3.4,3.4 0 0,1 15.4,5.3 Z" fill="#CE1126"/>'),
  MV:
    rect(0, 0, 24, 16, '#D21034') +
    rect(3.5, 3, 17, 10, '#007E3A') +
    crescent(12.6, 8, 2.8, 0.9, '#FFFFFF', '#007E3A'),
  ML: vTri('#14B53A', '#FCD116', '#CE1126'),
  MT: vBi('#FFFFFF', '#CF142B', '<path d="M3.2,2.2 H4.4 V3.4 H5.6 V4.6 H4.4 V5.8 H3.2 V4.6 H2.0 V3.4 H3.2 Z" fill="#B0B7C3"/>'),
  MH:
    rect(0, 0, 24, 16, '#003893') +
    '<polygon points="0,16 24,2.5 24,6.2 0,16" fill="#DD7500"/>' +
    '<polygon points="0,16 24,6.2 24,9.5 0,16" fill="#FFFFFF"/>' +
    star(5.4, 5.0, 2.4, '#FFFFFF'),
  MR:
    rect(0, 0, 24, 2.5, '#D01C1F') +
    rect(0, 2.5, 24, 11, '#006233') +
    rect(0, 13.5, 24, 2.5, '#D01C1F') +
    '<path d="M8.4,7.6 A3.8,3.8 0 0,0 15.6,7.6 A3.3,2.8 0 0,1 8.4,7.6 Z" fill="#FFC400"/>' +
    star(12, 6.2, 1.35, '#FFC400'),
  MU: hStripes(['#EA2839', '#1A206D', '#FFD500', '#00A551']),
  MX: vTri('#006847', '#FFFFFF', '#CE1126', emblem(12, 8, 2.0, '#8B5A2B', '#006847')),
  FM:
    rect(0, 0, 24, 16, '#75B2DD') +
    star(12, 3.6, 1.2, '#FFFFFF') +
    star(12, 12.4, 1.2, '#FFFFFF') +
    star(7.6, 8, 1.2, '#FFFFFF') +
    star(16.4, 8, 1.2, '#FFFFFF'),
  MD: vTri('#0046AE', '#FFD200', '#CC092F', shield(12, 8, 2.8, 3.6, '#8B5A2B', '#FFD200')),
  MC: hBi('#CE1126', '#FFFFFF'),
  MN: vTri('#DA2032', '#0066B3', '#DA2032', rect(3.2, 4.5, 1.6, 7, '#FFD900') + circ(4, 3.6, 1.0, '#FFD900')),
  ME:
    rect(0, 0, 24, 16, '#D4AF37') +
    rect(1.2, 1.2, 21.6, 13.6, '#C40308') +
    emblem(12, 8, 2.8, '#D4AF37', '#1E5AA8'),
  MA:
    rect(0, 0, 24, 16, '#C1272D') +
    `<polygon points="${starPath(12, 8, 3.4, 1.35)}" fill="none" stroke="#006233" stroke-width="1.05"/>`,
  MZ:
    rect(0, 0, 24, 5, '#007168') +
    rect(0, 5, 24, 0.7, '#FFFFFF') +
    rect(0, 5.7, 24, 4.6, '#111111') +
    rect(0, 10.3, 24, 0.7, '#FFFFFF') +
    rect(0, 11, 24, 5, '#FCE100') +
    '<polygon points="0,0 10,8 0,16" fill="#D21034"/>' +
    star(3.6, 8, 2.0, '#FCE100'),
  MM: hTri('#FECB00', '#34B233', '#EA2839', star(12, 8, 3.4, '#FFFFFF')),

  // === N ===
  NA: diagBand('#003580', '#009543', '#D21034', '#FFFFFF', circ(4.5, 4.2, 1.9, '#FFCE00')),
  NR: rect(0, 0, 24, 16, '#002B7F') + rect(0, 7.2, 24, 1.6, '#FFC61E') + star(5.6, 11.6, 2.0, '#FFFFFF'),
  NP: [
    rect(0, 0, 24, 16, '#F1F5F9'),
    '<polygon points="3,1 19,8.2 9.5,8.2 19,15 3,15" fill="#DC143C" stroke="#003893" stroke-width="1.2" stroke-linejoin="miter"/>',
    circ(7.2, 11.6, 1.5, '#FFFFFF'),
    circ(7.2, 5.6, 1.2, '#FFFFFF'),
  ].join(''),
  NZ: unionJackCanton(
    '#012169',
    star(17.8, 3.6, 1.05, '#CC142B') +
      star(15.4, 6.8, 1.0, '#CC142B') +
      star(20.2, 6.4, 1.0, '#CC142B') +
      star(17.8, 12.0, 1.15, '#CC142B')
  ),
  NI: hTri('#0067C6', '#FFFFFF', '#0067C6', '<polygon points="12,6.2 13.8,9.4 10.2,9.4" fill="none" stroke="#D4AF37" stroke-width="0.9"/>'),
  NE: hTri('#E05206', '#FFFFFF', '#0DB02B', circ(12, 8, 2.0, '#E05206')),
  NG: vTri('#008751', '#FFFFFF', '#008751'),
  MK: [
    rect(0, 0, 24, 16, '#D20000'),
    '<polygon points="0,0 3.5,0 12,8 0,3.2" fill="#FFE600"/>',
    '<polygon points="24,0 20.5,0 12,8 24,3.2" fill="#FFE600"/>',
    '<polygon points="0,16 3.5,16 12,8 0,12.8" fill="#FFE600"/>',
    '<polygon points="24,16 20.5,16 12,8 24,12.8" fill="#FFE600"/>',
    '<polygon points="10.4,0 13.6,0 12,8" fill="#FFE600"/>',
    '<polygon points="10.4,16 13.6,16 12,8" fill="#FFE600"/>',
    '<polygon points="0,6.6 0,9.4 12,8" fill="#FFE600"/>',
    '<polygon points="24,6.6 24,9.4 12,8" fill="#FFE600"/>',
    '<circle cx="12" cy="8" r="3.0" fill="#FFE600" stroke="#D20000" stroke-width="0.8"/>',
  ].join(''),
  NO: nordic('#BA0C2F', '#FFFFFF', '#00205B'),

  // === O ===
  OM:
    hTri('#FFFFFF', '#DB161B', '#008000') +
    rect(0, 0, 7.2, 16, '#DB161B') +
    emblem(3.6, 3.6, 1.5, '#FFFFFF', '#DB161B'),

  // === P ===
  PK:
    rect(0, 0, 6, 16, '#FFFFFF') +
    rect(6, 0, 18, 16, '#01411C') +
    crescent(14.6, 8, 3.6, 1.15, '#FFFFFF', '#01411C') +
    star(17.1, 6.5, 1.3, '#FFFFFF'),
  PW: rect(0, 0, 24, 16, '#4AADD6') + circ(10.6, 8, 4.4, '#FFDE00'),
  PS: panArab('#111111', '#FFFFFF', '#007A3D', '#CE1126'),
  PA:
    rect(0, 0, 12, 8, '#FFFFFF') +
    rect(12, 0, 12, 8, '#D21034') +
    rect(0, 8, 12, 8, '#005293') +
    rect(12, 8, 12, 8, '#FFFFFF') +
    star(6, 4, 2.0, '#005293') +
    star(18, 12, 2.0, '#D21034'),
  PG:
    '<polygon points="0,0 24,0 24,16" fill="#CE1126"/>' +
    '<polygon points="0,0 0,16 24,16" fill="#111111"/>' +
    '<path d="M14.5,5.2 Q17.5,3.4 20.5,6.2 Q18,6.8 16.5,8.6 Z" fill="#FCD116"/>' +
    '<g fill="#FFFFFF"><circle cx="5.2" cy="9.2" r="0.7"/><circle cx="3.8" cy="11.2" r="0.65"/><circle cx="6.8" cy="11.0" r="0.65"/><circle cx="5.4" cy="13.6" r="0.75"/></g>',
  PY: hTri('#D52B1E', '#FFFFFF', '#0038A8', emblem(12, 8, 1.6, '#FCD116', '#007A3D')),
  PE: vTri('#D91023', '#FFFFFF', '#D91023'),
  PH:
    hBi('#0038A8', '#CE1126') +
    '<polygon points="0,0 11,8 0,16" fill="#FFFFFF"/>' +
    circ(3.8, 8, 1.8, '#FCD116') +
    circ(1.4, 2.4, 0.55, '#FCD116') +
    circ(1.4, 13.6, 0.55, '#FCD116') +
    circ(8.4, 8, 0.55, '#FCD116'),
  PL: hBi('#FFFFFF', '#DC143C'),
  PT: rect(0, 0, 9.6, 16, '#006600') + rect(9.6, 0, 14.4, 16, '#FF0000') + emblem(9.6, 8, 2.8, '#FFCC00', '#DA291C'),
  PR:
    hStripes(['#ED0000', '#FFFFFF', '#ED0000', '#FFFFFF', '#ED0000']) +
    '<polygon points="0,0 11,8 0,16" fill="#0050F0"/>' +
    star(4.0, 8, 2.1, '#FFFFFF'),

  // === Q ===
  QA:
    rect(0, 0, 24, 16, '#8A1538') +
    '<polygon points="0,0 6.5,0 9.0,1.1 6.5,2.2 9.0,3.3 6.5,4.4 9.0,5.5 6.5,6.6 9.0,7.7 6.5,8.8 9.0,9.9 6.5,11.0 9.0,12.1 6.5,13.2 9.0,14.3 6.5,15.4 6.5,16 0,16" fill="#FFFFFF"/>',

  // === R ===
  RO: vTri('#002B7F', '#FCD116', '#CE1126'),
  RU: hTri('#FFFFFF', '#0039A6', '#D52B1E'),
  RW:
    rect(0, 0, 24, 8, '#00A1DE') +
    rect(0, 8, 24, 4, '#FAD201') +
    rect(0, 12, 24, 4, '#20603D') +
    circ(18.5, 4.0, 1.9, '#E5BE01'),

  // === S ===
  KN: diagBand(
    '#009E49',
    '#CE1126',
    '#111111',
    '#FCD116',
    star(7.6, 10.6, 1.4, '#FFFFFF') + star(16.4, 5.4, 1.4, '#FFFFFF')
  ),
  LC:
    rect(0, 0, 24, 16, '#66CCFF') +
    '<polygon points="12,2.2 17.5,13.8 6.5,13.8" fill="#FFFFFF"/>' +
    '<polygon points="12,3.8 16.5,13.8 7.5,13.8" fill="#111111"/>' +
    '<polygon points="12,8.4 17.5,13.8 6.5,13.8" fill="#FCD116"/>',
  VC:
    rect(0, 0, 6, 16, '#0072C6') +
    rect(6, 0, 12, 16, '#FCD116') +
    rect(18, 0, 6, 16, '#009E60') +
    '<polygon points="9.8,5.4 11.1,7.5 9.8,9.6 8.5,7.5" fill="#009E60"/>' +
    '<polygon points="14.2,5.4 15.5,7.5 14.2,9.6 12.9,7.5" fill="#009E60"/>' +
    '<polygon points="12,8.2 13.3,10.3 12,12.4 10.7,10.3" fill="#009E60"/>',
  WS:
    rect(0, 0, 24, 16, '#CE1126') +
    rect(0, 0, 11.5, 8.2, '#002B7F') +
    '<g fill="#FFFFFF"><circle cx="5.8" cy="1.8" r="0.65"/><circle cx="3.6" cy="4.0" r="0.6"/><circle cx="8.0" cy="3.8" r="0.6"/><circle cx="5.8" cy="6.6" r="0.75"/></g>',
  SM: hBi('#FFFFFF', '#5EB6E4', shield(12, 8, 3.0, 3.6, '#D4AF37', '#5EB6E4')),
  ST:
    rect(0, 0, 24, 4.6, '#12AD2B') +
    rect(0, 4.6, 24, 6.8, '#FFCE00') +
    rect(0, 11.4, 24, 4.6, '#12AD2B') +
    '<polygon points="0,0 8.5,8 0,16" fill="#D21034"/>' +
    star(12.2, 8, 1.5, '#111111') +
    star(18.2, 8, 1.5, '#111111'),
  SA:
    rect(0, 0, 24, 16, '#006C35') +
    '<path d="M6.5,6.4 H17.5 M8,8.4 H16" stroke="#FFFFFF" stroke-width="1.3" stroke-linecap="round"/>' +
    '<path d="M7.5,11.2 H16.5" stroke="#FFFFFF" stroke-width="0.9" stroke-linecap="round"/>',
  SN: vTri('#00853F', '#FDEF42', '#E31B23', star(12, 8, 2.1, '#00853F')),
  RS: hTri('#C6363C', '#0C4076', '#FFFFFF', shield(8.8, 8.2, 3.4, 4.4, '#C6363C', '#FCD116')),
  SC: [
    '<polygon points="0,16 0,0 8,0" fill="#003F87"/>',
    '<polygon points="0,16 8,0 16,0" fill="#FCD856"/>',
    '<polygon points="0,16 16,0 24,0 24,5.5" fill="#D62828"/>',
    '<polygon points="0,16 24,5.5 24,11" fill="#FFFFFF"/>',
    '<polygon points="0,16 24,11 24,16" fill="#007A3D"/>',
  ].join(''),
  SL: hTri('#1EB53A', '#FFFFFF', '#0072C6'),
  SK: hTri('#FFFFFF', '#0B4EA2', '#EE1C25', shield(8.2, 8, 3.6, 4.4, '#EE1C25', '#FFFFFF')),
  SI: hTri('#FFFFFF', '#005DA4', '#ED1C24', shield(6.8, 5.4, 2.6, 3.2, '#005DA4', '#FFFFFF')),
  SB: diagBand(
    '#0051BA',
    '#215B33',
    '#FCD116',
    undefined,
    '<g fill="#FFFFFF"><circle cx="3.0" cy="2.6" r="0.65"/><circle cx="7.4" cy="2.6" r="0.65"/><circle cx="5.2" cy="4.3" r="0.65"/><circle cx="3.0" cy="6.0" r="0.65"/><circle cx="7.4" cy="6.0" r="0.65"/></g>'
  ),
  SO: rect(0, 0, 24, 16, '#4189DD') + star(12, 8, 3.6, '#FFFFFF'),
  ZA: [
    hBi('#E03C31', '#001489'),
    '<path d="M0,0 L10.5,8 L0,16 M10.5,8 H24" fill="none" stroke="#FFFFFF" stroke-width="4.4"/>',
    '<path d="M0,0 L10.5,8 L0,16 M10.5,8 H24" fill="none" stroke="#007749" stroke-width="2.9"/>',
    '<polygon points="0,2.2 7.5,8 0,13.8" fill="#FFB81C"/>',
    '<polygon points="0,3.6 5.6,8 0,12.4" fill="#111111"/>',
  ].join(''),
  SS:
    rect(0, 0, 24, 4.8, '#111111') +
    rect(0, 4.8, 24, 0.9, '#FFFFFF') +
    rect(0, 5.7, 24, 4.6, '#DA121A') +
    rect(0, 10.3, 24, 0.9, '#FFFFFF') +
    rect(0, 11.2, 24, 4.8, '#078930') +
    '<polygon points="0,0 10.5,8 0,16" fill="#0F47AF"/>' +
    star(3.6, 8, 2.0, '#FCDD09'),
  LK:
    rect(0, 0, 24, 16, '#FFBE29') +
    rect(1.2, 1.4, 3.2, 13.2, '#00534E') +
    rect(4.4, 1.4, 3.2, 13.2, '#EB7400') +
    rect(8.6, 1.4, 14.2, 13.2, '#8D153A') +
    emblem(15.7, 8, 3.0, '#FFBE29', '#8D153A'),
  SD: panArab('#D21034', '#FFFFFF', '#111111', '#007229'),
  SR:
    rect(0, 0, 24, 3.2, '#377E3F') +
    rect(0, 3.2, 24, 1.4, '#FFFFFF') +
    rect(0, 4.6, 24, 6.8, '#B40A2D') +
    rect(0, 11.4, 24, 1.4, '#FFFFFF') +
    rect(0, 12.8, 24, 3.2, '#377E3F') +
    star(12, 8, 2.4, '#ECC81D'),
  CH: rect(0, 0, 24, 16, '#DA291C') + rect(10.2, 3.2, 3.6, 9.6, '#FFFFFF') + rect(7.2, 6.2, 9.6, 3.6, '#FFFFFF'),
  SY: hTri('#CE1126', '#FFFFFF', '#111111', star(8.8, 8, 1.4, '#007A3D') + star(15.2, 8, 1.4, '#007A3D')),

  // === T ===
  TJ:
    rect(0, 0, 24, 4.5, '#CC0000') +
    rect(0, 4.5, 24, 7.0, '#FFFFFF') +
    rect(0, 11.5, 24, 4.5, '#006600') +
    '<path d="M9.6,9.2 H14.4 L13.8,7.2 L12,8.1 L10.2,7.2 Z" fill="#F8C300"/>',
  TZ: diagBand('#1EB53A', '#00A3DD', '#111111', '#FCD116'),
  TH:
    rect(0, 0, 24, 2.6, '#A51931') +
    rect(0, 2.6, 24, 2.6, '#F4F5F8') +
    rect(0, 5.2, 24, 5.6, '#2D2A4A') +
    rect(0, 10.8, 24, 2.6, '#F4F5F8') +
    rect(0, 13.4, 24, 2.6, '#A51931'),
  TL:
    rect(0, 0, 24, 16, '#DC241F') +
    '<polygon points="0,0 12.2,8 0,16" fill="#FFC726"/>' +
    '<polygon points="0,0 8.5,8 0,16" fill="#111111"/>' +
    star(3.0, 8, 1.8, '#FFFFFF'),
  TG:
    hStripes(['#006A4E', '#FFCE00', '#006A4E', '#FFCE00', '#006A4E']) +
    rect(0, 0, 9.6, 9.6, '#D21034') +
    star(4.8, 4.8, 2.4, '#FFFFFF'),
  TO:
    rect(0, 0, 24, 16, '#C10000') +
    rect(0, 0, 10.5, 8.2, '#FFFFFF') +
    rect(4.4, 1.5, 1.7, 5.2, '#C10000') +
    rect(2.6, 3.3, 5.3, 1.7, '#C10000'),
  TT:
    rect(0, 0, 24, 16, '#CE1126') +
    '<path d="M0,0 L24,16" stroke="#FFFFFF" stroke-width="5.0"/>' +
    '<path d="M0,0 L24,16" stroke="#111111" stroke-width="3.2"/>',
  TN:
    rect(0, 0, 24, 16, '#E70013') +
    circ(12, 8, 4.2, '#FFFFFF') +
    crescent(12.2, 8, 2.7, 0.85, '#E70013', '#FFFFFF') +
    star(13.6, 8, 1.2, '#E70013'),
  TR:
    rect(0, 0, 24, 16, '#E30A17') +
    crescent(9.8, 8, 4.0, 1.25, '#FFFFFF', '#E30A17') +
    star(14.5, 8, 1.8, '#FFFFFF'),
  TM:
    rect(0, 0, 24, 16, '#00843D') +
    rect(3.4, 0, 3.6, 16, '#D22630') +
    '<path d="M5.2,1.5 V14.5" stroke="#FFCE00" stroke-width="1.6" stroke-dasharray="1.8 1.2"/>' +
    crescent(11.6, 5.2, 2.2, 0.75, '#FFFFFF', '#00843D'),
  TV: unionJackCanton(
    '#5B97B1',
    '<g fill="#FFCE00"><circle cx="13.4" cy="12.2" r="0.75"/><circle cx="16.2" cy="11.4" r="0.75"/><circle cx="18.2" cy="9.2" r="0.75"/><circle cx="20.4" cy="6.8" r="0.75"/><circle cx="21.4" cy="4.0" r="0.75"/><circle cx="17.2" cy="5.6" r="0.75"/></g>'
  ),

  // === U ===
  UG:
    hStripes(['#111111', '#FCDC04', '#D90000', '#111111', '#FCDC04', '#D90000']) +
    emblem(12, 8, 2.6, '#FFFFFF', '#D90000'),
  UA: hBi('#0057B7', '#FFD700'),
  AE: hTri('#00732F', '#FFFFFF', '#111111') + rect(0, 0, 6.2, 16, '#FF0000'),
  UY:
    hStripes(['#FFFFFF', '#0038A8', '#FFFFFF', '#0038A8', '#FFFFFF', '#0038A8', '#FFFFFF', '#0038A8', '#FFFFFF']) +
    rect(0, 0, 9.2, 8.9, '#FFFFFF') +
    circ(4.6, 4.4, 2.4, '#FCD116'),
  UZ:
    rect(0, 0, 24, 5, '#0099B5') +
    rect(0, 5, 24, 0.6, '#CE1126') +
    rect(0, 5.6, 24, 4.8, '#FFFFFF') +
    rect(0, 10.4, 24, 0.6, '#CE1126') +
    rect(0, 11, 24, 5, '#1EB53A') +
    crescent(3.6, 2.5, 1.5, 0.55, '#FFFFFF', '#0099B5') +
    '<g fill="#FFFFFF"><circle cx="6.8" cy="1.8" r="0.45"/><circle cx="8.4" cy="1.8" r="0.45"/><circle cx="6.8" cy="3.2" r="0.45"/><circle cx="8.4" cy="3.2" r="0.45"/></g>',

  // === V ===
  VU: [
    hBi('#D21034', '#009543'),
    '<path d="M0,0 L10.5,8 L0,16 M10.5,8 H24" fill="none" stroke="#111111" stroke-width="3.6"/>',
    '<path d="M0,0 L10.5,8 L0,16 M10.5,8 H24" fill="none" stroke="#FDCE12" stroke-width="1.3"/>',
    '<polygon points="0,1.6 8.2,8 0,14.4" fill="#111111"/>',
    '<circle cx="3.2" cy="8" r="1.5" fill="none" stroke="#FDCE12" stroke-width="0.8"/>',
  ].join(''),
  VA: vBi('#FFE000', '#FFFFFF', emblem(18, 8, 2.2, '#D4AF37', '#FFFFFF')),
  VE: hTri(
    '#FFCC00',
    '#00247D',
    '#CF142B',
    '<path d="M8.4,9.2 A4.2,4.2 0 0,1 15.6,9.2" fill="none" stroke="#FFFFFF" stroke-width="1.0" stroke-dasharray="1.0 0.9"/>'
  ),
  VN: rect(0, 0, 24, 16, '#DA251D') + star(12, 8, 4.0, '#FFFF00'),

  // === Y, Z ===
  YE: hTri('#CE1126', '#FFFFFF', '#111111'),
  ZM:
    rect(0, 0, 24, 16, '#198A00') +
    rect(16.2, 6.2, 2.6, 9.8, '#DE2010') +
    rect(18.8, 6.2, 2.6, 9.8, '#111111') +
    rect(21.4, 6.2, 2.6, 9.8, '#EF7D00') +
    '<path d="M17.5,3.8 L20.1,2.6 L22.7,3.8 L20.1,4.8 Z" fill="#EF7D00"/>',
  ZW:
    hStripes(['#006400', '#FFD200', '#D40000', '#111111', '#D40000', '#FFD200', '#006400']) +
    '<polygon points="0,0 10,8 0,16" fill="#FFFFFF" stroke="#111111" stroke-width="0.7"/>' +
    star(3.6, 8, 2.1, '#D40000'),

  // === Global / UN fallback ===
  UN: [
    rect(0, 0, 24, 16, '#2E58B8'),
    '<circle cx="12" cy="8" r="5.2" fill="none" stroke="#FFFFFF" stroke-width="1.05"/>',
    '<ellipse cx="12" cy="8" rx="2.5" ry="5.2" fill="none" stroke="#FFFFFF" stroke-width="0.9"/>',
    '<line x1="6.8" y1="8" x2="17.2" y2="8" stroke="#FFFFFF" stroke-width="0.9"/>',
    '<line x1="7.8" y1="5.2" x2="16.2" y2="5.2" stroke="#FFFFFF" stroke-width="0.75"/>',
    '<line x1="7.8" y1="10.8" x2="16.2" y2="10.8" stroke="#FFFFFF" stroke-width="0.75"/>',
  ].join(''),
};

export function hasFlagSvg(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(FLAG_BODIES, code.trim().toUpperCase());
}

export function renderFlagSvg(code?: string | null, opts?: FlagSvgOptions): string {
  const country = getCountryByCode(code);
  const body = FLAG_BODIES[country.code] ?? FLAG_BODIES.UN;
  const cls = opts?.className ? ` class="${escapeAttr(opts.className)}"` : ' class="flag-svg"';
  const w = opts?.width ?? 20;
  const h = opts?.height ?? 14;
  return `<svg${cls} viewBox="0 0 24 16" width="${w}" height="${h}" role="img" aria-hidden="true" focusable="false" data-flag="${country.code}">${body}</svg>`;
}
