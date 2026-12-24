import { expect, it } from "vitest";
import { planEdit, validateEdit } from "@/lib/edits";
import type { Ledger } from "@/lib/types";

const ledger: Ledger = {
  revision: "v1", balanceCents: 600, canWrite: true, problem: null,
  entries: [
    { row: 4, amountCents: -400, balanceCents: 600, kind: "spend", description: "Book", date: "Jan 4" },
    { row: 3, amountCents: null, balanceCents: 1000, kind: "recount", description: "Count", date: "Jan 3" },
    { row: 2, amountCents: 500, balanceCents: 500, kind: "add", description: "Gift", date: "Jan 1" },
  ],
};
const draft = { row: 4, action: "spend", description: "Book", amount: "4.00", revision: "v1" };

it("stops changes at a later recount", () => {
  const result = validateEdit(ledger, { ...draft, row: 2, action: "add", amount: "8" });
  expect(result.balance).toBe(600);
  expect(result.balances.map(entry => entry.row)).toEqual([2]);
});
it("rejects no-ops, invalid dates and conversions to recounts", () => {
  expect(() => validateEdit(ledger, draft)).toThrow(/Make a change/);
  expect(() => validateEdit(ledger, { ...draft, date: "2026-02-29" })).toThrow(/date/);
  expect(() => validateEdit(ledger, { ...draft, action: "recount" })).toThrow(/type/);
});
it.each([
  [{ ...draft, action: "add" }, 1400],
  [{ ...draft, amount: "12" }, -200],
  [{ ...draft, row: 3, action: "recount", amount: "0" }, -400],
])("requires confirmation for sensitive edits", (input, balance) => {
  expect(planEdit(ledger, input).balance).toBe(balance);
  expect(() => validateEdit(ledger, input)).toThrow(/confirm/);
  expect(validateEdit(ledger, { ...input, confirmed: true, expectedBalanceCents: 600 }).balance).toBe(balance);
});
