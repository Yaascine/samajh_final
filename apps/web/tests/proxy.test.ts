import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "../proxy";

describe("route protection", () => {
  it("redirects a protected route without a session cookie", () => {
    const response = proxy(new NextRequest("http://localhost:3000/dashboard"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/login?next=%2Fdashboard");
  });

  it("allows public routes without a session cookie", () => {
    expect(proxy(new NextRequest("http://localhost:3000/login")).status).toBe(200);
    expect(proxy(new NextRequest("http://localhost:3000/privacy")).status).toBe(200);
  });

  it("allows a protected route when the opaque cookie is present", () => {
    const request = new NextRequest("http://localhost:3000/admin", {
      headers: { cookie: "samajh_session=opaque" },
    });
    expect(proxy(request).status).toBe(200);
  });
});
