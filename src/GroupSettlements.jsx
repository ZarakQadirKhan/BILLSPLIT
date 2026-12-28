import React, { useState } from "react";
import { request } from "./api.js";
import { money } from "../shared/calculations.js";
import { Avatar } from "./ui.jsx";

export default function GroupSettlements({
  planId,
  state,
  person,
  refresh,
  offline,
  onBill,
}) {
  const me = state.user.id,
    plans = (state.groupPlans || []).filter(p=>!planId || p.id===planId);
  const [selected, set] = useState([me]),
    [busy, wait] = useState(false),
    [error, show] = useState("");
  const pending = plans.filter((p) => p.status === "pending");
  const Panel = planId ? "div" : "details";
  const Heading = planId ? "strong" : "summary";
  const name = (id) =>
    id === me
      ? "You"
      : person(id).name +
        (person(id).username ? " @" + person(id).username : "");
  const lines = (rows) =>
    rows.length ? (
      rows.map((l, i) => (
        <div key={i} className="insight-line">
          <span>
            {name(l.from)} → {name(l.to)}
            {l.billId && (
              <button className="text-button" onClick={() => onBill(l.billId)}>
                {state.bills.find((b) => b.id === l.billId)?.title ||
                  "View bill"}
              </button>
            )}
          </span>
          <b>{money(l.amount)}</b>
        </div>
      ))
    ) : (
      <p>Nothing to pay or receive.</p>
    );
  async function submit(id, action) {
    wait(true);
    show("");
    try {
      const r = await request("/group-plans" + (id ? "/" + id : ""), {
        method: "POST",
        body: id ? { action } : { members: selected },
      });
      if (!id) set([me]);
      if (r.status === "declined") show("Plan declined. No balances changed.");
      if (r.status === "expired")
        show("Balances changed or the review expired. Start a new plan.");
      await refresh();
    } catch (e) {
      show(e.message);
    } finally {
      wait(false);
    }
  }
  if (planId && !plans.length) return <p role="status">{error || (offline
    ? "Reconnect to review this settlement."
    : "This plan is no longer available. Check Payments for your latest balances.")}</p>;
  return (
    <section className={planId ? "insights" : "card insights"}>
      <Panel open={!planId && pending.length > 0 || undefined}>
        {!planId && <summary>
          Group settlement{" "}
          {pending.length ? " · " + pending.length + " pending" : ""}
        </summary>}
        {!planId && <p>
          Reduce transfers across bills and loans. Choose 3–10 mutual friends
          including yourself. Each person sees their own changes and must
          approve within 24 hours.
        </p>}
        {error && <p role="alert">{error}</p>}
        {plans.map((p) => (
          <Panel
            className="group-review"
            key={p.id}
            open={!planId && p.status === "pending" || undefined}
          >
            <Heading>
              {p.status === "pending"
                ? p.approved.length + " of " + p.members.length + " approved"
                : "Settled"}{" "}
              {!planId && " · "+p.at.slice(0, 10)}
            </Heading>
            <p>{p.members.map(name).join(", ")}</p>
            {p.status==="pending" && <>
              <strong>{p.originalTransfers} transfers → {p.replacementTransfers} for the group</strong>
              <small>Everyone must approve by {new Date(p.expires).toLocaleString([], {day:"numeric",month:"short",hour:"numeric",minute:"2-digit"})}.</small>
            </>}
            <h4>Your original balances</h4>
            {lines(p.before)}
            <h4>Replacement balances</h4>
            {lines(p.after)}
            <small>
              {p.status==="pending"
                ? "Balances only change if everyone approves. No money moves."
                : "Everyone approved. The new balances have been applied."}
            </small>
            {p.status === "pending" && (
              <div className="insight-actions">
                <button
                  className="button primary"
                  disabled={offline || busy || p.approved.includes(me)}
                  onClick={() => submit(p.id, "approve")}
                >
                  {p.approved.includes(me) ? "Approved" : "Approve changes"}
                </button>
                <button
                  className="button"
                  disabled={offline || busy}
                  onClick={() => submit(p.id, "decline")}
                >
                  Decline
                </button>
              </div>
            )}
          </Panel>
        ))}
        {!planId && <details>
          <summary>New group plan</summary>
          {state.people
            .filter((p) => p.claimed && state.friendIds?.includes(p.id))
            .map((p) => (
              <button
                className="insight-line"
                key={p.id}
                aria-pressed={selected.includes(p.id)}
                onClick={() =>
                  set(
                    selected.includes(p.id)
                      ? selected.filter((id) => id !== p.id)
                      : [...selected, p.id],
                  )
                }
              >
                <Avatar person={p} />
                {name(p.id)}
                <strong>{selected.includes(p.id) ? "✓" : "+"}</strong>
              </button>
            ))}
          <button
            className="button primary full"
            disabled={
              offline || busy || selected.length < 3 || selected.length > 10
            }
            onClick={() => submit()}
          >
            Send plan for review ({selected.length})
          </button>
          <small>
            Everyone selected gets an in-app request. You’ll also review before
            approving.
          </small>
        </details>}
      </Panel>
    </section>
  );
}
