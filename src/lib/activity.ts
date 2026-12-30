/** Say what the agent is doing in words that need no technical knowledge. */

import type { WorkStep } from "./types"

type Job = "roughs" | "main" | "draw" | "fix"
type Described = Pick<WorkStep, "label" | "icon">

const COMMANDS: Record<string, Described> = {
  suggest: { label: "下絵を拡大して、線の流れを見ています", icon: "eye" },
  batch: { label: "線を引いています", icon: "pen" },
  merge: { label: "線をまとめています", icon: "pen" },
  "flat-guide": { label: "清書用の下絵を用意しています", icon: "image" },
  "pose-refs": { label: "ポーズ資料をまとめています", icon: "search" },
  "light-guide": { label: "光の当たり方を確かめています", icon: "eye" },
  "stroke-check": { label: "線の順番とつながりを点検しています", icon: "check" },
  "ink-check": { label: "線のつながりを点検しています", icon: "check" },
  cleanup: { label: "はみ出しや隙間を点検しています", icon: "check" },
  "paint-check": { label: "影と光の形を点検しています", icon: "check" },
  preview: { label: "少し離れて見直しています", icon: "eye" },
  info: { label: "レイヤーを確認しています", icon: "eye" },
  brushes: { label: "ペンを選んでいます", icon: "pen" },
  export: { label: "仕上がりを保存しています", icon: "save" },
  timelapse: { label: "動画をつくっています", icon: "save" },
  movie: { label: "動画をつくっています", icon: "save" },
  sheet: { label: "背景の素材を並べています", icon: "image" },
  compose: { label: "背景と人物を合わせています", icon: "image" },
  image: { label: "ラフを描いています", icon: "image" },
  rough: { label: "ラフを画面に出しています", icon: "image" },
  show: { label: "画面を更新しています", icon: "paint" },
  fit: { label: "ラフの大きさをそろえています", icon: "image" },
}

/** Scripts mean different things depending on the stage. */
const SCRIPT: Record<Job, Described> = {
  roughs: { label: "資料を見くらべています", icon: "search" },
  main: { label: "本ラフを整えています", icon: "image" },
  draw: { label: "描き方を細かく決めています", icon: "paint" },
  fix: { label: "直す所を確かめています", icon: "eye" },
}

/** Agents may explain a command themselves. Use it only if it reads as plain Japanese. */
function own(description: string): string | null {
  const text = description.trim().replace(/[。.]$/, "")
  const plain = /[\p{Script=Hiragana}]/u.test(text) && !/[`/\\{}<>=_]|\.\w{2,4}\b|\b[a-z]{4,}\b/i.test(text)
  return plain && text.length <= 36 ? text : null
}

const text = (value: unknown) => (typeof value === "string" ? value : "")
const base = (path: string) => path.split(/[\\/]/).pop() ?? ""

/** The part of a file name that says which area it is about, if it is Japanese. */
function subject(command: string): string {
  const names = command.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{2,14}/gu)
  return names?.length === 1 ? names[0] : ""
}

function shell(command: string, job: Job): Described {
  if (/--help\b/.test(command)) return { label: "道具の使い方を確かめています", icon: "note" }
  const found = [...command.matchAll(/(?:^|[\s;&|/'"(])(?:drawing|run\.mjs"?)\s+([a-z-]+)/g)].map((m) => m[1]).filter((c) => c in COMMANDS)
  // The last command decides, since checks usually run before the main step.
  const name = found.find((c) => c === "batch" || c === "export" || c === "image") ?? found[found.length - 1]
  if (name === "preview" && /--(compare|try-|reference)/.test(command)) return { label: "見え方を並べて比べています", icon: "eye" }
  if (name === "batch") {
    const part = subject(command)
    if (part) return { label: `線を引いています（${part}）`, icon: "pen" }
  }
  if (name) return COMMANDS[name]
  if (/\b(curl|wget)\b/.test(command)) return { label: "参考になる資料を集めています", icon: "search" }
  if (/\bpython3?\b|\.py\b/.test(command)) return SCRIPT[job]
  if (/SKILL\.md|\/references\b/.test(command)) return { label: "描き方の手順を確認しています", icon: "note" }
  return { label: "作業を進めています", icon: "gear" }
}

export function describe(name: string, input: Record<string, unknown>, job: Job): Described {
  const path = text(input.file_path) || text(input.path)
  switch (name) {
    case "Bash":
    case "PowerShell": {
      const known = shell(text(input.command), job)
      const said = own(text(input.description))
      return said ? { ...known, label: said } : known
    }
    case "Read":
      if (/SKILL\.md$|[\\/]references[\\/]/.test(path)) return { label: "描き方の手順を確認しています", icon: "note" }
      if (/\.(png|jpe?g|webp|gif)$/i.test(path)) return { label: "絵を開いて確かめています", icon: "eye" }
      return { label: "制作の記録を確認しています", icon: "note" }
    case "Write":
    case "Edit":
      if (base(path) === "state.md") return { label: "制作メモを書いています", icon: "note" }
      if (/\.json$/.test(path)) return { label: "筆の運びを決めています", icon: "pen" }
      if (/\.py$/.test(path)) return { label: "色と影の重ね方を決めています", icon: "paint" }
      return { label: "制作メモを書いています", icon: "note" }
    case "WebSearch": {
      const query = text(input.query)
      return { label: query ? `「${query.slice(0, 40)}」を調べています` : "資料を調べています", icon: "search" }
    }
    case "WebFetch":
      return { label: "資料のページを見ています", icon: "search" }
    case "Glob":
    case "Grep":
      return { label: "ファイルを探しています", icon: "search" }
    case "Skill":
      return { label: "描き方の手順を開いています", icon: "note" }
    case "Task":
      return { label: "調べものをしています", icon: "search" }
    default:
      return { label: "作業を進めています", icon: "gear" }
  }
}
