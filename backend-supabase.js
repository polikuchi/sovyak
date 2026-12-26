import { createClient } from '@supabase/supabase-js';

function check(res) {
  if (res.error) throw res.error;
  return res.data;
}

export function createSupabaseBackend(cfg) {
  const sb = createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'sovyak-auth' },
    realtime: { params: { eventsPerSecond: 30 } },
  });
  let user = null;

  async function refreshUser() {
    const res = await sb.auth.getSession();
    user = res.data && res.data.session ? res.data.session.user : null;
    return user;
  }

  async function ensureSession() {
    await refreshUser();
    if (!user) {
      const data = check(await sb.auth.signInAnonymously());
      user = data.user;
    }
    return user;
  }

  async function adminCheck() {
    await refreshUser();
    if (!user || user.is_anonymous) return { ok: false, reason: 'login' };
    const ok = check(await sb.rpc('claim_admin'));
    return ok ? { ok: true, email: user.email } : { ok: false, reason: 'not-admin', email: user.email };
  }

  const api = {
    kind: 'supabase',
    uid: () => (user ? user.id : null),
    ensureSession,
    adminCheck,

    async signIn(email, password) {
      const data = check(await sb.auth.signInWithPassword({ email: email, password: password }));
      user = data.user;
      return adminCheck();
    },
    async signOut() {
      await sb.auth.signOut();
      user = null;
    },

    // ---------- Паки ----------
    async listPacks() {
      return check(await sb.from('packs').select('id,title,questions,updated_at').order('title'));
    },
    async savePack(pack) {
      const row = { title: pack.title, questions: pack.questions || [], updated_at: new Date().toISOString() };
      if (pack.id) row.id = pack.id;
      return check(await sb.from('packs').upsert(row).select('id,title,questions,updated_at').single());
    },
    async deletePack(id) {
      check(await sb.from('packs').delete().eq('id', id));
    },
    async uploadMedia(file) {
      const m = /\.([a-z0-9]{1,5})$/i.exec(file.name || '');
      const ext = m ? m[1].toLowerCase() : 'bin';
      const path = new Date().toISOString().slice(0, 10) + '/' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.' + ext;
      check(await sb.storage.from('media').upload(path, file, { contentType: file.type || undefined, cacheControl: '31536000', upsert: false }));
      return sb.storage.from('media').getPublicUrl(path).data.publicUrl;
    },

    // ---------- Комнаты ----------
    async createRoom(code, state, board) {
      const res = await sb.from('rooms').insert({ code: code, state: state });
      if (res.error) {
        if (res.error.code === '23505') { const e = new Error('exists'); e.exists = true; throw e; }
        throw res.error;
      }
      check(await sb.from('room_secrets').insert({ code: code, board: board }));
    },
    async getRoom(code) {
      return check(await sb.from('rooms').select('*').eq('code', code.toUpperCase()).maybeSingle());
    },
    async updateState(code, state) {
      check(await sb.from('rooms').update({ state: state, updated_at: new Date().toISOString() }).eq('code', code));
    },
    async setBans(code, bans) {
      check(await sb.from('rooms').update({ bans: bans }).eq('code', code));
    },
    async getSecrets(code) {
      const row = check(await sb.from('room_secrets').select('board').eq('code', code).maybeSingle());
      return row ? row.board : null;
    },
    async saveSecrets(code, board) {
      check(await sb.from('room_secrets').update({ board: board }).eq('code', code));
    },
    async listMyRooms() {
      if (!user) return [];
      return check(await sb.from('rooms').select('code,created_at,state').eq('admin_id', user.id).order('created_at', { ascending: false }));
    },
    async deleteRoom(code) {
      check(await sb.from('rooms').delete().eq('code', code));
    },

    // ---------- Игроки ----------
    async listPlayers(code) {
      return check(await sb.from('players').select('id,name,score,joined_at').eq('room_code', code).order('joined_at'));
    },
    async joinRoom(code, name) {
      await ensureSession();
      return check(await sb.rpc('join_room', { p_code: code, p_name: name }));
    },
    async setScore(code, id, score) {
      check(await sb.from('players').update({ score: score }).eq('room_code', code).eq('id', id));
    },
    async removePlayer(code, id) {
      check(await sb.from('players').delete().eq('room_code', code).eq('id', id));
    },
    async buzz(code) {
      return check(await sb.rpc('buzz', { p_code: code }));
    },
    async diceRoll(code, playerId) {
      const args = { p_code: code };
      if (playerId) args.p_player = playerId;
      return check(await sb.rpc('dice_roll', args));
    },

    // ---------- Финал ----------
    async finalBet(code, bet) { check(await sb.rpc('final_bet', { p_code: code, p_bet: bet })); },
    async finalAnswer(code, answer) { check(await sb.rpc('final_answer', { p_code: code, p_answer: answer })); },
    async finalBan(code, idx) { check(await sb.rpc('final_ban', { p_code: code, p_idx: idx })); },
    async listFinal(code) {
      return check(await sb.from('final_entries').select('player_id,bet,answer,updated_at').eq('room_code', code));
    },
    async clearFinal(code) {
      check(await sb.from('final_entries').delete().eq('room_code', code));
    },

    // ---------- Подписка на изменения ----------
    // handlers: { onRoom(row|null), onPlayers(list), onFinal(list) | null, onStatus(ok) }
    subscribe(code, handlers) {
      let closed = false;
      let live = false;
      let pollTimer = null;
      let slowTimer = null;

      const fetchRoom = async () => {
        try { const r = await api.getRoom(code); if (!closed) handlers.onRoom(r); } catch (e) { /* ignore */ }
      };
      const fetchPlayers = async () => {
        try { const p = await api.listPlayers(code); if (!closed) handlers.onPlayers(p); } catch (e) { /* ignore */ }
      };
      const fetchFinal = async () => {
        if (!handlers.onFinal) return;
        try { const f = await api.listFinal(code); if (!closed) handlers.onFinal(f); } catch (e) { /* ignore */ }
      };
      const fetchAll = () => { fetchRoom(); fetchPlayers(); fetchFinal(); };

      let tP = null; let tF = null;
      const schedPlayers = () => { clearTimeout(tP); tP = setTimeout(fetchPlayers, 80); };
      const schedFinal = () => { clearTimeout(tF); tF = setTimeout(fetchFinal, 80); };

      let channel = sb.channel('room-' + code + '-' + Math.random().toString(36).slice(2, 7));
      channel = channel
        .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms', filter: 'code=eq.' + code }, (p) => {
          if (p.eventType === 'DELETE') handlers.onRoom(null);
          else if (p.new && p.new.state) handlers.onRoom(p.new);
          else fetchRoom();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'players', filter: 'room_code=eq.' + code }, schedPlayers)
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'players' }, schedPlayers);
      if (handlers.onFinal) {
        channel = channel.on('postgres_changes', { event: '*', schema: 'public', table: 'final_entries', filter: 'room_code=eq.' + code }, schedFinal);
      }
      channel.subscribe((status) => {
        if (closed) return;
        const ok = status === 'SUBSCRIBED';
        if (ok && !live) {
          fetchAll();
          // Первые секунды после подписки события могут теряться — перепроверяем.
          setTimeout(fetchAll, 2000);
          setTimeout(fetchAll, 6000);
        }
        live = ok;
        if (handlers.onStatus) handlers.onStatus(ok);
      });

      // Подстраховка: если realtime не работает (старый ТВ, плохая сеть) — опрос сервера.
      pollTimer = setInterval(() => { if (!live) fetchAll(); }, 2000);
      slowTimer = setInterval(() => { fetchPlayers(); fetchFinal(); }, handlers.slowPollMs || 10000);
      const onVis = () => { if (document.visibilityState === 'visible') fetchAll(); };
      document.addEventListener('visibilitychange', onVis);
      fetchAll();

      return function unsubscribe() {
        closed = true;
        clearInterval(pollTimer);
        clearInterval(slowTimer);
        document.removeEventListener('visibilitychange', onVis);
        sb.removeChannel(channel);
      };
    },
  };
  return api;
}
