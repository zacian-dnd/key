import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { CrewMode, CrewStatus } from '../../shared/crew';
import { usageText } from '../../shared/crew';
import { glowTexture } from './textures';
import { makeBridgeRoom, makeChair, makeHologram, PROVIDER_COLORS } from './procedural';
import { modelOr } from './models';

/** What a seat holds: a crew member, or the empty seat used to add one. */
export type SeatRef = { kind: 'member'; id: string } | { kind: 'add' };

interface Seat {
  ref: SeatRef;
  group: THREE.Group;
  holo: THREE.Object3D | null;
  pick: THREE.Mesh;
  labelEl: HTMLDivElement;
  state: CrewStatus['state'] | 'empty';
  command: boolean;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The mothership's bridge: the advisor on the elevated command seat, active models in crew seats. */
export class Bridge {
  readonly scene = new THREE.Scene();
  private seats: Seat[] = [];
  private seatLayer = new THREE.Group();
  private commandPos: THREE.Vector3;
  private selectedRing: THREE.Mesh;
  selected: SeatRef | null = null;
  hovered: SeatRef | null = null;

  constructor() {
    this.scene.fog = new THREE.FogExp2(0x02060b, 0.02);
    this.scene.add(new THREE.HemisphereLight(0x5f8da0, 0x070a0d, 0.6));
    const key = new THREE.SpotLight(0x9fe9ff, 40, 30, 0.7, 0.6);
    key.position.set(0, 9, 4);
    key.target.position.set(0, 0, -2);
    this.scene.add(key, key.target);
    const warm = new THREE.PointLight(0xffb27a, 12, 14);
    warm.position.set(0, 4.5, -5);
    this.scene.add(warm);

    const room = modelOr('bridge', 18, () => makeBridgeRoom().room);
    this.commandPos = new THREE.Vector3(0, 1.1, -4.6);
    this.scene.add(room);
    this.scene.add(this.seatLayer);
    this.buildWindowView();

    this.selectedRing = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.7, 48),
      new THREE.MeshBasicMaterial({ color: 0x5fe9ff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.selectedRing.rotation.x = -Math.PI / 2;
    this.selectedRing.visible = false;
    this.scene.add(this.selectedRing);
  }

  /** Stars and a distant sun outside the front window. */
  private buildWindowView(): void {
    const n = 1400;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const r = 60 + Math.random() * 60;
      const th = (Math.random() - 0.5) * Math.PI * 1.4;
      const ph = Math.acos(Math.random() * 2 - 1);
      pos.set([r * Math.sin(ph) * Math.sin(th), r * Math.cos(ph) * 0.6 + 6, r * Math.sin(ph) * Math.cos(th) + 10], i * 3);
    }
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 0.6, map: glowTexture(), color: 0xbfe9ff, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })));
    const sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffc46b, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    sun.position.set(-14, 9, 60);
    sun.scale.setScalar(18);
    this.scene.add(sun);
  }

  /** Seat layout: command seat on the platform; crew seats in an arc in front, facing the window. */
  private seatPosition(i: number, total: number): THREE.Vector3 {
    const span = Math.min(1.5, 0.42 * Math.max(total - 1, 1));
    const a = total <= 1 ? 0 : -span / 2 + (span * i) / (total - 1);
    const r = 5.2;
    return new THREE.Vector3(Math.sin(a) * r, 0, -3.2 + Math.cos(a) * r);
  }

  setCrew(members: CrewStatus[], mode: CrewMode): void {
    for (const s of this.seats) {
      this.seatLayer.remove(s.group);
      s.labelEl.remove();
    }
    this.seats = [];
    const commander = members.find((m) => m.role === 'advisor' && m.member.enabled) ?? members.find((m) => m.member.enabled);
    const crew = members.filter((m) => m.member.enabled && m !== commander);

    const make = (ref: SeatRef, status: CrewStatus | null, pos: THREE.Vector3, command: boolean) => {
      const group = new THREE.Group();
      group.position.copy(pos);
      const accent = status ? PROVIDER_COLORS[status.member.provider] ?? 0x5fe9ff : 0x3f6f80;
      const chair = modelOr(command ? 'seat-command' : 'seat', command ? 2.1 : 1.7, () => makeChair(command, accent));
      group.add(chair);
      let holo: THREE.Object3D | null = null;
      if (status) {
        holo = modelOr('hologram', 1.9, () => makeHologram(accent));
        holo.position.set(0, command ? 0.15 : 0.05, 0.02);
        holo.scale.multiplyScalar(command ? 1.12 : 1);
        group.add(holo);
      } else {
        const plus = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x5fe9ff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }));
        plus.position.y = 1.2;
        plus.scale.setScalar(1.1);
        group.add(plus);
      }
      // seat faces the window (+Z); command seat looks over the crew
      group.lookAt(pos.x * 1.6, pos.y, 12);
      const pick = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 2.4, 10), new THREE.MeshBasicMaterial({ visible: false }));
      pick.position.y = 1.1;
      pick.userData.seat = ref;
      group.add(pick);
      const el = document.createElement('div');
      el.className = 'seat-label' + (command ? ' cmd-seat' : '') + (status ? '' : ' empty');
      if (status) {
        const role = mode === 'routed' ? '⚡ ROUTED CREW' : command ? (mode === 'advisor' ? '★ ADVISOR · COMMAND' : '★ LEAD · COMMAND') : 'CREW';
        el.innerHTML = `<div class="sl-role">${role}</div><div class="sl-name">${escapeHtml(status.name)}</div><div class="sl-usage">${escapeHtml(
          status.ready ? usageText(status.member.provider, status.usage) : 'not set up',
        )}</div>${status.member.skills ? `<div class="sl-skills">${escapeHtml(status.member.skills)}</div>` : ''}`;
        el.classList.add('st-' + status.state);
      } else {
        el.innerHTML = `<div class="sl-role">EMPTY SEAT</div><div class="sl-name">+ Add a model</div>`;
      }
      const label = new CSS2DObject(el);
      label.position.y = command ? 2.15 : 2.25;
      group.add(label);
      this.seatLayer.add(group);
      this.seats.push({ ref, group, holo, pick, labelEl: el, state: status?.state ?? 'empty', command });
    };

    if (commander) make({ kind: 'member', id: commander.member.id }, commander, this.commandPos, true);
    const total = crew.length + 1;
    crew.forEach((m, i) => make({ kind: 'member', id: m.member.id }, m, this.seatPosition(i, total), false));
    make({ kind: 'add' }, null, this.seatPosition(crew.length, total), false);
  }

  pickables(): THREE.Object3D[] {
    return this.seats.map((s) => s.pick);
  }

  private same(a: SeatRef | null, b: SeatRef): boolean {
    return !!a && a.kind === b.kind && (a.kind === 'add' || (b.kind === 'member' && a.id === b.id));
  }

  update(dt: number, t: number): void {
    let sel: Seat | undefined;
    for (const s of this.seats) {
      const isSel = this.same(this.selected, s.ref);
      const isHover = this.same(this.hovered, s.ref);
      if (isSel) sel = s;
      s.labelEl.classList.toggle('selected', isSel);
      s.labelEl.classList.toggle('hover', isHover);
      if (!s.holo) continue;
      const working = s.state === 'working';
      const out = s.state === 'exhausted' || s.state === 'offline';
      s.holo.traverse((o) => {
        if (o.name === 'ring') o.rotation.z += dt * (working ? 3 : 0.8);
        if (o.name === 'wire') o.rotation.y += dt * (working ? 2.4 : 0.6);
        if (o.name === 'head') o.position.y = 1.62 + Math.sin(t * 2 + s.group.position.x) * 0.03;
        const m = (o as THREE.Mesh).material as THREE.Material & { opacity?: number; color?: THREE.Color };
        if (m && 'opacity' in m && m.transparent && o.name !== 'glow') {
          m.opacity = out ? 0.12 : working ? 0.35 + Math.sin(t * 8) * 0.15 : 0.32;
        }
        if (o.name === 'glow') (m as THREE.SpriteMaterial).opacity = out ? 0.08 : working ? 0.45 + Math.sin(t * 6) * 0.15 : 0.25;
        if (out && m?.color && o.name === 'glow') m.color.setHex(0xff4d5e);
      });
    }
    this.selectedRing.visible = Boolean(sel);
    if (sel) {
      sel.group.getWorldPosition(this.selectedRing.position);
      this.selectedRing.position.y += 0.03;
      this.selectedRing.scale.setScalar(sel.command ? 1.6 : 1.25);
      (this.selectedRing.material as THREE.MeshBasicMaterial).opacity = 0.6 + Math.sin(t * 4) * 0.3;
    }
  }
}
