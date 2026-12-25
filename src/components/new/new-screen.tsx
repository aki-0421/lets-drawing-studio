import { ArrowLeftIcon, ChevronDownIcon, ImagePlusIcon, PencilLineIcon, SparklesIcon, XIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { IconButton } from "@/components/common/basics"
import { BrushSample } from "@/components/common/brush-sample"
import { Choice } from "@/components/common/choice"
import { AgentSelect, ImageSelect, Obstacle } from "@/components/common/providers"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { BRUSHES } from "@/engine/brushes"
import { bridge } from "@/lib/bridge"
import { type Brief, type Role, ROLES } from "@/lib/types"
import { cn } from "@/lib/utils"
import { detour, imageProfile, notify, obstacle, useApp } from "@/state/app"
import { addFiles, addImage, changeBrief, type DraftImage, PICTURES, removeImage, resetDraft, setRole, useDraft } from "@/state/draft"
import { createDrawing } from "@/studio/session"
import { TitleBar } from "../title-bar"

const IDEAS = ["夕方の教室で、振り返って笑う", "雨上がりの道で、水たまりをのぞき込む", "ステージの上から、こちらに手を伸ばす", "窓辺に座って、猫をなでている"]

const SIZES = [
  { id: "portrait", label: "縦", width: 2400, height: 3200 },
  { id: "landscape", label: "横", width: 3200, height: 2400 },
  { id: "square", label: "正方形", width: 2800, height: 2800 },
  { id: "phone", label: "スマホ壁紙", width: 1800, height: 3200 },
]

const PENS = ["real_g_pen", "pencil", "g_pen", "round", "colored_pencil", "brush_pen"]

export function NewScreen() {
  const draft = useDraft()
  const { settings, report } = useApp()
  const [starting, setStarting] = useState(false)
  const { brief, canvas, images } = draft
  const agent = draft.agent ?? settings.agent
  const image = draft.image ?? settings.image
  const own = images.some((i) => i.role === "rough")
  const blocked = obstacle(agent, own ? null : image, report)
  const other = blocked && detour(agent)
  const back = () => useApp.setState({ screen: "home" })

  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      for (const file of e.clipboardData?.files ?? []) {
        if (file.type.startsWith("image/")) void file.arrayBuffer().then((b) => addImage(file.name || "貼り付けた画像", new Uint8Array(b), null))
      }
    }
    window.addEventListener("paste", paste)
    return () => window.removeEventListener("paste", paste)
  }, [])

  const begin = async (start: "roughs" | "mine" | "free") => {
    setStarting(true)
    try {
      await createDrawing({ brief, pictures: images, canvas, agent, image, start })
      resetDraft()
    } catch (error) {
      notify(error, "始められませんでした")
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="flex h-dvh flex-col">
      <TitleBar>
        <IconButton icon={ArrowLeftIcon} label="作品の一覧へ" onClick={back} />
        <span className="text-sm font-medium">新しい絵</span>
      </TitleBar>
      <main className="quiet-scroll flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)_23rem] gap-10 px-10 py-8">
          <div className="flex min-w-0 flex-col gap-8">
            <section className="flex flex-col gap-2.5">
              <Label htmlFor="wish" className="text-base font-semibold">
                どんな絵にしますか？
              </Label>
              <Textarea
                id="wish"
                value={brief.wish}
                onChange={(e) => changeBrief({ wish: e.target.value })}
                placeholder="だれが、どこで、何をしているところか。気持ちや雰囲気もあれば書いてください。空欄なら描き手が考えます。"
                className="min-h-32 resize-none bg-card text-[0.95rem]/7"
              />
              <div className="flex flex-wrap gap-1.5">
                {IDEAS.map((idea) => (
                  <Button key={idea} variant="outline" size="xs" className="font-normal text-muted-foreground" onClick={() => changeBrief({ wish: idea })}>
                    {idea}
                  </Button>
                ))}
              </div>
            </section>
            <References images={images} />
          </div>
          <Options brief={brief} canvas={canvas} agent={agent} image={image} own={own} />
        </div>
      </main>
      <footer className="flex shrink-0 items-center gap-3 border-t border-line px-6 py-3">
        <Button variant="ghost" disabled={starting} onClick={() => void begin("free")}>
          <PencilLineIcon />
          白紙から自分で描く
        </Button>
        <div className="flex flex-1 justify-end">
          {blocked ? (
            <Obstacle {...blocked} around={other && { label: other.label, onTake: () => useDraft.setState(other.change) }} />
          ) : (
            <p className="text-right text-xs text-pretty text-muted-foreground">
              {own
                ? "あなたのラフを下絵にして、線画から仕上げまで描きます。"
                : imageProfile(image)?.kind === "none"
                  ? "描き手が自分の手でラフを3案描きます。選んだ案を清書します。"
                  : "まずラフを3案つくります。選んでから清書が始まります。"}
            </p>
          )}
        </div>
        <Button size="lg" disabled={starting || blocked !== null} onClick={() => void begin(own ? "mine" : "roughs")}>
          {starting ? <Spinner /> : <SparklesIcon />}
          {own ? "このラフを清書する" : "ラフを3案つくる"}
        </Button>
      </footer>
    </div>
  )
}

function References({ images }: { images: DraftImage[] }) {
  const pick = async () => addFiles(await bridge.pickFiles("参考にする絵", PICTURES))
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-base font-semibold">参考にする絵</h2>
      <p className="text-sm text-pretty text-muted-foreground">設定画や表情集、塗りの見本など。それぞれ何の絵かを選ぶと、描き手が使い分けます。なくても始められます。</p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-3">
        {images.map((i) => (
          <li key={i.id} className="flex flex-col overflow-hidden rounded-lg border bg-card">
            <div className="relative aspect-4/3 bg-white">
              <img src={i.url} alt={i.name} draggable={false} className="size-full object-contain" />
              <Button
                variant="secondary" size="icon-xs" aria-label={`${i.name} を外す`} className="absolute top-1.5 right-1.5"
                onClick={() => removeImage(i.id)}
              >
                <XIcon />
              </Button>
            </div>
            <div className="p-1.5">
              <Select items={ROLES.map((r) => ({ value: r.id, label: r.label }))} value={i.role} onValueChange={(v) => setRole(i.id, v as Role)}>
                <SelectTrigger size="sm" className="w-full" aria-label={`${i.name} の使い方`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false} className="w-72">
                  {ROLES.map((r) => (
                    <SelectItem key={r.id} value={r.id} className="py-1.5">
                      <span className="flex flex-col whitespace-normal">
                        <span>{r.label}</span>
                        <span className="text-xs text-muted-foreground">{r.hint}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </li>
        ))}
        <li>
          <button
            type="button"
            onClick={() => void pick()}
            className={cn(
              "flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-foreground/25 px-3 text-muted-foreground outline-none hover:border-primary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              images.length ? "aspect-square" : "aspect-4/3",
            )}
          >
            <ImagePlusIcon className="size-6" />
            <span className="text-center text-xs text-balance">選ぶ、ここへドラッグする、または貼り付ける</span>
          </button>
        </li>
      </ul>
    </section>
  )
}

function Options({ brief, canvas, agent, image, own }: { brief: Brief; canvas: { width: number; height: number }; agent: string; image: string; own: boolean }) {
  const size = SIZES.find((s) => s.width === canvas.width && s.height === canvas.height)
  return (
    <div className="flex flex-col gap-6">
      <Group title="大きさ">
        <Choice
          label="大きさ"
          value={size?.id ?? "custom"}
          columns="grid-cols-4"
          onChange={(id) => {
            const next = SIZES.find((s) => s.id === id)
            if (next) useDraft.setState({ canvas: { width: next.width, height: next.height } })
          }}
          options={SIZES.map((s) => ({
            value: s.id,
            label: s.label,
            picture: (
              <span className="flex h-10 items-center justify-center">
                <span className="rounded-[2px] border-2 border-current opacity-60" style={{ width: s.width / 90, height: s.height / 90 }} />
              </span>
            ),
          }))}
          className="[&_button]:items-center [&_button]:px-1 [&_button_span]:text-xs"
        />
        <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <Pixels label="幅" value={canvas.width} onChange={(width) => useDraft.setState({ canvas: { ...canvas, width } })} />
          ×
          <Pixels label="高さ" value={canvas.height} onChange={(height) => useDraft.setState({ canvas: { ...canvas, height } })} />
          px
        </div>
      </Group>
      {!own && (
        <Group title="うつる範囲">
          <Choice
            label="うつる範囲" value={brief.framing} onChange={(framing) => changeBrief({ framing })} columns="grid-cols-3"
            options={[
              { value: "auto", label: "おまかせ" },
              { value: "bust", label: "胸から上" },
              { value: "knee", label: "膝から上" },
              { value: "full", label: "全身" },
              { value: "sitting", label: "座り姿" },
            ]}
          />
        </Group>
      )}
      <Group title="線の質感">
        <Choice
          label="線の質感" value={brief.brush} onChange={(brush) => changeBrief({ brush })} columns="grid-cols-3"
          options={PENS.map((name) => ({ value: name, label: BRUSHES[name].label, picture: <BrushSample brush={name} width={4.5} /> }))}
          className="[&_button]:px-2 [&_button_span]:text-xs"
        />
      </Group>
      <Group title="塗り">
        <Choice
          label="塗り" value={brief.finish} onChange={(finish) => changeBrief({ finish })} columns="grid-cols-2"
          options={[
            { value: "anime", label: "アニメ塗り", hint: "広い地色と一段の影" },
            { value: "cel", label: "くっきり", hint: "明暗をはっきり分ける" },
            { value: "brushwork", label: "筆あと", hint: "鉛筆のタッチを残す" },
            { value: "flat", label: "色だけ", hint: "影をつけない" },
          ]}
        />
      </Group>
      <Group title="背景">
        <Choice
          label="背景" value={brief.background} onChange={(background) => changeBrief({ background })} columns="grid-cols-3"
          options={[
            { value: "none", label: "なし", hint: "透明のまま" },
            { value: "motif", label: "イメージ", hint: "図形や模様" },
            { value: "scene", label: "情景", hint: "場所を描く" },
          ]}
        />
      </Group>
      <Collapsible>
        <CollapsibleTrigger className="flex w-full items-center gap-1 rounded-md py-1 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring [&[data-panel-open]>svg]:rotate-180">
          描き手と進め方
          <ChevronDownIcon className="size-4 text-muted-foreground" />
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-3 pt-3">
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">絵を描く AI</Label>
            <AgentSelect value={agent} onChange={(v) => useDraft.setState({ agent: v })} />
          </div>
          {!own && (
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs text-muted-foreground">ラフをつくる画像生成</Label>
              <ImageSelect value={image} onChange={(v) => useDraft.setState({ image: v })} />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">確認するタイミング</Label>
            <Choice
              label="確認するタイミング" value={brief.checks} onChange={(checks) => changeBrief({ checks })} columns="grid-cols-1"
              options={[
                { value: "both", label: "ラフと、清書の前", hint: "構図を選び、本ラフも見てから清書へ" },
                { value: "rough", label: "ラフを選ぶときだけ", hint: "選んだら完成まで進める" },
                { value: "none", label: "ぜんぶおまかせ", hint: "案選びも描き手にまかせる" },
              ]}
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  )
}

/** Accept a size only once it is complete and usable. */
function Pixels({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value))
  const [shown, setShown] = useState(value)
  if (shown !== value) {
    setShown(value)
    setText(String(value))
  }
  const commit = () => {
    const n = Math.round(Number(text))
    const next = Number.isFinite(n) && n > 0 ? Math.min(6000, Math.max(400, n)) : value
    setText(String(next))
    if (next !== value) onChange(next)
  }
  return (
    <Input
      aria-label={label} value={text} inputMode="numeric" className="h-7 w-20 text-right text-xs tabular-nums"
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  )
}
