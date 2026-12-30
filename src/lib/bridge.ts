/** Everything the interface asks of the desktop side. */

import type {
  AgentEvent, EngineEvent, FileEntry, ImageProfile, ImageStatus, Report, Settings, Summary, ToolId, Turn, UpdateEvent,
} from "./types"

export interface Pen {
  /** False when the pen only came near or left. */
  touching: boolean
  pressure: number
  x: number
  y: number
  eraser: boolean
}

export interface Bridge {
  desktop: boolean
  mac: boolean
  /** Set when the page had to be loaded again because the process behind it ended. */
  rescued(): Promise<{ project: string | null; working: boolean } | null>
  settings(): Promise<Settings>
  saveSettings(value: Settings): Promise<void>
  setSecret(id: string, value: string): Promise<void>
  hasSecret(id: string): Promise<boolean>
  deleteSecret(id: string): Promise<void>
  doctor(): Promise<Report>
  /** Put a tool on this computer with the installer of its maker. */
  install(tool: ToolId): Promise<void>
  /** Opens a window for the login. It is not over when this returns. */
  login(tool: ToolId): Promise<void>
  prepareEngine(on: (e: EngineEvent) => void): Promise<void>
  runEngine(id: string, project: string, args: string[], on: (e: EngineEvent) => void): Promise<string>
  cancelEngine(id: string): Promise<void>
  library(): Promise<Summary[]>
  create(title: string): Promise<string>
  open(path: string): Promise<Summary>
  trash(path: string): Promise<void>
  read(project: string, path: string): Promise<Uint8Array<ArrayBuffer>>
  write(project: string, path: string, content: Uint8Array | string): Promise<void>
  files(project: string, folder: string): Promise<FileEntry[]>
  importFiles(project: string, sources: string[], folder: string): Promise<string[]>
  saveAs(project: string, path: string, target: string): Promise<void>
  watch(project: string, on: (paths: string[]) => void): Promise<void>
  close(project: string): Promise<void>
  startAgent(id: string, turn: Turn, on: (e: AgentEvent) => void): Promise<void>
  /** Hand a message to an agent at work. A `heard` event follows once it is taken up, if the agent can listen at all. */
  sendAgent(run: string, id: string, text: string): Promise<void>
  stopAgent(id: string): Promise<void>
  tryImage(profile: ImageProfile): Promise<Uint8Array<ArrayBuffer>>
  readPicked(path: string): Promise<Uint8Array<ArrayBuffer>>
  /** The bundled example drawing. */
  sample(): Promise<Uint8Array<ArrayBuffer>>
  pickFiles(title: string, extensions: string[], multiple?: boolean): Promise<string[]>
  pickFolder(title: string): Promise<string | null>
  pickSave(title: string, name: string): Promise<string | null>
  reveal(path: string): Promise<void>
  openUrl(url: string): Promise<void>
  /** Give the menus and dialogs of the system the same look. Null follows the system. */
  dress(theme: "dark" | "light" | null, background: string): Promise<void>
  /** Ask for a look at the window without taking the focus away. */
  attention(): Promise<void>
  /** Called when the window is about to close. It stays open until `quit` is called. */
  onClose(on: () => void): Promise<() => void>
  quit(): Promise<void>
  /** Look for a newer version of the app and download it. Null when this is the latest. */
  fetchUpdate(on: (e: UpdateEvent) => void): Promise<string | null>
  /** Put the downloaded version in the place of this one. The app starts anew, unless that fails. */
  applyUpdate(): Promise<void>
  onMenu(on: (id: string) => void): Promise<() => void>
  onPen(on: (pen: Pen) => void): Promise<() => void>
  onImage(on: (status: ImageStatus) => void): Promise<() => void>
  onDrop(on: (event: { type: "over" | "leave" } | { type: "drop"; paths: string[] }) => void): Promise<() => void>
}

export interface Failure {
  message: string
  detail: string | null
}

/** Errors arrive as objects from Rust, as Error from the page, or as text. */
export function failure(error: unknown): Failure {
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message, detail } = error as { message: string; detail?: string | null }
    return { message, detail: detail ?? null }
  }
  return { message: String(error), detail: null }
}

export const inDesktop = "__TAURI_INTERNALS__" in globalThis

async function desktop(): Promise<Bridge> {
  const [{ invoke, Channel }, { listen }, { getCurrentWebview }, win, dialog, opener] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/api/event"),
    import("@tauri-apps/api/webview"),
    import("@tauri-apps/api/window"),
    import("@tauri-apps/plugin-dialog"),
    import("@tauri-apps/plugin-opener"),
  ])
  const channel = <T,>(on: (value: T) => void) => {
    const c = new Channel<T>()
    c.onmessage = on
    return c
  }
  const bytes = async (command: string, args: Record<string, unknown>) =>
    new Uint8Array(await invoke<ArrayBuffer>(command, args))
  /** An interface that does not answer the wish to quit is taken for hanging. */
  const heard = () => void invoke("leave_heard")
  return {
    desktop: true,
    mac: navigator.userAgent.includes("Mac"),
    rescued: () => invoke("rescue_news"),
    settings: () => invoke("settings_get"),
    saveSettings: (value) => invoke("settings_set", { value }),
    setSecret: (id, value) => invoke("secret_set", { id, value }),
    hasSecret: (id) => invoke("secret_exists", { id }),
    deleteSecret: (id) => invoke("secret_delete", { id }),
    doctor: () => invoke("doctor"),
    install: (tool) => invoke("install_tool", { tool }),
    login: (tool) => invoke("open_login", { tool }),
    prepareEngine: (on) => invoke("engine_prepare", { events: channel(on) }),
    runEngine: (id, project, args, on) => invoke("engine_run", { id, project, args, events: channel(on) }),
    cancelEngine: (id) => invoke("engine_cancel", { id }),
    library: () => invoke("library_list"),
    create: (title) => invoke("project_create", { title }),
    open: (path) => invoke("project_open", { path }),
    trash: (project) => invoke("project_trash", { project }),
    read: (project, path) => bytes("project_read", { project, path }),
    write: (project, path, content) =>
      invoke("project_write", typeof content === "string" ? new TextEncoder().encode(content) : content, {
        headers: { "x-project": encodeURIComponent(project), "x-path": encodeURIComponent(path) },
      }),
    files: (project, folder) => invoke("project_files", { project, folder }),
    importFiles: (project, sources, folder) => invoke("project_import", { project, sources, folder }),
    saveAs: (project, path, target) => invoke("project_save_as", { project, path, target }),
    watch: (project, on) => invoke("project_watch", { project, changes: channel(on) }),
    close: (project) => invoke("project_close", { project }),
    startAgent: (id, turn, on) => invoke("agent_start", { id, turn, events: channel(on) }),
    sendAgent: (run, id, text) => invoke("agent_send", { run, id, text }),
    stopAgent: (id) => invoke("agent_stop", { id }),
    tryImage: (profile) => bytes("image_try", { profile }),
    readPicked: (path) => bytes("read_picked", { path }),
    sample: () => bytes("read_sample", {}),
    pickFiles: async (title, extensions, multiple = true) => {
      const found = await dialog.open({ title, multiple, filters: [{ name: title, extensions }] })
      return found === null ? [] : Array.isArray(found) ? found : [found]
    },
    pickFolder: (title) => dialog.open({ title, directory: true }) as Promise<string | null>,
    pickSave: (title, name) => dialog.save({ title, defaultPath: name }),
    reveal: (path) => opener.revealItemInDir(path),
    openUrl: (url) => invoke("open_link", { url }),
    dress: async (theme, background) => {
      const w = win.getCurrentWindow()
      await w.setTheme(theme)
      // On Linux this color would lie behind the menu bar, whose text follows the system.
      if (!navigator.userAgent.includes("Linux")) await w.setBackgroundColor(background as `#${string}`)
    },
    attention: async () => {
      const w = win.getCurrentWindow()
      if (!(await w.isFocused())) await w.requestUserAttention(win.UserAttentionType.Informational)
    },
    onClose: (on) =>
      win.getCurrentWindow().onCloseRequested((event) => {
        event.preventDefault()
        heard()
        on()
      }),
    quit: () => win.getCurrentWindow().destroy(),
    fetchUpdate: (on) => invoke("update_fetch", { events: channel(on) }),
    applyUpdate: () => invoke("update_apply"),
    onMenu: async (on) => {
      const off = await listen<string>("menu", (e) => {
        if (e.payload === "quit") heard()
        on(e.payload)
      })
      // From now on, silence means that something is wrong.
      heard()
      return off
    },
    onPen: (on) => listen<Pen>("pen", (e) => on(e.payload)),
    onImage: (on) => listen<ImageStatus>("image", (e) => on(e.payload)),
    onDrop: (on) =>
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type === "drop") on({ type: "drop", paths: payload.paths })
        else if (payload.type === "leave") on({ type: "leave" })
        else on({ type: "over" })
      }),
  }
}

export let bridge: Bridge

export async function connect(): Promise<Bridge> {
  if (inDesktop) bridge = await desktop()
  // The browser version only exists for working on the interface.
  else if (import.meta.env.DEV) bridge = (await import("./preview")).previewBridge()
  else throw new Error("Open this page in the desktop app")
  return bridge
}
