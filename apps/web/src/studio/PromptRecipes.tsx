import { useState } from "react";
const key = "mortar.prompt-recipes.v1";
function load(): string[] {
  try {
    const items = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(items)
      ? items
          .filter(
            (s: unknown): s is string => typeof s === "string" && !!s.trim(),
          )
          .slice(0, 50)
      : [];
  } catch {
    return [];
  }
}
export function PromptRecipes({
  message,
  busy,
  run,
}: {
  message: string;
  busy: boolean;
  run: (s: string) => void;
}) {
  const [items, setItems] = useState(load);
  const [error, setError] = useState("");
  function save(list: string[]) {
    if (list.length > 50) {
      setError("Remove a saved prompt before adding another.");
      return;
    }
    try {
      localStorage.setItem(key, JSON.stringify(list));
      setItems(list);
      setError("");
    } catch {
      setError("Unable to save prompts on this device.");
    }
  }
  const prompt = message.trim();
  return (
    <section className="prompt-recipes">
      <strong>Saved prompts</strong>
      <button
        type="button"
        disabled={!prompt || items.includes(prompt)}
        onClick={() => save([prompt, ...items])}
      >
        Save current prompt
      </button>
      {items.map((s) => (
        <div key={s}>
          <button
            title={s}
            type="button"
            disabled={busy}
            onClick={() => run(s)}
          >
            {s}
          </button>
          <button
            type="button"
            aria-label={"Remove saved prompt " + s}
            onClick={() => save(items.filter((p) => p !== s))}
          >
            Remove
          </button>
        </div>
      ))}
      {error && <small role="alert">{error}</small>}
    </section>
  );
}
