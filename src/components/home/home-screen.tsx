import { FolderOpenIcon, ImageIcon, MoreHorizontalIcon, PencilLineIcon, PlusIcon, SettingsIcon, TrashIcon } from "lucide-react"
import { useState } from "react"
import { dateText, IconButton, ProjectImage } from "@/components/common/basics"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { bridge } from "@/lib/bridge"
import type { Project, Summary } from "@/lib/types"
import { notify, refreshLibrary, useApp } from "@/state/app"
import { importHistory, openDrawing, openSample } from "@/studio/session"
import sample from "../../../samples/demo/thumbnail.png"
import { TitleBar } from "../title-bar"

const PHASE: Record<Project["phase"], string> = {
  free: "手描き",
  roughs: "構図を考え中",
  main: "本ラフ",
  draw: "制作中",
  done: "完成",
}

export async function pickAndImport() {
  const [file] = await bridge.pickFiles("筆順の記録（.json）", ["json"], false)
  if (!file) return
  try {
    await importHistory(file)
  } catch (error) {
    notify(error)
  }
}

export function HomeScreen() {
  const library = useApp((s) => s.library)
  const [removing, setRemoving] = useState<Summary | null>(null)
  const create = () => useApp.setState({ screen: "new" })
  return (
    <div className="flex h-dvh flex-col">
      <TitleBar
        center={<span className="text-xs font-medium text-muted-foreground">Let's Drawing Studio</span>}
        actions={<IconButton icon={SettingsIcon} label="設定" onClick={() => useApp.setState({ settingsTab: "tools" })} />}
      />
      <main className="quiet-scroll flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl px-10 py-8">
          <div className="mb-6 flex items-end gap-3">
            <h1 className="flex-1 text-xl font-semibold text-balance">作品</h1>
            <Button variant="outline" onClick={() => void pickAndImport()}>
              <FolderOpenIcon />
              以前の作品を読み込む
            </Button>
          </div>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(11.5rem,1fr))] gap-x-5 gap-y-7">
            <li>
              <button
                type="button"
                onClick={create}
                className="flex aspect-3/4 w-full flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-foreground/25 text-muted-foreground outline-none hover:border-primary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <PlusIcon className="size-6" />
                </span>
                <span className="text-sm font-medium">新しい絵を描く</span>
              </button>
            </li>
            {library === null && [0, 1, 2].map((i) => <Skeleton key={i} className="aspect-3/4 w-full rounded-lg" />)}
            {library?.map((item) => (
              <Card key={item.path} item={item} onRemove={() => setRemoving(item)} />
            ))}
            {library?.length === 0 && (
              <li className="min-w-0">
                <button
                  type="button" aria-label="見本を開く" onClick={() => void openSample().catch((e) => notify(e))}
                  className="block aspect-3/4 w-full overflow-hidden rounded-lg border bg-white outline-none hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <img src={sample} alt="" draggable={false} className="size-full object-contain" />
                </button>
                <p className="mt-2 text-sm font-medium">見本を開く</p>
                <p className="text-xs text-pretty text-muted-foreground">一筆ずつ描かれていく様子を見られます</p>
              </li>
            )}
          </ul>
          {library?.length === 0 && (
            <p className="mt-10 max-w-prose text-sm/7 text-pretty text-muted-foreground">
              キャラクターの設定画や描きたい場面を伝えると、描き手がラフを3案出し、選んだ案を一筆ずつ仕上げます。途中で手を止めて直したり、自分で描き足したりできます。
            </p>
          )}
        </div>
      </main>
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>「{removing?.state?.title}」をゴミ箱に入れますか？</AlertDialogTitle>
            <AlertDialogDescription>絵、筆順の記録、書き出したファイルがまとめて移動します。ゴミ箱から元に戻せます。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>やめる</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const target = removing
                setRemoving(null)
                if (target) void bridge.trash(target.path).catch((e) => notify(e)).then(refreshLibrary)
              }}
            >
              ゴミ箱に入れる
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function Card({ item, onRemove }: { item: Summary; onRemove: () => void }) {
  const state = item.state
  if (!state) return null
  return (
    <li className="group relative min-w-0">
      <button
        type="button"
        onClick={() => void openDrawing(item.path)}
        aria-label={`${state.title} を開く`}
        className="flex aspect-3/4 w-full items-center justify-center overflow-hidden rounded-lg border bg-white outline-none hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring"
      >
        {item.cover ? (
          <ProjectImage project={item.path} path={item.cover} version={item.updated} alt="" className="size-full object-contain" />
        ) : state.phase === "free" ? (
          <PencilLineIcon className="size-8 text-neutral-300" />
        ) : (
          <ImageIcon className="size-8 text-neutral-300" />
        )}
      </button>
      <div className="mt-2 flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{state.title}</p>
          <p className="truncate text-xs text-muted-foreground tabular-nums">
            {PHASE[state.phase]}・{dateText(item.updated)}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="ghost" size="icon-xs" aria-label={`${state.title} の操作`} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100" />
            }
          >
            <MoreHorizontalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            <DropdownMenuItem onClick={() => void bridge.reveal(item.path)}>
              <FolderOpenIcon />
              フォルダを開く
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={onRemove}>
              <TrashIcon />
              ゴミ箱に入れる
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  )
}
