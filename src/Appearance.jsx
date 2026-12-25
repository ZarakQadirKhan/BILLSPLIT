import React, { useState } from "react";
import { Monitor, Sun, Moon } from "lucide-react";
export default function Appearance() {
  const [choice, set] = useState(
    document.documentElement.dataset.appearance || "system",
  );
  function change(value) {
    set(value);
    window.dispatchEvent(
      new CustomEvent("paisay-appearance", { detail: value }),
    );
    try {
      localStorage.setItem("paisay-appearance", value);
    } catch {}
  }
  return (
    <fieldset className="appearance">
      <legend>Appearance</legend>
      {Object.entries({ System: Monitor, Light: Sun, Dark: Moon }).map(
        ([label, Icon]) => (
          <button
            type="button"
            key={label}
            aria-pressed={choice === label.toLowerCase()}
            onClick={() => change(label.toLowerCase())}
          >
            <Icon size={17} />
            {label}
          </button>
        ),
      )}
    </fieldset>
  );
}
