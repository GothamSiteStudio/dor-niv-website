/*
 * NO LIMITS LAB – interactive 3D explainers for dornivrunningcoach.co.il
 *
 * Source of js/x3d.js (the bundled, minified file the page loads lazily).
 * Rebuild after editing, from any folder that has three@0.187.0 and esbuild installed:
 *   NODE_PATH=<that folder>/node_modules npx esbuild js/x3d.src.js --bundle --format=esm \
 *     --minify --target=es2020 --legal-comments=none --outfile=js/x3d.js
 * Three.js is MIT licensed (https://threejs.org).
 *
 * Four labs, each mounted on an element with data-x3d="<kind>":
 *   load  – why runners get injured: weekly load vs. what the body is ready for
 *   plan  – a living weekly plan that adapts to what happened this week
 *   body  – the five common running injuries on a 3D runner
 *   pace  – two "you"s racing: today's time vs. the goal time
 * Every lab keeps working as a plain HTML tool when WebGL is unavailable.
 */
import {
  WebGLRenderer, Scene, PerspectiveCamera, Color, Fog, Vector2, Vector3, Group, Mesh, Raycaster,
  BoxGeometry, CylinderGeometry, CapsuleGeometry, SphereGeometry, TorusGeometry, PlaneGeometry, CircleGeometry, RingGeometry,
  BufferGeometry, BufferAttribute, EdgesGeometry, QuadraticBezierCurve3,
  MeshStandardMaterial, MeshBasicMaterial, ShaderMaterial, LineBasicMaterial, PointsMaterial, SpriteMaterial,
  LineSegments, Line, Points, Sprite, HemisphereLight, DirectionalLight,
  CanvasTexture, SRGBColorSpace, AdditiveBlending
} from 'three';

/* ---------- brand & helpers ---------- */

const COL = {
  bg: '#0b1113', bg2: '#121b1e', line: '#22302f', ink: '#f2f5f4', mute: '#a9b6b4', teal: '#3cc4b9',
  easy: '#2fae9f', quality: '#d4862a', long: '#6c86f0', strength: '#cfd6d4', rest: '#3a4749',
  warn: '#e8a33d', danger: '#ff5a4f'
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const reducedMotion = () =>
  matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.documentElement.getAttribute('data-a11y-reduce-motion') === 'true';
const he = n => n.toLocaleString('he-IL');

/* One Matomo event per lab per page view, so reports show who played with it.
   Category "Engagement" never matches the lead goals (phone/form/WhatsApp). */
const engagedLabs = new Set();
function engaged(id) {
  if (engagedLabs.has(id)) return;
  engagedLabs.add(id);
  (window._paq = window._paq || []).push(['trackEvent', 'Engagement', '3d_interact', id]);
}

let glowTexture;
function glowTex() {
  if (glowTexture) return glowTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.2, 'rgba(255,255,255,.6)');
  r.addColorStop(0.5, 'rgba(255,255,255,.14)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  glowTexture = new CanvasTexture(c);
  glowTexture.colorSpace = SRGBColorSpace;
  return glowTexture;
}
function glowSprite(color, size, opacity = 1, onTop = false) {
  const s = new Sprite(new SpriteMaterial({
    map: glowTex(), color, transparent: true, opacity,
    blending: AdditiveBlending, depthWrite: false, depthTest: !onTop
  }));
  s.scale.setScalar(size);
  if (onTop) s.renderOrder = 10;
  return s;
}

/* Grid floor that fades into the background, with a soft teal pool of light. */
function makeFloor(size, cell) {
  const mat = new ShaderMaterial({
    uniforms: {
      uBg: { value: new Color(COL.bg) }, uLine: { value: new Color('#1e3836') },
      uGlow: { value: new Color(COL.teal) }, uCell: { value: cell }, uR: { value: size }
    },
    vertexShader: 'varying vec3 vP;void main(){vec4 w=modelMatrix*vec4(position,1.);vP=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}',
    fragmentShader: `uniform vec3 uBg,uLine,uGlow;uniform float uCell,uR;varying vec3 vP;
void main(){vec2 p=vP.xz/uCell;vec2 g=abs(fract(p-.5)-.5)/fwidth(p);float l=1.-min(min(g.x,g.y),1.);
float d=length(vP.xz);float fade=1.-smoothstep(uR*.3,uR,d);
vec3 c=mix(uBg,uLine,l*fade)+uGlow*.07*(1.-smoothstep(0.,uR*.6,d));
gl_FragColor=vec4(c,1.);
#include <colorspace_fragment>
}`,
    toneMapped: false
  });
  const m = new Mesh(new PlaneGeometry(size * 2.4, size * 2.4), mat);
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = -1;
  return m;
}

/* ---------- Stage: renderer, camera rig, input, labels, lifecycle ---------- */

class Stage {
  constructor(root, o) {
    this.root = root;
    this.box = root.querySelector('.x3d-stage');
    this.o = Object.assign({
      fov: 38, yaw: 0, pitch: 0.35, dist: 12, target: [0, 1, 0], yawRange: 1.1,
      pitchRange: [0.06, 1.15], sway: 0.1, fitAspect: 1.2, fogNear: 22, fogFar: 52
    }, o);
    this.base = { yaw: this.o.yaw, pitch: this.o.pitch, dist: this.o.dist, target: this.o.target, fitAspect: this.o.fitAspect };
    const r = this.renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, innerWidth < 700 ? 1.75 : 2));
    r.outputColorSpace = SRGBColorSpace;
    r.setClearColor(COL.bg, 1);
    r.domElement.className = 'x3d-gl';
    r.domElement.setAttribute('aria-hidden', 'true');
    this.box.prepend(r.domElement);

    this.scene = new Scene();
    this.scene.fog = new Fog(COL.bg, this.o.fogNear, this.o.fogFar);
    this.camera = new PerspectiveCamera(this.o.fov, 1, 0.1, 200);
    this.target = new Vector3(...this.o.target);
    this.targetGoal = this.target.clone();
    this.yaw = this.yawGoal = this.o.yaw;
    this.pitch = this.pitchGoal = this.o.pitch;
    this.dist = this.distGoal = this.o.dist;
    this.fitK = 1; this.t = 0; this.at = 0; this.lastInput = -99;
    this.updates = []; this.labels = [];
    this.paused = reducedMotion();
    this.free = true;
    this.overlay = this.box.querySelector('.x3d-labels');

    this.scene.add(new HemisphereLight('#cdf3ef', COL.bg, 1.2));
    const key = new DirectionalLight('#ffffff', 1.8); key.position.set(4, 9, 7); this.scene.add(key);
    const rim = new DirectionalLight(COL.teal, 1.4); rim.position.set(-7, 5, -6); this.scene.add(rim);

    this.input();
    this.watch();

    const pb = this.box.querySelector('.x3d-pause');
    if (pb) {
      const sync = () => {
        pb.setAttribute('aria-pressed', String(this.paused));
        pb.setAttribute('aria-label', this.paused ? 'הפעלת האנימציה' : 'עצירת האנימציה');
        pb.textContent = this.paused ? '▶' : '❚❚';
      };
      sync();
      pb.addEventListener('click', () => { this.paused = !this.paused; sync(); this.onPause && this.onPause(); });
    }
  }

  input() {
    const el = this.renderer.domElement;
    let d = null;
    const ndc = e => {
      const b = el.getBoundingClientRect();
      return new Vector2((e.clientX - b.left) / b.width * 2 - 1, -(e.clientY - b.top) / b.height * 2 + 1);
    };
    el.addEventListener('pointerdown', e => {
      d = { x: e.clientX, y: e.clientY, yaw: this.yawGoal, pitch: this.pitchGoal, mouse: e.pointerType === 'mouse', moved: false, custom: false };
      if (this.onPointerDown && this.onPointerDown(e, ndc(e))) {
        d.custom = true;
        el.setPointerCapture(e.pointerId);
      }
    });
    el.addEventListener('pointermove', e => {
      if (!d) { if (this.onHover && e.pointerType === 'mouse') this.onHover(ndc(e)); return; }
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved) {
        if (Math.hypot(dx, dy) < 6) return;
        d.moved = true;
        if (!d.custom) { try { el.setPointerCapture(e.pointerId); } catch (_) { /* already released */ } }
        this.touched();
      }
      if (d.custom) { this.onDrag && this.onDrag(dx, dy); return; }
      const yr = this.o.yawRange;
      this.yawGoal = clamp(d.yaw - dx * 0.007, this.o.yaw - yr, this.o.yaw + yr);
      if (d.mouse) this.pitchGoal = clamp(d.pitch + dy * 0.005, this.o.pitchRange[0], this.o.pitchRange[1]);
      this.lastInput = this.t;
    });
    const end = e => {
      if (!d) return;
      if (!d.moved && this.onTap) { this.touched(); this.onTap(ndc(e), e); }
      d = null;
      this.lastInput = this.t;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', () => { d = null; });
    el.addEventListener('pointerleave', () => { if (!d && this.onHover) this.onHover(null); });
  }

  touched() {
    this.box.classList.add('x3d-touched');
    this.onEngage && this.onEngage();
  }

  watch() {
    new ResizeObserver(([e]) => this.resize(e.contentRect.width, e.contentRect.height)).observe(this.box);
    new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; this.kick(); }, { rootMargin: '120px 0px' }).observe(this.box);
    document.addEventListener('visibilitychange', () => this.kick());
  }

  resize(w, h) {
    if (!w || !h) return;
    this.w = w; this.h = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const a = w / h;
    const narrow = !!this.o.narrow && a < 1;
    if (narrow !== this.narrow) {
      this.narrow = narrow;
      const c = Object.assign({}, this.base, narrow ? this.o.narrow : {});
      Object.assign(this.o, c);
      this.yawGoal = c.yaw; this.pitchGoal = c.pitch; this.distGoal = c.dist; this.targetGoal.set(...c.target);
      if (!this.sized) { this.yaw = c.yaw; this.pitch = c.pitch; this.target.set(...c.target); }
    }
    this.fitK = a < this.o.fitAspect ? Math.min(2.3, Math.pow(this.o.fitAspect / a, 0.85)) : 1;
    if (!this.sized) { this.dist = this.distGoal * this.fitK; this.sized = true; }
    this.kick();
  }

  kick() {
    if (this.visible && !document.hidden && !this.raf && this.w) {
      this.prev = 0;
      this.raf = requestAnimationFrame(n => this.frame(n));
    }
  }

  frame(now) {
    this.raf = 0;
    if (!this.visible || document.hidden) return;
    this.raf = requestAnimationFrame(n => this.frame(n));
    const dt = this.prev ? Math.min(0.05, (now - this.prev) / 1000) : 1 / 60;
    this.prev = now;
    this.t += dt;
    if (!this.paused) this.at += dt;

    if (this.free && !this.paused && this.o.sway && this.t - this.lastInput > 5) {
      this.yawGoal = damp(this.yawGoal, this.o.yaw + Math.sin(this.t * 0.22) * this.o.sway, 0.8, dt);
    }
    for (const u of this.updates) u(dt, this.at);

    this.yaw = damp(this.yaw, this.yawGoal, 6, dt);
    this.pitch = damp(this.pitch, this.pitchGoal, 6, dt);
    this.dist = damp(this.dist, this.distGoal * this.fitK, 4, dt);
    this.target.lerp(this.targetGoal, 1 - Math.exp(-4 * dt));
    const cp = Math.cos(this.pitch);
    this.camera.position.set(
      this.target.x + this.dist * cp * Math.sin(this.yaw),
      this.target.y + this.dist * Math.sin(this.pitch),
      this.target.z + this.dist * cp * Math.cos(this.yaw)
    );
    this.camera.lookAt(this.target);
    this.renderer.render(this.scene, this.camera);
    this.place();
  }

  label(text, cls) {
    const el = document.createElement('div');
    el.className = 'x3d-label ' + (cls || '');
    el.textContent = text;
    this.overlay.appendChild(el);
    const L = { el, pos: new Vector3(), show: true, on: true, wid: null, below: false };
    L.set = text => { if (el.textContent !== text) { el.textContent = text; L.wid = null; } };
    this.labels.push(L);
    return L;
  }

  place() {
    const v = this._v || (this._v = new Vector3());
    for (const L of this.labels) {
      v.copy(L.pos).project(this.camera);
      const on = L.show && v.z < 1 && v.x > -1.15 && v.x < 1.15 && v.y > -1.15 && v.y < 1.15;
      if (on !== L.on) { L.el.style.opacity = on ? '' : '0'; L.on = on; }
      if (!on) continue;
      if (L.wid == null) L.wid = L.el.offsetWidth;
      const half = Math.min(L.wid / 2 + 8, this.w / 2);
      const x = clamp((v.x + 1) * 0.5 * this.w, half, this.w - half);
      const y = (1 - v.y) * 0.5 * this.h;
      L.el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,${L.below ? '40%' : '-100%'})`;
    }
  }

  screen(world) {
    const v = (this._s || (this._s = new Vector3())).copy(world).project(this.camera);
    return { x: (v.x + 1) * 0.5 * this.w, y: (1 - v.y) * 0.5 * this.h, ok: v.z < 1 };
  }
}

/* Mounts the 3D part; on failure the lab stays a plain HTML tool. */
function mountStage(lab, opts) {
  try {
    lab.stage = new Stage(lab.root, opts);
    lab.stage.onEngage = () => engaged(lab.id);
    lab.build();
  } catch (err) {
    console.warn('[x3d]', lab.id, err);
    lab.stage = null;
    lab.root.classList.add('no3d');
  }
}

function outputs(root) {
  return name => root.querySelector(`[data-out="${name}"]`) || { textContent: '', style: {}, setAttribute() {}, innerHTML: '' };
}

/* ===================================================================
   01 · LOAD LAB – why runners get injured
   Simplified acute:chronic model: each week vs. the average of the 4 before it.
   =================================================================== */

const LOAD_PRESETS = {
  typical: [20, 30, 15, 35, 42, 20, 48, 30, 55, 58, 30, 40],
  coach: [20, 23, 26, 20, 28, 31, 34, 26, 36, 39, 30, 28]
};
const LOAD_BASE = 20, KM = 0.1;
const LEVELS = [
  { c: new Color(COL.teal), name: 'בטוח' },
  { c: new Color(COL.warn), name: 'על הקצה' },
  { c: new Color(COL.danger), name: 'סיכון גבוה' }
];

function loadRisk(weeks) {
  return weeks.map((km, i) => {
    let sum = 0;
    for (let k = i - 4; k < i; k++) sum += k < 0 ? LOAD_BASE : weeks[k];
    const chronic = sum / 4;
    const ratio = chronic ? km / chronic : 1;
    return { km, chronic, ceiling: chronic * 1.3, ratio, level: ratio > 1.5 ? 2 : ratio > 1.3 ? 1 : 0 };
  });
}

class LoadLab {
  constructor(root) {
    this.root = root; this.id = 'load';
    this.out = outputs(root);
    this.weeks = LOAD_PRESETS.typical.slice();
    this.preset = 'typical';
    this.sel = 6;
    this.risk = loadRisk(this.weeks);
    mountStage(this, { yaw: 0.72, pitch: 0.3, dist: 15, target: [0.5, 2.0, 0], fitAspect: 1.45, yawRange: 0.85, sway: 0.08,
      narrow: { yaw: 1.0, pitch: 0.34, dist: 16.5, target: [0.7, 2.0, 0], fitAspect: 0.85 } });
    this.bindUI();
    this.refresh();
  }

  build() {
    const s = this.stage, sc = s.scene;
    sc.add(makeFloor(17, 1.25));
    const barGeo = new BoxGeometry(0.72, 1, 0.72); barGeo.translate(0, 0.5, 0);
    const capGeo = new BoxGeometry(0.78, 0.05, 0.78);
    const envGeo = new BoxGeometry(0.98, 1, 0.98); envGeo.translate(0, 0.5, 0);
    const envEdges = new EdgesGeometry(envGeo);
    this.bars = this.weeks.map((km, i) => {
      const x = (5.5 - i) * 1.25;
      const g = new Group(); g.position.x = x; sc.add(g);
      const mat = new MeshStandardMaterial({ color: COL.teal, emissive: COL.teal, emissiveIntensity: 0.18, roughness: 0.42, metalness: 0.05 });
      const bar = new Mesh(barGeo, mat); bar.userData.i = i; g.add(bar);
      const capMat = new MeshBasicMaterial({ color: COL.teal });
      const cap = new Mesh(capGeo, capMat); g.add(cap);
      const env = new Mesh(envGeo, new MeshBasicMaterial({ color: COL.teal, transparent: true, opacity: 0.06, depthWrite: false }));
      g.add(env);
      const edges = new LineSegments(envEdges, new LineBasicMaterial({ color: COL.teal, transparent: true, opacity: 0.38 }));
      g.add(edges);
      const halo = glowSprite(COL.danger, 1.7, 0); g.add(halo);
      const tick = s.label(String(i + 1), 'x3d-tick'); tick.pos.set(x, 0, 1.05);
      return { g, bar, mat, cap, capMat, env, edges, halo, h: km * KM, ch: 1.3 * LOAD_BASE * KM, col: new Color(COL.teal) };
    });

    this.selRing = new Mesh(new RingGeometry(0.66, 0.76, 48), new MeshBasicMaterial({ color: COL.ink, transparent: true, opacity: 0.9 }));
    this.selRing.rotation.x = -Math.PI / 2;
    this.selRing.position.set(this.bars[this.sel].g.position.x, 0.012, 0);
    sc.add(this.selRing);
    this.selLabel = s.label('', 'x3d-tag');

    const cg = this.ceilGeo = new BufferGeometry();
    cg.setAttribute('position', new BufferAttribute(new Float32Array(12 * 3), 3));
    sc.add(new Line(cg, new LineBasicMaterial({ color: COL.teal })));

    const ax = (5.5 - 12) * 1.25 - 0.3;
    const arch = new Mesh(new TorusGeometry(1.2, 0.06, 12, 64, Math.PI), new MeshBasicMaterial({ color: COL.teal }));
    arch.rotation.y = Math.PI / 2; arch.position.x = ax; sc.add(arch);
    const ag = glowSprite(COL.teal, 3.4, 0.35); ag.position.set(ax, 1.2, 0); sc.add(ag);
    s.label('יום המרוץ 🏁', 'x3d-tag x3d-tag--teal').pos.set(ax, 1.75, 0);
    s.label('שבוע', 'x3d-tick x3d-tick--name').pos.set(this.bars[0].g.position.x + 1.15, 0, 1.05);

    s.updates.push((dt, at) => this.tick(dt, at));

    const ray = new Raycaster();
    const pick = ndc => {
      ray.setFromCamera(ndc, s.camera);
      const hit = ray.intersectObjects(this.bars.map(b => b.bar))[0];
      return hit ? hit.object.userData.i : -1;
    };
    s.onTap = ndc => { const i = pick(ndc); if (i >= 0) this.select(i); };
    s.onHover = ndc => { s.renderer.domElement.style.cursor = ndc && pick(ndc) >= 0 ? 'ns-resize' : ''; };
    s.onPointerDown = (e, ndc) => {
      if (e.pointerType !== 'mouse') return false;
      const i = pick(ndc);
      if (i < 0) return false;
      this.select(i);
      this.dragKm = this.weeks[i];
      return true;
    };
    s.onDrag = (dx, dy) => this.setKm(this.sel, Math.round(this.dragKm - dy * 0.15));
  }

  tick(dt, at) {
    const pos = this.ceilGeo.attributes.position;
    this.bars.forEach((b, i) => {
      const r = this.risk[i];
      b.h = damp(b.h, r.km * KM, 7, dt);
      b.ch = damp(b.ch, r.ceiling * KM, 7, dt);
      b.bar.scale.y = Math.max(0.001, b.h);
      b.cap.position.y = b.h + 0.025;
      b.env.scale.y = b.ch;
      b.edges.scale.y = b.ch;
      b.col.lerp(LEVELS[r.level].c, 1 - Math.exp(-8 * dt));
      b.mat.color.copy(b.col); b.mat.emissive.copy(b.col); b.capMat.color.copy(b.col);
      const pulse = r.level === 2 ? 0.5 + 0.5 * Math.sin(at * 5 + i) : 0;
      b.mat.emissiveIntensity = 0.18 + 0.4 * pulse;
      b.halo.material.opacity = damp(b.halo.material.opacity, r.level === 2 ? 0.3 + 0.35 * pulse : 0, 6, dt);
      b.halo.position.y = b.h + 0.1;
      pos.setXYZ(i, b.g.position.x, b.ch + 0.004, 0);
    });
    pos.needsUpdate = true;
    const sb = this.bars[this.sel];
    this.selRing.position.x = damp(this.selRing.position.x, sb.g.position.x, 12, dt);
    this.selLabel.pos.set(sb.g.position.x, Math.max(sb.h, sb.ch) + 0.5, 0);
  }

  bindUI() {
    const root = this.root;
    root.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => {
      this.weeks = LOAD_PRESETS[b.dataset.preset].slice();
      this.preset = b.dataset.preset;
      this.refresh();
      engaged(this.id);
    }));
    this.range = root.querySelector('input[type=range]');
    this.range.addEventListener('input', () => { this.select(+this.range.value - 1); engaged(this.id); });
    root.querySelectorAll('[data-km]').forEach(b => b.addEventListener('click', () => {
      this.setKm(this.sel, this.weeks[this.sel] + +b.dataset.km);
      engaged(this.id);
    }));
  }

  select(i) { this.sel = i; this.refresh(); }

  setKm(i, km) {
    km = clamp(km, 0, 80);
    if (km === this.weeks[i]) return;
    this.weeks[i] = km;
    this.preset = null;
    this.refresh();
  }

  refresh() {
    const o = this.out;
    this.risk = loadRisk(this.weeks);
    const r = this.risk[this.sel];
    this.root.querySelectorAll('[data-preset]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.preset === this.preset)));
    this.range.value = this.sel + 1;
    o('week').textContent = this.sel + 1;
    o('km').textContent = `${r.km} ק״מ`;
    const st = o('status');
    st.textContent = `${LEVELS[r.level].name} · פי ${r.ratio.toFixed(1)} מהרגיל`;
    st.setAttribute('data-level', r.level);
    const danger = this.risk.filter(x => x.level === 2).length;
    const warn = this.risk.filter(x => x.level === 1).length;
    o('danger').textContent = danger;
    o('warn').textContent = warn;
    o('total').textContent = he(this.weeks.reduce((a, b) => a + b, 0));
    o('verdict').textContent = danger
      ? `${danger === 1 ? 'שבוע אחד' : danger + ' שבועות'} שבהם הקילומטרים קופצים ביותר מ־50% מעל מה שהגוף התרגל אליו. שם מגיעים שין ספליט, דלקות בגידים וכאבי ברכיים.`
      : warn
        ? 'כמעט. יש שבועות על הקצה – עוד קפיצה קטנה, והגוף כבר לא יספיק להסתגל.'
        : 'אפס קפיצות מסוכנות. הנפח עולה, הגוף מסתגל, ומגיעים לקו הזינוק שלמים. ככה אני בונה כל תוכנית.';
    o('verdict').setAttribute('data-level', danger ? 2 : warn ? 1 : 0);
    if (this.selLabel) this.selLabel.set(`שבוע ${this.sel + 1} · ${r.km} ק״מ`);
  }
}

/* ===================================================================
   02 · PLAN LAB – a living weekly plan
   =================================================================== */

const WORK = {
  easy: { c: COL.easy, n: 'ריצה קלה' },
  quality: { c: COL.quality, n: 'אינטרוולים' },
  long: { c: COL.long, n: 'ריצה ארוכה' },
  strength: { c: COL.strength, n: 'כוח' },
  rest: { c: COL.rest, n: 'מנוחה' }
};
const DAYS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
const W = (t, m, n) => ({ t, m, n: n || WORK[t].n });
const PLANS = {
  base: {
    watch: ['142', 'BPM'],
    note: 'זה השבוע שתכננו: אינטרוולים בשני, ריצה ארוכה בשישי עם הקבוצה, אימון כוח, וריצות קלות שבונות בסיס.',
    days: [W('easy', 40), W('quality', 50), W('strength', 35), W('easy', 45, 'קלה + האצות'), W('rest', 0), W('long', 80), W('easy', 30, 'ריצת שחרור')]
  },
  sleep: {
    watch: ['5h', 'SLEEP'],
    note: 'שינה קצרה = התאוששות חלקית. לא מבטלים את האינטרוולים – מזיזים אותם ליום שבו הגוף באמת מוכן לעבוד חזק.',
    days: [W('easy', 40), W('easy', 35, 'קלה במקום אינטרוולים'), W('strength', 35), W('quality', 50, 'אינטרוולים (הוזזו)'), W('rest', 0), W('long', 80), W('easy', 30, 'ריצת שחרור')]
  },
  shin: {
    watch: ['!', 'PAIN 2/10'],
    note: 'כאב קל הוא איתות, לא אסון. מורידים עצימות ונפח לכמה ימים, מחזקים שוקיים ועוקבים – ככה כאב קטן לא הופך לשבועיים בלי ריצה.',
    days: [W('easy', 40), W('easy', 30, 'קלה ושטוחה'), W('strength', 35, 'כוח לשוקיים'), W('rest', 0, 'מנוחה + מעקב'), W('rest', 0), W('long', 60, 'ארוכה מקוצרת'), W('rest', 0)]
  },
  great: {
    watch: ['5:31', 'PACE /KM'],
    note: 'הדופק יציב והקצב השתפר? מעלים מעט – לא קופצים. עוד חזרה אחת באינטרוולים ועוד 10 דקות בריצה הארוכה.',
    days: [W('easy', 40), W('quality', 55, 'אינטרוולים + חזרה'), W('strength', 35), W('easy', 45, 'קלה + האצות'), W('rest', 0), W('long', 90, 'ארוכה +10 דק׳'), W('easy', 30, 'ריצת שחרור')]
  },
  busy: {
    watch: ['3', 'RUNS'],
    note: 'אין זמן? שומרים על שני האימונים החשובים – האינטרוולים והארוכה – ומקצרים את השאר. עדיף שבוע קצר שקורה, משבוע מושלם שנופל.',
    days: [W('rest', 0), W('quality', 50), W('strength', 20, 'כוח מקוצר'), W('easy', 30, 'ריצה קלה קצרה'), W('rest', 0), W('long', 80), W('rest', 0)]
  }
};
const MIN_H = 1 / 30;

function drawWatch(ctx, big, small) {
  ctx.clearRect(0, 0, 256, 256);
  ctx.fillStyle = '#061012';
  ctx.beginPath(); ctx.arc(128, 128, 128, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = COL.teal; ctx.lineWidth = 5; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let x = 36; x <= 220; x += 4) {
    const beat = x > 112 && x < 136 ? -30 * Math.sin((x - 112) / 24 * Math.PI) : 0;
    const y = 182 + Math.sin(x * 0.18) * 4 + beat;
    x === 36 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = COL.ink;
  ctx.font = '800 68px Rubik, system-ui, sans-serif';
  ctx.fillText(big, 128, 118);
  ctx.fillStyle = COL.teal;
  ctx.font = '700 22px Rubik, system-ui, sans-serif';
  ctx.fillText(small, 128, 150);
}

class PlanLab {
  constructor(root) {
    this.root = root; this.id = 'plan';
    this.out = outputs(root);
    this.key = 'base';
    this.days = PLANS.base.days.map(d => ({ ...d }));
    this.changed = new Set();
    mountStage(this, { yaw: 0, pitch: 0.62, dist: 12.5, target: [0, 0.9, 0], fitAspect: 1.0, yawRange: Math.PI, sway: 0.18 });
    this.bindUI();
    this.refresh(false);
  }

  build() {
    const s = this.stage, sc = s.scene;
    sc.add(makeFloor(12, 1));
    const R = 3.6;
    const prismGeo = new CylinderGeometry(0.5, 0.5, 1, 6); prismGeo.translate(0, 0.5, 0);
    const capGeo = new CylinderGeometry(0.53, 0.53, 0.04, 6);
    const plateGeo = new CylinderGeometry(0.56, 0.56, 1, 6); plateGeo.translate(0, 0.5, 0);
    const slotGeo = new CylinderGeometry(0.6, 0.6, 0.05, 6);
    this.pillars = this.days.map((d, i) => {
      const a = i / 7 * Math.PI * 2;
      const x = -R * Math.sin(a), z = R * Math.cos(a);
      const g = new Group(); g.position.set(x, 0, z); g.rotation.y = -a; sc.add(g);
      const slot = new Mesh(slotGeo, new MeshStandardMaterial({ color: COL.bg2, roughness: 0.8 }));
      slot.position.y = 0.025; g.add(slot);
      const mat = new MeshStandardMaterial({ color: WORK[d.t].c, emissive: WORK[d.t].c, emissiveIntensity: 0.2, roughness: 0.45, flatShading: true });
      const prism = new Mesh(prismGeo, mat); prism.position.y = 0.05; g.add(prism);
      const capMat = new MeshBasicMaterial({ color: WORK[d.t].c });
      const cap = new Mesh(capGeo, capMat); g.add(cap);
      const pmat = new MeshStandardMaterial({ color: COL.strength, emissive: COL.strength, emissiveIntensity: 0.1, roughness: 0.5, flatShading: true });
      const plates = [0, 1, 2].map(() => { const p = new Mesh(plateGeo, pmat); g.add(p); return p; });
      const lbl = s.label('', 'x3d-tag x3d-tag--day');
      const flash = glowSprite(COL.teal, 2.2, 0); g.add(flash);
      const h = d.t === 'strength' || d.t === 'rest' ? 0 : d.m * MIN_H;
      const sh = d.t === 'strength' ? d.m * MIN_H : 0;
      return { g, mat, prism, cap, capMat, plates, lbl, flash, h, sh, col: new Color(WORK[d.t].c), x, z, applyAt: 0 };
    });

    const watch = this.watch = new Group(); watch.position.set(0, 1.5, 0); sc.add(watch);
    const tilt = new Group(); tilt.rotation.x = 0.55; watch.add(tilt);
    tilt.add(new Mesh(new CylinderGeometry(0.66, 0.66, 0.2, 48), new MeshStandardMaterial({ color: '#141e21', metalness: 0.7, roughness: 0.3 })));
    const bezel = new Mesh(new TorusGeometry(0.67, 0.035, 12, 64), new MeshBasicMaterial({ color: COL.teal }));
    bezel.rotation.x = Math.PI / 2; bezel.position.y = 0.1; tilt.add(bezel);
    const strapMat = new MeshStandardMaterial({ color: '#0f1719', roughness: 0.8 });
    [-1, 1].forEach(sg => { const st = new Mesh(new BoxGeometry(0.62, 0.08, 0.7), strapMat); st.position.set(0, -0.02, sg * 0.85); tilt.add(st); });
    const cv = document.createElement('canvas'); cv.width = cv.height = 256;
    this.watchCtx = cv.getContext('2d');
    this.watchTex = new CanvasTexture(cv); this.watchTex.colorSpace = SRGBColorSpace;
    const screen = new Mesh(new CircleGeometry(0.6, 48), new MeshBasicMaterial({ map: this.watchTex }));
    screen.rotation.x = -Math.PI / 2; screen.position.y = 0.102; tilt.add(screen);
    const wg = glowSprite(COL.teal, 2.6, 0.25); watch.add(wg);
    this.drawScreen();
    if (document.fonts) document.fonts.ready.then(() => this.drawScreen());

    const N = 7 * 24;
    this.pGeo = new BufferGeometry();
    this.pGeo.setAttribute('position', new BufferAttribute(new Float32Array(N * 3).fill(-50), 3));
    sc.add(new Points(this.pGeo, new PointsMaterial({ color: COL.teal, size: 0.28, map: glowTex(), transparent: true, depthWrite: false, blending: AdditiveBlending })));
    this.beams = [];
    s.label('השבוע שלכם', 'x3d-tick x3d-tick--name').pos.set(0, 2.55, 0);

    s.updates.push((dt, at) => this.tick(dt, at));
  }

  drawScreen() {
    if (!this.watchCtx) return;
    const [big, small] = PLANS[this.key].watch;
    drawWatch(this.watchCtx, big, small);
    this.watchTex.needsUpdate = true;
  }

  tick(dt, at) {
    const s = this.stage, now = s.t;
    this.watch.position.y = 1.5 + Math.sin(at * 1.6) * 0.08;
    this.watch.rotation.y = Math.sin(at * 0.5) * 0.25;
    this.pillars.forEach((p, i) => {
      const d = this.days[i];
      if (now >= p.applyAt) {
        const run = d.t !== 'strength' && d.t !== 'rest';
        p.h = damp(p.h, run ? d.m * MIN_H : 0, 6, dt);
        p.sh = damp(p.sh, d.t === 'strength' ? d.m * MIN_H : 0, 6, dt);
        p.col.lerp(new Color(WORK[d.t].c), 1 - Math.exp(-6 * dt));
      }
      p.prism.scale.y = Math.max(0.001, p.h);
      p.prism.visible = p.h > 0.01;
      p.cap.position.y = 0.05 + p.h + 0.02;
      p.cap.visible = p.prism.visible;
      p.mat.color.copy(p.col); p.mat.emissive.copy(p.col); p.capMat.color.copy(p.col);
      const unit = p.sh / 3;
      p.plates.forEach((pl, k) => {
        pl.visible = p.sh > 0.02;
        pl.position.y = 0.05 + k * unit;
        pl.scale.y = Math.max(0.001, unit * 0.72);
      });
      const top = 0.05 + Math.max(p.h, p.sh);
      p.lbl.pos.set(p.x, top + 0.42, p.z);
      const fl = Math.max(0, 1 - (now - p.applyAt) / 1.2);
      p.flash.material.opacity = this.changed.has(i) && now >= p.applyAt ? fl * 0.9 : 0;
      p.flash.position.y = top;
    });

    const pos = this.pGeo.attributes.position;
    const v = this._pv || (this._pv = new Vector3());
    for (let j = 0; j < pos.count; j++) pos.setXYZ(j, 0, -50, 0);
    this.beams = this.beams.filter(b => now - b.t0 < 1.4);
    let j = 0;
    for (const b of this.beams) {
      for (let k = 0; k < 24 && j < pos.count; k++, j++) {
        const u = (now - b.t0 - k * 0.025) / 0.75;
        if (u < 0 || u > 1) continue;
        b.curve.getPoint(u, v);
        pos.setXYZ(j, v.x, v.y, v.z);
      }
    }
    pos.needsUpdate = true;
  }

  bindUI() {
    this.root.querySelectorAll('[data-sc]').forEach(b => b.addEventListener('click', () => {
      this.apply(b.dataset.sc);
      engaged(this.id);
    }));
  }

  apply(key) {
    if (key === this.key) return;
    const next = PLANS[key].days;
    const base = PLANS.base.days;
    const prev = this.days;
    this.key = key;
    this.days = next.map(d => ({ ...d }));
    this.changed = new Set();
    next.forEach((d, i) => { if (d.t !== base[i].t || d.m !== base[i].m) this.changed.add(i); });
    if (this.stage) {
      const s = this.stage, now = s.t, calm = s.paused;
      const from = this.watch.position.clone().add(new Vector3(0, 0.2, 0));
      next.forEach((d, i) => {
        const p = this.pillars[i];
        const moved = d.t !== prev[i].t || d.m !== prev[i].m;
        if (!moved) return;
        p.applyAt = calm ? now : now + 0.55;
        if (!calm) {
          const to = new Vector3(p.x, 0.05 + Math.max(p.h, p.sh) + 0.25, p.z);
          const mid = from.clone().lerp(to, 0.5); mid.y += 2.2;
          this.beams.push({ curve: new QuadraticBezierCurve3(from.clone(), mid, to), t0: now });
        }
      });
      this.drawScreen();
    }
    this.refresh(true);
  }

  refresh() {
    const o = this.out;
    this.root.querySelectorAll('[data-sc]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sc === this.key)));
    o('note').textContent = PLANS[this.key].note;
    const list = o('days');
    list.innerHTML = '';
    this.days.forEach((d, i) => {
      const li = document.createElement('li');
      li.style.setProperty('--c', WORK[d.t].c);
      if (this.changed.has(i)) li.className = 'is-changed';
      const b = document.createElement('b'); b.textContent = DAYS[i];
      const n = document.createElement('span'); n.textContent = d.n;
      const m = document.createElement('small'); m.textContent = d.m ? `${d.m} דק׳` : '–';
      li.append(b, n, m);
      list.appendChild(li);
    });
    const runs = this.days.filter(d => d.t === 'easy' || d.t === 'quality' || d.t === 'long');
    o('min').textContent = he(this.days.reduce((a, d) => a + d.m, 0));
    o('runs').textContent = runs.length;
    o('changes').textContent = this.changed.size;
    if (this.pillars) this.pillars.forEach((p, i) => {
      const d = this.days[i];
      p.lbl.set(d.m ? `${DAYS[i]} · ${d.n} · ${d.m}′` : `${DAYS[i]} · ${d.n}`);
      p.lbl.el.classList.toggle('is-changed', this.changed.has(i));
    });
  }
}

/* ===================================================================
   03 · BODY LAB – the five common running injuries
   =================================================================== */

const INJ = {
  shin: {
    title: 'שין ספליט – כאב בצד הפנימי של השוק',
    what: 'כאב לאורך הצד הפנימי של עצם השוק, שמופיע בריצה ולפעמים נשאר גם אחריה.',
    why: 'השוק והשרירים סביבה מקבלים עומס חוזר מהר יותר ממה שהם מספיקים להתחזק. קורה הרבה למתחילים ולמי שמעלה קילומטרים מהר.',
    fix: 'עלייה הדרגתית בנפח (בדיוק מה שראיתם במעבדה 01), חיזוק שוקיים וכפות רגליים, ותשומת לב לריצות על משטח קשה.',
    at: ['R', 'knee', [0.04, -0.24, 0.05]], parts: ['shinR'], yaw: 0.35
  },
  knee: {
    title: 'ברך רצים – כאב סביב הפיקה',
    what: 'כאב עמום מסביב או מאחורי הפיקה, שמחמיר בירידות, במדרגות ואחרי ישיבה ארוכה.',
    why: 'עומס גבוה על המפרק שבין הפיקה לירך. לרוב בגלל ירכיים וישבן חלשים, וצעד ארוך מדי שנוחת הרחק לפני הגוף.',
    fix: 'חיזוק ירך וישבן, עבודה על הקדנס – העלאה קטנה של 5–10% מורידה משמעותית את העומס על הברך (נסו את הסליידר), וניהול ירידות.',
    at: ['L', 'knee', [0, 0.01, 0.085]], parts: ['thighL', 'shinL'], yaw: 0.55
  },
  itb: {
    title: 'ITB – כאב בצד החיצוני של הברך',
    what: 'כאב חד בצד החיצוני של הברך, שמופיע בדרך כלל אחרי כמה קילומטרים ומכריח לעצור.',
    why: 'הרצועה שעוברת לאורך הצד של הירך נדחסת שוב ושוב מעל הברך. קשור לחולשה בשרירי הישבן הצדדיים ולנפח שעולה מהר.',
    fix: 'חיזוק הישבן הצדדי, גיוון משטחים וכיווני ריצה, ועלייה הדרגתית באורך הריצות הארוכות.',
    at: ['R', 'hip', [-0.085, -0.36, 0]], parts: ['thighR'], yaw: -1.25
  },
  achilles: {
    title: 'גיד אכילס – כאב מעל העקב',
    what: 'כאב ונוקשות בגיד שמחבר את השוק לעקב, בעיקר בבוקר ובתחילת ריצה.',
    why: 'הגיד לא מספיק להתאושש מעומס – למשל אחרי הרבה עליות, ספרינטים פתאומיים או מעבר מהיר לנעליים נמוכות.',
    fix: 'חיזוק תאומים בהורדות עקב איטיות, הכנסה הדרגתית של עליות ואינטרוולים, וימי התאוששות אמיתיים.',
    at: ['L', 'ankle', [0, 0.08, -0.06]], parts: ['shinL'], yaw: 2.5
  },
  foot: {
    title: 'פלנטר פאשייטיס – כאב בעקב',
    what: 'כאב דוקר בתחתית העקב, חזק במיוחד בצעדים הראשונים של הבוקר.',
    why: 'עומס יתר על הרקמה שמתחת לכף הרגל, לרוב יחד עם שוקיים תפוסות ונפח שעלה מהר.',
    fix: 'חיזוק כף הרגל והשוק, ניהול נפח שבועי, ונעליים שמתאימות לכם ולקילומטרים.',
    at: ['R', 'ankle', [0, -0.075, -0.01]], parts: ['footR'], yaw: -2.2
  }
};

const holoVS = 'varying vec3 vN;varying vec3 vW;void main(){vec4 w=modelMatrix*vec4(position,1.);vW=w.xyz;vN=normalize(mat3(modelMatrix)*normal);gl_Position=projectionMatrix*viewMatrix*w;}';
const holoFS = `uniform vec3 uBase,uRim,uHot;uniform float uHotAmt,uTime;varying vec3 vN;varying vec3 vW;
void main(){vec3 n=normalize(vN);vec3 v=normalize(cameraPosition-vW);
float f=pow(1.-max(dot(n,v),0.),2.);
float lam=max(dot(n,normalize(vec3(.4,1.,.6))),0.);
float scan=smoothstep(.94,1.,sin(vW.y*70.-uTime*4.)*.5+.5);
float pulse=.6+.4*sin(uTime*7.);
vec3 rim=mix(uRim,uHot,uHotAmt);
vec3 c=uBase*(.55+.9*lam)+rim*(f*1.3+scan*.08)+uHot*uHotAmt*.4*pulse;
gl_FragColor=vec4(c,1.);
#include <colorspace_fragment>
}`;

function buildRunner(mat) {
  const parts = {};
  const root = new Group();
  const pelvis = new Group(); pelvis.position.y = 0.95; root.add(pelvis);
  const limb = (parent, len, r, name, up) => {
    const m = new Mesh(new CapsuleGeometry(r, Math.max(0.001, len - 2 * r), 6, 16), mat(name));
    m.position.y = up ? len / 2 : -len / 2;
    parent.add(m); parts[name] = m; return m;
  };
  const pm = new Mesh(new CapsuleGeometry(0.11, 0.14, 6, 16), mat('pelvis')); pm.rotation.z = Math.PI / 2; pelvis.add(pm);
  const torso = new Group(); pelvis.add(torso);
  limb(torso, 0.52, 0.15, 'torso', true);
  const chest = new Mesh(new CapsuleGeometry(0.085, 0.3, 6, 16), mat('chest')); chest.rotation.z = Math.PI / 2; chest.position.y = 0.46; torso.add(chest);
  const neck = new Mesh(new CapsuleGeometry(0.045, 0.06, 4, 12), mat('neck')); neck.position.y = 0.58; torso.add(neck);
  const head = new Mesh(new SphereGeometry(0.11, 24, 16), mat('head')); head.position.set(0, 0.7, 0.03); torso.add(head);
  const legs = {}, arms = {};
  for (const [side, sx] of [['L', 1], ['R', -1]]) {
    const hip = new Group(); hip.position.set(0.1 * sx, -0.02, 0); pelvis.add(hip);
    limb(hip, 0.45, 0.075, 'thigh' + side);
    const knee = new Group(); knee.position.y = -0.45; hip.add(knee);
    limb(knee, 0.44, 0.058, 'shin' + side);
    const ankle = new Group(); ankle.position.y = -0.44; knee.add(ankle);
    const foot = new Mesh(new CapsuleGeometry(0.045, 0.15, 6, 12), mat('foot' + side));
    foot.rotation.x = Math.PI / 2; foot.position.set(0, -0.035, 0.06); ankle.add(foot); parts['foot' + side] = foot;
    legs[side] = { hip, knee, ankle };
    const shoulder = new Group(); shoulder.position.set(0.22 * sx, 0.45, 0); torso.add(shoulder);
    limb(shoulder, 0.29, 0.05, 'upperArm' + side);
    const elbow = new Group(); elbow.position.y = -0.29; shoulder.add(elbow);
    limb(elbow, 0.27, 0.045, 'forearm' + side);
    arms[side] = { shoulder, elbow };
  }
  return { root, pelvis, torso, legs, arms, parts };
}

function poseRunner(R, phi) {
  for (const [side, off] of [['L', 0], ['R', Math.PI]]) {
    const p = phi + off;
    const hipFlex = 0.2 + 0.6 * Math.sin(p);
    const sw = Math.max(0, Math.cos(p + 0.2));
    const knee = 0.3 + 1.45 * sw * sw;
    R.legs[side].hip.rotation.x = -hipFlex;
    R.legs[side].knee.rotation.x = knee;
    R.legs[side].ankle.rotation.x = clamp(hipFlex - knee, -0.7, 0.45) - 0.08;
    R.arms[side].shoulder.rotation.x = -(0.15 - 0.6 * Math.sin(p));
    R.arms[side].elbow.rotation.x = -1.45 + 0.2 * Math.sin(p);
  }
  R.torso.rotation.x = 0.16;
  R.torso.rotation.y = 0.12 * Math.sin(phi);
  R.pelvis.rotation.y = -0.1 * Math.sin(phi);
}

class BodyLab {
  constructor(root) {
    this.root = root; this.id = 'body';
    this.out = outputs(root);
    this.sel = null; this.cad = 165; this.slow = false; this.phi = 0;
    mountStage(this, { yaw: 0.85, pitch: 0.12, dist: 4.4, target: [0, 0.92, 0], fitAspect: 0.75, yawRange: Infinity, sway: 0.4, pitchRange: [-0.05, 0.9], fogNear: 8, fogFar: 22 });
    this.bindUI();
    this.refresh();
  }

  build() {
    const s = this.stage, sc = s.scene;
    sc.add(makeFloor(9, 0.5));
    this.time = { value: 0 };
    const mats = {};
    const mat = name => (mats[name] = new ShaderMaterial({
      uniforms: {
        uBase: { value: new Color('#0f2b28') }, uRim: { value: new Color(COL.teal) }, uHot: { value: new Color(COL.danger) },
        uHotAmt: { value: 0 }, uTime: this.time
      },
      vertexShader: holoVS, fragmentShader: holoFS
    }));
    this.mats = mats;
    const R = this.runner = buildRunner(mat);
    sc.add(R.root);

    this.belt = { value: 0 };
    const beltMat = new ShaderMaterial({
      uniforms: { uOff: this.belt, uC: { value: new Color(COL.teal) }, uB: { value: new Color('#0e1a1c') } },
      vertexShader: 'varying vec3 vP;void main(){vec4 w=modelMatrix*vec4(position,1.);vP=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}',
      fragmentShader: `uniform float uOff;uniform vec3 uC,uB;varying vec3 vP;
void main(){float d=length(vP.xz);float s=smoothstep(.9,.97,fract(vP.z*1.4+uOff));
float fade=1.-smoothstep(.5,1.55,d);vec3 c=uB+uC*s*.35*fade;gl_FragColor=vec4(c,1.);
#include <colorspace_fragment>
}`,
      toneMapped: false
    });
    const belt = new Mesh(new CircleGeometry(1.6, 64), beltMat); belt.rotation.x = -Math.PI / 2; belt.position.y = 0.003; sc.add(belt);
    const ring = new Mesh(new RingGeometry(1.6, 1.64, 96), new MeshBasicMaterial({ color: COL.teal, transparent: true, opacity: 0.8 }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.005; sc.add(ring);

    this.ripples = [0, 1, 2, 3].map(() => {
      const m = new Mesh(new RingGeometry(0.9, 1, 48), new MeshBasicMaterial({ color: COL.teal, transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false }));
      m.rotation.x = -Math.PI / 2; m.position.y = 0.01; sc.add(m);
      return { m, t: 9 };
    });
    this.rip = 0;

    this.spots = {};
    for (const [key, d] of Object.entries(INJ)) {
      const [side, joint, off] = d.at;
      const parent = joint === 'hip' ? R.legs[side].hip : joint === 'knee' ? R.legs[side].knee : R.legs[side].ankle;
      const anchor = new Group(); anchor.position.set(...off); parent.add(anchor);
      const halo = glowSprite(COL.teal, 0.3, 0.95, true);
      const core = new Mesh(new SphereGeometry(0.022, 12, 8), new MeshBasicMaterial({ color: '#ffffff', depthTest: false }));
      core.renderOrder = 11;
      anchor.add(halo, core);
      const lbl = s.label(d.title.split(' – ')[0], 'x3d-tag x3d-tag--spot');
      this.spots[key] = { anchor, halo, lbl, world: new Vector3() };
    }
    this.lowFoot = null;

    s.updates.push((dt, at) => this.tick(dt, at));
    s.onTap = ndc => {
      let best = null, bd = 44;
      const px = { x: (ndc.x + 1) / 2 * s.w, y: (1 - ndc.y) / 2 * s.h };
      for (const [k, sp] of Object.entries(this.spots)) {
        const p = s.screen(sp.world);
        const dd = Math.hypot(p.x - px.x, p.y - px.y);
        if (p.ok && dd < bd) { bd = dd; best = k; }
      }
      if (best) this.select(best === this.sel ? null : best);
    };
  }

  tick(dt, at) {
    const s = this.stage, R = this.runner;
    this.time.value = at;
    const speed = s.paused ? 0 : (this.slow ? 0.28 : 1);
    const omega = Math.PI * 2 * (this.cad / 2) / 60;
    this.phi += dt * omega * speed;
    this.belt.value += dt * speed * (2.2 + (this.cad - 150) * 0.02);
    poseRunner(R, this.phi);

    R.root.position.y = 0;
    R.root.updateMatrixWorld(true);
    const fl = R.parts.footL.getWorldPosition(this._a || (this._a = new Vector3()));
    const fr = R.parts.footR.getWorldPosition(this._b || (this._b = new Vector3()));
    const low = fl.y < fr.y ? 'L' : 'R';
    R.root.position.y = 0.047 - Math.min(fl.y, fr.y);
    R.root.updateMatrixWorld(true);
    if (low !== this.lowFoot && speed > 0) {
      const f = low === 'L' ? fl : fr;
      const r = this.ripples[this.rip++ % this.ripples.length];
      r.m.position.x = f.x; r.m.position.z = f.z + 0.05; r.t = 0;
    }
    this.lowFoot = low;
    for (const r of this.ripples) {
      r.t += dt * (speed || 1);
      const k = clamp(r.t / 0.7, 0, 1);
      r.m.scale.setScalar(0.06 + k * 0.42);
      r.m.material.opacity = (1 - k) * 0.7 * (k < 1 ? 1 : 0);
    }

    const kneeLoad = Math.pow(165 / this.cad, 4);
    for (const [key, sp] of Object.entries(this.spots)) {
      sp.anchor.getWorldPosition(sp.world);
      const on = key === this.sel;
      let size = on ? 0.5 : 0.3;
      if (key === 'knee') size *= 0.75 + 0.35 * kneeLoad;
      const pulse = 1 + 0.18 * Math.sin(at * 4 + sp.world.x * 9);
      sp.halo.scale.setScalar(size * pulse);
      sp.halo.material.color.set(on ? COL.danger : COL.teal);
      sp.lbl.pos.copy(sp.world).add(new Vector3(0, 0.12, 0));
      sp.lbl.show = on;
    }
    for (const [name, m] of Object.entries(this.mats)) {
      const hot = this.sel && INJ[this.sel].parts.includes(name) ? 1 : 0;
      m.uniforms.uHotAmt.value = damp(m.uniforms.uHotAmt.value, hot, 5, dt);
    }
    if (this.sel) s.targetGoal.copy(this.spots[this.sel].world);
  }

  bindUI() {
    const root = this.root;
    root.querySelectorAll('[data-inj]').forEach(b => b.addEventListener('click', () => {
      this.select(b.dataset.inj === this.sel ? null : b.dataset.inj);
      engaged(this.id);
    }));
    const cad = root.querySelector('input[type=range]');
    cad.addEventListener('input', () => { this.cad = +cad.value; this.refresh(); engaged(this.id); });
    this.slowBtn = root.querySelector('[data-slow]');
    this.slowBtn.addEventListener('click', () => { this.slow = !this.slow; this.refresh(); engaged(this.id); });
  }

  select(key) {
    this.sel = key;
    if (this.stage) {
      const s = this.stage;
      if (key) {
        s.free = false;
        s.yawGoal = INJ[key].yaw; s.pitchGoal = key === 'foot' ? 0.05 : 0.12; s.distGoal = 2.7;
        if (!this.slowTouched) this.slow = true;
      } else {
        s.free = true;
        s.targetGoal.set(...s.o.target); s.distGoal = s.o.dist; s.pitchGoal = s.o.pitch;
      }
    }
    this.refresh();
  }

  refresh() {
    const o = this.out, d = this.sel && INJ[this.sel];
    this.root.querySelectorAll('[data-inj]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.inj === this.sel)));
    this.root.querySelector('.x3d-card').classList.toggle('is-open', !!d);
    o('title').textContent = d ? d.title : 'לחצו על נקודה על הרץ';
    o('what').textContent = d ? d.what : '';
    o('why').textContent = d ? d.why : '';
    o('fix').textContent = d ? d.fix : '';
    o('cad').textContent = this.cad;
    const load = Math.pow(165 / this.cad, 4);
    const pct = Math.round((load - 1) * 100);
    o('knee').textContent = pct === 0 ? 'נקודת ייחוס' : (pct > 0 ? '+' : '−') + Math.abs(pct) + '%';
    const bar = this.root.querySelector('.x3d-meter b');
    if (bar) bar.style.width = clamp(load / 1.4 * 100, 8, 100) + '%';
    if (this.slowBtn) this.slowBtn.setAttribute('aria-pressed', String(this.slow));
  }
}

/* ===================================================================
   04 · PACE LAB – today's you vs. goal you, on a track
   =================================================================== */

const RACES = {
  5: { km: 5, label: '5 ק״מ', min: 900, max: 3600, step: 5, now: 1800, goal: 1620, opt: 'אחר' },
  10: { km: 10, label: '10 ק״מ', min: 1800, max: 6000, step: 5, now: 3040, goal: 2700, opt: '10K' },
  21: { km: 21.0975, label: 'חצי מרתון', min: 3900, max: 12600, step: 30, now: 7740, goal: 7140, opt: 'חצי מרתון' },
  42: { km: 42.195, label: 'מרתון', min: 8400, max: 25200, step: 60, now: 15000, goal: 13620, opt: 'מרתון' }
};
const STR = 8.44, R0 = 3.65, LANE = 0.122, RUN_T = 8, HOLD_T = 3.4;

function fmtT(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0');
}

function trackAt(f, r, out) {
  const L = 2 * STR + 2 * Math.PI * r;
  let s = (((f % 1) + 1) % 1) * L;
  if (s < STR / 2) return out.set(-s, 0, r);
  s -= STR / 2;
  if (s < Math.PI * r) { const a = s / r; return out.set(-STR / 2 - r * Math.sin(a), 0, r * Math.cos(a)); }
  s -= Math.PI * r;
  if (s < STR) return out.set(-STR / 2 + s, 0, -r);
  s -= STR;
  if (s < Math.PI * r) { const a = s / r; return out.set(STR / 2 + r * Math.sin(a), 0, -r * Math.cos(a)); }
  s -= Math.PI * r;
  return out.set(STR / 2 - s, 0, r);
}

/* A flat ribbon that follows the lane from f0 back to f1, fading out (additive). */
class Ribbon {
  constructor(n, color, width) {
    this.n = n; this.w = width; this.c = new Color(color);
    const g = this.geo = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(n * 2 * 3), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(n * 2 * 3), 3));
    const idx = [];
    for (let i = 0; i < n - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    g.setIndex(idx);
    this.mesh = new Mesh(g, new MeshBasicMaterial({ vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false }));
    this.mesh.frustumCulled = false;
    this.p = new Vector3(); this.q = new Vector3();
  }
  set(f0, f1, r, fade = true, y = 0.03) {
    const P = this.geo.attributes.position, C = this.geo.attributes.color;
    for (let i = 0; i < this.n; i++) {
      const k = i / (this.n - 1), f = f0 + (f1 - f0) * k;
      trackAt(f, r, this.p); trackAt(f + 0.001, r, this.q);
      const tx = this.q.x - this.p.x, tz = this.q.z - this.p.z, tl = Math.hypot(tx, tz) || 1;
      const nx = -tz / tl * this.w / 2, nz = tx / tl * this.w / 2;
      P.setXYZ(i * 2, this.p.x + nx, y, this.p.z + nz);
      P.setXYZ(i * 2 + 1, this.p.x - nx, y, this.p.z - nz);
      const a = fade ? Math.pow(1 - k, 1.6) : 0.85;
      C.setXYZ(i * 2, this.c.r * a, this.c.g * a, this.c.b * a);
      C.setXYZ(i * 2 + 1, this.c.r * a, this.c.g * a, this.c.b * a);
    }
    P.needsUpdate = true; C.needsUpdate = true;
  }
}

class PaceLab {
  constructor(root) {
    this.root = root; this.id = 'pace';
    this.out = outputs(root);
    this.dist = 21;
    this.now = RACES[21].now; this.goal = RACES[21].goal;
    this.rt = 0;
    mountStage(this, { yaw: 0, pitch: 0.8, dist: 18.5, target: [0, 0, 0.3], fitAspect: 1.8, yawRange: 0.9, sway: 0.1,
      narrow: { yaw: Math.PI / 2, pitch: 1.05, dist: 23, target: [0, 0, 0], fitAspect: 0.8 } });
    if (this.stage && this.stage.paused) this.rt = RUN_T;
    if (this.stage) this.stage.onPause = () => { if (this.stage.paused && this.rt < RUN_T) this.rt = RUN_T; };
    this.bindUI();
    this.setRace(21, false);
  }

  build() {
    const s = this.stage, sc = s.scene;
    sc.add(makeFloor(16, 1));
    const N = 240, rIn = R0, rOut = R0 + LANE * 6;
    const pos = new Float32Array((N + 1) * 2 * 3), idx = [], v = new Vector3();
    for (let i = 0; i <= N; i++) {
      trackAt(i / N, rIn, v); pos.set([v.x, 0.004, v.z], i * 6);
      trackAt(i / N, rOut, v); pos.set([v.x, 0.004, v.z], i * 6 + 3);
      if (i < N) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
    const tg = new BufferGeometry(); tg.setAttribute('position', new BufferAttribute(pos, 3)); tg.setIndex(idx); tg.computeVertexNormals();
    sc.add(new Mesh(tg, new MeshStandardMaterial({ color: '#173c39', roughness: 0.95, side: 2 })));
    for (let k = 0; k <= 6; k++) {
      const pts = [];
      for (let i = 0; i <= 200; i++) { trackAt(i / 200, R0 + LANE * k, v); pts.push(v.x, 0.008, v.z); }
      const lg = new BufferGeometry(); lg.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
      sc.add(new Line(lg, new LineBasicMaterial({ color: k === 0 || k === 6 ? COL.teal : '#cfe3e0', transparent: true, opacity: k === 0 || k === 6 ? 0.7 : 0.22 })));
    }
    const fin = new Mesh(new PlaneGeometry(0.09, LANE * 6), new MeshBasicMaterial({ color: '#ffffff' }));
    fin.rotation.x = -Math.PI / 2; fin.position.set(0, 0.012, R0 + LANE * 3); sc.add(fin);
    s.label('קו הסיום', 'x3d-tick x3d-tick--name').pos.set(0, 0, R0 + LANE * 6 + 0.55);

    const runner = (color, lane, name) => {
      const g = new Group(); sc.add(g);
      const orb = new Mesh(new SphereGeometry(0.13, 20, 14), new MeshBasicMaterial({ color })); orb.position.y = 0.28; g.add(orb);
      const halo = glowSprite(color, 1.2, 0.85); halo.position.y = 0.28; g.add(halo);
      const beam = new Mesh(new CylinderGeometry(0.02, 0.02, 0.28, 8), new MeshBasicMaterial({ color, transparent: true, opacity: 0.6 })); beam.position.y = 0.14; g.add(beam);
      const trail = new Ribbon(48, color, 0.12); sc.add(trail.mesh);
      const lbl = s.label(name, 'x3d-tag x3d-tag--runner');
      return { g, trail, lbl, r: R0 + LANE * (lane + 0.5), f: 0 };
    };
    this.rGoal = runner(COL.teal, 1, 'היעד');
    this.rNow = runner('#e9efee', 3, 'היום');
    this.rGoal.lbl.el.classList.add('x3d-tag--teal');
    this.rNow.lbl.below = true;
    this.gap = new Ribbon(64, COL.warn, 0.07); sc.add(this.gap.mesh);
    this.gapLbl = s.label('', 'x3d-tag x3d-tag--warn');
    this.hud = this.root.querySelector('.x3d-hud');
    s.updates.push((dt) => this.tick(dt));
  }

  tick(dt) {
    const s = this.stage, race = RACES[this.dist];
    if (!s.paused) {
      this.rt += dt;
      if (this.rt > RUN_T + HOLD_T) this.rt = 0;
    }
    const fg = clamp(this.rt / RUN_T, 0, 1);
    const fn = clamp(fg * this.goal / this.now, 0, 1);
    const v = this._v || (this._v = new Vector3());
    for (const [r, f] of [[this.rGoal, fg], [this.rNow, fn]]) {
      trackAt(f, r.r, v);
      r.g.position.set(v.x, 0, v.z);
      r.trail.set(f, Math.max(0, f - 0.09), r.r);
      r.lbl.pos.set(v.x, r === this.rNow ? 0 : 0.72, v.z);
    }
    const done = fg >= 1;
    this.gap.mesh.visible = done && fn < 1;
    this.gapLbl.show = done && fn < 1;
    if (done && fn < 1) {
      const rr = R0 + LANE * 2.5;
      this.gap.set(fn, 1, rr, false, 0.035);
      trackAt((fn + 1) / 2, rr, v);
      this.gapLbl.pos.set(v.x, 0.55, v.z);
    }
    if (this.hud) {
      const txt = done ? `🏁 היעד בקו הסיום · ${race.label}` : `ק״מ ${(fg * race.km).toFixed(1)} מתוך ${race.label === 'חצי מרתון' || race.label === 'מרתון' ? race.km.toFixed(1) : race.km}`;
      if (txt !== this.hudTxt) { this.hud.textContent = txt; this.hudTxt = txt; }
    }
  }

  bindUI() {
    const root = this.root;
    root.querySelectorAll('[data-race]').forEach(b => b.addEventListener('click', () => { this.setRace(+b.dataset.race, true); engaged(this.id); }));
    this.inNow = root.querySelector('[data-time="now"]');
    this.inGoal = root.querySelector('[data-time="goal"]');
    this.inNow.addEventListener('input', () => { this.now = +this.inNow.value; this.refresh(); engaged(this.id); });
    this.inGoal.addEventListener('input', () => { this.goal = +this.inGoal.value; this.refresh(); engaged(this.id); });
    const cta = root.querySelector('[data-pace-cta]');
    if (cta) cta.addEventListener('click', () => {
      const sel = document.getElementById('g');
      if (sel) sel.value = RACES[this.dist].opt;
      engaged(this.id);
    });
  }

  setRace(d, user) {
    const r = RACES[d];
    this.dist = d;
    this.now = r.now; this.goal = r.goal;
    for (const el of [this.inNow, this.inGoal]) { el.min = r.min; el.max = r.max; el.step = r.step; }
    this.inNow.value = r.now; this.inGoal.value = r.goal;
    this.root.querySelectorAll('[data-race]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.race === d)));
    if (user && this.stage && !this.stage.paused) this.rt = 0;
    this.refresh();
  }

  refresh() {
    const o = this.out, r = RACES[this.dist];
    const pn = this.now / r.km, pg = this.goal / r.km;
    o('now').textContent = fmtT(this.now);
    o('goal').textContent = fmtT(this.goal);
    o('pnow').textContent = fmtT(pn);
    o('pgoal').textContent = fmtT(pg);
    const faster = this.goal < this.now;
    const gapKm = faster ? r.km * (1 - this.goal / this.now) : 0;
    const gapTxt = gapKm < 1 ? `${Math.round(gapKm * 1000)} מ׳` : `${gapKm.toFixed(1)} ק״מ`;
    o('gap').textContent = faster ? gapTxt : '–';
    o('verdict').textContent = faster
      ? `כדי לרדת מ־${fmtT(this.now)} ל־${fmtT(this.goal)} צריך להוריד ${Math.round(pn - pg)} שניות מכל קילומטר – לרוץ כל ק״מ ב־${fmtT(pg)} במקום ${fmtT(pn)}. זה לא קורה בריצה אחת. זה נבנה, שבוע אחרי שבוע.`
      : 'הזיזו את זמן היעד מתחת לזמן של היום – ותראו את הפער שצריך לסגור.';
    if (this.stage) {
      this.rGoal.lbl.set(`היעד · ${fmtT(pg)}`);
      this.rNow.lbl.set(`היום · ${fmtT(pn)}`);
      this.gapLbl.set(`פער של ${gapTxt}`);
    }
  }
}

/* ---------- boot ---------- */

const LABS = { load: LoadLab, plan: PlanLab, body: BodyLab, pace: PaceLab };

export function boot(hosts) {
  const io = new IntersectionObserver(entries => entries.forEach(e => {
    if (!e.isIntersecting) return;
    io.unobserve(e.target);
    const Lab = LABS[e.target.dataset.x3d];
    if (!Lab) return;
    try { new Lab(e.target); } catch (err) { console.warn('[x3d]', err); e.target.classList.add('no3d'); }
  }), { rootMargin: '300px 0px' });
  hosts.forEach(h => io.observe(h));
}
