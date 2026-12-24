import { expect, test } from "@playwright/test";
import type { Ledger, TransactionInput } from "../../src/lib/types";

const initial: Ledger = {
  revision: "fixture",
  balanceCents: 27000, canWrite: true, problem: null,
  entries: Array.from({ length: 25 }, (_, index) => ({ row: 26 - index, date: "10/10/26", description: index === 0 ? "A new book" : `Earlier entry ${index}`, amountCents: index === 0 ? -2000 : 100, balanceCents: 27000, kind: index === 0 ? "spend" : "add" })),
};

test.beforeEach(async ({ page }) => {
  let ledger = structuredClone(initial);
  ledger.entries[0].isoDate = "2026-10-10";
  ledger.entries[1].balanceCents = 29000;
  await page.route("**/api/ledger", route => route.fulfill({ json: ledger }));
  await page.route("**/api/transactions", async route => {
    const entry = route.request().postDataJSON() as TransactionInput;
    if (route.request().method() === "DELETE") {
      expect(entry).toEqual({ row: 26, revision: "fixture", confirmed: true, expectedBalanceCents: 29000 });
      ledger.entries.shift();
      ledger.balanceCents = ledger.entries[0].balanceCents;
      return route.fulfill({ json: { deleted: true } });
    }
    const cents = Math.round(Number(entry.amount) * 100);
    const signed = entry.action === "spend" ? -cents : cents;
    if (route.request().method() === "PATCH") {
      expect(entry).toMatchObject({ revision: "fixture", row: 26 });
      ledger.balanceCents = ledger.balanceCents! - ledger.entries[0].amountCents! + signed;
      Object.assign(ledger.entries[0], { description: entry.description, date: entry.date, isoDate: entry.date, amountCents: signed, balanceCents: ledger.balanceCents, kind: entry.action });
      return route.fulfill({ json: { saved: true } });
    }
    if (entry.date === "2024-02-29") {
      expect(entry).toMatchObject({ revision: "fixture" });
      ledger.entries[0].balanceCents! += signed;
      ledger.balanceCents = ledger.entries[0].balanceCents;
      ledger.entries.splice(1, 0, { row: 27, date: entry.date, description: entry.description, amountCents: signed, balanceCents: 29000 + signed, kind: entry.action });
      return route.fulfill({ json: { saved: true } });
    }
    ledger = { ...ledger, balanceCents: entry.action === "recount" ? cents : ledger.balanceCents! + signed };
    ledger.entries = [{ row: ledger.entries[0].row + 1, date: entry.date, description: entry.description || "Recounted cash", amountCents: entry.action === "recount" ? null : signed, balanceCents: ledger.balanceCents, kind: entry.action }, ...ledger.entries];
    await route.fulfill({ json: { saved: true } });
  });
  await page.goto("/");
  await expect(page.getByLabel("Current balance")).toContainText("$270.00");
});

test("reviews the saved row, cancels without losing edits and confirms deletion", async ({ page }) => {
  await page.locator(".transaction-row").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Description").fill("Unsaved");
  const remove = dialog.getByRole("button", { name: "Delete transaction" });
  await remove.click();
  await expect(dialog).toContainText("A new book");
  await expect(dialog).toContainText("Spent $20.00");
  await expect(dialog).toContainText("$290.00");
  await dialog.getByRole("button", { name: "Go back" }).click();
  await expect(dialog.getByLabel("Description")).toHaveValue("Unsaved");
  await remove.click();
  await dialog.getByRole("button", { name: "Yes, delete" }).click();
  await expect(page.locator(".history-count")).toContainText("24 entries");
  await expect(page.getByLabel("Current balance")).toContainText("$290.00");
  await expect(page.locator(".transaction-row").first()).toContainText("Earlier entry 1");
  await expect(page.getByText("Your entry was deleted.")).toBeVisible();
});

test("fits the editor and delete action on a small phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.locator(".transaction-row").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Delete transaction" })).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 320, height: 568 });
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "Delete transaction" }).click();
  await expect(dialog.getByRole("button", { name: "Yes, delete" })).toBeInViewport({ ratio: 1 });
});

for (const operation of ["edit", "delete"]) {
  test(`requires reopening after a stale ${operation}`, async ({ page }) => {
    await page.route("**/api/transactions", route => route.fulfill({
      status: 409, json: { code: "STALE_EDIT", error: "Your sheet changed." },
    }));
    await page.locator(".transaction-row").first().click();
    const dialog = page.getByRole("dialog");
    if (operation === "edit") {
      await dialog.getByLabel("Description").fill("New title");
      await dialog.getByRole("button", { name: "Save changes" }).click();
    } else {
      await dialog.getByRole("button", { name: "Delete transaction" }).click();
      await dialog.getByRole("button", { name: "Yes, delete" }).click();
    }
    await expect(dialog.getByRole("alert")).toHaveText("Your sheet changed.");
    await expect(dialog.getByRole("button", { name: /Yes, delete|Save changes|Delete transaction/ })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close and check history" }).click();
    await page.locator(".transaction-row").first().click();
    await expect(dialog.getByRole("button", { name: "Delete transaction" })).toBeEnabled();
  });
}

test("rechecks an open confirmation after a focus refresh", async ({ page }) => {
  await page.getByRole("button", { name: "Recount cash" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Counted total").fill("50");
  await dialog.getByRole("button", { name: "Save entry" }).click();
  await page.route("**/api/ledger", route => route.fulfill({
    json: { ...initial, revision: "changed", balanceCents: 25000 },
  }));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(dialog).toContainText("from $250.00");
  await dialog.getByRole("button", { name: "Confirm and save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Your sheet changed");
  await expect(dialog.getByLabel("Counted total")).toHaveValue("50");
});

test("does not retry an uncertain deletion", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/transactions", async route => { attempts++; await route.abort(); });
  await page.locator(".transaction-row").first().click();
  await page.getByRole("button", { name: "Delete transaction" }).click();
  await page.getByRole("button", { name: "Yes, delete" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("check your history");
  await expect(page.getByRole("button", { name: "Yes, delete" })).toHaveCount(0);
  expect(attempts).toBe(1);
});

test("edits in place and requires confirmation for switching types", async ({ page }) => {
  const row = page.locator(".transaction-row").first();
  await row.click();
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save changes" });
  await expect(save).toBeDisabled();
  await expect(dialog.getByLabel("Date", { exact: true })).toHaveValue("2026-10-10");
  await dialog.getByLabel("Amount").fill("20");
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Description").fill("A second book");
  await dialog.getByLabel("Amount").fill("15.25");
  await dialog.getByLabel("Date", { exact: true }).fill("2026-10-09");
  await expect(dialog).toContainText("$274.75");
  await save.click();
  await expect(row).toContainText("A second book");
  await expect(row).toContainText("2026-10-09");
  await row.click();
  await dialog.getByRole("button", { name: "Add money" }).click();
  await save.click();
  await expect(dialog).toContainText("Switch this entry");
  await dialog.getByRole("button", { name: "Confirm and save" }).click();
  await expect(page.getByLabel("Current balance")).toContainText("$305.25");
  await expect(page.locator(".history-count")).toContainText("25 entries");
});

test("shows history progressively without a spreadsheet-opening link or horizontal overflow", async ({ page }, testInfo) => {
  await expect(page.locator(".transaction-row")).toHaveCount(20);
  await page.screenshot({ path: testInfo.outputPath("dashboard.png") });
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(page.locator(".transaction-row")).toHaveCount(25);
  await expect(page.getByRole("link", { name: /spreadsheet/i })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("sends only the app origin to Google Picker for its website-restricted key", async ({ page }) => {
  const pickerUrl = "https://docs.google.com/picker?referrer-probe=1";
  // Intercept Google's URL so this checks browser behavior without contacting
  // Google or requesting any real credentials.
  await page.route(pickerUrl, route => route.fulfill({ contentType: "text/html", body: "<p>Picker referrer check</p>" }));
  await page.goto("/?private-query=must-not-be-shared");
  const request = page.waitForRequest(pickerUrl);
  await page.evaluate(url => {
    const frame = document.createElement("iframe");
    frame.title = "Picker referrer check";
    frame.src = url;
    document.body.appendChild(frame);
  }, pickerUrl);
  expect(await (await request).headerValue("referer")).toBe("http://localhost:3000/");
});

test("adds money with a backdated entry and literal formula-like description", async ({ page }) => {
  await page.getByRole("button", { name: "Add money" }).click();
  await page.getByLabel("Amount", { exact: true }).fill("12.34");
  await page.getByLabel("Description").fill("=Birthday money");
  await page.getByLabel("Date", { exact: true }).fill("2024-02-29");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByLabel("Current balance")).toContainText("$282.34");
  await expect(page.locator(".transaction-row").first()).toContainText("A new book");
  await expect(page.locator(".transaction-row").nth(1)).toContainText("=Birthday money");
  await expect(page.locator(".transaction-row").nth(1)).toContainText("2024-02-29");
});

test("warns before recording a negative balance", async ({ page }) => {
  await page.getByRole("button", { name: "Spend money" }).click();
  await page.getByLabel("Amount", { exact: true }).fill("300");
  await page.getByLabel("Description").fill("A big purchase");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("dialog")).toContainText("below zero");
  await expect(page.getByLabel("Current balance")).toContainText("$270.00");
  await page.getByRole("button", { name: "Confirm and save" }).click();
  await expect(page.getByLabel("Current balance")).toContainText("-$30.00");
});

test("confirms a zero-dollar recount and displays it as a balance reset", async ({ page }) => {
  await page.getByRole("button", { name: "Recount cash" }).click();
  await page.getByLabel("Counted total").fill("0");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("dialog")).toContainText("from $270.00 to $0.00");
  await page.getByRole("button", { name: "Confirm and save" }).click();
  await expect(page.getByLabel("Current balance")).toContainText("$0.00");
  await expect(page.locator(".transaction-row").first()).toContainText("Balance set");
});

test("preserves a failed draft and requires checking history before retrying an uncertain save", async ({ page }) => {
  await page.route("**/api/transactions", route => route.fulfill({ status: 503, json: { error: "Check history before trying again.", code: "SAVE_UNCERTAIN", uncertain: true } }));
  await page.getByRole("button", { name: "Add money" }).click();
  await page.getByLabel("Amount", { exact: true }).fill("5.25");
  await page.getByLabel("Description").fill("Pocket money");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Check history");
  await page.getByRole("button", { name: "Close and check history" }).click();
  await page.getByRole("button", { name: "Add money" }).click();
  await expect(page.getByLabel("Amount", { exact: true })).toHaveValue("5.25");
  await expect(page.getByLabel("Description")).toHaveValue("Pocket money");
  await expect(page.getByRole("button", { name: "Save entry" })).toHaveCount(0);
});

test("prevents repeated taps during an in-flight save", async ({ page }) => {
  let count = 0;
  await page.route("**/api/transactions", async route => {
    ++count;
    await new Promise(resolve => setTimeout(resolve, 300));
    await route.fulfill({ json: { saved: true } });
  });
  await page.getByRole("button", { name: "Add money" }).click();
  await page.getByLabel("Amount", { exact: true }).fill("5");
  await page.getByLabel("Description").fill("Gift");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(count).toBe(1);
});

test("blocks entries when the latest balance needs repair", async ({ page }) => {
  await page.route("**/api/ledger", route => route.fulfill({ json: { ...initial, balanceCents: null, canWrite: false, problem: "The latest row has no valid balance." } }));
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "no valid balance" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add money" })).toBeDisabled();
});
