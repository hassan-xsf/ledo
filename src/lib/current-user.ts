import { headers } from "next/headers";

/** Who is using the dashboard (set by src/middleware.ts). */
export async function currentUser(): Promise<{ name: string; role: "admin" | "intern" }> {
  const h = await headers();
  return { name: h.get("x-ledo-user") || "admin", role: h.get("x-ledo-role") === "intern" ? "intern" : "admin" };
}
