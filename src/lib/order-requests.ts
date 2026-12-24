import { AppError } from "./errors";
import type { Cell } from "./ledger";
import type { OrderPlan } from "./ordering";
import { buildAppendRequest, type ValidatedTransaction } from "./transactions";

const running = "=INDEX(C:C,ROW()-1)+INDEX(B:B,ROW())";

// Apply edits to the original coordinates first, then move the complete row.
// For inserts, use the same typed cells and formats as an ordinary append.
export function orderRequests(sheetId: number, rows: { values?: Cell[] }[], plan: OrderPlan, change: ValidatedTransaction) {
  const { original, destination, affected, firstRow, baseRow, reset } = plan;
  const invalid = new AppError("INVALID_BALANCE", "Check the amounts and running balance formulas in Google Sheets before reordering.", 422);
  const requests: object[] = [];
  if (original) {
    requests.push({ moveDimension: {
      source: { sheetId, dimension: "ROWS", startIndex: original.row - 1, endIndex: original.row },
      // Google expects the destination index before removing the source.
      destinationIndex: destination - 1 + Number(destination > original.row),
    } });
  } else {
    const { rows: values, fields } = buildAppendRequest(sheetId, change).requests[0].appendCells;
    requests.push({ insertDimension: {
      range: { sheetId, dimension: "ROWS", startIndex: destination - 1, endIndex: destination },
      inheritFromBefore: destination > baseRow,
    } }, { updateCells: { start: { sheetId, rowIndex: destination - 1, columnIndex: 0 }, rows: values, fields } });
  }

  // Validate the chain before sending anything. Fixed recounts move intact
  // and stop propagation. Never silently replace an unfamiliar formula.
  for (const item of reset ? [...affected, reset] : affected) {
    if (!item.row) continue;
    const cells = rows[item.row - 1].values!;
    const amount = cells[1]?.userEnteredValue;
    const balance = cells[2]?.userEnteredValue;
    if (item.kind === "recount") {
      if (amount || balance?.numberValue === undefined) throw invalid;
      continue;
    }
    if (amount?.numberValue === undefined) throw invalid;
    const formula = balance?.formulaValue?.toUpperCase().replace(/\s/g, "");
    const opening = item.row === baseRow &&
      (formula === `=B${baseRow}` || balance?.numberValue === amount.numberValue);
    if (!opening && formula !== running && formula !== `=C${item.row - 1}+B${item.row}`) throw invalid;
  }

  // Explicit references follow moved cells. Reconnect rows whose logical
  // predecessor changes, and handle the opening row without a prior balance.
  affected.forEach((item, offset) => {
    if (item.kind === "recount") return;
    const row = firstRow + offset;
    const prior = affected[offset - 1];
    if (row !== baseRow && (!item.row || (prior && prior.row && prior.row + 1 === item.row))) return;
    const formulaValue = row === baseRow ? `=B${row}` : running;
    requests.push({ updateCells: {
      start: { sheetId, rowIndex: row - 1, columnIndex: 2 },
      rows: [{ values: [{ userEnteredValue: { formulaValue } }] }],
      fields: "userEnteredValue",
    } });
  });
  return requests;
}
