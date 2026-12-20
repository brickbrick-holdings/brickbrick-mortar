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
      <input
        aria-label="Voice isolation strength"
        type="range"
        min="0"
        max="100"
        value={Math.round(value * 100)}
        onChange={(e) => change(e.target.valueAsNumber / 100)}
      />
      <small>{Math.round(value * 100)}%</small>
    </div>
  );
}
