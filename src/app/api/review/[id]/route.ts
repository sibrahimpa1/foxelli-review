import { getResult } from "@/review/storage.ts";

export async function GET(_req: Request, ctx: RouteContext<"/api/review/[id]">) {
  const { id } = await ctx.params;
  const r = await getResult(id);
  return r ? Response.json(r, { headers: { "Cache-Control": "private, no-store" } }) : Response.json({ error: "Not found" }, { status: 404 });
}
