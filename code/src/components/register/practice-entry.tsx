"use client";

import { useEffect, useState } from "react";
import { useOnlineStatus } from "@/lib/offline/use-online-status";
import { PRACTICE_MANAGER_PIN } from "@/lib/practice/constants";
import { realRegisterPath, rememberRealRegisterPath } from "@/lib/practice/practice-scope";

import "./practice.css";

/** On the real clock-in screen: the way into practice mode. */
export function PracticeEntry({ practiceToken, storeToken }: { practiceToken: string; storeToken: string }) {
  const { isOnline } = useOnlineStatus();
  return (
    <div className="bp-practice-entry">
      <p className="bp-practice-entry__text">
        {isOnline
          ? "Learning the register? Practice ringing sales here. Nothing in practice is real."
          : "Practice mode needs the internet to start. Reconnect and try again."}
      </p>
      <button
        type="button"
        data-testid="practice-start"
        disabled={!isOnline}
        onClick={() => {
          rememberRealRegisterPath(storeToken);
          // A full page load on purpose: the two companies must not share memory.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign(`/register?store=${practiceToken}`);
        }}
        className="bp-practice-entry__btn"
      >
        Practice mode
      </button>
    </div>
  );
}

/** On the practice clock-in screen. */
export function PracticeClockInNote({ retired }: { retired: boolean }) {
  return (
    <p className="bp-practice-note" data-testid="practice-note">
      {retired
        ? "Your manager started practice mode over, so this page is out of date. Tap Leave practice at the top, then open practice mode again."
        : `You are in practice mode. Tap a practice name to begin. The practice manager's PIN is ${PRACTICE_MANAGER_PIN}.`}
    </p>
  );
}

/** Shown when a session ended and only the bare /register address is left. */
export function BackToRealRegister() {
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    setPath(realRegisterPath());
  }, []);
  if (!path) return null;
  return (
    <a href={path} className="bp-practice-return" data-testid="practice-return">
      Go to this store&apos;s clock-in screen
    </a>
  );
}
