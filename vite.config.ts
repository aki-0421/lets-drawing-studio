import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const host = process.env.TAURI_DEV_HOST

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    // Only the Python folder at the top, not src/engine.
    watch: { ignored: ["src-tauri", ".context", "engine", "release"].map((f) => `${path.resolve(import.meta.dirname, f)}/**`) },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: { target: "es2023", chunkSizeWarningLimit: 1500 },
})
