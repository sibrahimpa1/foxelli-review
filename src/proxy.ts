import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, SESSION_TOKEN } from "@/lib/auth";

// Everything, media included, sits behind one shared password: the examples are internal material.
export function proxy(req: NextRequest) {
  if (process.env.NODE_ENV === "development") return NextResponse.next();
  if (req.cookies.get(COOKIE)?.value === SESSION_TOKEN) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = `?next=${encodeURIComponent(req.nextUrl.pathname + req.nextUrl.search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!login|api/login|_next/static|_next/image|favicon.ico).*)"],
};
