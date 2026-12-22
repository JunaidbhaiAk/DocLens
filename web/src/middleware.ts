import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

export function middleware(request: NextRequest) {
  const sessionCookie = request.cookies.get("sid")?.value;
  if (!sessionCookie) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/home/:path*",
    "/folders/:path*",
    "/documents/:path*",
    "/dates/:path*",
    "/chat/:path*",
    "/settings/:path*",
  ],
};
