/** Leads one artwork from the first idea to the finished picture. */

import { toast } from "sonner"
import { create } from "zustand"
import { apart } from "@/engine/compose"
import type { History } from "@/engine/types"
import { describe } from "@/lib/activity"
import { bridge, failure } from "@/lib/bridge"
import * as prompts from "@/lib/prompts"
import type {
  AgentEvent, Brief, ChatItem, Job, Note, Outcome, Phase, Project, Reference, Role, Rough, Task, Version, WorkStep,
} from "@/lib/types"
import { agentProfile, changeSettings, imageProfile, notify, prepareEngine, refreshLibrary, useApp } from "@/state/app"
import * as canvas from "./canvas"

export interface Run {
  id: string
  job: Job
  /** The tool at work, whatever is chosen for later. */
  agent: string
  started: number
}

interface StudioState {
  path: string | null
  project: Project | null
  opening: boolean
  chat: ChatItem[]
  roughs: Rough[]
  run: Run | null
  /** Names of images that are being generated now. */
  making: string[]
  /** Pictures that arrived during this run, before the agent has checked them. */
  made: string[]
  status: string
  /** Changes whenever a file does, so that pictures reload. */
  files: Record<string, number>
  /** The artwork is being saved to leave it. Nothing new can be asked for. */
  closing: boolean
  /** That takes long enough to say so. */
  saving: boolean
}

const blank: StudioState = {
  path: null, project: null, opening: false, chat: [], roughs: [], run: null, making: [], made: [], status: "", files: {}, closing: false, saving: false,
}

export const useStudio = create<StudioState>(() => blank)
const set = useStudio.setState
const get = useStudio.getState

const uid = () => crypto.randomUUID()
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

// ---- saving

let pause: ReturnType<typeof setTimeout> | undefined
let limit: ReturnType<typeof setTimeout> | undefined
const dirty = new Set<"project" | "chat" | "hand" | "agent" | "thumbnail">()

function save(...what: ("project" | "chat" | "hand" | "agent" | "thumbnail")[]) {
  for (const w of what) dirty.add(w)
  clearTimeout(pause)
  pause = setTimeout(() => void flush(), 500)
  // Someone who draws without a pause is saved in between as well.
  limit ??= setTimeout(() => void flush(true), 3000)
}

let writing = Promise.resolve(true)

/** Write everything that changed. Returns false when something could not be saved. */
export function flush(busy = false): Promise<boolean> {
  if (!busy) clearTimeout(pause)
  clearTimeout(limit)
  limit = undefined
  // One after the other, so that an older state never replaces a newer one.
  writing = writing.then(() => write(busy))
  return writing
}

async function write(busy: boolean): Promise<boolean> {
  const { path } = get()
  if (!path) return true
  const parts = new Set(dirty)
  // Making the small picture could be felt while drawing. It comes with the next pause.
  if (busy) parts.delete("thumbnail")
  for (const p of parts) dirty.delete(p)
  try {
    if (parts.has("hand")) await bridge.write(path, ".studio/hand.json", canvas.handFile())
    if (parts.has("agent")) await bridge.write(path, ".studio/agent.json", JSON.stringify({ ...canvas.composed(), events: canvas.agentEvents() }))
    if (parts.has("chat")) await bridge.write(path, ".studio/chat.json", JSON.stringify(get().chat.slice(-400)))
    if (parts.has("thumbnail") && !canvas.isEmpty()) {
      const image = await canvas.portrait(520)
      if (image) await bridge.write(path, ".studio/thumbnail.png", image)
    }
    // Read only now, because the steps before take a moment.
    const { project } = get()
    if (project && get().path === path) await bridge.write(path, ".studio/project.json", JSON.stringify(project, null, 1))
    return true
  } catch (error) {
    for (const p of parts) dirty.add(p)
    notify(error, "作品を保存できませんでした")
    return false
  }
}

function update(change: Partial<Project>) {
  const { project } = get()
  if (!project) return
  set({ project: { ...project, ...change } })
  save("project")
}

// ---- opening and closing

export interface NewDrawing {
  /** Chosen pictures come separately because they are copied into the artwork. */
  brief: Brief
  pictures: { name: string; role: Role; path: string | null; bytes: Uint8Array }[]
  canvas: { width: number; height: number }
  agent: string
  image: string
  start: "roughs" | "mine" | "free"
}

const UNTITLED = "新しい絵"

/** Title from the first words of the request. */
export function titleFrom(wish: string): string {
  const line = wish.trim().split(/[\n。]/)[0]?.trim() ?? ""
  return line.length > 22 ? `${line.slice(0, 21)}…` : line || UNTITLED
}

export async function createDrawing(input: NewDrawing) {
  const title = titleFrom(input.brief.wish)
  const path = await bridge.create(title)
  const references: Reference[] = []
  for (const [i, { name, role, path: source, bytes }] of input.pictures.entries()) {
    const folder = role === "rough" ? "concept/own" : role === "pose" ? "concept/poses" : "setting"
    let added = `${folder}/pasted-${i + 1}.png`
    if (source) [added] = await bridge.importFiles(path, [source], folder)
    else await bridge.write(path, added, bytes)
    references.push({ name, role, path: added })
  }
  const project: Project = {
    version: 1,
    title,
    created: Date.now(),
    canvas: input.canvas,
    brief: { ...input.brief, references },
    phase: input.start === "free" ? "free" : input.start === "mine" ? "draw" : "roughs",
    waiting: false,
    agent: input.agent,
    image: input.image,
    session: null,
    chosen: null,
    main: null,
    restored: false,
    notes: [],
    versions: [],
    task: null,
    queue: [],
  }
  await bridge.write(path, ".studio/project.json", JSON.stringify(project))
  if (!(await openDrawing(path))) return
  if (input.start === "roughs") await inTurn(startRoughs)
  else if (input.start === "mine") await inTurn(startFromOwn)
}

/** Bring in a drawing recorded by the skill outside the app. The original stays untouched. */
export async function importHistory(file: string) {
  const parts = file.split(/[\\/]/)
  const stem = (parts.pop() ?? "").replace(/\.json$/i, "")
  const folder = parts.filter((p) => !/^(final|review|ink|art|\.studio)$/i.test(p)).pop()
  const title = /^(art|ink|character|current|export)$/i.test(stem) ? (folder ?? stem) : stem
  await importText(decode(await bridge.readPicked(file)), title)
}

/** A finished drawing that shows how the app works before the first one exists. It draws itself once. */
export async function openSample() {
  await importText(decode(await bridge.sample()), "見本", 4)
}

async function importText(text: string, title: string, replay?: number) {
  let history: History
  try {
    history = JSON.parse(text)
  } catch {
    throw { message: "このファイルは読み込めませんでした", detail: "JSON ではありません" }
  }
  if (history.version !== 1 || !Array.isArray(history.events) || !history.width) {
    throw { message: "筆順の記録ではないようです。final フォルダの .json を選んでください", detail: null }
  }
  const path = await bridge.create(title)
  const { settings } = useApp.getState()
  const project: Project = {
    version: 1, title, created: Date.now(), canvas: { width: history.width, height: history.height },
    brief: { wish: "", references: [], framing: "auto", background: "none", brush: "auto", finish: "anime", checks: "both" },
    phase: "done", waiting: false, agent: settings.agent, image: settings.image, session: null, chosen: null, main: null,
    restored: true, notes: [], versions: [], task: null, queue: [],
  }
  const { agent, hand } = apart(history.events)
  await bridge.write(path, ".studio/agent.json", JSON.stringify({ ...history, events: agent }))
  if (hand.length) await bridge.write(path, ".studio/hand.json", JSON.stringify({ version: 1, width: history.width, height: history.height, events: hand }))
  await bridge.write(path, ".studio/project.json", JSON.stringify(project))
  if (await openDrawing(path, replay)) save("thumbnail")
}

/** Counts openings and closings, so that a slow one notices that the person moved on. */
let visit = 0

/** After the process behind the page ended, return to the artwork that was open. `ready` is over once the tools are known. */
export async function comeBack(ready: Promise<unknown>) {
  const news = await bridge.rescued()
  if (!news) return
  const { project } = news
  // Work that the person had stopped waits for them.
  const working = news.working && project !== null
  const description = `作品は保存されています。${working ? "描き手は続きから描きます。" : ""}`
  toast.message("画面が止まったので、開き直しました", { description, duration: 12000 })
  if (project === null || !(await openDrawing(project)) || !working) return
  await ready
  await continueWork()
}

export async function openDrawing(path: string, replay?: number): Promise<boolean> {
  if (!(await closeDrawing())) {
    useApp.setState({ unsaved: () => void closeDrawing(true).then(() => openDrawing(path, replay)) })
    return false
  }
  const mine = ++visit
  set({ ...blank, opening: true })
  useApp.setState({ screen: "studio" })
  try {
    const found = await bridge.open(path)
    if (!found.state) throw { message: "作品の情報を読めませんでした", detail: null }
    const project = { ...found.state, notes: found.state.notes ?? [], versions: found.state.versions ?? [], task: found.state.task ?? null, queue: found.state.queue ?? [] }
    const root = found.path
    const files = new Set((await bridge.files(root, ".studio")).map((f) => f.path))
    // Only a file that does not exist counts as empty. Otherwise an empty page would soon be saved over a
    // drawing that could not be read for a moment, as from an online folder without a connection.
    const load = async <T,>(file: string, fallback: T): Promise<T> => {
      if (files.has(".studio/project.json") && !files.has(file)) return fallback
      try {
        return JSON.parse(decode(await bridge.read(root, file))) as T
      } catch (error) {
        const { message, detail } = failure(error)
        throw { message: "線の記録を読めませんでした。保存先がネット上にあるときは、つながっているかを確かめてください", detail: `${file}: ${detail ?? message}` }
      }
    }
    const [chat, history, hand, roughs] = await Promise.all([
      load<ChatItem[]>(".studio/chat.json", []),
      load<History | null>(".studio/agent.json", null),
      load<canvas.Hand>(".studio/hand.json", { events: [] }),
      readRoughs(root),
    ])
    if (mine !== visit) return false
    set({ path: root, project, chat, roughs, opening: false })
    await canvas.openDrawing(project.canvas.width, project.canvas.height, history, hand, replay)
    canvas.setMarkers(markers(project.notes))
    if (mine !== visit) return false
    await bridge.watch(root, (paths) => void onFiles(paths))
    // The app was closed while the agent worked. When it stopped before that, the conversation says so.
    const last = chat[chat.length - 1]
    const told = last?.kind === "info" && (last.action === "retry" || last.action === "login")
    if (project.task && !told) info("前回は途中で終わっています。続きから描けます。", "plain", "retry")
    return true
  } catch (error) {
    if (mine !== visit) return false
    set(blank)
    useApp.setState({ screen: "home" })
    notify(error, "作品を開けませんでした")
    return false
  }
}

/** Save and leave the artwork. It stays open when saving fails, unless `anyway` is set. */
export function closeDrawing(anyway = false): Promise<boolean> {
  closing ??= close(anyway).finally(() => {
    closing = null
  })
  return closing
}

let closing: Promise<boolean> | null = null
let staying = false

/** Go on with the artwork after all, although it is still being saved before it closes. */
export function stay() {
  staying = true
}

async function close(anyway: boolean): Promise<boolean> {
  staying = false
  set({ closing: true })
  const slow = setTimeout(() => set({ saving: true }), 500)
  try {
    return await putAway(anyway)
  } finally {
    clearTimeout(slow)
    set({ closing: false, saving: false })
  }
}

async function putAway(anyway: boolean): Promise<boolean> {
  // What was asked for a moment ago becomes part of the project first.
  await turn
  const { path, run } = get()
  if (run) {
    halted = run.id
    await bridge.stopAgent(run.id).catch(() => {})
    // An agent that had just ended by itself may have finished its stage.
    await ending
  }
  if (!path) {
    // Whatever is being opened right now is no longer wanted.
    visit++
    set(blank)
    return true
  }
  clearTimeout(retreat)
  save("thumbnail")
  if (!(await flush()) && !anyway) return false
  if (staying) return false
  clearTimeout(pause)
  clearTimeout(limit)
  limit = undefined
  dirty.clear()
  await bridge.close(path).catch(() => {})
  visit++
  canvas.clear()
  set(blank)
  return true
}

export async function goHome(anyway = false): Promise<boolean> {
  if (!(await closeDrawing(anyway))) {
    useApp.setState({ unsaved: () => void goHome(true) })
    return false
  }
  useApp.setState({ screen: "home" })
  await refreshLibrary()
  return true
}

canvas.onHandChange(() => save("hand", "thumbnail", "project"))

// ---- conversation

function push(item: ChatItem) {
  set((s) => ({ chat: [...s.chat, item] }))
  save("chat")
}

export function info(text: string, tone: "plain" | "good" | "bad" = "plain", action?: "retry" | "login" | "settings" | "remember", detail?: string) {
  push({ kind: "info", id: uid(), at: Date.now(), text, tone, action, detail })
}

function step(s: WorkStep) {
  set((state) => {
    const chat = [...state.chat]
    const last = chat[chat.length - 1]
    if (last?.kind === "work") {
      const previous = last.steps[last.steps.length - 1]
      // Repeating the same kind of work should not fill the list.
      const steps = previous?.label === s.label && previous.state !== "run" ? [...last.steps.slice(0, -1), s] : [...last.steps, s]
      chat[chat.length - 1] = { ...last, steps }
    } else {
      chat.push({ kind: "work", id: uid(), at: Date.now(), steps: [s] })
    }
    return { chat, status: s.label }
  })
}

function endStep(id: string, ok: boolean, output: string) {
  set((state) => ({
    chat: state.chat.map((c) =>
      c.kind === "work" && c.steps.some((s) => s.id === id)
        ? { ...c, steps: c.steps.map((s) => (s.id === id ? { ...s, state: ok ? ("ok" as const) : ("fail" as const), detail: ok ? undefined : output.slice(-600) } : s)) }
        : c,
    ),
  }))
  save("chat")
}

// ---- running the agent

let started = 0
let nudges = 0
let progressed = 0
let wrote = false

/** Set once the agent's process exists. Before that, stopping only means not starting. */
let launched = false
/** The run the person stopped last. */
let halted = ""
/** Wishes that went along with the message on its way. They count as told once that has arrived. */
let carried: string[] = []

/** The conversation to go on with. It belongs to the tool that started it. */
const remembered = ({ session, agent }: Project) => (session?.profile === agent ? session.id : null)

/** Drawings from elsewhere come without a word about what was wanted. */
const described = ({ brief }: Project) => brief.wish.trim() !== "" || brief.references.length > 0

/** Whether the work goes on from the picture on the canvas. */
const picture = (job: Job) => job === "fix" || job === "draw"

const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join("\n\n")

/**
 * Lasting steps happen one after the other, and each looks at what the one
 * before has left. Pressing a button twice does not do things twice then.
 */
function inTurn(step: () => Promise<void>, always = false): Promise<void> {
  const { path, closing } = get()
  if (closing && !always) return turn
  turn = turn.then(() => (get().path === path ? step() : undefined)).catch(notify)
  return turn
}
let turn = Promise.resolve()

interface Beginning {
  /** What the person wrote for it. */
  wish?: string
  /** Enough for a tool that remembers what came before. */
  short?: string
  /** What the app does itself first. The request is safe by then. */
  first?: () => Promise<unknown>
}

/** Ask for something new. From here on it is part of the project and can be picked up at any time. */
async function begin(job: Job, request: string, { wish = "", short = request, first }: Beginning = {}) {
  const { project, path } = get()
  if (!project || get().run) return
  nudges = 0
  // Words that never reached anyone go along when the same is asked for again, or when a sketch is inked after all.
  const { task: before } = project
  const again = before && !before.begun && (before.job === job || (before.job === "fix" && job === "draw"))
  const missed = again && before.wish ? [{ id: uid(), text: before.wish }] : []
  update({
    task: { job, since: Date.now(), wish, request, open: remembered(project) ? short : request, begun: false },
    queue: [...project.queue, ...missed], waiting: false,
  })
  await first?.()
  if (get().path === path) void launch()
}

/** Go on with what was begun. A tool that remembers the conversation only needs a word. */
function proceed(word: string) {
  const { project } = get()
  if (!project?.task || get().run) return
  update({ task: { ...project.task, open: remembered(project) ? word : join(project.task.request, word) }, waiting: false })
  void launch()
}

/** Start the agent with the open message and everything that was said since. */
async function launch() {
  const { project, path } = get()
  if (!project?.task || !path || get().run) return
  const { job } = project.task
  const profile = agentProfile(project.agent)
  if (!profile) {
    info("この絵の描き手が設定に見つかりません。上の「描き手」で選び直してから続けてください。", "bad", "retry")
    return
  }
  const id = uid()
  launched = false
  wrote = false
  started = Date.now()
  published = 0
  progressed = canvas.agentEvents().length
  set({ run: { id, job, agent: profile.id, started }, made: [], status: "はじめる準備をしています" })
  /** The project, as long as this run was not stopped and the artwork is still open. */
  const current = () => (get().run?.id === id && get().path === path ? get().project : null)
  try {
    if (!useApp.getState().report?.engine) {
      set({ status: "描画の道具を用意しています（最初の1回だけ）" })
      await prepareEngine()
      if (!current()) return
    }
    if (job === "draw" && !project.main) await place(path, project)
    if (job === "fix" && project.phase === "free") {
      const image = await canvas.portrait(1600)
      if (image) await bridge.write(path, ".studio/canvas.png", image)
    }
    if (!current()) return
    // Written even when it is empty, so that nobody goes on from an earlier picture.
    await bridge.write(path, ".studio/canvas.json", JSON.stringify(canvas.composed()))
    await flush()
    const now = current()
    if (!now?.task) return
    const { task, queue } = now
    const session = remembered(now)
    const open = task.open ?? ""
    const wishes = queue.map((w) => w.text).join("\n\n")
    const prompt = join(
      now.restored && picture(job) && prompts.RESTORED,
      !session && !open.includes(prompts.BRIEF) && described(now) && prompts.brief(now),
      open,
      wishes && (open ? prompts.wishes(wishes) : wishes),
    )
    carried = queue.map((w) => w.id)
    started = Date.now()
    launched = true
    await bridge.startAgent(
      id,
      { project: path, profile: profile.id, prompt, session, system: prompts.rules(useApp.getState().settings.taste, "drawing") },
      (event) => onEvent(id, event),
    )
  } catch (error) {
    if (!current()) return
    const { message, detail } = failure(error)
    set({ run: null, status: "" })
    info(message, "bad", "retry", detail ?? undefined)
  }
}

function onEvent(id: string, e: AgentEvent) {
  const { run: now, project } = get()
  if (now?.id !== id || !project) return
  // Words and work show that the message has arrived.
  if (e.type === "delta" || e.type === "text" || e.type === "toolStart") arrived()
  switch (e.type) {
    case "session":
      update({ session: { profile: now.agent, id: e.id } })
      break
    case "heard": {
      const wish = project.queue.find((w) => w.id === e.id)
      if (wish && project.task) update({ queue: project.queue.filter((w) => w !== wish), task: { ...project.task, request: join(project.task.request, wish.text) } })
      break
    }
    case "delta":
      set((s) => {
        const key = `${id}:${e.id}`
        const at = s.chat.findIndex((c) => c.id === key)
        if (at < 0) return { chat: [...s.chat, { kind: "artist", id: key, at: Date.now(), text: e.text }] }
        const chat = [...s.chat]
        const item = chat[at]
        if (item.kind === "artist") chat[at] = { ...item, text: item.text + e.text }
        return { chat }
      })
      break
    case "text": {
      const key = `${id}:${e.id}`
      if (!e.text.trim()) break
      set((s) => {
        const item: ChatItem = { kind: "artist", id: key, at: Date.now(), text: e.text }
        const found = s.chat.some((c) => c.id === key)
        return { chat: found ? s.chat.map((c) => (c.id === key ? item : c)) : [...s.chat, item] }
      })
      save("chat")
      break
    }
    case "toolStart": {
      const { label, icon } = describe(e.name, e.input, now.job)
      step({ id: `${id}:${e.id}`, label, icon, state: "run" })
      break
    }
    case "toolEnd":
      endStep(`${id}:${e.id}`, e.ok, e.output)
      break
    case "finished":
      ending = finish(now, e.outcome, e.message).catch(notify)
  }
}

/** The agent has the message, so it need not be sent again. */
function arrived() {
  const { project } = get()
  if (!project?.task || project.task.open === null) return
  const { task, queue, restored } = project
  const told = queue.filter((w) => carried.includes(w.id))
  update({
    task: { ...task, open: null, begun: true, request: join(task.request, ...told.map((w) => w.text)) },
    queue: queue.filter((w) => !told.includes(w)), restored: restored && !picture(task.job),
  })
}

async function changedSince(file: string, time: number): Promise<boolean> {
  const { path } = get()
  if (!path) return false
  const folder = file.split("/").slice(0, -1).join("/")
  const files = await bridge.files(path, folder).catch(() => [])
  return files.some((f) => f.path === file && f.modified >= time - 1500)
}

/** Looking at the result of the agent that ended last. */
let ending: Promise<unknown> = Promise.resolve()

async function finish(done: Run, outcome: Outcome, message: string | null) {
  // Files may still be on their way from the last command.
  await new Promise((r) => setTimeout(r, 500))
  await loadLive(false)
  if (done.job === "draw" || done.job === "fix") await loadFinal(done.started)
  await canvas.settle()
  const lack = outcome === "done" ? await missing(done.job) : null
  // The artwork may have been closed in the meantime.
  if (get().run?.id !== done.id) return
  // From here to the next start nothing may wait, or a new request would come between.
  set((s) => ({
    run: null,
    status: "",
    making: [],
    chat: s.chat.map((c) => (c.kind === "work" ? { ...c, steps: c.steps.map((x) => (x.state === "run" ? { ...x, state: "ok" as const } : x)) } : c)),
  }))
  save("agent", "chat", "thumbnail", "project")
  if (outcome === "done") arrived()
  const untold = (get().project?.queue.length ?? 0) > 0
  // Pressing stop counts even when the agent had just finished by itself, unless everything is complete.
  if (outcome === "stopped" || (halted === done.id && outcome === "done" && (lack || untold))) {
    info("いったん止めました。いつでも続きから描けます。", "plain", "retry")
    return
  }
  if (outcome === "login") {
    info(`${agentProfile(done.agent)?.name ?? "描き手"} にログインすると続けられます。`, "bad", "login", message ?? undefined)
    void bridge.attention()
    return
  }
  if (outcome === "limit") {
    info("描き手が今日はここまでのようです（利用の上限）。時間をおいてから続きを描けます。", "bad", "retry", message ?? undefined)
    void bridge.attention()
    return
  }
  if (outcome === "forgotten") {
    // Tools forget old conversations. The whole request and the notes in the folder are enough to go on.
    update({ session: null })
    return proceed(get().project?.task?.begun ? prompts.resume("前の会話は残っていません。") : "")
  }
  if (outcome === "failed") {
    info("描き手との接続が途中で切れました。続きから描けます。", "bad", "retry", message ?? undefined)
    void bridge.attention()
    return
  }
  if (untold) return proceed("")
  if (lack) return nudge(lack)
  update({ task: null })
  const stopped = halted === done.id
  await inTurn(() => advance(done.job, stopped), true)
}

/** What a stage still lacks, judged by what was made since it began and not by what was said. */
async function missing(job: Job): Promise<string | null> {
  const { path, project } = get()
  const since = project?.task?.since ?? 0
  if (!path) return null
  if (job === "roughs") {
    await loadRoughs()
    const files = new Map((await bridge.files(path, "concept").catch(() => [])).map((f) => [f.path, f.modified]))
    const list = files.get("concept/roughs.json") ?? 0
    const fresh = get().roughs.filter((r) => (files.get(r.image) ?? list) >= since - 1500).length
    if (!fresh) return "まだラフが画面に出ていません。"
    // After asking twice, fewer have to do.
    return fresh < 3 && nudges < 2 ? `画面に出ているラフは ${fresh} 案です。3案そろえてください。` : null
  }
  if (job === "main" && !(await changedSince("concept/flat.png", since))) return "`concept/flat.png` がまだありません。"
  if (job === "draw" && !(await changedSince("final/art.json", since))) return "完成のファイル（`final/art.json`、`final/art.png`、`final/art.psd`）がまだそろっていません。"
  return null
}

/** Ask the agent to go on, unless asking no longer helps. */
function nudge(lack: string) {
  const moved = canvas.agentEvents().length > progressed || wrote
  nudges = moved ? 0 : nudges + 1
  if (nudges <= 2) return proceed(prompts.resume(lack))
  nudges = 0
  info("途中で手が止まってしまいました。続きから描けます。", "bad", "retry")
  void bridge.attention()
}

/** Go to what comes after a stage that is complete. When the person stopped the agent, they decide. */
async function advance(job: Job, stopped: boolean) {
  const { project } = get()
  // A message in the same moment keeps the agent at this stage for a while longer.
  if (!project || project.task || get().run) return
  nudges = 0
  const checks = stopped ? "both" : project.brief.checks
  if (job === "roughs") {
    if (checks === "none") return startMain(null, "")
    update({ waiting: true })
  } else if (job === "main") {
    update({ main: "concept/flat.png" })
    if (checks !== "both") return approve()
    update({ waiting: true })
  } else if (job === "draw") {
    update({ phase: "done" })
    await snapshot("完成")
    info("完成しました。書き出したり、気になる所に赤ペンを入れたりできます。", "good")
  } else {
    const wish = lastWish
    lastWish = ""
    await snapshot("直したあと")
    if (wish) info("この直し方を、これからの絵でも守るようにしますか？", "plain", "remember", wish)
  }
  void bridge.attention()
}

// ---- files made by the agent

let loading: Promise<void> = Promise.resolve()
let retreat: ReturnType<typeof setTimeout> | undefined
/** When the drawing on screen was published. */
let published = 0

/**
 * Load the drawing that a command just published.
 *
 * Agents often run all earlier steps again after a correction. Showing each of
 * those would make the picture vanish and grow back, so a drawing with fewer
 * strokes than now is only shown if nothing longer follows.
 */
function loadLive(patient = true): Promise<void> {
  clearTimeout(retreat)
  loading = loading.then(async () => {
    const { path } = get()
    if (!path) return
    try {
      const pointer = JSON.parse(decode(await bridge.read(path, ".studio/live.json"))) as { path: string; time: number }
      // Anything older belongs to a state that may have been left behind.
      if (pointer.time * 1000 < started - 5000) return
      const history = JSON.parse(decode(await bridge.read(path, pointer.path))) as History
      if (patient && history.events.length < canvas.agentEvents().length) {
        clearTimeout(retreat)
        retreat = setTimeout(() => void loadLive(false), 9000)
        return
      }
      published = pointer.time * 1000
      if (await canvas.updateAgent(history, true)) {
        wrote = true
        save("agent")
      }
    } catch {
      // Nothing published yet, or the file is being replaced right now.
    }
  })
  return loading
}

/** The finished record has the last word, whatever was shown on the way. */
async function loadFinal(since: number) {
  const { path, project } = get()
  if (!path || !project || !(await changedSince("final/art.json", Math.max(since, published)))) return
  try {
    const history = JSON.parse(decode(await bridge.read(path, "final/art.json"))) as History
    const { width, height } = history
    if (width === project.canvas.width && height === project.canvas.height) {
      if (!(await canvas.updateAgent(history, true))) return
    } else {
      // Drawn at another size after all. Strokes made by hand would not line up.
      if (canvas.handEvents().length) return
      update({ canvas: { width, height } })
      await canvas.openDrawing(width, height, history, { events: [] })
    }
    wrote = true
    save("agent")
  } catch {
    // Not a record, so what is on screen stays.
  }
}

const OTHER = /(^|\/)(fit|anchors|points|conflicts|turns|report|layout|requests|seeds|roughs|project|chat|hand|agent|claude|live|canvas|settings|mannequin)\.json$/

async function onFiles(paths: string[]) {
  const now = Date.now()
  set((s) => ({ files: { ...s.files, ...Object.fromEntries(paths.map((p) => [p, now])) } }))
  if (paths.includes("concept/roughs.json")) await loadRoughs()
  if (!get().run) return
  if (paths.includes(".studio/live.json")) {
    await loadLive()
    return
  }
  // Agents may also save a history with their own scripts.
  const candidate = paths.find((p) => p.endsWith(".json") && !p.startsWith(".") && !OTHER.test(p))
  const { path } = get()
  if (!candidate || !path) return
  loading = loading.then(async () => {
    try {
      const text = decode(await bridge.read(path, candidate))
      if (!/^\s*\{\s*"version"\s*:\s*1\s*,\s*"width"/.test(text)) return
      if (await canvas.updateAgent(JSON.parse(text) as History, false)) {
        wrote = true
        save("agent")
      }
    } catch {
      // Still being written.
    }
  })
}

/** The ideas on offer. The list is written by the agent and may not exist yet. */
async function readRoughs(path: string): Promise<Rough[]> {
  try {
    return JSON.parse(decode(await bridge.read(path, "concept/roughs.json"))) as Rough[]
  } catch {
    return []
  }
}

async function loadRoughs() {
  const { path } = get()
  if (!path) return
  const roughs = await readRoughs(path)
  if (roughs.length && get().path === path) set({ roughs })
}

export function onImageStatus(status: { project: string; state: string; output: string; error: string | null }) {
  if (status.project !== get().path) return
  const name = status.output.split(/[\\/]/).pop() ?? ""
  const done = status.state === "done"
  set((s) => ({
    making: status.state === "started" ? [...s.making, name] : s.making.filter((m) => m !== name),
    made: done ? [...s.made.filter((m) => m !== `concept/${name}`), `concept/${name}`] : s.made,
    files: done ? { ...s.files, [`concept/${name}`]: Date.now() } : s.files,
  }))
  if (status.state !== "failed") return
  const text = "ラフの画像を作れませんでした。描き手が別の方法で続けます。"
  const last = get().chat.findLast((c) => c.kind === "info")
  if (last?.kind === "info" && last.text === text && Date.now() - last.at < 10 * 60 * 1000) return
  info(text, "plain", "settings", status.error ?? undefined)
}

// ---- stages

const generated = () => imageProfile(get().project?.image ?? "")?.kind !== "none"

async function startRoughs() {
  const { project } = get()
  if (!project) return
  push({ kind: "me", id: uid(), at: Date.now(), text: project.brief.wish.trim() || "資料のキャラクターを描いてください" })
  await begin("roughs", prompts.roughs(project, generated()))
}

/** Ink a sketch made by the person. It is put on the page before the agent starts. */
async function startFromOwn() {
  const { project } = get()
  if (!project) return
  update({ main: null, phase: "draw", restored: false })
  push({ kind: "me", id: uid(), at: Date.now(), text: project.brief.wish.trim() || "このラフを清書してください" })
  await begin("draw", prompts.draw(project, true))
}

const sketch = (project: Project) => project.brief.references.find((r) => r.role === "rough")

/** Put the person's sketch where the agent looks for the rough. */
async function place(path: string, project: Project) {
  const { width, height } = project.canvas
  const own = sketch(project)
  if (own) await bridge.runEngine(uid(), path, ["fit", own.path, "-o", "concept/flat.png", "--size", String(width), String(height)], () => {})
  if (get().path === path) update({ main: "concept/flat.png" })
}

/** Use what the person has drawn on the canvas as the rough. Returns false when it could not be handed over. */
export async function inkMyRough(wish: string): Promise<boolean> {
  let done = false
  await inTurn(async () => {
    const { path, project } = get()
    if (!path || !project) return
    if (get().run) {
      done = true
      return tell(wish)
    }
    const image = await canvas.portrait(Math.max(project.canvas.width, project.canvas.height))
    if (!image) return
    await snapshot("清書の前")
    await bridge.write(path, "concept/own/canvas.png", image)
    if (get().path !== path || get().run) return
    const rough: Reference = { path: "concept/own/canvas.png", name: "自分のラフ", role: "rough" }
    const brief = { ...project.brief, wish: wish.trim() || project.brief.wish, references: [...project.brief.references.filter((r) => r.role !== "rough"), rough] }
    update({ brief, session: null })
    // The rough stays available as hidden layers and shines through as the underlay.
    canvas.showLayers(canvas.useCanvas.getState().rows.filter((r) => r.byHand && r.visible).map((r) => r.name), false)
    done = true
    await startFromOwn()
  })
  return done
}

/** Nothing is drawn yet, so the words are all there is. Begin as with any other drawing. */
async function startFromWords(text: string) {
  const { project } = get()
  if (!project) return
  const wish = [project.brief.wish.trim(), text.trim()].filter(Boolean).join("\n")
  update({ brief: { ...project.brief, wish }, phase: "roughs", title: project.title === UNTITLED ? titleFrom(text) : project.title })
  await startRoughs()
}

export const chooseRough = (rough: Rough, wish = "") =>
  inTurn(async () => {
    if (get().run) return tell(wish)
    push({ kind: "me", id: uid(), at: Date.now(), text: `案 ${rough.id}「${rough.title}」にします${wish ? `。${wish}` : ""}` })
    await startMain(rough, wish)
  })

async function startMain(rough: Rough | null, wish: string) {
  const { project } = get()
  if (!project) return
  update({ phase: "main", chosen: rough?.id ?? null, main: null })
  await begin("main", prompts.mainRough(project, rough, generated(), wish), { wish })
}

export const askMoreRoughs = (wish: string) => inTurn(() => more(wish))

async function more(wish: string): Promise<void> {
  const { project } = get()
  if (!project) return
  if (get().run) return tell(wish)
  push({ kind: "me", id: uid(), at: Date.now(), text: wish ? `別の案も見たい: ${wish}` : "別の案も見せてください" })
  update({ phase: "roughs", chosen: null, main: null })
  await begin("roughs", prompts.roughs(project, generated(), { wish }), { wish, short: prompts.moreRoughs(wish) })
}

/** Takes effect at once, also while the drawing is about to begin. */
export function backToRoughs() {
  if (!get().run) update({ phase: "roughs", chosen: null, main: null, waiting: true, task: null })
}

const chosenRough = ({ chosen }: Project) => get().roughs.find((r) => r.id === chosen) ?? null

export const reviseMain = (wish: string) => inTurn(() => revise(wish))

async function revise(wish: string): Promise<void> {
  const { project } = get()
  if (!project) return
  if (get().run) return tell(wish)
  push({ kind: "me", id: uid(), at: Date.now(), text: wish })
  await begin("main", prompts.mainRough(project, chosenRough(project), generated(), wish, project.main !== null), { wish })
}

export const approveMain = () => inTurn(approve)

async function approve() {
  const { project, path } = get()
  // Something else may have been decided meanwhile.
  const wanted = () => get().path === path && !get().run && get().project?.phase === "main"
  if (!project || !wanted()) return
  if (!canvas.isEmpty()) {
    // Another composition starts on a clean page. The earlier picture stays among the versions.
    if (!(await snapshot("描き直す前")) || !wanted()) return
    await canvas.openDrawing(project.canvas.width, project.canvas.height, null, { events: [] })
    // The red pen marked the earlier picture.
    setNotes((get().project?.notes ?? []).map((n) => ({ ...n, sent: true })))
    save("agent", "hand")
  }
  if (project.waiting) push({ kind: "me", id: uid(), at: Date.now(), text: "この構図で進めてください" })
  update({ phase: "draw", restored: false })
  await begin("draw", prompts.draw(project))
}

/** Pick up the work where it stopped. */
export const continueWork = () => inTurn(resume)

async function resume() {
  const { project } = get()
  if (!project || get().run) return
  nudges = 0
  const task = project.task ?? unfinished(project)
  if (!project.task) update({ task })
  // The last message never arrived. The tool may be another one by now.
  if (task.open !== null && remembered(project)) void launch()
  else proceed(task.begun ? prompts.resume("前回は途中で止まりました。") : "")
}

/** The work that belongs to a stage, for a picture that went back to an earlier version. */
function unfinished(project: Project): Task {
  const { phase } = project
  const job = phase === "free" || phase === "done" ? "fix" : phase
  const request = {
    roughs: () => prompts.roughs(project, generated()),
    main: () => prompts.mainRough(project, chosenRough(project), generated()),
    draw: () => prompts.draw(project, sketch(project) !== undefined),
    fix: () => "",
  }[job]()
  return { job, since: Date.now(), wish: "", request, open: null, begun: true }
}

export async function stop() {
  const { run: now } = get()
  if (!now) return
  halted = now.id
  if (launched) {
    await bridge.stopAgent(now.id)
    return
  }
  set({ run: null, status: "" })
  info("はじめる前に止めました。", "plain", "retry")
}

// ---- wishes and the red pen

function markers(notes: Note[], active?: string) {
  return notes.filter((n) => !n.sent).map((n) => ({ id: n.id, paths: n.paths, active: n.id === active }))
}

export function setNotes(notes: Note[], active?: string) {
  update({ notes })
  canvas.setMarkers(markers(notes, active))
}

interface Look extends prompts.Mark {
  bytes: Uint8Array | null
}

/** The marked places as they look right now. */
function look({ canvas: page }: Project, notes: Note[]): Look[] {
  const stage = canvas.currentStage()
  return notes.map((note) => {
    const { x, y, width, height } = note.area
    const pad = Math.max(width, height) * 0.45 + 40
    const left = Math.max(0, x - pad)
    const top = Math.max(0, y - pad)
    const area = { x: left, y: top, width: Math.min(page.width, x + width + pad) - left, height: Math.min(page.height, y + height + pad) - top }
    let bytes: Uint8Array | null = null
    try {
      bytes = stage?.capture(area, 1000, true) ?? null
    } catch (error) {
      // The words and the place are enough to go on with.
      console.error(error)
    }
    return { note, image: `.studio/notes/${note.id}.png`, layers: canvas.layersUnder(note.area), bytes }
  })
}

/** Send a message, together with every open note on the canvas. */
export const say = (text: string) => inTurn(() => tell(text))

async function tell(text: string): Promise<void> {
  const { project, path } = get()
  if (!project || !path) return
  if (!get().run && project.waiting && text.trim()) return project.phase === "roughs" ? more(text) : revise(text)
  // The red pen marks the drawing, which is out of sight while the composition is chosen.
  const planning = project.phase === "roughs" || project.phase === "main"
  const open = planning ? [] : project.notes.filter((n) => !n.sent)
  if (!text.trim() && !open.length) return
  const idle = !get().run && !project.task
  const mine = project.phase === "free"
  if (idle && mine && canvas.isEmpty()) return startFromWords(text)
  const marks = look(project, open)
  push({ kind: "me", id: uid(), at: Date.now(), text: text.trim() || marks.map((m, i) => `${i + 1}. ${m.note.text || "ここを直す"}`).join("\n"), notes: open.length || undefined })
  if (open.length) setNotes(project.notes.map((n) => ({ ...n, sent: true })))
  // The words and places are enough without the pictures, should these not fit on the drive.
  const keep = async () => {
    for (const { image, bytes } of marks) if (bytes) await bridge.write(path, image, bytes).catch((e) => notify(e, "赤ペンの画像を保存できませんでした"))
  }
  if (idle && (mine || project.phase === "done")) {
    const wish = mine ? "" : [text, ...marks.map((m) => m.note.text)].filter((t) => t.trim()).join("。")
    lastWish = wish.length <= 60 ? wish : ""
    const first = async () => {
      await keep()
      await snapshot(mine ? "お願いの前" : "直す前")
    }
    const request = mine ? prompts.continueHand(text, marks) : prompts.corrections(project, text, marks)
    return begin("fix", request, { wish: marks.length ? request : text, first })
  }
  // While the agent works out a composition or draws, plain words are enough.
  const plain = planning || (!marks.length && project.phase !== "done")
  const wish = { id: uid(), text: plain ? text : prompts.corrections(project, text, marks) }
  // It waits in the project until the agent has taken it up.
  update({ queue: [...project.queue, wish] })
  await keep()
  const { run: now } = get()
  if (get().path !== path) return
  if (now) await bridge.sendAgent(now.id, wish.id, wish.text).catch(() => {})
  else await resume()
}

/** The latest correction, offered as a lasting preference once it is done. */
let lastWish = ""

export async function rememberTaste(text: string) {
  const { settings } = useApp.getState()
  if (text.trim() && !settings.taste.includes(text.trim())) await changeSettings({ taste: [...settings.taste, text.trim()] })
}

// ---- versions

/** Keep the present state. A state that is already kept is only added when asked for. Returns false when it could not be kept. */
export async function snapshot(label: string, asked = false): Promise<boolean> {
  const { path, project } = get()
  if (!path || !project || canvas.isEmpty()) return true
  const id = uid()
  const history = canvas.composed()
  const events = history.events.length
  const text = JSON.stringify(history)
  const latest = project.versions[project.versions.length - 1]
  // While another composition is chosen, the canvas still holds the picture before.
  const phase = project.phase === "roughs" || project.phase === "main" ? "done" : project.phase
  try {
    if (!asked && latest?.events === events) {
      const kept = await bridge.read(path, `.studio/versions/${latest.id}.json`).then(decode, () => "")
      if (kept === text) return true
    }
    const image = await canvas.portrait(420)
    await bridge.write(path, `.studio/versions/${id}.json`, text)
    if (image) await bridge.write(path, `.studio/versions/${id}.png`, image)
    const now = get().project
    if (now && get().path === path) update({ versions: [...now.versions, { id, label, at: Date.now(), events, phase }] })
    return true
  } catch (error) {
    notify(error, "版を残せませんでした")
    return false
  }
}

export async function readVersion(version: Version): Promise<History | null> {
  const { path } = get()
  if (!path) return null
  try {
    return JSON.parse(decode(await bridge.read(path, `.studio/versions/${version.id}.json`))) as History
  } catch (error) {
    notify(error, "この版を読めませんでした")
    return null
  }
}

export const restoreVersion = (version: Version) =>
  inTurn(async () => {
    const history = await readVersion(version)
    const { project, path } = get()
    if (!history || !project || get().run) return
    // Without a copy of the present state there would be no way back.
    if (!(await snapshot("戻す前")) || get().path !== path || get().run) return
    // What the person drew stays theirs, to be changed and undone like before.
    const { agent, hand } = apart(history.events)
    await canvas.openDrawing(project.canvas.width, project.canvas.height, { ...history, events: agent }, { events: hand })
    const phase = version.phase ?? (project.phase === "free" ? "free" : "done")
    update({ restored: true, phase, waiting: false, task: null })
    save("agent", "hand", "thumbnail")
    info(`「${version.label}」の状態に戻しました。`, "plain", phase === "draw" ? "retry" : undefined)
  })

// ---- export

export async function engine(args: string[], on: (value: number, text: string | null) => void, id = uid()): Promise<string> {
  const { path } = get()
  if (!path) throw { message: "作品が開かれていません", detail: null }
  if (!useApp.getState().report?.engine) await prepareEngine()
  return bridge.runEngine(id, path, args, (e) => {
    if (e.type === "progress") on(e.value, e.text)
  })
}

/** Write the picture as shown, with the person's own strokes, for exporting. */
export async function writeForExport(): Promise<string> {
  const { path } = get()
  if (!path) throw { message: "作品が開かれていません", detail: null }
  await bridge.write(path, ".studio/export.json", JSON.stringify(canvas.composed()))
  return ".studio/export.json"
}

export function rename(title: string) {
  if (title.trim()) update({ title: title.trim() })
}

export function changeProfile(change: { agent?: string; image?: string }) {
  update(change)
}

export type { Phase }
