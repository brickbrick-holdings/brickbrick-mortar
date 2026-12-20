import { useEffect, useRef } from "react";
import { create } from "zustand";
import { ipc, flush, error, useUI, ui } from "./session";

type Release = {
  version: string;
  size: number;
  hash: string;
  highlights: string[];
  setup: boolean;
  external: boolean;
};
type Install = { installed: boolean; updated: boolean; notice?: string };
const state = create(() => ({
  running: "",
  install: null as Install | null,
  release: null as Release | null,
  checking: false,
  message: "",
  installing: false,
  percent: 0,
  toast: false,
}));
async function check(manual: boolean) {
  const s = state.getState();
  if (s.checking || s.installing) return;
  state.setState({ checking: true, message: "" });
  try {
    const release = await ipc<Release | null>("check_update");
    state.setState({
      release,
      message: release ? "Update v" + release.version + " ready" : "Up to date",
    });
  } catch (e) {
    if (manual)
      state.setState({ message: "Could not check for updates. " + String(e) });
  } finally {
    state.setState({ checking: false });
  }
}
export function UpdateCheck() {
  const s = state();
  return (
    <section className="about15">
      <h3>About / Updates</h3>
      <strong>Mortar v{s.running}</strong>{" "}
      <small>
        {s.install && (s.install.installed ? "Installed" : "Portable")}
      </small>
      <button
        type="button"
        disabled={s.checking || s.installing}
        onClick={() => void check(true)}
      >
        Check for updates
      </button>
      <span role="status">{s.checking ? "Checking…" : s.message}</span>
      {s.install?.notice && <p>{s.install.notice}</p>}
    </section>
  );
}
const mb = (n: number) => (n / 1048576).toFixed(1) + " MB";
export function UpdateBanner({ name }: { name: string }) {
  const s = state(),
    busy = useUI((v) => v.busy),
    r = s.release;
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let alive = true,
      hide: number | undefined;
    void Promise.all([
      ipc<string>("app_version"),
      ipc<Install>("app_installation"),
    ])
      .then(([running, install]) => {
        if (!alive) return;
        const prior = localStorage.getItem("mortar-version");
        localStorage.setItem("mortar-version", running);
        state.setState({
          running,
          install,
          toast: install.updated || !!(prior && prior !== running),
        });
        if (state.getState().toast)
          hide = window.setTimeout(() => state.setState({ toast: false }), 14000);
      })
      .catch(error);
    void check(false);
    const stop = window.__TAURI__.event.listen<number>("update-progress", (e) =>
      state.setState({ percent: e.payload }),
    );
    return () => {
      alive = false;
      clearTimeout(hide);
      void stop.then((f) => f());
    };
  }, []);
  useEffect(() => {
    if (s.running) {
      document.title = "Mortar v" + s.running + " | " + name;
      void ipc("project_title", { name }).catch(error);
    }
  }, [s.running, name]);
  async function install() {
    if (!r) return;
    if (r.external) {
      await ipc("open_release", { version: r.version }).catch(error);
      return;
    }
    state.setState({ installing: true, percent: 0, message: "" });
    ui({ playing: false, busy: "Updating Mortar" });
    try {
      await flush();
      await ipc("install_update", { version: r.version });
      await flush();
      await ipc("apply_update");
    } catch (e) {
      state.setState({ installing: false, message: String(e) });
      ui({ busy: "" });
    }
  }
  return (
    <>
      {s.toast && (
        <output
          className="updated15"
          role="status"
          onClick={() => state.setState({ toast: false })}
        >
          Updated to Mortar v{s.running}
        </output>
      )}
      {r && (
        <>
          <button
            className="ready15"
            onClick={() => modal.current?.showModal()}
          >
            Update v{r.version} ready
          </button>
          <dialog
            ref={modal}
            aria-label="Update Mortar"
            className="modal3 upgrade15"
            onCancel={(e) => {
              if (s.installing) e.preventDefault();
            }}
          >
            <h2>
              Mortar v{s.running} → v{r.version}
            </h2>
            <ul>
              {r.highlights.slice(0, 5).map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
            {r.external && (
              <p>
                SHA-256 <code>{r.hash}</code>
              </p>
            )}
            {r.setup && (
              <p>
                Windows will ask for administrator approval to run the verified
                installer.
              </p>
            )}
            {s.installing ? (
              <>
                <progress
                  aria-label="Update download"
                  max={100}
                  value={s.percent}
                />
                <output>
                  {mb((s.percent * r.size) / 100)} / {mb(r.size)}
                </output>
              </>
            ) : (
              <p role="status">{s.message}</p>
            )}
            <footer>
              <button
                disabled={s.installing}
                onClick={() => modal.current?.close()}
              >
                Later
              </button>
              <button
                className="ready15"
                disabled={!!busy || s.installing}
                onClick={() => void install()}
              >
                {r.external ? "Download " + mb(r.size) : "Update & Restart"}
              </button>
            </footer>
          </dialog>
        </>
      )}
    </>
  );
}
