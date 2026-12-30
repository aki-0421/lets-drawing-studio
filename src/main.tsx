import { createRoot } from "react-dom/client"
import { App } from "./app"
import "./index.css"
import { bridge, connect, failure } from "./lib/bridge"
import { behaveLikeAnApp } from "./lib/page"
import { start } from "./state/app"
import { greetVersion, watchForUpdates } from "./state/update"
import { comeBack } from "./studio/session"

const root = createRoot(document.getElementById("root") as HTMLElement)

connect()
  .then(() => {
    if (bridge.desktop) behaveLikeAnApp()
    root.render(<App />)
    const started = start()
    void started.then(watchForUpdates).then(greetVersion).catch((error) => console.warn(error))
    return Promise.all([started, comeBack(started)])
  })
  .catch((error) => {
    root.render(<p className="p-8 text-sm">アプリを始められませんでした。{failure(error).message}</p>)
  })
