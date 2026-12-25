import { describe, expect, it } from "vitest"
import { tears } from "@/engine/order"
import type { LayerRow } from "@/studio/canvas"
import { layerTree } from "@/studio/tree"

const row = (name: string, folder: string, visible = true) =>
  ({ name, folder: folder ? folder.split("/") : [], clip: null, mode: "normal", opacity: 1, visible, mask: false, byHand: false, revision: 0 }) as unknown as LayerRow

// Back to front, as the renderer lists them. The brows are drawn after both eyes.
const rows = [
  row("顔の地色", "ベタ/肌"),
  row("左の虹彩", "表情/画面左"),
  row("右の虹彩", "表情/画面右"),
  row("左の眉", "表情/画面左", false),
  row("右の眉", "表情/画面右"),
  row("メモ", ""),
]

describe("layer list", () => {
  it("gives every line its own key when a folder comes back", () => {
    const keys = layerTree(rows, () => true).map((i) => i.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys.slice(0, 3)).toEqual(["layer:メモ", "表情", "表情/画面右"])
  })

  it("hides everything inside a closed folder", () => {
    const items = layerTree(rows, () => false)
    expect(items.map((i) => i.key)).toEqual(["layer:メモ", "表情", "ベタ"])
    const face = items[1]
    expect(face.kind === "folder" && face.layers).toEqual(["右の眉", "左の眉", "右の虹彩", "左の虹彩"])
  })

  it("shows a folder as visible while any layer in it is", () => {
    const left = layerTree(rows, () => true).filter((i) => i.kind === "folder" && i.path === "表情/画面左")
    expect(left.map((i) => i.kind === "folder" && i.visible)).toEqual([false, true])
  })

  it("counts folders that are torn apart", () => {
    expect(tears(rows.slice(0, 3))).toBe(0)
    expect(tears(rows)).toBe(2)
  })
})
