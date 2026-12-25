/**
 * Turn pen input into one smooth stroke of the history.
 *
 * The filter and curve fit follow the skill's curves.py, so a line drawn by hand
 * is recorded in the same form as a line drawn by an agent.
 */

import { defaultPressure } from "./brushes"

export interface PenPoint {
  x: number
  y: number
  pressure: number
}

type Vec = [number, number]

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]]
const length = (a: Vec) => Math.hypot(a[0], a[1])

function travel(points: Vec[]): number[] {
  const out = [0]
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + length(sub(points[i], points[i - 1])))
  return out
}

/** Piecewise linear lookup of `values` over increasing `xs`. */
function interpolate(x: number, xs: number[], values: number[]): number {
  if (x <= xs[0]) return values[0]
  let lo = 0
  let hi = xs.length - 1
  if (x >= xs[hi]) return values[hi]
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (xs[mid] <= x) lo = mid
    else hi = mid
  }
  const t = (x - xs[lo]) / (xs[hi] - xs[lo] || 1)
  return values[lo] + (values[hi] - values[lo]) * t
}

function gaussian(values: number[], sigma: number): number[] {
  const radius = Math.ceil(3 * sigma)
  const kernel: number[] = []
  let total = 0
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp((-i * i) / (2 * sigma * sigma))
    kernel.push(w)
    total += w
  }
  const last = values.length - 1
  return values.map((_, i) => {
    let sum = 0
    for (let k = -radius; k <= radius; k++) sum += values[Math.min(last, Math.max(0, i + k))] * kernel[k + radius]
    return sum / total
  })
}

/** Filter hand tremor by arc length while keeping both ends and deliberate corners. */
export function stabilize(points: Vec[], radius: number): Vec[] {
  const raw = points.filter((p, i) => i === 0 || length(sub(p, points[i - 1])) > 1e-6)
  const distance = travel(raw)
  const total = distance[distance.length - 1]
  if (!radius || raw.length < 4 || total < 5) return raw
  const n = Math.ceil(total) + 1
  const grid = Array.from({ length: n }, (_, i) => (total * i) / (n - 1))
  const axes = [0, 1].map((k) => {
    const values = raw.map((p) => p[k])
    return grid.map((g) => interpolate(g, distance, values))
  })
  const sigma = Math.min(radius, total / 8)
  const pad = Math.max(2, Math.ceil(6 * sigma))
  const reflect = (v: number[]) => {
    const at = (i: number): number => {
      const last = v.length - 1
      if (i < 0) return 2 * v[0] - v[Math.min(last, -i)]
      if (i > last) return 2 * v[last] - v[Math.max(0, 2 * last - i)]
      return v[i]
    }
    return Array.from({ length: v.length + 2 * pad }, (_, i) => at(i - pad))
  }
  const extended = axes.map(reflect)
  const shift = extended.map((e) => {
    // The second pass compensates for the shrinking of curves.
    const once = gaussian(e, sigma)
    const twice = gaussian(once, sigma)
    return once.map((v, i) => 2 * v - twice[i] - e[i]).slice(pad, pad + n)
  })
  const span = Math.max(2, Math.round(2 * sigma))
  for (let i = 0; i < n; i++) {
    const at = (k: number, j: number) => extended[k][pad + j]
    const before: Vec = [axes[0][i] - at(0, i - span), axes[1][i] - at(1, i - span)]
    const after: Vec = [at(0, i + span) - axes[0][i], at(1, i + span) - axes[1][i]]
    const cosine = (before[0] * after[0] + before[1] * after[1]) / Math.max(1e-9, length(before) * length(after))
    let strength = Math.min(1, Math.max(0, (cosine - 0.2) / 0.55))
    strength *= Math.min(1, Math.min(grid[i], total - grid[i]) / sigma)
    strength /= Math.max(1, Math.hypot(shift[0][i], shift[1][i]) / sigma)
    shift[0][i] *= strength
    shift[1][i] *= strength
  }
  // Pen samples are sparse. Continue with the filtered path itself, not with the
  // samples moved onto it, or the tremor at each sample would partly remain.
  const every = Math.max(1, Math.round(Math.min(2, total / 12)))
  const out: Vec[] = []
  for (let i = 0; i < n; i += every) out.push([axes[0][i] + shift[0][i], axes[1][i] + shift[1][i]])
  out[0] = raw[0]
  if ((n - 1) % every === 0) out.pop()
  out.push(raw[raw.length - 1])
  return out
}

type Cubic = [Vec, Vec, Vec, Vec]

function tangents(points: Vec[]): Vec[] {
  const n = points.length
  const radius = Math.min(3, Math.max(1, Math.floor((n - 1) / 4)))
  return points.map((_, i) => {
    const v = sub(points[Math.min(i + radius, n - 1)], points[Math.max(i - radius, 0)])
    const l = Math.max(1e-9, length(v))
    return [v[0] / l, v[1] / l]
  })
}

function fitSpan(points: Vec[], tangent: Vec[], distance: number[], first: number, last: number) {
  const total = distance[last] - distance[first]
  const a = points[first]
  const b = points[last]
  const u = tangent[first]
  const v: Vec = [-tangent[last][0], -tangent[last][1]]
  let [uu, uv, vv, ru, rv] = [0, 0, 0, 0, 0]
  const rows: { left: number; right: number; base: Vec; p: Vec }[] = []
  for (let i = first; i <= last; i++) {
    const t = (distance[i] - distance[first]) / total
    const s = 1 - t
    const left = 3 * t * s * s
    const right = 3 * t * t * s
    const base: Vec = [0, 1].map((k) => (s * s * s + left) * a[k] + (t * t * t + right) * b[k]) as Vec
    const residual = sub(points[i], base)
    const lu: Vec = [left * u[0], left * u[1]]
    const rvv: Vec = [right * v[0], right * v[1]]
    uu += lu[0] * lu[0] + lu[1] * lu[1]
    uv += lu[0] * rvv[0] + lu[1] * rvv[1]
    vv += rvv[0] * rvv[0] + rvv[1] * rvv[1]
    ru += lu[0] * residual[0] + lu[1] * residual[1]
    rv += rvv[0] * residual[0] + rvv[1] * residual[1]
    rows.push({ left, right, base, p: points[i] })
  }
  const det = uu * vv - uv * uv
  let h0 = det > 1e-9 ? (ru * vv - rv * uv) / det : total / 3
  let h1 = det > 1e-9 ? (rv * uu - ru * uv) / det : total / 3
  // Parallel or ill-conditioned tangents otherwise produce loops.
  if (h0 < total * 0.05 || h0 > total * 0.8) h0 = total / 3
  if (h1 < total * 0.05 || h1 > total * 0.8) h1 = total / 3
  let peak = 0
  let error = 0
  rows.forEach(({ left, right, base, p }, i) => {
    const d = Math.hypot(base[0] + left * h0 * u[0] + right * h1 * v[0] - p[0], base[1] + left * h0 * u[1] + right * h1 * v[1] - p[1])
    if (d > error) [error, peak] = [d, i]
  })
  const span: Cubic = [a, [a[0] + h0 * u[0], a[1] + h0 * u[1]], [b[0] + h1 * v[0], b[1] + h1 * v[1]], b]
  return { span, split: first + peak, error }
}

export function fitCurve(points: Vec[], tolerance: number): Cubic[] {
  const distance = travel(points)
  const tangent = tangents(points)
  const ranges: [number, number][] = [[0, points.length - 1]]
  const curves: Cubic[] = []
  while (ranges.length) {
    const [first, last] = ranges.pop() as [number, number]
    const { span, split, error } = fitSpan(points, tangent, distance, first, last)
    if (error > tolerance && split > first && split < last) {
      const inset = Math.max(1, Math.floor((last - first) / 8))
      const at = Math.max(first + inset, Math.min(last - inset, split))
      ranges.push([at, last], [first, at])
    } else {
      curves.push(span)
    }
  }
  return curves
}

export function pathData(curves: Cubic[]): string {
  const xy = (p: Vec) => `${Math.round(p[0] * 100) / 100},${Math.round(p[1] * 100) / 100}`
  return `M${xy(curves[0][0])}${curves.map(([, a, b, c]) => `C${xy(a)} ${xy(b)} ${xy(c)}`).join("")}`
}

export interface StrokeOptions {
  brush: string
  width: number
  /** Radius of the stabilizer in document pixels. */
  steady: number
  /** Real pen pressure. Without it the brush's own taper is used. */
  pen: boolean
  /** Thinnest part of a pressure stroke as a fraction of the width. */
  minimum: number
}

/** Fit the points collected so far. Returns null until the pen has moved. */
export function strokeFrom(points: PenPoint[], options: StrokeOptions): { path: string; pressure: number[] | null } | null {
  if (!points.length) return null
  const first = points[0]
  const xy = points.map((p): Vec => [p.x, p.y])
  const distance = travel(xy)
  const total = distance[distance.length - 1]
  if (total < 0.8) {
    // A tap leaves a dot. Cubic spans need two distinct ends.
    const e = Math.max(0.4, options.width * 0.02)
    const level = options.pen ? Math.max(options.minimum, first.pressure) : 1
    return { path: `M${first.x - e},${first.y}C${first.x - e / 3},${first.y} ${first.x + e / 3},${first.y} ${first.x + e},${first.y}`, pressure: [level, level] }
  }
  const smooth = stabilize(xy, options.steady)
  const curves = fitCurve(smooth, Math.max(0.35, Math.min(1.4, options.width * 0.08)))
  let pressure = defaultPressure(options.brush, options.width)
  if (options.pen) {
    const levels = gaussian(points.map((p) => p.pressure), 1.2)
    const count = Math.min(65, Math.max(5, Math.ceil(total / 14) + 1))
    pressure = Array.from({ length: count }, (_, i) => {
      const p = interpolate((total * i) / (count - 1), distance, levels)
      return Math.round((options.minimum + (1 - options.minimum) * p) * 1000) / 1000
    })
    if (Math.max(...pressure) <= 0) pressure = null
  }
  return { path: pathData(curves), pressure }
}
