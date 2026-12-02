/** Pure helpers for reading and copying Sanity document data. */

export function randomKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => (b % 36).toString(36)).join("");
}

/**
 * Deep clone with fresh `_key`s, so copies never collide with originals.
 * Objects inside arrays always get a key (Sanity requires one per item).
 */
export function reKey<T>(value: T): T {
  if (Array.isArray(value))
    return value.map((entry) => {
      const copy = reKey(entry);
      return copy && typeof copy === "object" && !Array.isArray(copy)
        ? { ...copy, _key: randomKey() }
        : copy;
    }) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, k === "_key" ? randomKey() : reKey(v)]),
    ) as T;
  return value;
}

/** Resolve `a[_key=="x"].b[0]` in a document snapshot. */
export function resolve(root: unknown, path: string): unknown {
  let node: unknown = root;
  for (const [, field, key, index] of path.matchAll(
    /([A-Za-z0-9_]+)|\[_key=="([^"]+)"\]|\[(\d+)\]/g,
  )) {
    if (field) node = (node as Record<string, unknown> | undefined)?.[field];
    else if (!Array.isArray(node)) return undefined;
    else node = index ? node[Number(index)] : node.find((item) => item?._key === key);
    if (node === undefined || node === null) return undefined;
  }
  return node;
}
