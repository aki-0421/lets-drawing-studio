import { toast } from "sonner"
import { create } from "zustand"
import { bridge, failure } from "@/lib/bridge"
import type { AgentProfile, ImageProfile, Report, Settings, Summary, ToolId } from "@/lib/types"

export type Screen = "home" | "new" | "studio"
export type SettingsTab = "tools" | "agents" | "images" | "taste" | "general"

/** Files that are being written right now. */
export interface Export {
  id: string
  /** The step in progress, which can be cancelled. */
  job: string
  text: string
  value: number | null
}

interface AppState {
  loaded: boolean
  screen: Screen
  settings: Settings
  report: Report | null
  checking: boolean
  library: Summary[] | null
  settingsTab: SettingsTab | null
  welcome: boolean
  shortcuts: boolean
  engine: { text: string } | null
  /** The tool that is being installed. */
  installing: ToolId | null
  exporting: Export | null
  /** What to do when the person gives up changes that could not be saved. */
  unsaved: (() => void) | null
}

export const useApp = create<AppState>(() => ({
  loaded: false,
  screen: "home",
  settings: {
    agents: [], images: [], agent: "", image: "", library: "", confine: true, skill: null, taste: [], theme: "dark", welcomed: true,
  },
  report: null,
  checking: false,
  library: null,
  settingsTab: null,
  welcome: false,
  shortcuts: false,
  engine: null,
  installing: null,
  exporting: null,
  unsaved: null,
}))

const set = useApp.setState
const get = useApp.getState

/** Report an error next to where it happened when possible, otherwise here. */
export function notify(error: unknown, title?: string) {
  const { message, detail } = failure(error)
  console.error(error)
  toast.error(title ?? message, { description: title ? message : (detail?.slice(0, 200) ?? undefined) })
}

export async function start() {
  const settings = await bridge.settings()
  applyTheme(settings.theme)
  set({ settings, loaded: true, welcome: !settings.welcomed })
  await Promise.all([refreshLibrary(), checkTools()])
}

export function applyTheme(theme: string) {
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)
  const page = document.documentElement
  page.classList.toggle("dark", dark)
  const background = getComputedStyle(page).getPropertyValue("--background").trim()
  bridge.dress(theme === "system" ? null : dark ? "dark" : "light", background).catch((e) => console.warn(e))
}

export async function changeSettings(change: Partial<Settings>) {
  const settings = { ...get().settings, ...change }
  set({ settings })
  if (change.theme) applyTheme(change.theme)
  await bridge.saveSettings(settings).catch((e) => notify(e, "設定を保存できませんでした"))
}

export async function checkTools() {
  set({ checking: true })
  try {
    set({ report: await bridge.doctor() })
  } catch (error) {
    notify(error)
  } finally {
    set({ checking: false })
  }
}

export async function installTool(tool: ToolId) {
  if (get().installing) return
  set({ installing: tool })
  try {
    await bridge.install(tool)
    await checkTools()
  } finally {
    set({ installing: null })
  }
}

let signing = 0

/** Sign in in another window, and notice when that is done. */
export async function signIn(tool: ToolId) {
  await bridge.login(tool)
  const mine = ++signing
  for (let tries = 0; tries < 200; tries++) {
    await new Promise((r) => setTimeout(r, 3000))
    if (mine !== signing) return
    const report = await bridge.doctor().catch(() => null)
    if (report) set({ report })
    if (report && report[tool].ready !== false) return
  }
}

export async function refreshLibrary() {
  try {
    set({ library: await bridge.library() })
  } catch (error) {
    set({ library: [] })
    notify(error, "作品の一覧を読めませんでした")
  }
}

/** Prepare the Python side once. Throws when it could not be installed. */
export async function prepareEngine() {
  set({ engine: { text: "準備を始めています" } })
  try {
    await bridge.prepareEngine((e) => {
      if (e.type === "step") set({ engine: { text: e.text } })
    })
    const report = get().report
    if (report) set({ report: { ...report, engine: true } })
  } finally {
    set({ engine: null })
  }
}

export function cancelExport() {
  const { exporting } = get()
  if (!exporting) return
  set({ exporting: null })
  void bridge.cancelEngine(exporting.job)
}

export const agentProfile = (id: string): AgentProfile | undefined => get().settings.agents.find((a) => a.id === id)
export const imageProfile = (id: string): ImageProfile | undefined => get().settings.images.find((a) => a.id === id)

/** Another way to begin right away: with an artist that is ready, or with roughs drawn without an image service. */
export function detour(agent: string): { label: string; change: { agent: string } | { image: string } } | null {
  const { agents, images } = get().settings
  if (!obstacle(agent, null)) {
    const none = images.find((i) => i.kind === "none")
    return none ? { label: "画像生成を使わない", change: { image: none.id } } : null
  }
  const other = agents.find((a) => (a.kind !== "custom" || a.command?.trim()) && !obstacle(a.id, null))
  return other ? { label: `${other.name} に描いてもらう`, change: { agent: other.id } } : null
}

/** What keeps a choice of agent and image service from working right now. */
export function obstacle(agent: string, image: string | null, report = get().report): { tool: "claude" | "codex"; reason: "missing" | "login" } | null {
  if (!report) return null
  const drawing = agentProfile(agent)
  const roughs = image === null ? undefined : imageProfile(image)
  for (const tool of ["claude", "codex"] as const) {
    // The check looks at the usual program and its login. It knows nothing about others.
    const own = drawing?.kind === tool && !drawing.command?.trim()
    const plain = [own, roughs?.kind === tool && !roughs.command?.trim()]
    if (!plain.includes(true)) continue
    if (!report[tool].found) return { tool, reason: "missing" }
    // A key among the variables takes the place of the login.
    const keyed = own && !plain[1] && Object.keys(drawing.env).length > 0
    if (report[tool].ready === false && !keyed) return { tool, reason: "login" }
  }
  return null
}
