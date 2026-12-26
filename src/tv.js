import { $, esc, nl2br, fmtScore, qrSvg, inviteUrl, setUrlParams, toast, errMsg } from './util.js';
import { playSound, unlockAudio } from './sounds.js';
import { StageMedia, hasMedia } from './media.js';
import { banTurn, playerName, diceValues, MODIFIERS, hasEffect, answering } from './game.js';
import { dieHtml } from './dice.js';

// Экран для телевизора.
export function startTV(api, root, code) {
  if (!code) return renderJoin(api, root);
  renderUnlock(api, root, code.toUpperCase());
}

function renderJoin(api, root) {
  root.innerHTML =
    '<div class="screen center tv-join">' +
    '<div class="logo-big">СОВЯК</div>' +
    '<p class="muted">Экран для телевизора</p>' +
    '<input id="tv-code" class="input input-code" maxlength="4" placeholder="КОД" autocomplete="off" autofocus>' +
    '<button id="tv-go" class="btn btn-gold btn-xl">Подключить экран</button>' +
    '</div>';
  const go = () => {
    const c = $('#tv-code').value.trim().toUpperCase();
    if (c.length < 4) { toast('Введите код комнаты из 4 букв', 'error'); return; }
    unlockAudio();
    setUrlParams({ tv: c });
    connect(api, root, c);
  };
  $('#tv-go').onclick = go;
  $('#tv-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

function renderUnlock(api, root, code) {
  root.innerHTML =
    '<div class="screen center tv-join">' +
    '<div class="logo-big">СОВЯК</div>' +
    '<p class="muted">Комната <b class="gold">' + esc(code) + '</b></p>' +
    '<button id="tv-start" class="btn btn-gold btn-xl" autofocus>▶ Запустить экран</button>' +
    '<p class="muted small">Нажатие нужно, чтобы браузер разрешил звук</p>' +
    '</div>';
  const b = $('#tv-start');
  b.focus();
  b.onclick = () => { unlockAudio(); connect(api, root, code); };
}

async function connect(api, root, code) {
  root.innerHTML = '<div class="screen center"><div class="spinner"></div><p class="muted">Подключение…</p></div>';
  try {
    await api.ensureSession();
    const room = await api.getRoom(code);
    if (!room) {
      toast('Комната ' + code + ' не найдена', 'error');
      setUrlParams({ tv: '' });
      renderJoin(api, root);
      return;
    }
  } catch (e) {
    root.innerHTML = '<div class="screen center"><p class="error-text">' + esc(errMsg(e)) + '</p><button class="btn btn-gold" onclick="location.reload()">Повторить</button></div>';
    return;
  }
  new TVScreen(api, root, code);
}

function TVScreen(api, root, code) {
  this.api = api;
  this.code = code;
  this.room = null;
  this.players = [];
  this.prevScores = {};
  this.seen = null; // отметки уже показанных событий
  this.stageKey = null;
  this.stageHtml = null;
  this.media = null;
  this.lastBuzzKey = null;
  this.timerInt = null;

  root.innerHTML =
    '<div class="tv">' +
    '<div class="tv-top" id="tv-top"></div>' +
    '<div class="tv-stage" id="tv-stage"></div>' +
    '<div class="tv-buzz" id="tv-buzz"></div>' +
    '<div class="tv-qr-corner" id="tv-qr"></div>' +
    '<div class="tv-dice" id="tv-dice"><div class="dice-title" id="dice-title"></div><div class="dice-row" id="dice-row"></div></div>' +
    '<div class="tv-flash" id="tv-flash"></div>' +
    '<div class="tv-intro" id="tv-intro"></div>' +
    '<div class="tv-offline" id="tv-offline">Нет связи с сервером…</div>' +
    '</div>';
  this.el = {
    top: $('#tv-top'), stage: $('#tv-stage'), buzz: $('#tv-buzz'), qr: $('#tv-qr'),
    flash: $('#tv-flash'), intro: $('#tv-intro'), offline: $('#tv-offline'),
    dice: $('#tv-dice'), diceTitle: $('#dice-title'), diceRow: $('#dice-row'),
  };
  const self = this;
  document.addEventListener('keydown', (e) => {
    // Пульт ТВ: Enter/OK ещё раз «будит» звук, F — полноэкранный режим.
    unlockAudio();
    if (e.key === 'f' || e.key === 'F') self.fullscreen();
  });
  document.addEventListener('click', () => unlockAudio());
  this.unsub = api.subscribe(code, {
    onRoom: (r) => self.onRoom(r),
    onPlayers: (p) => self.onPlayers(p),
    onStatus: (ok) => { self.el.offline.style.display = ok ? 'none' : 'block'; },
  });
}

TVScreen.prototype.fullscreen = function () {
  const d = document.documentElement;
  const fn = d.requestFullscreen || d.webkitRequestFullscreen;
  if (fn) try { fn.call(d); } catch (e) { /* ignore */ }
};

TVScreen.prototype.onRoom = function (room) {
  if (!room) {
    this.el.stage.innerHTML = '<div class="tv-center"><div class="logo-big">СОВЯК</div><p class="tv-sub">Игра завершена</p></div>';
    return;
  }
  this.room = room;
  this.handleEvents();
  this.render();
};

TVScreen.prototype.onPlayers = function (list) {
  this.players = list || [];
  this.renderTop();
  if (this.room) this.render();
};

// Вспышки, звуки, заставки раундов, команды плеера — срабатывают один раз.
TVScreen.prototype.handleEvents = function () {
  const s = this.room.state || {};
  const ts = (o) => (o && o.ts) || 0;
  if (!this.seen) {
    this.seen = { flash: ts(s.flash), sfx: ts(s.sfx), intro: ts(s.intro), media: ts(s.mediaCmd) };
    return;
  }
  if (ts(s.flash) > this.seen.flash) {
    this.seen.flash = ts(s.flash);
    this.doFlash(s.flash.color);
  }
  if (ts(s.sfx) > this.seen.sfx) {
    this.seen.sfx = ts(s.sfx);
    playSound(s.sfx.type);
  }
  if (ts(s.intro) > this.seen.intro) {
    this.seen.intro = ts(s.intro);
    this.doIntro(s.intro.title, s.intro.sub);
  }
  if (ts(s.mediaCmd) > this.seen.media) {
    this.seen.media = ts(s.mediaCmd);
    if (this.media) this.media.command(s.mediaCmd.action);
  }
};

TVScreen.prototype.doFlash = function (color) {
  const f = this.el.flash;
  f.className = 'tv-flash';
  void f.offsetWidth;
  f.className = 'tv-flash flash-' + (color === 'green' ? 'green' : 'red');
  playSound(color === 'green' ? 'correct' : 'wrong');
  const stage = this.el.stage;
  if (color !== 'green') {
    stage.classList.remove('shake');
    void stage.offsetWidth;
    stage.classList.add('shake');
  }
};

TVScreen.prototype.doIntro = function (title, sub) {
  const el = this.el.intro;
  el.innerHTML = '<div class="intro-inner"><div class="intro-title">' + esc(title) + '</div>' + (sub ? '<div class="intro-sub">' + esc(sub) + '</div>' : '') + '</div>';
  el.className = 'tv-intro';
  void el.offsetWidth;
  el.className = 'tv-intro show';
  playSound('intro');
  clearTimeout(this._introT);
  this._introT = setTimeout(() => { el.className = 'tv-intro'; }, 2800);
};

// ---------- Верхняя панель с игроками ----------
TVScreen.prototype.renderTop = function () {
  const top = this.el.top;
  const s = (this.room && this.room.state) || {};
  const buzz = answering(this.room);
  const f = s.final;
  const revealedBets = {};
  if (f && f.revealed) f.revealed.forEach((r) => { revealedBets[r.id] = r.bet; });
  const ready = (f && f.ready) || [];
  const locked = (s.phase === 'question' && s.buzzer && s.buzzer.locked) || [];
  const n = this.players.length;
  top.className = 'tv-top n' + Math.min(n, 10);
  if (!n) { top.innerHTML = ''; return; }

  const existing = {};
  Array.prototype.forEach.call(top.children, (c) => { existing[c.getAttribute('data-id')] = c; });
  const self = this;
  this.players.forEach((p, i) => {
    let chip = existing[p.id];
    if (!chip) {
      chip = document.createElement('div');
      chip.className = 'chip';
      chip.setAttribute('data-id', p.id);
      chip.innerHTML = '<div class="chip-eff"></div><div class="chip-name"></div><div class="chip-score"></div><div class="chip-extra"></div>';
      chip.classList.add('chip-new');
    }
    delete existing[p.id];
    if (top.children[i] !== chip) top.insertBefore(chip, top.children[i] || null);
    chip.querySelector('.chip-name').textContent = p.name;
    const scoreEl = chip.querySelector('.chip-score');
    scoreEl.textContent = fmtScore(p.score);
    const prev = self.prevScores[p.id];
    if (prev != null && prev !== p.score) {
      const d = p.score - prev;
      const fl = document.createElement('div');
      fl.className = 'chip-delta ' + (d > 0 ? 'up' : 'down');
      fl.textContent = (d > 0 ? '+' : '−') + fmtScore(Math.abs(d));
      chip.appendChild(fl);
      setTimeout(() => { if (fl.parentNode) fl.parentNode.removeChild(fl); }, 1800);
      chip.classList.remove('bump'); void chip.offsetWidth; chip.classList.add('bump');
    }
    self.prevScores[p.id] = p.score;
    let extra = '';
    if (f && revealedBets[p.id] != null && s.phase === 'final') extra = 'ставка ' + fmtScore(revealedBets[p.id]);
    else if (f && s.phase === 'final' && (f.stage === 'bets' || f.stage === 'question') && f.participants.indexOf(p.id) >= 0) extra = ready.indexOf(p.id) >= 0 ? '✓ готов' : '…';
    else if (s.chooser === p.id && s.phase === 'board') extra = 'выбирает';
    chip.querySelector('.chip-extra').textContent = extra;
    const eff = (hasEffect(s, 'hint', p.id) ? '💡' : '') + (hasEffect(s, 'wrong', p.id) ? '🙃' : '');
    const effEl = chip.querySelector('.chip-eff');
    if (effEl.textContent !== eff) effEl.textContent = eff;
    chip.classList.toggle('is-buzz', !!(buzz && buzz.player === p.id));
    chip.classList.toggle('is-locked', locked.indexOf(p.id) >= 0);
    chip.classList.toggle('is-chooser', s.chooser === p.id && s.phase === 'board');
    chip.classList.toggle('is-out', !!(f && s.phase === 'final' && f.participants.indexOf(p.id) < 0));
  });
  Object.keys(existing).forEach((k) => top.removeChild(existing[k]));
};

// ---------- Основная сцена ----------
TVScreen.prototype.render = function () {
  const room = this.room;
  const s = room.state || {};
  this.renderTop();
  this.renderBuzz();
  this.renderQrCorner();
  this.renderDice();

  const v = this.view(s);
  if (v.key !== this.stageKey) {
    if (this.media) { this.media.destroy(); this.media = null; }
    this.stageKey = v.key;
    this.stageHtml = v.html;
    this.el.stage.innerHTML = '<div class="stage-inner anim-in">' + v.html + '</div>';
    if (v.media) {
      const slot = this.el.stage.querySelector('.media-slot');
      if (slot) {
        this.media = new StageMedia(slot, v.media, {
          autoplay: true,
          onBlocked: () => toast('Браузер ТВ заблокировал звук — нажмите OK на пульте', 'error'),
        });
      }
    }
  } else if (!v.media && v.html !== this.stageHtml) {
    this.stageHtml = v.html;
    const inner = this.el.stage.querySelector('.stage-inner');
    if (inner) inner.innerHTML = v.html; else this.el.stage.innerHTML = '<div class="stage-inner">' + v.html + '</div>';
  }
  this.updateTimer(s);
};

TVScreen.prototype.view = function (s) {
  const phase = s.phase;
  if (phase === 'lobby') return { key: 'lobby', html: this.lobbyHtml() };
  if (phase === 'board') return { key: 'board-' + s.round, html: this.boardHtml(s) };
  if (phase === 'mod' && s.mod) return { key: 'mod-' + s.mod.ts, html: this.modHtml(s) };
  if (phase === 'question' && s.current) {
    const c = s.current;
    return { key: 'q-' + c.r + '-' + c.t + '-' + c.c + '-' + (c.openedAt || ''), html: this.questionHtml(c, false), media: hasMedia(c.media) ? c.media : null };
  }
  if (phase === 'answer' && s.current) {
    const c = s.current;
    return { key: 'a-' + c.r + '-' + c.t + '-' + c.c + '-' + (c.openedAt || ''), html: this.questionHtml(c, true), media: hasMedia(c.answerMedia) ? c.answerMedia : null };
  }
  if (phase === 'final' && s.final) return this.finalView(s);
  if (phase === 'end') return { key: 'end', html: this.endHtml() };
  return { key: 'empty', html: '<div class="tv-center"><div class="logo-big">СОВЯК</div></div>' };
};

TVScreen.prototype.lobbyHtml = function () {
  const url = inviteUrl(this.code);
  return '<div class="tv-lobby">' +
    '<div class="tv-lobby-left">' +
    '<div class="logo-big">СОВЯК</div>' +
    '<div class="tv-sub">Наведите камеру телефона на QR-код</div>' +
    '<div class="tv-url">или откройте <b>' + esc(url.replace(/^https?:\/\//, '').replace(/\?.*$/, '')) + '</b><br>и введите код</div>' +
    '<div class="tv-code">' + esc(this.code) + '</div>' +
    '<div class="tv-sub small">Игроков: ' + this.players.length + ' / ' + ((this.room.state && this.room.state.maxPlayers) || 10) + '</div>' +
    '</div>' +
    '<div class="tv-lobby-qr">' + qrSvg(url) + '</div>' +
    '</div>';
};

TVScreen.prototype.boardHtml = function (s) {
  const r = s.rounds[s.round];
  if (!r) return '';
  let html = '<div class="board-head"><span class="board-round">' + esc(r.name) + '</span>';
  if (s.chooser) html += '<span class="board-chooser">Выбирает: <b>' + esc(playerName(this.players, s.chooser)) + '</b></span>';
  html += '</div><div class="board" style="--cols:' + r.values.length + '">';
  r.topics.forEach((t) => {
    html += '<div class="board-row"><div class="board-topic">' + esc(t.title) + '</div>';
    r.values.forEach((v, ci) => {
      const played = t.played[ci];
      html += '<div class="board-cell' + (played ? ' played' : '') + '">' + (played ? '' : esc(v)) + '</div>';
    });
    html += '</div>';
  });
  html += '</div>';
  return html;
};

TVScreen.prototype.modHtml = function (s) {
  const md = s.mod;
  const M = MODIFIERS[md.type] || { icon: '✨', name: '', desc: '' };
  let html = '<div class="tv-mod"><div class="mod-word">МОДИФИКАТОР</div>' +
    '<div class="mod-card"><div class="mod-icon">' + M.icon + '</div><div class="mod-name">' + esc(M.name) + '</div>' +
    '<div class="mod-desc">' + esc(M.desc) + '</div></div>';
  if (md.done && md.result) html += '<div class="mod-result">' + esc(md.result) + '</div>';
  else if (md.chooser) html += '<div class="mod-sub">Выбрал: <b>' + esc(playerName(this.players, md.chooser)) + '</b></div>';
  return html + '</div>';
};

TVScreen.prototype.questionHtml = function (c, isAnswer) {
  let html = '<div class="q-card' + (isAnswer ? ' is-answer' : '') + '">';
  html += '<div class="q-head"><span class="q-topic">' + esc(c.topic) + '</span><span class="q-value">' + esc(c.value) + '</span></div>';
  const media = isAnswer ? c.answerMedia : c.media;
  const text = isAnswer ? c.answer : c.text;
  if (isAnswer) html += '<div class="q-label">Правильный ответ</div>';
  if (hasMedia(media)) html += '<div class="media-slot"></div>';
  if (text) html += '<div class="q-text' + (hasMedia(media) ? ' with-media' : '') + (String(text).length > 140 ? ' long' : '') + '">' + nl2br(text) + '</div>';
  if (isAnswer && !text && !hasMedia(media)) html += '<div class="q-text">—</div>';
  html += '</div>';
  return html;
};

TVScreen.prototype.renderBuzz = function () {
  const s = this.room.state || {};
  const b = answering(this.room);
  const el = this.el.buzz;
  const tvRoot = el.parentNode;
  if (tvRoot) tvRoot.classList.toggle('has-buzz', !!(b || (s.phase === 'question' && s.buzzer && s.buzzer.open)));
  if (!b) {
    el.className = 'tv-buzz';
    this.lastBuzzKey = null;
    if (s.phase === 'question' && s.buzzer && s.buzzer.open) {
      el.className = 'tv-buzz waiting';
      el.innerHTML = '<span>🔔 Жмите на кнопку!</span>';
    } else el.innerHTML = '';
    return;
  }
  const tags = (hasEffect(s, 'hint', b.player) ? '<span class="buzz-tag">💡 подсказка ведущего</span>' : '') +
    (hasEffect(s, 'wrong', b.player) ? '<span class="buzz-tag">🙃 отвечает только неправильно!</span>' : '');
  const key = (b.secret ? 'secret:' + s.buzzer.round : b.round) + ':' + b.player + ':' + tags;
  if (key !== this.lastBuzzKey) {
    this.lastBuzzKey = key;
    el.innerHTML = '<span class="buzz-label">' + (b.secret ? '🎁 Вопрос с секретом для' : 'Отвечает') + '</span><span class="buzz-name">' + esc(b.name) + '</span>' + tags;
    el.className = 'tv-buzz';
    void el.offsetWidth;
    el.className = 'tv-buzz show';
    playSound('buzz');
  }
};

TVScreen.prototype.renderQrCorner = function () {
  const s = this.room.state || {};
  const show = s.showQr && s.phase !== 'lobby';
  if (show && !this.el.qr.innerHTML) {
    this.el.qr.innerHTML = qrSvg(inviteUrl(this.code)) + '<div>' + esc(this.code) + '</div>';
  }
  this.el.qr.style.display = show ? 'block' : 'none';
};

// ---------- Финал ----------
TVScreen.prototype.finalView = function (s) {
  const f = s.final;
  const bans = this.room.bans || [];
  const name = (id) => playerName(this.players, id);
  if (f.stage === 'bets') {
    return { key: 'f-bets', html: '<div class="tv-center"><div class="final-title">ФИНАЛ</div><div class="tv-sub">Делаем ставки на телефонах</div>' +
      '<div class="final-ready">Готовы: ' + (f.ready || []).length + ' из ' + f.participants.length + '</div></div>' };
  }
  if (f.stage === 'betsReveal') {
    const cur = f.revealCur && f.revealed.find((r) => r.id === f.revealCur);
    if (!cur) return { key: 'f-br-wait', html: '<div class="tv-center"><div class="final-title">ФИНАЛ</div><div class="tv-sub">Ставки сделаны!</div></div>' };
    return { key: 'f-br-' + cur.id, html: '<div class="tv-center"><div class="reveal-name">' + esc(name(cur.id)) + '</div><div class="reveal-label">ставит</div><div class="reveal-bet">' + (cur.bet ? fmtScore(cur.bet) : 'ничего') + '</div></div>' };
  }
  if (f.stage === 'bans') {
    const turn = banTurn(s, bans);
    const left = f.topics.length - bans.length;
    let html = '<div class="final-head"><div class="final-title sm">ФИНАЛ</div><div class="tv-sub">' +
      (left > 1 ? 'Убирает тему: <b class="gold">' + esc(name(turn)) + '</b>' : 'Тема финала выбрана!') + '</div></div><div class="final-topics">';
    f.topics.forEach((t, i) => {
      const banned = bans.indexOf(i) >= 0;
      html += '<div class="final-topic' + (banned ? ' banned' : '') + (left === 1 && !banned ? ' chosen' : '') + '">' + esc(t) + '</div>';
    });
    html += '</div>';
    if (this._bansLen != null && bans.length > this._bansLen) playSound('ban');
    this._bansLen = bans.length;
    return { key: 'f-bans', html: html };
  }
  if (f.stage === 'question' || f.stage === 'answers') {
    const q = f.question || {};
    let html = '<div class="q-card final-q"><div class="q-head"><span class="q-topic">Финал · ' + esc(q.topic || '') + '</span><span class="q-timer" id="tv-timer"></span></div>';
    if (hasMedia(q.media)) html += '<div class="media-slot"></div>';
    if (q.text) html += '<div class="q-text' + (hasMedia(q.media) ? ' with-media' : '') + '">' + nl2br(q.text) + '</div>';
    html += '</div>';
    if (f.stage === 'answers' && f.revealCur) {
      const r = f.revealCur;
      const res = r.result === true ? ' ok' : (r.result === false ? ' bad' : '');
      html = '<div class="tv-center"><div class="reveal-name">' + esc(name(r.id)) + '</div>' +
        '<div class="reveal-answer' + res + '">' + (r.answer ? nl2br(r.answer) : '<i>нет ответа</i>') + '</div>' +
        '<div class="reveal-label">ставка ' + fmtScore(r.bet || 0) + (r.result === true ? ' · верно!' : r.result === false ? ' · неверно' : '') + '</div></div>';
      return { key: 'f-ans-' + r.id, html: html };
    }
    return { key: 'f-q', html: html, media: hasMedia(q.media) ? q.media : null };
  }
  if (f.stage === 'answerShown') {
    const a = f.answer || {};
    let html = '<div class="q-card is-answer"><div class="q-head"><span class="q-topic">Финал · ' + esc((f.question && f.question.topic) || '') + '</span></div><div class="q-label">Правильный ответ</div>';
    if (hasMedia(a.media)) html += '<div class="media-slot"></div>';
    if (a.text) html += '<div class="q-text' + (hasMedia(a.media) ? ' with-media' : '') + '">' + nl2br(a.text) + '</div>';
    html += '</div>';
    return { key: 'f-answer', html: html, media: hasMedia(a.media) ? a.media : null };
  }
  return { key: 'f-x', html: '<div class="tv-center"><div class="final-title">ФИНАЛ</div></div>' };
};

TVScreen.prototype.updateTimer = function (s) {
  const f = s.final;
  const end = f && f.timerEnd && s.phase === 'final' && f.stage === 'question' ? f.timerEnd : 0;
  if (this._timerEnd === end) return;
  this._timerEnd = end;
  clearInterval(this.timerInt);
  if (!end) { const el = $('#tv-timer'); if (el) el.textContent = ''; return; }
  let lastSec = -1;
  const tick = () => {
    const el = $('#tv-timer');
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    if (el) { el.textContent = '⏱ ' + left; el.classList.toggle('urgent', left <= 10); }
    if (left !== lastSec && left <= 10 && left > 0) playSound('tick');
    if (left === 0 && lastSec !== 0) playSound('wrong');
    lastSec = left;
    if (left <= 0) clearInterval(this.timerInt);
  };
  tick();
  this.timerInt = setInterval(tick, 250);
};

TVScreen.prototype.endHtml = function () {
  const sorted = this.players.slice().sort((a, b) => b.score - a.score);
  if (!this._winPlayed) { this._winPlayed = true; setTimeout(() => playSound('win'), 300); }
  let html = '<div class="tv-end"><div class="final-title">ИТОГИ</div><div class="podium">';
  const order = [1, 0, 2];
  order.forEach((idx) => {
    const p = sorted[idx];
    if (!p) return;
    html += '<div class="podium-col place-' + (idx + 1) + '"><div class="podium-name">' + esc(p.name) + '</div><div class="podium-score">' + fmtScore(p.score) + '</div><div class="podium-block">' + (idx + 1) + '</div></div>';
  });
  html += '</div>';
  if (sorted.length > 3) {
    html += '<div class="end-rest">' + sorted.slice(3).map((p, i) => '<span>' + (i + 4) + '. ' + esc(p.name) + ' — ' + fmtScore(p.score) + '</span>').join('') + '</div>';
  }
  html += '<div class="confetti">' + new Array(40).join('<i></i>') + '</div></div>';
  return html;
};

// ---------- Кубик D20 ----------
TVScreen.prototype.renderDice = function () {
  const s = this.room.state || {};
  const d = s.dice;
  const box = this.el.dice;
  if (!d) {
    box.className = 'tv-dice';
    this.el.diceRow.innerHTML = '';
    this._dice = null;
    return;
  }
  const vals = diceValues(this.room);
  const name = (id) => playerName(this.players, id);
  if (!this._dice || this._dice.id !== d.id) {
    this._dice = { id: d.id, round: null, shown: {} };
    this.el.diceRow.innerHTML = '';
    playSound('open');
  }
  box.className = 'tv-dice show';
  let title;
  const bt = d.battle;
  if (d.winner) title = '🏆 ' + esc(name(d.winner)) + (bt ? '<small>забирает ' + esc(fmtScore(bt.amount)) + '!</small>' : '<small>выбросил больше всех</small>');
  else if (d.tie && d.tie.length) title = 'Ничья!<small>перебрасывают: ' + d.tie.map((id) => esc(name(id))).join(', ') + '</small>';
  else if (bt) title = '⚔ БАТТЛ!<small>на кону ' + esc(fmtScore(bt.amount)) + (d.round > 1 ? ' · переброс №' + (d.round - 1) : ' · бросайте D20 на телефонах') + '</small>';
  else title = '🎲 Бросаем кубик!' + (d.round > 1 ? '<small>переброс №' + (d.round - 1) + '</small>' : '<small>жмите кнопку на телефоне</small>');
  if (this.el.diceTitle.innerHTML !== title) this.el.diceTitle.innerHTML = title;

  const row = this.el.diceRow;
  if (this._dice.round !== d.round) {
    this._dice.round = d.round;
    this._dice.shown = {};
    // Новый круг: выбывшие кубики исчезают, у оставшихся сбрасывается значение.
    Array.prototype.slice.call(row.children).forEach((el) => {
      const id = el.getAttribute('data-id');
      if ((d.active || []).indexOf(id) < 0) {
        el.classList.add('gone');
        setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 600);
      } else {
        el.querySelector('.die-slot').innerHTML = dieHtml(null);
        el.classList.remove('lead', 'out', 'win');
      }
    });
  }
  const existing = {};
  Array.prototype.forEach.call(row.children, (el) => { existing[el.getAttribute('data-id')] = el; });
  const self = this;
  (d.active || []).forEach((id) => {
    let el = existing[id];
    if (!el || el.classList.contains('gone')) {
      el = document.createElement('div');
      el.className = 'dice-player';
      el.setAttribute('data-id', id);
      el.innerHTML = '<div class="die-slot">' + dieHtml(null) + '</div><div class="dice-name"></div>';
      row.appendChild(el);
    }
    el.querySelector('.dice-name').textContent = name(id);
    const v = vals[id];
    if (v != null && self._dice.shown[id] !== v) {
      self._dice.shown[id] = v;
      el.querySelector('.die-slot').innerHTML = dieHtml(v, 'land');
      playSound('dice');
    }
    const tie = d.tie || [];
    el.classList.toggle('win', d.winner === id);
    el.classList.toggle('lead', tie.indexOf(id) >= 0);
    el.classList.toggle('out', !!((d.winner && d.winner !== id) || (tie.length && tie.indexOf(id) < 0)));
  });
  if (d.winner && this._dice.winSound !== d.winner + d.round) {
    this._dice.winSound = d.winner + d.round;
    setTimeout(() => playSound('correct'), 500);
  }
};
