/* freepdfegit · 界面骨架：主页 / 编辑器的切换、菜单、功能入口
 * 所有 data-act 都落到 FPE.tools.ACTIONS，加功能只要往那张表里加一条。
 */
/* global FPE */
(function () {
  const FPE = (window.FPE = window.FPE || {});
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const S = () => window.S;

  const ui = (FPE.ui = {});

  ui.showHome = function () {
    document.body.classList.remove('doc-open');
    const h = $('#home');
    if (h) h.scrollTop = 0;
  };

  ui.showDoc = function () {
    document.body.classList.add('doc-open');
    window.markDirty && window.markDirty();
  };

  ui.hasDoc = () => !!(S() && S().pages.length);

  /* 没打开文件时点功能：先提示去打开 */
  function needDoc(fn) {
    return async () => {
      if (!ui.hasDoc()) {
        window.toast('先打开一个 PDF（Ctrl+O），或者直接把文件拖进窗口');
        return;
      }
      return fn();
    };
  }

  /* ==================== 内容编辑开关 ==================== */
  ui.enterContentMode = async function (force) {
    if (!ui.hasDoc()) { window.toast('先打开一个 PDF'); return; }
    if (document.body.classList.contains('content-mode') && !force) {
      FPE.content.exit();
      document.body.classList.remove('content-mode');
      document.querySelectorAll('.rb').forEach((b) => { if (b.dataset.act === 'edit') b.classList.remove('on'); });
      return;
    }
    window.busy(true);
    try {
      window.setTool('select');
      await FPE.content.enter();
      document.querySelectorAll('.rb').forEach((b) => { if (b.dataset.act === 'edit') b.classList.add('on'); });
      window.markDirty();
    } catch (e) {
      window.toast('进入编辑失败：' + e.message, true);
    } finally {
      window.busy(false);
    }
  };
  window.enterContentMode = ui.enterContentMode;

  /* ==================== 菜单 ==================== */
  const MENUS = {
    file: [
      ['打开 PDF…', 'Ctrl+O', () => $('#fileInput').click()],
      ['合并文件…', '', () => FPE.tools.mergeMany()],
      ['─', '', null],
      ['保存', 'Ctrl+S', () => window.save()],
      ['另存为…', 'Ctrl+Shift+S', () => window.save(true)],
      ['导出为图片 / Word / 网页…', '', needDoc(() => FPE.tools.exportDialog())],
      ['─', '', null],
      ['压缩文件大小…', '', needDoc(() => FPE.tools.compressDialog())],
      ['加密（加打开口令）…', '', needDoc(() => FPE.tools.protectDialog())],
      ['文档属性…', '', needDoc(() => FPE.tools.propsDialog())],
      ['─', '', null],
      ['回到主页', '', () => ui.showHome()],
    ],
    edit: [
      ['撤销', 'Ctrl+Z', () => window.undo()],
      ['重做', 'Ctrl+Shift+Z', () => window.redo()],
      ['─', '', null],
      ['编辑页面文字…', '', needDoc(() => ui.enterContentMode(true))],
      ['添加文字', 'T', () => window.setTool('text')],
      ['插入图片 / 签名', 'I', () => $('#imgInput').click()],
      ['─', '', null],
      ['查找', 'Ctrl+F', () => { $('#searchInput').focus(); $('#searchInput').select(); }],
      ['删除当前页', '', needDoc(() => window.deletePage(window.S.cur))],
      ['提取页面范围…', '', needDoc(() => window.extractRange())],
    ],
    view: [
      ['放大', 'Ctrl+=', () => window.setScale(window.S.scale + 0.15, window.S.cur)],
      ['缩小', 'Ctrl+-', () => window.setScale(window.S.scale - 0.15, window.S.cur)],
      ['适应宽度', '', () => $('#btnFit').click()],
      ['实际大小 100%', '', () => $('#btnActual').click()],
      ['─', '', null],
      ['显示 / 隐藏缩略图', '', () => $('#side').classList.toggle('collapsed')],
      ['全屏', 'F11', () => {
        if (document.fullscreenElement) document.exitFullscreen();
        else document.documentElement.requestFullscreen().catch(() => {});
      }],
    ],
    tool: [
      ['扫描和 OCR（识别图片文字）…', '', needDoc(() => FPE.ocr.dialog())],
      ['识别本地图片文字…', '', () => FPE.ocr.imageDialog()],
      ['─', '', null],
      ['图章…', '', needDoc(() => FPE.tools.stampDialog())],
      ['手写签名…', '', needDoc(() => FPE.tools.signPad())],
      ['表单…', '', needDoc(() => FPE.tools.formDialog())],
      ['─', '', null],
      ['页码 / 页眉页脚 / 水印…', '', needDoc(() => FPE.tools.decoDialog())],
      ['比较两份 PDF…', '', needDoc(() => FPE.tools.compareDialog())],
      ['批注汇总…', '', needDoc(() => FPE.tools.summaryDialog())],
      ['─', '', null],
      ['添加链接 / 嵌入附件…', '', needDoc(() => FPE.tools.richDialog())],
      ['测量', 'M', () => window.setTool('measure')],
    ],
    help: [
      ['快捷键', '', () => FPE.alert(
        '打开 Ctrl+O　保存 Ctrl+S　另存为 Ctrl+Shift+S\n'
        + '查找 Ctrl+F　撤销 Ctrl+Z　重做 Ctrl+Shift+Z\n'
        + '选择 V　文字 T　高亮 H　矩形 R　画笔 P　图片 I　测量 M\n'
        + '编辑内容时：Enter 确认　Esc 取消　拖动可挪位置', '快捷键')],
      ['关于 freepdfegit', '', () => FPE.alert(
        'freepdfegit ' + (ui.version || '1.3.0') + '\n\n'
        + '本地 PDF 阅读 / 编辑 / 转换 / 识别工具。\n'
        + '阅读引擎 PDF.js，写入引擎 pdf-lib，界面自绘。\n'
        + '文件只在本机处理，不上传服务器。', '关于')],
    ],
  };

  function openMenu(name, anchor) {
    const layer = $('#menuLayer');
    layer.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'menu-pop';
    const items = MENUS[name] || [];
    items.forEach(([label, hint, fn]) => {
      if (label === '─') {
        const s = document.createElement('div');
        s.className = 'menu-sep';
        box.appendChild(s);
        return;
      }
      const b = document.createElement('button');
      b.className = 'menu-item';
      b.innerHTML = `<span>${label}</span><i>${hint || ''}</i>`;
      b.onclick = () => { closeMenu(); fn && fn(); };
      box.appendChild(b);
    });
    layer.appendChild(box);
    const r = anchor.getBoundingClientRect();
    box.style.left = Math.min(r.left, window.innerWidth - 280) + 'px';
    box.style.top = r.bottom + 4 + 'px';
    layer.classList.add('show');
    setTimeout(() => {
      document.addEventListener('pointerdown', outsideClose, true);
    }, 0);
  }
  function closeMenu() {
    const layer = $('#menuLayer');
    if (!layer) return;
    layer.classList.remove('show');
    layer.innerHTML = '';
    document.removeEventListener('pointerdown', outsideClose, true);
  }
  function outsideClose(e) {
    if (!e.target.closest || !e.target.closest('.menu-pop')) closeMenu();
  }

  /* 这些动作必须先有文档；没有就提示，而不是开一个空对话框 */
  const NEED_DOC = new Set(['organize', 'edit', 'export', 'rich', 'sign', 'prepare', 'cert',
    'sendcomment', 'comment', 'stamp', 'measure', 'pageno', 'watermark', 'header',
    'compress', 'protect', 'props', 'share', 'compare']);

  /* ==================== 入口绑定 ==================== */
  function bindActions() {
    document.addEventListener('click', (e) => {
      const el = e.target.closest && e.target.closest('[data-act]');
      if (!el) return;
      const act = el.dataset.act;
      if (act === 'home') { ui.showHome(); return; }
      if (!ui.hasDoc()) {
        // 没文档时：识别/导出这类可以先选文件，其余直接提示
        if (act === 'ocr') { FPE.ocr.imageDialog(); return; }
        if (NEED_DOC.has(act)) {
          window.toast('先打开一个 PDF（Ctrl+O），或者把文件拖进窗口');
          return;
        }
      }
      const fn = FPE.tools.ACTIONS[act];
      if (!fn) { console.warn('没有实现的动作', act); return; }
      e.preventDefault();
      Promise.resolve(fn()).catch((err) => window.toast('出错了：' + err.message, true));
    });

    $$('.mb').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        if (b.classList.contains('open')) { closeMenu(); $$('.mb').forEach((x) => x.classList.remove('open')); return; }
        $$('.mb').forEach((x) => x.classList.remove('open'));
        b.classList.add('open');
        openMenu(b.dataset.menu, b);
      };
    });

    const homeOpen = $('#btnOpenHome');
    if (homeOpen) homeOpen.onclick = () => $('#fileInput').click();
    const brand = $('#brandHome');
    if (brand) brand.onclick = () => ui.showHome();

    // 主页上拖文件：直接打开
    const home = $('#home');
    if (home) {
      home.addEventListener('dragover', (e) => { e.preventDefault(); home.classList.add('dragging'); });
      home.addEventListener('dragleave', () => home.classList.remove('dragging'));
      home.addEventListener('drop', (e) => {
        home.classList.remove('dragging');
        const f = e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) window.openFile(f);
      });
    }
    // 侧栏折叠
    const side = $('#side');
    if (side) {
      side.addEventListener('dblclick', (e) => {
        if (e.target.closest('.thumbs')) return;
        side.classList.toggle('collapsed');
      });
    }
    // 编辑改动 → 状态栏
    window.addEventListener('fpe:edits', () => window.markDirty && window.markDirty());
  }

  /* ==================== 启动 ==================== */
  function init() {
    bindActions();
    ui.version = '1.3.0';
    const v = $('#homeVer');
    if (v) v.textContent = 'v' + ui.version;
    if (!ui.hasDoc()) ui.showHome();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
