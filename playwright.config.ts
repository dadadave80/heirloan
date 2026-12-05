import { defineConfig, devices } from "@playwright/test";

const origin = "http://127.0.0.1:3333";

export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  use: { ...devices["Desktop Chrome"], baseURL: origin },
  webServer: {
    command: "bun run --cwd web dev --hostname 127.0.0.1 --port 3333",
    url: origin + "/borrow",
    timeout: 60_000,
    reuseExistingServer: false,
  },
});
