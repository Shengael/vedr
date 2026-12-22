export const families = [
  ["vedr", "Vedr"], ["neutral", "Neutre"], ["chat", "Chat"], ["grove", "Bosquet"],
  ["ocean", "Océan"], ["ember", "Braise"], ["iris", "Iris"],
];

/** @param {string} family @param {string} mode */
export function themeId(family, mode) {
  return family === "vedr" && mode === "dark" ? "vedr" : family + "-" + mode;
}

export const themes = Object.freeze(families.flatMap(([family, name]) =>
  ["dark", "light"].map((mode) => ({ id: themeId(family, mode), label: name + (mode === "dark" ? " sombre" : " clair") }))));

/** @param {unknown} id */
export function themeChoice(id) {
  const [family, mode] = typeof id === "string" ? id.split("-") : [];
  if (families.some(([key]) => key === family) && ["light", "dark", "system"].includes(mode) && id === themeId(family, mode)) {
    return { family, mode };
  }
  return { family: "vedr", mode: "dark" };
}

const system = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: light)") : null;
let preference = "vedr";
system?.addEventListener("change", () => {
  if (preference.endsWith("-system")) applyTheme(preference);
});

/** @param {unknown} id */
export function applyTheme(id) {
  const { family, mode } = themeChoice(id);
  preference = themeId(family, mode);
  const scheme = mode === "system" ? (system?.matches ? "light" : "dark") : mode;
  document.documentElement.dataset.theme = themeId(family, scheme);
  if (typeof document.querySelector === "function") {
    document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", scheme);
  }
  return preference;
}
