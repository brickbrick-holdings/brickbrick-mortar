import { useEffect, useState } from "react";
import { create } from "zustand";
import { ipc, flush, error, useUI, ui } from "./session";
const state = create(() => ({
  version: "",
  checking: false,
  message: "",
  installing: false,
  percent: 0,
}));
async function check(manual: boolean) {
  if (state.getState().checking || state.getState().installing) return;
  state.setState({ checking: true, message: "" });
  try {
    const version = await ipc<string | null>("check_update");
    state.setState({
      version: version || "",
      message: version
        ? "Update v" + version + " available"
        : "Mortar is up to date.",
    });
  } catch (e) {
    if (manual)
      state.setState({ message: "Update check failed. " + String(e) });
  } finally {
    state.setState({ checking: false });
  }
}
export function UpdateCheck() {
  const s = state();
  return (
    <div>
      <button
        type="button"
        disabled={s.checking || s.installing}
        onClick={() => void check(true)}
      >
        Check for updates
      </button>
      <span role="status">{s.checking ? "Checking…" : s.message}</span>
    </div>
  );
}
export function UpdateBanner() {
  const version = state((v) => v.version);
  useEffect(() => {
    void check(false);
    const stop = window.__TAURI__.event.listen<number>("update-progress", (e) =>
      state.setState({ percent: e.payload }),
    );
    return () => {
      void stop.then((f) => f());
    };
  }, []);
  return version ? <InstallBanner /> : null;
}
function InstallBanner() {
  const s = state(),
    busy = useUI((v) => v.busy);
  return (
    <div className="update-banner">
      Update v{s.version} available{" "}
      <button
        disabled={!!busy || s.installing}
        onClick={async () => {
          state.setState({ installing: true, percent: 0 });
          ui({ playing: false, busy: "Updating Mortar" });
          try {
            await flush();
            await ipc("install_update", { version: s.version });
            await flush();
            await ipc("apply_update");
          } catch (e) {
            state.setState({ installing: false });
            ui({ busy: "" });
            error(e);
          }
        }}
      >
        {s.installing ? "Downloading " + s.percent + "%" : "Update & Restart"}
      </button>
    </div>
  );
}
