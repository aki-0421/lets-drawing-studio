import {
  AlertCircleIcon, ArrowUpIcon, BookmarkPlusIcon, CheckIcon, ChevronRightIcon, CircleCheckIcon, EyeIcon, ImageIcon, LogInIcon, type LucideIcon, NotebookPenIcon,
  PaletteIcon, PenLineIcon, PlayIcon, SaveIcon, SearchIcon, SettingsIcon, WrenchIcon,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { AgentSelect } from "@/components/common/providers"
import { PanelTitle } from "@/components/common/basics"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { bridge } from "@/lib/bridge"
import type { ChatItem, Project, WorkStep } from "@/lib/types"
import { cn } from "@/lib/utils"
import { agentProfile, checkTools, notify, signIn, useApp } from "@/state/app"
import { useCanvas } from "@/studio/canvas"
import { changeProfile, continueWork, inkMyRough, rememberTaste, say, useStudio } from "@/studio/session"

export function ArtistPanel() {
  const project = useStudio((s) => s.project)
  const running = useStudio((s) => s.run !== null)
  return (
    <section aria-label="描き手とのやりとり" className="flex h-full min-h-0 flex-col">
      <PanelTitle
        actions={
          project && (
            <AgentSelect value={project.agent} onChange={(agent) => changeProfile({ agent })} className={cn("h-6 w-auto max-w-44 gap-1 border-transparent bg-transparent px-1.5 text-xs", running && "pointer-events-none opacity-60")} />
          )
        }
      >
        描き手
      </PanelTitle>
      <Talk />
      {project && <Composer project={project} />}
    </section>
  )
}

function Talk() {
  const chat = useStudio((s) => s.chat)
  const phase = useStudio((s) => s.project?.phase)
  const box = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const last = chat[chat.length - 1]
  const mark = last && (last.kind === "artist" ? last.text.length : last.kind === "work" ? last.steps.length : last.id)
  useEffect(() => {
    void mark
    const element = box.current
    if (element && stick.current) element.scrollTop = element.scrollHeight
  }, [mark, chat.length])
  return (
    <div
      ref={box} className="quiet-scroll min-h-0 flex-1 overflow-y-auto px-3 py-3"
      onScroll={(e) => {
        const t = e.currentTarget
        stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60
      }}
    >
      {chat.length === 0 && phase === "free" && <FreeHint />}
      <div className="flex flex-col gap-3">
        {chat.map((item, i) => (
          <Message key={item.id} item={item} latest={i === chat.length - 1} />
        ))}
      </div>
    </div>
  )
}

function FreeHint() {
  return (
    <div className="flex flex-col gap-2 text-xs/6 text-pretty text-muted-foreground">
      <p>自由に描いてください。左のペンで描いた線は、一筆ずつ記録されます。</p>
      <p>途中から描き手に頼むこともできます。「この下描きを清書して」「色を塗って」のように、下の欄に書いてください。</p>
    </div>
  )
}

function Message({ item, latest }: { item: ChatItem; latest: boolean }) {
  if (item.kind === "me") {
    return (
      <div className="selectable ml-8 self-end rounded-lg bg-selected px-3 py-2 text-[0.82rem]/6 whitespace-pre-wrap">
        {item.notes ? <span className="mb-1 block text-xs font-medium text-note">赤ペン {item.notes}件</span> : null}
        {item.text}
      </div>
    )
  }
  if (item.kind === "artist") return <Prose text={item.text} />
  if (item.kind === "work") return <Work steps={item.steps} latest={latest} />
  return <Info item={item} latest={latest} />
}

/** Agents sometimes format their words. Show emphasis and lists, nothing else. */
function Prose({ text }: { text: string }) {
  const lines = text.trim().split("\n")
  return (
    <div className="selectable flex flex-col gap-1 text-[0.82rem]/6">
      {lines.map((line, i) => {
        const bullet = line.match(/^\s*(?:[-*・]|\d+[.)])\s+(.*)$/)
        const body = (bullet ? bullet[1] : line.replace(/^#+\s*/, "")).replaceAll("`", "")
        const content = body.split(/(\*\*.+?\*\*|\[[^\]]+\]\([^)]+\))/g).map((part, k) => <Span key={`${k}-${part}`} text={part} />)
        const key = `${i}-${line}`
        return bullet ? (
          <p key={key} className="relative pl-4 before:absolute before:left-1 before:content-['・']">
            {content}
          </p>
        ) : (
          line.trim() && <p key={key}>{content}</p>
        )
      })}
    </div>
  )
}

function Span({ text }: { text: string }) {
  const folder = useStudio((s) => s.path)
  if (/^\*\*.+\*\*$/.test(text)) return <strong>{text.slice(2, -2)}</strong>
  const [, label, target] = text.match(/^\[([^\]]+)\]\(([^)]+)\)$/) ?? []
  if (!label) return text
  const web = /^https?:\/\//.test(target)
  const own = folder !== null && target.startsWith(folder) && !target.includes("..")
  // Other places are none of the person's business, so only the words remain.
  if (!web && !own) return label
  return (
    <button
      type="button" className="text-left underline underline-offset-2 outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => void (web ? bridge.openUrl(target) : bridge.reveal(target)).catch(notify)}
    >
      {label}
    </button>
  )
}

const ICONS: Record<WorkStep["icon"], LucideIcon> = {
  pen: PenLineIcon, eye: EyeIcon, search: SearchIcon, image: ImageIcon, note: NotebookPenIcon, paint: PaletteIcon, save: SaveIcon, check: CircleCheckIcon, gear: WrenchIcon,
}

function Work({ steps, latest }: { steps: WorkStep[]; latest: boolean }) {
  const current = steps[steps.length - 1]
  const running = latest && current.state === "run"
  const Icon = ICONS[current.icon]
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-md py-0.5 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        {running ? <Spinner className="size-3.5 shrink-0" /> : <Icon className="size-3.5 shrink-0" />}
        <span className="min-w-0 flex-1 truncate">{current.label}</span>
        {steps.length > 1 && <span className="shrink-0 tabular-nums">{steps.length}</span>}
        <ChevronRightIcon className="size-3.5 shrink-0 group-data-[panel-open]:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mt-1 ml-1.5 flex flex-col gap-1 border-l pl-3.5">
          {steps.map((s) => (
            <li key={s.id} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {s.state === "ok" && <CheckIcon className="size-3 shrink-0 opacity-60" />}
              {s.state === "run" && <Spinner className="size-3 shrink-0" />}
              <span className="truncate">{s.label}</span>
              {s.state === "fail" && <span className="shrink-0 opacity-70">（やり直し）</span>}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

function Info({ item, latest }: { item: Extract<ChatItem, { kind: "info" }>; latest: boolean }) {
  // Going on is offered once, where the work stopped, and only while it is the agent's turn.
  const stopped = useStudio((s) => s.run === null && !s.project?.waiting) && latest
  const taste = useApp((s) => s.settings.taste)
  const tool = agentProfile(useStudio((s) => s.project?.agent) ?? "")?.kind === "codex" ? "codex" : "claude"
  const remembered = item.action === "remember" && item.detail !== undefined && taste.includes(item.detail)
  return (
    <div className={cn("flex flex-col gap-2 rounded-lg border px-3 py-2 text-xs/5", item.tone === "bad" && "border-destructive/50")}>
      <p className="flex gap-2 text-pretty">
        {item.tone === "good" && <CircleCheckIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />}
        {item.tone === "bad" && <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />}
        {item.text}
      </p>
      {item.tone === "bad" && item.detail && (
        <details className="group text-muted-foreground">
          <summary className="flex w-fit list-none items-center gap-1 outline-none focus-visible:underline [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-3.5 group-open:rotate-90" />
            くわしい内容
          </summary>
          <pre className="selectable quiet-scroll mt-1 max-h-32 overflow-auto font-mono text-[0.65rem] whitespace-pre-wrap">{item.detail}</pre>
        </details>
      )}
      {item.action === "retry" && stopped && (
        <Button size="xs" variant="secondary" className="self-start" onClick={() => void continueWork()}>
          <PlayIcon />
          続きを描いてもらう
        </Button>
      )}
      {item.action === "login" && stopped && (
        <div className="flex gap-1.5">
          <Button size="xs" variant="secondary" onClick={() => void signIn(tool).catch(notify)}>
            <LogInIcon />
            ログイン
          </Button>
          <Button size="xs" variant="ghost" onClick={() => void checkTools().then(continueWork)}>
            続ける
          </Button>
        </div>
      )}
      {item.action === "settings" && (
        <Button size="xs" variant="secondary" className="self-start" onClick={() => useApp.setState({ settingsTab: "agents" })}>
          <SettingsIcon />
          設定を開く
        </Button>
      )}
      {item.action === "remember" && item.detail && (
        <Button size="xs" variant="secondary" className="self-start" disabled={remembered} onClick={() => void rememberTaste(item.detail ?? "")}>
          {remembered ? <CheckIcon /> : <BookmarkPlusIcon />}
          {remembered ? "おぼえました" : "これからも守ってもらう"}
        </Button>
      )}
    </div>
  )
}

const PLACEHOLDER: Record<Project["phase"], string> = {
  free: "例: この下描きを清書して、アニメ塗りにして",
  roughs: "例: もっと動きのあるポーズがいい",
  main: "例: 顔をもう少しこちらに向けて",
  draw: "例: 影は少なめで。髪の線を細くして",
  done: "例: 肩の影を消して。背景を花畑にして",
}

function Composer({ project }: { project: Project }) {
  const [text, setText] = useState("")
  const running = useStudio((s) => s.run !== null)
  const queued = project.queue.length
  // The red pen belongs to the drawing, which is out of sight while the composition is chosen.
  const planning = project.phase === "roughs" || project.phase === "main"
  const notes = planning ? 0 : project.notes.filter((n) => !n.sent).length
  // Only a sketch made entirely by hand can be handed over as a rough.
  const sketch = useCanvas((s) => s.rows.length > 0 && s.rows.every((r) => r.byHand))
  const send = () => {
    if (!text.trim() && !notes) return
    void say(text)
    setText("")
  }
  return (
    <div className="shrink-0 border-t border-line p-2">
      {project.phase === "free" && sketch && !running && (
        <Button size="sm" variant="secondary" className="mb-2 w-full" onClick={() => {
          setText("")
          // The words come back when the sketch could not be handed over.
          void inkMyRough(text).then((ok) => !ok && setText((now) => now || text))
        }}>
          <PenLineIcon />
          この下描きを清書してもらう
        </Button>
      )}
      <div className="relative">
        <Textarea
          value={text} aria-label="描き手への希望" placeholder={PLACEHOLDER[project.phase]} rows={2}
          className="max-h-40 min-h-16 resize-none bg-card pr-10 text-[0.82rem]/6"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <Button size="icon-sm" aria-label="伝える" className="absolute right-1.5 bottom-1.5" disabled={!text.trim() && !notes} onClick={send}>
          <ArrowUpIcon />
        </Button>
      </div>
      <p className="mt-1.5 truncate text-[0.68rem] text-muted-foreground">
        {queued ? `${queued}件の希望は、${running ? "手もとの作業の区切りで" : "次に描くときに"}伝わります` : running ? "描いている途中でも、希望を伝えられます" : notes ? `赤ペン ${notes}件もいっしょに伝わります` : "Enter で伝える、Shift + Enter で改行"}
      </p>
    </div>
  )
}
