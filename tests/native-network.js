(async () => {
  const invoke = window.__TAURI__.core.invoke;
  try {
    const scenario = await invoke("native_smoke_network");
    await globalThis.vedrNetworkScenario(scenario, {
      check: (step) => invoke("native_smoke_network", { step }),
      capture: async (state) => {
        if (!window.__VEDR_NATIVE_CAPTURE__) return;
        await document.fonts.ready;
        await Promise.race([
          new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          new Promise((resolve) => setTimeout(resolve, 300)),
        ]);
        await invoke("native_smoke_capture", { state });
      },
      welcome: false,
    });
    await invoke("native_smoke_report", { error: null });
  } catch (error) {
    await invoke("native_smoke_report", { error: String(error) });
  }
})();
