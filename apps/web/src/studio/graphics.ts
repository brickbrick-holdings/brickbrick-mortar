import { title, type Project } from "./model";
export const shapes = [
  "rectangle",
  "roundedRect",
  "ellipse",
  "line",
  "arrow",
  "pill",
];
export const shapeNames = [
  "Rectangle",
  "Rounded rectangle",
  "Ellipse",
  "Line",
  "Arrow",
  "Pill",
];
// Title, initial copy, screen anchor, size, ink, backing, entrance, movement.
export const titles = [
  [
    "Editorial Lower Third",
    "Alex Rivera",
    0.27,
    0.81,
    65,
    "#faf9f5",
    "#1b1a18",
    0.96,
    -0.09,
    0,
  ],
  [
    "Minimal Credit",
    "Photographs by Sam Lee",
    0.5,
    0.88,
    40,
    "#ffffff",
    null,
    1,
    0,
    0.028,
  ],
  [
    "Kinetic Reveal",
    "IN MOTION",
    0.5,
    0.5,
    118,
    "#ffffff",
    null,
    0.48,
    0,
    0.09,
  ],
  [
    "Split Bar",
    "FIELD NOTES   /   01",
    0.3,
    0.78,
    46,
    "#ffffff",
    "#ad3726",
    1,
    -0.32,
    0,
  ],
  [
    "Documentary Callout",
    "Oakland, California",
    0.28,
    0.15,
    48,
    "#242320",
    "#faf7ee",
    1,
    0,
    -0.07,
  ],
  [
    "Chapter Card",
    "Chapter One",
    0.5,
    0.5,
    98,
    "#f2e6c8",
    "#23251f",
    1.15,
    0,
    0,
  ],
  [
    "Broadcast ID",
    "LIVE   /   STUDIO",
    0.2,
    0.13,
    42,
    "#ffffff",
    "#8b2822",
    0.8,
    0.06,
    0,
  ],
  [
    "End Slate",
    "Directed by Rowan Kim",
    0.5,
    0.55,
    60,
    "#f7f1de",
    null,
    1,
    0,
    0.25,
  ],
  [
    "Time Stamp",
    "07:42   ·   SUNDAY",
    0.74,
    0.85,
    42,
    "#e3eeec",
    "#163b35",
    1,
    0.12,
    0,
  ],
  [
    "Opening Credits",
    "On the Record",
    0.5,
    0.41,
    96,
    "#fffcf5",
    null,
    0.87,
    0,
    -0.04,
  ],
] as const;
export function graphic(
  p: Project,
  at: number,
  index: number,
  vector = false,
  lane?: string,
) {
  const [name, text, x, y, size, ink, background, scale, dx, dy] =
    titles[index];
  const c = title(
    p,
    at,
    vector ? "" : text,
    false,
    Math.round(p.fps * (index === 7 ? 5 : 3.5)),
  );
  const dest = p.tracks.find((t) => t.id === lane),
    src = p.tracks.find((t) => t.clips.includes(c));
  if (
    dest &&
    src &&
    dest !== src &&
    !dest.locked &&
    dest.kind === "visual" &&
    !dest.clips.some(
      (v) => v.start < at + c.duration && at < v.start + v.duration,
    )
  ) {
    src.clips = src.clips.filter((t) => t.id !== c.id);
    dest.clips.push(c);
    dest.clips.sort((a, b) => a.start - b.start);
    if (!src.clips.length && src === p.tracks.at(-1) && p.tracks.length > 2)
      p.tracks.pop();
  }
  if (vector) {
    c.name = shapeNames[index];
    c.text = null;
    c.color = "#e8a26e";
    c.shape = {
      kind: shapes[index],
      width: 0.37,
      height: index === 3 ? 0.008 : index === 4 ? 0.105 : 0.22,
      radius: 32,
      stroke: 0,
      outline: "#1b1a18",
      shadow: 0.18,
    };
    return c;
  }
  Object.assign(c, {
    name,
    x,
    y,
    fontSize: size,
    color: ink,
    titleStyle: {
      background,
      alpha: 0.95,
      padding: background ? 18 : 0,
      radius: index === 8 ? 32 : 4,
      shadow: background ? 0 : 0.45,
    },
  });
  const intro = Math.round(p.fps * (index === 7 ? 1.75 : 0.48)),
    last = c.duration - 1;
  c.fadeIn = Math.max(2, Math.round(intro * 0.46));
  c.fadeOut = Math.round(p.fps * 0.34);
  c.curves = {};
  for (const [axis, start, end] of [
    ["x", x + dx, x],
    ["y", y + dy, y],
    ["scale", scale, 1],
  ] as const) {
    if (start === end) continue;
    c.curves[axis] = [
      { frame: 0, value: start, mode: "Ease Out" },
      { frame: intro, value: end, mode: "Linear" },
      { frame: last - c.fadeOut, value: end, mode: "Ease In" },
      {
        frame: last,
        value: index === 7 ? end - 0.05 : end + (start - end) * 0.15,
        mode: "Linear",
      },
    ];
  }
  return c;
}
