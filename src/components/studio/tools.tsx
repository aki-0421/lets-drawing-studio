import {
  EraserIcon, HandIcon, type LucideIcon, MessageCircleWarningIcon, PaintBucketIcon, PenLineIcon, PipetteIcon, RedoIcon, SendIcon, TrashIcon, UndoIcon,
} from "lucide-react"
import { useState } from "react"
import { IconButton, NoteNumber, PanelTitle } from "@/components/common/basics"
import { BrushSample } from "@/components/common/brush-sample"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { BRUSH_GROUPS, BRUSHES } from "@/engine/brushes"
import type { Note } from "@/lib/types"
import { cn } from "@/lib/utils"
import { currentStage, redo, setSize, type ToolId, undo, useCanvas } from "@/studio/canvas"
import { say, setNotes, useStudio } from "@/studio/session"
import { ColorWheel } from "./color-wheel"

const NONE: Note[] = []

export const TOOLS: { id: ToolId; label: string; icon: LucideIcon; key: string }[] = [
  { id: "hand", label: "見る（動かす）", icon: HandIcon, key: "H" },
  { id: "pen", label: "ペン", icon: PenLineIcon, key: "P" },
  { id: "eraser", label: "消しゴム", icon: EraserIcon, key: "E" },
  { id: "fill", label: "塗りつぶし", icon: PaintBucketIcon, key: "G" },
  { id: "picker", label: "色をひろう", icon: PipetteIcon, key: "I" },
  { id: "note", label: "赤ペンで伝える", icon: MessageCircleWarningIcon, key: "N" },
]

export const selectTool = (tool: ToolId) => useCanvas.setState({ tool })

export function ToolRail() {
  const tool = useCanvas((s) => s.tool)
  const color = useCanvas((s) => s.color)
  const canUndo = useCanvas((s) => s.canUndo)
  const canRedo = useCanvas((s) => s.canRedo)
  return (
    <nav aria-label="道具" className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line py-2">
      {TOOLS.map((t) => (
        <IconButton
          key={t.id} icon={t.icon} label={t.label} shortcut={t.key} side="right" size="icon" pressed={tool === t.id}
          className={t.id === "note" ? "mt-2 text-note hover:text-note aria-pressed:text-note" : undefined}
          onClick={() => selectTool(t.id)}
        />
      ))}
      <button
        type="button" aria-label="ペンの色" onClick={() => tool !== "pen" && tool !== "fill" && selectTool("pen")}
        className="mt-3 size-7 rounded-full border-2 border-background ring-1 ring-foreground/40 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        style={{ backgroundColor: color }}
      />
      <div className="flex-1" />
      <IconButton icon={UndoIcon} label="取り消す" shortcut="⌘Z" side="right" size="icon" disabled={!canUndo} onClick={undo} />
      <IconButton icon={RedoIcon} label="やり直す" shortcut="⇧⌘Z" side="right" size="icon" disabled={!canRedo} onClick={redo} />
    </nav>
  )
}

export function ToolPanel() {
  const tool = useCanvas((s) => s.tool)
  if (tool === "hand") return null
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-line">
      {tool === "note" ? <NoteList /> : <PenPanel tool={tool} />}
    </aside>
  )
}

function PenPanel({ tool }: { tool: "pen" | "eraser" | "fill" | "picker" }) {
  const s = useCanvas()
  const painting = tool === "pen" || tool === "fill" || tool === "picker"
  return (
    <>
      <PanelTitle>{TOOLS.find((t) => t.id === tool)?.label}</PanelTitle>
      {painting && (
        <div className="border-b border-line p-3">
          <ColorWheel />
        </div>
      )}
      <div className="flex flex-col gap-4 border-b border-line p-3">
        {(tool === "pen" || tool === "eraser") && (
          <Amount label="太さ" value={tool === "eraser" ? s.size.eraser : s.size.pen} unit="px" min={1} max={300} curve={2.4} onChange={setSize} />
        )}
        {tool !== "picker" && (
          <Amount label="濃さ" value={Math.round(s.opacity * 100)} unit="%" min={5} max={100} onChange={(v) => useCanvas.setState({ opacity: v / 100 })} />
        )}
        {(tool === "pen" || tool === "eraser") && (
          <Amount label="手ブレ補正" value={s.steady} min={0} max={40} onChange={(steady) => useCanvas.setState({ steady })} />
        )}
        {tool === "fill" && (
          <Amount label="すき間を閉じる" value={s.gap} unit="px" min={0} max={40} onChange={(gap) => useCanvas.setState({ gap })} />
        )}
        {tool === "picker" && <p className="text-xs text-pretty text-muted-foreground">絵の上をクリックすると、その色をペンの色にします。</p>}
      </div>
      {tool === "pen" && <BrushList value={s.brush} onChange={(brush) => useCanvas.setState({ brush })} />}
      {tool === "eraser" && <BrushList value={s.eraser} onChange={(eraser) => useCanvas.setState({ eraser })} only={["round", "soft_round", "airbrush", "pencil", "chalk"]} />}
    </>
  )
}

/** A slider that can move more finely at the small end. */
function Amount({
  label, value, unit = "", min, max, curve = 1, onChange,
}: {
  label: string
  value: number
  unit?: string
  min: number
  max: number
  curve?: number
  onChange: (value: number) => void
}) {
  const position = ((value - min) / (max - min)) ** (1 / curve) * 1000
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">
          {value < 10 && !Number.isInteger(value) ? value.toFixed(1) : Math.round(value)}
          {unit}
        </span>
      </div>
      <Slider
        aria-label={label} min={0} max={1000} value={[position]}
        onValueChange={(v) => {
          const next = min + ((Array.isArray(v) ? v[0] : v) / 1000) ** curve * (max - min)
          onChange(curve > 1 && next < 10 ? Math.round(next * 2) / 2 : Math.round(next))
        }}
      />
    </div>
  )
}

function BrushList({ value, onChange, only }: { value: string; onChange: (name: string) => void; only?: string[] }) {
  const home = BRUSH_GROUPS.find((g) => g.names.includes(value)) ?? BRUSH_GROUPS[0]
  const [group, setGroup] = useState(home.label)
  const names = only ?? BRUSH_GROUPS.find((g) => g.label === group)?.names ?? []
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!only && (
        <div className="p-2 pb-1">
          <Select items={BRUSH_GROUPS.map((g) => ({ value: g.label, label: g.label }))} value={group} onValueChange={(v) => setGroup(v as string)}>
            <SelectTrigger size="sm" className="w-full" aria-label="ペンの種類">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {BRUSH_GROUPS.map((g) => (
                <SelectItem key={g.label} value={g.label}>
                  {g.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <ul className="quiet-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
        {names.map((name) => (
          <li key={name}>
            <button
              type="button" aria-pressed={value === name} title={BRUSHES[name].use} onClick={() => onChange(name)}
              className="flex w-full flex-col rounded-md px-2 py-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-selected"
            >
              <span className="text-xs">{BRUSHES[name].label}</span>
              <BrushSample brush={name} className="h-6" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function NoteList() {
  const notes = useStudio((s) => s.project?.notes) ?? NONE
  const running = useStudio((s) => s.run !== null)
  const open = notes.filter((n) => !n.sent)
  return (
    <>
      <PanelTitle>赤ペンで伝える</PanelTitle>
      {open.length === 0 ? (
        <p className="p-3 text-xs/6 text-pretty text-muted-foreground">
          直してほしい所を、絵の上で丸く囲んでください。どうしてほしいかを書き添えると、描き手がその場所だけを直します。
        </p>
      ) : (
        <ol className="quiet-scroll min-h-0 flex-1 overflow-y-auto">
          {open.map((n, i) => (
            <li key={n.id} className="group flex items-start gap-1 border-b border-line py-1.5 pr-1.5 pl-2">
              <button
                type="button" className="flex min-w-0 flex-1 gap-2 rounded-md px-1 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => currentStage()?.focus(n.area)}
              >
                <NoteNumber value={i + 1} />
                <span className={cn("text-xs/5 text-pretty", !n.text && "text-muted-foreground")}>{n.text || "ひとこと書き添えてください"}</span>
              </button>
              <Button variant="ghost" size="icon-xs" aria-label={`${i + 1} を消す`} onClick={() => setNotes(notes.filter((x) => x.id !== n.id))}>
                <TrashIcon />
              </Button>
            </li>
          ))}
        </ol>
      )}
      {open.length > 0 && (
        <div className="border-t border-line p-2.5">
          <Button className="w-full" onClick={() => void say("")}>
            <SendIcon />
            {running ? "描きながら直してもらう" : `${open.length}件をまとめて伝える`}
          </Button>
        </div>
      )}
    </>
  )
}
