// Добавляет ?v=<время сборки> к app.js и style.css в index.html,
// чтобы браузеры и GitHub Pages не показывали старую версию после обновления.
const fs = require('fs');
const v = Date.now().toString(36);
const html = fs.readFileSync('index.html', 'utf8')
  .replace(/assets\/app\.js(\?v=[\w]+)?/, 'assets/app.js?v=' + v)
  .replace(/assets\/style\.css(\?v=[\w]+)?/, 'assets/style.css?v=' + v);
fs.writeFileSync('index.html', html);
console.log('version', v);
