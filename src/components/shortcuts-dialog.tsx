import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import { keyLabel } from "@/lib/utils"
import { useApp } from "@/state/app"

const KEYS: [string, string[]][] = [
  ["見る（動かす）", ["H"]],
  ["ペン", ["P"]],
  ["消しゴム", ["E"]],
  ["塗りつぶし", ["G"]],
  ["色をひろう", ["I"]],
  ["赤ペンで伝える", ["N"]],
  ["筆を細く・太く", ["[", "]"]],
  ["押しているあいだ動かす", ["Space"]],
  ["回しながら見る", ["Shift", "Space", "ドラッグ"]],
  ["ペンのまま色をひろう", ["Alt", "クリック"]],
  ["前の終点からまっすぐ引く", ["Shift", "クリック"]],
  ["取り消す", ["⌘Z"]],
  ["やり直す", ["⇧⌘Z"]],
  ["全体を表示", ["⌘0"]],
  ["左右を反転", ["F"]],
  ["パネルを隠す・出す", ["Tab"]],
  ["拡大・縮小、移動", ["2本の指"]],
  ["どのツールでも消す", ["ペンの消しゴム側"]],
]

export function ShortcutsDialog() {
  const open = useApp((s) => s.shortcuts)
  return (
    <Dialog open={open} onOpenChange={(shortcuts) => useApp.setState({ shortcuts })}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>ショートカット</DialogTitle>
        </DialogHeader>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
          {KEYS.map(([label, keys]) => (
            <div key={label} className="contents">
              <dt>{label}</dt>
              <dd className="flex justify-end gap-1">{keys.map((k) => <Kbd key={k}>{keyLabel(k)}</Kbd>)}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  )
}
