import React, { useState } from "react";
import { calculate, money, id } from "../shared/calculations.js";
import { payableAmount } from "../shared/payments.js";
import { Modal, MoneyInput } from "./ui.jsx";
import { PayerPicker } from "./Payers.jsx";
import ItemAssignments from "./ItemAssignments.jsx";
import { request } from "./api.js";
import { ArrowRightLeft, Pencil, Ban } from "lucide-react";

const post = (bill, body) =>
  request("/bills/" + encodeURIComponent(bill) + "/change", {
    method: "POST",
    body,
  });
function Summary({ item: t, name }) {
  return (
    <div className="change-summary">
      <strong>
        {name(t.to)} takes over {money(t.amount)} from {name(t.from)}
      </strong>
      <span>Owed to {name(t.creditor)} before Smart Offset</span>
      <span>
        {name(t.from)} · {money(t.available)} → {money(t.available - t.amount)}
      </span>
      <span>
        {name(t.to)} · {money(t.target)} → {money(t.target + t.amount)}
      </span>
    </div>
  );
}
export function TransferInbox({ state, refresh, offline }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const me = state.user.id;
  const items =
    state.changes?.filter(
      (c) => c.status === "pending" && c.parties.includes(me),
    ) || [];
  const name = (id) => {
    const p = state.transferPeople?.find((p) => p.id === id);
    return p ? p.name + (p.username ? " @" + p.username : "") : "Participant";
  };
  async function respond(c, action) {
    setBusy(true);
    setError("");
    try {
      const result = await post(c.bill, { requestId: c.id, action });
      if (result.status === "expired")
        setError("The balance changed. Request a new transfer.");
      await refresh({ sync: false });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (!items.length && !error) return null;
  return (
    <section className="card bill-tools">
      <h2>Transfer requests</h2>
      {items.map((c) => (
        <article key={c.id}>
          <strong>{c.title}</strong>
          <Summary item={c} name={name} />
          <p>
            Waiting for{" "}
            {[c.to, c.creditor]
              .filter((u) => !c.approvals.some((a) => a.user === u))
              .map(name)
              .join(" and ")}
            . Balances stay unchanged until both approve.
          </p>
          {me !== c.from && !c.approvals.some((a) => a.user === me) && (
            <div className="change-actions">
              <button
                className="button primary"
                disabled={busy || offline}
                onClick={() => respond(c, "accept")}
              >
                {me === c.to ? "Accept responsibility" : "Approve transfer"}
              </button>
              <button
                className="button"
                disabled={busy || offline}
                onClick={() => respond(c, "decline")}
              >
                Decline
              </button>
            </div>
          )}
        </article>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function EditSplit({ bill, user, people, set }) {
  const ride = bill.kind === "ride",
    result = calculate(bill);
  function item(index, fn) {
    set({ items: bill.items.map((x, i) => (i === index ? fn(x) : x)) });
  }
  const toggle = (p) =>
    bill.participants.includes(p)
      ? set({
          participants: bill.participants.filter((x) => x !== p),
          items: bill.items.map((i) => ({
            ...i,
            allocations: i.allocations.filter((a) => a.personId !== p),
          })),
        })
      : set({ participants: [...bill.participants, p] });
  return (
    <>
      <label>
        Bill name
        <input
          value={bill.title}
          maxLength={120}
          onChange={(e) => set({ title: e.target.value })}
        />
      </label>
      <label>
        Date
        <input
          type="date"
          value={bill.date}
          onChange={(e) => set({ date: e.target.value })}
        />
      </label>
      <label>
        Note
        <textarea
          value={bill.note}
          maxLength={500}
          onChange={(e) => set({ note: e.target.value })}
        />
      </label>
      <details>
        <summary>Change amounts, participants or payers</summary>
        <div className="bill-tools">
          <div className="change-actions">
            {people.map((p) => (
              <button
                key={p.id}
                className="button"
                aria-pressed={bill.participants.includes(p.id)}
                onClick={() => toggle(p.id)}
              >
                {p.name} {p.guest ? "· Guest" : p.username && "@" + p.username}
              </button>
            ))}
          </div>
          {ride ? (
            <label>
              Fare
              <MoneyInput
                value={bill.fareCents}
                onChange={(fareCents) => set({ fareCents })}
              />
            </label>
          ) : (
            <>
              {bill.items.map((x, i) => (
                <div key={x.id}>
                  <label>
                    {x.name} × {x.quantity} · Line total
                    <MoneyInput
                      value={
                        x.lineTotalCents ??
                        Math.round(x.unitPriceCents * x.quantity)
                      }
                      onChange={(v) =>
                        item(i, (a) => ({
                          ...a,
                          lineTotalCents: v,
                          unitPriceCents: Math.round(v / a.quantity),
                        }))
                      }
                    />
                  </label>
                  <ItemAssignments
                    item={x}
                    user={user}
                    participants={people.filter((p) =>
                      bill.participants.includes(p.id),
                    )}
                    onChange={(fn) => item(i, fn)}
                  />
                </div>
              ))}
              {!bill.receipts&&["delivery", "service", "tip"].map((k) => (
                <label key={k}>
                  {k[0].toUpperCase() + k.slice(1)}
                  <MoneyInput
                    value={bill[k + "Cents"]}
                    onChange={(v) => set({ [k + "Cents"]: v })}
                  />
                </label>
              ))}
              {!bill.receipts&&["tax", "discount"].map((k) => (
                <label key={k}>
                  {k === "tax" ? "Tax" : "Discount"} · enter a fixed amount to
                  replace current rule
                  <MoneyInput
                    value={result[k]}
                    onChange={(amountCents) =>
                      set({ [k]: { ...bill[k], type: "fixed", amountCents } })
                    }
                  />
                </label>
              ))}
            </>
          )}
          {(ride ? "rideReceiptTotalCents" : "receiptTotalCents") in bill && (
            <label>
              Receipt total (optional)
              <MoneyInput
                optional
                value={
                  ride ? bill.rideReceiptTotalCents : bill.receiptTotalCents
                }
                onChange={(v) =>
                  set({
                    [ride ? "rideReceiptTotalCents" : "receiptTotalCents"]: v,
                  })
                }
              />
            </label>
          )}
          <PayerPicker
            bill={bill}
            result={result}
            people={people}
            change={set}
          />
        </div>
      </details>
      <strong>Bill total · {money(result.total)}</strong>
    </>
  );
}

export default function BillChanges({
  bill,
  user,
  person,
  debts,
  state,
  people,
  offline,
  refresh,
  discard,
}) {
  const [action, setAction] = useState(""),
    [edit, setEdit] = useState(null),
    [preview, setPreview] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [requestId, setId] = useState("");
  const [selected, select] = useState(""),
    [to, choose] = useState(""),
    [amount, enter] = useState(null);
  const options = debts.filter(
    (d) =>
      d.debtor_id === user.id &&
      payableAmount(d) > 0 &&
      person(d.creditor_id).claimed,
  );
  const source = options.find((d) => d.id === selected),
    available = source ? payableAmount(source) : 0;
  const friends = people.filter(
    (p) =>
      state.friendIds?.includes(p.id) &&
      p.claimed &&
      p.id !== source?.creditor_id &&
      p.id !== user.id,
  );
  const name = (u) =>
    state.transferPeople?.find((p) => p.id === u)?.name || person(u).name;
  const history = state.changes?.filter((c) => c.bill === bill.id) || [];
  const owner = bill.creatorId === user.id;
  const transfer = action === "transfer",
    cancel = action === "cancel";
  const start = (a) => {
    setId(id());
    setAction(a);
    setPreview(null);
    setError("");
    setEdit({ ...bill, note: bill.note || "" });
    select(options.length === 1 ? options[0].id : "");
    choose("");
    enter(null);
  };
  async function submit() {
    setBusy(true);
    setError("");
    try {
      const body = { action, requestId, version: bill.version };
      if (transfer) {
        if (!preview) {
          setPreview({
            amount,
            available,
            from: user.id,
            to,
            creditor: source.creditor_id,
            target: debts
              .filter(
                (d) =>
                  d.debtor_id === to && d.creditor_id === source.creditor_id,
              )
              .reduce((n, d) => n + payableAmount(d), 0),
          });
          return;
        }
        Object.assign(body, {
          amount,
          to,
          debtId: selected,
          available: preview.available,
          target: preview.target,
        });
      } else
        Object.assign(body, {
          bill: cancel ? undefined : edit,
          review: preview?.review,
        });
      const response = await post(bill.id, body);
      if (response.review) setPreview(response);
      else {
        setAction("");
        await refresh({ sync: false });
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (bill.status === "draft")
    return owner ? (
      <button disabled={offline} className="button" onClick={discard}>
        Discard draft
      </button>
    ) : null;
  return (
    <section className="bill-tools">
      {bill.note && <p>{bill.note}</p>}
      {bill.status === "published" && (
        <div className="change-actions">
          {!!options.length && (
            <button
              className="button"
              disabled={offline}
              onClick={() => start("transfer")}
            >
              <ArrowRightLeft size={17} />
              Transfer part of what I owe
            </button>
          )}
          {owner && (
            <>
              <button
                className="button"
                disabled={offline}
                onClick={() => start("edit")}
              >
                <Pencil size={16} />
                Edit bill
              </button>
              <button
                className="button danger"
                disabled={offline}
                onClick={() => start("cancel")}
              >
                <Ban size={16} />
                Cancel bill
              </button>
            </>
          )}
        </div>
      )}
      {!!history.length && (
        <details>
          <summary>Bill history · {history.length}</summary>
          {history.map((c) => (
            <p key={c.id}>
              {new Date(c.at).toLocaleDateString()} ·{" "}
              {c.action === "transfer"
                ? name(c.from) +
                  " → " +
                  name(c.to) +
                  " · " +
                  money(c.amount) +
                  " owed to " +
                  name(c.creditor) +
                  " · " +
                  c.status
                : c.action === "cancel"
                  ? "Cancelled"
                  : "Edited"}
            </p>
          ))}
        </details>
      )}
      {action && (
        <Modal
          key={preview ? "review" : "edit"}
          title={
            preview
              ? "Review changes"
              : cancel
                ? "Cancel bill"
                : transfer
                  ? "Transfer part of what I owe"
                  : "Edit bill"
          }
          onClose={() => !busy && setAction("")}
        >
          <div className="bill-tools">
            <strong>{bill.title}</strong>
            {preview ? (
              transfer ? (
                <>
                  <Summary item={preview} name={name} />
                  <p>
                    Both people must approve. You remain responsible until then.
                  </p>
                </>
              ) : (
                <>
                  {cancel ? (
                    <p>
                      Remove these unpaid balances and keep this bill in history
                      as Cancelled.
                    </p>
                  ) : (
                    <p>
                      {edit.title} · {edit.date} ·{" "}
                      {money(calculate(edit).total)} {edit.note}
                    </p>
                  )}
                  {preview.lines.map((l) => (
                    <div
                      className="change-summary"
                      key={JSON.stringify([l.from, l.to])}
                    >
                      <strong>
                        {name(l.from)} → {name(l.to)}
                      </strong>
                      <span>
                        Payable {money(l.old)} → {money(Math.max(0, l.after))}
                      </span>
                      <small>
                        Paid {money(l.paid - l.offset)} · Offset{" "}
                        {money(l.offset)} · Pending {money(l.pending)}
                      </small>
                      {l.records?.map((record, i) => (
                        <small key={i}>
                          {new Date(record.at).toLocaleDateString()} ·{" "}
                          {record.label} · {money(record.amount)}
                        </small>
                      ))}
                      {l.issue && <strong role="alert">{l.issue}</strong>}
                    </div>
                  ))}
                  {preview.transfers.map((t, i) => (
                    <span key={i}>
                      Approved transfer · {name(t.from)} → {name(t.to)} ·{" "}
                      {money(t.amount)}
                    </span>
                  ))}
                  {!!preview.issues.length && (
                    <p role="alert">{[...new Set(preview.issues)].join(" ")}</p>
                  )}
                </>
              )
            ) : transfer ? (
              <>
                <label>
                  Repayment
                  <select
                    value={selected}
                    onChange={(e) => {
                      select(e.target.value);
                      choose("");
                      enter(null);
                    }}
                  >
                    <option value="">Choose who you owe</option>
                    {options.map((d) => (
                      <option key={d.id} value={d.id}>
                        {name(d.creditor_id)} · {money(payableAmount(d))}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  New payer
                  <select value={to} onChange={(e) => choose(e.target.value)}>
                    <option value="">Choose a friend</option>
                    {friends.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} @{p.username}
                      </option>
                    ))}
                  </select>
                </label>
                {source && (
                  <>
                    <label>
                      Transfer amount
                      <MoneyInput optional value={amount} onChange={enter} />
                    </label>
                    <button
                      className="text-button"
                      onClick={() => enter(available)}
                    >
                      Use full balance · {money(available)}
                    </button>
                  </>
                )}
              </>
            ) : cancel ? (
              <p>
                Review unpaid balances before cancelling. Payment history will
                be preserved.
              </p>
            ) : (
              <EditSplit
                bill={edit}
                set={(patch) => setEdit({ ...edit, ...patch })}
                user={user}
                people={people}
              />
            )}
            {error && <p role="alert">{error}</p>}
            {preview && (
              <button
                className="button"
                onClick={() => {
                  setPreview(null);
                  setError("");
                }}
                disabled={busy}
              >
                Go back
              </button>
            )}
            <button
              className="button primary"
              disabled={
                offline ||
                busy ||
                !!preview?.issues?.length ||
                (transfer &&
                  (!to ||
                    !source ||
                    !amount ||
                    amount > available ||
                    !friends.some((p) => p.id === to)))
              }
              onClick={submit}
            >
              {preview
                ? transfer
                  ? "Request transfer"
                  : cancel
                    ? "Confirm cancellation"
                    : "Save changes"
                : "Review changes"}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
