import "server-only";
import { validateInsertion, type OrderPlan } from "./ordering";
import { validateDeletion, validateEdit } from "./edits";
import type { Ledger } from "./types";
import { localToday } from "./money";
import { requireConfirmation, type ValidatedTransaction } from "./transactions";

// Fictional local-only preview. Never used in production or written to Google.
const initial: Ledger = {
  balanceCents: 27000, canWrite: true, problem: null,
  entries: [
    { row: 6, date: "10/8/26", description: "Books for the weekend", amountCents: -2000, balanceCents: 27000, kind: "spend" },
    { row: 5, date: "10/6/26", description: "Helping in the garden", amountCents: 1500, balanceCents: 29000, kind: "add" },
    { row: 4, date: "10/4/26", description: "Recounted cash", amountCents: null, balanceCents: 27500, kind: "recount" },
    { row: 3, date: "10/2/26", description: "Birthday gift", amountCents: 2500, balanceCents: 28000, kind: "add" },
    { row: 2, date: "10/1/26", description: "Starting my piggybank", amountCents: 25500, balanceCents: 25500, kind: "add" },
  ],
};
const demoGlobal = globalThis as typeof globalThis & { piggybankDemo?: Ledger };
initial.revision = "initial";
for (const entry of initial.entries) {
  entry.isoDate = "2026-10-" + entry.date.split("/")[1].padStart(2, "0");
}
export function deleteDemo(input: unknown) {
  const ledger = readDemo();
  const { entry, changes, balance } = validateDeletion(ledger, input);
  for (const change of changes) change.next.balanceCents = change.balance;
  ledger.entries.splice(ledger.entries.indexOf(entry), 1);
  for (const item of ledger.entries) if (item.row > entry.row) item.row--;
  ledger.balanceCents = balance;
  ledger.revision = crypto.randomUUID();
}

function applyOrder(ledger: Ledger, plan: OrderPlan) {
  ledger.entries = plan.entries.map((item, i) => ({ ...item, row: plan.baseRow + i })).reverse();
  ledger.balanceCents = plan.balance;
  ledger.revision = crypto.randomUUID();
}

export function editDemo(input: unknown) {
  const ledger = readDemo();
  const { entry, date, description, value, delta, balances, balance, change, order } = validateEdit(ledger, input);
  if (order) return applyOrder(ledger, order);
  for (const item of balances) item.balanceCents = item.balanceCents! + delta;
  if (date) entry.date = entry.isoDate = date;
  entry.description = description;
  entry.kind = change.action;
  if (entry.kind !== "recount") entry.amountCents = value;
  ledger.balanceCents = balance;
  ledger.revision = crypto.randomUUID();
}
export function readDemo() { demoGlobal.piggybankDemo ??= structuredClone(initial); return demoGlobal.piggybankDemo; }
export function appendDemo(transaction: ValidatedTransaction) {
  const ledger = readDemo();
  const plan = validateInsertion(ledger, transaction);
  if (plan) return applyOrder(ledger, plan);
  const balance = ledger.balanceCents!;
  requireConfirmation(transaction, balance);
  ledger.revision = crypto.randomUUID();
  const signedAmount = transaction.action === "spend" ? -transaction.cents : transaction.cents;
  ledger.balanceCents = transaction.action === "recount" ? transaction.cents : balance + signedAmount;
  ledger.entries.unshift({ row: (ledger.entries[0]?.row || 1) + 1, isoDate: transaction.date, date: transaction.date || localToday(), description: transaction.description, amountCents: transaction.action === "recount" ? null : signedAmount, balanceCents: ledger.balanceCents, kind: transaction.action });
}
