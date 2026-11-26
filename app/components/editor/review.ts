import {
  trackChangesPluginKey,
  trackCommands,
  TrackChangesStatus,
  CHANGE_STATUS,
} from "@manuscripts/track-changes-plugin";
import type { EditorView } from "prosemirror-view";

export enum ReviewDecision {
  Accept = "accept",
  Reject = "reject",
}

type ReviewView = Pick<EditorView, "state" | "dispatch">;

// Resolves pending changes. Accept applies the change as proposed, so accepting
// a removal removes the text. The library only resolves while tracking is on, so
// it is switched on for the call and back off afterwards.
export function reviewChanges(view: ReviewView, ids: string[], decision: ReviewDecision): void {
  // Untyped: the library declares its own nested copy of the ProseMirror types.
  // Reading `target.state` per call matters, each command replaces it.
  const target = view as any;
  const tcState = trackChangesPluginKey.getState(target.state);
  const status = decision === ReviewDecision.Accept ? CHANGE_STATUS.accepted : CHANGE_STATUS.rejected;

  const wasDisabled = tcState?.status === TrackChangesStatus.disabled;
  if (wasDisabled) {
    trackCommands.setTrackingStatus(TrackChangesStatus.enabled)(target.state, target.dispatch);
  }
  trackCommands.setChangeStatuses(status, ids)(target.state, target.dispatch);
  if (wasDisabled) {
    Promise.resolve().then(() => {
      trackCommands.setTrackingStatus(TrackChangesStatus.disabled)(target.state, target.dispatch);
    });
  }
}
