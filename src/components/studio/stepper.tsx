import { CheckIcon, ChevronRightIcon } from "lucide-react"
import type { Project } from "@/lib/types"
import { cn } from "@/lib/utils"
import { currentStage, useCanvas } from "@/studio/canvas"

export type Looking = "roughs" | "main" | null

const STEPS = ["構図", "本ラフ", "線画", "塗り", "仕上げ"] as const
const LATE = new Set(["光", "仕上げ", "背景", "前景"])
const PAINT = new Set(["ベタ", "表情", "影"])

/** Where the drawing is on its way. Finished steps can be looked at again. */
export function Stepper({ project, looking, onLook }: { project: Project; looking: Looking; onLook: (view: Looking) => void }) {
  const stageRank = useCanvas((s) => {
    let rank = 2
    for (const r of s.rows) {
      if (r.revision === 0) continue
      if (LATE.has(r.folder[0])) rank = Math.max(rank, 4)
      else if (PAINT.has(r.folder[0])) rank = Math.max(rank, 3)
    }
    return rank
  })
  if (project.phase === "free") return null
  const own = project.brief.references.some((r) => r.role === "rough")
  const now = project.phase === "done" ? 5 : project.phase === "roughs" ? 0 : project.phase === "main" ? 1 : stageRank
  const skipped = own || (project.phase === "done" && !project.main)
  return (
    <ol className="flex items-center text-xs" aria-label="制作の段階">
      {STEPS.map((label, i) => {
        if (skipped && i < 2) return null
        const done = i < now
        const current = i === now
        const target: Looking = i === 0 ? "roughs" : i === 1 ? "main" : null
        const active = looking === null ? current : looking === target && target !== null
        const usable = done && (i < 2 ? (i === 0 ? project.chosen !== null : project.main !== null) : true)
        return (
          <li key={label} className="flex items-center">
            {i > (skipped ? 2 : 0) && <ChevronRightIcon aria-hidden className="mx-0.5 size-3.5 text-muted-foreground/60" />}
            <button
              type="button" disabled={!usable && !current} aria-current={current ? "step" : undefined}
              onClick={() => {
                if (i < 2 && done) onLook(looking === target ? null : target)
                else {
                  onLook(null)
                  currentStage()?.follow()
                }
              }}
              className={cn(
                "flex items-center gap-1 rounded-md px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active ? "bg-selected font-semibold" : done ? "text-foreground hover:bg-accent" : "text-muted-foreground",
              )}
            >
              {done && <CheckIcon className="size-3 text-primary" />}
              {label}
            </button>
          </li>
        )
      })}
    </ol>
  )
}
