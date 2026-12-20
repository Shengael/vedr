(async () => {
  const invoke = window.__TAURI__.core.invoke;
  const capture = async (state) => {
    if (!window.__VEDR_NATIVE_CAPTURE__) return;
    await document.fonts.ready;
    await Promise.race([
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      new Promise((resolve) => setTimeout(resolve, 300)),
    ]);
    await invoke("native_smoke_capture", { state });
  };
  try {
    const repository = document.querySelector("#repo-name");
    for (let attempt = 0; attempt < 160 && !repository.textContent.startsWith("vedr-rewrite"); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    await globalThis.vedrRewriteScenario(capture, () => invoke("native_smoke_rewrite_unchanged"),
      repository.textContent === "vedr-rewrite-wip");
    const dragBar = document.querySelector("#tab-bar");
    if (dragBar?.getAttribute("data-tauri-drag-region") !== "deep") {
      throw Error("La barre supérieure doit autoriser le déplacement et le double-clic");
    }
    await window.__TAURI_INTERNALS__.invoke("plugin:window|is_maximized");
    await window.__TAURI_INTERNALS__.invoke("plugin:window|internal_toggle_maximize");
    await window.__TAURI_INTERNALS__.invoke("plugin:window|internal_toggle_maximize");
    await invoke("native_smoke_report", { error: null });
  } catch (error) {
    await invoke("native_smoke_report", { error: String(error) });
  }
})();
