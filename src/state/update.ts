/** Newer versions of the app. They are downloaded in the background, and wait until the person agrees. */

import { toast } from "sonner"
import { create } from "zustand"
import { bridge, failure } from "@/lib/bridge"
import { HELP, news } from "@/lib/links"
import { version as current } from "../../package.json"
import { notify, refreshLibrary, useApp } from "./app"

interface UpdateState {
  /** Null as long as nobody has looked. */
  step: "looking" | "latest" | "loading" | "ready" | "failed" | null
  /** The newer version. */
  version: string | null
  /** How much of it has arrived, as far as that is known. */
  percent: number | null
  problem: string | null
  /** The person is asked whether to change to it now. */
  asking: boolean
  /** It is taking the place of this version. */
  changing: boolean
}

export const useUpdate = create<UpdateState>(() => ({ step: null, version: null, percent: null, problem: null, asking: false, changing: false }))

const set = useUpdate.setState

/** Look for a newer version. A failure is only told in the settings, because being offline is nothing unusual. */
export async function lookForUpdate() {
  const { step, changing } = useUpdate.getState()
  if (step === "looking" || step === "loading" || changing) return
  // An offer stays until there is a better one, or until it is withdrawn.
  const tell = step === "ready" ? () => {} : set
  tell({ step: "looking", version: null, percent: null, problem: null })
  try {
    const version = await bridge.fetchUpdate((e) => tell(e.type === "found" ? { step: "loading", version: e.version } : { percent: e.percent }))
    set({ step: version ? "ready" : "latest", version })
  } catch (error) {
    console.warn(error)
    tell({ step: "failed", problem: failure(error).message })
  }
}

/** From now on, unless the person does not want it. The app may stay open for days. */
export function watchForUpdates() {
  const look = () => {
    if (useApp.getState().settings.updates) void lookForUpdate()
  }
  look()
  setInterval(look, 6 * 60 * 60 * 1000)
}

/** Change to the newer version. The artwork is closed by then. This only comes back when it did not work. */
export async function changeVersion() {
  if (useUpdate.getState().changing) return
  set({ changing: true })
  try {
    await bridge.applyUpdate()
  } catch (error) {
    set({ changing: false, step: null })
    console.error(error)
    toast.error("更新できませんでした", {
      description: failure(error).message, duration: 30_000,
      action: { label: "開く", onClick: () => void bridge.openUrl(HELP).catch(notify) },
    })
    // Whatever went wrong, the person can try again with a package that is known to be good.
    await Promise.all([refreshLibrary(), lookForUpdate()])
  }
}

/** Say so when this is another version than last time. */
export function greetVersion() {
  const before = localStorage.getItem("version")
  localStorage.setItem("version", current)
  if (!before || before === current) return
  toast.success(`バージョン ${current} になりました`, {
    duration: 12_000, action: { label: "変更点を見る", onClick: () => void bridge.openUrl(news(current)).catch(notify) },
  })
}
