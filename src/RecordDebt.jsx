import SpeakBill from "./SpeakBill.jsx";
import {
  debtQuestion,
  mergeDebt,
  duplicateWarning,
} from "../shared/debt-agent.js";
import { CREATE_GUEST, resolveParticipant } from "../shared/guests.js";
import React, { useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { id, money } from "../shared/calculations.js";
import { Avatar, Modal, MoneyInput } from "./ui.jsx";
import "./record-debt.css";

export default function RecordDebt({
  people,
  initialDirection,
  initialDebt,
  initialPerson,
  user,
  offline,
  voiceServices,
  bills = [],
  onAddGuest,
  onClose,
  onSubmit,
}) {
  const [draft, setDraft] = useState(() =>
    mergeDebt({ direction: initialDirection, ...(initialPerson ? {personId:initialPerson} : {}) }, initialDebt || {}, people),
  );
  const { personId = "", direction, amountCents = null, note = "" } = draft;
  const [review, setReview] = useState(
    () => !!(initialDebt && personId && direction && amountCents),
  );
  const [guided, setGuided] = useState(!!initialDebt);
  const [listening, setListening] = useState(false);
  const change = (patch) => {
    setReview(false);
    setError("");
    setDraft((d) => ({ ...d, ...patch }));
  };
  const candidates =
    !personId && draft.person
      ? resolveParticipant(draft.person, people).options || []
      : [];
  const duplicate = bills.some(
    (b) =>
      b.directDebt &&
      b.creatorId === user?.id &&
      b.participants.includes(personId) &&
      b.paidBy === (direction === "they_owe" ? user?.id : personId) &&
      b.items[0]?.unitPriceCents === amountCents &&
      Date.parse(b.createdAt) >= Date.now() - 86400000,
  );
  async function createGuest() {
    setBusy(true);
    try {
      const guest = await onAddGuest(draft.person);
      change({ personId: guest.id });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const [requestId] = useState(id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reviewHeading = useRef(null);
  const friend = people.find((person) => person.id === personId);
  const validAmount =
    Number.isSafeInteger(amountCents) &&
    amountCents > 0 &&
    amountCents <= 10000000000;
  async function submit(event) {
    event.preventDefault();
    if (busy || listening || !direction || !friend || !validAmount) return;
    setError("");
    if (!review) {
      setReview(true);
      return;
    }
    setBusy(true);
    try {
      await onSubmit({ direction, personId, amountCents, note, requestId });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  React.useEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);
  const name = friend?.username
    ? `${friend.name} (@${friend.username})`
    : friend?.name;
  return (
    <Modal title="Record a debt" onClose={() => !busy && onClose()}>
      {user && !offline && !busy && (
        <div className="debt-voice-row">
          <span>
            Hold to {review ? "correct" : "describe"} a debt
            <br />
            <small>Urdu, English or both</small>
          </span>
          <SpeakBill
            user={user}
            {...voiceServices}
            onActivity={setListening}
            debtContext={{
              direction: direction || null,
              person: friend?.rawName || friend?.name || draft.person || null,
              amountCents,
              note: note || null,
            }}
            onDebt={(patch) => {
              const next = mergeDebt(draft, patch, people);
              setDraft(next);
              setError("");
              setGuided(true);
              setReview(
                !!(next.direction && next.personId && next.amountCents),
              );
            }}
          />
        </div>
      )}
      {guided && !review && <p role="status">{debtQuestion(draft, friend)}</p>}
      {candidates.length > 0 && (
        <div className="debt-candidates">
          {candidates.map(([key, label]) =>
            key === CREATE_GUEST ? (
              onAddGuest && (
                <button
                  key={key}
                  type="button"
                  className="button"
                  disabled={busy || listening || offline}
                  onClick={createGuest}
                >
                  {label}
                </button>
              )
            ) : (
              <button
                key={key}
                type="button"
                className="button"
                disabled={busy || listening}
                onClick={() => change({ personId: key })}
              >
                {label}
              </button>
            ),
          )}
        </div>
      )}
      {!people.length && !draft.person && (
        <p>Add a friend or describe a debt with a guest by voice.</p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <form
        inert={listening || busy ? true : undefined}
        className="form-stack record-debt"
        onSubmit={submit}
      >
        {review && friend ? (
          <>
            <div className="record-debt-review">
              <Avatar person={friend} />
              <div>
                <h3 ref={reviewHeading} tabIndex={-1}>
                  {direction === "they_owe"
                    ? `${name} owes you`
                    : `You owe ${name}`}
                </h3>
                <strong>{money(amountCents)}</strong>
              </div>
            </div>
            {note.trim() && <p className="record-debt-note">{note.trim()}</p>}
            {duplicate && <p className="notice">{duplicateWarning}</p>}
            <p className="muted">
              {friend.guest
                ? "Private guest debt. No notification will be sent."
                : "This adds the debt to both accounts. Your friend will be notified in Paisay Dou."}
            </p>

            <div className="record-debt-actions">
              <button
                className="button"
                type="button"
                disabled={busy || listening}
                onClick={() => {
                  setReview(false);
                  setError("");
                }}
              >
                Edit details
              </button>
              <button
                className="button primary"
                type="submit"
                disabled={busy || listening}
              >
                {busy ? "Recording…" : "Record debt"}
              </button>
            </div>
          </>
        ) : (
          <>
            <fieldset>
              <legend>Who owes whom?</legend>
              <div className="record-debt-directions">
                <label>
                  <input
                    type="radio"
                    name="debt-direction"
                    value="they_owe"
                    checked={direction === "they_owe"}
                    onChange={() => change({ direction: "they_owe" })}
                  />
                  <ArrowDownLeft size={18} aria-hidden="true" /> They owe me
                </label>
                <label>
                  <input
                    type="radio"
                    name="debt-direction"
                    value="i_owe"
                    checked={direction === "i_owe"}
                    onChange={() => change({ direction: "i_owe" })}
                  />
                  <ArrowUpRight size={18} aria-hidden="true" /> I owe them
                </label>
              </div>
            </fieldset>
            <label>
              Friend
              <select
                value={personId}
                onChange={(event) =>
                  change({ personId: event.target.value, person: null })
                }
                required
              >
                <option value="">Choose a friend</option>
                {people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                    {person.username ? ` (@${person.username})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Amount
              <MoneyInput
                aria-label="Amount"
                value={amountCents}
                onChange={(amountCents) => change({ amountCents })}
                min={0.01}
                max={100000000}
                optional
                required
              />
            </label>
            <label>
              Note (optional)
              <input
                value={note}
                onChange={(event) => change({ note: event.target.value })}
                maxLength={120}
                placeholder="e.g. Doomsday ticket"
              />
            </label>
            <button
              className="button primary"
              type="submit"
              disabled={
                busy || listening || !direction || !friend || !validAmount
              }
            >
              Review debt
            </button>
          </>
        )}
      </form>
    </Modal>
  );
}
