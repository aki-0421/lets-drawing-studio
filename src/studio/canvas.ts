/** Connects the drawing engine with the interface: layers, tools, and undo. */

import type { CanvasKit, Image } from "canvaskit-wasm"
import { create } from "zustand"
import { BRUSHES, DEFAULT_INK, tip } from "@/engine/brushes"
import { loadCanvasKit } from "@/engine/canvaskit"
import { commonPrefix, HAND_FOLDER, merge, relabeled, sameEvent, upToDate, without } from "@/engine/compose"
import { flood, regionMask } from "@/engine/fill"
import { tears } from "@/engine/order"
import type { Layer } from "@/engine/renderer"
import { CanvasStage, loadTiles, type Rect, type View } from "@/engine/stage"
import { type PenPoint, strokeFrom } from "@/engine/stroke"
import type { DrawEvent, History, LayerEvent, MarkEvent } from "@/engine/types"

export type ToolId = "hand" | "pen" | "eraser" | "fill" | "picker" | "note"

export interface LayerRow {
  name: string
  folder: string[]
  clip: string | null
  mode: string
  opacity: number
  visible: boolean
  byHand: boolean
  mask: boolean
  revision: number
}

export interface CanvasState {
  ready: boolean
  error: string | null
  width: number
  height: number
  /** From the bottom of the stack to the top. */
  rows: LayerRow[]
  cursor: number
  length: number
  live: boolean
  playing: boolean
  speed: number
  stages: { at: number; name: string }[]
  stage: string
  view: View
  busy: number | null
  tool: ToolId
  brush: string
  eraser: string
  size: Record<"pen" | "eraser", number>
  opacity: number
  steady: number
  gap: number
  color: string
  recent: string[]
  active: string | null
  canUndo: boolean
  canRedo: boolean
  /** A pen with real pressure has been used. */
  pen: boolean
}

export const useCanvas = create<CanvasState>(() => ({
  ready: false,
  error: null,
  width: 0,
  height: 0,
  rows: [],
  cursor: 0,
  length: 0,
  live: true,
  playing: false,
  speed: 4,
  stages: [],
  stage: "",
  view: { zoom: 1, x: 0, y: 0, angle: 0, flip: false },
  busy: null,
  tool: "hand",
  brush: DEFAULT_INK,
  eraser: "round",
  size: { pen: 8, eraser: 40 },
  opacity: 1,
  steady: 8,
  gap: 6,
  color: "#2b2230",
  recent: ["#2b2230", "#ffffff", "#ffe4dc", "#e9939c", "#f3cf72", "#7fb2d9"],
  active: null,
  canUndo: false,
  canRedo: false,
  pen: false,
}))

const set = useCanvas.setState
const get = useCanvas.getState

let kit: { ck: CanvasKit; tiles: Map<string, Image> } | null = null
let stage: CanvasStage | null = null
let doc = { width: 2400, height: 3200 }
let agent: DrawEvent[] = []
let head: Partial<History> = {}
let hand: DrawEvent[] = []
/** Renaming and deleting change the record itself. They are undone by returning to the record before. */
interface Rewrite {
  before: DrawEvent[]
  after: DrawEvent[]
}
let rewrites: Rewrite[] = []
let undone: (DrawEvent[] | Rewrite)[] = []
/** What the person took back. The agent may still work with a copy that has it. */
let gone = new Set<string>()
/** Events before this index are part of the agent's drawing and cannot be undone. */
let floor = 0
let agentLayers = new Set<string>()
let penAt: { x: number; y: number; layer: string } | null = null
const penListeners = new Set<(tip: typeof penAt) => void>()
const changeListeners = new Set<() => void>()

/** Called after the person changed something that must be saved. */
export const onHandChange = (on: () => void) => {
  changeListeners.add(on)
  return () => void changeListeners.delete(on)
}
export const onPenTip = (on: (tip: typeof penAt) => void) => {
  penListeners.add(on)
  return () => void penListeners.delete(on)
}

export const currentStage = () => stage
const newId = () => `h-${crypto.randomUUID().slice(0, 13)}`

// ---- lifetime

/** Bring up the canvas in an element of the page. Returns what puts it away again. */
export function attach(element: HTMLCanvasElement): () => void {
  let mine: CanvasStage | null = null
  let gone = false
  let lost = 0
  const make = ({ ck, tiles }: NonNullable<typeof kit>) => {
    const made = new CanvasStage(element, ck, tiles, {
      drawing: refresh,
      view: (view) => set({ view }),
      pen: (tip) => {
        penAt = tip
        for (const on of penListeners) on(tip)
      },
      busy: (busy) => set({ busy }),
      lost: () => {
        // The graphics driver dropped our memory. Draw everything again.
        lost += 1
        if (lost > 3) {
          set({ error: "画面の描画が止まりました。作品は保存されています。アプリを開き直してください" })
          return
        }
        setTimeout(() => {
          if (gone || !kit) return
          const { view } = made
          made.dispose()
          make(kit)
          void show().then(() => stage?.setView(view))
        }, 200)
      },
    })
    // Strokes appear at once for people who prefer less motion.
    made.animate = !matchMedia("(prefers-reduced-motion: reduce)").matches
    made.setMarkers(markers, null)
    mine = made
    stage = made
    applyColors()
  }
  const start = async () => {
    try {
      if (!kit) {
        const ck = await loadCanvasKit()
        const names = Object.values(BRUSHES).flatMap((b) => (b.tile ? [b.tile] : []))
        kit = { ck, tiles: await loadTiles(ck, names) }
      }
    } catch (error) {
      if (!gone) set({ error: `キャンバスを用意できませんでした（${String(error)}）` })
      return
    }
    // The view may have been left while the parts were loading.
    if (gone) return
    make(kit)
    set({ ready: true, error: null })
    await show()
  }
  void start()
  return () => {
    gone = true
    mine?.dispose()
    if (stage !== mine) return
    stage = null
    set({ ready: false })
  }
}

let markers: Parameters<CanvasStage["setMarkers"]>[0] = []

/** Marks of the red pen. They return whenever the canvas is made again. */
export function setMarkers(list: typeof markers, drawing: string | null = null) {
  markers = list
  stage?.setMarkers(list, drawing)
}

/** Speed of a replay that starts once the drawing is on the canvas. */
let replay: number | null = null
let turn = 0

/** Put the whole drawing on the canvas. The canvas may not exist yet, then `attach` does it. */
async function show() {
  const target = stage
  const mine = ++turn
  await target?.open(doc.width, doc.height, merge(agent, hand))
  if (!target || target !== stage || mine !== turn) return
  reconcile()
  if (replay === null) return
  target.play(replay)
  replay = null
}

/** Versions of the agent replace the picture one after the other. */
let line: Promise<unknown> = Promise.resolve()
let generation = 0

/** Run a job after the ones before it, unless another drawing was opened meanwhile. */
function inTurn<T>(job: () => Promise<T>, otherwise: T): Promise<T> {
  const mine = generation
  const result = line.then(() => (mine === generation ? job() : otherwise))
  line = result.catch(() => {})
  return result
}

/** Bring over what the person drew or undid while another version was prepared. */
function reconcile() {
  if (!stage?.renderer) return
  const shown = stage.renderer.events
  const wanted = merge(agent, hand).filter((e) => e.hand_id)
  const keep = new Set(wanted.map((e) => e.hand_id))
  const gone = shown.flatMap((e, i) => (e.hand_id && !keep.has(e.hand_id) ? [i] : []))
  if (gone.length) stage.remove(gone)
  const have = new Set(stage.renderer.events.map((e) => e.hand_id))
  const missing = wanted.filter((e) => !have.has(e.hand_id))
  if (missing.length) stage.append(missing, stage.live)
  converge()
}

/** Whether the screen has the person's part as it will be saved. While the agent draws, the order may still differ. */
function faithful(): boolean {
  const shown = new Map((stage?.renderer?.events ?? []).flatMap((e) => (e.hand_id ? [[e.hand_id, e] as const] : [])))
  const wanted = merge(agent, hand).filter((e) => e.hand_id)
  return shown.size === wanted.length && wanted.every((e) => sameEvent(e, shown.get(e.hand_id ?? "") ?? ({} as DrawEvent)))
}

let check: ReturnType<typeof setTimeout> | undefined

/** Look again in a moment. Whatever happened at the same time, the screen ends up with what will be saved. */
function converge() {
  // Not put off by further strokes, or it would never happen while the person draws quickly.
  if (check) return
  const mine = generation
  check = setTimeout(() => {
    check = undefined
    if (mine !== generation || !stage?.renderer) return
    // Strokes of the agent are still being drawn out.
    if (stage.live && stage.cursor < stage.length) return converge()
    if (faithful()) return
    void inTurn(async () => {
      const all = merge(agent, hand)
      if (stage && (await stage.rebuild(all, stage.live ? all.length : Math.min(stage.cursor, all.length)))) reconcile()
      publish()
    }, undefined)
  }, 600)
}

export function applyColors() {
  const style = getComputedStyle(document.documentElement)
  const surround = style.getPropertyValue("--surround").trim() || "#26282c"
  stage?.setColors(surround, "#ffffff")
}

// ---- rows for the interface

let queued = false
let lastRows = 0

function refresh() {
  if (queued) return
  queued = true
  const wait = Math.max(0, 90 - (performance.now() - lastRows))
  setTimeout(() => {
    queued = false
    lastRows = performance.now()
    publish()
  }, wait)
}

function absorb() {
  const ids = new Set(agent.map((e) => e.hand_id).filter(Boolean))
  floor = 1 + hand.findLastIndex((e) => ids.has(e.hand_id))
  agentLayers = new Set(agent.flatMap((e) => (e.op === "layer" ? [e.layer] : [])))
}

const row = (l: Layer): LayerRow => ({
  name: l.name,
  folder: l.folder,
  clip: l.clip,
  mode: l.mode,
  opacity: l.opacity,
  visible: l.visible,
  byHand: l.byHand && !agentLayers.has(l.name),
  mask: l.mask !== null,
  revision: l.revision,
})

function publish() {
  if (!stage) return
  const before = get().rows
  const rows = stage.layers().map((l, i) => {
    const next = row(l)
    const old = before[i]
    // Keep the same object while nothing changed so rows do not render again.
    const same =
      old && old.name === next.name && old.revision === next.revision && old.visible === next.visible &&
      old.opacity === next.opacity && old.mode === next.mode && old.mask === next.mask && old.folder === next.folder && old.byHand === next.byHand
    return same ? old : next
  })
  const events = stage.renderer?.events ?? []
  const stages: CanvasState["stages"] = []
  let name = ""
  events.forEach((e, at) => {
    if (e.op !== "stage") return
    if (stages[stages.length - 1]?.name !== e.name) stages.push({ at, name: e.name })
    if (at < (stage as CanvasStage).cursor) name = e.name
  })
  const active = get().active
  set({
    rows: rows.length === before.length && rows.every((r, i) => r === before[i]) ? before : rows,
    cursor: stage.cursor,
    length: stage.length,
    live: stage.live,
    playing: stage.playing,
    stages,
    stage: name,
    active: active !== null && !rows.some((r) => r.name === active) && stage.live ? null : active,
    canUndo: hand.length > floor || rewritten() !== undefined,
    canRedo: undone.length > 0,
  })
}

// ---- document

/** Whatever was planned for the drawing before does not concern the next one. */
function leaveBehind() {
  generation++
  clearTimeout(check)
  check = undefined
}

/** What the person has drawn, and what they took back again. */
export interface Hand {
  events: DrawEvent[]
  gone?: string[]
}

export async function openDrawing(width: number, height: number, history: History | null, mine: Hand, speed?: number) {
  leaveBehind()
  doc = { width, height }
  gone = new Set(mine.gone)
  agent = [...upToDate(history?.events ?? [], mine.events, gone)]
  head = history ?? {}
  hand = mine.events
  rewrites = []
  undone = []
  absorb()
  replay = speed ?? null
  set({ width, height, active: null, live: true, playing: false, rows: [], tool: "hand", ...(speed ? { speed } : {}) })
  await show()
  stage?.fit()
  publish()
}

/** Forget the drawing, so that the next one does not start with its picture. */
export function clear() {
  leaveBehind()
  setMarkers([])
  agent = []
  head = {}
  hand = []
  rewrites = []
  undone = []
  gone = new Set()
  absorb()
  set({ rows: [], cursor: 0, length: 0, stages: [], stage: "", active: null, busy: null, canUndo: false, canRedo: false })
}

/** Take over a newer version written by the agent. Returns false when it is not newer. */
export function updateAgent(history: History, force: boolean): Promise<boolean> {
  return inTurn(() => takeOver(history, force), false)
}

async function takeOver(history: History, force: boolean): Promise<boolean> {
  if (history.width !== doc.width || history.height !== doc.height) return false
  const events = upToDate(history.events, hand, gone)
  const same = commonPrefix(agent, events)
  // A shorter version counts as well when the agent took strokes away on purpose.
  if (same === events.length && (same === agent.length || !force)) return false
  const extends_ = same === agent.length
  if (!extends_ && !force) return false
  const before = agent.length
  const old = agent
  agent = [...events]
  head = history
  absorb()
  if (!stage) return true
  if (extends_) {
    const known = new Set([...old, ...hand].map((e) => e.hand_id).filter(Boolean))
    stage.append(agent.slice(before).filter((e) => !e.hand_id || !known.has(e.hand_id)))
  } else {
    // Redraw what changed out of sight, then draw out only what is new. The
    // person's own strokes stay visible in the meantime.
    if (!stage.live) {
      // The person is looking at an earlier point. Stay there.
      const all = merge(agent, hand)
      if (await stage.rebuild(all, Math.min(stage.cursor, all.length))) reconcile()
      publish()
      return true
    }
    const known = Math.max(same, Math.min(agent.length, before))
    const start = merge(agent.slice(0, known), hand)
    const mine = new Set(hand.map((e) => e.hand_id))
    if (await stage.rebuild([...start, ...agent.slice(known).filter((e) => !e.hand_id || !mine.has(e.hand_id))], start.length)) reconcile()
  }
  publish()
  converge()
  return true
}

/** Put the strokes into the order used in files, after an agent has finished. */
export function settle(): Promise<void> {
  const mine = generation
  return inTurn(async () => {
    if (!stage) return
    if (stage.live && stage.cursor < stage.length) {
      // Let the last strokes be drawn out first.
      setTimeout(() => mine === generation && void settle(), 1500)
      return
    }
    const all = merge(agent, hand)
    const shown = stage.renderer?.events ?? []
    if (commonPrefix(shown, all) === all.length && shown.length === all.length) return
    if (stage.live && (await stage.rebuild(all))) reconcile()
  }, undefined)
}

export const agentEvents = () => agent
export const handEvents = () => hand
export const isEmpty = () => agent.length + hand.length === 0

export function composed(): History {
  return { ...head, version: 1, width: doc.width, height: doc.height, events: merge(agent, hand) }
}

export const handFile = () => JSON.stringify({ version: 1, width: doc.width, height: doc.height, events: hand, gone: [...gone] })

// ---- the person's edits

function record(events: DrawEvent[]) {
  stage?.land()
  for (const e of events) gone.delete(e.hand_id ?? "")
  hand = [...hand, ...events]
  undone = []
  stage?.append(events, true)
  publish()
  converge()
  for (const on of changeListeners) on()
}

/** The events at the end of a list that belong to its last action. */
function lastAction(events: DrawEvent[]): DrawEvent[] {
  const last = events[events.length - 1]
  if (!last) return []
  const group = last.hand_set
  let from = events.length - 1
  if (group) while (from > 0 && events[from - 1].hand_set === group) from--
  return events.slice(from)
}

/** Remember what was taken back, for versions of the agent that still have it. */
function withdraw(before: readonly DrawEvent[]) {
  const left = new Set(hand.map((e) => e.hand_id))
  for (const { hand_id } of before) if (hand_id && !left.has(hand_id)) gone.add(hand_id)
  // It may have taken this over a moment ago.
  agent = [...upToDate(agent, hand, gone)]
  absorb()
}

/** The change of the record itself that comes next when the person undoes something. */
function rewritten(): Rewrite | undefined {
  const last = rewrites[rewrites.length - 1]
  return last?.after.length === hand.length && last.after.every((e, i) => e === hand[i]) ? last : undefined
}

export function undo() {
  if (!stage) return
  changedAt = 0
  const change = rewritten()
  if (change) {
    rewrites = rewrites.slice(0, -1)
    undone = [...undone, change]
    replace(change.before)
    return
  }
  // What the agent has taken over belongs to its drawing now.
  const action = lastAction(hand.slice(floor))
  if (!action.length) return
  hand = hand.slice(0, -action.length)
  withdraw(action)
  undone = [...undone, action]
  stage.land()
  const ids = new Set(action.map((e) => e.hand_id))
  stage.remove(stage.events().flatMap((e, i) => (e.hand_id && ids.has(e.hand_id) ? [i] : [])))
  for (const on of changeListeners) on()
  publish()
  converge()
}

export function redo() {
  const action = undone[undone.length - 1]
  if (!action || !stage) return
  const rest = undone.slice(0, -1)
  if ("after" in action) {
    rewrites = [...rewrites, action]
    replace(action.after)
  } else {
    record(action)
    const layer = action.find((e) => e.op === "layer")
    if (layer?.op === "layer") set({ active: layer.layer })
  }
  undone = rest
  publish()
}

function freeName(stem: string): string {
  const taken = new Set([...agent, ...hand].flatMap((e) => (e.op === "layer" ? [e.layer] : [])))
  for (let n = 1; ; n++) if (!taken.has(`${stem} ${n}`)) return `${stem} ${n}`
}

function layerEvent(name: string, over: Partial<LayerEvent> = {}): LayerEvent {
  return { op: "layer", layer: name, clip: null, below: null, mode: "normal", opacity: 1, visible: true, hand_id: newId(), ...over }
}

/** Place a new layer above the selected one, inside the same folder. */
function newLayer(stem: string): LayerEvent {
  const { rows, active } = get()
  const at = rows.findIndex((r) => r.name === active)
  const selected = rows[at]
  if (!selected) {
    const folder = agent.length ? HAND_FOLDER : undefined
    return layerEvent(freeName(stem), folder ? { folder } : {})
  }
  const above = rows.slice(at + 1).find((r) => r.clip === null)
  const folder = selected.folder.join("/")
  const inside = above && above.folder.join("/") === folder
  return layerEvent(freeName(stem), { ...(folder ? { folder } : {}), below: inside || (!folder && above) ? (above?.name ?? null) : null })
}

export function addLayer() {
  const e = newLayer("レイヤー")
  record([e])
  set({ active: e.layer })
}

export function addClipped(base: string) {
  const row = get().rows.find((r) => r.name === base)
  const e = layerEvent(freeName("クリップ"), { clip: row?.clip ?? base })
  record([e])
  set({ active: e.layer })
}

export function changeLayer(name: string, change: { visible?: boolean; opacity?: number; mode?: string }) {
  const last = hand[hand.length - 1]
  // Dragging a slider should be one step to undo.
  if (last?.op === "set" && last.layer === name && Object.keys(change).every((k) => k in last) && Date.now() - changedAt < 700) {
    const next = { ...last, ...change }
    hand = [...hand.slice(0, -1), next]
    stage?.adjust(last, next)
    publish()
    for (const on of changeListeners) on()
  } else {
    record([{ op: "set", layer: name, ...change, hand_id: newId() }])
  }
  changedAt = Date.now()
}
let changedAt = 0

/** Show or hide everything in a folder as one action. */
export function showLayers(names: string[], visible: boolean) {
  const group = newId()
  record(names.map((layer) => ({ op: "set" as const, layer, visible, hand_id: newId(), hand_set: group })))
}

/** Whether a layer can go directly below `target` without tearing a folder apart. */
export function canMove(name: string, target: string | null): boolean {
  const bases = get().rows.filter((r) => r.clip === null)
  const from = bases.find((r) => r.name === name)
  if (!from || name === target) return false
  const rest = bases.filter((r) => r !== from)
  const at = target === null ? rest.length : rest.findIndex((r) => r.name === target)
  if (at < 0) return false
  return tears([...rest.slice(0, at), from, ...rest.slice(at)]) <= tears(bases)
}

export function moveLayer(name: string, below: string | null) {
  if (!canMove(name, below)) return false
  record([{ op: "move", layer: name, below, hand_id: newId() }])
  return true
}

/** Layers made in the app can be renamed or deleted for real, in the record itself. */
function rewrite(after: DrawEvent[]) {
  if (!stage) return
  rewrites = [...rewrites, { before: hand, after }]
  undone = []
  replace(after)
}

/** Bring everything the person did to another state, on the screen as well. */
function replace(next: DrawEvent[]) {
  if (!stage) return
  const before = hand
  hand = next
  for (const e of next) gone.delete(e.hand_id ?? "")
  withdraw(before)
  stage.land()
  const names = new Map(before.flatMap((e) => (e.op === "layer" ? [[e.hand_id, e.layer] as const] : [])))
  const made = next.filter((e) => e.op === "layer")
  for (const e of made) {
    const name = names.get(e.hand_id)
    if (name === undefined || name === e.layer) continue
    stage.rename(name, e.layer)
    if (get().active === name) set({ active: e.layer })
  }
  const back = made.find((e) => !names.has(e.hand_id))
  if (back) set({ active: back.layer })
  const target = merge(agent, hand)
  if (!stage.retouch(target)) {
    const kept = new Set(target.map((e) => e.hand_id))
    const lost = stage.events().findIndex((e) => e.hand_id && !kept.has(e.hand_id))
    // Strokes of the agent may be on their way. Only a long drawing is prepared out of sight.
    if (lost < 0 || stage.length - lost < 600) reconcile()
    else {
      void inTurn(async () => {
        if (await stage?.rebuild(merge(agent, hand))) reconcile()
        publish()
      }, undefined)
    }
  }
  for (const on of changeListeners) on()
  publish()
  converge()
}

export function renameLayer(name: string, to: string) {
  const { rows } = get()
  const clean = to.trim().replaceAll("/", "・")
  if (!clean || clean === name || rows.some((r) => r.name === clean)) return
  rewrite(hand.map((e) => relabeled(e, new Map([[name, clean]]))))
}

export function deleteLayer(name: string) {
  const { rows } = get()
  const row = rows.find((r) => r.name === name)
  if (!row) return
  if (!row.byHand) {
    changeLayer(name, { visible: false })
    return
  }
  rewrite(without(agent, hand, new Set([name, ...rows.filter((r) => r.clip === name && r.byHand).map((r) => r.name)])))
}

// ---- strokes

export function selectColor(color: string, remember = false) {
  const { recent } = get()
  set({ color, ...(remember && recent[0] !== color ? { recent: [color, ...recent.filter((c) => c !== color)].slice(0, 12) } : {}) })
}

export const brushSize = () => {
  const { tool, size } = get()
  return tool === "eraser" ? size.eraser : size.pen
}

export function setSize(value: number) {
  const { tool, size } = get()
  const key = tool === "eraser" ? "eraser" : "pen"
  set({ size: { ...size, [key]: Math.min(600, Math.max(1, value)) } })
}

/** The layer a stroke goes to, creating one for the first stroke. */
function target(erase: boolean): { layer: string; create: LayerEvent | null } | null {
  const { active, rows } = get()
  const row = rows.find((r) => r.name === active)
  if (row) return { layer: row.name, create: null }
  if (erase) return null
  const create = newLayer(HAND_FOLDER)
  return { layer: create.layer, create }
}

export interface Pending {
  layer: string
  /** Set when the layer was made for this stroke, so that both are one step to undo. */
  made: string | null
  /** Takes away instead of drawing. */
  erase: boolean
}

export type Refusal = "no-layer" | "hidden"

/** Check that a stroke can start here. */
export function beginStroke(erase = false): Pending | Refusal {
  const found = target(erase)
  if (!found) return "no-layer"
  const row = get().rows.find((r) => r.name === found.layer)
  if (row && !row.visible) return "hidden"
  stage?.land()
  const made = found.create ? newId() : null
  if (found.create && made) {
    record([{ ...found.create, hand_set: made }])
    set({ active: found.create.layer })
  }
  return { layer: found.layer, made, erase }
}

function mark(points: PenPoint[], { layer, erase }: Pending, pen: boolean, zoom: number): MarkEvent | null {
  const s = get()
  const brush = erase ? s.eraser : s.brush
  const width = erase ? s.size.eraser : s.size.pen
  // Steadiness is felt on screen, so it is measured in screen pixels.
  const steady = s.steady === 0 ? 0 : (s.steady * 1.1) / Math.max(0.05, zoom)
  const fit = strokeFrom(points, { brush, width, steady, pen, minimum: erase ? 0.5 : 0.06 })
  if (!fit) return null
  const t = tip(brush)
  return {
    op: "paint",
    layer,
    path: fit.path,
    width,
    pressure: t.profile || pen ? fit.pressure : null,
    ...(brush === "round" ? {} : { brush }),
    color: erase ? "#000000" : s.color,
    opacity: s.opacity,
    blur: 0,
    erase,
  }
}

export function previewStroke(points: PenPoint[], pending: Pending, pen: boolean) {
  if (stage) stage.setWet(mark(points, pending, pen, stage.view.zoom))
}

export function endStroke(points: PenPoint[], pending: Pending, pen: boolean) {
  if (!stage) return
  const m = mark(points, pending, pen, stage.view.zoom)
  if (!m) {
    cancelStroke(pending)
    return
  }
  stage.setWet(null)
  const id = newId()
  // Lines on ink layers keep their movement, as lines drawn by the agent do.
  const row = get().rows.find((r) => r.name === pending.layer)
  const ink = !m.erase && row?.clip === null && row.folder.includes("線画") && !m.path?.includes("Z")
  record([{ ...m, hand_id: id, ...together(pending), ...(ink ? { pen_id: id, priority: "new" as const, motion: { path: m.path as string, visible: [0, 1] as [number, number] } } : {}) }])
  if (!m.erase) selectColor(get().color, true)
}

const together = ({ made }: Pending) => (made ? { hand_set: made } : {})

export function cancelStroke(pending: Pending) {
  stage?.setWet(null)
  // A layer made for this stroke goes away with it.
  const last = hand[hand.length - 1]
  if (!pending.made || last?.op !== "layer" || last.layer !== pending.layer) return
  undo()
  undone = undone.slice(0, -1)
  publish()
}

/** Fill the area around a point, using everything visible as the border. */
export async function fillAt(x: number, y: number): Promise<Refusal | "nothing" | null> {
  const r = stage?.renderer
  if (!r || !stage) return "nothing"
  const { gap, color, opacity } = get()
  const picture = r.picture()
  const data = r.read(picture)
  if (!data) return "nothing"
  const s = r.scale
  const cover = flood(data, r.width, r.height, x * s, y * s, { tolerance: 36, gap: gap * s, grow: Math.max(1, 2 * s) })
  const region = cover && (await regionMask(cover, r.width, r.height, doc.width, doc.height))
  if (!region) return "nothing"
  const pending = beginStroke()
  if (typeof pending === "string") return pending
  record([{ op: "paint", layer: pending.layer, ...region, color, opacity, blur: 0, erase: false, hand_id: newId(), ...together(pending) }])
  selectColor(color, true)
  return null
}

export function pickAt(x: number, y: number) {
  const color = stage?.pick(x, y)
  if (color) selectColor(color, true)
}

// ---- reading

/** A picture of everything drawn so far, also while it is still being drawn out or replayed. */
export const portrait = async (edge: number) => (await stage?.portrait(edge)) ?? null

export function thumbnail(names: string[], size: number, kind: "pixels" | "mask"): ImageData | null {
  return stage?.renderer?.thumbnail(names, size, kind) ?? null
}

export function layersUnder(area: Rect): string[] {
  const rows = get().rows
  return (stage?.layersNear(area) ?? []).map((name) => {
    const r = rows.find((x) => x.name === name)
    return r?.folder.length ? `${r.folder.join("/")}・${name}` : name
  })
}
