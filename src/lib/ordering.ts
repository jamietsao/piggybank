import { AppError } from "./errors";
import type { Ledger, LedgerEntry } from "./types";
import type { ValidatedTransaction } from "./transactions";

// Plan against the same oldest-first sequence that Sheets uses. Keep original
// row numbers for the batch and calculate the final positions separately.
export function planOrder(ledger: Ledger, change: ValidatedTransaction, original?: LedgerEntry) {
  const entries = ledger.entries.slice().reverse();
  const from = original ? entries.indexOf(original) : entries.length;
  if (original) entries.splice(from, 1);
  const date = change.date;
  let to = from;
  if (date) {
    const sameDate = original?.isoDate === date;
    const misplaced = sameDate && entries.some((item, i) =>
      item.isoDate && (i < from ? item.isoDate > date : item.isoDate < date));
    if (!sameDate || misplaced) {
      // Ignore unparseable historical dates as anchors. Only move the
      // selected row, leaving unrelated legacy disorder alone.
      const lastEqual = entries.findLastIndex(item => item.isoDate === date);
      const later = entries.findIndex((item, i) => (sameDate || i > lastEqual) && item.isoDate && item.isoDate > date);
      to = later < 0 ? entries.length : later;
      if (sameDate) {
        const equalBefore = entries.findLastIndex((item, i) => i < from && item.isoDate === date);
        const equalAfter = entries.findIndex((item, i) => i >= from && item.isoDate === date);
        to = Math.max(to, equalBefore + 1);
        if (equalAfter >= 0) to = Math.min(to, equalAfter);
      }
    }
  }
  if (to === from) return null;

  const start = Math.min(from, to);
  const end = original ? Math.max(from, to) : to;
  const amount = change.action === "recount" ? null : change.action === "spend" ? -change.cents : change.cents;
  const selected: LedgerEntry = {
    row: original?.row ?? 0, kind: change.action, description: change.description,
    date: date || original!.date, isoDate: date || original?.isoDate,
    amountCents: amount, balanceCents: amount === null ? change.cents : null,
  };
  entries.splice(to, 0, selected);
  const baseRow = ledger.entries.at(-1)!.row;
  let balance = start === 0 ? 0 : entries[start - 1].balanceCents;
  const invalid = new AppError("INVALID_BALANCE", "Check for gaps or missing balances in Google Sheets before moving this entry.", 422);
  if (balance === null) throw invalid;
  let negative = false;
  let stop = start;
  for (; stop < entries.length; stop++) {
    const item = entries[stop];
    if (stop > end && item.kind === "recount") break;
    if (item !== selected && item.balanceCents === null) throw invalid;
    balance = item.amountCents === null ? item.balanceCents! : balance + item.amountCents;
    if (balance < 0) negative = true;
    entries[stop] = { ...item, balanceCents: balance };
  }
  const affected = entries.slice(start, stop);
  for (let i = Math.max(0, start - 1); i < Math.min(stop + 1, ledger.entries.length); i++) {
    if (ledger.entries[ledger.entries.length - 1 - i].row !== baseRow + i) throw invalid;
  }
  const firstRow = baseRow + start;
  const destination = baseRow + to;
  return { entries, affected, start, firstRow, destination, negative, balance: entries.at(-1)!.balanceCents!,
    original, reset: entries[stop], baseRow };
}

export type OrderPlan = NonNullable<ReturnType<typeof planOrder>>;

export function validateInsertion(ledger: Ledger, change: ValidatedTransaction) {
  const plan = planOrder(ledger, change);
  if (change.confirmed && change.revision && change.revision !== ledger.revision) {
    throw new AppError("CONFIRMATION_REQUIRED", "Your sheet changed. Review the updated balance and confirm again.", 409);
  }
  if (!plan) return null;
  if (!ledger.revision || ledger.revision !== change.revision) {
    throw new AppError("STALE_EDIT", "Your sheet changed. Review the refreshed balance and try again.", 409);
  }
  if ((change.action === "recount" || plan.negative) &&
      (!change.confirmed || change.expectedBalanceCents !== ledger.balanceCents)) {
    throw new AppError("CONFIRMATION_REQUIRED", "Review the updated balance and confirm this entry.", 409);
  }
  return plan;
}
