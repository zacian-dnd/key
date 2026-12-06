import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppSettings, ProjectInfo, ProviderId, PublicSettings, SecretField } from '../shared/events';
import { defaultSkills, sanitizeCrew, type CrewMode } from '../shared/crew';
import { DEFAULT_MISSION_PREFS, type MissionPrefs } from '../shared/missions';

function crewModeOf(v: unknown): CrewMode {
  return v === 'advisor' || v === 'routed' ? v : 'single';
}

function missionPrefsOf(v: unknown): MissionPrefs {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<MissionPrefs>;
  const b = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
  return {
    checkpoints: b(o.checkpoints, DEFAULT_MISSION_PREFS.checkpoints),
    autoApply: b(o.autoApply, DEFAULT_MISSION_PREFS.autoApply),
    review: b(o.review, DEFAULT_MISSION_PREFS.review),
    reviewerId: typeof o.reviewerId === 'string' ? o.reviewerId : null,
    syncInstructions: b(o.syncInstructions, DEFAULT_MISSION_PREFS.syncInstructions),
    instructionsHash: typeof o.instructionsHash === 'string' ? o.instructionsHash : '',
    compressLocal: b(o.compressLocal, DEFAULT_MISSION_PREFS.compressLocal),
  };
}

export { missionPrefsOf };

function projectName(cwd: string): string {
  return path.basename(cwd.replace(/[\\/]+$/, '')) || cwd;
}

function newProjectId(): string {
  return 'p_' + Math.random().toString(36).slice(2, 9);
}

const SECRET_FIELDS: SecretField[] = ['apiKey', 'openaiKey', 'deepseekKey', 'localToken', 'remoteToken'];
const PROVIDER_IDS: ProviderId[] = ['anthropic', 'claude-plan', 'openai', 'chatgpt', 'deepseek', 'local'];

type Plain = Omit<AppSettings, SecretField>;

interface StoredSettings extends Partial<Plain> {
  /** base64 of safeStorage-encrypted values (OS keychain / DPAPI) */
  secretsEnc?: Partial<Record<SecretField, string>>;
  /** fallback when OS encryption is unavailable */
  secretsPlain?: Partial<Record<SecretField, string>>;
  // v0.1 layout
  apiKeyEnc?: string;
  apiKeyPlain?: string;
}

const DEFAULTS: Plain = {
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  openaiModel: '',
  deepseekModel: 'deepseek-v4-pro',
  localBaseUrl: 'http://localhost:11434',
  localModel: '',
  permissionMode: 'default',
  cwd: os.homedir(),
  voice: false,
  crew: [],
  advisorId: null,
  crewMode: 'single',
  failover: true,
  mission: { ...DEFAULT_MISSION_PREFS },
  projects: [],
  skillsOff: [],
  activeProjectId: '',
  remoteEnabled: false,
  remotePort: 7420,
  ntfyTopic: '',
};

function file(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function decrypt(b64: string | undefined): string {
  if (!b64 || !safeStorage.isEncryptionAvailable()) return '';
  try {
    return safeStorage.decryptString(Buffer.from(b64, 'base64'));
  } catch {
    return '';
  }
}

let cache: AppSettings | null = null;

export function loadSettings(): AppSettings {
  if (cache) return cache;
  let st: StoredSettings = {};
  try {
    st = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    /* first run */
  }
  const secrets = {} as Record<SecretField, string>;
  for (const f of SECRET_FIELDS) secrets[f] = decrypt(st.secretsEnc?.[f]) || st.secretsPlain?.[f] || '';
  if (!secrets.apiKey) secrets.apiKey = decrypt(st.apiKeyEnc) || st.apiKeyPlain || '';

  const c: AppSettings = {
    provider: st.provider && PROVIDER_IDS.includes(st.provider) ? st.provider : DEFAULTS.provider,
    model: st.model || DEFAULTS.model,
    openaiModel: st.openaiModel ?? DEFAULTS.openaiModel,
    deepseekModel: st.deepseekModel || DEFAULTS.deepseekModel,
    localBaseUrl: st.localBaseUrl || DEFAULTS.localBaseUrl,
    localModel: st.localModel ?? DEFAULTS.localModel,
    permissionMode: st.permissionMode ?? DEFAULTS.permissionMode,
    cwd: st.cwd && fs.existsSync(st.cwd) ? st.cwd : DEFAULTS.cwd,
    voice: st.voice ?? DEFAULTS.voice,
    crew: sanitizeCrew(st.crew, PROVIDER_IDS),
    advisorId: typeof st.advisorId === 'string' ? st.advisorId : null,
    crewMode: crewModeOf(st.crewMode),
    failover: st.failover ?? DEFAULTS.failover,
    mission: missionPrefsOf(st.mission),
    projects: [],
    skillsOff: Array.isArray(st.skillsOff) ? st.skillsOff.filter((x): x is string => typeof x === 'string') : [],
    activeProjectId: '',
    remoteEnabled: st.remoteEnabled ?? false,
    remotePort: Number(st.remotePort) > 1023 && Number(st.remotePort) < 65536 ? Number(st.remotePort) : 7420,
    ntfyTopic: typeof st.ntfyTopic === 'string' ? st.ntfyTopic : '',
    ...secrets,
  };
  // First run on a version with crews: start with the engine that was already set up.
  if (!c.crew.length) {
    c.crew = [{ id: 'm_lead', provider: c.provider, model: '', skills: defaultSkills(c.provider), enabled: true }];
  }
  if (!c.crew.some((m) => m.id === c.advisorId)) c.advisorId = c.crew[0].id;

  // Projects (star systems). Older settings had a single folder + crew: that becomes the first project.
  const projects: ProjectInfo[] = Array.isArray(st.projects)
    ? st.projects
        .filter((p) => p && typeof p.cwd === 'string' && typeof p.id === 'string')
        .map((p) => {
          const crew = sanitizeCrew(p.crew, PROVIDER_IDS);
          return {
            id: p.id,
            name: typeof p.name === 'string' && p.name ? p.name : projectName(p.cwd),
            cwd: p.cwd,
            crew: crew.length ? crew : c.crew,
            advisorId: typeof p.advisorId === 'string' ? p.advisorId : null,
            crewMode: crewModeOf(p.crewMode),
            failover: p.failover ?? true,
            mission: missionPrefsOf(p.mission),
            lastUsed: Number(p.lastUsed) || 0,
          } satisfies ProjectInfo;
        })
    : [];
  // Settings from before star systems had one working folder: keep it as the first system.
  // A fresh install starts with an empty galaxy.
  if (!projects.length && !Array.isArray(st.projects) && typeof st.cwd === 'string' && fs.existsSync(st.cwd)) {
    projects.push({
      id: newProjectId(),
      name: projectName(c.cwd),
      cwd: c.cwd,
      crew: c.crew,
      advisorId: c.advisorId,
      crewMode: c.crewMode,
      failover: c.failover,
      mission: c.mission,
      lastUsed: Date.now(),
    });
  }
  c.projects = projects;
  const active = projects.find((p) => p.id === st.activeProjectId) ?? projects[0];
  if (active) applyProject(c, active);
  else c.activeProjectId = '';
  cache = c;
  return c;
}

/** Mirror a project's folder and crew into the top-level settings. */
function applyProject(s: AppSettings, p: ProjectInfo): void {
  if (!p.crew.some((m) => m.id === p.advisorId)) p.advisorId = p.crew[0]?.id ?? null;
  s.activeProjectId = p.id;
  s.cwd = p.cwd;
  s.crew = p.crew;
  s.advisorId = p.advisorId;
  s.crewMode = p.crewMode;
  s.failover = p.failover;
  s.mission = p.mission;
}

/** Copy the top-level folder/crew back into the active project. */
function syncActiveProject(s: AppSettings): void {
  const p = s.projects.find((x) => x.id === s.activeProjectId);
  if (!p) return;
  p.cwd = s.cwd;
  p.name = projectName(s.cwd);
  p.crew = s.crew;
  p.advisorId = s.advisorId;
  p.crewMode = s.crewMode;
  p.failover = s.failover;
  p.mission = s.mission;
  p.lastUsed = Date.now();
}

export function selectProject(id: string): AppSettings {
  const s = loadSettings();
  const p = s.projects.find((x) => x.id === id);
  if (p) {
    applyProject(s, p);
    p.lastUsed = Date.now();
  }
  return saveSettings({});
}

export function addProject(cwd: string): AppSettings {
  const s = loadSettings();
  const existing = s.projects.find((p) => p.cwd === cwd);
  if (existing) return selectProject(existing.id);
  const p: ProjectInfo = {
    id: newProjectId(),
    name: projectName(cwd),
    cwd,
    crew: s.crew.map((m) => ({ ...m })),
    advisorId: s.advisorId,
    crewMode: s.crewMode,
    failover: s.failover,
    mission: { ...s.mission, instructionsHash: '' },
    lastUsed: Date.now(),
  };
  s.projects.push(p);
  applyProject(s, p);
  return saveSettings({});
}

/**
 * Add several folders at once (porting projects from other tools). They keep
 * the current crew as their template; the active project only changes when
 * there wasn't one. Returns the ids of the folders, new or existing.
 */
export function addProjects(items: { cwd: string; lastUsed?: number }[]): { settings: AppSettings; ids: Map<string, string>; added: number } {
  const s = loadSettings();
  const ids = new Map<string, string>();
  let added = 0;
  for (const it of items) {
    const existing = s.projects.find((p) => p.cwd === it.cwd);
    if (existing) {
      ids.set(it.cwd, existing.id);
      continue;
    }
    const p: ProjectInfo = {
      id: newProjectId(),
      name: projectName(it.cwd),
      cwd: it.cwd,
      crew: s.crew.map((m) => ({ ...m })),
      advisorId: s.advisorId,
      crewMode: s.crewMode,
      failover: s.failover,
      mission: { ...s.mission, instructionsHash: '' },
      lastUsed: it.lastUsed || Date.now(),
    };
    s.projects.push(p);
    ids.set(it.cwd, p.id);
    added++;
  }
  const keep = s.projects.find((p) => p.id === s.activeProjectId);
  if (!keep && s.projects[0]) applyProject(s, [...s.projects].sort((a, b) => b.lastUsed - a.lastUsed)[0]);
  return { settings: saveSettings({}), ids, added };
}

export function removeProject(id: string): AppSettings {
  const s = loadSettings();
  s.projects = s.projects.filter((p) => p.id !== id);
  if (s.activeProjectId === id) {
    if (s.projects[0]) applyProject(s, s.projects[0]);
    else s.activeProjectId = ''; // the galaxy is empty again; the crew stays as the template for new systems
  }
  return saveSettings({});
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...loadSettings(), ...patch };
  syncActiveProject(next);
  cache = next;
  const out: StoredSettings = {};
  const secretsEnc: Partial<Record<SecretField, string>> = {};
  const secretsPlain: Partial<Record<SecretField, string>> = {};
  for (const [k, v] of Object.entries(next) as [keyof AppSettings, unknown][]) {
    if ((SECRET_FIELDS as string[]).includes(k)) {
      const val = v as string;
      if (!val) continue;
      if (safeStorage.isEncryptionAvailable()) secretsEnc[k as SecretField] = safeStorage.encryptString(val).toString('base64');
      else secretsPlain[k as SecretField] = val;
    } else {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  if (Object.keys(secretsEnc).length) out.secretsEnc = secretsEnc;
  if (Object.keys(secretsPlain).length) out.secretsPlain = secretsPlain;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(out, null, 2), { mode: 0o600 });
  return next;
}

/** Update one project's mission settings (the active one is mirrored at the top level). */
export function saveMissionPrefs(projectId: string, patch: Partial<MissionPrefs>): AppSettings {
  const s = loadSettings();
  if (projectId === s.activeProjectId) return saveSettings({ mission: missionPrefsOf({ ...s.mission, ...patch }) });
  const p = s.projects.find((x) => x.id === projectId);
  if (p) p.mission = missionPrefsOf({ ...p.mission, ...patch });
  return saveSettings({ projects: s.projects });
}

export function toPublic(s: AppSettings): PublicSettings {
  const { apiKey, openaiKey, deepseekKey, localToken, remoteToken: _rt, ...rest } = s;
  return {
    ...rest,
    hasApiKey: Boolean(apiKey),
    hasOpenaiKey: Boolean(openaiKey),
    hasDeepseekKey: Boolean(deepseekKey),
    hasLocalToken: Boolean(localToken),
    envApiKey: Boolean(process.env.ANTHROPIC_API_KEY),
  };
}
