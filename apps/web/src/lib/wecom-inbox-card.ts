/** The workbench displays provider copy. It never accepts actions or links from a card payload. */
export type InboxCard = {
  source?: string;
  title: string;
  description?: string;
  rows?: { label: string; value: string }[];
  buttons?: { text: string; style?: number }[];
  linkText?: string;
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

const text = (value: unknown) => typeof value === "string" ? value : "";

function appText(value: unknown) {
  const entities: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&" };
  return text(value).replace(/&(?:lt|gt|amp);/g, encoded => entities[encoded]);
}

export function inboxCardFromPayload(payload: unknown): InboxCard | null {
  if (typeof payload === "string") {
    try { payload = JSON.parse(payload); } catch { return null; }
  }
  const envelope = record(payload);
  const card = record(envelope.template_card ?? envelope.textcard ?? payload);
  if (card.card_type === "button_interaction" || card.card_type === "text_notice") {
    const main = record(card.main_title);
    const title = text(main.title);
    if (!title) return null;
    const rows = Array.isArray(card.horizontal_content_list) ? card.horizontal_content_list.map(record)
      .map(line => ({ label: text(line.keyname), value: text(line.value) })).filter(line => line.label) : [];
    const buttons = Array.isArray(card.button_list) ? card.button_list.map(record)
      .map(button => ({ text: text(button.text), style: Number(button.style) || 1 })).filter(button => button.text) : [];
    return { title, description: text(main.desc), source: text(record(card.source).desc), rows, buttons };
  }
  if (typeof card.title === "string" && (envelope.msgtype === "textcard" || typeof card.btntxt === "string")) {
    return { title: appText(card.title), description: appText(card.description), linkText: text(card.btntxt) || "查看" };
  }
  return null;
}
