/* freepdfegit · Electron 主进程
 * 起一个只监听 127.0.0.1 的本地服务，再用窗口装它。
 * 页面里那句「文件不出本机」是靠这个成立的：服务只听本机回环地址，端口随机。
 */
const { app, BrowserWindow, dialog, Menu, shell, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

// 打包后没有控制台，出问题只能靠这个日志文件看
const LOG = path.join(os.tmpdir(), 'freepdfegit-boot.log');
function log(msg) {
  try { fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\n`); } catch (_) {}
}
process.on('uncaughtException', (e) => log('uncaught: ' + (e && e.stack || e)));

const { start } = require('./server');
log('main.js loaded, packaged=' + app.isPackaged);

let win = null;
let srv = null;

async function boot() {
  // 输出目录放「文档/freepdfegit」，打包后也能写（asar 里是只读的）
  const outDir = path.join(app.getPath('documents'), 'freepdfegit');
  log('boot, outDir=' + outDir);
  // 端口 0 = 让系统挑一个空闲端口，避免和别的软件抢 8899
  srv = await start({ port: 0, outDir });
  log('server on port ' + srv.port);
  win = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#f4f5f7',
    title: 'freepdfegit',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: '文件',
      submenu: [
        {
          label: '打开…',
          accelerator: 'CmdOrCtrl+O',
          click: () => win.webContents.executeJavaScript("document.querySelector('#fileInput').click()"),
        },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', role: 'reload' },
        { label: '全屏', role: 'togglefullscreen' },
        {
          label: '开发者工具',
          accelerator: 'F12',
          click: () => win.webContents.toggleDevTools(),
        },
        { type: 'separator' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { label: '恢复', role: 'resetZoom' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于 freepdfegit',
          click: () => dialog.showMessageBox(win, {
            type: 'info',
            title: '关于',
            message: 'freepdfegit ' + app.getVersion(),
            detail: '本地 PDF 阅读 / 编辑 / 转换 / 识别。\n所有处理都在本机完成，不上传服务器。',
          }),
        },
        {
          label: '打开输出文件夹',
          click: () => {
            const d = path.join(app.getPath('documents'), 'freepdfegit');
            fs.mkdirSync(d, { recursive: true });
            shell.openPath(d);
          },
        },
      ],
    },
  ]));

  win.loadURL(`http://127.0.0.1:${srv.port}/`);

  // 拖到窗口里的文件别让 Electron 直接导航走
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${srv.port}`)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

/* 另存为：走系统的保存对话框（比浏览器下载靠谱，能自己选目录） */
ipcMain.handle('save-as', async (e, { name, data }) => {
  const outDir = path.join(__dirname, 'output');
  const r = await dialog.showSaveDialog(win, {
    title: '另存为',
    defaultPath: path.join(app.getPath('documents'), name || 'output.pdf'),
    filters: [{ name: '文件', extensions: [String(name || '').split('.').pop() || 'pdf'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(r.filePath, Buffer.from(data, 'base64'));
    return { ok: true, path: r.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('open-output', () => shell.openPath(path.join(__dirname, 'output')));
ipcMain.handle('version', () => app.getVersion());

app.whenReady().then(boot).catch((e) => {
  log('boot failed: ' + ((e && e.stack) || e));
  dialog.showErrorBox('freepdfegit 启动失败', String(e && e.message ? e.message : e));
  app.quit();
});

app.on('window-all-closed', () => {
  try { srv && srv.server && srv.server.close(); } catch (_) {}
  app.quit();
});
