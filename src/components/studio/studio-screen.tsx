import { DownloadIcon, LayoutGridIcon, SettingsIcon } from "lucide-react"
import { useState } from "react"
import { IconButton } from "@/components/common/basics"
import { Button } from "@/components/ui/button"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Spinner } from "@/components/ui/spinner"
import { useApp } from "@/state/app"
import { useCanvas } from "@/studio/canvas"
import { goHome, rename, useStudio } from "@/studio/session"
import { TitleBar } from "../title-bar"
import { ArtistPanel } from "./artist-panel"
import { CanvasView } from "./canvas-view"
import { ExportDialog } from "./export-dialog"
import { LayerPanel } from "./layer-panel"
import { MainReview, RoughBoard } from "./rough-board"
import { type Looking, Stepper } from "./stepper"
import { Timeline } from "./timeline"
import { ToolPanel, ToolRail } from "./tools"
import { Versions } from "./versions"

export function StudioScreen({ panels, exporting, setExporting }: { panels: boolean; exporting: boolean; setExporting: (open: boolean) => void }) {
  const project = useStudio((s) => s.project)
  const run = useStudio((s) => s.run)
  const closing = useStudio((s) => s.closing)
  const drawn = useCanvas((s) => s.length > 0)
  const [looking, setLooking] = useState<Looking>(null)
  // Looking back ends as soon as the work moves on.
  const [phase, setPhase] = useState(project?.phase)
  if (phase !== project?.phase) {
    setPhase(project?.phase)
    setLooking(null)
  }
  const board = project && (project.phase === "roughs" || looking === "roughs")
  const main = project && !board && (project.phase === "main" || looking === "main")
  const planning = !drawn && (project?.phase === "roughs" || project?.phase === "main")
  return (
    <div className="flex h-dvh flex-col" inert={closing}>
      <TitleBar
        center={project && <Stepper project={project} looking={looking} onLook={setLooking} />}
        actions={
          <>
            <Versions />
            <Button size="sm" disabled={!drawn || (run !== null && run.job === "draw")} onClick={() => setExporting(true)}>
              <DownloadIcon />
              書き出す
            </Button>
            <IconButton icon={SettingsIcon} label="設定" onClick={() => useApp.setState({ settingsTab: "tools" })} />
          </>
        }
      >
        <IconButton icon={LayoutGridIcon} label="作品の一覧へ" onClick={() => void goHome()} />
        {project && <Title key={project.title} title={project.title} />}
      </TitleBar>
      <div className="flex min-h-0 flex-1">
        {panels && !board && !main && (
          <>
            <ToolRail />
            <ToolPanel />
          </>
        )}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="relative flex min-h-0 flex-1 flex-col">
            <CanvasView />
            {board && <RoughBoard project={project} review={looking === "roughs"} />}
            {main && <MainReview project={project} review={looking === "main"} />}
          </div>
          {!planning && <Timeline />}
        </main>
        {panels && (
          <div className="w-80 shrink-0 border-l border-line">
            {planning ? (
              <ArtistPanel />
            ) : (
              <ResizablePanelGroup orientation="vertical">
                <ResizablePanel defaultSize="48%" minSize="25%">
                  <ArtistPanel />
                </ResizablePanel>
                <ResizableHandle className="bg-line" />
                <ResizablePanel defaultSize="52%" minSize="20%">
                  <LayerPanel />
                </ResizablePanel>
              </ResizablePanelGroup>
            )}
          </div>
        )}
      </div>
      <ExportDialog open={exporting} onOpenChange={setExporting} />
    </div>
  )
}

/** Shown when leaving an artwork takes a while, as with a folder on a slow drive. */
export function Saving() {
  const saving = useStudio((s) => s.saving)
  if (!saving) return null
  return (
    <div role="status" className="fixed inset-0 z-10 flex items-center justify-center bg-background/70 text-sm">
      <p className="flex items-center gap-2 rounded-lg border bg-popover px-4 py-2.5 shadow-md">
        <Spinner className="size-4" />
        作品を保存しています
      </p>
    </div>
  )
}

function Title({ title }: { title: string }) {
  return (
    <input
      defaultValue={title} aria-label="作品名" spellCheck={false}
      className="h-7 w-56 min-w-0 truncate rounded-md border border-transparent bg-transparent px-2 text-sm font-medium outline-none hover:border-border focus-visible:border-ring focus-visible:bg-card"
      onBlur={(e) => (e.target.value.trim() ? rename(e.target.value) : (e.target.value = title))}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur()
        if (e.key === "Escape") {
          e.currentTarget.value = title
          e.currentTarget.blur()
        }
      }}
    />
  )
}
