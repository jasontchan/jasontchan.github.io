/*
 * Everything drawn on a 2D canvas: the paper of the frame, the film back,
 * photos (whole, or cropped square for the ribbon), and the sample photos
 * shown before any of yours are added.
 */

// Polaroid 600 proportions, in mm: an 88 × 107 card with a 79 × 79 window
// 6 mm from the top. Everything else scales from these.
export const CARD_MM = { w: 88, h: 107, win: 79, top: 6 };
// Where the black film backing stops short of the card's edges.
export const BACK_MM = { side: 3.2, top: 3.2, bottom: 17 };

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function grain(g, w, h, amount, rand = Math.random, mono = true) {
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rand() - 0.5) * amount;
    d[i] += n;
    d[i + 1] += mono ? n : (rand() - 0.5) * amount;
    d[i + 2] += mono ? n : (rand() - 0.5) * amount;
  }
  g.putImageData(img, 0, 0);
}

/** The front of the frame: warm white paper with a faint tooth. */
export function paperCanvas(width = 1024) {
  const s = width / CARD_MM.w;
  const W = width;
  const H = Math.round(CARD_MM.h * s);
  const c = canvas(W, H);
  const g = c.getContext('2d');
  const rand = mulberry32(7);

  g.fillStyle = '#eaebe6';
  g.fillRect(0, 0, W, H);

  // Soft unevenness in the coating.
  for (let i = 0; i < 70; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const r = (0.08 + rand() * 0.25) * W;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    const dark = rand() < 0.5;
    grd.addColorStop(0, dark ? 'rgba(120,112,96,0.022)' : 'rgba(255,255,255,0.03)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // A fine diagonal emboss, like the textured face of instant-film frames.
  g.save();
  g.globalAlpha = 0.035;
  g.strokeStyle = '#6b665c';
  g.lineWidth = 1;
  for (let k = -H; k < W; k += 5) {
    g.beginPath();
    g.moveTo(k, 0);
    g.lineTo(k + H, H);
    g.stroke();
  }
  g.restore();

  grain(g, W, H, 7, rand);

  // The window sits a hair below the frame surface: a thin lip of shade
  // around it and a soft gradient where the chemistry pod pressed the film.
  const wx = ((CARD_MM.w - CARD_MM.win) / 2) * s;
  const wy = CARD_MM.top * s;
  const ws = CARD_MM.win * s;
  g.fillStyle = 'rgba(70,64,52,0.10)';
  g.fillRect(wx - 3, wy - 3, ws + 6, ws + 6);
  const pod = g.createLinearGradient(0, wy + ws, 0, wy + ws + 0.09 * ws);
  pod.addColorStop(0, 'rgba(70,64,52,0.075)');
  pod.addColorStop(1, 'rgba(70,64,52,0)');
  g.fillStyle = pod;
  g.fillRect(wx - 3, wy + ws, ws + 6, 0.09 * ws);
  g.fillStyle = '#26251f';
  g.fillRect(wx, wy, ws, ws);

  return c;
}

/** The back: black film backing with the white frame showing around it. */
export function backCanvas(width = 512) {
  const s = width / CARD_MM.w;
  const W = width;
  const H = Math.round(CARD_MM.h * s);
  const c = canvas(W, H);
  const g = c.getContext('2d');
  const rand = mulberry32(11);

  g.fillStyle = '#e6e7e2';
  g.fillRect(0, 0, W, H);

  const x0 = BACK_MM.side * s;
  const y0 = BACK_MM.top * s;
  const x1 = W - BACK_MM.side * s;
  const y1 = H - BACK_MM.bottom * s;
  const grd = g.createLinearGradient(0, y0, 0, y1);
  grd.addColorStop(0, '#27282d');
  grd.addColorStop(0.55, '#1d1e22');
  grd.addColorStop(1, '#18191c');
  g.fillStyle = grd;
  g.fillRect(x0, y0, x1 - x0, y1 - y0);

  grain(g, W, H, 5, rand);
  return c;
}

/**
 * The square the ribbon shows, as a fraction of the whole photo (from its
 * top-left). `focus` places it along the long side: 0 = left/top edge,
 * 1 = right/bottom edge. tools/prepare_photos.py crops thumbnails the same way.
 */
export function cropRect(aspect, focus) {
  const [fx, fy] = (focus || [0.5, 0.5]).map((f) => Math.min(1, Math.max(0, Number(f) || 0)));
  if (aspect >= 1) {
    const w = 1 / aspect;
    return { x: (1 - w) * fx, y: 0, w, h: 1 };
  }
  return { x: 0, y: (1 - aspect) * fy, w: 1, h: aspect };
}

/**
 * Decodes `src`: a URL, File/Blob, image, canvas, ImageBitmap, or a function
 * returning any of those (or a promise of one). Photos are upright: browsers
 * apply EXIF orientation when decoding.
 */
async function decode(src) {
  if (typeof src === 'function') src = await src();
  if (typeof src === 'string') {
    const img = new Image();
    img.decoding = 'async';
    if (!src.startsWith('blob:') && !src.startsWith('data:')) {
      const url = new URL(src, location.href);
      if (url.origin !== location.origin) img.crossOrigin = 'anonymous';
    }
    img.src = src;
    await img.decode();
    return img;
  }
  if (src instanceof Blob) return createImageBitmap(src);
  return src;
}

/**
 * Draws (part of) an image to a new canvas. ImageBitmaps always go through
 * here: WebGL can't flip them on upload the way three.js expects.
 */
function redraw(img, sx, sy, sw, sh, w, h) {
  const c = canvas(w, h);
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  if (img instanceof ImageBitmap) img.close();
  return c;
}

/*
 * Photos given by URL are decoded in background workers, to raw RGBA pixels.
 * Uploading an <img> to WebGL blocks the page while the browser decodes and
 * converts it (30–140 ms a photo, in Safari), and Safari decodes even an
 * ImageBitmap on the page's own thread; raw pixels upload in a few ms.
 * They arrive top row first, so their textures flip in the UV transform
 * instead of on upload: the loaders say which with `flipY` (true: let
 * WebGL flip it, as usual). Anything else, or a browser without the worker
 * (no OffscreenCanvas before Safari 16.4), takes the plain <img> path.
 */
let useWorkers = typeof Worker === 'function' && typeof OffscreenCanvas === 'function';

/** For the benchmark: 'pixels' (the workers) or 'img'. */
export function setDecodeMode(m) {
  useWorkers = m === 'pixels' && typeof Worker === 'function';
}
export const decodeMode = () => (useWorkers ? 'pixels' : 'img');

// A few workers, so one slow photo doesn't hold up the rest.
let pool = null;
let nextId = 0;
const pending = new Map();

function workers() {
  if (pool) return pool;
  pool = Array.from({ length: 3 }, () => {
    const w = new Worker(new URL('./decode-worker.js', import.meta.url));
    w.onmessage = ({ data }) => {
      const job = pending.get(data.id);
      if (!job) return;
      pending.delete(data.id);
      if (data.unsupported) useWorkers = false;
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data);
    };
    // The worker couldn't start, or crashed: use <img> from now on.
    w.onerror = () => {
      useWorkers = false;
      for (const job of pending.values()) job.reject(new Error('decode worker failed'));
      pending.clear();
    };
    return w;
  });
  return pool;
}

/** Decodes `src` (a URL) in a worker; throws to fall back to <img>. */
async function viaWorker(src, kind, maxSize, focus) {
  const id = ++nextId;
  const pool = workers();
  const d = await new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    pool[id % pool.length].postMessage({ id, src: new URL(src, location.href).href, kind, maxSize, focus });
  });
  // The reel makes a DataTexture of { data, width, height }.
  return { image: { data: d.data, width: d.w, height: d.h }, width: d.width, height: d.height, flipY: false };
}

/**
 * Loads a photo cropped square (see cropRect), at most `maxSize` across.
 * Resolves to { image, width, height, flipY }: something WebGL can upload,
 * the size of the photo it was cut from, and whether to flip it on upload.
 */
export async function loadSquare(src, maxSize, focus) {
  if (useWorkers && typeof src === 'string') {
    try {
      return await viaWorker(src, 'square', maxSize, focus);
    } catch {
      // Fall through to the <img> path (which reports real load errors).
    }
  }
  const img = await decode(src);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  // Already square and small enough: upload as-is.
  if (w === h && w <= maxSize && !(img instanceof ImageBitmap)) return { image: img, width: w, height: h, flipY: true };

  const side = Math.min(w, h);
  const size = Math.min(maxSize, side);
  const r = cropRect(w / h, focus);
  const image = redraw(img, Math.round(r.x * w), Math.round(r.y * h), side, side, size, size);
  return { image, width: w, height: h, flipY: true };
}

/**
 * Loads a whole photo, scaled down so its long side is at most `maxSize`.
 * Resolves to { image, width, height, flipY } like loadSquare.
 */
export async function loadImage(src, maxSize) {
  if (useWorkers && typeof src === 'string') {
    try {
      return await viaWorker(src, 'whole', maxSize);
    } catch {
      // Fall through to the <img> path.
    }
  }
  const img = await decode(src);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const k = Math.min(1, maxSize / Math.max(w, h));
  if (k === 1 && !(img instanceof ImageBitmap)) return { image: img, width: w, height: h, flipY: true };
  const image = redraw(img, 0, 0, w, h, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  return { image, width: w, height: h, flipY: true };
}

/* ------------------------------------------------------------------ */
/* Sample photos: soft, film-like scenes drawn procedurally.           */
/* ------------------------------------------------------------------ */

// `shape` is the photo's width:height; `focus` places the ribbon's square crop.
const SCENES = [
  { caption: 'golden hour', shape: [4, 3], focus: [0.62, 0.5], sky: ['#f3d2a8', '#f0a47c', '#c4767c'], sun: [0.62, 0.58, '#fff0cf'], land: 'sea', ground: ['#4a4c6e', '#23243a'], grade: '#ffb27a' },
  { caption: 'pacific', shape: [16, 9], focus: [0.3, 0.5], sky: ['#bcd6e6', '#e2e8e4', '#f2e6d0'], sun: [0.3, 0.3, '#ffffff'], land: 'sea', ground: ['#5f8ea3', '#2e5565'], grade: '#8fd0ff' },
  { caption: 'night drive', shape: [3, 4], focus: [0.5, 0.7], sky: ['#0b0f22', '#18183a', '#3c2347'], land: 'city', ground: ['#0d0d16', '#050508'], lights: true, grade: '#ff7aa8' },
  { caption: 'dusk', shape: [3, 2], sky: ['#2c3561', '#8a5f86', '#f0a272'], sun: [0.45, 0.74, '#ffd9a0'], land: 'hills', ground: ['#2b2236', '#130f1b'], grade: '#ff9f80' },
  { caption: 'the lake', shape: [4, 3], sky: ['#d7e3e0', '#eef0ea', '#f6efe1'], land: 'hills', ground: ['#6c8a74', '#33493b'], grade: '#d8ffcf' },
  { caption: 'blue hour', shape: [9, 16], focus: [0.5, 0.78], sky: ['#1b2a4d', '#3d5a8a', '#8aa6c9'], land: 'city', ground: ['#121a2d', '#070b14'], lights: true, grade: '#7fb0ff' },
  { caption: 'roses', shape: [3, 4], bloom: ['#e85a6f', '#f4a3a8', '#9c2f4a'], bg: ['#2b3a2a', '#141d14'], grade: '#ff9a9a' },
  { caption: 'desert', shape: [16, 9], focus: [0.72, 0.5], sky: ['#9cc3dd', '#d9e4e2', '#f3dcb8'], sun: [0.78, 0.22, '#ffffff'], land: 'dunes', ground: ['#d9a46d', '#a8673c'], grade: '#ffcc88' },
  { caption: 'fireworks', shape: [3, 4], focus: [0.5, 0.25], sky: ['#05060c', '#0b0c1a', '#1a1426'], land: 'none', sparks: true, grade: '#ffb0ff' },
  { caption: 'snow day', shape: [4, 3], sky: ['#e4e7ea', '#f2f2f0', '#ffffff'], land: 'snow', ground: ['#f4f5f6', '#c9d0d8'], grade: '#cfe4ff' },
  { caption: 'citrus', shape: [1, 1], bloom: ['#f6b73c', '#fbe18c', '#e9762b'], bg: ['#3d5c86', '#1e3150'], grade: '#ffd27a' },
  { caption: 'late summer', shape: [3, 2], focus: [0.3, 0.5], sky: ['#f6e2b4', '#f3c79a', '#e59a82'], sun: [0.25, 0.66, '#fff6d8'], land: 'field', ground: ['#b98b48', '#6f4e24'], grade: '#ffc070' },
];

/**
 * Paints a scene to fill canvas `c`. Positions scale with the canvas's width
 * and height and sizes with its short side, so the same seed gives the same
 * picture at any resolution.
 */
function drawScene(c, scene, seed) {
  const W = c.width;
  const H = c.height;
  const M = Math.min(W, H);
  const R = Math.hypot(W, H) / Math.SQRT2; // the side, for a square
  const area = (W * H) / (M * M); // how many squares' worth of picture
  const px = M / 800; // stroke widths were tuned on an 800 px square
  const g = c.getContext('2d');
  const rand = mulberry32(seed);
  const hz = 0.6 + (rand() - 0.5) * 0.12;

  if (scene.bloom) {
    // Close-up of flowers / fruit: big soft discs over a dark background.
    const bg = g.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, scene.bg[0]);
    bg.addColorStop(1, scene.bg[1]);
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    const n = Math.round(9 * area);
    for (let i = 0; i < n; i++) {
      const x = rand() * W;
      const y = rand() * H;
      const r = (0.12 + rand() * 0.22) * M;
      const grd = g.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
      grd.addColorStop(0, scene.bloom[1]);
      grd.addColorStop(0.55, scene.bloom[0]);
      grd.addColorStop(1, scene.bloom[2] + '00');
      g.fillStyle = grd;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
  } else {
    const sky = g.createLinearGradient(0, 0, 0, H * hz);
    sky.addColorStop(0, scene.sky[0]);
    sky.addColorStop(0.6, scene.sky[1]);
    sky.addColorStop(1, scene.sky[2]);
    g.fillStyle = sky;
    g.fillRect(0, 0, W, H);

    if (scene.sun) {
      const [sx, sy, col] = scene.sun;
      const r = M * 0.42;
      const grd = g.createRadialGradient(sx * W, sy * H, 0, sx * W, sy * H, r);
      grd.addColorStop(0, col);
      grd.addColorStop(0.08, col);
      grd.addColorStop(0.2, col + '88');
      grd.addColorStop(1, col + '00');
      g.fillStyle = grd;
      g.fillRect(0, 0, W, H);
    }

    if (scene.sparks) {
      for (let b = 0; b < 3; b++) {
        const cx = (0.25 + rand() * 0.5) * W;
        const cy = (0.2 + rand() * 0.35) * H;
        const hue = Math.floor(rand() * 360);
        for (let i = 0; i < 90; i++) {
          const a = rand() * Math.PI * 2;
          const len = (0.08 + rand() * 0.2) * M;
          g.strokeStyle = `hsla(${hue + rand() * 40},90%,${60 + rand() * 25}%,${0.35 + rand() * 0.5})`;
          g.lineWidth = M * 0.004;
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * len * 0.2, cy + Math.sin(a) * len * 0.2);
          g.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len + len * 0.08);
          g.stroke();
        }
      }
    }

    const y0 = H * hz;
    const grd = g.createLinearGradient(0, y0, 0, H);
    if (scene.ground) {
      grd.addColorStop(0, scene.ground[0]);
      grd.addColorStop(1, scene.ground[1]);
    }
    g.fillStyle = grd;

    if (scene.land === 'sea') {
      g.fillRect(0, y0, W, H - y0);
      if (scene.sun) {
        const [sx, , col] = scene.sun;
        for (let i = 0; i < 40; i++) {
          const y = y0 + (i / 40) ** 1.6 * (H - y0);
          const w = (0.02 + rand() * 0.12) * M * (1 + i / 30);
          g.fillStyle = col + '55';
          g.fillRect(sx * W - w / 2 + (rand() - 0.5) * M * 0.05, y, w, M * 0.004);
        }
      }
    } else if (scene.land === 'hills' || scene.land === 'dunes' || scene.land === 'snow' || scene.land === 'field') {
      const layers = scene.land === 'field' ? 2 : 3;
      const step = M / 64;
      for (let l = 0; l < layers; l++) {
        const base = y0 + l * H * 0.07;
        const amp = M * (scene.land === 'dunes' ? 0.06 : 0.05) * (1 - l * 0.2);
        const f1 = 1.5 + rand() * 2.5;
        const ph = rand() * 6.28;
        g.beginPath();
        g.moveTo(0, H);
        for (let x = 0; x <= W + step; x += step) {
          const y = base - amp * (Math.sin((x / M) * f1 * Math.PI + ph) * 0.7 + Math.sin((x / M) * f1 * 3.1 + ph * 2) * 0.3);
          g.lineTo(x, y);
        }
        g.lineTo(W + step, H);
        g.closePath();
        g.globalAlpha = 0.55 + l * 0.22;
        g.fill();
      }
      g.globalAlpha = 1;
      if (scene.land === 'field') {
        g.strokeStyle = 'rgba(80,50,20,0.25)';
        const n = Math.round(300 * area);
        for (let i = 0; i < n; i++) {
          const x = rand() * W;
          const y = y0 + H * 0.05 + rand() * (H - y0);
          g.lineWidth = (1 + rand() * 2) * px;
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x + (rand() - 0.5) * 8 * px, y - (8 + rand() * 30) * px * (y / H));
          g.stroke();
        }
      }
    } else if (scene.land === 'city') {
      let x = 0;
      while (x < W) {
        const w = (0.04 + rand() * 0.09) * M;
        const h = (0.1 + rand() * 0.32) * M;
        g.fillStyle = grd;
        g.fillRect(x, y0 - h + M * 0.1, w, H);
        if (scene.lights) {
          for (let i = 0; i < 14; i++) {
            if (rand() < 0.5) continue;
            g.fillStyle = `rgba(255,${200 + rand() * 50},${120 + rand() * 80},${0.4 + rand() * 0.5})`;
            g.fillRect(x + rand() * w * 0.8, y0 - h + M * 0.12 + rand() * h, M * 0.008, M * 0.01);
          }
        }
        x += w + M * 0.006;
      }
      if (scene.lights) {
        // Out-of-focus street lights.
        const n = Math.round((16 * W) / M);
        for (let i = 0; i < n; i++) {
          const bx = rand() * W;
          const by = (0.72 + rand() * 0.25) * H;
          const r = (0.02 + rand() * 0.05) * M;
          const b = g.createRadialGradient(bx, by, 0, bx, by, r);
          const hue = rand() < 0.5 ? '255,190,120' : '255,120,140';
          b.addColorStop(0, `rgba(${hue},0.75)`);
          b.addColorStop(0.7, `rgba(${hue},0.35)`);
          b.addColorStop(1, `rgba(${hue},0)`);
          g.fillStyle = b;
          g.beginPath();
          g.arc(bx, by, r, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  }

  // Film character: colour cast, a light leak, vignette and grain.
  g.globalCompositeOperation = 'soft-light';
  g.fillStyle = scene.grade;
  g.globalAlpha = 0.35;
  g.fillRect(0, 0, W, H);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'screen';
  const lx = rand() < 0.5 ? 0 : W;
  const leak = g.createRadialGradient(lx, rand() * H, 0, lx, H * 0.5, R * 0.7);
  leak.addColorStop(0, 'rgba(255,150,90,0.22)');
  leak.addColorStop(1, 'rgba(255,150,90,0)');
  g.fillStyle = leak;
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'multiply';
  const vig = g.createRadialGradient(W / 2, H / 2, R * 0.3, W / 2, H / 2, R * 0.78);
  vig.addColorStop(0, 'rgba(255,255,255,1)');
  vig.addColorStop(1, 'rgba(120,110,105,1)');
  g.fillStyle = vig;
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'source-over';
  grain(g, W, H, Math.max(W, H) > 600 ? 16 : 12, rand, false);
  return c;
}

/** Pixel size for this shape, `short` px on its short side or `long` on its long side. */
function sized([w, h], { short, long }) {
  const k = short ? short / Math.min(w, h) : long / Math.max(w, h);
  return [Math.round(w * k), Math.round(h * k)];
}

/** Sample photos, so the reel has something to show before yours are in. */
export function samplePhotos(count = 24) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const scene = SCENES[i % SCENES.length];
    const seed = 1000 + i * 7919;
    const full = sized(scene.shape, { long: 1600 });
    const thumb = sized(scene.shape, { short: 420 });
    out.push({
      caption: scene.caption,
      focus: scene.focus,
      size: full,
      thumb: () => drawScene(canvas(...thumb), scene, seed),
      full: () => drawScene(canvas(...full), scene, seed),
      sample: true,
    });
  }
  return out;
}
