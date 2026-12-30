import { CheckIcon, CircleArrowUpIcon, CircleDashedIcon, DownloadIcon, FolderOpenIcon, KeyRoundIcon, PlayIcon, PlusIcon, RefreshCwIcon, StarIcon, Trash2Icon } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { SetupButtons, TOOLS, useSetup } from "@/components/common/providers"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { bridge, failure } from "@/lib/bridge"
import { HELP, SOURCE } from "@/lib/links"
import type { AgentProfile, ImageProfile, Tool, ToolId } from "@/lib/types"
import { cn } from "@/lib/utils"
import { changeSettings, checkTools, notify, prepareEngine, refreshLibrary, type SettingsTab, useApp } from "@/state/app"
import { lookForUpdate, useUpdate } from "@/state/update"
import { version } from "../../../package.json"

/** Environment variables are written differently in the Windows shell. */
const v = (name: string) => (navigator.userAgent.includes("Windows") ? `%${name}%` : `$${name}`)

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "tools", label: "準備の状態" },
  { id: "agents", label: "描き手" },
  { id: "images", label: "画像生成" },
  { id: "taste", label: "好み" },
  { id: "general", label: "そのほか" },
]

export function SettingsDialog() {
  const tab = useApp((s) => s.settingsTab)
  const close = () => useApp.setState({ settingsTab: null })
  return (
    <Dialog open={tab !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent className="h-[min(40rem,88dvh)] gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <DialogTitle className="sr-only">設定</DialogTitle>
        <DialogDescription className="sr-only">描き手、画像生成サービス、好みを設定します</DialogDescription>
        <Tabs orientation="vertical" value={tab ?? "tools"} onValueChange={(v) => useApp.setState({ settingsTab: v as SettingsTab })} className="h-full min-h-0 gap-0">
          <div className="flex w-40 shrink-0 flex-col border-r border-line p-2">
            <p className="px-2 pt-1 pb-2 text-sm font-semibold">設定</p>
            <TabsList variant="line" className="h-auto! w-full items-stretch gap-0.5 p-0">
              {TABS.map((t) => (
                <TabsTrigger key={t.id} value={t.id} className="h-8 flex-none justify-start px-2 after:hidden data-active:bg-selected! dark:data-active:text-foreground">
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <div className="quiet-scroll min-h-0 min-w-0 flex-1 overflow-y-auto p-6">
            <TabsContent value="tools"><ToolsTab /></TabsContent>
            <TabsContent value="agents"><AgentsTab /></TabsContent>
            <TabsContent value="images"><ImagesTab /></TabsContent>
            <TabsContent value="taste"><TasteTab /></TabsContent>
            <TabsContent value="general"><GeneralTab /></TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <header className="pr-8">
        <h2 className="text-base font-semibold text-balance">{title}</h2>
        {note && <p className="mt-1 text-sm text-pretty text-muted-foreground">{note}</p>}
      </header>
      {children}
    </section>
  )
}

// ---- tools

export function ToolChecks() {
  const { report, checking, engine } = useApp()
  const [error, setError] = useState<{ message: string; detail: string | null } | null>(null)
  const prepare = () => {
    setError(null)
    prepareEngine().catch((e) => setError(failure(e)))
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ToolRow id="claude" tool={report?.claude} />
      <ToolRow id="codex" tool={report?.codex} />
      <div className="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
        <State ok={report?.engine} busy={engine !== null} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">描画エンジン</p>
          <p className="text-xs text-pretty text-muted-foreground">
            {engine ? engine.text : report?.engine ? "準備できています" : "絵の仕上げと書き出しに使います。最初の一回だけ、数分かけて用意します。"}
          </p>
          {error && <p role="alert" className="selectable mt-1 text-xs text-pretty text-destructive">{error.message}{error.detail && `（${error.detail.slice(-160)}）`}</p>}
        </div>
        {report && !report.engine && !engine && (
          <Button size="sm" onClick={prepare}>
            <DownloadIcon />
            準備する
          </Button>
        )}
      </div>
      <Button variant="ghost" size="sm" className="self-start" disabled={checking} onClick={() => void checkTools()}>
        {checking ? <Spinner /> : <RefreshCwIcon />}
        もう一度確かめる
      </Button>
    </div>
  )
}

function State({ ok, busy }: { ok: boolean | undefined; busy?: boolean }) {
  if (ok === undefined || busy) return <Spinner className="size-5 shrink-0 text-muted-foreground" />
  return ok ? (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"><CheckIcon className="size-3.5" /></span>
  ) : (
    <CircleDashedIcon className="size-5 shrink-0 text-muted-foreground" />
  )
}

function ToolRow({ id, tool }: { id: ToolId; tool: Tool | undefined }) {
  const setup = useSetup(id)
  const { name, use, plan } = TOOLS[id]
  const lacks = !tool ? null : !tool.found ? "missing" : tool.ready === false ? "login" : null
  const text = !tool ? "確かめています"
    : setup.installing ? "インストールしています。数分かかることがあります。"
      : lacks === "missing" ? `${use}。${plan}で使えます。`
        : lacks === "login" ? `${plan}のアカウントでログインしてください。` : `使えます・${tool.version ?? ""}`
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
      <State ok={tool ? lacks === null : undefined} busy={setup.installing} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{name}</p>
        <p className="text-xs text-pretty text-muted-foreground">{text}</p>
        {setup.error && (
          <p role="alert" className="selectable mt-1 text-xs text-pretty text-destructive">
            {setup.error.message}
            {setup.error.detail && `（${setup.error.detail.slice(-160)}）`}
          </p>
        )}
      </div>
      {lacks && <div className="flex shrink-0 flex-col gap-1.5"><SetupButtons tool={id} reason={lacks} setup={setup} /></div>}
    </div>
  )
}

function ToolsTab() {
  return (
    <Section title="準備の状態" note="このパソコンに入っている Claude と Codex を使います。アカウントの情報をこのアプリが預かることはありません。">
      <ToolChecks />
    </Section>
  )
}

// ---- editing lists of models and services

function Field({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
      {note && <p className="text-xs text-pretty text-muted-foreground">{note}</p>}
    </div>
  )
}

/** Saves while typing pauses, and when the field is left. */
function TextField({ label, value, onChange, note, multiline, ...props }: {
  label: string
  value: string
  onChange: (value: string) => void
  note?: string
  multiline?: boolean
  placeholder?: string
}) {
  const [text, setText] = useState(value)
  const sent = useRef(value)
  const send = useRef(() => {})
  useEffect(() => {
    send.current = () => {
      if (text === sent.current) return
      sent.current = text
      onChange(text)
    }
  })
  useEffect(() => {
    void text
    const timer = setTimeout(() => send.current(), 500)
    return () => clearTimeout(timer)
  }, [text])
  // Closing the settings must not lose what was typed last.
  useEffect(() => () => send.current(), [])
  const shared = {
    value: text, "aria-label": label, spellCheck: false,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(e.target.value),
    onBlur: () => send.current(), ...props,
  }
  return (
    <Field label={label} note={note}>
      {multiline ? <Textarea {...shared} className="min-h-20 font-mono text-xs" /> : <Input {...shared} className="h-8" />}
    </Field>
  )
}

function PickField({ label, value, items, onChange, note }: { label: string; value: string; items: { value: string; label: string }[]; onChange: (v: string) => void; note?: string }) {
  return (
    <Field label={label} note={note}>
      <Select items={items} value={value} onValueChange={(v) => onChange(v as string)}>
        <SelectTrigger size="sm" className="w-full" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  )
}

function Listed<T extends { id: string; name: string }>({ items, selected, chosen, onSelect, describe }: {
  items: T[]
  selected: string
  chosen: string
  onSelect: (id: string) => void
  describe: (item: T) => string
}) {
  return (
    <ul className="flex flex-col gap-1">
      {items.map((i) => (
        <li key={i.id}>
          <button
            type="button" aria-pressed={selected === i.id} onClick={() => onSelect(i.id)}
            className="flex w-full items-center gap-2 rounded-lg border bg-card px-3 py-2 text-left outline-none hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{i.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{describe(i)}</span>
            </span>
            {chosen === i.id && <Badge variant="secondary">いつもの</Badge>}
          </button>
        </li>
      ))}
    </ul>
  )
}

const EFFORTS = [
  { value: "", label: "おまかせ" },
  { value: "low", label: "すばやく" },
  { value: "medium", label: "ふつう" },
  { value: "high", label: "じっくり" },
  { value: "xhigh", label: "とてもじっくり" },
  { value: "max", label: "最大（おすすめ）" },
]

const AGENT_KINDS = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "custom", label: "自分のコマンド" },
]

function AgentsTab() {
  const { agents, agent } = useApp((s) => s.settings)
  const [selected, setSelected] = useState(agent)
  const item = agents.find((a) => a.id === selected) ?? agents[0]
  const change = (next: Partial<AgentProfile>) => void changeSettings({ agents: agents.map((a) => (a.id === item.id ? { ...a, ...next } : a)) })
  const add = () => {
    const id = `agent-${crypto.randomUUID().slice(0, 8)}`
    void changeSettings({ agents: [...agents, { id, name: "新しい描き手", kind: "claude", model: "", effort: "max", command: null, args: [], env: {}, format: "text" }] })
    setSelected(id)
  }
  if (!item) return null
  return (
    <Section title="描き手" note="絵を描く AI です。新しいモデルが出たら、名前を書き足すだけで使えます。おすすめは Claude Opus 5.6 です。">
      <div className="grid grid-cols-[13rem_minmax(0,1fr)] gap-5">
        <div className="flex flex-col gap-2">
          <Listed items={agents} selected={item.id} chosen={agent} onSelect={setSelected} describe={(a) => a.model || (a.kind === "custom" ? "コマンド" : "いつものモデル")} />
          <Button variant="outline" size="sm" onClick={add}><PlusIcon />追加</Button>
        </div>
        <div key={item.id} className="flex flex-col gap-3.5">
          <TextField label="名前" value={item.name} onChange={(name) => change({ name })} />
          <PickField label="種類" value={item.kind} items={AGENT_KINDS} onChange={(kind) => change({ kind: kind as AgentProfile["kind"] })} />
          {item.kind !== "custom" && (
            <>
              <TextField label="モデル" value={item.model ?? ""} onChange={(model) => change({ model })} placeholder={item.kind === "claude" ? "claude-opus-5-6" : "空欄なら Codex の設定に従います"} />
              <PickField
                label="考える深さ" value={item.effort ?? ""} items={EFFORTS} onChange={(effort) => change({ effort })}
                note="深いほど丁寧に描きますが、時間と使用量が増えます。"
              />
              <TextField label="プログラムの場所（空欄なら自動で探します）" value={item.command ?? ""} onChange={(command) => change({ command: command || null })} />
            </>
          )}
          {item.kind === "custom" && (
            <>
              <TextField
                label="コマンド" multiline value={item.command ?? ""} onChange={(command) => change({ command })} placeholder={`my-agent run --prompt-file "${v("PROMPT_FILE")}"`}
                note={`作品フォルダで実行します。依頼文は ${v("PROMPT_FILE")} のファイルと標準入力で渡します。${v("MODEL")} と、前回の続きなら ${v("SESSION")} も使えます。`}
              />
              <PickField
                label="出力の読み方" value={item.format} onChange={(format) => change({ format: format as AgentProfile["format"] })}
                items={[{ value: "text", label: "文章" }, { value: "claude", label: "Claude Code の stream-json" }, { value: "codex", label: "Codex の --json" }]}
              />
              <TextField label={`モデル（${v("MODEL")}）`} value={item.model ?? ""} onChange={(model) => change({ model })} />
            </>
          )}
          <TextField
            label="環境変数（1行に1つ、名前=値）" multiline value={Object.entries(item.env).map(([k, v]) => `${k}=${v}`).join("\n")}
            onChange={(text) => change({ env: Object.fromEntries(text.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])) })}
            note="ほかの接続先を使うときなどに指定します。"
          />
          <ItemActions
            name={item.name} usual={agent === item.id} onUsual={() => void changeSettings({ agent: item.id })} last={agents.length === 1}
            onDelete={() => {
              const rest = agents.filter((a) => a.id !== item.id)
              void changeSettings({ agents: rest, agent: agent === item.id ? rest[0].id : agent })
              setSelected(rest[0].id)
            }}
          />
        </div>
      </div>
    </Section>
  )
}

function ItemActions({ name, keyed, usual, onUsual, onDelete, last, children }: {
  name: string
  /** An API key goes away together with the item. */
  keyed?: boolean
  usual: boolean
  onUsual: () => void
  onDelete: () => void
  last: boolean
  children?: ReactNode
}) {
  const [asking, setAsking] = useState(false)
  return (
    <div className="flex items-center gap-1.5 pt-1">
      <Button size="sm" variant="secondary" disabled={usual} onClick={onUsual}><StarIcon />{usual ? "いつもの" : "いつも使う"}</Button>
      {children}
      <Button size="sm" variant="ghost" className="ml-auto" disabled={last} onClick={() => setAsking(true)}><Trash2Icon />外す</Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>「{name}」を一覧から外しますか？</AlertDialogTitle>
            <AlertDialogDescription>{keyed ? "ここで入力した設定と、保存した API キーが消えます。" : "ここで入力した設定が消えます。"}描いた作品はそのまま残ります。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>やめる</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setAsking(false)
                onDelete()
              }}
            >
              外す
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

const IMAGE_KINDS = [
  { value: "codex", label: "Codex" },
  { value: "openai", label: "OpenAI の画像 API" },
  { value: "gemini", label: "Gemini の画像 API" },
  { value: "http", label: "そのほかの Web サービス" },
  { value: "command", label: "自分のコマンド" },
  { value: "none", label: "使わない" },
]

const HTTP_BODY = `{
  "prompt": "{{prompt}}",
  "width": "{{width}}",
  "height": "{{height}}",
  "images": "{{images}}"
}`

function ImagesTab() {
  const { images, image } = useApp((s) => s.settings)
  const [selected, setSelected] = useState(image)
  const item = images.find((a) => a.id === selected) ?? images[0]
  const change = (next: Partial<ImageProfile>) => void changeSettings({ images: images.map((a) => (a.id === item.id ? { ...a, ...next } : a)) })
  const add = () => {
    const id = `image-${crypto.randomUUID().slice(0, 8)}`
    void changeSettings({ images: [...images, { id, name: "新しいサービス", kind: "http", model: null, url: "", quality: null, command: null, headers: { Authorization: "Bearer {{key}}" }, body: HTTP_BODY, result: "images.0" }] })
    setSelected(id)
  }
  if (!item) return null
  const online = item.kind === "openai" || item.kind === "gemini" || item.kind === "http"
  return (
    <Section title="画像生成" note="構図を決めるラフにだけ使います。清書と塗りは、選んだ描き手が一筆ずつ描きます。おすすめは Codex です。">
      <div className="grid grid-cols-[13rem_minmax(0,1fr)] gap-5">
        <div className="flex flex-col gap-2">
          <Listed items={images} selected={item.id} chosen={image} onSelect={setSelected} describe={(i) => i.model || IMAGE_KINDS.find((k) => k.value === i.kind)?.label || ""} />
          <Button variant="outline" size="sm" onClick={add}><PlusIcon />追加</Button>
        </div>
        <div key={item.id} className="flex flex-col gap-3.5">
          <TextField label="名前" value={item.name} onChange={(name) => change({ name })} />
          <PickField label="種類" value={item.kind} items={IMAGE_KINDS} onChange={(kind) => change({ kind: kind as ImageProfile["kind"] })} />
          {(item.kind === "codex" || online) && (
            <TextField label="モデル" value={item.model ?? ""} onChange={(model) => change({ model })} placeholder={item.kind === "codex" ? "空欄なら自動" : item.kind === "openai" ? "gpt-image-2" : ""} />
          )}
          {online && <Secret key={item.id} id={item.id} />}
          {online && (
            <TextField
              label="接続先の URL" value={item.url ?? ""} onChange={(url) => change({ url })}
              placeholder={item.kind === "openai" ? "https://api.openai.com/v1" : item.kind === "gemini" ? "https://generativelanguage.googleapis.com/v1beta" : "https://…"}
              note={item.kind === "http" ? undefined : "空欄なら公式の接続先を使います。同じ形式の別サービスも指定できます。"}
            />
          )}
          {item.kind === "http" && (
            <>
              <TextField label="送る内容（JSON）" multiline value={item.body ?? ""} onChange={(body) => change({ body })} note="{{prompt}} {{width}} {{height}} {{aspect}} {{images}}（base64 の配列）{{image_urls}} {{model}} {{key}} を置き換えます。" />
              <TextField
                label="ヘッダー（1行に1つ、名前: 値）" multiline value={Object.entries(item.headers).map(([k, v]) => `${k}: ${v}`).join("\n")}
                onChange={(text) => change({ headers: Object.fromEntries(text.split("\n").filter((l) => l.includes(":")).map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()])) })}
              />
              <TextField label="返事の中の画像の場所" value={item.result ?? ""} onChange={(result) => change({ result })} placeholder="data.0.b64_json" note="URL でも base64 でも読み取れます。" />
            </>
          )}
          {item.kind === "command" && (
            <TextField
              label="コマンド" multiline value={item.command ?? ""} onChange={(command) => change({ command })} placeholder={`my-image-tool --prompt-file "${v("PROMPT_FILE")}" --out "${v("OUTPUT")}"`}
              note={`${v("PROMPT_FILE")}（指示文）、${v("OUTPUT")}（保存先の PNG）、${v("REFERENCES")}（参考画像、1行に1つ）、${v("WIDTH")}、${v("HEIGHT")} が使えます。`}
            />
          )}
          {item.kind === "none" && <p className="text-sm text-pretty text-muted-foreground">画像生成を使わず、描き手が自分の手でラフを描きます。資料はウェブ検索で調べます。</p>}
          <ItemActions
            name={item.name} keyed={online} usual={image === item.id} onUsual={() => void changeSettings({ image: item.id })} last={images.length === 1}
            onDelete={() => {
              const rest = images.filter((a) => a.id !== item.id)
              void bridge.deleteSecret(item.id).catch(() => {})
              void changeSettings({ images: rest, image: image === item.id ? rest[0].id : image })
              setSelected(rest[0].id)
            }}
          >
            {item.kind !== "none" && <TryImage key={item.id} profile={item} />}
          </ItemActions>
        </div>
      </div>
    </Section>
  )
}

function Secret({ id }: { id: string }) {
  const [saved, setSaved] = useState<boolean | null>(null)
  const [value, setValue] = useState("")
  useEffect(() => {
    void bridge.hasSecret(id).then(setSaved, () => setSaved(false))
  }, [id])
  const save = async () => {
    if (!value.trim()) return
    try {
      await bridge.setSecret(id, value)
      setSaved(true)
      setValue("")
      toast("キーを保存しました")
    } catch (error) {
      notify(error)
    }
  }
  return (
    <Field label="API キー" note="このパソコンの安全な保管場所（キーチェーンなど）に入れます。">
      <div className="flex gap-1.5">
        <Input type="password" autoComplete="off" aria-label="API キー" value={value} onChange={(e) => setValue(e.target.value)} onBlur={() => void save()} placeholder={saved ? "保存されています（変えるときだけ入力）" : "キーを貼り付ける"} className="h-8" />
        <Button size="sm" variant="secondary" disabled={!value.trim()} onClick={() => void save()}><KeyRoundIcon />保存</Button>
      </div>
    </Field>
  )
}

function TryImage({ profile }: { profile: ImageProfile }) {
  const [state, setState] = useState<{ url?: string; busy?: boolean; error?: string }>({})
  const run = async () => {
    setState({ busy: true })
    try {
      const bytes = await bridge.tryImage(profile)
      setState({ url: URL.createObjectURL(new Blob([bytes])) })
    } catch (error) {
      const { message, detail } = failure(error)
      setState({ error: detail ? `${message}（${detail.slice(0, 240)}）` : message })
    }
  }
  return (
    <>
      <Button size="sm" variant="secondary" disabled={state.busy} onClick={() => void run()}>
        {state.busy ? <Spinner /> : <PlayIcon />}
        {state.busy ? "描いています" : "試す"}
      </Button>
      {state.error && <p role="alert" className="selectable text-xs text-pretty text-destructive">{state.error}</p>}
      {state.url && <img src={state.url} alt="試しに描いたりんご" className="h-20 rounded-md border bg-white" />}
    </>
  )
}

const TASTES = ["肌に余分な影や血色を足さない", "目も線画と同じ画材の質感で描く", "ハイライトは控えめにする", "グラデーションを使わない", "線は細めにする"]

function TasteTab() {
  const { taste } = useApp((s) => s.settings)
  const [text, setText] = useState("")
  const add = (value: string) => {
    const clean = value.trim()
    if (clean && !taste.includes(clean)) void changeSettings({ taste: [...taste, clean] })
    setText("")
  }
  return (
    <Section title="いつも守ってほしいこと" note="どの絵でも、最初に描き手へ伝えます。直してもらったあとに、ここへ足すこともできます。">
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          add(text)
        }}
      >
        <Input value={text} onChange={(e) => setText(e.target.value)} aria-label="守ってほしいこと" placeholder="例: 影は最小限にする" />
        <Button type="submit" variant="secondary" disabled={!text.trim()}><PlusIcon />足す</Button>
      </form>
      {taste.length > 0 && (
        <ul className="flex flex-col gap-1">
          {taste.map((t) => (
            <li key={t} className="flex items-center gap-2 rounded-lg border bg-card py-1.5 pr-1.5 pl-3 text-sm">
              <span className="min-w-0 flex-1 text-pretty">{t}</span>
              <Button size="icon-xs" variant="ghost" aria-label={`「${t}」を外す`} onClick={() => void changeSettings({ taste: taste.filter((x) => x !== t) })}><Trash2Icon /></Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-1.5">
        {TASTES.filter((t) => !taste.includes(t)).map((t) => (
          <Button key={t} size="xs" variant="outline" className="font-normal text-muted-foreground" onClick={() => add(t)}><PlusIcon />{t}</Button>
        ))}
      </div>
    </Section>
  )
}

/** What is known about newer versions, and a way to look for one right now. */
function Updates() {
  const { step, version: newer, percent, problem } = useUpdate()
  const automatic = useApp((s) => s.settings.updates)
  const busy = step === "looking" || step === "loading"
  const text =
    step === "looking" ? "新しいバージョンがあるか確かめています"
      : step === "loading" ? `バージョン ${newer} をダウンロードしています${percent === null ? "" : `（${percent}%）`}`
        : step === "ready" ? `バージョン ${newer} に更新できます`
          : step === "latest" ? `最新のバージョンです（${version}）` : (problem ?? `今のバージョンは ${version} です`)
  return (
    <Field label="アプリの更新">
      <div className="flex items-center gap-2">
        <span role="status" className="min-w-0 flex-1 rounded-md border bg-card px-2.5 py-1.5 text-xs text-pretty tabular-nums">{text}</span>
        {step === "ready" ? (
          <Button
            size="sm"
            onClick={() => {
              useApp.setState({ settingsTab: null })
              useUpdate.setState({ asking: true })
            }}
          >
            <CircleArrowUpIcon />更新する
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void lookForUpdate()}>{busy ? <Spinner /> : <RefreshCwIcon />}確かめる</Button>
        )}
      </div>
      <Label className="py-1 text-xs font-normal">
        <Switch
          size="sm" checked={automatic}
          onCheckedChange={(updates) => {
            void changeSettings({ updates })
            if (updates) void lookForUpdate()
          }}
        />
        新しいバージョンを自動でダウンロードする
      </Label>
    </Field>
  )
}

function GeneralTab() {
  const settings = useApp((s) => s.settings)
  const folder = async (key: "library" | "skill", title: string) => {
    const path = await bridge.pickFolder(title)
    if (!path) return
    await changeSettings({ [key]: path })
    if (key === "library") await refreshLibrary()
    // Another skill may need other parts of the drawing engine.
    else await checkTools()
  }
  return (
    <Section title="そのほか">
      <PickField
        label="画面の色" value={settings.theme} onChange={(theme) => void changeSettings({ theme })}
        items={[{ value: "dark", label: "暗い" }, { value: "light", label: "明るい" }, { value: "system", label: "パソコンに合わせる" }]}
      />
      <Field label="作品を保存する場所">
        <div className="flex items-center gap-2">
          <span className="selectable min-w-0 flex-1 truncate rounded-md border bg-card px-2.5 py-1.5 text-xs">{settings.library}</span>
          <Button size="sm" variant="outline" onClick={() => void folder("library", "作品を保存する場所")}><FolderOpenIcon />変える</Button>
        </div>
      </Field>
      <Field label="描き方の手順（lets-drawing スキル）" note="手順を自分で改良しているときに、そのフォルダを指定できます。これから作る作品で使います。">
        <div className="flex items-center gap-2">
          <span className={cn("selectable min-w-0 flex-1 truncate rounded-md border bg-card px-2.5 py-1.5 text-xs", !settings.skill && "text-muted-foreground")}>{settings.skill ?? "アプリに入っているもの"}</span>
          {settings.skill && <Button size="sm" variant="ghost" onClick={() => void changeSettings({ skill: null }).then(checkTools)}>元に戻す</Button>}
          <Button size="sm" variant="outline" onClick={() => void folder("skill", "lets-drawing スキルのフォルダ")}><FolderOpenIcon />選ぶ</Button>
        </div>
      </Field>
      <Updates />
      <div className="flex flex-wrap items-center gap-x-2 border-t border-line pt-3 text-xs text-muted-foreground">
        <span className="tabular-nums">Let's Drawing Studio {version}（Mozilla Public License 2.0）</span>
        <Button size="xs" variant="link" onClick={() => void bridge.openUrl(HELP).catch(notify)}>使い方</Button>
        <Button size="xs" variant="link" onClick={() => void bridge.openUrl(SOURCE).catch(notify)}>ソースコード</Button>
      </div>
    </Section>
  )
}
