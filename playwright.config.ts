import { defineConfig } from "@playwright/test"

const ci = !!process.env.CI

/** Interface tests run against the browser preview, without agents or a desktop shell. */
export default defineConfig({
  testDir: "tests/ui",
  // Build servers have no graphics card and few cores.
  timeout: ci ? 120000 : 40000,
  expect: { timeout: ci ? 15000 : 5000 },
  retries: ci ? 2 : 0,
  fullyParallel: true,
  workers: ci ? 2 : 3,
  use: {
    baseURL: "http://127.0.0.1:1420",
    channel: "chrome",
    viewport: { width: 1440, height: 900 },
    locale: "ja-JP",
    actionTimeout: ci ? 20000 : 8000,
    trace: ci ? "retain-on-failure" : "off",
    launchOptions: { args: [process.platform === "darwin" ? "--use-angle=metal" : "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] },
  },
  webServer: { command: "pnpm dev", url: "http://127.0.0.1:1420", reuseExistingServer: true },
})
