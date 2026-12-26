import type { Envelope } from "../academy-client.js";

/**
 * Text beside structuredContent (#67).
 *
 * MCP recommends repeating the JSON as text for clients that only read
 * `content`. For lists and learning paths that doubled answers of more than
 * 100 KB. The rule here:
 *   - small answers: the JSON, as recommended
 *   - lists and paths above the limit: one line per entry with its id, so a
 *     text-only client can go on with fetch or academy_lesson
 *   - every other list (notes, reviews, installs ...): the JSON. Their entries
 *     cannot be read with fetch, so a short line would lose their content
 *   - one lesson, playbook or recipe: its text. A text-only client needs
 *     exactly that; it is the only case in which the body stays in both places
 */
export const FULL_TEXT_LIMIT = 6_000;
type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string => typeof value === "string" ? value : "";

/** The id fetch accepts, or an empty string. Glossary entries carry only their slug. */
function fetchId(entry: Row): string {
  if (text(entry.conceptType) && text(entry.slug)) return `concept:${text(entry.slug)}`;
  return /^(?:lesson|playbook|recipe|concept|prompt):./.test(text(entry.id)) ? text(entry.id) : "";
}
function line(entry: Row, indent = ""): string {
  const meta = isRow(entry.meta) ? entry.meta : {};
  const id = fetchId(entry) || text(entry.id) || text(entry.slug) || text(meta.slug);
  const title = text(entry.title) || text(entry.name) || text(meta.title);
  const about = text(entry.description) || text(entry.summary) || text(meta.description);
  return `${indent}- ${[id, title, about].filter(Boolean).join(" | ")}`;
}
function pathLines(path: Row): string[] {
  const modules = Array.isArray(path.modules) ? path.modules.filter(isRow) : [];
  const steps = (module: Row) => (Array.isArray(module.steps) ? module.steps.filter(isRow) : []).map(step =>
    `    - ${text(step.id)} | ${text(step.title)}${step.optional === true || step.deepDiveOf ? " | optional" : ""}`);
  return [line(path), ...modules.flatMap(module => [`  ${text(module.id)}: ${text(module.title)}`, ...steps(module)]),
    ...(isRow(path.capstone) ? [`  final project`, `    - ${text(path.capstone.id)} | ${text(path.capstone.title)}`] : [])];
}
function readable(content: Row, result: Row): string | null {
  const body = text(content.body) || text(content.text);
  if (!body) return null;
  const meta = isRow(content.meta) ? content.meta : {};
  const title = text(content.title) || text(content.name) || text(meta.title);
  return [`id: ${text(result.id)}`, `content_locale: ${text(result.content_locale)}${result.fallback === true ? " (not available in the requested language)" : ""}`, "", ...(title ? [`# ${title}`, ""] : []), body].join("\n");
}

export function resultText(envelope: Envelope): string {
  const json = JSON.stringify(envelope);
  if (json.length <= FULL_TEXT_LIMIT || !envelope.success || !isRow(envelope.result)) return json;
  const result = envelope.result;
  if (isRow(result.content)) return readable(result.content, result) ?? json;
  const rows = [result.items, result.paths, result.lessons, result.suggestions].find(Array.isArray) as unknown[] | undefined;
  let lines: string[] | null = null;
  if (isRow(result.path)) lines = pathLines(result.path);
  else if (result.paths === rows && rows) lines = rows.filter(isRow).flatMap(pathLines);
  else if (Array.isArray(result.steps)) lines = [`${text(result.moduleId)}: ${text(result.title)}`, ...result.steps.filter(isRow).map(step => line(step, "  "))];
  else if (rows) {
    const entries = rows.filter(isRow).map(entry => isRow(entry.item) ? entry.item : entry);
    if (entries.length && entries.every(entry => fetchId(entry) && (text(entry.title) || text(entry.name)))) lines = entries.map(entry => line(entry));
  }
  if (!lines) return json;
  const cursor = text(result.nextCursor);
  return [`Short list, complete data in structuredContent. Read an entry with fetch and its id.`, ...lines, ...(cursor ? [`More entries: repeat the call with cursor ${cursor}`] : [])].join("\n");
}
