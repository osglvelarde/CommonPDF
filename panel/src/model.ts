export type TextField = "alt" | "act" | "ttl" | "lang" | "e";

export interface TagNode {
  id: number;
  /** Tag type as written in the file. */
  t: string;
  /** Standard type it is role-mapped to, when different from `t`. */
  s?: string;
  alt?: string;
  act?: string;
  ttl?: string;
  lang?: string;
  /** Expansion text of an abbreviation (/E). */
  e?: string;
  /** Table attributes: Scope, RowSpan, ColSpan, Summary. */
  sc?: string;
  rs?: number;
  cs?: number;
  sum?: string;
  /** List attribute owner value: ListNumbering, including unknown names. */
  ln?: string;
  /** Zero-based first page. */
  pg?: number;
  /** Number of marked-content kids. */
  mc?: number;
  /** Number of object (annotation) kids. */
  ob?: number;
  k?: TagNode[];
}

export interface DocInfo {
  open: boolean;
  name?: string;
  pages?: number;
  tagged?: boolean;
  tree?: TagNode[];
}

export interface FieldInfo {
  name: string;
  type: string;
  tu: string;
  pg?: number;
}

export interface DocMeta {
  title: string;
  author: string;
  subject: string;
  /** Comma-separated keywords. */
  keywords: string;
  lang: string;
  displayDocTitle: boolean;
  marked: boolean;
  suspects: boolean;
  pdfua: string;
  pages: number;
  /** Zero-based pages whose annotations have no /Tabs /S. */
  tabsMissing: number[];
  untaggedAnnots: Array<{ pg: number; subtype: string }>;
  fields: FieldInfo[];
  bookmarks: number;
  roleMap: Record<string, string>;
}

export interface FontInfo {
  name: string;
  subtype: string;
  embedded: boolean;
}

/** Page content that is neither tagged nor an artifact. Coordinates are fractions of the page, y from the top. */
export interface UntaggedItem {
  path: number[];
  kind: "text" | "image" | "path" | "shading" | "form" | string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  text?: string;
  status?: "untagged" | "artifact";
  artifactType?: string;
}

/** Text, font size and position of a tag's own content. */
export interface ContentInfo {
  id: number;
  pg: number;
  tx: string;
  fs: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export const STANDARD_TYPES = [
  "Document", "Part", "Art", "Sect", "Div", "BlockQuote", "Caption", "TOC", "TOCI", "Index", "NonStruct", "Private",
  "H", "H1", "H2", "H3", "H4", "H5", "H6", "P", "L", "LI", "Lbl", "LBody",
  "Table", "TR", "TH", "TD", "THead", "TBody", "TFoot",
  "Span", "Quote", "Note", "Reference", "BibEntry", "Code", "Link", "Annot",
  "Ruby", "RB", "RT", "RP", "Warichu", "WT", "WP",
  "Figure", "Formula", "Form",
] as const;

const standardSet = new Set<string>(STANDARD_TYPES);

export function isStandard(type: string): boolean {
  return standardSet.has(type);
}

export function effectiveType(n: TagNode): string {
  return n.s ?? n.t;
}

export interface TreeIndex {
  byId: Map<number, TagNode>;
  parent: Map<number, number>;
  /** Pre-order (logical reading order) list of ids. */
  order: number[];
  position: Map<number, number>;
  depth: Map<number, number>;
}

export const ROOT = 0;

export function indexTree(tree: TagNode[]): TreeIndex {
  const byId = new Map<number, TagNode>();
  const parent = new Map<number, number>();
  const depth = new Map<number, number>();
  const order: number[] = [];
  const stack: Array<[TagNode, number, number]> = [];
  for (let i = tree.length - 1; i >= 0; i--) stack.push([tree[i], ROOT, 0]);
  while (stack.length) {
    const [node, p, d] = stack.pop()!;
    byId.set(node.id, node);
    parent.set(node.id, p);
    depth.set(node.id, d);
    order.push(node.id);
    const kids = node.k ?? [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], node.id, d + 1]);
  }
  const position = new Map<number, number>();
  order.forEach((id, i) => position.set(id, i));
  return { byId, parent, order, position, depth };
}

export function siblingsOf(tree: TagNode[], idx: TreeIndex, id: number): TagNode[] {
  const p = idx.parent.get(id) ?? ROOT;
  return p === ROOT ? tree : idx.byId.get(p)?.k ?? [];
}

export function ancestors(idx: TreeIndex, id: number): number[] {
  const out: number[] = [];
  let cur = idx.parent.get(id);
  while (cur !== undefined && cur !== ROOT) {
    out.push(cur);
    cur = idx.parent.get(cur);
  }
  return out;
}

export function isDescendant(idx: TreeIndex, id: number, maybeAncestor: number): boolean {
  return ancestors(idx, id).includes(maybeAncestor);
}

export interface MoveTarget {
  parent: number;
  /** Sibling to insert before; 0 appends at the end. */
  before: number;
}

/** Where a tag currently sits, expressed so that moving back to it undoes a move. */
export function currentPlace(tree: TagNode[], idx: TreeIndex, id: number): MoveTarget {
  const sibs = siblingsOf(tree, idx, id);
  const i = sibs.findIndex((n) => n.id === id);
  const next = sibs[i + 1];
  return { parent: idx.parent.get(id) ?? ROOT, before: next ? next.id : 0 };
}

export function moveTargetFor(
  tree: TagNode[],
  idx: TreeIndex,
  id: number,
  dir: "up" | "down" | "out" | "in",
): MoveTarget | null {
  const sibs = siblingsOf(tree, idx, id);
  const i = sibs.findIndex((n) => n.id === id);
  if (i < 0) return null;
  const parent = idx.parent.get(id) ?? ROOT;
  switch (dir) {
    case "up":
      if (i === 0) return null;
      return { parent, before: sibs[i - 1].id };
    case "down":
      if (i === sibs.length - 1) return null;
      return { parent, before: sibs[i + 2] ? sibs[i + 2].id : 0 };
    case "in": {
      if (i === 0) return null;
      return { parent: sibs[i - 1].id, before: 0 };
    }
    case "out": {
      if (parent === ROOT) return null;
      const parentSibs = siblingsOf(tree, idx, parent);
      const pi = parentSibs.findIndex((n) => n.id === parent);
      const after = parentSibs[pi + 1];
      return { parent: idx.parent.get(parent) ?? ROOT, before: after ? after.id : 0 };
    }
  }
}

/** Returns a new tree with `id` moved; the input tree is not modified. */
export function applyMove(tree: TagNode[], id: number, target: MoveTarget): TagNode[] {
  let moving: TagNode | undefined;
  const strip = (nodes: TagNode[]): TagNode[] =>
    nodes.flatMap((n) => {
      if (n.id === id) {
        moving = n;
        return [];
      }
      return n.k ? [{ ...n, k: strip(n.k) }] : [n];
    });
  const stripped = strip(tree);
  if (!moving) return tree;
  const node = moving;
  const insert = (nodes: TagNode[]): TagNode[] => {
    const out = [...nodes];
    const at = target.before ? out.findIndex((n) => n.id === target.before) : -1;
    if (at >= 0) out.splice(at, 0, node);
    else out.push(node);
    return out;
  };
  if (target.parent === ROOT) return insert(stripped);
  const place = (nodes: TagNode[]): TagNode[] =>
    nodes.map((n) => {
      if (n.id === target.parent) return { ...n, k: insert(n.k ?? []) };
      return n.k ? { ...n, k: place(n.k) } : n;
    });
  return place(stripped);
}

/** Replaces scalar attributes of the given nodes, keeping their children. */
export function patchNodes(tree: TagNode[], patches: TagNode[]): TagNode[] {
  if (!patches.length) return tree;
  const byId = new Map(patches.map((p) => [p.id, p]));
  const walk = (nodes: TagNode[]): TagNode[] =>
    nodes.map((n) => {
      const p = byId.get(n.id);
      const kids = n.k ? walk(n.k) : undefined;
      if (!p) return kids === n.k ? n : { ...n, k: kids };
      const { k: _ignored, ...attrs } = p;
      const merged: TagNode = { id: n.id, t: attrs.t, pg: n.pg, mc: n.mc, ob: n.ob };
      for (const f of ["s", "alt", "act", "ttl", "lang", "e", "sum", "sc"] as const) if (attrs[f] !== undefined) merged[f] = attrs[f];
      for (const f of ["rs", "cs"] as const) if (attrs[f] !== undefined) merged[f] = attrs[f];
      if (attrs.pg !== undefined) merged.pg = attrs.pg;
      if (kids) merged.k = kids;
      return merged;
    });
  return walk(tree);
}

export function previewText(n: TagNode): string {
  return n.alt || n.act || n.ttl || "";
}

export function subtreeIds(node: TagNode): number[] {
  const out: number[] = [];
  const walk = (n: TagNode) => {
    out.push(n.id);
    n.k?.forEach(walk);
  };
  walk(node);
  return out;
}

/** Ids of `ids` that are not inside another id of the list. */
export function topLevel(idx: TreeIndex, ids: number[]): number[] {
  const set = new Set(ids);
  return ids.filter((id) => !ancestors(idx, id).some((a) => set.has(a)));
}
