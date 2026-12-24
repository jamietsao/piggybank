import { expect, test } from "@playwright/test";

// Exercise real handlers once against the local in-memory ledger. The other
// browser tests intercept requests and never change this shared demo.
test("backdates a spend and moves it past a recount", async ({ page }, info) => {
  test.skip(info.project.name !== "phone");
  await page.goto("/");
  await expect(page.getByText("LOCAL PREVIEW · FICTIONAL DATA")).toBeVisible();
  await expect(page.getByLabel("Current balance")).toContainText("$270.00");
  await page.getByRole("button", { name: "Spend money" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Amount").fill("5");
  await dialog.getByLabel("Description").fill("Ordering test");
  await dialog.getByLabel("Date", { exact: true }).fill("2026-10-03");
  await expect(dialog).toContainText("$270.00");
  await dialog.getByRole("button", { name: "Save entry" }).click();
  const rows = page.locator(".transaction-row");
  await expect(rows.nth(3)).toContainText("Ordering test");
  await expect(rows.nth(3)).toContainText("$275.00 balance");
  await rows.nth(3).click();
  await dialog.getByLabel("Date", { exact: true }).fill("2026-10-09");
  await expect(dialog).toContainText("$265.00");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(rows.first()).toContainText("Ordering test");
  await expect(page.getByLabel("Current balance")).toContainText("$265.00");
  await rows.first().click();
  await dialog.getByLabel("Date", { exact: true }).fill("2026-10-04");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(rows.nth(2)).toContainText("Ordering test");
  await expect(rows.nth(3)).toContainText("RECOUNT");
  await expect(page.getByLabel("Current balance")).toContainText("$265.00");
});
