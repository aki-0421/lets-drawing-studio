// Uses the real app like someone on the first day: opens the sample, draws a line,
// exports the picture, and asks Claude for roughs. The drawing engine is downloaded
// on the way. Claude Code has to be there, but needs no account.
//
//   node tests/desktop/first-day.mjs <app built with the `drive` feature> [folder for pictures of the screen]

import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { check, pageOf, sleep, wait as waitFor } from "./drive.mjs"
import { screenshot } from "./screenshot.mjs"
import { standIn } from "./stand-in.mjs"

const [program, pictures] = process.argv.slice(2)
const folder = mkdtempSync(path.join(tmpdir(), "lets-drawing-"))
const library = path.join(folder, "わたしの絵")
const data = path.join(folder, "data")
mkdirSync(data)

const TITLES = ["窓辺のひだまり", "ひざの上の昼寝", "しっぽのあいさつ"]
// The way of the picture leads through a file outside of the artwork.
const elsewhere = path.join(folder, "よその絵.png")
const claude = await standIn([
  `drawing fit "${path.resolve("samples/demo/A.png")}" -o "${elsewhere}" --size 600 800`,
  ...TITLES.flatMap((title, i) => {
    const file = `concept/${"ABC"[i]}.png`
    return [`drawing fit "${elsewhere}" -o ${file} --size 600 800`, `drawing rough ${"ABC"[i]} ${file} --title "${title}" --note "見本から"`]
  }),
].join("; "))
const env = {
  ANTHROPIC_BASE_URL: claude.url, ANTHROPIC_API_KEY: "none", CLAUDE_CONFIG_DIR: path.join(folder, "claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  // Next to Git Bash it is only there for people who signed in.
  CLAUDE_CODE_USE_POWERSHELL_TOOL: "1",
}
writeFileSync(path.join(data, "settings.json"), JSON.stringify({
  library, agent: "claude", agents: [{ id: "claude", name: "Claude", kind: "claude", env }], image: "none", images: [{ id: "none", name: "使わない", kind: "none" }],
}))

const app = spawn(path.resolve(program), { stdio: "inherit", env: { ...process.env, LETS_DRAWING_DRIVE: folder, LETS_DRAWING_DATA: data } })
const page = pageOf(folder, app)
const wait = (what, minutes, look) => waitFor(what, minutes, look, () => page("return text()"))

async function firstDay() {
  await page(`await press("はじめる")`)
  await page(`await press("見本を開く")`)
  await wait("the sample", 4, () => page(`const s = steps(); return s && s[0] === s[1]`))
  const before = await page("return steps()[1]")
  check(`the sample has ${before} steps`, Number(before) > 300)

  await page(`
    dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", bubbles: true }))
    await sleep(300)
    const canvas = document.querySelector("[aria-label=キャンバス]")
    const box = canvas.getBoundingClientRect()
    canvas.setPointerCapture = () => {}
    const at = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, pressure: 0.5,
      button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1,
      clientX: box.x + x * box.width, clientY: box.y + y * box.height,
    }))
    at("pointerdown", 0.4, 0.2)
    for (let i = 1; i <= 20; i++) { at("pointermove", 0.4 + i / 100, 0.2 + Math.sin(i / 3) / 40); await sleep(16) }
    at("pointerup", 0.6, 0.2)`)
  const after = await wait("the line", 0.5, () => page(`return steps()[1] !== "${before}" && steps()[1]`))
  check(`a line by hand is step ${after}`, Number(after) > Number(before))
  if (pictures) screenshot(path.join(pictures, "first-day-drawing.png"))

  await page(`
    await press("書き出す")
    const row = await until("the choice of PSD", () => [...document.querySelectorAll("label")].find((e) => e.textContent.includes("PSD")))
    row.querySelector("[role=checkbox]").click()
    await sleep(300)
    await press("書き出す")`)
  await wait("the export", 15, async () => {
    const problem = await page(`return document.querySelector("[role=alert]")?.innerText`)
    if (problem) throw new Error(problem)
    return page(`return !!document.querySelector("[aria-label=書き出したファイル]")`)
  })
  if (pictures) screenshot(path.join(pictures, "first-day-export.png"))
  const [work] = readdirSync(library)
  const files = readdirSync(path.join(library, work, "export")).map((name) => path.join(library, work, "export", name))
  const png = readFileSync(files.find((f) => f.endsWith(".png")))
  check("the picture has its full size", png.readUInt32BE(16) === 1500 && png.readUInt32BE(20) === 2000 && png.length > 100_000)
  const psd = readFileSync(files.find((f) => f.endsWith(".psd")))
  check("the layers are in a PSD", psd.subarray(0, 4).toString() === "8BPS" && psd.length > 500_000)

  await page(`
    document.querySelector("[role=dialog] [data-slot=dialog-close]")?.click()
    await sleep(500)
    await press("作品の一覧へ")
    await press("新しい絵を描く")
    await press("窓辺に座って、猫をなでている")
    await press("ラフを3案つくる")`)
  const board = await wait("the roughs", 3, () => page(`return /どの案で描きますか|続きを描いてもらう/.test(text()) && text()`))
  if (pictures) screenshot(path.join(pictures, "first-day-roughs.png"))
  check("Claude offers three roughs", TITLES.every((title) => board.includes(title)) && existsSync(elsewhere))
}

try {
  await firstDay()
} catch (error) {
  console.error(error)
  console.error(`Claude Code answered: ${claude.answers.at(-1) ?? "nothing"}`)
  if (pictures) screenshot(path.join(pictures, "first-day-failed.png"))
  process.exitCode = 1
} finally {
  app.kill()
  await sleep(2000)
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 })
}
