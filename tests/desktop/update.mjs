// Lets the real app replace itself with a newer version. Both are built here with a key of
// their own, and this computer plays the download page. Except on a Mac, it changes the
// computer it runs on: it is meant for the checks on GitHub.
//
//   pnpm build && node tests/desktop/update.mjs [folder for pictures of the screen]

import { execFileSync, spawn } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { cli, publish } from "../../scripts/latest.mjs"
import { check, pageOf, sleep, wait } from "./drive.mjs"
import { screenshot } from "./screenshot.mjs"

const [pictures] = process.argv.slice(2)
const [OLD, NEW] = ["0.0.1", "99.0.0"]
const NAME = "Lets Drawing Studio"
// The updater of Tauri refuses to work behind a link, which the usual folder is on a Mac.
const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "lets-drawing-")))
const offer = path.join(folder, "offer")
mkdirSync(offer)

const run = (command, ...args) => execFileSync(command, args, { stdio: "inherit" })
const tauri = (...args) => run(process.execPath, cli, ...args)

const server = createServer((request, response) => {
  const file = path.join(offer, path.basename(request.url))
  if (existsSync(file)) response.end(readFileSync(file))
  else response.writeHead(404).end()
})
await new Promise((ready) => server.listen(41_873, "127.0.0.1", ready))
const address = `http://127.0.0.1:${server.address().port}`

execFileSync(process.execPath, [cli, "signer", "generate", "--ci", "-w", path.join(folder, "key")], { stdio: "ignore" })
const [key, pubkey] = ["key", "key.pub"].map((name) => readFileSync(path.join(folder, name), "utf8"))
Object.assign(process.env, { TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" })

/** Builds the packages of a version. Returns how to find the one of a kind, until the next ones are built. */
function build(version, ...kinds) {
  const out = path.resolve("src-tauri/target/debug/bundle")
  rmSync(out, { recursive: true, force: true })
  const config = {
    version, identifier: "dev.letsdrawing.studio.update", build: { beforeBuildCommand: "" },
    plugins: { updater: { pubkey, endpoints: [`${address}/latest.json`] } },
  }
  tauri("build", "--debug", "--features", "drive", "--bundles", kinds.join(), "--config", JSON.stringify(config))
  return (place, end) => path.join(out, place, readdirSync(path.join(out, place)).find((name) => name.endsWith(end)))
}

/** The environment of the app on Linux. */
const surroundings = () => readFileSync(`/proc/${execFileSync("pgrep", ["-n", "lets-drawing"], { encoding: "utf8" }).trim()}/environ`, "utf8")

/** Starts the old version, lets it change to the new one, and looks at what is there afterwards. */
async function update(name, target, start) {
  const place = path.join(folder, name)
  const library = path.join(place, "わたしの絵")
  mkdirSync(path.join(place, "data"), { recursive: true })
  writeFileSync(path.join(place, "data/settings.json"), JSON.stringify({ library, welcomed: true }))
  publish({ folder: offer, address, version: NEW, pubkey, targets: [target] })
  const file = path.join(offer, path.basename(JSON.parse(readFileSync(path.join(offer, "latest.json"), "utf8")).platforms[target].url))
  const whole = readFileSync(file)
  writeFileSync(file, Buffer.concat([whole, Buffer.from("x")]))

  const app = start({ ...process.env, LETS_DRAWING_DRIVE: place, LETS_DRAWING_DATA: path.join(place, "data") })
  const page = pageOf(place, app)
  const picture = (step) => pictures && screenshot(path.join(pictures, `update-${name}-${step}.png`))
  const version = `return window.__TAURI_INTERNALS__.invoke("plugin:app|version")`
  try {
    check(`${name}: version ${OLD} is running`, (await page(version)) === OLD)
    const unpacked = name === "appimage" && surroundings().match(/APPDIR=([^\0]+)/)[1]
    await page(`
      await press("設定")
      const tab = [...document.querySelectorAll("[role=tab]")].find((e) => e.textContent.trim() === "そのほか")
      tab.click()
      await until("the refusal", () => text().includes("本物か確かめられなかった"))`)
    check(`${name}: a package that somebody has changed is refused`, true)
    writeFileSync(file, whole)
    await page(`
      await press("確かめる")
      await until("the offer", () => text().includes("バージョン ${NEW} に更新できます"))
      document.querySelector("[role=dialog] [data-slot=dialog-close]").click()
      await sleep(500)
      await press("新しい絵を描く")
      await press("白紙から自分で描く")
      await until("the artwork", () => document.querySelector("[aria-label=作品名]"))`)
    picture("offered")
    // The answer has to leave the app before it ends. The last change comes so late that
    // nothing but the update can save it. It is no line, because not every server can draw.
    await page(`
      await press("新しいバージョン")
      const button = await find("更新して開き直す")
      const title = document.querySelector("[aria-label=作品名]")
      setTimeout(() => {
        title.value = "最後の変更"
        title.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
        button.click()
      }, 500)`)

    const fresh = pageOf(place)
    const renewed = () => fresh(version, 10).then((found) => found === NEW, () => false)
    check(`${name}: version ${NEW} is running`, await wait(`${name}: the new version`, 3, renewed, () => "the old one is still there, or none"))
    if (unpacked) check(`${name}: nothing leads to the files of version ${OLD}`, !surroundings().includes(unpacked))
    await sleep(3000)
    picture("done")
    const [work] = readdirSync(library)
    const { title } = JSON.parse(readFileSync(path.join(library, work, ".studio/project.json"), "utf8"))
    check(`${name}: a change made just before is still there`, title === "最後の変更")
    await fresh(`setTimeout(() => window.__TAURI_INTERNALS__.invoke("plugin:window|destroy", { label: "main" }), 300)`)
    await sleep(2000)
  } catch (error) {
    picture("failed")
    app.kill()
    throw error
  }
}

const SYSTEMS = {
  async darwin() {
    const pack = path.dirname(build(NEW, "app")("macos", ".app"))
    run("tar", "--no-mac-metadata", "--no-xattrs", "-czf", path.join(offer, "update-mac.app.tar.gz"), "-C", pack, `${NAME}.app`)
    const app = path.join(folder, `${NAME}.app`)
    renameSync(build(OLD, "app")("macos", ".app"), app)
    const target = process.arch === "arm64" ? "darwin-aarch64" : "darwin-x86_64"
    await update("mac", target, (env) => spawn(`${app}/Contents/MacOS/lets-drawing-studio`, { stdio: "inherit", env }))
    run("codesign", "--verify", "--deep", "--strict", app)
  },
  async win32() {
    copyFileSync(build(NEW, "nsis")("nsis", ".exe"), path.join(offer, "Lets-Drawing-Studio-Windows.exe"))
    run(build(OLD, "nsis")("nsis", ".exe"), "/S")
    const app = path.join(process.env.LOCALAPPDATA, NAME)
    await update("windows", "windows-x86_64", (env) => {
      // The installer opens the new version as the person would, with nothing but the settings of the person.
      for (const name of ["LETS_DRAWING_DRIVE", "LETS_DRAWING_DATA"]) run("setx", name, env[name])
      return spawn(path.join(app, "lets-drawing-studio.exe"), { stdio: "inherit", env })
    })
    run(path.join(app, "uninstall.exe"), "/S")
  },
  async linux() {
    // As in scripts/build.sh. Servers often lack what is needed to open these files directly.
    Object.assign(process.env, { APPIMAGE_EXTRACT_AND_RUN: "1", NO_STRIP: "true" })
    const latest = build(NEW, "deb", "appimage")
    copyFileSync(latest("deb", ".deb"), path.join(offer, "Lets-Drawing-Studio-Linux.deb"))
    copyFileSync(latest("appimage", ".AppImage"), path.join(offer, "Lets-Drawing-Studio-Linux.AppImage"))
    const before = build(OLD, "deb", "appimage")
    const image = path.join(folder, `${NAME}.AppImage`)
    copyFileSync(before("appimage", ".AppImage"), image)
    chmodSync(image, 0o755)
    await update("appimage", "linux-x86_64-appimage", (env) => spawn(image, { stdio: "inherit", env }))
    run("sudo", "apt-get", "install", "-y", before("deb", ".deb"))
    await update("deb", "linux-x86_64-deb", (env) => spawn("lets-drawing-studio", { stdio: "inherit", env }))
  },
}

try {
  await SYSTEMS[process.platform]()
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  server.close()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 })
}
