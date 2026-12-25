import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface Option<T extends string> {
  value: T
  label: string
  hint?: string
  picture?: ReactNode
}

/** Radio buttons drawn as cards, with an optional picture above the label. */
export function Choice<T extends string>({
  label, value, options, onChange, columns = "grid-cols-3", className,
}: {
  label: string
  value: T
  options: Option<T>[]
  onChange: (value: T) => void
  columns?: string
  className?: string
}) {
  return (
    <RadioGroup aria-label={label} value={value} onValueChange={(v) => onChange(v as T)} className={cn("grid gap-2", columns, className)}>
      {options.map((o) => (
        <Radio.Root
          key={o.value}
          value={o.value}
          nativeButton
          render={<button type="button" />}
          className="flex min-w-0 flex-col items-stretch gap-1 rounded-lg border bg-card px-3 py-2 text-left outline-none hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring data-checked:border-primary data-checked:ring-1 data-checked:ring-primary"
        >
          {o.picture}
          <span className="truncate text-sm font-medium">{o.label}</span>
          {o.hint && <span className="text-xs text-pretty text-muted-foreground">{o.hint}</span>}
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}
