import qrcode from 'qrcode-generator';

export function $(sel, root) { return (root || document).querySelector(sel); }
export function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function nl2br(s) { return esc(s).replace(/\n/g, '<br>'); }

export function genId(prefix) {
  return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

export function clone(o) { return JSON.parse(JSON.stringify(o)); }

export function debounce(fn, ms) {
  let t = null;
  return function () {
    const args = arguments;
    clearTimeout(t);
    t = setTimeout(() => fn.apply(null, args), ms);
  };
}

export function parseTime(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (s.indexOf(':') >= 0) {
    const parts = s.split(':').map(Number);
    if (parts.some(isNaN)) return null;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  }
  const n = Number(s.replace(',', '.'));
  return isNaN(n) ? null : n;
}

export function fmtTime(sec) {
  if (sec == null || sec === '') return '';
  const s = Math.max(0, Math.round(Number(sec)));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m + ':' + (r < 10 ? '0' : '') + r;
}

export function fmtScore(n) {
  const v = Number(n) || 0;
  const s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009');
  return (v < 0 ? '−' : '') + s;
}

export function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
}

export function baseUrl() {
  return location.origin + location.pathname;
}

export function inviteUrl(code, extra) {
  const demo = isDemoMode() ? '&demo=1' : '';
  return baseUrl() + '?' + (extra || 'join') + '=' + encodeURIComponent(code) + demo;
}

export function isDemoMode() {
  return /[?&]demo=1/.test(location.search) || window.__SOVYAK_DEMO__ === true;
}

export function copyText(text) {
  const done = () => toast('Скопировано', 'ok');
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(done, () => fallback());
  } else fallback();
  function fallback() {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { prompt('Скопируйте ссылку:', text); }
    document.body.removeChild(ta);
  }
}

// ---------- Тосты ----------
export function toast(msg, kind) {
  let root = $('#toasts');
  if (!root) {
    root = document.createElement('div');
    root.id = 'toasts';
    document.body.appendChild(root);
  }
  const el = document.createElement('div');
  el.className = 'toast toast-' + (kind || 'info');
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => { el.classList.add('toast-out'); }, 2600);
  setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 3000);
}

export function errMsg(e) {
  if (!e) return 'Неизвестная ошибка';
  const m = e.message || e.error_description || String(e);
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Нет связи с сервером. Проверьте интернет.';
  if (/Invalid login credentials/i.test(m)) return 'Неверная почта или пароль';
  if (/Anonymous sign-ins are disabled/i.test(m)) return 'В Supabase не включён анонимный вход (Authentication → Sign In / Providers → Allow anonymous sign-ins)';
  return m;
}

// ---------- Модальные окна ----------
export function openModal(html, opts) {
  opts = opts || {};
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = '<div class="modal ' + (opts.wide ? 'modal-wide' : '') + '">' + html + '</div>';
  document.body.appendChild(wrap);
  document.body.classList.add('has-modal');
  const close = () => {
    if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    if (!$('.modal-wrap')) document.body.classList.remove('has-modal');
    if (opts.onClose) opts.onClose();
  };
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap && !opts.sticky) close(); });
  $all('[data-close]', wrap).forEach((b) => b.addEventListener('click', close));
  return { el: wrap, close };
}

export function confirmModal(title, text, okLabel, danger) {
  return new Promise((resolve) => {
    let answered = false;
    const m = openModal(
      '<h3>' + esc(title) + '</h3>' + (text ? '<p class="muted">' + esc(text) + '</p>' : '') +
      '<div class="row gap mt"><button class="btn btn-ghost grow" data-act="no">Отмена</button>' +
      '<button class="btn ' + (danger ? 'btn-red' : 'btn-gold') + ' grow" data-act="yes">' + esc(okLabel || 'OK') + '</button></div>',
      { onClose: () => { if (!answered) resolve(false); } }
    );
    $('[data-act=no]', m.el).onclick = () => { answered = true; m.close(); resolve(false); };
    $('[data-act=yes]', m.el).onclick = () => { answered = true; m.close(); resolve(true); };
  });
}

export function promptModal(title, value, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    let answered = false;
    const m = openModal(
      '<h3>' + esc(title) + '</h3>' +
      '<input class="input mt" id="pm-input" type="' + (opts.type || 'text') + '" value="' + esc(value == null ? '' : value) + '" ' + (opts.inputmode ? 'inputmode="' + opts.inputmode + '"' : '') + '>' +
      '<div class="row gap mt"><button class="btn btn-ghost grow" data-act="no">Отмена</button>' +
      '<button class="btn btn-gold grow" data-act="yes">' + esc(opts.ok || 'OK') + '</button></div>',
      { onClose: () => { if (!answered) resolve(null); } }
    );
    const inp = $('#pm-input', m.el);
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
    const ok = () => { answered = true; const v = inp.value; m.close(); resolve(v); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    $('[data-act=no]', m.el).onclick = () => { answered = true; m.close(); resolve(null); };
    $('[data-act=yes]', m.el).onclick = ok;
  });
}

export function setUrlParams(params) {
  const q = [];
  Object.keys(params).forEach((k) => {
    if (params[k] != null && params[k] !== false) q.push(k + '=' + encodeURIComponent(params[k]));
  });
  if (isDemoMode() && !params.demo) q.push('demo=1');
  history.replaceState(null, '', location.pathname + (q.length ? '?' + q.join('&') : ''));
}

export function getParam(name) {
  const m = new RegExp('[?&]' + name + '=([^&]*)').exec(location.search);
  return m ? decodeURIComponent(m[1]) : null;
}
