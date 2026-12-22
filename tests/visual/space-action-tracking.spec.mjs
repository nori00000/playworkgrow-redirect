import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";

const configSource = readFileSync(new URL("../../config.js", import.meta.url), "utf8");
const fakeConfig = configSource
  .replace(/ga4: "[^"]+"/, 'ga4: "G-SPACEFAKE"')
  .replace(/clarity: "[^"]+"/, 'clarity: "clarity-space-fake"');

async function prepare(page, consent, clipboard = "success") {
  const blocked = [];
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === "http://127.0.0.1:4173") return route.continue();
    blocked.push(route.request().url());
    return route.abort();
  });
  await page.route("**/config.js", (route) => route.fulfill({
    status: 200,
    contentType: "application/javascript",
    body: fakeConfig,
  }));
  await page.addInitScript(({ consentValue, clipboardResult }) => {
    if (consentValue === null) localStorage.removeItem("nolil_analytics_consent");
    else localStorage.setItem("nolil_analytics_consent", consentValue);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value) => {
          window.__copiedText = value;
          if (clipboardResult === "failure") throw new Error("test clipboard failure");
        },
      },
    });
  }, { consentValue: consent, clipboardResult: clipboard });
  return blocked;
}

async function commands(page) {
  return page.evaluate(() => Array.from(window.dataLayer || [], (entry) => Array.from(entry)));
}

async function clickTelWithoutOpeningPhone(page, selector) {
  await page.evaluate((linkSelector) => {
    const link = document.querySelector(linkSelector);
    link.addEventListener("click", (event) => event.preventDefault(), { capture: true, once: true });
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }, selector);
}

test.describe("space action tracking", () => {
  for (const consent of [null, "denied"]) {
    test(`${consent ?? "missing"} consent loads no analytics and sends no actions`, async ({ page }) => {
      const blocked = await prepare(page, consent);
      await page.goto("/space/?private=do-not-send");
      await clickTelWithoutOpeningPhone(page, "#space-tel-link");
      await page.locator("#copy-page-link").click();
      await expect(page.locator("#share-feedback")).toContainText("주소를 복사했어요");
      expect(await commands(page)).toEqual([]);
      expect(await page.evaluate(() => window.NOLIL_ANALYTICS.isEnabled())).toBe(false);
      expect(blocked).toHaveLength(0);
      expect(await page.locator("#analyticsConsent").count()).toBe(0);
    });
  }

  test("granted consent records one event per phone click and successful copy", async ({ page }) => {
    const blocked = await prepare(page, "granted");
    await page.goto("/space/?private=do-not-send", {
      referer: "https://ref.example/?private=do-not-send",
    });
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toContain("G-SPACEFAKE");
    const initial = await commands(page);
    expect(initial.filter((command) => command[0] === "event")).toEqual([]);
    expect(initial.find((command) => command[0] === "config")[2]).toEqual({
      send_page_view: false,
      page_location: "https://playworkgrow.club/space/",
      page_referrer: "",
    });
    expect(JSON.stringify(initial)).not.toContain("do-not-send");

    await clickTelWithoutOpeningPhone(page, "#space-tel-link");
    await page.locator("#copy-page-link").click();
    await expect(page.locator("#share-feedback")).toContainText("주소를 복사했어요");
    const actions = (await commands(page)).filter((command) => command[0] === "event");
    expect(actions).toEqual([
      ["event", "space_tel_click", { page_path: "/space/" }],
      ["event", "space_link_copy_success", { page_path: "/space/" }],
    ]);
    expect(await page.evaluate(() => window.__copiedText)).toBe("https://playworkgrow.club/space/");
    expect(JSON.stringify(actions)).not.toMatch(/2295|do-not-send|ref\.example|copiedText/);
    expect(blocked).toHaveLength(1);
  });

  test("failed copy produces no success event", async ({ page }) => {
    const blocked = await prepare(page, "granted", "failure");
    await page.goto("/space/");
    await page.locator("#copy-page-link").click();
    await expect(page.locator("#share-feedback")).toContainText("직접 복사");
    expect((await commands(page)).filter((command) => command[0] === "event")).toEqual([]);
    expect(blocked).toHaveLength(1);
  });

  test("direct index URL keeps the same restricted loader and action payload", async ({ page }) => {
    const blocked = await prepare(page, "granted");
    await page.goto("/space/index.html?private=do-not-send");
    expect(blocked).toHaveLength(1);
    expect((await commands(page)).filter((command) => command[0] === "event")).toEqual([]);
    await clickTelWithoutOpeningPhone(page, "#space-tel-link");
    expect((await commands(page)).filter((command) => command[0] === "event")).toEqual([
      ["event", "space_tel_click", { page_path: "/space/" }],
    ]);
  });

  test("home telephone event does not emit a space event", async ({ page }) => {
    await prepare(page, "granted");
    await page.goto("/index.html");
    await clickTelWithoutOpeningPhone(page, "#officialPhone");
    const actions = (await commands(page)).filter((command) => command[0] === "event");
    expect(actions.filter((command) => command[1] === "tel_click")).toEqual([
      ["event", "tel_click", { page_path: "/index.html" }],
    ]);
    expect(actions.filter((command) => command[1] === "space_tel_click")).toEqual([]);
  });
});
