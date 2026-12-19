/* freepdfegit · 工具箱：Acrobat 那排功能在这里落地
 * 创建 / 合并 / 组织 / 编辑 / 导出 / OCR / 富媒体 / 表单签名 / 批注图章 / 比较 / 测量
 * 页面编号 / 页眉页脚 / 水印 / 压缩 / 口令 / 属性 / 共享
 */
/* global pdfjsLib, PDFLib, FPE */
(function () {
  const FPE = window.FPE;
  const { PDFDocument, rgb, degrees, StandardFonts, PDFName, PDFString, LineCapStyle } = PDFLib;
  const S = () => window.S;
  const $ = (s) => document.querySelector(s);

  /* ==================== 文档级装饰（页码/页眉/水印/图章底） ==================== */
  const deco = { pageno: null, header: null, footer: null, wm: null };
  FPE.decoState = deco;

  async function applyDeco(page, idx, total) {
    const box = page.getCropBox();
    const ox = box.x || 0, oy = box.y || 0;
    const W = page.getWidth(), H = page.getHeight();
    if (deco.wm) {
      const w = deco.wm;
      const text = w.text || '草稿';
      const size = w.size || 48;
      const col = FPE.content.hex2rgb(w.color || '#cbd5e1');
      const cnt = w.tile ? 3 : 1;
      for (let i = 0; i < cnt; i++) {
        const y = cnt === 1 ? H * 0.5 : H * (0.25 + i * 0.25);
        await FPE.drawRich(page, {
          x: W * 0.12, y, size, text, color: w.color || '#cbd5e1', font: 'sans', opacity: w.alpha == null ? 0.18 : w.alpha,
        });
      }
    }
    if (deco.header && deco.header.text) {
      const h = deco.header;
      const t = h.text.replace('{page}', idx + 1).replace('{total}', total).replace('{date}', new Date().toLocaleDateString('zh-CN'));
      await FPE.drawRich(page, {
        x: h.left == null ? W * 0.5 - 40 : h.left, y: H - (h.size || 10) * 1.6,
        size: h.size || 10, text: t, color: h.color || '#6b7280', font: 'sans',
      });
    }
    const pn = deco.pageno;
    if (pn) {
      const fmt = (pn.format || '第 {page} 页 / 共 {total} 页')
        .replace(/\{page\}/g, String(idx + 1)).replace(/\{total\}/g, String(total));
      const size = pn.size || 10;
      const y = pn.pos === 'top' ? H - size * 2 : size * 1.6;
      const x = pn.align === 'left' ? W * 0.08 : pn.align === 'right' ? W * 0.78 : W * 0.42;
      await FPE.drawRich(page, { x, y, size, text: fmt, color: pn.color || '#374151', font: 'sans' });
    }
    if (deco.footer && deco.footer.text) {
      const f = deco.footer;
      const t = f.text.replace('{page}', idx + 1).replace('{total}', total).replace('{date}', new Date().toLocaleDateString('zh-CN'));
      await FPE.drawRich(page, {
        x: f.left == null ? W * 0.08 : f.left, y: (f.size || 10) * 1.6,
        size: f.size || 10, text: t, color: f.color || '#6b7280', font: 'sans',
      });
    }
  }

  /* ==================== 通用：从文件新建 ==================== */
  async function openPdfBytes(bytes, name) {
    await window.openBytes(bytes, name);
  }

  function pickFiles(accept, multiple) {
    return new Promise((res) => {
      const i = document.createElement('input');
      i.type = 'file';
      i.accept = accept || '.pdf';
      i.multiple = !!multiple;
      i.onchange = () => res(Array.from(i.files || []));
      i.click();
    });
  }

  /* 创建 PDF：图片 / 空白 / 粘贴文字 */
  function createDialog() {
    FPE.modal({
      title: '创建 PDF',
      width: 560,
      body: `
        <div class="grid3">
          <button class="bigbtn" data-a="img"><b>图片转 PDF</b><span>一张或多张 JPG/PNG，按顺序成一页一页</span></button>
          <button class="bigbtn" data-a="blank"><b>空白页</b><span>先建空文档，再往里加东西</span></button>
          <button class="bigbtn" data-a="text"><b>文字转 PDF</b><span>把一段文字排成 A4 文档</span></button>
        </div>`,
      buttons: [{ label: '关闭' }],
      onMount: (w) => {
        w.querySelectorAll('.bigbtn').forEach((b) => {
          b.onclick = async () => {
            const a = b.dataset.a;
            if (a === 'img') {
              const files = await pickFiles('image/*', true);
              if (!files.length) return;
              window.busy(true); window.status('正在合成…');
              try {
                const doc = await PDFDocument.create();
                for (const f of files) {
                  const bytes = new Uint8Array(await f.arrayBuffer());
                  let img;
                  try {
                    img = /\.png$/i.test(f.name) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
                  } catch (_) {
                    // 其它格式（webp/bmp）先过一遍 canvas
                    const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
                    const im = await new Promise((r) => { const i2 = new Image(); i2.onload = () => r(i2); i2.src = url; });
                    const c = document.createElement('canvas');
                    c.width = im.width; c.height = im.height;
                    c.getContext('2d').drawImage(im, 0, 0);
                    img = await doc.embedJpg(FPE.dataUrlBytes(c.toDataURL('image/jpeg', 0.92)));
                  }
                  const maxW = 595.28;
                  const k = Math.min(1, maxW / img.width);
                  const page = doc.addPage([img.width * k, img.height * k]);
                  page.drawImage(img, { x: 0, y: 0, width: img.width * k, height: img.height * k });
                }
                const bytes = await doc.save();
                await openPdfBytes(bytes, '图片文档.pdf');
                w.remove();
              } catch (e) { window.toast('合成失败：' + e.message, true); }
              finally { window.busy(false); }
            } else if (a === 'blank') {
              const n = parseInt(await FPE.prompt('要建几页空白 A4？', '1'), 10) || 1;
              const doc = await PDFDocument.create();
              for (let i = 0; i < Math.min(200, n); i++) doc.addPage([595.28, 841.89]);
              await openPdfBytes(await doc.save(), '空白文档.pdf');
              w.remove();
            } else {
              FPE.modal({
                title: '文字转 PDF', width: 620,
                body: `<p class="mdl-p">把文字贴进来，标题行（第一行）会加粗。</p>
                  <textarea id="txtIn" class="mdl-input" rows="12" placeholder="在这里粘贴文字…"></textarea>`,
                buttons: [
                  { label: '取消' },
                  {
                    label: '生成 PDF', primary: true,
                    onClick: async (w2) => {
                      const text = w2.querySelector('#txtIn').value;
                      if (!text.trim()) return false;
                      const doc = await PDFDocument.create();
                      const page = doc.addPage([595.28, 841.89]);
                      await FPE.drawRich(page, { x: 56, y: 780, size: 11.5, text: wrapText(text, 44), color: '#111', font: 'sans' });
                      await openPdfBytes(await doc.save(), '文字文档.pdf');
                      w.remove();
                    },
                  },
                ],
              });
            }
          };
        });
      },
    });
  }

  function wrapText(text, cols) {
    return String(text).split('\n').map((ln) => {
      if (ln.length <= cols) return ln;
      const out = [];
      for (let i = 0; i < ln.length; i += cols) out.push(ln.slice(i, i + cols));
      return out.join('\n');
    }).join('\n');
  }

  /* 合并多个文件 */
  async function mergeMany() {
    const files = await pickFiles('.pdf', true);
    if (!files.length) return;
    if (!S().pages.length && files.length === 1) {
      return window.openFile(files[0]);
    }
    if (!S().pages.length) {
      // 没有打开文档：先开第一个，其余追加
      await window.openFile(files[0]);
      for (let i = 1; i < files.length; i++) await window.mergeFile(files[i]);
      return;
    }
    for (const f of files) await window.mergeFile(f);
    window.toast(`已合并 ${files.length} 个文件`);
  }

  /* ==================== 导出对话框 ==================== */
  function exportDialog() {
    FPE.modal({
      title: '导出 PDF · 另存为其它格式',
      width: 640,
      body: `
        <div class="grid3">
          <button class="bigbtn" data-a="pdf"><b>PDF 文件</b><span>保留批注与修改，可另起名字</span></button>
          <button class="bigbtn" data-a="png"><b>图片 PNG</b><span>每页一张，无损</span></button>
          <button class="bigbtn" data-a="jpg"><b>图片 JPG</b><span>体积小，适合发微信</span></button>
          <button class="bigbtn" data-a="word"><b>Word 文档</b><span>可编辑文字版 .docx</span></button>
          <button class="bigbtn" data-a="wordimg"><b>Word 图片版</b><span>版式完全一致的 .docx</span></button>
          <button class="bigbtn" data-a="txt"><b>纯文本</b><span>只取文字，.txt</span></button>
          <button class="bigbtn" data-a="html"><b>网页版</b><span>单个 html，手机也能看</span></button>
          <button class="bigbtn" data-a="xls"><b>表格 CSV</b><span>把表格文字导成 csv</span></button>
        </div>
        <div class="row2" style="margin-top:12px">
          <label>图片清晰度
            <select id="exDpi">
              <option value="96">96 DPI（小）</option>
              <option value="150" selected>150 DPI（推荐）</option>
              <option value="220">220 DPI（清晰）</option>
              <option value="300">300 DPI（印刷）</option>
            </select>
          </label>
          <label>范围<input id="exRange" class="mdl-input" placeholder="留空=全部，例：1-3,5" /></label>
        </div>`,
      buttons: [{ label: '关闭' }],
      onMount: (w) => {
        w.querySelectorAll('.bigbtn').forEach((b) => {
          b.onclick = async () => {
            const a = b.dataset.a;
            const dpi = +w.querySelector('#exDpi').value;
            let pages = S().pages.slice();
            const rng = w.querySelector('#exRange').value.trim();
            if (rng) {
              pages = parseRange(rng).map((i) => S().pages[i]).filter(Boolean);
              if (!pages.length) { window.toast('页码没看懂', true); return; }
            }
            try {
              let r;
              if (a === 'pdf') r = await saveAsPdf();
              else if (a === 'png' || a === 'jpg') r = await FPE.exporting.exportImages(a, dpi, pages);
              else if (a === 'word') r = await FPE.exporting.exportWord('text');
              else if (a === 'wordimg') r = await FPE.exporting.exportWord('image');
              else if (a === 'txt') r = await FPE.exporting.exportText();
              else if (a === 'html') r = await FPE.exporting.exportHtml();
              else if (a === 'xls') r = await exportCsv(pages);
              if (r && r.path) window.toast('已保存：' + r.path.split(/[\\/]/).pop());
              else if (r && r.downloaded) window.toast('已下载到浏览器下载目录');
            } catch (e) {
              window.toast('导出失败：' + e.message, true);
            }
          };
        });
      },
    });
  }

  async function saveAsPdf() {
    const base = S().fileName.replace(/\.pdf$/i, '');
    const name = await FPE.prompt('另存为（文件名）', base + '-改.pdf', '另存为 PDF');
    if (!name) return null;
    const bytes = await window.buildPdf();
    const r = await FPE.saveAs(/\.pdf$/i.test(name) ? name : name + '.pdf', bytes, 'application/pdf');
    window.status('已保存 PDF');
    return r;
  }

  /* 表格文字 → CSV（粗糙但实用：同 y 归一行，按 x 分列） */
  async function exportCsv(pages) {
    const rows = [];
    for (const pg of pages) {
      const wrap = document.querySelector(`.page-wrap[data-id="${pg.id}"]`);
      const page = wrap && wrap._page;
      if (!page) continue;
      const runs = await FPE.content.runsOf(page, null);
      const lines = new Map();
      for (const r of runs) {
        if (!r.str.trim()) continue;
        const key = Math.round(r.by / Math.max(3, r.size * 0.6));
        if (!lines.has(key)) lines.set(key, []);
        lines.get(key).push(r);
      }
      [...lines.entries()].sort((a, b) => b[0] - a[0]).forEach(([, arr]) => {
        arr.sort((a, b) => a.bx - b.bx);
        rows.push(arr.map((r) => `"${String(r.str).replace(/"/g, '""')}"`).join(','));
      });
      rows.push('');
    }
    const data = new TextEncoder().encode('\ufeff' + rows.join('\r\n'));
    return FPE.saveAs(S().fileName.replace(/\.pdf$/i, '') + '.csv', data, 'text/csv');
  }

  function parseRange(txt) {
    const want = new Set();
    for (const part of String(txt).split(/[,，\s]+/).filter(Boolean)) {
      const m = /^(\d+)\s*-\s*(\d+)$/.exec(part);
      if (m) for (let i = Math.min(+m[1], +m[2]); i <= Math.max(+m[1], +m[2]); i++) want.add(i - 1);
      else if (/^\d+$/.test(part)) want.add(+part - 1);
    }
    return [...want].sort((a, b) => a - b);
  }

  /* ==================== 水印 / 页码 / 页眉页脚 ==================== */
  function decoDialog() {
    const p = deco.pageno || { format: '第 {page} 页 / 共 {total} 页', size: 10, align: 'center', pos: 'bottom' };
    const w0 = deco.wm || { text: '内部资料', size: 48, alpha: 0.16, color: '#cbd5e1', tile: false };
    FPE.modal({
      title: '页面装饰 · 页码 / 页眉页脚 / 水印',
      width: 640,
      body: `
        <div class="tabs2">
          <div class="tabbar">
            <button class="on" data-t="pn">页码</button>
            <button data-t="hf">页眉页脚</button>
            <button data-t="wm">水印</button>
          </div>
          <div class="tabpane" data-p="pn">
            <label>格式<input id="pnF" class="mdl-input" value="${p.format}" /></label>
            <div class="row2">
              <label>位置<select id="pnPos"><option value="bottom" ${p.pos === 'bottom' ? 'selected' : ''}>页脚</option><option value="top" ${p.pos === 'top' ? 'selected' : ''}>页眉</option></select></label>
              <label>对齐<select id="pnAl"><option value="center" ${p.align === 'center' ? 'selected' : ''}>居中</option><option value="left">靠左</option><option value="right">靠右</option></select></label>
            </div>
            <label>字号<input id="pnS" class="mdl-input" type="number" value="${p.size}" min="6" max="24" /></label>
            <p class="hint">可用占位：{page} 当前页，{total} 总页数，{date} 今天</p>
          </div>
          <div class="tabpane" data-p="hf" style="display:none">
            <label>页眉文字<input id="hdT" class="mdl-input" value="${(deco.header && deco.header.text) || ''}" placeholder="例：XX公司 · 内部文件" /></label>
            <label>页脚文字<input id="ftT" class="mdl-input" value="${(deco.footer && deco.footer.text) || ''}" placeholder="例：机密 · 未经许可不得外传" /></label>
            <p class="hint">同样支持 {page}{total}{date}。留空就是不添加。</p>
          </div>
          <div class="tabpane" data-p="wm" style="display:none">
            <label>水印文字<input id="wmT" class="mdl-input" value="${w0.text}" /></label>
            <div class="row2">
              <label>字号<input id="wmS" class="mdl-input" type="number" value="${w0.size}" min="12" max="120" /></label>
              <label>浓度<input id="wmA" class="mdl-input" type="number" value="${Math.round((w0.alpha || 0.16) * 100)}" min="2" max="100" /></label>
            </div>
            <label class="chk"><input id="wmTile" type="checkbox" ${w0.tile ? 'checked' : ''}/> 上中下重复三处</label>
          </div>
        </div>`,
      buttons: [
        { label: '取消' },
        {
          label: '应用到全部页面', primary: true,
          onClick: (w) => {
            const tab = (w.querySelector('.tabbar .on') || {}).dataset;
            if (!tab || tab.t === 'pn') {
              deco.pageno = {
                format: w.querySelector('#pnF').value || '第 {page} 页 / 共 {total} 页',
                pos: w.querySelector('#pnPos').value,
                align: w.querySelector('#pnAl').value,
                size: +w.querySelector('#pnS').value || 10,
              };
            } else if (tab.t === 'hf') {
              const h = w.querySelector('#hdT').value.trim();
              const f = w.querySelector('#ftT').value.trim();
              deco.header = h ? { text: h, size: 9 } : null;
              deco.footer = f ? { text: f, size: 9 } : null;
            } else {
              deco.wm = {
                text: w.querySelector('#wmT').value || '仅供参考',
                size: +w.querySelector('#wmS').value || 48,
                alpha: (+w.querySelector('#wmA').value || 16) / 100,
                tile: w.querySelector('#wmTile').checked,
              };
            }
            window.markDirty && window.markDirty();
            window.toast('已应用，保存（Ctrl+S）时写进 PDF');
          },
        },
      ],
      onMount: (w) => {
        w.querySelectorAll('.tabbar button').forEach((b) => {
          b.onclick = () => {
            w.querySelectorAll('.tabbar button').forEach((x) => x.classList.toggle('on', x === b));
            w.querySelectorAll('.tabpane').forEach((p2) => {
              p2.style.display = p2.dataset.p === b.dataset.t ? '' : 'none';
            });
          };
        });
      },
    });
  }

  /* ==================== 图章 ==================== */
  const STAMPS = [
    { t: '已批准', c: '#0f766e' }, { t: '已审核', c: '#1d4ed8' },
    { t: '已阅', c: '#7c3aed' }, { t: '草稿', c: '#9a3412' },
    { t: '作废', c: '#b91c1c' }, { t: '机密', c: '#be123c' },
    { t: '日期', c: '#334155' },
  ];

  function stampDialog() {
    FPE.modal({
      title: '图章 · 点一下盖到当前页',
      width: 520,
      body: `<div class="stamp-grid">${STAMPS.map((s, i) =>
        `<button class="stamp-btn" data-i="${i}" style="--c:${s.c}">${s.t}</button>`).join('')}
        </div><p class="hint">盖上去以后可以拖动位置；日期图章会用今天的日期。</p>`,
      buttons: [{ label: '关闭' }],
      onMount: (w) => {
        w.querySelectorAll('.stamp-btn').forEach((b) => {
          b.onclick = () => {
            const s = STAMPS[+b.dataset.i];
            addStamp(s.t === '日期' ? new Date().toLocaleDateString('zh-CN') : s.t, s.c);
          };
        });
      },
    });
  }

  function addStamp(text, color) {
    const pg = S().pages[S().cur];
    const wrap = document.querySelector(`.page-wrap[data-id="${pg.id}"]`);
    if (!wrap || !wrap._vp) { window.toast('先等页面渲染完', true); return; }
    const vp = wrap._vp;
    const size = 34;                                   // 屏幕像素（会按缩放换算回 pt）
    const w = Math.max(96, text.length * size * 1.05 + 26);
    const a = {
      id: window.nid(), type: 'stamp', text, color: color || '#b91c1c',
      x: (vp.width / 2 - w / 2) / vp.scale,
      y: (vp.height / 2) / vp.scale,
      w: w / vp.scale, h: (size * 1.72) / vp.scale,
      size: size / vp.scale, width: 2, alpha: 0.9, rot: -12,
    };
    // 转成 PDF 坐标：用视口左上角反算
    const p0 = vp.convertToPdfPoint(vp.width / 2 - w / 2, vp.height / 2 - size);
    a.x = p0[0];
    a.y = p0[1];
    window.pushUndo();
    pg.annos.push(a);
    window.selectAnno(a, pg);
    window.redrawPage(pg, vp);
    window.toast('已盖章，可拖动调整');
  }

  /* ==================== 比较两份文档 ==================== */
  async function compareDialog() {
    const files = await pickFiles('.pdf', false);
    if (!files.length) return;
    window.busy(true);
    window.status('正在比较…');
    try {
      const bytes = new Uint8Array(await files[0].arrayBuffer());
      const docB = await pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: 'vendor/cmaps/', cMapPacked: true }).promise;
      const tb = await FPE.docText(docB);
      const per = [];
      for (let i = 0; i < S().sources.length; i++) per.push(await FPE.docText(S().sources[i].doc));
      const ta = [];
      for (const pg of S().pages) (per[pg.src] || []).slice(pg.index, pg.index + 1).forEach((l) => ta.push(l));
      const A = ta.flat(), B = tb.flat();
      const diff = lineDiff(A, B);
      const added = diff.filter((d) => d.op === '+').length;
      const removed = diff.filter((d) => d.op === '-').length;
      FPE.modal({
        title: `比较结果 · 新增 ${added} 行 / 删除 ${removed} 行`,
        width: 820,
        body: `<p class="hint">左边是当前文档，右边是 ${files[0].name}。绿色=只在 B 里有，红色=只在 A 里有。</p>
          <div class="diff">${diff.map((d) =>
            `<div class="dl ${d.op === '+' ? 'add' : d.op === '-' ? 'del' : ''}"><span class="mark">${d.op === ' ' ? '' : d.op}</span>${escapeHtml(d.text) || '&nbsp;'}</div>`).join('')}</div>`,
        buttons: [
          { label: '关闭' },
          {
            label: '导出差异报告', onClick: async () => {
              const lines = diff.map((d) => (d.op === ' ' ? '  ' : d.op + ' ') + d.text);
              const blocks = [{ heading: `比较：${S().fileName} ↔ ${files[0].name}`, lines }];
              const b2 = await FPE.docx({ blocks });
              await FPE.saveAs('比较报告.docx', b2);
            },
          },
        ],
      });
    } catch (e) {
      window.toast('比较失败：' + e.message, true);
    } finally {
      window.busy(false);
    }
  }

  function lineDiff(a, b) {
    // LCS 限制在 3000 行内，够用且不会把浏览器拖死
    const A = a.slice(0, 3000), B = b.slice(0, 3000);
    const n = A.length, m = B.length;
    const dp = new Uint16Array((n + 1) * (m + 1));
    const idx = (i, j) => i * (m + 1) + j;
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[idx(i, j)] = A[i] === B[j] ? dp[idx(i + 1, j + 1)] + 1 : Math.max(dp[idx(i + 1, j)], dp[idx(i, j + 1)]);
      }
    }
    const out = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { out.push({ op: ' ', text: A[i] }); i++; j++; }
      else if (dp[idx(i + 1, j)] >= dp[idx(i, j + 1)]) { out.push({ op: '-', text: A[i] }); i++; }
      else { out.push({ op: '+', text: B[j] }); j++; }
    }
    while (i < n) out.push({ op: '-', text: A[i++] });
    while (j < m) out.push({ op: '+', text: B[j++] });
    return out;
  }

  const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  /* ==================== 表单 / 签名 ==================== */
  async function formDialog() {
    const src = S().sources[0];
    let fields = [];
    if (src) {
      try {
        const lib = await PDFDocument.load(src.bytes, { ignoreEncryption: true });
        const form = lib.getForm();
        fields = form.getFields().map((f) => {
          let rect = null;
          try { rect = f.acroField.getWidgets()[0].getRectangle(); } catch (_) {}
          return { name: f.getName(), type: f.constructor.name, rect, value: safeValue(f) };
        });
      } catch (_) { fields = []; }
    }
    FPE.modal({
      title: '表单和签名',
      width: 660,
      body: `
        <p class="hint">${fields.length ? `检测到 ${fields.length} 个表单域，填好后点「写入页面」会以文字形式落到对应位置。` : '这份 PDF 没有可填写的表单域。可以直接用「添加文字」或下面的签名来填。'}</p>
        ${fields.length ? `<div class="fieldlist">${fields.map((f, i) => `
          <label class="fl"><span>${escapeHtml(f.name)}<i>${f.type.replace('PDF', '')}</i></span>
          <input class="mdl-input" data-i="${i}" value="" placeholder="${escapeHtml(f.value || '')}" /></label>`).join('')}</div>` : ''}
        <div class="sep2"></div>
        <div class="row2">
          <button class="bigbtn" id="btnSign"><b>手写签名</b><span>画一个签名，贴到页面上</span></button>
          <button class="bigbtn" id="btnMakeField"><b>准备表单</b><span>在页面上画一个可填写的框</span></button>
        </div>`,
      buttons: [
        { label: '关闭' },
        {
          label: '写入页面', primary: true,
          onClick: async (w) => {
            const inputs = Array.from(w.querySelectorAll('.fieldlist input'));
            let n = 0;
            for (const inp of inputs) {
              const v = inp.value.trim();
              if (!v) continue;
              const f = fields[+inp.dataset.i];
              if (!f || !f.rect) continue;
              writeAt(f.rect, v);
              n++;
            }
            if (!n) { window.toast('还没填内容'); return false; }
            window.toast(`已写入 ${n} 个表单值`);
            return true;
          },
        },
      ],
      onMount: (w) => {
        w.querySelector('#btnSign').onclick = () => signPad();
        w.querySelector('#btnMakeField').onclick = () => {
          w.remove();
          window.setTool('field');
          window.toast('在页面上拖一个框，就是可填写的位置');
        };
      },
    });
  }

  function safeValue(f) {
    try { return f.getText ? f.getText() : ''; } catch (_) { return ''; }
  }

  /* 把一个值写到页面上的指定矩形（PDF 坐标 [x1,y1,x2,y2]） */
  function writeAt(rect, text) {
    const [x1, y1, x2, y2] = rect;
    const pages = S().pages.filter((p) => p.src === 0);
    const pageIdx = 0;
    const pg = S().pages[0];
    if (!pg) return;
    const a = {
      id: window.nid(), type: 'text', text,
      x: x1 + 2, y: y1 + Math.min(12, (y2 - y1) * 0.3),
      size: Math.min(12, Math.max(7, (y2 - y1) * 0.55)),
      color: '#111111', font: 'sans', width: 1, alpha: 1,
    };
    window.pushUndo();
    pg.annos.push(a);
    window.redrawPage(pg, null);
  }

  function signPad() {
    FPE.modal({
      title: '手写签名',
      width: 620,
      body: `<p class="hint">用鼠标或触控板签个名，点「贴到页面」就盖在当前页。</p>
        <canvas id="sp" width="560" height="220" class="signpad"></canvas>
        <div class="row2"><label>笔迹粗细<input id="spW" type="range" min="1" max="6" value="2.2" step="0.2"/></label>
        <button class="btn" id="spClear">清空重签</button></div>`,
      buttons: [
        { label: '取消' },
        {
          label: '贴到页面', primary: true,
          onClick: (w) => {
            const c = w.querySelector('#sp');
            const blank = !c._drawn;
            if (blank) { window.toast('还没签呢', true); return false; }
            const url = c.toDataURL('image/png');
            if (window.placeImage) window.placeImage(url);
            return true;
          },
        },
      ],
      onMount: (w) => {
        const c = w.querySelector('#sp');
        const ctx = c.getContext('2d');
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#111';
        let drawing = false;
        const pos = (e) => {
          const r = c.getBoundingClientRect();
          return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height];
        };
        c.addEventListener('pointerdown', (e) => {
          drawing = true;
          c.setPointerCapture(e.pointerId);
          ctx.lineWidth = +w.querySelector('#spW').value * 2;
          const [x, y] = pos(e);
          ctx.beginPath();
          ctx.moveTo(x, y);
        });
        c.addEventListener('pointermove', (e) => {
          if (!drawing) return;
          const [x, y] = pos(e);
          ctx.lineTo(x, y);
          ctx.stroke();
          c._drawn = true;
        });
        c.addEventListener('pointerup', () => { drawing = false; });
        w.querySelector('#spClear').onclick = () => {
          ctx.clearRect(0, 0, c.width, c.height);
          c._drawn = false;
        };
      },
    });
  }

  /* ==================== 富媒体：链接 / 附件 ==================== */
  function richDialog() {
    FPE.modal({
      title: '富媒体 · 链接与附件',
      width: 560,
      body: `
        <div class="grid2">
          <button class="bigbtn" data-a="link"><b>添加网页链接</b><span>在页面上拖一个区域，点了会打开网址</span></button>
          <button class="bigbtn" data-a="attach"><b>嵌入附件</b><span>把文件塞进 PDF 里，别人打开能取出来</span></button>
        </div>
        <p class="hint">附件是真的写进 PDF 的（EmbeddedFile），Acrobat / 福昕都能在附件面板看到。</p>`,
      buttons: [{ label: '关闭' }],
      onMount: (w) => {
        w.querySelector('[data-a=link]').onclick = async () => {
          const url = await FPE.prompt('链接地址（要带 https://）', 'https://');
          if (!url || !/^https?:\/\//i.test(url)) { if (url) window.toast('地址要以 http(s):// 开头', true); return; }
          window.pendingLink = url;
          window.setTool('link');
          window.toast('在页面上拖一个能点的区域');
          w.remove();
        };
        w.querySelector('[data-a=attach]').onclick = async () => {
          const files = await pickFiles('*', true);
          if (!files.length) return;
          window.busy(true);
          try {
            const bytes = await window.buildPdf();
            const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
            for (const f of files) {
              const data = new Uint8Array(await f.arrayBuffer());
              await doc.attach(data, f.name, { mimeType: f.type || 'application/octet-stream' });
            }
            const out = await doc.save();
            const r = await FPE.saveAs(S().fileName.replace(/\.pdf$/i, '') + '-含附件.pdf', out, 'application/pdf');
            if (r && r.path) window.toast('已保存：' + r.path.split(/[\\/]/).pop());
          } catch (e) {
            window.toast('嵌入失败：' + e.message, true);
          } finally {
            window.busy(false);
          }
        };
      },
    });
  }

  /* ==================== 压缩 / 口令 / 属性 ==================== */
  function compressDialog() {
    FPE.modal({
      title: '压缩 PDF',
      width: 520,
      body: `<p class="hint">把每页重新压成图片再打包，扫描件效果最好；纯文字文档压完会变成图片（文字不可选）。</p>
        <div class="row2">
          <label>力度<select id="czL">
            <option value="low">狠一点（文件最小）</option>
            <option value="mid" selected>平衡（推荐）</option>
            <option value="high">轻一点（更清晰）</option>
          </select></label>
        </div>
        <div id="czOut" class="hint"></div>`,
      buttons: [
        { label: '取消' },
        {
          label: '开始压缩', primary: true,
          onClick: async (w) => {
            const out = w.querySelector('#czOut');
            out.textContent = '正在压缩…';
            try {
              const r = await FPE.exporting.compress(w.querySelector('#czL').value);
              if (r.worse) {
                out.innerHTML = `原 ${FPE.fmtBytes(r.before)} → 压后 ${FPE.fmtBytes(r.after)}。<br>`
                  + '<b>这份文档压不动</b>：它本来就是文字版 PDF（只存字形和指令），'
                  + '重排成图片只会更大。压缩只对扫描件/图片多的文件有效。';
                return false;
              }
              out.innerHTML = `原 ${FPE.fmtBytes(r.before)} → 压后 ${FPE.fmtBytes(r.after)}` +
                `（省 <b>${Math.max(0, 100 - Math.round(r.after / r.before * 100))}%</b>）`;
              await FPE.saveAs(r.name, r.bytes, 'application/pdf');
              return false;
            } catch (e) {
              out.textContent = '压缩失败：' + e.message;
              return false;
            }
          },
        },
      ],
    });
  }

  function protectDialog() {
    FPE.modal({
      title: '保护 · 给 PDF 加打开口令',
      width: 520,
      body: `<p class="hint">AES-256 加密，Acrobat、WPS、浏览器打开都要先输密码。</p>
        <label>打开口令（用户口令）<input id="pw1" class="mdl-input" type="password" /></label>
        <label>权限口令（可选，留空=同上）<input id="pw2" class="mdl-input" type="password" /></label>
        <label class="chk"><input id="pwShow" type="checkbox"/> 显示口令</label>`,
      buttons: [
        { label: '取消' },
        {
          label: '加密并另存', primary: true,
          onClick: async (w) => {
            const p1 = w.querySelector('#pw1').value;
            if (p1.length < 4) { window.toast('口令至少 4 位', true); return false; }
            window.busy(true);
            try {
              const bytes = await window.buildPdf();
              const enc = await FPE.exporting.protect(bytes, p1, w.querySelector('#pw2').value || p1);
              await FPE.saveAs(S().fileName.replace(/\.pdf$/i, '') + '-加密.pdf', enc, 'application/pdf');
              window.toast('已加密保存，记得口令');
            } catch (e) {
              window.toast('加密失败：' + e.message, true);
            } finally { window.busy(false); }
            return true;
          },
        },
      ],
      onMount: (w) => {
        w.querySelector('#pwShow').onchange = (e) => {
          w.querySelectorAll('input[type=password]').forEach((i) => { i.type = e.target.checked ? 'text' : 'password'; });
        };
      },
    });
  }

  async function propsDialog() {
    const rows = [];
    let meta = {};
    try {
      const lib = await PDFDocument.load(S().sources[0].bytes, { ignoreEncryption: true });
      meta = {
        title: lib.getTitle() || '', author: lib.getAuthor() || '',
        subject: lib.getSubject() || '', keywords: lib.getKeywords() || '',
        creator: lib.getCreator() || '', producer: lib.getProducer() || '',
        pages: lib.getPageCount(), created: lib.getCreationDate(),
      };
    } catch (_) {}
    FPE.modal({
      title: '文档属性',
      width: 560,
      body: `
        <div class="propgrid">
          <div><span>文件名</span><b>${escapeHtml(S().fileName)}</b></div>
          <div><span>页数</span><b>${S().pages.length}</b></div>
          <div><span>大小</span><b>${FPE.fmtBytes(S().fileSize)}</b></div>
          <div><span>内容改动</span><b>${FPE.content.editCount()} 处</b></div>
          <div><span>批注</span><b>${S().pages.reduce((n, p) => n + (p.annos || []).length, 0)} 个</b></div>
          <div><span>来源文档</span><b>${S().sources.length}</b></div>
        </div>
        <div class="sep2"></div>
        <label>标题<input id="mT" class="mdl-input" value="${escapeHtml(meta.title || '')}" /></label>
        <label>作者<input id="mA" class="mdl-input" value="${escapeHtml(meta.author || '')}" /></label>
        <label>主题<input id="mS" class="mdl-input" value="${escapeHtml(meta.subject || '')}" /></label>
        <label>关键词<input id="mK" class="mdl-input" value="${escapeHtml(meta.keywords || '')}" /></label>`,
      buttons: [
        { label: '关闭' },
        {
          label: '写入元数据', onClick: async (w) => {
            window.busy(true);
            try {
              const bytes = await window.buildPdf();
              const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
              doc.setTitle(w.querySelector('#mT').value);
              doc.setAuthor(w.querySelector('#mA').value);
              doc.setSubject(w.querySelector('#mS').value);
              doc.setKeywords(w.querySelector('#mK').value.split(/[,，;；\s]+/).filter(Boolean));
              const out = await doc.save();
              const r = await FPE.saveAs(S().fileName.replace(/\.pdf$/i, '') + '-元数据.pdf', out, 'application/pdf');
              if (r && r.path) window.toast('已保存');
            } catch (e) { window.toast(e.message, true); }
            finally { window.busy(false); }
          },
        },
      ],
    });
  }

  /* ==================== 批注汇总 ==================== */
  async function summaryDialog() {
    const items = [];
    S().pages.forEach((p, i) => {
      (p.annos || []).forEach((a) => {
        let txt = a.text || '';
        if (a.type === 'highlight') txt = '高亮标注';
        items.push({ page: i + 1, kind: a.type, text: txt });
      });
      (p.edits || []).forEach((e) => {
        items.push({ page: i + 1, kind: '内容修改', text: `原「${e.orig || ''}」→「${e.text || ''}」` });
      });
    });
    FPE.modal({
      title: `批注汇总 · ${items.length} 条`,
      width: 700,
      body: items.length
        ? `<div class="plist">${items.map((it) => `<div class="pl"><span class="pn">第 ${it.page} 页</span><span class="pk">${kindName(it.kind)}</span><span class="pt">${escapeHtml(it.text)}</span></div>`).join('')}</div>`
        : '<p class="hint">这份文档还没有批注或修改。</p>',
      buttons: [
        { label: '关闭' },
        {
          label: '导出汇总 Word', onClick: async () => {
            const blocks = [{
              heading: '批注与修改汇总',
              lines: items.map((it) => `第 ${it.page} 页 · ${kindName(it.kind)}：${it.text}`),
            }];
            const b = await FPE.docx({ blocks, title: S().fileName });
            await FPE.saveAs(S().fileName.replace(/\.pdf$/i, '') + '-批注汇总.docx', b);
          },
        },
      ],
    });
  }

  function kindName(k) {
    return { text: '文字', highlight: '高亮', rect: '矩形', pen: '画笔', image: '图片/签名', stamp: '图章', measure: '测量', link: '链接', field: '表单框' }[k] || k;
  }

  /* ==================== 组织页面（回到缩略图） ==================== */
  function organize() {
    document.body.classList.add('show-thumbs');
    const side = document.getElementById('side');
    if (side) side.classList.remove('collapsed');
    window.toast('拖动左侧缩略图可以重排，右键单页可以删/转/提取');
  }

  /* ==================== 批量：多个文件同一件事 ==================== */
  async function batchDialog() {
    const files = await pickFiles('.pdf', true);
    if (!files.length) return;
    FPE.modal({
      title: `批量处理 ${files.length} 个文件`,
      width: 560,
      body: `<p class="hint">不打开编辑器，直接对文件字节批量处理，处理完打包成一个 zip。</p>
        <label>要做的事
          <select id="btA">
            <option value="img">每个文件导出成 PNG（每页一张）</option>
            <option value="cmp">压缩（重排成 JPG，扫描件效果最好）</option>
            <option value="txt">只导出文字（每份一个 txt）</option>
          </select>
        </label>
        <div class="row2">
          <label>图片 DPI<input id="btD" class="mdl-input" type="number" value="150" min="72" max="300"/></label>
          <label>压缩力度<select id="btQ"><option value="low">狠</option><option value="mid" selected>中</option><option value="high">轻</option></select></label>
        </div>
        <div id="btOut" class="hint"></div>`,
      buttons: [
        { label: '取消' },
        {
          label: '开始', primary: true, keepOpen: true,
          onClick: async (w) => {
            const act = w.querySelector('#btA').value;
            const dpi = +w.querySelector('#btD').value || 150;
            const q = { low: 0.45, mid: 0.65, high: 0.82 }[w.querySelector('#btQ').value];
            const out = w.querySelector('#btOut');
            const results = [];
            for (let i = 0; i < files.length; i++) {
              out.textContent = `正在处理 ${i + 1}/${files.length}：${files[i].name}`;
              try {
                const bytes = new Uint8Array(await files[i].arrayBuffer());
                const base = files[i].name.replace(/\.pdf$/i, '');
                if (act === 'txt') {
                  const doc = await pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: 'vendor/cmaps/', cMapPacked: true }).promise;
                  const pages = await FPE.docText(doc);
                  const txt = pages.map((ls, n) => `【第 ${n + 1} 页】\n` + ls.join('\n')).join('\n\n');
                  results.push({ name: base + '.txt', data: new TextEncoder().encode(txt) });
                } else if (act === 'cmp') {
                  const doc = await pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: 'vendor/cmaps/', cMapPacked: true }).promise;
                  const outDoc = await PDFDocument.create();
                  for (let n = 1; n <= doc.numPages; n++) {
                    const page = await doc.getPage(n);
                    const vp = page.getViewport({ scale: dpi / 72 });
                    const c = document.createElement('canvas');
                    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
                    const ctx = c.getContext('2d', { alpha: false });
                    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
                    await page.render({ canvasContext: ctx, viewport: vp, background: '#fff' }).promise;
                    const jpg = await outDoc.embedJpg(FPE.dataUrlBytes(c.toDataURL('image/jpeg', q)));
                    const pt = page.view;
                    const p2 = outDoc.addPage([pt[2] - pt[0], pt[3] - pt[1]]);
                    p2.drawImage(jpg, { x: 0, y: 0, width: pt[2] - pt[0], height: pt[3] - pt[1] });
                  }
                  results.push({ name: base + '-压缩.pdf', data: await outDoc.save() });
                } else {
                  const doc = await pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: 'vendor/cmaps/', cMapPacked: true }).promise;
                  for (let n = 1; n <= doc.numPages; n++) {
                    const page = await doc.getPage(n);
                    const vp = page.getViewport({ scale: dpi / 72 });
                    const c = document.createElement('canvas');
                    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
                    const ctx = c.getContext('2d', { alpha: false });
                    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
                    await page.render({ canvasContext: ctx, viewport: vp, background: '#fff' }).promise;
                    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
                    results.push({
                      name: `${base}-第${String(n).padStart(2, '0')}页.png`,
                      data: new Uint8Array(await blob.arrayBuffer()),
                    });
                  }
                }
              } catch (e) {
                results.push({ name: files[i].name + '.错误.txt', data: new TextEncoder().encode('处理失败：' + e.message) });
              }
            }
            out.textContent = '正在打包…';
            const zip = await FPE.zip(results);
            out.innerHTML = `完成，共 ${results.length} 个结果文件（${FPE.fmtBytes(zip.length)}）`;
            await FPE.saveAs(`批量处理-${results.length}个文件.zip`, zip, 'application/zip');
            return false;
          },
        },
      ],
    });
  }

  /* ==================== 批量水印 ==================== */
  /* 逻辑与界面分离（红线 6）：真正干活的函数，逐份 load→画水印→save，一份失败不拖垮其他份 */
  async function batchWatermark(items, opts, onProgress) {
    const done = [], failed = [];
    const text = (opts && opts.text) || '内部资料';
    const size = (opts && opts.size) || 48;
    const alpha = (opts && opts.alpha) == null ? 0.16 : opts.alpha;
    const tile = !!(opts && opts.tile);
    const cnt = tile ? 3 : 1;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      try {
        if (onProgress) onProgress(i, items.length, it.name);
        const doc = await PDFDocument.load(it.bytes, { ignoreEncryption: true });
        const pages = doc.getPages();
        for (let p = 0; p < pages.length; p++) {
          const page = pages[p];
          const W = page.getWidth(), H = page.getHeight();
          for (let k = 0; k < cnt; k++) {
            const y = cnt === 1 ? H * 0.5 : H * (0.25 + k * 0.25);
            await FPE.drawRich(page, {
              x: W * 0.12, y, size, text, color: '#cbd5e1', font: 'sans', opacity: alpha,
            });
          }
        }
        const bytes = await doc.save();
        done.push({ name: it.name, bytes, pages: pages.length });
      } catch (e) {
        failed.push({ name: it.name, error: e && e.message ? e.message : String(e) });
      }
    }
    return { ok: failed.length === 0, done, failed };
  }

  /* 批量水印对话框：选多份 → 配参数 → 开始处理 → 逐份保存 */
  function batchWatermarkDialog() {
    let files = [];
    FPE.modal({
      title: '批量水印 · 多份 PDF 一次盖上同一句话',
      width: 620,
      body: `
        <p class="hint">选多份 PDF，一次盖上同一句话，逐份另存。处理过程不打开编辑器。</p>
        <div class="row2">
          <button class="btn" id="bwPick">选择 PDF 文件…</button>
          <span id="bwCount" class="hint">还没选文件</span>
        </div>
        <div id="bwList" class="plist" style="max-height:150px;overflow:auto"></div>
        <div class="sep2"></div>
        <label>水印文字<input id="bwT" class="mdl-input" value="内部资料" /></label>
        <div class="row2">
          <label>字号<input id="bwS" class="mdl-input" type="number" value="48" min="12" max="120" /></label>
          <label>浓度<input id="bwA" class="mdl-input" type="number" value="16" min="2" max="100" /></label>
        </div>
        <label class="chk"><input id="bwTile" type="checkbox"/> 上中下重复三处</label>
        <div id="bwProg" class="hint" style="margin-top:8px"></div>
        <div id="bwRes" class="plist" style="max-height:150px;overflow:auto"></div>`,
      buttons: [
        { label: '关闭' },
        {
          label: '开始处理', primary: true,
          onClick: async (w) => {
            if (!files.length) { window.toast('请先选择 PDF 文件', true); return false; }
            const prog = w.querySelector('#bwProg');
            const res = w.querySelector('#bwRes');
            res.innerHTML = '';
            const opts = {
              text: w.querySelector('#bwT').value || '内部资料',
              size: +w.querySelector('#bwS').value || 48,
              alpha: (+w.querySelector('#bwA').value || 16) / 100,
              tile: w.querySelector('#bwTile').checked,
            };
            prog.textContent = '正在处理 0/' + files.length + '…';
            window.busy(true);
            try {
              const r = await batchWatermark(files, opts, (i, n, name) => {
                prog.textContent = `正在处理 ${i + 1}/${n}：${name}`;
              });
              // 逐份另存
              for (const d of r.done) {
                await FPE.saveAs(d.name.replace(/\.pdf$/i, '') + '-水印.pdf', d.bytes, 'application/pdf');
              }
              let html = r.done.length ? `<div class="pl"><span class="pk" style="color:#0f766e">成功 ${r.done.length} 份</span><span class="pt">已逐份另存</span></div>` : '';
              for (const f of r.failed) {
                html += `<div class="pl"><span class="pn">${escapeHtml(f.name)}</span><span class="pk" style="color:#b91c1c">失败</span><span class="pt">${escapeHtml(f.error)}</span></div>`;
              }
              res.innerHTML = html || '<div class="pl"><span class="pt">没有可处理的文件</span></div>';
              prog.textContent = `完成：成功 ${r.done.length} 份，失败 ${r.failed.length} 份`;
            } catch (e) {
              prog.textContent = '处理出错：' + e.message;
            } finally {
              window.busy(false);
            }
            return false;
          },
        },
      ],
      onMount: (w) => {
        w.querySelector('#bwPick').onclick = async () => {
          const picked = await pickFiles('.pdf', true);
          if (!picked.length) return;
          files = [];
          for (const f of picked) {
            files.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
          }
          w.querySelector('#bwCount').textContent = `已选 ${files.length} 份`;
          w.querySelector('#bwList').innerHTML = files.map((f) =>
            `<div class="pl"><span class="pt">${escapeHtml(f.name)}</span></div>`).join('');
        };
      },
    });
  }

  /* ==================== 主页网格 ==================== */
  const ACTIONS = {
    create: createDialog,
    merge: mergeMany,
    organize,
    edit: () => window.enterContentMode(true),
    export: exportDialog,
    ocr: () => FPE.ocr.dialog(),
    rich: richDialog,
    sign: () => formDialog(),
    prepare: () => { window.setTool('field'); window.toast('在页面上拖一个框，就是别人要填的位置'); },
    esign: () => FPE.alert('「请求电子签名」需要服务器中转签署链接，本地版没有这条链路。\n\n可以这样替代：用「手写签名」自己签，或者把 PDF 发出去让对方签完发回。', '请求电子签名'),
    cert: async () => {
      const has = /\/Sig\b/.test(String.fromCharCode.apply(null, S().sources[0].bytes.subarray(0, 200000)));
      FPE.alert(has ? '这份文档里检测到数字签名信息，但它是否有效要在 Acrobat 里验证签章证书链。\n\n本工具不做证书签发（需要 CA 资质），只做查看与填写。'
        : '这份文档没有数字签名。\n\n数字签名需要 CA 证书（如 UKey），本地版不支持签发；需要法律效力的签署请用专业电子签平台。', '证书');
    },
    share: async () => {
      const r = await FPE.exporting.exportHtml();
      if (r && r.path) FPE.alert('已生成单文件网页版，可以直接发微信 / 邮件，手机点开就能看。\n\n位置：' + r.path, '分享');
    },
    sendcomment: summaryDialog,
    comment: () => { window.setTool('highlight'); window.toast('高亮工具已就绪，拖一下就给文字加高亮'); },
    stamp: stampDialog,
    compare: compareDialog,
    measure: () => { window.setTool('measure'); window.toast('测量：拖一条线量长度，再拖一个框量面积'); },
    pageno: decoDialog,
    header: decoDialog,
    watermark: decoDialog,
    compress: compressDialog,
    protect: protectDialog,
    props: propsDialog,
    batch: batchDialog,
    batchwm: batchWatermarkDialog,
    ocrimg: () => FPE.ocr.imageDialog(),
  };

  FPE.tools = {
    ACTIONS, createDialog, mergeMany, exportDialog, saveAsPdf, decoDialog, stampDialog,
    compareDialog, formDialog, signPad, richDialog, compressDialog, protectDialog,
    propsDialog, summaryDialog, organize, parseRange, addStamp, applyDeco, deco,
    lineDiff, wrapText, writeAt, batchWatermark, batchWatermarkDialog,
  };
  FPE.file = { saveAs: FPE.saveAs };
})();
