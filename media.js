import { esc, fmtTime } from './util.js';

// Медиа: { type: 'image' | 'video' | 'audio' | 'youtube', url, start, end, show }
//   show — только для YouTube: true = показывать видео, иначе крутится пластинка.

export const MEDIA_TYPES = [
  { id: '', label: 'Нет' },
  { id: 'image', label: 'Картинка / GIF' },
  { id: 'video', label: 'Видео' },
  { id: 'audio', label: 'Аудио' },
  { id: 'youtube', label: 'YouTube' },
];

export function hasMedia(m) { return !!(m && m.type && m.url); }

export function parseYouTube(url) {
  if (!url) return null;
  const s = String(url).trim();
  if (/^[\w-]{11}$/.test(s)) return { id: s, start: null };
  const m = /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/))([\w-]{11})/.exec(s);
  if (!m) return null;
  let start = null;
  const t = /[?&#](?:t|start)=(\d+h)?(\d+m)?(\d+)s?/.exec(s);
  if (t) start = (parseInt(t[1] || '0', 10) * 3600) + (parseInt(t[2] || '0', 10) * 60) + parseInt(t[3] || '0', 10);
  return { id: m[1], start: start };
}

export function mediaLabel(m) {
  if (!hasMedia(m)) return '';
  const icons = { image: '🖼', video: '🎬', audio: '🎵', youtube: '▶️' };
  let s = (icons[m.type] || '📎');
  if (m.type === 'youtube') s += m.show ? ' видео' : ' пластинка';
  if (m.start || m.end) s += ' ' + fmtTime(m.start || 0) + (m.end ? '–' + fmtTime(m.end) : '');
  return s;
}

// Маленькое превью для админки (без автозапуска).
export function previewHtml(m) {
  if (!hasMedia(m)) return '';
  if (m.type === 'image') return '<img class="pv-img" src="' + esc(m.url) + '" alt="">';
  if (m.type === 'video') return '<video class="pv-video" src="' + esc(m.url) + '" controls preload="metadata" playsinline></video>';
  if (m.type === 'audio') return '<audio class="pv-audio" src="' + esc(m.url) + '" controls preload="none"></audio>';
  if (m.type === 'youtube') {
    const y = parseYouTube(m.url);
    if (!y) return '<div class="pv-err">Не похоже на ссылку YouTube</div>';
    return '<a href="https://youtu.be/' + y.id + (m.start ? '?t=' + Math.floor(m.start) : '') + '" target="_blank" rel="noopener" class="pv-yt">' +
      '<img src="https://img.youtube.com/vi/' + y.id + '/mqdefault.jpg" alt=""><span>▶ открыть на YouTube</span></a>';
  }
  return '';
}

// ---------- Загрузка YouTube IFrame API ----------
let ytPromise = null;
function loadYT() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (!ytPromise) {
    ytPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () {
        if (prev) prev();
        resolve(window.YT);
      };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(s);
    });
  }
  return ytPromise;
}

function vinylHtml() {
  return '<div class="vinyl-wrap">' +
    '<div class="vinyl"><div class="vinyl-disc"><div class="vinyl-label"><span>СОВЯК</span></div></div></div>' +
    '<div class="tonearm"></div>' +
    '<div class="eq"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>' +
    '</div>';
}

// ---------- Проигрыватель на экране ТВ ----------
export function StageMedia(slot, media, opts) {
  this.slot = slot;
  this.media = media;
  this.opts = opts || {};
  this.el = null;
  this.player = null;
  this.yt = null;
  this.destroyed = false;
  this._mount();
}

StageMedia.prototype._setPlaying = function (on) {
  if (this.slot) this.slot.classList.toggle('is-playing', !!on);
};

StageMedia.prototype._mount = function () {
  const m = this.media;
  const slot = this.slot;
  const self = this;
  slot.classList.add('media-' + m.type);
  if (m.type === 'image') {
    slot.innerHTML = '<img class="st-img" src="' + esc(m.url) + '" alt="">';
    return;
  }
  if (m.type === 'video' || m.type === 'audio') {
    const tag = m.type === 'video' ? 'video' : 'audio';
    slot.innerHTML = (m.type === 'audio' ? vinylHtml() : '') +
      '<' + tag + ' class="st-' + tag + '" src="' + esc(m.url) + '" preload="auto" playsinline webkit-playsinline></' + tag + '>';
    const el = slot.querySelector(tag);
    this.player = el;
    const start = Number(m.start) || 0;
    const end = Number(m.end) || 0;
    el.addEventListener('loadedmetadata', () => { if (start) { try { el.currentTime = start; } catch (e) { /* ignore */ } } });
    el.addEventListener('timeupdate', () => { if (end && el.currentTime >= end) { el.pause(); } });
    el.addEventListener('playing', () => self._setPlaying(true));
    el.addEventListener('pause', () => self._setPlaying(false));
    el.addEventListener('ended', () => self._setPlaying(false));
    el.addEventListener('error', () => self._error('Не удалось загрузить файл'));
    if (this.opts.autoplay !== false) this.play();
    return;
  }
  if (m.type === 'youtube') {
    const y = parseYouTube(m.url);
    if (!y) { this._error('Неверная ссылка YouTube'); return; }
    const show = !!m.show;
    slot.innerHTML = (show ? '' : vinylHtml()) +
      '<div class="yt-box ' + (show ? 'yt-visible' : 'yt-hidden') + '"><div class="yt-target"></div></div>';
    const start = m.start != null && m.start !== '' ? Number(m.start) : (y.start || 0);
    const end = Number(m.end) || 0;
    this._ytStart = start;
    loadYT().then((YT) => {
      if (self.destroyed) return;
      const vars = { autoplay: self.opts.autoplay === false ? 0 : 1, controls: 0, rel: 0, playsinline: 1, modestbranding: 1, iv_load_policy: 3, fs: 0, disablekb: 1, start: Math.floor(start) };
      if (end) vars.end = Math.ceil(end);
      self.yt = new YT.Player(slot.querySelector('.yt-target'), {
        videoId: y.id,
        width: '100%',
        height: '100%',
        playerVars: vars,
        events: {
          onReady: (e) => { if (self.opts.autoplay !== false) { try { e.target.playVideo(); } catch (er) { /* ignore */ } } },
          onStateChange: (e) => { self._setPlaying(e.data === 1); },
          onError: (e) => {
            const code = e && e.data;
            self._error(code === 101 || code === 150 ? 'Автор запретил встраивать это видео' : 'YouTube не смог воспроизвести видео');
          },
        },
      });
    });
  }
};

StageMedia.prototype._error = function (msg) {
  if (this.destroyed) return;
  const d = document.createElement('div');
  d.className = 'media-error';
  d.textContent = '⚠ ' + msg;
  this.slot.appendChild(d);
  if (this.opts.onError) this.opts.onError(msg);
};

StageMedia.prototype.play = function () {
  const self = this;
  if (this.player) {
    const p = this.player.play();
    if (p && p.catch) {
      p.catch(() => {
        // Браузер не дал включить звук — запускаем видео без звука, чтобы хоть картинка шла.
        if (self.media.type === 'video') { self.player.muted = true; self.player.play().catch(() => {}); }
        if (self.opts.onBlocked) self.opts.onBlocked();
      });
    }
  } else if (this.yt && this.yt.playVideo) {
    this.yt.playVideo();
  }
};

StageMedia.prototype.pause = function () {
  if (this.player) this.player.pause();
  else if (this.yt && this.yt.pauseVideo) this.yt.pauseVideo();
};

StageMedia.prototype.restart = function () {
  const start = Number(this.media.start) || 0;
  if (this.player) {
    try { this.player.currentTime = start; } catch (e) { /* ignore */ }
    this.player.muted = false;
    this.play();
  } else if (this.yt && this.yt.seekTo) {
    this.yt.seekTo(this._ytStart || 0, true);
    this.yt.playVideo();
  }
};

StageMedia.prototype.command = function (action) {
  if (action === 'play') this.play();
  else if (action === 'pause') this.pause();
  else if (action === 'restart') this.restart();
};

StageMedia.prototype.destroy = function () {
  this.destroyed = true;
  try {
    if (this.player) { this.player.pause(); this.player.removeAttribute('src'); this.player.load(); }
    if (this.yt && this.yt.destroy) this.yt.destroy();
  } catch (e) { /* ignore */ }
  this.player = null;
  this.yt = null;
};
