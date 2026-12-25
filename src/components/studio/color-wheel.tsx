import { useEffect, useRef, useState } from "react"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { selectColor, useCanvas } from "@/studio/canvas"

type Hsv = [number, number, number]

function toHsv(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, max === 0 ? 0 : d / max, max]
}

function toHex([h, s, v]: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, "0")
  }
  return `#${f(5)}${f(3)}${f(1)}`
}

const SIZE = 184
const RING = 17
const HALF = (SIZE / 2 - RING - 7) / Math.SQRT2

/** Hue ring around a square of saturation and brightness, as in illustration apps. */
export function ColorWheel() {
  const color = useCanvas((s) => s.color)
  const recent = useCanvas((s) => s.recent)
  const ref = useRef<HTMLCanvasElement>(null)
  const [hsv, setHsv] = useState<Hsv>(() => toHsv(color))
  const [text, setText] = useState(color)
  const [known, setKnown] = useState(color)
  // Gray has no hue of its own. Keep the last one so the ring does not jump.
  if (known !== color) {
    setKnown(color)
    setText(color)
    if (toHex(hsv) !== color) {
      const next = toHsv(color)
      setHsv(next[1] === 0 || next[2] === 0 ? [hsv[0], next[1], next[2]] : next)
    }
  }
  const [h, s, v] = hsv

  useEffect(() => {
    const element = ref.current
    const c = element?.getContext("2d")
    if (!element || !c) return
    const ratio = window.devicePixelRatio || 1
    element.width = SIZE * ratio
    element.height = SIZE * ratio
    c.scale(ratio, ratio)
    const m = SIZE / 2
    const ring = c.createConicGradient(0, m, m)
    for (let i = 0; i <= 12; i++) ring.addColorStop(i / 12, `hsl(${i * 30} 100% 50%)`)
    c.strokeStyle = ring
    c.lineWidth = RING
    c.beginPath()
    c.arc(m, m, m - RING / 2 - 1, 0, Math.PI * 2)
    c.stroke()
    const side = HALF * 2
    c.fillStyle = `hsl(${h} 100% 50%)`
    c.fillRect(m - HALF, m - HALF, side, side)
    const white = c.createLinearGradient(m - HALF, 0, m + HALF, 0)
    white.addColorStop(0, "#fff")
    white.addColorStop(1, "#fff0")
    c.fillStyle = white
    c.fillRect(m - HALF, m - HALF, side, side)
    const black = c.createLinearGradient(0, m - HALF, 0, m + HALF)
    black.addColorStop(0, "#0000")
    black.addColorStop(1, "#000")
    c.fillStyle = black
    c.fillRect(m - HALF, m - HALF, side, side)
    const knob = (x: number, y: number, r: number) => {
      c.beginPath()
      c.arc(x, y, r, 0, Math.PI * 2)
      c.lineWidth = 3.5
      c.strokeStyle = "#0009"
      c.stroke()
      c.lineWidth = 2
      c.strokeStyle = "#fff"
      c.stroke()
    }
    const a = (h * Math.PI) / 180
    const mid = m - RING / 2 - 1
    knob(m + Math.cos(a) * mid, m + Math.sin(a) * mid, RING / 2 - 2)
    knob(m - HALF + s * side, m - HALF + (1 - v) * side, 5)
  }, [h, s, v])

  const change = (next: Hsv) => {
    setHsv(next)
    const hex = toHex(next)
    setKnown(hex)
    setText(hex)
    selectColor(hex)
  }
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const element = e.currentTarget
    element.setPointerCapture(e.pointerId)
    const box = element.getBoundingClientRect()
    const m = SIZE / 2
    const at = (p: { clientX: number; clientY: number }) => [p.clientX - box.left - m, p.clientY - box.top - m]
    const [x0, y0] = at(e)
    const onRing = Math.hypot(x0, y0) > m - RING - 4
    let now = hsv
    const move = (p: { clientX: number; clientY: number }) => {
      const [x, y] = at(p)
      if (onRing) now = [((Math.atan2(y, x) * 180) / Math.PI + 360) % 360, now[1], now[2]]
      else {
        const unit = (n: number) => Math.min(1, Math.max(0, n))
        now = [now[0], unit((x + HALF) / (2 * HALF)), 1 - unit((y + HALF) / (2 * HALF))]
      }
      change(now)
    }
    move(e)
    const up = () => {
      element.removeEventListener("pointermove", move)
      element.removeEventListener("pointerup", up)
      element.removeEventListener("pointercancel", up)
    }
    element.addEventListener("pointermove", move)
    element.addEventListener("pointerup", up)
    element.addEventListener("pointercancel", up)
  }

  return (
    <div className="flex flex-col items-center gap-2.5">
      <canvas ref={ref} onPointerDown={down} style={{ width: SIZE, height: SIZE }} className="touch-none" role="img" aria-label="色を選ぶ円" />
      <div className="flex w-full items-center gap-2">
        <span className="size-7 shrink-0 rounded-md border" style={{ backgroundColor: color }} />
        <Input
          aria-label="色の番号" value={text} spellCheck={false} className="h-7 font-mono text-xs uppercase"
          onChange={(e) => {
            const next = e.target.value
            setText(next)
            const full = next.startsWith("#") ? next : `#${next}`
            if (/^#[0-9a-f]{6}$/i.test(full)) selectColor(full.toLowerCase())
          }}
          onBlur={() => setText(color)}
        />
      </div>
      <ul className="flex w-full flex-wrap gap-1.5" aria-label="最近使った色">
        {recent.map((c) => (
          <li key={c}>
            <button
              type="button" aria-label={`色 ${c}`} onClick={() => selectColor(c)}
              className={cn("size-5 rounded-[4px] border outline-none focus-visible:ring-2 focus-visible:ring-ring", c === color && "ring-2 ring-ring")}
              style={{ backgroundColor: c }}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}
