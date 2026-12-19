import { useLayoutEffect, useRef } from "react";
import { usePlayhead } from "./session";
import { time } from "./model";
export function TimecodeReadout({ fps }: { fps: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const update = () => {
      if (ref.current)
        ref.current.textContent = time(usePlayhead.getState().frame, fps);
    };
    update();
    return usePlayhead.subscribe(update);
  }, [fps]);
  return <span className="tc9" ref={ref} />;
}
export function Cursor({ ppf, left }: { ppf: number; left: number }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const update = () => {
      if (ref.current)
        ref.current.style.transform =
          "translate3d(calc(var(--gesture-scale, 1) * " +
          ppf * usePlayhead.getState().frame +
          "px),0,0)";
    };
    update();
    return usePlayhead.subscribe(update);
  }, [ppf]);
  return <i aria-hidden className="playhead3" ref={ref} style={{ left }} />;
}
