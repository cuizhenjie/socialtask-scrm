export const MAX_TEMPLATE_FIELDS = 30;

// Allocate once per draft or field. getRandomValues also works on internal HTTP deployments.
export function newTemplateKey(prefix: "tpl" | "field"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex}`;
}
