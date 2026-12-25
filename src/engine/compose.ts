/**
 * Keep the person's strokes when an agent rebuilds the drawing.
 * engine/hand.py follows the same rules for exported files.
 */

import { type Base, placed, stacked, tears } from "./order"
import type { DrawEvent, LayerEvent } from "./types"

export const HAND_FOLDER = "手描き"

const fallback = (name: string): LayerEvent => ({
  op: "layer",
  layer: name,
  clip: null,
  folder: HAND_FOLDER,
  below: null,
  mode: "normal",
  opacity: 1,
  visible: true,
  hand_id: `fallback:${name}`,
})

/**
 * Leave out what the person has taken back since the agent saw it. A layer stays
 * as long as something else in the record needs it.
 */
export function strip(events: readonly DrawEvent[], gone: ReadonlySet<string>): readonly DrawEvent[] {
  const away = (e: DrawEvent) => e.hand_id !== undefined && gone.has(e.hand_id)
  if (!events.some(away)) return events
  const needed = new Set<string | null | undefined>()
  for (const e of events) {
    if (away(e)) continue
    if (e.op === "layer") for (const name of [e.clip, e.below, e.mask_from, ...(e.mask_exclude ?? [])]) needed.add(name)
    else if (e.op !== "stage") needed.add(e.layer)
    if ("contacts" in e) for (const { front } of e.contacts ?? []) needed.add(front)
    if (e.op === "move") needed.add(e.below)
    if (e.op === "merge") needed.add(e.source)
  }
  const pens = new Set(events.flatMap((e) => (away(e) && "pen_id" in e ? [e.pen_id] : [])))
  return events
    .filter((e) => !away(e) || (e.op === "layer" && needed.has(e.layer)))
    .map((e) => ("trims" in e && e.trims?.some((c) => pens.has(c.back)) ? { ...e, trims: e.trims.filter((c) => !pens.has(c.back)) } : e))
}

/**
 * Bring a record of the agent up to date with what the person did since the agent
 * saw the page. What they took back stays away, and layers keep their new names.
 */
export function upToDate(events: readonly DrawEvent[], hand: readonly DrawEvent[], gone: ReadonlySet<string>): readonly DrawEvent[] {
  const left = strip(events, gone)
  const mine = new Map(hand.map((e) => [e.hand_id, e.op === "layer" ? e.layer : undefined]))
  const taken = new Set(left.map((e) => (e.op === "layer" ? e.layer : undefined)))
  const names = new Map<string, string>()
  for (const e of left) {
    const name = e.op === "layer" && e.hand_id ? mine.get(e.hand_id) : undefined
    if (e.op === "layer" && name !== undefined && !taken.has(name)) names.set(e.layer, name)
  }
  return names.size ? left.map((e) => relabeled(e, names)) : left
}

/** The event with the new names of layers, wherever it mentions one. */
export function relabeled(e: DrawEvent, names: ReadonlyMap<string, string>): DrawEvent {
  let changed = false
  const now = <T>(name: T) => {
    const next = typeof name === "string" ? names.get(name) : undefined
    if (next === undefined) return name
    changed = true
    return next
  }
  const next = { ...e } as Record<string, unknown>
  for (const key of ["layer", "clip", "below", "mask_from", "source"]) if (key in next) next[key] = now(next[key])
  if ("mask_exclude" in e) next.mask_exclude = e.mask_exclude?.map(now)
  if ("trims" in e) next.trims = e.trims?.map((c) => (c.layer === undefined ? c : { ...c, layer: now(c.layer) }))
  if ("contacts" in e) next.contacts = e.contacts?.map((c) => ({ ...c, front: now(c.front) }))
  return changed ? (next as unknown as DrawEvent) : e
}

export function merge(agent: readonly DrawEvent[], hand: readonly DrawEvent[]): DrawEvent[] {
  const have = new Map(agent.flatMap((e) => (e.hand_id ? [[e.hand_id, e] as const] : [])))
  const result = [...agent]
  /** Layer name to its clipping base. */
  const layers = new Map<string, string | null>()
  const merged = new Map<string, string>()
  let order: Base[] = []
  for (const e of agent) {
    order = stacked(order, e)
    if (e.op === "layer") layers.set(e.layer, e.clip)
    if (e.op !== "merge") continue
    merged.set(e.source, e.layer)
    layers.delete(e.source)
  }
  const current = (name: string) => {
    let at = name
    for (let next = merged.get(at); next !== undefined; next = merged.get(at)) at = next
    return at
  }
  /** Only base layers can hold clipped layers or anchor the stacking order. */
  const base = (name: string | null) => {
    const at = name === null ? null : current(name)
    return at !== null && layers.get(at) === null ? at : null
  }
  for (const e of hand) {
    const theirs = have.get(e.hand_id ?? "")
    if (theirs) {
      // The new name of the layer was not free, so the agent's record still has the one before.
      if (e.op === "layer" && theirs.op === "layer" && theirs.layer !== e.layer) merged.set(e.layer, theirs.layer)
      continue
    }
    if (e.op === "stage" || e.op === "merge") {
      result.push(e)
      continue
    }
    let name = current(e.layer)
    if (e.op === "layer") {
      if (layers.has(name)) continue
      const clip = base(e.clip)
      let below = base(e.below)
      if (clip === null) {
        const item = { name, folder: e.folder ? e.folder.split("/") : [] }
        // The agent may have sorted its layers into other folders since.
        if (below !== null && tears(placed(order, item, below)) > tears(order)) below = null
        order = placed(order, item, below)
      }
      result.push({ ...e, layer: name, clip, below })
      layers.set(name, clip)
      continue
    }
    if (!layers.has(name)) {
      if (e.op !== "paint" || e.on_mask || e.erase) continue
      name = HAND_FOLDER
      if (!layers.has(name)) {
        result.push(fallback(name))
        layers.set(name, null)
        order = placed(order, { name, folder: [HAND_FOLDER] }, null)
      }
    }
    if (e.op === "move") {
      const item = order.find((b) => b.name === name)
      if (!item) continue
      const below = base(e.below)
      const next = placed(order.filter((b) => b !== item), item, below)
      if (tears(next) > tears(order)) continue
      order = next
      result.push({ ...e, layer: name, below })
      continue
    }
    result.push({ ...e, layer: name })
  }
  return result
}

/** Tell the person's own strokes from what the agent drew before them, in a record that holds both. */
export function apart(events: readonly DrawEvent[]): { agent: DrawEvent[]; hand: DrawEvent[] } {
  return { agent: events.slice(0, 1 + events.findLastIndex((e) => !e.hand_id)), hand: events.filter((e) => e.hand_id) }
}

/**
 * Take layers of the person out of the record for good. What had been placed
 * below one of them goes below the layer that was above it at that moment.
 */
export function without(agent: readonly DrawEvent[], hand: readonly DrawEvent[], gone: ReadonlySet<string>): DrawEvent[] {
  const anchors = new Map<string, string | null>()
  let order: Base[] = []
  for (const e of merge(agent, hand)) {
    if (e.hand_id && (e.op === "layer" || e.op === "move") && e.below !== null && gone.has(e.below)) {
      const above = order.slice(1 + order.findIndex((b) => b.name === e.below))
      anchors.set(e.hand_id, above.find((b) => b.name !== e.layer && !gone.has(b.name))?.name ?? null)
    }
    order = stacked(order, e)
  }
  return hand
    .filter((e) => !("layer" in e) || !gone.has(e.layer))
    .map((e) => ("below" in e && e.below !== null && gone.has(e.below) ? { ...e, below: anchors.get(e.hand_id ?? "") ?? null } : e))
}

/** Compare histories by content. Agents write a new file every time. */
export function commonPrefix(a: readonly DrawEvent[], b: readonly DrawEvent[]): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (!sameEvent(a[i], b[i])) return i
  return n
}

export function sameEvent(a: DrawEvent, b: DrawEvent): boolean {
  if (a === b) return true
  if (a.op !== b.op) return false
  return JSON.stringify(a) === JSON.stringify(b)
}
