import {
  ChevronDownIcon, ChevronRightIcon, CornerLeftDownIcon, EyeIcon, EyeOffIcon, FolderIcon, FolderOpenIcon, LayersIcon, LocateFixedIcon, PlusIcon, Trash2Icon,
} from "lucide-react"
import { memo, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { IconButton, PanelTitle } from "@/components/common/basics"
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { MODE_GROUPS, modeLabel } from "@/engine/brushes"
import { cn } from "@/lib/utils"
import {
  addClipped, addLayer, canMove, changeLayer, currentStage, deleteLayer, type LayerRow, moveLayer, onPenTip, renameLayer, showLayers, thumbnail, useCanvas,
} from "@/studio/canvas"
import { type FolderItem, layerTree } from "@/studio/tree"

export function LayerPanel() {
  const rows = useCanvas((s) => s.rows)
  const active = useCanvas((s) => s.active)
  const [manual, setManual] = useState<Record<string, boolean>>({})
  const [drawing, setDrawing] = useState<string | null>(null)
  const [follow, setFollow] = useState(true)
  const [moving, setMoving] = useState<{ name: string; below: string | null; key: string; edge: "top" | "bottom"; ok: boolean } | null>(null)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    let last: string | null = null
    return onPenTip((tip) => {
      const name = tip?.layer ?? null
      if (name === last) return
      last = name
      // Keep the last place open for a moment when the pen lifts.
      if (name) setDrawing(name)
    })
  }, [])

  const focus = follow && drawing ? drawing : active
  // Open only the folders in use: where the agent draws, and what the person selected.
  const opened = useMemo(() => {
    const open = new Set<string>()
    for (const name of [focus, active]) {
      const folder = rows.find((r) => r.name === name)?.folder ?? []
      folder.forEach((_, i) => open.add(folder.slice(0, i + 1).join("/")))
    }
    return open
  }, [rows, focus, active])
  const items = useMemo(() => layerTree(rows, (path) => manual[path] ?? opened.has(path)), [rows, manual, opened])

  useEffect(() => {
    if (!focus) return
    list.current?.querySelector(`[data-layer="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: "nearest" })
  }, [focus])

  const selected = rows.find((r) => r.name === active) ?? rows.find((r) => r.name === focus)

  const drag = (name: string, e: React.PointerEvent) => {
    if (e.button !== 0) return
    const y0 = e.clientY
    let state: typeof moving = null
    const move = (ev: PointerEvent) => {
      if (!state && Math.abs(ev.clientY - y0) < 6) return
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>("[data-key]")
      const item = items.find((i) => i.key === over?.dataset.key)
      if (!item || !over) return
      const box = over.getBoundingClientRect()
      const upper = ev.clientY < box.top + box.height / 2
      const bases = rows.filter((r) => r.clip === null)
      const above = (n: string) => bases[bases.findIndex((r) => r.name === n) + 1]?.name ?? null
      const base = (n: string) => rows.find((r) => r.name === n)?.clip ?? n
      const front = item.kind === "folder" ? base(item.layers[0]) : base(item.row.name)
      const back = item.kind === "folder" ? base(item.layers[item.layers.length - 1]) : front
      const inside = item.kind === "folder" && item.open
      const below = upper || inside ? above(front) : back
      state = { name, below, key: item.key, edge: upper ? "top" : "bottom", ok: canMove(name, below) }
      setMoving(state)
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      setMoving(null)
      if (!state) return
      if (!state.ok || !moveLayer(state.name, state.below)) {
        if (state.below !== state.name) toast("その位置には入れられません。フォルダの中身は、同じフォルダの中で動かせます")
      }
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }

  const step = (name: string, by: 1 | -1) => {
    const bases = rows.filter((r) => r.clip === null)
    const at = bases.findIndex((r) => r.name === name)
    if (at < 0) return
    const below = by === 1 ? (bases[at + 2]?.name ?? null) : bases[at - 1]?.name
    if (below === undefined || !moveLayer(name, below)) toast("これ以上は動かせません")
  }

  return (
    <section aria-label="レイヤー" className="flex h-full min-h-0 flex-col">
      <PanelTitle
        actions={
          <>
            <IconButton icon={LocateFixedIcon} label="描いている層を追いかける" size="icon-xs" pressed={follow} onClick={() => setFollow(!follow)} />
            <IconButton icon={PlusIcon} label="新しいレイヤー" size="icon-xs" onClick={addLayer} />
            <IconButton
              icon={Trash2Icon} label={selected?.byHand ? "レイヤーを削除" : "レイヤーを隠す"} size="icon-xs" disabled={!active}
              onClick={() => active && deleteLayer(active)}
            />
          </>
        }
      >
        レイヤー
      </PanelTitle>
      <Blend row={selected} />
      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-pretty text-muted-foreground">
          <LayersIcon className="size-6 opacity-50" />
          描きはじめると、線や色がここに重なっていきます。
        </div>
      ) : (
        <ul ref={list} className="quiet-scroll min-h-0 flex-1 overflow-y-auto pb-6">
          {items.map((item) => (
            <li
              key={item.key} data-key={item.key} data-layer={item.kind === "layer" ? item.row.name : undefined}
              className={cn(
                "relative",
                moving?.key === item.key && "after:absolute after:inset-x-1 after:z-1 after:h-0.5 after:bg-primary",
                moving?.key === item.key && (moving.edge === "top" ? "after:-top-px" : "after:-bottom-px"),
                moving?.key === item.key && !moving.ok && "after:bg-destructive",
              )}
            >
              {item.kind === "folder" ? (
                <Folder item={item} onToggle={() => setManual({ ...manual, [item.path]: !item.open })} />
              ) : (
                <Row row={item.row} depth={item.depth} active={item.row.name === active} drawing={item.row.name === drawing && follow} onDrag={drag} onStep={step} />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Blend({ row }: { row: LayerRow | undefined }) {
  const [value, setValue] = useState<number | null>(null)
  const opacity = value ?? Math.round((row?.opacity ?? 1) * 100)
  return (
    <div className="flex shrink-0 items-center gap-2.5 border-b border-line px-2 py-1.5">
      <Select value={row?.mode ?? "normal"} items={MODE_GROUPS.flat().map((m) => ({ value: m, label: modeLabel(m) }))} disabled={!row} onValueChange={(mode) => row && changeLayer(row.name, { mode: mode as string })}>
        <SelectTrigger size="sm" className="w-32 text-xs" aria-label="重ね方">
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} className="max-h-96">
          {MODE_GROUPS.map((group, i) => (
            <SelectGroup key={group[0]}>
              {i > 0 && <SelectSeparator />}
              {group.map((m) => (
                <SelectItem key={m} value={m}>
                  {modeLabel(m)}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      <Slider
        aria-label="不透明度" className="flex-1" min={0} max={100} value={[opacity]} disabled={!row}
        onValueChange={(v) => {
          const n = Array.isArray(v) ? v[0] : v
          setValue(n)
          if (row) changeLayer(row.name, { opacity: n / 100 })
        }}
        onValueCommitted={() => setValue(null)}
      />
      <span className="w-9 text-right text-xs tabular-nums">{opacity}%</span>
    </div>
  )
}

function Eye({ visible, label, onClick }: { visible: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button" aria-label={visible ? `${label} を隠す` : `${label} を表示`} aria-pressed={visible}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className="flex w-8 shrink-0 items-center justify-center self-stretch border-r border-line text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {visible ? <EyeIcon className="size-3.5" /> : <EyeOffIcon className="size-3.5 opacity-35" />}
    </button>
  )
}

function Folder({ item, onToggle }: { item: FolderItem; onToggle: () => void }) {
  const spotlight = useSpotlight(item.layers)
  return (
    <div className="flex h-8 items-center border-b border-line bg-foreground/4">
      <Eye visible={item.visible} label={item.name} onClick={() => showLayers(item.layers, !item.visible)} />
      <button
        type="button" aria-expanded={item.open} onClick={onToggle} {...spotlight} style={{ paddingLeft: 6 + item.depth * 14 }}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 pr-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {item.open ? <ChevronDownIcon className="size-3.5 shrink-0" /> : <ChevronRightIcon className="size-3.5 shrink-0" />}
        {item.open ? <FolderOpenIcon className="size-4 shrink-0 text-muted-foreground" /> : <FolderIcon className="size-4 shrink-0 text-muted-foreground" />}
        <span className={cn("truncate text-xs", item.open && "font-semibold")}>{item.name}</span>
        <span className="ml-auto text-[0.65rem] text-muted-foreground tabular-nums">{!item.open && item.layers.length}</span>
      </button>
    </div>
  )
}

/** Rest the pointer on a row to see where it is in the picture. */
function useSpotlight(names: string[]) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const shown = useRef(false)
  const end = () => {
    clearTimeout(timer.current)
    if (shown.current) currentStage()?.setSpotlight(null)
    shown.current = false
  }
  // The row may go away under the pointer, for example with its layer.
  useEffect(() => () => end(), [])
  return {
    onPointerEnter: () => {
      timer.current = setTimeout(() => {
        shown.current = true
        currentStage()?.setSpotlight(names)
      }, 650)
    },
    onPointerLeave: end,
    onPointerDown: end,
  }
}

const Row = memo(function Row({
  row, depth, active, drawing, onDrag, onStep,
}: {
  row: LayerRow
  depth: number
  active: boolean
  drawing: boolean
  onDrag: (name: string, e: React.PointerEvent) => void
  onStep: (name: string, by: 1 | -1) => void
}) {
  const [editing, setEditing] = useState(false)
  const spotlight = useSpotlight(useMemo(() => [row.name], [row.name]))
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div
            className={cn("flex h-11 items-center border-b border-line", active ? "bg-selected" : drawing ? "bg-selected/55" : "hover:bg-foreground/5", !row.visible && "text-muted-foreground")}
          />
        }
      >
        <Eye visible={row.visible} label={row.name} onClick={() => changeLayer(row.name, { visible: !row.visible })} />
        <div
          role="button" tabIndex={0} aria-pressed={active} style={{ paddingLeft: 8 + depth * 14 }}
          className="flex h-full min-w-0 flex-1 items-center gap-2 pr-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={() => useCanvas.setState({ active: active ? null : row.name })}
          onDoubleClick={() => row.byHand && setEditing(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !editing) useCanvas.setState({ active: active ? null : row.name })
          }}
          {...spotlight}
          onPointerDown={(e) => {
            spotlight.onPointerDown()
            if (!editing && row.clip === null) onDrag(row.name, e)
          }}
        >
          {row.clip !== null && <CornerLeftDownIcon className="-mr-0.5 size-3.5 shrink-0 text-muted-foreground" aria-label="下のレイヤーの形で切り抜く" />}
          <Thumb name={row.name} revision={row.revision} kind="pixels" />
          {row.mask && <Thumb name={row.name} revision={row.revision} kind="mask" />}
          {editing ? (
            <input
              // biome-ignore lint/a11y/noAutofocus: renaming starts from a double click on this row
              autoFocus defaultValue={row.name} aria-label="レイヤー名"
              className="h-6 min-w-0 flex-1 rounded-sm border bg-card px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onBlur={(e) => {
                setEditing(false)
                renameLayer(row.name, e.target.value)
              }}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur()
                if (e.key === "Escape") {
                  e.currentTarget.value = row.name
                  e.currentTarget.blur()
                }
              }}
            />
          ) : (
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-xs", active && "font-semibold")}>{row.name}</span>
              {(row.mode !== "normal" || row.opacity < 1) && (
                <span className="block truncate text-[0.65rem] text-muted-foreground tabular-nums">
                  {[row.mode !== "normal" && modeLabel(row.mode), row.opacity < 1 && `${Math.round(row.opacity * 100)}%`].filter(Boolean).join("・")}
                </span>
              )}
            </span>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-52">
        <ContextMenuItem onClick={() => addClipped(row.name)}>この形で切り抜くレイヤーを足す</ContextMenuItem>
        {row.byHand && <ContextMenuItem onClick={() => setEditing(true)}>名前を変える</ContextMenuItem>}
        {row.clip === null && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => onStep(row.name, 1)}>ひとつ前へ</ContextMenuItem>
            <ContextMenuItem onClick={() => onStep(row.name, -1)}>ひとつ奥へ</ContextMenuItem>
          </>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem variant={row.byHand ? "destructive" : "default"} onClick={() => deleteLayer(row.name)}>
          {row.byHand ? "削除" : "隠す"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
})

const queue: (() => void)[] = []
let working = false
/** Reading pixels back is slow, so thumbnails take turns between frames. */
function later(task: () => void) {
  queue.push(task)
  if (working) return
  working = true
  const run = () => {
    const until = performance.now() + 5
    while (queue.length && performance.now() < until) queue.shift()?.()
    if (queue.length) setTimeout(run, 24)
    else working = false
  }
  setTimeout(run, 24)
}

function Thumb({ name, revision, kind }: { name: string; revision: number; kind: "pixels" | "mask" }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new IntersectionObserver(([entry]) => setSeen(entry.isIntersecting))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!seen) return
    void revision
    let active = true
    const timer = setTimeout(
      () =>
        later(() => {
          const c = active ? ref.current?.getContext("2d") : null
          const image = c && thumbnail([name], 68, kind)
          if (c && image) c.putImageData(image, 0, 0)
        }),
      120,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [seen, name, revision, kind])
  return <canvas ref={ref} width={68} height={68} aria-hidden className={cn("size-8 shrink-0 rounded-[3px] ring-1 ring-black/40", kind === "mask" ? "bg-black" : "checker")} />
}
