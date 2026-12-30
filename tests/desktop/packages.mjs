// Installs what release/ offers the way people do, starts it, and takes pictures.
// A released app has no test hook, so the pictures show whether its window is right.
// Changes the computer it runs on: it is meant for the checks on GitHub.
//
//   node tests/desktop/packages.mjs <folder for pictures of the screen>

import { spawn, spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { screenshot } from "./screenshot.mjs"

const [pictures] = process.argv.slice(2)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const file = (kind) => path.resolve(`release/Lets-Drawing-Studio-${kind}`)

function run(command, ...args) {
  const { status, error } = spawnSync(command, args, { stdio: "inherit" })
  if (status !== 0) throw error ?? new Error(`${command} ended with ${status}`)
}

async function show(name, command, ...args) {
  const program = spawn(command, args, { stdio: "inherit" })
  await sleep(15_000)
  screenshot(path.join(pictures, `${name}.png`))
  if (program.exitCode !== null) throw new Error(`${name} ended with ${program.exitCode}`)
  program.kill()
  await sleep(2000)
}

const SYSTEMS = {
  async darwin() {
    const app = "/Applications/Lets Drawing Studio.app"
    run("hdiutil", "attach", file("Mac.dmg"))
    // The Finder chooses the color of the names itself, so both appearances are worth a look.
    for (const look of ["light", "dark"]) {
      spawnSync("osascript", ["-e", `tell application "System Events" to tell appearance preferences to set dark mode to ${look === "dark"}`], { stdio: "inherit", timeout: 20_000 })
      run("open", "/Volumes/Lets Drawing Studio")
      await sleep(5000)
      screenshot(path.join(pictures, `mac-disk-image-${look}.png`))
    }
    run("cp", "-R", "/Volumes/Lets Drawing Studio/Lets Drawing Studio.app", app)
    // A broken signature makes macOS call the app damaged, and there is no way around that.
    run("codesign", "--verify", "--deep", "--strict", "--verbose=2", app)
    run("lipo", `${app}/Contents/MacOS/lets-drawing-studio`, "-verify_arch", "arm64", "x86_64")
    // Installed apps replace themselves with this one, so it has to arrive just as whole.
    const folder = mkdtempSync(path.join(tmpdir(), "lets-drawing-"))
    run("tar", "-xzf", "release/update-mac.app.tar.gz", "-C", folder)
    run("codesign", "--verify", "--deep", "--strict", path.join(folder, path.basename(app)))
    run("diff", "-r", app, path.join(folder, path.basename(app)))
    await show("mac-app", `${app}/Contents/MacOS/lets-drawing-studio`)
  },
  async win32() {
    const folder = path.join(process.env.LOCALAPPDATA, "Lets Drawing Studio")
    await show("windows-installer", file("Windows.exe"))
    run(file("Windows.exe"), "/S")
    // From the start menu, so that Windows treats it like any other app.
    spawnSync("explorer.exe", [path.join(process.env.APPDATA, "Microsoft/Windows/Start Menu/Programs/Lets Drawing Studio.lnk")])
    await sleep(15_000)
    screenshot(path.join(pictures, "windows-app.png"))
    run("taskkill", "/IM", "lets-drawing-studio.exe", "/T", "/F")
    run(path.join(folder, "uninstall.exe"), "/S")
  },
  async linux() {
    process.env.DISPLAY = ":77"
    const display = spawn("Xvfb", [":77", "-screen", "0", "1600x1000x24"])
    await sleep(2000)
    run("sudo", "apt-get", "install", "-y", file("Linux.deb"))
    await show("linux-deb", "lets-drawing-studio")
    chmodSync(file("Linux.AppImage"), 0o755)
    process.env.APPIMAGE_EXTRACT_AND_RUN = "1"
    await show("linux-appimage", file("Linux.AppImage"))
    display.kill()
  },
}

await SYSTEMS[process.platform]()
process.exit()
