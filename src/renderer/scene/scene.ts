import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { Graph, type GNode } from './graph';
import { glowTexture } from './textures';

const BG = 0x02060b;

export class HoloScene {
  readonly graph = new Graph();
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private labels: CSS2DRenderer;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private controls: OrbitControls;
  private clock = new THREE.Clock();
  private raycaster = new THREE.Raycaster();
  private mouse = new THREE.Vector2(-9, -9);
  private sweep: THREE.Mesh;
  private stars: THREE.Points;
  private focusTarget: THREE.Vector3 | null = null;
  private lastInteract = 0;
  private downAt = { x: 0, y: 0 };
  onSelect: (n: GNode | null) => void = () => {};

  constructor(private host: HTMLElement) {
    const w = host.clientWidth;
    const h = host.clientHeight;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.setClearColor(BG, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.id = 'gl';

    this.labels = new CSS2DRenderer();
    this.labels.setSize(w, h);
    this.labels.domElement.id = 'labels';
    host.appendChild(this.labels.domElement);

    this.scene.fog = new THREE.FogExp2(BG, 0.018);
    this.camera = new THREE.PerspectiveCamera(48, w / h, 0.1, 400);
    this.camera.position.set(0, 9, 24);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.35;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 70;
    this.controls.target.set(0, 0, 0);
    this.controls.addEventListener('start', () => {
      this.lastInteract = performance.now();
      this.focusTarget = null;
    });

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.8, 0.5, 0.12);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.scene.add(this.graph.group);
    this.sweep = this.buildFloor();
    this.stars = this.buildStars();

    window.addEventListener('resize', () => this.resize());
    const el = this.renderer.domElement;
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      this.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    });
    el.addEventListener('pointerleave', () => this.mouse.set(-9, -9));
    el.addEventListener('pointerdown', (e) => (this.downAt = { x: e.clientX, y: e.clientY }));
    el.addEventListener('pointerup', (e) => {
      if (Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 5) return; // was a drag
      const hit = this.pick();
      this.graph.select(hit);
      this.onSelect(hit);
      if (hit) this.focus(hit);
    });

    this.renderer.setAnimationLoop(() => this.frame());
  }

  private buildFloor(): THREE.Mesh {
    const floor = new THREE.Group();
    floor.position.y = -6;
    const grid = new THREE.PolarGridHelper(26, 24, 10, 96, 0x1a6f8a, 0x0d3a4a);
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.35;
    floor.add(grid);

    for (const [r, o] of [
      [26, 0.5],
      [10, 0.35],
      [4, 0.5],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(r - 0.04, r, 128),
        new THREE.MeshBasicMaterial({ color: 0x3fd8ff, transparent: true, opacity: o, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      ring.rotation.x = -Math.PI / 2;
      floor.add(ring);
    }
    // tick marks around the rim
    const ticks: number[] = [];
    for (let i = 0; i < 180; i++) {
      const a = (i / 180) * Math.PI * 2;
      const r1 = 26.3;
      const r2 = i % 15 === 0 ? 27.6 : i % 5 === 0 ? 27 : 26.7;
      ticks.push(Math.cos(a) * r1, 0, Math.sin(a) * r1, Math.cos(a) * r2, 0, Math.sin(a) * r2);
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3));
    floor.add(new THREE.LineSegments(tg, new THREE.LineBasicMaterial({ color: 0x3fd8ff, transparent: true, opacity: 0.55 })));

    // radar sweep
    const sweep = new THREE.Mesh(
      new THREE.CircleGeometry(26, 64, 0, Math.PI / 5),
      new THREE.MeshBasicMaterial({ color: 0x3fd8ff, transparent: true, opacity: 0.07, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    sweep.rotation.x = -Math.PI / 2;
    floor.add(sweep);

    // soft glow pool under the core
    const pool = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x1a8fb0, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }));
    pool.scale.set(22, 22, 1);
    pool.position.y = 0.05;
    floor.add(pool);

    this.scene.add(floor);
    return sweep;
  }

  private buildStars(): THREE.Points {
    const n = 1800;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const r = 60 + Math.random() * 120;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(Math.random() * 2 - 1);
      pos[i * 3] = r * Math.sin(ph) * Math.cos(th);
      pos[i * 3 + 1] = r * Math.cos(ph) * 0.6;
      pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(
      g,
      new THREE.PointsMaterial({ size: 0.5, map: glowTexture(), color: 0x6fc9e6, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
    );
    this.scene.add(pts);
    return pts;
  }

  private pick(): GNode | null {
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const hits = this.raycaster.intersectObjects(this.graph.pickables(), false);
    const id = hits[0]?.object.userData.nodeId as string | undefined;
    return id ? this.graph.nodes.get(id) ?? null : null;
  }

  focus(n: GNode): void {
    this.focusTarget = n.pos;
    this.lastInteract = performance.now();
  }

  resetView(): void {
    this.focusTarget = null;
    this.controls.target.set(0, 0, 0);
    this.camera.position.set(0, 9, 24);
  }

  private resize(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.setSize(w, h);
  }

  private frame(): void {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    const t = this.clock.elapsedTime;

    this.graph.update(dt, t, this.camera);
    this.sweep.rotation.z -= dt * 0.6;
    this.stars.rotation.y += dt * 0.004;

    // hover
    const hov = this.pick();
    if (hov !== this.graph.hovered) {
      this.graph.hovered = hov;
      this.renderer.domElement.style.cursor = hov ? 'pointer' : '';
    }

    // ease camera target toward the focused node
    if (this.focusTarget) {
      this.controls.target.lerp(this.focusTarget, Math.min(1, dt * 3));
    } else if (performance.now() - this.lastInteract > 12000) {
      this.controls.target.lerp(ZERO, Math.min(1, dt * 0.5));
    }
    this.controls.autoRotate = performance.now() - this.lastInteract > 6000;
    this.controls.update();

    this.composer.render();
    this.labels.render(this.scene, this.camera);
  }
}

const ZERO = new THREE.Vector3();
