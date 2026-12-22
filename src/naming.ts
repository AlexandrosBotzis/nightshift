import { randomBytes } from "node:crypto";

// Folder names for builds under workspace/: a readable slug plus a short random suffix,
// e.g. "kanban-board-7f3a". The suffix keeps repeated runs of the same task apart;
// the start time lives in meta.json, not in the name.

const FILLER = /^\s*(build|create|make|write|implement|add)\s+(a|an|the)?\s*/i;
const MAX_WORDS = 4;
const MAX_LEN = 32;

export function slugify(text: string): string {
  const firstLine = text.split("\n").find((l) => l.trim()) ?? "";
  const words = firstLine
    .replace(/[`*_#>]/g, "")
    .replace(FILLER, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_WORDS);
  const slug = words.join("-").slice(0, MAX_LEN).replace(/-+$/, "");
  return slug || "build";
}

const suffix = () => randomBytes(2).toString("hex");

/** A new folder name that `taken` does not already contain. `name` wins over the task text when given. */
export function buildId(source: { name?: string; task: string }, taken: (id: string) => boolean): string {
  const base = source.name ? slugify(source.name) : slugify(source.task);
  for (let i = 0; i < 100; i++) {
    const id = `${base}-${suffix()}`;
    if (!taken(id)) return id;
  }
  throw new Error(`could not find a free folder name for "${base}"`);
}
