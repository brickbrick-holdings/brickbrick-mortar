import type { Project } from "./model";
export type Note = {
  id: string;
  frame: number;
  name: string;
  text: string;
  resolved: boolean;
};
export type Review = {
  url: string;
  frames: number;
  fps: number;
  comments: Note[];
};
export function syncReview(p: Project, r: Review) {
  for (const c of r.comments) {
    const id = "review-" + c.id;
    const marker = {
      id,
      frame: Math.round((c.frame * p.fps) / r.fps),
      label: (c.resolved ? "Done · " : "") + c.name + " · " + c.text,
      color: c.resolved ? "#69958a" : "#e78550",
    };
    const old = p.markers.find((m) => m.id === id);
    if (old) Object.assign(old, marker);
    else p.markers.push(marker);
  }
}
