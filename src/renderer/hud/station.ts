import { DEEPSEEK_MODELS, MODELS, PROVIDERS, type AppSettings, type ProviderId, type PublicSettings } from '../../shared/events';
import { defaultSkills, memberName, newMemberId, usageText, type CrewMember, type CrewMode, type CrewStatus } from '../../shared/crew';
import type { SeatRef } from '../scene/bridge';
import { esc } from './format';

export interface StationCtx {
  settings: PublicSettings;
  members: CrewStatus[];
  mode: CrewMode;
  save: (patch: Partial<AppSettings>) => Promise<void>;
  close: () => void;
  /** Fill in this model's track record (success per kind of task). */
  track?: (el: HTMLElement, m: CrewMember) => void;
}

function modelOptions(p: ProviderId): string {
  const list = p === 'anthropic' || p === 'claude-plan' ? MODELS.map((m) => m.id) : p === 'deepseek' ? DEEPSEEK_MODELS : [];
  return list.map((m) => `<option value="${esc(m)}">`).join('');
}

function placeholder(s: PublicSettings, p: ProviderId): string {
  return p === 'openai' || p === 'chatgpt' ? 'Codex default' : p === 'local' ? s.localModel || 'model name' : p === 'deepseek' ? s.deepseekModel : s.model;
}

/** The station panel for one bridge seat: edit what that model does on the crew. */
export function renderStation(el: HTMLElement, ref: SeatRef, ctx: StationCtx): void {
  const s = ctx.settings;
  const crew = s.crew.map((m) => ({ ...m }));
  const isNew = ref.kind === 'add';
  const m: CrewMember = isNew
    ? { id: newMemberId(), provider: crew[crew.length - 1]?.provider ?? 'claude-plan', model: '', skills: '', enabled: true }
    : crew.find((x) => x.id === ref.id) ?? { id: ref.id, provider: 'claude-plan', model: '', skills: '', enabled: true };
  if (isNew) m.skills = defaultSkills(m.provider);
  const status = ctx.members.find((x) => x.member.id === m.id);
  const isCommand = !isNew && s.advisorId === m.id;
  const role = isNew ? 'EMPTY SEAT' : ctx.mode === 'routed' ? '⚡ ROUTED CREW STATION' : isCommand ? (ctx.mode === 'advisor' ? '★ ADVISOR · COMMAND SEAT' : '★ LEAD · COMMAND SEAT') : 'CREW STATION';

  el.innerHTML = `
    <div class="st-head">
      <div class="st-role">${role}</div>
      <button class="link-btn" data-act="close" title="Close">✕</button>
    </div>
    <div class="st-name">${isNew ? 'Assign a model to this seat' : esc(memberName(s, m))}</div>
    ${status ? `<div class="st-usage st-${status.state}">${esc(status.state.toUpperCase())} · ${esc(status.ready ? usageText(m.provider, status.usage) : 'not set up — connect it in CONFIG')}</div>` : ''}
    <label class="st-field"><span>PROVIDER</span>
      <select data-f="provider">${PROVIDERS.map((p) => `<option value="${p.id}" ${p.id === m.provider ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select>
    </label>
    <label class="st-field"><span>MODEL</span>
      <input data-f="model" type="text" list="st-models" value="${esc(m.model)}" placeholder="${esc(placeholder(s, m.provider))}" spellcheck="false" />
      <datalist id="st-models">${modelOptions(m.provider)}</datalist>
    </label>
    <label class="st-field"><span>WHAT IT DOES ON THIS CREW</span>
      <textarea data-f="skills" rows="3" spellcheck="false" placeholder="e.g. Cheapest — writes Blender Python for animations">${esc(m.skills)}</textarea>
      <small>The advisor and smart routing read this to decide who gets which task.</small>
    </label>
    ${isNew ? '' : '<div class="st-field"><span>TRACK RECORD</span><div class="st-track"><small>Loading…</small></div></div>'}
    <div class="st-actions">
      ${isNew ? '<button class="btn primary" data-act="save">ASSIGN TO SEAT</button>' : '<button class="btn primary" data-act="save">SAVE STATION</button>'}
      ${!isNew && !isCommand ? '<button class="btn" data-act="command">★ TAKE COMMAND</button>' : ''}
      ${!isNew && !isCommand ? '<button class="btn" data-act="standdown" title="Deactivate: leaves the bridge but stays in your crew list">STAND DOWN</button>' : ''}
      ${!isNew && crew.length > 1 ? '<button class="btn danger" data-act="remove">REMOVE</button>' : ''}
    </div>
    <div class="st-reserve">${crew.filter((x) => !x.enabled).length ? `Off duty: ${crew.filter((x) => !x.enabled).map((x) => `<button class="chip-sm" data-wake="${x.id}">${esc(memberName(s, x))} ↺</button>`).join(' ')}` : ''}</div>`;

  const q = <T extends HTMLElement>(sel: string) => el.querySelector(sel) as T;
  if (!isNew && ctx.track) ctx.track(q('.st-track'), m);
  const read = (): CrewMember => ({
    ...m,
    provider: q<HTMLSelectElement>('[data-f="provider"]').value as ProviderId,
    model: q<HTMLInputElement>('[data-f="model"]').value.trim(),
    skills: q<HTMLTextAreaElement>('[data-f="skills"]').value.trim(),
  });
  q<HTMLSelectElement>('[data-f="provider"]').addEventListener('change', (e) => {
    const p = (e.target as HTMLSelectElement).value as ProviderId;
    q<HTMLInputElement>('[data-f="model"]').value = '';
    q<HTMLInputElement>('[data-f="model"]').placeholder = placeholder(s, p);
    q('#st-models').innerHTML = modelOptions(p);
    const skills = q<HTMLTextAreaElement>('[data-f="skills"]');
    if (!skills.value.trim() || skills.value === defaultSkills(m.provider)) skills.value = defaultSkills(p);
  });

  const commit = async (next: CrewMember[], extra: Partial<AppSettings> = {}) => {
    await ctx.save({ crew: next, ...extra });
  };
  el.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) =>
    b.addEventListener('click', async () => {
      const act = b.dataset.act;
      if (act === 'close') return ctx.close();
      const edited = read();
      if (act === 'save') {
        const next = isNew ? [...crew, edited] : crew.map((x) => (x.id === m.id ? edited : x));
        await commit(next);
        if (isNew) ctx.close();
      } else if (act === 'command') {
        await commit(crew.map((x) => (x.id === m.id ? edited : x)), { advisorId: m.id });
      } else if (act === 'standdown') {
        await commit(crew.map((x) => (x.id === m.id ? { ...edited, enabled: false } : x)));
        ctx.close();
      } else if (act === 'remove') {
        await commit(crew.filter((x) => x.id !== m.id));
        ctx.close();
      }
    }),
  );
  el.querySelectorAll<HTMLButtonElement>('[data-wake]').forEach((b) =>
    b.addEventListener('click', () => void commit(crew.map((x) => (x.id === b.dataset.wake ? { ...x, enabled: true } : x)))),
  );
}
