import { at, set } from "@sanity/mutate";
import { vercelStegaDecode, vercelStegaSplit, VERCEL_STEGA_REGEX } from "@vercel/stega";
import { resolve } from "./data";
import { patch, snapshotOf } from "./documents";
import { fromDom, isRichText, sameRichText, toHtml, type TextBlock } from "./rich-text";
import { button, editingOn, layer, show, toast } from "./ui";

/**
 * Inline text editing: click text on the canvas and type.
 *
 * Two kinds of text are editable:
 * - builder blocks, marked with `data-fw-text` (see src/lib/canvas.ts);
 * - any other CMS text on the page. Sanity encodes the field each string came
 *   from invisibly into the text itself ("stega"); that locates the field.
 *
 * Text saves while typing and on blur or Enter; Escape restores the original.
 * Anything that can't be edited safely here (images, formatted or derived
 * text) keeps its normal behavior: clicking opens the field in the Studio.
 */
interface Target {
  /** The element Sanity's overlay knows, used to open its settings. */
  el: HTMLElement;
  doc: string;
  path: string;
  kind: "string" | "rich";
  /** Unmarked text: the text node, and its invisible field pointer. */
  node?: Text;
  pointer?: string;
}
interface Session {
  target: Target;
  host: HTMLElement;
  original: string | TextBlock[];
  saved: string | TextBlock[];
}

let session: Session | null = null;
let starting = 0;
let passThrough = false;
let skipRefreshUntil = 0;
let timer: ReturnType<typeof setTimeout>;
let onStart = () => {};

export const isEditing = () => !!session;
/**
 * The page already shows text typed here, so the refresh that follows its own
 * save is skipped (and none may interrupt typing).
 */
export const holdRefresh = () => !!session || Date.now() < skipRefreshUntil;
/** A structural change was made: the next refresh must go through. */
export const allowRefresh = () => (skipRefreshUntil = 0);

// ---------- what was clicked ----------

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** CMS text in a text node, if the node holds exactly one encoded string. */
function encoded(node: Text): { doc: string; path: string; pointer: string } | null {
  if ((node.data.match(VERCEL_STEGA_REGEX) ?? []).length !== 1) return null;
  const data = vercelStegaDecode<{ origin?: string; href?: string }>(node.data);
  if (data?.origin !== "sanity.io" || !data.href) return null;
  const query = new URL(data.href, location.href).searchParams;
  const doc = query.get("id");
  const path = query.get("path");
  return doc && path ? { doc, path, pointer: vercelStegaSplit(node.data).encoded } : null;
}

const textNodes = (el: Element) =>
  [...el.childNodes].filter((node): node is Text => node.nodeType === 3 && !!squash((node as Text).data));

/** The editable text under a click, if any. */
export function textAt(target: Element): Target | null {
  const marked = target.closest<HTMLElement>("[data-fw-text]");
  if (marked)
    return {
      el: marked,
      doc: marked.dataset.fwDoc!,
      path: marked.dataset.fwText!,
      kind: marked.dataset.fwKind === "rich" ? "rich" : "string",
    };
  if (!(target instanceof HTMLElement)) return null;
  const found = textNodes(target).flatMap((node) => {
    const field = encoded(node);
    return field ? [{ node, ...field }] : [];
  });
  // Several fields in one element: too ambiguous, leave it to the Studio.
  return found.length === 1 ? { el: target, kind: "string", ...found[0] } : null;
}

// ---------- editing ----------

function caretAt(host: HTMLElement, x: number, y: number) {
  const range = document.createRange();
  const point = document.caretPositionFromPoint?.(x, y);
  const legacy = point ? null : document.caretRangeFromPoint?.(x, y);
  const node = point?.offsetNode ?? legacy?.startContainer;
  if (node && host.contains(node)) {
    range.setStart(node, point?.offset ?? legacy!.startOffset);
    range.collapse(true);
  } else {
    range.selectNodeContents(host);
    range.collapse(false);
  }
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Headings hold lines, paragraphs hold paragraphs. */
const isLines = (el: HTMLElement) => /^H[1-6]$/.test(el.tagName);

async function start(target: Target, x: number, y: number) {
  const token = ++starting;
  const value = resolve(await snapshotOf(target.doc), target.path);
  if (token !== starting || session || !target.el.isConnected) return;

  const shown = target.node ? vercelStegaSplit(target.node.data).cleaned : target.el.textContent ?? "";
  // Only edit a field in place when the page shows it verbatim.
  const editable =
    target.kind === "rich"
      ? isRichText(value)
      : typeof value === "string" && (!target.node || squash(value) === squash(shown));
  if (!editable) {
    openSettings(target.el);
    return;
  }

  let host = target.el;
  if (target.node) {
    // Other content may share the parent element; edit just this text.
    host = document.createElement("span");
    host.textContent = value as string;
    target.node.replaceWith(host);
  } else if (target.kind === "rich") host.innerHTML = toHtml(value as TextBlock[], isLines(host));
  else host.textContent = value as string;

  session = { target, host, original: value as Session["original"], saved: value as Session["original"] };
  try {
    host.contentEditable = target.kind === "rich" ? "true" : "plaintext-only";
  } catch {
    host.contentEditable = "true";
  }
  host.dataset.fwTyping = "";
  host.spellcheck = true;
  host.addEventListener("input", onInput);
  host.addEventListener("keydown", onKeydown);
  host.addEventListener("paste", onPaste);
  host.addEventListener("dragstart", prevent);
  host.addEventListener("blur", onBlur);
  if (target.kind === "rich") {
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand("defaultParagraphSeparator", false, "p");
  }
  host.focus({ preventScroll: true });
  caretAt(host, x, y);
  bold.hidden = italic.hidden = target.kind !== "rich";
  placeBar();
  onStart();
}

function read({ target, host, original }: Session): string | TextBlock[] {
  return target.kind === "rich"
    ? fromDom(host, original as TextBlock[])
    : (host.textContent ?? "").replace(/ /g, " ").replace(/\s*\n\s*/g, " ");
}
const same = (a: string | TextBlock[], b: string | TextBlock[]) =>
  typeof a === "string" || typeof b === "string"
    ? typeof a === typeof b && squash(a as string) === squash(b as string)
    : sameRichText(a, b);
const isBlank = (value: string | TextBlock[]) => (typeof value === "string" ? !value.trim() : !value.length);

async function save(value: string | TextBlock[], current: Session) {
  if (same(value, current.saved)) return;
  current.saved = value;
  skipRefreshUntil = Date.now() + 1500;
  if (!(await patch(current.target.doc, () => [at(current.target.path, set(value))])))
    toast("Couldn't save that text — reload the preview and try again.");
}

/** Leave editing: keep what was typed, or put the original back. */
export function finish(keep: boolean) {
  if (!session) return;
  const current = session;
  clearTimeout(timer);
  let value = keep ? read(current) : current.original;
  if (isBlank(value)) {
    toast("Text can't be empty. Remove the block instead.");
    value = current.original;
  }
  if (typeof value === "string") value = same(value, current.original) ? current.original : value.trim();
  session = null;
  void save(value, current);
  if (current.saved !== current.original) skipRefreshUntil = Date.now() + 1500;
  teardown(current, value);
}

function teardown({ target, host }: Session, value: string | TextBlock[]) {
  host.removeEventListener("input", onInput);
  host.removeEventListener("keydown", onKeydown);
  host.removeEventListener("paste", onPaste);
  host.removeEventListener("dragstart", prevent);
  host.removeEventListener("blur", onBlur);
  host.removeAttribute("contenteditable");
  host.removeAttribute("spellcheck");
  delete host.dataset.fwTyping;
  bar.hidden = true;
  if (target.node) {
    // Put the field pointer back, so the text stays clickable and editable.
    const text = `${value as string}${target.pointer}`;
    target.node.data = text;
    host.replaceWith(target.node);
    // Copies of the same field elsewhere on the page (hover effects, marquees).
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null)
      if (node !== target.node && node.data.includes(target.pointer!) && encoded(node)) node.data = text;
  } else if (target.kind === "rich") host.innerHTML = toHtml(value as TextBlock[], isLines(host));
  else host.textContent = value as string;
}

// ---------- events while typing ----------

const prevent = (event: Event) => event.preventDefault();
function onInput() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!session) return;
    const value = read(session);
    if (!isBlank(value)) void save(value, session);
  }, 600);
  placeBar();
}
function onBlur() {
  // Switching window or clicking into the Studio also saves.
  finish(true);
}
function onKeydown(event: KeyboardEvent) {
  // Sanity's overlay and page scripts must not react to typing.
  event.stopPropagation();
  if (!session) return;
  const { target, host } = session;
  if (event.key === "Escape") {
    event.preventDefault();
    finish(false);
  } else if (event.key === "Enter" && !event.isComposing) {
    const paragraph = target.kind === "rich" && !isLines(host);
    if (event.shiftKey && target.kind === "rich") return; // line break
    if (paragraph && !event.metaKey && !event.ctrlKey) return; // new paragraph
    event.preventDefault();
    finish(true);
  } else if (event.key === " " && host.closest("button, summary, [role=button]")) {
    // Space would press the surrounding button instead of typing.
    event.preventDefault();
    document.execCommand("insertText", false, " ");
  }
}
function onPaste(event: ClipboardEvent) {
  event.preventDefault();
  const text = event.clipboardData?.getData("text/plain") ?? "";
  document.execCommand("insertText", false, session?.target.kind === "rich" ? text : text.replace(/\s+/g, " "));
}

// ---------- toolbar ----------

const bar = document.createElement("div");
bar.className = "fw-canvas-bar";
bar.hidden = true;
const bold = button("fw-canvas-tool", "B", "Bold");
const italic = button("fw-canvas-tool", "I", "Italic");
const settings = button("fw-canvas-tool", "Settings", "Open settings in the Studio");
bold.style.fontWeight = "700";
italic.style.fontStyle = "italic";
bar.append(bold, italic, settings);
// Keep the text focused and its selection intact while using the toolbar.
bar.addEventListener("pointerdown", prevent);
bar.addEventListener("mousedown", prevent);
bold.addEventListener("click", () => document.execCommand("bold") && onInput());
italic.addEventListener("click", () => document.execCommand("italic") && onInput());
settings.addEventListener("click", () => {
  if (!session) return;
  const { el } = session.target;
  finish(true);
  openSettings(el);
});

export function placeBar() {
  if (!session) return;
  const r = session.host.getBoundingClientRect();
  bar.hidden = false;
  const above = r.top - bar.offsetHeight - 8;
  show(
    bar,
    Math.max(8, Math.min(r.left, innerWidth - bar.offsetWidth - 8)),
    above > 8 ? above : Math.min(r.bottom + 8, innerHeight - bar.offsetHeight - 8),
  );
}

/** Hand an element to Sanity's overlay, as a normal click on it would. */
function openSettings(el: HTMLElement) {
  passThrough = true;
  // Never follow a link if the overlay happens not to handle the click.
  addEventListener("click", prevent, { capture: true });
  // The overlay only accepts clicks on the element it considers hovered.
  el.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  el.dispatchEvent(new MouseEvent("mouseenter"));
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("mouseleave"));
  removeEventListener("click", prevent, { capture: true });
  passThrough = false;
}

// ---------- lifecycle ----------

export function initInline(started: () => void) {
  onStart = started;
  layer.append(bar);
  let down = { x: 0, y: 0 };

  // Window capture runs before Sanity's overlay and any page script.
  const onDown = (event: MouseEvent) => {
    if (event.type === "mousedown") down = { x: event.clientX, y: event.clientY };
    // Inside the text being edited: place the caret, nothing else.
    if (session?.host.contains(event.target as Node)) event.stopImmediatePropagation();
  };
  const onClick = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (passThrough || !target || layer.contains(target)) return;
    if (session?.host.contains(target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5;
    const modified = event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    if (moved || modified || event.detail === 0 || !editingOn()) return;
    const text = textAt(target);
    if (!text) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void start(text, event.clientX, event.clientY);
  };
  addEventListener("pointerdown", onDown, true);
  addEventListener("mousedown", onDown, true);
  addEventListener("click", onClick, true);
  return () => {
    finish(true);
    removeEventListener("pointerdown", onDown, true);
    removeEventListener("mousedown", onDown, true);
    removeEventListener("click", onClick, true);
  };
}
