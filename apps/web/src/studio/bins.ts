import type { Asset, Clip, Project, Track } from "./model";
export const colors = [
  ["Terracotta", "#cb6544"],
  ["Ochre", "#c39745"],
  ["Sage", "#86a277"],
  ["Pine", "#388477"],
  ["Slate", "#627b97"],
  ["Cobalt", "#4d70bf"],
  ["Plum", "#96638a"],
  ["Clay", "#bc8085"],
] as const;
export type Organization = {
  folders: { id: string; name: string; parent: string }[];
  files: Record<string, string>;
  labels: Record<string, number>;
};
export function organization(p: Project) {
  return (p.organization ??= { folders: [], files: {}, labels: {} });
}
export function binFilter(
  p: Project,
  filter: string,
  folder: string,
  query: string,
) {
  const used = new Set<string>();
  function visit(tracks: Track[]) {
    for (const t of tracks)
      for (const c of t.clips) {
        if (c.assetId) used.add(c.assetId);
        if (c.compound) visit(c.compound.tracks);
      }
  }
  if (filter === "Unused") {
    visit(p.tracks);
    p.sequences?.forEach((s) => visit(s.tracks));
  }
  const bins = p.organization,
    inside = new Set([folder]);
  if (folder && bins)
    for (const f of bins.folders) if (inside.has(f.parent)) inside.add(f.id);
  const needle = query.trim().toLowerCase();
  return (a: Asset) => {
    if (folder && !inside.has(bins?.files[a.id] ?? "")) return false;
    if (!a.name.toLowerCase().includes(needle)) return false;
    switch (filter) {
      case "Unused":
        return !used.has(a.id);
      case "High Motion":
        return (
          a.kind === "video" &&
          !!p.shotIndex?.[a.id]?.some((s) => s.energy > 0.1)
        );
      case "All":
        return true;
      default:
        return (
          a.kind === (filter === "Images" ? "image" : filter.toLowerCase())
        );
    }
  };
}
export function labelColor(p: Project, c: Clip) {
  const n =
    c.labelColor ?? (c.assetId ? p.organization?.labels[c.assetId] : undefined);
  return n === undefined ? undefined : colors[n]?.[1];
}
