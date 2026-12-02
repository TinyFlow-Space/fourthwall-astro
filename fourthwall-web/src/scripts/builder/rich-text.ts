import { randomKey } from "./data.ts";

/**
 * Converts inline rich text (Portable Text with bold, italic and links) to
 * editable HTML and back. Both directions are ours, so a round trip without
 * edits returns the same content.
 */
interface Span {
  _type: "span";
  _key: string;
  text: string;
  marks?: string[];
}
export interface TextBlock {
  _type: "block";
  _key: string;
  style?: string;
  markDefs?: { _key: string; _type: string; href?: string }[];
  children: Span[];
  [field: string]: unknown;
}

/** Only plain text blocks can be edited inline (no images, custom objects…). */
export const isRichText = (value: unknown): value is TextBlock[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(
    (block) =>
      block?._type === "block" &&
      Array.isArray(block.children) &&
      block.children.every((child: Span) => child?._type === "span" && typeof child.text === "string"),
  );

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeLink = (href?: string) => (href && /^(https?:|mailto:|tel:|\/(?!\/)|#)/i.test(href) ? href : "");

/** `lines`: each block is a line inside one element (headings), not a paragraph. */
export function toHtml(value: TextBlock[], lines: boolean): string {
  return value
    .map((block) => {
      const inner = block.children
        .map((span) =>
          (span.marks ?? []).reduceRight((html, mark) => {
            if (mark === "strong") return `<strong>${html}</strong>`;
            if (mark === "em") return `<em>${html}</em>`;
            const link = block.markDefs?.find((def) => def._key === mark);
            const key = `data-fw-mark="${escape(mark)}"`;
            return link
              ? `<a class="pb-link" href="${escape(safeLink(link.href))}" ${key}>${html}</a>`
              : `<span ${key}>${html}</span>`;
          }, escape(span.text).replace(/\n/g, "<br>")),
        )
        .join("");
      return lines ? `<span class="pb-line">${inner || "<br>"}</span>` : `<p>${inner || "<br>"}</p>`;
    })
    .join("");
}

type Run = { text: string; marks: string[] };

/** Read edited HTML back, keeping the original keys, styles and links. */
export function fromDom(root: Node, original: TextBlock[]): TextBlock[] {
  const blocks: Run[][] = [];
  let current: Run[] | null = null;
  const open = () => {
    if (!current) blocks.push((current = []));
    return current;
  };
  const walk = (node: Node, marks: string[]) => {
    if (node.nodeType === 3) {
      const text = (node as Text).data.replace(/ /g, " ");
      if (text) open().push({ text, marks });
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement;
    const tag = el.tagName;
    if (tag === "BR") {
      open().push({ text: "\n", marks });
      return;
    }
    const isBlock = /^(P|DIV|LI|H[1-6])$/.test(tag) || el.classList.contains("pb-line");
    if (isBlock && current?.length) current = null;
    const next = [...marks];
    const add = (mark: string) => next.includes(mark) || next.push(mark);
    if (/^(STRONG|B)$/.test(tag)) add("strong");
    if (/^(EM|I)$/.test(tag)) add("em");
    if (el.dataset.fwMark) add(el.dataset.fwMark);
    el.childNodes.forEach((child) => walk(child, next));
    if (isBlock) current = null;
  };
  root.childNodes.forEach((child) => walk(child, []));

  const markDefs = original.flatMap((block) => block.markDefs ?? []);
  return blocks
    .map(tidy)
    .filter((runs) => runs.some((run) => run.text.trim()))
    .map((runs, i) => {
      const source: TextBlock | undefined = original[i];
      const used = new Set(runs.flatMap((run) => run.marks));
      return {
        ...(source ?? { _type: "block", _key: randomKey(), style: "normal" }),
        markDefs: markDefs.filter((def) => used.has(def._key)),
        children: runs.map((run, j) => ({
          _type: "span",
          _key: source?.children[j]?._key ?? randomKey(),
          text: run.text,
          marks: run.marks,
        })),
      } as TextBlock;
    });
}

/** Merge neighbouring runs with the same marks; drop trailing line breaks. */
function tidy(runs: Run[]): Run[] {
  const merged: Run[] = [];
  for (const run of runs) {
    const last = merged.at(-1);
    if (last && last.marks.join() === run.marks.join()) last.text += run.text;
    else merged.push({ ...run });
  }
  while (merged.length && !merged.at(-1)!.text.replace(/\n+$/, "")) merged.pop();
  const last = merged.at(-1);
  if (last) last.text = last.text.replace(/\n+$/, "");
  return merged;
}

/** Same words and formatting (ignores keys). */
export const sameRichText = (a: TextBlock[], b: TextBlock[]) => {
  const simplify = (value: TextBlock[]) =>
    JSON.stringify(
      value.map((block) => tidy(block.children.map((c) => ({ text: c.text, marks: c.marks ?? [] })))),
    );
  return simplify(a) === simplify(b);
};
