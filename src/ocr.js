/* freepdfegit · 扫描件识别（OCR）
 * 两条路：
 *   1. 视觉大模型（默认，走本机服务 /api/ocr 转发，中文截图准确率高）
 *   2. 纯本地：PDF 本身带文字的直接抽文本，不花钱也不联网
 * 识别结果可以存 TXT/Word，也可以贴回页面做成"可搜索文字层"。
 */
/* global FPE, PDFLib */
(function () {
  const FPE = window.FPE;
  const S = () => window.S;
  const LS_KEY = 'fpe.ocr';

  const DEFAULTS = {
    baseUrl: 'https://developer.amd.com.cn/radeon/api/v1',
    model: 'MiniCPM-V-4.7-35B-A3B',
    key: 'rc-9bbd0fc89202a033f8ac452d4a94a4b85a5f6a913bdf3720',
    dpi: 150,
    prompt: '请把这张图片里的所有文字按原样逐行输出，保留换行和标点。不要翻译、不要解释、不要加任何说明文字。如果某处看不清就跳过。',
  };

  function cfg() {
    try {
      return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(LS_KEY) || '{}'));
    } catch (_) { return { ...DEFAULTS }; }
  }
  function saveCfg(o) {
    localStorage.setItem(LS_KEY, JSON.stringify(Object.assign(cfg(), o)));
  }

  async function ocrDataUrl(dataUrl, opt) {
    const c = Object.assign({}, cfg(), opt || {});
    const r = await fetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image: dataUrl, model: c.model, baseUrl: c.baseUrl, key: c.key, prompt: c.prompt,
      }),
    });
    const j = await r.json().catch(() => ({ ok: false, error: '返回不是 JSON' }));
    if (!j.ok) throw new Error(j.error || '识别失败');
    return String(j.text || '').trim();
  }

  async function pageDataUrl(pg, dpi) {
    const { canvas } = await FPE.exporting.pageCanvas(pg, dpi || cfg().dpi);
    return canvas.toDataURL('image/jpeg', 0.9);
  }

  /* 逐页识别 */
  async function runPages(pages, onProgress) {
    const out = [];
    for (let i = 0; i < pages.length; i++) {
      if (onProgress) onProgress(i, pages.length);
      const url = await pageDataUrl(pages[i]);
      let text = '';
      try {
        text = await ocrDataUrl(url);
      } catch (e) {
        text = '（第 ' + (i + 1) + ' 页识别失败：' + e.message + '）';
      }
      out.push({ page: S().pages.indexOf(pages[i]) + 1, text });
    }
    return out;
  }

  /* 把识别文字贴成文字层：默认几乎透明，只为能搜到/能复制 */
  async function attachLayer(pg, text, opacity) {
    const lines = String(text).split('\n').map((s) => s.trim()).filter(Boolean);
    if (!lines.length) return 0;
    const wrap = document.querySelector(`.page-wrap[data-id="${pg.id}"]`);
    const page = wrap && wrap._page;
    if (!page) return 0;
    const vp = page.getViewport({ scale: 1, rotation: window.normRot ? window.normRot(page.rotate + pg.rot) : 0 });
    const w = vp.width, h = vp.height;
    const n = lines.length;
    const lineH = Math.min(h * 0.9 / n, 28);
    const size = Math.max(5, lineH * 0.72);
    pg.edits = pg.edits || [];
    let y = h - Math.max(24, lineH);
    for (const ln of lines) {
      pg.edits.push({
        id: 'ocr' + Math.random().toString(36).slice(2, 9),
        bx: w * 0.06, by: y, bw: Math.max(10, ln.length * size * 0.95),
        size, text: ln, orig: '', font: 'sans',
        color: '#111111', bg: '#ffffff', ghost: true, opacity: opacity == null ? 0.02 : opacity,
      });
      y -= lineH;
      if (y < 12) break;
    }
    if (wrap && wrap._vp && FPE.content) await FPE.content.openPage(wrap);
    return lines.length;
  }

  /* ---------------- 对话框 ---------------- */
  function dialog(presetMode) {
    const c = cfg();
    const pagesAll = S().pages.length;
    const body = `
      <div class="row2">
        <label>识别范围
          <select id="ocRange">
            <option value="all">全部 ${pagesAll} 页</option>
            <option value="cur">当前第 ${S().cur + 1} 页</option>
            <option value="range">指定页码…</option>
          </select>
        </label>
        <label id="ocRangeWrap" style="display:none">页码<input id="ocPages" class="mdl-input" value="1-${pagesAll}" placeholder="例：1-3,5" /></label>
      </div>
      <details class="oc-adv">
        <summary>识别设置（调用哪家视觉模型 / 分辨率）</summary>
        <label>Base URL<input id="ocBase" class="mdl-input" value="${c.baseUrl}" /></label>
        <label>模型<input id="ocModel" class="mdl-input" value="${c.model}" /></label>
        <label>Key<input id="ocKey" class="mdl-input" value="${c.key}" /></label>
        <label>分辨率 DPI<input id="ocDpi" class="mdl-input" type="number" value="${c.dpi}" min="72" max="300" /></label>
        <label>提示词<textarea id="ocPrompt" class="mdl-input" rows="3">${c.prompt}</textarea></label>
      </details>
      <div id="ocOut" class="oc-out">识别结果会显示在这里。第一次跑要等几秒到十几秒（大模型在排队）。</div>`;

    const m = FPE.modal({
      title: '扫描和 OCR · 识别图片里的文字',
      width: 720,
      body,
      buttons: [
        { label: '关闭' },
        {
          label: '开始识别', primary: true, keepOpen: true,
          onClick: async (w) => {
            const range = w.querySelector('#ocRange').value;
            let list = S().pages.slice();
            if (range === 'cur') list = [S().pages[S().cur]];
            if (range === 'range') list = pickRange(w.querySelector('#ocPages').value);
            if (!list.length) { window.toast('没有可识别的页', true); return false; }
            saveCfg({
              baseUrl: w.querySelector('#ocBase').value.trim(),
              model: w.querySelector('#ocModel').value.trim(),
              key: w.querySelector('#ocKey').value.trim(),
              dpi: +w.querySelector('#ocDpi').value || 150,
              prompt: w.querySelector('#ocPrompt').value,
            });
            const out = w.querySelector('#ocOut');
            out.textContent = '正在识别…';
            const res = await runPages(list, (i, n) => {
              out.textContent = `正在识别第 ${i + 1}/${n} 页…`;
            });
            out.innerHTML = res.map((r) => `<div class="oc-pg"><b>第 ${r.page} 页</b><pre>${esc(r.text)}</pre></div>`).join('');
            out.dataset.text = res.map((r) => `【第 ${r.page} 页】\n${r.text}`).join('\n\n');
            out.dataset.map = JSON.stringify(res.map((r) => ({ id: list[res.indexOf(r)] ? null : null })));
            out.scrollTop = 0;
            const foot = w.querySelector('.mdl-foot');
            if (!foot.querySelector('[data-after]')) {
              const btns = [
                ['保存 TXT', () => window.FPE.saveAs((S().fileName || 'ocr').replace(/\.pdf$/i, '') + '-识别文字.txt', new TextEncoder().encode(out.dataset.text || ''), 'text/plain')],
                ['保存 Word', async () => {
                  const blocks = res.map((r) => ({ heading: '第 ' + r.page + ' 页', lines: r.text.split('\n') }));
                  const bytes = await FPE.docx({ blocks });
                  return FPE.saveAs((S().fileName || 'ocr').replace(/\.pdf$/i, '') + '-识别文字.docx', bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
                }],
                ['贴成可搜索文字层', async () => {
                  let n = 0;
                  for (let i = 0; i < res.length; i++) n += await attachLayer(list[i], res[i].text, 0.02);
                  window.toast(`已把 ${n} 行文字贴成文字层（几乎透明，能被搜索到）`);
                  window.dispatchEvent(new CustomEvent('fpe:edits', {}));
                }],
              ];
              btns.forEach(([label, fn]) => {
                const b = document.createElement('button');
                b.className = 'btn';
                b.dataset.after = '1';
                b.textContent = label;
                b.onclick = () => fn();
                foot.insertBefore(b, foot.firstChild);
              });
            }
            return false;
          },
        },
      ],
      onMount: (w) => {
        const sel = w.querySelector('#ocRange');
        sel.onchange = () => {
          w.querySelector('#ocRangeWrap').style.display = sel.value === 'range' ? '' : 'none';
        };
      },
    });

    function pickRange(txt) {
      const want = new Set();
      for (const part of String(txt).split(/[,，\s]+/).filter(Boolean)) {
        const mm = /^(\d+)\s*-\s*(\d+)$/.exec(part);
        if (mm) {
          for (let i = Math.min(+mm[1], +mm[2]); i <= Math.max(+mm[1], +mm[2]); i++) want.add(i - 1);
        } else if (/^\d+$/.test(part)) want.add(+part - 1);
      }
      return [...want].sort((a, b) => a - b).map((i) => S().pages[i]).filter(Boolean);
    }
    return m;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* 单独的图片识别：选一张图 → 出文字 */
  function imageDialog() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    inp.multiple = true;
    inp.onchange = async () => {
      const files = Array.from(inp.files || []);
      if (!files.length) return;
      const m = FPE.modal({
        title: '识别图片里的文字',
        width: 700,
        body: `<div class="oc-out" id="ocOut2">正在识别 ${files.length} 张图…</div>`,
        buttons: [{ label: '关闭' }],
      });
      const out = m.$('#ocOut2');
      const texts = [];
      for (let i = 0; i < files.length; i++) {
        out.textContent = `正在识别第 ${i + 1}/${files.length} 张…`;
        const url = await new Promise((res) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.readAsDataURL(files[i]);
        });
        try {
          texts.push(`【${files[i].name}】\n` + await ocrDataUrl(url));
        } catch (e) {
          texts.push(`【${files[i].name}】识别失败：${e.message}`);
        }
      }
      out.innerHTML = `<pre>${esc(texts.join('\n\n'))}</pre>`;
      const b = document.createElement('button');
      b.className = 'btn';
      b.textContent = '保存 TXT';
      b.onclick = () => FPE.saveAs('图片识别文字.txt', new TextEncoder().encode(texts.join('\n\n')), 'text/plain');
      m.el.querySelector('.mdl-foot').insertBefore(b, m.el.querySelector('.mdl-foot').firstChild);
    };
    inp.click();
  }

  FPE.ocr = { cfg, saveCfg, ocrDataUrl, runPages, dialog, imageDialog, attachLayer };
})();
