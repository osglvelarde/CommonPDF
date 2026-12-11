import type { Engine } from "./engine";
import { describeChord } from "./keymap";

export interface CommandItem {
  id: string;
  label: string;
  icon?: string;
  action?: string;
  shortcut?: string;
  disabled?: boolean;
  separator?: boolean;
  children?: CommandItem[];
}

export const TAG_GROUPS: Array<{ label: string; roles: string[] }> = [
  { label: "Basic", roles: ["P", "H", "H1", "H2", "H3", "H4", "H5", "H6"] },
  { label: "Figures", roles: ["Figure", "Caption", "Formula"] },
  { label: "Lists", roles: ["L", "LI", "Lbl", "LBody"] },
  { label: "Tables", roles: ["Table", "TR", "TH", "TD", "THead", "TBody", "TFoot"] },
  { label: "Document Structure", roles: ["Document", "Part", "Art", "Sect", "Div", "BlockQuote"] },
  { label: "Other Tags", roles: ["Span", "Link", "Reference", "Note", "TOC", "TOCI", "Form", "BibEntry", "Code", "Quote", "Index", "Ruby", "RB", "RT", "RP", "Warichu", "WT", "WP", "Annot", "NonStruct", "Private"] },
];

export const ARTIFACT_TYPES = ["Artifact", "Layout", "Background", "Pagination", "Header", "Footer", "Watermark", "Page Number", "Page"] as const;

const ROLE_LABEL: Record<string, string> = {
  P: "Paragraph (P)", H: "Heading (H)", H1: "Heading 1", H2: "Heading 2", H3: "Heading 3", H4: "Heading 4", H5: "Heading 5", H6: "Heading 6",
  L: "List (L)", LI: "List Item (LI)", Lbl: "Label (Lbl)", LBody: "List Body (LBody)",
  TR: "Table Row (TR)", TH: "Table Header (TH)", TD: "Table Data (TD)",
};

function shortcut(engine: Engine, action?: string): string {
  if (!action) return "";
  const chord = engine.shortcutFor(action);
  return chord ? describeChord(chord) : "";
}

function item(engine: Engine, id: string, label: string, action = id, disabled = false): CommandItem {
  return { id, label, action, disabled, shortcut: shortcut(engine, action) };
}

export function tagMenu(engine: Engine, prefix: "tag" | "convert" | "child" | "sibling" = "tag"): CommandItem[] {
  const custom = Object.keys(engine.state.meta?.roleMap ?? {}).filter((role) => !TAG_GROUPS.some((group) => group.roles.includes(role)));
  const groups = custom.length ? [...TAG_GROUPS, { label: "Custom Roles", roles: custom }] : TAG_GROUPS;
  return groups.map((group) => ({
    id: `${prefix}-${group.label}`,
    label: group.label,
    children: group.roles.map((role) => ({
      id: `${prefix}:${role}`,
      label: ROLE_LABEL[role] ?? role,
      action: `${prefix}:${role}`,
      shortcut: shortcut(engine, prefix === "convert" ? `convert:${role}` : prefix === "tag" ? `tag:${role}` : undefined),
    })),
  }));
}

export function artifactMenu(engine: Engine, actionPrefix: "artifact" | "artifactContent" | "reclassifyArtifact"): CommandItem[] {
  return ARTIFACT_TYPES.map((type) => ({
    id: `${actionPrefix}:${type}`,
    label: type === "Artifact" ? "General Artifact" : type,
    action: `${actionPrefix}:${type}`,
    shortcut: type === "Artifact" ? shortcut(engine, "artifact") : type === "Header" || type === "Footer" ? shortcut(engine, "artifactPagination") : "",
  }));
}

export function shortcutLabel(engine: Engine, entry: CommandItem): string {
  return entry.shortcut || (entry.action ? shortcut(engine, entry.action) : "");
}

export function tagContextMenu(engine: Engine): CommandItem[] {
  const has = engine.state.selection.length > 0;
  const cut = engine.state.cutSelection.length > 0 || engine.state.contentCutSelection.length > 0;
  return [
    item(engine, "expandAll", "Expand All", "expandAll"),
    item(engine, "collapseAll", "Collapse All", "collapseAll"),
    item(engine, "expandBranch", "Expand Selected Branch", "expandBranch", !has),
    item(engine, "collapseBranch", "Collapse Selected Branch", "collapseBranch", !has),
    { id: "sep-structure", label: "", separator: true },
    { id: "insert", label: "Insert Tag", disabled: !has, children: tagMenu(engine, "tag") },
    { id: "convert", label: "Convert Tag", disabled: !has, children: tagMenu(engine, "convert") },
    { id: "child", label: "Create Child Tag", disabled: !has, children: tagMenu(engine, "child") },
    { id: "sibling", label: "Create Sibling Tag", disabled: !has, children: tagMenu(engine, "sibling") },
    { id: "sep-move", label: "", separator: true },
    item(engine, "moveUp", "Move Up", "moveUp", !has),
    item(engine, "moveDown", "Move Down", "moveDown", !has),
    item(engine, "moveBeginning", "Move to Beginning", "moveBeginning", !has),
    item(engine, "moveEnd", "Move to End", "moveEnd", !has),
    item(engine, "cut", "Cut", "cut", !has),
    item(engine, "pasteInside", "Paste Inside", "pasteInside", !cut),
    item(engine, "pasteBefore", "Paste Before", "pasteBefore", !cut),
    item(engine, "pasteAfter", "Paste After", "pasteAfter", !cut),
    { id: "sep-edit", label: "", separator: true },
    item(engine, "merge", "Merge Tags", "merge", engine.state.selection.length < 2),
    item(engine, "wrap", "Wrap in Parent", "wrap", !has),
    item(engine, "unwrap", "Unwrap Tag", "unwrap", !has),
    { id: "artifact", label: "Mark as Artifact", disabled: !has, children: artifactMenu(engine, "artifact") },
    item(engine, "deleteTag", "Delete Tag", "deleteTag", !has),
    item(engine, "findEmptyTags", "Find Empty Tags", "findEmptyTags"),
    { id: "sep-text", label: "", separator: true },
    item(engine, "editAlt", "Edit Alternate Text", "editAlt", !has),
    item(engine, "editActual", "Edit Actual Text", "editActual", !has),
    item(engine, "editLang", "Edit Language", "editLang", !has),
    item(engine, "properties", "Properties", "showProperties"),
  ];
}

export function contentContextMenu(engine: Engine): CommandItem[] {
  const has = engine.state.contentSelection.length > 0 || !!engine.state.contentFocus;
  const cut = engine.state.contentCutSelection.length > 0;
  return [
    item(engine, "locateOnPage", "Locate on Page", "locateOnPage", !has),
    item(engine, "selectParent", "Select Parent Tag", "selectParent", !has),
    { id: "create", label: "Create Tag from Selection", disabled: !has, children: tagMenu(engine, "tag") },
    item(engine, "moveToTag", "Move to Tag", "moveToTag", !has),
    { id: "sep-move", label: "", separator: true },
    item(engine, "moveContentUp", "Move Up", "moveContentUp", !has),
    item(engine, "moveContentDown", "Move Down", "moveContentDown", !has),
    item(engine, "moveContentBeginning", "Move to Beginning", "moveContentBeginning", !has),
    item(engine, "moveContentEnd", "Move to End", "moveContentEnd", !has),
    item(engine, "cutContent", "Cut", "cutContent", !has),
    item(engine, "pasteContentBefore", "Paste Before", "pasteContentBefore", !cut),
    item(engine, "pasteContentAfter", "Paste After", "pasteContentAfter", !cut),
    item(engine, "pasteContentInside", "Paste Inside", "pasteContentInside", !cut),
    { id: "sep-artifact", label: "", separator: true },
    { id: "artifact", label: "Mark as Artifact", disabled: !has, children: artifactMenu(engine, "artifactContent") },
    item(engine, "copyText", "Copy Text", "copyText", !has),
    item(engine, "properties", "Properties", "showProperties"),
  ];
}

export function pageContextMenu(engine: Engine, candidate?: { owner?: number; status?: string; text?: string; artifactAt?: number }): CommandItem[] {
  const tagged = candidate?.owner !== undefined;
  const artifact = candidate?.status === "artifact" && candidate.artifactAt !== undefined;
  const cut = engine.state.cutSelection.length > 0 || engine.state.contentCutSelection.length > 0;
  return [
    item(engine, "locate", tagged ? "Locate in Tags Tree" : "Locate in Untagged Content", tagged ? "view:tags" : "view:content"),
    item(engine, "selectParent", "Select Parent Tag", "selectParent", !tagged),
    { id: "insert", label: "Insert Tag", children: tagMenu(engine, "tag") },
    { id: "convert", label: "Convert Tag", disabled: !tagged, children: tagMenu(engine, "convert") },
    item(engine, "moveToTag", "Move to Tag", "moveToTag", !engine.state.contentSelection.length && !engine.state.pageSelection.length),
    item(engine, "cut", "Cut", "cut", !tagged && !engine.state.contentSelection.length),
    { id: "artifact", label: "Mark as Artifact", disabled: artifact, children: artifactMenu(engine, "artifactContent") },
    ...(artifact ? [{ id: "reclassify", label: "Change Artifact", children: artifactMenu(engine, "reclassifyArtifact") }, item(engine, "untagArtifact", "Return to Untagged Content", "untagArtifact"), { id: "tagArtifact", label: "Create Tag from Artifact", children: tagMenu(engine, "tag").map((group) => ({ ...group, children: group.children?.map((child) => ({ ...child, action: child.action?.replace(/^tag:/, "artifactTag:"), id: child.id.replace(/^tag:/, "artifactTag:") })) })) }] : []),
    { id: "sep-text", label: "", separator: true },
    item(engine, "editAlt", "Edit Alternate Text", "editAlt", !tagged),
    item(engine, "editActual", "Edit Actual Text", "editActual", !tagged),
    item(engine, "editLang", "Edit Language", "editLang", !tagged),
    item(engine, "addBookmark", "Create Bookmark", "addBookmark"),
    item(engine, "copyText", "Copy Text", "copyText", !candidate?.text),
    item(engine, "properties", "Properties", "showProperties"),
    item(engine, "clearSelection", "Clear Selection", "clearSelection"),
    item(engine, "pasteInside", "Paste", "pasteInside", !cut),
  ];
}
