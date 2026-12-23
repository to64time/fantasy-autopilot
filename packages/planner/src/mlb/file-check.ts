/**
 * The model files the baseball jobs read from the repo (the day rates, the player values, the matchup file), checked
 * against their shape before use (audit H-17: each was read with a type cast, so a file of the wrong shape ran on as
 * missing numbers). The file is returned as it was read; a file that is not of the shape throws, naming the first
 * fields that are wrong.
 */
import type { z } from "zod";

export function checkedFile<T>(schema: z.ZodType, json: unknown, what: string): T {
  const r = schema.safeParse(json);
  if (r.success) return json as T;
  const issues = r.error.issues.slice(0, 3).map((i) => `${i.path.length ? i.path.join(".") : "(the file)"}: ${i.message}`);
  throw new Error(`${what} is not of its shape: ${issues.join("; ")}${r.error.issues.length > 3 ? ` (and ${r.error.issues.length - 3} more)` : ""}`);
}

export const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
