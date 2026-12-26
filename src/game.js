import { shuffle, clone } from './util.js';

export const MAX_PLAYERS_LIMIT = 10;

export function defaultConfig() {
  return {
    rounds: [
      { name: 'Раунд 1', start: 100, step: 100, count: 5, topics: [] },
      { name: 'Раунд 2', start: 200, step: 200, count: 5, topics: [] },
      { name: 'Раунд 3', start: 300, step: 300, count: 5, topics: [] },
    ],
    final: { topics: [] },
    maxPlayers: 10,
    autoOpen: false,
    shuffle: false,
  };
}

export function roundValues(r) {
  const count = Math.max(1, Math.min(15, Number(r.count) || 1));
  const start = Number(r.start) || 100;
  const step = Number(r.step) || 0;
  const out = [];
  for (let i = 0; i < count; i++) out.push(start + step * i);
  return out;
}

// Раскладка: в каждой строке — вопросы только своей темы, без повторов.
// По умолчанию вопросы идут в том порядке, в каком стоят в теме:
// первый свободный — на самую дешёвую ячейку. Если одна тема стоит в нескольких
// раундах, следующий раунд берёт следующие вопросы. config.shuffle = true — случайно.
export function buildBoard(config, packs) {
  const byId = {};
  packs.forEach((p) => { byId[p.id] = p; });
  const used = {};
  const errors = [];
  const take = (pack, n) => {
    const u = used[pack.id] || (used[pack.id] = {});
    const free = (pack.questions || []).filter((q) => !u[q.id]);
    const pool = config.shuffle ? shuffle(free) : free;
    const picked = pool.slice(0, n);
    picked.forEach((q) => { u[q.id] = true; });
    return { picked: picked, available: pool.length };
  };

  const rounds = config.rounds.map((r, ri) => {
    const values = roundValues(r);
    if (!r.topics.length) errors.push('В «' + (r.name || 'Раунд ' + (ri + 1)) + '» не выбрано ни одной темы');
    const topics = r.topics.map((pid) => {
      const pack = byId[pid];
      if (!pack) { errors.push('Тема не найдена (возможно, удалена)'); return null; }
      const res = take(pack, values.length);
      if (res.available < values.length) {
        errors.push('«' + pack.title + '» (' + (r.name || 'раунд ' + (ri + 1)) + '): нужно ' + values.length + ' вопросов, а свободных ' + res.available);
      }
      return {
        packId: pid,
        title: pack.title,
        cells: values.map((v, i) => ({ value: v, q: res.picked[i] ? clone(res.picked[i]) : null })),
      };
    }).filter(Boolean);
    return { name: r.name || 'Раунд ' + (ri + 1), values: values, topics: topics };
  });

  const final = (config.final.topics || []).map((pid) => {
    const pack = byId[pid];
    if (!pack) return null;
    const res = take(pack, 1);
    if (!res.picked.length) errors.push('Для финальной темы «' + pack.title + '» не осталось свободных вопросов');
    return { packId: pid, title: pack.title, q: res.picked[0] ? clone(res.picked[0]) : null };
  }).filter(Boolean);

  // Модификаторы, заданные у вопросов в редакторе тем, сразу встают на свои ячейки.
  const mods = {};
  rounds.forEach((r, ri) => r.topics.forEach((t, ti) => t.cells.forEach((c, ci) => {
    if (c.q && c.q.mod && MODIFIERS[c.q.mod]) mods[modKey(ri, ti, ci)] = { type: c.q.mod };
  })));
  return { board: { rounds: rounds, final: final, mods: mods, prize: config.prize || null }, errors: errors };
}

export function initialState(board, config) {
  return {
    v: 1,
    phase: 'lobby', // lobby | board | mod | question | answer | final | awards | end
    round: 0,
    maxPlayers: Math.min(MAX_PLAYERS_LIMIT, Number(config.maxPlayers) || MAX_PLAYERS_LIMIT),
    autoOpen: !!config.autoOpen,
    rounds: board.rounds.map((r) => ({
      name: r.name,
      values: r.values,
      topics: r.topics.map((t) => ({ title: t.title, played: t.cells.map((c) => !c.q) })),
    })),
    finalTopics: board.final.map((t) => t.title),
    current: null,
    buzzer: { open: false, round: 0, locked: [] },
    chooser: null,
    flash: null,
    sfx: null,
    mediaCmd: null,
    intro: null,
    final: null,
    showQr: false,
    mod: null, // активный модификатор (phase === 'mod')
    effects: { hint: [], wrong: [] },
    stats: { correct: {}, wrong: {}, dice: {} },
    awards: null,
  };
}

export function roundDone(state, ri) {
  const r = state.rounds[ri];
  if (!r) return true;
  return r.topics.every((t) => t.played.every(Boolean));
}

export function cellsLeft(state, ri) {
  const r = state.rounds[ri];
  if (!r) return 0;
  let n = 0;
  r.topics.forEach((t) => t.played.forEach((p) => { if (!p) n++; }));
  return n;
}

export function currentBuzz(room) {
  if (!room || !room.buzz || !room.state || !room.state.buzzer) return null;
  return String(room.buzz.round) === String(room.state.buzzer.round) ? room.buzz : null;
}

export function banTurn(state, bans) {
  const f = state.final;
  if (!f || !f.order || !f.order.length) return null;
  return f.order[(bans || []).length % f.order.length];
}

export function playerName(players, id) {
  const p = (players || []).find((x) => x.id === id);
  return p ? p.name : '—';
}

// Куда попадёт каждый вопрос темы при текущих настройках игры (для подсказок в редакторе).
// Возвращает массив подписей по индексам вопросов: 'Раунд 1 · 300', 'Финал' или ''.
export function placementLabels(config, pack) {
  const labels = (pack.questions || []).map(() => '');
  if (!config || config.shuffle) return labels;
  let next = 0;
  (config.rounds || []).forEach((r, ri) => {
    if ((r.topics || []).indexOf(pack.id) < 0) return;
    roundValues(r).forEach((v) => {
      if (next < labels.length) labels[next] = (r.name || 'Раунд ' + (ri + 1)) + ' · ' + v;
      next++;
    });
  });
  if (config.final && (config.final.topics || []).indexOf(pack.id) >= 0 && next < labels.length) labels[next] = 'Финал';
  return labels;
}

// ---------- Кубик ----------
// state.dice = { id, open, round, active: [ids], winner, tie, ts }
// room.rolls = { id, round, values: { playerId: 1..20 } } — пишет сервер.
// Баттл: state.dice.battle = { amount, applied } — победитель забирает amount у проигравшего.
export function diceValues(room) {
  const d = room && room.state && room.state.dice;
  const r = room && room.rolls;
  if (!d || !r || r.id !== d.id || String(r.round) !== String(d.round)) return {};
  return r.values || {};
}

export function diceOutcome(room) {
  const d = room.state.dice;
  const vals = diceValues(room);
  const active = d.active || [];
  const done = active.length > 0 && active.every((id) => vals[id] != null);
  if (!done) return { done: false };
  let max = 0;
  active.forEach((id) => { if (vals[id] > max) max = vals[id]; });
  const leaders = active.filter((id) => vals[id] === max);
  return { done: true, max: max, leaders: leaders };
}

// ---------- Модификаторы ----------
// Ведущий вешает модификатор на ячейку конкретной игры (хранится в секретах: board.mods,
// игроки его не видят). Когда ячейку выбирают — на ТВ «МОДИФИКАТОР», ведущий применяет
// эффект, а сама ячейка остаётся на табло: её можно выбрать ещё раз и ответить на вопрос.
// «Вопрос с секретом» — исключение: он и есть розыгрыш этого вопроса.
export const MODIFIERS = {
  steal: { icon: '💰', name: 'Забрать очки', desc: 'Забрать очки у соперника — или вызвать его на баттл кубиками D20' },
  flip: { icon: '🔄', name: 'Плюс на минус', desc: 'Счёт выбравшего меняет знак' },
  swap: { icon: '🔀', name: 'Обмен очками', desc: 'Два игрока меняются счётом' },
  secret: { icon: '🎁', name: 'Вопрос с секретом', desc: 'Вопрос достаётся другому игроку' },
  hint: { icon: '💡', name: 'Подсказка ведущего', desc: 'Ведущий подсказывает, пока ему не надоест' },
  wrong: { icon: '🙃', name: 'Только неправильно', desc: 'Очки — за неправильные ответы, минус — за правильные. Пока ведущему не надоест' },
};
export const MOD_ORDER = ['steal', 'flip', 'swap', 'secret', 'hint', 'wrong'];

export function modKey(r, t, c) { return r + ':' + t + ':' + c; }

// Постоянные эффекты на игроках: state.effects = { hint: [ids], wrong: [ids] }.
export function hasEffect(state, kind, id) {
  const e = state && state.effects && state.effects[kind];
  return !!(e && id && e.indexOf(id) >= 0);
}

// Кто сейчас отвечает: нажавший кнопку или игрок, которому отдали «вопрос с секретом».
export function answering(room) {
  const s = room && room.state;
  if (!s || s.phase !== 'question') return null;
  const b = currentBuzz(room);
  if (b) return { player: b.player, name: b.name, secret: false };
  const c = s.current;
  if (c && c.secretFor) return { player: c.secretFor, name: c.secretName || '', secret: true };
  return null;
}

// ---------- Статистика и награды после игры ----------
// state.stats = { correct: {id: n}, wrong: {id: n}, dice: {id: n} } — копится по ходу игры.
// state.preFinal = { id: score } — счёт на момент старта финала (для «Олигарха»).
export function bumpStat(st, kind, id) {
  if (!id) return;
  st.stats = st.stats || { correct: {}, wrong: {}, dice: {} };
  const m = st.stats[kind] || (st.stats[kind] = {});
  m[id] = (m[id] || 0) + 1;
}

export function plural(n, one, few, many) {
  const m10 = Math.abs(n) % 10; const m100 = Math.abs(n) % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

export const AWARDS = [
  { key: 'brain', icon: '🧠', title: 'Мегамозг', desc: 'больше всех правильных ответов', unit: (n) => n + ' ' + plural(n, 'правильный ответ', 'правильных ответа', 'правильных ответов') },
  { key: 'try', icon: '💪', title: 'Старательный', desc: 'больше всех неправильных ответов', unit: (n) => n + ' ' + plural(n, 'неправильный ответ', 'неправильных ответа', 'неправильных ответов') },
  { key: 'gamble', icon: '🎲', title: 'Гемблинг бой', desc: 'больше всех побед в кубиках', unit: (n) => n + ' ' + plural(n, 'победа', 'победы', 'побед') + ' в кубиках' },
  { key: 'rich', icon: '💰', title: 'Олигарх', desc: 'больше всех очков до финала', unit: (n) => fmtNum(n) + ' ' + plural(n, 'очко', 'очка', 'очков') },
];

function fmtNum(n) {
  const v = Number(n) || 0;
  return (v < 0 ? '−' : '') + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009');
}

// Снимок наград: [{ key, value, text, winners: [{id, name}] }] + победитель по очкам.
export function computeAwards(state, players) {
  const st = state.stats || {};
  const best = (map, allowZero) => {
    let max = null;
    players.forEach((p) => { const v = map[p.id] || 0; if (max === null || v > max) max = v; });
    if (max === null || (!allowZero && max <= 0)) return { value: 0, winners: [] };
    return { value: max, winners: players.filter((p) => (map[p.id] || 0) === max).map((p) => ({ id: p.id, name: p.name })) };
  };
  const scores = {};
  players.forEach((p) => { scores[p.id] = p.score; });
  const pre = state.preFinal || scores;
  const maps = { brain: st.correct || {}, try: st.wrong || {}, gamble: st.dice || {}, rich: pre };
  const list = AWARDS.map((a) => {
    const r = best(maps[a.key], a.key === 'rich');
    return { key: a.key, value: r.value, text: r.winners.length ? a.unit(r.value) : '', winners: r.winners };
  });
  const top = best(scores, true);
  return { list: list, top: { value: top.value, text: top.winners.length ? fmtNum(top.value) + ' ' + plural(top.value, 'очко', 'очка', 'очков') : '', winners: top.winners } };
}
