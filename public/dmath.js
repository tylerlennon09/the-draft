// Deterministic math for the match simulation. Math.exp, Math.sin, Math.cos, Math.acos and Math.hypot are allowed to
// differ in the last bit between JavaScript engines (Chrome, Firefox, Safari and Node do not all agree), and a scored
// run is replayed on the server, so the simulation uses these instead. They are built only from + - * / and Math.sqrt,
// which every engine computes exactly the same way (IEEE 754, correctly rounded). Accurate to ~1e-15 over the ranges used.
const LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10, INV_LN2 = 1.44269504088896338700;
const PIO2_HI = 1.57079632673412561417, PIO2_LO = 6.07710050650619224932e-11, PI = 3.14159265358979311600, PIO2 = PI / 2;

/** e^x. */
export function dexp(x) {
  if (x !== x) return NaN;
  if (x > 709) return Infinity;
  if (x < -745) return 0;
  const k = Math.round(x * INV_LN2), r = (x - k * LN2_HI) - k * LN2_LO; // |r| <= ln2/2
  let term = 1, sum = 1;
  for (let n = 1; n <= 18; n++) { term = term * r / n; sum += term; }
  // scale by 2^k with exact multiplications
  let s = sum, e = k;
  while (e > 0) { const step = Math.min(e, 1000); s *= 2 ** step; e -= step; } // 2 ** integer is exact
  while (e < 0) { const step = Math.max(e, -1000); s *= 2 ** step; e -= step; }
  return s;
}
function sinPoly(r) { const r2 = r * r; let t = r, s = r; for (let n = 1; n <= 10; n++) { t = -t * r2 / ((2 * n) * (2 * n + 1)); s += t; } return s; }
function cosPoly(r) { const r2 = r * r; let t = 1, s = 1; for (let n = 1; n <= 10; n++) { t = -t * r2 / ((2 * n - 1) * (2 * n)); s += t; } return s; }
function reduce(x) { const k = Math.round(x / PIO2); return [((x - k * PIO2_HI) - k * PIO2_LO), ((k % 4) + 4) % 4]; }
/** sin x. */
export function dsin(x) { const [r, q] = reduce(x); return q === 0 ? sinPoly(r) : q === 1 ? cosPoly(r) : q === 2 ? -sinPoly(r) : -cosPoly(r); }
/** cos x. */
export function dcos(x) { const [r, q] = reduce(x); return q === 0 ? cosPoly(r) : q === 1 ? -sinPoly(r) : q === 2 ? -cosPoly(r) : sinPoly(r); }
const SQRT3 = 1.73205080756887719318, TAN_PI_12 = 0.26794919243112269, PI_6 = PI / 6;
/** atan x. */
export function datan(x) {
  if (x !== x) return NaN;
  const neg = x < 0; let a = neg ? -x : x, add = 0, flip = false;
  if (a > 1) { a = 1 / a; flip = true; }
  if (a > TAN_PI_12) { a = (a * SQRT3 - 1) / (a + SQRT3); add = PI_6; }
  const a2 = a * a; let t = a, s = a;
  for (let n = 1; n <= 14; n++) { t = -t * a2; s += t / (2 * n + 1); }
  let v = s + add; if (flip) v = PIO2 - v;
  return neg ? -v : v;
}
/** acos t, t in [-1, 1]. */
export function dacos(t) {
  if (t >= 1) return 0; if (t <= -1) return PI;
  return 2 * datan(Math.sqrt(1 - t) / Math.sqrt(1 + t));
}
/** sqrt(x² + y²) (Math.hypot is not guaranteed the same everywhere). */
export const dhypot = (x, y) => Math.sqrt(x * x + y * y);
