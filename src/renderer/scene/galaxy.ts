import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { glowTexture, ringTexture } from './textures';

export interface GalaxySystem {
  id: string;
  name: string;
  detail: string;
  crew: number;
  active: boolean;
}

interface Sys extends GalaxySystem {
  obj: THREE.Group;
  pick: THREE.Mesh;
  star: THREE.Sprite;
  ring: THREE.Sprite;
  labelEl: HTMLDivElement;
  born: number;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

const ARMS = 3;
const TWIST = 0.11;

/** Galaxy radius for a number of star systems: empty with none, growing with each project. */
export function galaxyRadius(n: number): number {
  return n === 0 ? 0 : 12 + 7.5 * Math.ceil(n / ARMS);
}

/**
 * The overview: a spiral galaxy where every project is a star system. It starts
 * empty and grows as projects are added; existing systems keep their place.
 */
export class Galaxy {
  readonly scene = new THREE.Scene();
  private disk = new THREE.Group();
  private dust: THREE.Points | null = null;
  private core: THREE.Sprite;
  private halo: THREE.Sprite;
  private systems = new Map<string, Sys>();
  private running: string | null = null;
  private count = 0;
  private radius = 0;
  private shownRadius = 0;
  private clock = 0;
  hovered: string | null = null;

  constructor() {
    this.scene.fog = new THREE.FogExp2(0x02060b, 0.003);
    this.scene.add(this.disk);
    this.core = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffd9a8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x5f8dff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.disk.add(this.core, this.halo);
    this.buildBackground();
  }

  get size(): number {
    return this.radius;
  }

  private buildBackground(): void {
    const m = 1500;
    const bp = new Float32Array(m * 3);
    for (let i = 0; i < m; i++) {
      const r = 220 + Math.random() * 100;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(Math.random() * 2 - 1);
      bp.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th)], i * 3);
    }
    const bg = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(bp, 3));
    this.scene.add(new THREE.Points(bg, new THREE.PointsMaterial({ size: 1, map: glowTexture(), color: 0x9fc9e6, transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })));
  }

  /** Spiral arms whose size and density follow the number of systems. */
  private rebuildDust(): void {
    if (this.dust) {
      this.disk.remove(this.dust);
      this.dust.geometry.dispose();
      this.dust = null;
    }
    if (!this.count) return;
    const R = this.radius;
    const n = Math.min(26000, 1800 + this.count * 1400);
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const c = new THREE.Color();
    // fixed seed so the shape only changes by growing
    let seed = 1337;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) {
      const arm = i % ARMS;
      const r = Math.pow(rnd(), 0.75) * (R + 6) + 1.5;
      const theta = arm * ((Math.PI * 2) / ARMS) + r * TWIST + (rnd() - 0.5) * (0.45 + 7 / r);
      const spread = (rnd() - 0.5) * (1 + r * 0.06);
      pos.set([Math.cos(theta) * r + spread, (rnd() - 0.5) * (5 / (1 + r * 0.08)), Math.sin(theta) * r + spread], i * 3);
      const k = r / (R + 6);
      c.setHSL(0.08 + k * 0.5 + rnd() * 0.05, 0.75, 0.75 - k * 0.25);
      col.set([c.r, c.g, c.b], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.dust = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.7, map: glowTexture(), vertexColors: true, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.disk.add(this.dust);
  }

  /**
   * Where the i-th system sits: the first ones near the core, later ones further
   * out along the arms, so adding projects never moves existing stars.
   */
  private place(i: number, id: string): THREE.Vector3 {
    const arm = i % ARMS;
    const ring = Math.floor(i / ARMS);
    const r = 11 + ring * 7.5 + (hash(id) - 0.5) * 2.5;
    const theta = arm * ((Math.PI * 2) / ARMS) + r * TWIST + (hash(id + '@') - 0.5) * 0.3;
    return new THREE.Vector3(Math.cos(theta) * r, (hash(id + '^') - 0.5) * 1.5, Math.sin(theta) * r);
  }

  /** `list` in creation order (the order of projects in settings). */
  setSystems(list: GalaxySystem[]): void {
    const keep = new Set(list.map((s) => s.id));
    for (const [id, s] of this.systems) {
      if (!keep.has(id)) {
        this.disk.remove(s.obj);
        s.labelEl.remove();
        this.systems.delete(id);
      }
    }
    list.forEach((info, i) => {
      let s = this.systems.get(info.id);
      if (!s) {
        const obj = new THREE.Group();
        const color = new THREE.Color().setHSL(hash(info.id + 'c') * 0.2 + 0.08, 0.9, 0.65);
        const star = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
        star.scale.setScalar(0.01);
        obj.add(star);
        const ring = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringTexture(), color: 0x5fe9ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
        ring.scale.setScalar(7);
        obj.add(ring);
        for (let k = 0; k < 4; k++) {
          const p = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x9fe9ff, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
          p.scale.setScalar(0.7);
          p.userData.orbit = 1.6 + k * 0.7;
          p.userData.speed = 0.6 / (1 + k);
          p.name = 'mini';
          obj.add(p);
        }
        const pick = new THREE.Mesh(new THREE.SphereGeometry(3.2, 8, 6), new THREE.MeshBasicMaterial({ visible: false }));
        pick.userData.systemId = info.id;
        obj.add(pick);
        const el = document.createElement('div');
        el.className = 'node-label k-system';
        const label = new CSS2DObject(el);
        label.position.y = 3.4;
        obj.add(label);
        obj.position.copy(this.place(i, info.id));
        this.disk.add(obj);
        s = { ...info, obj, pick, star, ring, labelEl: el, born: this.clock };
        this.systems.set(info.id, s);
      }
      Object.assign(s, info);
      s.labelEl.innerHTML = `${info.name.toUpperCase()}<small>${info.crew} crew${info.active ? ' · CURRENT' : ''}</small>`;
      s.labelEl.classList.toggle('current', info.active);
    });
    if (list.length !== this.count) {
      this.count = list.length;
      this.radius = galaxyRadius(this.count);
      this.rebuildDust();
    }
  }

  setRunning(id: string | null): void {
    this.running = id;
  }

  /** World position of a project's star (the disk rotates). */
  positionOf(id: string): THREE.Vector3 | null {
    const s = this.systems.get(id);
    return s ? s.obj.getWorldPosition(new THREE.Vector3()) : null;
  }

  pickables(): THREE.Object3D[] {
    return [...this.systems.values()].map((s) => s.pick);
  }

  update(dt: number, t: number): void {
    this.clock = t;
    this.disk.rotation.y += dt * 0.006;
    // grow smoothly toward the current size
    this.shownRadius += (this.radius - this.shownRadius) * Math.min(1, dt * 1.5);
    const grow = this.radius ? this.shownRadius / this.radius : 0;
    if (this.dust) {
      this.dust.scale.setScalar(Math.max(0.01, grow));
      (this.dust.material as THREE.PointsMaterial).opacity = Math.min(0.85, grow * 0.9);
    }
    const R = this.shownRadius;
    this.core.scale.setScalar(Math.max(0.01, 8 + R * 0.45));
    this.core.material.opacity = Math.min(0.9, R / 20);
    this.halo.scale.setScalar(Math.max(0.01, R * 2.6));
    this.halo.material.opacity = Math.min(0.25, R / 120);

    for (const s of this.systems.values()) {
      const hot = s.id === this.hovered;
      const run = s.id === this.running;
      const age = Math.min(1, (t - s.born) / 1.2); // new systems ignite
      s.star.scale.setScalar(Math.max(0.01, age * (s.active ? 6.5 : 5) * (hot ? 1.35 : 1) * (run ? 1 + Math.sin(t * 5) * 0.15 : 1)));
      s.ring.material.opacity = age * (s.active ? 0.7 : hot ? 0.6 : 0.25);
      s.ring.material.rotation += dt * (run ? 2 : 0.3);
      s.obj.children.forEach((c) => {
        if (c.name !== 'mini') return;
        const o = c.userData.orbit as number;
        const a = t * (c.userData.speed as number) + o;
        c.position.set(Math.cos(a) * o, 0, Math.sin(a) * o);
      });
    }
  }
}
