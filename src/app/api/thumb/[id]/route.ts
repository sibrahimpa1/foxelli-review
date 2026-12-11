import { readMedia } from "@/review/storage.ts";

// One poster frame for the list of reviews.
export async function GET(_req: Request, ctx: RouteContext<"/api/thumb/[id]">) {
  const { id } = await ctx.params;
  return (await readMedia("thumbs", id, null)) ?? new Response("Not found", { status: 404 });
}
