import "server-only";
import { orderRequests } from "./order-requests";
import { validateInsertion } from "./ordering";
import { createHash } from "node:crypto";
import { validateDeletion, validateEdit } from "./edits";
import { dateSerial } from "./transactions";
import type { SheetConnection } from "./config";
import { writesEnabled } from "./config";
import { AppError } from "./errors";
import { parseLedger, type Cell } from "./ledger";
import { buildAppendRequest, requireConfirmation, type ValidatedTransaction } from "./transactions";

export async function googleRequest<T>(token: string, url: string, init: RequestInit = {}, writing = false): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers } });
  } catch {
    throw new AppError(writing ? "SAVE_UNCERTAIN" : "GOOGLE_UNAVAILABLE", writing ? "We could not confirm whether this entry saved. Refresh and check the history before trying again." : "Could not reach Google Sheets. Check your connection and try again.", 503, writing);
  }
  if (!response.ok) {
    if (response.status === 401) throw new AppError("RECONNECT", "Reconnect your Google account to continue.", 401);
    if (response.status === 403 || response.status === 404) throw new AppError("SHEET_ACCESS", "Google could not open your connected sheet. Choose it again to grant access, or ask a parent to check its permissions.", 403);
    throw new AppError(writing && response.status >= 500 ? "SAVE_UNCERTAIN" : "GOOGLE_UNAVAILABLE", writing && response.status >= 500 ? "We could not confirm whether this entry saved. Refresh and check the history before trying again." : "Google could not complete this request. Try again shortly.", 503, writing && response.status >= 500);
  }
  try { return await response.json() as T; }
  catch { throw new AppError(writing ? "SAVE_UNCERTAIN" : "GOOGLE_UNAVAILABLE", writing ? "Check the history before retrying this entry; the save could not be confirmed." : "Google returned an unreadable response. Try again.", 503, writing); }
}

async function readSnapshot(token: string, connection: SheetConnection) {
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.spreadsheetId)}`;
  const metadata = await googleRequest<{ sheets?: { properties: { sheetId: number; title: string } }[] }>(token, `${base}?fields=sheets.properties(sheetId,title)`);
  const tab = metadata.sheets?.find(sheet => sheet.properties.sheetId === connection.sheetId);
  if (!tab) throw new AppError("SHEET_LAYOUT", "The connected spreadsheet tab no longer exists. Ask a parent to update the connection.", 422);
  const range = `'${tab.properties.title.replaceAll("'", "''")}'!A:D`;
  const query = new URLSearchParams({ ranges: range, includeGridData: "true", fields: "sheets(data(startRow,rowData(values(formattedValue,effectiveValue,userEnteredValue))))" });
  const result = await googleRequest<{ sheets?: { data?: { startRow?: number; rowData?: { values?: Cell[] }[] }[] }[] }>(token, `${base}?${query}`);
  const rows = result.sheets?.[0]?.data?.[0]?.rowData || [];
  const ledger = parseLedger(rows, writesEnabled());
  const cells = rows.map(row => row.values?.map(cell => [
    cell.formattedValue, cell.effectiveValue?.numberValue, cell.effectiveValue?.stringValue,
    cell.userEnteredValue?.formulaValue, cell.userEnteredValue?.numberValue, cell.userEnteredValue?.stringValue,
  ]));
  ledger.revision = createHash("sha256").update(JSON.stringify([connection.spreadsheetId, connection.sheetId, cells])).digest("hex");
  return { rows, ledger };
}

export async function readSheet(token: string, connection: SheetConnection) {
  return (await readSnapshot(token, connection)).ledger;
}

export async function editTransaction(token: string, connection: SheetConnection, input: unknown) {
  if (!writesEnabled()) throw new AppError("READ_ONLY", "This sheet is read-only.", 403);
  const { rows, ledger } = await readSnapshot(token, connection);
  const { entry, date, description, value, delta, balances, order, change } = validateEdit(ledger, input);
  const requests: object[] = [];
  function update(columnIndex: number, userEnteredValue: Cell["userEnteredValue"], formatDate = false) {
    requests.push({ updateCells: {
      start: { sheetId: connection.sheetId, rowIndex: entry.row - 1, columnIndex },
      rows: [{ values: [{ userEnteredValue, ...(formatDate && { userEnteredFormat: { numberFormat: { type: "DATE", pattern: "m/d/yy" } } }) }] }],
      fields: formatDate ? "userEnteredValue,userEnteredFormat.numberFormat" : "userEnteredValue",
    } });
  }
  if (date) update(0, { numberValue: dateSerial(date) }, rows[entry.row - 1].values?.[0]?.effectiveValue?.numberValue === undefined);
  if (description !== entry.description) update(3, { stringValue: description });
  if (delta) {
    const cells = rows[entry.row - 1].values!;
    const recount = entry.kind === "recount";
    const unsupported = new AppError("INVALID_EDIT", "This row has an unusual balance or formula. Check it in Google Sheets before changing the amount.", 422);
    if (recount) {
      if (cells[1]?.userEnteredValue || cells[2]?.userEnteredValue?.formulaValue) throw unsupported;
      update(2, { numberValue: value / 100 });
    } else {
      if (cells[1]?.userEnteredValue?.formulaValue) throw unsupported;
      update(1, { numberValue: value / 100 });
    }
    // Leave running formulas intact. Only a literal opening balance may
    // need updating alongside its matching starting amount.
    for (const item of order ? [] : balances) {
      if (item.kind === "recount") continue;
      if (item.balanceCents === null) throw unsupported;
      if (rows[item.row - 1].values?.[2]?.userEnteredValue?.formulaValue) continue;
      if (item.row !== 2 || item.amountCents !== item.balanceCents) throw unsupported;
      update(2, { numberValue: value / 100 });
    }
  }
  if (order) requests.push(...orderRequests(connection.sheetId, rows, order, change));
  await googleRequest(token, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.spreadsheetId)}:batchUpdate`,
    { method: "POST", body: JSON.stringify({ requests }) }, true);
}

export async function deleteTransaction(token: string, connection: SheetConnection, input: unknown) {
  if (!writesEnabled()) throw new AppError("READ_ONLY", "This sheet is read-only.", 403);
  const { rows, ledger } = await readSnapshot(token, connection);
  const { entry, previous, changes, reset } = validateDeletion(ledger, input);
  const { sheetId } = connection;
  const requests: object[] = [{ deleteDimension: {
    range: { sheetId, dimension: "ROWS", startIndex: entry.row - 1, endIndex: entry.row },
  } }];
  const unsupported = new AppError("INVALID_BALANCE", "Check the rows and formulas in Google Sheets before deleting this entry.", 422);
  if (entry.kind === "recount" && rows[entry.row - 1].values?.[1]?.userEnteredValue) throw unsupported;
  if (reset) {
    const cells = rows[reset.row - 1].values;
    if (cells?.[1]?.userEnteredValue || cells?.[2]?.userEnteredValue?.numberValue === undefined) throw unsupported;
  }
  for (const [offset, { next }] of changes.entries()) {
    const cells = rows[next.row - 1].values;
    const formula = cells?.[2]?.userEnteredValue?.formulaValue?.replace(/\s/g, "").toUpperCase();
    const direct = `=C${next.row - 1}+B${next.row}`;
    const relative = "=INDEX(C:C,ROW()-1)+INDEX(B:B,ROW())";
    if (next.row !== entry.row + offset + 1 || next.balanceCents === null ||
        cells?.[1]?.userEnteredValue?.formulaValue || (formula !== direct && formula !== relative)) throw unsupported;
    // Sheets shifts subsequent references automatically. Repair the first
    // surviving formula at its post-delete position in the same batch.
    if (offset === 0 && (!previous || formula === direct || previous.row !== entry.row - 1)) {
      const formulaValue = previous ? `=C${previous.row}+B${entry.row}` : `=B${entry.row}`;
      requests.push({ updateCells: {
        start: { sheetId, rowIndex: entry.row - 1, columnIndex: 2 },
        rows: [{ values: [{ userEnteredValue: { formulaValue } }] }],
        fields: "userEnteredValue",
      } });
    }
  }
  await googleRequest(token, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.spreadsheetId)}:batchUpdate`,
    { method: "POST", body: JSON.stringify({ requests }) }, true);
}

export async function appendTransaction(token: string, connection: SheetConnection, transaction: ValidatedTransaction) {
  if (!writesEnabled()) throw new AppError("READ_ONLY", "Saving is not enabled yet. A parent needs to finish the Google access check first.", 403);
  const { ledger, rows } = await readSnapshot(token, connection);
  if (!ledger.canWrite || ledger.balanceCents === null) throw new AppError("INVALID_BALANCE", ledger.problem || "Repair the sheet balance before saving.", 422);
  const plan = validateInsertion(ledger, transaction);
  if (plan) {
    const requests = orderRequests(connection.sheetId, rows, plan, transaction);
    await googleRequest(token, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.spreadsheetId)}:batchUpdate`,
      { method: "POST", body: JSON.stringify({ requests }) }, true);
    return;
  }
  requireConfirmation(transaction, ledger.balanceCents);
  // appendCells chooses the row on Google's server. The formula refers to its own
  // row, so simultaneous appends never overwrite or use a stale row number.
  await googleRequest(token, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.spreadsheetId)}:batchUpdate`, { method: "POST", body: JSON.stringify(buildAppendRequest(connection.sheetId, transaction)) }, true);
}
