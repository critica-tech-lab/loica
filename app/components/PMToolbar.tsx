import { useState, useEffect, useRef } from "react";
import { useOptionalDocument } from "~/lib/DocumentContext";
import type { EditorApi } from "~/lib/DocumentContext";
import type { PMActiveState, TrackChangesActiveState, EditingMode } from "./editor/types";
import { PencilIcon, CommentIcon, EyeIcon, CheckIcon } from "~/components/icons";

interface Props {
  activeState: PMActiveState | null;
  trackChangesState?: TrackChangesActiveState | null;
  editingMode?: EditingMode;
  onLink?: () => void;
  onImageUpload?: (file: File) => void;
  onOpenChangesPanel?: () => void;
  onModeChange?: (mode: EditingMode) => void;
  // Overrides for hosts without a DocumentProvider (e.g. the public share
  // edit view), which otherwise resolve canEdit=false and hide the toolbar.
  canEdit?: boolean;
  // Partial: the copy being suggested on only offers the formatting commands.
  editorApiRef?: React.RefObject<Partial<EditorApi> | null>;
}

export function PMToolbar({ activeState, trackChangesState, editingMode = "editing", onLink, onImageUpload, onOpenChangesPanel, onModeChange, canEdit: canEditProp, editorApiRef }: Props) {
  const ctx = useOptionalDocument();
  const api = editorApiRef?.current ?? ctx?.editorApi.current;
  const canEdit = canEditProp ?? ctx?.canEdit ?? false;

  if (!canEdit) return null;

  const active = activeState;

  const run = (fn: () => void) => (e: React.MouseEvent) => {
    e.preventDefault();
    fn();
    api?.focus?.();
  };

  const fmt = (before: string, after = before) =>
    run(() => api?.format?.(before, after));

  // Images and footnotes need editors the copy does not have yet.
  const suggesting = editingMode === "suggesting";
  const imgUpload = suggesting
    ? undefined
    : (onImageUpload ?? (canEdit ? (file: File) => api?.uploadImage?.(file) : undefined));

  const blockType = active?.heading ? `h${active.heading}` : "p";

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 0,
        padding: "0.2rem 1rem",
        borderBottom: "1px solid color-mix(in srgb, var(--fg) 8%, transparent)",
        flexShrink: 0,
        flexWrap: "wrap",
        justifyContent: "center",
        background: "var(--bg)",
      }}
    >
      {/* Inline marks */}
      <Btn title="Bold (Ctrl+B)" active={active?.strong} style={{ fontWeight: 700 }} onActivate={fmt("**")}>B</Btn>
      <Btn title="Italic (Ctrl+I)" active={active?.em} style={{ fontStyle: "italic" }} onActivate={fmt("*")}>I</Btn>
      <Btn title="Underline (Ctrl+U)" active={active?.underline} style={{ textDecoration: "underline", textUnderlineOffset: 2 }} onActivate={fmt("__")}>U</Btn>
      <Btn title="Strikethrough (Ctrl+Shift+X)" active={active?.strikethrough} style={{ textDecoration: "line-through" }} onActivate={fmt("~~")}>S</Btn>
      <Btn title="Inline code (Ctrl+`)" active={active?.code} style={{ fontFamily: "var(--font-mono)", fontSize: "0.85em" }} onActivate={fmt("`")}>{"<>"}</Btn>

      <Sep />

      {/* Highlight + Link */}
      <Btn
        title="Highlight"
        active={active?.highlight}
        onActivate={fmt("{==", "==}")}
        icon={
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 11l6 6" />
            <path d="M4 20l4-1 11-11-3-3-11 11z" />
            <line x1="14" y1="6" x2="18" y2="10" />
          </svg>
        }
      />
      <Btn title="Link (Ctrl+K)" active={false} onActivate={run(() => onLink?.())} style={{ textDecoration: "underline", textUnderlineOffset: 2 }}>Link</Btn>

      <Sep />

      {/* Headings */}
      <Btn title="Heading 1 (Ctrl+Alt+1)" active={blockType === "h1"} style={{ fontWeight: 700, fontSize: "var(--fs-sm)" }} onActivate={run(() => api?.setHeading?.(1))}>H1</Btn>
      <Btn title="Heading 2 (Ctrl+Alt+2)" active={blockType === "h2"} style={{ fontWeight: 700, fontSize: "var(--fs-xs)" }} onActivate={run(() => api?.setHeading?.(2))}>H2</Btn>
      <Btn title="Heading 3 (Ctrl+Alt+3)" active={blockType === "h3"} style={{ fontWeight: 700, fontSize: "var(--fs-xs)" }} onActivate={run(() => api?.setHeading?.(3))}>H3</Btn>
      <Btn title="Heading 4 (Ctrl+Alt+4)" active={blockType === "h4"} style={{ fontWeight: 700, fontSize: "var(--fs-2xs)" }} onActivate={run(() => api?.setHeading?.(4))}>H4</Btn>

      <Sep />

      {/* Lists + Blockquote */}
      <Btn
        title="Bullet list"
        active={active?.inBulletList}
        onActivate={run(() => api?.toggleBulletList?.())}
        icon={
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="9" y1="6" x2="21" y2="6" /><line x1="9" y1="12" x2="21" y2="12" /><line x1="9" y1="18" x2="21" y2="18" />
            <circle cx="4" cy="6" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="4" cy="12" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="4" cy="18" r="1.5" fill="currentColor" stroke="none" />
          </svg>
        }
      />
      <Btn
        title="Ordered list"
        active={active?.inOrderedList}
        onActivate={run(() => api?.toggleOrderedList?.())}
        icon={
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="11" y1="6" x2="21" y2="6" /><line x1="11" y1="12" x2="21" y2="12" /><line x1="11" y1="18" x2="21" y2="18" />
            <text x="2" y="8" fontSize="8" fontWeight="800" fill="currentColor" stroke="none" fontFamily="system-ui">1</text>
            <text x="2" y="14.5" fontSize="8" fontWeight="800" fill="currentColor" stroke="none" fontFamily="system-ui">2</text>
            <text x="2" y="21" fontSize="8" fontWeight="800" fill="currentColor" stroke="none" fontFamily="system-ui">3</text>
          </svg>
        }
      />
      <Btn title="Blockquote" active={active?.inBlockquote} style={{ fontSize: "var(--fs-xl)", fontWeight: 700, opacity: active?.inBlockquote ? 1 : 0.6 }} onActivate={run(() => api?.toggleBlockquote?.())}>&#8220;</Btn>

      <Sep />

      {/* Insert: Table, HR, Image */}
      <Btn
        title="Insert table"
        active={false}
        onActivate={run(() => api?.insertTable?.())}
        icon={
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <line x1="3" y1="9" x2="21" y2="9" />
            <line x1="3" y1="15" x2="21" y2="15" />
            <line x1="12" y1="3" x2="12" y2="21" />
          </svg>
        }
      />
      <CalloutDropdown
        variant={active?.calloutVariant ?? null}
        onSelect={(v) => { api?.setCallout?.(v); api?.focus?.(); }}
      />
      <Btn title="Horizontal rule" active={false} onActivate={run(() => api?.insertHr?.())} style={{ letterSpacing: "-1px" }}>{"—"}</Btn>
      {!suggesting && (
        <Btn
          title="Insert footnote"
          active={false}
          onActivate={run(() => api?.insertFootnote?.())}
          icon={
            <svg width="15" height="15" viewBox="0 0 20 20" fill="currentColor">
              <text x="1" y="16" fontSize="16" fontFamily="serif" fontWeight="700">A</text>
              <text x="13" y="9" fontSize="9" fontFamily="serif" fontWeight="700">1</text>
            </svg>
          }
        />
      )}
      {imgUpload && (
        <Btn
          title="Upload image"
          active={false}
          onActivate={run(() => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = "image/png,image/jpeg,image/gif,image/webp,image/svg+xml";
            input.onchange = () => { const f = input.files?.[0]; if (f) imgUpload(f); };
            input.click();
          })}
          icon={
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <polyline points="21 15 16 10 5 21" />
            </svg>
          }
        />
      )}

      <Sep />

      {/* Text alignment */}
      <Btn title="Align left"    active={!active?.textAlign || active.textAlign === "left"}    onActivate={run(() => api?.setTextAlign?.(null))}         icon={<AlignLeftIcon />} />
      <Btn title="Align center"  active={active?.textAlign === "center"}                        onActivate={run(() => api?.setTextAlign?.("center"))}     icon={<AlignCenterIcon />} />
      <Btn title="Align right"   active={active?.textAlign === "right"}                         onActivate={run(() => api?.setTextAlign?.("right"))}      icon={<AlignRightIcon />} />
      <Btn title="Justify"       active={active?.textAlign === "justify"}                       onActivate={run(() => api?.setTextAlign?.("justify"))}    icon={<AlignJustifyIcon />} />

      <Sep />

      {/* Editing mode dropdown — Google Docs style */}
      <ModeDropdown mode={editingMode} onModeChange={onModeChange} onOpenChangesPanel={onOpenChangesPanel} />
    </div>
  );
}

const AlignLeftIcon   = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="3" y1="6"  x2="21" y2="6"  /><line x1="3" y1="12" x2="15" y2="12" /><line x1="3" y1="18" x2="18" y2="18" /></svg>;
const AlignCenterIcon = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="3" y1="6"  x2="21" y2="6"  /><line x1="6" y1="12" x2="18" y2="12" /><line x1="4" y1="18" x2="20" y2="18" /></svg>;
const AlignRightIcon  = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="3" y1="6"  x2="21" y2="6"  /><line x1="9" y1="12" x2="21" y2="12" /><line x1="6" y1="18" x2="21" y2="18" /></svg>;
const AlignJustifyIcon= () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="3" y1="6"  x2="21" y2="6"  /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>;

function Sep() {
  return (
    <span
      aria-hidden
      style={{
        width: "1px",
        height: "1.1rem",
        background: "color-mix(in srgb, var(--fg) 15%, transparent)",
        margin: "0 0.25rem",
        flexShrink: 0,
      }}
    />
  );
}

function Btn({
  children,
  icon,
  title,
  active,
  style,
  onActivate,
}: {
  children?: React.ReactNode;
  icon?: React.ReactNode;
  title: string;
  active?: boolean;
  style?: React.CSSProperties;
  onActivate: (e: React.MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      className="toolbar-btn"
      onMouseDown={onActivate}
      style={{
        background: active ? "color-mix(in srgb, var(--accent) 10%, transparent)" : undefined,
        color: active ? "var(--accent)" : undefined,
        boxShadow: active ? "inset 0 -2px 0 var(--accent)" : undefined,
        borderRadius: active ? "var(--radius-md) var(--radius-md) 2px 2px" : undefined,
        ...style,
      }}
    >
      {icon ?? children}
    </button>
  );
}

// Mirrors CALLOUT_VARIANTS in editor/schema.ts — kept local so the toolbar
// doesn't pull the ProseMirror schema into its bundle. The swatch colours must
// match the callout's left edge in app.css, or the picker misreports itself.
const CALLOUT_META: Array<{ variant: string; label: string; color: string }> = [
  { variant: "note",    label: "Note",    color: "var(--fg)" },
  { variant: "tip",     label: "Tip",     color: "var(--color-success)" },
  { variant: "warning", label: "Warning", color: "var(--color-tawny)" },
  { variant: "danger",  label: "Danger",  color: "var(--color-danger)" },
];

function CalloutDropdown({ variant, onSelect }: {
  variant: string | null;
  onSelect: (variant: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = CALLOUT_META.find((c) => c.variant === variant);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const select = (v: string | null) => {
    setOpen(false);
    onSelect(v);
  };

  return (
    <div ref={ref} style={{ position: "relative", display: "inline-flex" }}>
      <Btn
        title={current ? `Callout: ${current.label}` : "Insert callout"}
        active={!!current}
        style={current ? { color: current.color, boxShadow: `inset 0 -2px 0 ${current.color}` } : undefined}
        onActivate={(e) => { e.preventDefault(); setOpen((v) => !v); }}
        icon={
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <line x1="7" y1="4" x2="7" y2="20" />
            <line x1="13" y1="9" x2="13" y2="13" />
            <line x1="13" y1="16" x2="13" y2="16" />
          </svg>
        }
      />

      {open && (
        <div
          role="listbox"
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            minWidth: 150,
            background: "var(--bg)",
            border: "1px solid color-mix(in srgb, var(--fg) 12%, transparent)",
            borderRadius: "var(--radius-md)",
            boxShadow: "var(--shadow-md)",
            zIndex: "var(--z-dropdown)",
            overflow: "hidden",
            fontFamily: "var(--font-ui)",
          }}
        >
          {CALLOUT_META.map((c) => {
            const isActive = c.variant === variant;
            return (
              <button
                key={c.variant}
                role="option"
                aria-selected={isActive}
                onMouseDown={(e) => { e.preventDefault(); select(c.variant); }}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: "0.6rem",
                  padding: "0.45rem 0.75rem",
                  border: "none",
                  background: isActive ? "color-mix(in srgb, var(--fg) 5%, transparent)" : "transparent",
                  color: "var(--fg)",
                  fontSize: "var(--fs-sm)",
                  fontWeight: isActive ? 600 : 400,
                  cursor: "pointer",
                  textAlign: "left",
                  fontFamily: "var(--font-ui)",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "color-mix(in srgb, var(--fg) 6%, transparent)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = isActive ? "color-mix(in srgb, var(--fg) 5%, transparent)" : "transparent"; }}
              >
                <span style={{ width: 3, alignSelf: "stretch", background: c.color, borderRadius: 2, flexShrink: 0 }} />
                <span style={{ flex: 1 }}>{c.label}</span>
                {isActive && <CheckIcon width={14} height={14} style={{ color: "var(--accent)" }} />}
              </button>
            );
          })}
          {current && (
            <button
              type="button"
              onMouseDown={(e) => { e.preventDefault(); select(null); }}
              style={{
                width: "100%",
                padding: "0.45rem 0.75rem",
                border: "none",
                borderTop: "1px solid color-mix(in srgb, var(--fg) 10%, transparent)",
                background: "transparent",
                color: "color-mix(in srgb, var(--fg) 65%, transparent)",
                fontSize: "var(--fs-sm)",
                cursor: "pointer",
                textAlign: "left",
                fontFamily: "var(--font-ui)",
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "color-mix(in srgb, var(--fg) 6%, transparent)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
            >
              Remove callout
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const MODE_META: Record<EditingMode, { label: string; Icon: (p: React.SVGProps<SVGSVGElement>) => React.ReactElement; color?: string }> = {
  editing:    { label: "Editing",    Icon: PencilIcon },
  suggesting: { label: "Suggesting", Icon: CommentIcon, color: "var(--color-success)" },
  viewing:    { label: "Viewing",    Icon: EyeIcon },
};

function ModeDropdown({ mode, onModeChange, onOpenChangesPanel }: {
  mode: EditingMode;
  onModeChange?: (m: EditingMode) => void;
  onOpenChangesPanel?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const meta = MODE_META[mode];
  // Named and outlined: the mode changes what typing does. Tinted with its color.
  const tone = meta.color ?? "var(--fg)";
  const rest = meta.color ? `color-mix(in srgb, ${tone} 14%, transparent)` : "transparent";
  const hover = `color-mix(in srgb, ${tone} ${meta.color ? 24 : 7}%, transparent)`;

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const select = (m: EditingMode) => {
    setOpen(false);
    onModeChange?.(m);
  };

  return (
    <div ref={ref} style={{ position: "relative", display: "inline-flex" }}>
      <button
        type="button"
        onMouseDown={(e) => { e.preventDefault(); setOpen(v => !v); }}
        title={meta.label}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "0.35rem",
          height: 26,
          padding: "0 0.6rem",
          border: `1px solid color-mix(in srgb, ${tone} ${meta.color ? 45 : 18}%, transparent)`,
          borderRadius: "var(--radius-md)",
          background: rest,
          color: tone,
          cursor: "pointer",
          fontFamily: "var(--font-ui)",
          transition: "background 100ms, color 100ms",
        }}
        onMouseEnter={(e) => { e.currentTarget.style.background = hover; }}
        onMouseLeave={(e) => { e.currentTarget.style.background = rest; }}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span style={{ display: "inline-flex", lineHeight: 1 }}><meta.Icon width={15} height={15} /></span>
        <span className="toolbar-mode-label">{meta.label}</span>
        <span style={{ fontSize: "0.55rem", opacity: 0.5 }}>▾</span>
      </button>

      {open && (
        <div
          role="listbox"
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            right: 0,
            minWidth: 160,
            background: "var(--bg)",
            border: "1px solid color-mix(in srgb, var(--fg) 12%, transparent)",
            borderRadius: "var(--radius-md)",
            boxShadow: "var(--shadow-md)",
            zIndex: "var(--z-dropdown)",
            overflow: "hidden",
            fontFamily: "var(--font-ui)",
          }}
        >
          {(["editing", "suggesting", "viewing"] as EditingMode[]).map((m) => {
            const item = MODE_META[m];
            const active = m === mode;
            return (
              <button
                key={m}
                role="option"
                aria-selected={active}
                onMouseDown={(e) => { e.preventDefault(); select(m); }}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: "0.6rem",
                  padding: "0.5rem 0.75rem",
                  border: "none",
                  background: active ? "color-mix(in srgb, var(--fg) 5%, transparent)" : "transparent",
                  color: item.color ?? "var(--fg)",
                  fontSize: "var(--fs-sm)",
                  fontWeight: active ? 600 : 400,
                  cursor: "pointer",
                  textAlign: "left",
                  fontFamily: "var(--font-ui)",
                  transition: "background 80ms",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "color-mix(in srgb, var(--fg) 6%, transparent)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = active ? "color-mix(in srgb, var(--fg) 5%, transparent)" : "transparent"; }}
              >
                <span style={{ display: "inline-flex", width: 18, justifyContent: "center", flexShrink: 0 }}><item.Icon width={16} height={16} /></span>
                <span style={{ flex: 1 }}>{item.label}</span>
                {active && <CheckIcon width={14} height={14} style={{ color: "var(--accent)" }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
