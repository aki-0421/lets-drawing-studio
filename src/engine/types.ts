/** The drawing history shared by the skill's Python tools and this app. */

export type Gradient =
  | { type: "linear"; start: [number, number]; end: [number, number]; colors: string[] }
  | { type: "radial"; center: [number, number]; radius: number; colors: string[] }

export type Ink = string | Gradient

/** Events drawn by the person carry an ID so that an agent can rebuild around them. */
interface Tagged {
  hand_id?: string
  /** Events made by one action are undone together. */
  hand_set?: string
}

export interface StageEvent extends Tagged {
  op: "stage"
  name: string
  weight: number
}

export interface LayerEvent extends Tagged {
  op: "layer"
  layer: string
  clip: string | null
  folder?: string
  mask_from?: string
  mask_exclude?: string[]
  below: string | null
  mode: string
  opacity: number
  visible: boolean
}

export interface Piece {
  path: string
  pressure: number[] | null
}

export interface Cut {
  back: string
  /** Layer of the stroke that is cut. */
  layer?: string
  pieces: Piece[]
}

/** Where a stroke ends at another one. */
export interface Contact {
  on: string
  /** Layer that lies in front there. */
  front: string
}

export interface MarkEvent extends Tagged {
  op: "paint" | "guide" | "soften"
  layer: string
  path?: string
  ellipse?: [number, number, number, number]
  rect?: [number, number, number, number]
  /** Base64 PNG of a bucket fill or an underlay, positioned at `rect`. */
  mask?: string
  width?: number
  guide_width?: number
  pressure?: number[] | null
  brush?: string
  seed?: number
  grain_scale?: number
  angle?: number
  color?: Ink
  opacity: number
  blur: number
  sigma?: number
  erase?: boolean
  on_mask?: boolean
  pen_id?: string
  motion?: { path: string; visible: [number, number] }
  priority?: "new" | "existing"
  trims?: Cut[]
  contacts?: Contact[]
}

export interface SetEvent extends Tagged {
  op: "set"
  layer: string
  visible?: boolean
  opacity?: number
  mode?: string
}

export interface MoveEvent extends Tagged {
  op: "move"
  layer: string
  below: string | null
}

export interface MergeEvent extends Tagged {
  op: "merge"
  layer: string
  source: string
  priority: string
  trims?: Cut[]
}

export type DrawEvent = StageEvent | LayerEvent | MarkEvent | SetEvent | MoveEvent | MergeEvent

export interface History {
  version: 1
  width: number
  height: number
  events: DrawEvent[]
  anchors?: Record<string, [number, number]>
  rough_id?: string | null
  ink_style?: InkStyle
}

export interface InkStyle {
  preset: string
  brushes?: Record<string, string>
  widths: Record<string, number>
}

export const isMark = (e: DrawEvent): e is MarkEvent =>
  e.op === "paint" || e.op === "guide" || e.op === "soften"

/** Left, top, right, bottom in integer device pixels. */
export type Box = [number, number, number, number]

export function union(a: Box | null, b: Box | null): Box | null {
  if (!a) return b
  if (!b) return a
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
}

export function intersect(a: Box | null, b: Box | null): Box | null {
  if (!a || !b) return null
  const l = Math.max(a[0], b[0])
  const t = Math.max(a[1], b[1])
  const r = Math.min(a[2], b[2])
  const m = Math.min(a[3], b[3])
  return l < r && t < m ? [l, t, r, m] : null
}

export const contains = (a: Box, b: Box) =>
  a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3]
