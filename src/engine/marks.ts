/** Turn one recorded action into Skia geometry and paint, as the skill's brush.py does. */

import type { CanvasKit, Image, Paint, Path, Shader } from "canvaskit-wasm"
import { type Tip, tip } from "./brushes"
import type { Ink, MarkEvent } from "./types"

type Rgba = [number, number, number, number]

export function rgba(value: string): Rgba {
  let hex = value.trim().replace(/^#/, "")
  if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("")
  const n = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16) / 255
  if (!/^([0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return [0, 0, 0, 1]
  return [n(0), n(2), n(4), hex.length === 8 ? n(6) : 1]
}

/** Spread seeds over the shared tile. The exported file uses the skill's own noise. */
function seedOffset(seed: number): [number, number] {
  const h = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) >>> 0
  return [h & 255, (h >>> 8) & 255]
}

export class MarkKit {
  private shaders = new Map<string, Shader>()

  constructor(
    readonly ck: CanvasKit,
    private tiles: Map<string, Image>,
    /** Coarser outlines are indistinguishable when the canvas is shown reduced. */
    private step: number,
  ) {}

  dispose() {
    for (const s of this.shaders.values()) s.delete()
    this.shaders.clear()
  }

  svg(path: string): Path {
    const parsed = this.ck.Path.MakeFromSVGString(path)
    if (!parsed) throw new Error("Unreadable path in the drawing history")
    return parsed
  }

  geometry(e: MarkEvent): Path {
    const { ck } = this
    if (e.ellipse) {
      const [x, y, rx, ry] = e.ellipse
      const b = new ck.PathBuilder()
      b.addOval(ck.LTRBRect(x - rx, y - ry, x + rx, y + ry))
      return b.detachAndDelete()
    }
    if (e.rect) {
      const [x, y, w, h] = e.rect
      const b = new ck.PathBuilder()
      b.addRect(ck.XYWHRect(x, y, w, h))
      return b.detachAndDelete()
    }
    const path = this.svg(e.path ?? "M0 0")
    if (e.width === undefined) path.setFillType(ck.FillType.EvenOdd)
    return path
  }

  /** Outline of a pen stroke. `progress` draws only its beginning. */
  stroke(e: Pick<MarkEvent, "width" | "pressure" | "brush" | "angle">, center: Path, progress = 1): Path {
    const t = tip(e.brush)
    let path = center
    if (progress < 1) path = this.head(center, progress)
    if (!e.pressure && t.ratio === 1 && !t.tracks.length) return path === center ? center.copy() : path
    const outline = this.ribbon(path, e.width ?? 1, e.pressure ?? [1, 1], progress, t, e.angle ?? t.angle)
    if (path !== center) path.delete()
    return outline
  }

  private head(center: Path, progress: number): Path {
    const iter = new this.ck.ContourMeasureIter(center, false, 4)
    const contour = iter.next()
    iter.delete()
    if (!contour) return center.copy()
    const part = contour.getSegment(0, contour.length() * progress, true)
    contour.delete()
    return part
  }

  private ribbon(path: Path, width: number, pressure: number[], progress: number, t: Tip, angle: number): Path {
    const { ck } = this
    const out = new ck.PathBuilder()
    const cos = Math.cos((angle * Math.PI) / 180)
    const sin = Math.sin((angle * Math.PI) / 180)
    const iter = new ck.ContourMeasureIter(path, false, 4)
    const pos = new Float32Array(4)
    for (let contour = iter.next(); contour; contour = iter.next()) {
      const length = contour.length()
      if (length <= 0) {
        contour.delete()
        continue
      }
      const steps = Math.max(2, Math.ceil(length / this.step))
      const xs = new Float32Array(steps + 1)
      const ys = new Float32Array(steps + 1)
      const nxs = new Float32Array(steps + 1)
      const nys = new Float32Array(steps + 1)
      let first = 0
      let radius = 0
      for (let i = 0; i <= steps; i++) {
        const s = i / steps
        const u = s * progress * (pressure.length - 1)
        const j = Math.min(Math.floor(u), pressure.length - 2)
        radius = (width * (pressure[j] + (pressure[j + 1] - pressure[j]) * (u - j))) / 2
        contour.getPosTan(s * length, pos)
        if (i === 0) first = radius
        let nx = -pos[3]
        let ny = pos[2]
        if (t.ratio !== 1) {
          const a = cos * nx + sin * ny
          const b = t.ratio * (cos * ny - sin * nx)
          const norm = Math.hypot(a, b) || 1
          nx = (cos * a - sin * t.ratio * b) / norm
          ny = (sin * a + cos * t.ratio * b) / norm
        }
        xs[i] = pos[0]
        ys[i] = pos[1]
        nxs[i] = nx * radius
        nys[i] = ny * radius
      }
      const n = steps + 1
      for (const [lo, hi] of t.tracks.length ? t.tracks : [[-1, 1]]) {
        const ring = new Float32Array(n * 4)
        for (let i = 0; i < n; i++) {
          ring[2 * i] = xs[i] + hi * nxs[i]
          ring[2 * i + 1] = ys[i] + hi * nys[i]
          const k = 2 * (2 * n - 1 - i)
          ring[k] = xs[i] + lo * nxs[i]
          ring[k + 1] = ys[i] + lo * nys[i]
        }
        out.addPolygon(ring, true)
      }
      if (!t.tracks.length && (t.cap === "round" || t.cap === "pixel")) {
        this.cap(out, xs[0], ys[0], first, t, angle)
        this.cap(out, xs[steps], ys[steps], radius, t, angle)
      }
      contour.delete()
    }
    iter.delete()
    return out.detachAndDelete()
  }

  private cap(out: InstanceType<CanvasKit["PathBuilder"]>, x: number, y: number, r: number, t: Tip, angle: number) {
    if (r <= 0) return
    if (t.ratio === 1) {
      out.addCircle(x, y, r, true)
      return
    }
    const { ck } = this
    const nib = new ck.PathBuilder()
    nib.addOval(ck.LTRBRect(x - r, y - r * t.ratio, x + r, y + r * t.ratio), true)
    nib.transform(ck.Matrix.rotated((angle * Math.PI) / 180, x, y))
    const path = nib.detachAndDelete()
    out.addPath(path)
    path.delete()
  }

  private inkShader(color: Ink): Shader {
    const { ck } = this
    if (typeof color === "string") return ck.Shader.MakeColor(rgba(color), ck.ColorSpace.SRGB)
    const colors = color.colors.map((c) => Float32Array.from(rgba(c)))
    const clamp = ck.TileMode.Clamp
    return color.type === "linear"
      ? ck.Shader.MakeLinearGradient(color.start, color.end, colors, null, clamp)
      : ck.Shader.MakeRadialGradient(color.center, color.radius, colors, null, clamp)
  }

  private shader(e: MarkEvent, t: Tip): Shader | null {
    const { ck } = this
    const color = e.color ?? "#000"
    const tile = t.tile ? this.tiles.get(t.tile) : undefined
    if (!tile && typeof color === "string") return null
    const key = JSON.stringify([color, t.tile, e.seed ?? 0, e.grain_scale ?? 1, t.pattern && (e.angle ?? t.angle)])
    const cached = this.shaders.get(key)
    if (cached) return cached
    let shader = this.inkShader(color)
    if (tile) {
      const size = t.tooth * (e.grain_scale ?? 1)
      const M = ck.Matrix
      let matrix = M.scaled(size, size)
      if (e.seed) matrix = M.multiply(matrix, M.translated(...seedOffset(e.seed)))
      if (t.pattern === "hatch" || t.pattern === "cross") {
        matrix = M.multiply(M.rotated(((e.angle ?? t.angle) * Math.PI) / 180), matrix)
      }
      const repeat = ck.TileMode.Repeat
      const paper = tile.makeShaderOptions(repeat, repeat, ck.FilterMode.Linear, ck.MipmapMode.Linear, matrix)
      const grain = ck.Shader.MakeBlend(ck.BlendMode.DstIn, shader, paper)
      shader.delete()
      paper.delete()
      shader = grain
    }
    this.shaders.set(key, shader)
    return shader
  }

  blur(e: MarkEvent): number {
    return Math.hypot(e.blur || 0, tip(e.brush).softness * (e.width ?? 0))
  }

  /** The caller deletes the returned paint. */
  paint(e: MarkEvent): Paint {
    const { ck } = this
    const t = tip(e.brush)
    const paint = new ck.Paint()
    paint.setAntiAlias(t.cap !== "pixel")
    const width = e.width ?? e.guide_width
    if (width !== undefined && !e.pressure && t.ratio === 1 && !t.tracks.length) {
      paint.setStyle(ck.PaintStyle.Stroke)
      paint.setStrokeWidth(width)
      paint.setStrokeCap(t.cap === "butt" ? ck.StrokeCap.Butt : ck.StrokeCap.Round)
      paint.setStrokeJoin(ck.StrokeJoin.Round)
    }
    const flow = e.opacity * t.flow
    const shader = this.shader(e, t)
    if (shader) {
      paint.setShader(shader)
      paint.setAlphaf(Math.round(255 * flow) / 255)
    } else {
      const [r, g, b, a] = rgba(e.color as string)
      paint.setColor([r, g, b, Math.round(255 * a * flow) / 255])
    }
    if (e.erase) paint.setBlendMode(ck.BlendMode.DstOut)
    const sigma = this.blur(e)
    if (sigma) {
      const filter = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, sigma, true)
      paint.setMaskFilter(filter)
      filter.delete()
    }
    return paint
  }
}

/** Decode a grayscale PNG into coverage. */
export function coverage(ck: CanvasKit, bytes: Uint8Array): Image {
  const source = ck.MakeImageFromEncoded(bytes)
  if (!source) throw new Error("Unreadable mask in the drawing history")
  const [width, height] = [source.width(), source.height()]
  const rgb = source.readPixels(0, 0, {
    width,
    height,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  }) as Uint8Array
  const gray = new Uint8Array(width * height)
  for (let i = 0; i < gray.length; i++) gray[i] = rgb[4 * i]
  source.delete()
  const image = ck.MakeImage(
    {
      width,
      height,
      colorType: ck.ColorType.Alpha_8,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    },
    gray,
    width,
  )
  if (!image) throw new Error("Could not decode a mask")
  return image
}

export function decodeBase64(text: string): Uint8Array {
  const raw = atob(text)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}
