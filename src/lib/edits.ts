import { AppError } from "./errors";
import { planOrder } from "./ordering";
import { validateTransaction } from "./transactions";
import type { Ledger } from "./types";

function findEntry(ledger: Ledger, input: unknown) {
  if (!ledger.canWrite || ledger.balanceCents === null) {
    throw new AppError("READ_ONLY", ledger.problem || "This sheet is read-only.", 403);
  }
  const data = input as Record<string, unknown> | null;
  const index = ledger.entries.findIndex(entry => entry.row === data?.row);
  const entry = ledger.entries[index];
  if (!data || !entry || !ledger.revision || data.revision !== ledger.revision) {
    throw new AppError("STALE_EDIT", "Your sheet changed. Close this window and reopen the entry to review it.", 409);
  }
  return { data, entry, index, currentBalance: ledger.balanceCents };
}

export function planEdit(ledger: Ledger, input: unknown) {
  const { data, entry, index, currentBalance } = findEntry(ledger, input);
  // An omitted date keeps the original cell, including historical text ranges.
  const change = validateTransaction({ ...data, date: data.date === undefined ? "1900-01-01" : data.date });
  const recount = entry.kind === "recount";
  if (entry.balanceCents === null || recount !== (change.action === "recount")) {
    throw new AppError("INVALID_EDIT", "Check the entry type and balance before saving.");
  }
  const value = change.action === "spend" ? -change.cents : change.cents;
  const delta = value - (entry.amountCents ?? entry.balanceCents);
  const description = change.description === entry.description.trim() ? entry.description : change.description;
  const date = data.date !== undefined && change.date !== entry.isoDate ? change.date : undefined;
  const changed = !!date || delta !== 0 || description !== entry.description;
  // History is newest first. A subsequent recount stops the effect of this edit.
  let first = index;
  while (first > 0 && ledger.entries[first - 1].kind !== "recount") first--;
  const balances = ledger.entries.slice(first, index + 1);
  const order = changed ? planOrder(ledger, { ...change, description, date: date ?? entry.isoDate ?? "" }, entry) : null;
  const negative = order?.negative ?? (delta !== 0 && balances.some(item => item.balanceCents !== null && item.balanceCents + delta < 0));
  const switched = entry.kind !== change.action;
  const needsConfirmation = switched || negative || (recount && (delta !== 0 || !!order));
  const balance = order?.balance ?? (currentBalance + (first === 0 ? delta : 0));
  return { entry, change, date, description, value, delta, changed, balances, negative, switched, needsConfirmation, balance, order };
}

export function validateEdit(ledger: Ledger, input: unknown) {
  const edit = planEdit(ledger, input);
  if (!edit.changed) throw new AppError("NO_CHANGE", "Make a change before saving.");
  if (edit.needsConfirmation && (!edit.change.confirmed || edit.change.expectedBalanceCents !== ledger.balanceCents)) {
    throw new AppError("CONFIRMATION_REQUIRED", "Review the balance and confirm this change.", 409);
  }
  return edit;
}

export function planDeletion(ledger: Ledger, input: unknown) {
  const { entry, index, currentBalance } = findEntry(ledger, input);
  if (ledger.entries.length === 1) {
    throw new AppError("LAST_ENTRY", "Keep one entry so your sheet has a starting balance. You can edit it instead.");
  }
  const previous = ledger.entries[index + 1];
  let balance = previous ? previous.balanceCents : 0;
  if (balance === null || entry.balanceCents === null) {
    throw new AppError("INVALID_BALANCE", "Check the balances in Google Sheets before deleting this entry.");
  }
  const changes = [];
  let reset;
  let negative = balance < 0;
  for (let i = index - 1; i >= 0; i--) {
    const next = ledger.entries[i];
    if (next.kind === "recount") {
      reset = next;
      balance = currentBalance;
      break;
    }
    balance += next.amountCents!;
    if (balance < 0) negative = true;
    changes.push({ next, balance });
  }
  return { entry, previous, changes, balance, negative, reset };
}

export function validateDeletion(ledger: Ledger, input: unknown) {
  const plan = planDeletion(ledger, input);
  const data = input as Record<string, unknown>;
  if (data.confirmed !== true || data.expectedBalanceCents !== plan.balance) {
    throw new AppError("CONFIRMATION_REQUIRED", "Review the new balance before deleting this entry.", 409);
  }
  return plan;
}
