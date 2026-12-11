import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { shortcutLabel, type CommandItem } from "./commandRegistry";
import type { Engine } from "./engine";

function focusable(items: CommandItem[]): number[] {
  return items.map((item, index) => (item.separator || item.disabled ? -1 : index)).filter((index) => index >= 0);
}

export function ContextMenu({
  engine,
  items,
  x,
  y,
  label,
  onClose,
  onAction,
}: {
  engine: Engine;
  items: CommandItem[];
  x: number;
  y: number;
  label: string;
  onClose: () => void;
  onAction: (action: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState(() => focusable(items)[0] ?? 0);
  const [open, setOpen] = useState<number | null>(null);
  const [pos, setPos] = useState({ x, y });

  useEffect(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPos({ x: Math.max(4, Math.min(x, window.innerWidth - rect.width - 4)), y: Math.max(4, Math.min(y, window.innerHeight - rect.height - 4)) });
  }, [x, y, items.length]);

  const move = (delta: number) => {
    const indexes = focusable(items);
    if (!indexes.length) return;
    const at = Math.max(0, indexes.indexOf(focus));
    setFocus(indexes[(at + delta + indexes.length) % indexes.length]);
    setOpen(null);
  };

  const activate = (index: number) => {
    const item = items[index];
    if (!item || item.disabled || item.separator) return;
    if (item.children?.length) setOpen(index);
    else if (item.action) { onAction(item.action); onClose(); }
  };

  return createPortal(
    <div
      ref={rootRef}
      className="tree-context"
      role="menu"
      aria-label={label}
      style={{ left: pos.x, top: pos.y }}
      tabIndex={-1}
      onMouseDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") { event.preventDefault(); onClose(); }
        else if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
        else if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
        else if (event.key === "Home") { event.preventDefault(); setFocus(focusable(items)[0] ?? 0); }
        else if (event.key === "End") { event.preventDefault(); const indexes = focusable(items); setFocus(indexes[indexes.length - 1] ?? 0); }
        else if (event.key === "ArrowRight") { event.preventDefault(); activate(focus); }
        else if (event.key === "ArrowLeft") { event.preventDefault(); setOpen(null); }
        else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(focus); }
      }}
    >
      {items.map((entry, index) => entry.separator ? <div key={entry.id} className="context-separator" role="separator" /> : (
        <div key={entry.id} className={`context-item${open === index ? " open" : ""}`}>
          <button
            type="button"
            role="menuitem"
            autoFocus={index === focus}
            disabled={entry.disabled}
            aria-haspopup={entry.children ? "menu" : undefined}
            aria-expanded={entry.children ? open === index : undefined}
            onMouseEnter={() => { setFocus(index); if (entry.children) setOpen(index); else setOpen(null); }}
            onClick={() => activate(index)}
          >
            <span>{entry.label}</span>
            {entry.children ? <span aria-hidden="true">›</span> : <kbd>{shortcutLabel(engine, entry)}</kbd>}
          </button>
          {open === index && entry.children && (
            <div className="context-flyout" role="menu">
              {entry.children.map((child) => child.children ? (
                <details key={child.id} className="context-submenu">
                  <summary>{child.label}</summary>
                  <div>
                    {child.children.map((leaf) => (
                      <button key={leaf.id} type="button" role="menuitem" disabled={leaf.disabled} onClick={() => { if (leaf.action) { onAction(leaf.action); onClose(); } }}>
                        <span>{leaf.label}</span><kbd>{shortcutLabel(engine, leaf)}</kbd>
                      </button>
                    ))}
                  </div>
                </details>
              ) : (
                <button key={child.id} type="button" role="menuitem" disabled={child.disabled} onClick={() => { if (child.action) { onAction(child.action); onClose(); } }}>
                  <span>{child.label}</span><kbd>{shortcutLabel(engine, child)}</kbd>
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>,
    document.body,
  );
}
