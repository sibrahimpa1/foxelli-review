import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, verifySession } from "@/lib/auth";

// Everything, media and image optimisation included, sits behind one shared password: the examples are internal material.
export async function proxy(req: NextRequest) {
  if (process.env.NODE_ENV === "development") return NextResponse.next();
  if (await verifySession(req.cookies.get(COOKIE)?.value, process.env.SESSION_SECRET)) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = `?next=${encodeURIComponent(req.nextUrl.pathname + req.nextUrl.search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Only the login page, the login endpoint, the data-free health check and static build assets are public.
  matcher: ["/((?!login$|api/login$|api/health$|_next/static/|favicon\\.ico$).*)"],
};
