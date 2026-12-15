// Mission settings (checkpoints, cross review, instruction sync, local compression).
import type { AppSettings, KeyApi, PublicSettings } from '../../shared/events';
import { memberName } from '../../shared/crew';
import type { MissionPrefs } from '../../shared/missions';
import { esc } from './format';

export interface SettingsCtx {
  api: KeyApi;
  settings: PublicSettings;
  save: (patch: Partial<AppSettings>) => Promise<void>;
  note: (text: string) => void;
}

const toggle = (key: keyof MissionPrefs, on: boolean, label: string, hint: string, disabled = false) => `
  <label class="sys-row${disabled ? ' off' : ''}">
    <input type="checkbox" data-pref="${key}" ${on ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
    <span><b>${label}</b><small>${hint}</small></span>
  </label>`;

/** How missions run in this project. */
export function renderMissionSettings(el: HTMLElement, ctx: SettingsCtx): void {
  const s = ctx.settings;
  const p = s.mission;
  const others = s.crew.filter((m) => m.enabled);
  const local = !!(s.localBaseUrl && s.localModel);
  el.innerHTML = `
    <div class="sys-body">
      ${toggle('checkpoints', p.checkpoints, 'Git checkpoints', 'Each mission gets its own branch + worktree and a commit after every step. Roll back any step; parallel workers never clash.')}
      <div class="sys-sub"><button class="btn small" data-act="init">Initialize Git</button><small>Not a git repo yet? This makes one (with a first commit).</small></div>
      ${toggle('autoApply', p.autoApply, 'Auto-apply', 'Finished missions go into your folder automatically. Off: you press Apply.', !p.checkpoints)}
      ${toggle('review', p.review, 'Cross review', 'Before anything is applied, a model from another provider reviews the changes; the author fixes what it finds.', !p.checkpoints)}
      <label class="sys-sub"><span>Reviewer</span>
        <select data-f="reviewer" ${!p.review || !p.checkpoints ? 'disabled' : ''}>
          <option value="">Auto · a different model family</option>
          ${others.map((m) => `<option value="${m.id}" ${p.reviewerId === m.id ? 'selected' : ''}>${esc(memberName(s, m))}</option>`).join('')}
        </select>
      </label>
      ${toggle('syncInstructions', p.syncInstructions, 'One instructions file', 'Keep CLAUDE.md, AGENTS.md and GEMINI.md identical, so every model follows the same rules.')}
      <div class="sys-sub"><button class="btn small" data-act="sync">Sync Now</button><span class="sys-sync"></span></div>
      ${toggle('compressLocal', p.compressLocal, 'Local context compression', local ? `${esc(s.localModel)} summarises the mission log in the background, so handoffs stay small. Free.` : 'Needs a local model (Settings, Connections, Local). Handoffs use the recent log meanwhile.')}
    </div>`;

  const save = (patch: Partial<MissionPrefs>) => ctx.save({ mission: { ...s.mission, ...patch } });
  el.querySelectorAll<HTMLInputElement>('[data-pref]').forEach((i) =>
    i.addEventListener('change', () => void save({ [i.dataset.pref as keyof MissionPrefs]: i.checked } as Partial<MissionPrefs>)),
  );
  el.querySelector<HTMLSelectElement>('[data-f="reviewer"]')!.addEventListener('change', (e) => void save({ reviewerId: (e.target as HTMLSelectElement).value || null }));
  const syncLine = el.querySelector<HTMLElement>('.sys-sync')!;
  const runSync = async (prefer?: string) => {
    const r = await ctx.api.syncInstructionsNow(prefer);
    syncLine.innerHTML = esc(r.message);
    if (r.action === 'conflict' && r.files?.length) {
      syncLine.innerHTML += `<div class="sys-keep">${r.files.map((f) => `<button class="btn small" data-keep="${esc(f)}">Keep ${esc(f)}</button>`).join(' ')}</div>`;
      syncLine.querySelectorAll<HTMLButtonElement>('[data-keep]').forEach((b) => b.addEventListener('click', () => void runSync(b.dataset.keep)));
    }
  };
  el.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (b.dataset.act === 'sync') return runSync();
      b.disabled = true;
      const r = await ctx.api.initGit();
      b.disabled = false;
      ctx.note(r.message);
    }),
  );
}
