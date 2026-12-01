import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppSettings, HudEvent, KeyApi, PermissionDecision } from '../shared/events';

const api: KeyApi = {
  getSettings: () => ipcRenderer.invoke('key:getSettings'),
  saveSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke('key:saveSettings', patch),
  chooseFolder: () => ipcRenderer.invoke('key:chooseFolder'),
  runTask: (prompt: string) => ipcRenderer.invoke('key:runTask', prompt),
  stop: () => ipcRenderer.invoke('key:stop'),
  newSession: () => ipcRenderer.invoke('key:newSession'),
  respondPermission: (requestId: string, decision: PermissionDecision) =>
    ipcRenderer.invoke('key:respondPermission', requestId, decision),
  listLocalModels: (baseUrl: string, token?: string) => ipcRenderer.invoke('key:listLocalModels', baseUrl, token),
  checkClaudeLogin: () => ipcRenderer.invoke('key:checkClaudeLogin'),
  checkChatgptLogin: () => ipcRenderer.invoke('key:checkChatgptLogin'),
  chatgptLogin: () => ipcRenderer.invoke('key:chatgptLogin'),
  refreshUsage: () => ipcRenderer.invoke('key:refreshUsage'),
  onEvent: (cb: (e: HudEvent) => void) => {
    const listener = (_e: IpcRendererEvent, ev: HudEvent) => cb(ev);
    ipcRenderer.on('key:event', listener);
    return () => ipcRenderer.removeListener('key:event', listener);
  },
  platform: process.platform,
};

contextBridge.exposeInMainWorld('keyApi', api);
