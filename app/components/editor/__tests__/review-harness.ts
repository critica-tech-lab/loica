import {
  trackChangesPlugin,
  trackChangesPluginKey,
  TrackChangesStatus,
} from "@manuscripts/track-changes-plugin";
import { EditorState, type Transaction } from "prosemirror-state";
import { schema } from "../schema";

export { reviewChanges, ReviewDecision } from "../review";

// A view without DOM, holding one paragraph, with Suggesting switched on.
export function suggestingView(text: string) {
  const plugin = trackChangesPlugin({ userID: "u1", initialStatus: TrackChangesStatus.enabled });
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text(text)])]);
  const view = {
    state: EditorState.create({ schema, doc, plugins: [plugin] }),
    dispatch(tr: Transaction) {
      view.state = view.state.apply(tr);
    },
    focus() {},
  };
  plugin.spec.view!({ editable: true } as any);

  return view;
}

export function pendingIds(
  view: ReturnType<typeof suggestingView>,
  operation?: "insert" | "delete",
): string[] {
  const pending: any[] = trackChangesPluginKey.getState(view.state)!.changeSet.pending;

  return pending
    .filter((c) => !operation || c.dataTracked.operation === operation)
    .map((c) => c.id);
}
