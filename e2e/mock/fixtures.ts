import type { Page } from "@playwright/test";
import { test as base, expect, getStorage, setStorage, clearStorage } from "../fixtures";
import { defaultState, startMockServer, type MockServer, type MockState } from "./platforms";
import type { AppEntry } from "../../src/lib/types";

// Same real extension as the other suites, but every platform host is served
// by the in-memory mock (see platforms.ts) — nothing reaches the internet and
// no real account is involved, so revoke flows can run for real.
export const test = base.extend<{ mockServer: MockServer; mock: MockState }>({
  mockServer: async ({}, use) => {
    const server = await startMockServer(defaultState());
    await use(server);
    await server.close();
  },
  extraArgs: async ({ mockServer }, use) => { await use(mockServer.browserArgs); },
  mock: async ({ mockServer }, use) => { await use(mockServer.state); },
});

export { expect, getStorage, setStorage, clearStorage };

/** Send a message to the extension's service worker, exactly as the UI does. */
export function send<T = any>(page: Page, message: Record<string, unknown>): Promise<T> {
  return page.evaluate(m => chrome.runtime.sendMessage(m), message) as Promise<T>;
}

export async function storedApps(page: Page): Promise<AppEntry[]> {
  const { apps = [] } = await getStorage<{ apps?: AppEntry[] }>(page, "apps");
  return apps;
}

export const byName = (apps: AppEntry[], platform: string, name: string) =>
  apps.filter(a => a.platform === platform && a.name === name);

export async function fresh(page: Page): Promise<void> {
  await clearStorage(page);
  await page.reload();
  await page.getByTestId("app-root").waitFor();
}
