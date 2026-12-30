import { describe as group, expect, it } from "vitest"
import { describe } from "@/lib/activity"

const bash = (command: string, description = "", job: "roughs" | "draw" = "draw") => describe("Bash", { command, description }, job).label

group("what the agent is doing", () => {
  it("names the step of the skill", () => {
    expect(bash("drawing suggest concept/line.png -o points/bangs")).toContain("下絵")
    expect(bash('cd "/a b" && drawing batch plans/前髪.json -o ink/a && drawing preview ink/a/ink.json -o r.png')).toBe("線を引いています（前髪）")
    expect(bash("drawing export art.py -o final/art")).toContain("保存")
    expect(bash('node "$S/scripts/run.mjs" cleanup ink.json -o review/a')).toContain("点検")
  })

  it("knows commands in the shell of Windows as well", () => {
    expect(describe("PowerShell", { command: "drawing batch plans\\前髪.json -o ink\\a" }, "draw").label).toBe("線を引いています（前髪）")
    expect(describe("PowerShell", { command: "drawing preview art.py", description: "目元を拡大して見直しています" }, "draw").label).toBe("目元を拡大して見直しています")
  })

  it("prefers the agent's own words when they are plain", () => {
    expect(bash("drawing preview art.py", "目元を拡大して見直しています")).toBe("目元を拡大して見直しています")
    expect(bash("drawing preview art.py", "art.py をプレビューする")).toContain("見直して")
    expect(bash("drawing preview art.py", "Preview the drawing")).toContain("見直して")
  })

  it("does not mistake preparation for painting", () => {
    expect(bash("python3 concept/fetch.py", "", "roughs")).toContain("資料")
    expect(bash("drawing image --help", "", "roughs")).toContain("使い方")
    expect(bash("curl -sL https://example.com/a.webp -o a.webp", "", "roughs")).toContain("資料")
  })

  it("describes reading and searching", () => {
    expect(describe("Read", { file_path: "/x/.claude/skills/lets-drawing/references/inking.md" }, "draw").label).toContain("手順")
    expect(describe("Read", { file_path: "/x/review/face.png" }, "draw").label).toContain("絵を開いて")
    expect(describe("WebSearch", { query: "振り返る ポーズ" }, "roughs").label).toBe("「振り返る ポーズ」を調べています")
    expect(describe("Unknown", {}, "draw").label).toContain("作業")
  })
})
