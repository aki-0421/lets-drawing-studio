/** The desktop side in memory. Agents do what a test tells them, and drives can be slow or refuse to read. */

import type { Bridge } from "@/lib/bridge"
import type { AgentEvent, Outcome, Turn, Wish } from "@/lib/types"

export interface Agent {
  id: string
  turn: Turn
  inbox: Wish[]
  over: boolean
  emit(event: AgentEvent): void
  /** Show that the request has arrived. */
  answer(text?: string): void
  /** Take up what was said in the meantime. */
  listen(): string[]
  end(outcome?: Outcome, message?: string | null): void
}

export const agents: Agent[] = []
export const desk = {
  files: new Map<string, { bytes: Uint8Array<ArrayBuffer>; time: number }>(),
  /** Files that are there but cannot be read at the moment. */
  offline: new Set<string>(),
  /** Whether the drive takes a file right now. */
  full: false,
  /** Tells the app about files that changed. */
  tell: (_files: string[]) => {},
  /** Runs when an artwork is put away, after it was saved. */
  closed: () => {},
  delay: { read: 0, write: 0, start: 0, stop: 0 },
  slow: (_file: string) => 0,
  /** Runs when an agent starts, for tests in which it works by itself. */
  play: (_agent: Agent) => {},
  engine: async (_args: string[]) => "",
  /** What the app tells a page that it had to load again. */
  rescued: null as { project: string | null; working: boolean } | null,
}
const given = new Set<string>()

export const wait = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms))
const encode = (value: unknown) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)) as Uint8Array<ArrayBuffer>
const place = (project: string, file: string) => `${project}|${file}`

export const put = (project: string, file: string, value: unknown, time = Date.now()) => void desk.files.set(place(project, file), { bytes: encode(value), time })
export const get = <T>(project: string, file: string) => {
  const found = desk.files.get(place(project, file))
  return found ? (JSON.parse(new TextDecoder().decode(found.bytes)) as T) : null
}

/** Write a file as an agent does, which the app notices. */
export function publish(project: string, file: string, value: unknown) {
  put(project, file, value)
  desk.tell([file])
}

export function reset() {
  agents.length = 0
  given.clear()
  desk.files.clear()
  desk.offline.clear()
  Object.assign(desk, { full: false, tell: () => {}, closed: () => {}, delay: { read: 0, write: 0, start: 0, stop: 0 }, slow: () => 0, play: () => {}, engine: async () => "", rescued: null })
}

const nothing = async () => {}

export const bridge = {
  desktop: true,
  mac: true,
  rescued: async () => desk.rescued,
  saveSettings: nothing,
  prepareEngine: nothing,
  runEngine: (_id, _project, args) => desk.engine(args),
  cancelEngine: nothing,
  library: async () => [],
  create: async (title) => `/art/${title}`,
  open: async (path) => ({ path, updated: 0, cover: null, state: get(path, ".studio/project.json") }),
  read: async (project, file) => {
    await wait(desk.delay.read)
    const found = desk.files.get(place(project, file))
    if (!found || desk.offline.has(file)) throw { message: "ファイルを読めませんでした", detail: file }
    return found.bytes
  },
  write: async (project, file, content) => {
    await wait(desk.delay.write + desk.slow(file))
    if (desk.full) throw { message: "保存できませんでした。空き容量を確かめてください", detail: file }
    desk.files.set(place(project, file), { bytes: typeof content === "string" ? encode(content) : new Uint8Array(content), time: Date.now() })
  },
  files: async (project, folder) =>
    [...desk.files].filter(([k]) => k.startsWith(place(project, `${folder}/`))).map(([k, f]) => ({ path: k.split("|")[1], size: f.bytes.length, modified: f.time })),
  watch: async (_project, on) => void (desk.tell = on),
  close: async () => desk.closed(),
  startAgent: async (id, turn, on) => {
    await wait(desk.delay.start)
    // Stopping counts even when it comes before the start, as on the real desktop.
    if (given.has(id)) return on({ type: "finished", outcome: "stopped", message: null })
    let count = 0
    const agent: Agent = {
      id, turn, inbox: [], over: false,
      emit: (event) => !agent.over && on(event),
      answer: (text = "描いています") => agent.emit({ type: "text", id: `t${++count}`, text }),
      listen: () => agent.inbox.splice(0).map((w) => (agent.emit({ type: "heard", id: w.id }), w.text)),
      end: (outcome = "done", message = null) => {
        agent.emit({ type: "finished", outcome, message })
        agent.over = true
      },
    }
    agents.push(agent)
    desk.play(agent)
  },
  sendAgent: async (run, id, text) => void agents.find((a) => a.id === run && !a.over)?.inbox.push({ id, text }),
  stopAgent: async (id) => {
    await wait(desk.delay.stop)
    given.add(id)
    agents.find((a) => a.id === id)?.end("stopped")
  },
  attention: nothing,
} satisfies Partial<Bridge> as unknown as Bridge
