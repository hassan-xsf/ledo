/** What every dashboard server action returns to its form. */
export interface ActionResult {
  ok: boolean;
  /** Shown in red when ok = false. */
  error?: string;
  /** Shown in green when ok = true. */
  message?: string;
}

export type FormAction = (prev: ActionResult | null, formData: FormData) => Promise<ActionResult>;

export const ok = (message?: string): ActionResult => ({ ok: true, message });
export const fail = (error: string): ActionResult => ({ ok: false, error });

/** Normalise anything thrown inside an action into a form error. */
export function toFailure(err: unknown): ActionResult {
  const msg = err instanceof Error ? err.message : String(err);
  if (/ECONNREFUSED|connect|DATABASE_URL/i.test(msg)) {
    return fail(`Database unavailable: ${msg}`);
  }
  return fail(msg);
}

/** First zod issue as "field: message". */
export function zodMessage(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const issue = error.issues[0];
  if (!issue) return "Invalid input";
  const path = issue.path.map(String).join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}
