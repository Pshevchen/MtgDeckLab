import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { dismiss, useApp } from "../lib/store.ts";

/** Shows an element above everything, including open dialogs. Re-raised whenever `key` changes. */
export function useTopLayer<T extends HTMLElement>(key: unknown) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el?.showPopover) return;
    el.setAttribute("popover", "manual");
    if (el.matches(":popover-open")) el.hidePopover();
    el.showPopover();
  }, [key]);
  return ref;
}

// ---------------------------------------------------------------- dialog

export function Dialog({ title, onClose, children, width = 560, footer }: { title: string; onClose: () => void; children: ReactNode; width?: number; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref} aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="m-auto max-h-[92vh] rounded-xl border border-line-strong bg-panel p-0 text-fg shadow-(--shadow) backdrop:bg-black/60" style={{ width: `min(${width}px, 96vw)` }}
    >
      <div className="flex max-h-[92vh] flex-col">
        <header className="flex items-center justify-between gap-4 px-5 pt-4 pb-2">
          <h2 className="text-xl font-bold">{title}</h2>
          <button className="btn btn-quiet btn-icon" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </dialog>
  );
}

export function Confirm({ title, text, action, onConfirm, onClose }: { title: string; text: string; action: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog
      title={title} onClose={onClose} width={420}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-danger" onClick={() => { onConfirm(); onClose(); }}>{action}</button>
        </>
      }
    >
      <p>{text}</p>
    </Dialog>
  );
}

// ---------------------------------------------------------------- menu

export interface MenuItem {
  label: ReactNode;
  run?: () => void;
  hint?: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  /** A heading or separator instead of a button. */
  heading?: boolean;
}
export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

export function Menu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos({ left: Math.max(6, Math.min(menu.x, window.innerWidth - r.width - 6)), top: Math.max(6, Math.min(menu.y, window.innerHeight - r.height - 6)) });
    ref.current!.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [menu]);
  useEffect(() => {
    const close = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  const move = (by: number) => {
    const list = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    list[(list.indexOf(document.activeElement as HTMLButtonElement) + by + list.length) % list.length]?.focus();
  };
  return (
    <div
      ref={ref} role="menu" style={pos} className="fixed z-50 max-h-[80vh] max-w-sm min-w-52 overflow-y-auto rounded-lg border border-line-strong bg-raised py-1 shadow-(--shadow)"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
        if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
        if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((it, i) =>
        it.heading ? (
          <div key={i} className="mt-1 border-t border-line px-3 pt-1.5 pb-0.5 text-sm text-muted first:mt-0 first:border-0">{it.label}</div>
        ) : (
          <button key={i} role="menuitem" className={`menu-item ${it.danger ? "text-bad" : ""}`} disabled={it.disabled} onClick={() => { onClose(); it.run?.(); }}>
            <span>{it.label}</span>
            {it.hint && <span className="text-sm text-muted">{it.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}

/** Menu state plus the element to render. */
export function useMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [close] = useState(() => () => setMenu(null));
  return {
    open: (at: { clientX: number; clientY: number }, items: MenuItem[]) => setMenu({ x: at.clientX, y: at.clientY, items }),
    element: menu ? <Menu menu={menu} onClose={close} /> : null,
  };
}

// ---------------------------------------------------------------- toasts

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const ref = useTopLayer<HTMLDivElement>(toasts);
  return (
    <div ref={ref} className="pointer-events-none fixed inset-auto top-14 left-1/2 z-50 m-0 flex -translate-x-1/2 flex-col items-center gap-2 overflow-visible border-0 bg-transparent p-0 text-fg" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`pointer-events-auto flex max-w-xl items-center gap-3 rounded-lg border bg-raised py-2 pr-2 pl-4 shadow-(--shadow) ${t.tone === "bad" ? "border-bad" : "border-line-strong"}`}>
          <span>{t.text}</span>
          {t.action && <button className="btn btn-sm" onClick={() => { dismiss(t.id); t.action!.run(); }}>{t.action.label}</button>}
          <button className="btn btn-quiet btn-icon btn-sm" aria-label="Dismiss" onClick={() => dismiss(t.id)}><X size={15} /></button>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- small pieces

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-line-strong bg-room p-0.5">
      {options.map((o) => (
        <button
          key={o.value} role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}
          className={`cursor-pointer rounded-md px-3 py-0.5 font-medium ${o.value === value ? "bg-hover text-fg" : "text-muted hover:text-fg"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Failure({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div className="m-auto max-w-md p-8 text-center">
      <p className="mb-3">{text}</p>
      {retry && <button className="btn" onClick={retry}>Try again</button>}
    </div>
  );
}

export const Loading = ({ text = "Loading…" }: { text?: string }) => <p className="p-6 text-muted">{text}</p>;

export const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};
