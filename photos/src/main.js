import { PhotoReel } from './reel.js';
import { samplePhotos, setDecodeMode } from './textures.js';

const root = document.querySelector('[data-reel]');
const canvas = root.querySelector('.reel__canvas');
const caption = root.querySelector('.reel__caption');
const titleEl = root.querySelector('.reel__title');
const exitBtn = root.querySelector('.reel__exit');
const meta = root.querySelector('.reel__meta');
const note = root.querySelector('.reel__note');
const index = root.querySelector('.reel__index');
const params = new URLSearchParams(location.search);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const local = location.protocol === 'file:' || /^(localhost|127\.0\.0\.1|\[::1\]|.+\.local)$/.test(location.hostname);
const editable = local || params.has('edit');
// Locally, ?manifest=path/to/photos.json previews another set.
const manifestUrl = (local && params.get('manifest')) || root.dataset.manifest || 'photos/photos.json';

// Locally, ?bench&dpr=1&aa=0&shadows=0 tries the reel with cheaper rendering
// (and &decode=img|pixels to pick how photos decode); see
// src/bench.js.
function benchQuality() {
  if (!local || !params.has('bench')) return {};
  if (params.has('decode')) setDecodeMode(params.get('decode'));
  const q = {};
  if (params.has('dpr')) q.maxPixelRatio = Number(params.get('dpr')) || 1;
  if (params.has('aa')) q.antialias = params.get('aa') !== '0';
  if (params.has('shadows')) q.shadows = params.get('shadows') !== '0';
  return q;
}

function hasWebGL() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

async function loadManifest(url) {
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data) ? data : data.photos || [];
    const base = new URL(url, location.href);
    return list
      .filter((p) => p && (p.thumb || p.src || p.full))
      .map((p) => ({
        ...p,
        thumb: new URL(p.thumb || p.src || p.full, base).href,
        full: new URL(p.full || p.src || p.thumb, base).href,
      }));
  } catch {
    return [];
  }
}

function formatDate(value) {
  if (!value) return '';
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}

const label = (photo) => photo.caption || formatDate(photo.date) || '';

// Keyboard users who open a photo from the index land on its Exit button,
// and go back to where they were when it closes.
let returnFocus = null;

function buildIndex(photos, reel) {
  index.replaceChildren(
    ...photos.map((photo, i) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `Photo ${i + 1} of ${photos.length}${label(photo) ? `: ${label(photo)}` : ''}`;
      b.addEventListener('focus', () => reel.showPhoto(i));
      b.addEventListener('click', () => {
        returnFocus = b;
        reel.openPhoto(i);
      });
      li.append(b);
      return li;
    }),
  );
}

function fallback(photos) {
  root.classList.add('is-fallback');
  const grid = document.createElement('div');
  grid.className = 'reel__fallback';
  for (const p of photos) {
    if (typeof p.thumb !== 'string') continue;
    const img = new Image();
    img.src = p.thumb;
    img.alt = p.alt || label(p);
    img.loading = 'lazy';
    grid.append(img);
  }
  root.append(grid);
}

async function main() {
  let photos = await loadManifest(manifestUrl);
  const usingSamples = !photos.length;
  if (usingSamples) photos = samplePhotos();

  if (!hasWebGL()) {
    fallback(photos);
    return;
  }

  let lastLabel = null;
  const reel = new PhotoReel({
    container: root,
    canvas,
    quality: benchQuality(),
    onFocusChange(photo, layout, { animate = false, step = 0 } = {}) {
      if (!photo) {
        caption.classList.remove('is-visible');
        meta.classList.remove('is-hidden');
        if (caption.contains(document.activeElement)) {
          if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
          else document.activeElement.blur();
        }
        returnFocus = null;
        return;
      }
      const showing = caption.classList.contains('is-visible');
      const text = label(photo);
      if (text !== lastLabel) {
        titleEl.textContent = lastLabel = text;
        // Stepping to another photo: the new title slides in from its side.
        if (showing) {
          const from = reduceMotion ? 'none' : `translateX(${step * 0.4}em)`;
          titleEl.animate([{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }], {
            duration: 450,
            easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
          });
        }
      }
      // Glide along when the card opens up under a caption that's showing,
      // or when it moves across to the next photo.
      caption.classList.toggle('is-following', animate && showing);
      caption.style.setProperty('--cap', `${layout.cap}px`);
      caption.style.left = `${layout.left}px`;
      caption.style.top = `${layout.top + layout.height}px`;
      caption.style.width = `${layout.width}px`;
      caption.classList.add('is-visible');
      meta.classList.add('is-hidden');
      // Opened from the keyboard index: start on Exit. (Stepping leaves focus
      // where it is, e.g. on the arrow just pressed.)
      if (returnFocus && !showing) exitBtn.focus({ preventScroll: true });
    },
    onSwipe(x, held) {
      // The caption rides along with a card being swiped, and eases back
      // (or across to the next card) when it's let go.
      caption.classList.toggle('is-swiping', held);
      caption.style.translate = x ? `${x}px 0` : '';
    },
  });
  reel.setPhotos(photos);
  buildIndex(photos, reel);
  exitBtn.addEventListener('click', () => reel.close());
  for (const b of caption.querySelectorAll('.reel__step')) {
    b.addEventListener('click', () => reel.stepPhoto(Number(b.dataset.step)));
  }
  caption.classList.toggle('is-single', photos.length < 2);
  if (local) window.reel = reel; // handy in the console while developing
  if (local && params.has('bench')) import('./bench.js').then((m) => m.runBench(reel));

  // Hide the hint once someone has found their way around.
  const hint = root.querySelector('.reel__hint');
  const dismiss = () => hint?.classList.add('is-gone');
  root.addEventListener('wheel', dismiss, { once: true, passive: true });
  root.addEventListener('pointerdown', dismiss, { once: true });

  if (usingSamples) {
    note.hidden = false;
    note.textContent = editable ? 'sample photos — drop yours anywhere to preview' : 'sample photos';
  }

  if (editable) enableDrop(reel, (list) => {
    photos = list;
    buildIndex(photos, reel);
    caption.classList.toggle('is-single', photos.length < 2);
    note.hidden = false;
    note.textContent = `previewing ${list.length} local photo${list.length === 1 ? '' : 's'} — not saved`;
  });
}

/* Drag photos onto the page (or pick them) to preview them locally. */
function enableDrop(reel, onPhotos) {
  const overlay = root.querySelector('.reel__drop');
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'image/*';
  picker.multiple = true;
  picker.hidden = true;
  root.append(picker);

  const add = root.querySelector('.reel__add');
  add.hidden = false;
  add.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => use(picker.files));

  let depth = 0;
  addEventListener('dragenter', (e) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    depth++;
    overlay.hidden = false;
  });
  addEventListener('dragleave', () => {
    if (--depth <= 0) {
      depth = 0;
      overlay.hidden = true;
    }
  });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    use(e.dataTransfer.files);
  });

  function use(fileList) {
    const files = [...fileList].filter((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
    if (!files.length) return;
    files.sort((a, b) => b.lastModified - a.lastModified); // newest first, like photos.json
    const list = files.map((f) => ({
      thumb: f,
      full: f,
      caption: '',
      date: new Date(f.lastModified).toISOString().slice(0, 10),
      alt: f.name,
    }));
    reel.setPhotos(list);
    onPhotos(list);
  }
}

main();
