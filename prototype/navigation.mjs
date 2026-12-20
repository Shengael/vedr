/** @param {Event} event @param {string} selector */
export function closestControl(event, selector) {
  const match = event.target instanceof Element ? event.target.closest(selector) : null;
  return match instanceof HTMLElement ? match : null;
}
