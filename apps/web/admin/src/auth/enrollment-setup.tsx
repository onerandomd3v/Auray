"use client";

import { Component, useState, type ReactNode } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Button } from "../components/button";

type EnrollmentQrBoundaryProps = Readonly<{ children: ReactNode; fallback: ReactNode }>;
type EnrollmentQrBoundaryState = Readonly<{ failed: boolean }>;

class EnrollmentQrBoundary extends Component<EnrollmentQrBoundaryProps, EnrollmentQrBoundaryState> {
  state: EnrollmentQrBoundaryState = { failed: false };

  static getDerivedStateFromError(): EnrollmentQrBoundaryState {
    return { failed: true };
  }

  componentDidCatch() {
    // Enrollment material must never be sent to logs or error reporting.
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function EnrollmentSetup({
  title,
  provisioningUri,
  totpSecret,
}: Readonly<{ title: string; provisioningUri?: string; totpSecret?: string }>) {
  const [copyStatus, setCopyStatus] = useState("");
  const hasQr = typeof provisioningUri === "string" && provisioningUri.length > 0;

  async function copySetupKey() {
    if (!totpSecret) return;
    try {
      await navigator.clipboard.writeText(totpSecret);
      setCopyStatus("Setup key copied.");
    } catch {
      setCopyStatus("Copy is unavailable. Select and copy the setup key manually.");
    }
  }

  return <section className="grid gap-4 rounded-sm border border-border bg-surface-raised p-4" aria-label={title}>
    <div>
      <h2 className="m-0 font-display text-title font-normal">{title}</h2>
      <p className="mb-0 mt-2 text-small text-text-muted">Open Google Authenticator or another compatible authenticator app, then scan this QR code.</p>
    </div>
    {hasQr && <EnrollmentQrBoundary key={provisioningUri} fallback={<p className="m-0 text-small text-text-muted" role="status">The QR code could not be displayed. Continue with the manual setup key below.</p>}>
      <div className="mx-auto border-8 border-white bg-white p-1" aria-label="Authenticator QR code">
        <QRCodeSVG value={provisioningUri} size={224} level="M" bgColor="#ffffff" fgColor="#000000" includeMargin aria-label="Scan to add Auray to your authenticator" />
      </div>
    </EnrollmentQrBoundary>}
    {totpSecret && <div className="grid gap-2">
      <p className="m-0 text-small text-text-muted">If you cannot scan the QR code, choose manual setup in your authenticator app and enter this key:</p>
      <strong className="break-all rounded-sm border border-border bg-surface px-3 py-3 font-mono text-small" aria-label="Manual authenticator setup key">{totpSecret}</strong>
      <Button variant="secondary" onClick={() => void copySetupKey()}>Copy setup key</Button>
      {copyStatus && <p className="m-0 text-caption text-text-muted" role="status">{copyStatus}</p>}
    </div>}
  </section>;
}
