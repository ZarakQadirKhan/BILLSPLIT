import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

test("Appearance follows system until explicitly selected and restores before React mounts", () => {
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  function start(pref) {
    const dom = new JSDOM(page, {
      url: "https://example.test",
      runScripts: "outside-only",
    });
    const { window } = dom;
    const media = new window.EventTarget();
    media.matches = true;
    window.matchMedia = () => media;
    if (pref) window.localStorage.setItem("paisay-appearance", pref);
    window.eval(window.document.querySelector("script").textContent);
    return { window, media, root: window.document.documentElement };
  }
  const { window, media, root } = start();
  assert.equal(root.dataset.theme, "dark");
  media.matches = false;
  media.dispatchEvent(new window.Event("change"));
  assert.equal(root.dataset.theme, "light");
  window.dispatchEvent(
    new window.CustomEvent("paisay-appearance", { detail: "dark" }),
  );
  media.dispatchEvent(new window.Event("change"));
  assert.equal(root.dataset.theme, "dark");
  const reload = start("light");
  assert.equal(reload.root.dataset.theme, "light");
  window.close();
  reload.window.close();
});
