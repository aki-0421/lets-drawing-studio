/**
 * A stand-in for the desktop side while working on the interface in a browser.
 * It replays the bundled sample as if an agent were drawing it. Never shipped.
 */

import { type DrawEvent, type History, isMark } from "@/engine/types"
import type { Bridge } from "./bridge"
import type { AgentEvent, Project, Settings, ToolId } from "./types"

const SAMPLE = "/samples/demo"
const encode = (value: unknown) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)) as Uint8Array<ArrayBuffer>
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const query = new URLSearchParams(location.search)
const pace = Number(query.get("pace") ?? 1)

async function load(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(`${SAMPLE}/${name}`)
  if (!response.ok || response.headers.get("content-type")?.includes("text/html")) throw new Error(`${name} is missing`)
  return new Uint8Array(await response.arrayBuffer())
}

/** The sample at another size, so that it suits a new canvas. */
async function resized(history: History, width: number, height: number): Promise<History> {
  const k = width / history.width
  const path = (d: string) => d.replace(/-?\d+(?:\.\d+)?/g, (n) => (Number(n) * k).toFixed(2))
  const box = (b: [number, number, number, number] | undefined) => b && (b.map((v) => v * k) as typeof b)
  const trims = (e: DrawEvent) =>
    "trims" in e && e.trims ? { trims: e.trims.map((t) => ({ back: t.back, pieces: t.pieces.map((p) => ({ ...p, path: path(p.path) })) })) } : {}
  const mask = async (data: string) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const canvas = new OffscreenCanvas(Math.round(image.width * k), Math.round(image.height * k))
    canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height)
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())
    return btoa(Array.from(bytes, (c) => String.fromCharCode(c)).join(""))
  }
  const events = await Promise.all(
    history.events.map(async (e): Promise<DrawEvent> => {
      if (!isMark(e)) return { ...e, ...trims(e) }
      return {
        ...e, ...trims(e), path: e.path && path(e.path), width: e.width && e.width * k, blur: e.blur * k, sigma: e.sigma && e.sigma * k,
        rect: box(e.rect), ellipse: box(e.ellipse), motion: e.motion && { ...e.motion, path: path(e.motion.path) },
        ...(e.mask ? { mask: await mask(e.mask) } : {}),
      }
    }),
  )
  return { ...history, width, height, events }
}

const settings: Settings = {
  agents: [
    { id: "claude-opus", name: "Claude Opus 5.6", kind: "claude", model: "claude-opus-5-6", effort: "max", args: [], env: {}, format: "text" },
    { id: "claude-fable", name: "Claude Fable 5.2", kind: "claude", model: "claude-fable-5-2", effort: "max", args: [], env: {}, format: "text" },
    { id: "codex", name: "Codex", kind: "codex", model: null, effort: "max", args: [], env: {}, format: "text" },
  ],
  images: [
    { id: "codex", name: "Codex の画像生成", kind: "codex", headers: {} },
    { id: "openai", name: "OpenAI 画像 API", kind: "openai", model: "gpt-image-2", headers: {} },
    { id: "none", name: "使わない", kind: "none", headers: {} },
  ],
  agent: "claude-opus",
  image: "codex",
  library: "/Users/me/Library/Mobile Documents/com~apple~CloudDocs/イラスト/2026年の制作/キャラクターデザイン/Lets Drawing",
  skill: null,
  taste: ["肌に余分な影や血色を足さない"],
  theme: query.get("theme") ?? "dark",
  welcomed: !query.has("welcome"),
  updates: true,
}

export function previewBridge(): Bridge {
  const projects = new Map<string, Map<string, { bytes: Uint8Array<ArrayBuffer>; time: number }>>()
  const watchers = new Map<string, (paths: string[]) => void>()
  const stopped = new Set<string>()
  const listening = new Map<string, (e: AgentEvent) => void>()
  const imageListeners = new Set<(s: { project: string; id: string; state: "started" | "done" | "failed"; output: string; error: null }) => void>()
  let ready = !query.has("setup")
  const missing = new Set(query.has("bare") ? ["claude", "codex"] : query.get("without")?.split(","))
  const signedOut = new Set(query.get("login") === "no" ? ["claude"] : [])

  const put = (project: string, path: string, bytes: Uint8Array<ArrayBuffer>, tell = false) => {
    let files = projects.get(project)
    if (!files) {
      files = new Map()
      projects.set(project, files)
    }
    files.set(path, { bytes, time: Date.now() })
    if (tell) watchers.get(project)?.([path])
  }
  const read = (project: string, path: string) => {
    const file = projects.get(project)?.get(path)
    if (!file) throw { message: "ファイルを読めませんでした", detail: path }
    return file.bytes
  }
  const seeded = (async () => {
    if (query.has("empty")) return
    try {
      const history = JSON.parse(new TextDecoder().decode(await load("history.json"))) as History
      const base: Project = {
        version: 1, title: "湯気の向こう", created: Date.now() - 9e6, canvas: { width: history.width, height: history.height },
        brief: { wish: "湯気の立つマグを両手で持って、ほっと笑う", references: [], framing: "auto", background: "none", brush: "real_g_pen", finish: "anime", checks: "both" },
        phase: "done", waiting: false, agent: "claude-opus", image: "codex", session: { profile: "claude-opus", id: "s" }, chosen: "A", main: "concept/flat.png",
        restored: false, notes: [], versions: [], task: null, queue: [],
      }
      if (query.has("noted")) base.notes = [{ id: "n", paths: ["M600,300L700,300L700,400Z"], area: { x: 600, y: 300, width: 100, height: 100 }, text: "目を大きく", sent: false }]
      const path = `${settings.library}/${base.title}`
      put(path, ".studio/agent.json", encode(history))
      put(path, ".studio/project.json", encode(base))
      put(path, ".studio/chat.json", encode([
        { kind: "me", id: "1", at: 1, text: base.brief.wish },
        { kind: "artist", id: "2", at: 2, text: "顔の輪郭から描き始めます。頬から顎までを一筆でつなぎました。" },
        { kind: "work", id: "3", at: 3, steps: [{ id: "a", label: "線を引いています（前髪）", icon: "pen", state: "ok" }, { id: "b", label: "少し離れて見直しています", icon: "eye", state: "ok" }] },
        { kind: "info", id: "4", at: 4, text: "完成しました。書き出したり、気になる所に赤ペンを入れたりできます。", tone: "good" },
      ]))
      for (const [from, to] of [["thumbnail.png", ".studio/thumbnail.png"], ["A.png", "concept/A.png"], ["main.png", "concept/flat.png"]]) {
        await load(from).then((b) => put(path, to, b)).catch(() => {})
      }
      put(path, "concept/roughs.json", encode([{ id: "A", title: "両手に、ほっとひと息", note: "胸の前でぬくもりを包み、静かにほほえむ", image: "concept/A.png" }]))
    } catch {
      // Without the sample the preview starts with an empty library.
    }
  })()

  const script = async (id: string, project: string, prompt: string, on: (e: AgentEvent) => void) => {
    const alive = () => !stopped.has(id)
    let n = 0
    const say = async (text: string) => {
      const key = `t${++n}`
      for (let i = 0; i < text.length && alive(); i += 4) {
        on({ type: "delta", id: key, text: text.slice(i, i + 4) })
        await wait(18 / pace)
      }
      on({ type: "text", id: key, text })
    }
    const tool = async (name: string, input: Record<string, unknown>, ms: number) => {
      const key = `x${++n}`
      on({ type: "toolStart", id: key, name, input })
      await wait(ms / pace)
      on({ type: "toolEnd", id: key, ok: true, output: "" })
    }
    on({ type: "session", id: "preview" })
    if (prompt.includes("構図のラフを3案")) {
      await tool("Read", { file_path: ".claude/skills/lets-drawing/SKILL.md" }, 500)
      await say("資料を見て、守る点をまとめました。動きの違う3つの場面で考えます。")
      await tool("WebSearch", { query: "マグカップ 両手 ポーズ 参照画像" }, 900)
      const rows = [
        { id: "A", title: "両手に、ほっとひと息", note: "胸の前でぬくもりを包み、静かにほほえむ", image: "concept/A.png" },
        { id: "B", title: "ひと口のあとに", note: "細めた目がふと合う。隣に座っているような親しさ", image: "concept/B.png" },
        { id: "C", title: "あったかいね、と笑う", note: "身を乗り出して、思わずこぼれた明るい笑顔", image: "concept/C.png" },
      ]
      for (const r of rows) for (const f of imageListeners) f({ project, id: r.id, state: "started", output: r.image, error: null })
      const key = `x${++n}`
      on({ type: "toolStart", id: key, name: "Bash", input: { command: "drawing image --jobs concept/jobs.json" } })
      for (let i = 0; i < rows.length && alive(); i++) {
        await wait(1300 / pace)
        put(project, rows[i].image, await load(`${rows[i].id}.png`), true)
        for (const f of imageListeners) f({ project, id: rows[i].id, state: "done", output: rows[i].image, error: null })
        put(project, "concept/roughs.json", encode(rows.slice(0, i + 1)), true)
      }
      on({ type: "toolEnd", id: key, ok: true, output: "" })
      await say("3案そろいました。気持ちの伝わり方がいちばん違うのは、AとCです。")
    } else if (prompt.includes("今回の段階: 本ラフ")) {
      await tool("Bash", { command: "drawing image -o concept/main.png" }, 1800)
      put(project, "concept/flat.png", await load("main.png"), true)
      put(project, "concept/line.png", encode(""), true)
      await say("指先とフードの左右をそろえて、本ラフにしました。")
    } else if (prompt.includes("線画から完成まで") || prompt.includes("まだ途中です")) {
      const { canvas } = JSON.parse(new TextDecoder().decode(read(project, ".studio/project.json"))) as Project
      const sample = JSON.parse(new TextDecoder().decode(await load("history.json"))) as History
      const history = query.has("unsized") ? sample : await resized(sample, canvas.width, canvas.height)
      const cuts = history.events.flatMap((e, i) => (e.op === "stage" && i > 0 ? [i] : []))
      cuts.push(history.events.length)
      await say("顔の輪郭から始めて、髪、衣装の順に線を引きます。")
      const publish = (events: DrawEvent[]) => {
        put(project, ".studio/live/current.json", encode({ ...history, events }))
        put(project, ".studio/live.json", encode({ path: ".studio/live/current.json", time: Date.now() / 1000 }), true)
      }
      for (const cut of cuts) {
        if (!alive()) break
        const stage = history.events.slice(0, cut).findLast((e) => e.op === "stage")
        await tool("Bash", { command: `drawing batch plans/${stage?.op === "stage" ? stage.name : ""}.json -o ink/a` }, 900)
        publish(history.events.slice(0, cut))
        await wait(1500 / pace)
      }
      if (alive()) {
        put(project, "final/art.json", encode(history), true)
        await say("線画から仕上げまで描き終えました。影は重なりが伝わる所だけに絞っています。")
      }
    } else {
      await tool("Read", { file_path: ".studio/notes/1.png" }, 700)
      await say("赤ペンの所を見ました。重なりを伝えない影を外します。")
      await tool("Edit", { file_path: "art.py" }, 1200)
      await say("肩と手の影を外して、地の色を広く残しました。")
    }
    on({ type: "finished", outcome: alive() ? "done" : "stopped", message: null })
  }

  const run = async (on: (e: { type: "progress"; value: number; text: string | null }) => void) => {
    for (let i = 0; i <= 20; i++) {
      on({ type: "progress", value: i / 20, text: null })
      await wait(90 / pace)
    }
  }

  return {
    desktop: false,
    mac: true,
    rescued: async () => (query.has("rescued") ? { project: `${settings.library}/湯気の向こう`, working: false } : null),
    settings: async () => settings,
    saveSettings: async () => {},
    setSecret: async () => {},
    hasSecret: async () => false,
    deleteSecret: async () => {},
    doctor: async () => {
      await wait(200)
      const tool = (id: ToolId, version: string) =>
        missing.has(id) ? { found: false, path: null, version: null, ready: false } : { found: true, path: `/opt/homebrew/bin/${id}`, version, ready: !signedOut.has(id) }
      return { claude: tool("claude", "2.1.311 (Claude Code)"), codex: tool("codex", "codex-cli 0.177.1"), engine: ready }
    },
    install: async (tool) => {
      await wait(1500 / pace)
      if (query.has("offline")) throw { message: "インストールできませんでした。ネットの接続を確かめて、もう一度お試しください", detail: "error sending request" }
      missing.delete(tool)
      signedOut.add(tool)
    },
    login: async (tool) => void setTimeout(() => signedOut.delete(tool), 1000 / pace),
    prepareEngine: async (on) => {
      for (const text of ["Python を用意しています", "筆と紙の部品をそろえています", "試し描きをしています"]) {
        on({ type: "step", text })
        await wait(900 / pace)
      }
      ready = true
    },
    runEngine: async (_id, project, args, on) => {
      await run(on)
      for (const flag of ["--png", "--psd", "--json", "-o"]) {
        const at = args.indexOf(flag)
        if (at >= 0) put(project, args[at + 1], encode("x"))
      }
      return ""
    },
    cancelEngine: async () => {},
    library: async () => {
      await seeded
      return [...projects].map(([path, files]) => ({
        path,
        updated: files.get(".studio/project.json")?.time ?? 0,
        state: JSON.parse(new TextDecoder().decode(read(path, ".studio/project.json"))) as Project,
        cover: [".studio/thumbnail.png", "concept/flat.png", "concept/A.png"].find((f) => files.has(f)) ?? null,
      }))
    },
    create: async (title) => {
      const path = `${settings.library}/${title} ${projects.size + 1}`
      projects.set(path, new Map())
      return path
    },
    open: async (path) => {
      await seeded
      return { path, updated: 0, cover: null, state: JSON.parse(new TextDecoder().decode(read(path, ".studio/project.json"))) as Project }
    },
    trash: async (path) => void projects.delete(path),
    read: async (project, path) => read(project, path),
    write: async (project, path, content) => put(project, path, typeof content === "string" ? encode(content) : (content.slice() as Uint8Array<ArrayBuffer>)),
    files: async (project, folder) =>
      [...(projects.get(project) ?? [])].filter(([p]) => p.startsWith(`${folder}/`)).map(([path, f]) => ({ path, size: f.bytes.length, modified: f.time })),
    importFiles: async (project, sources, folder) =>
      sources.map((s) => {
        const path = `${folder}/${s.split("/").pop()}`
        put(project, path, encode(""))
        return path
      }),
    saveAs: async () => {},
    watch: async (project, on) => void watchers.set(project, on),
    close: async (project) => void watchers.delete(project),
    startAgent: async (id, turn, on) => {
      listening.set(id, on)
      void script(id, turn.project, turn.prompt, on)
    },
    sendAgent: async (run, id) => listening.get(run)?.({ type: "heard", id }),
    stopAgent: async (id) => void stopped.add(id),
    tryImage: async () => load("A.png"),
    readPicked: async (path) => load(path.split("/").pop() ?? ""),
    sample: async () => load("history.json"),
    pickFiles: async (title) => (title.includes("筆順") ? ["/sample/history.json"] : ["/sample/三面図 A.png"].map(() => "/sample/A.png")),
    pickFolder: async () => "/Users/me/Documents",
    pickSave: async () => null,
    reveal: async () => {},
    openUrl: async (url) => void window.open(url),
    dress: async () => {},
    attention: async () => {},
    onClose: async () => () => {},
    quit: async () => {},
    fetchUpdate: async (on) => {
      await wait(400 / pace)
      if (query.has("offline")) throw { message: "新しいバージョンがあるか確かめられませんでした。ネットの接続を確かめて、もう一度お試しください", detail: "error sending request" }
      if (!query.has("update")) return null
      on({ type: "found", version: "9.0.0" })
      for (let percent = 1; percent <= 100; percent++) {
        await wait(20 / pace)
        on({ type: "progress", percent })
      }
      return "9.0.0"
    },
    applyUpdate: async () => {
      await wait(1200 / pace)
      if (query.get("update") === "broken") throw { message: "ダウンロードページから新しいバージョンを入れ直してください。作品と設定はそのまま残ります。", detail: "Read-only file system" }
      // The real app starts anew now.
      await new Promise(() => {})
    },
    onMenu: async () => () => {},
    onPen: async () => () => {},
    onImage: async (on) => {
      imageListeners.add(on)
      return () => void imageListeners.delete(on)
    },
    onDrop: async () => () => {},
  }
}
