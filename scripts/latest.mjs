/**
 * Signs the packages that installed apps replace themselves with, and lists them in
 * latest.json, where the apps look for a newer version.
 *
 *   node scripts/latest.mjs      for the packages in release/
 *
 * TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD hold the key.
 */

import { execFileSync } from "node:child_process"
import { createHash, createPublicKey, verify } from "node:crypto"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(import.meta.dirname, "..")
const config = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"))
export const cli = path.join(root, "node_modules/@tauri-apps/cli/tauri.js")

/** Which package suits which app. The updater of Tauri gives them these names. */
const PACKAGES = {
  "darwin-aarch64": "update-mac.app.tar.gz",
  "darwin-x86_64": "update-mac.app.tar.gz",
  "windows-x86_64": "Lets-Drawing-Studio-Windows.exe",
  "linux-x86_64-appimage": "Lets-Drawing-Studio-Linux.AppImage",
  "linux-x86_64-deb": "Lets-Drawing-Studio-Linux.deb",
}

/** The lines of a key or signature, which is a small text packed into base64. */
const lines = (text) => Buffer.from(text, "base64").toString().split("\n")

/**
 * Throws unless the apps will accept the package. They would only stay old in silence
 * after a mistake here, for example with another key among the secrets.
 */
function examine(file, signature, version, pubkey) {
  const [, key] = lines(pubkey).map((line) => Buffer.from(line, "base64"))
  const [, line, comment, whole] = lines(signature)
  const [mark, seal, trusted] = [Buffer.from(line, "base64"), Buffer.from(whole, "base64"), comment.replace("trusted comment: ", "")]
  // The same as in every key of this kind, followed by the 32 bytes of this one.
  const head = Buffer.from("302a300506032b6570032100", "hex")
  const known = createPublicKey({ key: Buffer.concat([head, key.subarray(10)]), format: "der", type: "spki" })
  const digest = createHash("blake2b512").update(readFileSync(file)).digest()
  const holds = mark.subarray(0, 2).toString() === "ED"
    && mark.subarray(2, 10).equals(key.subarray(2, 10))
    && verify(null, digest, known, mark.subarray(10))
    && verify(null, Buffer.concat([mark.subarray(10), Buffer.from(trusted)]), known, seal)
    && trusted.split("\t").includes(`version:${version}`)
  if (!holds) throw new Error(`the apps would refuse ${path.basename(file)}, because its signature does not fit the public key in tauri.conf.json`)
}

/** Writes latest.json next to the packages. `address` is where people get them from. */
export function publish({ folder, address, version, pubkey, targets = Object.keys(PACKAGES) }) {
  const signatures = new Map()
  for (const name of new Set(targets.map((target) => PACKAGES[target]))) {
    const file = path.join(folder, name)
    execFileSync(process.execPath, [cli, "signer", "sign", "--app-version", version, file], { stdio: ["ignore", "ignore", "inherit"] })
    const signature = readFileSync(`${file}.sig`, "utf8")
    rmSync(`${file}.sig`)
    examine(file, signature, version, pubkey)
    signatures.set(name, signature)
  }
  const platforms = Object.fromEntries(targets.map((target) => [target, { signature: signatures.get(PACKAGES[target]), url: `${address}/${PACKAGES[target]}` }]))
  writeFileSync(path.join(folder, "latest.json"), `${JSON.stringify({ version, platforms }, null, 2)}\n`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { version } = config("package.json")
  const { pubkey, endpoints } = config("src-tauri/tauri.conf.json").plugins.updater
  // The packages of this version, even when a newer one is the latest by then.
  const address = endpoints[0].replace("/latest/download/latest.json", `/download/v${version}`)
  publish({ folder: path.join(root, "release"), address, version, pubkey })
  console.log(readFileSync(path.join(root, "release/latest.json"), "utf8"))
}
