import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { commonPrefix, merge, strip, upToDate, without } from "@/engine/compose"
import { flood, regionMask } from "@/engine/fill"
import { type Base, stacked } from "@/engine/order"
import { stabilize, strokeFrom } from "@/engine/stroke"
import type { DrawEvent } from "@/engine/types"

const root = path.resolve(import.meta.dirname, "../..")
const layer = (name: string, extra = {}): DrawEvent => ({
  op: "layer", layer: name, clip: null, below: null, mode: "normal", opacity: 1, visible: true, ...extra,
})
const paint = (name: string, extra = {}): DrawEvent => ({
  op: "paint", layer: name, path: "M0,0C1,1 2,2 3,3", width: 2, pressure: null, color: "#000", opacity: 1, blur: 0, erase: false, ...extra,
})

const agent: DrawEvent[] = [
  layer("線"), layer("仮"), paint("線"), layer("色線", { clip: "線" }),
  { op: "merge", source: "仮", layer: "線", priority: "new" },
  paint("線", { hand_id: "h1" }),
]
const hand: DrawEvent[] = [
  paint("線", { hand_id: "h1" }),
  paint("仮", { hand_id: "h2" }),
  layer("手1", { hand_id: "h3", below: "消えた層", folder: "手描き" }),
  paint("手1", { hand_id: "h4" }),
  layer("線", { hand_id: "h5" }),
  paint("消えた層", { hand_id: "h6" }),
  paint("消えた層", { hand_id: "h7", erase: true }),
  { op: "set", layer: "消えた層", visible: false, hand_id: "h8" },
  layer("手2", { hand_id: "h9", clip: "色線" }),
  { op: "move", layer: "手1", below: "色線", hand_id: "h10" },
  { op: "move", layer: "手1", below: "仮", hand_id: "h11" },
]

/** The agent sorted its layers into deeper folders after the person had added some between them. */
const sorted: DrawEvent[] = [
  layer("後髪", { folder: "線画/頭部/髪" }), layer("前髪", { folder: "線画/頭部/髪" }), layer("服", { folder: "線画/衣装" }), layer("地色", { folder: "ベタ", below: "後髪" }),
]
const between: DrawEvent[] = [
  layer("足した線", { hand_id: "k1", folder: "線画/髪", below: "前髪" }),
  layer("足した色", { hand_id: "k2", folder: "ベタ", below: "後髪" }),
  layer("メモ", { hand_id: "k3", below: "服" }),
  { op: "move", layer: "足した色", below: "前髪", hand_id: "k4" },
  { op: "move", layer: "足した色", below: "地色", hand_id: "k5" },
]

/** The agent goes on with a copy from before the person took strokes back and renamed a layer. */
const copy: DrawEvent[] = [
  layer("手1", { hand_id: "g1" }), paint("手1", { hand_id: "g2", pen_id: "g2" }), paint("手1", { hand_id: "g3" }),
  layer("消した層", { hand_id: "g4" }), paint("消した層", { hand_id: "g5" }), layer("使われた層", { hand_id: "g6" }), layer("影", { clip: "使われた層" }),
  layer("線"), paint("線", { trims: [{ back: "g2", layer: "手1", pieces: [] }, { back: "p9", layer: "手1", pieces: [] }] }),
  { op: "set", layer: "線", opacity: 0.5, hand_id: "g7" },
  layer("端が触れた層", { hand_id: "g9" }), paint("線", { contacts: [{ on: "g3", front: "手1" }, { on: "g3", front: "端が触れた層" }] }),
]
const gone = new Set(["g2", "g4", "g5", "g6", "g7", "g9"])
const renamed: DrawEvent[] = [layer("髪", { hand_id: "g1" }), paint("髪", { hand_id: "g3" }), paint("髪", { hand_id: "g8" })]

describe("the person's strokes", () => {
  it("stay away once they were taken back", () => {
    const left = strip(copy, gone)
    expect(left.map((e) => ("layer" in e ? `${e.op} ${e.layer}` : e.op))).toEqual(["layer 手1", "paint 手1", "layer 使われた層", "layer 影", "layer 線", "paint 線", "layer 端が触れた層", "paint 線"])
    expect(left[5]).toMatchObject({ trims: [{ back: "p9" }] })
    expect(strip(copy, new Set())).toBe(copy)
    // The layer keeps the name that the person gave it, unless the agent uses it for another one.
    const names = (events: readonly DrawEvent[]) => events.flatMap((e) => (e.op === "layer" ? [e.layer] : []))
    expect(names(merge(upToDate(copy, renamed, gone), renamed))).toEqual(["髪", "使われた層", "影", "線", "端が触れた層"])
    expect(JSON.stringify(upToDate(copy, renamed, gone))).not.toContain("手1")
    expect(merge(upToDate(copy, renamed, gone), renamed).at(-1)).toMatchObject({ hand_id: "g8", layer: "髪" })
    const clash = upToDate([...copy, layer("髪")], renamed, gone)
    expect(merge(clash, renamed).at(-1)).toMatchObject({ hand_id: "g8", layer: "手1" })
  })

  it("never split a folder of the agent", () => {
    const result = merge(sorted, between)
    expect(result.find((e) => e.hand_id === "k1")).toMatchObject({ below: null })
    expect(result.find((e) => e.hand_id === "k2")).toMatchObject({ below: "後髪" })
    expect(result.find((e) => e.hand_id === "k3")).toMatchObject({ below: null })
    expect(result.some((e) => e.hand_id === "k4")).toBe(false)
    expect(result.some((e) => e.hand_id === "k5")).toBe(true)
  })

  it("survive when an agent rebuilds the drawing", () => {
    const result = merge(agent, hand)
    expect(result.filter((e) => e.hand_id === "h1")).toHaveLength(1)
    expect(result.find((e) => e.hand_id === "h2")).toMatchObject({ layer: "線" })
    expect(result.find((e) => e.hand_id === "h3")).toMatchObject({ below: null })
    expect(result.find((e) => e.hand_id === "h6")).toMatchObject({ layer: "手描き" })
    expect(result.some((e) => e.hand_id === "h7" || e.hand_id === "h8" || e.hand_id === "h5")).toBe(false)
    // Moving it there would leave the other strokes made by hand in a folder of the same name above.
    expect(result.some((e) => e.hand_id === "h11")).toBe(false)
    expect(commonPrefix(agent, result)).toBe(agent.length)
  })

  it("stay where they are when a layer beside them is deleted", () => {
    const order = (hand: DrawEvent[]) => merge([layer("A"), layer("B")], hand).reduce<Base[]>(stacked, []).map((b) => b.name)
    const made = (name: string, below: string | null) => layer(name, { below, hand_id: name })
    const sketch: DrawEvent[] = [
      made("消す層", "B"), made("下に置いた層", "消す層"), made("消す層の下", "B"),
      { op: "move", layer: "消す層の下", below: "下に置いた層", hand_id: "m1" },
      // Later the layer goes to the top, where nothing is above it.
      { op: "move", layer: "消す層", below: null, hand_id: "m2" },
      made("上の層の下", "消す層"),
    ]
    const before = order(sketch)
    expect(before).toEqual(["A", "消す層の下", "下に置いた層", "B", "上の層の下", "消す層"])
    const left = without([layer("A"), layer("B")], sketch, new Set(["消す層"]))
    expect(order(left)).toEqual(before.filter((n) => n !== "消す層"))
    // Two neighbors that go together are skipped as anchors.
    const both = without([layer("A"), layer("B")], sketch, new Set(["消す層", "下に置いた層"]))
    expect(order(both)).toEqual(["A", "消す層の下", "B", "上の層の下"])
  })

  it("are combined the same way for exported files", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "hand-"))
    const file = path.join(folder, "case.json")
    writeFileSync(file, JSON.stringify([{ agent, hand, gone: [] }, { agent: sorted, hand: between, gone: [] }, { agent: copy, hand: renamed, gone: [...gone] }, { agent: [...copy, layer("髪")], hand: renamed, gone: [...gone] }]))
    const code = "import json,sys;sys.path.insert(0,sys.argv[1]);from hand import merge,up_to_date;cases=json.load(open(sys.argv[2],encoding='utf-8'));json.dump([merge(up_to_date(d['agent'],d['hand'],set(d['gone'])),d['hand']) for d in cases],open(sys.argv[2]+'.out','w',encoding='utf-8'))"
    execFileSync("python3", ["-B", "-c", code, path.join(root, "engine"), file])
    const combined = JSON.parse(readFileSync(`${file}.out`, "utf8"))
    rmSync(folder, { recursive: true })
    expect(combined).toEqual([merge(agent, hand), merge(sorted, between), merge(upToDate(copy, renamed, gone), renamed), merge(upToDate([...copy, layer("髪")], renamed, gone), renamed)])
  })
})

describe("pen input", () => {
  const wobble = Array.from({ length: 160 }, (_, i) => ({ x: i * 3, y: 100 + 60 * Math.sin(i / 40) + (i % 2 ? 1.6 : -1.6), pressure: 0.2 + 0.6 * Math.sin((i / 159) * Math.PI) }))

  it("becomes a smooth cubic path that keeps both ends", () => {
    const s = strokeFrom(wobble, { brush: "pencil", width: 8, steady: 6, pen: true, minimum: 0.1 })
    expect(s?.path).toMatch(/^M0,98\.4C/)
    expect(s?.path.match(/C/g)?.length).toBeLessThan(12)
    expect(s?.path).not.toMatch(/[LQ]/)
    expect(Math.max(...(s?.pressure ?? []))).toBeGreaterThan(0.7)
    expect(s?.pressure?.[0]).toBeLessThan(0.4)
  })

  it("removes tremor but not corners", () => {
    const ideal = (x: number) => 100 + 60 * Math.sin(x / 120)
    const smooth = stabilize(wobble.map((p) => [p.x, p.y]), 6).filter((p) => p[0] > 30 && p[0] < 440)
    expect(Math.max(...smooth.map((p) => Math.abs(p[1] - ideal(p[0]))))).toBeLessThan(0.4)
    const corner: [number, number][] = [...Array.from({ length: 40 }, (_, i): [number, number] => [i * 3, 0]), ...Array.from({ length: 40 }, (_, i): [number, number] => [117, (i + 1) * 3])]
    const kept = stabilize(corner, 6)
    expect(Math.min(...kept.map((p) => Math.hypot(p[0] - 117, p[1])))).toBeLessThan(1.2)
  })

  it("leaves a dot for a tap and a taper without pressure", () => {
    const dot = strokeFrom([{ x: 5, y: 5, pressure: 0.5 }], { brush: "round", width: 10, steady: 0, pen: true, minimum: 0 })
    expect(dot?.pressure).toEqual([0.5, 0.5])
    const mouse = strokeFrom(wobble, { brush: "real_g_pen", width: 6, steady: 3, pen: false, minimum: 0 })
    expect(mouse?.pressure?.[0]).toBeLessThan(0.3)
  })
})

describe("bucket fill", () => {
  const [w, h] = [80, 60]
  /** A dark frame with an opening of the given height on its right side. */
  const frame = (opening: number) => {
    const data = new Uint8ClampedArray(w * h * 4)
    for (let y = 10; y < 50; y++) {
      for (let x = 10; x < 60; x++) {
        const edge = x < 12 || x >= 58 || y < 12 || y >= 48
        const gap = x >= 58 && Math.abs(y - 30) < opening / 2
        if (edge && !gap) data.set([20, 20, 20, 255], 4 * (y * w + x))
      }
    }
    return data
  }

  it("stays inside closed lines and closes small gaps", () => {
    const closed = flood(frame(0), w, h, 30, 30, { tolerance: 40, gap: 0, grow: 1 }) as Float32Array
    expect(closed[30 * w + 30]).toBe(1)
    expect(closed[5 * w + 5]).toBe(0)
    expect(closed[30 * w + 11]).toBeGreaterThan(0)
    const leaked = flood(frame(5), w, h, 30, 30, { tolerance: 40, gap: 0, grow: 0 }) as Float32Array
    expect(leaked[5 * w + 5]).toBe(1)
    const held = flood(frame(5), w, h, 30, 30, { tolerance: 40, gap: 8, grow: 0 }) as Float32Array
    expect(held[5 * w + 5]).toBe(0)
    expect(held[13 * w + 13]).toBeGreaterThan(0)
  })

  it("is stored as a grayscale image at document size", async () => {
    const cover = flood(frame(0), w, h, 30, 30, { tolerance: 40, gap: 0, grow: 0 }) as Float32Array
    const region = await regionMask(cover, w, h, 160, 120)
    expect(region?.rect[2]).toBeGreaterThan(88)
    const png = Buffer.from(region?.mask ?? "", "base64")
    expect(png.subarray(1, 4).toString()).toBe("PNG")
    expect(png[25]).toBe(0)
  })
})
