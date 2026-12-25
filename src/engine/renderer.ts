/**
 * Replay a drawing history into layers and composite the damaged area.
 *
 * This mirrors the skill's render.py so the canvas shows what the exported PSD
 * contains. Unlike the Python version it can grow while an agent or a person is
 * still drawing, and step back through checkpoints.
 */

import type { Canvas, CanvasKit, Image, Paint, Path, RuntimeEffect, Surface } from "canvaskit-wasm"
import { Blends } from "./blend"
import { relabeled } from "./compose"
import { coverage, decodeBase64, MarkKit } from "./marks"
import { position } from "./order"
import { type Box, type Cut, type DrawEvent, intersect, isMark, type LayerEvent, type MarkEvent, type Piece, union } from "./types"

export interface Host {
  ck: CanvasKit
  tiles: Map<string, Image>
  /** Allocate on the GPU when available, otherwise in memory. */
  surface(width: number, height: number): Surface
}

const GROW = 64

/** Share the pixels under a second handle. Embind provides this, its typings do not. */
const share = (image: Image | null): Image | null =>
  image ? (image as unknown as { clone(): Image }).clone() : null

interface RasterState {
  box: Box | null
  image: Image | null
}

/** A pixel store that is allocated on demand and shares its image with checkpoints. */
class Raster {
  box: Box | null = null
  private surface: Surface | null = null
  private snap: Image | null = null

  constructor(
    private host: Host,
    private full: Box,
    private white = false,
  ) {}

  reserve(box: Box) {
    if (this.box && box[0] >= this.box[0] && box[1] >= this.box[1] && box[2] <= this.box[2] && box[3] <= this.box[3]) return
    const all = union(this.box, box) as Box
    const grown: Box = [
      Math.floor(all[0] / GROW) * GROW,
      Math.floor(all[1] / GROW) * GROW,
      Math.ceil(all[2] / GROW) * GROW,
      Math.ceil(all[3] / GROW) * GROW,
    ]
    const next = intersect(grown, this.full)
    if (!next) return
    const before = this.image()
    const from = this.box
    const surface = this.allocate(next)
    if (before && from) this.copy(surface, before, from[0] - next[0], from[1] - next[1])
    this.release()
    this.surface = surface
    this.box = next
  }

  private allocate(box: Box): Surface {
    const surface = this.host.surface(box[2] - box[0], box[3] - box[1])
    const { ck } = this.host
    surface.getCanvas().clear(this.white ? ck.WHITE : ck.TRANSPARENT)
    return surface
  }

  private copy(surface: Surface, image: Image, x: number, y: number) {
    const { ck } = this.host
    const paint = new ck.Paint()
    paint.setBlendMode(ck.BlendMode.Src)
    surface.getCanvas().drawImage(image, x, y, paint)
    paint.delete()
  }

  /** Access the pixels for drawing. Coordinates are device pixels of the whole canvas. */
  edit(draw: (canvas: Canvas) => void) {
    if (!this.box) return
    if (!this.surface) {
      const image = this.snap
      this.surface = this.allocate(this.box)
      if (image) this.copy(this.surface, image, 0, 0)
    }
    this.snap?.delete()
    this.snap = null
    const canvas = this.surface.getCanvas()
    canvas.save()
    canvas.translate(-this.box[0], -this.box[1])
    draw(canvas)
    canvas.restore()
  }

  image(): Image | null {
    if (!this.snap && this.surface) this.snap = this.surface.makeImageSnapshot()
    return this.snap
  }

  /** Copy part of the pixels so a temporary mark can be undone. */
  patch(box: Box): Image | null {
    if (!this.box) return null
    this.image()
    const { ck } = this.host
    if (!this.surface) {
      const image = this.snap
      this.surface = this.allocate(this.box)
      if (image) this.copy(this.surface, image, 0, 0)
    }
    return this.surface.makeImageSnapshot(
      ck.LTRBiRect(box[0] - this.box[0], box[1] - this.box[1], box[2] - this.box[0], box[3] - this.box[1]),
    )
  }

  save(): RasterState {
    return { box: this.box, image: share(this.image()) }
  }

  load(state: RasterState) {
    this.release()
    this.box = state.box
    this.snap = share(state.image)
  }

  release() {
    this.snap?.delete()
    this.surface?.delete()
    this.snap = null
    this.surface = null
  }
}

export class Layer {
  name: string
  clip: string | null
  readonly maskFrom?: string
  folder: string[]
  children: Layer[] = []
  mode: string
  opacity: number
  visible: boolean
  byHand: boolean
  pixels: Raster
  mask: Raster | null = null
  /** Bumped whenever the pixels change, for thumbnails. */
  revision = 0
  content: Box | null = null

  constructor(e: LayerEvent, host: Host, full: Box) {
    this.name = e.layer
    this.clip = e.clip
    this.maskFrom = e.mask_from
    this.folder = e.folder ? e.folder.split("/") : []
    this.mode = e.mode
    this.opacity = e.opacity
    this.visible = e.visible
    this.byHand = Boolean(e.hand_id)
    this.pixels = new Raster(host, full)
  }
}

interface LayerState {
  layer: Layer
  children: Layer[]
  folder: string[]
  mode: string
  opacity: number
  visible: boolean
  revision: number
  content: Box | null
  pixels: RasterState
  mask: RasterState | null
}

export interface Checkpoint {
  cursor: number
  layers: LayerState[]
  bases: Layer[]
  cuts: Map<number, Piece[]>
  painted: Map<string, number[]>
  destination: Map<number, string>
  pens: Map<string, number>
}

interface Shape {
  path: Path
  box: Box | null
}

export class Renderer {
  readonly full: Box
  readonly width: number
  readonly height: number
  readonly events: DrawEvent[] = []
  readonly layers = new Map<string, Layer>()
  bases: Layer[] = []
  cursor = 0
  hidden = new Set<string>()
  /** Area to composite again, in device pixels. */
  dirty: Box | null
  readonly kit: MarkKit
  private blends: Blends
  private composite: Raster
  private shapes = new Map<number, Shape>()
  private cuts = new Map<number, Piece[]>()
  painted = new Map<string, number[]>()
  destination = new Map<number, string>()
  private pens = new Map<string, number>()
  private late = new Map<string, Box>()
  private opaque
  private mix: RuntimeEffect | null = null

  /** `region` limits the work to part of the canvas, for sharp close-ups. */
  constructor(
    private host: Host,
    readonly docWidth: number,
    readonly docHeight: number,
    readonly scale = 1,
    region?: Box,
  ) {
    const { ck } = host
    this.width = Math.max(1, Math.round(docWidth * scale))
    this.height = Math.max(1, Math.round(docHeight * scale))
    this.full = intersect([0, 0, this.width, this.height], region ?? [0, 0, this.width, this.height]) ?? [0, 0, 1, 1]
    this.dirty = this.full
    this.kit = new MarkKit(ck, host.tiles, 1.5 / Math.min(1, Math.max(scale, 0.25)))
    this.blends = new Blends(ck)
    this.composite = new Raster(host, this.full)
    this.composite.reserve(this.full)
    this.opaque = ck.ColorFilter.MakeMatrix([1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1])
  }

  // ---- history

  append(events: readonly DrawEvent[]) {
    this.events.push(...events)
  }

  /** Forget everything after `length`. Only events that are not drawn can be dropped. */
  truncate(length: number) {
    if (length < this.cursor) throw new Error("Rewind before truncating the history")
    this.events.length = length
    for (const i of this.shapes.keys()) if (i >= length) this.forget(i)
  }

  private forget(index: number) {
    this.shapes.get(index)?.path.delete()
    this.shapes.delete(index)
  }

  advance(end = this.events.length) {
    while (this.cursor < end) {
      this.apply(this.cursor, this.events[this.cursor])
      this.cursor += 1
    }
    return this
  }

  *stack(): Generator<Layer> {
    for (const base of this.bases) {
      yield base
      yield* base.children
    }
  }

  // ---- geometry

  /** Device-space bounds, padded for pen width, blur and antialiasing. */
  private bound(e: MarkEvent, path: Path): Box | null {
    const [l, t, r, b] = path.getBounds()
    const s = this.scale
    const pad = 2 + ((e.width ?? e.guide_width ?? 0) + 4 * this.kit.blur(e)) * s
    return intersect(this.full, [
      Math.floor(l * s - pad),
      Math.floor(t * s - pad),
      Math.ceil(r * s + pad),
      Math.ceil(b * s + pad),
    ])
  }

  private build(e: MarkEvent, pieces?: Piece[]): Path {
    if (e.width === undefined) return this.kit.geometry(e)
    if (pieces) {
      const out = new this.host.ck.PathBuilder()
      for (const piece of pieces) {
        const center = this.kit.svg(piece.path)
        const part = this.kit.stroke({ ...e, pressure: piece.pressure }, center)
        out.addPath(part)
        part.delete()
        center.delete()
      }
      return out.detachAndDelete()
    }
    const center = this.kit.svg(e.path as string)
    const path = this.kit.stroke(e, center)
    center.delete()
    return path
  }

  private shape(index: number): Shape {
    let shape = this.shapes.get(index)
    if (!shape) {
      const e = this.events[index] as MarkEvent
      const pieces = this.cuts.get(index)
      const path = this.build(e, pieces)
      // Keep the original extent so that a cut also repaints what disappears.
      let box = this.bound(e, path)
      if (pieces) {
        const whole = this.build(e)
        box = union(box, this.bound(e, whole))
        whole.delete()
      }
      shape = { path, box }
      this.shapes.set(index, shape)
    }
    return shape
  }

  // ---- drawing

  private drawMark(canvas: Canvas, layer: Layer, index: number, e: MarkEvent) {
    const { path, box } = this.shape(index)
    if (e.op === "soften") {
      this.soften(layer, box, path, e)
      return
    }
    this.stamp(canvas, e, path)
  }

  private stamp(canvas: Canvas, e: MarkEvent, path: Path) {
    const { ck } = this.host
    const paint = this.kit.paint(e)
    canvas.save()
    canvas.scale(this.scale, this.scale)
    if (e.mask && e.rect) {
      const image = coverage(ck, decodeBase64(e.mask))
      canvas.drawImageOptions(image, e.rect[0], e.rect[1], ck.FilterMode.Linear, ck.MipmapMode.None, paint)
      image.delete()
    } else {
      canvas.drawPath(path, paint)
    }
    canvas.restore()
    paint.delete()
  }

  private soften(layer: Layer, box: Box | null, path: Path, e: MarkEvent) {
    if (!box || !e.opacity || !layer.pixels.box) return
    const { ck } = this.host
    const sigma = (e.sigma ?? 1) * this.scale
    const pad = Math.ceil(4 * sigma)
    const area = intersect(layer.pixels.box, [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad])
    if (!area) return
    const original = layer.pixels.patch(area)
    if (!original) return
    const tile = this.host.surface(area[2] - area[0], area[3] - area[1])
    const filtered = new ck.Paint()
    const blur = ck.ImageFilter.MakeBlur(sigma, sigma, ck.TileMode.Clamp, null)
    filtered.setImageFilter(blur)
    tile.getCanvas().clear(ck.TRANSPARENT)
    tile.getCanvas().drawImage(original, 0, 0, filtered)
    const smooth = tile.makeImageSnapshot()
    this.mix ??= ck.RuntimeEffect.Make(
      "uniform shader a; uniform shader b; uniform float t; half4 main(float2 p) { return mix(a.eval(p), b.eval(p), half4(half(t))); }",
    )
    const inverse = 1 / this.scale
    const matrix = ck.Matrix.multiply(ck.Matrix.scaled(inverse, inverse), ck.Matrix.translated(area[0], area[1]))
    const decal = ck.TileMode.Clamp
    const linear = ck.FilterMode.Nearest
    const none = ck.MipmapMode.None
    const a = original.makeShaderOptions(decal, decal, linear, none, matrix)
    const b = smooth.makeShaderOptions(decal, decal, linear, none, matrix)
    const shader = this.mix?.makeShaderWithChildren([e.opacity], [a, b])
    if (shader) {
      const paint = this.kit.paint({ ...e, op: "paint", color: "#fff", opacity: 1, erase: false })
      paint.setShader(shader)
      paint.setBlendMode(ck.BlendMode.Src)
      layer.pixels.edit((canvas) => {
        canvas.scale(this.scale, this.scale)
        canvas.drawPath(path, paint)
      })
      paint.delete()
      shader.delete()
    }
    for (const o of [a, b, smooth, blur, filtered, tile, original]) o.delete()
  }

  private maskOf(layer: Layer): Raster {
    if (!layer.mask) {
      layer.mask = new Raster(this.host, this.full, !layer.maskFrom)
      if (layer.pixels.box) layer.mask.reserve(layer.pixels.box)
    }
    return layer.mask
  }

  private reserve(layer: Layer, box: Box) {
    layer.pixels.reserve(box)
    if (layer.mask && layer.pixels.box) layer.mask.reserve(layer.pixels.box)
  }

  private copyMask(layer: Layer, e: LayerEvent) {
    const source = this.layers.get(e.mask_from as string)
    // The mask of an empty layer exists as well. It hides everything.
    const mask = this.maskOf(layer)
    if (!source?.pixels.box) return
    this.settle(source)
    this.reserve(layer, source.pixels.box)
    const { ck } = this.host
    const others = (e.mask_exclude ?? []).map((k) => this.layers.get(k)).filter((l) => l !== undefined)
    mask.edit((canvas) => {
      for (const from of [source, ...others]) {
        this.settle(from)
        const paint = new ck.Paint()
        paint.setBlendMode(from === source ? ck.BlendMode.Src : ck.BlendMode.DstOut)
        paint.setAlphaf(Math.round(from.opacity * 255) / 255)
        this.drawLayer(canvas, from, paint)
        paint.delete()
      }
    })
  }

  /** Draw the masked pixels of one layer with the given paint. */
  private drawLayer(canvas: Canvas, layer: Layer, paint: Paint) {
    const image = layer.pixels.image()
    const box = layer.pixels.box
    if (!image || !box) return
    const mask = layer.mask?.image()
    if (!mask || !layer.mask?.box) {
      canvas.drawImage(image, box[0], box[1], paint)
      return
    }
    const { ck } = this.host
    const decal = ck.TileMode.Decal
    const at = (b: Box) => ck.Matrix.translated(b[0], b[1])
    const a = image.makeShaderOptions(decal, decal, ck.FilterMode.Nearest, ck.MipmapMode.None, at(box))
    const m = mask.makeShaderOptions(decal, decal, ck.FilterMode.Nearest, ck.MipmapMode.None, at(layer.mask.box))
    const shader = ck.Shader.MakeBlend(ck.BlendMode.DstIn, a, m)
    paint.setShader(shader)
    canvas.drawRect(ck.LTRBRect(...box), paint)
    for (const o of [shader, a, m]) o.delete()
  }

  /** Cut hidden parts of earlier strokes when a stroke in front lifts. */
  private trim(cuts: Cut[]) {
    for (const cut of cuts) {
      const index = this.pens.get(cut.back)
      if (index === undefined) continue
      const before = this.shape(index).box
      this.cuts.set(index, cut.pieces)
      this.forget(index)
      const box = union(before, this.shape(index).box)
      const name = this.destination.get(index)
      if (!box || !name) continue
      this.late.set(name, union(this.late.get(name) ?? null, box) as Box)
      this.dirty = union(this.dirty, box)
    }
  }

  /** Repaint an area of a layer after its strokes were cut, once its pixels are needed. */
  private settle(layer: Layer) {
    const box = this.late.get(layer.name)
    if (!box) return
    this.late.delete(layer.name)
    const marks = (this.painted.get(layer.name) ?? []).filter((i) => !(this.events[i] as MarkEvent).on_mask)
    const { ck } = this.host
    const softened = marks.some((i) => this.events[i].op === "soften")
    const area = softened ? layer.pixels.box : box
    if (!area) return
    const each = (draw: (canvas: Canvas) => void) =>
      layer.pixels.edit((canvas) => {
        canvas.clipRect(ck.LTRBRect(...area), ck.ClipOp.Intersect, false)
        draw(canvas)
      })
    each((canvas) => canvas.clear(ck.TRANSPARENT))
    if (!softened) {
      each((canvas) => {
        for (const i of marks) {
          const e = this.events[i] as MarkEvent
          if (intersect(this.shape(i).box, area)) this.stamp(canvas, e, this.shape(i).path)
        }
      })
    } else {
      for (const i of marks) {
        const e = this.events[i] as MarkEvent
        if (e.op === "soften") this.soften(layer, this.shape(i).box, this.shape(i).path, e)
        else each((canvas) => this.stamp(canvas, e, this.shape(i).path))
      }
    }
    layer.revision += 1
  }

  private insert(layer: Layer, below: string | null) {
    this.bases.splice(position(this.bases, layer.folder, below), 0, layer)
  }

  private apply(index: number, e: DrawEvent) {
    if (e.op === "stage") return
    if (e.op === "layer") {
      const layer = new Layer(e, this.host, this.full)
      this.layers.set(e.layer, layer)
      if (e.mask_from) this.copyMask(layer, e)
      const base = e.clip === null ? undefined : this.layers.get(e.clip)
      if (base) {
        layer.folder = base.folder
        base.children.push(layer)
      } else {
        this.insert(layer, e.below)
      }
      return
    }
    const layer = this.layers.get(e.layer)
    if (!layer) return
    if (isMark(e)) {
      const { box } = this.shape(index)
      const marks = this.painted.get(e.layer)
      if (marks) marks.push(index)
      else this.painted.set(e.layer, [index])
      this.destination.set(index, e.layer)
      if (e.pen_id) this.pens.set(e.pen_id, index)
      if (box) {
        if (this.late.has(layer.name) && (e.op === "soften" || intersect(this.late.get(layer.name) as Box, box))) this.settle(layer)
        this.reserve(layer, box)
        if (e.op === "soften") this.drawMark(null as never, layer, index, e)
        else (e.on_mask ? this.maskOf(layer) : layer.pixels).edit((canvas) => this.drawMark(canvas, layer, index, e))
        if (!e.on_mask && !e.erase) layer.content = union(layer.content, box)
        layer.revision += 1
        this.dirty = union(this.dirty, box)
      }
      if (e.trims) this.trim(e.trims)
      return
    }
    if (e.op === "merge") {
      this.mergeLayers(layer, e.source, e.trims)
    } else if (e.op === "move") {
      this.bases = this.bases.filter((l) => l !== layer)
      this.insert(layer, e.below)
    } else {
      if (e.visible !== undefined) layer.visible = e.visible
      if (e.opacity !== undefined) layer.opacity = e.opacity
      if (e.mode !== undefined) layer.mode = e.mode
    }
    this.touch(layer)
  }

  private touch(layer: Layer) {
    let box = layer.pixels.box
    for (const child of layer.children) box = union(box, child.pixels.box)
    this.dirty = union(this.dirty, box)
  }

  private mergeLayers(layer: Layer, name: string, trims?: Cut[]) {
    if (trims) this.trim(trims)
    const source = this.layers.get(name)
    if (!source) return
    this.settle(source)
    this.settle(layer)
    const above = this.bases.indexOf(source) > this.bases.indexOf(layer)
    const { ck } = this.host
    if (source.pixels.box) {
      this.reserve(layer, source.pixels.box)
      layer.pixels.edit((canvas) => {
        const paint = new ck.Paint()
        paint.setBlendMode(above ? ck.BlendMode.SrcOver : ck.BlendMode.DstOver)
        this.drawLayer(canvas, source, paint)
        paint.delete()
      })
    }
    this.bases = this.bases.filter((l) => l !== source)
    this.layers.delete(name)
    const incoming = this.painted.get(name) ?? []
    const base = this.painted.get(layer.name) ?? []
    this.painted.delete(name)
    for (const i of incoming) this.destination.set(i, layer.name)
    this.painted.set(layer.name, above ? [...base, ...incoming] : [...incoming, ...base])
    layer.content = union(layer.content, source.content)
    layer.revision += 1
    source.pixels.release()
    source.mask?.release()
  }

  // ---- compositing

  private composeLayer(canvas: Canvas, layer: Layer, dirty: Box) {
    if (!layer.visible || layer.opacity === 0 || this.hidden.has(layer.name)) return
    this.settle(layer)
    const box = intersect(layer.pixels.box, dirty)
    if (!box) return
    const { ck } = this.host
    const paint = new ck.Paint()
    this.blends.apply(paint, layer.mode)
    paint.setAlphaf(Math.round(255 * layer.opacity) / 255)
    if (layer.children.length) {
      const work = this.host.surface(box[2] - box[0], box[3] - box[1])
      const inner = work.getCanvas()
      inner.clear(ck.TRANSPARENT)
      inner.save()
      inner.translate(-box[0], -box[1])
      const base = new ck.Paint()
      base.setColorFilter(this.opaque)
      this.drawLayer(inner, layer, base)
      base.delete()
      for (const child of layer.children) this.composeLayer(inner, child, box)
      const keep = new ck.Paint()
      keep.setBlendMode(ck.BlendMode.DstIn)
      this.drawLayer(inner, layer, keep)
      keep.delete()
      inner.restore()
      const image = work.makeImageSnapshot()
      canvas.drawImage(image, box[0], box[1], paint)
      image.delete()
      work.delete()
    } else {
      this.drawLayer(canvas, layer, paint)
    }
    paint.delete()
  }

  /** Bring the flattened picture up to date and return it. The renderer owns the image. */
  picture(): Image {
    if (this.dirty) {
      const dirty = this.dirty
      const { ck } = this.host
      this.composite.edit((canvas) => {
        canvas.clipRect(ck.LTRBRect(...dirty), ck.ClipOp.Intersect, false)
        canvas.clear(ck.TRANSPARENT)
        for (const layer of this.bases) this.composeLayer(canvas, layer, dirty)
      })
      this.dirty = null
    }
    return this.composite.image() as Image
  }

  /**
   * Composite with a mark that is still being drawn, then take it away again.
   * `progress` shows the beginning of a recorded stroke.
   */
  preview(e: MarkEvent, progress = 1): { picture: Image; tip: [number, number] | null } {
    const layer = this.layers.get(e.layer)
    if (!layer) return { picture: this.picture(), tip: null }
    this.settle(layer)
    let path: Path
    let tip: [number, number] | null = null
    if (e.width !== undefined && e.path) {
      const center = this.kit.svg(e.path)
      tip = this.pointAt(center, progress)
      path = this.kit.stroke(e, center, progress)
      center.delete()
    } else {
      path = this.kit.geometry(e)
    }
    const box = this.bound(e, path)
    if (!box) {
      path.delete()
      return { picture: this.picture(), tip }
    }
    this.reserve(layer, box)
    const target = e.on_mask ? this.maskOf(layer) : layer.pixels
    const { ck } = this.host
    const original = target.patch(box)
    target.edit((canvas) => this.stamp(canvas, e, path))
    this.dirty = union(this.dirty, box)
    const picture = this.picture()
    target.edit((canvas) => {
      const paint = new ck.Paint()
      paint.setBlendMode(ck.BlendMode.Src)
      if (original) canvas.drawImage(original, box[0], box[1], paint)
      paint.delete()
    })
    this.dirty = box
    original?.delete()
    path.delete()
    return { picture, tip }
  }

  private pointAt(center: Path, progress: number): [number, number] | null {
    const iter = new this.host.ck.ContourMeasureIter(center, false, 1)
    const contour = iter.next()
    iter.delete()
    if (!contour) return null
    const p = contour.getPosTan(contour.length() * progress)
    contour.delete()
    return [p[0], p[1]]
  }

  /** Draw selected layers alone, to point out what a row of the layer list is. */
  drawAlone(canvas: Canvas, names: Iterable<string>) {
    const wanted = new Set(names)
    const paint = new this.host.ck.Paint()
    for (const layer of this.stack()) {
      if (!wanted.has(layer.name)) continue
      this.settle(layer)
      paint.setShader(null as never)
      this.drawLayer(canvas, layer, paint)
    }
    paint.delete()
  }

  /** Bytes held by layers, to notice when a drawing outgrows its scale. */
  memory(): number {
    let area = 0
    for (const layer of this.stack()) {
      const box = layer.pixels.box
      if (box) area += (box[2] - box[0]) * (box[3] - box[1]) * (layer.mask ? 2 : 1)
    }
    return area * 4
  }

  // ---- stepping back

  checkpoint(): Checkpoint {
    const layers: LayerState[] = []
    for (const layer of this.stack()) {
      this.settle(layer)
      layers.push({
        layer,
        children: [...layer.children],
        folder: layer.folder,
        mode: layer.mode,
        opacity: layer.opacity,
        visible: layer.visible,
        revision: layer.revision,
        content: layer.content,
        pixels: layer.pixels.save(),
        mask: layer.mask?.save() ?? null,
      })
    }
    const copy = <K, V>(m: Map<K, V>) => new Map(m)
    return {
      cursor: this.cursor,
      layers,
      bases: [...this.bases],
      cuts: copy(this.cuts),
      painted: new Map([...this.painted].map(([k, v]) => [k, [...v]])),
      destination: copy(this.destination),
      pens: copy(this.pens),
    }
  }

  /** Give a layer of the person another name, here and in the states along the way. No pixel changes. */
  rename(from: string, to: string, along: readonly Checkpoint[]) {
    const layers = new Set([...this.stack(), ...along.flatMap((c) => c.layers.map((s) => s.layer))])
    for (const layer of layers) {
      if (layer.name === from) layer.name = to
      if (layer.clip === from) layer.clip = to
    }
    const rekey = <T,>(map: Map<string, T>) => {
      const value = map.get(from)
      if (value === undefined) return
      map.delete(from)
      map.set(to, value)
    }
    rekey(this.layers)
    rekey(this.late)
    for (const { painted, destination } of [this, ...along]) {
      rekey(painted)
      for (const [index, name] of destination) if (name === from) destination.set(index, to)
    }
    const names = new Map([[from, to]])
    this.events.forEach((e, i) => {
      this.events[i] = relabeled(e, names)
    })
  }

  restore(saved: Checkpoint) {
    const kept = new Set(saved.layers.map((s) => s.layer))
    for (const layer of this.stack()) {
      if (kept.has(layer)) continue
      layer.pixels.release()
      layer.mask?.release()
    }
    this.layers.clear()
    for (const s of saved.layers) {
      const { layer } = s
      layer.children = [...s.children]
      layer.folder = s.folder
      layer.mode = s.mode
      layer.opacity = s.opacity
      layer.visible = s.visible
      layer.content = s.content
      // Thumbnails compare revisions, so never reuse a number for other pixels.
      layer.revision = Math.max(layer.revision, s.revision) + 1
      layer.pixels.load(s.pixels)
      if (s.mask) {
        layer.mask ??= new Raster(this.host, this.full, !layer.maskFrom)
        layer.mask.load(s.mask)
      } else {
        layer.mask?.release()
        layer.mask = null
      }
      this.layers.set(layer.name, layer)
    }
    this.bases = [...saved.bases]
    for (const [index, pieces] of this.cuts) if (saved.cuts.get(index) !== pieces) this.forget(index)
    this.cuts = new Map(saved.cuts)
    this.painted = new Map([...saved.painted].map(([k, v]) => [k, [...v]]))
    this.destination = new Map(saved.destination)
    this.pens = new Map(saved.pens)
    this.late.clear()
    this.cursor = saved.cursor
    this.dirty = this.full
  }

  static discard(saved: Checkpoint) {
    for (const s of saved.layers) {
      s.pixels.image?.delete()
      s.mask?.image?.delete()
    }
  }

  reset() {
    for (const layer of this.stack()) {
      layer.pixels.release()
      layer.mask?.release()
    }
    for (const i of [...this.shapes.keys()]) this.forget(i)
    this.layers.clear()
    this.bases = []
    this.cuts.clear()
    this.painted.clear()
    this.destination.clear()
    this.pens.clear()
    this.late.clear()
    this.cursor = 0
    this.dirty = this.full
  }

  // ---- reading pixels

  /** Shrink one layer into a small square for the layer list. */
  thumbnail(names: string[], size: number, kind: "pixels" | "mask"): ImageData | null {
    const { ck } = this.host
    const surface = this.host.surface(size, size)
    const canvas = surface.getCanvas()
    canvas.clear(ck.TRANSPARENT)
    const layers = names.map((n) => this.layers.get(n)).filter((l) => l !== undefined)
    let box: Box | null = null
    for (const l of layers) box = union(box, kind === "mask" ? (l.mask?.box ?? null) : l.content)
    box = intersect(box, this.full)
    if (box) {
      const k = Math.min(size / (box[2] - box[0]), size / (box[3] - box[1]))
      canvas.translate((size - k * (box[2] - box[0])) / 2, (size - k * (box[3] - box[1])) / 2)
      canvas.scale(k, k)
      canvas.translate(-box[0], -box[1])
      const paint = new ck.Paint()
      for (const layer of layers) {
        this.settle(layer)
        const raster = kind === "mask" ? layer.mask : layer.pixels
        const image = raster?.image()
        if (!image || !raster?.box) continue
        // Thin lines fade when reduced this much. Repeat them so they stay readable.
        const times = kind === "pixels" && layer.folder.includes("線画") ? 4 : 1
        const small = image.makeCopyWithDefaultMipmaps()
        for (let i = 0; i < times; i++) {
          canvas.drawImageOptions(small, raster.box[0], raster.box[1], ck.FilterMode.Linear, ck.MipmapMode.Linear, paint)
        }
        small.delete()
      }
      paint.delete()
    }
    const image = surface.makeImageSnapshot()
    const pixels = this.read(image)
    image.delete()
    surface.delete()
    return pixels && new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, size, size)
  }

  read(image: Image, area?: Box): Uint8ClampedArray | null {
    const { ck } = this.host
    const [l, t, r, b] = area ?? [0, 0, image.width(), image.height()]
    const data = image.readPixels(l, t, {
      width: r - l,
      height: b - t,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    })
    return data ? new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength) : null
  }

  /** Layers with visible paint near a point, from front to back. */
  layersAt(area: Box): string[] {
    const found: string[] = []
    for (const layer of [...this.stack()].reverse()) {
      if (!layer.visible || !layer.pixels.box) continue
      const box = intersect(area, layer.pixels.box)
      const image = layer.pixels.image()
      if (!box || !image) continue
      const origin = layer.pixels.box
      const data = this.read(image, [box[0] - origin[0], box[1] - origin[1], box[2] - origin[0], box[3] - origin[1]])
      if (!data) continue
      for (let i = 3; i < data.length; i += 4 * 7) {
        if (data[i] > 24) {
          found.push(layer.name)
          break
        }
      }
    }
    return found
  }

  dispose() {
    this.reset()
    this.composite.release()
    this.kit.dispose()
    this.blends.dispose()
    this.opaque.delete()
    this.mix?.delete()
  }
}
