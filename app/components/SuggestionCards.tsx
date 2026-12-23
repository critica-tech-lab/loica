/**
 * The card of the suggestion that was clicked. Suggestions whose text is gone
 * have nothing to click, so theirs always show. Cards float over the page and
 * never move the text:
 *
 *   | text [old](new) text   [ card  ✓ ✕ ]     room in the margin: beside
 *
 *   | text [old](new) text |                   no room: under the mark
 *   |      [ card  ✓ ✕ ]   |
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Avatar } from "~/components/Avatar";
import { authorTrackColor } from "~/components/editor/types";
import { CheckIcon, XIcon } from "~/components/icons";
import { timeAgo } from "~/lib/ui-utils";
import { blockText, type Block, type Change } from "~/lib/block-diff";
import type { Suggestion } from "~/lib/suggestions.server";

const CARD_WIDTH = 250;
const CARD_GAP = 8;
// What a card needs right of the text to sit beside it.
const MARGIN_ROOM = CARD_WIDTH + CARD_GAP * 3;
const SNIPPET_CHARS = 60;
const ICON_SIZE = 16;
// Splits text around spaces and punctuation, keeping them: “lunes.” -> lunes, .
const PIECES = /(?=[\s.,;:!?])|(?<=[\s.,;:!?])/;

interface Props {
  suggestions: Suggestion[];
  /** Ids whose text is gone. */
  orphaned: string[];
  canEdit: boolean;
  onAccept: (suggestion: Suggestion) => void;
  onReject: (id: string) => void;
  onComment: (id: string, body: string) => void;
}

const clip = (text: string) => (text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS)}…` : text);
const quote = (text: string) => `“${clip(text)}”`;

const textOf = (blocks: Block[], between: string) => blocks.map(blockText).join(between).trim();

/** Replace “lunes” with “martes”, in as few words as the change allows. */
function summary({ before, after, edit }: Change): { verb: string; detail: string } {
  let removed = edit ? textOf(edit.removed, "") : textOf(before, " ");
  let added = edit ? textOf(edit.inserted, "") : textOf(after, " ");

  if (removed === added) {
    return { verb: "Format", detail: quote(added || textOf(after, " ")) };
  }

  // Skip the words both share, to name only what differs.
  const from = removed.split(PIECES);
  const to = added.split(PIECES);
  let start = 0;
  while (start < from.length && from[start] === to[start]) {
    start++;
  }
  let end = 0;
  while (end < from.length - start && end < to.length - start && from.at(-1 - end) === to.at(-1 - end)) {
    end++;
  }
  removed = from.slice(start, from.length - end).join("").trim();
  added = to.slice(start, to.length - end).join("").trim();

  if (!removed) {
    return { verb: "Add", detail: quote(added) };
  }
  if (!added) {
    return { verb: "Delete", detail: quote(removed) };
  }
  return { verb: "Replace", detail: `${quote(removed)} with ${quote(added)}` };
}

const muted = "color-mix(in srgb, var(--fg) 45%, transparent)";
const faint = "color-mix(in srgb, var(--fg) 10%, transparent)";

const tint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;

interface VerdictButtonProps {
  title: string;
  color: string;
  onClick: () => void;
  children: React.ReactNode;
}

/** Round accept or reject button, tinted with its color. */
function VerdictButton({ title, color, onClick, children }: VerdictButtonProps) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      onMouseEnter={(e) => { e.currentTarget.style.background = tint(color, 28); }}
      onMouseLeave={(e) => { e.currentTarget.style.background = tint(color, 14); }}
      style={{ display: "flex", padding: "0.3rem", border: "none", borderRadius: "var(--radius-pill)", background: tint(color, 14), color, cursor: "pointer" }}
    >
      {children}
    </button>
  );
}

const replyAction: React.CSSProperties = {
  padding: "0.1rem 0.4rem",
  border: "none",
  borderRadius: "var(--radius-xs)",
  background: "none",
  cursor: "pointer",
  fontFamily: "var(--font-ui)",
  fontSize: "var(--fs-xs)",
};

/** One line that grows with the comment, with its own actions once there is text. */
function Reply({ onSend }: { onSend: (body: string) => void }) {
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const element = field.current!;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [text]);

  const send = () => {
    if (!text.trim()) {
      return;
    }
    onSend(text.trim());
    setText("");
  };

  return (
    <div style={{ marginTop: "0.6rem", borderTop: `1px solid ${faint}`, paddingTop: "0.5rem" }}>
      <textarea
        ref={field}
        value={text}
        rows={1}
        placeholder="Reply…"
        aria-label="Reply"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            send();
          }
        }}
        style={{ display: "block", width: "100%", overflow: "hidden", padding: 0, border: "none", outline: "none", resize: "none", background: "none", color: "var(--fg)", fontFamily: "var(--font-ui)", fontSize: "var(--fs-base)", lineHeight: 1.55, opacity: text ? 1 : 0.55 }}
      />
      {text && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.25rem", marginTop: "0.25rem" }}>
          <button type="button" onClick={() => setText("")} style={{ ...replyAction, color: muted }}>Cancel</button>
          <button type="button" onClick={send} style={{ ...replyAction, color: "var(--accent)", fontWeight: 600 }}>Comment</button>
        </div>
      )}
    </div>
  );
}

interface CardProps extends Omit<Props, "suggestions" | "orphaned"> {
  suggestion: Suggestion;
  lost: boolean;
}

function Card({ suggestion, lost, canEdit, onAccept, onReject, onComment }: CardProps) {
  const { verb, detail } = summary(suggestion.change);

  return (
    <div style={{ padding: "0.75rem 0.85rem" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
        <Avatar name={suggestion.authorName} color={authorTrackColor(suggestion.authorId)} size={28} />
        <div style={{ flex: 1, minWidth: 0, lineHeight: 1.3 }}>
          <div style={{ fontSize: "var(--fs-base)", fontWeight: 600 }}>{suggestion.authorName}</div>
          <div style={{ fontSize: "var(--fs-xs)", color: muted }}>{timeAgo(suggestion.createdAt)}</div>
        </div>
        {canEdit && !lost && (
          <VerdictButton title="Accept suggestion" color="var(--color-success)" onClick={() => onAccept(suggestion)}>
            <CheckIcon width={ICON_SIZE} height={ICON_SIZE} />
          </VerdictButton>
        )}
        {canEdit && (
          <VerdictButton title={lost ? "Dismiss" : "Reject suggestion"} color="var(--color-danger)" onClick={() => onReject(suggestion.id)}>
            <XIcon width={ICON_SIZE} height={ICON_SIZE} />
          </VerdictButton>
        )}
      </div>

      <div style={{ marginTop: "0.5rem", fontSize: "var(--fs-base)", lineHeight: 1.55, overflowWrap: "anywhere" }}>
        <strong>{verb}:</strong> {detail}
      </div>
      {lost && <div style={{ fontSize: "var(--fs-sm)", color: "var(--color-danger)" }}>The text changed, this no longer fits.</div>}

      {suggestion.comments.map((comment) => (
        <div key={comment.id} style={{ marginTop: "0.5rem", fontSize: "var(--fs-base)", lineHeight: 1.55 }}>
          <strong>{comment.authorName}</strong>
          <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{comment.body}</div>
        </div>
      ))}

      {canEdit && <Reply onSend={(body) => onComment(suggestion.id, body)} />}
    </div>
  );
}

interface Spot {
  top: number;
  left: number;
}

/** Where a card goes, relative to the document area `box`. No mark: top right. */
function place(box: DOMRect, textRight: number, mark: DOMRect | undefined, height: number): Spot {
  const right = box.width - CARD_WIDTH - CARD_GAP * 2;
  const beside = box.right - textRight >= MARGIN_ROOM;
  if (!mark) {
    return { top: 0, left: right };
  }
  // A card near the end moves up to stay whole.
  if (beside) {
    return { top: Math.min(mark.top - box.top, box.height - height), left: right };
  }

  const below = mark.bottom - box.top + CARD_GAP;
  const fits = below + height <= box.height;
  const left = Math.min(mark.left - box.left, right);
  return { top: fits ? below : mark.top - box.top - height - CARD_GAP, left: Math.max(left, CARD_GAP) };
}

/** Where the text column ends, without its padding. */
function textEdge(mount: Element): number {
  const prose = mount.querySelector(".ProseMirror") ?? mount;
  return prose.getBoundingClientRect().right - parseFloat(getComputedStyle(prose).paddingRight);
}

/** Cards placed by their marks, re-read when the text or a card changes size. */
function useCardLayout(ids: string) {
  const layer = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<string, HTMLDivElement>());
  const [spots, setSpots] = useState<Record<string, Spot>>({});
  const [area, setArea] = useState({ top: 0, left: 0, width: 0, height: 0 });

  const measure = useCallback(() => {
    const column = layer.current?.offsetParent;
    const mount = column?.querySelector(".pm-editor-mount");
    if (!column || !mount) {
      return;
    }
    // The layer covers the document only, so cards never slide over the toolbar.
    const box = mount.getBoundingClientRect();
    const origin = column.getBoundingClientRect();
    const covers = { top: box.top - origin.top, left: box.left - origin.left, width: box.width, height: box.height };
    setArea((current) => (JSON.stringify(current) === JSON.stringify(covers) ? current : covers));

    const edge = textEdge(mount);
    const wanted = ids.split(",").map((id) => {
      const mark = column.querySelector(`.ProseMirror [data-suggestion="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      const height = cards.current.get(id)?.offsetHeight ?? 0;
      return { id, height, spot: place(box, edge, mark, height) };
    });
    // Cards that would overlap are pushed down.
    let floor = 0;
    const next: Record<string, Spot> = {};
    for (const { id, height, spot } of wanted.sort((a, b) => a.spot.top - b.spot.top)) {
      next[id] = { left: spot.left, top: Math.max(spot.top, floor) };
      floor = next[id].top + height + CARD_GAP;
    }
    setSpots((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  }, [ids]);

  // After every render, and whenever the document scrolls or changes size.
  useLayoutEffect(measure);
  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const column = layer.current?.offsetParent;
    const observer = new MutationObserver(schedule);
    if (column) {
      observer.observe(column, { childList: true, subtree: true, characterData: true });
    }
    // A card grows as its comment does.
    const sizes = new ResizeObserver(schedule);
    cards.current.forEach((card) => sizes.observe(card));
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      sizes.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [measure]);

  return { layer, cards, spots, area };
}

/** The suggestion last clicked, in the text or on its card. */
function useActive(): string | null {
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const select = (event: MouseEvent) => {
      const target = event.target as Element;
      setActive(target.closest<HTMLElement>("[data-suggestion]")?.dataset.suggestion ?? null);
    };
    window.addEventListener("click", select, true);
    return () => window.removeEventListener("click", select, true);
  }, []);

  return active;
}

export function SuggestionCards({ suggestions, orphaned, ...actions }: Props) {
  const active = useActive();
  const shown = suggestions.filter((s) => s.id === active || orphaned.includes(s.id));
  const { layer, cards, spots, area } = useCardLayout(shown.map((s) => s.id).join(","));

  return (
    <div
      ref={layer}
      data-suggestion-layer
      style={{ position: "absolute", ...area, pointerEvents: "none", overflow: "hidden", zIndex: "var(--z-dropdown)" }}
    >
      {shown.map((suggestion) => (
        <div
          key={suggestion.id}
          data-suggestion={suggestion.id}
          ref={(element) => {
            if (element) {
              cards.current.set(suggestion.id, element);
            }
          }}
          style={{
            background: "var(--bg)",
            border: `1px solid ${faint}`,
            borderRadius: "var(--radius-md)",
            boxShadow: "var(--shadow-sm)",
            fontFamily: "var(--font-ui)",
            color: "var(--fg)",
            pointerEvents: "auto",
            position: "absolute",
            width: CARD_WIDTH,
            ...(spots[suggestion.id] ?? { top: 0, left: 0 }),
          }}
        >
          <Card suggestion={suggestion} lost={orphaned.includes(suggestion.id)} {...actions} />
        </div>
      ))}
    </div>
  );
}
