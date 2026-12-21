// Грань кубика D6: точки расставлены абсолютно (без CSS grid — для старых ТВ).
const P = {
  tl: [25, 25], tr: [75, 25], ml: [25, 50], c: [50, 50], mr: [75, 50], bl: [25, 75], br: [75, 75],
};
const FACES = {
  1: ['c'],
  2: ['tl', 'br'],
  3: ['tl', 'c', 'br'],
  4: ['tl', 'tr', 'bl', 'br'],
  5: ['tl', 'tr', 'c', 'bl', 'br'],
  6: ['tl', 'ml', 'bl', 'tr', 'mr', 'br'],
};

export function pipsHtml(value) {
  return (FACES[value] || []).map((k) => '<i style="left:' + P[k][0] + '%;top:' + P[k][1] + '%"></i>').join('');
}

// value: 1..6 — выпавшее число; null — ещё не бросал (кубик крутится).
export function dieHtml(value, extraCls) {
  const rolled = value != null;
  return '<div class="die' + (rolled ? ' rolled' : ' rolling') + (extraCls ? ' ' + extraCls : '') + '">' +
    '<div class="die-face">' + pipsHtml(rolled ? value : 5) + '</div></div>';
}
