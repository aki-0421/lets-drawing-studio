import { CheckIcon, SquareIcon, XIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Elapsed, NoteNumber, useProjectImage } from "@/components/common/basics"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import type { PenPoint } from "@/engine/stroke"
import { bridge, type Pen } from "@/lib/bridge"
import { typing } from "@/lib/page"
import type { Note } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useApp } from "@/state/app"
import {
  applyColors, attach, beginStroke, brushSize, cancelStroke, currentStage, endStroke, fillAt, onPenTip, pickAt, previewStroke, type Refusal, setMarkers, useCanvas,
} from "@/studio/canvas"
import { setNotes, stop, useStudio } from "@/studio/session"

const NONE: Note[] = []

const REFUSED: Record<Refusal, string> = {
  "no-layer": "先に、右の一覧から消したいレイヤーを選んでください",
  hidden: "選んでいるレイヤーが隠れています。目のマークで表示してください",
}

const SUGGESTIONS = ["影や光を減らして", "線を自然につなげて", "まわりと質感をそろえて", "形をととのえて", "消して", "描き足して"]

/** Every position between two frames. Some systems leave the list empty. */
function samples(e: PointerEvent): PointerEvent[] {
  const all = e.getCoalescedEvents?.() ?? []
  return all.length ? all : [e]
}

/** The pressure the system reports for a tablet, when the page cannot see it. */
let tablet: (Pen & { at: number }) | null = null
/** The pen is held with its eraser down. */
let flipped = false

export function CanvasView() {
  const ref = useRef<HTMLCanvasElement>(null)
  const [space, setSpace] = useState(false)
  const [alt, setAlt] = useState(false)
  const tool = useCanvas((s) => s.tool)
  const error = useCanvas((s) => s.error)
  const theme = useApp((s) => s.settings.theme)
  const [active, setActive] = useState<string | null>(null)
  const [mark, setMark] = useState<{ x: number; y: number }[] | null>(null)

  useEffect(() => {
    const element = ref.current
    if (!element) return
    return attach(element)
  }, [])

  // The surround follows the theme once its colors are in place.
  useEffect(() => {
    void theme
    const timer = setTimeout(applyColors, 30)
    return () => clearTimeout(timer)
  }, [theme])

  useEffect(() => {
    let off: (() => void) | undefined
    void bridge.onPen((pen) => {
      flipped = pen.eraser
      if (pen.touching) tablet = { ...pen, at: performance.now() }
    }).then((f) => {
      off = f
    })
    return () => off?.()
  }, [])

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Alt") setAlt(true)
      // Over the canvas the space bar moves the page, even right after a tool was clicked.
      if (e.code === "Space" && !typing() && (ref.current?.matches(":hover") || document.activeElement?.tagName !== "BUTTON")) {
        e.preventDefault()
        setSpace(true)
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === "Alt") setAlt(false)
      if (e.code === "Space") setSpace(false)
    }
    const reset = () => {
      setAlt(false)
      setSpace(false)
    }
    window.addEventListener("keydown", down)
    window.addEventListener("keyup", up)
    window.addEventListener("blur", reset)
    return () => {
      window.removeEventListener("keydown", down)
      window.removeEventListener("keyup", up)
      window.removeEventListener("blur", reset)
    }
  }, [])

  // Wheel and pinch need listeners that may prevent the default.
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const at = (e: { clientX: number; clientY: number }) => {
      const box = element.getBoundingClientRect()
      return [e.clientX - box.left, e.clientY - box.top] as const
    }
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const stage = currentStage()
      if (!stage) return
      const unit = e.deltaMode === 1 ? 20 : 1
      if (e.ctrlKey || e.metaKey || e.altKey) stage.zoomAt(Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.003)), ...at(e))
      else stage.setView({ x: stage.view.x - e.deltaX * unit, y: stage.view.y - e.deltaY * unit })
    }
    // WebKit reports trackpad pinches as its own gesture events.
    type Gesture = UIEvent & { scale: number; clientX: number; clientY: number }
    let last = 1
    const start = (e: Event) => {
      e.preventDefault()
      last = 1
    }
    const change = (e: Event) => {
      e.preventDefault()
      const g = e as Gesture
      currentStage()?.zoomAt(g.scale / last, ...at(g))
      last = g.scale
    }
    element.addEventListener("wheel", wheel, { passive: false })
    element.addEventListener("gesturestart", start)
    element.addEventListener("gesturechange", change)
    return () => {
      element.removeEventListener("wheel", wheel)
      element.removeEventListener("gesturestart", start)
      element.removeEventListener("gesturechange", change)
    }
  }, [])

  const lastEnd = useRef<{ x: number; y: number } | null>(null)
  /** Ends the stroke or movement in progress. Only one can be made at a time. */
  const engaged = useRef<(() => void) | null>(null)
  const fingers = useRef(new Map<number, { x: number; y: number }>())

  // Fingers are forgotten wherever they are lifted.
  useEffect(() => {
    const lifted = (e: PointerEvent) => fingers.current.delete(e.pointerId)
    window.addEventListener("pointerup", lifted)
    window.addEventListener("pointercancel", lifted)
    return () => {
      window.removeEventListener("pointerup", lifted)
      window.removeEventListener("pointercancel", lifted)
    }
  }, [])

  /** Two fingers move and zoom the page. */
  const pinch = (element: HTMLCanvasElement) => {
    const at = () => {
      const [a, b] = [...fingers.current.values()]
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) }
    }
    let before = at()
    const move = (ev: PointerEvent) => {
      if (!fingers.current.has(ev.pointerId) || fingers.current.size < 2) return
      const box = element.getBoundingClientRect()
      fingers.current.set(ev.pointerId, { x: ev.clientX - box.left, y: ev.clientY - box.top })
      const now = at()
      const stage = currentStage()
      if (!stage) return
      stage.setView({ x: stage.view.x + now.x - before.x, y: stage.view.y + now.y - before.y })
      stage.zoomAt(now.spread / before.spread, now.x, now.y)
      before = now
    }
    // Lifting any finger ends it. The other one must not go on drawing.
    const stop = () => {
      element.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", stop)
      window.removeEventListener("pointercancel", stop)
    }
    element.addEventListener("pointermove", move)
    window.addEventListener("pointerup", stop)
    window.addEventListener("pointercancel", stop)
  }

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const stage = currentStage()
    const element = e.currentTarget
    if (!stage) return
    const touch = e.pointerType === "touch"
    if (touch) {
      const area = element.getBoundingClientRect()
      fingers.current.set(e.pointerId, { x: e.clientX - area.left, y: e.clientY - area.top })
      if (fingers.current.size === 2) {
        engaged.current?.()
        pinch(element)
      }
      if (fingers.current.size > 1) return
    }
    if (engaged.current) return
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const box = element.getBoundingClientRect()
    const local = (p: { clientX: number; clientY: number }) => [p.clientX - box.left, p.clientY - box.top] as const
    const doc = (p: { clientX: number; clientY: number }) => stage.toDoc(...local(p))
    element.setPointerCapture(e.pointerId)

    const drag = (move: (e: PointerEvent) => void, finish: (cancelled: boolean) => void) => {
      const own = (ev: PointerEvent) => ev.pointerId === e.pointerId && move(ev)
      const end = (cancelled: boolean) => {
        element.removeEventListener("pointermove", own)
        element.removeEventListener("pointerup", up)
        element.removeEventListener("pointercancel", up)
        engaged.current = null
        finish(cancelled)
      }
      const up = (ev: PointerEvent) => ev.pointerId === e.pointerId && end(ev.type === "pointercancel")
      element.addEventListener("pointermove", own)
      element.addEventListener("pointerup", up)
      element.addEventListener("pointercancel", up)
      engaged.current = () => end(true)
    }

    // Once a pen has been used, a finger or the palm only moves the page.
    if (tool === "hand" || space || e.button === 1 || (touch && useCanvas.getState().pen)) {
      const from = { ...stage.view }
      const turning = e.shiftKey && space
      const angle = (p: { clientX: number; clientY: number }) => Math.atan2(p.clientY - box.top - box.height / 2, p.clientX - box.left - box.width / 2)
      const start = angle(e)
      drag(
        (ev) => {
          if (turning) stage.setView({ angle: from.angle + angle(ev) - start })
          else stage.setView({ x: from.x + ev.clientX - e.clientX, y: from.y + ev.clientY - e.clientY })
        },
        () => {},
      )
      return
    }
    // Browsers report the other end of a pen as its own button.
    const erase = (tool === "pen" || tool === "eraser") && (e.button === 5 || flipped)
    if (e.button !== 0 && !erase) return
    const here = doc(e)
    if (tool === "picker" || (alt && (tool === "pen" || tool === "fill"))) {
      pickAt(here.x, here.y)
      drag((ev) => pickAt(doc(ev).x, doc(ev).y), () => {})
      return
    }
    if (tool === "fill") {
      void fillAt(here.x, here.y).then((r) => {
        if (r === "nothing") toast("塗れる場所が見つかりませんでした")
        else if (r) toast(REFUSED[r])
      })
      return
    }
    if (tool === "note") {
      const points = [here]
      setMark(points)
      drag(
        (ev) => {
          for (const p of samples(ev)) points.push(doc(p))
          setMarkers(openMarkers(active), polyline(points))
        },
        (cancelled) => {
          setMark(null)
          if (cancelled) setMarkers(openMarkers(active))
          else setActive(addNote(points, active))
        },
      )
      return
    }

    const pending = beginStroke(erase || tool === "eraser")
    if (typeof pending === "string") {
      toast(REFUSED[pending])
      return
    }
    let pen = false
    const read = (ev: PointerEvent): PenPoint => {
      const p = doc(ev)
      if (tablet && performance.now() - tablet.at < 90) {
        pen = true
        return { ...p, pressure: tablet.pressure }
      }
      if (ev.pointerType === "pen" && ev.pressure > 0) pen = true
      return { ...p, pressure: ev.pressure }
    }
    const points = [read(e.nativeEvent)]
    const straight = e.shiftKey ? (lastEnd.current ?? here) : null
    if (straight) points.unshift({ ...straight, pressure: points[0].pressure })
    previewStroke(points, pending, pen)
    drag(
      (ev) => {
        if (straight) points[1] = read(ev)
        else for (const p of samples(ev)) points.push(read(p))
        previewStroke(points, pending, pen)
      },
      (cancelled) => {
        if (cancelled) {
          cancelStroke(pending)
          return
        }
        endStroke(points, pending, pen)
        lastEnd.current = points[points.length - 1]
        if (pen && !useCanvas.getState().pen) useCanvas.setState({ pen: true })
      },
    )
  }

  const picking = tool === "picker" || (alt && (tool === "pen" || tool === "fill"))
  const cursor = space || tool === "hand" ? "cursor-grab active:cursor-grabbing" : picking || tool === "fill" ? "cursor-crosshair" : "cursor-none"
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden bg-surround">
      <Underlay />
      <canvas ref={ref} onPointerDown={down} onContextMenu={(e) => e.preventDefault()} className={cn("absolute inset-0 size-full touch-none", cursor)} aria-label="キャンバス" />
      {!space && !picking && (tool === "pen" || tool === "eraser" || tool === "note") && <Ring canvas={ref} note={tool === "note"} />}
      <PenTip />
      <Loading />
      <NoteNumbers />
      {tool === "note" && !mark && <NoteEditor active={active} onDone={() => setActive(null)} />}
      <Status />
      {error && (
        <div role="alert" className="absolute inset-0 flex items-center justify-center bg-background p-8 text-center text-sm text-pretty">
          {error}
        </div>
      )}
    </div>
  )
}

const openMarkers = (active: string | null) =>
  (useStudio.getState().project?.notes ?? []).filter((n) => !n.sent).map((n) => ({ id: n.id, paths: n.paths, active: n.id === active }))

const polyline = (points: { x: number; y: number }[]) =>
  points.length === 1
    ? `M${points[0].x} ${points[0].y}l0.1 0.1`
    : `M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}`

/** Strokes drawn close together belong to one note until it has been written. */
function addNote(points: { x: number; y: number }[], active: string | null): string {
  const notes = useStudio.getState().project?.notes ?? []
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const area = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(12, Math.max(...xs) - Math.min(...xs)), height: Math.max(12, Math.max(...ys) - Math.min(...ys)) }
  const path = polyline(points)
  const near = notes.find((n) => {
    if (n.id !== active || n.sent || n.text) return false
    const pad = Math.max(n.area.width, n.area.height) * 0.5 + 60
    return (
      area.x < n.area.x + n.area.width + pad && area.x + area.width > n.area.x - pad &&
      area.y < n.area.y + n.area.height + pad && area.y + area.height > n.area.y - pad
    )
  })
  if (near) {
    const x = Math.min(area.x, near.area.x)
    const y = Math.min(area.y, near.area.y)
    const joined = {
      x, y,
      width: Math.max(area.x + area.width, near.area.x + near.area.width) - x,
      height: Math.max(area.y + area.height, near.area.y + near.area.height) - y,
    }
    setNotes(notes.map((n) => (n === near ? { ...n, paths: [...n.paths, path], area: joined } : n)), near.id)
    return near.id
  }
  const note: Note = { id: crypto.randomUUID().slice(0, 8), paths: [path], area, text: "", sent: false }
  setNotes([...notes, note], note.id)
  return note.id
}

/** The box around a note as seen on screen, however the canvas is turned. */
function onScreen({ x, y, width, height }: Note["area"]) {
  const stage = currentStage()
  if (!stage) return null
  const corners = [stage.toScreen(x, y), stage.toScreen(x + width, y), stage.toScreen(x, y + height), stage.toScreen(x + width, y + height)]
  const xs = corners.map((c) => c.x)
  const ys = corners.map((c) => c.y)
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
}

/** The point of a mark that is closest to the top left corner of the screen. */
function corner(path: string) {
  const stage = currentStage()
  if (!stage) return null
  const numbers = path.replace(/l.*$/, "").match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
  let best: { x: number; y: number } | null = null
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    const p = stage.toScreen(numbers[i], numbers[i + 1])
    if (!best || p.x + p.y < best.x + best.y) best = p
  }
  return best
}

function NoteNumbers() {
  const notes = useStudio((s) => s.project?.notes) ?? NONE
  const view = useCanvas((s) => s.view)
  void view
  return notes
    .filter((n) => !n.sent)
    .map((n, i) => {
      const at = corner(n.paths[0])
      return at && <NoteNumber key={n.id} value={i + 1} className="pointer-events-none absolute top-0 left-0" style={{ transform: `translate(${at.x - 16}px, ${at.y - 16}px)` }} />
    })
}

function NoteEditor({ active, onDone }: { active: string | null; onDone: () => void }) {
  const notes = useStudio((s) => s.project?.notes) ?? NONE
  const view = useCanvas((s) => s.view)
  const note = notes.find((n) => n.id === active && !n.sent)
  const box = useRef<HTMLDivElement>(null)
  const change = (text: string) => note && setNotes(notes.map((n) => (n.id === note.id ? { ...n, text } : n)), note.id)
  const finish = useCallback(() => {
    onDone()
    setNotes(useStudio.getState().project?.notes ?? [])
  }, [onDone])
  const stage = currentStage()
  const at = note && onScreen(note.area)
  if (!at || !stage) return null
  void view
  const { width, height } = stage.size
  const left = Math.min(Math.max(12, at.left), width - 300)
  const top = at.bottom + 204 > height ? Math.max(12, at.top - 200) : at.bottom + 14
  return (
    <div ref={box} className="absolute top-0 left-0 z-10 w-72 rounded-lg border bg-popover p-2.5 shadow-lg" style={{ transform: `translate(${left}px, ${top}px)` }}>
      <Textarea
        autoFocus value={note.text} aria-label="どうしてほしいか" placeholder="ここをどうしますか？" className="min-h-14 resize-none"
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if ((e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) || e.key === "Escape") {
            e.preventDefault()
            finish()
          }
        }}
      />
      <div className="mt-2 flex flex-wrap gap-1">
        {SUGGESTIONS.map((s) => (
          <Button key={s} variant="outline" size="xs" className="font-normal" onClick={() => change(note.text ? `${note.text}。${s}` : s)}>
            {s}
          </Button>
        ))}
      </div>
      <div className="mt-2.5 flex justify-end gap-1.5">
        <Button
          variant="ghost" size="sm"
          onClick={() => {
            setNotes(notes.filter((n) => n.id !== note.id))
            onDone()
          }}
        >
          <XIcon />
          消す
        </Button>
        <Button size="sm" onClick={finish}>
          <CheckIcon />
          書きとめる
        </Button>
      </div>
    </div>
  )
}

/** Shows the size of the brush at the pointer. */
function Ring({ canvas, note }: { canvas: React.RefObject<HTMLCanvasElement | null>; note: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const zoom = useCanvas((s) => s.view.zoom)
  const size = useCanvas((s) => (s.tool === "eraser" ? s.size.eraser : s.size.pen))
  void size
  const d = note ? 7 : Math.max(4, brushSize() * zoom)
  useEffect(() => {
    const element = canvas.current
    const ring = ref.current
    if (!element || !ring) return
    const move = (e: PointerEvent) => {
      const box = element.getBoundingClientRect()
      ring.style.transform = `translate(${e.clientX - box.left}px, ${e.clientY - box.top}px) translate(-50%, -50%)`
      ring.style.opacity = "1"
    }
    const leave = () => {
      ring.style.opacity = "0"
    }
    element.addEventListener("pointermove", move)
    element.addEventListener("pointerdown", move)
    element.addEventListener("pointerleave", leave)
    return () => {
      element.removeEventListener("pointermove", move)
      element.removeEventListener("pointerdown", move)
      element.removeEventListener("pointerleave", leave)
    }
  }, [canvas])
  return (
    <div
      ref={ref} aria-hidden style={{ width: d, height: d }}
      className={cn("pointer-events-none absolute top-0 left-0 rounded-full opacity-0", note ? "bg-note ring-1 ring-white" : "border border-black/70 ring-1 ring-white/80")}
    />
  )
}

/** The agent's hand: a pen that travels along the stroke being drawn. */
function PenTip() {
  const ref = useRef<HTMLDivElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  useEffect(
    () =>
      onPenTip((tip) => {
        const element = ref.current
        const stage = currentStage()
        if (!element || !stage) return
        if (!tip) {
          element.style.opacity = "0"
          return
        }
        const p = stage.toScreen(tip.x, tip.y)
        element.style.transform = `translate(${p.x}px, ${p.y}px)`
        element.style.opacity = "1"
        if (label.current && label.current.textContent !== tip.layer) label.current.textContent = tip.layer
      }),
    [],
  )
  return (
    <div ref={ref} aria-hidden className="pointer-events-none absolute top-0 left-0 opacity-0">
      <svg viewBox="0 0 28 28" className="absolute bottom-0 left-0 size-7 text-primary drop-shadow-sm">
        <path d="M1 27 L4.5 16.5 L18 3 Q20 1 22.5 3.5 L24.5 5.5 Q27 8 25 10 L11.5 23.5 Z" fill="currentColor" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M1 27 L10 18" stroke="#fff" strokeWidth="1.2" />
      </svg>
      <span ref={label} className="absolute bottom-1 left-8 rounded-md bg-primary px-1.5 py-0.5 text-[0.68rem] whitespace-nowrap text-primary-foreground" />
    </div>
  )
}

/** The approved rough, faintly, until the first line is drawn over it. */
function Underlay() {
  const show = useStudio((s) => s.project?.phase === "draw" && s.run !== null)
  const waiting = useCanvas((s) => s.rows.every((r) => r.byHand || r.revision === 0))
  return show && waiting ? <Faint /> : null
}

function Faint() {
  const url = useProjectImage(useStudio((s) => s.project?.main))
  const { width, height, view } = useCanvas()
  const stage = currentStage()
  if (!url || !stage) return null
  const at = stage.toScreen(width / 2, height / 2)
  return (
    <img
      src={url} alt="" draggable={false}
      className="pointer-events-none absolute top-0 left-0 z-1 max-w-none opacity-25"
      style={{ width, height, transform: `translate(${at.x - width / 2}px, ${at.y - height / 2}px) rotate(${view.angle}rad) scale(${view.zoom * (view.flip ? -1 : 1)}, ${view.zoom})` }}
    />
  )
}

function Loading() {
  const busy = useCanvas((s) => s.busy)
  const ready = useCanvas((s) => s.ready)
  const opening = useStudio((s) => s.opening)
  if (ready && busy === null && !opening) return null
  return (
    <div role="status" className="pointer-events-none absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border bg-popover px-3 py-1 text-xs shadow-sm">
      <Spinner className="size-3" />
      <span className="tabular-nums">絵を読み込んでいます{busy !== null && ` ${Math.round(busy * 100)}%`}</span>
    </div>
  )
}

function Status() {
  const run = useStudio((s) => s.run)
  const status = useStudio((s) => s.status)
  if (!run) return null
  return (
    <div role="status" className="absolute bottom-3 left-1/2 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2.5 rounded-full border bg-popover py-1.5 pr-1.5 pl-3.5 text-xs shadow-md">
      <Spinner className="size-3.5 shrink-0" />
      <span className="truncate">{status || "考えています"}</span>
      <span className="shrink-0 text-muted-foreground">
        <Elapsed since={run.started} />
      </span>
      <Button variant="secondary" size="xs" className="rounded-full" onClick={() => void stop()}>
        <SquareIcon className="size-2.5 fill-current" />
        止める
      </Button>
    </div>
  )
}
