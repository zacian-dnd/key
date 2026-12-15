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
  selectProject: (id: string) => ipcRenderer.invoke('key:selectProject', id),
  addProject: (cwd?: string) => ipcRenderer.invoke('key:addProject', cwd),
  removeProject: (id: string) => ipcRenderer.invoke('key:removeProject', id),
  getRemoteInfo: () => ipcRenderer.invoke('key:getRemoteInfo'),
  setRemote: (enabled: boolean) => ipcRenderer.invoke('key:setRemote', enabled),
  resetRemoteKey: () => ipcRenderer.invoke('key:resetRemoteKey'),
  setNtfyTopic: (topic: string) => ipcRenderer.invoke('key:setNtfyTopic', topic),
  testNtfy: () => ipcRenderer.invoke('key:testNtfy'),
  getMission: () => ipcRenderer.invoke('key:getMission'),
  applyMission: () => ipcRenderer.invoke('key:applyMission'),
  discardMission: () => ipcRenderer.invoke('key:discardMission'),
  rollbackMission: (sha: string) => ipcRenderer.invoke('key:rollbackMission', sha),
  initGit: () => ipcRenderer.invoke('key:initGit'),
  listReplays: () => ipcRenderer.invoke('key:listReplays'),
  loadReplay: (id: string) => ipcRenderer.invoke('key:loadReplay', id),
  syncInstructionsNow: (prefer?: string) => ipcRenderer.invoke('key:syncInstructionsNow', prefer),
  missionDiff: () => ipcRenderer.invoke('key:missionDiff'),
  checkpointDiff: (sha: string) => ipcRenderer.invoke('key:checkpointDiff', sha),
  memberStats: (provider: string, model: string) => ipcRenderer.invoke('key:memberStats', provider, model),
  listSkills: () => ipcRenderer.invoke('key:listSkills'),
  readSkill: (name) => ipcRenderer.invoke('key:readSkill', name),
  saveSkill: (p) => ipcRenderer.invoke('key:saveSkill', p),
  deleteSkill: (name) => ipcRenderer.invoke('key:deleteSkill', name),
  setSkillEnabled: (name, enabled) => ipcRenderer.invoke('key:setSkillEnabled', name, enabled),
  importSkills: (kind) => ipcRenderer.invoke('key:importSkills', kind),
  copySkillToLibrary: (dir) => ipcRenderer.invoke('key:copySkillToLibrary', dir),
  showSkill: (dir) => ipcRenderer.invoke('key:showSkill', dir),
  scanForeignProjects: () => ipcRenderer.invoke('key:scanForeignProjects'),
  portProjects: (req) => ipcRenderer.invoke('key:portProjects', req),
  onEvent: (cb: (e: HudEvent) => void) => {
    const listener = (_e: IpcRendererEvent, ev: HudEvent) => cb(ev);
    ipcRenderer.on('key:event', listener);
    return () => ipcRenderer.removeListener('key:event', listener);
  },
  accentColor: () => ipcRenderer.invoke('key:accentColor'),
  onMenu: (cb: (command: string) => void) => {
    const listener = (_e: IpcRendererEvent, command: string) => cb(command);
    ipcRenderer.on('key:menu', listener);
    return () => ipcRenderer.removeListener('key:menu', listener);
  },
  platform: process.platform,
};

contextBridge.exposeInMainWorld('keyApi', api);
