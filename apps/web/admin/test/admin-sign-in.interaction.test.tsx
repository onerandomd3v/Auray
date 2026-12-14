import assert from "node:assert/strict";
import test from "node:test";
import { AdminSignIn } from "../src/auth/admin-sign-in";
import { AdminSessionRefresh } from "../src/auth/admin-session-refresh";
import { dom, testing } from "./interaction-test-setup";

function csrfCookie(value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(document, "cookie");
  Object.defineProperty(document, "cookie", { configurable: true, get: () => `__Host-auray-admin-csrf=${value}` });
  return () => {
    if (descriptor) Object.defineProperty(document, "cookie", descriptor);
    else Reflect.deleteProperty(document, "cookie");
  };
}

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

test("authentication submission lock prevents duplicate login requests before React rerenders", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let resolve!: (response: Response) => void;
  globalThis.fetch = async () => {
    calls += 1;
    return new Promise<Response>((done) => { resolve = done; });
  };
  try {
    testing.render(<AdminSignIn />);
    testing.fireEvent.change(testing.screen.getByLabelText(/^Email/), { target: { value: "owner@example.test" } });
    testing.fireEvent.change(testing.screen.getByLabelText(/^Password/), { target: { value: "a long test password" } });
    const form = testing.screen.getByRole("button", { name: "Continue" }).closest("form")!;
    testing.fireEvent.submit(form);
    testing.fireEvent.submit(form);
    await testing.waitFor(() => assert.equal(calls, 1));
    resolve(jsonResponse({ nextStep: "verify", expiresInSeconds: 300 }));
    await testing.screen.findByLabelText(/^Six-digit authenticator code/);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an expired MFA challenge returns the sign-in form with a clear restart message", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = csrfCookie("A".repeat(43));
  const originalUrl = dom.window.location.href;
  dom.reconfigure({ url: "http://localhost/login" });
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const path = String(input);
    calls.push(path);
    if (path.endsWith("/login")) return jsonResponse({ nextStep: "verify", expiresInSeconds: 300 });
    return jsonResponse({ error: { code: "OWNER_REQUEST_FAILED", message: "Sign in again." } }, 401);
  };
  try {
    testing.render(<AdminSignIn />);
    testing.fireEvent.change(testing.screen.getByLabelText(/^Email/), { target: { value: "owner@example.test" } });
    testing.fireEvent.change(testing.screen.getByLabelText(/^Password/), { target: { value: "a long test password" } });
    testing.fireEvent.submit(testing.screen.getByRole("button", { name: "Continue" }).closest("form")!);
    testing.fireEvent.change(await testing.screen.findByLabelText(/^Six-digit authenticator code/), { target: { value: "123456" } });
    testing.fireEvent.submit(testing.screen.getByRole("button", { name: "Sign in" }).closest("form")!);
    await testing.screen.findByText(/authenticator challenge expired/i);
    assert.ok(testing.screen.getByLabelText(/^Password/));
    assert.deepEqual(calls, ["/api/admin/auth/login", "/api/admin/auth/mfa/verify"]);
  } finally {
    globalThis.fetch = originalFetch;
    restoreCookie();
    dom.reconfigure({ url: originalUrl });
  }
});

test("recovery grant resumes after reload without resubmitting the consumed recovery code", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = csrfCookie("B".repeat(43));
  const originalUrl = dom.window.location.href;
  dom.reconfigure({ url: "http://localhost/login" });
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    calls.push(String(input));
    if (calls.length === 1) return jsonResponse({ error: { code: "ADMIN_SERVICE_UNAVAILABLE", message: "Service temporarily unavailable." } }, 503);
    return jsonResponse({ provisioningUri: "otpauth://totp/Auray?secret=EXAMPLESECRET", totpSecret: "EXAMPLESECRET", requiresPasswordSetup: false, expiresInSeconds: 900 });
  };
  try {
    testing.render(<AdminSignIn resumeRecovery />);
    await testing.screen.findByRole("button", { name: "Retry setup" });
    assert.deepEqual(calls, ["/api/admin/auth/mfa/recovery-enrollment"]);
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Retry setup" }));
    await testing.screen.findByLabelText(/^Six-digit code from the new authenticator/);
    await testing.screen.findByRole("img", { name: "Scan to add Auray to your authenticator" });
    assert.equal(testing.screen.getByLabelText("Manual authenticator setup key").textContent, "EXAMPLESECRET");
    assert.deepEqual(calls, ["/api/admin/auth/mfa/recovery-enrollment", "/api/admin/auth/mfa/recovery-enrollment"]);
    assert.equal(calls.some((path) => path.endsWith("/mfa/recovery")), false);
  } finally {
    globalThis.fetch = originalFetch;
    restoreCookie();
    dom.reconfigure({ url: originalUrl });
  }
});

test("browser session refresh follows protected route navigation and stays idle in development", async () => {
  let refreshes = 0;
  const refresh = async () => { refreshes += 1; };
  const view = testing.render(<AdminSessionRefresh pathname="/" environment="production" refresh={refresh} />);
  await testing.waitFor(() => assert.equal(refreshes, 1));
  view.rerender(<AdminSessionRefresh pathname="/products" environment="production" refresh={refresh} />);
  await testing.waitFor(() => assert.equal(refreshes, 2));
  view.rerender(<AdminSessionRefresh pathname="/products/123" environment="development" refresh={refresh} />);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(refreshes, 2);
});
