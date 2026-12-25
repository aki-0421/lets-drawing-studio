/**
 * Collects the licenses of everything by others that ends up inside the app.
 *
 *   pnpm licenses:collect      writes THIRD_PARTY_LICENSES.txt
 *
 * For the page this looks at what Vite really bundles, and for the desktop side
 * at the crates that are linked on any of the three systems.
 */

import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { build } from "vite"

const root = path.resolve(import.meta.dirname, "..")
const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim()

/** The texts that a package brings along. */
function texts(folder) {
  const files = readdirSync(folder).filter((f) => /^(licen[cs]e|copying|notice|unlicense)/i.test(f) && !/\.(rs|js|ts|toml|html)$/i.test(f))
  return files.sort().map((f) => path.join(folder, f)).filter((f) => existsSync(f) && !readdirSafe(f)).map(read)
}
const readdirSafe = (file) => {
  try {
    return readdirSync(file)
  } catch {
    return null
  }
}

async function bundled() {
  const folders = new Set()
  const spy = {
    name: "spy",
    generateBundle(_, output) {
      for (const chunk of Object.values(output)) {
        for (const id of Object.keys(chunk.modules ?? {})) {
          const found = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(id.replace(/^\0/, ""))
          if (found) folders.add(found[1])
        }
      }
    },
  }
  await build({ root, logLevel: "error", build: { write: false }, plugins: [spy] })
  // Its styles are copied, although no module of it is.
  for (const name of ["tailwindcss", "tw-animate-css", "shadcn"]) folders.add(path.join(root, "node_modules", name))
  return [...folders].map((folder) => {
    const { name, version, license, homepage } = JSON.parse(read(path.join(folder, "package.json")))
    return { name: `${name} ${version}`, license: String(license ?? "unknown"), texts: texts(folder), from: homepage }
  })
}

function linked() {
  const cargo = (...args) => execFileSync("cargo", [...args, "--manifest-path", path.join(root, "src-tauri/Cargo.toml"), "--locked"], { encoding: "utf8", maxBuffer: 1e9 })
  const crates = new Set(cargo("tree", "-e", "normal,no-proc-macro", "--target", "all", "--prefix", "none", "--format", "{p}").split("\n").map((l) => l.replace(/ \(.*/, "").replace(" v", " ")).filter(Boolean))
  const { packages } = JSON.parse(cargo("metadata", "--format-version", "1"))
  return packages
    .filter((p) => p.source && crates.has(`${p.name} ${p.version}`))
    .map((p) => ({ name: `${p.name} ${p.version}`, license: p.license ?? "see text", texts: texts(path.dirname(p.manifest_path)), from: [...p.authors, p.repository].filter(Boolean).join(", ") }))
}

const parts = [...(await bundled()), ...linked()].sort((a, b) => a.name.localeCompare(b.name, "en"))
const apache = parts.filter((p) => /Apache-2\.0/.test(p.license))
const others = new Map()
for (const p of parts.filter((x) => !apache.includes(x))) {
  const text = p.texts.join("\n\n") || `Published under the ${p.license} license by ${p.from}.`
  others.set(text, [...(others.get(text) ?? []), `${p.name} (${p.license})`])
}
const full = apache.flatMap((p) => p.texts).find((t) => /Apache License\s+Version 2\.0/.test(t) && t.includes("END OF TERMS AND CONDITIONS"))
if (!full) throw new Error("The text of the Apache license was not found")
const line = "=".repeat(78)
const section = (names, text) => [line, ...names, line, "", text, ""].join("\n")
const skill = read(path.join(root, "skills/lets-drawing/LICENSE"))
const output = [
  "Let's Drawing Studio is published under the Mozilla Public License 2.0.",
  "It contains the following works by others, under their own licenses.",
  "",
  section(["lets-drawing (MIT)"], skill),
  ...[...others].map(([text, names]) => section(names, text)),
  section(apache.map((p) => `${p.name} (${p.license})`), full),
].join("\n")
writeFileSync(path.join(root, "THIRD_PARTY_LICENSES.txt"), `${output.trimEnd()}\n`)
console.log(`${parts.length} packages, ${apache.length} of them under the Apache license, ${Math.round(output.length / 1000)} kB`)
const silent = parts.filter((p) => !p.texts.length && !apache.includes(p))
if (silent.length) console.log(`Without a text: ${silent.map((p) => `${p.name} (${p.license})`).join(", ")}`)
