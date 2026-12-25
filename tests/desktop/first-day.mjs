// Uses the real app like someone on the first day: opens the sample, draws a line,
// and exports the picture. The drawing engine is downloaded on the way.
//
//   node tests/desktop/first-day.mjs <app built with the `drive` feature> [folder for pictures of the screen]

import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { screenshot } from "./screenshot.mjs"

const [program, pictures] = process.argv.slice(2)
const folder = mkdtempSync(path.join(tmpdir(), "lets-drawing-"))
const library = path.join(folder, "わたしの絵")
const data = path.join(folder, "data")
mkdirSync(data)
writeFileSync(path.join(data, "settings.json"), JSON.stringify({ library }))

const app = spawn(path.resolve(program), { stdio: "inherit", env: { ...process.env, LETS_DRAWING_DRIVE: folder, LETS_DRAWING_DATA: data } })
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// Runs in the page in front of every piece of code.
const HELPERS = String.raw`
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const text = () => document.body.innerText
const until = async (what, look) => {
  for (const end = Date.now() + 40000; Date.now() < end; await sleep(100)) {
    const found = look()
    if (found) return found
  }
  throw new Error(what + " did not appear in:\n" + text().slice(0, 1500))
}
const press = async (name) => {
  const match = (e) => !e.disabled && (e.getAttribute("aria-label") ?? e.textContent).trim() === name
  const button = await until("button " + name, () => [...document.querySelectorAll("button")].findLast(match))
  button.click()
  await sleep(300)
}
const steps = () => text().match(/([\d,]+) \/ ([\d,]+) 手/)?.slice(1)
`

async function page(code) {
  const [question, answer] = ["in.js", "out.json"].map((name) => path.join(folder, name))
  writeFileSync(`${question}.new`, `${HELPERS}\n${code}`)
  renameSync(`${question}.new`, question)
  for (const end = Date.now() + 90_000; Date.now() < end; await sleep(100)) {
    if (app.exitCode !== null) throw new Error(`the app ended with ${app.exitCode}`)
    if (!existsSync(answer)) continue
    const { value, error } = JSON.parse(readFileSync(answer, "utf8"))
    rmSync(answer)
    if (error) throw new Error(error)
    return value
  }
  throw new Error(`the page did not answer: ${code}`)
}

async function wait(what, minutes, look) {
  for (const end = Date.now() + minutes * 60_000; Date.now() < end; await sleep(1000)) {
    const found = await look()
    if (found) return found
  }
  throw new Error(`${what} took longer than ${minutes} minutes:\n${await page("return text()")}`)
}

function check(what, holds) {
  if (!holds) throw new Error(`not as expected: ${what}`)
  console.log(`✓ ${what}`)
}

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
}

try {
  await firstDay()
} catch (error) {
  console.error(error)
  if (pictures) screenshot(path.join(pictures, "first-day-failed.png"))
  process.exitCode = 1
} finally {
  app.kill()
  await sleep(2000)
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 })
}
