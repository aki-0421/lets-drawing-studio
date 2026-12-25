import type { LucideIcon } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { bridge } from "@/lib/bridge"
import { cn, keyLabel } from "@/lib/utils"
import { useStudio } from "@/studio/session"

/** An icon button that always explains itself. */
export function IconButton({
  icon: Icon, label, shortcut, pressed, side = "bottom", className, size = "icon-sm", ...props
}: {
  icon: LucideIcon
  label: string
  shortcut?: string
  pressed?: boolean
  side?: "top" | "bottom" | "left" | "right"
} & Omit<React.ComponentProps<typeof Button>, "children">) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size={size}
            aria-label={label}
            aria-pressed={pressed}
            className={cn("text-muted-foreground hover:text-foreground aria-pressed:bg-selected aria-pressed:text-foreground", className)}
            {...props}
          />
        }
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent side={side}>
        {label}
        {shortcut && <Kbd>{keyLabel(shortcut)}</Kbd>}
      </TooltipContent>
    </Tooltip>
  )
}

const urls = new Map<string, { stamp: number; url: string }>()

/** A picture stored in the open artwork. Reloads when an agent replaces the file. */
export function useProjectImage(path: string | null | undefined, project?: string, version = 0): string | null {
  const open = useStudio((s) => s.path)
  const root = project ?? open
  const stamp = useStudio((s) => (path && !project ? (s.files[path] ?? 0) : version))
  const key = `${root}\n${path}`
  const [url, setUrl] = useState<string | null>(() => urls.get(key)?.url ?? null)
  useEffect(() => {
    if (!path || !root) {
      setUrl(null)
      return
    }
    const known = urls.get(key)
    if (known && known.stamp === stamp) {
      setUrl(known.url)
      return
    }
    let active = true
    bridge
      .read(root, path)
      .then((bytes) => {
        if (known) URL.revokeObjectURL(known.url)
        const next = URL.createObjectURL(new Blob([bytes]))
        urls.set(key, { stamp, url: next })
        if (active) setUrl(next)
      })
      .catch(() => active && setUrl(null))
    return () => {
      active = false
    }
  }, [key, path, root, stamp])
  return url
}

/** `version` tells when a picture of an artwork that is not open has changed. */
export function ProjectImage({ path, project, version, alt, className }: { path: string; project?: string; version?: number; alt: string; className?: string }) {
  const url = useProjectImage(path, project, version)
  if (!url) return <div className={cn("bg-muted", className)} />
  return <img src={url} alt={alt} draggable={false} className={className} />
}

export function PanelTitle({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line pr-1.5 pl-3">
      <h2 className="flex-1 truncate text-xs font-semibold text-muted-foreground">{children}</h2>
      {actions}
    </div>
  )
}

/** Minutes and seconds since a moment, updated once per second. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  const text = s < 60 ? `${s}秒` : s < 3600 ? `${Math.floor(s / 60)}分${String(s % 60).padStart(2, "0")}秒` : `${Math.floor(s / 3600)}時間${Math.floor((s % 3600) / 60)}分`
  return <span className="tabular-nums">{text}</span>
}

export function dateText(time: number): string {
  const day = new Date(time)
  const today = new Date()
  const clock = day.toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit" })
  if (day.toDateString() === today.toDateString()) return `今日 ${clock}`
  if (day.getFullYear() === today.getFullYear()) return `${day.getMonth() + 1}月${day.getDate()}日 ${clock}`
  return day.toLocaleDateString("ja-JP")
}

/** The same number marks a red pen note in the list and on the picture. */
export function NoteNumber({ value, className, style }: { value: number; className?: string; style?: React.CSSProperties }) {
  return (
    <span
      className={cn("flex size-5 shrink-0 items-center justify-center rounded-full bg-note text-[0.65rem] font-bold text-white tabular-nums dark:text-black", className)}
      style={style}
    >
      {value}
    </span>
  )
}
