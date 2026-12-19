/* freepdfegit · 正文内容：解析原文件文字 → 就地编辑 → 写回 PDF
 *
 * 思路（这是本项目唯一能既"改原文"又不重排整页的做法）：
 *   1. PDF.js 把每页的文字按 run 解析出来，带精确的 PDF 坐标与字号；
 *   2. 编辑时把这些 run 铺成可输入的浮层，用户改的是"那一行字"；
 *   3. 导出时在该 run 的原始位置先盖一层取色得到的底色，再用嵌入的中文字体
 *      把新文字画在同一基线上。视觉上就是原文被改掉了。
 * 局限：一段话重排（一个词变长把整段挤开）做不到，所以提供了"自动缩字号"
 * 来避免新文字压到右边的字。
 */
/* global pdfjsLib, PDFLib, FPE */
(function () {
  const FPE = window.FPE;
  const { rgb, StandardFonts } = PDFLib;

  const S = () => window.S;
  const pageById = (id) => S().pages.find((p) => p.id === id);

  /* ======================= 解析一页的文字 run ======================= */
  async function runsOf(page, vp) {
    let tc;
    try { tc = await page.getTextContent({ normalizeWhitespace: false }); } catch (_) { return []; }
    const out = [];
    let i = 0;
    for (const it of tc.items) {
      if (!it.str) continue;
      const tr = it.transform;
      const size = Math.hypot(tr[2], tr[3]) || Math.hypot(tr[0], tr[1]) || 10;
      const ang = Math.atan2(tr[1], tr[0]);
      const run = {
        i: i++,
        str: it.str,
        // 基线原点（PDF 用户空间）
        bx: tr[4], by: tr[5],
        bw: it.width || (it.str.length * size * 0.5),
        size,
        ang,
        font: /Serif|Ming|Song|Sun|Kai/i.test(it.fontName || '') ? 'serif' : 'sans',
        fontName: it.fontName || '',
        vx: 0, vy: 0, vw: 0, vh: 0,
      };
      if (vp) {
        const p = vp.convertToViewportPoint(run.bx, run.by);
        run.vx = p[0];
        run.vy = p[1];
        run.vw = run.bw * vp.scale;
        run.vh = size * vp.scale;
      }
      out.push(run);
    }
    return out;
  }

  /* 整本文本，按行归并（导出 Word / TXT / 比较用） */
  async function docText(getDoc, onProgress) {
    const pages = [];
    for (let n = 1; n <= getDoc.numPages; n++) {
      if (onProgress) onProgress(n, getDoc.numPages);
      const page = await getDoc.getPage(n);
      let tc;
      try { tc = await page.getTextContent({ normalizeWhitespace: false }); } catch (_) { tc = { items: [] }; }
      const rows = [];
      for (const it of tc.items) {
        if (!it.str) continue;
        const size = Math.hypot(it.transform[2], it.transform[3]) || 10;
        const y = it.transform[5];
        let row = rows.find((r) => Math.abs(r.y - y) < Math.max(2, size * 0.55));
        if (!row) { row = { y, size, items: [] }; rows.push(row); }
        row.items.push({ x: it.transform[4], w: it.width || 0, s: it.str, size });
      }
      rows.sort((a, b) => b.y - a.y);
      const lines = rows.map((r) => {
        r.items.sort((a, b) => a.x - b.x);
        let s = '';
        let prevEnd = null;
        for (const it of r.items) {
          if (prevEnd != null && it.x - prevEnd > r.size * 0.85) s += ' ';
          s += it.s;
          prevEnd = it.x + it.w;
        }
        return s.replace(/\s+/g, ' ').trim();
      }).filter((s) => s);
      // 段间距：行距明显大于常规的，插空行
      const out = [];
      for (let i = 0; i < lines.length; i++) {
        out.push(lines[i]);
        if (i + 1 < lines.length) {
          const gap = rows[i].y - rows[i + 1].y;
          if (gap > rows[i].size * 2.0) out.push('');
        }
      }
      pages.push(out);
    }
    return pages;
  }

  /* ======================= 取色（底色 / 字色） ======================= */
  function sampleColors(canvas, vp, run) {
    const fallback = { bg: '#ffffff', color: '#111111' };
    if (!canvas) return fallback;
    const dpr = canvas.width / (canvas.clientWidth || 1);
    const x0 = Math.round(run.vx * dpr);
    const y0 = Math.round((run.vy - run.vh) * dpr);
    const w = Math.max(2, Math.round(run.vw * dpr));
    const h = Math.max(2, Math.round(run.vh * dpr));
    let ctx;
    try { ctx = canvas.getContext('2d', { willReadFrequently: true }); } catch (_) { return fallback; }
    const pad = Math.round(2 * dpr);
    const sx = Math.max(0, x0 - pad), sy = Math.max(0, y0 - pad);
    const sw = Math.min(canvas.width - sx, w + pad * 2);
    const sh = Math.min(canvas.height - sy, h + pad * 2);
    if (sw <= 0 || sh <= 0) return fallback;
    let data;
    try { data = ctx.getImageData(sx, sy, sw, sh).data; } catch (_) { return fallback; }
    const hist = new Map();
    let darkest = null, darkSum = 999;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const key = (r >> 3) + ',' + (g >> 3) + ',' + (b >> 3);
      hist.set(key, (hist.get(key) || 0) + 1);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < darkSum) { darkSum = lum; darkest = [r, g, b]; }
    }
    let best = null, bestN = -1;
    for (const [k, n] of hist) if (n > bestN) { bestN = n; best = k.split(',').map((v) => +v * 8); }
    const hex = (a) => '#' + a.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
    // 白纸的取色往往落在 #f4~#fa：太接近白的统一归到纯白，
    // 否则改完字会留下一块淡淡的灰底，比原样还难看。
    if (best && best.every((v) => v >= 236)) best = [255, 255, 255];
    // 深色背景下文字色要反过来
    const bgHex = best ? hex(best) : '#ffffff';
    const bgLum = 0.299 * best[0] + 0.587 * best[1] + 0.114 * best[2];
    if (bgLum < 100) {
      let lightest = [255, 255, 255], lightSum = -1;
      for (let i = 0; i < data.length; i += 4) {
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (lum > lightSum) { lightSum = lum; lightest = [data[i], data[i + 1], data[i + 2]]; }
      }
      return { bg: bgHex, color: hex(lightest) };
    }
    if (darkSum > 160) return { bg: bgHex, color: '#111111' };  // 这一块几乎没有字（图里）
    return { bg: bgHex, color: hex(darkest) };
  }

  /* ======================= 编辑模式：铺浮层 ======================= */
  let cur = null;   // 当前正在编辑的 {wrap, pg, page, vp, run, el}

  function ensureLayer(wrap) {
    let layer = wrap.querySelector('.content-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'content-layer';
      wrap.appendChild(layer);
    }
    return layer;
  }

  async function openPage(wrap) {
    const pg = pageById(wrap.dataset.id);
    if (!pg || !wrap._page || !wrap._vp) return;
    const vp = wrap._vp;
    const page = wrap._page;
    const layer = ensureLayer(wrap);
    const canvas = wrap.querySelector('canvas');
    const runs = await runsOf(page, vp);
    pg._runs = runs;
    layer.innerHTML = '';
    layer.style.cssText = 'position:absolute;inset:0;pointer-events:none';
    layer.style.width = vp.width + 'px';
    layer.style.height = vp.height + 'px';

    const edits = pg.edits || [];
    const used = new Set();

    for (const run of runs) {
      if (!run.str.trim()) continue;
      const hit = edits.find((e) => e.i === run.i && !used.has(e));
      if (hit) used.add(hit);
      const box = document.createElement('div');
      box.className = 'ct-run' + (hit ? ' patch' : '');
      box.dataset.i = run.i;
      box.style.left = run.vx + 'px';
      box.style.top = (run.vy - run.size * vp.scale * 0.94) + 'px';
      box.style.fontSize = run.size * vp.scale + 'px';
      box.style.lineHeight = run.size * vp.scale * 1.18 + 'px';
      box.style.fontFamily = run.font === 'serif'
        ? '"SimSun","Songti SC",serif' : '"Microsoft YaHei","PingFang SC",sans-serif';
      box.style.minWidth = Math.max(6, run.vw) + 'px';
      if (hit) {
        box.style.background = hit.bg || '#fff';
        box.style.color = hit.color || '#111';
        box.textContent = hit.text;
        box.style.left = (hit.bx !== run.bx || hit.by !== run.by
          ? vp.convertToViewportPoint(hit.bx, hit.by)[0] : run.vx) + 'px';
        if (hit.bx !== run.bx || hit.by !== run.by) {
          const p = vp.convertToViewportPoint(hit.bx, hit.by);
          box.style.top = (p[1] - hit.size * vp.scale * 0.94) + 'px';
          box.style.fontSize = hit.size * vp.scale + 'px';
          box.style.lineHeight = hit.size * vp.scale * 1.18 + 'px';
        }
        box.title = '原文：' + run.str + '（点击可再改，拖动可挪位置）';
      } else {
        box.textContent = run.str;
      }
      if (Math.abs(run.ang) > 0.02) box.style.transform = `rotate(${run.ang}rad)`;
      box.style.pointerEvents = 'auto';
      box.onclick = (e) => {
        e.stopPropagation();
        if (box.classList.contains('editing')) return;
        startEdit(box, run, pg, vp, canvas, wrap);
      };
      layer.appendChild(box);
    }

    // 新加的文字（没有对应原文 run 的编辑记录）
    for (const e of edits) {
      if (used.has(e)) continue;
      used.add(e);
      const p = vp.convertToViewportPoint(e.bx, e.by);
      const box = document.createElement('div');
      box.className = 'ct-run patch';
      box.dataset.edit = e.id;
      box.style.left = p[0] + 'px';
      box.style.top = (p[1] - e.size * vp.scale * 0.94) + 'px';
      box.style.fontSize = e.size * vp.scale + 'px';
      box.style.lineHeight = e.size * vp.scale * 1.18 + 'px';
      box.style.background = e.bg || '#fff';
      box.style.color = e.color || '#111';
      box.style.minWidth = Math.max(6, (e.bw || 0) * vp.scale) + 'px';
      box.textContent = e.text;
      box.style.pointerEvents = 'auto';
      box.title = '新加的文字（点击可改，拖动可挪，角落可改字号）';
      box.onclick = (ev) => {
        ev.stopPropagation();
        if (box.classList.contains('editing')) return;
        startEdit(box, null, pg, vp, canvas, wrap, e);
      };
      layer.appendChild(box);
    }
  }

  function startEdit(box, run, pg, vp, canvas, wrap, editRec) {
    if (cur && cur.el && cur.el !== box) commit(cur);
    const rec = editRec || (pg.edits || []).find((e) => e.i === (run && run.i));
    const base = rec || (run ? {
      id: 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      i: run.i,
      bx: run.bx, by: run.by, bw: run.bw, size: run.size,
      font: run.font, text: run.str, orig: run.str,
      ...sampleColors(canvas, vp, run),
    } : null);
    if (!base) return;

    box.classList.add('editing');
    box.contentEditable = 'true';
    box.style.outline = '2px solid var(--blue)';
    box.spellcheck = false;
    box.textContent = base.text;
    box.focus();
    const sel = window.getSelection();
    const rg = document.createRange();
    rg.selectNodeContents(box);
    sel.removeAllRanges();
    sel.addRange(rg);

    const state = { el: box, pg, run, vp, canvas, wrap, base, html: base.text };
    cur = state;

    box.onkeydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(state); }
      e.stopPropagation();
    };
    box.onblur = () => { if (cur === state) commit(state); };
    showEditBar(state);
  }

  function bar() {
    let b = document.getElementById('ctBar');
    if (!b) {
      b = document.createElement('div');
      b.id = 'ctBar';
      b.className = 'ct-bar';
      document.body.appendChild(b);
    }
    return b;
  }

  function showEditBar(st) {
    const b = bar();
    b.innerHTML = `
      <button data-a="minus" title="字号变小">A−</button>
      <button data-a="plus" title="字号变大">A+</button>
      <button data-a="fit" title="自动缩到不压右边">适配</button>
      <span class="ct-sep"></span>
      <label class="ct-color" title="文字颜色"><input type="color" value="${st.base.color || '#111111'}" /></label>
      <button data-a="erase" title="在这一块盖白（等于删掉这段）">遮盖</button>
      <button data-a="reset" title="还原成原文">还原</button>
      <span class="ct-hint">Enter 确认 · Esc 取消</span>`;
    b.classList.add('show');
    b.querySelectorAll('button').forEach((btn) => {
      btn.onmousedown = (e) => e.preventDefault();
      btn.onclick = () => {
        const a = btn.dataset.a;
        if (a === 'plus' || a === 'minus') {
          st.base.size = Math.max(4, st.base.size * (a === 'plus' ? 1.12 : 0.9));
          st.el.style.fontSize = st.base.size * st.vp.scale + 'px';
          st.el.style.lineHeight = st.base.size * st.vp.scale * 1.18 + 'px';
        } else if (a === 'fit') {
          // 按字数估算：新文字比原文长，就缩字号
          const lenRatio = st.base.text.length / Math.max(1, st.base.orig ? st.base.orig.length : st.base.text.length);
          if (lenRatio > 1.02) st.base.size = st.base.size / lenRatio;
          st.el.style.fontSize = st.base.size * st.vp.scale + 'px';
          st.el.style.lineHeight = st.base.size * st.vp.scale * 1.18 + 'px';
        } else if (a === 'erase') {
          st.base.text = '';
          commit(st);
        } else if (a === 'reset') {
          st.base.text = st.base.orig || '';
          st.base.bx = st.run ? st.run.bx : st.base.bx;
          st.base.by = st.run ? st.run.by : st.base.by;
          st.base.size = st.run ? st.run.size : st.base.size;
          commit(st);
        }
      };
    });
    b.querySelector('input[type=color]').oninput = (e) => {
      st.base.color = e.target.value;
      st.el.style.color = e.target.value;
    };
  }

  function hideBar() { const b = document.getElementById('ctBar'); if (b) b.classList.remove('show'); }

  function cancelEdit() {
    if (!cur) return;
    const st = cur;
    st.el.contentEditable = 'false';
    st.el.classList.remove('editing');
    st.el.style.outline = '';
    cur = null;
    hideBar();
    applyEditsToDom(st.pg);
  }

  function commit(st) {
    if (!st || cur !== st) return;
    const text = st.el.innerText.replace(/\u00a0/g, ' ').replace(/\n+$/g, '');
    const pg = st.pg;
    pg.edits = pg.edits || [];
    st.base.text = text;
    if (st.base.orig === text && st.base.bx === (st.run ? st.run.bx : st.base.bx)
        && st.base.by === (st.run ? st.run.by : st.base.by)) {
      // 没改动就丢掉这条记录
      pg.edits = pg.edits.filter((e) => e.id !== st.base.id);
    } else if (!pg.edits.find((e) => e.id === st.base.id)) {
      pg.edits.push(st.base);
    }
    st.el.contentEditable = 'false';
    st.el.classList.remove('editing');
    st.el.style.outline = '';
    cur = null;
    hideBar();
    if (window.pushUndo) window.pushUndo();
    applyEditsToDom(pg);
    window.dispatchEvent(new CustomEvent('fpe:edits', { detail: { pg } }));
  }

  /* 改了编辑记录后，重铺这一页（不重新渲染画布，很快） */
  function applyEditsToDom(pg) {
    const wrap = document.querySelector(`.page-wrap[data-id="${pg.id}"]`);
    if (wrap && wrap._vp) openPage(wrap);
  }

  /* ======================= 拖动已改的块 ======================= */
  function bindDrag() {
    document.addEventListener('pointerdown', (e) => {
      const el = e.target.closest && e.target.closest('.ct-run.patch');
      if (!el || el.classList.contains('editing')) return;
      const wrap = el.closest('.page-wrap');
      const pg = wrap && pageById(wrap.dataset.id);
      if (!pg || !wrap._vp) return;
      const vp = wrap._vp;
      const run = (pg._runs || []).find((r) => String(r.i) === el.dataset.i);
      const rec = el.dataset.edit
        ? (pg.edits || []).find((x) => x.id === el.dataset.edit)
        : (pg.edits || []).find((x) => x.i === (run && run.i));
      if (!rec) return;
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY;
      const bx0 = rec.bx, by0 = rec.by;
      let moved = false;
      const move = (ev) => {
        const dx = (ev.clientX - sx) / vp.scale;
        const dy = (ev.clientY - sy) / vp.scale;
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 3) return;
        moved = true;
        rec.bx = bx0 + dx;
        rec.by = by0 - dy;
        const p = vp.convertToViewportPoint(rec.bx, rec.by);
        el.style.left = p[0] + 'px';
        el.style.top = (p[1] - rec.size * vp.scale * 0.94) + 'px';
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        if (moved) {
          if (window.pushUndo) window.pushUndo();
          window.dispatchEvent(new CustomEvent('fpe:edits', { detail: { pg } }));
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up, { once: true });
    });
  }

  /* ======================= 写回 PDF ======================= */
  function hex2rgb(h) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(h || ''));
    if (!m) return { r: 0, g: 0, b: 0 };
    const v = parseInt(m[1], 16);
    return { r: ((v >> 16) & 255) / 255, g: ((v >> 8) & 255) / 255, b: (v & 255) / 255 };
  }

  /* 在 pdf-lib 页面上画一行（多行也行）文字，中英文都可以，自动选字体 */
  async function drawRich(page, opts) {
    const { x, y, size, text, color, font, maxWidth, align } = opts;
    const doc = page.doc;
    const lines = String(text).split('\n');
    const asciiOnly = /^[\x20-\x7e]*$/.test(text);
    let f = null;
    if (!asciiOnly) f = await FPE.cjkFont(doc, font === 'serif' ? 'song' : 'hei');
    if (!f) f = await doc.embedFont(StandardFonts.Helvetica);
    const col = hex2rgb(color);
    const rgbc = rgb(col.r, col.g, col.b);
    let yy = y;
    for (const ln of lines) {
      let s = ln;
      let sz = size;
      if (maxWidth) {
        let w = 0;
        try { w = f.widthOfTextAtSize(s, sz); } catch (_) { w = s.length * sz * 0.6; }
        if (w > maxWidth && s.length) {
          // 太长就缩字号，缩到 60% 还不行就硬截
          sz = Math.max(4, sz * (maxWidth / w));
          s = ln;
        }
      }
      let xx = x;
      if (align === 'center' && maxWidth) xx = x + (maxWidth - s.length * sz * 0.9) / 2;
      if (align === 'right' && maxWidth) xx = x + maxWidth - s.length * sz * 0.9;
      try {
        page.drawText(s, { x: xx, y: yy, size: sz, font: f, color: rgbc, opacity: opts.opacity == null ? 1 : opts.opacity });
      } catch (e) {
        // 字体里没有这个字（比如生僻字），跳过而不是整页失败
        console.warn('drawText skipped', e.message, s.slice(0, 12));
      }
      yy -= sz * 1.28;
    }
  }

  async function paintEdits(page, pg) {
    if (!pg.edits || !pg.edits.length) return;
    const box = page.getCropBox();
    const ox = box.x || 0, oy = box.y || 0;
    const measured = [];
    for (const e of pg.edits) {
      if (e.ghost) { measured.push(e); continue; }   // 文字层不盖底色
      // 1) 覆盖底色：把原文盖掉
      const bg = hex2rgb(e.bg || '#ffffff');
      const padX = Math.max(1, e.size * 0.04);
      page.drawRectangle({
        x: e.bx - ox - padX,
        y: e.by - oy - e.size * 0.30,
        width: Math.max(2, (e.bw || 2) + padX * 2),
        height: e.size * 1.34,
        color: rgb(bg.r, bg.g, bg.b),
        opacity: 1,
      });
      measured.push(e);
    }
    for (const e of measured) {
      if (!e.text || !e.text.trim()) continue;
      await drawRich(page, {
        x: e.bx - ox, y: e.by - oy, size: e.size,
        text: e.text, color: e.color || '#111111', font: e.font || 'sans',
        maxWidth: e.ghost ? 0 : (e.bw ? e.bw * 1.6 : 0),
        opacity: e.ghost ? (e.opacity == null ? 0.02 : e.opacity) : 1,
      });
    }
  }

  /* 统计：有改动吗 */
  function hasEdits() {
    return S().pages.some((p) => (p.edits || []).length);
  }

  function editCount() {
    return S().pages.reduce((n, p) => n + (p.edits || []).length, 0);
  }

  /* 进入 / 退出 */
  let ctObserver = null;
  async function enter() {
    const wraps = Array.from(document.querySelectorAll('.page-wrap'));
    // 只处理当前看得见的页：几百页的文档一次全铺浮层会把浏览器卡死
    const stage = document.getElementById('stage');
    if (ctObserver) ctObserver.disconnect();
    ctObserver = new IntersectionObserver((ents) => {
      for (const e of ents) {
        if (!e.isIntersecting) continue;
        const w = e.target;
        if (w._ctOpened) continue;
        w._ctOpened = true;
        ensureLayer(w);
        openPage(w);
      }
    }, { root: stage, rootMargin: '400px 0px' });
    wraps.forEach((w) => {
      const tl = w.querySelector('.textLayer');
      if (tl) tl.style.display = 'none';
      if (w._rendered) { w._ctOpened = true; ensureLayer(w); openPage(w); }
      else { w._ctOpened = false; ctObserver.observe(w); }
    });
    const b = bar();
    b.classList.add('show-tip');
    window.status && window.status('编辑内容：点任意一行字就能直接改，拖动可挪位置，Esc 退出');
    document.body.classList.add('content-mode');
  }

  function exit() {
    if (cur) commit(cur);
    if (ctObserver) { ctObserver.disconnect(); ctObserver = null; }
    document.querySelectorAll('.page-wrap').forEach((w) => { w._ctOpened = false; });
    hideBar();
    document.body.classList.remove('content-mode');
    // 已经改过的块留在页面上：不然一退出编辑态，用户会觉得刚才白改了
    document.querySelectorAll('.content-layer').forEach((l) => {
      l.querySelectorAll('.ct-run').forEach((el) => {
        if (!el.classList.contains('patch')) { el.remove(); return; }
        el.contentEditable = 'false';
        el.style.pointerEvents = 'none';
        el.style.cursor = 'default';
        el.classList.remove('editing');
      });
      if (!l.querySelector('.ct-run')) l.remove();
      else l.style.pointerEvents = 'none';
    });
    document.querySelectorAll('.textLayer').forEach((l) => (l.style.display = ''));
    const b = document.getElementById('ctBar');
    if (b) b.classList.remove('show', 'show-tip');
  }

  FPE.content = {
    runsOf, docText, paintEdits, drawRich, enter, exit, hasEdits, editCount,
    openPage, applyEditsToDom, hex2rgb, sampleColors,
  };
  FPE.docText = docText;
  FPE.drawRich = drawRich;
  bindDrag();
})();
