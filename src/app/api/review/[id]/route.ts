import { deleteReview, getResult } from "@/review/storage.ts";
import { PIPELINE_VERSION } from "@/review/config.ts";
import { sameOrigin } from "@/review/guard.ts";

export async function GET(_req: Request, ctx: RouteContext<"/api/review/[id]">) {
  const { id } = await ctx.params;
  const r = await getResult(id);
  return r ? Response.json(r, { headers: { "Cache-Control": "private, no-store", "X-Pipeline-Version": PIPELINE_VERSION } }) : Response.json({ error: "Not found" }, { status: 404 });
}

// Removes the notes, the playback copy and the poster frame.
export async function DELETE(req: Request, ctx: RouteContext<"/api/review/[id]">) {
  if (!sameOrigin(req)) return Response.json({ error: "Cross-site request refused." }, { status: 403 });
  const { id } = await ctx.params;
  await deleteReview(id);
  return new Response(null, { status: 204 });
}
