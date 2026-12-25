import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import type { CanvasKit, Image } from "canvaskit-wasm"
import { coverage } from "@/engine/marks"
import type { Host } from "@/engine/renderer"
import type { History } from "@/engine/types"

const require = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, "../..")

export async function nodeHost(): Promise<Host> {
  const init = require("canvaskit-wasm/bin/canvaskit.js")
  const bin = path.dirname(require.resolve("canvaskit-wasm/bin/canvaskit.js"))
  const ck: CanvasKit = await init({ locateFile: (f: string) => path.join(bin, f) })
  const tiles = new Map<string, Image>()
  const folder = path.join(root, "public/grain")
  for (const file of readdirSync(folder)) {
    const image = coverage(ck, new Uint8Array(readFileSync(path.join(folder, file))))
    tiles.set(path.basename(file, ".png"), image.makeCopyWithDefaultMipmaps())
  }
  return {
    ck,
    tiles,
    surface(w, h) {
      const s = ck.MakeSurface(w, h)
      if (!s) throw new Error("No surface")
      return s
    },
  }
}

export const fixture = (name: string): History =>
  JSON.parse(readFileSync(path.join(root, `tests/fixtures/${name}.json`), "utf8"))

export function png(host: Host, file: string): Uint8Array {
  const bytes = readFileSync(path.isAbsolute(file) ? file : path.join(root, `tests/fixtures/${file}.png`))
  return pixels(host, host.ck.MakeImageFromEncoded(new Uint8Array(bytes)) as Image)
}

export function pixels(host: Host, image: Image): Uint8Array {
  const { ck } = host
  return image.readPixels(0, 0, {
    width: image.width(),
    height: image.height(),
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Premul,
    colorSpace: ck.ColorSpace.SRGB,
  }) as Uint8Array
}

export function difference(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) throw new Error(`Different sizes: ${a.length} and ${b.length}`)
  let total = 0
  let visible = 0
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(...[0, 1, 2, 3].map((k) => Math.abs(a[i + k] - b[i + k])))
    total += d
    if (d > 32) visible += 1
  }
  return { mean: total / (a.length / 4), visible: visible / (a.length / 4) }
}
