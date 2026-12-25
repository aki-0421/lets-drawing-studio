// Saves what the screen shows, for people who read the results of the checks.
//
//   node tests/desktop/screenshot.mjs <file.png>

import { spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const WINDOWS = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$area = [System.Windows.Forms.SystemInformation]::VirtualScreen
$picture = New-Object System.Drawing.Bitmap $area.Width, $area.Height
[System.Drawing.Graphics]::FromImage($picture).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
$picture.Save($env:PICTURE)`

/** A missing picture is no reason for a check to fail. */
export function screenshot(file) {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true })
  const [command, args] = {
    darwin: ["screencapture", ["-x", file]],
    win32: ["powershell", ["-NoProfile", "-Command", WINDOWS]],
    linux: ["import", ["-window", "root", file]],
  }[process.platform]
  const { status, error, stderr } = spawnSync(command, args, { env: { ...process.env, PICTURE: path.resolve(file) }, encoding: "utf8" })
  if (status !== 0) console.warn(`no picture of the screen: ${error ?? stderr}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) screenshot(process.argv[2])
