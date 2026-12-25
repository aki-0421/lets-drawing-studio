import { DownloadIcon, ExternalLinkIcon, LogInIcon, PlusIcon } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { bridge, type Failure, failure } from "@/lib/bridge"
import type { ToolId } from "@/lib/types"
import { cn } from "@/lib/utils"
import { checkTools, installTool, notify, signIn, useApp } from "@/state/app"

/** What people should know about a tool before they get it. */
export const TOOLS = {
  claude: { name: "Claude", use: "絵を描く AI（おすすめ）", plan: "Claude の有料プラン（Pro など）", manual: "https://code.claude.com/docs/ja/setup" },
  codex: { name: "Codex", use: "ラフをつくる画像生成（おすすめ）と、絵を描く AI", plan: "ChatGPT の有料プラン（Plus など）", manual: "https://learn.chatgpt.com/docs/codex/cli" },
}

/** The next step towards a tool that can be used, and what went wrong when it did not help. */
export function useSetup(tool: ToolId) {
  const installing = useApp((s) => s.installing)
  const [error, setError] = useState<Failure | null>(null)
  const act = (job: (tool: ToolId) => Promise<void>) => () => {
    setError(null)
    job(tool).catch((e) => setError(failure(e)))
  }
  return { error, installing: installing === tool, waiting: installing !== null, install: act(installTool), login: act(signIn) }
}

export function SetupButtons({ tool, reason, setup }: { tool: ToolId; reason: "missing" | "login"; setup: ReturnType<typeof useSetup> }) {
  return (
    <>
      {reason === "missing" ? (
        <Button size="sm" variant="outline" disabled={setup.waiting} onClick={setup.install}>
          {setup.installing ? <Spinner /> : <DownloadIcon />}
          インストール
        </Button>
      ) : (
        <Button size="sm" variant="outline" onClick={setup.login}>
          <LogInIcon />
          ログイン
        </Button>
      )}
      {setup.error && (
        <Button size="sm" variant="ghost" onClick={() => void bridge.openUrl(TOOLS[tool].manual).catch(notify)}>
          <ExternalLinkIcon />
          公式の手順
        </Button>
      )}
    </>
  )
}

interface ObstacleProps {
  tool: ToolId
  reason: "missing" | "login"
  /** A way to go on without this tool. */
  around?: { label: string; onTake: () => void } | null
  className?: string
}

/** What to do next when a tool is missing or signed out. */
export function Obstacle({ tool, reason, around, className }: ObstacleProps) {
  const setup = useSetup(tool)
  const { name } = TOOLS[tool]
  const text = setup.error ? setup.error.message
    : setup.installing ? `${name} をインストールしています。数分かかることがあります。`
      : reason === "missing" ? `${name} がこのパソコンに見つかりません。` : `${name} にログインすると始められます。`
  return (
    <div role={setup.error ? "alert" : "status"} className={cn("flex items-center gap-3 text-sm", className)}>
      <span className={cn("text-pretty", setup.error && "text-destructive")}>{text}</span>
      <SetupButtons tool={tool} reason={reason} setup={setup} />
      {around && (
        <Button size="sm" variant="outline" onClick={around.onTake}>
          {around.label}
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={() => void checkTools()}>
        もう一度確かめる
      </Button>
    </div>
  )
}

const ADD = "__add"

export function AgentSelect({ value, onChange, className }: { value: string; onChange: (id: string) => void; className?: string }) {
  const agents = useApp((s) => s.settings.agents)
  return (
    <Select
      items={agents.map((a) => ({ value: a.id, label: a.name }))}
      value={value}
      onValueChange={(v) => (v === ADD ? useApp.setState({ settingsTab: "agents" }) : onChange(v as string))}
    >
      <SelectTrigger className={cn("w-full", className)} aria-label="絵を描く AI">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {agents.map((a, i) => (
          <SelectItem key={a.id} value={a.id}>
            {a.name}
            {i === 0 && a.id === "claude-opus" && <span className="text-xs text-muted-foreground">おすすめ</span>}
          </SelectItem>
        ))}
        <SelectSeparator />
        <SelectItem value={ADD}>
          <PlusIcon />
          描き手を追加…
        </SelectItem>
      </SelectContent>
    </Select>
  )
}

export function ImageSelect({ value, onChange, className }: { value: string; onChange: (id: string) => void; className?: string }) {
  const images = useApp((s) => s.settings.images)
  return (
    <Select
      items={images.map((a) => ({ value: a.id, label: a.name }))}
      value={value}
      onValueChange={(v) => (v === ADD ? useApp.setState({ settingsTab: "images" }) : onChange(v as string))}
    >
      <SelectTrigger className={cn("w-full", className)} aria-label="ラフをつくる画像生成">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {images.map((a) => (
          <SelectItem key={a.id} value={a.id}>
            {a.name}
            {a.id === "codex" && <span className="text-xs text-muted-foreground">おすすめ</span>}
          </SelectItem>
        ))}
        <SelectSeparator />
        <SelectItem value={ADD}>
          <PlusIcon />
          サービスを追加…
        </SelectItem>
      </SelectContent>
    </Select>
  )
}
