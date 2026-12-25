import { ArrowRightIcon, CheckIcon, MaximizeIcon, PlayIcon, RefreshCwIcon } from "lucide-react"
import { useState } from "react"
import { Elapsed, ProjectImage } from "@/components/common/basics"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import type { Project, Rough } from "@/lib/types"
import { cn } from "@/lib/utils"
import { approveMain, askMoreRoughs, backToRoughs, chooseRough, continueWork, reviseMain, useStudio } from "@/studio/session"

/** Three ideas side by side, filled in as they are finished. */
export function RoughBoard({ project, review }: { project: Project; review: boolean }) {
  const roughs = useStudio((s) => s.roughs)
  const run = useStudio((s) => s.run)
  const making = useStudio((s) => s.making)
  const made = useStudio((s) => s.made)
  const status = useStudio((s) => s.status)
  const [picked, setPicked] = useState<string | null>(null)
  const [wish, setWish] = useState("")
  const [large, setLarge] = useState<Rough | null>(null)
  const working = run !== null
  const interrupted = !working && !review && !project.waiting
  const chosen = roughs.find((r) => r.id === (picked ?? (review ? project.chosen : null)))
  const slots = Math.max(3, roughs.length)
  const ratio = project.canvas.width / project.canvas.height
  return (
    <div className="absolute inset-0 z-2 flex flex-col bg-background">
      <div className="quiet-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5">
        <div className="mb-4">
          <h1 className="text-lg font-semibold text-balance">{working ? "ラフを3案つくっています" : interrupted ? "ラフづくりが途中で止まっています" : review ? "選んだときのラフ" : "どの案で描きますか？"}</h1>
          <p className="mt-1 text-sm text-pretty text-muted-foreground">
            {working ? "できた案から順に並びます。1案に数分かかります。" : interrupted ? "続きから再開できます。すでにある案を選んで進めることもできます。" : review ? "別の案を選ぶと、本ラフからやり直します。今の絵は「版」に残ります。" : "絵をクリックして選んでください。気になる点は、選んだあとに書き添えられます。"}
          </p>
        </div>
        <ul className="grid flex-1 content-start gap-4" style={{ gridTemplateColumns: `repeat(${slots}, minmax(0, 1fr))` }}>
          {Array.from({ length: slots }, (_, i) => {
            const rough = roughs[i]
            const letter = rough?.id ?? String.fromCharCode(65 + i)
            if (!rough) {
              const drawing = making.some((m) => m.startsWith(letter))
              const early = made.find((m) => new RegExp(`^concept/${letter}\\.`).test(m))
              return (
                <li key={letter} className="min-w-0">
                  {early && !drawing ? (
                    <div className="overflow-hidden rounded-lg border bg-white" style={{ aspectRatio: ratio }}>
                      <ProjectImage path={early} alt={`案 ${letter}（確認中）`} className="size-full object-contain opacity-70" />
                    </div>
                  ) : (
                    <Skeleton className="flex w-full items-center justify-center rounded-lg" style={{ aspectRatio: ratio }}>
                      {drawing && <Spinner className="size-5 text-muted-foreground" />}
                    </Skeleton>
                  )}
                  <p className="mt-2 text-sm text-muted-foreground">
                    案 {letter}
                    {drawing ? "・描いています" : early ? "・描き手が確かめています" : ""}
                  </p>
                </li>
              )
            }
            const selected = chosen?.id === rough.id
            return (
              <li key={rough.id} className="group relative min-w-0">
                <button
                  type="button" aria-pressed={selected} disabled={working} onClick={() => setPicked(rough.id)}
                  className={cn("block w-full overflow-hidden rounded-lg border bg-white text-left outline-none focus-visible:ring-2 focus-visible:ring-ring", selected && "border-primary ring-2 ring-primary")}
                >
                  <span className="block w-full" style={{ aspectRatio: ratio }}>
                    <ProjectImage path={rough.image} alt={`案 ${rough.id}: ${rough.title}`} className="size-full object-contain" />
                  </span>
                </button>
                {selected && (
                  <span className="pointer-events-none absolute top-2 left-2 flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground">
                    <CheckIcon className="size-4" />
                  </span>
                )}
                <Button variant="secondary" size="icon-sm" aria-label={`案 ${rough.id} を大きく見る`} className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => setLarge(rough)}>
                  <MaximizeIcon />
                </Button>
                <p className="mt-2 text-sm font-medium text-balance">
                  {rough.id}. {rough.title}
                </p>
                <p className="mt-0.5 text-xs/5 text-pretty text-muted-foreground">{rough.note}</p>
              </li>
            )
          })}
        </ul>
      </div>
      <div className="flex min-h-15 shrink-0 items-center gap-2 border-t border-line px-6 py-2.5">
        {working ? (
          <p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-sm">
            <Spinner className="size-4 shrink-0" />
            <span className="truncate">{status || "考えています"}</span>
            <span className="shrink-0 text-muted-foreground">
              <Elapsed since={run.started} />
            </span>
          </p>
        ) : (
          <>
            {interrupted ? (
              <Button variant="outline" onClick={() => void continueWork()}>
                <PlayIcon />
                続きをつくってもらう
              </Button>
            ) : (
              <Button variant="ghost" onClick={() => void askMoreRoughs(wish)}>
                <RefreshCwIcon />
                別の3案を見る
              </Button>
            )}
            <Input
              value={wish} aria-label="書き添える希望" className="flex-1 bg-card" onChange={(e) => setWish(e.target.value)}
              placeholder={chosen ? `案 ${chosen.id} に書き添えたいこと（なくても大丈夫です）` : "希望があれば書いてください"}
            />
            <Button disabled={!chosen} onClick={() => chosen && void chooseRough(chosen, wish)}>
              {chosen ? `案 ${chosen.id} で進める` : "案を選んでください"}
              <ArrowRightIcon />
            </Button>
          </>
        )}
      </div>
      <Dialog open={large !== null} onOpenChange={(open) => !open && setLarge(null)}>
        <DialogContent className="max-h-[92dvh] w-auto max-w-[92vw] p-3 sm:max-w-[92vw]">
          <DialogTitle className="pr-10 text-sm">
            {large?.id}. {large?.title}
          </DialogTitle>
          {large && <ProjectImage path={large.image} alt={large.title} className="max-h-[82dvh] w-auto rounded-md bg-white object-contain" />}
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** The worked-out rough, shown large for the last check before the clean lines. */
export function MainReview({ project, review }: { project: Project; review: boolean }) {
  const roughs = useStudio((s) => s.roughs)
  const run = useStudio((s) => s.run)
  const status = useStudio((s) => s.status)
  const [wish, setWish] = useState("")
  const base = roughs.find((r) => r.id === project.chosen)
  const path = project.main ?? base?.image
  const working = run !== null && !review
  return (
    <div className="absolute inset-0 z-2 flex flex-col bg-background">
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-5">
        {path && <ProjectImage path={path} alt="本ラフ" className={cn("max-h-full max-w-full rounded-md bg-white object-contain shadow-sm", working && "opacity-45")} />}
        {working && (
          <p role="status" className="absolute flex max-w-[80%] items-center gap-2 rounded-full border bg-popover px-4 py-2 text-sm shadow-md">
            <Spinner className="size-4 shrink-0" />
            <span className="truncate">{status || "本ラフに仕上げています"}</span>
            <span className="shrink-0 text-muted-foreground">
              <Elapsed since={run.started} />
            </span>
          </p>
        )}
      </div>
      {!working && !review && !project.main && (
        <div className="flex shrink-0 items-center gap-3 border-t border-line px-6 py-3">
          <p className="flex-1 text-sm text-pretty">本ラフづくりが途中で止まっています。</p>
          <Button variant="ghost" onClick={backToRoughs}>
            案を選び直す
          </Button>
          <Button onClick={() => void continueWork()}>
            <PlayIcon />
            続きをつくってもらう
          </Button>
        </div>
      )}
      {!working && !review && project.main && (
        <div className="shrink-0 border-t border-line px-6 py-2.5">
          <p className="mb-2 text-sm text-pretty">この構図で清書を始めます。指や飾り、表情を見ておいてください。清書が始まると、線画から仕上げまで続けて描きます。</p>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={backToRoughs}>
              案を選び直す
            </Button>
            <form
              className="flex flex-1 gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (wish.trim()) void reviseMain(wish)
                setWish("")
              }}
            >
              <Input value={wish} onChange={(e) => setWish(e.target.value)} aria-label="直してほしい所" placeholder="直してほしい所があれば書いてください" className="flex-1 bg-card" />
              <Button type="submit" variant="outline" disabled={!wish.trim()}>
                直してもらう
              </Button>
            </form>
            <Button onClick={() => void approveMain()}>
              この構図で清書する
              <ArrowRightIcon />
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
