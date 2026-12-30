import { CircleArrowUpIcon } from "lucide-react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { bridge } from "@/lib/bridge"
import { news } from "@/lib/links"
import { notify } from "@/state/app"
import { useDraft } from "@/state/draft"
import { useUpdate } from "@/state/update"
import { useStudio } from "@/studio/session"

const ask = (asking: boolean) => useUpdate.setState({ asking })

/** Appears once a newer version is ready, and stays until the person has time for it. */
export function UpdateButton() {
  const ready = useUpdate((s) => s.step === "ready")
  if (!ready) return null
  return (
    <Button size="sm" variant="secondary" onClick={() => ask(true)}>
      <CircleArrowUpIcon />
      新しいバージョン
    </Button>
  )
}

export function UpdateDialog({ onAgree }: { onAgree: () => void }) {
  const { asking, changing, version } = useUpdate()
  const drawing = useStudio((s) => s.run !== null)
  const draft = useDraft((d) => d.brief.wish.trim() !== "" || d.images.length > 0)
  return (
    // Also open while the app is replaced, because nothing behind a dialog can be used.
    <AlertDialog open={asking || changing} onOpenChange={ask}>
      {changing ? (
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2"><Spinner />新しいバージョンにしています</AlertDialogTitle>
            <AlertDialogDescription>終わると、アプリが自動で開き直します。</AlertDialogDescription>
          </AlertDialogHeader>
        </AlertDialogContent>
      ) : (
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>バージョン {version} に更新できます</AlertDialogTitle>
            <AlertDialogDescription>
              {drawing
                ? "描き手がまだ描いています。更新すると、ここで手が止まります。描いた所までは残り、開き直したあとに続きから描けます。"
                : "アプリを開き直すと、新しいバージョンになります。作品は保存されます。"}
              {draft && "「新しい絵」に書きかけた内容は消えます。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="items-center">
            {version && (
              <Button variant="link" size="sm" className="mr-auto px-0" onClick={() => void bridge.openUrl(news(version)).catch(notify)}>
                変更点を見る
              </Button>
            )}
            <AlertDialogCancel>あとで</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                ask(false)
                onAgree()
              }}
            >
              {drawing ? "止めて更新" : "更新して開き直す"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  )
}
