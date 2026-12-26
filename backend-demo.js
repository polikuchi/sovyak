// Демо-режим: всё хранится в браузере (localStorage), вкладки одного браузера
// видят друг друга. Нужен, чтобы попробовать игру без настройки Supabase.
const KEY = 'sovyak-demo-db';
const listeners = [];

function load() {
  try {
    const db = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (db) return db;
  } catch (e) { /* ignore */ }
  return { packs: [], rooms: {}, secrets: {}, players: {}, final: {} };
}
function save(db) {
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch (e) {
    throw new Error('В демо-режиме закончилось место в браузере. Используйте ссылки вместо файлов или настройте Supabase.');
  }
  emit();
}
function emit() { listeners.slice().forEach((fn) => fn()); }
window.addEventListener('storage', (e) => { if (e.key === KEY) emit(); });

function myUid() {
  let id = sessionStorage.getItem('sovyak-demo-uid');
  if (!id) {
    id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    sessionStorage.setItem('sovyak-demo-uid', id);
  }
  return id;
}
function fail(msg) { throw new Error(msg); }
function delay(v) { return new Promise((r) => setTimeout(() => r(v), 20)); }

export function createDemoBackend() {
  const uid = myUid();
  const api = {
    kind: 'demo',
    uid: () => uid,
    ensureSession: async () => ({ id: uid }),
    adminCheck: async () => ({ ok: true, email: 'демо-режим' }),
    signIn: async () => ({ ok: true }),
    signOut: async () => {},

    async listPacks() {
      return delay(load().packs.slice().sort((a, b) => a.title.localeCompare(b.title)));
    },
    async savePack(pack) {
      const db = load();
      const row = { id: pack.id || 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: pack.title, questions: pack.questions || [], updated_at: new Date().toISOString() };
      const i = db.packs.findIndex((p) => p.id === row.id);
      if (i >= 0) db.packs[i] = row; else db.packs.push(row);
      save(db);
      return delay(row);
    },
    async deletePack(id) {
      const db = load();
      db.packs = db.packs.filter((p) => p.id !== id);
      save(db);
    },
    uploadMedia(file) {
      return new Promise((resolve, reject) => {
        if (file.size > 3 * 1024 * 1024) {
          reject(new Error('В демо-режиме файлы до 3 МБ. Для больших файлов нужен Supabase.'));
          return;
        }
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(new Error('Не удалось прочитать файл'));
        r.readAsDataURL(file);
      });
    },

    async createRoom(code, state, board) {
      const db = load();
      if (db.rooms[code]) { const e = new Error('exists'); e.exists = true; throw e; }
      db.rooms[code] = { code: code, admin_id: uid, state: state, buzz: null, bans: [], created_at: new Date().toISOString() };
      db.secrets[code] = board;
      db.players[code] = [];
      db.final[code] = {};
      save(db);
    },
    async getRoom(code) { return delay(load().rooms[code.toUpperCase()] || null); },
    async updateState(code, state) {
      const db = load();
      if (!db.rooms[code]) fail('Комната не найдена');
      db.rooms[code].state = state;
      save(db);
    },
    async setBans(code, bans) {
      const db = load();
      db.rooms[code].bans = bans;
      save(db);
    },
    async getSecrets(code) { return delay(load().secrets[code] || null); },
    async saveSecrets(code, board) { const db = load(); db.secrets[code] = board; save(db); return delay(null); },
    async listMyRooms() {
      const db = load();
      return Object.keys(db.rooms).map((k) => db.rooms[k]).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    },
    async deleteRoom(code) {
      const db = load();
      delete db.rooms[code]; delete db.secrets[code]; delete db.players[code]; delete db.final[code];
      save(db);
    },

    async listPlayers(code) { return delay((load().players[code] || []).slice()); },
    async joinRoom(code, name) {
      const db = load();
      code = code.toUpperCase();
      const room = db.rooms[code];
      if (!room) fail('Комната не найдена');
      name = String(name || '').trim().slice(0, 24);
      if (!name) fail('Введите имя');
      const list = db.players[code] || (db.players[code] = []);
      if (list.some((p) => p.id !== uid && p.name.toLowerCase() === name.toLowerCase())) fail('Ник «' + name + '» уже занят — выберите другой');
      const me = list.find((p) => p.id === uid);
      if (me) { me.name = name; save(db); return me; }
      const max = room.state.maxPlayers || 10;
      if (list.length >= max) fail('Комната заполнена (максимум ' + max + ' игроков)');
      const row = { id: uid, name: name, score: 0, joined_at: new Date().toISOString() };
      list.push(row);
      save(db);
      return row;
    },
    async setScore(code, id, score) {
      const db = load();
      const p = (db.players[code] || []).find((x) => x.id === id);
      if (p) { p.score = score; save(db); }
    },
    async removePlayer(code, id) {
      const db = load();
      db.players[code] = (db.players[code] || []).filter((x) => x.id !== id);
      save(db);
    },
    async buzz(code) {
      const db = load();
      const room = db.rooms[code];
      if (!room) return null;
      const b = room.state.buzzer;
      if (!b || !b.open) return room.buzz;
      if ((b.locked || []).indexOf(uid) >= 0) return room.buzz;
      if (room.buzz && room.buzz.round === b.round) return room.buzz;
      const p = (db.players[code] || []).find((x) => x.id === uid);
      if (!p) return null;
      room.buzz = { round: b.round, player: uid, name: p.name, at: new Date().toISOString() };
      save(db);
      return room.buzz;
    },

    async diceRoll(code, playerId) {
      const db = load();
      const room = db.rooms[code];
      if (!room) fail('Комната не найдена');
      const who = playerId && room.admin_id === uid ? playerId : uid;
      const d = room.state.dice;
      if (!d || !d.open) fail('Сейчас кубик не бросают');
      if ((d.active || []).indexOf(who) < 0) fail('Сейчас бросают другие игроки');
      let r = room.rolls;
      if (!r || r.id !== d.id || r.round !== d.round) r = { id: d.id, round: d.round, values: {} };
      if (r.values[who] != null) return r.values[who];
      const v = 1 + Math.floor(Math.random() * 20);
      r.values[who] = v;
      room.rolls = r;
      save(db);
      return v;
    },
    async finalBet(code, bet) {
      const db = load();
      const room = db.rooms[code];
      const f = room.state.final || {};
      if (f.stage !== 'bets') fail('Ставки уже приняты');
      if ((f.participants || []).indexOf(uid) < 0) fail('Вы не участвуете в финале');
      const p = (db.players[code] || []).find((x) => x.id === uid);
      const max = Math.max(p ? p.score : 0, 1);
      if (!(bet >= 1 && bet <= max)) fail('Ставка должна быть от 1 до ' + max);
      const e = db.final[code][uid] || (db.final[code][uid] = { player_id: uid });
      e.bet = bet;
      save(db);
    },
    async finalAnswer(code, answer) {
      const db = load();
      const f = db.rooms[code].state.final || {};
      if (f.stage !== 'question') fail('Ответы уже приняты');
      if ((f.participants || []).indexOf(uid) < 0) fail('Вы не участвуете в финале');
      const e = db.final[code][uid] || (db.final[code][uid] = { player_id: uid });
      e.answer = String(answer || '').slice(0, 300);
      save(db);
    },
    async finalBan(code, idx) {
      const db = load();
      const room = db.rooms[code];
      const f = room.state.final || {};
      if (f.stage !== 'bans') fail('Сейчас не время убирать темы');
      const order = f.order || [];
      if (order[room.bans.length % order.length] !== uid) fail('Сейчас не ваш ход');
      if (idx < 0 || idx >= f.topics.length || room.bans.indexOf(idx) >= 0) fail('Эту тему нельзя убрать');
      if (f.topics.length - room.bans.length <= 1) fail('Осталась последняя тема');
      room.bans.push(idx);
      save(db);
    },
    async listFinal(code) {
      const db = load();
      const all = db.final[code] || {};
      const isAdmin = db.rooms[code] && db.rooms[code].admin_id === uid;
      return Object.keys(all).filter((k) => isAdmin || k === uid).map((k) => all[k]);
    },
    async clearFinal(code) {
      const db = load();
      db.final[code] = {};
      save(db);
    },

    subscribe(code, handlers) {
      let closed = false;
      let last = { room: '', players: '', final: '' };
      const tick = async () => {
        if (closed) return;
        const room = await api.getRoom(code);
        const rs = JSON.stringify(room);
        if (rs !== last.room) { last.room = rs; handlers.onRoom(room); }
        const pl = await api.listPlayers(code);
        const ps = JSON.stringify(pl);
        if (ps !== last.players) { last.players = ps; handlers.onPlayers(pl); }
        if (handlers.onFinal) {
          const f = await api.listFinal(code);
          const fs = JSON.stringify(f);
          if (fs !== last.final) { last.final = fs; handlers.onFinal(f); }
        }
      };
      listeners.push(tick);
      if (handlers.onStatus) handlers.onStatus(true);
      tick();
      return () => {
        closed = true;
        const i = listeners.indexOf(tick);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };
  return api;
}
