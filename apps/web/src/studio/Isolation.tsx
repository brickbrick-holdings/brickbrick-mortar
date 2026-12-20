import { ScrubInput } from "./ScrubInput";
export function Isolation({
  value = 0,
  change,
}: {
  value?: number;
  change: (v: number) => void;
}) {
  return (
    <div className="isolation12">
      <label>
        <input
          type="checkbox"
          checked={value > 0}
          onChange={(e) => change(e.target.checked ? 0.65 : 0)}
        />
        Voice Isolation
      </label>
      <ScrubInput
        label="Voice isolation strength"
        min={0}
        max={1}
        step={0.01}
        reset={0}
        value={value}
        change={change}
      />
    </div>
  );
}
