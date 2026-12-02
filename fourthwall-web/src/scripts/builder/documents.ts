import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { at } from "@sanity/mutate";
import { useDocuments } from "@sanity/visual-editing/react";

/**
 * Exposes Presentation's optimistic document store (`useDocuments`) to plain
 * TypeScript. Patches made through it are applied by the Studio as the
 * logged-in editor, land in the draft, and show up in Studio undo/history.
 */
type Documents = ReturnType<typeof useDocuments>;
export type PatchList = ReturnType<typeof at>[];

let current: Documents | undefined;
const waiting: ((documents: Documents) => void)[] = [];

function Bridge() {
  current = useDocuments();
  waiting.splice(0).forEach((resolve) => resolve(current!));
  return null;
}

let mounted = false;
export function mountDocumentsBridge() {
  if (mounted) return;
  mounted = true;
  const host = document.createElement("div");
  host.hidden = true;
  document.body.append(host);
  createRoot(host).render(createElement(Bridge));
}

const getDocuments = (): Promise<Documents> =>
  current ? Promise.resolve(current) : new Promise((resolve) => waiting.push(resolve));

const wait = (ms: number) => new Promise<null>((resolve) => setTimeout(resolve, ms, null));

/**
 * The document's handle in the store. Right after a (re)load the store needs a
 * moment to connect and discover the page's documents.
 */
async function handleOf(docId: string) {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const documents = await Promise.race([getDocuments(), wait(200)]);
      if (documents) return documents.getDocument(docId);
    } catch {
      // Not connected, or the document isn't observed yet.
    }
    await wait(200);
  }
  return null;
}

/** The document's current draft (or published) content, or null if unavailable. */
export async function snapshotOf(docId: string): Promise<unknown> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const handle = await handleOf(docId);
    const snapshot = handle && (await Promise.race([handle.getSnapshot(), wait(400)]));
    if (snapshot || !handle) return snapshot;
    await wait(150);
  }
  return null;
}

/** Apply a patch built from a fresh snapshot. Resolves to whether it was sent. */
export async function patch(docId: string, build: (snapshot: unknown) => PatchList): Promise<boolean> {
  try {
    const handle = await handleOf(docId);
    if (!handle) return false;
    await handle.patch(async ({ getSnapshot }) => build(await getSnapshot()));
    return true;
  } catch (error) {
    console.error("[canvas]", error);
    return false;
  }
}
