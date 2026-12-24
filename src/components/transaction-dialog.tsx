"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Check, Scale, X } from "lucide-react";
import { formatMoney, localToday } from "@/lib/money";
import { validateTransaction } from "@/lib/transactions";
import type { Action, ApiError, Ledger, LedgerEntry } from "@/lib/types";
import { planEdit } from "@/lib/edits";

const titles = { add: "Add a little money", spend: "Record something you spent", recount: "Count what’s in your piggybank" };

export function TransactionDialog({ edit, action, balanceCents, onClose, onSaved, onRefresh }: {
  edit?: { ledger: Ledger; entry: LedgerEntry };
  action: Action | null; balanceCents: number | null; onClose: () => void; onSaved: () => Promise<void>; onRefresh: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const previousAction = useRef<Action | null>(null);
  const submitting = useRef(false);
  const [kind, setKind] = useState(action);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [date, setDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [uncertain, setUncertain] = useState(false);

  useEffect(() => {
    if (action) {
      if (edit) {
        const { entry } = edit;
        setAmount((Math.abs(entry.amountCents ?? entry.balanceCents!) / 100).toFixed(2));
        setDescription(entry.description);
        setDate(entry.isoDate ?? "");
      } else if (previousAction.current !== action) {
        setAmount(""); setDescription(""); setDate(localToday()); setError(null); setConfirming(false);
      }
      previousAction.current = action;
      if (!edit && !date) setDate(localToday());
      dialog.current?.showModal();
    } else dialog.current?.close();
  // Preserve the draft when closing and reopening the same action.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, edit]);

  const currentAction = (edit ? kind : action) || previousAction.current || "add";
  const Icon = currentAction === "add" ? ArrowDownLeft : currentAction === "spend" ? ArrowUpRight : Scale;
  const draft = { action: currentAction, amount, description, date, confirmed: confirming, expectedBalanceCents: balanceCents };
  const input = edit ? { ...draft, row: edit.entry.row, revision: edit.ledger.revision,
    date: date || (edit.entry.isoDate ? "" : undefined) } : draft;
  let nextBalance = balanceCents;
  let preview: ReturnType<typeof planEdit> | undefined;
  try {
    if (edit) {
      preview = planEdit(edit.ledger, input);
      nextBalance = preview.balance;
    } else if (balanceCents !== null) {
      const parsed = validateTransaction(input);
      nextBalance = currentAction === "recount" ? parsed.cents : balanceCents + (currentAction === "spend" ? -parsed.cents : parsed.cents);
    }
  } catch { /* Preview appears once the fields are valid. */ }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting.current || uncertain || balanceCents === null) return;
    setError(null);
    try {
      if (edit && !planEdit(edit.ledger, input).changed) return;
      const needsConfirmation = preview ? preview.needsConfirmation :
        currentAction === "recount" || (currentAction === "spend" && nextBalance! < 0);
      if (!edit) validateTransaction(input);
      if (!confirming && needsConfirmation) { setConfirming(true); return; }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Check your entry."); return; }
    submitting.current = true;
    setSaving(true);
    try {
      const response = await fetch("/api/transactions", { method: edit ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal: AbortSignal.timeout(25_000) });
      const result = await response.json() as ApiError & { saved?: boolean };
      if (!response.ok) {
        setError(result.error || "Could not save your entry.");
        setConfirming(false);
        if (result.uncertain || response.status >= 500) { setUncertain(true); await onRefresh(); }
        if (result.code === "CONFIRMATION_REQUIRED" || result.code === "STALE_EDIT") await onRefresh();
        return;
      }
      if (!result.saved) throw new Error("Unconfirmed save");
      setAmount(""); setDescription(""); setDate(localToday()); setConfirming(false);
      onClose();
      await onSaved();
    } catch {
      setError("We couldn’t confirm whether this entry saved. Close this window, refresh, and check your history before trying again.");
      setUncertain(true);
      setConfirming(false);
      await onRefresh();
    } finally { submitting.current = false; setSaving(false); }
  }

  return <dialog ref={dialog} className="transaction-dialog" aria-labelledby={edit ? "edit-transaction-title" : "transaction-title"} onCancel={event => { if (saving) event.preventDefault(); else onClose(); }}>
    <div className="dialog-top"><span className={`action-symbol ${currentAction}`}><Icon size={24} /></span><button type="button" className="icon-button" aria-label="Close entry" disabled={saving} onClick={onClose}><X size={21} /></button></div>
    <h2 id={edit ? "edit-transaction-title" : "transaction-title"}>{edit ? currentAction === "recount" ? "Edit recount" : "Edit transaction" : titles[currentAction]}</h2>
    {!edit && <p className="dialog-description">{currentAction === "recount" ? "Count your cash, then enter the total here. This becomes your new balance." : currentAction === "add" ? "A gift, pocket money, or a job well done." : "What did you use your money for?"}</p>}
    <form onSubmit={submit}>
      <fieldset disabled={saving || confirming || uncertain}>
        {edit && currentAction !== "recount" && <div className="edit-kind" role="group" aria-label="Transaction type">
          <button type="button" className="button add" aria-pressed={currentAction === "add"} onClick={() => setKind("add")}><ArrowDownLeft size={17}/>Add money</button>
          <button type="button" className="button spend" aria-pressed={currentAction === "spend"} onClick={() => setKind("spend")}><ArrowUpRight size={17}/>Spend money</button>
        </div>}
        <label htmlFor={edit ? "edit-amount" : "amount"}>{currentAction === "recount" ? "Counted total" : "Amount"}</label>
        <div className="amount-input"><span aria-hidden="true">$</span><input id={edit ? "edit-amount" : "amount"} name="amount" inputMode="decimal" type="text" autoComplete="off" placeholder="0.00" required value={amount} onChange={event => setAmount(event.target.value)} maxLength={9} /></div>
        <label htmlFor={edit ? "edit-description" : "description"}>{currentAction === "recount" ? "Note (optional)" : "Description"}</label>
        <input id={edit ? "edit-description" : "description"} name="description" type="text" placeholder={currentAction === "add" ? "e.g. Birthday money" : currentAction === "spend" ? "e.g. A new book" : "e.g. Counted my coins, too"} required={currentAction !== "recount"} maxLength={500} value={description} onChange={event => setDescription(event.target.value)} />
        <label htmlFor={edit ? "edit-date" : "date"}>Date</label>
        {edit && !edit.entry.isoDate && <p className="dialog-description">Leave blank to keep “{edit.entry.date || "No date recorded"}”.</p>}
        <input id={edit ? "edit-date" : "date"} name="date" type="date" required={!edit || !!edit.entry.isoDate} min="1900-01-01" max="9999-12-31" value={date} onChange={event => setDate(event.target.value)} />
      </fieldset>
      {nextBalance !== null && <div className="balance-preview"><span>{edit ? "Current balance after edit" : currentAction === "recount" ? "New balance" : "Balance after this entry"}</span><strong>{formatMoney(nextBalance)}</strong></div>}
      {confirming && <div className="notice warning" role="status">{preview ? <>
        {preview.switched && `Switch this entry to ${currentAction === "add" ? "Add money" : "Spend money"}? `}
        {currentAction === "recount" && `Change the counted total from ${formatMoney(preview.entry.balanceCents!)} to ${formatMoney(preview.value)}? `}
        {preview.negative && "A balance in your history will be below zero. Save anyway?"}
      </> : currentAction === "recount" ? `Your balance will change from ${formatMoney(balanceCents!)} to ${formatMoney(nextBalance!)}. Save this recount?` : `This will take your balance below zero, to ${formatMoney(nextBalance!)}. Save it anyway?`}</div>}
      {error && <div className="notice error" role="alert">{error}</div>}
      {uncertain ? <div className="uncertain-actions"><button type="button" className="button secondary" onClick={onClose}>Close and check history</button><button type="button" className="text-button" onClick={() => { setUncertain(false); setError(null); }}>I checked; this entry wasn’t saved</button></div> : <div className="dialog-actions">{confirming && <button type="button" className="button secondary" disabled={saving} onClick={() => setConfirming(false)}>Go back</button>}<button type="submit" className="button primary" disabled={saving || balanceCents === null || (!!edit && preview?.changed === false)}><Check size={18} />{saving ? "Saving…" : confirming ? "Confirm and save" : edit ? "Save changes" : "Save entry"}</button></div>}
    </form>
  </dialog>;
}
