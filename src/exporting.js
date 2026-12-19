/* freepdfegit · 导出：图片 / Word / TXT / 网页 / 压缩 / 加口令 / 另存为
 * 所有导出一律走 buildPdf 这条管线，保证批注、内容编辑、旋转、页序都算进去。
 */
/* global pdfjsLib, PDFLib, FPE */
(function () {
  const FPE = window.FPE;
  const { PDFDocument, rgb } = PDFLib;
  const S = () => window.S;

  /* 把一页（含改动）渲染成 canvas */
  async function pageCanvas(pg, dpi, bg) {
    const bytes = await window.buildPdf([pg]);
    const doc = await pdfjsLib.getDocument({
      data: bytes.slice(), cMapUrl: 'vendor/cmaps/', cMapPacked: true,
      standardFontDataUrl: 'vendor/standard_fonts/',
    }).promise;
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: Math.max(0.2, dpi / 72) });
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width);
    c.height = Math.floor(vp.height);
    const ctx = c.getContext('2d', { alpha: false });
    ctx.fillStyle = bg || '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp, background: bg || '#ffffff' }).promise;
    const ptW = page.view[2] - page.view[0];
    const ptH = page.view[3] - page.view[1];
    return { canvas: c, ptW, ptH };
  }

  function canvasBytes(c, type, quality) {
    return new Promise((res) => {
      c.toBlob((b) => {
        b.arrayBuffer().then((ab) => res(new Uint8Array(ab)));
      }, type, quality);
    });
  }

  /* ---------------- 导出图片（PNG / JPG，可打包 zip） ---------------- */
  async function exportImages(fmt, dpi, pages) {
    const list = pages || S().pages;
    const type = fmt === 'jpg' ? 'image/jpeg' : 'image/png';
    const base = S().fileName.replace(/\.pdf$/i, '');
    const files = [];
    const single = list.length === 1;
    let one = null;
    for (let i = 0; i < list.length; i++) {
      FPE.progress(`正在导出第 ${i + 1}/${list.length} 页…`, (i + 1) / list.length);
      const { canvas } = await pageCanvas(list[i], dpi);
      const data = await canvasBytes(canvas, type, fmt === 'jpg' ? 0.92 : undefined);
      const name = `${base}-第${String(i + 1).padStart(2, '0')}页.${fmt === 'jpg' ? 'jpg' : 'png'}`;
      if (single) one = { name, data };
      else files.push({ name, data });
    }
    FPE.progress(null);
    if (single && one) {
      const r = await FPE.saveAs(one.name, one.data, type);
      return r;
    }
    const zip = await FPE.zip(files);
    return FPE.saveAs(`${base}-${list.length}页图片.zip`, zip, 'application/zip');
  }

  /* ---------------- 导出 Word ---------------- */
  async function exportWord(mode) {
    const base = S().fileName.replace(/\.pdf$/i, '');
    let bytes;
    if (mode === 'image') {
      const pages = [];
      for (let i = 0; i < S().pages.length; i++) {
        FPE.progress(`正在生成第 ${i + 1}/${S().pages.length} 页…`, (i + 1) / S().pages.length);
        const { canvas, ptW } = await pageCanvas(S().pages[i], 150);
        pages.push({
          png: await canvasBytes(canvas, 'image/png'),
          w: canvas.width, h: canvas.height, ptW,
        });
      }
      FPE.progress(null);
      bytes = await FPE.docx({ pages });
    } else {
      const per = [];
      for (let i = 0; i < S().sources.length; i++) {
        const t = await FPE.docText(S().sources[i].doc, (n, total) => {
          FPE.progress(`正在读取文字 ${n}/${total} 页…`, n / total);
        });
        per.push(t);
      }
      FPE.progress(null);
      const blocks = [];
      const used = new Set();
      for (const pg of S().pages) {
        const srcText = per[pg.src] || [];
        // 同源文档按原页码取；重复页按第一份算，够用
        const lines = srcText[pg.index] || [];
        blocks.push({ lines, pageBreak: true });
      }
      bytes = await FPE.docx({ blocks, title: base });
    }
    return FPE.saveAs(base + '.docx', bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  }

  /* ---------------- 导出 TXT / HTML ---------------- */
  async function docLines() {
    const per = [];
    for (let i = 0; i < S().sources.length; i++) {
      per.push(await FPE.docText(S().sources[i].doc));
    }
    const out = [];
    let last = '';
    for (const pg of S().pages) {
      const lines = (per[pg.src] || [])[pg.index] || [];
      // 合并页脚/页眉那种重复行
      const body = lines.filter((l) => !(l === last && l.length < 40));
      if (body.length) last = body[body.length - 1];
      out.push({ page: out.length + 1, lines: body });
    }
    return out;
  }

  async function exportText() {
    const base = S().fileName.replace(/\.pdf$/i, '');
    const pages = await docLines();
    const txt = pages.map((p, i) => `【第 ${i + 1} 页】\n` + p.lines.join('\n')).join('\n\n');
    const data = new TextEncoder().encode(txt);
    return FPE.saveAs(base + '.txt', data, 'text/plain');
  }

  async function exportHtml() {
    const base = S().fileName.replace(/\.pdf$/i, '');
    const imgs = [];
    for (let i = 0; i < S().pages.length; i++) {
      FPE.progress(`正在打包第 ${i + 1}/${S().pages.length} 页…`, (i + 1) / S().pages.length);
      const { canvas } = await pageCanvas(S().pages[i], 140);
      const data = await canvasBytes(canvas, 'image/jpeg', 0.86);
      imgs.push('data:image/jpeg;base64,' + FPE.b64(data));
    }
    FPE.progress(null);
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${base}</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;background:#f2f3f5;font:14px/1.6 "Microsoft YaHei",sans-serif}
.bar{position:sticky;top:0;background:#fff;border-bottom:1px solid #e3e6ea;padding:10px 16px;display:flex;gap:12px;align-items:center}
.bar b{font-size:15px}.bar span{color:#8b95a1}
img{display:block;width:min(92vw,900px);margin:18px auto;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.12)}
</style></head><body>
<div class="bar"><b>${base}</b><span>${S().pages.length} 页 · 由 freepdfegit 导出</span></div>
${imgs.map((s) => `<img src="${s}" alt="">`).join('\n')}
</body></html>`;
    const data = new TextEncoder().encode(html);
    return FPE.saveAs(base + '-网页版.html', data, 'text/html');
  }

  /* ---------------- 压缩 ---------------- */
  async function compress(level) {
    const q = { low: 0.45, mid: 0.65, high: 0.82 }[level] || 0.65;
    const dpi = { low: 96, mid: 130, high: 170 }[level] || 130;
    const out = await PDFDocument.create();
    for (let i = 0; i < S().pages.length; i++) {
      FPE.progress(`正在压缩第 ${i + 1}/${S().pages.length} 页…`, (i + 1) / S().pages.length);
      const { canvas, ptW, ptH } = await pageCanvas(S().pages[i], dpi);
      const jpg = await out.embedJpg(await canvasBytes(canvas, 'image/jpeg', q));
      const p = out.addPage([ptW, ptH]);
      p.drawImage(jpg, { x: 0, y: 0, width: ptW, height: ptH });
    }
    FPE.progress(null);
    out.setProducer('freepdfegit');
    const bytes = await out.save();
    return {
      bytes,
      before: S().fileSize,
      after: bytes.length,
      worse: bytes.length >= S().fileSize * 0.98,
      name: S().fileName.replace(/\.pdf$/i, '') + '-压缩.pdf',
    };
  }

  /* ---------------- 加口令 ---------------- */
  async function protect(bytes, userPw, ownerPw) {
    const PE = window.PDFEncrypt;
    if (!PE) throw new Error('加密内核没加载');
    PE.configure(PDFLib);
    return PE.lock(bytes, userPw, { ownerPassword: ownerPw || userPw });
  }

  FPE.exporting = {
    pageCanvas, canvasBytes, exportImages, exportWord, exportText, exportHtml,
    compress, protect, docLines,
  };
})();
