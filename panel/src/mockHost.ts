import type { Host, HostMessage } from "./bridge";
import { applyMove, indexTree, isDescendant, ROOT, type TagNode } from "./model";

export interface DemoBox {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  kind: "text" | "heading" | "image" | "cell" | "link";
}

interface Seed {
  t: string;
  s?: string;
  alt?: string;
  lang?: string;
  box?: Omit<DemoBox, "page"> & { page?: number };
  ob?: number;
  k?: Seed[];
}

const p = (t: string, text: string, y: number, extra: Partial<Seed> = {}, page = 0, h = 30): Seed => ({
  t,
  box: { page, x: 54, y, w: 504, h, text, kind: t.startsWith("H") ? "heading" : "text" },
  ...extra,
});

const li = (label: string, text: string, y: number, page = 0): Seed => ({
  t: "LI",
  k: [
    { t: "Lbl", box: { page, x: 66, y, w: 14, h: 18, text: label, kind: "text" } },
    { t: "LBody", box: { page, x: 84, y, w: 460, h: 18, text, kind: "text" } },
  ],
});

const cell = (t: string, text: string, x: number, y: number, page = 1): Seed => ({
  t,
  box: { page, x, y, w: 248, h: 26, text, kind: "cell" },
});

const SEED: Seed[] = [
  {
    t: "Document",
    k: [
      { t: "Figure", box: { page: 0, x: 54, y: 40, w: 120, h: 44, text: "eRA logo", kind: "image" } },
      p("H1", "eRA Commons Registration Instructions for Individual Applicants", 100, {}, 0, 44),
      p("P", "Individual applicants must register in eRA Commons before submitting an application to NIH.", 156, {}, 0, 36),
      p("P", "Before you begin", 206, {}, 0, 24),
      p("P", "Have the following information ready:", 238, {}, 0, 20),
      {
        t: "L",
        k: [
          li("1.", "Your legal name and a valid e-mail address", 266),
          li("2.", "Your SAM.gov Unique Entity ID", 290),
          li("3.", "The funding opportunity number", 314),
        ],
      },
      p("H3", "Account types", 350, {}, 0, 24),
      { t: "Figure", alt: "image1.png", box: { page: 0, x: 54, y: 384, w: 504, h: 180, text: "screenshot", kind: "image" } },
      p("Body Text", "Choose the 'Individual' account type when asked.", 580, {}, 0, 20),
      p("Title", "Registration steps", 40, {}, 1, 28),
      {
        t: "Table",
        k: [
          { t: "TR", k: [cell("TD", "Step", 54, 84), cell("TD", "What to do", 302, 84)] },
          { t: "TR", k: [cell("TD", "1", 54, 110), cell("TD", "Open the registration form", 302, 110)] },
          { t: "TR", k: [cell("TD", "2", 54, 136), cell("TD", "Enter your SAM.gov UEI", 302, 136)] },
          { t: "TR", k: [cell("TD", "3", 54, 162), cell("TD", "Confirm by e-mail", 302, 162)] },
        ],
      },
      p("P", "Questions? Contact the eRA Service Desk.", 212, {}, 1, 20),
      { t: "Link", ob: 1, box: { page: 1, x: 300, y: 236, w: 200, h: 18, text: "grants.nih.gov/support", kind: "link" } },
    ],
  },
];

const ROLE_MAP: Record<string, string> = { Title: "H2" };

export interface DemoState {
  tree: TagNode[];
  boxes: Map<number, DemoBox>;
  selected: number;
  tagMode: boolean;
  chords: Set<string>;
}

export function buildDemoTree(): { tree: TagNode[]; boxes: Map<number, DemoBox> } {
  let next = 101;
  const boxes = new Map<number, DemoBox>();
  const build = (s: Seed): TagNode => {
    const id = next++;
    const n: TagNode = { id, t: s.t };
    if (ROLE_MAP[s.t]) n.s = ROLE_MAP[s.t];
    if (s.alt) n.alt = s.alt;
    if (s.lang) n.lang = s.lang;
    if (s.box) {
      const box: DemoBox = { page: s.box.page ?? 0, ...s.box } as DemoBox;
      boxes.set(id, box);
      n.pg = box.page;
      if (s.t !== "Link") n.mc = 1;
    }
    if (s.ob) n.ob = s.ob;
    if (s.k) {
      n.k = s.k.map(build);
      if (n.pg === undefined) n.pg = n.k.find((c) => c.pg !== undefined)?.pg;
    }
    return n;
  };
  return { tree: SEED.map(build), boxes };
}

type Listener = () => void;

/**
 * In-browser stand-in for the Acrobat plug-in. It speaks the same protocol and
 * also simulates the page view (focus, Tag Mode key capture, click-to-select).
 */
export class DemoHost implements Host {
  kind = "demo" as const;
  state: DemoState;
  latencyMs = 1;
  private cb: ((m: HostMessage) => void) | null = null;
  private listeners = new Set<Listener>();
  log: Record<string, unknown>[] = [];
  focusPageHandler: (() => void) | null = null;
  focusPanelHandler: (() => void) | null = null;

  constructor() {
    const { tree, boxes } = buildDemoTree();
    this.state = { tree, boxes, selected: 0, tagMode: false, chords: new Set() };
  }

  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private changed() {
    this.state = { ...this.state };
    this.listeners.forEach((l) => l());
  }

  onMessage(cb: (m: HostMessage) => void) {
    this.cb = cb;
  }

  private emit(m: HostMessage) {
    const deliver = () => this.cb?.(m);
    if (this.latencyMs > 0) setTimeout(deliver, this.latencyMs);
    else deliver();
  }

  private docMessage(): HostMessage {
    return {
      type: "doc",
      open: true,
      name: "era_registration_instructions_for_individual_applicants.pdf",
      pages: 2,
      tagged: true,
      tree: structuredClone(this.state.tree),
    };
  }

  private findNode(id: number): TagNode | undefined {
    return indexTree(this.state.tree).byId.get(id);
  }

  private nodeAttrs(id: number): TagNode | null {
    const n = this.findNode(id);
    if (!n) return null;
    const { k: _kids, ...attrs } = n;
    return structuredClone(attrs);
  }

  send(msg: Record<string, unknown>) {
    this.log.push(msg);
    const cmd = msg.cmd as string;
    const req = msg.req as number | undefined;
    const done = (ok: boolean, nodes: number[] = [], error?: string) =>
      this.emit({ type: "done", req, ok, ms: 0.4, error, nodes: nodes.map((id) => this.nodeAttrs(id)).filter(Boolean) });

    switch (cmd) {
      case "ready":
        this.emit({ type: "hello", version: "0.1.0", host: "demo", tagMode: this.state.tagMode, keymap: null });
        this.emit(this.docMessage());
        break;
      case "keys":
        this.state.chords = new Set((msg.chords as string[]) ?? []);
        break;
      case "select":
        this.state.selected = msg.id as number;
        this.changed();
        break;
      case "setType": {
        const ids = msg.ids as number[];
        const value = String(msg.value);
        const mutate = (nodes: TagNode[]): TagNode[] =>
          nodes.map((n) => {
            const kids = n.k ? mutate(n.k) : undefined;
            if (!ids.includes(n.id)) return kids ? { ...n, k: kids } : n;
            const updated: TagNode = { ...n, t: value, k: kids };
            if (ROLE_MAP[value]) updated.s = ROLE_MAP[value];
            else delete updated.s;
            if (!kids) delete updated.k;
            return updated;
          });
        this.state.tree = mutate(this.state.tree);
        this.changed();
        done(true, ids);
        break;
      }
      case "setText": {
        const id = msg.id as number;
        const field = msg.field as "alt" | "act" | "ttl" | "lang";
        const value = String(msg.value ?? "");
        const mutate = (nodes: TagNode[]): TagNode[] =>
          nodes.map((n) => {
            const kids = n.k ? mutate(n.k) : undefined;
            const copy: TagNode = kids ? { ...n, k: kids } : { ...n };
            if (n.id === id) {
              if (value) copy[field] = value;
              else delete copy[field];
            }
            return copy;
          });
        this.state.tree = mutate(this.state.tree);
        this.changed();
        done(true, [id]);
        break;
      }
      case "move": {
        const id = msg.id as number;
        const parent = msg.parent as number;
        const idx = indexTree(this.state.tree);
        if (parent !== ROOT && (parent === id || isDescendant(idx, parent, id))) {
          done(false, [], "Cannot move a tag inside itself");
          break;
        }
        this.state.tree = applyMove(this.state.tree, id, { parent, before: msg.before as number });
        this.changed();
        done(true);
        break;
      }
      case "tagMode":
        this.state.tagMode = !!msg.on;
        this.emit({ type: "mode", tagMode: this.state.tagMode });
        this.changed();
        break;
      case "focusPage":
        this.focusPageHandler?.();
        break;
      case "focusPanel":
        this.focusPanelHandler?.();
        break;
      case "refresh":
        this.emit(this.docMessage());
        break;
      default:
        break;
    }
  }

  /** Simulates the plug-in's page-view key handler. Returns true when consumed. */
  pageKey(chord: string): boolean {
    if (chord === "ctrl+alt+t") {
      this.send({ cmd: "tagMode", on: !this.state.tagMode });
      return true;
    }
    if (!this.state.tagMode) return false;
    if (chord === "escape") {
      this.send({ cmd: "tagMode", on: false });
      return true;
    }
    if (!this.state.chords.has(chord)) return false;
    this.emit({ type: "key", chord });
    return true;
  }

  /** Simulates a click on the page in Tag Mode. */
  pageClick(id: number): boolean {
    if (!this.state.tagMode) return false;
    this.state.selected = id;
    this.changed();
    this.emit({ type: "select", id });
    return true;
  }
}
