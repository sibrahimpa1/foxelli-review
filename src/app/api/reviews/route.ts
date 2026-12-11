import { listReviews } from "@/review/storage.ts";
import { sameOrigin } from "@/review/guard.ts";

// The reviews stored in this workspace, newest first.
export async function GET(req: Request) {
  if (!sameOrigin(req)) return Response.json({ error: "Cross-site request refused." }, { status: 403 });
  return Response.json(await listReviews(), { headers: { "Cache-Control": "private, no-store" } });
}
