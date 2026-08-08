import { NextRequest, NextResponse } from "next/server";

const protectedPrefixes = ["/dashboard", "/sessions", "/scan", "/review", "/lessons", "/reports", "/settings", "/admin", "/health"];

export function proxy(request: NextRequest) {
  const protectedRoute = protectedPrefixes.some((prefix) => request.nextUrl.pathname === prefix || request.nextUrl.pathname.startsWith(`${prefix}/`));
  if (protectedRoute && !request.cookies.has("samajh_session")) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(login);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|samajh-teacher-classroom.png).*)"] };
