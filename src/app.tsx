import { ImagePlusIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { HomeScreen, pickAndImport } from "@/components/home/home-screen"
import { NewScreen } from "@/components/new/new-screen"
import { SettingsDialog } from "@/components/settings/settings-dialog"
import { ShortcutsDialog } from "@/components/shortcuts-dialog"
import { Saving, StudioScreen } from "@/components/studio/studio-screen"
import { fit, zoom } from "@/components/studio/timeline"
import { selectTool, TOOLS } from "@/components/studio/tools"
import { Toaster } from "@/components/ui/sonner"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { TooltipProvider } from "@/components/ui/tooltip"
import { UpdateDialog } from "@/components/update-dialog"
import { WelcomeDialog } from "@/components/welcome-dialog"
import { bridge } from "@/lib/bridge"
import { HELP } from "@/lib/links"
import { typing } from "@/lib/page"
import { applyTheme, notify, useApp } from "@/state/app"
import { addFiles } from "@/state/draft"
import { changeVersion, lookForUpdate, useUpdate } from "@/state/update"
import { brushSize, currentStage, redo, setSize, undo, useCanvas } from "@/studio/canvas"
import { closeDrawing, goHome, onImageStatus, stay, useStudio } from "@/studio/session"

/** The keys of the menu bar, for systems where it does not notice them while the page has the focus. */
const MENU_KEYS: Record<string, string> = {
  z: "undo", "shift+z": "redo", y: "redo", "0": "zoom-fit", "1": "zoom-actual", "=": "zoom-in", "+": "zoom-in", "shift++": "zoom-in", "-": "zoom-out",
  e: "export", ",": "settings", n: "new", o: "import", "shift+h": "home", q: "quit",
}

/** What quitting would interrupt. */
const LEAVING = {
  drawing: { title: "描き手がまだ描いています", text: "終了すると、ここで手が止まります。描いた所までは残り、次に開いたときに続きから描けます。", stay: "描きつづける", leave: "止めて終了" },
  exporting: { title: "書き出しの途中です", text: "終了すると、書き出しは途中でやめになります。作品はそのまま残ります。", stay: "書き出しを続ける", leave: "やめて終了" },
}

export function App() {
  const screen = useApp((s) => s.screen)
  const loaded = useApp((s) => s.loaded)
  const theme = useApp((s) => s.settings.theme)
  const [panels, setPanels] = useState(true)
  const path = useStudio((s) => s.path)
  /** The artwork whose export dialog is open. */
  const [exporting, setExporting] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const [leaving, setLeaving] = useState<{ open: boolean; busy: keyof typeof LEAVING }>({ open: false, busy: "drawing" })
  const unsaved = useApp((s) => s.unsaved)

  /** End the app, or let the newer version take its place. */
  const leave = useCallback(async (how: { sure?: boolean; anyway?: boolean; update?: boolean } = {}) => {
    const { sure = false, anyway = false, update = false } = how
    const busy = useStudio.getState().run ? "drawing" : useApp.getState().exporting ? "exporting" : null
    if (!sure && busy) {
      setLeaving({ open: true, busy })
      return
    }
    const closing = closeDrawing(anyway).catch(() => anyway)
    // The person must be able to leave even when saving hangs, but not without knowing.
    const late = new Promise<boolean>((r) => setTimeout(() => r(anyway), 4000))
    if (!(await Promise.race([closing, late]))) {
      useApp.setState({ unsaved: () => void leave({ ...how, sure: true, anyway: true }) })
      // A slow drive may still manage it while the question is open.
      if (!(await closing)) return
      useApp.setState({ unsaved: null })
    }
    // Ending the app while it is replaced could leave the person without one that works.
    if (useUpdate.getState().changing) return
    if (!update) return bridge.quit()
    // This is where the person goes on if it does not work.
    void goHome()
    await changeVersion()
  }, [])

  const act = useCallback((id: string) => {
    if (id === "quit") return void leave()
    if ((id === "undo" || id === "redo") && typing()) return void document.execCommand(id)
    // A dialog waits for its answer. The menu bar must not change what is behind it.
    if (document.querySelector("[data-slot$=dialog-content][data-open]")) return
    const studio = useApp.getState().screen === "studio"
    switch (id) {
      case "settings": return useApp.setState({ settingsTab: "tools" })
      case "shortcuts": return useApp.setState({ shortcuts: true })
      case "help": return void bridge.openUrl(HELP).catch(notify)
      case "update":
        useApp.setState({ settingsTab: "general" })
        return void lookForUpdate()
      case "new": return studio ? void goHome().then((left) => left && useApp.setState({ screen: "new" })) : useApp.setState({ screen: "new" })
      case "home": return studio ? void goHome() : useApp.setState({ screen: "home" })
      case "import": return void pickAndImport()
    }
    if (!studio) return
    switch (id) {
      case "undo": return undo()
      case "redo": return redo()
      case "export": return useStudio.getState().run?.job === "draw" || useCanvas.getState().length === 0 ? undefined : setExporting(useStudio.getState().path)
      case "zoom-in": return zoom(1.25)
      case "zoom-out": return zoom(1 / 1.25)
      case "zoom-fit": return fit()
      case "zoom-actual": return zoom(1 / useCanvas.getState().view.zoom)
      case "flip": return currentStage()?.setView({ flip: !useCanvas.getState().view.flip })
      case "panels": return setPanels((p) => !p)
    }
  }, [leave])

  // The menu bar and the page may both notice the same keys.
  const latest = useRef({ id: "", from: "", at: 0 })
  const once = useCallback((id: string, from: "menu" | "page") => {
    const { current: before } = latest
    const at = performance.now()
    if (before.id === id && before.from !== from && at - before.at < 150) return
    latest.current = { id, from, at }
    act(id)
  }, [act])

  useEffect(() => {
    const offs: (() => void)[] = []
    let gone = false
    const hold = (p: Promise<() => void>) => void p.then((off) => (gone ? off() : offs.push(off)))
    hold(bridge.onMenu((id) => once(id, "menu")))
    hold(bridge.onClose(() => void leave()))
    hold(bridge.onImage(onImageStatus))
    hold(
      bridge.onDrop((e) => {
        const wanted = useApp.getState().screen === "new"
        setOver(wanted && e.type === "over")
        if (wanted && e.type === "drop") void addFiles(e.paths)
      }),
    )
    return () => {
      gone = true
      for (const off of offs) off()
    }
  }, [once, leave])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const command = e.metaKey || e.ctrlKey
      if (command) {
        if (bridge.desktop && bridge.mac) return
        const name = e.altKey ? undefined : MENU_KEYS[`${e.shiftKey ? "shift+" : ""}${e.key.toLowerCase()}`]
        if (name) {
          e.preventDefault()
          once(name, "page")
        }
        return
      }
      const dialog = document.querySelector("[data-slot$=-content][data-open]:not([data-slot=tooltip-content], [data-slot=collapsible-content])")
      if (typing() || dialog || e.isComposing || useApp.getState().screen !== "studio") return
      const tool = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase())
      if (tool) selectTool(tool.id)
      else if (e.key.toLowerCase() === "b") selectTool("pen")
      else if (e.key.toLowerCase() === "f") act("flip")
      else if (e.key === "[") setSize(Math.max(1, Math.floor(brushSize() / 1.2)))
      else if (e.key === "]") setSize(Math.ceil(brushSize() * 1.2))
      else if (e.key === "Tab" && !(document.activeElement instanceof HTMLButtonElement)) {
        e.preventDefault()
        act("panels")
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [act, once])

  useEffect(() => {
    if (theme !== "system") return
    const media = matchMedia("(prefers-color-scheme: dark)")
    const follow = () => applyTheme("system")
    media.addEventListener("change", follow)
    return () => media.removeEventListener("change", follow)
  }, [theme])

  return (
    <TooltipProvider>
      {loaded && screen === "home" && <HomeScreen />}
      {loaded && screen === "new" && <NewScreen />}
      {loaded && screen === "studio" && <StudioScreen panels={panels} exporting={exporting !== null && exporting === path} setExporting={(open) => setExporting(open ? path : null)} />}
      <Saving />
      <SettingsDialog />
      <WelcomeDialog />
      <ShortcutsDialog />
      <UpdateDialog onAgree={() => void leave({ sure: true, update: true })} />
      <Toaster position="top-center" />
      <AlertDialog open={leaving.open} onOpenChange={(open) => setLeaving({ ...leaving, open })}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{LEAVING[leaving.busy].title}</AlertDialogTitle>
            <AlertDialogDescription>{LEAVING[leaving.busy].text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{LEAVING[leaving.busy].stay}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void leave({ sure: true })}>{LEAVING[leaving.busy].leave}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={unsaved !== null} onOpenChange={(open) => !open && useApp.setState({ unsaved: null })}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>作品をまだ保存できていません</AlertDialogTitle>
            <AlertDialogDescription>
              保存先の空き容量や、ドライブがつながっているかを確かめて、もう一度お試しください。保存せずに閉じると、最後に保存したあとに描いた分は失われます。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={stay}>作品に戻る</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                useApp.setState({ unsaved: null })
                unsaved?.()
              }}
            >
              保存せずに閉じる
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {over && (
        <div className="pointer-events-none fixed inset-3 z-50 flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-primary bg-background/85">
          <ImagePlusIcon className="size-8 text-primary" />
          <p className="text-sm font-medium">ここに放すと、参考にする絵として加わります</p>
        </div>
      )}
    </TooltipProvider>
  )
}
