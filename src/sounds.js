// Звуки синтезируются через Web Audio — никаких файлов не нужно.
let ctx = null;
let enabled = true;

export function setSoundEnabled(v) { enabled = !!v; }
export function isSoundEnabled() { return enabled; }

function getCtx() {
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (C) ctx = new C();
  }
  if (ctx && ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { /* ignore */ } }
  return ctx;
}

// Вызвать из обработчика нажатия: браузеры разрешают звук только после действия пользователя.
export function unlockAudio() {
  const c = getCtx();
  if (!c) return;
  try {
    const b = c.createBuffer(1, 1, 22050);
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(c.destination);
    s.start(0);
  } catch (e) { /* ignore */ }
}

function tone(c, opts) {
  const t0 = c.currentTime + (opts.delay || 0);
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = opts.type || 'sine';
  osc.frequency.setValueAtTime(opts.f, t0);
  if (opts.f2) {
    if (opts.lin) osc.frequency.linearRampToValueAtTime(opts.f2, t0 + opts.d);
    else osc.frequency.exponentialRampToValueAtTime(opts.f2, t0 + opts.d);
  }
  const vol = opts.v == null ? 0.25 : opts.v;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.d);
  osc.connect(g);
  g.connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + opts.d + 0.05);
}

export function playSound(type) {
  if (!enabled) return;
  const c = getCtx();
  if (!c) return;
  try {
    switch (type) {
      case 'buzz':
        tone(c, { type: 'square', f: 660, d: 0.12, v: 0.18 });
        tone(c, { type: 'square', f: 990, d: 0.22, v: 0.18, delay: 0.1 });
        break;
      case 'correct':
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(c, { f: f, d: 0.35, v: 0.22, delay: i * 0.09, type: 'triangle' }));
        break;
      case 'wrong':
        tone(c, { type: 'sawtooth', f: 220, f2: 110, d: 0.55, v: 0.25, lin: true });
        tone(c, { type: 'square', f: 150, f2: 90, d: 0.6, v: 0.12, lin: true, delay: 0.05 });
        break;
      case 'open':
        tone(c, { f: 380, f2: 760, d: 0.25, v: 0.18 });
        break;
      case 'question':
        tone(c, { type: 'triangle', f: 440, d: 0.18, v: 0.16 });
        tone(c, { type: 'triangle', f: 587, d: 0.3, v: 0.16, delay: 0.12 });
        break;
      case 'intro':
        [392, 523.25, 659.25, 783.99].forEach((f, i) => tone(c, { f: f, d: 0.5, v: 0.2, delay: i * 0.14, type: 'triangle' }));
        tone(c, { f: 1046.5, d: 0.9, v: 0.18, delay: 0.6, type: 'sine' });
        break;
      case 'reveal':
        tone(c, { type: 'sine', f: 200, f2: 900, d: 0.35, v: 0.15 });
        tone(c, { type: 'triangle', f: 1200, d: 0.25, v: 0.12, delay: 0.3 });
        break;
      case 'ban':
        tone(c, { type: 'square', f: 300, f2: 150, d: 0.25, v: 0.12 });
        break;
      case 'win':
        [523.25, 523.25, 523.25, 659.25, 783.99, 659.25, 783.99, 1046.5].forEach((f, i) =>
          tone(c, { f: f, d: i === 7 ? 1.2 : 0.22, v: 0.2, delay: i * 0.16, type: 'triangle' }));
        break;
      case 'dice':
        for (let i = 0; i < 6; i++) tone(c, { type: 'square', f: 180 + Math.random() * 400, d: 0.04, v: 0.12, delay: i * 0.055 });
        tone(c, { type: 'triangle', f: 520, d: 0.2, v: 0.18, delay: 0.36 });
        break;
      case 'mod':
        tone(c, { type: 'sawtooth', f: 110, f2: 880, d: 0.7, v: 0.12 });
        [880, 740, 988, 1318].forEach((f, i) => tone(c, { type: 'square', f: f, d: 0.12, v: 0.1, delay: 0.7 + i * 0.1 }));
        tone(c, { type: 'triangle', f: 1760, d: 0.6, v: 0.12, delay: 1.1 });
        break;
      case 'boom':
        tone(c, { type: 'sine', f: 140, f2: 40, d: 0.45, v: 0.14 });
        for (let i = 0; i < 5; i++) tone(c, { type: 'square', f: 1800 + Math.random() * 2400, d: 0.03, v: 0.03, delay: 0.12 + i * 0.05 + Math.random() * 0.04 });
        break;
      case 'chest':
        for (let i = 0; i < 14; i++) tone(c, { type: 'square', f: 90 + Math.random() * 80, d: 0.06, v: 0.12, delay: i * 0.17 });
        tone(c, { type: 'sine', f: 200, f2: 1200, d: 2.6, v: 0.08, lin: true });
        break;
      case 'tick':
        tone(c, { type: 'square', f: 1000, d: 0.05, v: 0.08 });
        break;
      default:
        break;
    }
  } catch (e) { /* ignore */ }
}
