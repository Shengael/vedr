/**
 * @param {FormData} data
 * @param {string} name
 */
export function formText(data, name) {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}
