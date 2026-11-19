"use client";

import { useState } from "react";
import { LogOut } from "lucide-react";
import { adminFetch } from "../client/admin-fetch";

export function SignOutControl() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (process.env.NODE_ENV === "development") return null;

  async function signOut() {
    setBusy(true); setError("");
    try {
      await adminFetch("/api/admin/auth/logout", { method: "POST", body: "{}" });
      window.location.replace("/login");
    } catch {
      setError("Sign out could not be confirmed. Try again.");
    } finally { setBusy(false); }
  }

  return <div className="mt-6 border-t border-text-inverse/20 pt-4">
    {error && <p className="mb-2 text-caption text-text-inverse" role="alert">{error}</p>}
    <button type="button" className="flex min-h-11 w-full items-center gap-3 px-3 text-small text-text-inverse hover:bg-text-inverse/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ivory disabled:opacity-60" onClick={() => void signOut()} disabled={busy}>
      <LogOut aria-hidden="true" size={17} strokeWidth={1.7} />{busy ? "Signing out…" : "Sign out"}
    </button>
  </div>;
}
