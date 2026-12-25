import { BookmarkPlusIcon, HistoryIcon } from "lucide-react"
import { useState } from "react"
import { dateText, ProjectImage } from "@/components/common/basics"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { Version } from "@/lib/types"
import { currentStage, isEmpty, useCanvas } from "@/studio/canvas"
import { readVersion, restoreVersion, snapshot, useStudio } from "@/studio/session"

const NONE: Version[] = []

/** Earlier states of the drawing. Hold a button to compare, or go back to one. */
export function Versions() {
  const versions = useStudio((s) => s.project?.versions) ?? NONE
  const running = useStudio((s) => s.run !== null)
  const drawn = useCanvas((s) => s.length > 0)
  const [open, setOpen] = useState(false)
  const [back, setBack] = useState<Version | null>(null)
  const [comparing, setComparing] = useState<string | null>(null)

  const compare = (version: Version) => {
    let held = true
    setComparing(version.id)
    void readVersion(version).then((history) => {
      if (held && history) void currentStage()?.setCompare(history.events)
    })
    const end = () => {
      held = false
      setComparing(null)
      void currentStage()?.setCompare(null)
      for (const type of ["pointerup", "keyup", "blur"]) window.removeEventListener(type, end)
    }
    for (const type of ["pointerup", "keyup", "blur"]) window.addEventListener(type, end)
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
          <HistoryIcon />
          版
        </PopoverTrigger>
        <PopoverContent align="end" className="w-88 p-0">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <h2 className="flex-1 text-sm font-semibold">これまでの版</h2>
            <Button size="xs" variant="secondary" disabled={!drawn} onClick={() => !isEmpty() && void snapshot("残した版", true)}>
              <BookmarkPlusIcon />
              今の状態を残す
            </Button>
          </div>
          {versions.length === 0 ? (
            <p className="px-3 py-5 text-xs/5 text-pretty text-muted-foreground">直す前や完成したときの状態が、ここに自動で残ります。いつでも見比べたり、戻したりできます。</p>
          ) : (
            <ul className="quiet-scroll max-h-96 overflow-y-auto py-1">
              {[...versions].reverse().map((v) => (
                <li key={v.id} className="flex items-center gap-2.5 px-3 py-1.5">
                  <ProjectImage path={`.studio/versions/${v.id}.png`} alt="" className="h-14 w-11 shrink-0 rounded-sm border bg-white object-contain" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium">{v.label}</p>
                    <p className="truncate text-[0.68rem] text-muted-foreground tabular-nums">
                      {dateText(v.at)}・{v.events.toLocaleString()} 手
                    </p>
                  </div>
                  <Button
                    size="xs" variant="ghost" aria-pressed={comparing === v.id} title="押しているあいだ、この版を表示します"
                    onPointerDown={() => compare(v)}
                    onKeyDown={(e) => {
                      if (e.repeat || (e.key !== " " && e.key !== "Enter")) return
                      e.preventDefault()
                      compare(v)
                    }}
                  >
                    押して比べる
                  </Button>
                  <Button size="xs" variant="outline" disabled={running} onClick={() => setBack(v)}>
                    戻す
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </PopoverContent>
      </Popover>
      <AlertDialog open={back !== null} onOpenChange={(o) => !o && setBack(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>「{back?.label}」の状態に戻しますか？</AlertDialogTitle>
            <AlertDialogDescription>今の絵は「戻す前」という名前で残るので、あとから取り消せます。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>やめる</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (back) void restoreVersion(back)
                setBack(null)
                setOpen(false)
              }}
            >
              この状態に戻す
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
