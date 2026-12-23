/**
 * Suggesting on a copy. The author edits a private copy of the document; sending
 * it lists what differs, and accepting a difference is an ordinary edit of the
 * live document. Nothing is tracked keystroke by keystroke.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFetcher } from "react-router";
import type { EditorView } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { history, undo, redo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { SuggestionCards } from "~/components/SuggestionCards";
import { DraftActions } from "~/components/DraftActions";
import { useToast } from "~/components/Toast";
import { diffBlocks, locateChange, withoutEditorLine, type Block, type Change } from "~/lib/block-diff";
import type { Suggestion } from "~/lib/suggestions.server";
import type { EditorApi } from "~/lib/DocumentContext";
import type { PMActiveState } from "~/components/editor/types";

const REFRESH_MS = 10_000;
const UNSENT_NOTICE_MS = 8_000;
const draftKey = (docId: string) => `loica.draft.${docId}`;

// Loaded on demand, like the editor, to stay out of the server bundle.
const loadDecorations = () => import("./editor/suggestion-decorations");
type Decorations = Awaited<ReturnType<typeof loadDecorations>>;

interface Draft {
  base: Block[];
  proposed: Block[];
}

/** What lets the host's toolbar act on the copy. */
interface ToolbarLink {
  draftApiRef: React.RefObject<Partial<EditorApi> | null>;
  onDraftState: (state: PMActiveState | null) => void;
}

interface Props extends ToolbarLink {
  docId: string;
  canEdit: boolean;
  drafting: boolean;
  onDraftEnd: () => void;
  onDraftResume: () => void;
  editorApiRef: React.RefObject<EditorApi | null>;
  /** Where Send and Discard go. */
  actionsSlot: HTMLElement | null;
}

const liveView = (ref: Props["editorApiRef"]) => ref.current?.getView?.() as EditorView | undefined;

const blocksOf = (doc: PMNode) => (doc.toJSON().content ?? []) as Block[];

/** Apply one accepted change. False when the text it replaces has changed. */
function applyChange(view: EditorView, change: Change): boolean {
  const { doc, schema } = view.state;
  const range = locateChange(blocksOf(doc), change);
  if (!range) {
    return false;
  }

  let from = 0;
  for (let i = 0; i < range.from; i++) {
    from += doc.child(i).nodeSize;
  }
  let to = from;
  for (let i = range.from; i < range.to; i++) {
    to += doc.child(i).nodeSize;
  }
  const nodes = range.after.map((block) => schema.nodeFromJSON(block));

  // One block edited in place: replace only what differs inside it, so comment
  // anchors and other people's cursors in the rest of the block survive.
  const old = range.to - range.from === 1 && nodes.length === 1 ? doc.child(range.from) : null;
  const next = nodes[0];
  const start = old && next && old.sameMarkup(next) ? old.content.findDiffStart(next.content) : null;
  if (old && next && start !== null) {
    let { a, b } = old.content.findDiffEnd(next.content)!;
    const overlap = start - Math.min(a, b);
    if (overlap > 0) {
      a += overlap;
      b += overlap;
    }
    view.dispatch(view.state.tr.replace(from + 1 + start, from + 1 + a, next.slice(start, b)));
    return true;
  }

  view.dispatch(view.state.tr.replaceWith(from, to, nodes));
  return true;
}

/**
 * Draw the pending suggestions in the live editor. Returns the ids of those
 * whose text is gone, which have nowhere to be drawn.
 */
function useReviewMarks(editorApiRef: Props["editorApiRef"], pending: Suggestion[]): string[] {
  const [orphaned, setOrphaned] = useState<string[]>([]);
  const [lib, setLib] = useState<Decorations | null>(null);

  useEffect(() => {
    loadDecorations().then(setLib);
  }, []);

  // Every render: the editor view is replaced when it remounts.
  useEffect(() => {
    const view = liveView(editorApiRef);
    if (!lib || !view || !view.dom.isConnected) {
      return;
    }
    view.setProps({ decorations: (state) => lib.reviewDecorations(state.doc, pending) });

    const next = lib.markSuggestions(view.state.doc, pending).orphaned;
    setOrphaned((current) => (current.join() === next.join() ? current : next));
  });

  return orphaned;
}

/** What sending the copy would suggest. */
function changesIn({ base, proposed }: Draft): Change[] {
  // Blank lines alone have no text to click, so they are not suggestions.
  const blank = (block: Block) => block.type === "paragraph" && !block.content?.length;
  return diffBlocks(withoutEditorLine(base), withoutEditorLine(proposed)).filter(
    ({ before, after }) => ![...before, ...after].every(blank),
  );
}

interface DraftEditorProps extends ToolbarLink {
  draft: Draft;
  onChange: (proposed: Block[]) => void;
}

/** The copy, with what the author has changed shown in color. */
function DraftEditor({ draft, onChange, draftApiRef, onDraftState }: DraftEditorProps) {
  const mount = useRef<HTMLDivElement>(null);
  const initial = useRef(draft);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    let view: EditorView | null = null;
    let destroyed = false;

    Promise.all([
      import("prosemirror-view"),
      import("./editor/schema"),
      import("./editor/plugins"),
      loadDecorations(),
      import("./editor/formatting"),
    ]).then(([{ EditorView }, { schema }, { buildPlugins }, { draftDecorations }, { formattingApi, activeState }]) => {
      if (destroyed || !mount.current) {
        return;
      }
      const { base } = initial.current;
      view = new EditorView(mount.current, {
        state: EditorState.create({
          doc: schema.nodeFromJSON({ type: "doc", content: initial.current.proposed }),
          plugins: [
            history(),
            keymap({ "Mod-z": undo, "Mod-y": redo, "Mod-Shift-z": redo }),
            ...buildPlugins(schema, false),
          ],
        }),
        decorations: (state) => draftDecorations(state.doc, base),
        dispatchTransaction(tr) {
          view!.updateState(view!.state.apply(tr));
          onDraftState(activeState(view!.state));
          if (tr.docChanged) {
            onChangeRef.current(blocksOf(view!.state.doc));
          }
        },
      });
      const editor = view;
      draftApiRef.current = { ...formattingApi(editor), focus: () => editor.focus() };
      onDraftState(activeState(editor.state));
      editor.focus();
    });

    return () => {
      destroyed = true;
      draftApiRef.current = null;
      onDraftState(null);
      view?.destroy();
    };
    // Both are stable: the editor is built once.
  }, [draftApiRef, onDraftState]);

  // Laid out like the live editor, so the text does not move between the two.
  return <div ref={mount} className="pm-editor-mount" style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column" }} />;
}

export function Suggestions({ docId, canEdit, drafting, onDraftEnd, onDraftResume, editorApiRef, draftApiRef, onDraftState, actionsSlot }: Props) {
  const url = `/api/suggestions/${docId}`;
  const list = useFetcher<{ suggestions: Suggestion[] }>();
  const send = useFetcher<{ ok: boolean }>();
  const resolve = useFetcher();
  const discuss = useFetcher();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [resolved, setResolved] = useState<ReadonlySet<string>>(new Set());

  const { load } = list;
  useEffect(() => {
    const refresh = () => load(url);
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [load, url]);

  /** Leaving suggesting mode with changes must not look like having sent them. */
  const warnIfUnsent = () => {
    // Sending or discarding removes the stored copy first: nothing to warn about.
    if (!draft || !localStorage.getItem(draftKey(docId))) {
      return;
    }
    const unsent = changesIn(draft).length;
    if (unsent === 0) {
      localStorage.removeItem(draftKey(docId));
      return;
    }
    toast(`${unsent === 1 ? "1 suggestion" : `${unsent} suggestions`} saved but not sent.`, {
      action: { label: "Go back and send", onClick: onDraftResume },
      duration: UNSENT_NOTICE_MS,
    });
  };

  // Open the copy: the one left unsent, or a new one of the live document.
  useEffect(() => {
    if (!drafting) {
      warnIfUnsent();
      setDraft(null);
      return;
    }
    const stored = localStorage.getItem(draftKey(docId));
    if (stored) {
      setDraft(JSON.parse(stored) as Draft);
      return;
    }
    const view = liveView(editorApiRef);
    if (!view) {
      onDraftEnd();
      return;
    }
    const base = blocksOf(view.state.doc);
    setDraft({ base, proposed: base });
  }, [drafting, docId]);

  const keep = useCallback((proposed: Block[]) => {
    setDraft((current) => {
      if (!current) {
        return current;
      }
      const next = { base: current.base, proposed };
      localStorage.setItem(draftKey(docId), JSON.stringify(next));
      return next;
    });
  }, [docId]);

  const closeDraft = () => {
    localStorage.removeItem(draftKey(docId));
    onDraftEnd();
  };

  // Close the copy only once the server has it.
  useEffect(() => {
    if (send.state === "idle" && send.data?.ok && drafting) {
      closeDraft();
      load(url);
    }
  }, [send.state, send.data]);

  const changes = draft ? changesIn(draft) : [];

  const sendDraft = () => {
    send.submit({ intent: "create", changes: JSON.stringify(changes) }, { method: "post", action: url });
  };

  const settle = (id: string, verdict: "accepted" | "rejected") => {
    setResolved((current) => new Set(current).add(id));
    resolve.submit({ intent: "resolve", id, verdict }, { method: "post", action: url });
  };

  const accept = ({ id, change }: Suggestion) => {
    const view = liveView(editorApiRef);
    if (view && applyChange(view, change)) {
      settle(id, "accepted");
    }
  };

  const comment = (id: string, body: string) => {
    discuss.submit({ intent: "comment", id, body }, { method: "post", action: url });
  };

  const pending = (list.data?.suggestions ?? []).filter((s) => !resolved.has(s.id));
  const orphaned = useReviewMarks(editorApiRef, pending);

  return (
    <>
      {pending.length > 0 && !draft && (
        <SuggestionCards
          suggestions={pending}
          orphaned={orphaned}
          canEdit={canEdit}
          onAccept={accept}
          onReject={(id) => settle(id, "rejected")}
          onComment={comment}
        />
      )}

      {draft && <DraftEditor draft={draft} onChange={keep} draftApiRef={draftApiRef} onDraftState={onDraftState} />}

      {draft && actionsSlot && createPortal(
        <DraftActions changes={changes.length} sending={send.state !== "idle"} onSend={sendDraft} onDiscard={closeDraft} />,
        actionsSlot,
      )}
    </>
  );
}
