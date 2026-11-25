// preload.js — мост между UI и main-процессом
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nexus', {
  authStatus: () => ipcRenderer.invoke('auth:status'),
  authLogin: () => ipcRenderer.invoke('auth:login'),
  searchTrips: (page) => ipcRenderer.invoke('trips:search', page),
  loadCache: () => ipcRenderer.invoke('trips:cache'),
  orderDetail: (idReserve) => ipcRenderer.invoke('order:detail', idReserve),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),

  // План пересчётов (Excel)
  planPath: () => ipcRenderer.invoke('plan:path'),
  planSetPath: (p) => ipcRenderer.invoke('plan:setPath', p),
  planReload: () => ipcRenderer.invoke('plan:reload'),
  planAll: () => ipcRenderer.invoke('plan:all'),

  // Уведомления о пересчётах
  notifySettings: () => ipcRenderer.invoke('notify:settings'),
  notifySaveSettings: (cfg) => ipcRenderer.invoke('notify:saveSettings', cfg),
  notifyUpcoming: () => ipcRenderer.invoke('notify:upcoming'),
  notifyTest: () => ipcRenderer.invoke('notify:test'),
  onUpcoming: (cb) => ipcRenderer.on('notify:upcoming', (_e, data) => cb(data)),
  onOpenPlan: (cb) => ipcRenderer.on('notify:openPlan', () => cb()),

  // Автобусные билеты
  busNeeded: (tripId) => ipcRenderer.invoke('bus:needed', tripId),
  debugRawOrder: (id) => ipcRenderer.invoke('debug:rawOrder', id),

  // PDF оффлайн
  pdfDownload: (url, tripId, name) => ipcRenderer.invoke('pdf:download', url, tripId, name),
  pdfOpenLocal: (url, tripId, name) => ipcRenderer.invoke('pdf:openLocal', url, tripId, name),
  pdfFolder: (tripId) => ipcRenderer.invoke('pdf:folder', tripId),
  pdfList: (tripId) => ipcRenderer.invoke('pdf:list', tripId),
});
