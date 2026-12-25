/** How base layers are stacked. engine/hand.py follows the same rules. */

import type { DrawEvent } from "./types"

export interface Base {
  name: string
  folder: string[]
}

const paths = (folder: string[]) => folder.map((_, i) => folder.slice(0, i + 1).join("/"))

/** How often a folder starts again after it had ended. Zero when all are whole. */
export function tears(order: Pick<Base, "folder">[]): number {
  const seen = new Set<string>()
  let open: string[] = []
  let count = 0
  for (const { folder } of order) {
    const now = paths(folder)
    for (const path of now) {
      if (!open.includes(path) && seen.has(path)) count++
      seen.add(path)
    }
    open = now
  }
  return count
}

/** Where a layer goes: right below its anchor, otherwise to the end of its folder. */
export function position(order: readonly Base[], folder: string[], below: string | null): number {
  const anchor = below === null ? -1 : order.findIndex((b) => b.name === below)
  if (anchor >= 0) return anchor
  // Keep a folder together even if the artist returns to it later.
  for (let depth = folder.length; depth > 0; depth--) {
    const last = order.findLastIndex((b) => folder.slice(0, depth).every((f, i) => b.folder[i] === f))
    if (last >= 0) return last + 1
  }
  return order.length
}

export function placed<T extends Base>(order: readonly T[], item: T, below: string | null): T[] {
  const at = position(order, item.folder, below)
  return [...order.slice(0, at), item, ...order.slice(at)]
}

/** The stack after one more event. */
export function stacked(order: Base[], e: DrawEvent): Base[] {
  if (e.op === "layer" && e.clip === null) return placed(order, { name: e.layer, folder: e.folder ? e.folder.split("/") : [] }, e.below)
  if (e.op === "merge") return order.filter((b) => b.name !== e.source)
  const item = e.op === "move" && order.find((b) => b.name === e.layer)
  return item ? placed(order.filter((b) => b !== item), item, e.below) : order
}
