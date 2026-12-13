import { create } from "zustand";
import {
  applyChanges,
  type Proposal,
  type Project,
} from "@mortar/timeline-schema";
import { useEditor, report } from "./store";
type Entry = {
  id: string;
  message: string;
  scope: string;
  base: Project;
  result: Proposal;
  included: number[];
  status: "pending" | "kept" | "reverted";
  after?: Project;
};
export const useReview = create<{ entries: Entry[]; active: string | null }>(
  () => ({ entries: [], active: null }),
);
export function addProposal(
  message: string,
  scope: string,
  base: Project,
  result: Proposal,
) {
  const id = crypto.randomUUID();
  useReview.setState((s) => ({
    entries: [
      ...s.entries,
      {
        id,
        message,
        scope,
        base,
        result,
        status: "pending",
        included: result.changes.map((_, i) => i),
      },
    ],
    active: null,
  }));
}
export const toggleReview = (id: string) =>
  useReview.setState((s) => ({ active: s.active === id ? null : id }));
function update(id: string, fn: (e: Entry) => Entry) {
  useReview.setState((s) => ({
    entries: s.entries.map((e) => (e.id === id ? fn(e) : e)),
  }));
}
export function toggleRegion(id: string, i: number) {
  update(id, (e) => ({
    ...e,
    included: e.included.includes(i)
      ? e.included.filter((x) => x !== i)
      : [...e.included, i],
  }));
}
export function resolveProposal(id: string, keep: boolean) {
  const e = useReview.getState().entries.find((e) => e.id === id);
  if (!e) return;
  try {
    if (keep) {
      if (useEditor.getState().project !== e.base)
        throw Error(
          "The timeline changed. Send the request again to review it against this edit.",
        );
      const project = applyChanges(
        e.base,
        e.result.changes.filter((_, i) => e.included.includes(i)),
      );
      useEditor.setState({ project });
      update(id, (e) => ({
        ...e,
        status: "kept",
        after: useEditor.getState().project,
      }));
    } else {
      if (e.status === "kept") {
        if (useEditor.getState().project !== e.after)
          throw Error("Undo later edits first to revert this change");
        useEditor.setState({ project: e.base });
      }
      update(id, (e) => ({ ...e, status: "reverted" }));
    }
    useReview.setState({ active: null });
  } catch (err) {
    report(err);
  }
}
