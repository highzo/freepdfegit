/* freepdfegit · 本地 PDF 阅读 / 编辑
 * 阅读用 PDF.js，写入用 pdf-lib。所有处理都在浏览器里完成，文件不出本机。
 *
 * 坐标约定（整个文件都靠这个，改之前先看懂）：
 *   · 批注一律存成 PDF 用户空间坐标（左下原点、y 向上、单位 pt），
 *     靠 viewport.convertToPdfPoint / convertToViewportPoint 来回换。
 *   · PDF 用户空间永远是「没旋转」的，所以屏幕上的矩形换过去还是矩形，
 *     页面转了 90° 也不用特殊处理 —— 这是选这个坐标系的唯一理由。
 */
/* global pdfjsLib, PDFLib */

pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
const { PDFDocument, rgb, degrees, StandardFonts } = PDFLib;

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

const S = {
  sources: [],        // [{ bytes, doc, pages:[] }]
  pages: [],          // [{ id, src, index, rot, annos:[] }] 顺序即显示顺序
  scale: 1.15,
  dpr: Math.min(window.devicePixelRatio || 1, 2),
  cur: 0,
  tool: 'select',
  sel: null,          // { page, anno }
  fileName: '未命名.pdf',
  fileSize: 0,
  undo: [],
  redo: [],
  style: { color: '#e11d48', size: 16, width: 2, alpha: 1, font: 'sans' },
  hits: [],
  hitIdx: -1,
  searching: false,
  busy: 0,
};

let pid = 0;
const nid = () => `a${++pid}`;

/* ============================== 小工具 ============================== */
function toast(msg, isErr) {
  let el = $('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.toggle('err', !!isErr);
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), isErr ? 4200 : 2200);
}

function status(msg) { $('#stMsg').textContent = msg; }

function fmtBytes(n) {
  if (!n) return '';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

function hex2rgb(h, fallback) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(h || ''));
  if (!m) return fallback || { r: 0, g: 0, b: 0 };
  const v = parseInt(m[1], 16);
  return { r: ((v >> 16) & 255) / 255, g: ((v >> 8) & 255) / 255, b: (v & 255) / 255 };
}

const FONT_CSS = {
  sans: '"Microsoft YaHei","PingFang SC",-apple-system,"Segoe UI",sans-serif',
  serif: '"SimSun","Songti SC",serif',
  kai: '"KaiTi","Kaiti SC",serif',
};

/* ============================== 状态条 / 进度 ============================== */
function busy(on) {
  S.busy = Math.max(0, S.busy + (on ? 1 : -1));
  let bar = $('.busy');
  if (S.busy && !bar) {
    bar = document.createElement('div');
    bar.className = 'busy';
    document.body.appendChild(bar);
  } else if (!S.busy && bar) {
    bar.remove();
  }
}

/* ============================== 打开文件 ============================== */
async function openFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    toast('只支持 PDF 文件', true);
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  await openBytes(bytes, file.name);
}

/* 打开一份已经在内存里的 PDF。file 打开、拖拽、以及 ?open=xxx 都走这里 */
async function openBytes(bytes, name, password) {
  busy(true);
  status('正在打开…');
  try {
    const load = (pw) => pdfjsLib.getDocument({
      data: bytes.slice(),
      password: pw || '',
      cMapUrl: 'vendor/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'vendor/standard_fonts/',
    }).promise;

    let doc;
    try {
      doc = await load(password);
    } catch (e1) {
      const needPw = /password/i.test(String(e1 && e1.name)) || /password/i.test(String(e1 && e1.message));
      if (!needPw) throw e1;
      // 加密文档：问一次口令，对了就继续
      const pw = window.FPE && window.FPE.prompt
        ? await FPE.prompt(`《${String(name || '这个文件').replace(/\.pdf$/i, '')}》有打开口令`, '', '需要密码')
        : window.prompt('这个 PDF 需要密码：');
      if (!pw) throw new Error('已取消（没有输入口令）');
      doc = await load(pw);
      window.toast('口令正确，已打开');
    }

    S.sources = [{ bytes, doc }];
    S.pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      S.pages.push({ id: nid(), src: 0, index: i - 1, rot: 0, annos: [], edits: [] });
    }
    S.fileName = String(name || '未命名.pdf').replace(/\.pdf$/i, '') + '.pdf';
    S.fileSize = bytes.byteLength;
    S.cur = 0;
    S.sel = null;
    S.undo = []; S.redo = [];
    $('#drop').classList.add('hide');
    await rebuild();
    status(`已打开 ${S.fileName} · ${S.pages.length} 页`);
    renderDocInfo();
    if (window.FPE && window.FPE.ui) window.FPE.ui.showDoc();
  } catch (e) {
    console.error(e);
    const msg = /password/i.test(String(e && e.message))
      ? '口令不对，打不开'
      : `打不开：${e && e.message ? e.message : e}`;
    toast(msg, true);
    status('打开失败');
  } finally {
    busy(false);
  }
}

/* ============================== 构建页面 DOM ============================== */
async function rebuild() {
  const host = $('#pages');
  host.innerHTML = '';
  $('#thumbCount').textContent = S.pages.length;
  for (let i = 0; i < S.pages.length; i++) {
    host.appendChild(await makePageEl(S.pages[i], i));
  }
  await rebuildThumbs();
  updatePageLabel();
  bindObserver();
  if (S.pages.length) scrollToPage(S.cur, false);
}

async function makePageEl(pg, i) {
  const wrap = document.createElement('div');
  wrap.className = 'page-wrap mode-' + S.tool;
  wrap.dataset.id = pg.id;
  wrap.dataset.idx = i;
  const src = S.sources[pg.src];
  const page = await src.doc.getPage(pg.index + 1);
  const vp = page.getViewport({ scale: S.scale, rotation: normRot(page.rotate + pg.rot) });
  wrap.style.width = vp.width + 'px';
  wrap.style.height = vp.height + 'px';

  const ph = document.createElement('div');
  ph.className = 'ph';
  ph.style.width = vp.width + 'px';
  ph.style.height = vp.height + 'px';
  ph.textContent = `第 ${i + 1} 页`;
  wrap.appendChild(ph);
  wrap._vp = vp;
  wrap._page = page;
  wrap._rendered = false;
  attachPageEvents(wrap);
  wrap._bound = true;
  return wrap;
}

function normRot(d) { return ((Math.round(d / 90) * 90) % 360 + 360) % 360; }

/* 只在看得见的页上渲染，200 页的文档也不会一次吃掉几个 G */
let io = null;
function bindObserver() {
  if (io) io.disconnect();
  io = new IntersectionObserver((ents) => {
    for (const e of ents) {
      if (e.isIntersecting) {
        renderPageEl(e.target);
        e.target.dataset.near = '1';
      }
    }
  }, { root: $('#stage'), rootMargin: '600px 0px' });
  $$('.page-wrap').forEach((w) => io.observe(w));
}

async function renderPageEl(wrap) {
  if (wrap._rendering || wrap._rendered) return;
  wrap._rendering = true;
  try {
    const page = wrap._page || (await S.sources[S.pages.find((p) => p.id === wrap.dataset.id).src]
      .doc.getPage(S.pages.find((p) => p.id === wrap.dataset.id).index + 1));
    const pg = pageById(wrap.dataset.id);
    const vp = page.getViewport({ scale: S.scale, rotation: normRot(page.rotate + pg.rot) });
    const canvas = document.createElement('canvas');
    canvas.className = 'page-canvas';
    canvas.width = Math.floor(vp.width * S.dpr);
    canvas.height = Math.floor(vp.height * S.dpr);
    canvas.style.width = vp.width + 'px';
    canvas.style.height = vp.height + 'px';
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    await page.render({ canvasContext: ctx, viewport: vp, background: '#fff' }).promise;

    const old = wrap.querySelector('.page-canvas');
    if (old) old.remove();
    const ph = wrap.querySelector('.ph');
    if (ph) ph.remove();
    wrap.insertBefore(canvas, wrap.firstChild);
    wrap.style.width = vp.width + 'px';
    wrap.style.height = vp.height + 'px';
    wrap._vp = vp;
    wrap._page = page;
    wrap._rendered = true;

    buildTextLayer(wrap, page, vp);
    buildAnnoLayer(wrap, pg, vp);
  } catch (e) {
    console.error('render', e);
  } finally {
    wrap._rendering = false;
  }
}

function pageById(id) { return S.pages.find((p) => p.id === id); }

/* ============================== 文本层（可选文字 / 搜索高亮） ============================== */
async function buildTextLayer(wrap, page, vp) {
  let layer = wrap.querySelector('.textLayer');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'textLayer';
    wrap.appendChild(layer);
  }
  layer.innerHTML = '';
  layer.style.width = vp.width + 'px';
  layer.style.height = vp.height + 'px';
  let tc;
  try { tc = await page.getTextContent(); } catch (_) { return; }
  const frag = document.createDocumentFragment();
  for (const item of tc.items) {
    if (!item.str) continue;
    const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
    const fh = Math.hypot(tx[2], tx[3]) || 1;
    const ang = Math.atan2(tx[1], tx[0]);
    const sp = document.createElement('span');
    sp.textContent = item.str;
    sp.style.left = tx[4] + 'px';
    sp.style.top = (tx[5] - fh) + 'px';
    sp.style.fontSize = fh + 'px';
    sp.style.fontFamily = FONT_CSS.sans;
    sp.dataset.w = (item.width * vp.scale).toFixed(2);
    if (ang) sp.style.transform = `rotate(${ang}rad)`;
    frag.appendChild(sp);
  }
  layer.appendChild(frag);

  // 横向对齐：PDF 里每段文字的宽度是给定的，字体渲染宽度一般对不上，
  // 量一次再给 scaleX，长句才不会越走越偏。
  requestAnimationFrame(() => {
    layer.querySelectorAll('span').forEach((sp) => {
      const want = parseFloat(sp.dataset.w || 0);
      if (!want) return;
      const got = sp.getBoundingClientRect().width;
      if (got > 1 && Math.abs(got - want) > 0.6) {
        const hasRot = /rotate/.test(sp.style.transform);
        const k = Math.max(0.35, Math.min(3, want / got));
        sp.style.transform = (hasRot ? sp.style.transform + ' ' : '') + `scaleX(${k.toFixed(3)})`;
      }
    });
    if (S.hits.length) paintHits(layer);
  });
}

/* ============================== 批注层 ============================== */
function buildAnnoLayer(wrap, pg, vp) {
  let layer = wrap.querySelector('.anno-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'anno-layer';
    wrap.appendChild(layer);
  }
  layer.innerHTML = '';
  layer.style.cssText = 'position:absolute;inset:0;pointer-events:none';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', vp.width);
  svg.setAttribute('height', vp.height);
  svg.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:visible';
  layer.appendChild(svg);

  // 画笔 / 测量线用 SVG：一条笔迹几百个点，用 DOM 元素堆会卡
  for (const a of pg.annos) {
    if (a.type === 'pen') {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', penPath(a, vp));
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', a.color);
      path.setAttribute('stroke-width', String(a.width * vp.scale));
      path.setAttribute('stroke-opacity', String(a.alpha));
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(path);
    } else if (a.type === 'measure' && a.pts && a.pts.length >= 2) {
      const p1 = vp.convertToViewportPoint(a.pts[0][0], a.pts[0][1]);
      const p2 = vp.convertToViewportPoint(a.pts[1][0], a.pts[1][1]);
      const ln = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      ln.setAttribute('x1', p1[0]); ln.setAttribute('y1', p1[1]);
      ln.setAttribute('x2', p2[0]); ln.setAttribute('y2', p2[1]);
      ln.setAttribute('stroke', a.color || '#0ea5e9');
      ln.setAttribute('stroke-width', '1.6');
      ln.setAttribute('stroke-dasharray', '6 4');
      svg.appendChild(ln);
      const tx = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      tx.setAttribute('x', (p1[0] + p2[0]) / 2 + 6);
      tx.setAttribute('y', (p1[1] + p2[1]) / 2 - 4);
      tx.setAttribute('fill', a.color || '#0ea5e9');
      tx.setAttribute('font-size', '12');
      tx.setAttribute('font-family', 'Consolas,monospace');
      tx.textContent = a.label || '';
      svg.appendChild(tx);
    }
  }

  for (const a of pg.annos) {
    if (a.type === 'pen') continue;
    layer.appendChild(annoEl(a, pg, vp));
  }
  layer._svg = svg;
}

function penPath(a, vp) {
  if (!a.pts || !a.pts.length) return '';
  const pt = (xy) => vp.convertToViewportPoint(xy[0], xy[1]);
  let d = '';
  a.pts.forEach((p, i) => {
    const v = pt(p);
    d += (i ? 'L' : 'M') + v[0].toFixed(1) + ' ' + v[1].toFixed(1);
  });
  return d;
}

function annoRect(a, vp) {
  const p1 = vp.convertToViewportPoint(a.x, a.y);
  const p2 = vp.convertToViewportPoint(a.x + a.w, a.y + a.h);
  const x = Math.min(p1[0], p2[0]);
  const y = Math.min(p1[1], p2[1]);
  return { x, y, w: Math.abs(p2[0] - p1[0]), h: Math.abs(p2[1] - p1[1]) };
}

function annoEl(a, pg, vp) {
  const el = document.createElement('div');
  el.className = 'anno-obj anno-' + a.type;
  el.dataset.anno = a.id;
  el.style.position = 'absolute';
  el.style.pointerEvents = 'auto';

  if (a.type === 'text') {
    const p = vp.convertToViewportPoint(a.x, a.y);
    const rot = normRot((vp.rotate || 0));
    el.style.left = p[0] + 'px';
    el.style.top = p[1] + 'px';
    el.style.transformOrigin = '0 100%';
    if (rot) el.style.transform = `rotate(${rot}deg)`;
    el.style.pointerEvents = 'auto';
    const t = document.createElement('div');
    t.className = 'txt';
    t.textContent = a.text || ' ';
    t.style.font = `${a.size * S.scale}px/${1.2} ${FONT_CSS[a.font] || FONT_CSS.sans}`;
    t.style.color = a.color;
    t.style.opacity = String(a.alpha);
    t.style.whiteSpace = 'pre';
    el.appendChild(t);
    el._text = t;
  } else {
    const r = annoRect(a, vp);
    el.style.left = r.x + 'px';
    el.style.top = r.y + 'px';
    el.style.width = Math.max(2, r.w) + 'px';
    el.style.height = Math.max(2, r.h) + 'px';
    if (a.type === 'rect') {
      el.style.border = a.filled ? 'none' : `${a.width * S.scale}px solid ${a.color}`;
      el.style.background = a.filled ? hexA(a.color, a.alpha) : 'transparent';
    } else if (a.type === 'highlight') {
      el.style.background = hexA(a.color, 0.32 * a.alpha);
      el.style.mixBlendMode = 'multiply';
    } else if (a.type === 'image') {
      const img = document.createElement('img');
      img.src = a.dataUrl;
      img.style.opacity = String(a.alpha);
      el.appendChild(img);
    } else if (a.type === 'stamp') {
      el.style.border = `${Math.max(1.5, a.width * S.scale)}px solid ${a.color}`;
      el.style.borderRadius = '4px';
      el.style.color = a.color;
      el.style.opacity = String(a.alpha ?? 0.9);
      el.style.transform = `rotate(${a.rot || -12}deg)`;
      el.style.display = 'flex';
      el.style.alignItems = 'center';
      el.style.justifyContent = 'center';
      el.style.font = `700 ${a.size * S.scale}px/1 ${FONT_CSS.sans}`;
      el.style.letterSpacing = '0.18em';
      el.textContent = a.text;
    } else if (a.type === 'field') {
      el.style.border = `1.5px dashed ${a.color}`;
      el.style.background = 'rgba(37,99,235,.05)';
      el.style.color = a.color || '#2563eb';
      el.style.font = `600 ${11 * S.scale}px/1 ${FONT_CSS.sans}`;
      el.style.padding = '2px 4px';
      el.textContent = a.label || '填写处';
    } else if (a.type === 'link') {
      el.style.border = `1.5px dashed ${a.color}`;
      el.style.background = 'rgba(37,99,235,.06)';
      el.title = a.uri;
    } else if (a.type === 'measure') {
      el.style.pointerEvents = 'none';
    }
  }

  if (S.sel && S.sel.anno.id === a.id) {
    el.classList.add('sel');
    if (a.type !== 'text') {
      for (const k of ['nw', 'ne', 'sw', 'se']) {
        const h = document.createElement('div');
        h.className = 'h ' + k;
        h.dataset.handle = k;
        el.appendChild(h);
      }
    }
  }

  el.addEventListener('pointerdown', (ev) => onAnnoDown(ev, el, a, pg, vp));
  el.addEventListener('dblclick', (ev) => {
    if (a.type === 'text') { ev.stopPropagation(); editText(a, pg, vp); }
  });
  return el;
}

function hexA(hex, alpha) {
  const c = hex2rgb(hex);
  return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${alpha})`;
}

/* ============================== 批注交互 ============================== */
function pushUndo() {
  S.undo.push(JSON.stringify(S.pages));
  if (S.undo.length > 50) S.undo.shift();
  S.redo = [];
  updateUndoBtns();
}
function updateUndoBtns() {
  $('#btnUndo').disabled = !S.undo.length;
  $('#btnRedo').disabled = !S.redo.length;
}

function undo() {
  if (!S.undo.length) return;
  S.redo.push(JSON.stringify(S.pages));
  S.pages = JSON.parse(S.undo.pop());
  S.sel = null;
  updateUndoBtns();
  rebuild().then(() => status('已撤销'));
}
function redo() {
  if (!S.redo.length) return;
  S.undo.push(JSON.stringify(S.pages));
  S.pages = JSON.parse(S.redo.pop());
  S.sel = null;
  updateUndoBtns();
  rebuild().then(() => status('已重做'));
}

function selectAnno(a, pg) {
  S.sel = a ? { anno: a, page: pg } : null;
  refreshAnnoLayers();
  renderSelInfo();
}

function refreshAnnoLayers() {
  for (const wrap of $$('.page-wrap')) {
    const pg = pageById(wrap.dataset.id);
    if (!pg || !wrap._vp) continue;
    buildAnnoLayer(wrap, pg, wrap._vp);
  }
}

let drag = null;

function onAnnoDown(ev, el, a, pg, vp) {
  if (S.tool !== 'select') return;
  ev.stopPropagation();
  ev.preventDefault();
  selectAnno(a, pg);
  const p0 = vp.convertToPdfPoint(ev.clientX - offsetX(el), ev.clientY - offsetY(el));
  const handle = ev.target.dataset && ev.target.dataset.handle;
  drag = {
    a, pg, vp, el,
    sx: ev.clientX, sy: ev.clientY,
    handle: handle || null,
    start: JSON.parse(JSON.stringify(a)),
    p0,
    moved: false,
  };
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragUp, { once: true });
}

let pushed = false;
function pushUndoOnce() {
  if (pushed) return;
  pushed = true;
  S.undo.push(JSON.stringify(S.pages));
  if (S.undo.length > 50) S.undo.shift();
  S.redo = [];
  updateUndoBtns();
}

function onDragMove(ev) {
  if (!drag) return;
  const { a, vp } = drag;
  const dx = ev.clientX - drag.sx;
  const dy = ev.clientY - drag.sy;
  if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 2) return;
  if (!drag.moved) { drag.moved = true; pushUndoOnce(); }

  const base = vp.convertToPdfPoint(vp.convertToViewportPoint(drag.start.x, drag.start.y)[0] + dx,
    vp.convertToViewportPoint(drag.start.x, drag.start.y)[1] + dy);
  const s = drag.start;

  if (drag.handle) {
    // 拉动四角：按对角固定，改另一边
    const fx = drag.handle.includes('e') ? 1 : -1;
    const fy = drag.handle.includes('n') ? 1 : -1;
    let nx = s.x, ny = s.y, nw = s.w, nh = s.h;
    if (fx > 0) nw = Math.max(4, base[0] - s.x);
    else { const right = s.x + s.w; nx = Math.min(base[0], right - 4); nw = right - nx; }
    if (fy > 0) nh = Math.max(4, base[1] - s.y);
    else { const top = s.y + s.h; ny = Math.min(base[1], top - 4); nh = top - ny; }
    a.x = nx; a.y = ny; a.w = nw; a.h = nh;
  } else {
    const ow = s.w || 0, oh = s.h || 0;
    a.x = base[0]; a.y = base[1];
    if (ow) { a.w = ow; a.h = oh; }
  }
  redrawPage(drag.pg, vp);
  if (a.type === 'text') { selectAnno(a, drag.pg); }
}

function onDragUp() {
  window.removeEventListener('pointermove', onDragMove);
  if (drag && drag.moved) status('已移动批注');
  drag = null;
  pushed = false;
  refreshAnnoLayers();
  renderSelInfo();
}

function offsetX(el) { return el.parentElement.getBoundingClientRect().left; }
function offsetY(el) { return el.parentElement.getBoundingClientRect().top; }

function redrawPage(pg, vp) {
  const wrap = $$('.page-wrap').find((w) => w.dataset.id === pg.id);
  if (wrap && wrap._vp) buildAnnoLayer(wrap, pg, wrap._vp);
}

/* ============================== 在页面上画新批注 ============================== */
let draw = null;

function stagePoint(ev) {
  const wrap = ev.currentTarget;
  const vp = wrap._vp;
  const r = wrap.getBoundingClientRect();
  return {
    wrap, vp,
    vx: ev.clientX - r.left,
    vy: ev.clientY - r.top,
    pg: pageById(wrap.dataset.id),
  };
}

function attachPageEvents(wrap) {
  wrap.addEventListener('pointerdown', (ev) => {
    if (S.tool === 'select') {
      if (ev.target.closest && ev.target.closest('.anno-obj')) return;
      selectAnno(null);
      return;
    }
    if (!wrap._vp) return;
    const pt = stagePoint(ev);
    if (S.tool === 'text') {
      // 必须挡掉默认行为：不挡的话浏览器会顺手把焦点挪走、还会起一个文字选区，
      // 刚弹出的输入框当场失焦，等于点了没反应。
      ev.preventDefault();
      const pdf = pt.vp.convertToPdfPoint(pt.vx, pt.vy);
      const a = {
        id: nid(), type: 'text',
        x: pdf[0], y: pdf[1] - S.style.size * 0.8,
        size: S.style.size, color: S.style.color, font: S.style.font,
        alpha: 1, text: '',
      };
      pushUndo();
      pt.pg.annos.push(a);
      selectAnno(a, pt.pg);
      editText(a, pt.pg, pt.vp);
      return;
    }
    if (S.tool === 'image') return;          // 图片走「选文件 → 点位置」
    ev.preventDefault();
    const pdf = pt.vp.convertToPdfPoint(pt.vx, pt.vy);
    const a = {
      id: nid(), type: S.tool,
      x: pdf[0], y: pdf[1], w: 0, h: 0,
      color: S.style.color, width: S.style.width, alpha: S.style.alpha,
      filled: false, pts: S.tool === 'pen' ? [[pdf[0], pdf[1]]] : null,
    };
    draw = { a, pg: pt.pg, vp: pt.vp, wrap, x0: pt.vx, y0: pt.vy };
    const mq = document.createElement('div');
    mq.className = 'marquee';
    wrap.appendChild(mq);
    draw.mq = mq;
    if (S.tool === 'pen') {
      mq.style.display = 'none';
      draw.a.pts = [[pdf[0], pdf[1]]];
    }
    window.addEventListener('pointermove', onDrawMove);
    window.addEventListener('pointerup', onDrawUp, { once: true });
  });
}

function onDrawMove(ev) {
  if (!draw) return;
  const r = draw.wrap.getBoundingClientRect();
  const vx = ev.clientX - r.left;
  const vy = ev.clientY - r.top;
  if (draw.a.type === 'pen') {
    const pdf = draw.vp.convertToPdfPoint(vx, vy);
    draw.a.pts.push(pdf);
    const svg = draw.wrap.querySelector('.anno-layer svg');
    if (svg) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', penPath(draw.a, draw.vp));
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', draw.a.color);
      p.setAttribute('stroke-width', String(draw.a.width * draw.vp.scale));
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(p);
    }
    return;
  }
  const left = Math.min(draw.x0, vx), top = Math.min(draw.y0, vy);
  draw.mq.style.left = left + 'px';
  draw.mq.style.top = top + 'px';
  draw.mq.style.width = Math.abs(vx - draw.x0) + 'px';
  draw.mq.style.height = Math.abs(vy - draw.y0) + 'px';
}

function onDrawUp(ev) {
  window.removeEventListener('pointermove', onDrawMove);
  if (!draw) return;
  const { a, vp, wrap, pg, x0, y0 } = draw;
  const r = wrap.getBoundingClientRect();
  const vx = ev.clientX - r.left;
  const vy = ev.clientY - r.top;
  if (draw.mq) draw.mq.remove();
  draw = null;

  if (a.type === 'pen') {
    if (!a.pts || a.pts.length < 2) { toast('笔迹太短，没画上'); return; }
    // 笔迹的包围盒：移动和导出都用它
    const xs = a.pts.map((p) => p[0]);
    const ys = a.pts.map((p) => p[1]);
    a.x = Math.min(...xs); a.y = Math.min(...ys);
    a.w = Math.max(...xs) - a.x; a.h = Math.max(...ys) - a.y;
    pushUndo();
    pg.annos.push(a);
    redrawPage(pg, vp);
    return;
  }

  const q1 = vp.convertToPdfPoint(x0, y0);
  const q2 = vp.convertToPdfPoint(vx, vy);
  const x = Math.min(q1[0], q2[0]);
  const y = Math.min(q1[1], q2[1]);
  const w = Math.abs(q2[0] - q1[0]);
  const h = Math.abs(q2[1] - q1[1]);

  if (a.type === 'measure') {
    const len = Math.hypot(w, h);
    if (len < 4) { toast('太短了，再拖长一点'); return; }
    a.pts = [q1, q2];
    a.x = x; a.y = y; a.w = w; a.h = h;
    a.color = '#0ea5e9';
    a.label = `${len.toFixed(1)} pt · ${(len * 0.3528).toFixed(1)} mm`;
    if (ev.shiftKey) {
      a.area = true;
      a.label = `${(w * h).toFixed(0)} pt² · ${(w * h * 0.3528 * 0.3528 / 100).toFixed(1)} cm²`;
    }
    pushUndo();
    pg.annos.push(a);
    if (a.area) { redrawPage(pg, vp); } else { redrawPage(pg, vp); }
    toast(a.label + '（按住 Shift 拖是量面积）');
    return;
  }

  if (w < 3 || h < 3) { toast('框太小，没画上'); return; }
  a.x = x; a.y = y; a.w = w; a.h = h;
  if (a.type === 'link') {
    const uri = window.pendingLink || 'https://';
    a.uri = uri;
    a.color = '#2563eb';
    a.width = 1;
    pushUndo();
    pg.annos.push(a);
    redrawPage(pg, vp);
    setTool('select');
    toast('链接已放好：' + uri);
    return;
  }
  if (a.type === 'field') {
    const label = await_fieldLabel();
    a.label = label;
    a.color = '#2563eb';
    a.width = 1;
    pushUndo();
    pg.annos.push(a);
    redrawPage(pg, vp);
    setTool('select');
    toast('填写处已放好，保存后别人就能在这个位置填');
    return;
  }
  pushUndo();
  pg.annos.push(a);
  selectAnno(a, pg);
  redrawPage(pg, vp);
}

/* 表单框的标签：不用阻塞式 prompt，先给个默认，属性面板里能改 */
function await_fieldLabel() { return '填写处'; }

/* ============================== 文字编辑浮层 ============================== */
function editText(a, pg, vp) {
  const wrap = $$('.page-wrap').find((w) => w.dataset.id === pg.id);
  if (!wrap) return;
  const old = wrap.querySelector('.text-edit');
  if (old) old.remove();
  const p = vp.convertToViewportPoint(a.x, a.y);
  const ta = document.createElement('textarea');
  ta.className = 'text-edit';
  ta.value = a.text || '';
  const rot = normRot(vp.rotate || 0);
  Object.assign(ta.style, {
    position: 'absolute',
    left: p[0] + 'px',
    top: p[1] + 'px',
    transformOrigin: '0 100%',
    transform: rot ? `rotate(${rot}deg)` : 'none',
    font: `${a.size * S.scale}px/1.25 ${FONT_CSS[a.font] || FONT_CSS.sans}`,
    color: a.color,
    background: 'rgba(255,255,255,.94)',
    border: '1.5px solid #2563eb',
    borderRadius: '4px',
    padding: '2px 4px',
    minWidth: (a.size * S.scale * 3) + 'px',
    minHeight: (a.size * S.scale * 1.4) + 'px',
    outline: 'none',
    resize: 'both',
    zIndex: 20,
    boxShadow: '0 6px 20px rgba(16,24,40,.18)',
  });
  wrap.appendChild(ta);
  // 下一帧再聚焦：当前还在 pointerdown 的调用栈里，立刻 focus 会被后续的
  // mouseup / 默认行为抢走焦点。
  setTimeout(() => { ta.focus(); ta.select(); }, 0);

  const commit = () => {
    const v = ta.value;
    ta.remove();
    if (!v.trim()) {
      pg.annos = pg.annos.filter((x) => x.id !== a.id);
      selectAnno(null);
    } else {
      a.text = v;
      // 空内容时不算一次撤销（新建文字没写就直接放弃）
      if (!S.undo.length || !S.undo[S.undo.length - 1].includes(a.id)) pushUndo();
    }
    redrawPage(pg, vp);
    renderSelInfo();
  };
  ta.addEventListener('blur', commit);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { ta.value = ''; ta.blur(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ta.blur();
  });
}

/* ============================== 选中对象属性 ============================== */
function renderSelInfo() {
  const box = $('#selInfo');
  if (!S.sel) {
    box.textContent = '未选中对象。点一下页面上加的东西就能选中它。';
    return;
  }
  const a = S.sel.anno;
  const names = { text: '文字', rect: '矩形', highlight: '高亮', pen: '笔迹', image: '图片' };
  const dims = a.type === 'text'
    ? `字号 ${a.size}pt`
    : `${Math.round(a.w)} × ${Math.round(a.h)} pt`;
  box.innerHTML = `<b>${names[a.type] || a.type}</b> · ${dims}<br>
    <span style="opacity:.75">拖动可移动${a.type !== 'text' && a.type !== 'pen' ? '，拖四角改大小' : ''}；按 Delete 删除</span>`;
  $('#pColor').value = a.color || S.style.color;
  if (a.type === 'text') {
    $('#pSize').value = a.size;
    $('#pSizeV').textContent = a.size;
  }
  if (typeof a.width === 'number') {
    $('#pWidth').value = a.width;
    $('#pWidthV').textContent = a.width;
  }
}

function applyStyleToSel(patch) {
  if (!S.sel) return;
  const a = S.sel.anno;
  Object.assign(a, patch);
  const pg = S.sel.page;
  const wrap = $$('.page-wrap').find((w) => w.dataset.id === pg.id);
  if (wrap && wrap._vp) buildAnnoLayer(wrap, pg, wrap._vp);
}

/* ============================== 缩略图 ============================== */
async function rebuildThumbs() {
  const host = $('#thumbs');
  host.innerHTML = '';
  for (let i = 0; i < S.pages.length; i++) {
    const pg = S.pages[i];
    const d = document.createElement('div');
    d.className = 'thumb' + (i === S.cur ? ' active' : '');
    d.draggable = true;
    d.dataset.idx = i;
    d.dataset.id = pg.id;

    const c = document.createElement('canvas');
    d.appendChild(c);
    const n = document.createElement('span');
    n.className = 'tn';
    n.textContent = i + 1;
    d.appendChild(n);
    if (pg.rot) {
      const b = document.createElement('span');
      b.className = 'tbadge';
      b.textContent = pg.rot + '°';
      d.appendChild(b);
    }
    d.onclick = () => { S.cur = i; scrollToPage(i, true); markCurrent(); };
    d.addEventListener('dragstart', (e) => {
      d.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(i));
    });
    d.addEventListener('dragend', () => {
      d.classList.remove('dragging');
      $$('.thumb').forEach((t) => t.classList.remove('dropbefore', 'dropafter'));
    });
    d.addEventListener('dragover', (e) => {
      e.preventDefault();
      const r = d.getBoundingClientRect();
      const before = e.clientY < r.top + r.height / 2;
      d.classList.toggle('dropbefore', before);
      d.classList.toggle('dropafter', !before);
    });
    d.addEventListener('dragleave', () => d.classList.remove('dropbefore', 'dropafter'));
    d.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
      const r = d.getBoundingClientRect();
      const before = e.clientY < r.top + r.height / 2;
      let to = i + (before ? 0 : 1);
      if (from < to) to -= 1;
      movePage(from, to);
    });
    host.appendChild(d);
    drawThumb(pg, c).catch(() => {});
  }
}

async function drawThumb(pg, canvas) {
  const src = S.sources[pg.src];
  const page = await src.doc.getPage(pg.index + 1);
  const rot = normRot(page.rotate + pg.rot);
  const base = page.getViewport({ scale: 1, rotation: rot });
  const sc = 124 / base.width;
  const vp = page.getViewport({ scale: sc, rotation: rot });   // 缩略图专用视口
  canvas.width = Math.floor(vp.width * S.dpr);
  canvas.height = Math.floor(vp.height * S.dpr);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  await page.render({ canvasContext: ctx, viewport: vp, background: '#fff' }).promise;
}

async function redrawThumb(i) {
  const d = $$('.thumb')[i];
  if (!d) return;
  const c = d.querySelector('canvas');
  if (c) await drawThumb(S.pages[i], c);
  let b = d.querySelector('.tbadge');
  const pg = S.pages[i];
  if (pg.rot && !b) {
    b = document.createElement('span');
    b.className = 'tbadge';
    d.appendChild(b);
  }
  if (b) {
    b.textContent = pg.rot + '°';
    if (!pg.rot) b.remove();
  }
  const n = d.querySelector('.tn');
  if (n) n.textContent = i + 1;
}

/* ============================== 页面操作 ============================== */
function movePage(from, to) {
  if (to < 0 || to >= S.pages.length || from === to) return;
  pushUndo();
  const [p] = S.pages.splice(from, 1);
  S.pages.splice(to, 0, p);
  S.cur = to;
  rebuild().then(() => status(`第 ${from + 1} 页移到第 ${to + 1} 页`));
}

async function deletePage(i) {
  if (S.pages.length <= 1) { toast('至少得留一页', true); return; }
  pushUndo();
  S.pages.splice(i, 1);
  S.cur = Math.max(0, Math.min(S.cur, S.pages.length - 1));
  await rebuild();
  status('已删除一页（Ctrl+Z 可以撤回）');
}

async function rotatePage(i, d) {
  const pg = S.pages[i];
  if (!pg) return;
  pushUndo();
  pg.rot = normRot(pg.rot + d);
  await rebuild();
  scrollToPage(i, false);
  status(`第 ${i + 1} 页旋转到 ${pg.rot}°`);
}

async function insertBlank(afterIdx) {
  pushUndo();
  // 空白页得有个真实页面来源：现场造一份一页的 PDF，当成第 N 个源
  const doc = await PDFDocument.create();
  const m = S.pages[afterIdx] ? await currentSize(S.pages[afterIdx]) : [595.28, 841.89];
  doc.addPage([m[0], m[1]]);
  const bytes = await doc.save();
  const jsdoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  S.sources.push({ bytes, doc: jsdoc });
  S.pages.splice(afterIdx + 1, 0, {
    id: nid(), src: S.sources.length - 1, index: 0, rot: 0, annos: [], edits: [],
  });
  S.cur = afterIdx + 1;
  await rebuild();
  scrollToPage(S.cur, true);
  status('已插入空白页');
}

async function currentSize(pg) {
  const src = S.sources[pg.src];
  const p = await src.doc.getPage(pg.index + 1);
  const v = p.view;
  return [v[2] - v[0], v[3] - v[1]];
}

async function mergeFile(file) {
  if (!file) return;
  busy(true);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfjsLib.getDocument({
      data: bytes.slice(),
      cMapUrl: 'vendor/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'vendor/standard_fonts/',
    }).promise;
    pushUndo();
    S.sources.push({ bytes, doc });
    const si = S.sources.length - 1;
    for (let i = 1; i <= doc.numPages; i++) {
      S.pages.push({ id: nid(), src: si, index: i - 1, rot: 0, annos: [], edits: [] });
    }
    $('#drop').classList.add('hide');
    await rebuild();
    toast(`已追加 ${doc.numPages} 页`);
  } catch (e) {
    toast('合并失败：' + e.message, true);
  } finally {
    busy(false);
  }
}

/* ============================== 滚动 / 当前页 ============================== */
function scrollToPage(i, smooth) {
  const w = $$('.page-wrap')[i];
  if (!w) return;
  const stage = $('#stage');
  const top = w.offsetTop - 16;
  stage.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
  S.cur = i;
  markCurrent();
}

function markCurrent() {
  $$('.page-wrap').forEach((w, i) => w.classList.toggle('current', i === S.cur));
  $$('.thumb').forEach((t, i) => t.classList.toggle('active', i === S.cur));
  updatePageLabel();
  const t = $$('.thumb')[S.cur];
  if (t) t.scrollIntoView({ block: 'nearest' });
}

function updatePageLabel() {
  $('#stPage').textContent = S.pages.length ? `${S.cur + 1} / ${S.pages.length}` : '— / —';
}

$('#stage').addEventListener('scroll', () => {
  const wraps = $$('.page-wrap');
  if (!wraps.length) return;
  const stage = $('#stage');
  const mid = stage.scrollTop + stage.clientHeight * 0.35;
  let best = 0;
  for (let i = 0; i < wraps.length; i++) {
    if (wraps[i].offsetTop <= mid) best = i; else break;
  }
  if (best !== S.cur) {
    S.cur = best;
    $$('.page-wrap').forEach((w, i) => w.classList.toggle('current', i === S.cur));
    $$('.thumb').forEach((t, i) => t.classList.toggle('active', i === S.cur));
    updatePageLabel();
  }
});

/* ============================== 缩放 ============================== */
async function setScale(s, anchor) {
  S.scale = Math.max(0.25, Math.min(4, s));
  $('#zoomLabel').textContent = Math.round(S.scale * 100) + '%';
  await rebuild();
  if (anchor != null) scrollToPage(anchor, false);
}

/* ============================== 搜索 ============================== */
async function doSearch(q) {
  S.hits = [];
  S.hitIdx = -1;
  $$('.textLayer span.hit').forEach((s) => s.classList.remove('hit', 'on'));
  $('#searchCount').textContent = '';
  if (!q) return;
  const lower = q.toLowerCase();
  for (const wrap of $$('.page-wrap')) {
    const spans = wrap.querySelectorAll('.textLayer span');
    for (const sp of spans) {
      if (sp.textContent.toLowerCase().includes(lower)) {
        S.hits.push({ pageId: wrap.dataset.id, span: sp });
      }
    }
  }
  if (!S.hits.length) {
    $('#searchCount').textContent = '无结果';
    return;
  }
  for (const h of S.hits) h.span.classList.add('hit');
  S.hitIdx = 0;
  focusHit(0);
  $('#searchCount').textContent = `1 / ${S.hits.length}`;
}

function paintHits(layer) {
  const q = $('#searchInput').value.trim().toLowerCase();
  if (!q) return;
  layer.querySelectorAll('span').forEach((sp) => {
    if (sp.textContent.toLowerCase().includes(q)) sp.classList.add('hit');
  });
}

function focusHit(i) {
  if (!S.hits.length) return;
  S.hitIdx = (i + S.hits.length) % S.hits.length;
  const h = S.hits[S.hitIdx];
  $$('.textLayer span.on').forEach((s) => s.classList.remove('on'));
  h.span.classList.add('on');
  h.span.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const idx = S.pages.findIndex((p) => p.id === h.pageId);
  if (idx >= 0) { S.cur = idx; markCurrent(); }
  $('#searchCount').textContent = `${S.hitIdx + 1} / ${S.hits.length}`;
}

/* ============================== 导出 ============================== */
async function buildPdf(subset) {
  const list = subset || S.pages;
  if (!list.length) throw new Error('没有页面可以导出');
  const out = await PDFDocument.create();
  const libDocs = new Map();
  for (const p of list) {
    let lib = libDocs.get(p.src);
    if (!lib) {
      lib = await PDFDocument.load(S.sources[p.src].bytes, { ignoreEncryption: true });
      libDocs.set(p.src, lib);
    }
    const [copied] = await out.copyPages(lib, [p.index]);
    const page = out.addPage(copied);
    const base = page.getRotation().angle || 0;
    page.setRotation(degrees(normRot(base + p.rot)));
    if (p.annos && p.annos.length) await paintAnnos(page, p.annos);
    // 正文改动（就地改字）—— 一定要在批注之前？不用：改动只盖原文，批注在上层更自然
    if (p.edits && p.edits.length && window.FPE && window.FPE.content) {
      await window.FPE.content.paintEdits(page, p);
    }
    if (window.FPE && window.FPE.tools && window.FPE.tools.applyDeco) {
      await window.FPE.tools.applyDeco(page, out.getPageCount() - 1, list.length);
    }
  }
  out.setProducer('freepdfegit');
  out.setModificationDate(new Date());
  return out.save();
}

async function paintAnnos(page, annos) {
  const box = page.getCropBox();
  const ox = box.x || 0, oy = box.y || 0;
  for (const a of annos) {
    const col = hex2rgb(a.color, { r: 0, g: 0, b: 0 });
    const color = rgb(col.r, col.g, col.b);
    if (a.type === 'rect') {
      if (a.filled) {
        page.drawRectangle({
          x: a.x - ox, y: a.y - oy, width: a.w, height: a.h,
          color, opacity: a.alpha ?? 1,
        });
      } else {
        page.drawRectangle({
          x: a.x - ox, y: a.y - oy, width: a.w, height: a.h,
          borderColor: color, borderWidth: a.width, borderOpacity: a.alpha ?? 1,
          opacity: 0,
        });
      }
    } else if (a.type === 'highlight') {
      page.drawRectangle({
        x: a.x - ox, y: a.y - oy, width: a.w, height: a.h,
        color, opacity: 0.32 * (a.alpha ?? 1),
      });
    } else if (a.type === 'pen' && a.pts && a.pts.length > 1) {
      for (let i = 1; i < a.pts.length; i++) {
        page.drawLine({
          start: { x: a.pts[i - 1][0] - ox, y: a.pts[i - 1][1] - oy },
          end: { x: a.pts[i][0] - ox, y: a.pts[i][1] - oy },
          thickness: a.width, color, opacity: a.alpha ?? 1,
          lineCap: PDFLib.LineCapStyle.Round,
        });
      }
    } else if (a.type === 'text' && a.text) {
      await drawText(page, a, color, ox, oy);
    } else if (a.type === 'image' && a.dataUrl) {
      const bytes = dataUrlBytes(a.dataUrl);
      let img;
      try {
        img = /^data:image\/png/i.test(a.dataUrl)
          ? await page.doc.embedPng(bytes)
          : await page.doc.embedJpg(bytes);
      } catch (_) {
        try { img = await page.doc.embedJpg(bytes); } catch (e2) { continue; }
      }
      page.drawImage(img, {
        x: a.x - ox, y: a.y - oy, width: a.w, height: a.h, opacity: a.alpha ?? 1,
      });
    } else if (a.type === 'stamp') {
      // 图章：四条边自己算（pdf-lib 的矩形只能绕左下角转，套不住旋转的文字），
      // 边框和文字用同一个中心点 + 同一个角度，才对得上。
      const th = ((a.rot || -12) * Math.PI) / 180;
      const cos = Math.cos(th), sin = Math.sin(th);
      const cx = a.x + a.w / 2 - ox;
      const cy = a.y + a.h / 2 - oy;
      const hw = Math.max(8, a.w / 2 - a.size * 0.18);
      const hh = Math.max(6, a.h / 2 - a.size * 0.18);
      const cor = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([px, py]) =>
        [cx + px * cos - py * sin, cy + px * sin + py * cos]);
      for (let i = 0; i < 4; i++) {
        page.drawLine({
          start: { x: cor[i][0], y: cor[i][1] },
          end: { x: cor[(i + 1) % 4][0], y: cor[(i + 1) % 4][1] },
          thickness: a.width || 2,
          color,
          opacity: a.alpha ?? 0.9,
        });
      }
      await drawPlacedText(page, {
        text: a.text, size: a.size * 0.86, color: a.color,
        cx, cy, rotate: a.rot || -12, opacity: a.alpha ?? 0.9, centered: true,
      });
    } else if (a.type === 'field') {
      page.drawRectangle({
        x: a.x - ox, y: a.y - oy, width: a.w, height: a.h,
        borderColor: color, borderWidth: 1, borderOpacity: 0.9,
        color: rgb(0.96, 0.97, 1), opacity: 0.55,
      });
      await drawPlacedText(page, {
        text: a.label || '填写处', size: Math.min(10, a.h * 0.5), color: '#2563eb',
        x: a.x - ox + 4, y: a.y - oy + Math.min(10, a.h * 0.45), opacity: 0.9,
      });
    } else if (a.type === 'measure' && a.pts && a.pts.length >= 2) {
      page.drawLine({
        start: { x: a.pts[0][0] - ox, y: a.pts[0][1] - oy },
        end: { x: a.pts[1][0] - ox, y: a.pts[1][1] - oy },
        thickness: 1, color: rgb(0.05, 0.65, 0.91), dashArray: [5, 3],
      });
      if (a.label) {
        await drawPlacedText(page, {
          text: a.label, size: 8, color: '#0284c7',
          x: (a.pts[0][0] + a.pts[1][0]) / 2 - ox + 4,
          y: (a.pts[0][1] + a.pts[1][1]) / 2 - oy + 4,
        });
      }
    } else if (a.type === 'link' && a.uri) {
      try {
        const { PDFName, PDFString } = PDFLib;
        const doc = page.doc;
        const annot = doc.context.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [a.x - ox, a.y - oy, a.x - ox + a.w, a.y - oy + a.h],
          Border: [0, 0, 0],
          A: { Type: 'Action', S: 'URI', URI: PDFString.of(a.uri) },
        });
        const ref = doc.context.register(annot);
        page.node.addAnnot(ref);
      } catch (e) { console.warn('link annot failed', e.message); }
    }
  }
}

/* 画一段可以带旋转、可以居中的文字（图章/测量/表单标签用） */
async function drawPlacedText(page, o) {
  const doc = page.doc;
  const ascii = /^[\x20-\x7e]*$/.test(o.text || '');
  let font = null;
  if (!ascii && window.FPE && window.FPE.cjkFont) {
    font = await window.FPE.cjkFont(doc, 'hei');
  }
  if (!font) font = await doc.embedFont(StandardFonts.Helvetica);
  let w = 0;
  try { w = font.widthOfTextAtSize(o.text, o.size); } catch (_) { w = o.text.length * o.size * 0.6; }
  const th = ((o.rotate || 0) * Math.PI) / 180;
  let x = o.x;
  let y = o.y;
  if (o.centered) {
    // 旋转是绕文字起点转的，所以居中要把起点沿文字方向往回退半个字宽
    x = o.cx - (w / 2) * Math.cos(th);
    y = o.cy - (w / 2) * Math.sin(th) - o.size * 0.36;
  } else if (o.center) {
    x = o.x - w / 2;
  }
  try {
    page.drawText(o.text, {
      x, y, size: o.size, font,
      color: hex2rgbToRgb(o.color),
      opacity: o.opacity == null ? 1 : o.opacity,
      rotate: degrees(o.rotate || 0),
    });
  } catch (e) { console.warn('drawPlacedText skipped', e.message); }
}

function hex2rgbToRgb(h) {
  const c = hex2rgb(h, { r: 0.1, g: 0.1, b: 0.1 });
  return rgb(c.r, c.g, c.b);
}

async function drawText(page, a, color, ox, oy) {
  const ascii = /^[\x20-\x7e\r\n\t]*$/.test(a.text);
  if (ascii) {
    const font = await page.doc.embedFont(StandardFonts.Helvetica);
    const lines = a.text.split('\n');
    let yy = a.y - oy;
    for (const ln of lines) {
      page.drawText(ln, {
        x: a.x - ox, y: yy, size: a.size, font, color, opacity: a.alpha ?? 1,
      });
      yy -= a.size * 1.2;
    }
    return;
  }
  // 中文没走嵌字体：本机没有可内嵌的中文字体文件，硬塞会变成方框。
  // 直接用 3 倍像素渲染成 PNG 贴上去，肉眼和矢量没差别，还不用管字体授权。
  const c = document.createElement('canvas');
  const k = 2.6;
  const lineH = a.size * 1.2;
  const lines = a.text.split('\n');
  const tmp = document.createElement('canvas').getContext('2d');
  tmp.font = `${a.size * k}px ${FONT_CSS[a.font] || FONT_CSS.sans}`;
  const wpx = Math.max(...lines.map((l) => tmp.measureText(l).width), 8);
  c.width = Math.ceil(wpx + 4);
  c.height = Math.ceil(lineH * k * lines.length + 4);
  const ctx = c.getContext('2d');
  ctx.scale(k, k);
  ctx.font = `${a.size}px ${FONT_CSS[a.font] || FONT_CSS.sans}`;
  ctx.fillStyle = a.color;
  ctx.textBaseline = 'alphabetic';
  lines.forEach((l, i) => ctx.fillText(l, 2 / k, a.size + lineH * i));
  const png = await page.doc.embedPng(c.toDataURL('image/png'));
  page.drawImage(png, {
    x: a.x - ox - 2 / k, y: a.y - oy - a.size * 0.26,
    width: c.width / k, height: c.height / k, opacity: a.alpha ?? 1,
  });
}

function dataUrlBytes(url) {
  const b64 = url.split(',')[1];
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function b64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

async function save(asMode) {
  if (!S.pages.length) { toast('还没有打开文件', true); return; }
  busy(true);
  status('正在生成 PDF…');
  try {
    const bytes = await buildPdf();
    const name = S.fileName.replace(/\.pdf$/i, '') + '.pdf';
    let savedPath = '';

    if (asMode && window.FPE && window.FPE.saveAs) {
      const asked = await FPE.prompt('另存为（文件名）', S.fileName.replace(/\.pdf$/i, '') + '-改.pdf', '另存为');
      if (!asked) { status('已取消'); return; }
      const r = await FPE.saveAs(/\.pdf$/i.test(asked) ? asked : asked + '.pdf', bytes, 'application/pdf');
      if (r && r.path) {
        savedPath = r.path;
        S.fileName = String(asked).replace(/\.pdf$/i, '') + '.pdf';
      } else if (r && r.downloaded) {
        status('已下载到浏览器下载目录');
        toast('已下载');
        $('#stSize').textContent = `输出 ${fmtBytes(bytes.length)}`;
        return;
      } else if (r && r.canceled) {
        status('已取消');
        return;
      }
    } else {
      try {
        const r = await fetch('/api/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, data: b64(bytes) }),
        });
        const j = await r.json();
        if (j.ok) savedPath = j.path;
      } catch (_) { /* 直接双击 html 打开时没有服务，走下载 */ }

      if (!savedPath) {
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        status('已下载到浏览器下载目录');
        toast('已下载（本地服务没起，走的是浏览器下载）');
      }
    }

    if (savedPath) {
      status('已保存：' + savedPath);
      toast('已保存到 output：' + savedPath.split(/[\\/]/).pop());
    }
    S.savedBytes = bytes.length;
    $('#stSize').textContent = `输出 ${fmtBytes(bytes.length)}`;
  } catch (e) {
    console.error(e);
    toast('保存失败：' + e.message, true);
  } finally {
    busy(false);
  }
}

async function extractRange() {
  if (!S.pages.length) return;
  const ans = prompt(`提取哪些页？（共 ${S.pages.length} 页）\n例：1-3,5`, `1-${S.pages.length}`);
  if (!ans) return;
  const wanted = new Set();
  for (const part of ans.split(/[,，\s]+/).filter(Boolean)) {
    const m = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (m) {
      const a = +m[1], b = +m[2];
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) wanted.add(i - 1);
    } else if (/^\d+$/.test(part)) {
      wanted.add(+part - 1);
    }
  }
  const subset = [...wanted].sort((a, b) => a - b)
    .map((i) => S.pages[i]).filter(Boolean);
  if (!subset.length) { toast('没看懂页码范围', true); return; }
  busy(true);
  try {
    const bytes = await buildPdf(subset);
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = S.fileName.replace(/\.pdf$/i, '') + `-提取${subset.length}页.pdf`;
    a.click();
    toast(`已导出 ${subset.length} 页`);
  } catch (e) {
    toast('导出失败：' + e.message, true);
  } finally {
    busy(false);
  }
}

/* ============================== 文档信息 ============================== */
function renderDocInfo() {
  const box = $('#docInfo');
  if (!S.pages.length) { box.textContent = '还没有打开文件'; return; }
  box.innerHTML = `<b>${S.fileName}</b><br>${S.pages.length} 页 · ${fmtBytes(S.fileSize)}<br>
    <span style="opacity:.7">${S.sources.length > 1 ? S.sources.length + ' 个来源文档' : '单文档'}</span>`;
}

/* ============================== 事件绑定 ============================== */
function setTool(t) {
  S.tool = t;
  if (t !== 'image') cancelImage();
  if (t !== 'content' && document.body.classList.contains('content-mode') && window.FPE && FPE.content) {
    FPE.content.exit();
    document.querySelectorAll('.rb').forEach((b) => b.classList.toggle('on', b.dataset.act === 'edit' ? false : b.classList.contains('on')));
  }
  $$('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  $$('.page-wrap').forEach((w) => {
    w.className = w.className.replace(/mode-\w+/, '') .trim();
    w.classList.add('mode-' + t);
    const tl = w.querySelector('.textLayer');
    // 画东西的时候别让文本层把点击吃掉
    if (tl) tl.style.pointerEvents = t === 'select' ? 'auto' : 'none';
  });
  status({
    select: '选择：点中批注可拖动，Delete 删除',
    text: '文字：在页面上点一下就能输入',
    highlight: '高亮：按住拖一个框',
    rect: '矩形：按住拖一个框',
    pen: '画笔：按住拖动',
    image: '图片：先把图片选进来',
    measure: '测量：拖一条线量长度，按住 Shift 拖是量面积',
    link: '链接：在页面上拖一个能点的区域',
    field: '表单：拖一个框，别人就能在那个位置填',
  }[t] || '');
}

function bind() {
  $('#btnOpen').onclick = () => $('#fileInput').click();
  $('#btnOpen2').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = (e) => { openFile(e.target.files[0]); e.target.value = ''; };
  $('#mergeInput').onchange = (e) => { mergeFile(e.target.files[0]); e.target.value = ''; };
  $('#btnMerge').onclick = () => $('#mergeInput').click();
  $('#btnSave').onclick = () => save();
  const _sa = $('#btnSaveAs');
  if (_sa) _sa.onclick = () => save(true);
  $('#btnUndo').onclick = undo;
  $('#btnRedo').onclick = redo;

  $$('.tool').forEach((b) => {
    b.onclick = () => {
      const t = b.dataset.tool;
      setTool(t);
      if (t === 'image') $('#imgInput').click();
    };
  });

  $('#btnRotL').onclick = () => rotatePage(S.cur, -90);
  $('#btnRotR').onclick = () => rotatePage(S.cur, 90);
  $('#btnDelPage').onclick = () => deletePage(S.cur);
  $('#btnInsert').onclick = () => insertBlank(S.cur);
  $('#btnExtract').onclick = extractRange;

  const zoomStep = (d) => setScale(S.scale + d, S.cur);
  $('#btnZoomIn').onclick = () => zoomStep(0.15);
  $('#btnZoomOut').onclick = () => zoomStep(-0.15);
  $('#btnFit').onclick = () => {
    const wrap = $$('.page-wrap')[S.cur];
    const avail = $('#stage').clientWidth - 48;
    if (!wrap || !wrap._vp) return;
    const base = wrap._vp.width / S.scale;
    setScale(avail / base, S.cur);
  };
  $('#btnActual').onclick = () => setScale(1, S.cur);
  $('#zoomLabel').onclick = () => {
    const v = prompt('缩放百分比（25–400）', String(Math.round(S.scale * 100)));
    if (v && /^\d+$/.test(v)) setScale(+v / 100, S.cur);
  };

  let t = null;
  $('#searchInput').addEventListener('input', (e) => {
    clearTimeout(t);
    const q = e.target.value.trim();
    t = setTimeout(() => {
      if (!q) { doSearch(''); return; }
      // 还没渲染的页先滚过去把 span 造出来，否则搜不到后半本
      ensureAllTextLayers().then(() => doSearch(q));
    }, 260);
  });
  $('#searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!S.hits.length) doSearch(e.target.value.trim());
      else focusHit(S.hitIdx + (e.shiftKey ? -1 : 1));
    }
    if (e.key === 'Escape') { e.target.value = ''; doSearch(''); }
  });
  $('#btnPrevHit').onclick = () => focusHit(S.hitIdx - 1);
  $('#btnNextHit').onclick = () => focusHit(S.hitIdx + 1);

  $('#pColor').oninput = (e) => {
    S.style.color = e.target.value;
    applyStyleToSel({ color: e.target.value });
  };
  $('#pSize').oninput = (e) => {
    const v = +e.target.value;
    S.style.size = v;
    $('#pSizeV').textContent = v;
    applyStyleToSel({ size: v });
  };
  $('#pWidth').oninput = (e) => {
    const v = +e.target.value;
    S.style.width = v;
    $('#pWidthV').textContent = v;
    applyStyleToSel({ width: v });
  };
  $('#pAlpha').oninput = (e) => {
    const v = +e.target.value;
    S.style.alpha = v / 100;
    $('#pAlphaV').textContent = v;
    applyStyleToSel({ alpha: v / 100 });
  };
  $('#pFont').onchange = (e) => {
    S.style.font = e.target.value;
    applyStyleToSel({ font: e.target.value });
  };

  $('#imgInput').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const url = await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.readAsDataURL(f);
    });
    placeImage(url);
  };

  // 工具切到 image 且手里没图 → 直接弹选择框
  const _setTool = setTool;
  window.setTool = (t) => { _setTool(t); };

  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test((e.target.tagName || '')) || e.target.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); $('#fileInput').click(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(!!e.shiftKey); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#searchInput').focus(); $('#searchInput').select(); return; }
    if (typing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (S.sel) {
        e.preventDefault();
        pushUndo();
        const pg = S.sel.page;
        pg.annos = pg.annos.filter((a) => a.id !== S.sel.anno.id);
        selectAnno(null);
        redrawPage(pg, null);
        status('已删除批注');
      }
      return;
    }
    const map = { v: 'select', t: 'text', h: 'highlight', r: 'rect', p: 'pen', i: 'image', m: 'measure' };
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') { cancelImage(); selectAnno(null); setTool('select'); return; }
    if (map[k]) { setTool(map[k]); if (k === 'i') $('#imgInput').click(); }
    if (e.key === 'PageDown') scrollToPage(Math.min(S.pages.length - 1, S.cur + 1), true);
    if (e.key === 'PageUp') scrollToPage(Math.max(0, S.cur - 1), true);
  });

  // 拖文件进来
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
      dragDepth++;
      document.body.classList.add('dragover');
    }
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove('dragover');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragover');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    if (S.pages.length) mergeFile(f); else openFile(f);
  });
}

/* 把还没渲染的页的文本层先造出来，搜索才能覆盖整本 */
async function ensureAllTextLayers() {
  const todo = $$('.page-wrap').filter((w) => !w.querySelector('.textLayer span'));
  if (!todo.length) return;
  status(`正在建立搜索索引（${todo.length} 页）…`);
  let i = 0;
  for (const w of todo) {
    if (!w._rendered) await renderPageEl(w);
    else if (!w.querySelector('.textLayer span')) {
      const pg = pageById(w.dataset.id);
      const src = S.sources[pg.src];
      const page = await src.doc.getPage(pg.index + 1);
      const vp = page.getViewport({ scale: S.scale, rotation: normRot(page.rotate + pg.rot) });
      await buildTextLayer(w, page, vp);
    }
    i++;
    if (i % 3 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  status('就绪');
}

/* 点「图片」工具时先选文件，选完给个落点提示 */
let pendingImage = null;
let imgCleanup = null;

function placeImage(dataUrl) {
  pendingImage = dataUrl;
  if (imgCleanup) { imgCleanup(); imgCleanup = null; }
  const wraps = $$('.page-wrap');
  const go = (ev) => {
    const wrap = ev.currentTarget;
    if (!wrap._vp) return;
    const r = wrap.getBoundingClientRect();
    const vx = ev.clientX - r.left, vy = ev.clientY - r.top;
    const pdf = wrap._vp.convertToPdfPoint(vx, vy);
    const pg = pageById(wrap.dataset.id);
    const img = new Image();
    img.onload = () => {
      const maxW = 180;
      const k = Math.min(maxW / img.width, 1);
      const w = Math.max(12, img.width * k), h = Math.max(12, img.height * k);
      const a = {
        id: nid(), type: 'image', dataUrl, w, h,
        x: pdf[0] - w / 2, y: pdf[1] - h / 2,
        alpha: S.style.alpha, color: '#000000', width: 1,
      };
      pushUndo();
      pg.annos.push(a);
      selectAnno(a, pg);
      redrawPage(pg, wrap._vp);
      setTool('select');
      status('图片已放置，拖四角可以改大小');
    };
    img.src = dataUrl;
    cleanup();
  };
  const cleanup = () => {
    wraps.forEach((w) => w.removeEventListener('pointerdown', go));
    imgCleanup = null;
  };
  imgCleanup = cleanup;
  wraps.forEach((w) => w.addEventListener('pointerdown', go));
  status('在页面上点一下，图片就放在那里（Esc 取消）');
}

function cancelImage() {
  if (imgCleanup) { imgCleanup(); imgCleanup = null; pendingImage = null; status('就绪'); }
}

/* ============================== 启动 ============================== */
function boot() {
  bind();
  setTool('select');
  updateUndoBtns();
  $('#zoomLabel').textContent = Math.round(S.scale * 100) + '%';
  status('就绪');
  // ?open=相对路径/绝对URL —— 拖拽之外再给一条「直接打开」的路，自动化测试也用它
  const q = new URLSearchParams(location.search).get('open');
  if (q) {
    fetch(q).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.arrayBuffer();
    }).then((buf) => openBytes(new Uint8Array(buf), decodeURIComponent(q.split('/').pop())))
      .catch((e) => toast('打不开 ' + q + '：' + e.message, true));
  }
}

/* 给新加的模块（内容编辑 / 导出 / OCR / 工具箱）用的全局出口。
 * 这里必须挂到 window 上：那些模块是普通脚本，拿不到本文件的 const。 */
window.S = S;
window.nid = nid;
window.toast = toast;
window.status = status;
window.busy = busy;
window.normRot = normRot;
window.buildPdf = buildPdf;
window.openBytes = openBytes;
window.openFile = openFile;
window.mergeFile = mergeFile;
window.renderPageEl = renderPageEl;
window.selectAnno = selectAnno;
window.redrawPage = redrawPage;
window.setTool = setTool;
window.pushUndo = pushUndo;
window.undo = undo;
window.redo = redo;
window.save = save;
window.pageById = pageById;
window.deletePage = deletePage;
window.extractRange = extractRange;
window.setScale = setScale;
window.rotatePage = rotatePage;
window.insertBlank = insertBlank;
window.ensureAllTextLayers = ensureAllTextLayers;
window.markDirty = function () {
  const n = (window.FPE && window.FPE.content) ? FPE.content.editCount() : 0;
  const el = document.getElementById('stEdits');
  if (el) el.textContent = n ? `已改 ${n} 处` : '';
  renderDocInfo();
};

boot();
