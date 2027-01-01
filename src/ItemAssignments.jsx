import {ParticipantName} from './Avatar.jsx';
import React, { useState } from "react";
import { Check, CupSoda, Minus, Soup, Users, Utensils, X } from "lucide-react";
import { money } from "../shared/calculations.js";
import {
  assignedQuantity,
  equalAllocations,
  setQuantity,
  tapAssignment,
} from "../shared/allocations.js";
import { Avatar, NumberInput } from "./ui.jsx";

export default function ItemAssignments({
  autoCollapse = false,
  focusRef,
  item,
  participants,
  user,
  onChange,
  onSeparate,
}) {
  const [sharing, setSharing] = useState(false);
  const [expandedDone,setExpandedDone]=useState(false);
  const [selected, setSelected] = useState([]);
  const remaining = item.quantity - assignedQuantity(item);
  const partial=item.quantity===1&&item.allocations.some(a=>a.quantity>0&&a.quantity<1);
  const done = Math.abs(remaining) < 0.000001;
  React.useEffect(()=>{if(done)setExpandedDone(false);},[done]);
  const validSelected = selected.filter((id) =>
    participants.some((p) => p.id === id),
  );
  const display = (n) => Number(n.toFixed(2));
  const ItemIcon=/drink|soda|juice|pepsi|coke|water|tea|coffee/i.test(item.name) ? CupSoda : /karahi|soup|curry/i.test(item.name) ? Soup : Utensils;
  const nameFor = p => p.username && participants.some(other=>other.id!==p.id && other.name===p.name)
    ? `${p.name} (@${p.username})` : p.name;
  return (
    <article ref={focusRef} tabIndex={-1} className={`tap-item ${item.voiceField==="assignment"?"voice-needs-review":""} ${done ? "is-assigned" : ""}`}>
      {item.voiceField==="assignment"&&<p className="notice">{item.voiceQuestion}</p>}
      <div className="tap-item-heading">
        <div className="assignment-item-title">
          <ItemIcon size={22} aria-hidden="true"/>
          <div>
          <h3>
            {item.name || "Untitled item"} <span>× {item.quantity}</span>
          </h3>
          <small>
            {money(
              item.lineTotalCents ??
                Math.round(item.quantity * item.unitPriceCents),
            )}{" "}
            before discounts
          </small>
          </div>
        </div>
        <button
          className="share-item-button"
          aria-label={`Share ${item.name}`}
          aria-expanded={sharing}
          onClick={() => {
            setExpandedDone(true);
            setSelected(item.allocations.map((a) => a.personId));
            setSharing(!sharing);
          }}
        >
          <Users size={16} /> Share
        </button>
      </div>
      {onSeparate && Number.isInteger(item.quantity) && item.quantity > 1 && <div className="separate-servings">
        <button className="button full" onClick={onSeparate}>Assign each serving separately</button>
        <small>Different groups sharing the same dish? Give each serving its own people.</small>
      </div>}
      {done && <ul className="assignment-recipients" aria-label="Assigned to">
        {item.allocations.filter(a => a.quantity > 0).map(a => {
          const person = participants.find(p => p.id === a.personId);
          const name = person ? nameFor(person) : 'Friend';
          return <li key={a.personId}><Avatar person={person} name={name} small /> <ParticipantName person={person}>{name}</ParticipantName></li>;
        })}
      </ul>}
      {autoCollapse&&done&&!expandedDone?<button className="button full" aria-label={`Edit assignments for ${item.name}`} onClick={()=>setExpandedDone(true)}>Edit assignments</button>:!sharing ? (
        <>
          <p className="tap-hint">
            {partial?"Tap to assign the remaining portion.":item.quantity === 1
              ? "Tap who had it. Tap another friend to move it."
              : "One tap = one item. Tap again to add another."}
          </p>
          <div className="friend-taps">
            {participants.map((p, i) => {
              const quantity =
                item.allocations.find((a) => a.personId === p.id)?.quantity ||
                0;
              return (
                <div
                  className={`friend-assignment ${quantity > 0 ? "has-items" : ""}`}
                  key={p.id}
                >
                  <button
                    className="friend-tap"
                    aria-label={`${item.quantity === 1 ? "Assign" : "Add one"} ${item.name} to ${nameFor(p)}`}
                    disabled={(partial||item.quantity !== 1) && remaining <= 0.000001}
                    onClick={() =>
                      onChange((current) => tapAssignment(current, p.id))
                    }
                  >
                    <Avatar person={p} small index={i} />
                    <span className="assignment-name"><ParticipantName person={p}>{p.id === user.id ? "You" : nameFor(p)}</ParticipantName></span>
                    {quantity > 0 && (
                      <b aria-label={`${display(quantity)} assigned`}>
                        {display(quantity)}
                      </b>
                    )}
                  </button>
                  {quantity > 0 && (
                    <button
                      className="remove-assignment"
                      aria-label={`Remove one ${item.name} from ${nameFor(p)}`}
                      onClick={() =>
                        onChange((current) =>
                          setQuantity(
                            current,
                            p.id,
                            Math.max(
                              0,
                              (current.allocations.find(
                                (a) => a.personId === p.id,
                              )?.quantity || 0) - 1,
                            ),
                          ),
                        )
                      }
                    >
                      <Minus size={16} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="sharing-panel">
          <p>Who shared this? Pick friends, then apply.</p>
          <div className="friend-taps">
            {participants.map((p, i) => (
              <button
                key={p.id}
                className="share-choice"
                aria-pressed={validSelected.includes(p.id)}
                onClick={() =>
                  setSelected((current) =>
                    current.includes(p.id)
                      ? current.filter((id) => id !== p.id)
                      : [...current, p.id],
                  )
                }
              >
                <Avatar person={p} small index={i} />
                <ParticipantName person={p}>{p.id === user.id ? "You" : nameFor(p)}</ParticipantName>
                {validSelected.includes(p.id) && <Check size={16} />}
              </button>
            ))}
          </div>
          <div className="sharing-actions">
            <button
              className="text-button"
              onClick={() => {
                onChange((current) => ({
                  allocations: equalAllocations(
                    current.quantity,
                    participants.map((p) => p.id),
                  ),
                }));
                setSharing(false);
              }}
            >
              Share equally
            </button>
            <button
              className="button primary"
              disabled={!validSelected.length}
              onClick={() => {
                onChange((current) => ({
                  allocations: equalAllocations(
                    current.quantity,
                    validSelected,
                  ),
                }));
                setSharing(false);
              }}
            >
              Split between {validSelected.length}
            </button>
            <button
              className="icon-button"
              aria-label="Cancel sharing"
              onClick={() => setSharing(false)}
            >
              <X size={18} />
            </button>
          </div>
        </div>
      )}
      <div
        className={`allocation-status ${done ? "done" : "unfinished"}`}
        role="status"
      >
        {done ? (
          <>
            <Check size={15} /> All {item.quantity} assigned
          </>
        ) : (
          <>
            {display(Math.abs(remaining))}{" "}
            {remaining > 0 ? "left to assign" : "too many assigned"}
          </>
        )}
      </div>
      {(!autoCollapse||!done||expandedDone)&&<details className="precise-quantities">
        <summary>Adjust quantities</summary>
        <div className="allocation-grid">
          {participants.map((p) => (
            <label className="precise-person" key={p.id}>
              <span><Avatar person={p} small/> <ParticipantName person={p}>{p.id === user.id ? "You" : nameFor(p)}</ParticipantName></span>
              <NumberInput
                aria-label={`${item.name} quantity for ${nameFor(p)}`}
                type="number"
                inputMode="decimal"
                min="0"
                max={item.quantity}
                step="any"
                value={
                  item.allocations.find((a) => a.personId === p.id)?.quantity ??
                  0
                }
                onChange={(e) => {
                  const value = Number(e.target.value);
                  onChange((current) => setQuantity(current, p.id, value));
                }}
              />
            </label>
          ))}
        </div>
        <button
          className="text-button"
          onClick={() => onChange({ allocations: [] })}
        >
          Clear assignments
        </button>
      </details>}
    </article>
  );
}
