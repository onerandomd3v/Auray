import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { AdminAccountRecovery } from "../../src/auth/admin-account-recovery";
import { AccountSecuritySettings } from "../../src/settings/account-security-settings";
import { testing } from "../support/interaction-test-setup";

function csrfCookie(value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(document, "cookie");
  Object.defineProperty(document, "cookie", { configurable: true, get: () => `__Host-auray-admin-csrf=${value}` });
  return () => { if (descriptor) Object.defineProperty(document, "cookie", descriptor); else Reflect.deleteProperty(document, "cookie"); };
}

test("Account & Security shows the login identity separately and submits a password change with fresh MFA", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = csrfCookie("A".repeat(43));
  let url = ""; let payload: Record<string, unknown> = {};
  globalThis.fetch = async (input, init) => {
    url = String(input); payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ idleTimeoutSeconds: 43_200 }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    testing.render(<AccountSecuritySettings loginEmail="owner@example.test" />);
    assert.equal(testing.screen.getByLabelText("Current admin login email").textContent, "owner@example.test");
    testing.fireEvent.change(document.getElementById("security-current-password")!, { target: { value: "old password phrase" } });
    testing.fireEvent.change(document.getElementById("security-new-password")!, { target: { value: "new password phrase" } });
    testing.fireEvent.change(document.getElementById("security-password-totp")!, { target: { value: "123456" } });
    testing.fireEvent.submit(testing.screen.getByRole("form", { name: "Change admin password" }));
    await testing.screen.findByRole("status");
    assert.equal(url, "/api/admin/auth/password/change");
    assert.deepEqual(payload, { currentPassword: "old password phrase", code: "123456", newPassword: "new password phrase" });
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("forgot password uses a generic acknowledgement without requiring an owner session", async () => {
  const originalFetch = globalThis.fetch;
  let csrfHeader: string | null = null;
  globalThis.fetch = async (_input, init) => {
    csrfHeader = new Headers(init?.headers).get("x-csrf-token");
    return new Response(JSON.stringify({ accepted: true }), { status: 202, headers: { "content-type": "application/json" } });
  };
  try {
    testing.render(<AdminAccountRecovery flow="forgot" />);
    testing.fireEvent.change(testing.screen.getByLabelText(/^Admin login email/), { target: { value: "owner@example.test" } });
    testing.fireEvent.submit(testing.screen.getByRole("button", { name: "Send recovery link" }).closest("form")!);
    assert.equal(await testing.screen.findByRole("status").then((node) => node.textContent), "If that address belongs to an eligible Auray Admin account, a recovery link will be sent.");
    assert.equal(csrfHeader, null, "stateless recovery does not require a prior CSRF cookie");
  } finally { globalThis.fetch = originalFetch; }
});

test("Account & Security submits a verified login-email change as a separate owner action", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = csrfCookie("B".repeat(43));
  let url = ""; let payload: Record<string, unknown> = {};
  globalThis.fetch = async (input, init) => {
    url = String(input); payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ requested: true }), { status: 201, headers: { "content-type": "application/json" } });
  };
  try {
    testing.render(<AccountSecuritySettings loginEmail="owner@example.test" />);
    testing.fireEvent.change(document.getElementById("security-new-email")!, { target: { value: "new-owner@example.test" } });
    testing.fireEvent.change(document.getElementById("security-email-password")!, { target: { value: "current password phrase" } });
    testing.fireEvent.change(document.getElementById("security-email-totp")!, { target: { value: "654321" } });
    testing.fireEvent.submit(testing.screen.getByRole("form", { name: "Change admin login email" }));
    await testing.screen.findByText("A verification link was sent to the new address. Your login email stays the same until you verify it.");
    assert.equal(url, "/api/admin/auth/email/change");
    assert.deepEqual(payload, { email: "new-owner@example.test", currentPassword: "current password phrase", code: "654321" });
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("reset page preserves a valid fragment token across Strict Mode effect replay", async () => {
  const originalFetch = globalThis.fetch;
  const token = "R".repeat(43);
  window.history.replaceState(null, "", `/reset-password#token=${token}`);
  let submitted: Record<string, unknown> = {};
  globalThis.fetch = async (_input, init) => {
    submitted = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    testing.render(<React.StrictMode><AdminAccountRecovery flow="reset" /></React.StrictMode>);
    await testing.screen.findByLabelText(/^New password/);
    assert.equal(window.location.hash, "");
    assert.equal(testing.screen.queryByRole("alert"), null, "effect replay does not misclassify the removed fragment as an invalid link");
    testing.fireEvent.change(document.getElementById("reset-proof")!, { target: { value: "123456" } });
    testing.fireEvent.change(document.getElementById("reset-new-password")!, { target: { value: "recovered password phrase" } });
    testing.fireEvent.submit(testing.screen.getByRole("button", { name: "Reset password" }).closest("form")!);
    await testing.screen.findByRole("status");
    assert.equal(submitted.token, token);
  } finally { globalThis.fetch = originalFetch; window.history.replaceState(null, "", "/"); }
});

test("recovery page still reports a genuinely invalid fragment", async () => {
  window.history.replaceState(null, "", "/reset-password#token=short");
  try {
    testing.render(<React.StrictMode><AdminAccountRecovery flow="reset" /></React.StrictMode>);
    assert.match((await testing.screen.findByRole("alert")).textContent ?? "", /invalid or expired/i);
    assert.equal(window.location.hash, "");
    assert.equal(testing.screen.getByRole("button", { name: "Reset password" }).hasAttribute("disabled"), true);
  } finally { window.history.replaceState(null, "", "/"); }
});
