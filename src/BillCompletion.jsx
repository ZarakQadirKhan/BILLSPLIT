import React from "react";
import { completionQuestions } from "../shared/bill-completion.js";

export default function BillCompletion({ bill, onVoice, change, user }) {
  const questions = completionQuestions(bill);
  const next = questions[0];
  if (!next && !onVoice) return null;
  return (
    <section className="bill-completion notice" aria-label="Finish your draft">
      {next && (
        <div aria-live="polite">
          <small>
            {questions.length === 1
              ? "One detail left"
              : questions.length + " details left"}
          </small>
          <strong>{next.label}</strong>
          <span>
            {onVoice
              ? "Answer by voice or edit the fields below. You can give several details at once."
              : "Edit the fields below to continue."}
          </span>
        </div>
      )}
      <div className="completion-actions">
        {next?.field === "tax" && (
          <button
            className="button"
            type="button"
            onClick={() =>
              change({
                tax: {
                  ...bill.tax,
                  type: "fixed",
                  amountCents: 0,
                  rate: 0,
                  confirmed: true,
                },
              })
            }
          >
            No tax
          </button>
        )}
        {next?.field === "payer" && (
          <button
            className="button"
            type="button"
            onClick={() => change({ paidBy: user.id, payments: null })}
          >
            I paid the bill
          </button>
        )}
        {onVoice && (
          <button
            type="button"
            className="button voice-add-more"
            onClick={onVoice}
          >
            Add more by voice
          </button>
        )}
      </div>
    </section>
  );
}
