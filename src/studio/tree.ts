import type { LayerRow } from "@/studio/canvas"

export type FolderItem = {
  kind: "folder"
  /** Unique in the list, even when a folder comes back further down. */
  key: string
  path: string
  name: string
  depth: number
  open: boolean
  layers: string[]
  visible: boolean
}
export type LayerItem = { kind: "layer"; key: string; row: LayerRow; depth: number }
export type TreeItem = FolderItem | LayerItem

/** Folders are listed from the front of the picture to the back, as in a PSD. */
export function layerTree(rows: LayerRow[], isOpen: (path: string) => boolean): TreeItem[] {
  const items: TreeItem[] = []
  const stack: FolderItem[] = []
  const times = new Map<string, number>()
  // Clipped layers appear above their base.
  for (const row of [...rows].reverse()) {
    const paths = row.folder.map((_, i) => row.folder.slice(0, i + 1).join("/"))
    while (stack.length && stack[stack.length - 1].path !== paths[stack.length - 1]) stack.pop()
    for (let depth = stack.length; depth < paths.length; depth++) {
      const path = paths[depth]
      const time = (times.get(path) ?? 0) + 1
      times.set(path, time)
      const item: FolderItem = {
        kind: "folder", key: time > 1 ? `${path}#${time}` : path, path, name: row.folder[depth], depth, open: isOpen(path), layers: [], visible: false,
      }
      if (stack.every((s) => s.open)) items.push(item)
      stack.push(item)
    }
    for (const folder of stack) {
      folder.layers.push(row.name)
      if (row.visible) folder.visible = true
    }
    if (stack.every((s) => s.open)) items.push({ kind: "layer", key: `layer:${row.name}`, row, depth: row.folder.length })
  }
  return items
}
