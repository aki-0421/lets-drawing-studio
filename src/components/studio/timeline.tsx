import { FlipVertical2Icon, MaximizeIcon, PauseIcon, PlayIcon, RotateCcwSquareIcon, RotateCwSquareIcon, SkipForwardIcon, ZapIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react"
import { IconButton } from "@/components/common/basics"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { currentStage, useCanvas } from "@/studio/canvas"

const SPEEDS = [
  { value: "1", label: "ふつう" },
  { value: "4", label: "はやい" },
  { value: "16", label: "とても速い" },
]

/** Replays the drawing in the order it was drawn. */
export function Timeline() {
  const { cursor, length, live, playing, speed, stages, stage, view } = useCanvas()
  const waiting = live && length - cursor > 12
  const at = (index: number) => currentStage()?.seek(index)
  return (
    <div className="@container shrink-0 border-t border-line">
      <div className="flex h-11 items-center gap-2 px-2 @max-xl:gap-1">
        <IconButton
          icon={playing ? PauseIcon : PlayIcon} label={playing ? "止める" : "描いた順に見る"} side="top" disabled={!length}
          onClick={() => (playing ? currentStage()?.pause() : currentStage()?.play(speed))}
        />
        <Select items={SPEEDS} value={String(speed)} onValueChange={(v) => {
          useCanvas.setState({ speed: Number(v) })
          const s = currentStage()
          if (s) s.speed = Number(v)
        }}>
          <SelectTrigger size="sm" aria-label="再生の速さ" className="w-28 border-transparent bg-transparent text-xs @max-xl:w-22">
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} side="top">
            {SPEEDS.map((s) => (
              <SelectItem key={s.value} value={s.value}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative min-w-24 flex-1">
          <Slider
            aria-label="描いた順番" min={0} max={Math.max(1, length)} value={[cursor]} disabled={!length}
            onValueChange={(v) => at(Array.isArray(v) ? v[0] : v)}
          />
          <div aria-hidden className="pointer-events-none absolute inset-x-1.5 top-full mt-0.5 h-1.5">
            {length > 0 && stages.map((s) => (
              <span key={s.at} className="absolute h-1.5 w-px bg-foreground/35" style={{ left: `${(s.at / length) * 100}%` }} />
            ))}
          </div>
        </div>
        <span className="w-44 min-w-16 truncate text-xs text-muted-foreground tabular-nums">
          {length > 0 ? `${cursor.toLocaleString()} / ${length.toLocaleString()} 手` : "まだ描かれていません"}
          {stage && `・${stage}`}
        </span>
        {!live && (
          <Button size="xs" variant="secondary" onClick={() => currentStage()?.follow()}>
            <SkipForwardIcon />
            最新に戻る
          </Button>
        )}
        {waiting && (
          <Button size="xs" variant="secondary" onClick={() => currentStage()?.catchUp()}>
            <ZapIcon />
            すぐ見る
          </Button>
        )}
        <span aria-hidden className="mx-1 h-5 w-px bg-border" />
        {/* Shift and the space bar turn the page as well, so these give way first. */}
        <span className="flex gap-2 @max-2xl:hidden">
          <IconButton icon={RotateCcwSquareIcon} label="左に回す" side="top" onClick={() => currentStage()?.setView({ angle: view.angle - Math.PI / 12 })} />
          <IconButton icon={RotateCwSquareIcon} label="右に回す" side="top" onClick={() => currentStage()?.setView({ angle: view.angle + Math.PI / 12 })} />
        </span>
        <IconButton icon={FlipVertical2Icon} label="左右を反転して確認" side="top" className="@max-xl:hidden" pressed={view.flip} onClick={() => currentStage()?.setView({ flip: !view.flip })} />
        <IconButton icon={ZoomOutIcon} label="縮小" shortcut="⌘−" side="top" onClick={() => zoom(1 / 1.25)} />
        <button
          type="button" className="w-12 rounded-md py-1 text-center text-xs tabular-nums outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => zoom(1 / view.zoom)} aria-label="原寸で表示"
        >
          {Math.round(view.zoom * 100)}%
        </button>
        <IconButton icon={ZoomInIcon} label="拡大" shortcut="⌘+" side="top" onClick={() => zoom(1.25)} />
        <IconButton icon={MaximizeIcon} label="全体を表示" shortcut="⌘0" side="top" onClick={fit} />
      </div>
    </div>
  )
}

export function zoom(factor: number) {
  const stage = currentStage()
  if (stage) stage.zoomAt(factor, stage.size.width / 2, stage.size.height / 2)
}

export function fit() {
  const stage = currentStage()
  if (!stage) return
  stage.setView({ angle: 0 })
  stage.fit()
}
