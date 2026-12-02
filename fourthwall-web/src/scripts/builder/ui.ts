// Inlined and injected on init, so public pages never ship these styles.
import css from "./canvas.css?inline";

/** The editing UI layer, drawn above Sanity's overlays. */
export const layer = document.createElement("div");
layer.className = "fw-canvas";
const style = document.createElement("style");
style.textContent = css;
const message = document.createElement("div");
message.className = "fw-canvas-toast";
message.setAttribute("role", "status");
message.hidden = true;
layer.append(style, message);

export function button(className: string, label: string, title: string) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = label;
  el.title = title;
  el.setAttribute("aria-label", title);
  return el;
}

export function show(el: HTMLElement, x: number, y: number) {
  el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  el.hidden = false;
}

let timer: ReturnType<typeof setTimeout>;
export function toast(text: string) {
  message.textContent = text;
  message.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (message.hidden = true), 4000);
}

/**
 * Whether Presentation's "Edit" toggle is on. Sanity renders one overlay per
 * editable element in view while it is; switched off, at most the element
 * focused in the Studio keeps its outline.
 */
export const editingOn = () =>
  !!document.querySelector("sanity-visual-editing > * > :not([data-focused])");
