/* freepdfegit · 本地服务（零依赖 Node）
 * 职责只有四件：
 *   1. 把当前目录当静态站点发出去（PDF.js / pdf-lib 都在 vendor/ 里，离线可用）
 *   2. /api/save  把导出结果写进 output/
 *   3. /api/font  把系统里的中文字体喂给网页（嵌进 PDF 用，不随包分发）
 *   4. /api/ocr   转发视觉模型做图片识字（浏览器直连会被 CORS 挡）
 * 也直接被 Electron 主进程复用，所以导出 start()。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = __dirname;
// 打包成 exe 后 __dirname 在 app.asar 里（只读），输出目录必须落到用户目录
let OUT = process.env.FPE_OUT || path.join(ROOT, 'output');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

function safeJoin(base, target) {
  const p = path.normalize(path.join(base, decodeURIComponent(target)));
  if (!p.startsWith(base)) return null;
  return p;
}

/* ---------------- 中文字体 ---------------- */
const FONT_CANDIDATES = {
  hei: ['C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/msyh.ttf', 'C:/Windows/Fonts/Deng.ttf',
        '/System/Library/Fonts/PingFang.ttc', '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc'],
  song: ['C:/Windows/Fonts/simsun.ttf', 'C:/Windows/Fonts/simsun.ttc', 'C:/Windows/Fonts/simfang.ttf',
         'C:/Windows/Fonts/simhei.ttf', '/usr/share/fonts/truetype/arphic/uming.ttc'],
};
const fontCache = {};
function loadFont(name) {
  const key = name === 'song' ? 'song' : 'hei';
  if (fontCache[key]) return fontCache[key];
  for (const f of FONT_CANDIDATES[key] || []) {
    try {
      if (fs.existsSync(f)) {
        const buf = fs.readFileSync(f);
        // .ttc 是字体集合，pdf-lib 吃不了；这种就跳过
        if (f.toLowerCase().endsWith('.ttc')) continue;
        fontCache[key] = buf;
        return buf;
      }
    } catch (_) { /* 下一个 */ }
  }
  // 兜底：任何 .ttf 都试一把
  for (const f of FONT_CANDIDATES.hei) {
    try { if (fs.existsSync(f) && !f.endsWith('.ttc')) { fontCache[key] = fs.readFileSync(f); return fontCache[key]; } } catch (_) {}
  }
  return null;
}

/* ---------------- OCR 转发 ---------------- */
function postJSON(url, body, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? require('https') : require('http');
    const payload = Buffer.from(JSON.stringify(body));
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
      }, headers || {}),
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, text });
      });
    });
    req.setTimeout(timeoutMs || 120000, () => { req.destroy(new Error('请求超时（模型排队）')); });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function doOCR(body) {
  const base = String(body.baseUrl || '').replace(/\/+$/, '');
  const key = body.key || '';
  const model = body.model || 'MiniCPM-V-4.7-35B-A3B';
  const prompt = body.prompt || '请逐行输出图片中的全部文字，保留原有换行，不要翻译、不要解释。';
  if (!base || !key) throw new Error('没有配置识别模型的 Base URL 或 Key');
  const payload = {
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: body.image } },
      ],
    }],
    max_tokens: 2048,
    temperature: 0.1,
  };
  const r = await postJSON(base + '/chat/completions', payload, { Authorization: 'Bearer ' + key }, 180000);
  let j;
  try { j = JSON.parse(r.text); } catch (_) {
    throw new Error(`模型返回了非 JSON（HTTP ${r.status}）：${String(r.text).slice(0, 200)}`);
  }
  if (j.error) throw new Error(j.error.message || JSON.stringify(j.error).slice(0, 200));
  const ch = j.choices && j.choices[0];
  const msg = ch && (ch.message || ch.delta);
  let text = msg && msg.content;
  if (Array.isArray(text)) text = text.map((p) => (typeof p === 'string' ? p : p.text || '')).join('');
  if (!text) throw new Error('模型没有返回文字');
  return String(text).trim();
}

/* ---------------- 静态 + 路由 ---------------- */
function start(opts) {
  // 注意：port 传 0 是「让系统挑」，不能用 || 兜底（0 是 falsy，会被吞成 8899）
  const port = opts && opts.port !== undefined && opts.port !== null
    ? Number(opts.port)
    : (Number(process.env.FPE_PORT) || 8899);
  if (opts && opts.outDir) OUT = opts.outDir;
  try {
    if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  } catch (e) {
    // asar 里写不进去就退到临时目录，别让整个应用起不来
    OUT = path.join(os.tmpdir(), 'freepdfegit-output');
    fs.mkdirSync(OUT, { recursive: true });
  }
  try {
    fs.accessSync(OUT, fs.constants.W_OK);
  } catch (e) {
    OUT = path.join(os.tmpdir(), 'freepdfegit-output');
    fs.mkdirSync(OUT, { recursive: true });
  }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;

    const send = (code, data, type) => {
      res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(data);
    };

    if (p === '/api/ping') return send(200, JSON.stringify({ ok: true, app: 'freepdfegit', version: '1.3.0' }), MIME['.json']);

    if (p === '/api/font') {
      const buf = loadFont(u.searchParams.get('name') || 'hei');
      if (!buf) return send(404, 'no font');
      res.writeHead(200, { 'Content-Type': 'font/ttf', 'Cache-Control': 'max-age=3600' });
      return res.end(buf);
    }

    if (p === '/api/save' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 400e6) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw);
          const name = String(j.name || 'output.pdf').replace(/[\\/:*?"<>|]/g, '_');
          let target = path.join(OUT, name);
          if (fs.existsSync(target)) {
            const ext = path.extname(name);
            const stem = name.slice(0, -ext.length);
            target = path.join(OUT, `${stem}-${Date.now().toString().slice(-6)}${ext}`);
          }
          fs.writeFileSync(target, Buffer.from(j.data, 'base64'));
          send(200, JSON.stringify({ ok: true, path: target }), MIME['.json']);
        } catch (e) {
          send(500, JSON.stringify({ ok: false, error: e.message }), MIME['.json']);
        }
      });
      return;
    }

    if (p === '/api/ocr' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 60e6) req.destroy(); });
      req.on('end', async () => {
        try {
          const j = JSON.parse(raw);
          const text = await doOCR(j);
          send(200, JSON.stringify({ ok: true, text }), MIME['.json']);
        } catch (e) {
          send(200, JSON.stringify({ ok: false, error: e.message }), MIME['.json']);
        }
      });
      return;
    }

    if (p === '/api/open-local') {
      const f = u.searchParams.get('path');
      try {
        const buf = fs.readFileSync(f);
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        return res.end(buf);
      } catch (e) { return send(404, 'not found'); }
    }

    // 静态
    if (p === '/' || p === '') {
      const idx = path.join(ROOT, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(idx));
    }
    const file = safeJoin(ROOT, p);
    if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(404, 'not found');
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });

  return new Promise((resolve, reject) => {
    const onErr = (e) => {
      // 8899 被占了就换一个随机的，别让整个应用起不来
      if (e && e.code === 'EADDRINUSE' && port !== 0) {
        server.removeListener('error', onErr);
        server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
      } else {
        reject(e);
      }
    };
    server.on('error', onErr);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', onErr);
      resolve({ server, port: server.address().port });
    });
  });
}

module.exports = { start };

if (require.main === module) {
  const args = process.argv.slice(2);
  const portArg = args.find((a) => /^--port=/.test(a));
  const port = portArg ? Number(portArg.split('=')[1]) : 8899;
  start({ port }).then(({ port: p }) => {
    const url = `http://127.0.0.1:${p}/`;
    console.log('freepdfegit 已启动：' + url);
    console.log('输出目录：' + OUT);
    if (!args.includes('--no-browser')) {
      const { exec } = require('child_process');
      const cmd = process.platform === 'win32' ? `start "" "${url}"`
        : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
      exec(cmd, () => {});
    }
  }).catch((e) => {
    console.error('启动失败：' + e.message);
    process.exit(1);
  });
}
