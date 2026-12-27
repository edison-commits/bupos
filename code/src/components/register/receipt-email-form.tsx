"use client";

/**
 * Emails one committed sale's receipt. The server rebuilds the receipt from the
 * stored sale and decides who may be sent it; this form only passes the address,
 * and a manager's password when the server asks for one.
 */

import { useState, type FormEvent } from "react";

import { evaluateOfflineSurface } from "@/lib/offline/degradation-matrix";
import { registerFetch } from "@/lib/practice/practice-scope";
import { BpButton } from "./bp-button";
import { BpTouchInput } from "./bp-touch-input";

export interface ReceiptEmailFormProps {
  transactionId: string;
  isOnline: boolean;
  isManager: boolean;
}

export function ReceiptEmailForm({ transactionId, isOnline, isManager }: ReceiptEmailFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Not OfflineSurfaceGate: its status hook also starts the legacy sync, which
  // would replay the same queue as the register's own reconciler.
  const gate = evaluateOfflineSurface("receipt_email", { linkUp: isOnline, substrateOk: true });
  if (!gate.allowed) return <p className="rs-note" role="status" data-testid="email-offline">{gate.reason}</p>;

  if (sentTo) return <p className="rs-note rs-note--ok" role="status" data-testid="email-sent">Receipt sent to {sentTo}.</p>;

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const to = email.trim();
    if (!to || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await registerFetch(`/api/email-receipt${needsPassword ? "?override=true" : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to, transactionId, ...(needsPassword ? { actorPassword: password } : {}) }),
      });
      if (res.ok) {
        setSentTo(to);
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string; overrideRequired?: boolean };
      if (body.overrideRequired && isManager) setNeedsPassword(true);
      else setError(body.error ?? "The receipt could not be sent. Try again.");
    } catch {
      setError("The receipt could not be sent. Check the connection and try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <form className="rs-email" onSubmit={send} noValidate data-testid="email-form">
      <BpTouchInput
        label="Customer's email"
        isLabelHidden={false}
        type="email"
        value={email}
        onChange={(v: string) => setEmail(v)}
        width="100%"
        data-testid="email-input"
      />
      {needsPassword && (
        <>
          <p className="rs-note">This receipt needs a manager. Enter your password to send it.</p>
          <BpTouchInput
            label="Your password"
            isLabelHidden={false}
            type="password"
            value={password}
            onChange={(v: string) => setPassword(v)}
            width="100%"
            data-testid="email-password"
          />
        </>
      )}
      {error && <p className="rs-note rs-note--error" role="alert" data-testid="email-error">{error}</p>}
      <BpButton label="Send receipt" type="submit" variant="primary" isDisabled={!email.trim() || sending} data-testid="email-send">
        {sending ? "Sending…" : "Send receipt"}
      </BpButton>
    </form>
  );
}
