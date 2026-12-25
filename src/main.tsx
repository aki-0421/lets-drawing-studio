import { createRoot } from "react-dom/client"
import { App } from "./app"
import "./index.css"
import { bridge, connect, failure } from "./lib/bridge"
import { behaveLikeAnApp } from "./lib/page"
import { start } from "./state/app"
import { comeBack } from "./studio/session"

const root = createRoot(document.getElementById("root") as HTMLElement)

connect()
  .then(() => {
    if (bridge.desktop) behaveLikeAnApp()
    root.render(<App />)
    const started = start()
    return Promise.all([started, comeBack(started)])
  })
  .catch((error) => {
    root.render(<p className="p-8 text-sm">アプリを始められませんでした。{failure(error).message}</p>)
  })
