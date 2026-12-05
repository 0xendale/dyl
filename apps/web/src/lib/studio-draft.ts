export const DRAFT_FIELDS = ["title", "brief", "script", "productionNotes"] as const;
export type DraftField = (typeof DRAFT_FIELDS)[number];
export type DraftParts = Partial<Record<DraftField, string>>;
export const DRAFT_TEXT_LIMIT = 12_000;

export function readStudioDraftObject(reply: string): Record<string, unknown> | null {
  const trimmed = reply.trim();
  const block = /(?:^|\r?\n)\s*```json[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*(?=\r?\n|$)/i.exec(trimmed);
  let value: unknown;
  try { value = JSON.parse(block?.[1] ?? trimmed); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function readStudioDraft(reply: string, fields: readonly DraftField[] = DRAFT_FIELDS): DraftParts | null {
  const raw = readStudioDraftObject(reply);
  if (!raw) return null;
  const result: DraftParts = {};
  for (const field of fields) {
    const part = raw[field];
    if (fields === DRAFT_FIELDS && field === "productionNotes" && (part === undefined || part === "")) continue;
    if (typeof part !== "string" || !part.trim() || /[\uD800-\uDFFF]/u.test(part) || part.length > (field === "title" ? 500 : DRAFT_TEXT_LIMIT)) return null;
    result[field] = part.trim();
  }
  return result;
}
