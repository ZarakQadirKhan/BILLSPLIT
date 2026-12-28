import {groupByDay} from './workflow.js';
import React, { useState } from "react";
import { Search } from "lucide-react";
import { money, calculate } from "../shared/calculations.js";
import { pendingAmount, payableAmount } from "../shared/payments.js";
import {
  categories,
  spending,
  friendLedger,
  billMatches,
  matchesQuery,
} from "../shared/insights.js";
import { Avatar } from "./ui.jsx";
import { GroupedBalances } from "./HomeOverview.jsx";
import "./insights.css";

export function Ledger({ onQuickPaid, state, friend, person, open, onBill, offline }) {
  const { events, balance, debts, shared } = friendLedger(state, friend.id);
  const pending = debts.reduce((sum, d) => sum + pendingAmount(d), 0);
  const due = debts
    .filter((d) => d.creditor_id === state.user.id)
    .reduce((s, d) => s + payableAmount(d), 0);
  const [notice, setNotice] = useState("");
  return (
    <div className="insights">
      <div className="insight-total">
        <Avatar person={friend} />
        <div>
          {balance > 0 ? "Owes you" : balance < 0 ? "You owe" : "Net balance"}
          <strong>{money(Math.abs(balance))}</strong>
          {pending > 0 && (
            <small>Includes {money(pending)} awaiting confirmation</small>
          )}
        </div>
      </div>
      {offline&&<small>Last synced balances. Connect for individual payment details.</small>}
      <div className="insight-actions">
        <button
          className="button"
          disabled={offline || friend.pending}
          onClick={() =>
            open({ type: "recordDebt", selectedPerson: friend.id })
          }
        >
          Record a debt
        </button>
        {due > 0 && !friend.guest && (
          <button
            className="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  "Hi " +
                    friend.name +
                    ", your balance in Paisay Dou is " +
                    money(due) +
                    ". Please report your payment in the app.",
                );
                setNotice("Reminder copied.");
              } catch {
                setNotice("Could not copy the reminder.");
              }
            }}
          >
            Copy reminder
          </button>
        )}
        {!friend.guest && (
          <button
            className="button"
            disabled={offline}
            onClick={() => open({ type: "offsets", friend: friend.id })}
          >
            Offset history
          </button>
        )}
      </div>
      {notice && <small role="status">{notice}</small>}
      {events.length>0&&<section className="statement">
        <h3>Running statement</h3>
        <small>+ They owe you · − You owe them</small>
        {groupByDay(events,e=>e.at?new Date(e.at).toLocaleDateString('en-CA'):'').map(([label,rows])=>
          <section key={label}><h4>{label}</h4>
            {rows.map((e,i)=><button key={i} className="statement-line" onClick={()=>onBill(e.billId)}>
              <span>{e.title}<small>{e.at&&new Date(e.at).toLocaleDateString('en-GB',{day:'numeric',month:'short'})} · {e.label==='Original amount'?'Bill':e.label}</small></span>
              <span>{e.value===0?(e.reportedAmount?money(e.reportedAmount):'—'):(e.value>0?'+':'−')+money(Math.abs(e.value))}
                <small>{e.balance===0?'Even':'Net '+(e.balance<0?'−':'+')+money(Math.abs(e.balance))}</small>
              </span>
            </button>)}
          </section>)}
      </section>}
      {["owe", "owed"].map(
        (filter) =>
          debts.some(
            (d) =>
              d[filter === "owe" ? "debtor_id" : "creditor_id"] ===
                state.user.id && payableAmount(d) > 0,
          ) && (
            <GroupedBalances onQuickPaid={onQuickPaid}
              key={filter}
              debts={debts}
              user={state.user}
              person={person}
              bills={state.bills}
              offline={offline}
              filter={filter}
              onOpen={onBill}
              onPaid={(debt) => open({ type: "payment", action: "paid", debt })}
              onReceived={(debt) =>
                open({ type: "payment", action: "received", debt })
              }
            />
          ),
      )}
      <details>
        <summary>Shared bills ({shared.length})</summary>
        {shared.map((b) => (
          <button
            key={b.id}
            className="insight-line"
            onClick={() => onBill(b.id)}
          >
            {b.title}
            <small>{b.date}</small>
          </button>
        ))}
      </details>
      {!events.length && <p>No debts between you yet.</p>}
    </div>
  );
}

export function ActivitySearch({ children, ...props }) {
  const [query, setQuery] = useState("");
  return (
    <>
      <div className="activity-search">
        <Search size={19} aria-hidden="true" />
        <input type="search" aria-label="Search everything"
          placeholder="Search activity, bills, people…"
          value={query} onChange={e=>setQuery(e.target.value)} />
      </div>
      <div className="activity-scroll" key={query.trim()?'results':'updates'}>
        {query.trim() ? <SearchResults {...props} q={query.trim()} /> : children}
      </div>
    </>
  );
}

function SearchResults({ state, people, person, onBill, open, q, events, renderUpdate }) {
  const updates=events.filter(e=>matchesQuery(q,[e.message],new Date(e.created_at).toLocaleDateString("en-CA")));
  const me = state.user.id;
  const contacts = people.filter(
    (p) => p.id !== me && matchesQuery(q, [p.name, "@" + p.username]),
  );
  const bills = state.bills.filter((b) =>
    billMatches(b, q, state.debts, person),
  );
  const payments = (state.repayments || []).filter((p) =>
    matchesQuery(
      q,
      [
        person(p.debtor_id).name,
        person(p.creditor_id).name,
        (p.amount / 100).toFixed(2),
        p.status,
        p.note,
        ...p.allocations.map(
          (a) => state.bills.find((b) => b.id === a.billId)?.title,
        ),
      ],
      new Date(p.created_at).toLocaleDateString("en-CA"),
    ),
  );
  return (
    <div className="insights">
      <small>Try “unpaid”, “inDrive” or “last Friday”.</small>
      {!updates.length && !contacts.length && !bills.length && !payments.length && (
        <p>No matches. Try a shorter search.</p>
      )}
      {!!updates.length && <h3>Updates</h3>}
      {updates.map(renderUpdate)}
      {!!contacts.length && <h3>People</h3>}
      {contacts.map((p) => (
        <button
          className="insight-line"
          key={p.id}
          onClick={() => open({ type: "ledger", id: p.id })}
        >
          <Avatar person={p} />
          {p.name}
          {p.username ? " @" + p.username : ""}
        </button>
      ))}
      {!!bills.length && <h3>Bills</h3>}
      {bills.map((b) => (
        <button
          className="insight-line"
          key={b.id}
          onClick={() => onBill(b.id)}
        >
          <span>
            {b.title || "Untitled draft"}
            <small>
              {b.date} · {b.status}
            </small>
          </span>
          {money(calculate(b).total)}
        </button>
      ))}
      {!!payments.length && <h3>Payments</h3>}
      {payments.map((p) => (
        <button
          className="insight-line"
          key={p.id}
          onClick={() =>
            open({
              type: "ledger",
              id: p.debtor_id === me ? p.creditor_id : p.debtor_id,
            })
          }
        >
          <span>
            {person(p.debtor_id).name} → {person(p.creditor_id).name}
            <small>
              {p.created_at.slice(0, 10)} · {p.status}
            </small>
          </span>
          {money(p.amount)}
        </button>
      ))}
    </div>
  );
}

export function Spending({ state, onBill }) {
  const me = state.user.id,
    key = "paisay-categories:" + me;
  const [overrides, set] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(key)) || {};
    } catch {
      return {};
    }
  });
  const [month, select] = useState(() =>
    new Date().toLocaleDateString("en-CA").slice(0, 7),
  );
  const [year, m] = month.split("-").map(Number);
  const before = new Date(year, m - 2, 1)
    .toLocaleDateString("en-CA")
    .slice(0, 7);
  const current = spending(state.bills, me, month, overrides),
    previous = spending(state.bills, me, before, overrides);
  const frequent = new Map();
  for (const { bill, category } of current.rows)
    if (category === "Food")
      frequent.set(bill.title, (frequent.get(bill.title) || 0) + 1);
  return (
    <div className="insights">
      <label>
        Month
        <input
          type="month"
          value={month}
          onChange={(e) => {
            if (/^\d{4}-\d\d$/.test(e.target.value)) select(e.target.value);
          }}
        />
      </label>
      <div className="insight-total">
        <div>
          Your share<strong>{money(current.total)}</strong>
          <small>
            {money(Math.abs(current.total - previous.total))}{" "}
            {current.total >= previous.total ? "more" : "less"} than {before}
          </small>
        </div>
      </div>
      <small>
        Published expenses only. Loans, repayments and drafts are excluded.
      </small>
      {categories.map((c, i) => (
        <div key={c}>
          <div className="insight-label">
            {c}
            <b>{money(current.totals[c])}</b>
          </div>
          <div className="spend-track">
            <div
              style={{
                width: (100 * current.totals[c]) / (current.total || 1) + "%",
                background: [
                  "#6944eb",
                  "#19ab87",
                  "#f29652",
                  "#e46099",
                  "#8394bc",
                ][i],
              }}
            />
          </div>
        </div>
      ))}
      {[...frequent]
        .filter(([, n]) => n > 1)
        .map(([title, n]) => (
          <small key={title}>
            Repeat food bill · {title} × {n}
          </small>
        ))}
      <h3>Expenses</h3>
      <small>Categories are estimated. Changes stay on this device.</small>
      {current.rows.map(({ bill, share, category }) => (
        <div className="insight-line" key={bill.id}>
          <button className="text-button" onClick={() => onBill(bill.id)}>
            {bill.title} · {money(share)}
          </button>
          <select
            aria-label={"Category for " + bill.title}
            value={category}
            onChange={(e) => {
              const updated = { ...overrides, [bill.id]: e.target.value };
              set(updated);
              try {
                localStorage.setItem(key, JSON.stringify(updated));
              } catch {}
            }}
          >
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
      ))}
    </div>
  );
}
