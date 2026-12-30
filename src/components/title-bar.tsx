import type { ReactNode } from "react"
import { bridge } from "@/lib/bridge"
import { cn } from "@/lib/utils"
import { UpdateButton } from "./update-dialog"

/** The top edge of the window. On macOS it also holds the window buttons. */
export function TitleBar({ children, center, actions }: { children?: ReactNode; center?: ReactNode; actions?: ReactNode }) {
  return (
    <header
      data-tauri-drag-region
      className={cn("grid h-11 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-line pr-2", bridge.mac && bridge.desktop ? "pl-23" : "pl-3")}
    >
      <div data-tauri-drag-region className="flex min-w-0 items-center gap-1">
        {children}
      </div>
      <div data-tauri-drag-region className="flex items-center justify-center">
        {center}
      </div>
      <div data-tauri-drag-region className="flex items-center justify-end gap-1">
        <UpdateButton />
        {actions}
      </div>
    </header>
  )
}
