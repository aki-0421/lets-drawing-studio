// Operates the window of an app that was built with the `drive` feature.

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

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
const find = (name) => {
  const match = (e) => !e.disabled && (e.getAttribute("aria-label") ?? e.textContent).trim() === name
  return until("button " + name, () => [...document.querySelectorAll("button")].findLast(match))
}
const press = async (name) => {
  (await find(name)).click()
  await sleep(300)
}
const steps = () => text().match(/([\d,]+) \/ ([\d,]+) 手/)?.slice(1)
`

/** Runs code in the page of the app that looks into the folder, and returns what the code returns. */
export function pageOf(folder, app) {
  return async (code, seconds = 90) => {
    const [question, answer] = ["in.js", "out.json"].map((name) => path.join(folder, name))
    rmSync(answer, { force: true })
    writeFileSync(`${question}.new`, `${HELPERS}\n${code}`)
    renameSync(`${question}.new`, question)
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) {
      if (app?.exitCode != null) throw new Error(`the app ended with ${app.exitCode}`)
      if (!existsSync(answer)) continue
      const { value, error } = JSON.parse(readFileSync(answer, "utf8"))
      rmSync(answer)
      if (error) throw new Error(error)
      return value
    }
    throw new Error(`the page did not answer: ${code}`)
  }
}

/** Looks again and again until there is something to see. */
export async function wait(what, minutes, look, problem) {
  for (const end = Date.now() + minutes * 60_000; Date.now() < end; await sleep(1000)) {
    const found = await look()
    if (found) return found
  }
  throw new Error(`${what} took longer than ${minutes} minutes:\n${await problem()}`)
}

export function check(what, holds) {
  if (!holds) throw new Error(`not as expected: ${what}`)
  console.log(`✓ ${what}`)
}
