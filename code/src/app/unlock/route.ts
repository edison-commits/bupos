import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { checkOrigin } from "@/lib/api/with-auth";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { shouldUseSecureCookie, signInWithSiteAccess } from "@/lib/auth/session";
import {
  SITE_ACCESS_COOKIE,
  SITE_ACCESS_MAX_AGE_SECONDS,
  codeMatches,
  mintSiteAccess,
  safeNextPath,
  siteAccessCode,
} from "@/lib/auth/site-access";
import { hasSiteAccess } from "@/lib/auth/site-access-server";
import { escapeHtml } from "@/lib/format/html-escape";
import { safeErr } from "@/lib/logging/safe-err";

function page(next: string, message: string, status: number): NextResponse {
  const alert = message ? `<p role="alert" style="color:#b91c1c;margin:0 0 16px">${escapeHtml(message)}</p>` : "";
  const response = new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Enter access code</title></head><body style="font-family:system-ui,sans-serif;background:#f4f7f7;min-height:100vh;display:grid;place-items:center;margin:0;padding:16px;box-sizing:border-box"><main style="width:min(100%,420px);box-sizing:border-box;background:white;border:1px solid #d8e1e1;border-radius:16px;padding:28px;box-shadow:0 8px 30px #1232"><h1 style="margin:0 0 8px;color:#123;font-size:24px">BasicUniformPOS</h1><p style="color:#526060;margin:0 0 24px">Enter the access code. You only need to do this once on this device.</p>${alert}<form method="post" action="/unlock"><input type="hidden" name="next" value="${escapeHtml(next)}"><label for="code" style="display:block;font-weight:600;color:#234;margin-bottom:8px">Access code</label><input id="code" name="code" type="password" required autofocus autocomplete="current-password" style="box-sizing:border-box;width:100%;padding:12px;font-size:16px;border:1px solid #6b7f7f;border-radius:10px;margin-bottom:16px"><button type="submit" style="width:100%;padding:12px;font-size:16px;border:0;border-radius:10px;background:#0f766e;color:white;font-weight:700;cursor:pointer">Open</button></form></main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
  response.headers.set("Cache-Control", "no-store, private, max-age=0");
  return response;
}

/** Per-address limit on guesses: this isolate, then shared KV, then the database. */
async function allowAttempt(req: NextRequest): Promise<boolean> {
  const { clientIpFrom } = await import("@/lib/net/client-ip");
  const key = `site-unlock:${clientIpFrom(req.headers)}`;
  if (!checkRateLimit(key, { maxAttempts: 5, windowMs: 600_000 }).allowed) return false;
  const { checkKvRateLimit } = await import("@/lib/auth/kv-rate-limit");
  if (!(await checkKvRateLimit(key, { maxAttempts: 10, windowMs: 600_000 })).allowed) return false;
  const { checkDbRateLimit } = await import("@/lib/auth/db-rate-limit");
  return (await checkDbRateLimit(key, { maxAttempts: 15, windowMs: 900_000 })).allowed;
}

async function openSite(req: NextRequest, next: string): Promise<NextResponse> {
  try {
    await signInWithSiteAccess();
  } catch (err) {
    console.error("[unlock] sign-in failed:", safeErr(err));
    // Stop here: /admin would send the browser straight back, in a loop.
    return page(next, "The code is right, but the store could not be opened. Please try again in a minute.", 503);
  }
  return NextResponse.redirect(new URL(next, req.url), 303);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!siteAccessCode()) return NextResponse.redirect(new URL("/login", req.url), 303);
  const next = safeNextPath(req.nextUrl.searchParams.get("next"));
  // The back-office session ends after a few idle hours; the device does not
  // need the code again, so just start a new one.
  if (await hasSiteAccess()) return openSite(req, next);
  return page(next, "", 200);
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const code = siteAccessCode();
  if (!code) return NextResponse.redirect(new URL("/login", req.url), 303);
  const originErr = checkOrigin(req);
  if (originErr) return originErr;

  const form = await req.formData();
  const next = safeNextPath(String(form.get("next") ?? ""));
  if (!(await allowAttempt(req))) return page(next, "Too many tries. Wait 15 minutes, then try again.", 429);
  if (!(await codeMatches(String(form.get("code") ?? ""), code))) return page(next, "That code isn't right.", 401);

  (await cookies()).set(SITE_ACCESS_COOKIE, await mintSiteAccess(code), {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(req),
    path: "/",
    maxAge: SITE_ACCESS_MAX_AGE_SECONDS,
  });
  return openSite(req, next);
}
