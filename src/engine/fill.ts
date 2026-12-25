/** Bucket fill that reads the picture and records an editable color region. */

export interface FillOptions {
  /** Color difference that still counts as the same area, 0-255. */
  tolerance: number
  /** Gaps in the line art up to this many document pixels stay closed. */
  gap: number
  /** Grow under the line so no pale seam remains, in document pixels. */
  grow: number
}

export interface FillResult {
  rect: [number, number, number, number]
  mask: string
}

/** Distance to the nearest set pixel, capped. A chamfer pass is precise enough here. */
function distanceTo(set: Uint8Array, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h)
  const far = 1e6
  for (let i = 0; i < d.length; i++) d[i] = set[i] ? 0 : far
  const s = Math.SQRT2
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (x > 0) d[i] = Math.min(d[i], d[i - 1] + 1)
      if (y > 0) {
        d[i] = Math.min(d[i], d[i - w] + 1)
        if (x > 0) d[i] = Math.min(d[i], d[i - w - 1] + s)
        if (x < w - 1) d[i] = Math.min(d[i], d[i - w + 1] + s)
      }
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x
      if (x < w - 1) d[i] = Math.min(d[i], d[i + 1] + 1)
      if (y < h - 1) {
        d[i] = Math.min(d[i], d[i + w] + 1)
        if (x < w - 1) d[i] = Math.min(d[i], d[i + w + 1] + s)
        if (x > 0) d[i] = Math.min(d[i], d[i + w - 1] + s)
      }
    }
  }
  return d
}

/**
 * Flood from a seed on an RGBA picture (straight alpha over white).
 * Returns coverage 0-1 per pixel, or null when the seed is outside.
 */
export function flood(
  data: Uint8ClampedArray, w: number, h: number, sx: number, sy: number, options: { tolerance: number; gap: number; grow: number },
): Float32Array | null {
  const x0 = Math.round(sx)
  const y0 = Math.round(sy)
  if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return null
  const channel = (i: number, k: number) => (data[4 * i + k] * data[4 * i + 3] + 255 * (255 - data[4 * i + 3])) / 255
  const seed = y0 * w + x0
  const target = [0, 1, 2].map((k) => channel(seed, k))
  const wall = new Uint8Array(w * h)
  for (let i = 0; i < wall.length; i++) {
    let d = 0
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(channel(i, k) - target[k]))
    if (d > options.tolerance) wall[i] = 1
  }
  const near = options.gap > 0 ? distanceTo(wall, w, h) : null
  // Narrow openings are impassable while flooding and are given back afterwards.
  const reach = near && near[seed] <= options.gap / 2 ? 0 : options.gap / 2
  const open = (i: number) => !wall[i] && (!near || near[i] > reach || i === seed)
  const inside = new Uint8Array(w * h)
  const stack = [seed]
  inside[seed] = 1
  while (stack.length) {
    const i = stack.pop() as number
    const x = i % w
    if (x > 0 && !inside[i - 1] && open(i - 1)) stack.push(i - 1), (inside[i - 1] = 1)
    if (x < w - 1 && !inside[i + 1] && open(i + 1)) stack.push(i + 1), (inside[i + 1] = 1)
    if (i >= w && !inside[i - w] && open(i - w)) stack.push(i - w), (inside[i - w] = 1)
    if (i < w * (h - 1) && !inside[i + w] && open(i + w)) stack.push(i + w), (inside[i + w] = 1)
  }
  const away = distanceTo(inside, w, h)
  const out = new Float32Array(w * h)
  for (let i = 0; i < out.length; i++) {
    const back = wall[i] ? options.grow : Math.max(options.grow, reach + 1)
    out[i] = Math.min(1, Math.max(0, back + 0.5 - away[i] + (inside[i] ? 1 : 0)))
  }
  return out
}

let table: Uint32Array | null = null
function crc(bytes: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[n] = c >>> 0
    }
  }
  let c = 0xffffffff
  for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** The Python engine expects single-channel PNGs, which browsers cannot write. */
export async function grayPng(pixels: Uint8Array, w: number, h: number): Promise<Uint8Array> {
  const raw = new Uint8Array((w + 1) * h)
  for (let y = 0; y < h; y++) raw.set(pixels.subarray(y * w, (y + 1) * w), y * (w + 1) + 1)
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))
  const body = new Uint8Array(await new Response(stream).arrayBuffer())
  const chunk = (name: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(new TextEncoder().encode(name), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)))
    return out
  }
  const head = new Uint8Array(13)
  const view = new DataView(head.buffer)
  view.setUint32(0, w)
  view.setUint32(4, h)
  head.set([8, 0, 0, 0, 0], 8)
  const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", head), chunk("IDAT", body), chunk("IEND", new Uint8Array())]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export function base64(bytes: Uint8Array): string {
  let text = ""
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

/** Enlarge coverage measured on a reduced picture to document pixels. */
export async function regionMask(coverage: Float32Array, w: number, h: number, docWidth: number, docHeight: number): Promise<FillResult | null> {
  let [l, t, r, b] = [w, h, 0, 0]
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (coverage[y * w + x] <= 0) continue
      l = Math.min(l, x)
      r = Math.max(r, x + 1)
      t = Math.min(t, y)
      b = Math.max(b, y + 1)
    }
  }
  if (l >= r) return null
  const kx = docWidth / w
  const ky = docHeight / h
  const [x0, y0] = [Math.max(0, Math.floor(l * kx - 1)), Math.max(0, Math.floor(t * ky - 1))]
  const [x1, y1] = [Math.min(docWidth, Math.ceil(r * kx + 1)), Math.min(docHeight, Math.ceil(b * ky + 1))]
  const [mw, mh] = [x1 - x0, y1 - y0]
  const at = (x: number, y: number) => coverage[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]
  const pixels = new Uint8Array(mw * mh)
  for (let y = 0; y < mh; y++) {
    const fy = (y + y0 + 0.5) / ky - 0.5
    const iy = Math.floor(fy)
    const ty = fy - iy
    for (let x = 0; x < mw; x++) {
      const fx = (x + x0 + 0.5) / kx - 0.5
      const ix = Math.floor(fx)
      const tx = fx - ix
      const v = (at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx) * (1 - ty) + (at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx) * ty
      // Steepen the ramp so an enlarged edge stays as crisp as a drawn one.
      pixels[y * mw + x] = Math.round(255 * Math.min(1, Math.max(0, (v - 0.5) * kx + 0.5)))
    }
  }
  return { rect: [x0, y0, mw, mh], mask: base64(await grayPng(pixels, mw, mh)) }
}
