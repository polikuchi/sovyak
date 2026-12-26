import {
  $, $all, esc, nl2br, fmtScore, toast, errMsg, clone, genId, genRoomCode, openModal, confirmModal,
  promptModal, copyText, inviteUrl, qrSvg, parseTime, fmtTime, debounce, isDemoMode, baseUrl,
} from './util.js';
import { MEDIA_TYPES, hasMedia, previewHtml, mediaLabel, parseYouTube } from './media.js';
import {
  defaultConfig, roundValues, buildBoard, initialState, roundDone, cellsLeft, currentBuzz, banTurn,
  playerName, MAX_PLAYERS_LIMIT, placementLabels, diceValues, diceOutcome, MODIFIERS, MOD_ORDER, modKey, hasEffect, answering, AWARDS, computeAwards, bumpStat,
} from './game.js';
import Sortable from 'sortablejs';

const CONFIG_KEY = 'sovyak-game-config';
let tsCounter = 0;
function ts() { tsCounter = (tsCounter + 1) % 1000; return Date.now() * 1000 + tsCounter; }

export function startAdmin(api, root) {
  new AdminApp(api, root);
}

function AdminApp(api, root) {
  this.api = api;
  this.root = root;
  this.packs = [];
  this.tab = 'game';
  this.code = null;
  this.room = null;
  this.board = null;
  this.players = [];
  this.entries = [];
  this.rev = 0;
  this.scoreStep = Number(localStorage.getItem('sovyak-score-step')) || 100;
  this.editingPackId = null;
  this.config = loadConfig();
  this.boot();
}

function loadConfig() {
  try {
    const c = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null');
    if (c && c.rounds) return c;
  } catch (e) { /* ignore */ }
  return defaultConfig();
}

AdminApp.prototype.saveConfig = function () {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(this.config));
};

AdminApp.prototype.boot = async function () {
  this.root.innerHTML = '<div class="screen center"><div class="spinner"></div></div>';
  try {
    const res = await this.api.adminCheck();
    if (!res.ok) return this.renderLogin(res.reason === 'not-admin' ? 'Аккаунт ' + res.email + ' не является админом. Админ — тот, кто вошёл первым.' : '');
    this.email = res.email;
    await this.afterLogin();
  } catch (e) {
    this.renderLogin(errMsg(e));
  }
};

AdminApp.prototype.renderLogin = function (msg) {
  const self = this;
  this.root.innerHTML =
    '<div class="screen center admin-login">' +
    '<div class="logo-big">СОВЯК</div><p class="muted">Вход для ведущего</p>' +
    (msg ? '<p class="error-text">' + esc(msg) + '</p>' : '') +
    '<input id="al-email" class="input" type="email" placeholder="Почта" autocomplete="username">' +
    '<input id="al-pass" class="input" type="password" placeholder="Пароль" autocomplete="current-password">' +
    '<button id="al-go" class="btn btn-gold btn-xl">Войти</button>' +
    '<a href="./" class="link-muted">← на главную</a></div>';
  const go = async () => {
    const b = $('#al-go');
    b.disabled = true;
    try {
      const res = await self.api.signIn($('#al-email').value.trim(), $('#al-pass').value);
      if (!res.ok) { await self.api.signOut(); return self.renderLogin('Этот аккаунт не является админом'); }
      self.email = res.email;
      await self.afterLogin();
    } catch (e) {
      toast(errMsg(e), 'error');
      b.disabled = false;
    }
  };
  $('#al-go').onclick = go;
  $('#al-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
};

AdminApp.prototype.afterLogin = async function () {
  const self = this;
  this.root.innerHTML =
    '<div class="admin">' +
    '<header class="a-head"><div class="a-logo">СОВЯК' + (isDemoMode() ? ' <span class="badge">демо</span>' : '') + '</div>' +
    '<nav class="a-tabs">' +
    '<button data-tab="game">🎮 Игра</button><button data-tab="packs">📚 Темы</button><button data-tab="new">✨ Новая игра</button>' +
    '</nav><button class="btn btn-ghost btn-sm" id="a-logout">Выйти</button></header>' +
    '<main class="a-main" id="a-main"></main></div>';
  $all('[data-tab]').forEach((b) => { b.onclick = () => self.setTab(b.getAttribute('data-tab')); });
  $('#a-logout').onclick = async () => {
    if (self.unsub) self.unsub();
    await self.api.signOut();
    location.href = './' + (isDemoMode() ? '?demo=1' : '');
  };
  $('#a-main').addEventListener('click', (e) => self.onClick(e));
  await this.loadPacks();
  try {
    const rooms = await this.api.listMyRooms();
    if (rooms && rooms.length) await this.attachRoom(rooms[0].code);
  } catch (e) { toast(errMsg(e), 'error'); }
  this.setTab(this.code ? 'game' : (this.packs.length ? 'new' : 'packs'));
};

AdminApp.prototype.loadPacks = async function () {
  try { this.packs = await this.api.listPacks(); } catch (e) { toast(errMsg(e), 'error'); }
};

AdminApp.prototype.setTab = function (tab) {
  this.tab = tab;
  $all('[data-tab]').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tab') === tab));
  this.render();
};

AdminApp.prototype.render = function () {
  const main = $('#a-main');
  if (!main) return;
  if (this.tab === 'game') main.innerHTML = this.gameHtml();
  else if (this.tab === 'packs') main.innerHTML = this.editingPackId ? this.packEditorHtml() : this.packsHtml();
  else if (this.tab === 'new') { main.innerHTML = this.newGameHtml(); this.bindNewGame(); }
  if (this.tab === 'packs' && this.editingPackId) this.bindPackEditor();
};

// =====================================================================
//  Комната и синхронизация
// =====================================================================
AdminApp.prototype.attachRoom = async function (code) {
  const self = this;
  if (this.unsub) this.unsub();
  this.code = code;
  this.room = await this.api.getRoom(code);
  this.board = await this.api.getSecrets(code);
  this.players = await this.api.listPlayers(code);
  this.rev = (this.room && this.room.state && this.room.state.rev) || 0;
  this.unsub = this.api.subscribe(code, {
    onRoom: (r) => {
      if (!r) { self.code = null; self.room = null; if (self.tab === 'game') self.render(); return; }
      const incomingRev = (r.state && r.state.rev) || 0;
      if (self.room && incomingRev < self.rev) {
        // Пришло устаревшее состояние — берём только кнопку и баны.
        self.room = Object.assign({}, self.room, { buzz: r.buzz, bans: r.bans, rolls: r.rolls });
      } else {
        self.room = r;
        self.rev = incomingRev;
      }
      self.processDice();
      if (self.tab === 'game') self.render();
    },
    onPlayers: (p) => { self.players = p || []; if (self.tab === 'game') self.render(); },
    onFinal: (f) => { self.entries = f || []; self.syncReady(); if (self.tab === 'game') self.render(); },
    slowPollMs: 5000,
  });
};

AdminApp.prototype.mutate = function (fn) {
  if (!this.room) return;
  const s = clone(this.room.state);
  fn(s);
  this.rev = (this.rev || 0) + 1;
  s.rev = this.rev;
  this.room = Object.assign({}, this.room, { state: s });
  if (this.tab === 'game') this.render();
  const code = this.code;
  const api = this.api;
  this._queue = (this._queue || Promise.resolve()).then(() => api.updateState(code, s)).catch((e) => toast(errMsg(e), 'error'));
  return this._queue;
};

AdminApp.prototype.addScore = function (id, delta) {
  const p = this.players.find((x) => x.id === id);
  if (!p) return;
  this.setScore(id, p.score + delta);
};

AdminApp.prototype.setScore = function (id, score) {
  const p = this.players.find((x) => x.id === id);
  if (!p) return;
  p.score = score;
  if (this.tab === 'game') this.render();
  this.api.setScore(this.code, id, score).catch((e) => toast(errMsg(e), 'error'));
};

AdminApp.prototype.syncReady = function () {
  const s = this.room && this.room.state;
  if (!s || s.phase !== 'final' || !s.final) return;
  const stage = s.final.stage;
  if (stage !== 'bets' && stage !== 'question') return;
  const ids = this.entries.filter((e) => (stage === 'bets' ? e.bet : e.answer)).map((e) => e.player_id).sort();
  const cur = (s.final.ready || []).slice().sort();
  if (JSON.stringify(ids) !== JSON.stringify(cur)) this.mutate((st) => { st.final.ready = ids; });
};

// =====================================================================
//  Вкладка «Игра»
// =====================================================================
AdminApp.prototype.gameHtml = function () {
  if (!this.code || !this.room) {
    return '<div class="card center-card"><h2>Нет активной игры</h2><p class="muted">Соберите игру во вкладке «Новая игра».</p>' +
      '<button class="btn btn-gold" data-act="tab" data-tab="new">✨ Новая игра</button></div>';
  }
  const s = this.room.state;
  const tvUrl = inviteUrl(this.code, 'tv');
  let html = '<div class="card room-card">' +
    '<div class="room-code-box"><span class="muted small">Код комнаты</span><span class="room-code">' + esc(this.code) + '</span></div>' +
    '<div class="row gap wrap">' +
    '<button class="btn btn-ghost btn-sm" data-act="copy" data-text="' + esc(tvUrl) + '">📺 Ссылка для ТВ</button>' +
    '<a class="btn btn-ghost btn-sm" href="' + esc(tvUrl) + '" target="_blank" rel="noopener">Открыть ТВ здесь</a>' +
    '<button class="btn btn-ghost btn-sm" data-act="copy" data-text="' + esc(inviteUrl(this.code)) + '">📱 Ссылка игрокам</button>' +
    '<button class="btn btn-ghost btn-sm" data-act="qr">QR</button>' +
    '<button class="btn btn-sm ' + (s.showQr ? 'btn-gold' : 'btn-ghost') + '" data-act="toggleQr">QR на ТВ: ' + (s.showQr ? 'вкл' : 'выкл') + '</button>' +
    '<button class="btn btn-sm btn-ghost" data-act="diceStart">🎲 Кубик</button>' +
    '<button class="btn btn-sm ' + (this.board && this.board.prize && hasMedia(this.board.prize.media) ? 'btn-ghost' : 'btn-red-ghost') + '" data-act="prize">🎁 Приз' + (this.board && this.board.prize && hasMedia(this.board.prize.media) ? '' : ' (не загружен)') + '</button>' +
    '<button class="btn btn-sm btn-red-ghost" data-act="endRoom">Удалить игру</button>' +
    '</div></div>';
  html += '<div class="a-cols"><div class="card control">' + this.controlHtml(s) + '</div>' +
    '<div class="card players-card">' + this.playersHtml(s) + '</div></div>';
  return html;
};

AdminApp.prototype.playersHtml = function (s) {
  const steps = [50, 100, 200, 300, 500, 1000, 2000];
  if (steps.indexOf(this.scoreStep) < 0) steps.push(this.scoreStep);
  steps.sort((x, y) => x - y);
  let html = '<div class="row between"><h3>Игроки (' + this.players.length + '/' + (s.maxPlayers || 10) + ')</h3>' +
    '<label class="small muted">шаг <select id="score-step" data-act-change="step">' +
    steps.map((v) => '<option value="' + v + '"' + (v === this.scoreStep ? ' selected' : '') + '>' + v + '</option>').join('') + '<option value="custom">своё…</option></select></label></div>';
  if (!this.players.length) return html + '<p class="muted">Пока никого. Пусть игроки сканируют QR на ТВ или откроют ссылку.</p>';
  const buzz = s.phase === 'question' ? answering(this.room) : null;
  const locked = (s.buzzer && s.buzzer.locked) || [];
  html += '<div class="plist">';
  this.players.forEach((p) => {
    const cls = buzz && buzz.player === p.id ? ' is-buzz' : (s.phase === 'question' && locked.indexOf(p.id) >= 0 ? ' is-locked' : '');
    html += '<div class="prow' + cls + '"><div class="pname">' + esc(p.name) + (s.chooser === p.id ? ' <span class="tag">выбирает</span>' : '') + this.effTagsHtml(s, p.id) + '</div>' +
      '<button class="pscore" data-act="editScore" data-id="' + p.id + '" title="Изменить счёт">' + fmtScore(p.score) + '</button>' +
      '<button class="btn btn-sm btn-ghost" data-act="score" data-id="' + p.id + '" data-d="-1">−</button>' +
      '<button class="btn btn-sm btn-ghost" data-act="score" data-id="' + p.id + '" data-d="1">+</button>' +
      '<button class="btn btn-sm btn-ghost" data-act="scoreDialog" data-id="' + p.id + '" title="Добавить или отнять любое число">±</button>' +
      '<button class="btn btn-sm btn-ghost" data-act="menuPlayer" data-id="' + p.id + '">⋯</button></div>';
  });
  return html + '</div>';
};

AdminApp.prototype.controlHtml = function (s) {
  if (s.dice) return this.diceControlHtml(s) + '<hr class="sep">' + this.phaseControlHtml(s);
  return this.phaseControlHtml(s);
};

AdminApp.prototype.diceControlHtml = function (s) {
  const d = s.dice;
  const vals = diceValues(this.room);
  const name = (id) => esc(playerName(this.players, id));
  const bt = d.battle;
  let html = '<div class="dice-ctrl"><div class="row between"><h3>' + (bt ? '⚔ Баттл на ' + fmtScore(bt.amount) : '🎲 Кубик') + (d.round > 1 ? ' · переброс №' + (d.round - 1) : '') + '</h3>' +
    '<button class="btn btn-ghost btn-sm" data-act="diceClose">Закрыть</button></div>';
  if (d.winner) html += '<div class="notice">Победил: <b>' + name(d.winner) + '</b> (' + vals[d.winner] + ')' + (bt && bt.applied ? ' — забрал ' + fmtScore(bt.amount) : '') + '</div>';
  else if (d.tie && d.tie.length) html += '<div class="notice">Ничья у: ' + d.tie.map(name).join(', ') + '. Сейчас перебросят…</div>';
  html += '<div class="flist">';
  (d.active || []).forEach((id) => {
    const v = vals[id];
    html += '<div class="frow"><span>' + name(id) + '</span>' +
      (v != null ? '<b class="dice-val">' + v + '</b>'
        : (d.open ? '<button class="btn btn-sm btn-ghost" data-act="diceRollFor" data-id="' + id + '">кинуть за него</button>' : '<span class="muted">—</span>')) + '</div>';
  });
  html += '</div><div class="row gap wrap mt">';
  if (d.tie && d.tie.length) html += '<button class="btn btn-gold btn-sm" data-act="diceRetie">Перебросить ничью сейчас</button>';
  if (d.winner && !bt) html += '<button class="btn btn-gold btn-sm" data-act="diceChooser">Сделать выбирающим</button>';
  if (d.winner && bt) html += '<button class="btn btn-gold btn-sm" data-act="diceClose">Готово</button>';
  html += '<button class="btn btn-ghost btn-sm" data-act="diceAgain">Бросить заново</button></div></div>';
  return html;
};

AdminApp.prototype.diceStart = function () {
  const self = this;
  if (!this.players.length) return toast('Нет игроков', 'error');
  const m = openModal('<h3>🎲 Кто бросает кубик?</h3><p class="muted small">У кого выпадет больше — тот победил. При ничьей лидеры перебрасывают.</p>' +
    '<div class="col gap mt">' + this.players.map((p) => '<label class="frow"><span>' + esc(p.name) + '</span><input type="checkbox" class="dice-pick" value="' + p.id + '" checked></label>').join('') + '</div>' +
    '<div class="row gap mt"><button class="btn btn-ghost grow" data-close>Отмена</button><button class="btn btn-gold grow" id="dice-go">Бросаем!</button></div>');
  $('#dice-go', m.el).onclick = () => {
    const ids = $all('.dice-pick', m.el).filter((c) => c.checked).map((c) => c.value);
    if (!ids.length) return toast('Выберите хотя бы одного игрока', 'error');
    m.close();
    self.startDice(ids);
  };
};

AdminApp.prototype.startDice = function (ids, battle, extra) {
  this._diceKey = null;
  return this.mutate((st) => {
    st.dice = { id: genId('d'), open: true, round: 1, active: ids, all: ids, winner: null, tie: null, ts: ts(), battle: battle || null };
    if (extra) extra(st);
  });
};

// Ведущий — «судья»: когда все бросили, определяет победителя или запускает переброс.
AdminApp.prototype.processDice = function () {
  const s = this.room && this.room.state;
  const d = s && s.dice;
  if (!d || !d.open) return;
  const out = diceOutcome(this.room);
  if (!out.done) return;
  const key = d.id + ':' + d.round;
  if (this._diceKey === key) return;
  this._diceKey = key;
  const self = this;
  if (out.leaders.length === 1) {
    const win = out.leaders[0];
    const bt = d.battle;
    if (bt && !bt.applied) {
      // Баттл: победитель забирает очки у проигравшего.
      const loser = (d.all || []).filter((id) => id !== win)[0];
      const pw = this.players.find((p) => p.id === win);
      const pl = this.players.find((p) => p.id === loser);
      if (pw && pl) {
        this.setScore(pw.id, pw.score + bt.amount);
        this.setScore(pl.id, pl.score - bt.amount);
      }
      const txt = playerName(this.players, win) + ' забирает ' + fmtScore(bt.amount) + ' · ' + playerName(this.players, loser) + ' −' + fmtScore(bt.amount);
      this.mutate((st) => {
        st.dice.open = false; st.dice.winner = win; st.dice.tie = null; st.dice.battle.applied = true;
        bumpStat(st, 'dice', win);
        if (st.mod && st.phase === 'mod') st.mod.result = txt;
      });
      return;
    }
    this.mutate((st) => { st.dice.open = false; st.dice.winner = win; st.dice.tie = null; bumpStat(st, 'dice', win); });
  } else {
    this.mutate((st) => { st.dice.open = false; st.dice.tie = out.leaders; });
    clearTimeout(this._tieT);
    this._tieT = setTimeout(() => self.retie(key), 2600);
  }
};

AdminApp.prototype.retie = function (key) {
  const d = this.room && this.room.state.dice;
  if (!d || !d.tie || !d.tie.length || (key && d.id + ':' + d.round !== key)) return;
  clearTimeout(this._tieT);
  return this.mutate((st) => {
    st.dice.active = st.dice.tie;
    st.dice.tie = null;
    st.dice.round += 1;
    st.dice.open = true;
  });
};

AdminApp.prototype.phaseControlHtml = function (s) {
  if (s.phase === 'lobby') {
    return '<h3>Лобби</h3><p class="muted">На ТВ показан QR-код. Когда все подключатся — начинайте.</p>' +
      '<button class="btn btn-gold btn-xl" data-act="startGame">▶ Начать игру</button>' +
      '<hr class="sep">' + this.lobbyModsHtml(s);
  }
  if (s.phase === 'board') return this.boardControlHtml(s);
  if (s.phase === 'mod' && s.mod) return this.modControlHtml(s);
  if (s.phase === 'question') return this.questionControlHtml(s);
  if (s.phase === 'answer') {
    const c = s.current;
    return '<div class="q-ctrl-head"><span>' + esc(c.topic) + '</span><b>' + esc(c.value) + '</b></div>' +
      '<div class="answer-box"><div class="small muted">На экране ответ</div>' + (c.answer ? nl2br(c.answer) : '—') + '</div>' +
      this.mediaCtrlHtml(c.answerMedia) +
      '<button class="btn btn-gold btn-xl mt" data-act="toBoard">← К табло</button>';
  }
  if (s.phase === 'final') return this.finalControlHtml(s);
  if (s.phase === 'awards' && s.awards) return this.awardsControlHtml(s);
  if (s.phase === 'end') {
    return '<h3>Игра окончена 🏆</h3><p class="muted">На ТВ показаны итоги.</p>' +
      '<div class="row gap wrap"><button class="btn btn-ghost" data-act="backFromEnd">← Вернуться</button>' +
      '<button class="btn btn-ghost" data-act="startAwards">🏅 Награды и сундук</button>' +
      '<button class="btn btn-gold" data-act="tab" data-tab="new">✨ Новая игра</button></div>';
  }
  return '';
};

AdminApp.prototype.roundTabsHtml = function (s) {
  let html = '<div class="round-tabs">';
  s.rounds.forEach((r, i) => {
    const left = cellsLeft(s, i);
    html += '<button class="' + (i === s.round && s.phase !== 'final' ? 'active' : '') + '" data-act="goRound" data-i="' + i + '">' + esc(r.name) + '<small>' + (left ? left + ' ост.' : '✓') + '</small></button>';
  });
  html += '<button class="' + (s.phase === 'final' ? 'active' : '') + '" data-act="startFinal">Финал</button>';
  html += '<button data-act="startAwards">Награды</button><button data-act="finish">Итоги</button></div>';
  return html;
};

// Заранее, пока игра в лобби: расстановка модификаторов по всем раундам.
AdminApp.prototype.lobbyModsHtml = function (s) {
  const ri = Math.min(this.modRound || 0, s.rounds.length - 1);
  let html = '<h3>✨ Модификаторы</h3><p class="muted small">Нажмите на ячейку, чтобы спрятать в ней модификатор. На ТВ и у игроков их не видно. ' +
    'Модификаторы из редактора тем уже стоят на своих ячейках.</p><div class="round-tabs">';
  s.rounds.forEach((r, i) => {
    html += '<button class="' + (i === ri ? 'active' : '') + '" data-act="modRound" data-i="' + i + '">' + esc(r.name) + '<small>' + this.modCount(i) + ' мод.</small></button>';
  });
  html += '</div>' + this.gridHtml(s, ri, true);
  return html;
};

AdminApp.prototype.modCount = function (ri) {
  const m = (this.board && this.board.mods) || {};
  return Object.keys(m).filter((k) => k.split(':')[0] === String(ri)).length;
};

AdminApp.prototype.gridHtml = function (s, ri, modMode) {
  const r = s.rounds[ri];
  let html = '<div class="a-board' + (modMode ? ' mod-mode' : '') + '" style="--cols:' + r.values.length + '">';
  r.topics.forEach((t, ti) => {
    html += '<div class="a-brow"><div class="a-btopic">' + esc(t.title) + '</div>';
    r.values.forEach((v, ci) => {
      const played = t.played[ci];
      const mod = this.cellMod(ri, ti, ci);
      const mi = mod && MODIFIERS[mod.type] ? '<i class="a-mod" title="' + esc(MODIFIERS[mod.type].name) + '">' + MODIFIERS[mod.type].icon + '</i>' : '';
      html += '<button class="a-bcell' + (played ? ' played' : '') + (mod ? ' has-mod' : '') + '" data-act="' + (modMode ? 'assignMod' : 'openCell') + '" data-r="' + ri + '" data-t="' + ti + '" data-c="' + ci + '">' + (played ? '·' : v) + mi + '</button>';
    });
    html += '</div>';
  });
  return html + '</div>';
};

AdminApp.prototype.boardControlHtml = function (s) {
  const r = s.rounds[s.round];
  let html = this.roundTabsHtml(s);
  html += '<div class="row between wrap gap"><p class="muted small">' + (this.modMode
    ? '✨ <b>Режим модификаторов:</b> нажмите на ячейку, чтобы спрятать в ней модификатор или убрать его. Игроки их не видят.'
    : 'Нажмите на ячейку, чтобы открыть вопрос на ТВ.' + (s.chooser ? ' Выбирает: <b>' + esc(playerName(this.players, s.chooser)) + '</b>' : '')) + '</p>' +
    '<button class="btn btn-sm ' + (this.modMode ? 'btn-gold' : 'btn-ghost') + '" data-act="modMode">' + (this.modMode ? '✓ Готово' : '✨ Модификаторы') + '</button></div>';
  html += this.gridHtml(s, s.round, !!this.modMode);
  if (roundDone(s, s.round)) {
    html += '<div class="notice mt">Раунд сыгран! ' + (s.round + 1 < s.rounds.length
      ? '<button class="btn btn-gold" data-act="goRound" data-i="' + (s.round + 1) + '">Дальше: ' + esc(s.rounds[s.round + 1].name) + ' →</button>'
      : '<button class="btn btn-gold" data-act="startFinal">Перейти к финалу →</button>') + '</div>';
  }
  return html;
};

AdminApp.prototype.mediaCtrlHtml = function (m) {
  if (!hasMedia(m) || m.type === 'image') return '';
  return '<div class="media-ctrl"><span class="small muted">' + esc(mediaLabel(m)) + ' на ТВ:</span>' +
    '<button class="btn btn-sm btn-ghost" data-act="media" data-a="play">▶</button>' +
    '<button class="btn btn-sm btn-ghost" data-act="media" data-a="pause">⏸</button>' +
    '<button class="btn btn-sm btn-ghost" data-act="media" data-a="restart">⟲ сначала</button></div>';
};

AdminApp.prototype.thumbHtml = function (m) {
  if (!hasMedia(m)) return '';
  if (m.type === 'image') return '<img class="ctrl-thumb" src="' + esc(m.url) + '" alt="">';
  if (m.type === 'youtube') {
    const y = parseYouTube(m.url);
    if (y) return '<img class="ctrl-thumb" src="https://img.youtube.com/vi/' + y.id + '/mqdefault.jpg" alt="">';
  }
  return '';
};

AdminApp.prototype.questionControlHtml = function (s) {
  const c = s.current;
  const cell = this.cellData(c.r, c.t, c.c);
  const q = (cell && cell.q) || {};
  const b = answering(this.room);
  const locked = s.buzzer.locked || [];
  let html = '<div class="q-ctrl-head"><span>' + esc(c.topic) + '</span><b>' + esc(c.value) + '</b></div>';
  html += '<div class="q-ctrl-text">' + (q.text ? nl2br(q.text) : '<i class="muted">без текста</i>') + '</div>';
  html += this.thumbHtml(q.media);
  html += this.mediaCtrlHtml(q.media);
  html += '<div class="answer-box"><div class="small muted">Ответ (видите только вы)</div>' + (q.answer ? nl2br(q.answer) : '—') +
    (hasMedia(q.answerMedia) ? '<div class="small muted">+ ' + esc(mediaLabel(q.answerMedia)) + '</div>' : '') + '</div>';

  if (b) {
    html += '<div class="buzz-who">Отвечает: <b>' + esc(b.name) + '</b>' + (b.secret ? ' · 🎁 вопрос с секретом' : '') + '</div>';
    if (hasEffect(s, 'hint', b.player)) html += '<div class="notice small mb">💡 У игрока «Подсказка ведущего» — можно подсказывать.</div>';
    if (hasEffect(s, 'wrong', b.player)) {
      html += '<div class="notice small mb">🙃 Игрок должен ответить <b>неправильно</b>: за неправильный ответ +' + c.value + ', за правильный −' + c.value + '.</div>' +
        '<div class="row gap"><button class="btn btn-green btn-xl grow" data-act="invGood">✓ Ответил неправильно +' + c.value + '</button>' +
        '<button class="btn btn-red btn-xl grow" data-act="invBad">✕ Ответил правильно −' + c.value + '</button></div>';
    } else {
      html += '<div class="row gap"><button class="btn btn-red btn-xl grow" data-act="wrong">✕ Неверно −' + c.value + '</button>' +
        '<button class="btn btn-green btn-xl grow" data-act="correct">✓ Верно +' + c.value + '</button></div>';
    }
  } else if (!s.buzzer.open) {
    html += '<button class="btn btn-gold btn-xl" data-act="openBuzzer">🔔 Открыть кнопки</button>';
  } else {
    html += '<div class="buzz-wait">Кнопки открыты — ждём нажатия…</div>';
  }
  if (locked.length) html += '<p class="small muted">Уже отвечали: ' + locked.map((id) => esc(playerName(this.players, id))).join(', ') + '</p>';
  html += '<div class="row gap wrap mt">' +
    (s.buzzer.open && !b ? '<button class="btn btn-ghost btn-sm" data-act="closeBuzzer">Закрыть кнопки</button>' : '') +
    '<button class="btn btn-ghost btn-sm" data-act="reveal">Показать ответ (без баллов)</button>' +
    '<button class="btn btn-ghost btn-sm" data-act="cancelCell">Отмена (вернуть ячейку)</button></div>';
  return html;
};

AdminApp.prototype.cellData = function (r, t, c) {
  try { return this.board.rounds[r].topics[t].cells[c]; } catch (e) { return null; }
};

// ---------- Финал (панель ведущего) ----------
AdminApp.prototype.finalControlHtml = function (s) {
  const f = s.final;
  const name = (id) => esc(playerName(this.players, id));
  const entry = (id) => this.entries.find((e) => e.player_id === id) || {};
  let html = this.roundTabsHtml(s) + '<h3>Финал</h3>';
  if (f.stage === 'bets') {
    html += '<p class="muted">Участники делают ставки на телефонах. Пока вы не нажали «Принять», ставки можно менять.</p><div class="flist">';
    f.participants.forEach((id) => { const e = entry(id); html += '<div class="frow"><span>' + name(id) + '</span><b>' + (e.bet ? fmtScore(e.bet) : '…') + '</b></div>'; });
    html += '</div><button class="btn btn-gold btn-xl mt" data-act="acceptBets">Принять ставки</button>';
  } else if (f.stage === 'betsReveal') {
    const left = f.participants.filter((id) => !f.revealed.some((r) => r.id === id));
    html += '<p class="muted">Показывайте ставки на ТВ по одной.</p><div class="flist">';
    f.participants.forEach((id) => {
      const shown = f.revealed.some((r) => r.id === id);
      html += '<div class="frow' + (shown ? ' done' : '') + '"><span>' + name(id) + '</span><b>' + fmtScore(entry(id).bet || 0) + '</b>' +
        (shown ? '<span class="tag">показано</span>' : '<button class="btn btn-sm btn-ghost" data-act="revealBet" data-id="' + id + '">Показать</button>') + '</div>';
    });
    html += '</div>' + (left.length
      ? '<button class="btn btn-gold btn-xl mt" data-act="revealBet" data-id="' + left[0] + '">Показать следующую ставку</button>'
      : '<button class="btn btn-gold btn-xl mt" data-act="toBans">К выбору темы →</button>');
  } else if (f.stage === 'bans') {
    const bans = this.room.bans || [];
    const left = f.topics.length - bans.length;
    const turn = banTurn(s, bans);
    html += left > 1
      ? '<p>Убирает тему: <b class="gold">' + name(turn) + '</b> (на своём телефоне). Можно убрать за него:</p>'
      : '<p>Осталась тема финала!</p>';
    html += '<div class="final-topics-admin">';
    f.topics.forEach((t, i) => {
      const banned = bans.indexOf(i) >= 0;
      html += '<button class="ftopic' + (banned ? ' banned' : '') + '" data-act="adminBan" data-i="' + i + '"' + (banned || left <= 1 ? ' disabled' : '') + '>' + esc(t) + '</button>';
    });
    html += '</div><div class="row gap wrap mt">' + (bans.length ? '<button class="btn btn-ghost btn-sm" data-act="undoBan">↶ Вернуть тему</button>' : '') +
      (left <= 1 ? '<button class="btn btn-gold btn-xl grow" data-act="showFinalQ">Показать финальный вопрос</button>' : '') + '</div>';
  } else if (f.stage === 'question') {
    const fq = this.finalQ();
    html += '<div class="q-ctrl-text">' + nl2br((fq && fq.text) || '') + '</div>' + this.mediaCtrlHtml(fq && fq.media) +
      '<div class="answer-box"><div class="small muted">Ответ</div>' + nl2br((fq && fq.answer) || '—') + '</div>' +
      '<div class="row gap wrap"><button class="btn btn-ghost btn-sm" data-act="timer" data-sec="30">⏱ 30 сек</button>' +
      '<button class="btn btn-ghost btn-sm" data-act="timer" data-sec="60">⏱ 60 сек</button><button class="btn btn-ghost btn-sm" data-act="timer" data-sec="0">Стоп таймер</button></div>' +
      '<div class="flist mt">';
    f.participants.forEach((id) => { const e = entry(id); html += '<div class="frow"><span>' + name(id) + '</span><span class="muted">' + (e.answer ? '✓ ответил' : '…') + '</span></div>'; });
    html += '</div><button class="btn btn-gold btn-xl mt" data-act="acceptAnswers">Принять ответы</button>';
  } else if (f.stage === 'answers' || f.stage === 'answerShown') {
    const fq = this.finalQ();
    html += '<div class="answer-box"><div class="small muted">Правильный ответ</div>' + nl2br((fq && fq.answer) || '—') + '</div><div class="flist">';
    f.participants.forEach((id) => {
      const e = entry(id);
      const res = f.results ? f.results[id] : undefined;
      html += '<div class="frow col"><div class="row between"><span><b>' + name(id) + '</b> · ставка ' + fmtScore(e.bet || 0) + '</span>' +
        (res === true ? '<span class="tag ok">верно</span>' : res === false ? '<span class="tag bad">неверно</span>' : '') + '</div>' +
        '<div class="fanswer">' + (e.answer ? esc(e.answer) : '<i class="muted">нет ответа</i>') + '</div>' +
        '<div class="row gap"><button class="btn btn-sm btn-ghost" data-act="revealAns" data-id="' + id + '">Показать на ТВ</button>' +
        (res === undefined ? '<button class="btn btn-sm btn-red" data-act="markFinal" data-id="' + id + '" data-ok="0">✕</button>' +
          '<button class="btn btn-sm btn-green" data-act="markFinal" data-id="' + id + '" data-ok="1">✓</button>' : '') + '</div></div>';
    });
    html += '</div><div class="row gap wrap mt"><button class="btn btn-ghost" data-act="showFinalA">Показать правильный ответ</button>' +
      '<button class="btn btn-gold grow" data-act="startAwards">🏅 Награды и сундук →</button>' +
      '<button class="btn btn-ghost" data-act="finish">🏆 Сразу итоги</button></div>';
    if (f.stage === 'answerShown') html += this.mediaCtrlHtml(fq && fq.answerMedia);
  }
  return html;
};

AdminApp.prototype.finalQ = function () {
  const f = this.room.state.final;
  if (!f || f.topicIdx == null || !this.board.final[f.topicIdx]) return null;
  return this.board.final[f.topicIdx].q;
};

// ---------- Обработка нажатий ----------
AdminApp.prototype.onClick = async function (e) {
  const el = e.target.closest ? e.target.closest('[data-act]') : null;
  if (!el || el.disabled) return;
  const act = el.getAttribute('data-act');
  const d = (k) => el.getAttribute('data-' + k);
  const self = this;
  const s = this.room ? this.room.state : null;
  switch (act) {
    case 'tab': return this.setTab(d('tab'));
    case 'copy': return copyText(d('text'));
    case 'qr': {
      const url = inviteUrl(this.code);
      openModal('<h3>Подключение игроков</h3><div class="qr-big">' + qrSvg(url) + '</div><p class="center small">' + esc(url) + '</p><button class="btn btn-ghost" data-close>Закрыть</button>');
      return;
    }
    case 'toggleQr': return this.mutate((st) => { st.showQr = !st.showQr; });
    case 'endRoom':
      if (!(await confirmModal('Удалить игру ' + this.code + '?', 'Игроки и экран ТВ отключатся. Темы и вопросы останутся.', 'Удалить', true))) return;
      try { await this.api.deleteRoom(this.code); } catch (er) { return toast(errMsg(er), 'error'); }
      if (this.unsub) this.unsub();
      this.code = null; this.room = null; this.board = null; this.players = [];
      return this.render();
    case 'score': return this.addScore(d('id'), Number(d('d')) * this.scoreStep);
    case 'editScore': {
      const p = this.players.find((x) => x.id === d('id'));
      if (!p) return;
      const v = await promptModal('Счёт игрока ' + p.name, p.score, { type: 'number', inputmode: 'numeric' });
      if (v === null || v === '' || isNaN(Number(v))) return;
      return this.setScore(p.id, Math.round(Number(v)));
    }
    case 'menuPlayer': return this.playerMenu(d('id'));
    case 'startGame':
      return this.mutate((st) => { st.phase = 'board'; st.round = 0; st.showQr = false; st.intro = { title: st.rounds[0].name, ts: ts() }; });
    case 'goRound': {
      const i = Number(d('i'));
      return this.mutate((st) => {
        st.phase = 'board'; st.round = i; st.current = null; st.buzzer.open = false; st.mod = null;
        st.intro = { title: st.rounds[i].name, ts: ts() };
      });
    }
    case 'openCell': return this.openCell(s.round, Number(d('t')), Number(d('c')));
    case 'openBuzzer': return this.mutate((st) => { st.buzzer.open = true; st.sfx = { type: 'open', ts: ts() }; });
    case 'closeBuzzer': return this.mutate((st) => { st.buzzer.open = false; });
    case 'correct': return this.markCorrect();
    case 'wrong': return this.markWrong();
    case 'invGood': return this.judgeAndLock(1, 'green', 'wrong');
    case 'invBad': return this.judgeAndLock(-1, 'red', 'correct');
    // ----- награды и сундук -----
    case 'startAwards': return this.startAwards();
    case 'awStep': return this.mutate((st) => { st.awards.step = Math.max(0, Math.min(5, st.awards.step + Number(d('d')))); st.awards.chest = null; st.sfx = { type: 'reveal', ts: ts() }; });
    case 'openChest': return this.openChest();
    case 'awBack': return this.mutate((st) => { st.phase = st.awards.from || 'final'; });
    case 'toPodium': return this.mutate((st) => { st.prevPhase = 'awards'; st.phase = 'end'; });
    case 'prize': return this.prizeModal('room');
    case 'prizeCfg': return this.prizeModal('config');
    // ----- модификаторы -----
    case 'modMode': this.modMode = !this.modMode; return this.render();
    case 'modRound': this.modRound = Number(d('i')); return this.render();
    case 'assignMod': return this.assignMod(Number(d('r')), Number(d('t')), Number(d('c')));
    case 'scoreDialog': return this.scoreDialog(d('id'));
    case 'modPick': this.modSel = this.modSel || {}; this.modSel[d('k')] = d('id'); return this.render();
    case 'modAmount': {
      const k = d('k');
      const v = await promptModal(k === 'battle' ? 'Сколько забирает победитель баттла' : 'Сколько забрать', (this.modSel || {})[k], { type: 'number', inputmode: 'numeric' });
      if (v === null || v === '' || !(Number(v) > 0)) return;
      this.modSel[k] = Math.round(Number(v));
      return this.render();
    }
    case 'modApply': return this.modApply();
    case 'modBattle': return this.modBattle();
    case 'modCancel': case 'modBoard': return this.mutate((st) => { st.phase = 'board'; st.mod = null; });
    case 'modOpenQ': { const md = s.mod; return this._openCell(md.r, md.t, md.c); }
    case 'effOff': { const k = d('k'); const id = d('id'); return this.mutate((st) => { st.effects = st.effects || {}; st.effects[k] = (st.effects[k] || []).filter((x) => x !== id); }); }
    case 'reveal': return this.revealAnswer(null);
    case 'cancelCell': return this.mutate((st) => { st.phase = 'board'; st.current = null; st.buzzer.open = false; });
    case 'toBoard': return this.mutate((st) => { st.phase = 'board'; st.current = null; st.buzzer.open = false; });
    case 'media': return this.mutate((st) => { st.mediaCmd = { action: d('a'), ts: ts() }; });
    case 'step': return;
    // ----- кубик -----
    case 'diceStart': return this.diceStart();
    case 'diceClose': clearTimeout(this._tieT); return this.mutate((st) => { st.dice = null; });
    case 'diceAgain': {
      const bt = s.dice && s.dice.battle;
      return this.startDice((s.dice && s.dice.all) || this.players.map((p) => p.id), bt && !bt.applied ? { amount: bt.amount, applied: false } : null);
    }
    case 'diceRetie': return this.retie(null);
    case 'diceChooser': return this.mutate((st) => { st.chooser = st.dice.winner; st.dice = null; });
    case 'diceRollFor': return this.api.diceRoll(this.code, d('id')).catch((er) => toast(errMsg(er), 'error'));
    // ----- порядок вопросов -----
    case 'qUp': case 'qDown': {
      const i = Number(d('i'));
      return this.moveQuestion(i, act === 'qUp' ? i - 1 : i + 1);
    }
    // ----- финал -----
    case 'startFinal': return this.startFinal();
    case 'acceptBets': return this.mutate((st) => { st.final.stage = 'betsReveal'; st.final.revealed = []; st.final.revealCur = null; });
    case 'revealBet': {
      const id = d('id');
      const e2 = this.entries.find((x) => x.player_id === id) || {};
      return this.mutate((st) => {
        if (!st.final.revealed.some((r) => r.id === id)) st.final.revealed.push({ id: id, bet: e2.bet || 0 });
        st.final.revealCur = id;
        st.sfx = { type: 'reveal', ts: ts() };
      });
    }
    case 'toBans': {
      const order = s.final.participants.slice().sort((a, b) => {
        const pa = this.players.find((p) => p.id === a); const pb = this.players.find((p) => p.id === b);
        return (pa ? pa.score : 0) - (pb ? pb.score : 0);
      });
      await this.api.setBans(this.code, []).catch(() => {});
      this.room.bans = [];
      return this.mutate((st) => { st.final.stage = 'bans'; st.final.order = order; st.final.revealCur = null; });
    }
    case 'adminBan': {
      const bans = (this.room.bans || []).concat([Number(d('i'))]);
      this.room.bans = bans;
      this.render();
      return this.api.setBans(this.code, bans).catch((er) => toast(errMsg(er), 'error'));
    }
    case 'undoBan': {
      const bans = (this.room.bans || []).slice(0, -1);
      this.room.bans = bans;
      this.render();
      return this.api.setBans(this.code, bans).catch((er) => toast(errMsg(er), 'error'));
    }
    case 'showFinalQ': {
      const bans = this.room.bans || [];
      const idx = s.final.topics.findIndex((t, i) => bans.indexOf(i) < 0);
      const item = this.board.final[idx];
      const q = (item && item.q) || {};
      return this.mutate((st) => {
        st.final.stage = 'question';
        st.final.topicIdx = idx;
        st.final.question = { topic: st.final.topics[idx], text: q.text || '', media: q.media || null };
        st.final.ready = [];
        st.final.timerEnd = 0;
        st.sfx = { type: 'question', ts: ts() };
      });
    }
    case 'timer': {
      const sec = Number(d('sec'));
      return this.mutate((st) => { st.final.timerEnd = sec ? Date.now() + sec * 1000 : 0; });
    }
    case 'acceptAnswers': return this.mutate((st) => { st.final.stage = 'answers'; st.final.revealCur = null; st.final.results = st.final.results || {}; st.final.timerEnd = 0; });
    case 'revealAns': {
      const id = d('id');
      const e3 = this.entries.find((x) => x.player_id === id) || {};
      return this.mutate((st) => {
        st.final.stage = 'answers';
        const res = st.final.results ? st.final.results[id] : undefined;
        st.final.revealCur = { id: id, answer: e3.answer || '', bet: e3.bet || 0, result: res === undefined ? null : res };
        st.sfx = { type: 'reveal', ts: ts() };
      });
    }
    case 'markFinal': {
      const id = d('id');
      const ok = d('ok') === '1';
      const e4 = this.entries.find((x) => x.player_id === id) || {};
      this.addScore(id, (ok ? 1 : -1) * (e4.bet || 0));
      return this.mutate((st) => {
        st.final.results = st.final.results || {};
        st.final.results[id] = ok;
        bumpStat(st, ok ? 'correct' : 'wrong', id);
        st.final.stage = 'answers';
        st.final.revealCur = { id: id, answer: e4.answer || '', bet: e4.bet || 0, result: ok };
        st.flash = { color: ok ? 'green' : 'red', ts: ts() };
      });
    }
    case 'showFinalA': {
      const fq = this.finalQ() || {};
      return this.mutate((st) => {
        st.final.stage = 'answerShown';
        st.final.answer = { text: fq.answer || '', media: fq.answerMedia || null };
        st.sfx = { type: 'reveal', ts: ts() };
      });
    }
    case 'finish':
      if (!(await confirmModal('Показать итоги игры?', 'На ТВ появится пьедестал.', 'Показать'))) return;
      return this.mutate((st) => { st.prevPhase = st.phase; st.phase = 'end'; });
    case 'backFromEnd': return this.mutate((st) => { st.phase = st.prevPhase || 'board'; });
    // ----- темы -----
    default:
      return this.onPackClick(act, el, d);
  }
};

AdminApp.prototype.playerMenu = async function (id) {
  const p = this.players.find((x) => x.id === id);
  if (!p) return;
  const self = this;
  const m = openModal('<h3>' + esc(p.name) + '</h3><p class="muted">Счёт: ' + fmtScore(p.score) + '</p>' +
    '<div class="col gap"><button class="btn btn-ghost" data-m="chooser">Сделать выбирающим</button>' +
    '<button class="btn btn-ghost" data-m="hint">' + (hasEffect(this.room.state, 'hint', id) ? 'Выключить' : 'Включить') + ' 💡 подсказку ведущего</button>' +
    '<button class="btn btn-ghost" data-m="wrong">' + (hasEffect(this.room.state, 'wrong', id) ? 'Выключить' : 'Включить') + ' 🙃 «только неправильно»</button>' +
    '<button class="btn btn-ghost" data-m="zero">Обнулить счёт</button>' +
    '<button class="btn btn-red" data-m="kick">Удалить из игры</button>' +
    '<button class="btn btn-ghost" data-close>Закрыть</button></div>');
  $('[data-m=chooser]', m.el).onclick = () => { m.close(); self.mutate((st) => { st.chooser = id; }); };
  $('[data-m=zero]', m.el).onclick = () => { m.close(); self.setScore(id, 0); };
  ['hint', 'wrong'].forEach((k) => {
    $('[data-m=' + k + ']', m.el).onclick = () => { m.close(); self.toggleEffect(k, id); };
  });
  $('[data-m=kick]', m.el).onclick = async () => {
    m.close();
    if (!(await confirmModal('Удалить ' + p.name + ' из игры?', '', 'Удалить', true))) return;
    self.players = self.players.filter((x) => x.id !== id);
    self.render();
    self.api.removePlayer(self.code, id).catch((e) => toast(errMsg(e), 'error'));
  };
};

AdminApp.prototype.openCell = function (r, t, c) {
  const s = this.room.state;
  const mod = this.cellMod(r, t, c);
  if (mod && !s.rounds[r].topics[t].played[c] && MODIFIERS[mod.type]) return this.startMod(r, t, c, mod);
  if (s.rounds[r].topics[t].played[c]) {
    const self = this;
    confirmModal('Ячейка уже сыграна', 'Открыть её ещё раз?', 'Открыть').then((ok) => { if (ok) self._openCell(r, t, c); });
    return;
  }
  this._openCell(r, t, c);
};

AdminApp.prototype._openCell = function (r, t, c, extra) {
  const cell = this.cellData(r, t, c);
  if (!cell || !cell.q) return toast('В этой ячейке нет вопроса', 'error');
  const q = cell.q;
  const title = this.board.rounds[r].topics[t].title;
  return this.mutate((st) => {
    st.phase = 'question';
    st.current = { r: r, t: t, c: c, value: cell.value, topic: title, text: q.text || '', media: q.media || null, answer: null, answerMedia: null, openedAt: Date.now() };
    st.mod = null;
    if (extra && extra.secretFor) {
      // Вопрос с секретом: отвечает только выбранный игрок, кнопки у остальных заблокированы.
      st.current.secretFor = extra.secretFor;
      st.current.secretName = extra.secretName;
      st.buzzer = { open: false, round: (st.buzzer.round || 0) + 1, locked: extra.locked || [] };
      st.sfx = { type: 'question', ts: ts() };
      return;
    }
    st.buzzer = { open: !!st.autoOpen, round: (st.buzzer.round || 0) + 1, locked: [] };
    st.sfx = { type: st.autoOpen ? 'open' : 'question', ts: ts() };
  });
};

AdminApp.prototype.markCorrect = function () {
  const s = this.room.state;
  const b = answering(this.room);
  if (!b) return;
  this.addScore(b.player, s.current.value);
  const self = this;
  this.mutate((st) => { st.flash = { color: 'green', ts: ts() }; st.chooser = b.player; st.buzzer.open = false; bumpStat(st, 'correct', b.player); });
  // Через секунду после зелёной вспышки — слайд с ответом.
  setTimeout(() => self.revealAnswer(b.player), 1100);
};

AdminApp.prototype.markWrong = function () {
  return this.judgeAndLock(-1, 'red', 'wrong');
};

// Ответ засчитан (sign = +1/−1 от стоимости), ячейка не закрывается: игрок блокируется,
// кнопки снова открываются остальным. После «вопроса с секретом» кнопки остальным
// ведущий открывает сам.
AdminApp.prototype.judgeAndLock = function (sign, color, kind) {
  const s = this.room.state;
  const b = answering(this.room);
  if (!b) return;
  this.addScore(b.player, sign * s.current.value);
  const ids = this.players.map((p) => p.id);
  this.mutate((st) => {
    st.flash = { color: color, ts: ts() };
    bumpStat(st, kind, b.player);
    if (b.secret) {
      st.current.secretFor = null;
      st.buzzer.locked = [b.player];
      st.buzzer.round += 1;
      st.buzzer.open = false;
      return;
    }
    if (st.buzzer.locked.indexOf(b.player) < 0) st.buzzer.locked.push(b.player);
    st.buzzer.round += 1;
    st.buzzer.open = ids.some((id) => st.buzzer.locked.indexOf(id) < 0);
  });
};

AdminApp.prototype.revealAnswer = function (chooser) {
  const s = this.room.state;
  if (s.phase !== 'question' || !s.current) return;
  const c = s.current;
  const cell = this.cellData(c.r, c.t, c.c);
  const q = (cell && cell.q) || {};
  return this.mutate((st) => {
    st.phase = 'answer';
    st.current.answer = q.answer || '';
    st.current.answerMedia = q.answerMedia || null;
    st.rounds[c.r].topics[c.t].played[c.c] = true;
    st.buzzer.open = false;
    if (!chooser) st.sfx = { type: 'reveal', ts: ts() };
  });
};

AdminApp.prototype.startFinal = async function () {
  const s = this.room.state;
  if (s.phase === 'final') return;
  if (!s.finalTopics || !s.finalTopics.length) {
    return toast('Для этой игры не выбраны темы финала. Можно сразу показать итоги.', 'error');
  }
  let participants = this.players.filter((p) => p.score > 0).map((p) => p.id);
  if (!participants.length) {
    if (!(await confirmModal('Ни у кого нет положительного счёта', 'Пустить в финал всех игроков? Ставка будет от 1 до 1.', 'Пустить всех'))) return;
    participants = this.players.map((p) => p.id);
  } else if (!(await confirmModal('Начать финал?', 'В финале: ' + participants.map((id) => playerName(this.players, id)).join(', '), 'Начать'))) return;
  try {
    await this.api.clearFinal(this.code);
    await this.api.setBans(this.code, []);
  } catch (e) { return toast(errMsg(e), 'error'); }
  this.entries = [];
  this.room.bans = [];
  const pre = {};
  this.players.forEach((p) => { pre[p.id] = p.score; });
  return this.mutate((st) => {
    st.phase = 'final';
    st.preFinal = pre;
    st.current = null;
    st.buzzer.open = false;
    st.final = {
      stage: 'bets', topics: st.finalTopics.slice(), participants: participants, ready: [], revealed: [], revealCur: null,
      order: [], topicIdx: null, question: null, answer: null, results: {}, timerEnd: 0,
    };
    st.intro = { title: 'ФИНАЛ', sub: 'Делайте ставки!', ts: ts() };
  });
};

// =====================================================================
//  Вкладка «Темы» (библиотека паков)
// =====================================================================
AdminApp.prototype.packsHtml = function () {
  let html = '<div class="row between wrap gap"><h2>Темы</h2><div class="row gap wrap">' +
    '<button class="btn btn-gold" data-act="newPack">+ Новая тема</button>' +
    '<button class="btn btn-ghost btn-sm" data-act="exportAll">⬇ Экспорт всех</button>' +
    '<label class="btn btn-ghost btn-sm">⬆ Импорт<input type="file" accept=".json,application/json" id="import-file" hidden></label>' +
    '</div></div>' +
    '<p class="muted small">Одна тема — одна строка на табло. Добавьте в тему вопросов с запасом: при сборке игры они встают в ячейки по порядку: верхний — на самую дешёвую.</p>';
  if (!this.packs.length) return html + '<div class="card center-card"><p>Тем пока нет. Создайте первую!</p></div>';
  html += '<div class="pack-grid">';
  this.packs.forEach((p) => {
    const n = (p.questions || []).length;
    html += '<div class="card pack-card" data-act="editPack" data-id="' + p.id + '"><div class="pack-title">' + esc(p.title) + '</div>' +
      '<div class="muted small">' + n + ' ' + plural(n, 'вопрос', 'вопроса', 'вопросов') + '</div></div>';
  });
  return html + '</div>';
};

function plural(n, one, few, many) {
  const m10 = n % 10; const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

AdminApp.prototype.packEditorHtml = function () {
  const p = this.packs.find((x) => x.id === this.editingPackId);
  if (!p) { this.editingPackId = null; return this.packsHtml(); }
  let html = '<div class="row gap wrap"><button class="btn btn-ghost btn-sm" data-act="backPacks">← Все темы</button></div>' +
    '<div class="card mt"><label class="field-label">Название темы (видно на табло)</label>' +
    '<div class="row gap"><input id="pack-title" class="input grow" maxlength="60" value="' + esc(p.title) + '">' +
    '<button class="btn btn-ghost" data-act="savePackTitle">Сохранить</button></div></div>' +
    '<div class="row between wrap gap mt"><h3>Вопросы (' + (p.questions || []).length + ')</h3><div class="row gap wrap">' +
    '<button class="btn btn-gold" data-act="newQ">+ Добавить вопрос</button>' +
    '<button class="btn btn-ghost btn-sm" data-act="exportPack">⬇ Экспорт</button>' +
    '<button class="btn btn-red-ghost btn-sm" data-act="deletePack">Удалить тему</button></div></div>';
  const labels = placementLabels(this.config, p);
  const used = labels.some(Boolean);
  html += '<p class="muted small">Порядок важен: сверху — самые лёгкие (дешёвые) вопросы, ниже — дороже. Перетаскивайте за ⠿ или двигайте стрелками. ' +
    (this.config.shuffle ? 'Сейчас в «Новой игре» включено перемешивание — порядок не учитывается.'
      : used ? 'Справа видно, куда вопрос попадёт по настройкам «Новой игры».' : 'Тема пока не выбрана ни в одном раунде «Новой игры».') + '</p><div class="qlist" id="qlist">';
  (p.questions || []).forEach((q, i) => {
    html += '<div class="card qrow" data-i="' + i + '"><div class="qhandle" title="Перетащите">⠿</div><div class="qnum">' + (i + 1) + '</div>' +
      '<div class="qbody" data-act="editQ" data-i="' + i + '">' +
      '<div class="qtext">' + (q.text ? esc(q.text) : '<i class="muted">без текста</i>') + '</div>' +
      '<div class="qmeta">' + (hasMedia(q.media) ? '<span class="tag">' + esc(mediaLabel(q.media)) + '</span>' : '') +
      '<span class="qans">→ ' + esc(q.answer || '—') + '</span>' +
      (hasMedia(q.answerMedia) ? '<span class="tag">ответ: ' + esc(mediaLabel(q.answerMedia)) + '</span>' : '') +
      (q.mod && MODIFIERS[q.mod] ? '<span class="tag eff">' + MODIFIERS[q.mod].icon + ' ' + esc(MODIFIERS[q.mod].name) + '</span>' : '') + '</div></div>' +
      '<div class="qside">' + (labels[i] ? '<span class="tag place">' + esc(labels[i]) + '</span>' : (used ? '<span class="tag spare">запас</span>' : '')) +
      '<div class="qmove"><button class="btn btn-ghost btn-sm" data-act="qUp" data-i="' + i + '"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
      '<button class="btn btn-ghost btn-sm" data-act="qDown" data-i="' + i + '"' + (i === p.questions.length - 1 ? ' disabled' : '') + '>↓</button></div></div></div>';
  });
  if (!(p.questions || []).length) html += '<p class="muted">Вопросов пока нет.</p>';
  return html + '</div>';
};

AdminApp.prototype.bindPackEditor = function () {
  const list = $('#qlist');
  if (!list || list.children.length < 2) return;
  const self = this;
  Sortable.create(list, {
    handle: '.qhandle',
    animation: 150,
    ghostClass: 'qrow-ghost',
    onEnd: (evt) => { if (evt.oldIndex !== evt.newIndex) self.moveQuestion(evt.oldIndex, evt.newIndex); },
  });
};

AdminApp.prototype.moveQuestion = function (from, to) {
  const pack = this.packs.find((x) => x.id === this.editingPackId);
  if (!pack || to < 0 || to >= pack.questions.length || from === to) return;
  const next = clone(pack);
  const q = next.questions.splice(from, 1)[0];
  next.questions.splice(to, 0, q);
  // Сразу показываем новый порядок, сохраняем в фоне.
  const i = this.packs.indexOf(pack);
  this.packs[i] = next;
  this.render();
  return this.persistPack(next);
};

AdminApp.prototype.onPackClick = async function (act, el, d) {
  const self = this;
  const pack = this.packs.find((x) => x.id === this.editingPackId);
  switch (act) {
    case 'newPack': {
      const title = await promptModal('Название новой темы', '', { ok: 'Создать' });
      if (!title || !title.trim()) return;
      try {
        const row = await this.api.savePack({ title: title.trim(), questions: [] });
        this.packs.push(row);
        this.editingPackId = row.id;
        this.render();
      } catch (e) { toast(errMsg(e), 'error'); }
      return;
    }
    case 'editPack': this.editingPackId = d('id'); return this.render();
    case 'backPacks': this.editingPackId = null; return this.render();
    case 'savePackTitle': {
      const t = $('#pack-title').value.trim();
      if (!t) return toast('Название не может быть пустым', 'error');
      pack.title = t;
      return this.persistPack(pack, 'Название сохранено');
    }
    case 'deletePack':
      if (!(await confirmModal('Удалить тему «' + pack.title + '»?', 'Все её вопросы будут удалены. Уже созданные игры не пострадают.', 'Удалить', true))) return;
      try {
        await this.api.deletePack(pack.id);
        this.packs = this.packs.filter((x) => x.id !== pack.id);
        this.editingPackId = null;
        this.render();
      } catch (e) { toast(errMsg(e), 'error'); }
      return;
    case 'newQ': return this.editQuestion(pack, -1);
    case 'editQ': return this.editQuestion(pack, Number(d('i')));
    case 'exportPack': return download(slug(pack.title) + '.json', { sovyak: 1, packs: [pack] });
    case 'exportAll': return download('sovyak-temy.json', { sovyak: 1, packs: this.packs });
    default:
  }
};

AdminApp.prototype.persistPack = async function (pack, okMsg) {
  try {
    const row = await this.api.savePack(pack);
    const i = this.packs.findIndex((x) => x.id === row.id);
    if (i >= 0) this.packs[i] = row; else this.packs.push(row);
    if (okMsg) toast(okMsg, 'ok');
    this.render();
    return true;
  } catch (e) {
    toast(errMsg(e), 'error');
    return false;
  }
};

function slug(s) { return String(s || 'tema').toLowerCase().replace(/[^a-zа-яё0-9]+/gi, '-').replace(/^-|-$/g, '') || 'tema'; }

function download(name, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); document.body.removeChild(a); }, 500);
}

// Импорт: наш формат { packs: [...] } или старый файл викторины { topics: [...] }.
AdminApp.prototype.importFile = async function (file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { return toast('Файл не похож на JSON', 'error'); }
  let packs = [];
  if (data && Array.isArray(data.packs)) {
    packs = data.packs.map((p) => ({ title: p.title || 'Тема', questions: (p.questions || []).map((q) => Object.assign({}, q, { id: q.id || genId('q') })) }));
  } else if (data && Array.isArray(data.topics)) {
    packs = data.topics.map((t) => ({
      title: t.title || 'Тема',
      questions: (t.cells || []).map((c) => ({ id: genId('q'), text: c.text || '', answer: c.answer || '', media: c.mediaUrl ? { type: 'image', url: c.mediaUrl } : null, answerMedia: null })),
    }));
  } else return toast('Не нашёл в файле тем', 'error');
  if (!(await confirmModal('Импортировать ' + packs.length + ' ' + plural(packs.length, 'тему', 'темы', 'тем') + '?', 'Они добавятся как новые темы.', 'Импортировать'))) return;
  for (const p of packs) {
    try { this.packs.push(await this.api.savePack(p)); } catch (e) { toast(errMsg(e), 'error'); break; }
  }
  toast('Импорт завершён', 'ok');
  this.render();
};

// ---------- Редактор вопроса ----------
AdminApp.prototype.editQuestion = function (pack, idx) {
  const self = this;
  const isNew = idx < 0;
  const q = isNew ? { id: genId('q'), text: '', answer: '', media: null, answerMedia: null } : clone(pack.questions[idx]);
  const m = openModal(
    '<div class="row between"><h3>' + (isNew ? 'Новый вопрос' : 'Вопрос ' + (idx + 1)) + '</h3><button class="btn btn-ghost btn-sm" data-close>✕</button></div>' +
    '<label class="field-label">Текст вопроса</label>' +
    '<textarea id="q-text" class="input" rows="3" placeholder="Можно оставить пустым, если вопрос — картинка или музыка">' + esc(q.text) + '</textarea>' +
    '<label class="field-label">Медиа к вопросу</label><div id="q-media"></div>' +
    '<hr class="sep"><label class="field-label">Ответ (видите вы, на ТВ — после ответа)</label>' +
    '<textarea id="q-answer" class="input" rows="2" placeholder="Правильный ответ">' + esc(q.answer) + '</textarea>' +
    '<label class="field-label">Медиа к ответу</label><div id="a-media"></div>' +
    '<hr class="sep"><label class="field-label">✨ Модификатор (сработает, когда эту ячейку выберут в игре)</label>' +
    '<select id="q-mod" class="input"><option value="">— нет —</option>' +
    MOD_ORDER.map((k) => '<option value="' + k + '"' + (q.mod === k ? ' selected' : '') + '>' + MODIFIERS[k].icon + ' ' + esc(MODIFIERS[k].name) + '</option>').join('') + '</select>' +
    '<div class="row gap mt sticky-actions">' +
    (isNew ? '' : '<button class="btn btn-red-ghost" id="q-del">Удалить</button><button class="btn btn-ghost" id="q-dup">Копия</button>') +
    '<button class="btn btn-gold grow" id="q-save">Сохранить</button></div>',
    { wide: true, sticky: true }
  );
  const qm = new MediaField($('#q-media', m.el), q.media, this.api);
  const am = new MediaField($('#a-media', m.el), q.answerMedia, this.api);
  const collect = () => {
    q.text = $('#q-text', m.el).value.trim();
    q.answer = $('#q-answer', m.el).value.trim();
    q.media = qm.value();
    q.answerMedia = am.value();
    const mod = $('#q-mod', m.el).value;
    if (mod) q.mod = mod; else delete q.mod;
  };
  $('#q-save', m.el).onclick = async () => {
    if (qm.busy || am.busy) return toast('Дождитесь окончания загрузки файла', 'error');
    collect();
    if (!q.text && !hasMedia(q.media)) return toast('Добавьте текст или медиа к вопросу', 'error');
    const next = clone(pack);
    next.questions = next.questions || [];
    if (isNew) next.questions.push(q); else next.questions[idx] = q;
    if (await self.persistPack(next, 'Сохранено')) m.close();
  };
  if (!isNew) {
    $('#q-del', m.el).onclick = async () => {
      if (!(await confirmModal('Удалить вопрос?', '', 'Удалить', true))) return;
      const next = clone(pack);
      next.questions.splice(idx, 1);
      if (await self.persistPack(next, 'Удалено')) m.close();
    };
    $('#q-dup', m.el).onclick = async () => {
      collect();
      const next = clone(pack);
      next.questions[idx] = q;
      next.questions.splice(idx + 1, 0, Object.assign(clone(q), { id: genId('q') }));
      if (await self.persistPack(next, 'Копия создана')) m.close();
    };
  }
};

// ---------- Поле выбора медиа ----------
function MediaField(container, initial, api) {
  this.c = container;
  this.api = api;
  this.busy = false;
  const m = initial || {};
  this.type = m.type || '';
  const self = this;
  container.className = 'media-field';
  container.innerHTML =
    '<div class="seg">' + MEDIA_TYPES.map((t) => '<button type="button" data-type="' + t.id + '">' + t.label + '</button>').join('') + '</div>' +
    '<div class="mf-body">' +
    '<div class="row gap mf-url-row"><input class="input grow mf-url" placeholder="Ссылка" value="' + esc(m.url || '') + '">' +
    '<label class="btn btn-ghost mf-upload">📁 Файл<input type="file" class="mf-file" hidden></label></div>' +
    '<div class="mf-progress small muted"></div>' +
    '<div class="row gap wrap mf-times"><label class="small">Начало <input class="input input-sm mf-start" placeholder="0:00" value="' + esc(m.start != null ? fmtTime(m.start) : '') + '"></label>' +
    '<label class="small">Конец <input class="input input-sm mf-end" placeholder="до конца" value="' + esc(m.end ? fmtTime(m.end) : '') + '"></label></div>' +
    '<label class="row gap small mf-show"><input type="checkbox" class="mf-showcb"' + (m.show ? ' checked' : '') + '> Показывать само видео (иначе на ТВ крутится пластинка, без названия)</label>' +
    '<div class="mf-hint small muted"></div>' +
    '<div class="mf-preview"></div></div>';
  $all('[data-type]', container).forEach((b) => { b.onclick = () => { self.type = b.getAttribute('data-type'); self.sync(); }; });
  const url = $('.mf-url', container);
  url.addEventListener('input', debounce(() => {
    if (self.type === 'youtube' || /youtu\.?be/.test(url.value)) {
      const y = parseYouTube(url.value);
      if (y) {
        if (self.type !== 'youtube') { self.type = 'youtube'; }
        if (y.start && !$('.mf-start', container).value) $('.mf-start', container).value = fmtTime(y.start);
      }
    }
    self.sync();
  }, 300));
  $('.mf-file', container).addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) self.upload(f);
    e.target.value = '';
  });
  this.sync();
}

MediaField.prototype.sync = function () {
  const c = this.c;
  const t = this.type;
  $all('[data-type]', c).forEach((b) => b.classList.toggle('active', b.getAttribute('data-type') === t));
  $('.mf-body', c).style.display = t ? '' : 'none';
  $('.mf-upload', c).style.display = t && t !== 'youtube' ? '' : 'none';
  $('.mf-times', c).style.display = t === 'audio' || t === 'video' || t === 'youtube' ? '' : 'none';
  $('.mf-show', c).style.display = t === 'youtube' ? '' : 'none';
  const accept = { image: 'image/*', video: 'video/*', audio: 'audio/*' }[t] || '';
  $('.mf-file', c).setAttribute('accept', accept);
  const hints = {
    image: 'Вставьте ссылку на картинку/GIF (например, с Giphy — «Copy GIF link») или загрузите свой файл.',
    video: 'Ссылка на mp4-файл или загрузка своего видео (до 50 МБ).',
    audio: 'Ссылка на mp3 или загрузка своего аудио. На ТВ будет крутиться пластинка.',
    youtube: 'Ссылка на ролик YouTube. Можно указать, с какой секунды и до какой играть.',
  };
  $('.mf-hint', c).textContent = hints[t] || '';
  $('.mf-url', c).placeholder = t === 'youtube' ? 'https://youtu.be/…' : 'https://…';
  const v = this.value();
  $('.mf-preview', c).innerHTML = v ? previewHtml(v) : '';
};

MediaField.prototype.upload = async function (file) {
  const prog = $('.mf-progress', this.c);
  if (file.size > 50 * 1024 * 1024) return toast('Файл больше 50 МБ — сожмите его или используйте ссылку', 'error');
  if (!this.type || this.type === 'youtube') {
    this.type = /^image\//.test(file.type) ? 'image' : /^video\//.test(file.type) ? 'video' : /^audio\//.test(file.type) ? 'audio' : 'image';
  }
  this.busy = true;
  prog.textContent = 'Загружаю ' + file.name + ' (' + (file.size / 1048576).toFixed(1) + ' МБ)…';
  try {
    const url = await this.api.uploadMedia(file);
    $('.mf-url', this.c).value = url;
    prog.textContent = 'Загружено ✓';
  } catch (e) {
    prog.textContent = '';
    toast(errMsg(e), 'error');
  }
  this.busy = false;
  this.sync();
};

MediaField.prototype.value = function () {
  const url = $('.mf-url', this.c).value.trim();
  if (!this.type || !url) return null;
  const out = { type: this.type, url: url };
  if (this.type === 'audio' || this.type === 'video' || this.type === 'youtube') {
    const st = parseTime($('.mf-start', this.c).value);
    const en = parseTime($('.mf-end', this.c).value);
    if (st) out.start = st;
    if (en) out.end = en;
  }
  if (this.type === 'youtube') out.show = $('.mf-showcb', this.c).checked;
  return out;
};

// =====================================================================
//  Вкладка «Новая игра»
// =====================================================================
AdminApp.prototype.newGameHtml = function () {
  const cfg = this.config;
  const packs = this.packs;
  // Убираем из конфига удалённые темы.
  const ids = {};
  packs.forEach((p) => { ids[p.id] = p; });
  cfg.rounds.forEach((r) => { r.topics = r.topics.filter((id) => ids[id]); });
  cfg.final.topics = cfg.final.topics.filter((id) => ids[id]);

  if (!packs.length) {
    return '<div class="card center-card"><h2>Сначала создайте темы</h2><p class="muted">Игра собирается из тем с вопросами.</p><button class="btn btn-gold" data-act="tab" data-tab="packs">📚 К темам</button></div>';
  }
  let html = '<h2>Новая игра</h2><p class="muted small">Выберите темы для каждого раунда. Вопросы встанут в ячейки в том порядке, в каком стоят в теме (верхний — на самую дешёвую). Если тема есть в нескольких раундах, следующий раунд возьмёт следующие вопросы.</p>';
  cfg.rounds.forEach((r, ri) => {
    const vals = roundValues(r);
    html += '<div class="card round-cfg" data-ri="' + ri + '">' +
      '<div class="row between gap"><input class="input grow rc-name" value="' + esc(r.name) + '" maxlength="40">' +
      (cfg.rounds.length > 1 ? '<button class="btn btn-ghost btn-sm rc-del">✕</button>' : '') + '</div>' +
      '<div class="row gap wrap mt rc-values">' +
      '<label class="small">Первая стоимость <input class="input input-sm rc-start" type="number" min="0" step="50" value="' + r.start + '"></label>' +
      '<label class="small">Шаг <input class="input input-sm rc-step" type="number" min="0" step="50" value="' + r.step + '"></label>' +
      '<label class="small">Ячеек в строке <input class="input input-sm rc-count" type="number" min="1" max="15" value="' + r.count + '"></label></div>' +
      '<div class="vals-preview">' + vals.map((v) => '<span>' + v + '</span>').join('') + '</div>' +
      '<div class="field-label">Темы раунда (строки табло, по порядку выбора)</div>' + this.packPickerHtml(r.topics, vals.length) + '</div>';
  });
  html += '<button class="btn btn-ghost" id="add-round">+ Добавить раунд</button>';
  html += '<div class="card mt"><h3>Финал</h3><p class="muted small">Темы, из которых игроки будут по очереди убирать лишние. Из оставшейся темы берётся один случайный вопрос.</p>' +
    this.packPickerHtml(cfg.final.topics, 1, 'final') + '</div>';
  html += '<div class="card mt"><h3>Настройки</h3>' +
    '<label class="small">Максимум игроков <input class="input input-sm" id="cfg-max" type="number" min="1" max="' + MAX_PLAYERS_LIMIT + '" value="' + cfg.maxPlayers + '"></label>' +
    '<label class="row gap small mt"><input type="checkbox" id="cfg-auto"' + (cfg.autoOpen ? ' checked' : '') + '> Открывать кнопки сразу вместе с вопросом (иначе — отдельной кнопкой, когда дочитаете)</label>' +
    '<label class="row gap small mt"><input type="checkbox" id="cfg-shuffle"' + (cfg.shuffle ? ' checked' : '') + '> Перемешивать вопросы случайно (иначе — по порядку в теме)</label></div>';
  const pz = cfg.prize && hasMedia(cfg.prize.media);
  html += '<div class="card mt"><h3>🎁 Главный приз</h3><p class="muted small">Картинка (или видео), которая выскочит из сундука в самом конце игры. Её можно поменять и потом, кнопкой «🎁 Приз» во вкладке «Игра».</p>' +
    '<div class="row gap wrap">' + (pz ? '<span class="tag ok">загружен: ' + esc(cfg.prize.title || mediaLabel(cfg.prize.media)) + '</span>' : '<span class="muted small">не выбран</span>') +
    '<button class="btn btn-ghost btn-sm" data-act="prizeCfg">' + (pz ? 'Изменить' : 'Загрузить приз') + '</button></div></div>';
  if (this.code) html += '<p class="notice mt">Сейчас есть активная игра <b>' + esc(this.code) + '</b>. Новая игра её заменит.</p>';
  html += '<button class="btn btn-gold btn-xl mt" id="create-game">🎲 Собрать игру</button>';
  return html;
};

AdminApp.prototype.packPickerHtml = function (selected, need, kind) {
  let html = '<div class="pack-picker' + (kind ? ' ' + kind : '') + '">';
  this.packs.forEach((p) => {
    const pos = selected.indexOf(p.id);
    const n = (p.questions || []).length;
    const low = n < need;
    html += '<button type="button" class="pp' + (pos >= 0 ? ' on' : '') + (low ? ' low' : '') + '" data-pid="' + p.id + '">' +
      (pos >= 0 ? '<b class="pp-n">' + (pos + 1) + '</b>' : '') + esc(p.title) + ' <small>' + n + '</small></button>';
  });
  return html + '</div>';
};

AdminApp.prototype.bindNewGame = function () {
  const self = this;
  const cfg = this.config;
  const main = $('#a-main');
  const rerender = () => { self.saveConfig(); self.render(); };
  $all('.round-cfg', main).forEach((card) => {
    const ri = Number(card.getAttribute('data-ri'));
    const r = cfg.rounds[ri];
    $('.rc-name', card).addEventListener('change', (e) => { r.name = e.target.value.trim() || 'Раунд ' + (ri + 1); self.saveConfig(); });
    ['start', 'step', 'count'].forEach((k) => {
      $('.rc-' + k, card).addEventListener('change', (e) => {
        let v = Math.round(Number(e.target.value) || 0);
        if (k === 'count') v = Math.max(1, Math.min(15, v));
        r[k] = v;
        rerender();
      });
    });
    const del = $('.rc-del', card);
    if (del) del.onclick = () => { cfg.rounds.splice(ri, 1); rerender(); };
    $all('.pp', card).forEach((b) => {
      b.onclick = () => { toggle(r.topics, b.getAttribute('data-pid')); rerender(); };
    });
  });
  $all('.pack-picker.final .pp', main).forEach((b) => {
    b.onclick = () => { toggle(cfg.final.topics, b.getAttribute('data-pid')); rerender(); };
  });
  $('#add-round').onclick = () => {
    const last = cfg.rounds[cfg.rounds.length - 1] || { start: 100, step: 100, count: 5 };
    const n = cfg.rounds.length + 1;
    cfg.rounds.push({ name: 'Раунд ' + n, start: last.start + last.step, step: last.step + 100, count: last.count, topics: [] });
    rerender();
  };
  $('#cfg-max').addEventListener('change', (e) => { cfg.maxPlayers = Math.max(1, Math.min(MAX_PLAYERS_LIMIT, Number(e.target.value) || 10)); self.saveConfig(); });
  $('#cfg-auto').addEventListener('change', (e) => { cfg.autoOpen = e.target.checked; self.saveConfig(); });
  $('#cfg-shuffle').addEventListener('change', (e) => { cfg.shuffle = e.target.checked; self.saveConfig(); });
  $('#create-game').onclick = () => self.createGame();
  function toggle(arr, id) { const i = arr.indexOf(id); if (i >= 0) arr.splice(i, 1); else arr.push(id); }
};

AdminApp.prototype.createGame = async function () {
  await this.loadPacks();
  const res = buildBoard(this.config, this.packs);
  if (res.errors.length) {
    openModal('<h3>Не получается собрать игру</h3><ul class="err-list">' + res.errors.map((e) => '<li>' + esc(e) + '</li>').join('') + '</ul>' +
      '<p class="muted small">Добавьте вопросов в эти темы или уменьшите число ячеек.</p><button class="btn btn-gold" data-close>Понятно</button>');
    return;
  }
  if (!this.config.final.topics.length && !(await confirmModal('Без финала?', 'Темы финала не выбраны. Собрать игру без финала?', 'Да, без финала'))) return;
  if (this.code && !(await confirmModal('Заменить текущую игру ' + this.code + '?', 'Игроки текущей игры отключатся.', 'Заменить', true))) return;
  const btn = $('#create-game');
  if (btn) { btn.disabled = true; btn.textContent = 'Собираю…'; }
  try {
    if (this.unsub) { this.unsub(); this.unsub = null; }
    this.code = null; this.room = null;
    const old = await this.api.listMyRooms();
    for (const r of old) { await this.api.deleteRoom(r.code); }
    const state = initialState(res.board, this.config);
    let code = null;
    for (let i = 0; i < 8 && !code; i++) {
      const c = genRoomCode();
      try { await this.api.createRoom(c, state, res.board); code = c; } catch (e) { if (!e.exists) throw e; }
    }
    if (!code) throw new Error('Не удалось подобрать код комнаты, попробуйте ещё раз');
    await this.attachRoom(code);
    this.setTab('game');
    toast('Игра ' + code + ' создана! Откройте экран ТВ.', 'ok');
  } catch (e) {
    toast(errMsg(e), 'error');
    if (btn) { btn.disabled = false; btn.textContent = '🎲 Собрать игру'; }
  }
};


// =====================================================================
//  Модификаторы
// =====================================================================
// Добавить или отнять любое число у игрока.
AdminApp.prototype.scoreDialog = function (id) {
  const p = this.players.find((x) => x.id === id);
  if (!p) return;
  const self = this;
  const quick = [100, 200, 300, 500, 1000, 2000];
  const m = openModal('<h3>' + esc(p.name) + ' · ' + fmtScore(p.score) + '</h3>' +
    '<input id="sd-val" class="input input-big" type="number" inputmode="numeric" min="1" placeholder="Сколько" value="">' +
    '<div class="row gap wrap mt">' + quick.map((v) => '<button class="btn btn-ghost btn-sm" data-q="' + v + '">' + v + '</button>').join('') + '</div>' +
    '<div class="row gap mt"><button class="btn btn-red grow" data-sd="-1">− Отнять</button><button class="btn btn-green grow" data-sd="1">+ Добавить</button></div>' +
    '<button class="btn btn-ghost mt" data-close>Отмена</button>');
  const inp = $('#sd-val', m.el);
  setTimeout(() => inp.focus(), 50);
  $all('[data-q]', m.el).forEach((b) => { b.onclick = () => { inp.value = b.getAttribute('data-q'); }; });
  $all('[data-sd]', m.el).forEach((b) => {
    b.onclick = () => {
      const v = Math.round(Math.abs(Number(inp.value)));
      if (!v) return toast('Введите число', 'error');
      m.close();
      self.addScore(id, Number(b.getAttribute('data-sd')) * v);
    };
  });
};

AdminApp.prototype.cellMod = function (r, t, c) {
  const m = this.board && this.board.mods;
  return (m && m[modKey(r, t, c)]) || null;
};

AdminApp.prototype.saveMods = function () {
  return this.api.saveSecrets(this.code, this.board).catch((e) => toast(errMsg(e), 'error'));
};

AdminApp.prototype.assignMod = function (r, t, c) {
  const self = this;
  const cur = this.cellMod(r, t, c);
  const s = this.room.state;
  const title = s.rounds[r].topics[t].title + ' · ' + s.rounds[r].values[c];
  let html = '<h3>✨ Модификатор</h3><p class="muted small">' + esc(title) +
    '. Сработает, когда эту ячейку выберут. Потом ячейка останется на табло — её можно выбрать ещё раз и ответить на вопрос.</p><div class="col gap mt">';
  MOD_ORDER.forEach((k) => {
    const m = MODIFIERS[k];
    html += '<button class="btn mod-opt ' + (cur && cur.type === k ? 'btn-gold' : 'btn-ghost') + '" data-mod="' + k + '"><b>' + m.icon + ' ' + esc(m.name) + '</b><small>' + esc(m.desc) + '</small></button>';
  });
  html += '</div><div class="row gap mt">' + (cur ? '<button class="btn btn-red-ghost grow" data-mod="">Убрать модификатор</button>' : '') +
    '<button class="btn btn-ghost grow" data-close>Закрыть</button></div>';
  const m = openModal(html);
  $all('[data-mod]', m.el).forEach((b) => {
    b.onclick = () => {
      const k = b.getAttribute('data-mod');
      m.close();
      self.board.mods = self.board.mods || {};
      if (k) self.board.mods[modKey(r, t, c)] = { type: k };
      else delete self.board.mods[modKey(r, t, c)];
      self.render();
      self.saveMods();
    };
  });
};

AdminApp.prototype.consumeMod = function (md) {
  if (this.board && this.board.mods) {
    delete this.board.mods[modKey(md.r, md.t, md.c)];
    this.saveMods();
  }
};

AdminApp.prototype.startMod = function (r, t, c, mod) {
  const s = this.room.state;
  const chooser = s.chooser && this.players.some((p) => p.id === s.chooser) ? s.chooser : null;
  // x/y — выбранные игроки: steal — x «у кого», y «кто забирает»; swap — x и y; остальные — только x.
  this.modSel = { x: null, y: null, amount: 1000, battle: 2000 };
  if (mod.type === 'steal') this.modSel.y = chooser;
  else if (mod.type !== 'secret') this.modSel.x = chooser;
  const title = this.board.rounds[r].topics[t].title;
  const cell = this.cellData(r, t, c);
  return this.mutate((st) => {
    st.phase = 'mod';
    st.current = null;
    st.buzzer.open = false;
    st.mod = { type: mod.type, r: r, t: t, c: c, topic: title, value: cell ? cell.value : s.rounds[r].values[c], chooser: chooser, done: false, result: '', ts: ts() };
    st.sfx = { type: 'mod', ts: ts() };
  });
};

AdminApp.prototype.effTagsHtml = function (s, id) {
  let h = '';
  if (hasEffect(s, 'hint', id)) h += ' <button class="tag eff" data-act="effOff" data-k="hint" data-id="' + id + '" title="Выключить">💡 подсказка ✕</button>';
  if (hasEffect(s, 'wrong', id)) h += ' <button class="tag eff" data-act="effOff" data-k="wrong" data-id="' + id + '" title="Выключить">🙃 только неправильно ✕</button>';
  return h;
};

AdminApp.prototype.toggleEffect = function (kind, id) {
  return this.mutate((st) => {
    st.effects = st.effects || {};
    const list = st.effects[kind] || [];
    st.effects[kind] = list.indexOf(id) >= 0 ? list.filter((x) => x !== id) : list.concat([id]);
  });
};

AdminApp.prototype.modControlHtml = function (s) {
  const md = s.mod;
  const M = MODIFIERS[md.type] || { icon: '✨', name: md.type, desc: '' };
  const sel = this.modSel || (this.modSel = { x: null, y: null, amount: 1000, battle: 2000 });
  let html = '<div class="q-ctrl-head"><span>' + esc(md.topic) + '</span><b>' + esc(md.value) + '</b></div>' +
    '<div class="mod-ctrl-title">✨ ' + M.icon + ' ' + esc(M.name) + '</div>' +
    '<p class="muted small">' + esc(M.desc) + (md.chooser ? '. Выбрал: <b>' + esc(playerName(this.players, md.chooser)) + '</b>' : '') + '</p>';
  if (md.done) {
    html += '<div class="notice">' + esc(md.result || 'Готово') + '</div>' +
      '<p class="muted small">Ячейка осталась на табло — её можно выбрать ещё раз.</p>' +
      '<div class="row gap wrap mt"><button class="btn btn-gold grow" data-act="modBoard">← К табло</button>' +
      '<button class="btn btn-ghost grow" data-act="modOpenQ">Открыть этот вопрос сейчас</button></div>';
    return html;
  }
  const self = this;
  const picker = (k, label, skip) => {
    let h = '<div class="mod-pick"><div class="small muted">' + label + '</div><div class="row gap wrap">';
    self.players.forEach((p) => {
      if (skip && skip === p.id) return;
      h += '<button class="btn btn-sm ' + (sel[k] === p.id ? 'btn-gold' : 'btn-ghost') + '" data-act="modPick" data-k="' + k + '" data-id="' + p.id + '">' +
        esc(p.name) + ' <small>' + fmtScore(p.score) + '</small></button>';
    });
    return h + '</div></div>';
  };
  const t = md.type;
  if (!this.players.length) html += '<p class="muted">Нет игроков.</p>';
  else if (t === 'steal') {
    html += picker('y', 'Кто забирает') + picker('x', 'У кого забрать / с кем баттл') +
      '<div class="row gap wrap mt"><button class="btn btn-gold grow" data-act="modApply">💰 Забрать ' + fmtScore(sel.amount) + '</button>' +
      '<button class="btn btn-red grow" data-act="modBattle">⚔ Баттл на ' + fmtScore(sel.battle) + '</button></div>' +
      '<div class="row gap wrap"><button class="btn btn-ghost btn-sm" data-act="modAmount" data-k="amount">✎ сумма «забрать»</button>' +
      '<button class="btn btn-ghost btn-sm" data-act="modAmount" data-k="battle">✎ сумма баттла</button></div>' +
      '<p class="muted small">Баттл: оба бросают D20 на телефонах, у кого больше — забирает сумму у другого. Ничья — переброс.</p>';
  } else if (t === 'swap') {
    html += picker('x', 'Кто меняется') + picker('y', 'С кем') + '<button class="btn btn-gold btn-xl mt" data-act="modApply">🔀 Поменять счёт</button>';
  } else if (t === 'flip') {
    html += picker('x', 'Чей счёт перевернуть (по умолчанию — выбравший)') + '<button class="btn btn-gold btn-xl mt" data-act="modApply">🔄 Плюс на минус</button>';
  } else if (t === 'secret') {
    html += picker('x', 'Кто отвечает на вопрос') + '<button class="btn btn-gold btn-xl mt" data-act="modApply">🎁 Отдать вопрос</button>';
  } else {
    html += picker('x', 'Кому (по умолчанию — выбравший)') + '<button class="btn btn-gold btn-xl mt" data-act="modApply">' + M.icon + ' Включить</button>' +
      '<p class="muted small">Действует на все следующие вопросы, пока вы не выключите (✕ у игрока в списке справа).</p>';
  }
  html += '<div class="row gap wrap mt"><button class="btn btn-ghost btn-sm" data-act="modCancel">Отмена (модификатор останется в ячейке)</button></div>';
  return html;
};

AdminApp.prototype.modApply = function () {
  const s = this.room.state;
  const md = s.mod;
  if (!md || md.done) return;
  const sel = this.modSel || {};
  const P = (id) => this.players.find((p) => p.id === id);
  const a = P(sel.x); const b = P(sel.y);
  const t = md.type;
  let result = '';
  let eff = null;
  if (t === 'steal' || t === 'swap') {
    if (!a || !b) return toast('Выберите двух игроков', 'error');
    if (a.id === b.id) return toast('Нужны два разных игрока', 'error');
  } else if (!a) return toast('Выберите игрока', 'error');
  if (t === 'steal') {
    this.setScore(b.id, b.score + sel.amount);
    this.setScore(a.id, a.score - sel.amount);
    result = b.name + ' забирает ' + fmtScore(sel.amount) + ' · ' + a.name + ' −' + fmtScore(sel.amount);
  } else if (t === 'swap') {
    const sa = a.score; const sb = b.score;
    this.setScore(a.id, sb);
    this.setScore(b.id, sa);
    result = a.name + ' и ' + b.name + ' поменялись счётом';
  } else if (t === 'flip') {
    const old = a.score;
    this.setScore(a.id, -old);
    result = a.name + ': ' + fmtScore(old) + ' → ' + fmtScore(-old);
  } else if (t === 'secret') {
    this.consumeMod(md);
    const locked = this.players.filter((p) => p.id !== a.id).map((p) => p.id);
    return this._openCell(md.r, md.t, md.c, { secretFor: a.id, secretName: a.name, locked: locked });
  } else if (t === 'hint' || t === 'wrong') {
    eff = t;
    result = a.name + (t === 'hint' ? ': ведущий подсказывает, пока ему не надоест' : ': отвечает только неправильно, пока ведущему не надоест');
  }
  this.consumeMod(md);
  return this.mutate((st) => {
    st.mod.done = true;
    st.mod.result = result;
    st.sfx = { type: 'reveal', ts: ts() };
    if (eff) {
      st.effects = st.effects || {};
      const list = st.effects[eff] || [];
      if (list.indexOf(a.id) < 0) st.effects[eff] = list.concat([a.id]);
    }
  });
};

AdminApp.prototype.modBattle = function () {
  const md = this.room.state.mod;
  if (!md || md.done) return;
  const sel = this.modSel || {};
  const a = this.players.find((p) => p.id === sel.x);
  const b = this.players.find((p) => p.id === sel.y);
  if (!a || !b || a.id === b.id) return toast('Выберите двух разных игроков', 'error');
  this.consumeMod(md);
  const amount = sel.battle;
  return this.startDice([b.id, a.id], { amount: amount, applied: false }, (st) => {
    st.mod.done = true;
    st.mod.result = 'Баттл: ' + b.name + ' ⚔ ' + a.name + ' — на кону ' + fmtScore(amount);
  });
};


// =====================================================================
//  Награды после игры и сундук с призом
// =====================================================================
AdminApp.prototype.prizeModal = function (target) {
  const self = this;
  const cur = target === 'room' ? (this.board && this.board.prize) || {} : this.config.prize || {};
  const m = openModal('<div class="row between"><h3>🎁 Главный приз</h3><button class="btn btn-ghost btn-sm" data-close>✕</button></div>' +
    '<label class="field-label">Подпись (необязательно)</label><input id="pz-title" class="input" maxlength="80" placeholder="Например: Сертификат в кино" value="' + esc(cur.title || '') + '">' +
    '<label class="field-label">Картинка, GIF или видео</label><div id="pz-media"></div>' +
    '<div class="row gap mt">' + (cur.media ? '<button class="btn btn-red-ghost" id="pz-del">Убрать</button>' : '') + '<button class="btn btn-gold grow" id="pz-save">Сохранить</button></div>',
    { wide: true });
  const mf = new MediaField($('#pz-media', m.el), cur.media || { type: 'image' }, this.api);
  const save = (prize) => {
    if (target === 'room') {
      if (!this.board) return;
      self.board.prize = prize;
      self.saveMods();
    } else {
      self.config.prize = prize;
      self.saveConfig();
    }
    m.close();
    self.render();
    toast('Сохранено', 'ok');
  };
  $('#pz-save', m.el).onclick = () => {
    if (mf.busy) return toast('Дождитесь окончания загрузки файла', 'error');
    const media = mf.value();
    if (!hasMedia(media)) return toast('Добавьте картинку или ссылку', 'error');
    save({ title: $('#pz-title', m.el).value.trim(), media: media });
  };
  const del = $('#pz-del', m.el);
  if (del) del.onclick = () => save(null);
};

AdminApp.prototype.startAwards = function () {
  const s = this.room.state;
  if (!this.players.length) return toast('Нет игроков', 'error');
  const res = computeAwards(s, this.players);
  return this.mutate((st) => {
    st.awards = { step: 0, list: res.list, top: res.top, chest: null, prize: null, from: st.phase === 'awards' ? (st.awards && st.awards.from) : st.phase, ts: ts() };
    st.phase = 'awards';
    st.current = null;
    st.buzzer.open = false;
    st.dice = null;
    st.sfx = { type: 'reveal', ts: ts() };
  });
};

AdminApp.prototype.openChest = function () {
  const self = this;
  const aw = this.room.state.awards;
  if (!aw || aw.chest) return;
  const prize = (this.board && this.board.prize) || null;
  const id = aw.ts;
  this.mutate((st) => { st.awards.chest = 'opening'; st.sfx = { type: 'chest', ts: ts() }; });
  setTimeout(() => {
    const cur = self.room && self.room.state.awards;
    if (!cur || cur.ts !== id || cur.chest !== 'opening') return;
    self.mutate((st) => { st.awards.chest = 'open'; st.awards.prize = prize; st.sfx = { type: 'win', ts: ts() }; });
  }, 2800);
};

AdminApp.prototype.awardsControlHtml = function (s) {
  const aw = s.awards;
  const names = (w) => (w && w.length ? w.map((x) => esc(x.name)).join(', ') : '—');
  let html = '<h3>🏅 Награды</h3><div class="flist">';
  AWARDS.forEach((a, i) => {
    const r = aw.list[i] || {};
    html += '<div class="frow' + (i < aw.step ? ' done' : '') + (i === aw.step ? ' cur' : '') + '"><span>' + a.icon + ' ' + esc(a.title) + '</span><b>' + names(r.winners) + '</b><span class="muted small">' + esc(r.text || 'никого') + '</span></div>';
  });
  html += '<div class="frow' + (aw.step === 4 ? ' cur' : '') + '"><span>🏆 Общий экран</span><b>' + names(aw.top.winners) + '</b><span class="muted small">победитель по очкам</span></div>';
  html += '<div class="frow' + (aw.step === 5 ? ' cur' : '') + '"><span>🎁 Сундук с призом</span><b>' + (this.board && this.board.prize ? esc(this.board.prize.title || 'загружен') : '<span class="bad-text">приз не загружен</span>') + '</b></div></div>';
  const nextLabel = aw.step < 3 ? 'Следующая награда →' : aw.step === 3 ? 'Общий экран с салютом →' : 'Показать сундук →';
  html += '<div class="row gap wrap mt">';
  if (aw.step > 0) html += '<button class="btn btn-ghost" data-act="awStep" data-d="-1">← Назад</button>';
  if (aw.step < 5) html += '<button class="btn btn-gold btn-xl grow" data-act="awStep" data-d="1">' + nextLabel + '</button>';
  else if (!aw.chest) html += '<button class="btn btn-gold btn-xl grow" data-act="openChest">🎁 Открыть сундук</button>';
  else if (aw.chest === 'opening') html += '<div class="buzz-wait grow">Сундук открывается…</div>';
  else html += '<button class="btn btn-gold btn-xl grow" data-act="toPodium">🏆 Пьедестал</button>';
  html += '</div><div class="row gap wrap mt"><button class="btn btn-ghost btn-sm" data-act="startAwards">⟲ Пересчитать награды</button>' +
    '<button class="btn btn-ghost btn-sm" data-act="prize">🎁 Изменить приз</button>' +
    '<button class="btn btn-ghost btn-sm" data-act="awBack">← Вернуться в игру</button></div>';
  return html;
};

// Импорт и шаг счёта — через делегирование change.
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t && t.id === 'import-file' && t.files && t.files[0] && window.__sovyakAdmin) {
    window.__sovyakAdmin.importFile(t.files[0]);
    t.value = '';
  }
  if (t && t.id === 'score-step' && window.__sovyakAdmin) {
    const adm = window.__sovyakAdmin;
    if (t.value === 'custom') {
      promptModal('Шаг кнопок − и +', adm.scoreStep, { type: 'number', inputmode: 'numeric' }).then((v) => {
        if (Number(v) > 0) { adm.scoreStep = Math.round(Number(v)); localStorage.setItem('sovyak-score-step', adm.scoreStep); }
        adm.render();
      });
      return;
    }
    adm.scoreStep = Number(t.value) || 100;
    localStorage.setItem('sovyak-score-step', adm.scoreStep);
  }
});

const origBoot = AdminApp.prototype.boot;
AdminApp.prototype.boot = function () {
  window.__sovyakAdmin = this;
  return origBoot.call(this);
};
