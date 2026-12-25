import type { CanvasKit, Image } from "canvaskit-wasm"
import { useEffect, useRef } from "react"
import { BRUSHES, defaultPressure } from "@/engine/brushes"
import { loadCanvasKit } from "@/engine/canvaskit"
import { MarkKit } from "@/engine/marks"
import { loadTiles } from "@/engine/stage"
import type { MarkEvent } from "@/engine/types"
import { cn } from "@/lib/utils"

let kit: Promise<{ ck: CanvasKit; marks: MarkKit }> | null = null

function load() {
  kit ??= (async () => {
    const ck = await loadCanvasKit()
    const names = Object.values(BRUSHES).flatMap((b) => (b.tile ? [b.tile] : []))
    const tiles: Map<string, Image> = await loadTiles(ck, names)
    return { ck, marks: new MarkKit(ck, tiles, 1) }
  })()
  return kit
}

/** A stroke drawn with the real engine, so the sample looks like the result. */
export function BrushSample({ brush, width = 5, className }: { brush: string; width?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let active = true
    void load().then(({ ck, marks }) => {
      const element = ref.current
      if (!active || !element) return
      const ratio = Math.min(2, window.devicePixelRatio || 1)
      const w = Math.max(1, Math.round(element.clientWidth * ratio))
      const h = Math.max(1, Math.round(element.clientHeight * ratio))
      const surface = ck.MakeSurface(w, h)
      if (!surface) return
      const canvas = surface.getCanvas()
      canvas.clear(ck.TRANSPARENT)
      canvas.scale(ratio, ratio)
      const [x, y] = [w / ratio, h / ratio]
      const color = getComputedStyle(element).color.match(/\d+/g)?.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, "0"))
      const size = Math.min(width, y * 0.6)
      const e: MarkEvent = {
        op: "paint", layer: "", path: `M${x * 0.06} ${y * 0.66}C${x * 0.3} ${-y * 0.12} ${x * 0.55} ${y * 1.25} ${x * 0.94} ${y * 0.32}`,
        width: size, pressure: defaultPressure(brush, size), brush, color: `#${(color ?? ["22", "22", "22"]).join("")}`, opacity: 1, blur: 0,
      }
      const center = marks.svg(e.path as string)
      const path = marks.stroke(e, center)
      const paint = marks.paint(e)
      canvas.drawPath(path, paint)
      const image = surface.makeImageSnapshot()
      const data = image.readPixels(0, 0, {
        width: w, height: h, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB,
      }) as Uint8Array
      element.width = w
      element.height = h
      element.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(data), w, h), 0, 0)
      for (const o of [image, paint, path, center, surface]) o.delete()
    })
    return () => {
      active = false
    }
  }, [brush, width])
  return <canvas ref={ref} aria-hidden className={cn("block h-8 w-full text-foreground", className)} />
}
