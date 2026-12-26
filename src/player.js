import { $, $all, esc, nl2br, fmtScore, toast, errMsg, setUrlParams, confirmModal } from './util.js';
import { currentBuzz, banTurn, playerName, diceValues, MODIFIERS, hasEffect, AWARDS } from './game.js';
import { dieHtml } from './dice.js';

const NAME_KEY = 'sovyak-player-name';

export function startPlayer(api, root, code) {
  renderJoin(api, root, code || '');
}

function renderJoin(api, root, code, msg) {
  const name = localStorage.getItem(NAME_KEY) || '';
  root.innerHTML =
    '<div class="screen center player-join">' +
    '<div class="logo-big">СОВЯК</div>' +
    (msg ? '<p class="error-text">' + esc(msg) + '</p>' : '') +
    '<label class="field-label">Код комнаты</label>' +
    '<input id="pj-code" class="input input-code" maxlength="4" placeholder="КОД" autocomplete="off" value="' + esc(code) + '">' +
    '<label class="field-label">Ваш ник</label>' +
    '<input id="pj-name" class="input" maxlength="24" placeholder="Например, Сова" value="' + esc(name) + '">' +
    '<button id="pj-go" class="btn btn-gold btn-xl">Войти в игру</button>' +
    '<a href="./" class="link-muted">← на главную</a>' +
    '</div>';
  const go = async () => {
    const c = $('#pj-code').value.trim().toUpperCase();
    const n = $('#pj-name').value.trim();
    if (c.length < 4) return toast('Введите код комнаты', 'error');
    if (!n) return toast('Введите ник', 'error');
    const btn = $('#pj-go');
    btn.disabled = true;
    btn.textContent = 'Входим…';
    try {
      await api.joinRoom(c, n);
      localStorage.setItem(NAME_KEY, n);
      setUrlParams({ join: c });
      new PlayerScreen(api, root, c);
    } catch (e) {
      toast(errMsg(e), 'error');
      btn.disabled = false;
      btn.textContent = 'Войти в игру';
    }
  };
  $('#pj-go').onclick = go;
  $('#pj-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  if (!code) $('#pj-code').focus(); else $('#pj-name').focus();
}

function PlayerScreen(api, root, code) {
  this.api = api;
  this.root = root;
  this.code = code;
  this.me = api.uid();
  this.room = null;
  this.players = [];
  this.entries = [];
  this.pending = false;
  this.wasIn = false;
  const self = this;
  root.innerHTML =
    '<div class="player">' +
    '<div class="p-head"><div><div class="p-name" id="p-name"></div><div class="p-room">Комната ' + esc(code) + '</div></div>' +
    '<div class="p-score" id="p-score">0</div></div>' +
    '<div class="p-body" id="p-body"></div>' +
    '</div>';
  this.unsub = api.subscribe(code, {
    onRoom: (r) => {
      if (!r) { self.leave('Игра завершена'); return; }
      self.room = r;
      self.render();
    },
    onPlayers: (p) => {
      self.players = p || [];
      const meIn = self.players.some((x) => x.id === self.me);
      if (meIn) self.wasIn = true;
      else if (self.wasIn) { self.leave('Ведущий удалил вас из игры'); return; }
      self.render();
    },
    onFinal: (f) => { self.entries = f || []; self.render(); },
  });
}

PlayerScreen.prototype.leave = function (msg) {
  if (this.unsub) this.unsub();
  this.unsub = null;
  setUrlParams({});
  renderJoin(this.api, this.root, '', msg);
};

PlayerScreen.prototype.myPlayer = function () {
  return this.players.find((p) => p.id === this.me) || null;
};

PlayerScreen.prototype.render = function () {
  if (!this.room) return;
  const me = this.myPlayer();
  const s = this.room.state || {};
  $('#p-name').textContent = me ? me.name : '';
  $('#p-score').textContent = me ? fmtScore(me.score) : '0';
  const body = $('#p-body');
  const v = this.view(s, me);
  if (v.key !== this._key) {
    this._key = v.key;
    body.innerHTML = v.html;
    if (v.bind) v.bind.call(this, body);
  } else if (v.update) {
    v.update.call(this, body);
  } else if (v.html !== this._html) {
    body.innerHTML = v.html;
    if (v.bind) v.bind.call(this, body);
  }
  this._html = v.html;
};

PlayerScreen.prototype.view = function (s, me) {
  const name = (id) => playerName(this.players, id);
  if (s.dice) return this.diceView(s);
  if (s.phase === 'lobby') return { key: 'lobby', html: '<div class="p-msg"><div class="p-big">Вы в игре! 🎉</div><p>Ждём, пока ведущий начнёт</p></div>' };
  if (s.phase === 'board') {
    return { key: 'board', html: '<div class="p-msg"><div class="p-big">Смотрите на экран</div>' +
      (s.chooser ? '<p>Вопрос выбирает <b>' + esc(name(s.chooser)) + '</b>' + (s.chooser === this.me ? ' — это вы!' : '') + '</p>' : '') + '</div>' };
  }
  if (s.phase === 'mod' && s.mod) {
    const M = MODIFIERS[s.mod.type] || { icon: '✨', name: '' };
    return { key: 'mod-' + s.mod.ts + '-' + (s.mod.result || ''), html: '<div class="p-msg p-mod"><div class="p-modword">МОДИФИКАТОР</div><div class="p-big">' + M.icon + ' ' + esc(M.name) + '</div>' +
      (s.mod.result ? '<p>' + esc(s.mod.result) + '</p>' : '<p class="muted">Смотрите на экран</p>') + '</div>' };
  }
  if (s.phase === 'awards' && s.awards) {
    const aw = s.awards;
    const mine = [];
    AWARDS.forEach((a, i) => {
      const r = aw.list[i];
      if ((i < aw.step || aw.step >= 4) && r && r.winners.some((w) => w.id === this.me)) mine.push(a.icon + ' ' + a.title);
    });
    if (aw.step >= 4 && aw.top.winners.some((w) => w.id === this.me)) mine.unshift('🏆 Победитель игры');
    return { key: 'aw-' + aw.step + '-' + mine.join(','), html: '<div class="p-msg"><div class="p-big">🏅 Награды</div>' +
      (mine.length ? '<p>Ваши титулы:</p><div class="p-titles">' + mine.map((t) => '<div class="p-title">' + esc(t) + '</div>').join('') + '</div>' : '<p class="muted">Смотрите на экран</p>') + '</div>' };
  }
  if (s.phase === 'question') return this.buzzView(s);
  if (s.phase === 'answer') return { key: 'answer', html: '<div class="p-msg"><div class="p-big">Ответ на экране</div></div>' };
  if (s.phase === 'final' && s.final) return this.finalView(s, me);
  if (s.phase === 'end') {
    const sorted = this.players.slice().sort((a, b) => b.score - a.score);
    const place = sorted.findIndex((p) => p.id === this.me) + 1;
    return { key: 'end', html: '<div class="p-msg"><div class="p-big">Игра окончена!</div><p>Ваше место: <b class="gold">' + (place || '—') + '</b></p></div>' };
  }
  return { key: 'x', html: '<div class="p-msg"><p>Ждём…</p></div>' };
};

PlayerScreen.prototype.buzzView = function (s) {
  const room = this.room;
  const b = currentBuzz(room);
  const open = s.buzzer && s.buzzer.open;
  const locked = s.buzzer && (s.buzzer.locked || []).indexOf(this.me) >= 0;
  const secret = s.current && s.current.secretFor && !b ? s.current : null;
  let cls = 'closed'; let label = 'Кнопка ещё закрыта'; let sub = 'Слушайте вопрос';
  if (secret && secret.secretFor === this.me) { cls = 'mine'; label = '🎁 ВОПРОС ВАМ!'; sub = 'Отвечайте вслух'; }
  else if (secret) { cls = 'other'; label = secret.secretName || ''; sub = 'отвечает на вопрос с секретом'; }
  else if (locked) { cls = 'locked'; label = 'Вы уже отвечали'; sub = 'Ждём остальных'; }
  else if (b && b.player === this.me) { cls = 'mine'; label = 'ВЫ ПЕРВЫЙ!'; sub = 'Отвечайте вслух'; }
  else if (b) { cls = 'other'; label = b.name; sub = 'отвечает'; }
  else if (open) { cls = 'open'; label = 'ЖМИ!'; sub = ''; }
  const effs = (hasEffect(s, 'wrong', this.me) ? '<div class="p-eff">🙃 Отвечайте только <b>неправильно</b> — за это дают очки!</div>' : '') +
    (hasEffect(s, 'hint', this.me) ? '<div class="p-eff">💡 Ведущий может вам подсказывать</div>' : '');
  const html = '<div class="buzz-area">' + effs + '<button class="buzz-btn ' + cls + '" id="buzz-btn"><span class="buzz-l">' + esc(label) + '</span><span class="buzz-s">' + esc(sub) + '</span></button></div>';
  const self = this;
  return {
    key: 'buzz-' + effs.length, html: html,
    bind: function (body) {
      const btn = $('#buzz-btn', body);
      const press = (e) => {
        if (e) e.preventDefault();
        self.pressBuzz(btn);
      };
      if (window.PointerEvent) btn.addEventListener('pointerdown', press);
      else { btn.addEventListener('touchstart', press); btn.addEventListener('mousedown', press); }
    },
    update: function (body) {
      const btn = $('#buzz-btn', body);
      if (!btn) return;
      const prevMine = btn.classList.contains('mine');
      btn.className = 'buzz-btn ' + cls;
      btn.querySelector('.buzz-l').textContent = label;
      btn.querySelector('.buzz-s').textContent = sub;
      if (cls === 'mine' && !prevMine && navigator.vibrate) navigator.vibrate([80, 40, 160]);
    },
  };
};

PlayerScreen.prototype.pressBuzz = function (btn) {
  const s = this.room.state || {};
  const open = s.buzzer && s.buzzer.open;
  if (!open || currentBuzz(this.room)) {
    btn.classList.remove('nudge'); void btn.offsetWidth; btn.classList.add('nudge');
    return;
  }
  if (this.pending) return;
  this.pending = true;
  btn.classList.add('pressed');
  if (navigator.vibrate) navigator.vibrate(30);
  const self = this;
  this.api.buzz(this.code).then((res) => {
    self.pending = false;
    btn.classList.remove('pressed');
    if (res && self.room) { self.room = Object.assign({}, self.room, { buzz: res }); self.render(); }
  }, (e) => {
    self.pending = false;
    btn.classList.remove('pressed');
    toast(errMsg(e), 'error');
  });
};

PlayerScreen.prototype.finalView = function (s, me) {
  const f = s.final;
  const isIn = f.participants.indexOf(this.me) >= 0;
  const mine = this.entries.find((e) => e.player_id === this.me) || {};
  const name = (id) => playerName(this.players, id);
  const self = this;
  if (!isIn && f.stage !== 'bans') {
    return { key: 'f-out', html: '<div class="p-msg"><div class="p-big">Финал</div><p>В финале играют только участники с положительным счётом. Болейте за остальных!</p></div>' };
  }
  if (f.stage === 'bets') {
    const max = Math.max(me ? me.score : 1, 1);
    return {
      key: 'f-bets',
      html: '<div class="p-final"><div class="p-big">Ваша ставка</div>' +
        '<p class="muted">от 1 до ' + fmtScore(max) + '</p>' +
        '<input id="bet" class="input input-big" type="number" inputmode="numeric" min="1" max="' + max + '" value="' + esc(mine.bet || '') + '" placeholder="0">' +
        '<div class="row gap wrap mt"><button class="btn btn-ghost grow" data-bet="half">Половина</button><button class="btn btn-ghost grow" data-bet="all">Ва-банк</button></div>' +
        '<button id="bet-go" class="btn btn-gold btn-xl mt">Поставить</button>' +
        '<p class="muted small" id="bet-status">' + (mine.bet ? 'Принята ставка: ' + fmtScore(mine.bet) + '. Можно изменить, пока ведущий не закрыл приём.' : '') + '</p></div>',
      bind: function (body) {
        const inp = $('#bet', body);
        $all('[data-bet]', body).forEach((b) => {
          b.onclick = () => { inp.value = b.getAttribute('data-bet') === 'all' ? max : Math.max(1, Math.floor(max / 2)); };
        });
        $('#bet-go', body).onclick = () => {
          const v = parseInt(inp.value, 10);
          if (!(v >= 1 && v <= max)) return toast('Ставка от 1 до ' + max, 'error');
          self.api.finalBet(self.code, v).then(() => toast('Ставка принята', 'ok'), (e) => toast(errMsg(e), 'error'));
        };
      },
      update: function (body) {
        const st = $('#bet-status', body);
        if (st) st.textContent = mine.bet ? 'Принята ставка: ' + fmtScore(mine.bet) + '. Можно изменить, пока ведущий не закрыл приём.' : '';
      },
    };
  }
  if (f.stage === 'betsReveal') {
    return { key: 'f-br', html: '<div class="p-msg"><div class="p-big">Ставки приняты</div><p>Ваша ставка: <b class="gold">' + fmtScore(mine.bet || 0) + '</b></p></div>' };
  }
  if (f.stage === 'bans') {
    const bans = this.room.bans || [];
    const turn = banTurn(s, bans);
    const left = f.topics.length - bans.length;
    const myTurn = turn === this.me && left > 1;
    let html = '<div class="p-final"><div class="p-big">' + (left <= 1 ? 'Тема выбрана' : myTurn ? 'Ваш ход! Уберите тему' : 'Убирает: ' + esc(name(turn))) + '</div><div class="p-topics">';
    f.topics.forEach((t, i) => {
      const banned = bans.indexOf(i) >= 0;
      html += '<button class="p-topic' + (banned ? ' banned' : '') + '" data-i="' + i + '"' + (banned || !myTurn ? ' disabled' : '') + '>' + esc(t) + '</button>';
    });
    html += '</div></div>';
    return {
      key: 'f-bans-' + bans.length + '-' + myTurn, html: html,
      bind: function (body) {
        $all('.p-topic', body).forEach((b) => {
          b.onclick = async () => {
            const i = parseInt(b.getAttribute('data-i'), 10);
            if (!(await confirmModal('Убрать тему «' + f.topics[i] + '»?', '', 'Убрать', true))) return;
            self.api.finalBan(self.code, i).catch((e) => toast(errMsg(e), 'error'));
          };
        });
      },
    };
  }
  if (f.stage === 'question') {
    const q = f.question || {};
    return {
      key: 'f-q',
      html: '<div class="p-final"><div class="p-label">Финал · ' + esc(q.topic || '') + '</div>' +
        (q.text ? '<div class="p-qtext">' + nl2br(q.text) + '</div>' : '') +
        '<textarea id="fa" class="input" rows="3" maxlength="300" placeholder="Ваш ответ…">' + esc(mine.answer || '') + '</textarea>' +
        '<button id="fa-go" class="btn btn-gold btn-xl mt">Отправить ответ</button>' +
        '<p class="muted small" id="fa-status">' + (mine.answer ? 'Ответ принят. Можно изменить.' : '') + '</p></div>',
      bind: function (body) {
        $('#fa-go', body).onclick = () => {
          const v = $('#fa', body).value.trim();
          if (!v) return toast('Напишите ответ', 'error');
          self.api.finalAnswer(self.code, v).then(() => toast('Ответ принят', 'ok'), (e) => toast(errMsg(e), 'error'));
        };
      },
      update: function (body) {
        const st = $('#fa-status', body);
        if (st) st.textContent = mine.answer ? 'Ответ принят. Можно изменить.' : '';
      },
    };
  }
  return { key: 'f-wait', html: '<div class="p-msg"><div class="p-big">Смотрите на экран</div>' + (mine.answer ? '<p>Ваш ответ: <b>' + esc(mine.answer) + '</b></p>' : '') + '</div>' };
};

PlayerScreen.prototype.diceView = function (s) {
  const d = s.dice;
  const self = this;
  const name = (id) => playerName(this.players, id);
  const vals = diceValues(this.room);
  const mine = vals[this.me];
  const inGame = (d.active || []).indexOf(this.me) >= 0;
  let html = '<div class="p-dice">';
  let key = 'dice-' + d.id + '-' + d.round + '-' + (mine != null ? mine : 'x') + '-' + inGame + '-' + (d.winner || '') + '-' + (d.tie ? d.tie.join(',') : '');
  if (d.winner) {
    html += '<div class="p-big">' + (d.winner === this.me ? '🏆 Вы выиграли!' : '🏆 ' + esc(name(d.winner))) + '</div>' +
      (mine != null ? dieHtml(mine) : '');
  } else if (!inGame) {
    html += '<div class="p-big">' + (d.battle ? '⚔ Баттл' : '🎲 Кубик') + '</div><p>Бросают: ' + (d.active || []).map((id) => esc(name(id))).join(', ') + '</p><p class="muted">Смотрите на экран</p>';
  } else if (mine != null) {
    html += '<div class="p-big">Вам выпало</div>' + dieHtml(mine, 'land') +
      '<p class="muted">' + (d.tie && d.tie.length ? (d.tie.indexOf(this.me) >= 0 ? 'Ничья — сейчас перебросите!' : 'Вы выбыли') : 'Ждём остальных…') + '</p>';
  } else {
    html += '<div class="p-big">' + (d.round > 1 ? 'Ничья! Перебрасывайте' : d.battle ? '⚔ Баттл на ' + fmtScore(d.battle.amount) + '!' : 'Ваш бросок') + '</div>' +
      '<button class="dice-btn" id="dice-btn">' + dieHtml(null) + '<span>Кинуть кубик</span></button>';
  }
  html += '</div>';
  return {
    key: key, html: html,
    bind: function (body) {
      const btn = $('#dice-btn', body);
      if (!btn) return;
      btn.onclick = () => {
        if (btn.disabled) return;
        btn.disabled = true;
        btn.classList.add('throwing');
        if (navigator.vibrate) navigator.vibrate([20, 30, 20, 30, 60]);
        self.api.diceRoll(self.code).then((v) => {
          if (self.room) {
            const r = { id: d.id, round: d.round, values: Object.assign({}, diceValues(self.room)) };
            r.values[self.me] = v;
            self.room = Object.assign({}, self.room, { rolls: r });
            self.render();
          }
        }, (e) => { btn.disabled = false; btn.classList.remove('throwing'); toast(errMsg(e), 'error'); });
      };
    },
  };
};
