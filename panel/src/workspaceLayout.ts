/** Dockable remediation tools. One instance of each. */
export const TOOLS = ["tags", "properties", "bookmarks", "content", "results", "search", "table", "verapdf", "document", "bulk"] as const;
export type ToolId = (typeof TOOLS)[number];

export const TOOL_LABEL: Record<ToolId, string> = {
  tags: "Tags",
  properties: "Properties",
  bookmarks: "Bookmarks",
  content: "Untagged Content",
  results: "Checker Results",
  search: "Search Tags",
  table: "Table Editor",
  verapdf: "veraPDF",
  document: "Document",
  bulk: "Bulk Tools",
};

const TOOL_SET = new Set<string>(TOOLS);

export interface Group {
  id: string;
  tabs: ToolId[];
  active: ToolId;
  /** Share of the column's height. */
  size: number;
}

export interface Side {
  width: number;
  groups: Group[];
}

export interface FloatWin {
  id: ToolId;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
}

export type Memory =
  | { kind: "tab"; side: "left" | "right"; groupIndex: number; tabIndex: number }
  | { kind: "group"; side: "left" | "right"; groupIndex: number }
  | { kind: "float"; x: number; y: number; w: number; h: number }
  | { kind: "bottom"; height: number };

export interface WorkspaceLayout {
  version: 1;
  seq: number;
  left: Side | null;
  right: Side | null;
  /** The focused data editor docked under the page. */
  bottom: { height: number; tool: "table" | "verapdf" } | null;
  floats: FloatWin[];
  memory: Partial<Record<ToolId, Memory>>;
  lastActive: ToolId | null;
}

export type Drop =
  | { type: "left" }
  | { type: "right" }
  | { type: "above"; tool: ToolId }
  | { type: "below"; tool: ToolId }
  | { type: "tab"; tool: ToolId }
  | { type: "float"; x: number; y: number };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function defaultLayout(): WorkspaceLayout {
  return {
    version: 1,
    seq: 2,
    left: null,
    right: {
      width: 420,
      groups: [
        { id: "g1", tabs: ["tags"], active: "tags", size: 2 },
        { id: "g2", tabs: ["properties"], active: "properties", size: 1 },
      ],
    },
    bottom: null,
    floats: [],
    memory: {},
    lastActive: "tags",
  };
}

export function isTool(value: string): value is ToolId {
  return TOOL_SET.has(value);
}

function clone(layout: WorkspaceLayout): WorkspaceLayout {
  return {
    version: 1,
    seq: layout.seq,
    left: layout.left ? { width: layout.left.width, groups: layout.left.groups.map(cloneGroup) } : null,
    right: layout.right ? { width: layout.right.width, groups: layout.right.groups.map(cloneGroup) } : null,
    bottom: layout.bottom ? { height: layout.bottom.height, tool: layout.bottom.tool } : null,
    floats: layout.floats.map((f) => ({ ...f })),
    memory: { ...layout.memory },
    lastActive: layout.lastActive,
  };
}

function cloneGroup(g: Group): Group {
  return { id: g.id, tabs: [...g.tabs], active: g.active, size: g.size };
}

function gid(layout: WorkspaceLayout): string {
  layout.seq += 1;
  return `g${layout.seq}`;
}

export function isOpen(layout: WorkspaceLayout, id: ToolId): boolean {
  return locate(layout, id) !== null;
}

export function openTools(layout: WorkspaceLayout): ToolId[] {
  const ids: ToolId[] = [];
  for (const side of [layout.left, layout.right]) for (const g of side?.groups ?? []) ids.push(...g.tabs);
  ids.push(...layout.floats.map((f) => f.id));
  if (layout.bottom) ids.push(layout.bottom.tool);
  return ids;
}

type Place = { side: "left" | "right"; group: number; tab: number } | { float: number } | { bottom: true };

function locate(layout: WorkspaceLayout, id: ToolId): Place | null {
  for (const side of ["left", "right"] as const) {
    const groups = layout[side]?.groups ?? [];
    for (let g = 0; g < groups.length; g++) {
      const tab = groups[g].tabs.indexOf(id);
      if (tab >= 0) return { side, group: g, tab };
    }
  }
  const float = layout.floats.findIndex((f) => f.id === id);
  if (float >= 0) return { float };
  if (layout.bottom && id === layout.bottom.tool) return { bottom: true };
  return null;
}

function rememberOf(layout: WorkspaceLayout, id: ToolId): Memory | null {
  const at = locate(layout, id);
  if (!at) return null;
  if ("bottom" in at) return { kind: "bottom", height: layout.bottom?.height ?? 340 };
  if ("float" in at) {
    const f = layout.floats[at.float];
    return { kind: "float", x: f.x, y: f.y, w: f.w, h: f.h };
  }
  const group = layout[at.side]!.groups[at.group];
  if (group.tabs.length === 1) return { kind: "group", side: at.side, groupIndex: at.group };
  return { kind: "tab", side: at.side, groupIndex: at.group, tabIndex: at.tab };
}

/** Removes a tool and drops empty groups or columns. */
function extract(layout: WorkspaceLayout, id: ToolId): WorkspaceLayout {
  const next = clone(layout);
  next.left = strip(next.left, id);
  next.right = strip(next.right, id);
  next.floats = next.floats.filter((f) => f.id !== id);
  if (next.bottom && id === next.bottom.tool) next.bottom = null;
  if (next.lastActive === id) next.lastActive = openTools(next)[0] ?? null;
  return next;
}

function strip(side: Side | null, id: ToolId): Side | null {
  if (!side) return null;
  const groups = side.groups
    .map((g) => {
      const tabs = g.tabs.filter((t) => t !== id);
      if (!tabs.length) return null;
      return { ...g, tabs, active: tabs.includes(g.active) ? g.active : tabs[0] };
    })
    .filter((g): g is Group => !!g);
  return groups.length ? { ...side, groups } : null;
}

function activate(layout: WorkspaceLayout, id: ToolId): WorkspaceLayout {
  const next = clone(layout);
  const at = locate(next, id);
  if (!at) return next;
  if ("bottom" in at) {
    next.lastActive = id;
    return next;
  }
  if ("float" in at) {
    const z = Math.max(0, ...next.floats.map((f) => f.z)) + 1;
    next.floats[at.float] = { ...next.floats[at.float], z };
  } else {
    const g = next[at.side]!.groups[at.group];
    g.active = id;
  }
  next.lastActive = id;
  return next;
}

function ensureSide(layout: WorkspaceLayout, side: "left" | "right"): Side {
  if (!layout[side]) layout[side] = { width: 360, groups: [] };
  return layout[side]!;
}

function addGroup(layout: WorkspaceLayout, side: "left" | "right", index: number, id: ToolId) {
  const column = ensureSide(layout, side);
  const group: Group = { id: gid(layout), tabs: [id], active: id, size: 1 };
  const at = Math.max(0, Math.min(index, column.groups.length));
  column.groups.splice(at, 0, group);
  layout.lastActive = id;
}

function addTab(layout: WorkspaceLayout, side: "left" | "right", groupIndex: number, tabIndex: number, id: ToolId) {
  const groups = layout[side]?.groups;
  if (!groups?.[groupIndex]) return addGroup(layout, side, groupIndex, id);
  const g = groups[groupIndex];
  const at = Math.max(0, Math.min(tabIndex, g.tabs.length));
  g.tabs.splice(at, 0, id);
  g.active = id;
  layout.lastActive = id;
}

/** Opens a tool, or activates it when it is already visible. Reopening uses the last valid place. */
export function reveal(layout: WorkspaceLayout, id: ToolId): WorkspaceLayout {
  if (!isTool(id)) return layout;
  if (id === "table" || id === "verapdf") {
    const at = locate(layout, id);
    if (at && "bottom" in at) return activate(layout, id);
    const remembered = layout.memory[id];
    const height = remembered?.kind === "bottom" ? remembered.height : layout.bottom?.height ?? 340;
    return openBottom(layout, id, height);
  }
  if (isOpen(layout, id)) return activate(layout, id);
  const next = clone(layout);
  const mem = next.memory[id];
  if (mem?.kind === "float") {
    const z = Math.max(1, ...next.floats.map((f) => f.z)) + 1;
    next.floats.push({ id, x: mem.x, y: mem.y, w: mem.w, h: mem.h, z });
    next.lastActive = id;
    return next;
  }
  if (mem?.kind === "tab") return placeTab(next, id, mem.side, mem.groupIndex, mem.tabIndex);
  if (mem?.kind === "group") {
    addGroup(next, mem.side, mem.groupIndex, id);
    return next;
  }
  return dock(next, id, "right");
}

/** Puts the table editor under the page and keeps Properties on the right. */
export function openTable(layout: WorkspaceLayout, height = 340): WorkspaceLayout {
  return openBottom(layout, "table", height);
}

export function openBottom(layout: WorkspaceLayout, tool: "table" | "verapdf", height = 340): WorkspaceLayout {
  const next = extract(layout, tool);
  if (next.bottom) next.memory = { ...next.memory, [next.bottom.tool]: { kind: "bottom", height: next.bottom.height } };
  next.bottom = { tool, height: Math.max(180, Math.round(height)) };
  next.lastActive = tool;
  if (isOpen(next, "properties")) return next;
  const withProps = dock(next, "properties", "right");
  withProps.lastActive = tool;
  return withProps;
}

export function resizeBottom(layout: WorkspaceLayout, height: number): WorkspaceLayout {
  if (!layout.bottom) return layout;
  const next = clone(layout);
  next.bottom = { tool: layout.bottom.tool, height: Math.max(180, Math.round(height)) };
  return next;
}

function placeTab(layout: WorkspaceLayout, id: ToolId, side: "left" | "right", groupIndex: number, tabIndex: number): WorkspaceLayout {
  addTab(layout, side, groupIndex, tabIndex, id);
  return layout;
}

export function closeTool(layout: WorkspaceLayout, id: ToolId): WorkspaceLayout {
  const memory = rememberOf(layout, id);
  const next = extract(layout, id);
  if (memory) next.memory = { ...next.memory, [id]: memory };
  return next;
}

export function dock(layout: WorkspaceLayout, id: ToolId, side: "left" | "right"): WorkspaceLayout {
  const next = extract(layout, id);
  addGroup(next, side, side === "left" ? 0 : next[side]?.groups.length ?? 0, id);
  return next;
}

export function placeBeside(layout: WorkspaceLayout, id: ToolId, target: ToolId, where: "above" | "below"): WorkspaceLayout {
  const at = locate(layout, target);
  if (!at || !("side" in at) || id === target) return layout;
  const next = extract(layout, id);
  const again = locate(next, target);
  if (!again || !("side" in again)) return dock(next, id, "right");
  addGroup(next, again.side, again.group + (where === "below" ? 1 : 0), id);
  return next;
}

export function groupWith(layout: WorkspaceLayout, id: ToolId, target: ToolId): WorkspaceLayout {
  const at = locate(layout, target);
  if (!at || !("side" in at) || id === target) return layout;
  const next = extract(layout, id);
  const again = locate(next, target);
  if (!again || !("side" in again)) return dock(next, id, "right");
  addTab(next, again.side, again.group, next[again.side]!.groups[again.group].tabs.length, id);
  return next;
}

export function floatTool(layout: WorkspaceLayout, id: ToolId, x: number, y: number, w = 360, h = 440): WorkspaceLayout {
  const next = extract(layout, id);
  const z = Math.max(1, ...next.floats.map((f) => f.z)) + 1;
  next.floats.push({ id, x, y, w, h, z });
  next.lastActive = id;
  return next;
}

export function raiseFloat(layout: WorkspaceLayout, id: ToolId): WorkspaceLayout {
  const f = layout.floats.find((item) => item.id === id);
  if (!f) return layout;
  const top = Math.max(...layout.floats.map((item) => item.z));
  if (f.z === top && layout.lastActive === id) return layout;
  return moveFloat(layout, id, f.x, f.y);
}

export function moveFloat(layout: WorkspaceLayout, id: ToolId, x: number, y: number): WorkspaceLayout {
  const next = clone(layout);
  const f = next.floats.find((item) => item.id === id);
  if (!f) return layout;
  f.x = x;
  f.y = y;
  f.z = Math.max(...next.floats.map((item) => item.z)) + 1;
  next.lastActive = id;
  return next;
}

export function resizeFloat(layout: WorkspaceLayout, id: ToolId, w: number, h: number): WorkspaceLayout {
  const next = clone(layout);
  const f = next.floats.find((item) => item.id === id);
  if (!f) return layout;
  f.w = Math.max(220, w);
  f.h = Math.max(160, h);
  return next;
}

export function resizeSide(layout: WorkspaceLayout, side: "left" | "right", width: number): WorkspaceLayout {
  if (!layout[side]) return layout;
  const next = clone(layout);
  next[side]!.width = Math.max(200, Math.round(width));
  return next;
}

/** Moves the boundary between two stacked groups by `delta` pixels, given the column height. */
export function resizeStack(layout: WorkspaceLayout, side: "left" | "right", groupIndex: number, delta: number, height: number): WorkspaceLayout {
  const groups = layout[side]?.groups;
  if (!groups || groupIndex < 0 || groupIndex >= groups.length - 1 || height <= 0) return layout;
  const next = clone(layout);
  const list = next[side]!.groups;
  const total = list.reduce((sum, g) => sum + g.size, 0) || 1;
  const px = height / total;
  list[groupIndex].size = Math.max(0.4, list[groupIndex].size + delta / px);
  list[groupIndex + 1].size = Math.max(0.4, list[groupIndex + 1].size - delta / px);
  return next;
}

export function reorderTab(layout: WorkspaceLayout, id: ToolId, toIndex: number): WorkspaceLayout {
  const at = locate(layout, id);
  if (!at || !("side" in at)) return layout;
  const next = clone(layout);
  const g = next[at.side]!.groups[at.group];
  g.tabs = g.tabs.filter((t) => t !== id);
  g.tabs.splice(Math.max(0, Math.min(toIndex, g.tabs.length)), 0, id);
  g.active = id;
  next.lastActive = id;
  return next;
}

export function applyDrop(layout: WorkspaceLayout, id: ToolId, drop: Drop): WorkspaceLayout {
  if (drop.type === "left" || drop.type === "right") return dock(layout, id, drop.type);
  if (drop.type === "above" || drop.type === "below") return placeBeside(layout, id, drop.tool, drop.type);
  if (drop.type === "tab") return groupWith(layout, id, drop.tool);
  return floatTool(layout, id, drop.x, drop.y);
}

export function hitDrop(px: number, py: number, workspace: Rect, page: Rect, groups: Array<{ tool: ToolId; rect: Rect }>): Drop {
  const edge = 32;
  if (px <= workspace.x + edge) return { type: "left" };
  if (px >= workspace.x + workspace.w - edge) return { type: "right" };
  const group = groups.find((g) => px >= g.rect.x && px <= g.rect.x + g.rect.w && py >= g.rect.y && py <= g.rect.y + g.rect.h);
  if (group && group.rect.h > 0) {
    const rel = (py - group.rect.y) / group.rect.h;
    if (rel < 0.22) return { type: "above", tool: group.tool };
    if (rel > 0.78) return { type: "below", tool: group.tool };
    return { type: "tab", tool: group.tool };
  }
  void page;
  return { type: "float", x: Math.round(px - workspace.x - 40), y: Math.round(py - workspace.y - 16) };
}

/** Keeps a floating title bar inside the workspace. */
export function clampFloats(layout: WorkspaceLayout, width: number, height: number): WorkspaceLayout {
  if (width < 80 || height < 80) return layout;
  let changed = false;
  const floats = layout.floats.map((f) => {
    const w = Math.min(Math.max(220, f.w), Math.max(220, width - 16));
    const h = Math.min(Math.max(160, f.h), Math.max(160, height - 16));
    const x = Math.min(Math.max(0, f.x), Math.max(0, width - 120));
    const y = Math.min(Math.max(0, f.y), Math.max(0, height - 36));
    if (x !== f.x || y !== f.y || w !== f.w || h !== f.h) changed = true;
    return { ...f, x, y, w, h };
  });
  return changed ? { ...layout, floats } : layout;
}

function memoryFrom(value: unknown): Memory | null {
  if (!value || typeof value !== "object") return null;
  const mem = value as Partial<Memory>;
  if (mem.kind === "float" && [mem.x, mem.y, mem.w, mem.h].every((n) => typeof n === "number" && Number.isFinite(n)))
    return { kind: "float", x: mem.x!, y: mem.y!, w: mem.w!, h: mem.h! };
  if (mem.kind === "bottom" && typeof mem.height === "number" && Number.isFinite(mem.height)) return { kind: "bottom", height: mem.height };
  if (mem.kind === "group" && (mem.side === "left" || mem.side === "right") && typeof mem.groupIndex === "number")
    return { kind: "group", side: mem.side, groupIndex: mem.groupIndex };
  if (mem.kind === "tab" && (mem.side === "left" || mem.side === "right") && typeof mem.groupIndex === "number" && typeof mem.tabIndex === "number")
    return { kind: "tab", side: mem.side, groupIndex: mem.groupIndex, tabIndex: mem.tabIndex };
  return null;
}

function sideFrom(value: unknown): Side | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { width?: unknown; groups?: unknown };
  if (!Array.isArray(raw.groups)) return null;
  const groups: Group[] = [];
  for (const item of raw.groups) {
    if (!item || typeof item !== "object") continue;
    const g = item as { id?: unknown; tabs?: unknown; active?: unknown; size?: unknown };
    if (typeof g.id !== "string" || !Array.isArray(g.tabs)) continue;
    const tabs = g.tabs.filter((t): t is ToolId => typeof t === "string" && isTool(t));
    const unique = [...new Set(tabs)];
    if (!unique.length) continue;
    const active = typeof g.active === "string" && unique.includes(g.active as ToolId) ? (g.active as ToolId) : unique[0];
    const size = typeof g.size === "number" && g.size > 0 ? g.size : 1;
    groups.push({ id: g.id, tabs: unique, active, size });
  }
  if (!groups.length) return null;
  const width = typeof raw.width === "number" && raw.width >= 200 ? raw.width : 360;
  return { width, groups };
}

/** Recovers a saved layout. Unknown tools are ignored. Corrupt data becomes the default. */
export function parseLayout(value: unknown): WorkspaceLayout {
  if (!value || typeof value !== "object") return defaultLayout();
  const raw = value as Partial<WorkspaceLayout>;
  if (raw.version !== 1) return defaultLayout();
  const base = defaultLayout();
  const left = sideFrom(raw.left);
  const right = sideFrom(raw.right);
  const seen = new Set<ToolId>();
  const take = (id: ToolId) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  };
  const cleanSide = (side: Side | null): Side | null => {
    if (!side) return null;
    const groups = side.groups
      .map((g) => {
        const tabs = g.tabs.filter(take);
        if (!tabs.length) return null;
        return { ...g, tabs, active: tabs.includes(g.active) ? g.active : tabs[0] };
      })
      .filter((g): g is Group => !!g);
    return groups.length ? { width: side.width, groups } : null;
  };
  const floats: FloatWin[] = [];
  if (Array.isArray(raw.floats)) {
    for (const item of raw.floats) {
      if (!item || typeof item !== "object") continue;
      const f = item as Partial<FloatWin>;
      if (typeof f.id !== "string" || !isTool(f.id) || !take(f.id)) continue;
      if ([f.x, f.y, f.w, f.h, f.z].some((n) => typeof n !== "number" || !Number.isFinite(n))) continue;
      floats.push({ id: f.id, x: f.x!, y: f.y!, w: f.w!, h: f.h!, z: f.z! });
    }
  }
  const memory: WorkspaceLayout["memory"] = {};
  if (raw.memory && typeof raw.memory === "object") {
    for (const [key, mem] of Object.entries(raw.memory as Record<string, unknown>)) {
      const parsed = memoryFrom(mem);
      if (isTool(key) && parsed) memory[key] = parsed;
    }
  }
  const last = typeof raw.lastActive === "string" && isTool(raw.lastActive) ? raw.lastActive : "tags";
  const seq = typeof raw.seq === "number" && raw.seq > 0 ? raw.seq : base.seq;
  const bottomRaw = raw.bottom && typeof raw.bottom === "object" ? raw.bottom as { height?: unknown; tool?: unknown } : null;
  const height = bottomRaw?.height;
  const tool: "table" | "verapdf" = bottomRaw?.tool === "verapdf" ? "verapdf" : "table";
  const bottom = typeof height === "number" && Number.isFinite(height) && !seen.has(tool) ? { tool, height: Math.max(180, height) } : null;
  if (bottom) seen.add(bottom.tool);
  return { version: 1, seq, left: cleanSide(left), right: cleanSide(right), bottom, floats, memory, lastActive: last };
}
