"use client";

import { useState, useTransition } from "react";
import { leavePracticeAction } from "@/app/register/practice-action";
import { deleteCatalogCopy } from "@/lib/offline/catalog-copy";
import { deletePracticeDatabase } from "@/lib/offline/idb-store";
import { realRegisterPath } from "@/lib/practice/practice-scope";

import "./practice.css";

/** Always on top, dialogs included, so practice can't be mistaken for selling. */
export function PracticeBanner() {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const leave = () => {
    setError(null);
    const realPath = realRegisterPath();
    startTransition(async () => {
      try {
        await leavePracticeAction(realPath?.split("store=")[1]);
      } catch {
        setError("Could not leave practice. Check the internet connection and try again.");
        return;
      }
      // Clears a customer screen that is still showing the practice sale.
      try {
        const channel = new BroadcastChannel("basicuniformpos_customer_display");
        channel.postMessage({ type: "cart_clear" });
        channel.close();
      } catch {
        // No customer display support in this browser.
      }
      await Promise.all([deletePracticeDatabase(), deleteCatalogCopy("practice")]);
      // A full page load, so nothing from practice stays in memory.
      window.location.assign(realPath ?? "/register");
    });
  };

  return (
    <div className="bp-practice" data-testid="practice-banner" role="region" aria-label="Practice mode">
      <strong className="bp-practice__title">PRACTICE MODE</strong>
      <span className="bp-practice__text" role="status">
        {error ?? "Nothing here is real. Stock, cash, reports and customers do not change."}
      </span>
      <button
        type="button"
        className="bp-practice__leave"
        onClick={leave}
        disabled={pending}
        data-testid="practice-leave"
      >
        {pending ? "Leaving…" : "Leave practice"}
      </button>
    </div>
  );
}
