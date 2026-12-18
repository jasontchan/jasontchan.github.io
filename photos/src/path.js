import * as THREE from 'three';

/*
 * The ribbon the cards ride on.
 *
 * Control points are in camera space: the camera sits at the origin looking
 * down -Z with +Y up, so these numbers are the composition itself. Points run
 * far → near: scrolling forward slides every card along the curve toward the
 * near end. The curve enters from the far top-right, bends down through the
 * middle of the frame, sweeps past the camera on the lower right, loops
 * behind it, and comes back across the top-left before leaving the frame.
 *
 * The optional 4th number on a point is the gap between cards around it, in
 * world units (a card is 1.07 tall). Cards are packed tight where the ribbon
 * turns toward you and spread out where it runs across the frame.
 *
 * Cards stand across the curve like a deck in a file box: each card's face
 * points along the curve's direction of travel, its top as close to world-up
 * as the curve allows. Where the curve heads toward you, you see photos;
 * where it sweeps past and away, you see the dark backs.
 */
export const LANDSCAPE = {
  points: [
    [16.5, 8.9, -15.5, 1.1],
    [12.2, 6.4, -14.0, 1.0],
    [8.57, 4.36, -12.3, 0.9],
    [5.68, 2.44, -10.7, 0.62],
    [3.69, 1.57, -9.9, 0.54],
    [2.03, 1.49, -9.4, 0.52],
    [0.71, 1.2, -8.6, 0.5],
    [0.33, 0.6, -8.0, 0.5],
    [0.43, -0.1, -7.4, 0.56],
    [0.82, -0.74, -6.6, 0.66],
    [1.5, -1.28, -5.35, 0.68],
    [2.0, -1.5, -4.95, 0.55],
    [2.85, -1.62, -4.6, 0.45],
    [3.8, -1.7, -4.6, 0.48],
    [5.1, -1.6, -4.75, 0.62],
    [6.6, -0.4, -2.4, 1.2],
    [6.3, 2.2, 0.9, 1.6],
    [2.6, 5.4, 1.7, 1.6],
    [0.3, 5.0, -2.6, 1.2],
    [-1.25, 4.13, -6.63, 1.0],
    [-2.75, 3.19, -7.38, 0.94],
    [-4.88, 2.69, -7.88, 0.94],
    [-7.0, 2.13, -8.38, 0.94],
    [-9.5, 1.5, -8.88, 1.0],
    [-13.1, 0.5, -9.5, 1.12],
  ],
  // The point the first photo starts at, where the ribbon turns to face you.
  hero: 7,
  // The first point of the strand that comes back across the top-left.
  tail: 19,
};

/*
 * Tall screens get the same ribbon squeezed sideways, stretched upward and
 * turned a little about the point where it faces you, so it still fills the
 * frame. In between, the two blend.
 *
 * Stretching makes the top-left strand fall steeply, which would tip its
 * cards' photo sides down toward the camera; `recede` pushes each of its
 * points that much deeper again, so it keeps showing backs as it leaves.
 */
const PORTRAIT = { sx: 0.6, sy: 1.5, rot: 0.22, dx: -0.3, dy: 0.45, recede: 1 };

/** How portrait a screen is: 0 at 16:10 and wider, 1 at phone shapes. */
export function portraitness(aspect) {
  const t = Math.min(1, Math.max(0, (1.25 - aspect) / (1.25 - 0.72)));
  return t * t * (3 - 2 * t);
}

/** The ribbon for a screen with this aspect ratio. */
export function layoutFor(aspect, base = LANDSCAPE) {
  const t = portraitness(aspect);
  if (t === 0) return base;
  const lerp = (a, b) => a + (b - a) * t;
  const sx = lerp(1, PORTRAIT.sx);
  const sy = lerp(1, PORTRAIT.sy);
  const rot = lerp(0, PORTRAIT.rot);
  const dx = lerp(0, PORTRAIT.dx);
  const dy = lerp(0, PORTRAIT.dy);
  const [hx, hy] = base.points[base.hero];
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const tail = base.tail ?? base.points.length;
  return {
    ...base,
    points: base.points.map(([x, y, z, gap], i) => {
      const X = x - hx;
      const Y = y - hy;
      const back = i < tail ? 0 : t * PORTRAIT.recede * (i - tail + 1);
      return [hx + (X * c - Y * s) * sx + dx, hy + (X * s + Y * c) * sy + dy, z - back, gap];
    }),
  };
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const DEFAULT_GAP = 0.5;

/**
 * Builds a lookup table along a Catmull-Rom curve through `points`, with a
 * card orientation at every sample, indexed by "slot" — card positions —
 * rather than raw distance, so the gaps can vary along the ribbon.
 */
export function createPath({ points, hero }, { samples = 4096 } = {}) {
  const pts = points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const gaps = points.map((p) => p[3] ?? DEFAULT_GAP);
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  curve.arcLengthDivisions = 8000;
  const length = curve.getLength();
  const segs = pts.length - 1;

  const pos = new Float32Array(samples * 3);
  const quat = new Float32Array(samples * 4);
  const slot = new Float64Array(samples);

  const P = new THREE.Vector3();
  const T = new THREE.Vector3();
  const U = new THREE.Vector3();
  const X = new THREE.Vector3();
  const prevUp = WORLD_UP.clone();
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const prevQ = new THREE.Quaternion();

  let heroIndex = 0;
  let heroDist = Infinity;
  const ds = length / (samples - 1);

  for (let i = 0; i < samples; i++) {
    const u = i / (samples - 1);
    curve.getPointAt(u, P);
    curve.getTangentAt(u, T);

    // Up: world-up with the tangent removed. Fall back to the previous
    // sample's up if the curve ever runs close to vertical.
    U.copy(WORLD_UP).addScaledVector(T, -T.y);
    if (U.lengthSq() < 0.04) U.copy(prevUp).addScaledVector(T, -prevUp.dot(T));
    U.normalize();
    X.crossVectors(U, T).normalize();
    U.crossVectors(T, X);
    prevUp.copy(U);

    m.makeBasis(X, U, T);
    q.setFromRotationMatrix(m);
    if (i > 0 && q.dot(prevQ) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
    prevQ.copy(q);

    P.toArray(pos, i * 3);
    q.toArray(quat, i * 4);

    // Gap here, eased between the control points on either side.
    const k = curve.getUtoTmapping(u) * segs;
    const k0 = Math.min(segs - 1, Math.floor(k));
    const f = k - k0;
    const gap = gaps[k0] + (gaps[k0 + 1] - gaps[k0]) * (f * f * (3 - 2 * f));
    slot[i] = i === 0 ? 0 : slot[i - 1] + ds / gap;

    const d = P.distanceToSquared(pts[hero]);
    if (d < heroDist) {
      heroDist = d;
      heroIndex = i;
    }
  }

  const last = samples - 1;
  const slots = slot[last];

  return {
    length,
    /** How many cards fit end to end. */
    slots,
    /** Slot where the ribbon turns to face the camera. */
    hero: slot[heroIndex],
    /** Pose at slot `w` (clamped to the ribbon). */
    sample(w, outPos, outQuat) {
      w = Math.min(Math.max(w, 0), slots);
      // Binary search the monotonic slot table.
      let lo = 0;
      let hi = last;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (slot[mid] <= w) lo = mid;
        else hi = mid;
      }
      const a = (w - slot[lo]) / (slot[hi] - slot[lo] || 1);
      const i3 = lo * 3;
      outPos.set(
        pos[i3] + (pos[i3 + 3] - pos[i3]) * a,
        pos[i3 + 1] + (pos[i3 + 4] - pos[i3 + 1]) * a,
        pos[i3 + 2] + (pos[i3 + 5] - pos[i3 + 2]) * a,
      );
      THREE.Quaternion.slerpFlat(_q, 0, quat, lo * 4, quat, hi * 4, a);
      outQuat.fromArray(_q);
    },
    /** Every sample position, for fitting the shadow camera. */
    positions: pos,
  };
}

const _q = new Float32Array(4);
