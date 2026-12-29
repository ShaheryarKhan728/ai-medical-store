import { defineConfig, devices } from "@playwright/test";

// Two copies of the app, each with its own fresh database, so the desktop and the phone run of the same flows
// never see each other's data: desktop = API 3100 + dashboard 5174, phone = API 3101 + dashboard 5176.
// The PWA check uses a production build (`vite preview`, 5175) in front of the desktop API.
const PORTS = {
  desktop: { api: 3100, web: 5174 },
  phone: { api: 3101, web: 5176 },
  preview: 5175,
};

// Chromium comes from `npx playwright install chromium` (the normal setup, e.g. on Windows). Set PW_CHROMIUM_PATH to
// use a Chromium that is already installed somewhere else instead, e.g. PW_CHROMIUM_PATH=/opt/pw-browsers/chromium.
const launchOptions = process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {};

const api = (port: number) => `http://localhost:${port}/api`;

export default defineConfig<object, { apiURL: string }>({
  testDir: "./specs",
  // Flows in one project share one database, so run them one at a time, in file order.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  outputDir: "./test-results",
  use: {
    trace: "off",
    screenshot: "only-on-failure",
    timezoneId: "Asia/Karachi",
    locale: "en-PK",
    launchOptions,
  },
  projects: [
    {
      // A common laptop screen.
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 768 }, baseURL: `http://localhost:${PORTS.desktop.web}`, apiURL: api(PORTS.desktop.api) },
      grepInvert: /@phone-only|@pwa/,
    },
    {
      name: "pixel-7",
      use: { ...devices["Pixel 7"], baseURL: `http://localhost:${PORTS.phone.web}`, apiURL: api(PORTS.phone.api) },
      grepInvert: /@pwa/,
    },
    {
      name: "pwa",
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${PORTS.preview}`, apiURL: api(PORTS.desktop.api) },
      grep: /@pwa/,
    },
  ],
  webServer: [
    ...[PORTS.desktop, PORTS.phone].flatMap(({ api: apiPort, web }) => [
      {
        command: `node e2e/serve.mjs api ${apiPort}`,
        cwd: "..",
        url: `${api(apiPort)}/health`,
        reuseExistingServer: false,
        timeout: 60_000,
        stdout: "ignore" as const,
        stderr: "pipe" as const,
      },
      {
        command: `node e2e/serve.mjs web ${web} ${apiPort}`,
        cwd: "..",
        url: `http://localhost:${web}`,
        reuseExistingServer: false,
        timeout: 60_000,
      },
    ]),
    {
      command: `node e2e/serve.mjs preview ${PORTS.preview} ${PORTS.desktop.api}`,
      cwd: "..",
      url: `http://localhost:${PORTS.preview}`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
