import { AppError } from "./errors";
import { validateTransaction } from "./transactions";
import type { Ledger } from "./types";

export function planEdit(ledger: Ledger, input: unknown) {
  if (!ledger.canWrite || ledger.balanceCents === null) {
    throw new AppError("READ_ONLY", ledger.problem || "This sheet is read-only.", 403);
  }
  const data = input as Record<string, unknown> | null;
  const index = ledger.entries.findIndex(entry => entry.row === data?.row);
  const entry = ledger.entries[index];
  if (!data || !entry || !ledger.revision || data.revision !== ledger.revision) {
    throw new AppError("STALE_EDIT", "Your sheet changed. Close this window and reopen the entry to review it.", 409);
  }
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
  const negative = delta !== 0 && balances.some(item => item.balanceCents !== null && item.balanceCents + delta < 0);
  const switched = entry.kind !== change.action;
  const needsConfirmation = switched || negative || (recount && delta !== 0);
  const balance = ledger.balanceCents + (first === 0 ? delta : 0);
  return { entry, change, date, description, value, delta, changed, balances, negative, switched, needsConfirmation, balance };
}

export function validateEdit(ledger: Ledger, input: unknown) {
  const edit = planEdit(ledger, input);
  if (!edit.changed) throw new AppError("NO_CHANGE", "Make a change before saving.");
  if (edit.needsConfirmation && (!edit.change.confirmed || edit.change.expectedBalanceCents !== ledger.balanceCents)) {
    throw new AppError("CONFIRMATION_REQUIRED", "Review the balance and confirm this change.", 409);
  }
  return edit;
}
