import { ArrowRightIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { changeSettings, useApp } from "@/state/app"
import { ToolChecks } from "./settings/settings-dialog"

/** Shown once, so that nothing is missing when the first drawing starts. */
export function WelcomeDialog() {
  const open = useApp((s) => s.welcome)
  const report = useApp((s) => s.report)
  const finish = () => {
    useApp.setState({ welcome: false })
    void changeSettings({ welcomed: true })
  }
  const ready = report && report.claude.ready !== false && report.codex.ready !== false && report.engine
  return (
    <Dialog open={open} onOpenChange={(o) => !o && finish()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg text-balance">AI の描き手と、一枚の絵を描くアプリです</DialogTitle>
          <DialogDescription className="text-sm/6 text-pretty">
            描きたいものを伝えると、描き手がラフを出し、線画から仕上げまで一筆ずつ描きます。あなたも同じキャンバスに描き込めます。まず、必要なものがそろっているか確かめましょう。
          </DialogDescription>
        </DialogHeader>
        <ToolChecks />
        <DialogFooter className="items-center">
          <p className="mr-auto text-xs text-pretty text-muted-foreground">{ready ? "すべてそろっています。" : "描き手に頼むには、Claude か Codex のどちらかを使います。見本を見たり、手で描いたりするだけなら、何も要りません。"}</p>
          <Button onClick={finish}>
            はじめる
            <ArrowRightIcon />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
