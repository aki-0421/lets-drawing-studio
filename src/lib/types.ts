/** Data shared between the interface, its saved files and the Rust side. */

export interface AgentProfile {
  id: string
  name: string
  kind: "claude" | "codex" | "custom"
  model?: string | null
  effort?: string | null
  command?: string | null
  args: string[]
  env: Record<string, string>
  format: "text" | "claude" | "codex"
}

export interface ImageProfile {
  id: string
  name: string
  kind: "codex" | "openai" | "gemini" | "http" | "command" | "none"
  model?: string | null
  url?: string | null
  quality?: string | null
  command?: string | null
  headers: Record<string, string>
  body?: string | null
  result?: string | null
}

export interface Settings {
  agents: AgentProfile[]
  images: ImageProfile[]
  agent: string
  image: string
  library: string
  skill: string | null
  taste: string[]
  theme: string
  welcomed: boolean
  /** Look for newer versions of the app and download them without being asked. */
  updates: boolean
}

/** The programs that draw, or that make pictures for the roughs. */
export type ToolId = "claude" | "codex"

export interface Tool {
  found: boolean
  path: string | null
  version: string | null
  ready: boolean | null
}

export interface Report {
  claude: Tool
  codex: Tool
  engine: boolean
}

export type EngineEvent =
  | { type: "step"; text: string }
  | { type: "progress"; value: number; text: string | null }
  | { type: "line"; text: string }

/** On the way to a newer version of the app. */
export type UpdateEvent = { type: "found"; version: string } | { type: "progress"; percent: number }

export type Outcome = "done" | "stopped" | "login" | "limit" | "forgotten" | "failed"

export type AgentEvent =
  | { type: "session"; id: string }
  | { type: "delta"; id: string; text: string }
  | { type: "text"; id: string; text: string }
  | { type: "toolStart"; id: string; name: string; input: Record<string, unknown> }
  | { type: "toolEnd"; id: string; ok: boolean; output: string }
  /** The agent has taken up a message that was sent while it worked. */
  | { type: "heard"; id: string }
  | { type: "finished"; outcome: Outcome; message: string | null }

export interface Turn {
  project: string
  profile: string
  prompt: string
  system: string
  session: string | null
}

export interface ImageStatus {
  project: string
  id: string
  state: "started" | "done" | "failed"
  output: string
  error: string | null
}

export interface FileEntry {
  path: string
  size: number
  modified: number
}

export type Role = "character" | "expression" | "costume" | "style" | "pose" | "background" | "rough"

export const ROLES: { id: Role; label: string; hint: string }[] = [
  { id: "character", label: "キャラクター", hint: "三面図や設定画。髪型や左右の飾りの正解になります" },
  { id: "expression", label: "表情", hint: "顔立ちと表情の見本" },
  { id: "costume", label: "衣装", hint: "服や小物の詳しい絵" },
  { id: "style", label: "塗りの見本", hint: "色づかいや線の雰囲気だけを参考にします" },
  { id: "pose", label: "ポーズ", hint: "姿勢とカメラの位置だけを参考にします" },
  { id: "background", label: "背景", hint: "場所やモチーフの資料" },
  { id: "rough", label: "自分のラフ", hint: "この下描きのとおりに清書します" },
]

export interface Reference {
  path: string
  name: string
  role: Role
}

export interface Brief {
  wish: string
  references: Reference[]
  framing: "auto" | "bust" | "knee" | "full" | "sitting"
  background: "none" | "motif" | "scene"
  /** Brush name for the line art, or `auto`. */
  brush: string
  finish: "anime" | "cel" | "brushwork" | "flat"
  /** When the person wants to confirm before the work goes on. */
  checks: "both" | "rough" | "none"
}

/**
 * free    only the person draws
 * roughs  the agent proposes ideas, then the person picks one
 * main    the chosen idea is worked out, then approved
 * draw    ink, paint and finish
 * done    finished, further wishes are corrections
 */
export type Phase = "free" | "roughs" | "main" | "draw" | "done"

/** What an agent is asked to do. `fix` changes or continues a drawing that exists. */
export type Job = "roughs" | "main" | "draw" | "fix"

export interface Wish {
  id: string
  text: string
}

/** Work an agent was asked for, from the first request until it is complete. */
export interface Task {
  job: Job
  /** When it began, to tell its files from those of earlier attempts. */
  since: number
  /** What the person wrote for it. */
  wish: string
  /** Everything asked for so far. A tool that remembers nothing gets it again. */
  request: string
  /** The message on its way, until the agent shows that it has arrived. */
  open: string | null
  /** The agent has answered at least once. */
  begun: boolean
}

export interface Rough {
  id: string
  title: string
  note: string
  image: string
}

export interface Note {
  id: string
  /** Red pen strokes in document pixels. */
  paths: string[]
  area: { x: number; y: number; width: number; height: number }
  text: string
  sent: boolean
}

export interface Version {
  id: string
  label: string
  at: number
  events: number
  /** How far the drawing was. Early versions do not say. */
  phase?: Phase
}

export interface Project {
  version: 1
  title: string
  created: number
  canvas: { width: number; height: number }
  brief: Brief
  phase: Phase
  /** Waiting for the person to pick a rough or approve the main one. */
  waiting: boolean
  agent: string
  image: string
  session: { profile: string; id: string } | null
  chosen: string | null
  main: string | null
  /** The canvas went back to an earlier version since the agent last looked. */
  restored: boolean
  notes: Note[]
  versions: Version[]
  task: Task | null
  /** Messages the agent has not taken up yet. */
  queue: Wish[]
}

export interface Summary {
  path: string
  updated: number
  state: Project | null
  /** The picture that stands for the artwork, as far as it exists. */
  cover: string | null
}

export interface WorkStep {
  id: string
  label: string
  icon: "pen" | "eye" | "search" | "image" | "note" | "paint" | "save" | "check" | "gear"
  state: "run" | "ok" | "fail"
  detail?: string
}

export type ChatItem =
  | { kind: "me"; id: string; at: number; text: string; notes?: number }
  | { kind: "artist"; id: string; at: number; text: string }
  | { kind: "work"; id: string; at: number; steps: WorkStep[] }
  | { kind: "info"; id: string; at: number; text: string; tone: "plain" | "good" | "bad"; action?: "retry" | "login" | "settings" | "remember"; detail?: string }

export const defaultBrief = (): Brief => ({
  wish: "",
  references: [],
  framing: "auto",
  background: "none",
  brush: "real_g_pen",
  finish: "anime",
  checks: "both",
})
