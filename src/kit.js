/* freepdfegit · 公共底座
 * 弹窗 / ZIP / DOCX / 中文字体 / 保存下载 都在这里，别在别的文件里重复实现。
 */
/* global PDFLib */
(function () {
  const FPE = (window.FPE = window.FPE || {});

  /* ============================ 弹窗 ============================ */
  FPE.modal = function (opts) {
    const host = document.getElementById('modal');
    const wrap = document.createElement('div');
    wrap.className = 'mdl-mask';
    wrap.innerHTML = `
      <div class="mdl" style="max-width:${opts.width || 560}px">
        <div class="mdl-head">
          <b>${opts.title || ''}</b>
          <button class="mdl-x" title="关闭">✕</button>
        </div>
        <div class="mdl-body">${opts.body || ''}</div>
        <div class="mdl-foot"></div>
      </div>`;
    host.appendChild(wrap);
    const foot = wrap.querySelector('.mdl-foot');
    const close = () => wrap.remove();
    wrap.querySelector('.mdl-x').onclick = close;
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });

    if (opts.buttons !== false) {
      const btns = opts.buttons || [{ label: '关闭' }];
      btns.forEach((b, i) => {
        const el = document.createElement('button');
        el.className = 'btn' + (b.primary ? ' btn-primary' : '') + (b.danger ? ' btn-danger' : '');
        el.textContent = b.label;
        el.onclick = async () => {
          if (b.onClick) {
            const r = await b.onClick(wrap);
            if (r === false) return;
          }
          if (b.keepOpen !== true) close();
        };
        foot.appendChild(el);
        if (i === btns.length - 1 && b.primary) setTimeout(() => el.focus(), 40);
      });
    } else {
      foot.remove();
    }
    if (opts.onMount) opts.onMount(wrap, close);
    return { el: wrap, close, $: (s) => wrap.querySelector(s) };
  };

  FPE.alert = (msg, title) =>
    FPE.modal({
      title: title || '提示', width: 460,
      body: `<p class="mdl-p">${String(msg).replace(/\n/g, '<br>')}</p>`,
      buttons: [{ label: '知道了', primary: true }],
    });

  FPE.confirm = (msg, title) =>
    new Promise((res) => {
      let done = false;
      const m = FPE.modal({
        title: title || '确认', width: 460,
        body: `<p class="mdl-p">${String(msg).replace(/\n/g, '<br>')}</p>`,
        buttons: [
          { label: '取消', onClick: () => { done = true; res(false); } },
          { label: '确定', primary: true, onClick: () => { done = true; res(true); } },
        ],
      });
      m.el.addEventListener('DOMNodeRemoved', () => { if (!done) res(false); });
    });

  FPE.prompt = (msg, def, title) =>
    new Promise((res) => {
      let done = false;
      FPE.modal({
        title: title || '请输入', width: 480,
        body: `<p class="mdl-p">${msg}</p><input class="mdl-input" value="${def == null ? '' : def}" />`,
        buttons: [
          { label: '取消', onClick: () => { done = true; res(null); } },
          { label: '确定', primary: true, onClick: (w) => { done = true; res(w.querySelector('.mdl-input').value); } },
        ],
        onMount: (w) => {
          const i = w.querySelector('.mdl-input');
          i.focus(); i.select();
          i.onkeydown = (e) => {
            if (e.key === 'Enter') { done = true; res(i.value); w.remove(); }
          };
        },
      }).el.addEventListener('DOMNodeRemoved', () => { if (!done) res(null); });
    });

  /* 进度条：progress('正在导出 3/10') / progress(null) 收起 */
  FPE.progress = function (text, frac) {
    let el = document.querySelector('.fpe-prog');
    if (text == null) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.className = 'fpe-prog';
      el.innerHTML = '<div class="fpe-prog-t"></div><div class="fpe-prog-bar"><i></i></div>';
      document.body.appendChild(el);
    }
    el.querySelector('.fpe-prog-t').textContent = text;
    el.querySelector('i').style.width = Math.round((frac || 0) * 100) + '%';
  };

  /* ============================ 字节小工具 ============================ */
  FPE.b64 = (bytes) => {
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s);
  };
  FPE.unb64 = (s) => {
    const bin = atob(s);
    const a = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return a;
  };
  FPE.dataUrlBytes = (url) => FPE.unb64(String(url).split(',')[1] || '');
  FPE.fmtBytes = (n) => {
    if (!n) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  };
  FPE.dateStamp = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  };

  /* ============================ 保存 / 另存为 ============================ */
  async function saveViaServer(name, bytes) {
    try {
      const r = await fetch('/api/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, data: FPE.b64(bytes) }),
      });
      if (!r.ok) return '';
      const j = await r.json();
      return j.ok ? j.path : '';
    } catch (_) { return ''; }
  }

  /* 另存为：优先弹系统保存框（Electron 原生对话框），其次浏览器的文件选择器，最后下载 */
  FPE.saveAs = async function (name, data, mime) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (window.fpeNative && window.fpeNative.saveAs) {
      try {
        const r = await window.fpeNative.saveAs(name, FPE.b64(bytes));
        if (r && r.ok) return { path: r.path, native: true };
        if (r && r.canceled) return { canceled: true };
      } catch (_) { /* 落回下面 */ }
    }
    if (window.showSaveFilePicker && window.isSecureContext) {
      try {
        const h = await window.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: name.split('.').pop().toUpperCase(), accept: { [mime || 'application/octet-stream']: ['.' + name.split('.').pop()] } }],
        });
        const w = await h.createWritable();
        await w.write(bytes);
        await w.close();
        return { path: h.name, native: true };
      } catch (e) {
        if (e && e.name === 'AbortError') return { canceled: true };
      }
    }
    const p = await saveViaServer(name, bytes);
    if (p) return { path: p };
    const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return { path: '', downloaded: true };
  };

  /* 快速保存（不弹框）：先写 output/，没有服务就走下载 */
  FPE.saveQuick = async function (name, data, mime) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const p = await saveViaServer(name, bytes);
    if (p) return { path: p };
    const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return { path: '', downloaded: true };
  };

  /* ============================ ZIP 写入器 ============================ */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  async function deflateRaw(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    try {
      const cs = new CompressionStream('deflate-raw');
      const stream = new Blob([bytes]).stream().pipeThrough(cs);
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch (_) { return null; }
  }

  /* files: [{name, data:Uint8Array}] → Uint8Array(zip) */
  FPE.zip = async function (files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
      const nameBytes = enc.encode(f.name);
      const data = f.data;
      const crc = crc32(data);
      let comp = null;
      let method = 0;
      if (!f.store && data.length > 64) {
        comp = await deflateRaw(data);
        if (comp && comp.length < data.length) method = 8;
      }
      const body = method === 8 ? comp : data;
      const local = new Uint8Array(30 + nameBytes.length);
      const dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true);      // UTF-8 文件名
      dv.setUint16(8, method, true);
      dv.setUint16(10, 0, true);
      dv.setUint16(12, 0x21, true);       // 1980-01-01
      dv.setUint32(14, crc, true);
      dv.setUint32(18, body.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, nameBytes.length, true);
      dv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      const cen = new Uint8Array(46 + nameBytes.length);
      const dv2 = new DataView(cen.buffer);
      dv2.setUint32(0, 0x02014b50, true);
      dv2.setUint16(4, 20, true);
      dv2.setUint16(6, 20, true);
      dv2.setUint16(8, 0x0800, true);
      dv2.setUint16(10, method, true);
      dv2.setUint16(12, 0, true);
      dv2.setUint16(14, 0x21, true);
      dv2.setUint32(16, crc, true);
      dv2.setUint32(20, body.length, true);
      dv2.setUint32(24, data.length, true);
      dv2.setUint16(28, nameBytes.length, true);
      dv2.setUint32(42, offset, true);
      cen.set(nameBytes, 46);

      parts.push(local, body);
      central.push(cen);
      offset += local.length + body.length;
    }
    const cenSize = central.reduce((a, b) => a + b.length, 0);
    const end = new Uint8Array(22);
    const dv3 = new DataView(end.buffer);
    dv3.setUint32(0, 0x06054b50, true);
    dv3.setUint16(8, files.length, true);
    dv3.setUint16(10, files.length, true);
    dv3.setUint32(12, cenSize, true);
    dv3.setUint32(16, offset, true);
    const all = [...parts, ...central, end];
    const total = all.reduce((a, b) => a + b.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of all) { out.set(p, o); o += p.length; }
    return out;
  };

  /* ============================ DOCX 生成 ============================ */
  const esc = (s) => String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/\t/g, '    ');

  function paraXml(text, opt) {
    const o = opt || {};
    const runs = (text || '').split('\n').map((ln) =>
      `<w:r><w:rPr>${o.size ? `<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>` : ''}
        ${o.mono ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : ''}
      </w:rPr><w:t xml:space="preserve">${esc(ln)}</w:t></w:r>`).join('<w:br/>');
    return `<w:p><w:pPr><w:spacing w:after="${o.after == null ? 120 : o.after}" w:line="300" w:lineRule="auto"/></w:pPr>${runs || '<w:r><w:t xml:space="preserve"></w:t></w:r>'}</w:p>`;
  }

  /* 图片版：每页一张图，长边不超 maxEmu 宽 */
  function imageXml(rid, wPx, hPx, pageW) {
    const EMU = 9525;
    const maxW = Math.min(pageW, 6.2) * 914400 / 914400; // 英寸无关，直接用 pt 换算
    // pageW 单位 pt，1in=72pt=914400emu
    const wEmu = pageW ? Math.round(pageW * 12700) : 6000000;
    let w = wEmu, h = Math.round(w * hPx / wPx);
    const maxH = 9.2 * 914400 / 1; // 9.2in 高
    if (h > maxH) { h = maxH; w = Math.round(h * wPx / hPx); }
    return `<w:p><w:pPr><w:spacing w:after="0"/><w:jc w:val="center"/></w:pPr><w:r><w:drawing>
      <wp:inline distT="0" distB="0" distL="0" distR="0">
        <wp:extent cx="${w}" cy="${h}"/><wp:docPr id="${rid}" name="page-${rid}"/>
        <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:nvPicPr><pic:cNvPr id="${rid}" name="p${rid}.png"/><pic:cNvPicPr/></pic:nvPicPr>
              <pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
              <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
                <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
            </pic:pic>
          </a:graphicData>
        </a:graphic>
      </wp:inline></w:drawing></w:r></w:p>`;
  }

  /* blocks: [{title, lines:[string]}]  或  pages:[{png:Uint8Array,w,h,ptW}] */
  FPE.docx = async function (opts) {
    const enc = new TextEncoder();
    const files = [];
    const paragraphs = [];
    let media = [];
    let rid = 100;

    if (opts.pages && opts.pages.length) {
      for (const p of opts.pages) {
        if (opts.title) paragraphs.push(paraXml(opts.title, { size: 22, after: 240 }));
        if (opts.textFirst && p.lines) {
          p.lines.forEach((ln) => paragraphs.push(paraXml(ln, { size: 21 })));
        }
        const id = ++rid;
        media.push({ id, data: p.png });
        paragraphs.push(imageXml(id, p.w, p.h, p.ptW || 595));
        if (opts.pageBreak !== false) {
          paragraphs.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
        }
      }
    } else {
      if (opts.title) paragraphs.push(paraXml(opts.title, { size: 22, after: 240 }));
      for (const b of opts.blocks || []) {
        if (b.heading) paragraphs.push(paraXml(b.heading, { size: 18, after: 120 }));
        for (const ln of b.lines || []) paragraphs.push(paraXml(ln, { size: 21 }));
        if (b.pageBreak) paragraphs.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      }
    }

    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<w:body>${paragraphs.join('')}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>
</w:body></w:document>`;

    files.push({
      name: '[Content_Types].xml',
      data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`),
    });
    files.push({
      name: '_rels/.rels',
      data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`),
    });
    files.push({
      name: 'word/styles.xml',
      data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr>
<w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="Microsoft YaHei" w:cs="Microsoft YaHei"/>
<w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>`),
    });
    let rels = '';
    for (const m of media) {
      files.push({ name: `word/media/p${m.id}.png`, data: m.data, store: true });
      rels += `<Relationship Id="rId${m.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/p${m.id}.png"/>`;
    }
    files.push({
      name: 'word/_rels/document.xml.rels',
      data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
${rels}</Relationships>`),
    });
    files.push({ name: 'word/document.xml', data: enc.encode(docXml) });
    return FPE.zip(files);
  };

  /* ============================ 中文字体 ============================ */
  const fontCache = {};
  /* 拿到一个可嵌入 pdf-lib 的中文字体（黑体），拿不到就返回 null */
  FPE.cjkFont = async function (doc, which) {
    const key = which || 'hei';
    if (fontCache[key] === null) return null;
    if (fontCache[key] && fontCache[key].doc === doc) return fontCache[key].font;
    try {
      const r = await fetch('/api/font?name=' + key);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      // pdf-lib 不认 ttf，得先挂 fontkit；这一步漏了会静默失败（字画不出来）
      if (window.fontkit && !doc.__fk) {
        try {
          doc.registerFontkit(window.fontkit.default || window.fontkit);
          doc.__fk = true;
        } catch (e) { console.warn('registerFontkit', e.message); }
      }
      const bytes = new Uint8Array(await r.arrayBuffer());
      const font = await doc.embedFont(bytes, { subset: true });
      fontCache[key] = { doc, font };
      return font;
    } catch (e) {
      console.warn('中文字体没拿到，退回图片贴字', e);
      fontCache[key] = null;
      return null;
    }
  };
  FPE._fontCache = fontCache;

  /* 把一个字体缓存清掉（换文档后要重新 embed） */
  FPE.resetFonts = function () { for (const k of Object.keys(fontCache)) delete fontCache[k]; };
})();
