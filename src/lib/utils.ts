export { cn } from "cn"

const mac = /Mac/.test(navigator.userAgent)

/** Write a shortcut the way the keyboard of this system is labeled. */
export function keyLabel(keys: string): string {
  if (mac) return keys
  return keys.replace("⇧⌘", "Ctrl+Shift+").replace("⌘", "Ctrl+").replace("⇧", "Shift+").replace("−", "-")
}
