import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { SolarSystem, type Body } from './system';
import { Galaxy } from './galaxy';
import { Bridge, type SeatRef } from './bridge';

export type View = 'galaxy' | 'system' | 'bridge';

interface ViewRig {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  labels: CSS2DRenderer;
  home: { pos: THREE.Vector3; target: THREE.Vector3 };
}

const BG = 0x02060b;
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

/**
 * Three linked views — the galaxy of projects, one project's solar system, and
 * the mothership's bridge — with warp transitions between them.
 */
export class Universe {
  readonly system = new SolarSystem();
  readonly galaxy = new Galaxy();
  readonly bridge = new Bridge();
  view: View = 'system';
  private rigs: Record<View, ViewRig>;
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private renderPass: RenderPass;
  private bloom: UnrealBloomPass;
  private clock = new THREE.Clock();
  private raycaster = new THREE.Raycaster();
  private mouse = new THREE.Vector2(-9, -9);
  private downAt = { x: 0, y: 0, button: 0 };
  private focusBody: Body | null = null;
  private lastInteract = 0;
  private anim: { t: number; dur: number; from: THREE.Vector3; to: THREE.Vector3; fromT: THREE.Vector3; toT: THREE.Vector3; done?: () => void } | null = null;
  private warpEl: HTMLDivElement;
  private transitioning = false;

  // callbacks for the HUD
  onSelectBody: (b: Body | null) => void = () => {};
  onEnterSystem: (projectId: string) => void = () => {};
  onSeat: (ref: SeatRef | null) => void = () => {};
  onViewChange: (v: View) => void = () => {};

  constructor(private host: HTMLElement) {
    const w = host.clientWidth;
    const h = host.clientHeight;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.setClearColor(BG, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.id = 'gl';
    host.appendChild(this.renderer.domElement);

    const rig = (scene: THREE.Scene, pos: THREE.Vector3, target: THREE.Vector3, min: number, max: number, fov = 48): ViewRig => {
      const camera = new THREE.PerspectiveCamera(fov, w / h, 0.05, 900);
      camera.position.copy(pos);
      const controls = new OrbitControls(camera, this.renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.minDistance = min;
      controls.maxDistance = max;
      controls.target.copy(target);
      controls.enabled = false;
      controls.addEventListener('start', () => {
        this.lastInteract = performance.now();
        this.focusBody = null;
      });
      const labels = new CSS2DRenderer();
      labels.setSize(w, h);
      labels.domElement.className = 'labels';
      labels.domElement.style.display = 'none';
      host.appendChild(labels.domElement);
      scene.background = new THREE.Color(BG);
      return { scene, camera, controls, labels, home: { pos: pos.clone(), target: target.clone() } };
    };
    this.rigs = {
      galaxy: rig(this.galaxy.scene, new THREE.Vector3(0, 70, 95), new THREE.Vector3(), 10, 320),
      system: rig(this.system.scene, new THREE.Vector3(0, 15, 36), new THREE.Vector3(), 3, 120),
      bridge: rig(this.bridge.scene, new THREE.Vector3(0, 2.9, 8.2), new THREE.Vector3(0, 1.3, -1.8), 2, 11, 55),
    };
    const br = this.rigs.bridge.controls;
    br.maxPolarAngle = Math.PI * 0.52;
    br.minPolarAngle = Math.PI * 0.2;

    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.system.scene, this.rigs.system.camera);
    this.composer.addPass(this.renderPass);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.85, 0.5, 0.15);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.warpEl = document.createElement('div');
    this.warpEl.id = 'warp';
    document.body.appendChild(this.warpEl);

    this.activate('system');
    this.bindInput();
    window.addEventListener('resize', () => this.resize());
    this.renderer.setAnimationLoop(() => this.frame());
  }

  private get rig(): ViewRig {
    return this.rigs[this.view];
  }

  private activate(v: View): void {
    for (const [k, r] of Object.entries(this.rigs) as [View, ViewRig][]) {
      r.controls.enabled = k === v;
      r.labels.domElement.style.display = k === v ? '' : 'none';
    }
    this.view = v;
    this.renderPass.scene = this.rigs[v].scene;
    this.renderPass.camera = this.rigs[v].camera;
    this.bloom.strength = v === 'bridge' ? 0.4 : v === 'galaxy' ? 1.0 : 0.85;
    document.body.dataset.view = v;
    this.onViewChange(v);
  }

  // ---------------------------------------------------------------- input

  private bindInput(): void {
    const el = this.renderer.domElement;
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      this.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    });
    el.addEventListener('pointerleave', () => this.mouse.set(-9, -9));
    el.addEventListener('pointerdown', (e) => (this.downAt = { x: e.clientX, y: e.clientY, button: e.button }));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerup', (e) => {
      if (this.transitioning || Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 5) return;
      if (e.button === 2) this.rightClick();
      else if (e.button === 0) this.leftClick();
    });
  }

  private hit(objs: THREE.Object3D[]): THREE.Object3D | null {
    this.raycaster.setFromCamera(this.mouse, this.rig.camera);
    return this.raycaster.intersectObjects(objs, false)[0]?.object ?? null;
  }

  private pickBody(): Body | null {
    const o = this.hit(this.system.pickables());
    return o ? this.system.bodies.get(o.userData.bodyId as string) ?? null : null;
  }

  private leftClick(): void {
    if (this.view === 'galaxy') {
      const o = this.hit(this.galaxy.pickables());
      if (o) this.onEnterSystem(o.userData.systemId as string);
    } else if (this.view === 'system') {
      const b = this.pickBody();
      this.system.select(b);
      this.onSelectBody(b);
      if (b) this.focus(b);
    } else {
      const o = this.hit(this.bridge.pickables());
      const ref = (o?.userData.seat as SeatRef | undefined) ?? null;
      this.bridge.selected = ref;
      this.onSeat(ref);
    }
  }

  private rightClick(): void {
    if (this.view === 'system') {
      const b = this.pickBody();
      if (b?.kind === 'mothership') this.board();
    } else if (this.view === 'bridge') {
      this.exitBridge();
    }
  }

  focus(b: Body): void {
    this.focusBody = b;
    this.lastInteract = performance.now();
  }

  resetView(): void {
    const r = this.rig;
    this.focusBody = null;
    this.fly(r.home.pos, r.home.target, 1.0);
  }

  // ---------------------------------------------------------------- transitions

  private fly(to: THREE.Vector3, toTarget: THREE.Vector3, dur: number, done?: () => void): void {
    const r = this.rig;
    this.anim = { t: 0, dur, from: r.camera.position.clone(), to: to.clone(), fromT: r.controls.target.clone(), toT: toTarget.clone(), done };
  }

  private warp(color: string, dur: number, mid: () => void): Promise<void> {
    this.transitioning = true;
    this.warpEl.style.setProperty('--warp', color);
    this.warpEl.classList.add('on');
    return new Promise((resolve) =>
      setTimeout(() => {
        mid();
        requestAnimationFrame(() => this.warpEl.classList.remove('on'));
        setTimeout(() => {
          this.transitioning = false;
          resolve();
        }, dur);
      }, dur),
    );
  }

  /** Dive from the galaxy into a project's solar system. */
  async enterSystem(projectId: string | null): Promise<void> {
    if (this.view === 'galaxy' && projectId) {
      const at = this.galaxy.positionOf(projectId);
      if (at) {
        const r = this.rig;
        const dir = r.camera.position.clone().sub(at).normalize();
        this.fly(at.clone().add(dir.multiplyScalar(6)), at, 0.9);
      }
      await new Promise((res) => setTimeout(res, 650));
    }
    await this.warp('#9ff7ff', 350, () => {
      this.activate('system');
      const s = this.rigs.system;
      s.camera.position.set(0, 60, 140);
      s.controls.target.set(0, 0, 0);
      this.fly(s.home.pos, s.home.target, 1.6);
    });
  }

  /** Pull back out to the galaxy. */
  async toGalaxy(currentProjectId: string | null): Promise<void> {
    if (this.view === 'galaxy') return;
    await this.warp('#5f8dff', 300, () => {
      this.activate('galaxy');
      const g = this.rigs.galaxy;
      const at = currentProjectId ? this.galaxy.positionOf(currentProjectId) : null;
      // the camera pulls back slower than the galaxy grows, so growth is visible
      const d = 55 + this.galaxy.size * 1.1;
      g.home.pos.set(0, d * 0.72, d);
      if (at) {
        g.camera.position.copy(at).add(new THREE.Vector3(0, 4, 8));
        g.controls.target.copy(at);
      }
      this.fly(g.home.pos, g.home.target, 1.6);
    });
  }

  /** Board the mothership: the bridge interior. */
  async board(): Promise<void> {
    if (this.view === 'bridge') return;
    if (this.view === 'system') {
      const at = this.system.worldPos(this.system.mothership);
      this.fly(at.clone().add(new THREE.Vector3(0, 1.2, 3)), at, 0.7);
      await new Promise((res) => setTimeout(res, 550));
    }
    await this.warp('#ffffff', 280, () => {
      this.activate('bridge');
      const b = this.rigs.bridge;
      b.camera.position.set(0, 2.2, 10.5);
      b.controls.target.copy(b.home.target);
      this.fly(b.home.pos, b.home.target, 1.2);
    });
  }

  async exitBridge(): Promise<void> {
    if (this.view !== 'bridge') return;
    this.bridge.selected = null;
    this.onSeat(null);
    await this.warp('#ffffff', 250, () => {
      this.activate('system');
      const s = this.rigs.system;
      const at = this.system.worldPos(this.system.mothership);
      s.camera.position.copy(at).add(new THREE.Vector3(0, 2, 5));
      s.controls.target.copy(at);
      this.fly(s.home.pos, s.home.target, 1.2);
    });
  }

  /** Jump straight to a view without animation (e.g. on startup). */
  show(v: View): void {
    this.activate(v);
    const r = this.rig;
    if (v === 'galaxy') {
      const d = 55 + this.galaxy.size * 1.1;
      r.home.pos.set(0, d * 0.72, d);
    }
    r.camera.position.copy(r.home.pos);
    r.controls.target.copy(r.home.target);
  }

  // ---------------------------------------------------------------- frame

  private resize(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    for (const r of Object.values(this.rigs)) {
      r.camera.aspect = w / h;
      r.camera.updateProjectionMatrix();
      r.labels.setSize(w, h);
    }
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.setSize(w, h);
  }

  private frame(): void {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    const t = this.clock.elapsedTime;
    // the system keeps simulating in every view so ships stay where they should be
    this.system.update(dt, t);
    if (this.view === 'galaxy') this.galaxy.update(dt, t);
    if (this.view === 'bridge') this.bridge.update(dt, t);

    const r = this.rig;
    // hover
    if (!this.transitioning) {
      if (this.view === 'system') {
        const b = this.pickBody();
        this.system.hovered = b;
        this.renderer.domElement.style.cursor = b ? 'pointer' : '';
      } else if (this.view === 'galaxy') {
        const o = this.hit(this.galaxy.pickables());
        this.galaxy.hovered = (o?.userData.systemId as string) ?? null;
        this.renderer.domElement.style.cursor = o ? 'pointer' : '';
      } else {
        const o = this.hit(this.bridge.pickables());
        this.bridge.hovered = (o?.userData.seat as SeatRef | undefined) ?? null;
        this.renderer.domElement.style.cursor = o ? 'pointer' : '';
      }
    }

    // camera animation / follow
    if (this.anim) {
      const a = this.anim;
      a.t += dt / a.dur;
      const k = ease(Math.min(1, a.t));
      r.camera.position.lerpVectors(a.from, a.to, k);
      r.controls.target.lerpVectors(a.fromT, a.toT, k);
      if (a.t >= 1) {
        this.anim = null;
        a.done?.();
      }
    } else if (this.view === 'system' && this.focusBody && this.system.bodies.has(this.focusBody.id)) {
      r.controls.target.lerp(this.system.worldPos(this.focusBody), Math.min(1, dt * 3));
    }
    const idle = performance.now() - this.lastInteract > 7000;
    r.controls.autoRotate = idle && this.view !== 'bridge' && !this.anim;
    r.controls.autoRotateSpeed = this.view === 'galaxy' ? 0.25 : 0.3;
    r.controls.update();

    this.composer.render();
    r.labels.render(r.scene, r.camera);
  }
}
