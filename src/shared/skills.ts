// Types shared by the skill library (main process) and the HUD.

/** key = KEY's own library; claude / codex / agents = another tool's skill folder. */
export type SkillSource = 'key' | 'claude' | 'codex' | 'agents';

export const SKILL_SOURCE_LABEL: Record<SkillSource, string> = {
  key: 'KEY library',
  claude: 'Claude Code',
  codex: 'Codex',
  agents: 'shared .agents',
};

export interface SkillInfo {
  name: string;
  description: string;
  source: SkillSource;
  /** Lives in the project folder rather than the user's home. */
  project: boolean;
  /** The skill's folder (with SKILL.md). */
  dir: string;
  enabled: boolean;
  editable: boolean;
  /** An external skill that is also in KEY's library. */
  inLibrary?: boolean;
}

export type PortTool = 'claude-code' | 'codex' | 'cursor' | 'vscode' | 'windsurf' | 'vscodium' | 'gemini' | 'opencode';

export const PORT_TOOL_LABEL: Record<PortTool, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  vscode: 'VS Code',
  windsurf: 'Windsurf',
  vscodium: 'VSCodium',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
};

export interface ForeignProject {
  path: string;
  name: string;
  tools: { tool: PortTool; sessions: number; lastUsed: number }[];
  lastUsed: number;
  /** Conversations KEY can bring along (Claude Code / Codex). */
  sessions: number;
  /** Already a star system in KEY. */
  inKey: boolean;
}

export interface PortScan {
  projects: ForeignProject[];
  /** Other tools' skills that aren't in KEY's library yet. */
  skills: SkillInfo[];
}

export interface PortRequest {
  paths: string[];
  /** Bring recent requests from Claude Code / Codex into each project's mission log. */
  history: boolean;
  /** Skill folders to copy into KEY's library. */
  skills: string[];
}

export interface PortResult {
  added: number;
  skipped: number;
  skills: number;
  history: number;
  errors: string[];
}
