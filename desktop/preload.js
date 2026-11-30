const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopAPI', {
  getLocalSnapshot: () => ipcRenderer.invoke('get-local-snapshot'),
  saveLocalSnapshot: (snapshot) => ipcRenderer.invoke('save-local-snapshot', snapshot),
  createLocalBackup: (params) => ipcRenderer.invoke('create-local-backup', params || {}),
  listLocalBackups: () => ipcRenderer.invoke('list-local-backups'),
  restoreLocalBackup: (filename) => ipcRenderer.invoke('restore-local-backup', filename),
  getLocalOutbox: () => ipcRenderer.invoke('get-local-outbox'),
  saveLocalOutbox: (outbox) => ipcRenderer.invoke('save-local-outbox', outbox),
  selectSnapshotFile: () => ipcRenderer.invoke('select-snapshot-file'),
  sendSyncRequest: (options) => ipcRenderer.invoke('send-sync-request', options),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  openPdfExternally: (base64Data, filename) => ipcRenderer.invoke('open-pdf-externally', { base64Data, filename }),
  savePdfToFile: (base64Data, defaultFilename) => ipcRenderer.invoke('save-pdf-to-file', { base64Data, defaultFilename }),
  saveHtmlToPdf: (htmlContent, defaultFilename) => ipcRenderer.invoke('save-html-to-pdf', { htmlContent, defaultFilename }),
  renderHtmlToPdfBase64: (htmlContent) => ipcRenderer.invoke('render-html-to-pdf-base64', { htmlContent }),
  forceFocusWindow: () => ipcRenderer.invoke('force-focus-window'),
  showNativeAlertSync: (msg) => ipcRenderer.sendSync('show-native-alert-sync', msg),
  showNativeConfirmSync: (msg) => ipcRenderer.sendSync('show-native-confirm-sync', msg),
  selectCertPhotoFile: () => ipcRenderer.invoke('select-cert-photo-file'),
  saveCertPhoto: (data) => ipcRenderer.invoke('save-cert-photo', data),
  getCertPhoto: (params) => ipcRenderer.invoke('get-cert-photo', params),
  openCertPhotoExternally: (params) => ipcRenderer.invoke('open-cert-photo-externally', params),
  showCertPhotoInFolder: (params) => ipcRenderer.invoke('show-cert-photo-in-folder', params),
  deleteCertPhoto: (params) => ipcRenderer.invoke('delete-cert-photo', params),
  extractTextFromPhoto: (params) => ipcRenderer.invoke('extract-text-from-photo', params),
  getCachedCertAttachment: (params) => ipcRenderer.invoke('get-cached-cert-attachment', params),
  saveCachedCertAttachment: (params) => ipcRenderer.invoke('save-cached-cert-attachment', params),
  downloadCertAttachment: (params) => ipcRenderer.invoke('download-cert-attachment', params),
  onCertDownloadProgress: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('cert-attachment-download-progress', handler);
    return () => ipcRenderer.removeListener('cert-attachment-download-progress', handler);
  }
});
