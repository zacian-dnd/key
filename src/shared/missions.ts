// Types shared by the mission system (main process) and the HUD.
import type { HudEvent } from './events.ts';

export interface Checkpoint {
  sha: string;
  message: string;
  author: string;
  time: number;
}

export type MissionStatus = 'active' | 'pending' | 'applied' | 'discarded' | 'rejected' | 'conflict';

export interface ReviewInfo {
  reviewer: string;
  approved: boolean;
  findings: string;
  rounds: number;
}

export interface MissionInfo {
  id: string;
  projectId: string;
  title: string;
  status: MissionStatus;
  branch: string;
  worktree: string;
  baseBranch: string;
  checkpoints: Checkpoint[];
  startedAt: number;
  review?: ReviewInfo;
  /** Last apply / merge message for the user. */
  message?: string;
  files?: string[];
}

export interface ReplaySummary {
  id: string;
  projectId: string;
  title: string;
  startedAt: number;
  durationMs: number;
  events: number;
  status: 'ok' | 'failed' | 'stopped' | 'running';
}

export interface ReplayFrame {
  t: number;
  e: HudEvent;
}

/** Per-project mission controls. */
export interface MissionPrefs {
  /** Run each mission on its own git branch/worktree with a commit after every step. */
  checkpoints: boolean;
  /** Apply finished missions to the project folder automatically (after review, if on). */
  autoApply: boolean;
  /** A model from a different provider reviews changes before they are applied. */
  review: boolean;
  /** null = pick automatically (a different model family than the author). */
  reviewerId: string | null;
  /** Keep CLAUDE.md / AGENTS.md / GEMINI.md identical. */
  syncInstructions: boolean;
  instructionsHash: string;
  /** Summarise older mission-log entries with the local model. */
  compressLocal: boolean;
}

export const DEFAULT_MISSION_PREFS: MissionPrefs = {
  checkpoints: true,
  autoApply: true,
  review: false,
  reviewerId: null,
  syncInstructions: false,
  instructionsHash: '',
  compressLocal: true,
};
