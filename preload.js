/* 只做一件事：把「另存为」交给主进程弹系统保存框。
 * 页面其余部分完全按浏览器写，所以在浏览器里直接开也能用。 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fpeNative', {
  saveAs: (name, base64) => ipcRenderer.invoke('save-as', { name, data: base64 }),
  openOutput: () => ipcRenderer.invoke('open-output'),
  version: () => ipcRenderer.invoke('version'),
});
