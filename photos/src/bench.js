/*
 * Benchmark (local only): open the page with ?bench. It runs a scripted
 * session (drift, scroll, fast scroll, open a photo, step through a few,
 * close) and shows frame timings per phase, to compare browsers.
 *
 *   ?bench&decode=img|pixels   how photos are decoded (see textures.js)
 *   ?bench&dpr=1     cap the pixel ratio
 *   ?bench&aa=0      no antialiasing
 *   ?bench&shadows=0 no shadows
 *   ?bench=all       run each decode mode one after another, then compare
 */

import { Vector2 } from 'three';
import { decodeMode } from './textures.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const max = (xs) => (xs.length ? Math.max(...xs) : 0);
const f1 = (x) => x.toFixed(1);

const VARIANTS = ['img', 'pixels'];
const STORE = 'reel-bench';

export async function runBench(reel) {
  const params = new URLSearchParams(location.search);
  const all = params.get('bench') === 'all';
  const r = reel.renderer;
  const gl = r.getContext();
  const box = document.createElement('pre');
  box.style.cssText =
    'position:fixed;left:12px;top:12px;z-index:99999;margin:0;padding:12px 14px;background:rgba(255,255,255,.96);color:#111;font:14px/1.4 ui-monospace,Menlo,monospace;border:1px solid #bbb;border-radius:6px;pointer-events:none;white-space:pre';
  document.body.append(box);
  const say = (t) => (box.textContent = t);
  const variant = [decodeMode(), ...['dpr', 'aa', 'shadows'].filter((k) => params.has(k)).map((k) => `${k}=${params.get(k)}`)].join(' ');

  // Uploads done outside a frame (early thumbs, whole photos).
  const uploads = [];
  let upMs = 0;
  const origInit = r.initTexture.bind(r);
  r.initTexture = (t) => {
    const t0 = performance.now();
    origInit(t);
    const ms = performance.now() - t0;
    upMs += ms;
    uploads.push({ ms, size: Math.max(t.image?.width || 0, t.image?.height || 0) });
  };

  // Per frame: time since the last frame, and how long the reel's own work
  // (update + render, including uploads done inside render) took.
  const frames = [];
  let phase = 'intro';
  let renderCpu = 0;
  let tex = 0;
  const orig = r.render.bind(r);
  r.render = (s, c) => {
    const before = r.info.memory.textures;
    const t0 = performance.now();
    orig(s, c);
    renderCpu = performance.now() - t0;
    tex += r.info.memory.textures - before;
  };
  let lastStamp = 0;
  let recording = true;
  const loop = (stamp) => {
    if (!recording) return;
    requestAnimationFrame(loop);
    // The reel's callback runs before this one each frame, so the time from
    // the frame's start to now is its work.
    const work = performance.now() - stamp;
    if (lastStamp) frames.push({ phase, t: stamp, dt: stamp - lastStamp, work, render: renderCpu, tex, up: upMs });
    tex = 0;
    upMs = 0;
    lastStamp = stamp;
  };
  requestAnimationFrame(loop);

  const canvas = r.domElement;
  const wheel = async (deltaY, ms) => {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
      await sleep(16);
    }
  };

  const steps = [
    ['intro', () => sleep(4500)],
    ['drift', () => sleep(4000)],
    ['scroll', () => wheel(12, 3500)],
    ['fast scroll', () => wheel(90, 2500)],
    ['settle', () => sleep(1200)],
    ['open', async () => { reel.open(reel.heroCard()); await sleep(2600); }],
    ['step ×3', async () => { for (let i = 0; i < 3; i++) { reel.stepPhoto(1); await sleep(1800); } }],
    ['close', async () => { reel.close(); await sleep(1300); }],
  ];
  const run = all ? `run ${VARIANTS.indexOf(variant) + 1}/${VARIANTS.length}: ` : '';
  for (const [name, go] of steps) {
    phase = name;
    say(`benchmark ${run}${variant} — ${name}…  (keep this window in front)`);
    await go();
  }
  recording = false;
  r.render = orig;
  r.initTexture = origInit;

  // ---- report ----
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chromium' : /Safari\//.test(ua) ? `Safari ${(ua.match(/Version\/([\d.]+)/) || [])[1] || ''}` : ua;
  const live = frames.filter((f) => f.phase !== 'intro');
  const median = pct(live.map((f) => f.dt), 50);
  const isSlow = (f) => f.dt > median * 1.6;
  const of = (name) => frames.filter((f) => f.phase === name);

  const header = 'phase        fps  dt p50  p95   max  slow  work avg  p95   max  in-frame uploads (render ms with / without)';
  const rows = steps.map(([name]) => {
    const fs = of(name);
    if (!fs.length) return '';
    const dts = fs.map((f) => f.dt);
    const works = fs.map((f) => f.work);
    const up = fs.filter((f) => f.tex > 0);
    return [
      name.padEnd(11),
      f1(1000 / mean(dts)).padStart(5),
      f1(pct(dts, 50)).padStart(7),
      f1(pct(dts, 95)).padStart(5),
      f1(max(dts)).padStart(6),
      String(fs.filter(isSlow).length).padStart(5),
      f1(mean(works)).padStart(9),
      f1(pct(works, 95)).padStart(5),
      f1(max(works)).padStart(6),
      up.length ? `  ${up.length} (${f1(mean(up.map((f) => f.render)))} / ${f1(mean(fs.filter((f) => !f.tex).map((f) => f.render)))})` : '  0',
    ].join('');
  });
  const big = uploads.filter((u) => u.size > 1024);
  const small = uploads.filter((u) => u.size <= 1024);
  const size = r.getDrawingBufferSize(new Vector2());
  const summary = {
    variant,
    hz: 1000 / median,
    slowIntro: of('intro').filter(isSlow).length,
    slow: live.filter(isSlow).length,
    worst: max(live.map((f) => f.dt)),
    work: mean(live.map((f) => f.work)),
    work95: pct(live.map((f) => f.work), 95),
    scrollSlow: [...of('scroll'), ...of('fast scroll')].filter(isSlow).length,
    openWorst: max([...of('open'), ...of('step ×3')].map((f) => f.dt)),
    thumbUp: mean(small.map((u) => u.ms)),
    fullUp: max(big.map((u) => u.ms)),
    actual: decodeMode(), // differs if the worker failed and it fell back
    phases: Object.fromEntries(steps.map(([name]) => [name, `${Math.round(max(of(name).map((f) => f.dt)))} / ${of(name).filter(isSlow).length}`])),
  };
  const info = [
    `${browser} · ${gpu}`,
    `canvas ${size.x}×${size.y} (dpr ${r.getPixelRatio()}) · ${reel.resources.length} photos · ${r.info.programs.length} programs · ${r.info.memory.textures} textures`,
    `variant ${variant} · thumbs are ${(() => { const im = reel.resources.find((x) => x.thumbTex)?.thumbTex.image; return im && 'data' in im ? 'pixels' : im ? im.constructor.name : '?'; })()} · frame interval median ${f1(median)} ms (${f1(1000 / median)} Hz) · "slow" = over 1.6× that`,
    `uploads outside frames: ${small.length} thumbs avg ${f1(mean(small.map((u) => u.ms)))} ms · ${big.length} whole photos avg ${f1(mean(big.map((u) => u.ms)))} max ${f1(max(big.map((u) => u.ms)))} ms`,
    '',
    header,
    ...rows,
  ].join('\n');
  console.log(info);
  window.__bench = { info, frames, uploads, summary };

  if (!all) {
    say(info);
    document.title = 'BENCH DONE';
    return info;
  }

  // ?bench=all: keep this run, go on to the next variant, compare at the end.
  const results = JSON.parse(sessionStorage.getItem(STORE) || '[]').filter((x) => x.summary.variant !== variant);
  results.push({ summary, info });
  sessionStorage.setItem(STORE, JSON.stringify(results));
  const next = VARIANTS[VARIANTS.indexOf(variant) + 1];
  if (next) {
    const q = new URLSearchParams({ bench: 'all', decode: next });
    say(`benchmark ${variant} done — loading ${next}…`);
    await sleep(600);
    location.replace(`${location.pathname}?${q}`);
    return info;
  }
  sessionStorage.removeItem(STORE);
  const sums = VARIANTS.map((v) => results.find((x) => x.summary.variant === v)?.summary).filter(Boolean);
  const table = [
    'variant      Hz  slow (intro)  worst ms  work avg  p95  scroll slow  open/step worst  thumb up  whole up max',
    ...sums.map((m) =>
      [
        (m.actual && m.actual !== m.variant ? `${m.variant}→${m.actual}` : m.variant).padEnd(10),
        f1(m.hz).padStart(6),
        String(m.slow).padStart(6),
        `(${m.slowIntro})`.padStart(8),
        f1(m.worst).padStart(10),
        f1(m.work).padStart(10),
        f1(m.work95).padStart(5),
        String(m.scrollSlow).padStart(13),
        f1(m.openWorst).padStart(17),
        f1(m.thumbUp).padStart(10),
        f1(m.fullUp).padStart(14),
      ].join(''),
    ),
  ];
  // Worst frame and slow-frame count in each phase, per variant.
  const phases = steps.map(([name]) => name);
  const grid = [
    'worst frame ms / slow frames, by phase',
    'variant   ' + phases.map((n) => n.slice(0, 11).padStart(13)).join(''),
    ...sums.map((m) => m.variant.padEnd(10) + phases.map((n) => (m.phases[n] || '').padStart(13)).join('')),
  ];
  const head = info.split('\n').slice(0, 2).join('\n');
  say([head, '', ...table, '', ...grid].join('\n'));
  document.title = 'BENCH DONE';
  return info;
}
