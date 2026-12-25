import React, { useState } from "react";
import { request } from "./api.js";
import { money } from "../shared/calculations.js";
import { Avatar } from "./ui.jsx";

export default function GroupSettlements({
  state,
  person,
  refresh,
  offline,
  onBill,
}) {
  const me = state.user.id,
    plans = state.groupPlans || [];
  const [selected, set] = useState([me]),
    [busy, wait] = useState(false),
    [error, show] = useState("");
  const pending = plans.filter((p) => p.status === "pending");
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
      if (r.status === "expired")
        show("Balances changed or the review expired. Start a new plan.");
      await refresh();
    } catch (e) {
      show(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <section className="card insights">
      <details open={pending.length > 0 || undefined}>
        <summary>
          Group settlement{" "}
          {pending.length ? " · " + pending.length + " pending" : ""}
        </summary>
        <p>
          Reduce transfers across bills and loans. Choose 3–10 mutual friends
          including yourself. Each person sees their own changes and must
          approve within 24 hours.
        </p>
        {error && <p role="alert">{error}</p>}
        {plans.map((p) => (
          <details
            className="notice"
            key={p.id}
            open={p.status === "pending" || undefined}
          >
            <summary>
              {p.status === "pending"
                ? p.approved.length + " of " + p.members.length + " approved"
                : "Settled"}{" "}
              · {p.at.slice(0, 10)}
            </summary>
            <p>{p.members.map(name).join(", ")}</p>
            <h4>Your original balances</h4>
            {lines(p.before)}
            <h4>Replacement balances</h4>
            {lines(p.after)}
            <small>
              Approval replaces the listed balances once everyone agrees. No
              money moves.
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
          </details>
        ))}
        <details>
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
        </details>
      </details>
    </section>
  );
}
