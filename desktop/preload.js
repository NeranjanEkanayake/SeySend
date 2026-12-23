const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("seysendDesktop", {
  getVersion: () => ipcRenderer.invoke("app:getVersion"),
  openExternal: (url) => ipcRenderer.invoke("shell:openExternal", url),
  /** Clear HTTP cache and reload the live site (keeps login). */
  reloadWebUi: () => ipcRenderer.invoke("app:reloadWebUi"),
});
