import type { KeyApi } from '../../shared/events';
import { SKILL_SOURCE_LABEL, type SkillInfo } from '../../shared/skills';
import { esc } from './format';
import { openModal } from './modals';

const NEW_BODY = `## When to use
Describe the situations this skill is for.

## Steps
1. …
2. …

## Notes
Conventions, gotchas, commands to run.`;

/**
 * The skill library: add, edit, import and switch off skills. Every model on
 * the crew gets them — Claude-engine models natively, Codex models through
 * their instructions.
 */
export function openSkills(api: KeyApi, notify: (msg: string, err?: boolean) => void): void {
  const { el, close: closeModal } = openModal('<div id="sk-body"></div>', 'wide skills');
  const body = () => el.querySelector('#sk-body') as HTMLDivElement;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    closeModal();
  };
  let status = '';

  const row = (s: SkillInfo) => {
    const where = s.source === 'key' ? '' : `<span class="sk-src ${s.source}">${esc(SKILL_SOURCE_LABEL[s.source])}${s.project ? ' · PROJECT' : ''}</span>`;
    const lib = s.source === 'key';
    return `<li class="sk-row ${s.enabled ? '' : 'off'}" data-name="${esc(s.name)}" data-dir="${esc(s.dir)}">
      <label class="sk-toggle" title="${lib ? 'Give this skill to the crew' : 'Share with models that don’t read this folder themselves'}">
        <input type="checkbox" data-a="toggle" ${s.enabled ? 'checked' : ''}/>
      </label>
      <div class="sk-main">
        <div class="sk-name">${esc(s.name)} ${where}${s.inLibrary ? '<span class="sk-src key">IN LIBRARY</span>' : ''}</div>
        <div class="sk-desc">${esc(s.description)}</div>
      </div>
      <div class="sk-acts">
        ${lib ? '<button class="btn small" data-a="edit">EDIT</button>' : s.inLibrary ? '' : '<button class="btn small" data-a="copy" title="Copy into KEY’s library so you can edit it and every model gets it">⇪ LIBRARY</button>'}
        <button class="btn small" data-a="show" title="Show the folder">⌕</button>
        ${lib ? '<button class="btn small danger" data-a="delete" title="Delete">✕</button>' : ''}
      </div>
    </li>`;
  };

  const renderList = async () => {
    const skills = await api.listSkills();
    const lib = skills.filter((s) => s.source === 'key');
    const ext = skills.filter((s) => s.source !== 'key');
    body().innerHTML = `
      <h3>◇ SKILLS</h3>
      <p class="lead">A skill teaches the crew how to do something your way — a checklist, a house style, a script to run. Models read a skill when a task matches its description.</p>
      <div class="sk-bar">
        <button class="btn primary" id="sk-new">+ NEW SKILL</button>
        <button class="btn" id="sk-import" title="A folder with a SKILL.md, or a folder of skill folders">IMPORT FOLDER</button>
        <button class="btn" id="sk-import-zip" title=".zip or .skill archive">IMPORT .ZIP / .SKILL</button>
        <button class="btn" id="sk-open">OPEN LIBRARY FOLDER</button>
      </div>
      ${status ? `<p class="sk-status">${status}</p>` : ''}
      <div class="sk-sec">KEY LIBRARY <span class="opt">· every model on the crew</span></div>
      ${lib.length ? `<ul class="sk-list">${lib.map(row).join('')}</ul>` : '<p class="hint sk-empty">No skills yet. Make one, or import one from a folder or a .zip.</p>'}
      <div class="sk-sec">FROM YOUR OTHER AI TOOLS <span class="opt">· Claude Code, Codex and .agents skill folders</span></div>
      ${
        ext.length
          ? `<ul class="sk-list">${ext.map(row).join('')}</ul>`
          : '<p class="hint sk-empty">None found in ~/.claude/skills, ~/.codex/skills, ~/.agents/skills or this project.</p>'
      }
      <div class="note">Claude-engine models (Claude, DeepSeek, local) load library skills natively. Codex models (OpenAI, ChatGPT) get a list of every skill and read the one a task needs. Skills from other tools are shared the same way — and stay where they are.</div>
      <div class="actions"><button class="btn primary" id="sk-done">DONE</button></div>`;

    const q = (s: string) => body().querySelector(s) as HTMLElement;
    q('#sk-done').addEventListener('click', close);
    q('#sk-new').addEventListener('click', () => renderEditor(null));
    q('#sk-open').addEventListener('click', () => void api.showSkill(''));
    const doImport = async (kind: 'folder' | 'file') => {
      const r = await api.importSkills(kind);
      if (!r) return;
      status = [
        r.imported.length ? `<span class="ok-text">✓ Imported ${r.imported.map(esc).join(', ')}.</span>` : '',
        ...r.errors.map((e) => `<span class="warn-text">✕ ${esc(e)}</span>`),
      ]
        .filter(Boolean)
        .join('<br/>');
      if (r.imported.length) notify(`Skills imported: ${r.imported.join(', ')}`);
      void renderList();
    };
    q('#sk-import').addEventListener('click', () => void doImport('folder'));
    q('#sk-import-zip').addEventListener('click', () => void doImport('file'));
    body()
      .querySelectorAll<HTMLElement>('.sk-row')
      .forEach((li) => {
        const name = li.dataset.name!;
        const dir = li.dataset.dir!;
        li.querySelector<HTMLInputElement>('[data-a="toggle"]')!.addEventListener('change', async (e) => {
          await api.setSkillEnabled(name, (e.target as HTMLInputElement).checked);
          li.classList.toggle('off', !(e.target as HTMLInputElement).checked);
        });
        li.querySelector('[data-a="edit"]')?.addEventListener('click', () => renderEditor(name));
        li.querySelector('[data-a="show"]')?.addEventListener('click', () => void api.showSkill(dir));
        li.querySelector('[data-a="copy"]')?.addEventListener('click', async () => {
          const r = await api.copySkillToLibrary(dir);
          status = r.ok ? `<span class="ok-text">✓ ${esc(name)} is in your library now.</span>` : `<span class="warn-text">✕ ${esc(r.error ?? 'Failed')}</span>`;
          void renderList();
        });
        li.querySelector('[data-a="delete"]')?.addEventListener('click', async () => {
          if (!confirm(`Delete the skill “${name}” and its folder?`)) return;
          await api.deleteSkill(name);
          status = `Deleted ${esc(name)}.`;
          void renderList();
        });
      });
  };

  /** New skill: a simple form. Existing skill: its whole SKILL.md. */
  const renderEditor = async (name: string | null) => {
    const raw = name ? await api.readSkill(name) : null;
    if (name && raw === null) {
      status = `<span class="warn-text">✕ ${esc(name)} is gone.</span>`;
      return renderList();
    }
    body().innerHTML = name
      ? `<h3>◇ EDIT SKILL · ${esc(name.toUpperCase())}</h3>
         <p class="lead">The front matter's <span class="mono">description</span> is what models read to decide when to use the skill — make it specific.</p>
         <div class="field"><label for="sk-raw">SKILL.MD</label><textarea id="sk-raw" class="sk-text tall" spellcheck="false">${esc(raw ?? '')}</textarea></div>
         <p class="hint">Scripts, templates or reference files can sit next to SKILL.md in the skill's folder (⌕ in the list); mention them in the instructions.</p>
         <p class="sk-status" id="sk-err"></p>
         <div class="actions"><button class="btn" id="sk-back">CANCEL</button><button class="btn primary" id="sk-save">SAVE SKILL</button></div>`
      : `<h3>◇ NEW SKILL</h3>
         <p class="lead">Write it once; the whole crew can use it.</p>
         <div class="field"><label for="sk-name">NAME</label><input id="sk-name" type="text" placeholder="e.g. release-notes" spellcheck="false" maxlength="64"/>
           <span class="hint">Lowercase letters, numbers and dashes.</span></div>
         <div class="field"><label for="sk-desc">WHEN TO USE IT</label><textarea id="sk-desc" class="sk-text" rows="2" placeholder="e.g. Draft release notes from the git log since the last tag. Use when asked for release notes or a changelog."></textarea>
           <span class="hint">Models decide from this description whether the skill fits a task.</span></div>
         <div class="field"><label for="sk-instr">INSTRUCTIONS</label><textarea id="sk-instr" class="sk-text tall" spellcheck="false">${esc(NEW_BODY)}</textarea></div>
         <p class="sk-status" id="sk-err"></p>
         <div class="actions"><button class="btn" id="sk-back">CANCEL</button><button class="btn primary" id="sk-save">CREATE SKILL</button></div>`;
    const q = <T extends HTMLElement | null = HTMLElement>(s: string) => body().querySelector(s) as T;
    q('#sk-back').addEventListener('click', () => void renderList());
    const nameEl = q<HTMLInputElement | null>('#sk-name');
    nameEl?.addEventListener('input', () => {
      const v = nameEl.value;
      const slug = v.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
      if (slug !== v) nameEl.value = slug;
    });
    (nameEl ?? q<HTMLTextAreaElement>('#sk-raw')).focus();
    q('#sk-save').addEventListener('click', async () => {
      const r = name
        ? await api.saveSkill({ name, raw: q<HTMLTextAreaElement>('#sk-raw').value, previous: name })
        : await api.saveSkill({ name: nameEl!.value.replace(/^-+|-+$/g, ''), description: q<HTMLTextAreaElement>('#sk-desc').value, body: q<HTMLTextAreaElement>('#sk-instr').value });
      if (!r.ok) {
        q('#sk-err').innerHTML = `<span class="warn-text">✕ ${esc(r.error ?? 'Could not save.')}</span>`;
        return;
      }
      status = `<span class="ok-text">✓ Saved ${esc(r.skill!.name)}.</span>`;
      notify(`Skill saved: ${r.skill!.name}`);
      void renderList();
    });
  };

  void renderList();
}
