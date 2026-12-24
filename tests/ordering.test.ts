import { expect, it } from "vitest";
import { parseLedger } from "@/lib/ledger";
import { planOrder, validateInsertion } from "@/lib/ordering";
import { orderRequests } from "@/lib/order-requests";
import { validateTransaction } from "@/lib/transactions";
import { validateEdit } from "@/lib/edits";

const num = (numberValue: number) => ({ effectiveValue: { numberValue }, userEnteredValue: { numberValue } });
const rows = [
  { values: ["Date", "Amount", "Balance", "Description"].map(formattedValue => ({ formattedValue })) },
  { values: [{ formattedValue: "1/1/26" }, num(100), num(100)] },
  { values: [{ formattedValue: "1/3/2026" }, num(-20), { ...num(80), userEnteredValue: { formulaValue: "=C2+B3" } }] },
  { values: [{ formattedValue: "2026-01-05" }, {}, num(90)] },
  { values: [{ formattedValue: "1/7/26" }, num(10), { ...num(100), userEnteredValue: { formulaValue: "=C4+B5" } }] },
];
const ledger = { ...parseLedger(rows), revision: "ok" };
const input = { date: "2026-01-03", description: "=literal", action: "spend", amount: "5", revision: "ok" };
const transaction = validateTransaction(input);

it("inserts after ties, stopping at the next fixed count", () => {
  const plan = validateInsertion(ledger, transaction)!;
  expect(plan.destination).toBe(4);
  expect(plan.entries.map(item => item.balanceCents)).toEqual([10000, 8000, 7500, 9000, 10000]);
  expect(plan.affected).toHaveLength(1);
  const requests = orderRequests(9, rows, plan, transaction);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ insertDimension: { range: { sheetId: 9, startIndex: 3, endIndex: 4 } } });
  expect(requests[1]).toMatchObject({ updateCells: { start: { rowIndex: 3 }, rows: [{ values: [
    {}, { userEnteredValue: { numberValue: -5 } }, {}, { userEnteredValue: { stringValue: "=literal" } },
  ] }] } });
});

it("moves a spend later across a reset and updates the current balance", () => {
  const edit = validateEdit(ledger, { ...input, row: 3, date: "2026-01-08" });
  expect(edit.balance).toBe(9500);
  const requests = orderRequests(9, rows, edit.order!, edit.change);
  expect(requests[0]).toMatchObject({ moveDimension: { source: { startIndex: 2, endIndex: 3 }, destinationIndex: 5 } });
  expect(requests[1]).toMatchObject({ updateCells: { start: { rowIndex: 4, columnIndex: 2 } } });
});

it("moves an add earlier across a recount, keeping the recount fixed", () => {
  const edit = validateEdit(ledger, { ...input, row: 5, action: "add", amount: "10", date: "2026-01-02" });
  expect(edit.order!.entries.map(item => item.balanceCents)).toEqual([10000,11000,9000,9000]);
  const requests = orderRequests(9, rows, edit.order!, edit.change);
  expect(requests[0]).toMatchObject({ moveDimension: { destinationIndex: 2 } });
  expect(requests.slice(1)).toMatchObject([2, 3].map(rowIndex => ({ updateCells: { start: { rowIndex } } })));
});

it("repositions a misplaced entry after a description edit and leaves equal dates stable", () => {
  const copy = structuredClone(ledger);
  const edit = { ...input, action: "add", row: 5, amount: "10", date: "2026-01-02" };
  copy.entries[0].isoDate = edit.date;
  expect(validateEdit(copy, edit).order?.destination).toBe(3);
  copy.entries[0].isoDate = "2026-01-05";
  expect(validateEdit(copy, { ...edit, date: "2026-01-05" }).order).toBeNull();
});

it("requires confirmation for moving a recount or producing a negative historical balance", () => {
  const change = { ...input, action: "recount", row: 4, amount: "90", date: "2026-01-09" };
  expect(() => validateEdit(ledger, change)).toThrow(/confirm/);
  expect(validateEdit(ledger, { ...change, confirmed: true, expectedBalanceCents: 10000 }).balance).toBe(9000);
  expect(() => validateInsertion(ledger, { ...transaction, cents: 9000 })).toThrow(/confirm/);
  expect(() => validateInsertion(ledger, { ...transaction, revision: "stale" })).toThrow(/changed/);
});

it("requires fresh consent when a confirmed recount becomes an append after a refresh", () => {
  const change = { ...transaction, date: "2026-01-10", action: "recount" as const, confirmed: true, revision: "old" };
  expect(() => validateInsertion(ledger, change)).toThrow(/confirm again/);
});

it("handles inserts before the opening amount and leaves ordinary appends alone", () => {
  const first = { ...transaction, date: "2025-12-31", action: "add" as const };
  const plan = planOrder(ledger, first)!;
  const requests = orderRequests(9, rows, plan, first);
  expect(requests[2]).toMatchObject({ updateCells: { start: { rowIndex: 1 }, rows: [{ values: [{ userEnteredValue: { formulaValue: "=B2" } }] }] } });
  expect(requests[3]).toMatchObject({ updateCells: { start: { rowIndex: 2 } } });
  expect(planOrder(ledger, { ...transaction, date: "2026-01-07" })).toBeNull();
});

it("preserves an ambiguous date and blocks unexpected fixed balances", () => {
  const copy = structuredClone(rows);
  copy[2].values[0] = { formattedValue: "1/2/26–1/3/26" };
  copy[2].values[2] = num(80);
  const source = parseLedger(copy);
  expect(source.entries[2].isoDate).toBeUndefined();
  const plan = planOrder(source, { ...transaction, date: "2025-12-31" })!;
  expect(() => orderRequests(9, copy, plan, transaction)).toThrow(/formulas/);
});
