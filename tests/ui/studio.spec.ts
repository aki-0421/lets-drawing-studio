import { expect, type Page, test } from "@playwright/test"

test.beforeEach(({ page }) => {
  page.on("pageerror", (error) => {
    throw error
  })
})

const canvas = (page: Page) => page.getByLabel("キャンバス")

async function drag(page: Page, points: [number, number][]) {
  const box = await canvas(page).boundingBox()
  if (!box) throw new Error("no canvas")
  const at = ([x, y]: [number, number]) => [box.x + x * box.width, box.y + y * box.height] as const
  await page.mouse.move(...at(points[0]))
  await page.mouse.down()
  for (const p of points.slice(1)) await page.mouse.move(...at(p), { steps: 6 })
  await page.mouse.up()
}

const circle = (x: number, y: number, r: number): [number, number][] =>
  Array.from({ length: 28 }, (_, i) => [x + r * Math.cos((i / 27) * 6.4), y + r * 1.5 * Math.sin((i / 27) * 6.4)])

const steps = (page: Page) => page.getByText(/\d+ \/ [\d,]+ 手/)

async function openFree(page: Page) {
  await page.goto("/?pace=6")
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await page.getByRole("button", { name: "白紙から自分で描く" }).click()
  await expect(canvas(page)).toBeVisible()
  await expect(page.getByText("まだ描かれていません")).toBeVisible()
  await expect(page.getByText("絵を読み込んでいます")).toHaveCount(0)
}

async function openSample(page: Page) {
  await page.goto("/?pace=6")
  await page.getByRole("button", { name: /を開く$/ }).first().click()
  await expect(steps(page)).toContainText(/([\d,]+) \/ \1 手/, { timeout: 20000 })
}

async function finishDrawing(page: Page) {
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await page.getByLabel("どんな絵にしますか？").fill("雨上がりの道で、水たまりをのぞき込む")
  await page.getByRole("button", { name: "ラフを3案つくる" }).click()
  await expect(page.getByText("どの案で描きますか？")).toBeVisible({ timeout: 20000 })
  await expect(page.getByRole("button", { name: "案を選んでください" })).toBeDisabled()
  await page.getByRole("button", { name: /^案 C: / }).click()
  await page.getByRole("button", { name: "案 C で進める" }).click()
  await page.getByRole("button", { name: "この構図で清書する" }).click({ timeout: 20000 })
  await expect(page.getByRole("button", { name: "止める", exact: true }).first()).toBeVisible()
  await expect(page.getByText("完成しました。")).toBeVisible({ timeout: 30000 })
  await page.getByRole("button", { name: "すぐ見る" }).click({ timeout: 3000 }).catch(() => {})
  await expect(steps(page)).toContainText(/([\d,]+) \/ \1 手/, { timeout: 20000 })
  await expect(page.getByRole("button", { name: "書き出す" })).toBeEnabled()
}

test("an idea becomes a finished drawing", async ({ page }) => {
  await page.goto("/?pace=8")
  await finishDrawing(page)
})

test("a drawing finished at another size is still shown", async ({ page }) => {
  await page.goto("/?pace=8&unsized")
  await finishDrawing(page)
})

test("another idea can be drawn after finishing, and the first picture stays", async ({ page }) => {
  await page.goto("/?pace=8")
  await finishDrawing(page)
  await page.getByRole("button", { name: "構図", exact: true }).click()
  await page.getByRole("button", { name: /^案 A: / }).click()
  await page.getByRole("button", { name: "案 A で進める" }).click()
  await page.getByRole("button", { name: "この構図で清書する" }).click({ timeout: 20000 })
  await expect(steps(page)).toContainText(/^(?!379)\d+ \/ /, { timeout: 20000 })
  await page.getByRole("button", { name: "版" }).click()
  await expect(page.getByText("完成", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "戻す", exact: true })).toHaveCount(1)
})

test("drawing by hand can be undone and redone", async ({ page }) => {
  await openFree(page)
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.4, 0.08))
  await expect(steps(page)).toContainText("2 / 2 手")
  await expect(page.getByRole("button", { name: "手描き 1", exact: true })).toBeVisible()
  await page.keyboard.press("g")
  await page.getByLabel("色の番号").fill("#f3cf72")
  await page.getByLabel("色の番号").press("Tab")
  const box = await canvas(page).boundingBox()
  if (box) await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4)
  await expect(steps(page)).toContainText("3 / 3 手")
  await page.keyboard.press("Meta+z")
  await expect(steps(page)).toContainText("2 / 2 手")
  await page.keyboard.press("Meta+Shift+z")
  await expect(steps(page)).toContainText("3 / 3 手")
  await page.keyboard.press("Meta+z")
  await page.keyboard.press("Meta+z")
  await expect(page.getByText("まだ描かれていません")).toBeVisible()
})

test("a request made on a blank canvas is sent once", async ({ page }) => {
  await openFree(page)
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.4, 0.08))
  await page.getByPlaceholder(/清書して/).fill("この丸をりんごにして")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("button", { name: "止める", exact: true }).first()).toBeVisible()
  await expect(page.getByText("この丸をりんごにして")).toHaveCount(1)
})

const coverSize = (page: Page, title: string) =>
  page.getByRole("button", { name: `${title} を開く` }).locator("img").evaluate(async (e) => (await (await fetch((e as HTMLImageElement).src)).arrayBuffer()).byteLength)

test("a cover shows the finished picture even when leaving in the middle of a replay", async ({ page }) => {
  await openSample(page)
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  const whole = await coverSize(page, "湯気の向こう")
  await page.getByRole("button", { name: "湯気の向こう を開く" }).click()
  await page.getByRole("button", { name: "描いた順に見る" }).click()
  await expect(steps(page)).toContainText(/^\d{1,2} \/ /)
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  expect(await coverSize(page, "湯気の向こう")).toBeGreaterThan(whole * 0.8)
})

test("covers on the home screen follow the drawing", async ({ page }) => {
  await openFree(page)
  const card = page.getByRole("button", { name: "新しい絵 を開く" })
  const cover = () => coverSize(page, "新しい絵")
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.4, 0.08))
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  const first = await cover()
  await card.click()
  await expect(steps(page)).toContainText("2 / 2 手")
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.6, 0.15))
  await drag(page, circle(0.4, 0.5, 0.12))
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  await expect.poll(cover).toBeGreaterThan(first)
})

test("stopped work can be continued from where it ended", async ({ page }) => {
  await openFree(page)
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.4, 0.08))
  await page.getByPlaceholder(/清書して/).fill("この丸をりんごにして")
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "止める", exact: true }).first().click()
  await expect(page.getByText("いったん止めました。")).toBeVisible()
  const again = page.getByRole("button", { name: "続きを描いてもらう" })
  await again.click()
  await expect(again).toHaveCount(0)
  await expect(page.getByRole("button", { name: "止める", exact: true }).first()).toBeVisible()
})

test("layers can be added, renamed and deleted", async ({ page }) => {
  await openFree(page)
  await page.getByRole("button", { name: "新しいレイヤー" }).click()
  const row = page.getByRole("button", { name: "レイヤー 1", exact: true })
  await expect(row).toHaveAttribute("aria-pressed", "true")
  await row.dblclick()
  await page.getByLabel("レイヤー名").fill("髪")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("button", { name: "髪", exact: true })).toBeVisible()
  await page.keyboard.press("p")
  await drag(page, [[0.4, 0.4], [0.6, 0.5]])
  await page.getByRole("button", { name: "髪 を隠す" }).click()
  await drag(page, [[0.4, 0.5], [0.6, 0.6]])
  await expect(page.getByText("選んでいるレイヤーが隠れています")).toBeVisible()
  await page.getByRole("button", { name: "レイヤーを削除" }).click()
  await expect(page.getByRole("button", { name: "髪", exact: true })).toHaveCount(0)
  await expect(page.getByText("まだ描かれていません")).toBeVisible()
  // A slip must not cost the strokes on it, and the steps before can still be undone.
  await page.getByRole("button", { name: "取り消す" }).click()
  await expect(page.getByRole("button", { name: "髪", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(steps(page)).toContainText("3 / 3 手")
  expect(await inOrder(page)).toBe(true)
  await page.keyboard.press("Meta+Shift+z")
  await expect(page.getByRole("button", { name: "髪", exact: true })).toHaveCount(0)
  await page.keyboard.press("Meta+z")
  await page.keyboard.press("Meta+z")
  await expect(page.getByRole("button", { name: "髪 を隠す" })).toBeVisible()
  await page.keyboard.press("Meta+z")
  await expect(steps(page)).toContainText("1 / 1 手")
  await page.keyboard.press("Meta+z")
  await expect(page.getByRole("button", { name: "レイヤー 1", exact: true })).toBeVisible()
  await page.keyboard.press("Meta+z")
  await expect(page.getByText("まだ描かれていません")).toBeVisible()
  await expect(page.getByRole("button", { name: "取り消す" })).toBeDisabled()
})

/** The modules of the page itself, to look behind the picture. */
const inside = <T,>(page: Page, code: (canvas: typeof import("../../src/studio/canvas")) => T | Promise<T>) =>
  page.evaluate(`import("/src/studio/canvas.ts").then(${code.toString()})`) as Promise<T>

/** What is on screen must be what the file will contain, in the same order. */
const inOrder = (page: Page) =>
  inside(page, (c) => {
    const shown = c.currentStage()?.renderer?.events ?? []
    const saved = c.composed().events
    return shown.length === saved.length && shown.every((e, i) => JSON.stringify(e) === JSON.stringify(saved[i]))
  })

test("edits made while looking at an earlier point go to the end", async ({ page }) => {
  await openSample(page)
  const back = () => inside(page, (c) => c.currentStage()?.seek(60))
  await back()
  await expect(steps(page)).toContainText("60 / 379 手")
  await page.keyboard.press("p")
  await drag(page, [[0.4, 0.3], [0.6, 0.35]])
  await expect(steps(page)).toContainText("381 / 381 手")
  expect(await inOrder(page)).toBe(true)
  await back()
  await expect(steps(page)).toContainText("60 / 381 手")
  await page.keyboard.press("Meta+z")
  await expect(steps(page)).toContainText("379 / 379 手")
  expect(await inOrder(page)).toBe(true)
  await expect(page.getByRole("button", { name: "最新に戻る" })).toHaveCount(0)
})

test("strokes made while the agent rewrites the drawing stay", async ({ page }) => {
  await openSample(page)
  const result = await inside(page, async (c) => {
    const history = c.composed()
    const events = history.events.map((e, i) => (i === 40 && "opacity" in e ? { ...e, opacity: 0.9 } : e))
    let done = false
    const rewriting = c.updateAgent({ ...history, events }, true).then(() => {
      done = true
    })
    await new Promise(requestAnimationFrame)
    const early = !done
    c.addLayer()
    await rewriting
    return { early, length: c.currentStage()?.length }
  })
  expect(result).toEqual({ early: true, length: 380 })
  expect(await inOrder(page)).toBe(true)
})

test("a layer deleted by mistake while the agent draws comes back as it was", async ({ page }) => {
  await page.goto("/?pace=8")
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await page.getByLabel("どんな絵にしますか？").fill("雨上がりの道で、水たまりをのぞき込む")
  await page.getByRole("button", { name: "ラフを3案つくる" }).click()
  await page.getByRole("button", { name: /^案 C: / }).click({ timeout: 20000 })
  await page.getByRole("button", { name: "案 C で進める" }).click()
  await page.getByRole("button", { name: "この構図で清書する" }).click({ timeout: 20000 })
  await expect(steps(page)).toContainText(/\d{2,} \/ /, { timeout: 20000 })
  await page.getByRole("button", { name: "新しいレイヤー" }).click()
  const row = page.getByRole("button", { name: "レイヤー 1", exact: true })
  await expect(row).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("p")
  await drag(page, [[0.45, 0.3], [0.5, 0.35], [0.55, 0.3]])
  await drag(page, [[0.45, 0.4], [0.5, 0.45], [0.55, 0.4]])
  await page.getByRole("button", { name: "レイヤーを削除" }).click()
  await expect(row).toHaveCount(0)
  await page.getByRole("button", { name: "取り消す" }).click()
  await expect(row).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByText("完成しました。")).toBeVisible({ timeout: 30000 })
  await page.getByRole("button", { name: "すぐ見る" }).click({ timeout: 3000 }).catch(() => {})
  await expect(steps(page)).toContainText("382 / 382 手", { timeout: 20000 })
  await expect.poll(() => inOrder(page)).toBe(true)
  // The picture that grew step by step is the one that the file will give.
  const [grown, fresh] = await inside(page, async (c) => {
    const stage = c.currentStage()
    const area = { x: 0, y: 0, width: 1200, height: 1600 }
    const look = () => String(stage?.capture(area, 500))
    const grown = look()
    await stage?.rebuild(c.composed().events)
    return [grown, look()]
  })
  expect(grown === fresh).toBe(true)
})

test("strokes the agent takes away disappear", async ({ page }) => {
  await openSample(page)
  const left = await inside(page, async (c) => {
    const history = c.composed()
    const quietly = await c.updateAgent({ ...history, events: history.events.slice(0, -5) }, false)
    const surely = await c.updateAgent({ ...history, events: history.events.slice(0, -5) }, true)
    return [quietly, surely, c.currentStage()?.length, c.agentEvents().length]
  })
  expect(left).toEqual([false, true, 374, 374])
})

test("a version shown for comparison never stays", async ({ page }) => {
  await openSample(page)
  const shown = await inside(page, async (c) => {
    const stage = c.currentStage() as unknown as { setCompare(e: unknown): Promise<void>; compare: unknown }
    const comparing = stage.setCompare(c.composed().events.slice(0, 200))
    await stage.setCompare(null)
    await comparing
    return stage.compare
  })
  expect(shown).toBeNull()
})

test("a close-up follows the opacity slider", async ({ page }) => {
  await openSample(page)
  await inside(page, (c) => {
    const stage = c.currentStage()
    stage?.zoomAt(6, 300, 300)
  })
  await expect.poll(() => inside(page, (c) => Boolean((c.currentStage() as unknown as { detail: unknown }).detail))).toBe(true)
  const values = await inside(page, (c) => {
    const { name } = c.useCanvas.getState().rows[0]
    for (const opacity of [0.9, 0.6, 0.3]) c.changeLayer(name, { opacity })
    const stage = c.currentStage() as unknown as Record<"renderer" | "detail", { layers: Map<string, { opacity: number }> }>
    return [stage.renderer.layers.get(name)?.opacity, stage.detail.layers.get(name)?.opacity]
  })
  expect(values).toEqual([0.3, 0.3])
})

test("the last change is drawn twice, and then the canvas rests", async ({ page }) => {
  // Some systems show a canvas one frame late. Without the second frame an undo seems to do nothing there.
  await openFree(page)
  const [soon, later] = await inside(page, async (c) => {
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const stage = c.currentStage() as unknown as { draw(shown: unknown): void }
    await pause(700)
    let count = 0
    const draw = stage.draw.bind(stage)
    stage.draw = (shown) => {
      count++
      draw(shown)
    }
    c.addLayer()
    await pause(400)
    const soon = count
    await pause(900)
    return [soon, count]
  })
  expect([soon, later]).toEqual([2, 2])
})

test("shortcuts still work after a slider was used", async ({ page }) => {
  await openSample(page)
  await page.getByRole("button", { name: /^仕上げ/ }).first().click()
  await page.getByRole("button", { name: "新しいレイヤー" }).click()
  await expect(steps(page)).toContainText("380 / 380 手")
  await page.getByRole("slider", { name: "不透明度" }).focus()
  await page.keyboard.press("Meta+z")
  await expect(steps(page)).toContainText("379 / 379 手")
  await page.keyboard.press("p")
  await expect(page.getByRole("button", { name: "ペン", exact: true })).toHaveAttribute("aria-pressed", "true")
})

test("leaving a drawing while it loads does not break the next one", async ({ page }) => {
  await page.goto("/?pace=6")
  await page.getByRole("button", { name: "湯気の向こう を開く" }).click()
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  await page.getByRole("button", { name: "湯気の向こう を開く" }).click()
  await expect(steps(page)).toContainText(/([\d,]+) \/ \1 手/, { timeout: 20000 })
  await expect(page.getByText("絵を読み込んでいます")).toHaveCount(0)
  expect(await inside(page, (c) => c.useCanvas.getState().ready)).toBe(true)
})

test("a drawing that opens too late is not taken for the current one", async ({ page }) => {
  await page.goto("/?pace=6")
  await expect(page.getByRole("button", { name: "湯気の向こう を開く" })).toBeVisible()
  await pretend(page, (b) => {
    const { open } = b
    b.open = async (path) => {
      await new Promise((r) => setTimeout(r, 700))
      return open(path)
    }
  })
  await page.getByRole("button", { name: "湯気の向こう を開く" }).click()
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  await page.waitForTimeout(1200)
  expect(await page.evaluate(`import("/src/studio/session.ts").then((m) => m.useStudio.getState().path)`)).toBeNull()
  await expect(page.getByRole("button", { name: "新しい絵を描く" })).toBeVisible()
})

test("red pen marks return with the canvas", async ({ page }) => {
  await page.goto("/?pace=6&noted")
  await page.getByRole("button", { name: "湯気の向こう を開く" }).click()
  await expect(steps(page)).toContainText(/([\d,]+) \/ \1 手/, { timeout: 20000 })
  expect(await inside(page, (c) => (c.currentStage() as unknown as { markers: unknown[] }).markers.length)).toBe(1)
})

test("the other end of a pen erases", async ({ page }) => {
  await openFree(page)
  await page.keyboard.press("p")
  await drag(page, [[0.4, 0.4], [0.6, 0.4]])
  await expect(steps(page)).toContainText("2 / 2 手")
  await canvas(page).evaluate((element) => {
    element.setPointerCapture = () => {}
    const box = element.getBoundingClientRect()
    const fire = (type: string, x: number) =>
      element.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId: 7, pointerType: "pen", pressure: 0.6, button: 5, buttons: 32, clientX: box.left + box.width * x, clientY: box.top + box.height * 0.4,
      }))
    fire("pointerdown", 0.45)
    for (let i = 1; i <= 10; i++) fire("pointermove", 0.45 + i * 0.01)
    fire("pointerup", 0.55)
  })
  await expect(steps(page)).toContainText("3 / 3 手")
  const last = await inside(page, (c) => c.handEvents().at(-1))
  expect(last).toMatchObject({ op: "paint", erase: true, layer: "手描き 1" })
  await expect(page.getByRole("button", { name: "ペン", exact: true })).toHaveAttribute("aria-pressed", "true")
})

test.describe("with fingers", () => {
  test.use({ hasTouch: true })

  test("two of them move and zoom the page instead of drawing", async ({ page }) => {
    await openFree(page)
    await page.keyboard.press("p")
    const box = await canvas(page).boundingBox()
    if (!box) throw new Error("no canvas")
    const zoom = () => inside(page, (c) => c.useCanvas.getState().view.zoom)
    const before = await zoom()
    const session = await page.context().newCDPSession(page)
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    const touch = (type: string, points: [number, number][]) =>
      session.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([dx, dy], id) => ({ x: x + dx, y: y + dy, id })) } as never)
    await touch("touchStart", [[0, 0]])
    await touch("touchMove", [[30, 10]])
    await touch("touchStart", [[30, 10], [80, 10]])
    for (let i = 1; i <= 8; i++) await touch("touchMove", [[30 - i * 5, 10], [80 + i * 5, 10]])
    await touch("touchEnd", [])
    expect(await zoom()).toBeGreaterThan(before * 1.5)
    await expect(page.getByText("まだ描かれていません")).toBeVisible()
  })
})

test("hiding a folder is one step to undo", async ({ page }) => {
  await openSample(page)
  const before = await steps(page).innerText()
  await page.getByRole("button", { name: "線画 を隠す" }).click()
  await expect(page.getByRole("button", { name: "線画 を表示" })).toBeVisible()
  await expect(steps(page)).not.toHaveText(before)
  await page.keyboard.press("Meta+z")
  await expect(page.getByRole("button", { name: "線画 を隠す" })).toBeVisible()
  await expect(steps(page)).toHaveText(before)
})

test("the red pen tells the agent where to correct", async ({ page }) => {
  await openSample(page)
  await page.keyboard.press("n")
  await drag(page, circle(0.5, 0.6, 0.05))
  await page.getByLabel("どうしてほしいか").fill("影を減らして")
  await page.keyboard.press("Enter")
  await drag(page, circle(0.45, 0.25, 0.04))
  await page.getByRole("button", { name: "まわりと質感をそろえて" }).click()
  await page.getByRole("button", { name: "書きとめる" }).click()
  await page.getByRole("button", { name: "2件をまとめて伝える" }).click()
  await expect(page.getByText("赤ペン 2件", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "これからも守ってもらう" }).click({ timeout: 20000 })
  await expect(page.getByRole("button", { name: "おぼえました" })).toBeDisabled()
})

test("the drawing can be replayed from any point", async ({ page }) => {
  await openSample(page)
  const slider = page.getByRole("slider", { name: "描いた順番" })
  const box = await slider.locator("xpath=ancestor::*[@data-slot='slider']").boundingBox()
  if (!box) throw new Error("no slider")
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height / 2)
  await expect(page.getByRole("button", { name: "最新に戻る" })).toBeVisible()
  await page.getByRole("button", { name: "描いた順に見る" }).click()
  await page.waitForTimeout(600)
  await page.getByRole("button", { name: "最新に戻る" }).click()
  await expect(steps(page)).toContainText(/([\d,]+) \/ \1 手/, { timeout: 15000 })
})

test("the replay bar fits the smallest window with every panel open", async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 680 })
  await openSample(page)
  await page.keyboard.press("p")
  await page.getByRole("button", { name: "描いた順に見る" }).click()
  await expect(page.getByRole("button", { name: "最新に戻る" })).toBeVisible()
  const last = await page.getByRole("button", { name: "全体を表示" }).boundingBox()
  const panel = await page.getByRole("region", { name: "レイヤー" }).boundingBox()
  expect((last?.x ?? 0) + (last?.width ?? 0)).toBeLessThanOrEqual(panel?.x ?? 0)
})

test("files are exported with the chosen options", async ({ page }) => {
  await openSample(page)
  await page.getByRole("button", { name: "書き出す" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByText("レイヤー付き（PSD）").click()
  await dialog.getByText("描いていく様子（動画）").click()
  await dialog.getByRole("button", { name: "書き出す" }).click()
  await expect(dialog.getByText(/\.psd$/)).toBeVisible({ timeout: 15000 })
  await expect(dialog.getByText(/レイヤーつき）\.mp4$/)).toBeVisible()
})

test("models and image services can be added", async ({ page }) => {
  await page.goto("/")
  await page.getByRole("button", { name: "設定" }).click()
  await page.getByRole("tab", { name: "描き手" }).click()
  await page.getByRole("tabpanel", { name: "描き手" }).getByRole("button", { name: "追加" }).click()
  await page.getByLabel("名前", { exact: true }).fill("新しいモデル")
  await page.getByLabel("モデル", { exact: true }).fill("claude-next")
  await expect(page.getByLabel("考える深さ")).toContainText("最大（おすすめ）")
  await page.getByRole("button", { name: "いつも使う" }).click()
  await page.getByRole("tab", { name: "画像生成" }).click()
  await page.getByRole("tabpanel", { name: "画像生成" }).getByRole("button", { name: "追加" }).click()
  await page.getByLabel("名前", { exact: true }).fill("わたしのサービス")
  await page.getByLabel("接続先の URL").fill("https://example.com/v1/generate")
  await page.keyboard.press("Tab")
  await page.waitForTimeout(700)
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await page.getByRole("button", { name: "描き手と進め方" }).click()
  await expect(page.getByLabel("絵を描く AI")).toContainText("新しいモデル")
  await page.getByLabel("ラフをつくる画像生成").click()
  await expect(page.getByRole("option", { name: "わたしのサービス" })).toBeVisible()
})

test("someone without any of the tools gets ready with a few clicks", async ({ page }) => {
  await page.goto("/?welcome&setup&bare&empty&pace=3")
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("button", { name: "インストール" })).toHaveCount(2)
  await expect(dialog.getByText("Claude の有料プラン（Pro など）で使えます。")).toBeVisible()
  expect(await dialog.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
  await dialog.getByRole("button", { name: "インストール" }).first().click()
  await expect(dialog.getByText("インストールしています。")).toBeVisible()
  // One after the other, because both may want the same files.
  await expect(dialog.getByRole("button", { name: "インストール" }).last()).toBeDisabled()
  await dialog.getByRole("button", { name: "ログイン" }).click()
  // The login happens elsewhere. The app has to notice by itself.
  await expect(dialog.getByText("使えます・2.1.311 (Claude Code)")).toBeVisible({ timeout: 10000 })
  await dialog.getByRole("button", { name: "準備する" }).click()
  await expect(dialog.getByText("準備できています")).toBeVisible()
  await dialog.getByRole("button", { name: "はじめる" }).click()
  await expect(dialog).toHaveCount(0)
})

test("a failed installation says so where it happened, and shows another way", async ({ page }) => {
  await page.goto("/?bare&offline&pace=6")
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await page.getByRole("button", { name: "インストール" }).click()
  await expect(page.getByRole("alert")).toContainText("インストールできませんでした。")
  await expect(page.getByRole("button", { name: "公式の手順" })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
})

test("every page of the settings fits its window", async ({ page }) => {
  await page.goto("/")
  await page.getByRole("button", { name: "設定" }).click()
  for (const name of ["準備の状態", "描き手", "画像生成", "好み", "そのほか"]) {
    await page.getByRole("tab", { name }).click()
    const panel = page.getByRole("tabpanel", { name })
    await expect(panel).toBeVisible()
    expect(await page.getByRole("dialog").evaluate((e) => e.scrollWidth - e.clientWidth), name).toBe(0)
  }
  await expect(page.getByRole("button", { name: "ソースコード" })).toBeInViewport()
})

test("a page that had to be loaded again returns to the artwork", async ({ page }) => {
  await page.goto("/?pace=6&rescued")
  await expect(page.getByText("画面が止まったので、開き直しました")).toBeVisible()
  await expect(canvas(page)).toBeVisible()
  await expect(steps(page)).toContainText("379 / 379 手", { timeout: 20000 })
  await expect(page.getByLabel("作品名")).toHaveValue("湯気の向こう")
})

test("the sample draws itself", async ({ page }) => {
  await page.goto("/?empty")
  await page.getByRole("button", { name: "見本を開く" }).click()
  await expect(page.getByRole("button", { name: "止める", exact: true })).toBeVisible()
  await expect(steps(page)).toContainText(/^\d{1,2} \/ 379 手/, { timeout: 5000 })
  await expect(steps(page)).toContainText("379 / 379 手", { timeout: 25000 })
  await expect(page.getByRole("button", { name: "描いた順に見る" })).toBeVisible()
  await expect(page.getByRole("button", { name: "最新に戻る" })).toHaveCount(0)
})

/** Replace what the desktop side does, as when a drive is full or an agent cannot listen. */
const pretend = (page: Page, code: (bridge: import("../../src/lib/bridge").Bridge) => void) =>
  page.evaluate(`import("/src/lib/bridge.ts").then((m) => { (${code.toString()})(m.bridge) })`)

test("a drawing that cannot be saved stays open", async ({ page }) => {
  await openFree(page)
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.4, 0.08))
  await expect(steps(page)).toContainText("2 / 2 手")
  await pretend(page, (b) => {
    const { write } = b
    Object.assign(window, { repair: () => Object.assign(b, { write }) })
    b.write = () => Promise.reject({ message: "空き容量がありません", detail: null })
  })
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "作品に戻る" }).click()
  await expect(steps(page)).toContainText("2 / 2 手")
  await page.evaluate(() => (window as unknown as { repair(): void }).repair())
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  await page.getByRole("button", { name: "新しい絵 を開く" }).click()
  await expect(steps(page)).toContainText("2 / 2 手")
})

test("wishes wait for an agent that cannot listen, even over a restart", async ({ page }) => {
  await openFree(page)
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.4, 0.08))
  await pretend(page, (b) => {
    const { startAgent } = b
    const prompts: string[] = []
    Object.assign(window, { prompts })
    b.sendAgent = async () => {}
    b.startAgent = (id, turn, on) => {
      prompts.push(turn.prompt)
      return startAgent(id, turn, on)
    }
  })
  const field = page.getByLabel("描き手への希望")
  await field.fill("この丸をりんごにして")
  await field.press("Enter")
  await expect(page.getByRole("button", { name: "止める", exact: true }).first()).toBeVisible()
  await field.fill("葉っぱもつけて")
  await field.press("Enter")
  await expect(page.getByText("1件の希望は、手もとの作業の区切りで伝わります")).toBeVisible()
  await page.getByRole("button", { name: "止める", exact: true }).first().click()
  await expect(page.getByText("1件の希望は、次に描くときに伝わります")).toBeVisible()
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  await page.getByRole("button", { name: "新しい絵 を開く" }).click()
  await page.getByRole("button", { name: "続きを描いてもらう" }).click()
  await expect(page.getByText(/件の希望は/)).toHaveCount(0)
  const prompts = await page.evaluate(() => (window as unknown as { prompts: string[] }).prompts)
  expect(prompts).toHaveLength(2)
  expect(prompts[1]).toContain("葉っぱもつけて")
})

/** Notes what is sent to agents, which can also be made to fail at first. */
async function overhear(page: Page, failures = 0) {
  await page.evaluate((n) => Object.assign(window, { prompts: [], failures: n }), failures)
  await pretend(page, (b) => {
    const { startAgent } = b
    const seen = window as unknown as { prompts: string[]; failures: number }
    b.startAgent = (id, turn, on) => {
      seen.prompts.push(turn.prompt)
      return seen.failures-- > 0 ? Promise.reject({ message: "描き手を起動できませんでした", detail: null }) : startAgent(id, turn, on)
    }
  })
  return () => page.evaluate(() => (window as unknown as { prompts: string[] }).prompts)
}

const halt = (page: Page) => page.getByRole("button", { name: "止める", exact: true }).first()
const project = (page: Page) => page.evaluate(`import("/src/studio/session.ts").then((m) => m.useStudio.getState().project)`) as Promise<import("../../src/lib/types").Project>

async function beginRoughs(page: Page) {
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await page.getByLabel("どんな絵にしますか？").fill("雨上がりの道で、水たまりをのぞき込む")
  await page.getByRole("button", { name: "ラフを3案つくる" }).click()
}

test("a request that never reached the agent is sent again", async ({ page }) => {
  await page.goto("/?pace=8")
  await expect(page.getByRole("button", { name: "新しい絵を描く" })).toBeVisible()
  const prompts = await overhear(page, 2)
  await beginRoughs(page)
  const field = page.getByLabel("描き手への希望")
  await expect(page.getByText("描き手を起動できませんでした")).toBeVisible()
  await page.getByRole("button", { name: "続きを描いてもらう" }).click()
  await expect(page.getByText("描き手を起動できませんでした")).toHaveCount(2)
  await field.fill("傘もほしい")
  await field.press("Enter")
  await expect(page.getByText("どの案で描きますか？")).toBeVisible({ timeout: 20000 })
  const [first, second, third] = await prompts()
  expect(second).toBe(first)
  expect(first).toContain("構図のラフを3案")
  expect(third).toContain(first)
  expect(third).toContain("傘もほしい")
  expect(await project(page)).toMatchObject({ phase: "roughs", waiting: true, task: null, queue: [] })
})

test("a new composition starts on a clean page, whatever was drawn before", async ({ page }) => {
  await openSample(page)
  await page.keyboard.press("p")
  await drag(page, [[0.4, 0.3], [0.6, 0.35]])
  await expect(steps(page)).toContainText("381 / 381 手")
  await page.getByRole("button", { name: "本ラフ", exact: true }).click()
  await page.evaluate(`import("/src/studio/session.ts").then((m) => { const s = m.useStudio; s.setState({ project: { ...s.getState().project, phase: "main", waiting: true } }) })`)
  await expect(page.getByRole("button", { name: "この構図で清書する" })).toBeVisible()
  // Pressed twice in a row, before the first one had any effect.
  await page.evaluate(`import("/src/studio/session.ts").then((m) => void Promise.all([m.approveMain(), m.approveMain()]))`)
  await expect(halt(page)).toBeVisible()
  await expect(page.getByText("この構図で進めてください")).toHaveCount(1)
  expect(await inside(page, (c) => c.handEvents().length)).toBe(0)
  await page.getByRole("button", { name: "版" }).click()
  await expect(page.getByText("描き直す前", { exact: true })).toHaveCount(1)
})

test("a message sent the moment a stage ends does not disturb it", async ({ page }) => {
  await page.goto("/?pace=8")
  await expect(page.getByRole("button", { name: "新しい絵を描く" })).toBeVisible()
  const prompts = await overhear(page)
  await beginRoughs(page)
  // Whoever writes exactly while the result is looked at finds the agent already gone.
  await page.evaluate(`Promise.all([import("/src/studio/session.ts"), import("/src/lib/bridge.ts")]).then(([m, { bridge }]) => new Promise((done) => {
    const { read } = bridge
    bridge.sendAgent = async () => {}
    bridge.read = async (project, path) => {
      if (path === "concept/roughs.json" && m.useStudio.getState().roughs.length === 3 && m.useStudio.getState().run) {
        bridge.read = read
        void m.say("傘もほしい")
        done()
      }
      return read(project, path)
    }
  }))`)
  await expect.poll(async () => (await prompts()).length, { timeout: 15000 }).toBe(2)
  await expect(page.getByText("どの案で描きますか？")).toBeVisible({ timeout: 20000 })
  expect((await prompts())[1]).toBe("傘もほしい")
  expect(await project(page)).toMatchObject({ phase: "roughs", waiting: true, task: null, queue: [] })
})

test("a correction survives when the tools could not be prepared", async ({ page }) => {
  await page.goto("/?pace=6&setup")
  await page.getByRole("button", { name: "湯気の向こう を開く" }).click()
  await expect(steps(page)).toContainText(/([\d,]+) \/ \1 手/, { timeout: 20000 })
  const prompts = await overhear(page)
  await pretend(page, (b) => {
    const { prepareEngine } = b
    b.prepareEngine = () => {
      b.prepareEngine = prepareEngine
      return Promise.reject({ message: "ネットの接続を確かめてください", detail: null })
    }
  })
  const field = page.getByLabel("描き手への希望")
  await field.fill("肩の影を消して")
  await field.press("Enter")
  await expect(page.getByText("ネットの接続を確かめてください")).toBeVisible()
  await page.getByRole("button", { name: "続きを描いてもらう" }).click()
  await expect.poll(async () => (await prompts()).length).toBe(1)
  expect((await prompts())[0]).toContain("肩の影を消して")
})

test("more words during an interrupted composition do not change the stage", async ({ page }) => {
  await page.goto("/?pace=1")
  await expect(page.getByRole("button", { name: "新しい絵を描く" })).toBeVisible()
  const prompts = await overhear(page)
  await beginRoughs(page)
  await expect(page.getByText("資料を見て、守る点をまとめました。")).toBeVisible()
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  await page.getByRole("button", { name: /^雨上がりの道で.* を開く$/ }).click()
  await expect(page.getByText("前回は途中で終わっています。")).toHaveCount(1)
  await page.getByRole("button", { name: "作品の一覧へ" }).click()
  await page.getByRole("button", { name: /^雨上がりの道で.* を開く$/ }).click()
  await expect(page.getByText("前回は途中で終わっています。")).toHaveCount(1)
  const field = page.getByLabel("描き手への希望")
  await field.fill("傘もほしい")
  await field.press("Enter")
  await expect(page.getByText("ラフを3案つくっています")).toBeVisible()
  const last = (await prompts()).at(-1)
  expect(last).toContain("前回は途中で止まりました")
  expect(last).toContain("傘もほしい")
  expect(last).not.toContain("canvas.png")
  expect(await project(page)).toMatchObject({ phase: "roughs", task: { job: "roughs" } })
})

test("a tool that remembers nothing gets the whole request every time", async ({ page }) => {
  await openSample(page)
  await page.evaluate(`import("/src/studio/session.ts").then((m) => m.changeProfile({ agent: "codex" }))`)
  const prompts = await overhear(page)
  const field = page.getByLabel("描き手への希望")
  await field.fill("肩の影を消して")
  await field.press("Enter")
  await halt(page).click()
  await expect(page.getByText("いったん止めました。")).toBeVisible()
  expect((await prompts())[0]).toMatch(/## 描きたい絵\n湯気の立つ[^]*## 直してほしいこと\n肩の影を消して/)
})

test("a wish the agent has not taken up is not lost by stopping", async ({ page }) => {
  await page.goto("/?pace=1")
  await expect(page.getByRole("button", { name: "新しい絵を描く" })).toBeVisible()
  const prompts = await overhear(page)
  await pretend(page, (b) => {
    b.sendAgent = async () => {}
  })
  await beginRoughs(page)
  await expect(page.getByText("資料を見て、守る点をまとめました。")).toBeVisible()
  const field = page.getByLabel("描き手への希望")
  await field.fill("傘もほしい")
  await field.press("Enter")
  await page.evaluate(`import("/src/studio/session.ts").then((m) => m.stop())`)
  await page.getByRole("button", { name: "続きを描いてもらう" }).click()
  await expect(page.getByText("ラフを3案つくっています")).toBeVisible()
  expect((await prompts()).at(-1)).toContain("傘もほしい")
  await expect.poll(async () => (await project(page)).queue).toEqual([])
})

test("the red pen of an interrupted drawing goes along when it continues", async ({ page }) => {
  await page.goto("/?pace=6&noted")
  await page.getByRole("button", { name: "湯気の向こう を開く" }).click()
  await expect(steps(page)).toContainText(/([\d,]+) \/ \1 手/, { timeout: 20000 })
  await page.evaluate(`import("/src/studio/session.ts").then((m) => { const s = m.useStudio; const p = s.getState().project; s.setState({ project: { ...p, phase: "draw", task: { job: "draw", since: 0, request: "前のお願い", open: null, begun: true } } }) })`)
  const prompts = await overhear(page)
  await page.getByRole("button", { name: "伝える", exact: true }).click()
  await expect(halt(page)).toBeVisible()
  const [prompt] = await prompts()
  expect(prompt).toContain("前回は途中で止まりました")
  expect(prompt).toMatch(/## 赤ペンの指示\n1\. 目を大きく/)
  expect((await project(page)).notes.every((n) => n.sent)).toBe(true)
})

test("the first words on an empty page begin a new composition", async ({ page }) => {
  await openFree(page)
  const prompts = await overhear(page)
  const field = page.getByLabel("描き手への希望")
  await field.fill("窓辺で猫をなでている")
  await field.press("Enter")
  await expect(page.getByText("ラフを3案つくっています")).toBeVisible()
  expect((await prompts())[0]).toMatch(/## 描きたい絵\n窓辺で猫をなでている[^]*構図のラフを3案/)
  await expect(page.getByLabel("作品名")).toHaveValue("窓辺で猫をなでている")
})

test("going back to a version waits until the present one is kept", async ({ page }) => {
  await openSample(page)
  const keep = (label: string) => page.evaluate(`import("/src/studio/session.ts").then((m) => m.snapshot("${label}", true))`)
  expect(await keep("はじめ")).toBe(true)
  await page.keyboard.press("p")
  await drag(page, [[0.4, 0.3], [0.6, 0.35]])
  await expect(steps(page)).toContainText("381 / 381 手")
  await pretend(page, (b) => {
    const { write } = b
    b.write = (project, path, content) => (path.includes("/versions/") ? Promise.reject({ message: "空き容量がありません", detail: null }) : write(project, path, content))
  })
  await page.getByRole("button", { name: "版" }).click()
  await page.getByRole("button", { name: "戻す", exact: true }).click()
  await page.getByRole("button", { name: "この状態に戻す" }).click()
  await expect(page.getByText("版を残せませんでした")).toBeVisible()
  await expect(steps(page)).toContainText("381 / 381 手")
})

test("a slow drive never brings back an older state", async ({ page }) => {
  await openSample(page)
  await pretend(page, (b) => {
    const { write } = b
    const waits = [500, 0]
    b.write = async (project, path, content) => {
      if (path === ".studio/project.json") await new Promise((r) => setTimeout(r, waits.shift() ?? 0))
      await write(project, path, content)
    }
  })
  const title = await page.evaluate(`Promise.all([import("/src/studio/session.ts"), import("/src/lib/bridge.ts")]).then(async ([m, { bridge }]) => {
    m.rename("前の名前")
    const first = m.flush()
    m.rename("新しい名前")
    await Promise.all([first, m.flush()])
    const file = await bridge.read(m.useStudio.getState().path, ".studio/project.json")
    return JSON.parse(new TextDecoder().decode(file)).title
  })`)
  expect(title).toBe("新しい名前")
})

test("the red pen shows the picture in full strength", async ({ page }) => {
  await openSample(page)
  const same = await inside(page, async (c) => {
    const stage = c.currentStage()
    const read = () => stage?.capture({ x: 0, y: 0, width: 1200, height: 1600 }, 300)
    const draw = () => new Promise(requestAnimationFrame).then(() => new Promise(requestAnimationFrame))
    const before = read()
    stage?.setSpotlight([c.useCanvas.getState().rows[0].name])
    await draw()
    const during = read()
    return Boolean(before?.length) && String(before) === String(during)
  })
  expect(same).toBe(true)
})

test("a new name and a deletion show at once, also in a long drawing", async ({ page }) => {
  await openSample(page)
  await page.keyboard.press("p")
  await page.getByRole("button", { name: "新しいレイヤー" }).click()
  await drag(page, [[0.4, 0.3], [0.6, 0.35]])
  await expect(steps(page)).toContainText("381 / 381 手")
  const look = () => inside(page, (c) => {
    const events = c.currentStage()?.renderer?.events ?? []
    const names = events.filter((e) => e.hand_id).map((e) => ("layer" in e ? e.layer : ""))
    const area = { x: 0, y: 0, width: 1200, height: 1600 }
    return { names, picture: String(c.currentStage()?.capture(area, 200)).length }
  })
  const before = await look()
  const names = await inside(page, (c) => {
    c.renameLayer("レイヤー 1", "ハイライト")
    return (c.currentStage()?.renderer?.events ?? []).filter((e) => e.hand_id).map((e) => ("layer" in e ? e.layer : ""))
  })
  expect(names).toEqual(["ハイライト", "ハイライト"])
  await expect(page.getByRole("button", { name: "ハイライト", exact: true })).toBeVisible()
  expect((await look()).picture).toBe(before.picture)
  expect(await inOrder(page)).toBe(true)
  const left = await inside(page, (c) => {
    c.deleteLayer("ハイライト")
    return c.currentStage()?.length
  })
  expect(left).toBe(379)
  expect(await inOrder(page)).toBe(true)
})

test("deleting a layer leaves the others in their places", async ({ page }) => {
  await openFree(page)
  const names = await inside(page, async (c) => {
    const rows = () => new Promise<string[]>((r) => setTimeout(() => r(c.useCanvas.getState().rows.map((x) => x.name)), 250))
    c.addLayer()
    c.addLayer()
    c.addLayer()
    await rows()
    c.moveLayer("レイヤー 1", "レイヤー 3")
    await rows()
    c.deleteLayer("レイヤー 3")
    c.addLayer()
    return rows()
  })
  expect(names.slice(0, 2)).toEqual(["レイヤー 2", "レイヤー 1"])
})

test("the longest dialog can be used in the smallest window", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 })
  await openSample(page)
  await page.getByRole("button", { name: "書き出す" }).click()
  const dialog = page.getByRole("dialog")
  for (const kind of ["PSD", "動画", "JSON"]) await dialog.locator("label", { hasText: kind }).getByRole("checkbox").click()
  await dialog.getByRole("button", { name: "書き出す" }).click()
  await dialog.getByRole("button", { name: "もう一度書き出す" }).click({ timeout: 20000, trial: true })
  const box = await dialog.boundingBox()
  expect(box?.y).toBeGreaterThanOrEqual(0)
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(600)
})

test("nothing interrupts an export unasked", async ({ page }) => {
  await openSample(page)
  await pretend(page, (b) => {
    const seen = { cancelled: 0, quit: 0 }
    Object.assign(window, { seen })
    b.runEngine = () => new Promise(() => {})
    b.cancelEngine = async () => void seen.cancelled++
    b.quit = async () => void seen.quit++
  })
  const seen = () => page.evaluate(() => (window as unknown as { seen: { cancelled: number; quit: number } }).seen)
  await page.keyboard.press("Control+e")
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "書き出す" }).click()
  await expect(dialog.getByText("絵を書き出しています")).toBeVisible()
  await page.keyboard.press("Control+Shift+h")
  await page.keyboard.press("Control+n")
  await expect(dialog.getByText("絵を書き出しています")).toBeVisible()
  const question = page.getByRole("alertdialog")
  await page.keyboard.press("Control+q")
  await expect(question).toContainText("書き出しの途中です")
  await question.getByRole("button", { name: "書き出しを続ける" }).click()
  await expect(question).toHaveCount(0)
  await expect(dialog.getByText("絵を書き出しています")).toBeVisible()
  expect(await seen()).toEqual({ cancelled: 0, quit: 0 })
  await page.keyboard.press("Control+q")
  await question.getByRole("button", { name: "やめて終了" }).click()
  await expect.poll(async () => (await seen()).quit).toBe(1)
})

test("another program or key is not stopped by the usual check", async ({ page }) => {
  await page.goto("/?bare&login=no")
  await expect(page.getByRole("button", { name: "新しい絵を描く" })).toBeVisible()
  const found = await page.evaluate(`import("/src/state/app.ts").then(({ obstacle, useApp }) => {
    const { settings } = useApp.getState()
    const [claude] = settings.agents
    useApp.setState({ settings: { ...settings, agents: [claude, { ...claude, id: "own", command: "/opt/claude/bin/claude" }, { ...claude, id: "keyed", env: { ANTHROPIC_API_KEY: "x" } }] } })
    const tool = (found, ready) => ({ found, path: null, version: null, ready })
    const none = { claude: tool(false, false), codex: tool(true, true), engine: true }
    const out = { ...none, claude: tool(true, false) }
    return ["claude-opus", "own", "keyed"].map((id) => [obstacle(id, null, none)?.reason ?? null, obstacle(id, null, out)?.reason ?? null])
  })`)
  expect(found).toEqual([["missing", "login"], [null, null], ["missing", null]])
})

test("an export can be given up while the engine is prepared", async ({ page }) => {
  await page.goto("/?setup")
  await page.getByRole("button", { name: "湯気の向こう を開く" }).click()
  await expect(steps(page)).toContainText(/([\d,]+) \/ \1 手/, { timeout: 20000 })
  await page.getByRole("button", { name: "書き出す" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "書き出す" }).click()
  await expect(dialog.getByText("Python を用意しています")).toBeVisible()
  await dialog.getByRole("button", { name: "中止" }).click()
  await expect(dialog.getByRole("button", { name: "書き出す" })).toBeEnabled()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
})

test("an own sketch is placed on the page when trying again", async ({ page }) => {
  await page.goto("/?pace=6")
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await page.getByRole("button", { name: /選ぶ、ここへドラッグ/ }).click()
  await page.getByLabel(/の使い方$/).click()
  await page.getByRole("option", { name: /下描き|ラフ/ }).click()
  await pretend(page, (b) => {
    const { runEngine } = b
    const calls: string[][] = []
    Object.assign(window, { calls })
    b.runEngine = (id, project, args, on) => {
      calls.push(args)
      return calls.length === 1 ? Promise.reject({ message: "ネットの接続を確かめてください", detail: null }) : runEngine(id, project, args, on)
    }
  })
  await page.getByRole("button", { name: "このラフを清書する" }).click()
  await page.getByRole("button", { name: "続きを描いてもらう" }).click()
  await expect(page.getByRole("button", { name: "止める", exact: true }).first()).toBeVisible()
  const calls = await page.evaluate(() => (window as unknown as { calls: string[][] }).calls)
  expect(calls.map((c) => c[0])).toEqual(["fit", "fit"])
})

test("the last thing typed in the settings is kept, and saved once", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("button", { name: "設定" })).toBeVisible()
  await pretend(page, (b) => {
    const saved: unknown[] = []
    Object.assign(window, { saved })
    b.saveSettings = async (value) => void saved.push(value)
  })
  const saved = () => page.evaluate(() => (window as unknown as { saved: { agents: { name: string }[] }[] }).saved)
  await page.getByRole("button", { name: "設定" }).click()
  await page.getByRole("tab", { name: "描き手" }).click()
  await page.getByLabel(/^環境変数/).fill("HALF")
  await page.waitForTimeout(2200)
  expect((await saved()).length).toBeLessThanOrEqual(1)
  await page.getByLabel("名前", { exact: true }).fill("すぐ閉じる名前")
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect((await saved()).at(-1)?.agents[0].name).toBe("すぐ閉じる名前")
  await page.getByRole("button", { name: "設定" }).click()
  await page.getByRole("tab", { name: "描き手" }).click()
  await page.getByRole("button", { name: "外す" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "やめる" }).click()
  await expect(page.getByRole("button", { name: /すぐ閉じる名前/ })).toBeVisible()
})

test("one of the two tools is enough to begin", async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 680 })
  for (const [without, explained, around, hint] of [
    ["codex", "Codex がこのパソコンに見つかりません。", "画像生成を使わない", "描き手が自分の手でラフを3案描きます。"],
    ["claude", "Claude がこのパソコンに見つかりません。", "Codex に描いてもらう", "まずラフを3案つくります。"],
  ]) {
    await page.goto(`/?without=${without}`)
    await page.getByRole("button", { name: "新しい絵を描く" }).click()
    await expect(page.getByText(explained)).toBeVisible()
    await expect(page.getByRole("button", { name: "ラフを3案つくる" })).toBeDisabled()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    await page.getByRole("button", { name: around }).click()
    await expect(page.getByText(hint)).toBeVisible()
    await expect(page.getByRole("button", { name: "ラフを3案つくる" })).toBeEnabled()
  }
})

test("quitting never gives up unsaved work without a word", async ({ page }) => {
  await openFree(page)
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.4, 0.08))
  await expect(steps(page)).toContainText("2 / 2 手")
  await pretend(page, (b) => {
    const { write } = b
    const seen = { quit: 0, go: () => {} }
    Object.assign(window, { seen })
    const ready = new Promise<void>((r) => {
      seen.go = r
    })
    b.write = async (...args) => {
      await ready
      await write(...args)
    }
    b.quit = async () => void seen.quit++
  })
  const quits = () => page.evaluate(() => (window as unknown as { seen: { quit: number } }).seen.quit)
  await page.keyboard.press("Control+q")
  await expect(page.getByText("作品を保存しています")).toBeVisible()
  const question = page.getByRole("alertdialog")
  await expect(question).toContainText("作品をまだ保存できていません", { timeout: 6000 })
  expect(await quits()).toBe(0)
  await question.getByRole("button", { name: "作品に戻る" }).click()
  await page.evaluate(() => (window as unknown as { seen: { go(): void } }).seen.go())
  await expect(page.getByText("作品を保存しています")).toHaveCount(0)
  await expect(question).toHaveCount(0)
  await drag(page, circle(0.5, 0.6, 0.08))
  await expect(steps(page)).toContainText("3 / 3 手")
  expect(await quits()).toBe(0)
  await page.keyboard.press("Control+q")
  await expect.poll(quits).toBe(1)
})

test("a missing login is explained before starting", async ({ page }) => {
  await page.goto("/?login=no")
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await expect(page.getByText("Claude にログインすると始められます。")).toBeVisible()
  await expect(page.getByRole("button", { name: "ラフを3案つくる" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "白紙から自分で描く" })).toBeEnabled()
})

const newer = (page: Page) => page.getByRole("button", { name: "新しいバージョン", exact: true })

async function openGeneral(page: Page) {
  await page.getByRole("button", { name: "設定", exact: true }).click()
  await page.getByRole("tab", { name: "そのほか" }).click()
}

test("a newer version waits for the person, and the drawing is saved before it comes", async ({ page }) => {
  await page.goto("/?update&pace=6")
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await page.getByRole("button", { name: "白紙から自分で描く" }).click()
  await expect(page.getByText("まだ描かれていません")).toBeVisible()
  await pretend(page, (b) => {
    const seen = { saved: 0, quit: 0 }
    Object.assign(window, { seen })
    const { write } = b
    b.write = async (project, path, content) => {
      if (path === ".studio/hand.json") seen.saved = JSON.parse(String(content)).events.length
      await write(project, path, content)
    }
    b.quit = async () => void seen.quit++
  })
  const seen = () => page.evaluate(() => (window as unknown as { seen: { saved: number; quit: number } }).seen)
  await expect(newer(page)).toBeVisible()
  await newer(page).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "あとで" }).click()
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.4, 0.08))
  await expect(steps(page)).toContainText("2 / 2 手")
  await newer(page).click()
  await page.getByRole("button", { name: "更新して開き直す" }).click()
  await expect(page.getByText("新しいバージョンにしています")).toBeVisible()
  // Nothing can begin that would be cut off, and the app must not end when only half of it may be new.
  await page.keyboard.press("Control+n")
  await page.keyboard.press("Control+q")
  await page.waitForTimeout(300)
  await expect(page.getByLabel("どんな絵にしますか？")).toHaveCount(0)
  expect(await seen()).toEqual({ saved: 2, quit: 0 })
})

test("closing the window while the drawing is saved for a newer version does not end the app", async ({ page }) => {
  await page.goto("/?update&pace=8")
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await page.getByRole("button", { name: "白紙から自分で描く" }).click()
  await expect(page.getByText("まだ描かれていません")).toBeVisible()
  await expect(newer(page)).toBeVisible()
  await page.keyboard.press("p")
  await drag(page, circle(0.5, 0.4, 0.08))
  await pretend(page, (b) => {
    const { write } = b
    const seen = { quit: 0 }
    Object.assign(window, { seen })
    const slow = new Promise((r) => setTimeout(r, 5500))
    b.write = async (...args) => {
      await slow
      await write(...args)
    }
    b.quit = async () => void seen.quit++
  })
  await newer(page).click()
  await page.getByRole("button", { name: "更新して開き直す" }).click()
  await expect(page.getByText("作品を保存しています")).toBeVisible()
  await page.keyboard.press("Control+q")
  await expect(page.getByText("作品をまだ保存できていません")).toBeVisible({ timeout: 6000 })
  // The drive has managed it after all.
  await expect(page.getByText("新しいバージョンにしています")).toBeVisible({ timeout: 6000 })
  await expect(page.getByText("作品をまだ保存できていません")).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { seen: { quit: number } }).seen.quit)).toBe(0)
})

test("an offer gives way to a better one, and goes when it is withdrawn", async ({ page }) => {
  await page.goto("/?update&pace=8")
  await expect(newer(page)).toBeVisible()
  const look = (answer: string) =>
    page.evaluate(`Promise.all([import("/src/state/update.ts"), import("/src/lib/bridge.ts")]).then(([m, { bridge }]) => {
      bridge.fetchUpdate = async () => ${answer}
      return m.lookForUpdate()
    })`)
  await look(`{ throw { message: "つながりません", detail: null } }`)
  await expect(newer(page)).toBeVisible()
  await look(`"9.0.1"`)
  await newer(page).click()
  await expect(page.getByRole("alertdialog")).toContainText("バージョン 9.0.1 に更新できます")
  await page.getByRole("button", { name: "あとで" }).click()
  await look("null")
  await expect(newer(page)).toHaveCount(0)
})

test("words for a new drawing are not lost without notice", async ({ page }) => {
  await page.goto("/?update&pace=8")
  await page.getByRole("button", { name: "新しい絵を描く" }).click()
  await newer(page).click()
  const question = page.getByRole("alertdialog")
  await expect(question).not.toContainText("書きかけた内容")
  await question.getByRole("button", { name: "あとで" }).click()
  await page.getByLabel("どんな絵にしますか？").fill("雨上がりの道")
  await newer(page).click()
  await expect(question).toContainText("「新しい絵」に書きかけた内容は消えます。")
})

test("a newer version does not stop the artist unasked, and the work can go on afterwards", async ({ page }) => {
  await page.goto("/?update=broken&pace=1")
  await expect(newer(page)).toBeVisible()
  await beginRoughs(page)
  await expect(halt(page)).toBeVisible()
  await newer(page).click()
  const question = page.getByRole("alertdialog")
  await expect(question).toContainText("描き手がまだ描いています")
  await question.getByRole("button", { name: "あとで" }).click()
  await expect(halt(page)).toBeVisible()
  await newer(page).click()
  await question.getByRole("button", { name: "止めて更新" }).click()
  await expect(page.getByText("更新できませんでした")).toBeVisible()
  await expect(page.getByText("新しいバージョンにしています")).toHaveCount(0)
  await expect(newer(page)).toBeVisible()
  await page.getByRole("button", { name: /^雨上がりの道で.* を開く$/ }).click()
  await page.getByRole("button", { name: "続きを描いてもらう" }).click()
  await expect(halt(page)).toBeVisible()
})

test("without a connection only those who ask for a newer version hear about it", async ({ page }) => {
  await page.goto("/?offline&pace=6")
  await expect(page.getByRole("button", { name: "新しい絵を描く" })).toBeVisible()
  await page.waitForTimeout(500)
  await expect(page.getByText("確かめられませんでした")).toHaveCount(0)
  await openGeneral(page)
  await expect(page.getByRole("status").filter({ hasText: "新しいバージョンがあるか確かめられませんでした" })).toBeVisible()
  await pretend(page, (b) => {
    b.fetchUpdate = async () => null
  })
  await page.getByRole("button", { name: "確かめる", exact: true }).click()
  await expect(page.getByText(/^最新のバージョンです/)).toBeVisible()
})

test("nobody looks for newer versions when the person does not want it", async ({ page }) => {
  await page.goto("/?pace=6")
  await openGeneral(page)
  await expect(page.getByText(/^最新のバージョンです/)).toBeVisible()
  await pretend(page, (b) => {
    Object.assign(window, { looks: 0 })
    b.fetchUpdate = async () => {
      ;(window as unknown as { looks: number }).looks++
      return null
    }
  })
  const start = () => page.evaluate(`import("/src/state/update.ts").then((m) => m.watchForUpdates())`)
  const looks = () => page.evaluate(() => (window as unknown as { looks: number }).looks)
  const automatic = page.getByRole("switch", { name: "新しいバージョンを自動でダウンロードする" })
  await automatic.click()
  await expect(automatic).not.toBeChecked()
  await start()
  expect(await looks()).toBe(0)
  await automatic.click()
  await expect.poll(looks).toBe(1)
})

test("a new version introduces itself once", async ({ page }) => {
  await page.goto("/")
  const greeting = page.getByText(/^バージョン .* になりました$/)
  await expect(page.getByRole("button", { name: "新しい絵を描く" })).toBeVisible()
  await expect.poll(() => page.evaluate(() => localStorage.getItem("version"))).not.toBeNull()
  await expect(greeting).toHaveCount(0)
  await page.evaluate(() => localStorage.setItem("version", "0.0.1"))
  await page.reload()
  await expect(greeting).toBeVisible()
  await page.reload()
  await expect(page.getByRole("button", { name: "新しい絵を描く" })).toBeVisible()
  await page.waitForTimeout(500)
  await expect(greeting).toHaveCount(0)
})
