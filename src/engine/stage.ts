/** The visible canvas: view, playback of new strokes, and marks in progress. */

import type { CanvasKit, GrDirectContext, Image, Paint, Path, Surface } from "canvaskit-wasm"
import { commonPrefix } from "./compose"
import { coverage } from "./marks"
import { type Checkpoint, type Host, type Layer, Renderer } from "./renderer"
import { type Box, type DrawEvent, intersect, isMark, type MarkEvent, type SetEvent } from "./types"

export interface View {
  zoom: number
  x: number
  y: number
  /** Radians, clockwise on screen. */
  angle: number
  flip: boolean
}

export interface Marker {
  id: string
  /** Paths in document pixels. */
  paths: string[]
  active: boolean
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface StageListener {
  /** Layers, position or length of the drawing changed. */
  drawing(): void
  view(view: View): void
  /** Where the agent's pen is, in document pixels. */
  pen(tip: { x: number; y: number; layer: string } | null): void
  busy(progress: number | null): void
  lost(): void
}

const BUDGET = { gpu: 480e6, cpu: 260e6 }
const EDGE = { gpu: 2048, cpu: 1400 }
const SPACING = 260

const frame = () =>
  new Promise<void>((resolve) => {
    // Hidden windows stop animation frames. Keep working there, only slower.
    const timer = setTimeout(resolve, 60)
    requestAnimationFrame(() => {
      clearTimeout(timer)
      resolve()
    })
  })

export async function loadTiles(ck: CanvasKit, names: Iterable<string>, base = "/grain/"): Promise<Map<string, Image>> {
  const tiles = new Map<string, Image>()
  await Promise.all(
    [...new Set(names)].map(async (name) => {
      const response = await fetch(`${base}${name}.png`)
      const flat = coverage(ck, new Uint8Array(await response.arrayBuffer()))
      tiles.set(name, flat.makeCopyWithDefaultMipmaps())
      flat.delete()
    }),
  )
  return tiles
}

/** Rough drawing time in milliseconds at normal speed. */
function duration(e: DrawEvent, height: number): number {
  if (!isMark(e)) return 0
  if (e.op === "guide") return 500
  if (e.width === undefined || !e.path) return 150
  const n = e.path.match(/-?\d+(?:\.\d+)?/g)
  if (!n || n.length < 4) return 80
  let reach = 0
  for (let i = 2; i + 1 < n.length; i += 6) reach += Math.hypot(+n[i] - +n[i - 2], +n[i + 1] - +n[i - 1]) * 2.4
  const ms = 90 + 460 * Math.min(1, reach / (0.5 * height))
  return e.on_mask || e.erase ? ms * 0.6 : ms
}

export class CanvasStage {
  view: View = { zoom: 0.2, x: 0, y: 0, angle: 0, flip: false }
  docWidth = 1
  docHeight = 1
  renderer: Renderer | null = null
  /** True while the canvas follows the newest strokes. */
  live = true
  playing = false
  /** Multiplier for replays started by the person. */
  speed = 1
  animate = true
  readonly gpu: boolean

  private host: Host
  private gr: GrDirectContext | null = null
  private screen: Surface | null = null
  private detail: Renderer | null = null
  private detailKey = ""
  private saved: Checkpoint[] = []
  private wet: MarkEvent | null = null
  private markers: Marker[] = []
  private drawingMark: string | null = null
  private spotlight: string[] | null = null
  private compare: Image | null = null
  private comparing = 0
  private elapsed = 0
  private rate = 1
  private last = 0
  private request = 0
  private stale = true
  /** The requested frame only repeats the last one. */
  private echo = false
  private job = 0
  private detailJob = 0
  private seeking: number | null = null
  private idle: ReturnType<typeof setTimeout> | undefined
  private paint: Paint
  private colors = { surround: "#26282c", paper: "#ffffff" }
  private closed = false
  private observer: ResizeObserver
  private soft: { image: Image; from: Image } | null = null
  /** Whether the whole page is shown, so that a resized window shows it again. */
  private fitted = true
  private place = { left: 0, top: 0, width: 0, height: 0, window: "" }

  constructor(
    readonly element: HTMLCanvasElement,
    readonly ck: CanvasKit,
    tiles: Map<string, Image>,
    private listener: StageListener,
    preferGpu = true,
  ) {
    const handle = preferGpu ? ck.GetWebGLContext(element, { antialias: 0, preserveDrawingBuffer: 0 }) : 0
    this.gr = handle ? ck.MakeWebGLContext(handle) : null
    this.gpu = Boolean(this.gr)
    this.gr?.setResourceCacheLimitBytes(768e6)
    this.paint = new ck.Paint()
    this.host = {
      ck,
      tiles,
      surface: (w, h) => {
        const s = this.gr ? ck.MakeRenderTarget(this.gr, w, h) : ck.MakeSurface(w, h)
        if (!s) throw new Error(`Could not allocate a ${w}x${h} layer`)
        return s
      },
    }
    element.addEventListener("webglcontextlost", this.onLost)
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(element)
    this.resize()
  }

  private onLost = (e: Event) => {
    e.preventDefault()
    if (!this.closed) this.listener.lost()
  }

  dispose() {
    this.closed = true
    this.job++
    this.detailJob++
    cancelAnimationFrame(this.request)
    clearTimeout(this.idle)
    this.observer.disconnect()
    this.element.removeEventListener("webglcontextlost", this.onLost)
    this.drop()
    this.compare?.delete()
    this.soft?.image.delete()
    this.paint.delete()
    this.screen?.delete()
    this.gr?.delete()
  }

  private drop() {
    for (const c of this.saved) Renderer.discard(c)
    this.saved = []
    this.renderer?.dispose()
    this.renderer = null
    this.dropDetail()
  }

  // ---- size and view

  get size(): { width: number; height: number } {
    return { width: this.element.clientWidth || 1, height: this.element.clientHeight || 1 }
  }

  private resize() {
    const { ck, element } = this
    const ratio = window.devicePixelRatio || 1
    const width = Math.max(1, Math.round(element.clientWidth * ratio))
    const height = Math.max(1, Math.round(element.clientHeight * ratio))
    if (this.screen && element.width === width && element.height === height) return
    element.width = width
    element.height = height
    this.screen?.delete()
    this.screen = this.gr ? ck.MakeOnScreenGLSurface(this.gr, width, height, ck.ColorSpace.SRGB) : ck.MakeSWCanvasSurface(element)
    const { left, top } = element.getBoundingClientRect()
    const old = this.place
    const outer = `${window.innerWidth}x${window.innerHeight}`
    this.place = { left, top, width: element.clientWidth, height: element.clientHeight, window: outer }
    if (this.fitted && (old.window !== outer || !old.width)) this.fit()
    else if (old.width) {
      // Panels opening beside the canvas must not push the drawing away, unless
      // the whole page no longer fits or could now be shown larger.
      const dx = old.left + old.width / 2 - (left + element.clientWidth / 2)
      const dy = old.top + old.height / 2 - (top + element.clientHeight / 2)
      const { fitted } = this
      this.setView({ x: this.view.x + dx, y: this.view.y + dy })
      this.fitted = fitted
      if (fitted && (!this.whole() || this.zoomToFit() > this.view.zoom * 1.02)) this.fit()
    }
    this.invalidate()
    this.refine()
  }

  setColors(surround: string, paper: string) {
    this.colors = { surround, paper }
    this.invalidate()
  }

  setView(next: Partial<View>) {
    this.fitted = false
    this.view = { ...this.view, ...next }
    this.view.zoom = Math.min(16, Math.max(0.02, this.view.zoom))
    this.listener.view(this.view)
    this.invalidate()
    this.refine()
  }

  private zoomToFit(margin = 36): number {
    const { width, height } = this.size
    const turned = Math.abs(Math.sin(this.view.angle)) > 0.7
    const [w, h] = turned ? [this.docHeight, this.docWidth] : [this.docWidth, this.docHeight]
    return Math.min((width - margin * 2) / w, (height - margin * 2) / h)
  }

  private whole(margin = 12): boolean {
    const { width, height } = this.size
    return [[0, 0], [1, 0], [0, 1], [1, 1]].every(([x, y]) => {
      const p = this.toScreen(x * this.docWidth, y * this.docHeight)
      return p.x >= margin && p.y >= margin && p.x <= width - margin && p.y <= height - margin
    })
  }

  fit() {
    this.setView({ zoom: this.zoomToFit(), x: 0, y: 0 })
    this.fitted = true
  }

  /** Bring an area into view, for a note or a layer. */
  focus(area: Rect) {
    const { width, height } = this.size
    const zoom = Math.min(2, (width * 0.62) / area.width, (height * 0.62) / area.height)
    this.view = { ...this.view, zoom, x: 0, y: 0 }
    const p = this.toScreen(area.x + area.width / 2, area.y + area.height / 2)
    this.setView({ x: width / 2 - p.x, y: height / 2 - p.y })
  }

  zoomAt(factor: number, x: number, y: number) {
    const before = this.toDoc(x, y)
    this.view = { ...this.view, zoom: Math.min(16, Math.max(0.02, this.view.zoom * factor)) }
    const after = this.toScreen(before.x, before.y)
    this.setView({ x: this.view.x + x - after.x, y: this.view.y + y - after.y })
  }

  toScreen(x: number, y: number) {
    const { zoom, angle, flip } = this.view
    const { width, height } = this.size
    const dx = (x - this.docWidth / 2) * zoom * (flip ? -1 : 1)
    const dy = (y - this.docHeight / 2) * zoom
    const [c, s] = [Math.cos(angle), Math.sin(angle)]
    return { x: width / 2 + this.view.x + c * dx - s * dy, y: height / 2 + this.view.y + s * dx + c * dy }
  }

  /** From CSS pixels inside the element to document pixels. */
  toDoc(x: number, y: number) {
    const { zoom, angle, flip } = this.view
    const { width, height } = this.size
    const dx = x - width / 2 - this.view.x
    const dy = y - height / 2 - this.view.y
    const [c, s] = [Math.cos(angle), Math.sin(angle)]
    return {
      x: ((c * dx + s * dy) / zoom) * (flip ? -1 : 1) + this.docWidth / 2,
      y: (-s * dx + c * dy) / zoom + this.docHeight / 2,
    }
  }

  // ---- document

  private scaleFor(bytesAtFull: number): number {
    const kind = this.gpu ? "gpu" : "cpu"
    const edge = EDGE[kind] / Math.max(this.docWidth, this.docHeight)
    const memory = bytesAtFull > 0 ? Math.sqrt(BUDGET[kind] / bytesAtFull) : 1
    return Math.min(1, edge, memory)
  }

  /** Estimate layer memory from the coordinates in each path. */
  private estimate(events: readonly DrawEvent[]): number {
    const boxes = new Map<string, Box>()
    const masked = new Set<string>()
    for (const e of events) {
      if (e.op === "layer" && e.mask_from) masked.add(e.layer)
      if (!isMark(e)) continue
      let box: Box | null = null
      if (e.rect) box = [e.rect[0], e.rect[1], e.rect[0] + e.rect[2], e.rect[1] + e.rect[3]]
      else if (e.ellipse) {
        const [x, y, a, b] = e.ellipse
        box = [x - a, y - b, x + a, y + b]
      } else if (e.path) {
        const n = e.path.match(/-?\d+(?:\.\d+)?/g)
        if (n) {
          box = [Infinity, Infinity, -Infinity, -Infinity]
          for (let i = 0; i + 1 < n.length; i += 2) {
            box = [Math.min(box[0], +n[i]), Math.min(box[1], +n[i + 1]), Math.max(box[2], +n[i]), Math.max(box[3], +n[i + 1])]
          }
        }
      }
      box = intersect(box, [0, 0, this.docWidth, this.docHeight])
      const old = boxes.get(e.layer)
      if (box) boxes.set(e.layer, old ? [Math.min(old[0], box[0]), Math.min(old[1], box[1]), Math.max(old[2], box[2]), Math.max(old[3], box[3])] : box)
    }
    let bytes = 0
    for (const [name, b] of boxes) bytes += (b[2] - b[0]) * (b[3] - b[1]) * 4 * (masked.has(name) ? 2 : 1)
    return bytes
  }

  /** Show a drawing from the beginning or replace everything with another one. */
  async open(width: number, height: number, events: readonly DrawEvent[]) {
    const changed = width !== this.docWidth || height !== this.docHeight
    this.docWidth = width
    this.docHeight = height
    if (changed || !this.renderer) {
      this.drop()
      this.renderer = new Renderer(this.host, width, height, this.scaleFor(0))
      this.fit()
    }
    await this.rebuild(events)
  }

  /**
   * Prepare another version of the drawing out of sight and swap it in, so the
   * picture never flickers while an agent rewrites earlier steps.
   */
  async rebuild(events: readonly DrawEvent[], upto = events.length): Promise<boolean> {
    const job = ++this.job
    const next = new Renderer(this.host, this.docWidth, this.docHeight, this.scaleFor(this.estimate(events)))
    next.append(events)
    const saved: Checkpoint[] = []
    const long = upto > 400
    try {
      while (next.cursor < upto) {
        const until = performance.now() + 14
        while (next.cursor < upto && performance.now() < until) {
          next.advance(next.cursor + 1)
          this.keep(next, saved)
        }
        if (long) this.listener.busy(next.cursor / upto)
        await frame()
        if (job !== this.job || this.closed) {
          for (const c of saved) Renderer.discard(c)
          next.dispose()
          return false
        }
      }
    } finally {
      if (long && job === this.job) this.listener.busy(null)
    }
    this.drop()
    this.renderer = next
    this.saved = saved
    this.elapsed = 0
    this.seeking = null
    this.pace()
    this.listener.drawing()
    this.invalidate()
    this.refine()
    return true
  }

  /** Remember states along the way so that stepping back is quick. */
  private keep(r: Renderer, saved: Checkpoint[], spacing = SPACING) {
    const last = saved[saved.length - 1]?.cursor ?? 0
    if (r.cursor - last < spacing) return
    saved.push(r.checkpoint())
    if (saved.length <= 14) return
    // Thin out the densest place, but keep the latest states for undo.
    let at = 1
    for (let i = 1; i < saved.length - 3; i++) {
      if (saved[i + 1].cursor - saved[i - 1].cursor < saved[at + 1].cursor - saved[at - 1].cursor) at = i
    }
    Renderer.discard(saved.splice(at, 1)[0])
  }

  /** Add strokes at the end. An agent's strokes are drawn out, the person's are already visible. */
  append(events: readonly DrawEvent[], instant = false) {
    const r = this.renderer
    if (!r || !events.length) return
    const caught = r.cursor === r.events.length
    if (instant && caught && this.live) {
      this.keep(r, this.saved, 8)
      r.append(events)
      r.advance()
    } else if (instant) {
      // Put finished marks before strokes that are still waiting to be shown.
      const waiting = r.events.slice(r.cursor)
      r.truncate(r.cursor)
      r.append(events)
      if (this.live) r.advance()
      r.append(waiting)
    } else {
      r.append(events)
    }
    if (this.detail) {
      this.detail.truncate(this.detail.cursor)
      this.detail.append(r.events.slice(this.detail.cursor, r.cursor))
      this.detail.advance()
    }
    this.pace()
    this.listener.drawing()
    this.invalidate()
  }

  /** Change the end of the drawing at once. Returns false when that would take too long. */
  retouch(events: readonly DrawEvent[]): boolean {
    const r = this.renderer
    if (!r || !this.live || r.cursor < r.events.length) return false
    const same = commonPrefix(r.events, events)
    if (r.events.length + events.length - same * 2 > 600) return false
    if (same < r.cursor) {
      this.rewind(same)
      r.advance(same)
    }
    r.truncate(same)
    r.append(events.slice(same))
    r.advance()
    this.elapsed = 0
    this.dropDetail()
    this.listener.drawing()
    this.invalidate()
    this.refine()
    return true
  }

  /** Give a layer of the person another name. The picture stays as it is. */
  rename(from: string, to: string) {
    this.renderer?.rename(from, to, this.saved)
    this.detail?.rename(from, to, [])
    if (this.spotlight) this.spotlight = this.spotlight.map((name) => (name === from ? to : name))
    // A close-up in the making still has the name before.
    this.detailJob++
    this.listener.drawing()
    this.refine()
  }

  /** Take events out again. Used by undo, usually at the very end. */
  remove(indices: number[]) {
    const r = this.renderer
    const gone = new Set(indices.filter((i) => i >= 0 && i < (r?.events.length ?? 0)))
    if (!r || !gone.size) return
    const first = Math.min(...gone)
    const rest = r.events.slice(first).filter((_, i) => !gone.has(first + i))
    const at = r.cursor
    const shown = [...gone].filter((i) => i < at).length
    if (at > first) {
      this.rewind(first)
      r.advance(first)
    }
    r.truncate(first)
    r.append(rest)
    if (at > first) r.advance(at - shown)
    if (this.seeking !== null) this.seeking = Math.min(this.seeking, r.events.length)
    this.elapsed = 0
    this.dropDetail()
    this.listener.drawing()
    this.invalidate()
    this.refine()
  }

  private rewind(index: number) {
    const r = this.renderer
    if (!r) return
    while (this.saved.length && this.saved[this.saved.length - 1].cursor > index) Renderer.discard(this.saved.pop() as Checkpoint)
    const from = this.saved[this.saved.length - 1]
    if (from) r.restore(from)
    else r.reset()
  }

  // ---- time

  get length() {
    return this.renderer?.events.length ?? 0
  }

  get cursor() {
    return this.renderer?.cursor ?? 0
  }

  private pace() {
    const r = this.renderer
    if (!r) return
    let ms = 0
    for (let i = r.cursor; i < r.events.length; i++) ms += duration(r.events[i], this.docHeight)
    this.rate = Math.min(90, Math.max(1, ms / 20000))
  }

  /** Jump to a point in the drawing's history. */
  seek(index: number) {
    this.live = false
    this.playing = false
    this.seeking = Math.max(0, Math.min(this.length, index))
    this.elapsed = 0
    this.listener.pen(null)
    this.invalidate()
  }

  play(speed = this.speed) {
    this.speed = speed
    if (this.cursor >= this.length) this.seek(0)
    this.live = false
    this.playing = true
    this.invalidate()
  }

  pause() {
    this.playing = false
    this.listener.pen(null)
    this.listener.drawing()
  }

  /**
   * Be at the newest state at once, before the person changes something. An edit
   * made anywhere else would end up in the middle of the history.
   */
  land() {
    const r = this.renderer
    if (!r || (this.live && this.seeking === null)) return
    this.live = true
    this.playing = false
    this.seeking = null
    this.elapsed = 0
    const last = this.saved[this.saved.length - 1]
    if (last && last.cursor > r.cursor) r.restore(last)
    r.advance()
    this.dropDetail()
    this.listener.pen(null)
    this.listener.drawing()
    this.invalidate()
    this.refine()
  }

  /** Return to the newest state and follow the agent again. */
  follow() {
    this.seek(this.length)
    this.live = true
    this.invalidate()
  }

  /** Show everything that is waiting without drawing it out. */
  catchUp() {
    if (!this.live) return
    this.seeking = this.length
    this.elapsed = 0
    this.invalidate()
  }

  private step(now: number): { picture: Image; tip: [number, number] | null; mark: MarkEvent | null } | null {
    const r = this.renderer
    if (!r) return null
    const deadline = performance.now() + 11
    if (this.seeking !== null) {
      if (r.cursor > this.seeking) {
        const from = this.saved.filter((c) => c.cursor <= (this.seeking as number)).pop()
        if (from) r.restore(from)
        else r.reset()
      }
      while (r.cursor < this.seeking && performance.now() < deadline + 8) {
        r.advance(r.cursor + 1)
        this.keep(r, this.saved)
      }
      if (r.cursor === this.seeking) this.seeking = null
      this.listener.drawing()
      return { picture: r.picture(), tip: null, mark: null }
    }
    const running = this.wet === null && (this.playing || this.live) && r.cursor < r.events.length
    if (!running) {
      if (this.playing) this.pause()
      return null
    }
    const rate = this.playing ? this.speed : this.animate ? this.rate : Number.POSITIVE_INFINITY
    let budget = Math.min(60, now - this.last) * rate
    let moved = false
    while (r.cursor < r.events.length && performance.now() < deadline) {
      const e = r.events[r.cursor]
      const need = duration(e, this.docHeight) - this.elapsed
      if (budget < need) break
      budget -= Math.max(0, need)
      this.elapsed = 0
      r.advance(r.cursor + 1)
      this.keep(r, this.saved)
      moved = true
    }
    if (moved) this.listener.drawing()
    const e = r.events[r.cursor]
    if (!e) {
      // A replay that reached the end shows the newest state again.
      if (this.playing) {
        this.playing = false
        this.live = true
      }
      this.listener.pen(null)
      return { picture: r.picture(), tip: null, mark: null }
    }
    this.elapsed += Math.min(budget, duration(e, this.docHeight))
    if (!isMark(e) || e.op === "soften" || e.width === undefined) return { picture: r.picture(), tip: null, mark: null }
    const t = Math.min(1, this.elapsed / Math.max(1, duration(e, this.docHeight)))
    // Pens start and end slowly. The full sweep shows before its ends are cut.
    const eased = t * t * (3 - 2 * t)
    const mark = e.motion ? { ...e, path: e.motion.path } : e
    return { ...r.preview(mark, Math.max(0.02, eased)), mark }
  }

  // ---- overlays

  /** Show a stroke while the person draws it. */
  setWet(mark: MarkEvent | null) {
    this.wet = mark
    this.invalidate()
  }

  setMarkers(markers: Marker[], drawing: string | null) {
    this.markers = markers
    this.drawingMark = drawing
    this.invalidate()
  }

  setSpotlight(names: string[] | null) {
    this.spotlight = names
    this.invalidate()
  }

  /** Temporarily show another version of the picture. */
  async setCompare(events: readonly DrawEvent[] | null) {
    const mine = ++this.comparing
    const old = this.compare
    this.compare = null
    old?.delete()
    this.invalidate()
    if (!events) return
    const picture = await this.pictureOf(events)
    if (!picture) return
    // The button may have been released while the picture was drawn.
    if (mine !== this.comparing || this.closed) {
      picture.delete()
      return
    }
    this.compare = picture
    this.invalidate()
  }

  /** Change how a layer is shown in its latest event, while a slider moves. */
  adjust(last: DrawEvent, next: SetEvent) {
    for (const r of [this.renderer, this.detail]) {
      if (!r) continue
      const at = r.events.findLastIndex((e) => e === last || (e.hand_id !== undefined && e.hand_id === last.hand_id))
      if (at < 0) continue
      r.events[at] = next
      const layer = at < r.cursor ? r.layers.get(next.layer) : undefined
      if (!layer) continue
      if (next.visible !== undefined) layer.visible = next.visible
      if (next.opacity !== undefined) layer.opacity = next.opacity
      if (next.mode !== undefined) layer.mode = next.mode
      r.dirty = r.full
    }
    this.invalidate()
  }

  /** Draw a whole history out of sight. Null when the canvas was closed meanwhile. */
  private async pictureOf(events: readonly DrawEvent[]): Promise<Image | null> {
    const r = new Renderer(this.host, this.docWidth, this.docHeight, Math.min(0.5, this.scaleFor(this.estimate(events))))
    r.append(events)
    while (r.cursor < r.events.length) {
      const until = performance.now() + 14
      while (r.cursor < r.events.length && performance.now() < until) r.advance(r.cursor + 1)
      await frame()
      if (this.closed) {
        r.dispose()
        return null
      }
    }
    const image = r.picture().makeCopyWithDefaultMipmaps()
    r.dispose()
    return image
  }

  /** The finished picture, whatever point of the drawing is on screen. */
  async portrait(edge: number): Promise<Uint8Array | null> {
    const r = this.renderer
    if (!r) return null
    if (r.cursor >= r.events.length) return this.capture(null, edge)
    const whole = await this.pictureOf(r.events)
    if (!whole) return null
    const bytes = this.capture(null, edge, false, whole)
    whole.delete()
    return bytes
  }

  // ---- close-ups

  private dropDetail() {
    this.detail?.dispose()
    this.detail = null
    this.detailKey = ""
    this.detailJob++
  }

  /** Once the view rests, render the visible part at screen resolution. */
  private refine() {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => void this.sharpen(), 260)
  }

  private async sharpen() {
    const r = this.renderer
    if (!r || this.closed || !this.live || r.cursor < r.events.length) return
    const ratio = window.devicePixelRatio || 1
    const wanted = Math.min(2, this.view.zoom * ratio)
    if (wanted < r.scale * 1.25) {
      if (this.detail) {
        this.dropDetail()
        this.invalidate()
      }
      return
    }
    const scale = Math.max(1, wanted) === 1 && wanted > 0.75 ? 1 : wanted
    const { width, height } = this.size
    const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => this.toDoc(x, y))
    const xs = corners.map((p) => p.x * scale)
    const ys = corners.map((p) => p.y * scale)
    const region = intersect(
      [Math.floor(Math.min(...xs)) - 8, Math.floor(Math.min(...ys)) - 8, Math.ceil(Math.max(...xs)) + 8, Math.ceil(Math.max(...ys)) + 8],
      [0, 0, Math.round(this.docWidth * scale), Math.round(this.docHeight * scale)],
    )
    if (!region) return
    const key = `${scale.toFixed(4)}:${region.join(",")}`
    if (key === this.detailKey && this.detail) {
      if (this.detail.cursor === r.cursor) return
      if (r.cursor - this.detail.cursor < 40) {
        // A few strokes were drawn out since. Add them to the same close-up.
        this.detail.append(r.events.slice(this.detail.events.length, r.cursor))
        this.detail.advance()
        this.invalidate()
        return
      }
    }
    let bytes = 0
    const k = scale / r.scale
    for (const layer of r.stack()) {
      const b = layer.pixels.box
      const cut = b && intersect([b[0] * k, b[1] * k, b[2] * k, b[3] * k], region)
      if (cut) bytes += (cut[2] - cut[0]) * (cut[3] - cut[1]) * 4 * (layer.mask ? 2 : 1)
    }
    if (bytes > BUDGET[this.gpu ? "gpu" : "cpu"]) return
    const job = ++this.detailJob
    const next = new Renderer(this.host, this.docWidth, this.docHeight, scale, region)
    while (true) {
      const main = this.renderer
      if (!main) break
      if (next.events.length < main.cursor) next.append(main.events.slice(next.events.length, main.cursor))
      if (next.cursor === next.events.length) break
      const until = performance.now() + 9
      while (next.cursor < next.events.length && performance.now() < until) next.advance(next.cursor + 1)
      await frame()
      if (job !== this.detailJob || this.closed || main !== this.renderer) {
        next.dispose()
        return
      }
    }
    this.detail?.dispose()
    this.detail = next
    this.detailKey = key
    this.invalidate()
  }

  // ---- screen

  invalidate() {
    this.stale = true
    this.echo = false
    if (!this.request && !this.closed) this.request = requestAnimationFrame(this.tick)
  }

  private tick = (now: number) => {
    this.request = 0
    if (this.closed) return
    let shown: ReturnType<CanvasStage["step"]> = null
    let drawn = false
    try {
      shown = this.step(now)
      this.last = now
      drawn = this.stale || shown !== null
      if (drawn) this.draw(shown)
    } catch (error) {
      console.error(error)
      this.listener.lost()
      return
    }
    const { echo } = this
    this.stale = false
    const r = this.renderer
    const busy = r && (this.seeking !== null || (this.wet === null && (this.playing || this.live) && r.cursor < r.events.length))
    if (busy) this.request = requestAnimationFrame(this.tick)
    else if (shown && this.detail?.cursor !== r?.cursor) this.refine()
    if (busy || echo || !drawn) return
    // Once the picture rests, draw it again. Moving pictures are reduced less smoothly, and
    // WebKitGTK may show a canvas one frame late, which would hide the newest change.
    this.invalidate()
    this.echo = true
  }

  private draw(shown: ReturnType<CanvasStage["step"]>) {
    const { ck, screen, renderer: r } = this
    if (!screen) return
    const canvas = screen.getCanvas()
    canvas.clear(ck.parseColorString(this.colors.surround))
    if (!r) {
      screen.flush()
      return
    }
    const ratio = window.devicePixelRatio || 1
    const { zoom, angle, flip } = this.view
    const { width, height } = this.size
    canvas.save()
    canvas.scale(ratio, ratio)
    canvas.translate(width / 2 + this.view.x, height / 2 + this.view.y)
    canvas.rotate((angle * 180) / Math.PI, 0, 0)
    canvas.scale(zoom * (flip ? -1 : 1), zoom)
    canvas.translate(-this.docWidth / 2, -this.docHeight / 2)
    const page = ck.XYWHRect(0, 0, this.docWidth, this.docHeight)
    this.paint.setColor(ck.parseColorString(this.colors.paper))
    canvas.drawRect(page, this.paint)

    let picture: Image
    let tip: [number, number] | null = null
    if (this.compare) picture = this.compare
    else if (this.wet) picture = r.preview(this.wet).picture
    else {
      picture = shown?.picture ?? r.picture()
      tip = shown?.tip ?? null
    }
    if (tip && shown?.mark) this.listener.pen({ x: tip[0], y: tip[1], layer: shown.mark.layer })
    const white = ck.WHITE
    this.paint.setColor(white)
    const whole = ck.XYWHRect(0, 0, picture.width(), picture.height())
    // Strong reduction needs mipmaps. Reuse them while the picture stands still.
    const reduced = (zoom * ratio) / r.scale
    if (reduced < 0.6 && !shown && !this.wet) {
      if (this.soft?.from !== picture) {
        this.soft?.image.delete()
        this.soft = { image: picture.makeCopyWithDefaultMipmaps(), from: picture }
      }
      canvas.drawImageRectOptions(this.soft.image, whole, page, ck.FilterMode.Linear, ck.MipmapMode.Linear, this.paint)
    } else {
      canvas.drawImageRectOptions(picture, whole, page, zoom * ratio > r.scale * 3 ? ck.FilterMode.Nearest : ck.FilterMode.Linear, ck.MipmapMode.None, this.paint)
    }
    const d = this.detail
    if (d && !this.compare && this.live && !tip && d.cursor === r.cursor) {
      const sharp = this.wet ? d.preview(this.wet).picture : d.picture()
      const [l, t, right, bottom] = d.full
      const k = 1 / d.scale
      // The coarse picture shows through where the close-up is transparent.
      this.paint.setColor(ck.parseColorString(this.colors.paper))
      canvas.drawRect(ck.LTRBRect(l * k, t * k, right * k, bottom * k), this.paint)
      this.paint.setColor(white)
      canvas.drawImageRectOptions(sharp, ck.XYWHRect(0, 0, right - l, bottom - t), ck.LTRBRect(l * k, t * k, right * k, bottom * k), ck.FilterMode.Linear, ck.MipmapMode.None, this.paint)
    }
    if (this.spotlight && !this.compare) {
      this.paint.setColor(ck.Color4f(1, 1, 1, 0.82))
      canvas.drawRect(page, this.paint)
      canvas.save()
      canvas.scale(1 / r.scale, 1 / r.scale)
      r.drawAlone(canvas, this.spotlight)
      canvas.restore()
    }
    this.drawMarkers(canvas)
    canvas.restore()
    screen.flush()
  }

  private drawMarkers(canvas: ReturnType<Surface["getCanvas"]>, factor = 1) {
    const { ck } = this
    const rows = this.markers.flatMap((m) => m.paths.map((p) => [p, m.active] as const))
    if (this.drawingMark) rows.push([this.drawingMark, true])
    if (!rows.length) return
    const pen = new ck.Paint()
    pen.setAntiAlias(true)
    pen.setStyle(ck.PaintStyle.Stroke)
    pen.setStrokeCap(ck.StrokeCap.Round)
    pen.setStrokeJoin(ck.StrokeJoin.Round)
    const width = (factor === 1 ? 3.2 / this.view.zoom : factor) * 1
    for (const [data, active] of rows) {
      const path: Path | null = ck.Path.MakeFromSVGString(data)
      if (!path) continue
      pen.setStrokeWidth(width * 1.9)
      pen.setColor(ck.Color4f(1, 1, 1, active ? 0.85 : 0.5))
      canvas.drawPath(path, pen)
      pen.setStrokeWidth(width)
      pen.setColor(ck.Color4f(0.89, 0.2, 0.16, active ? 1 : 0.65))
      canvas.drawPath(path, pen)
      path.delete()
    }
    pen.delete()
  }

  // ---- reading

  events(): readonly DrawEvent[] {
    return this.renderer?.events ?? []
  }

  layers(): Layer[] {
    return this.renderer ? [...this.renderer.stack()] : []
  }

  /** Encode part of the picture, optionally with the red pen on top. */
  capture(area: Rect | null, edge: number, withMarkers = false, source?: Image): Uint8Array | null {
    const r = this.renderer
    if (!r) return null
    const { ck } = this
    const from = area ?? { x: 0, y: 0, width: this.docWidth, height: this.docHeight }
    const k = Math.min(edge / Math.max(from.width, from.height), 4)
    const surface = this.host.surface(Math.max(1, Math.round(from.width * k)), Math.max(1, Math.round(from.height * k)))
    const canvas = surface.getCanvas()
    canvas.clear(ck.WHITE)
    canvas.scale(k, k)
    canvas.translate(-from.x, -from.y)
    const picture = source ?? r.picture()
    const smooth = picture.makeCopyWithDefaultMipmaps()
    // The paint of the screen may still be translucent from pointing out a layer.
    const paint = new ck.Paint()
    canvas.drawImageRectOptions(
      smooth, ck.XYWHRect(0, 0, picture.width(), picture.height()), ck.XYWHRect(0, 0, this.docWidth, this.docHeight),
      ck.FilterMode.Linear, ck.MipmapMode.Linear, paint,
    )
    paint.delete()
    smooth.delete()
    if (withMarkers) this.drawMarkers(canvas, Math.max(2, 4 / k))
    const image = surface.makeImageSnapshot()
    const bytes = image.encodeToBytes()
    image.delete()
    surface.delete()
    return bytes
  }

  /** Color of the flattened picture over the paper. */
  pick(x: number, y: number): string | null {
    const r = this.renderer
    if (!r) return null
    const px = Math.floor(x * r.scale)
    const py = Math.floor(y * r.scale)
    if (px < 0 || py < 0 || px >= r.width || py >= r.height) return null
    const data = r.read(r.picture(), [px, py, px + 1, py + 1])
    if (!data) return null
    const a = data[3] / 255
    return `#${[0, 1, 2].map((k) => Math.round(data[k] * a + 255 * (1 - a)).toString(16).padStart(2, "0")).join("")}`
  }

  layersNear(area: Rect): string[] {
    const r = this.renderer
    if (!r) return []
    const s = r.scale
    return r.layersAt([Math.floor(area.x * s), Math.floor(area.y * s), Math.ceil((area.x + area.width) * s), Math.ceil((area.y + area.height) * s)])
  }
}
