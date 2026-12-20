/** @typedef {{ readonly id: string, readonly label: string }} Theme */

/** @type {readonly Theme[]} */
export const themes = Object.freeze([
  { id: "vedr", label: "Vedr" },
  { id: "neutral-dark", label: "Neutre sombre" },
  { id: "neutral-light", label: "Neutre clair" },
  { id: "chat-dark", label: "Chat sombre" },
  { id: "chat-light", label: "Chat clair" },
  { id: "grove-dark", label: "Bosquet sombre" },
  { id: "grove-light", label: "Bosquet clair" },
  { id: "ocean-dark", label: "Océan sombre" },
  { id: "ocean-light", label: "Océan clair" },
  { id: "ember-dark", label: "Braise sombre" },
  { id: "ember-light", label: "Braise claire" },
  { id: "iris-dark", label: "Iris sombre" },
  { id: "iris-light", label: "Iris clair" },
]);

/**
 * @param {unknown} id
 * @returns {string}
 */
export function applyTheme(id) {
  const theme = themes.find((entry) => entry.id === id)?.id ?? "vedr";
  document.documentElement.dataset.theme = theme;
  const scheme = theme.endsWith("-light") ? "light" : "dark";
  if (typeof document.querySelector === "function") {
    document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", scheme);
  }
  return theme;
}
