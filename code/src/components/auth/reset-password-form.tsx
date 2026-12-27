"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import {
  FIELD_CLASS,
  FormError,
  LABEL_CLASS,
  NewPasswordFields,
  SUBMIT_CLASS,
  TEXT_LINK_CLASS,
  checkNewPassword,
  postAuth,
} from "@/components/auth/password-fields";

type View = "loading" | "request" | "sent" | "choose" | "done";

const HEADINGS: Record<View, string> = {
  loading: "Reset your password",
  request: "Reset your password",
  sent: "Check your email",
  choose: "Choose a new password",
  done: "Password changed",
};

/**
 * Both halves of the forgot-password flow. Without a token it asks for the
 * sign-in email; with one (from the emailed link) it asks for a new password.
 *
 * The token arrives in the URL fragment (`#token=…`), which browsers never send
 * to the server, so it stays out of request logs and Referer headers. It is
 * removed from the address bar as soon as it has been read.
 */
export function ResetPasswordForm() {
  const [view, setView] = useState<View>("loading");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const token = useRef("");
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const readLink = () => {
      const fromLink = new URLSearchParams(window.location.hash.slice(1)).get("token");
      if (fromLink) {
        token.current = fromLink;
        window.history.replaceState(null, "", window.location.pathname);
        setError(null);
        setView("choose");
      } else {
        setView((v) => (v === "loading" ? "request" : v));
      }
    };
    readLink();
    // Opening a second link in the same tab only changes the fragment.
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, []);

  async function send(path: string, body: Record<string, string>, next: View) {
    if (pending) return;
    setError(null);
    setPending(true);
    const message = await postAuth(path, body);
    setPending(false);
    if (message) setError(message);
    else show(next);
  }

  // Each step replaces the last one, so move focus to its heading: otherwise a
  // keyboard or screen-reader user is left on a button that no longer exists.
  function show(next: View) {
    flushSync(() => setView(next));
    heading.current?.focus();
  }

  function requestLink(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "").trim();
    void send("/api/auth/password-reset-initiate", { email }, "sent");
  }

  function choosePassword(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const newPassword = String(form.get("newPassword") ?? "");
    const problem = checkNewPassword(newPassword, String(form.get("confirmPassword") ?? ""));
    if (problem) {
      setError(problem);
      return;
    }
    void send("/api/auth/password-reset-confirm", { token: token.current, newPassword }, "done");
  }

  function startOver() {
    token.current = "";
    setError(null);
    show("request");
  }

  const muted = { color: "var(--text-secondary)" };

  return (
    <div aria-busy={view === "loading"}>
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold focus:outline-none" style={{ color: "var(--text-primary)" }}>{HEADINGS[view]}</h2>

      {view === "request" && (
        <>
          <p className="mt-1 text-sm" style={muted}>Enter the email you sign in with. We&apos;ll send you a link to choose a new password.</p>
          <form method="post" onSubmit={requestLink} className="mt-5 grid gap-4">
            <label className={LABEL_CLASS}>
              <span>Email</span>
              <input name="email" type="email" required maxLength={320} autoComplete="email" placeholder="you@yourstore.com" className={FIELD_CLASS} />
            </label>
            <button type="submit" disabled={pending} className={SUBMIT_CLASS}>{pending ? "Sending…" : "Email me a link"}</button>
            {error && <FormError>{error}</FormError>}
          </form>
        </>
      )}

      {view === "sent" && (
        <div role="status" className="mt-1 grid gap-3 text-sm" style={muted}>
          <p>If that email belongs to an owner or manager, a reset link is on its way. It works once, for 1 hour. Only the newest link works.</p>
          <p>Nothing after a few minutes? Check your spam folder, or make sure you used your sign-in email.</p>
          <p><button type="button" onClick={startOver} className={TEXT_LINK_CLASS}>Try another email</button></p>
        </div>
      )}

      {view === "choose" && (
        <>
          <p className="mt-1 text-sm" style={muted}>This signs you out everywhere, including at the register.</p>
          <form method="post" onSubmit={choosePassword} className="mt-5 grid gap-4">
            <NewPasswordFields />
            <button type="submit" disabled={pending} className={SUBMIT_CLASS}>{pending ? "Saving…" : "Save new password"}</button>
            {error && <FormError>{error}</FormError>}
          </form>
          <p className="mt-4 text-sm"><button type="button" onClick={startOver} className={TEXT_LINK_CLASS}>Send me a new link</button></p>
        </>
      )}

      {view === "done" && (
        <div role="status" className="mt-1 grid gap-4 text-sm" style={muted}>
          <p>Sign in with your new password. Your register PIN hasn&apos;t changed.</p>
          <Link href="/login" className={SUBMIT_CLASS}>Sign in</Link>
        </div>
      )}
    </div>
  );
}
