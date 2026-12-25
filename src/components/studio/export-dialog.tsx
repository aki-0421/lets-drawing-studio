import { DownloadIcon, FileJsonIcon, FilmIcon, FolderOpenIcon, ImageIcon, LayersIcon, type LucideIcon } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { bridge, failure } from "@/lib/bridge"
import { cancelExport, notify, prepareEngine, useApp } from "@/state/app"
import { engine, useStudio, writeForExport } from "@/studio/session"

type Kind = "png" | "psd" | "movie" | "json"

interface Plan {
  kinds: Record<Kind, boolean>
  paper: "clear" | "white"
  movie: "layers" | "plain"
  seconds: number
  limit: string
}

const LIMITS = [
  { value: "0", label: "制限しない" },
  { value: "10", label: "10MB まで（Discord など）" },
  { value: "20", label: "20MB まで" },
  { value: "50", label: "50MB まで" },
]

const PAPERS = [
  { value: "clear", label: "背景を透明に" },
  { value: "white", label: "背景を白に" },
]

const MOVIES = [
  { value: "layers", label: "レイヤーの動きつき" },
  { value: "plain", label: "絵だけ" },
]

export function ExportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const title = useStudio((s) => s.project?.title ?? "")
  const path = useStudio((s) => s.path)
  const [plan, setPlan] = useState<Plan>({ kinds: { png: true, psd: false, movie: false, json: false }, paper: "clear", movie: "layers", seconds: 60, limit: "0" })
  const work = useApp((s) => s.exporting)
  const [done, setDone] = useState<string[]>([])
  const [error, setError] = useState<{ message: string; detail: string | null } | null>(null)
  const change = (next: Partial<Plan>) => setPlan({ ...plan, ...next })
  const toggle = (kind: Kind) => change({ kinds: { ...plan.kinds, [kind]: !plan.kinds[kind] } })
  const any = Object.values(plan.kinds).some(Boolean)
  const preparing = useApp((s) => s.engine?.text)

  // Nobody waits for the files once the artwork is closed.
  useEffect(() => {
    void path
    return cancelExport
  }, [path])

  const start = async () => {
    const id = crypto.randomUUID()
    const stopped = () => useApp.getState().exporting?.id !== id
    const files: string[] = []
    setDone([])
    setError(null)
    const name = title.replaceAll(/[/\\:*?"<>|]/g, " ").trim() || "絵"
    const step = (text: string) => {
      const job = crypto.randomUUID()
      useApp.setState({ exporting: { id, job, text, value: null } })
      return job
    }
    const show = (value: number, text: string | null) =>
      useApp.setState(({ exporting: now }) => (now?.id === id ? { exporting: { ...now, value: value * 100, text: text ?? now.text } } : {}))
    try {
      if (!useApp.getState().report?.engine) {
        step("描画の道具を用意しています（最初の1回だけ）")
        await prepareEngine()
        if (stopped()) return
      }
      step("絵をまとめています")
      const source = await writeForExport()
      if (stopped()) return
      const { png, psd, json, movie } = plan.kinds
      if (png || psd || json) {
        const args = ["save", source]
        const add = (flag: string, file: string) => {
          args.push(flag, file)
          files.push(file)
        }
        if (png) add("--png", `export/${name}.png`)
        if (png && plan.paper === "white") args.push("--paper", "#ffffff")
        if (psd) add("--psd", `export/${name}.psd`)
        if (json) add("--json", `export/${name}.json`)
        const job = step(psd ? "レイヤーを書き出しています" : "絵を書き出しています")
        await engine(args, show, job)
        if (stopped()) return
      }
      if (movie) {
        const layers = plan.movie === "layers"
        const file = `export/${name}${layers ? "（レイヤーつき）" : ""}.mp4`
        const limit = plan.limit !== "0" ? ["--max-mb", plan.limit] : []
        const job = step("動画をつくっています")
        if (layers) await engine(["movie", source, "-o", file, "--seconds", String(plan.seconds), ...limit], show, job)
        else {
          await engine(["timelapse", source, "-o", file, "--fps", "30", "--seconds", String(plan.seconds), "--hide-guides"], show, job)
          if (stopped()) return
          if (limit.length) await engine(["shrink", file, ...limit], show, step("容量を調整しています"))
        }
        files.push(file)
      }
      if (!stopped()) setDone(files)
    } catch (e) {
      if (!stopped()) setError(failure(e))
    } finally {
      if (!stopped()) useApp.setState({ exporting: null })
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (work) return
        onOpenChange(next)
        if (!next) {
          setDone([])
          setError(null)
        }
      }}
    >
      <DialogContent className="sm:max-w-lg" showCloseButton={!work}>
        <DialogHeader>
          <DialogTitle>書き出す</DialogTitle>
          <DialogDescription>作品フォルダの「export」に保存します。</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2" inert={work !== null}>
          <Row icon={ImageIcon} title="画像（PNG）" note="完成サイズの一枚絵" checked={plan.kinds.png} onToggle={() => toggle("png")}>
            <Pick label="背景" items={PAPERS} value={plan.paper} onChange={(v) => change({ paper: v as Plan["paper"] })} />
          </Row>
          <Row icon={LayersIcon} title="レイヤー付き（PSD）" note="CLIP STUDIO PAINT や Photoshop で続きを描けます" checked={plan.kinds.psd} onToggle={() => toggle("psd")} />
          <Row icon={FilmIcon} title="描いていく様子（動画）" note="一筆ずつ仕上がっていくタイムラプス" checked={plan.kinds.movie} onToggle={() => toggle("movie")}>
            <div className="grid grid-cols-2 gap-2">
              <Pick label="見せ方" items={MOVIES} value={plan.movie} onChange={(v) => change({ movie: v as Plan["movie"] })} />
              <Pick label="ファイルの大きさ" items={LIMITS} value={plan.limit} onChange={(v) => change({ limit: v })} />
            </div>
            <div className="mt-3 flex items-center gap-3 text-xs">
              <span className="shrink-0 text-muted-foreground">長さ</span>
              <Slider aria-label="動画の長さ" min={15} max={180} step={5} value={[plan.seconds]} onValueChange={(v) => change({ seconds: Array.isArray(v) ? v[0] : v })} />
              <span className="w-16 shrink-0 text-right tabular-nums">約 {plan.seconds} 秒</span>
            </div>
          </Row>
          <Row icon={FileJsonIcon} title="筆順の記録（JSON）" note="あとからこのアプリやスキルで描き直せます" checked={plan.kinds.json} onToggle={() => toggle("json")} />
        </div>
        {error && (
          <div role="alert" className="rounded-lg border border-destructive/50 px-3 py-2 text-xs/5">
            <p className="font-medium">{error.message}</p>
            {error.detail && <pre className="selectable quiet-scroll mt-1 max-h-28 overflow-auto font-mono text-[0.65rem] whitespace-pre-wrap text-muted-foreground">{error.detail.slice(-900)}</pre>}
          </div>
        )}
        {done.length > 0 && path && (
          <ul className="flex flex-col gap-1.5 rounded-lg border bg-card p-2.5" aria-label="書き出したファイル">
            {done.map((file) => (
              <li key={file} className="flex items-center gap-2 text-xs">
                <span className="selectable min-w-0 flex-1 truncate">{file.split("/").pop()}</span>
                <Button size="xs" variant="ghost" onClick={() => void saveElsewhere(path, file)}>
                  <DownloadIcon />
                  別の場所へ
                </Button>
                <Button size="xs" variant="ghost" onClick={() => void bridge.reveal(`${path}/${file}`).catch(notify)}>
                  <FolderOpenIcon />
                  表示
                </Button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter className="items-center">
          {work ? (
            <>
              <div role="status" className="mr-auto min-w-0 flex-1 text-xs">
                <p className="mb-1.5 truncate">{preparing ?? work.text}</p>
                <Progress value={work.value} aria-label={work.text} />
              </div>
              <Button variant="outline" onClick={cancelExport}>
                中止
              </Button>
            </>
          ) : (
            <Button disabled={!any} onClick={() => void start()}>
              <DownloadIcon />
              {done.length ? "もう一度書き出す" : "書き出す"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

async function saveElsewhere(project: string, file: string) {
  try {
    const target = await bridge.pickSave("保存する場所", file.split("/").pop() ?? "")
    if (target) await bridge.saveAs(project, file, target)
  } catch (error) {
    notify(error)
  }
}

function Row({ icon: Icon, title, note, checked, onToggle, children }: { icon: LucideIcon; title: string; note: string; checked: boolean; onToggle: () => void; children?: ReactNode }) {
  return (
    <div className="rounded-lg border bg-card has-data-checked:border-primary/70">
      <label className="flex items-center gap-3 px-3 py-2.5">
        <Checkbox checked={checked} onCheckedChange={onToggle} />
        <Icon className="size-5 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          <span className="block text-sm font-medium">{title}</span>
          <span className="block text-xs text-pretty text-muted-foreground">{note}</span>
        </span>
      </label>
      {checked && children && <div className="border-t px-3 py-2.5">{children}</div>}
    </div>
  )
}

function Pick({ label, items, value, onChange }: { label: string; items: { value: string; label: string }[]; value: string; onChange: (value: string) => void }) {
  return (
    <Select items={items} value={value} onValueChange={(v) => onChange(v as string)}>
      <SelectTrigger size="sm" className="w-full text-xs" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {items.map((i) => (
          <SelectItem key={i.value} value={i.value}>
            {i.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
