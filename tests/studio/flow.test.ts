/**
 * Leads artworks through their stages with the real session and canvas code,
 * while agents, drives and people behave in ways that are hard to time by hand.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"
import type { DrawEvent, LayerEvent, MarkEvent } from "@/engine/types"
import type { Project } from "@/lib/types"
import { useApp } from "@/state/app"
import * as canvas from "@/studio/canvas"
import * as session from "@/studio/session"
import { type Agent, agents, desk, get, publish, put, reset, wait } from "./stand-in/desk"
import { portrait, redraw } from "./stand-in/stage"

vi.mock("@/lib/bridge", async (original) => ({ ...(await original<object>()), bridge: (await import("./stand-in/desk")).bridge }))
vi.mock("@/engine/stage", () => import("./stand-in/stage"))
vi.mock("@/engine/canvaskit", () => ({ loadCanvasKit: async () => ({}) }))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), message: vi.fn() } }))

// Everything the app waits for passes forty times as fast.
const real = globalThis.setTimeout
vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => real(f, ms / 40))
vi.stubGlobal("matchMedia", () => ({ matches: false }))
vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }))
vi.stubGlobal("document", { documentElement: {} })
vi.spyOn(console, "error").mockImplementation(() => {})

const ART = "/art/絵"
const layer = (name: string, more: Partial<LayerEvent> = {}): LayerEvent => ({ op: "layer", layer: name, clip: null, below: null, mode: "normal", opacity: 1, visible: true, ...more })
const paint = (name: string, more: Partial<MarkEvent> = {}): MarkEvent => ({ op: "paint", layer: name, path: "M0,0C1,1 2,2 3,3", width: 2, pressure: null, color: "#000", opacity: 1, blur: 0, erase: false, ...more })
const drawn = [layer("線", { folder: "線画" }), paint("線")]
const mine = [layer("手描き 1", { hand_id: "h1" }), paint("手描き 1", { hand_id: "h2" })]
const roughs = ["A", "B", "C"].map((id) => ({ id, title: id, note: "", image: `concept/${id}.png` }))
const record = (events: DrawEvent[]) => ({ version: 1, width: 1000, height: 1000, events })
const note = { id: "n1", paths: ["M10,10L20,20"], area: { x: 10, y: 10, width: 10, height: 10 }, text: "目を大きく", sent: false }

const state = (more: Partial<Project> = {}): Project => ({
  version: 1, title: "絵", created: 1, canvas: { width: 1000, height: 1000 },
  brief: { wish: "月夜の階段", references: [], framing: "auto", background: "none", brush: "auto", finish: "anime", checks: "both" },
  phase: "done", waiting: false, agent: "claude", image: "codex", session: { profile: "claude", id: "s1" }, chosen: "A", main: "concept/flat.png",
  restored: false, notes: [], versions: [], task: null, queue: [], ...more,
})
const free = (more: Partial<Project> = {}) => state({ phase: "free", session: null, chosen: null, main: null, ...more })

async function open(project: Project, { agent = [], hand = [] }: { agent?: DrawEvent[]; hand?: DrawEvent[] } = {}) {
  put(ART, ".studio/project.json", project)
  put(ART, ".studio/agent.json", record(agent))
  put(ART, ".studio/hand.json", record(hand))
  put(ART, "concept/roughs.json", roughs, Date.now() - 9e6)
  expect(await session.openDrawing(ART)).toBe(true)
}

const now = () => session.useStudio.getState()
const project = () => now().project as Project
const words = () => now().chat.map((c) => ("text" in c ? c.text : "")).join("\n")
const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true), { timeout: 3000, interval: 1 })
/** The agent at work, once it has started. */
async function agent(count: number): Promise<Agent> {
  await until(() => agents.length >= count)
  return agents[count - 1]
}
const rest = () => until(() => now().run === null)

canvas.attach({} as HTMLCanvasElement)
useApp.setState((s) => ({
  report: { claude: { found: true, path: null, version: null, ready: true }, codex: { found: true, path: null, version: null, ready: true }, engine: true },
  settings: {
    ...s.settings, agent: "claude", image: "codex",
    agents: (["claude", "codex", "custom"] as const).map((kind) => ({ id: kind, name: kind, kind, args: [], env: {}, format: "text" as const })),
    images: [{ id: "codex", name: "Codex", kind: "codex", headers: {} }],
  },
}))

beforeEach(async () => {
  await session.closeDrawing(true)
  reset()
  portrait.delay = 0
  redraw.delay = () => 0
})

describe("what belongs to the person", () => {
  it("stays theirs when the picture goes back to a version", async () => {
    await open(free(), { hand: mine })
    await session.snapshot("残した版", true)
    canvas.addLayer()
    await session.restoreVersion(project().versions[0])
    expect(canvas.handEvents()).toEqual(mine)
    expect(canvas.agentEvents()).toEqual([])
    await wait(120)
    expect(canvas.useCanvas.getState()).toMatchObject({ canUndo: true, rows: [{ name: "手描き 1", byHand: true }] })
    await session.flush()
    expect(get<{ events: unknown[] }>(ART, ".studio/hand.json")?.events).toHaveLength(2)
  })

  it("is never replaced by an empty page when it cannot be read", async () => {
    await open(state(), { agent: drawn, hand: mine })
    await session.closeDrawing()
    desk.offline.add(".studio/hand.json")
    expect(await session.openDrawing(ART)).toBe(false)
    expect(now().path).toBeNull()
    desk.offline.clear()
    expect(await session.openDrawing(ART)).toBe(true)
    expect(canvas.handEvents()).toHaveLength(2)
    await session.closeDrawing()
    // A file that was never written is no problem.
    desk.files.delete(`${ART}|.studio/hand.json`)
    expect(await session.openDrawing(ART)).toBe(true)
  })

  const draw = (layer?: string) => {
    if (layer) canvas.useCanvas.setState({ active: layer })
    const pending = canvas.beginStroke()
    if (typeof pending === "string") throw new Error(pending)
    canvas.endStroke([{ x: 10, y: 10, pressure: 0.5 }, { x: 40, y: 20, pressure: 0.6 }, { x: 90, y: 60, pressure: 0.5 }], pending, true)
    return canvas.handEvents().at(-1)?.hand_id
  }
  /** Another version of the agent, made from a copy of the page. */
  const answer = (page: DrawEvent[], seed: number) => canvas.updateAgent(record([...page, layer("足した線", { folder: "線画" }), paint("足した線", { seed })]) as never, true)

  it("does not return once it was taken back, although the agent still has it", async () => {
    await open(free(), { hand: mine })
    const second = draw("手描き 1")
    const page = canvas.composed().events
    expect(page).toHaveLength(3)
    canvas.undo()
    await answer(page, 1)
    expect(canvas.composed().events.map((e) => e.hand_id)).toEqual(["h1", "h2", undefined, undefined])
    // The choice is part of the artwork.
    await session.closeDrawing()
    expect(get<{ gone: string[] }>(ART, ".studio/hand.json")?.gone).toEqual([second])
    await session.openDrawing(ART)
    await answer(page, 2)
    expect(canvas.composed().events.some((e) => e.hand_id === second)).toBe(false)
  })

  it("keeps its layer when that got another name meanwhile", async () => {
    await open(free(), { hand: mine })
    const page = canvas.composed().events
    await wait(120)
    canvas.renameLayer("手描き 1", "髪の下描き")
    await answer(page, 1)
    await wait(120)
    const later = draw("髪の下描き")
    await answer(page, 2)
    await canvas.settle()
    await wait(120)
    const places = canvas.composed().events.filter((e) => e.op === "paint" && e.hand_id).map((e) => "layer" in e && e.layer)
    expect(places).toEqual(["髪の下描き", "髪の下描き"])
    expect(canvas.composed().events.some((e) => e.hand_id === later)).toBe(true)
    expect(canvas.useCanvas.getState().rows.map((r) => r.name)).toEqual(["髪の下描き", "足した線"])
  })

  it("shows a new name even if the agent redraws the picture at that moment", async () => {
    await open(state(), { agent: drawn, hand: mine })
    await wait(120)
    redraw.delay = () => 800
    const update = canvas.updateAgent(record([layer("線", { folder: "線画" }), paint("線", { seed: 1 })]) as never, true)
    await wait(100)
    canvas.renameLayer("手描き 1", "髪の下描き")
    redraw.delay = () => 0
    await update
    await wait(1500)
    expect(canvas.useCanvas.getState().rows.map((r) => r.name)).toEqual(["線", "髪の下描き"])
    expect(canvas.currentStage()?.renderer?.events).toEqual(canvas.composed().events)
  })

  it("shows a new name even if the picture is put in order at that moment", async () => {
    await open(state(), { agent: drawn, hand: mine })
    await wait(120)
    // The new line of the agent is on top until the picture is drawn again.
    await canvas.updateAgent(record([...drawn, paint("線", { seed: 1 })]) as never, true)
    redraw.delay = () => 1500
    const settled = canvas.settle()
    await wait(100)
    canvas.renameLayer("手描き 1", "髪の下描き")
    redraw.delay = () => 0
    await settled
    expect(canvas.currentStage()?.renderer?.events).not.toEqual(canvas.composed().events)
    await wait(1500)
    expect(canvas.currentStage()?.renderer?.events).toEqual(canvas.composed().events)
  })

  it("can be deleted although the agent is just taking it over", async () => {
    await open(state(), { agent: drawn, hand: mine })
    await wait(120)
    redraw.delay = () => 800
    // The agent has changed its own line, and its record has the person's layer as well.
    const update = canvas.updateAgent(record([layer("線", { folder: "線画" }), paint("線", { seed: 1 }), ...mine]) as never, true)
    await wait(100)
    canvas.deleteLayer("手描き 1")
    redraw.delay = () => 0
    await update
    await wait(1500)
    expect(canvas.composed().events.map((e) => ("layer" in e ? e.layer : ""))).toEqual(["線", "線"])
    expect(canvas.currentStage()?.renderer?.events).toEqual(canvas.composed().events)
  })

  it("is undone step by step, but not beyond what the agent has taken over", async () => {
    await open(free())
    canvas.addLayer()
    await wait(120)
    draw("レイヤー 1")
    canvas.undo()
    // The layer was added on purpose, so it is a step of its own.
    expect(canvas.handEvents().map((e) => e.op)).toEqual(["layer"])
    canvas.undo()
    expect(canvas.handEvents()).toEqual([])
    canvas.useCanvas.setState({ active: null })
    draw()
    // This one was only made for the stroke.
    expect(canvas.handEvents().map((e) => e.op)).toEqual(["layer", "paint"])
    canvas.undo()
    expect(canvas.handEvents()).toEqual([])
    canvas.redo()
    const [own, stroke] = canvas.handEvents()
    await answer([own], 1)
    canvas.undo()
    expect(canvas.handEvents()).toEqual([own])
    canvas.undo()
    expect(canvas.handEvents()).toEqual([own])
    canvas.redo()
    expect(canvas.handEvents()).toEqual([own, stroke])
  })

  it("is saved in between when someone draws without a pause", async () => {
    await open(free(), { hand: mine })
    await wait(700)
    const file = (name: string) => desk.files.get(`${ART}|.studio/${name}`)
    const saved = () => get<{ events: unknown[] }>(ART, ".studio/hand.json")?.events.length
    const before = file("thumbnail.png")
    for (let i = 0; i < 60 && saved() === 2; i++) {
      draw("手描き 1")
      await wait(160)
    }
    expect(saved()).toBeGreaterThan(2)
    expect(file("thumbnail.png")).toBe(before)
    // The small picture follows once the hand rests.
    await wait(900)
    expect(saved()).toBe(canvas.handEvents().length)
    expect(file("thumbnail.png")).not.toBe(before)
  })

  it("comes back when a layer was deleted by mistake, also while the agent draws", async () => {
    await open(state(), { agent: drawn, hand: mine })
    await wait(120)
    draw("手描き 1")
    const before = canvas.handEvents()
    const page = canvas.composed().events
    canvas.deleteLayer("手描き 1")
    expect(canvas.handEvents()).toEqual([])
    await answer(page, 1)
    await wait(120)
    expect(canvas.useCanvas.getState()).toMatchObject({ canUndo: true, rows: [{ name: "線" }, { name: "足した線" }] })
    canvas.undo()
    expect(canvas.handEvents()).toEqual(before)
    expect(canvas.useCanvas.getState().active).toBe("手描き 1")
    await wait(1500)
    expect(canvas.currentStage()?.renderer?.events).toEqual(canvas.composed().events)
    expect(canvas.composed().events.filter((e) => e.hand_id).map((e) => e.hand_id)).toEqual(before.map((e) => e.hand_id))
    canvas.redo()
    expect(canvas.handEvents()).toEqual([])
    canvas.undo()
    await session.closeDrawing()
    expect(get<{ events: unknown[]; gone: unknown[] }>(ART, ".studio/hand.json")).toMatchObject({ events: before, gone: [] })
  })

  it("can be taken back and done again step by step, whatever the steps are", async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const roll = dice(seed)
      const pick = <T>(list: T[]) => list[Math.floor(roll() * list.length)]
      await open(free(), { hand: mine })
      await wait(120)
      const look = () => JSON.stringify(canvas.handEvents())
      const past: string[] = [JSON.stringify([]), JSON.stringify(mine.slice(0, 1))]
      let future: string[] = []
      for (let i = 0; i < 50; i++) {
        const before = look()
        const count = canvas.handEvents().length
        const dial = roll()
        if (dial < 0.3) {
          canvas.undo()
          const expected = past.pop()
          if (expected !== undefined) future.push(before)
          expect(look(), `${seed}/${i} undo`).toBe(expected ?? before)
        } else if (dial < 0.45) {
          canvas.redo()
          const expected = future.pop()
          if (expected !== undefined) past.push(before)
          expect(look(), `${seed}/${i} redo`).toBe(expected ?? before)
        } else {
          const { rows } = canvas.useCanvas.getState()
          const change = () => canvas.changeLayer(pick(rows).name, pick([{ visible: roll() < 0.5 }, { opacity: roll() }]))
          const ways: (() => unknown)[] = [canvas.addLayer, () => canvas.useCanvas.setState({ active: null }), () => draw()]
          const shown = rows.filter((r) => r.visible)
          if (rows.length) ways.push(change, () => canvas.addClipped(pick(rows).name), () => canvas.moveLayer(pick(rows).name, pick([null, ...rows.map((r) => r.name)])))
          if (rows.length) ways.push(() => canvas.deleteLayer(pick(rows).name), () => canvas.renameLayer(pick(rows).name, `名前 ${i}`))
          if (shown.length) ways.push(() => draw(pick(shown).name), () => draw(pick(shown).name))
          const { active } = canvas.useCanvas.getState()
          const hidden = rows.some((r) => r.name === active && !r.visible)
          const way = pick(ways)
          if (hidden) canvas.useCanvas.setState({ active: null })
          way()
          // Moving a slider on is no step of its own.
          if (look() !== before && !(way === change && canvas.handEvents().length === count)) past.push(before)
          if (look() !== before) future = []
        }
        await wait(120)
        expect(canvas.useCanvas.getState(), `${seed}/${i}`).toMatchObject({ canUndo: past.length > 0, canRedo: future.length > 0 })
      }
      await wait(700)
      expect(canvas.currentStage()?.renderer?.events).toEqual(canvas.composed().events)
      await session.closeDrawing(true)
    }
  })

  it("continues from a version in the middle of the work", async () => {
    await open(state({ phase: "draw" }), { agent: drawn })
    await session.snapshot("途中", true)
    await session.restoreVersion(project().versions[0])
    expect(project().phase).toBe("draw")
    expect(now().chat.at(-1)).toMatchObject({ action: "retry" })
    void session.continueWork()
    expect((await agent(1)).turn.prompt).toMatch(/^今の絵は `.studio\/canvas.json` です/)
  })
})

describe("a request", () => {
  it("is asked again as a whole when the tool forgot the conversation", async () => {
    await open(state({ agent: "codex", session: { profile: "codex", id: "old" } }), { agent: drawn })
    await session.say("肩の影を消して")
    const first = await agent(1)
    expect(first.turn.session).toBe("old")
    first.end("forgotten", "no rollout found for thread id 1")
    const second = await agent(2)
    expect(second.turn.session).toBeNull()
    expect(second.turn.prompt).toMatch(/## 描きたい絵\n月夜の階段[^]*## 直してほしいこと\n肩の影を消して/)
    expect(words()).not.toContain("接続が途中で切れました")
  })

  it("keeps its wishes and marks when another tool takes over", async () => {
    await open(state({ notes: [note] }), { agent: drawn })
    await session.say("髪を短くして")
    const first = await agent(1)
    first.answer()
    await session.say("リボンは赤で")
    expect(first.listen()).toHaveLength(1)
    first.end("limit", "You've hit your limit")
    await rest()
    session.changeProfile({ agent: "codex" })
    void session.continueWork()
    const { prompt } = (await agent(2)).turn
    for (const part of ["月夜の階段", "髪を短くして", "リボンは赤で", "目を大きく", ".studio/notes/n1.png", "x 10, y 10", "前回は途中で止まりました"]) expect(prompt).toContain(part)
  })

  it("reaches a command without a memory at every turn", async () => {
    await open(state({ agent: "custom", phase: "roughs", waiting: true, session: null, main: null }))
    void session.chooseRough(roughs[1], "髪を短くして")
    const first = await agent(1)
    first.answer()
    first.end()
    const second = await agent(2)
    expect(second.turn.prompt).toContain("髪を短くして")
    expect(second.turn.prompt).toContain("concept/flat.png` がまだありません")
  })

  it("is sent once, however often the button is pressed", async () => {
    portrait.delay = 60
    await open(state({ notes: [note] }), { agent: drawn })
    void session.say("")
    void session.say("")
    await agent(1)
    await wait(400)
    expect(agents).toHaveLength(1)
    expect(now().chat.filter((c) => c.kind === "me")).toHaveLength(1)
    expect(project().versions).toHaveLength(1)
    expect(project().queue).toEqual([])
  })

  it("keeps the words written for a sketch, however often the button is pressed", async () => {
    portrait.delay = 60
    await open(free(), { hand: mine })
    void session.inkMyRough("夜空を背景に")
    void session.inkMyRough("")
    await agent(1)
    await wait(200)
    expect(project().brief.wish).toBe("夜空を背景に")
    expect(now().chat.filter((c) => c.kind === "me")).toHaveLength(1)
  })

  it("goes along to the next stage when it never arrived", async () => {
    desk.play = (a) => agents.length === 1 && a.end("failed", "socket closed")
    await open(state({ phase: "roughs", waiting: true, main: null, session: null }))
    void session.chooseRough(roughs[0])
    await agent(1)
    await rest()
    desk.play = (a) => a.end("failed", "socket closed")
    void session.say("髪は風になびかせて")
    await agent(2)
    await rest()
    session.useStudio.setState({ project: { ...project(), main: "concept/flat.png", waiting: true, task: null } })
    desk.play = () => {}
    void session.approveMain()
    const third = await agent(3)
    expect(third.turn.prompt).toContain("髪は風になびかせて")
    expect(project().queue).toHaveLength(1)
    // From the first answer on it counts as told, and only another tool needs to hear it again.
    third.answer()
    expect(project().queue).toEqual([])
    third.end("limit", "You've hit your limit")
    await rest()
    session.changeProfile({ agent: "custom" })
    void session.continueWork()
    expect((await agent(4)).turn.prompt.split("髪は風になびかせて")).toHaveLength(2)
  })

  it("comes back when a sketch could not be handed over", async () => {
    await open(free(), { hand: mine })
    desk.full = true
    expect(await session.inkMyRough("夜空を背景に")).toBe(false)
    expect(project()).toMatchObject({ phase: "free", task: null })
    desk.full = false
    expect(await session.inkMyRough("夜空を背景に")).toBe(true)
    expect((await agent(1)).turn.prompt).toContain("夜空を背景に")
  })

  it("written right after handing over a sketch waits for its turn", async () => {
    portrait.delay = 200
    await open(free(), { hand: mine })
    void session.inkMyRough("夜空を背景に")
    void session.say("星は多めに")
    const first = await agent(1)
    expect(first.turn.prompt).toContain("夜空を背景に")
    await until(() => first.inbox.length === 1 || first.turn.prompt.includes("星は多めに"))
    expect(project().phase).toBe("draw")
  })

  it("is still there after leaving at once", async () => {
    desk.delay.write = 600
    await open(state({ notes: [note] }), { agent: drawn })
    void session.say("")
    await session.closeDrawing()
    desk.delay.write = 0
    expect(agents.filter((a) => !a.over)).toHaveLength(0)
    await session.openDrawing(ART)
    expect(now().chat.at(-1)).toMatchObject({ action: "retry" })
    void session.continueWork()
    expect((await agent(1)).turn.prompt).toContain("目を大きく")
  })
})

describe("the end of a stage", () => {
  const flat = "concept/flat.png"

  it("is not reached with files from an earlier attempt", async () => {
    await open(state({ phase: "main", waiting: true }), { agent: drawn })
    put(ART, flat, "old", Date.now() - 1000 * 60 * 30)
    put(ART, "final/art.json", record(drawn), Date.now() - 1000 * 60 * 30)
    void session.reviseMain("もっと近くから")
    for (const n of [1, 2]) (await agent(n)).end()
    const third = await agent(3)
    expect(project()).toMatchObject({ phase: "main", waiting: false })
    put(ART, flat, "new")
    third.end()
    await until(() => project().waiting)
    void session.approveMain()
    const fourth = await agent(4)
    fourth.answer()
    fourth.end()
    const fifth = await agent(5)
    expect(project().phase).toBe("draw")
    put(ART, "final/art.json", record([...drawn, paint("線")]))
    fifth.end()
    await until(() => words().includes("完成しました。"))
    expect(project()).toMatchObject({ phase: "done", task: null })
  })

  it("is noticed later when the app was closed before", async () => {
    const yesterday = Date.now() - 1000 * 60 * 60 * 20
    await open(state({ phase: "draw", task: { job: "draw", since: yesterday, wish: "", request: "清書", open: null, begun: true } }), { agent: drawn })
    put(ART, "final/art.json", record(drawn), yesterday + 1000 * 60 * 60)
    void session.continueWork()
    ;(await agent(1)).end()
    await until(() => project().phase === "done")
    expect(agents).toHaveLength(1)
  })

  it("needs new ideas after others were asked for", async () => {
    await open(state({ phase: "roughs", waiting: true }))
    for (const r of roughs) put(ART, r.image, "old", Date.now() - 1000 * 60 * 30)
    void session.askMoreRoughs("")
    const first = await agent(1)
    first.answer()
    first.end()
    const second = await agent(2)
    for (const r of roughs) put(ART, r.image, "new")
    second.end()
    await until(() => project().waiting)
    expect(agents).toHaveLength(2)
  })
})

describe("stopping and leaving", () => {
  it("counts in the moment in which the agent ends by itself", async () => {
    await open(state({ phase: "draw", task: { job: "draw", since: Date.now(), wish: "", request: "清書", open: null, begun: true } }), { agent: drawn })
    void session.continueWork()
    const first = await agent(1)
    first.end()
    await session.stop()
    await rest()
    await wait(800)
    expect(agents).toHaveLength(1)
    expect(now().chat.at(-1)).toMatchObject({ action: "retry" })
  })

  it("lets the person decide when everything was complete already", async () => {
    await open(state({ phase: "roughs", brief: { ...state().brief, checks: "none" }, task: { job: "roughs", since: Date.now(), wish: "", request: "ラフ", open: null, begun: true } }))
    void session.continueWork()
    const first = await agent(1)
    for (const r of roughs) put(ART, r.image, "new")
    first.end()
    await session.stop()
    await until(() => project().waiting)
    expect(agents).toHaveLength(1)
  })

  it("keeps an agent from starting afterwards", async () => {
    // The start waits for the same drive as the farewell, and gets there first.
    desk.slow = (file) => (file === ".studio/project.json" ? 400 : 0)
    await open(state(), { agent: drawn })
    void session.say("肩の影を消して")
    await until(() => desk.files.has(`${ART}|.studio/canvas.json`))
    await session.goHome()
    await wait(800)
    expect(agents.filter((a) => !a.over)).toHaveLength(0)
  })

  it("does not hide that the work was just completed", async () => {
    await open(state({ phase: "draw", task: { job: "draw", since: Date.now(), wish: "", request: "清書", open: null, begun: true } }), { agent: drawn })
    void session.continueWork()
    const first = await agent(1)
    first.answer()
    put(ART, "final/art.json", record(drawn))
    first.end()
    await session.goHome()
    await session.openDrawing(ART)
    expect(project()).toMatchObject({ phase: "done", task: null })
    expect(words()).toContain("完成しました。")
  })

  it("stays with the artwork when the person decides so while it is saved", async () => {
    await open(state(), { agent: drawn })
    canvas.addLayer()
    desk.delay.write = 300
    const closing = session.closeDrawing()
    await wait(100)
    session.stay()
    expect(await closing).toBe(false)
    expect(now().path).toBe(ART)
    expect(canvas.handEvents()).toHaveLength(1)
  })
})

describe("a page that had to be loaded again", () => {
  const before = async () => {
    await open(state({ phase: "draw", task: { job: "draw", since: Date.now(), wish: "", request: "清書", open: null, begun: true } }), { agent: drawn, hand: mine })
    await session.closeDrawing()
  }
  const ready = Promise.resolve()

  it("returns to the artwork, and waits when the person had stopped the work", async () => {
    await before()
    await session.comeBack(ready)
    expect(now().path).toBeNull()
    desk.rescued = { project: ART, working: false }
    await session.comeBack(ready)
    expect(now().path).toBe(ART)
    expect(now().chat.at(-1)).toMatchObject({ action: "retry" })
    expect(canvas.handEvents()).toEqual(mine)
    await wait(800)
    expect(agents).toHaveLength(0)
  })

  it("has the agent go on that was at work, but only in the same artwork", async () => {
    await before()
    desk.rescued = { project: null, working: true }
    await session.comeBack(ready)
    await wait(800)
    expect(now().path).toBeNull()
    expect(agents).toHaveLength(0)
    desk.rescued = { project: ART, working: true }
    await session.comeBack(ready)
    const again = await agent(1)
    expect(again.turn.prompt).toContain("前回は途中で止まりました。")
    expect(now().run?.job).toBe("draw")
  })
})

describe("another composition", () => {
  const start = async () => {
    portrait.delay = 200
    await open(state({ phase: "main", waiting: true }), { agent: drawn })
    void session.approveMain()
    await wait(40)
  }

  it("does not start when the person chose to pick another idea meanwhile", async () => {
    await start()
    session.backToRoughs()
    await wait(800)
    expect(agents).toHaveLength(0)
    expect(project()).toMatchObject({ phase: "roughs", waiting: true })
    expect(canvas.agentEvents()).toHaveLength(2)
  })

  it("takes along a wish that came meanwhile", async () => {
    await start()
    void session.say("髪は風になびかせて")
    const first = await agent(1)
    first.answer()
    await until(() => first.inbox.length === 1 || first.turn.prompt.includes("髪は風になびかせて"))
    first.listen()
    expect(project()).toMatchObject({ phase: "draw", queue: [] })
    expect(project().task?.request).toContain("髪は風になびかせて")
    expect(agents).toHaveLength(1)
  })
})

/** Numbers that look random and are the same in every run. */
function dice(seed: number) {
  let s = seed
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}

describe("whatever happens in whatever order", () => {
  const problems: string[] = []
  process.on("unhandledRejection", (e) => problems.push(`unhandled: ${JSON.stringify(e)}`))

  async function live(seed: number) {
    const roll = dice(seed)
    const pick = <T>(list: T[]) => list[Math.floor(roll() * list.length)]
    let said: string[] = []
    let count = 0
    const reached: string[] = []
    // An agent that works for a while, sometimes fails, and sometimes ends without a result.
    desk.play = async (a) => {
      reached.push(a.turn.prompt)
      await wait(roll() * 100)
      a.emit({ type: "session", id: `s${seed}` })
      if (roll() < 0.12) return a.end(pick(["failed", "limit", "login", "forgotten"]), "x")
      const job = now().run?.job
      // It goes on from what is on the page, which includes the person's strokes.
      const page = job === "fix" ? (get<{ events: DrawEvent[] }>(ART, ".studio/canvas.json")?.events ?? []) : drawn
      const made = [...page]
      for (let i = 0; i < 1 + roll() * 3; i++) {
        await wait(roll() * 300)
        a.answer()
        if (roll() < 0.7) reached.push(...a.listen())
        if (a.over || (job !== "draw" && job !== "fix")) continue
        if (roll() < 0.3) made.splice(made.length - 1, 1, paint("線", { seed: Math.floor(roll() * 1e6) }))
        else made.push(...(made.some((e) => e.op === "layer" && e.layer === "線") ? [] : [layer("線", { folder: "線画" })]), paint("線", { seed: Math.floor(roll() * 1e6) }))
        put(ART, ".studio/live/current.json", record([...made]))
        publish(ART, ".studio/live.json", { path: ".studio/live/current.json", time: Date.now() / 1000 })
      }
      if (a.over || roll() < 0.15) return a.end()
      if (job === "roughs") for (const r of roughs) put(ART, r.image, "new")
      if (job === "roughs") put(ART, "concept/roughs.json", roughs)
      if (job === "main") put(ART, "concept/flat.png", "new")
      if (job === "draw" || job === "fix") put(ART, "final/art.json", record(made))
      await wait(roll() * 100)
      a.end()
    }
    const checks = pick<Project["brief"]["checks"]>(["both", "rough", "none"])
    const brief = { ...state().brief, checks }
    const memory = pick(["claude", "codex", "custom"])
    const begin = pick([
      () => open(free({ brief: { ...brief, wish: "" }, agent: memory }), { hand: roll() < 0.7 ? mine : [] }),
      () => open(state({ phase: "roughs", waiting: true, chosen: null, main: null, brief, agent: memory })),
      () => open(state({ brief, agent: memory }), { agent: drawn }),
      () => open(state({ phase: "main", waiting: true, brief, agent: memory }), { agent: roll() < 0.5 ? drawn : [] }),
    ])
    portrait.delay = roll() * 80
    await begin()
    redraw.delay = () => roll() * 120
    desk.delay = { read: 1, write: 2 + roll() * 60, start: roll() * 40, stop: 1 }
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
    /** An artwork that was put away must come back exactly as it was. */
    desk.closed = () => {
      if (desk.full) return
      const file = (name: string) => get<{ events: DrawEvent[] }>(ART, `.studio/${name}.json`)
      if (!same(file("project"), project())) problems.push(`${seed}: the project was not saved as it was`)
      // Notes about an agent that was just stopped may still come after the last save.
      const words = (chat: typeof kept) => chat.filter((c) => c.kind === "me").map((c) => c.id)
      const kept = get<ReturnType<typeof now>["chat"]>(ART, ".studio/chat.json") ?? []
      if (!same(words(kept), words(now().chat))) problems.push(`${seed}: words of the person were not saved`)
      if (!same(file("hand")?.events ?? [], canvas.handEvents())) problems.push(`${seed}: strokes by hand were not saved`)
      if (!same(file("agent")?.events ?? [], canvas.agentEvents())) problems.push(`${seed}: strokes of the agent were not saved`)
    }

    const word = () => {
      said.push(`<<${seed}-${count++}>>`)
      return said[said.length - 1]
    }
    /** Going back or on with something else withdraws what never reached anyone. */
    const instead = (step: () => unknown) => () => {
      if (!now().closing) said = said.filter((s) => reached.some((r) => r.includes(s)) || now().project?.queue.some((w) => w.text.includes(s)))
      return step()
    }
    /** Words that could not be handed over return to where they were written. */
    const ink = async (words: string) => {
      if (!(await session.inkMyRough(words))) said = said.filter((s) => s !== words)
    }
    const calls: Promise<unknown>[] = []
    for (let i = 0; i < 4 + roll() * 9; i++) {
      const { path, run, chat, project: p } = now()
      const last = chat[chat.length - 1]
      const rows = canvas.useCanvas.getState().rows
      const ways: (() => unknown)[] = [() => {}]
      // Drives fill up and lose their connection, and come back after a while.
      if (roll() < 0.12) desk.full = !desk.full
      if (roll() < 0.12) desk.offline = new Set(desk.offline.size ? [] : [pick([".studio/hand.json", ".studio/agent.json", ".studio/chat.json"])])
      if (now().closing) ways.push(() => {})
      else if (!path || !p) ways.push(() => session.openDrawing(ART), () => session.openDrawing(ART))
      else {
        ways.push(() => session.say(word()), () => session.say(word()), () => session.goHome())
        if (run) ways.push(session.stop)
        else {
          if (last?.kind === "info" && (last.action === "retry" || last.action === "login")) ways.push(session.continueWork, session.continueWork)
          if (p.phase === "roughs") ways.push(p.waiting ? () => session.askMoreRoughs(word()) : session.continueWork, instead(() => session.chooseRough(pick(roughs), word())))
          if (p.phase === "main") ways.push(instead(session.backToRoughs), ...(p.main ? [instead(session.approveMain), instead(session.approveMain), () => session.reviseMain(word())] : [session.continueWork]))
          if (p.versions.length) ways.push(instead(() => session.restoreVersion(pick(p.versions))))
          if (p.phase === "free" && rows.length && rows.every((r) => r.byHand)) ways.push(() => ink(word()))
        }
        if (p.phase !== "roughs" && p.phase !== "main") {
          const own = rows.filter((r) => r.byHand)
          ways.push(canvas.addLayer, canvas.addLayer, canvas.undo, canvas.redo)
          ways.push(() => session.setNotes([...project().notes, { ...note, id: `n${count}`, text: word() }]), () => session.say(""))
          if (rows.length) ways.push(() => canvas.changeLayer(pick(rows).name, { visible: roll() < 0.5 }))
          if (own.length) ways.push(() => canvas.deleteLayer(pick(own).name), () => canvas.renameLayer(pick(own).name, `名前 ${i}`))
        }
        ways.push(() => session.changeProfile({ agent: pick(["claude", "codex", "custom"]) }))
      }
      const way = pick(ways)
      calls.push(Promise.resolve().then(way).catch((e) => problems.push(`${seed}: rejected ${String(e?.stack ?? JSON.stringify(e))}`)))
      await wait(roll() < 0.5 ? roll() * 200 : 150 + roll() * 1500)
    }
    await Promise.all(calls)
    desk.full = false
    desk.offline = new Set()
    // Let the work come to rest.
    for (let quiet = 0; quiet < 3; ) {
      await wait(600)
      quiet = now().run || agents.some((a) => !a.over) ? 0 : quiet + 1
    }
    if (!now().path) await session.openDrawing(ART)
    await wait(2500)
    const screen = canvas.currentStage()?.renderer?.events ?? []
    const saved = canvas.composed().events
    const sorted = (events: DrawEvent[]) => events.map((e) => JSON.stringify(e)).sort()
    if (!same(sorted(screen), sorted(saved))) problems.push(`${seed}: the screen shows ${screen.length} events, the file will hold ${saved.length}`)
    const { task, queue, phase, waiting, notes } = project()
    const last = now().chat[now().chat.length - 1]
    const button = last?.kind === "info" && (last.action === "retry" || last.action === "login")
    if (phase === "draw" && !button) problems.push(`${seed}: a drawing without anyone at work and without a button`)
    if (task && !button && (phase === "done" || phase === "free")) problems.push(`${seed}: interrupted work without a button`)
    if (waiting && phase !== "roughs" && phase !== "main") problems.push(`${seed}: waiting in ${phase}`)
    const everywhere = [...reached, ...queue.map((w) => w.text), task?.request, ...notes.filter((n) => !n.sent).map((n) => n.text)].join("\n")
    for (const s of said) if (!everywhere.includes(s) && !project().brief.wish.includes(s)) problems.push(`${seed}: ${s} was lost`)
  }

  /** The agent draws and corrects itself without a pause, while the person draws, undoes and sorts layers. */
  async function together(seed: number) {
    const roll = dice(seed)
    const pick = <T>(list: T[]) => list[Math.floor(roll() * list.length)]
    await open(state(), { agent: drawn, hand: mine })
    redraw.delay = () => roll() * 300
    const ids = (events: DrawEvent[]) => new Set(events.flatMap((e) => (e.hand_id ? [e.hand_id] : [])))
    let made: DrawEvent[] = [...drawn]
    let version = 0
    let wrong = 0
    const away = new Set<string>()
    const updates: Promise<unknown>[] = []
    for (let i = 0; i < 50; i++) {
      if (roll() < 0.35) {
        // Sometimes it goes on, sometimes it changes what it drew before, sometimes it has seen the person's strokes.
        const base = roll() < 0.25 ? canvas.composed().events : made
        const way = roll()
        made = way < 0.4 ? [...base, paint("線", { seed: ++version })] : way < 0.9 ? [...base.slice(0, -1), paint("線", { seed: ++version })] : base.slice(0, Math.max(2, base.length - 1))
        updates.push(canvas.updateAgent(record(made) as never, roll() < 0.8))
        if (roll() < 0.2) updates.push(canvas.settle())
      } else {
        const { rows } = canvas.useCanvas.getState()
        const own = rows.filter((r) => r.byHand)
        const ways: (() => unknown)[] = [canvas.addLayer, canvas.addLayer, canvas.undo, canvas.redo]
        if (rows.length) ways.push(() => canvas.changeLayer(pick(rows).name, { visible: roll() < 0.5 }))
        if (own.length) ways.push(() => canvas.deleteLayer(pick(own).name), () => canvas.renameLayer(pick(own).name, `名前 ${seed} ${i}`))
        const before = ids(canvas.handEvents())
        updates.push(Promise.resolve(pick(ways)()))
        const after = ids(canvas.handEvents())
        for (const id of before) if (!after.has(id)) away.add(id)
        for (const id of after) away.delete(id)
      }
      const back = canvas.composed().events.find((e) => e.op !== "layer" && away.has(e.hand_id ?? ""))
      if (back) problems.push(`${seed}/${i}: a stroke that was taken back returned`)
      await wait(roll() * 160)
      // Whatever the agent does, the screen soon has each stroke by hand as the file will hold it, and no other.
      const looks = (events: DrawEvent[]) => new Map(events.flatMap((e) => (e.hand_id ? [[e.hand_id, JSON.stringify(e)] as const] : [])))
      const [screen, file] = [looks(canvas.currentStage()?.renderer?.events ?? []), looks(canvas.composed().events)]
      const same = screen.size === file.size && [...file].every(([id, e]) => screen.get(id) === e)
      wrong = same ? 0 : wrong || performance.now()
      if (wrong && (performance.now() - wrong) * 40 > 2500) problems.push(`${seed}/${i}: the screen and the file differ for too long`)
    }
    await Promise.all(updates)
    await canvas.settle()
    await wait(700)
    const sorted = (events: DrawEvent[]) => JSON.stringify(events.map((e) => JSON.stringify(e)).sort())
    if (sorted(canvas.currentStage()?.renderer?.events ?? []) !== sorted(canvas.composed().events)) problems.push(`${seed}: the screen and the file differ in the end`)
  }

  const seeds = (count: number) => Array.from({ length: Number(process.env.WALKS ?? count) }, (_, i) => i + Number(process.env.SEED ?? 1))

  it("strokes of both stay on the screen as they will be saved", async () => {
    problems.length = 0
    for (const seed of seeds(40)) {
      await together(seed)
      await session.closeDrawing(true)
      reset()
    }
    expect(problems).toEqual([])
  }, 600000)

  it("no request gets lost, no agent works unseen, and there is always a way on", async () => {
    problems.length = 0
    for (const seed of seeds(60)) {
      await live(seed)
      await session.closeDrawing(true)
      reset()
    }
    expect(problems).toEqual([])
  }, 600000)
})
