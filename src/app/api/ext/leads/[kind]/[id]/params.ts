import { jsonError, parsePositiveInt } from "@/app/api/_lib/http";

export type Params = { params: Promise<{ kind: string; id: string }> };

/** `website|social` + positive id from the path, or the 404 to return. */
export async function leadRef(ctx: Params): Promise<{ kind: "website" | "social"; id: number } | Response> {
  const { kind, id } = await ctx.params;
  const n = parsePositiveInt(id);
  if ((kind !== "website" && kind !== "social") || !n) return jsonError(404, "Lead not found");
  return { kind, id: n };
}
