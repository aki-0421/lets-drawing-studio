import { create } from "zustand"
import { bridge } from "@/lib/bridge"
import { type Brief, defaultBrief, type Role } from "@/lib/types"
import { notify } from "./app"

/** A picture chosen for the next drawing. It is copied once the drawing is created. */
export interface DraftImage {
  id: string
  name: string
  role: Role
  /** A file on disk, or null for a pasted picture. */
  path: string | null
  bytes: Uint8Array<ArrayBuffer>
  url: string
}

export interface Draft {
  brief: Brief
  canvas: { width: number; height: number }
  images: DraftImage[]
  agent: string | null
  image: string | null
}

const empty = (): Draft => ({ brief: defaultBrief(), canvas: { width: 2400, height: 3200 }, images: [], agent: null, image: null })

export const useDraft = create<Draft>(empty)

export function resetDraft() {
  for (const i of useDraft.getState().images) URL.revokeObjectURL(i.url)
  useDraft.setState(empty())
}

export const changeBrief = (change: Partial<Brief>) => useDraft.setState((s) => ({ brief: { ...s.brief, ...change } }))

export const PICTURES = ["png", "jpg", "jpeg", "webp"]

function guess(name: string, first: boolean): Role {
  const rules: [RegExp, Role][] = [
    [/ラフ|下描き|下書き|rough|sketch/i, "rough"],
    [/表情|expression|face/i, "expression"],
    [/衣装|服|costume|cloth|outfit/i, "costume"],
    [/塗り|見本|画風|style/i, "style"],
    [/ポーズ|pose/i, "pose"],
    [/背景|background|scene/i, "background"],
    [/三面|設定|キャラ|view|character|sheet/i, "character"],
  ]
  return rules.find(([r]) => r.test(name))?.[1] ?? (first ? "character" : "costume")
}

export function addImage(name: string, bytes: Uint8Array<ArrayBuffer>, path: string | null) {
  useDraft.setState((s) => {
    const role = guess(name, !s.images.some((i) => i.role === "character"))
    return { images: [...s.images, { id: crypto.randomUUID(), name, role, path, bytes, url: URL.createObjectURL(new Blob([bytes])) }] }
  })
}

export async function addFiles(paths: string[]) {
  const pictures = paths.filter((p) => PICTURES.includes(p.split(".").pop()?.toLowerCase() ?? ""))
  if (!pictures.length) {
    if (paths.length) notify({ message: "PNG、JPEG、WebP の画像を選んでください" })
    return
  }
  for (const path of pictures) {
    try {
      addImage(path.split(/[\\/]/).pop() ?? "画像", await bridge.readPicked(path), path)
    } catch (error) {
      notify(error, "画像を読み込めませんでした")
    }
  }
}

export function setRole(id: string, role: Role) {
  useDraft.setState((s) => ({ images: s.images.map((i) => (i.id === id ? { ...i, role } : i)) }))
}

export function removeImage(id: string) {
  useDraft.setState((s) => {
    const gone = s.images.find((i) => i.id === id)
    if (gone) URL.revokeObjectURL(gone.url)
    return { images: s.images.filter((i) => i.id !== id) }
  })
}
