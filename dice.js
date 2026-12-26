// Кубик D20 — псевдо-3D икосаэдр на SVG (лёгкий даже для старых ТВ).
// Вид «сверху» на икосаэдр: шестиугольник, в центре грань с выпавшим числом,
// вокруг 9 граней с декоративными числами. Тёмно-синий «звёздный» пластик, бирюзовые цифры.

const R = 100;           // радиус описанного шестиугольника (viewBox -110..110)
const r = 52;            // радиус центрального треугольника
function pt(rad, deg) { const a = (deg * Math.PI) / 180; return [rad * Math.cos(a), rad * Math.sin(a)]; }
// Внешние вершины (остриём вверх) и вершины центральной грани.
const H = [-90, -30, 30, 90, 150, 210].map((d) => pt(R, d));
const A = pt(r, -90); const B = pt(r, 30); const C = pt(r, 150);

// Грани: [вершины, яркость 0..1, поворот цифры, масштаб цифры]
const FACES = [
  { p: [A, B, C], light: 0.78, rot: 0, size: 1 },          // центр
  { p: [A, B, H[1]], light: 0.55, rot: 60, size: 0.42 },  // соседние три
  { p: [B, C, H[3]], light: 0.34, rot: 180, size: 0.42 },
  { p: [C, A, H[5]], light: 0.62, rot: -60, size: 0.42 },
  { p: [A, H[0], H[1]], light: 0.4, rot: 30, size: 0.3 }, // ободок
  { p: [A, H[5], H[0]], light: 0.5, rot: -30, size: 0.3 },
  { p: [B, H[1], H[2]], light: 0.26, rot: 90, size: 0.3 },
  { p: [B, H[2], H[3]], light: 0.16, rot: 150, size: 0.3 },
  { p: [C, H[3], H[4]], light: 0.2, rot: -150, size: 0.3 },
  { p: [C, H[4], H[5]], light: 0.36, rot: -90, size: 0.3 },
];

// Настоящий D20: противоположные грани в сумме дают 21. Соседей подбираем «правдоподобно».
const NEIGHBORS = {
  1: [19, 7, 13, 3, 17, 9, 11, 15, 5], 2: [20, 8, 14, 4, 18, 10, 12, 16, 6], 3: [17, 9, 15, 1, 19, 5, 13, 11, 7],
  4: [18, 10, 16, 2, 20, 6, 14, 12, 8], 5: [15, 11, 17, 7, 13, 1, 19, 3, 9], 6: [16, 12, 18, 8, 14, 2, 20, 4, 10],
  7: [13, 1, 19, 5, 11, 3, 17, 9, 15], 8: [14, 2, 20, 6, 12, 4, 18, 10, 16], 9: [11, 3, 1, 17, 15, 7, 5, 13, 19],
  10: [12, 4, 2, 18, 16, 8, 6, 14, 20], 11: [9, 19, 3, 13, 7, 17, 15, 1, 5], 12: [10, 20, 4, 14, 8, 18, 16, 2, 6],
  13: [7, 17, 5, 11, 1, 15, 19, 9, 3], 14: [8, 18, 6, 12, 2, 16, 20, 10, 4], 15: [5, 13, 9, 19, 3, 11, 1, 7, 17],
  16: [6, 14, 10, 20, 4, 12, 2, 8, 18], 17: [3, 15, 11, 1, 9, 13, 7, 5, 19], 18: [4, 16, 12, 2, 10, 14, 8, 6, 20],
  19: [1, 11, 7, 17, 5, 9, 3, 15, 13], 20: [2, 12, 8, 18, 6, 10, 4, 16, 14],
};

// Звёздная крошка — фиксированная, чтобы не «мерцала» при перерисовке.
const STARS = (function () {
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const out = [];
  for (let i = 0; i < 70; i++) {
    const a = rnd() * Math.PI * 2; const d = Math.sqrt(rnd()) * 96;
    out.push([Math.cos(a) * d, Math.sin(a) * d, rnd() * 1.1 + 0.3, rnd() * 0.6 + 0.3]);
  }
  return out;
})();

let uid = 0;
const f = (n) => Math.round(n * 10) / 10;
const poly = (p) => p.map((v) => f(v[0]) + ',' + f(v[1])).join(' ');
const centroid = (p) => [(p[0][0] + p[1][0] + p[2][0]) / 3, (p[0][1] + p[1][1] + p[2][1]) / 3];

function shade(light) {
  // От тёмно-синего к более светлому синему.
  const c0 = [3, 6, 20]; const c1 = [44, 78, 178];
  const m = (i) => Math.round(c0[i] + (c1[i] - c0[i]) * light);
  return 'rgb(' + m(0) + ',' + m(1) + ',' + m(2) + ')';
}

export function d20Svg(value) {
  const id = 'd20_' + (++uid);
  const shown = value >= 1 && value <= 20 ? value : 20;
  const others = NEIGHBORS[shown];
  let s = '<svg class="d20" viewBox="-112 -112 224 224" xmlns="http://www.w3.org/2000/svg" aria-label="D20: ' + (value || '?') + '">' +
    '<defs>' +
    '<radialGradient id="' + id + 'g" cx="40%" cy="30%" r="75%"><stop offset="0" stop-color="#9fc4ff" stop-opacity=".28"/><stop offset=".5" stop-color="#ffffff" stop-opacity=".04"/><stop offset="1" stop-color="#000" stop-opacity=".35"/></radialGradient>' +
    '<clipPath id="' + id + 'c"><polygon points="' + poly(H) + '"/></clipPath>' +
    '</defs><g clip-path="url(#' + id + 'c)">';
  FACES.forEach((fc) => {
    s += '<polygon points="' + poly(fc.p) + '" fill="' + shade(fc.light) + '" stroke="rgba(150,190,255,.18)" stroke-width="1" stroke-linejoin="round"/>';
  });
  STARS.forEach((st) => { s += '<circle cx="' + f(st[0]) + '" cy="' + f(st[1]) + '" r="' + f(st[2]) + '" fill="#fff" opacity="' + f(st[3]) + '"/>'; });
  s += '<polygon points="' + poly(H) + '" fill="url(#' + id + 'g)"/>';
  // Блик
  s += '<path d="M -28 -40 Q -10 -52 14 -46" stroke="#fff" stroke-opacity=".55" stroke-width="2.2" fill="none" stroke-linecap="round"/>';
  s += '</g>';
  // Цифры
  FACES.forEach((fc, i) => {
    const c = centroid(fc.p);
    const n = i === 0 ? (value ? shown : '?') : others[i - 1];
    const fs = 46 * fc.size;
    const under = (n === 6 || n === 9) && i > 0 ? ' text-decoration="underline"' : '';
    s += '<text x="' + f(c[0]) + '" y="' + f(c[1] + (i === 0 ? 6 : 0)) + '" font-size="' + f(fs) + '"' +
      ' transform="rotate(' + fc.rot + ' ' + f(c[0]) + ' ' + f(c[1]) + ')" class="d20-num' + (i === 0 ? ' d20-main' : '') + '"' + under + '>' + n + '</text>';
  });
  s += '<polygon points="' + poly(H) + '" fill="none" stroke="rgba(120,170,255,.22)" stroke-width="1.2" stroke-linejoin="round"/></svg>';
  return s;
}

// value: 1..20 — выпавшее число; null — ещё не бросал (кубик покачивается со знаком «?»).
export function dieHtml(value, extraCls) {
  const rolled = value != null;
  return '<div class="die' + (rolled ? ' rolled' : ' rolling') + (extraCls ? ' ' + extraCls : '') + '">' +
    '<div class="die-face">' + d20Svg(rolled ? value : null) + '</div></div>';
}
