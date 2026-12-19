import { $, esc, getParam, isDemoMode, setUrlParams } from './util.js';
import { createSupabaseBackend } from './backend-supabase.js';
import { createDemoBackend } from './backend-demo.js';
import { startTV } from './tv.js';
import { startPlayer } from './player.js';
import { startAdmin } from './admin.js';

function configured() {
  const c = window.SOVYAK_CONFIG || {};
  return !!(c.supabaseUrl && c.supabaseKey && !/ВСТАВЬТЕ|YOUR_/i.test(c.supabaseUrl + c.supabaseKey));
}

function backend() {
  if (isDemoMode() || !configured()) {
    if (isDemoMode()) return createDemoBackend();
    return null;
  }
  return createSupabaseBackend(window.SOVYAK_CONFIG);
}

function home(root, api) {
  const demo = isDemoMode();
  root.innerHTML =
    '<div class="screen center home">' +
    '<div class="logo-big">СОВЯК</div>' +
    '<p class="muted">Интерактивная викторина для компании</p>' +
    (demo ? '<p class="notice small">Демо-режим: данные хранятся только в этом браузере. Открывайте ТВ, игроков и админку в разных вкладках.</p>' : '') +
    (!api ? '<div class="notice small">Сервер ещё не настроен: заполните <b>config.js</b> (см. README). А пока можно попробовать демо-режим.</div>' : '') +
    '<div class="home-buttons">' +
    '<button class="home-btn" data-go="join"' + (!api ? ' disabled' : '') + '><span>📱</span>Я игрок</button>' +
    '<button class="home-btn" data-go="tv"' + (!api ? ' disabled' : '') + '><span>📺</span>Экран ТВ</button>' +
    '<button class="home-btn" data-go="admin"' + (!api ? ' disabled' : '') + '><span>🎛</span>Ведущий</button>' +
    '</div>' +
    (!demo ? '<a class="link-muted" href="?demo=1">Попробовать демо-режим без сервера</a>' : '<a class="link-muted" href="./">Выйти из демо-режима</a>') +
    '</div>';
  Array.prototype.forEach.call(root.querySelectorAll('[data-go]'), (b) => {
    b.onclick = () => {
      const go = b.getAttribute('data-go');
      if (go === 'admin') { setUrlParams({ admin: 1 }); startAdmin(api, root); }
      if (go === 'tv') { setUrlParams({ tv: '' }); startTV(api, root, null); }
      if (go === 'join') { setUrlParams({ join: '' }); startPlayer(api, root, ''); }
    };
  });
}

function boot() {
  const root = $('#app');
  let api = null;
  try { api = backend(); } catch (e) {
    root.innerHTML = '<div class="screen center"><p class="error-text">Ошибка запуска: ' + esc(e.message) + '</p></div>';
    return;
  }
  if (!api) return home(root, null);
  const tv = getParam('tv');
  const join = getParam('join');
  if (getParam('admin') != null) return startAdmin(api, root);
  if (tv != null) return startTV(api, root, tv);
  if (join != null) return startPlayer(api, root, join);
  home(root, api);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
