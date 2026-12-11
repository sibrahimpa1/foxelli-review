import { readMedia } from "@/review/storage.ts";

// The 480 px playback copy kept with a review. Behind the password like every other route.
export async function GET(req: Request, ctx: RouteContext<"/api/media/[id]">) {
  const { id } = await ctx.params;
  return (await readMedia("media", id, req.headers.get("range"))) ?? new Response("Not found", { status: 404 });
}
