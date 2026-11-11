import { jsonError } from "@/app/api/_lib/http";
import { extAuth } from "@/lib/ext/auth";
import { lookup } from "@/lib/ext";

export async function GET(req: Request) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  const url = new URL(req.url).searchParams.get("url");
  if (!url) return jsonError(400, "url is required");
  return Response.json({ ok: true, ...(await lookup(url)) });
}
