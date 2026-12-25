/** Keeps events and the order of layers like the real canvas, without drawing anything. */

import { commonPrefix, relabeled } from "@/engine/compose"
import { type Base, stacked } from "@/engine/order"
import type { DrawEvent } from "@/engine/types"

export const loadTiles = async () => new Map()
export const portrait = { delay: 0 }
/** Time it takes to draw another version out of sight. */
export const redraw = { delay: () => 0 }

export class CanvasStage {
  live = true
  playing = false
  view = { zoom: 1, x: 0, y: 0, angle: 0, flip: false }
  renderer: { events: DrawEvent[]; cursor: number } | null = null
  private job = 0
  /** Another version is being drawn out of sight. */
  busy = 0

  constructor(
    _element: unknown,
    _kit: unknown,
    _tiles: unknown,
    private listener: { drawing(): void },
  ) {}

  private show(events: DrawEvent[]) {
    this.renderer = { events, cursor: events.length }
    this.listener.drawing()
  }

  dispose() {
    this.job++
    this.renderer = null
  }
  setMarkers() {}
  setColors() {}
  setView() {}
  setWet() {}
  fit() {}
  land() {}
  adjust(last: DrawEvent, next: DrawEvent) {
    this.show((this.renderer?.events ?? []).map((e) => (e.hand_id && e.hand_id === last.hand_id ? next : e)))
  }
  play() {}
  async open(_width: number, _height: number, events: DrawEvent[]) {
    this.renderer ??= { events: [], cursor: 0 }
    await this.rebuild(events)
  }
  /** Only the latest version is shown, as on the real canvas. */
  async rebuild(events: DrawEvent[]) {
    const job = ++this.job
    const copy = [...events]
    const delay = redraw.delay()
    this.busy++
    if (delay) await new Promise((r) => setTimeout(r, delay))
    this.busy--
    if (job !== this.job) return false
    this.show(copy)
    return true
  }
  retouch(events: DrawEvent[]) {
    const now = this.renderer?.events ?? []
    if (now.length + events.length - 2 * commonPrefix(now, events) > 600) return false
    this.show([...events])
    return true
  }
  rename(from: string, to: string) {
    this.show(this.events().map((e) => relabeled(e, new Map([[from, to]]))))
  }
  events() {
    return this.renderer?.events ?? []
  }
  append(events: DrawEvent[]) {
    this.show([...(this.renderer?.events ?? []), ...events])
  }
  remove(indices: number[]) {
    this.show((this.renderer?.events ?? []).filter((_, i) => !indices.includes(i)))
  }
  get length() {
    return this.renderer?.events.length ?? 0
  }
  get cursor() {
    return this.length
  }
  layers() {
    const events = this.renderer?.events ?? []
    return events.reduce<Base[]>(stacked, []).map(({ name, folder }) => {
      const made = events.find((e) => e.op === "layer" && e.layer === name)
      const shown = events.findLast((e) => e.op === "set" && e.layer === name && e.visible !== undefined)
      return {
        name, folder, clip: null, mode: "normal", opacity: 1, mask: null, revision: 1,
        visible: shown?.op === "set" ? shown.visible : true, byHand: Boolean(made?.hand_id),
      }
    })
  }
  async portrait() {
    await new Promise((r) => setTimeout(r, portrait.delay))
    return new Uint8Array([1])
  }
  capture() {
    return new Uint8Array([1])
  }
  layersNear() {
    return []
  }
}
