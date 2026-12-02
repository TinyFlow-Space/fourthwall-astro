import { test } from "node:test";
import assert from "node:assert/strict";
import { reKey, resolve } from "../src/scripts/builder/data.ts";
import { fromDom, isRichText, sameRichText, toHtml, type TextBlock } from "../src/scripts/builder/rich-text.ts";
import { paddingClasses } from "../src/lib/builder.ts";

// A minimal DOM, enough for fromDom(): parses the HTML toHtml() produces.
function parse(html: string) {
  type N = { nodeType: number; data?: string; tagName?: string; dataset?: Record<string, string>; classList?: { contains(c: string): boolean }; childNodes: N[] };
  const el = (tag: string, attrs = ""): N => ({
    nodeType: 1,
    tagName: tag.toUpperCase(),
    dataset: { fwMark: /data-fw-mark="([^"]*)"/.exec(attrs)?.[1] ?? "" },
    classList: { contains: (c) => (/class="([^"]*)"/.exec(attrs)?.[1] ?? "").split(" ").includes(c) },
    childNodes: [],
  });
  const root = el("div");
  const stack = [root];
  for (const [, close, tag, attrs, text] of html.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    if (text !== undefined)
      stack.at(-1)!.childNodes.push({ nodeType: 3, childNodes: [], data: text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&") });
    else if (close) stack.pop();
    else {
      const node = el(tag, attrs);
      stack.at(-1)!.childNodes.push(node);
      if (tag !== "br") stack.push(node);
    }
  }
  return root as unknown as Node;
}
const span = (text: string, marks: string[] = [], _key = "s" + text.length) => ({ _type: "span" as const, _key, text, marks });
const block = (_key: string, children: ReturnType<typeof span>[], markDefs: TextBlock["markDefs"] = []): TextBlock => ({ _type: "block", _key, style: "normal", markDefs, children });

test("rich text survives an untouched round trip, with formatting, links and keys", () => {
  const value = [
    block("b1", [span("Read "), span("our guide", ["l1"], "k2"), span(" & "), span("sell", ["strong", "em"], "k4"), span(" <more>\nnow")], [{ _key: "l1", _type: "link", href: "/guide?a=1&b=2" }]),
    block("b2", [span("Second paragraph.")]),
  ];
  for (const lines of [true, false]) {
    const back = fromDom(parse(toHtml(value, lines)), value);
    assert.ok(sameRichText(back, value), JSON.stringify(back));
    assert.deepEqual(back.map((b) => b._key), ["b1", "b2"]);
    assert.deepEqual(back[0].children.map((c) => c._key), value[0].children.map((c) => c._key));
    assert.deepEqual(back[0].markDefs, value[0].markDefs);
  }
});

test("rich text reads what browsers produce while typing", () => {
  const original = [block("b1", [span("Hello")])];
  const typed = fromDom(parse('<p>Hello <b>bold</b> x</p><p><br></p><div>New <i>line</i><br><br></div>'), original);
  assert.deepEqual(typed.map((b) => b.children.map((c) => [c.text, c.marks])), [
    [["Hello ", []], ["bold", ["strong"]], [" x", []]],
    [["New ", []], ["line", ["em"]]],
  ]);
  assert.equal(typed[0]._key, "b1");
  assert.ok(typed[1]._key && typed[1]._key !== "b1");
  // A removed link drops its definition; text left outside any paragraph still counts.
  const linked = [block("b1", [span("a", ["l1"])], [{ _key: "l1", _type: "link", href: "/x" }])];
  assert.deepEqual(fromDom(parse("plain"), linked)[0].markDefs, []);
  assert.deepEqual(fromDom(parse("<p><br></p>"), linked), []);
});

test("unsafe links never reach the page, and unsupported content isn't editable inline", () => {
  const value = [block("b1", [span("x", ["l1"])], [{ _key: "l1", _type: "link", href: "javascript:alert(1)" }])];
  assert.ok(!toHtml(value, false).includes("javascript"));
  assert.equal(isRichText([{ _type: "image" }]), false);
  assert.equal(isRichText([]), false);
  assert.equal(isRichText(value), true);
});

test("document paths resolve through keys and indexes", () => {
  const doc = { pageBuilder: [{ _key: "a", container: { content: [{ _key: "b", text: "hi" }] } }], list: ["x", "y"] };
  assert.equal(resolve(doc, 'pageBuilder[_key=="a"].container.content[_key=="b"].text'), "hi");
  assert.equal(resolve(doc, "list[1]"), "y");
  assert.equal(resolve(doc, 'pageBuilder[_key=="z"].container'), undefined);
  assert.equal(resolve(null, "list"), undefined);
});

test("copies get fresh keys at every level", () => {
  const copy = reKey({ _key: "a", content: [{ _type: "heading", text: [{ _key: "t" }] }] });
  assert.notEqual(copy._key, "a");
  assert.ok((copy.content[0] as { _key?: string })._key);
  assert.notEqual(copy.content[0].text[0]._key, "t");
});

test("padding presets", () => {
  assert.deepEqual(paddingClasses({ top: "lg", bottom: "none" }, "md"), ["pb-pt-lg", "pb-pb-none", "pb-pl-md", "pb-pr-md"]);
  assert.deepEqual(paddingClasses(undefined, "md"), ["pb-pt-md", "pb-pb-md", "pb-pl-md", "pb-pr-md"]);
  // The site's own sections: nothing unless a preset is chosen.
  assert.deepEqual(paddingClasses({ top: "default", bottom: "default" }), []);
  assert.deepEqual(paddingClasses({ top: "sm", bottom: "default" }), ["pb-pt-sm"]);
  assert.deepEqual(paddingClasses({ top: "evil" }), []);
});
