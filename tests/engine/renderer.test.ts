import { beforeAll, describe, expect, it } from "vitest"
import { type Host, Renderer } from "@/engine/renderer"
import type { MarkEvent } from "@/engine/types"
import { difference, fixture, nodeHost, pixels, png } from "./host"

let host: Host
beforeAll(async () => {
  host = await nodeHost()
})

function render(name: string) {
  const history = fixture(name)
  const r = new Renderer(host, history.width, history.height)
  r.append(history.events)
  return r
}

describe("the on-screen renderer matches the skill's export", () => {
  for (const name of ["layers", "modes", "cuts", "merges", "masks", "brushes"]) {
    it(name, () => {
      const r = render(name).advance()
      const d = difference(pixels(host, r.picture()), png(host, name))
      console.log(name, d)
      expect(d.mean).toBeLessThan(1)
      expect(d.visible).toBeLessThan(0.002)
      r.dispose()
    })
  }
})

describe("stepping through a drawing", () => {
  it("returns to the same picture after going back to a checkpoint", () => {
    for (const name of ["layers", "cuts"]) {
      const r = render(name)
      const end = r.events.length
      r.advance(3)
      const start = r.checkpoint()
      r.advance(5)
      const middle = r.checkpoint()
      r.advance(end)
      const last = pixels(host, r.picture()).slice()
      r.restore(start)
      r.advance(5)
      const again = pixels(host, r.picture()).slice()
      r.restore(middle)
      expect(difference(pixels(host, r.picture()), again).mean).toBe(0)
      r.advance(end)
      expect(difference(pixels(host, r.picture()), last).mean).toBe(0)
      Renderer.discard(start)
      Renderer.discard(middle)
      r.dispose()
    }
  })

  it("keeps the picture when a layer gets another name, wherever the drawing stands", () => {
    for (const { name, layer, states } of [
      { name: "layers", layer: "線", states: [0, 3, 6, 9, 14, 29] },
      { name: "cuts", layer: "奥", states: [0, 1, 2, 4, 5, 6] },
    ]) {
      for (const now of states) {
        const r = render(name)
        const saved = states.map((cursor) => r.advance(cursor).checkpoint())
        r.restore(saved[states.indexOf(now)])
        const before = pixels(host, r.picture()).slice()
        r.rename(layer, "別の名前", saved)
        r.dirty = r.full
        expect(difference(pixels(host, r.picture()), before).mean).toBe(0)
        expect(JSON.stringify(r.events)).not.toContain(`"${layer}"`)
        // A drawing that had this name from the beginning, with one more stroke on that layer.
        const more: MarkEvent = { op: "paint", layer: "別の名前", path: "M40 60C120 20 200 200 360 240", width: 18, pressure: null, color: "#c04030", opacity: 1, blur: 0, erase: false }
        const fresh = new Renderer(host, r.docWidth, r.docHeight)
        fresh.append([...r.events, more])
        const wanted = pixels(host, fresh.advance().picture()).slice()
        r.append([more])
        for (const state of [null, ...saved]) {
          if (state) r.restore(state)
          r.advance()
          expect(difference(pixels(host, r.picture()), wanted).mean).toBe(0)
        }
        for (const state of saved) Renderer.discard(state)
        fresh.dispose()
        r.dispose()
      }
    }
    // Cuts are only carried out once the pixels are needed.
    const [cut, wanted] = [render("cuts").advance(5), render("cuts").advance(5)]
    cut.rename("奥", "別の名前", [])
    expect(difference(pixels(host, cut.picture()), pixels(host, wanted.picture())).mean).toBe(0)
    cut.dispose()
    wanted.dispose()
  })

  it("shows a stroke while it is drawn without changing the layer", () => {
    const r = render("layers").advance()
    const before = pixels(host, r.picture()).slice()
    const mark: MarkEvent = {
      op: "paint", layer: "上の層", path: "M40 60C120 20 200 200 360 240", width: 18,
      pressure: [0.2, 1, 0.4], color: "#101010", opacity: 1, blur: 0, erase: false,
    }
    const { picture, tip } = r.preview(mark, 0.5)
    expect(difference(pixels(host, picture), before).mean).toBeGreaterThan(0.5)
    expect(tip?.[0]).toBeGreaterThan(80)
    expect(difference(pixels(host, r.picture()), before).mean).toBe(0)
    r.dispose()
  })

  it("draws the same picture when events arrive one by one", () => {
    const history = fixture("layers")
    const r = new Renderer(host, history.width, history.height)
    for (const e of history.events) {
      r.append([e])
      r.advance()
      r.picture()
    }
    expect(difference(pixels(host, r.picture()), png(host, "layers")).mean).toBeLessThan(1)
    r.dispose()
  })

  it("lists thumbnails and layers under a point", () => {
    const r = render("layers").advance()
    expect(r.thumbnail(["髪"], 40, "pixels")?.data.some((v) => v > 0)).toBe(true)
    expect(r.layersAt([90, 100, 110, 120])).toContain("髪")
    r.dispose()
  })
})
