/*
 * Decodes photos to raw RGBA pixels, off the page's main thread (see
 * textures.js for why).
 *
 * In:  { id, src, kind: 'square' | 'whole', maxSize, focus }
 * Out: { id, width, height, data, w, h }  or  { id, error, unsupported? }
 * `width`/`height` are the photo's own size (EXIF orientation applied);
 * `data` is `w` × `h` pixels, top row first: the square crop (kind
 * 'square') or the whole photo, scaled to fit in maxSize.
 */

// Same as cropRect in textures.js.
function cropRect(aspect, focus) {
  const [fx, fy] = (focus || [0.5, 0.5]).map((f) => Math.min(1, Math.max(0, Number(f) || 0)));
  if (aspect >= 1) {
    const w = 1 / aspect;
    return { x: (1 - w) * fx, y: 0, w, h: 1 };
  }
  return { x: 0, y: (1 - aspect) * fy, w: 1, h: aspect };
}

self.onmessage = async ({ data: job }) => {
  const { id, src, kind, maxSize, focus } = job;
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
    self.postMessage({ id, error: 'no OffscreenCanvas in workers', unsupported: true });
    return;
  }
  try {
    const res = await fetch(src, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`${res.status} ${src}`);
    const bmp = await createImageBitmap(await res.blob());
    const W = bmp.width;
    const H = bmp.height;
    let sx = 0;
    let sy = 0;
    let sw = W;
    let sh = H;
    let w;
    let h;
    if (kind === 'square') {
      const r = cropRect(W / H, focus);
      sx = Math.round(r.x * W);
      sy = Math.round(r.y * H);
      sw = sh = Math.min(W, H);
      w = h = Math.min(maxSize, sw);
    } else {
      const k = Math.min(1, maxSize / Math.max(W, H));
      w = Math.max(1, Math.round(W * k));
      h = Math.max(1, Math.round(H * k));
    }
    // Cropped and scaled the same way as the <img> path, so a photo looks
    // the same whichever way it was decoded.
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
    bmp.close();
    const data = g.getImageData(0, 0, w, h).data;
    self.postMessage({ id, width: W, height: H, data, w, h }, [data.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
