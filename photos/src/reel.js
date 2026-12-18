import * as THREE from 'three';
import { RoomEnvironment } from '../vendor/RoomEnvironment.js';
import { createPath, layoutFor, portraitness } from './path.js';
import { BACK_MM, CARD_MM, backCanvas, cropRect, loadImage, loadSquare, paperCanvas } from './textures.js';

/* ------------------------------------------------------------------ */
/* Tuning                                                             */
/* ------------------------------------------------------------------ */

const MM = 0.01; // world units per millimetre: a card is 1.07 tall
const CARD = {
  w: CARD_MM.w * MM,
  h: CARD_MM.h * MM,
  t: 1.6 * MM, // exaggerated a little so the edge reads on screen
  win: CARD_MM.win * MM,
};
CARD.winY = CARD.h / 2 - CARD_MM.top * MM - CARD.win / 2;
CARD.aspect = CARD.w / CARD.h;
// The paper around the window, in mm. It stays the same width when a
// pulled-out card opens up to its photo's shape; only the window grows.
const BORDER_MM = {
  side: (CARD_MM.w - CARD_MM.win) / 2,
  top: CARD_MM.top,
  bottom: CARD_MM.h - CARD_MM.top - CARD_MM.win,
};

/**
 * The card for a photo of this width:height, shown uncropped: the window
 * keeps the square's short side and grows along the photo's long side.
 */
function cardShape(aspect) {
  const a = aspect > 0 ? aspect : 1;
  const winW = CARD_MM.win * Math.max(1, a);
  const winH = CARD_MM.win * Math.max(1, 1 / a);
  return {
    winW: winW * MM,
    winH: winH * MM,
    w: (winW + 2 * BORDER_MM.side) * MM,
    h: (winH + BORDER_MM.top + BORDER_MM.bottom) * MM,
  };
}
const isSquare = (aspect) => !aspect || Math.abs(Math.log(aspect)) < 0.005;

const HOVER_LIFT = 0.3; // how far a hovered card rises out of the deck
const DRIFT = 0.42; // idle drift, cards per second
const IDLE_BEFORE_DRIFT = 2.2; // seconds
const WHEEL_GAIN = 0.009; // cards per pixel of wheel
const OUT_DURATION = 1.1;
const BACK_DURATION = 1.0;
// A pulled-out card opening to its photo's full shape, and folding back to
// the square before it rejoins the deck.
const OPEN_DURATION = 0.8;
const FOLD_DURATION = 0.5;
const INTRO_DURATION = 2.5;
const UNDEVELOPED = new THREE.Color('#25241f');
// Phones get lighter textures: the cards are physically smaller there.
const SMALL_SCREEN = Math.min(screen.width, screen.height) < 700;
const THUMB_SIZE = SMALL_SCREEN ? 384 : 512;
const FULL_SIZE = SMALL_SCREEN ? 1600 : 2048; // long side of a whole photo
// Thumbnails are uploaded to the GPU a few per frame, within this budget (ms).
const UPLOAD_BUDGET = 2;

/**
 * Frees a texture's raw pixels once they are on the GPU: nothing uploads them
 * again, and 292 thumbnails' worth would hold ~300 MB.
 */
function release(tex) {
  const im = tex.image;
  if (im?.data) tex.image = { width: im.width, height: im.height, data: null };
}
const FULL_CACHE = SMALL_SCREEN ? 4 : 6; // the open photo, both neighbours, one on its way home
// Full view: a swipe past this fraction of the card's width (or a flick)
// moves to the next photo; a trackpad swipe needs this many pixels.
const SWIPE_COMMIT = 0.22;
const SWIPE_FLICK = 0.45; // px per ms
const WHEEL_SWIPE = 70;
// Which way → (and swiping left) goes through photos.json: -1 = to the photo
// before it, the newer one, since the list is newest first.
const ARROW_ORDER = -1;

const BASE_VFOV = 50;
const BASE_ASPECT = 16 / 9;

/* ------------------------------------------------------------------ */

const clamp = THREE.MathUtils.clamp;
const mod = (a, n) => ((a % n) + n) % n;
const damp = (a, b, lambda, dt) => b + (a - b) * Math.exp(-lambda * dt);
const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** CSS-style cubic-bezier easing. */
function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const X = (t) => ((ax * t + bx) * t + cx) * t;
  const dX = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const d = dX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= (X(t) - x) / d;
    }
    t = clamp(t, 0, 1);
    return ((ay * t + by) * t + cy) * t;
  };
}

// Pulling out: a quick tug, then a long soft landing. Putting back: leave
// briskly, then settle down into the slot.
const easeOut = cubicBezier(0.3, 0, 0.08, 1);
const easeBack = cubicBezier(0.42, 0, 0.2, 1);
// Opening up: eases in while the card is still travelling, settles softly.
// The caption follows with the same curve (see reel.css).
const easeOpen = cubicBezier(0.45, 0, 0.2, 1);

/** Eased flight position (0 = in the deck, 1 = pulled out) for time p. */
const flightEase = (dir, p) => (dir >= 0 ? easeOut(p) : 1 - easeBack(1 - p));

/** The time p that gives eased position e when flying in direction dir. */
function flightTime(dir, e) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (flightEase(dir, mid) < e) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _p3 = new THREE.Vector3();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _up = new THREE.Vector3();
const _v = new THREE.Vector3();
const _e = new THREE.Euler();
const Y = new THREE.Vector3(0, 1, 0);
// Parks a card's frame far outside every frustum and ray.
const HIDDEN = new THREE.Matrix4().makeTranslation(0, 0, 1e4);

function bezier(out, a, b, c, d, t) {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return out.set(
    a.x * w0 + b.x * w1 + c.x * w2 + d.x * w3,
    a.y * w0 + b.y * w1 + c.y * w2 + d.y * w3,
    a.z * w0 + b.z * w1 + c.z * w2 + d.z * w3,
  );
}

/*
 * A frame that can change shape: the same box as the deck's cards, but with
 * its faces cut nine ways at the borders, so the paper and the film back keep
 * their margins while the middle stretches. At the square shape it matches
 * the deck's BoxGeometry exactly, texture and all, so cards can swap between
 * the two without a seam.
 */
const FRONT_U = [0, BORDER_MM.side / CARD_MM.w, 1 - BORDER_MM.side / CARD_MM.w, 1];
const FRONT_V = [0, BORDER_MM.bottom / CARD_MM.h, 1 - BORDER_MM.top / CARD_MM.h, 1];
// The deck's BoxGeometry maps the back face mirrored left to right.
const BACK_U = [1, 1 - BACK_MM.side / CARD_MM.w, BACK_MM.side / CARD_MM.w, 0];
const BACK_V = [0, BACK_MM.bottom / CARD_MM.h, 1 - BACK_MM.top / CARD_MM.h, 1];

function shapedFrameGeometry() {
  const geo = new THREE.BufferGeometry();
  const uv = new Float32Array(48 * 2);
  const normal = new Float32Array(48 * 3);
  const index = [];
  // Edges: 4 quads, vertices 0–15, each wound to face outward.
  const outward = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
  ];
  for (let e = 0; e < 4; e++) {
    const b = e * 4;
    for (let k = 0; k < 4; k++) normal.set(outward[e], (b + k) * 3);
    index.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  // Front (16–31) and back (32–47): 4 × 4 grids, row by row from the bottom.
  for (const [base, us, vs, nz] of [
    [16, FRONT_U, FRONT_V, 1],
    [32, BACK_U, BACK_V, -1],
  ]) {
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < 4; i++) {
        const v = base + j * 4 + i;
        uv[v * 2] = us[i];
        uv[v * 2 + 1] = vs[j];
        normal[v * 3 + 2] = nz;
      }
    }
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 3; i++) {
        const a = base + j * 4 + i;
        if (nz > 0) index.push(a, a + 1, a + 5, a, a + 5, a + 4);
        else index.push(a, a + 5, a + 1, a, a + 4, a + 5);
      }
    }
  }
  geo.setIndex(index);
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(48 * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  // Same material slots as the deck: edges, front, back.
  geo.addGroup(0, 24, 0);
  geo.addGroup(24, 54, 1);
  geo.addGroup(78, 54, 2);
  geo.boundingSphere = new THREE.Sphere();
  return geo;
}

/** Resizes a shaped frame to w × h (world units), t thick. */
function setFrameSize(geo, w, h, t) {
  const p = geo.attributes.position.array;
  const x = w / 2;
  const y = h / 2;
  const z = t / 2;
  // Edges: +x, -x, +y, -y.
  p.set([x, -y, z, x, -y, -z, x, y, -z, x, y, z], 0);
  p.set([-x, -y, -z, -x, -y, z, -x, y, z, -x, y, -z], 12);
  p.set([-x, y, z, x, y, z, x, y, -z, -x, y, -z], 24);
  p.set([-x, -y, -z, x, -y, -z, x, -y, z, -x, -y, z], 36);
  const grid = (base, xs, ys, zz) => {
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < 4; i++) p.set([xs[i], ys[j], zz], (base + j * 4 + i) * 3);
    }
  };
  const side = BORDER_MM.side * MM;
  grid(16, [-x, -x + side, x - side, x], [-y, -y + BORDER_MM.bottom * MM, y - BORDER_MM.top * MM, y], z);
  const bs = BACK_MM.side * MM;
  grid(32, [-x, -x + bs, x - bs, x], [-y, -y + BACK_MM.bottom * MM, y - BACK_MM.top * MM, y], -z);
  geo.attributes.position.needsUpdate = true;
  geo.boundingSphere.radius = Math.hypot(x, y, z);
}

function shapedPhotoGeometry() {
  const geo = new THREE.BufferGeometry();
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(8), 2).setUsage(THREE.DynamicDrawUsage));
  geo.boundingSphere = new THREE.Sphere();
  return geo;
}

/**
 * Sizes the photo in a shaped frame and picks which part of the texture it
 * shows: u0..u1 × v0..v1 in the plane's own UV space (the texture's own
 * offset/repeat still applies on top).
 */
function setPhotoRect(geo, w, h, u0, v0, u1, v1) {
  const x = w / 2;
  const yb = CARD.winY - h / 2;
  const yt = CARD.winY + h / 2;
  const z = CARD.t / 2 + 0.0006;
  geo.attributes.position.array.set([-x, yb, z, x, yb, z, x, yt, z, -x, yt, z]);
  geo.attributes.uv.array.set([u0, v0, u1, v0, u1, v1, u0, v1]);
  geo.attributes.position.needsUpdate = true;
  geo.attributes.uv.needsUpdate = true;
  geo.boundingSphere.center.set(0, CARD.winY, z);
  geo.boundingSphere.radius = Math.hypot(x, h / 2);
}

export class PhotoReel {
  constructor({ container, canvas, onFocusChange = () => {}, onHover = () => {}, onSwipe = () => {}, quality = {} }) {
    this.container = container;
    this.canvas = canvas;
    // Rendering cost knobs (the benchmark's ?dpr= / ?aa= / ?shadows= use them).
    this.quality = { antialias: true, maxPixelRatio: 2, shadows: true, ...quality };
    this.onFocusChange = onFocusChange;
    this.onHover = onHover;
    // (px, held): how far the open card is being pushed sideways, so the
    // caption can go with it.
    this.onSwipe = onSwipe;
    this.reportedSwipe = 0;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;

    this.cards = [];
    this.resources = [];
    this.fullCache = [];
    this.uploads = []; // resources whose thumbnail is waiting to go to the GPU
    this.scroll = 0;
    this.scrollTarget = 0;
    this.introT = 0;
    this.introStarted = false;
    this.introShift = Infinity;
    this.hovered = null;
    this.focused = null;
    this.idle = 0;
    this.drift = 0;
    this.time = 0;
    this.pointer = { x: 0, y: 0, ndc: new THREE.Vector2(9, 9), inside: false, moved: false };
    this.drag = null;
    this.focusSquare = null;
    this.focusBoxes = new Map();
    this.captionBox = null;
    this.prefetched = null;
    this.lastKeyStep = 0;
    // Shaped frames for cards that are opening to (or folding back from)
    // their photo's full shape; every other card is an instance in `frames`.
    this.shaped = [];

    this.#initRenderer();
    this.#initScene();
    this.#bindEvents();
    this.resize();

    this.last = performance.now();
    this.raf = requestAnimationFrame(this.#tick);
  }

  /* ---------------------------------------------------------------- */
  /* Setup                                                            */
  /* ---------------------------------------------------------------- */

  #initRenderer() {
    const r = (this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: this.quality.antialias,
      alpha: true,
      powerPreference: 'high-performance',
    }));
    r.setClearColor(0x000000, 0);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1;
    r.shadowMap.enabled = this.quality.shadows;
    r.shadowMap.type = THREE.PCFShadowMap;
    this.maxAniso = r.capabilities.getMaxAnisotropy();
  }

  #initScene() {
    const scene = (this.scene = new THREE.Scene());

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    scene.environment = pmrem.fromScene(room, 0.04).texture;
    scene.environmentIntensity = 0.5;
    room.dispose?.();
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(BASE_VFOV, BASE_ASPECT, 0.1, 80);

    scene.add(new THREE.HemisphereLight(0xffffff, 0xe9e4dc, 0.6));

    const key = (this.key = new THREE.DirectionalLight(0xffffff, 1.3));
    key.castShadow = true;
    key.shadow.mapSize.setScalar(SMALL_SCREEN ? 1024 : 2048);
    key.shadow.radius = 5;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.01;
    scene.add(key, key.target);

    // Shared card parts.
    this.cardGeo = new THREE.BoxGeometry(CARD.w, CARD.h, CARD.t);
    // BoxGeometry faces run +x, -x, +y, -y, +z, -z. Draw the four edges as
    // one group: edges, front (+z), back (-z).
    this.cardGeo.clearGroups();
    this.cardGeo.addGroup(0, 24, 0);
    this.cardGeo.addGroup(24, 6, 1);
    this.cardGeo.addGroup(30, 6, 2);
    this.photoGeo = new THREE.PlaneGeometry(CARD.win, CARD.win);
    this.photoGeo.translate(0, CARD.winY, CARD.t / 2 + 0.0006);

    const tex = (c) => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = this.maxAniso;
      return t;
    };
    const edge = new THREE.MeshStandardMaterial({ color: 0xe2e3de, roughness: 0.92 });
    const front = new THREE.MeshStandardMaterial({ map: tex(paperCanvas(1024)), roughness: 0.8 });
    const back = new THREE.MeshStandardMaterial({ map: tex(backCanvas(512)), roughness: 0.5 });
    this.frameMaterials = [edge, front, back];

    // On tall screens the pulled-out card covers the ribbon, so a veil of
    // paper colour slides in behind it to keep it and its caption clear.
    this.veil = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0xfaf8f6, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }),
    );
    this.veil.visible = false;
    this.veil.renderOrder = 1;
    this.veilAmount = 0;
    scene.add(this.veil);

    this.setLayout(layoutFor(BASE_ASPECT));
  }

  setLayout(layout) {
    this.layout = layout;
    this.path = createPath(layout);
    this.#fitShadow();
    const N = this.resources.length;
    if (!N) return;
    const needed = Math.ceil(this.path.slots) + 4;
    const K = N >= needed ? N : N * Math.ceil(needed / N);
    if (K !== this.cycle) {
      this.close(true);
      this.#buildCards();
    } else {
      this.cycleOffset = (K - this.path.slots) / 2;
    }
  }

  #fitShadow() {
    const key = this.key;
    const center = new THREE.Vector3(1.6, 0.6, -7.5);
    const dir = new THREE.Vector3(0.42, -0.78, -0.46).normalize();
    key.target.position.copy(center);
    key.position.copy(center).addScaledVector(dir, -40);

    // Fit the orthographic shadow camera around the part of the ribbon
    // that can be on screen, plus a margin for lifted cards.
    const view = new THREE.Matrix4().lookAt(key.position, center, Y).setPosition(key.position).invert();
    const box = new THREE.Box3();
    const pos = this.path.positions;
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const tanH = tanV * this.camera.aspect;
    for (let i = 0; i < pos.length; i += 3) {
      _v.set(pos[i], pos[i + 1], pos[i + 2]);
      const d = -_v.z;
      if (d < 0.5) continue;
      if (Math.abs(_v.x) > d * tanH * 1.1 + 1.2 || Math.abs(_v.y) > d * tanV * 1.1 + 1.2) continue;
      box.expandByPoint(_v.applyMatrix4(view));
    }
    const m = 1.0;
    const cam = key.shadow.camera;
    cam.left = box.min.x - m;
    cam.right = box.max.x + m;
    cam.bottom = box.min.y - m;
    cam.top = box.max.y + m;
    cam.near = Math.max(0.1, -box.max.z - m);
    cam.far = -box.min.z + m;
    cam.updateProjectionMatrix();
  }

  /* ---------------------------------------------------------------- */
  /* Photos                                                           */
  /* ---------------------------------------------------------------- */

  /**
   * photos: [{ thumb, full?, size?, caption?, date?, alt?, focus? }]
   * thumb/full may be URLs, Files, canvases, or functions returning them.
   * `full` is the whole photo; `thumb` its square crop (or the whole photo,
   * which gets cropped by `focus`). `size` is [width, height] of the whole
   * photo, if known before it loads.
   */
  setPhotos(photos) {
    this.close(true);
    for (const r of this.resources) {
      r.dead = true;
      r.material.dispose();
      r.thumbTex?.dispose();
      r.fullTex?.dispose();
    }
    this.fullCache = [];
    this.uploads = [];
    this.resources = photos.map((photo, i) => ({
      index: i,
      photo,
      // Glossy like a print, but with a weak specular so reflections don't
      // wash out the blacks: rendered tones stay within a few levels of
      // the file's.
      material: new THREE.MeshPhysicalMaterial({
        color: UNDEVELOPED.clone(),
        roughness: 0.35,
        metalness: 0,
        specularIntensity: 0.25,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      }),
      thumbTex: null,
      fullTex: null,
      fullPromise: null,
      // Width:height of the whole photo, once known.
      aspect: photo.size?.[0] > 0 && photo.size?.[1] > 0 ? photo.size[0] / photo.size[1] : null,
      // Where the ribbon's square sits in the whole photo, in texture UVs.
      crop: null,
      develop: -1, // -1: waiting for pixels, 0→1 developing
      dead: false,
    }));
    this.#buildCards();

    // Start with the first photo sitting where the ribbon turns to face you.
    const first = this.cards[0];
    if (first) {
      const target = this.path.hero + this.cycleOffset;
      this.scroll = this.scrollTarget = mod(target - first.baseU, this.cycle);
    }

    this.introStarted = false;
    this.introShift = Infinity;
    this.#loadThumbs();
  }

  #buildCards() {
    for (const c of this.cards) {
      this.#releaseShape(c);
      this.scene.remove(c.group);
    }
    if (this.frames) {
      this.scene.remove(this.frames);
      this.frames.dispose();
      this.frames = null;
    }
    this.cards = [];
    const N = this.resources.length;
    if (!N) return;

    // Enough cards to fill the whole ribbon; repeat photos if there are few.
    const needed = Math.ceil(this.path.slots) + 4;
    const K = N >= needed ? N : N * Math.ceil(needed / N);
    this.cycle = K;
    this.cycleOffset = (K - this.path.slots) / 2;

    // Every frame is one instance of a single mesh (a few draw calls for the
    // whole deck); each photo is its own small plane.
    const frames = (this.frames = new THREE.InstancedMesh(this.cardGeo, this.frameMaterials, K));
    frames.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    frames.castShadow = true;
    frames.receiveShadow = true;
    frames.frustumCulled = false;
    frames.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e3);
    this.scene.add(frames);
    this.needsWarmUp = true;

    for (let j = 0; j < K; j++) {
      const res = this.resources[j % N];
      const group = new THREE.Group();
      const photo = new THREE.Mesh(this.photoGeo, res.material);
      photo.receiveShadow = true;
      group.add(photo);
      group.visible = false;
      this.scene.add(group);
      frames.setMatrixAt(j, HIDDEN);
      const card = {
        j,
        res,
        group,
        // Higher index = further back along the ribbon, so idle drift walks
        // through the photos in order.
        baseU: K - 1 - j,
        u: 0,
        lift: 0,
        liftVel: 0,
        p: 0, // 0 = in the deck, 1 = pulled out
        dir: 0,
        tiltX: 0,
        tiltY: 0,
        // 0 = square, 1 = opened to the photo's full shape (eased), and the
        // linear time behind it.
        open: 0,
        openT: 0,
        scale: 1,
        shaped: null,
        // Sideways offset (CSS px) while a finger or trackpad pushes it in
        // full view; springs back unless held.
        swipeX: 0,
        swipeHeld: 0, // held until this time (ms)
        swipeOut: 0, // where it slides to as it's stepped away from
      };
      this.cards.push(card);
    }
  }

  async #loadThumbs() {
    const N = this.resources.length;
    if (!N) return;
    const token = (this.loadToken = Symbol());
    // Load outward from the first photo so what's on screen comes first.
    const order = [...this.resources].sort((a, b) => {
      const da = Math.min(a.index, N - a.index);
      const db = Math.min(b.index, N - b.index);
      return da - db;
    });
    const firstBatch = Math.min(N, 14);
    let done = 0;
    const startIntro = () => {
      if (!this.introStarted && token === this.loadToken) {
        this.introStarted = true;
        this.introT = 0;
      }
    };
    setTimeout(startIntro, 1400);

    let next = 0;
    const worker = async () => {
      while (next < order.length && token === this.loadToken) {
        const res = order[next++];
        try {
          const { image, width, height, flipY } = await loadSquare(res.photo.thumb, THUMB_SIZE, res.photo.focus);
          if (token !== this.loadToken) return;
          // A thumb that is the whole photo (a dropped file) gives its shape.
          const whole = !res.photo.full || res.photo.full === res.photo.thumb;
          if (whole && !res.aspect) res.aspect = width / height;
          res.thumbTex = this.#texture(image, flipY);
          // Raw pixels upload quickly: queue them now (see #tick), rather
          // than leaving it for the frame the card first scrolls into view.
          if (!flipY) this.uploads.push(res);
          if (!res.fullTex) res.material.map = res.thumbTex;
          res.material.needsUpdate = true;
          res.develop = 0;
        } catch (err) {
          console.warn('[reel] could not load', res.photo.thumb, err);
        }
        if (++done >= firstBatch) startIntro();
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    startIntro();
  }

  /**
   * `img`: an image or canvas, or raw pixels { data, width, height }.
   * `flipY` false: top row first, so flipped in the UVs instead.
   */
  #texture(img, flipY = true) {
    const t = img.data ? new THREE.DataTexture(img.data, img.width, img.height) : new THREE.Texture(img);
    t.magFilter = THREE.LinearFilter;
    t.flipY = flipY;
    if (!flipY) {
      t.offset.set(0, 1);
      t.repeat.set(1, -1);
    }
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = this.maxAniso;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.needsUpdate = true;
    return t;
  }

  /** Loads the whole photo. Until it arrives, a pulled-out card stays square. */
  #loadFull(res) {
    if (res.fullTex || res.fullPromise) return;
    const src = res.photo.full || res.photo.thumb;
    res.fullPromise = loadImage(src, Math.min(FULL_SIZE, this.renderer.capabilities.maxTextureSize))
      .then(({ image, width, height, flipY }) => {
        if (res.dead) return;
        res.aspect = width / height;
        const tex = this.#texture(image, flipY);
        // Cards in the deck show just the square (the same one the thumb is
        // cut to); a card that opens up shows the rest. Texture UVs run from
        // the bottom, crop rects from the top.
        const r = cropRect(res.aspect, res.photo.focus);
        res.crop = { u: r.x, v: 1 - r.y - r.h, w: r.w, h: r.h };
        if (flipY) {
          tex.offset.set(res.crop.u, res.crop.v);
          tex.repeat.set(res.crop.w, res.crop.h);
        } else {
          tex.offset.set(res.crop.u, 1 - res.crop.v);
          tex.repeat.set(res.crop.w, -res.crop.h);
        }
        res.fullTex = tex;
        this.renderer.initTexture(tex);
        if (!flipY) release(tex);
        res.material.map = tex;
        res.material.needsUpdate = true;
        if (res.develop < 0) res.develop = 0;
        this.fullCache.push(res);
        // Drop the oldest whole photos no card is showing.
        for (let i = 0; this.fullCache.length > FULL_CACHE && i < this.fullCache.length; ) {
          const old = this.fullCache[i];
          if (this.#showingFull(old)) {
            i++;
            continue;
          }
          this.fullCache.splice(i, 1);
          old.material.map = old.thumbTex;
          old.material.needsUpdate = true;
          old.fullTex.dispose();
          old.fullTex = null;
          old.fullPromise = null;
        }
      })
      .catch((err) => {
        res.fullPromise = null;
        console.warn('[reel] could not load full image', src, err);
      });
  }

  #showingFull(res) {
    return this.focused?.res === res || this.cards.some((c) => c.res === res && c.open > 0);
  }

  /* ---------------------------------------------------------------- */
  /* Public controls                                                  */
  /* ---------------------------------------------------------------- */

  open(card, { step = 0 } = {}) {
    if (!card || this.focused === card) return;
    const prev = this.focused;
    if (prev) this.#turn(prev, -1);
    this.focused = card;
    card.swipeOut = 0;
    this.#turn(card, 1);
    this.#loadFull(card.res);
    if (prev && this.captionShown) {
      // Swapping one photo for another: the caption (and its buttons) stay
      // up and move across to the new card while it flies in.
      this.captionBox = this.#captionTarget(card);
      this.onFocusChange(card.res.photo, this.captionBox, { animate: true, step });
    } else {
      if (this.captionShown) this.onFocusChange(null);
      this.captionShown = false;
    }
    this.#wake();
  }

  /**
   * In full view, swap the open photo for the next (+1) or previous (-1)
   * one: it goes back to its slot, the ribbon moves along one place, and
   * its neighbour comes out from the same spot.
   */
  /** Full view: dir 1 is the → arrow (or a swipe left), -1 is ←. */
  stepPhoto(dir) {
    const cur = this.focused;
    if (!cur || this.resources.length < 2) return false;
    const d = dir * ARROW_ORDER; // places along photos.json
    const card = this.cards[mod(cur.j + d, this.cycle)];
    // The one being left carries on the way it was pushed (or, from a key
    // or button, the way the arrow points: → sends it off to the left) as
    // it drops back into the ribbon, instead of springing back to the
    // middle first.
    const w = this.#captionTarget(cur).width;
    cur.swipeOut = dir > 0 ? Math.min(cur.swipeX - w * 0.15, -w * 0.45) : Math.max(cur.swipeX + w * 0.15, w * 0.45);
    cur.swipeHeld = 0;
    this.scrollTarget += d;
    this.open(card, { step: dir });
    return true;
  }

  close(immediate = false) {
    const card = this.focused;
    if (!card) return;
    this.focused = null;
    this.#turn(card, -1);
    if (immediate) card.p = 0;
    this.#reportSwipe(0, false);
    if (this.captionShown) this.onFocusChange(null);
    this.captionShown = false;
    this.#wake();
  }

  /** Reverse a card's flight without a jump, even mid-air. */
  #turn(card, dir) {
    if (card.p > 0 && card.p < 1 && card.dir !== dir) card.p = flightTime(dir, flightEase(card.dir || -dir, card.p));
    card.dir = dir;
  }

  /** Open the photo with this index (nearest copy to the middle of the ribbon). */
  openPhoto(index) {
    const card = this.#nearestCopy(index);
    if (card) this.open(card);
  }

  /** Scroll so this photo sits where the ribbon turns toward you. */
  showPhoto(index) {
    const card = this.#nearestCopy(index);
    if (!card) return;
    const delta = mod(this.path.hero - card.u + this.cycle / 2, this.cycle) - this.cycle / 2;
    this.scrollTarget += delta;
    this.#loadFull(card.res); // likely to be opened next
    this.#wake();
  }

  step(n) {
    this.scrollTarget += n;
    this.#wake();
  }

  #nearestCopy(index) {
    let best = null;
    let bestD = Infinity;
    for (const c of this.cards) {
      if (c.res.index !== index) continue;
      const d = Math.abs(mod(c.u - this.path.hero + this.cycle / 2, this.cycle) - this.cycle / 2);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  /** The card closest to where the ribbon turns toward you. */
  heroCard() {
    let best = null;
    let bestD = Infinity;
    for (const c of this.cards) {
      const d = Math.abs(c.u - this.path.hero);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  /* ---------------------------------------------------------------- */
  /* Layout                                                           */
  /* ---------------------------------------------------------------- */

  resize() {
    const w = this.container.clientWidth || innerWidth;
    const h = this.container.clientHeight || innerHeight;
    this.width = w;
    this.height = h;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, this.quality.maxPixelRatio));
    this.renderer.setSize(w, h, false);

    const aspect = w / h;
    const tanBase = Math.tan(THREE.MathUtils.degToRad(BASE_VFOV / 2));
    let tanV = tanBase;
    // Wider than 16:9 → keep the horizontal field of view.
    if (aspect > BASE_ASPECT) tanV = (tanBase * BASE_ASPECT) / aspect;
    // Narrow / portrait → widen so the ribbon still reads.
    if (aspect < 1.25) tanV = tanBase * Math.min(1.6, 1 + (1.25 - aspect) * 0.75);
    this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(tanV));
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();

    // Reshape the ribbon for tall screens (in steps, so a window drag
    // doesn't rebuild it every frame).
    const shape = Math.round(portraitness(aspect) * 20) / 20;
    if (shape !== this.shape) {
      this.shape = shape;
      this.setLayout(layoutFor(aspect));
    } else {
      this.#fitShadow();
    }

    this.#layoutFocus();
  }

  /** Where pulled-out cards go, for this screen size. */
  #layoutFocus() {
    this.focusBoxes.clear();
    const sq = (this.focusSquare = this.#computeBox(1, null));
    const aspect = this.width / this.height;
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const vd = sq.depth + 0.4;
    this.veil.position.set(0, 0, -vd);
    this.veil.scale.set(2.2 * vd * tanV * aspect, 2.2 * vd * tanV, 1);
    this.veilMax = 0.86 * portraitness(aspect);
    if (this.captionShown && this.focused) {
      this.captionBox = this.#captionTarget(this.focused);
      this.onFocusChange(this.focused.res.photo, this.captionBox);
    }
  }

  /** Where a pulled-out card showing a photo of this shape goes (cached per screen size). */
  #focusBox(aspect) {
    if (isSquare(aspect)) return this.focusSquare;
    const key = Math.round(aspect * 1e4);
    let box = this.focusBoxes.get(key);
    if (!box) this.focusBoxes.set(key, (box = this.#computeBox(aspect, this.focusSquare)));
    return box;
  }

  /**
   * The box a pulled-out card fills, in CSS pixels, and where that puts it in
   * the world. Every pulled-out card sits at the square card's depth; other
   * shapes are scaled to fit their box.
   */
  #computeBox(aspect, square) {
    const W = this.width;
    const H = this.height;
    const screenAspect = W / H;
    const shape = cardShape(aspect);
    const ca = shape.w / shape.h;
    // Landscape cards may run a little wider than square ones, and start a
    // little further left, so they stop short of where the ribbon bends.
    const wide = smoothstep(0.85, 1.3, ca);
    let cardW;
    let cardH;
    let cx;
    let cy;
    if (screenAspect >= 1.05) {
      cardH = Math.min(0.72 * H, ((0.4 + 0.025 * wide) * W) / ca);
      cardW = cardH * ca;
      cx = Math.max(0.25 * W, cardW / 2 + (0.07 - 0.015 * wide) * W);
      cy = 0.495 * H;
    } else {
      cardW = Math.min((0.8 + 0.1 * wide) * W, 0.56 * H * ca);
      cardH = cardW / ca;
      cx = 0.5 * W;
      cy = 0.44 * H;
    }

    // Unproject through the actual camera so view offsets are respected.
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const depth = square ? square.depth : (CARD.h * H) / (2 * cardH * tanV);
    const scale = square ? (cardH / square.height) * (CARD.h / shape.h) : 1;
    const offX = this.camera.view?.enabled ? this.camera.view.offsetX : 0;
    const ndcX = ((cx + offX) / W) * 2 - 1;
    const ndcY = 1 - (cy / H) * 2;
    return {
      left: cx - cardW / 2,
      top: cy - cardH / 2,
      width: cardW,
      height: cardH,
      cx,
      cy,
      // Caption size goes with the screen, not the photo's shape.
      cap: square ? square.cap : clamp(cardH * 0.05, 15, 30),
      depth,
      scale,
      pos: new THREE.Vector3(ndcX * depth * tanV * screenAspect, ndcY * depth * tanV, -depth),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Input                                                            */
  /* ---------------------------------------------------------------- */

  #bindEvents() {
    const el = this.container;
    this.handlers = {
      resize: () => this.resize(),
      wheel: (e) => this.#onWheel(e),
      down: (e) => this.#onDown(e),
      move: (e) => this.#onMove(e),
      up: (e) => this.#onUp(e),
      leave: () => {
        this.pointer.inside = false;
      },
      key: (e) => this.#onKey(e),
      visibility: () => {
        this.last = performance.now();
      },
    };
    addEventListener('resize', this.handlers.resize);
    el.addEventListener('wheel', this.handlers.wheel, { passive: false });
    el.addEventListener('pointerdown', this.handlers.down);
    addEventListener('pointermove', this.handlers.move);
    addEventListener('pointerup', this.handlers.up);
    addEventListener('pointercancel', this.handlers.up);
    el.addEventListener('pointerleave', this.handlers.leave);
    addEventListener('keydown', this.handlers.key);
    document.addEventListener('visibilitychange', this.handlers.visibility);
  }

  #wake() {
    this.idle = 0;
  }

  #onWheel(e) {
    e.preventDefault();
    let dx = e.deltaX;
    let dy = e.deltaY;
    if (e.deltaMode === 1) {
      dx *= 16;
      dy *= 16;
    } else if (e.deltaMode === 2) {
      dx *= this.width;
      dy *= this.height;
    }
    // Full view: a sideways trackpad swipe (or shift + wheel) steps through
    // the photos; up and down still move the ribbon behind.
    if (this.focused && this.resources.length > 1 && Math.abs(dx) > Math.abs(dy)) {
      this.#wheelSwipe(dx);
      return;
    }
    // Scrolling down (or swiping up on a trackpad) moves the cards near the
    // front up the screen, as a page would: the ribbon runs backwards.
    // Sideways, the top strand moves with the fingers.
    const d = Math.abs(dx) > Math.abs(dy) ? dx : -dy;
    this.scrollTarget += clamp(d, -240, 240) * WHEEL_GAIN;
    this.#wake();
  }

  #wheelNav = { acc: 0, locked: false, last: 0 };

  /** One trackpad swipe, one photo: the card leans with the fingers, then steps. */
  #wheelSwipe(dx) {
    const now = performance.now();
    const w = this.#wheelNav;
    // A pause ends the gesture. Momentum events after the fingers lift keep
    // coming without one, so they stay part of the swipe that's already done.
    if (now - w.last > 220) {
      w.acc = 0;
      w.locked = false;
    }
    w.last = now;
    this.#wake();
    if (w.locked) return;
    w.acc += dx;
    const card = this.focused;
    card.swipeX = -clamp(w.acc, -WHEEL_SWIPE, WHEEL_SWIPE) * 0.9;
    card.swipeHeld = now + 140;
    this.#reportSwipe(card.swipeX, true);
    if (Math.abs(w.acc) >= WHEEL_SWIPE) {
      w.locked = true;
      card.swipeHeld = 0;
      this.stepPhoto(w.acc > 0 ? 1 : -1);
      this.#reportSwipe(0, false);
    }
  }

  /** Tells the page how far the open card is pushed (0 once let go). */
  #reportSwipe(x, held) {
    if (!held && this.reportedSwipe === 0) return;
    this.reportedSwipe = held ? x || 0.001 : 0;
    this.onSwipe(held ? x : 0, held);
  }

  #setPointer(e) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = e.clientX - rect.left;
    this.pointer.y = e.clientY - rect.top;
    this.pointer.ndc.set((this.pointer.x / rect.width) * 2 - 1, 1 - (this.pointer.y / rect.height) * 2);
    this.pointer.inside =
      this.pointer.x >= 0 && this.pointer.y >= 0 && this.pointer.x <= rect.width && this.pointer.y <= rect.height;
    this.pointer.moved = true;
  }

  #onDown(e) {
    if (e.button !== 0 || e.target.closest('button, a')) return;
    this.#setPointer(e);
    const hit = this.#pick();
    const onCard = !!hit && hit === this.focused;
    this.drag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      lastT: performance.now(),
      vel: 0,
      vx: 0,
      moved: false,
      // Dragging on the pulled-out card tilts it instead of scrolling...
      tilt: onCard,
      // ...or, sideways, swipes to the next photo. Touch swipes count
      // anywhere, since on phones the card fills the screen.
      canSwipe: !!this.focused && this.resources.length > 1 && (onCard || e.pointerType !== 'mouse'),
      swipe: false,
      card: this.focused,
      pointerType: e.pointerType,
    };
    this.#wake();
  }

  #onMove(e) {
    this.#setPointer(e);
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.lastX;
    const dy = e.clientY - d.lastY;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) {
      d.moved = true;
      this.container.classList.add('is-dragging');
      if (d.canSwipe && Math.abs(e.clientX - d.x) > Math.abs(e.clientY - d.y)) {
        d.swipe = true;
        d.tilt = false;
      }
    }
    if (d.swipe) {
      // The card follows the finger one to one.
      const now = performance.now();
      d.vx = 0.7 * (dx / Math.max(1, now - d.lastT)) + 0.3 * d.vx;
      d.lastT = now;
      if (d.card === this.focused) {
        d.card.swipeX = e.clientX - d.x;
        d.card.swipeHeld = Infinity;
        this.#reportSwipe(d.card.swipeX, true);
      }
    } else if (d.moved && !d.tilt) {
      // The ribbon moves with the finger: up drags the front cards up, and
      // left drags the top strand left.
      const gain = 6.5 / Math.min(this.width, this.height);
      const delta = (Math.abs(dx) > Math.abs(dy) ? -dx : dy) * gain;
      this.scrollTarget += delta;
      this.scroll += delta * 0.6; // follow the finger closely
      const now = performance.now();
      const dt = Math.max(1, now - d.lastT) / 1000;
      d.vel = damp(d.vel, delta / dt, 12, dt);
      d.lastT = now;
    }
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    this.#wake();
  }

  #onUp(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    this.container.classList.remove('is-dragging');
    if (d.swipe) {
      d.card.swipeHeld = 0;
      this.#reportSwipe(0, false);
      if (d.card !== this.focused || e.type === 'pointercancel') return;
      // Far enough, or flicked: step. Otherwise it springs back.
      const moved = e.clientX - d.x;
      const width = this.#captionTarget(d.card).width;
      const flick = Math.abs(d.vx) > SWIPE_FLICK && Math.sign(d.vx) === Math.sign(moved) && performance.now() - d.lastT < 100;
      if (Math.abs(moved) > width * SWIPE_COMMIT || (flick && Math.abs(moved) > 24)) this.stepPhoto(moved < 0 ? 1 : -1);
      return;
    }
    if (d.moved) {
      if (!d.tilt && performance.now() - d.lastT < 80) this.scrollTarget += clamp(d.vel, -28, 28) * 0.32;
      return;
    }
    this.#setPointer(e);
    const hit = this.#pick();
    const veiled = this.focused && this.veilMax > 0.3;
    if (hit && hit !== this.focused && !veiled) this.open(hit);
    else if (hit !== this.focused && this.focused) this.close();
  }

  #onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const inList = e.target.closest?.('.reel__index');
    switch (e.key) {
      case 'Escape':
        if (this.focused) {
          this.close();
          e.preventDefault();
        }
        break;
      case 'ArrowDown':
      case 'ArrowRight':
      case 'PageDown':
      case 'ArrowUp':
      case 'ArrowLeft':
      case 'PageUp': {
        if (inList) return;
        // → and ← go through the photos the way the arrow buttons do; ↓ and
        // ↑ move the ribbon the way scrolling down and up do.
        let dir; // as an arrow: 1 = →
        let d; // along the ribbon
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          dir = e.key === 'ArrowRight' ? 1 : -1;
          d = dir * ARROW_ORDER;
        } else {
          d = e.key === 'ArrowUp' || e.key === 'PageUp' ? 1 : -1;
          dir = d * ARROW_ORDER;
        }
        e.preventDefault();
        // In full view the arrows step through photos; holding one down
        // pages along at a readable pace rather than a blur.
        if (this.focused && this.resources.length > 1) {
          const now = performance.now();
          if (e.repeat && now - this.lastKeyStep < 320) return;
          this.lastKeyStep = now;
          this.stepPhoto(dir);
        } else {
          this.step(d);
        }
        break;
      }
      case 'Enter':
      case ' ':
        if (inList || e.target.closest?.('button, a')) return;
        if (this.focused) this.close();
        else this.open(this.hovered || this.heroCard());
        e.preventDefault();
        break;
    }
  }

  #raycaster = new THREE.Raycaster();

  #pick() {
    if (!this.pointer.inside) return null;
    this.camera.updateMatrixWorld();
    this.#raycaster.setFromCamera(this.pointer.ndc, this.camera);
    if (!this.frames) return null;
    const targets = [this.frames];
    for (const s of this.shaped) if (s.card) targets.push(s.frame);
    const hit = this.#raycaster.intersectObjects(targets, false)[0];
    if (!hit) return null;
    return hit.object === this.frames ? this.cards[hit.instanceId] : hit.object.userData.shaped.card;
  }

  /* ---------------------------------------------------------------- */
  /* Frame loop                                                       */
  /* ---------------------------------------------------------------- */

  #tick = (now) => {
    this.raf = requestAnimationFrame(this.#tick);
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.time += dt;
    this.#update(dt);
    this.#upload();
    this.renderer.render(this.scene, this.camera);
    if (this.needsWarmUp) this.#warmUp();
  };

  /**
   * Draws, once, what opening a photo first shows: a shaped frame (not one
   * of the instanced deck's) with its shadow, and the veil. Their shaders are
   * compiled now, while the page loads, instead of stalling the frame a
   * photo first opens on (by up to ~70 ms in Safari). Nothing shows: the
   * frame is shrunk to nothing and the veil is clear. (After a normal
   * render: three.js's shadow pass sees the lights only from the second
   * render on, so a first-render warm-up would compile the wrong shaders.)
   */
  #warmUp() {
    this.needsWarmUp = false;
    const card = this.cards.find((c) => !c.shaped);
    if (!card) return;
    const s = this.#acquireShape(card);
    s.group.scale.setScalar(1e-6);
    const veil = this.veil.visible;
    this.veil.visible = true;
    this.renderer.render(this.scene, this.camera);
    this.veil.visible = veil;
    this.#releaseShape(card);
  }

  /** Uploads queued thumbnails, a few per frame, so loading never stalls one. */
  #upload() {
    const start = performance.now();
    while (this.uploads.length) {
      const res = this.uploads.shift();
      // (Already drawn, and so uploaded, if its card came into view first.)
      if (!res.dead && res.thumbTex) {
        this.renderer.initTexture(res.thumbTex);
        release(res.thumbTex);
      }
      if (performance.now() - start > UPLOAD_BUDGET) break;
    }
  }

  #update(dt) {
    const L = this.path.slots;

    // Intro: the whole deck slides in from the far end of the ribbon.
    if (this.introStarted && this.introT < 1) {
      this.introT = Math.min(1, this.introT + dt / (this.reducedMotion ? 0.6 : INTRO_DURATION));
      this.introShift = (1 - easeOutCubic(this.introT)) * (L + 1);
    } else if (this.introStarted) {
      this.introShift = 0;
    }

    // Idle drift.
    this.idle += dt;
    const hovering = !!this.hovered && this.finePointer;
    const wantDrift = !this.reducedMotion && this.introT >= 1 && this.idle > IDLE_BEFORE_DRIFT && !hovering && !this.drag;
    this.drift = damp(this.drift, wantDrift ? 1 : 0, wantDrift ? 0.8 : 6, dt);
    this.scrollTarget += DRIFT * this.drift * dt;
    this.scroll = damp(this.scroll, this.scrollTarget, this.drag ? 18 : 6.5, dt);

    // Hover.
    let hovered = null;
    if (this.finePointer && !this.drag && this.introT >= 1) {
      hovered = this.#pick();
      if (hovered === this.focused || (hovered && hovered.p > 0)) hovered = null;
    }
    if (hovered !== this.hovered) {
      this.hovered = hovered;
      this.hoverTime = 0;
      this.container.classList.toggle('is-hovering', !!hovered);
      this.onHover(hovered ? hovered.res.photo : null);
    } else if (hovered) {
      this.hoverTime += dt;
      if (this.hoverTime > 0.12) this.#loadFull(hovered.res);
    }

    // A trackpad push that stopped short: let the caption go back too.
    if (this.reportedSwipe !== 0 && !(this.focused?.swipeHeld > performance.now())) this.#reportSwipe(0, false);

    // Veil behind a pulled-out card (tall screens only).
    const veilTarget = this.focused && this.focused.p > 0.15 ? this.veilMax : 0;
    this.veilAmount = damp(this.veilAmount, veilTarget, veilTarget ? 5 : 7, dt);
    this.veil.material.opacity = this.veilAmount;
    this.veil.visible = this.veilAmount > 0.003;

    // Develop photos as their pixels arrive.
    for (const r of this.resources) {
      if (r.develop < 0 || r.develop >= 1) continue;
      r.develop = Math.min(1, r.develop + dt / (this.reducedMotion ? 0.3 : 1.5));
      r.material.color.copy(UNDEVELOPED).lerp(WHITE, easeOutCubic(r.develop));
    }

    // Cards.
    for (const card of this.cards) {
      card.u = mod(card.baseU + this.scroll, this.cycle) - this.cycleOffset;

      // Spring toward the lift target: a little overshoot, like paper.
      const liftTarget = card === this.hovered || card.dir > 0 ? HOVER_LIFT : 0;
      const k = 190;
      const c = 2 * Math.sqrt(k) * 0.68;
      card.liftVel += ((liftTarget - card.lift) * k - card.liftVel * c) * dt;
      card.lift += card.liftVel * dt;

      if (card.dir !== 0 || card.p > 0) {
        this.#updateFlying(card, dt);
      } else {
        const ud = card.u - this.introShift;
        const visible = card.u >= 0 && card.u <= L && ud >= 0;
        card.group.visible = visible;
        if (visible) {
          this.path.sample(ud, card.group.position, card.group.quaternion);
          if (card.lift > 1e-4 || card.lift < -1e-4) {
            _up.copy(Y).applyQuaternion(card.group.quaternion);
            card.group.position.addScaledVector(_up, card.lift);
          }
        }
      }

      if (card.open > 0) {
        // Opening up: drawn by a shaped frame instead of the deck.
        this.#poseShaped(card);
        card.group.visible = false;
        this.frames.setMatrixAt(card.j, HIDDEN);
      } else {
        if (card.shaped) this.#releaseShape(card);
        if (card.group.visible) {
          card.group.updateMatrix();
          this.frames.setMatrixAt(card.j, card.group.matrix);
        } else {
          this.frames.setMatrixAt(card.j, HIDDEN);
        }
      }
    }
    if (this.frames) this.frames.instanceMatrix.needsUpdate = true;
  }

  /** Lends a card a shaped frame while it's open (or opening, or folding). */
  #acquireShape(card) {
    let s = this.shaped.find((x) => !x.card);
    if (!s) {
      const frame = new THREE.Mesh(shapedFrameGeometry(), this.frameMaterials);
      frame.castShadow = true;
      frame.receiveShadow = true;
      frame.frustumCulled = false;
      const photo = new THREE.Mesh(shapedPhotoGeometry(), card.res.material);
      photo.receiveShadow = true;
      photo.frustumCulled = false;
      const group = new THREE.Group();
      group.add(frame, photo);
      this.scene.add(group);
      s = { group, frame, photo, card: null, w: 0, h: 0, open: -1 };
      frame.userData.shaped = s;
      this.shaped.push(s);
    }
    s.card = card;
    s.open = -1;
    s.photo.material = card.res.material;
    s.group.visible = true;
    card.shaped = s;
    return s;
  }

  #releaseShape(card) {
    const s = card.shaped;
    if (!s) return;
    s.card = null;
    s.group.visible = false;
    card.shaped = null;
  }

  /** Shapes and places a card's frame for how far it has opened. */
  #poseShaped(card) {
    const s = card.shaped || this.#acquireShape(card);
    const res = card.res;
    const k = card.open;
    if (s.open !== k) {
      s.open = k;
      const to = cardShape(res.aspect);
      const winW = CARD.win + (to.winW - CARD.win) * k;
      const winH = CARD.win + (to.winH - CARD.win) * k;
      setFrameSize(s.frame.geometry, winW + 2 * BORDER_MM.side * MM, winH + (BORDER_MM.top + BORDER_MM.bottom) * MM, CARD.t);
      // The photo's visible area grows from the square crop to the whole
      // photo, in step with the window, so it never stretches. Its texture
      // already maps the crop to 0..1, so express the area in those terms.
      const c = res.crop;
      const u = c.u * (1 - k);
      const v = c.v * (1 - k);
      const w = c.w + (1 - c.w) * k;
      const h = c.h + (1 - c.h) * k;
      setPhotoRect(s.photo.geometry, winW, winH, (u - c.u) / c.w, (v - c.v) / c.h, (u + w - c.u) / c.w, (v + h - c.v) / c.h);
    }
    s.group.position.copy(card.group.position);
    s.group.quaternion.copy(card.group.quaternion);
    s.group.scale.setScalar(card.scale);
  }

  #updateFlying(card, dt) {
    const g = card.group;
    g.visible = true;
    const dur = card.dir > 0 ? OUT_DURATION : BACK_DURATION;
    card.p = clamp(card.p + (dt / (this.reducedMotion ? dur * 0.5 : dur)) * card.dir, 0, 1);

    if (card.p <= 0 && card.dir < 0) {
      card.dir = 0;
      card.tiltX = card.tiltY = 0;
      card.open = card.openT = 0;
      card.scale = 1;
      card.swipeX = card.swipeOut = 0;
      return;
    }
    if (card.dir < 0 && card.swipeOut) card.swipeX = damp(card.swipeX, card.swipeOut, 5, dt);
    else if (card.swipeHeld < performance.now()) card.swipeX = damp(card.swipeX, 0, 9, dt);

    // Open up to the photo's full shape once the card is on its way out and
    // the whole photo has loaded; fold back to the square on the way home.
    const res = card.res;
    const wantOpen = card === this.focused && card.dir > 0 && card.p > 0.2 && !!res.fullTex && !isSquare(res.aspect) ? 1 : 0;
    if (card.openT !== wantOpen) {
      const dur = (wantOpen ? OPEN_DURATION : FOLD_DURATION) * (this.reducedMotion ? 0.5 : 1);
      card.openT = clamp(card.openT + (wantOpen ? dt : -dt) / dur, 0, 1);
    }
    card.open = easeOpen(card.openT);
    const square = this.focusSquare;
    const box = card.open > 0 ? this.#focusBox(res.aspect) : square;
    const k = card.open;
    card.scale = 1 + (box.scale - 1) * k;

    // Live slot pose (the deck keeps moving underneath).
    const slot = clamp(card.u - this.introShift, 0, this.path.slots);
    this.path.sample(slot, _p0, _q0);
    _up.copy(Y).applyQuaternion(_q0);
    _p0.addScaledVector(_up, card.lift);
    _p1.copy(_p0).addScaledVector(_up, 1.15);

    // Gesture: tilt toward the pointer, and breathe a little.
    let tx = 0;
    let ty = 0;
    const active = card === this.focused && card.p > 0.9;
    if (active && !this.drag?.swipe && (this.pointer.inside || this.drag?.tilt)) {
      const cx = square.cx + (box.cx - square.cx) * k;
      const cy = square.cy + (box.cy - square.cy) * k;
      const w = square.width + (box.width - square.width) * k;
      const h = square.height + (box.height - square.height) * k;
      const nx = (this.pointer.x - cx) / (w * 0.5);
      const ny = (this.pointer.y - cy) / (h * 0.5);
      const near = Math.max(Math.abs(nx), Math.abs(ny)) < 1.6 || this.drag?.tilt;
      if (near) {
        tx = clamp(ny, -1.2, 1.2) * 0.1;
        ty = clamp(nx, -1.2, 1.2) * 0.13;
      }
    }
    card.tiltX = damp(card.tiltX, tx, 5, dt);
    card.tiltY = damp(card.tiltY, ty, 5, dt);
    const breathe = this.reducedMotion ? 0 : 1;
    const t = this.time;

    _p3.lerpVectors(square.pos, box.pos, k);
    _p3.y += Math.sin(t * 0.9) * 0.006 * breathe;
    // Pushed sideways by a swipe: follows the finger at the card's depth,
    // turning and leaning a little into the motion.
    const sw = card.swipeX / Math.max(1, square.width);
    _p3.x += (card.swipeX * 2 * square.depth * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / this.height;
    _p2.copy(_p3).add(_v.set(0.3, 0.6, -1.7));

    const e = flightEase(card.dir, card.p);
    bezier(g.position, _p0, _p1, _p2, _p3, e);

    _e.set(
      card.tiltX + Math.sin(t * 0.7) * 0.012 * breathe,
      card.tiltY + sw * 0.2 + Math.sin(t * 0.55 + 1) * 0.016 * breathe,
      -sw * 0.06 + Math.sin(t * 0.5) * 0.004 * breathe,
    );
    _q1.setFromEuler(_e);
    g.quaternion.slerpQuaternions(_q0, _q1, smoothstep(0.02, 0.78, e));

    // Caption appears once the card has landed (and opened, if it's going
    // to); if the whole photo arrives later, it moves along as the card opens.
    if (card === this.focused) {
      const target = this.#captionTarget(card);
      if (!this.captionShown && e > 0.94 && Math.abs(card.openT - wantOpen) < 0.25) {
        this.captionShown = true;
        this.captionBox = target;
        this.onFocusChange(res.photo, target);
      } else if (this.captionShown && target !== this.captionBox) {
        this.captionBox = target;
        this.onFocusChange(res.photo, target, { animate: true });
      }
      // Once it has landed, fetch its neighbours so stepping opens them
      // straight to their full shape (and any decode hitch lands now, while
      // nothing is moving much).
      if (card.p >= 1 && this.prefetched !== card) {
        this.prefetched = card;
        if (this.resources.length > 1) {
          for (const d of [1, -1]) this.#loadFull(this.cards[mod(card.j + d, this.cycle)].res);
        }
      }
    }
  }

  /** The box the focused card is settling into. */
  #captionTarget(card) {
    const res = card.res;
    return res.fullTex && !isSquare(res.aspect) ? this.#focusBox(res.aspect) : this.focusSquare;
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    removeEventListener('resize', this.handlers.resize);
    this.container.removeEventListener('wheel', this.handlers.wheel);
    this.container.removeEventListener('pointerdown', this.handlers.down);
    removeEventListener('pointermove', this.handlers.move);
    removeEventListener('pointerup', this.handlers.up);
    removeEventListener('pointercancel', this.handlers.up);
    this.container.removeEventListener('pointerleave', this.handlers.leave);
    removeEventListener('keydown', this.handlers.key);
    document.removeEventListener('visibilitychange', this.handlers.visibility);
    this.frames?.dispose();
    for (const s of this.shaped) {
      s.frame.geometry.dispose();
      s.photo.geometry.dispose();
    }
    this.renderer.dispose();
  }
}

const WHITE = new THREE.Color(1, 1, 1);
