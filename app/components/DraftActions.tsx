/**
 * What to do with the copy being suggested on. Takes over the right side of the
 * navigation bar, which is tinted while there is something to send:
 *
 *   loica / Files  Title     2 changes not sent   Discard  [Send 2 suggestions]
 */

interface Props {
  changes: number;
  sending: boolean;
  onSend: () => void;
  onDiscard: () => void;
}

const muted = "color-mix(in srgb, var(--fg) 60%, transparent)";

const button: React.CSSProperties = {
  padding: "0.25rem 0.8rem",
  border: "none",
  borderRadius: "var(--radius-md)",
  cursor: "pointer",
  fontFamily: "var(--font-ui)",
  fontSize: "var(--fs-sm)",
  whiteSpace: "nowrap",
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function DraftActions({ changes, sending, onSend, onDiscard }: Props) {
  const idle = changes === 0 || sending;

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "0.25rem", fontFamily: "var(--font-ui)", fontSize: "var(--fs-sm)" }}>
      <span style={{ color: muted, marginRight: "0.5rem", whiteSpace: "nowrap" }}>
        {changes === 0 ? "Suggesting" : `${plural(changes, "change")} not sent`}
      </span>
      <button type="button" onClick={onDiscard} style={{ ...button, background: "transparent", color: muted }}>
        Discard
      </button>
      <button
        type="button"
        disabled={idle}
        onClick={onSend}
        style={{ ...button, background: "var(--color-success)", color: "var(--bg)", fontWeight: 600, opacity: idle ? 0.4 : 1, cursor: idle ? "default" : "pointer" }}
      >
        {changes === 0 ? "Send suggestions" : `Send ${plural(changes, "suggestion")}`}
      </button>
    </div>
  );
}
