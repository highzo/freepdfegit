/* 自动化验收接口 —— 只在地址带 ?e2e=1 时挂出来。
 *
 * 为什么要有它：智能体改完 UI 不能靠「点了一下没报错」就说做完了。
 * 这里给三样东西，让它能真的自证：
 *   1. 输入：把 PDF 字节直接塞进来（不弹文件选择框）
 *   2. 触发：按入口名调 ACTIONS 里的函数（等价于点那个 tile）
 *   3. 产出：把导出的字节取回去，并且能读回文字层核对
 * 全是“通用手段”，不含任何业务判断 —— 加没加水印由它自己读回来断言，
 * 别在这份文件里写「水印一定成功」这种自欺欺人的话。
 */
(function () {
  if (!/[?&]e2e=1/.test(location.search)) return;
  const FPE = window.FPE;

  const b64ToBytes = (b64) => {
    const s = String(b64 || '').replace(/^data:[^,]*,/, '');
    const bin = atob(s);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  };
  const bytesToB64 = (u8) => {
    let s = '';
    const CH = 0x8000;                       // 分块，别把调用栈撑爆
    for (let i = 0; i < u8.length; i += CH) {
      s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    }
    return btoa(s);
  };
  const ready = async (ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (typeof S !== 'undefined' && typeof buildPdf === 'function') return true;
      await new Promise((r) => setTimeout(r, 80));
    }
    throw new Error('页面没准备好（S / buildPdf 不在）');
  };

  const api = {
    version: '1.3.0',

    /* ---- 造一份样本（免去找测试文件的麻烦）---- */
    async makeSample(pages = 3, label = 'Sample') {
      const doc = await PDFLib.PDFDocument.create();
      const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
      const n = Math.max(1, Math.min(20, Number(pages) || 3));
      for (let i = 1; i <= n; i++) {
        const p = doc.addPage([595, 842]);
        p.drawText(`${label} - page ${i} / ${n}`, { x: 60, y: 780, size: 18, font });
        p.drawText('The quick brown fox jumps over the lazy dog.', { x: 60, y: 745, size: 11, font });
      }
      return bytesToB64(await doc.save());
    },

    /* ---- 输入 ---- */
    async open(b64, name) {
      await ready();
      await openBytes(b64ToBytes(b64), name || 'e2e.pdf');
      return api.state();
    },
    async merge(b64, name) {                 // 追加一份，模拟“合并文件”
      await ready();
      const f = new File([b64ToBytes(b64)], name || 'more.pdf', { type: 'application/pdf' });
      await mergeFile(f);
      return api.state();
    },

    /* ---- 触发 ---- */
    actions() { return Object.keys(FPE.tools.ACTIONS); },
    async tile(id) {                         // 等价于点某个功能入口
      await ready();
      const fn = FPE.tools.ACTIONS[id];
      if (!fn) throw new Error('没有这个入口：' + id + '（可用：' + api.actions().join(',') + '）');
      const r = await fn();
      return { ok: true, id, result: (r && typeof r === 'object') ? r : String(r == null ? '' : r) };
    },
    /* 直接调 FPE.tools 上的函数（给“逻辑与界面分离”的功能自证用） */
    async call(fn, ...args) {
      await ready();
      const f = FPE.tools[fn];
      if (typeof f !== 'function') throw new Error('FPE.tools.' + fn + ' 不存在');
      return await f(...args);
    },

    /* ---- 产出 ---- */
    async exportB64() {
      await ready();
      const bytes = await buildPdf();
      return bytesToB64(bytes);
    },
    /* 读回一份 PDF 的文字层（判水印/页眉有没有真的写进去） */
    async textOf(b64, password) {
      const doc = await pdfjsLib.getDocument({
        data: b64ToBytes(b64).slice(),
        password: password || '',
        cMapUrl: 'vendor/cmaps/', cMapPacked: true,
        standardFontDataUrl: 'vendor/standard_fonts/',
      }).promise;
      const pages = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const p = await doc.getPage(i);
        const tc = await p.getTextContent();
        pages.push(tc.items.map((it) => it.str || '').join(''));
      }
      return { pages: doc.numPages, texts: pages };
    },
    async pageCountOf(b64) {
      const doc = await PDFDocument.load(b64ToBytes(b64), { ignoreEncryption: true });
      return doc.getPageCount();
    },

    /* ---- 状态 ---- */
    state() {
      if (typeof S === 'undefined') return { ready: false };
      const annos = S.pages.reduce((n, p) => n + ((p.annos || []).length), 0);
      const edits = S.pages.reduce((n, p) => n + ((p.edits || []).length), 0);
      return {
        ready: true,
        file: S.fileName || '',
        pages: S.pages.length,
        sources: S.sources.length,
        annos, edits,
        fileName: S.fileName,
        deco: JSON.parse(JSON.stringify(FPE.tools.deco || {})),
        scale: S.scale,
        modal: !!document.querySelector('.mdl-mask'),
        tiles: document.querySelectorAll('[data-act]').length,
      };
    },
    modals() {
      return Array.from(document.querySelectorAll('.mdl-mask'))
        .filter((e) => e.offsetHeight > 0)
        .map((e) => ({ cls: e.className, text: String(e.innerText || '').slice(0, 300) }));
    },
    closeModals() {
      document.querySelectorAll('.mdl-x').forEach((e) => {
        try { e.click(); } catch (err) { /* 没有关闭按钮就算了 */ }
      });
      return api.modals().length;
    },
  };

  window.__fp = api;
  window.__fpBytes = { b64ToBytes, bytesToB64 };
  console.log('[e2e] __fp 已就绪 · v' + api.version);
})();
