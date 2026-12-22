import assert from "node:assert/strict";
import test from "node:test";
import { AdminSignIn } from "../../src/auth/admin-sign-in";
import { EnrollmentSetup } from "../../src/auth/enrollment-setup";
import { testing } from "../support/interaction-test-setup";

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

test("initial enrollment renders the backend provisioning URI and matching manual setup key", async () => {
  const originalFetch = globalThis.fetch;
  const secret = "JBSWY3DPEHPK3PXP";
  const uri = `otpauth://totp/Auray%3Aowner%40example.test?secret=${secret}&issuer=Auray&algorithm=SHA1&digits=6&period=30`;
  globalThis.fetch = async () => jsonResponse({ nextStep: "enroll", provisioningUri: uri, totpSecret: secret, expiresInSeconds: 300 });
  try {
    testing.render(<AdminSignIn />);
    testing.fireEvent.change(testing.screen.getByLabelText(/^Email/), { target: { value: "owner@example.test" } });
    testing.fireEvent.change(testing.screen.getByLabelText(/^Password/), { target: { value: "a long test password" } });
    testing.fireEvent.submit(testing.screen.getByRole("button", { name: "Continue" }).closest("form")!);
    await testing.screen.findByRole("img", { name: "Scan to add Auray to your authenticator" });
    assert.equal(testing.screen.getByLabelText("Manual authenticator setup key").textContent, secret);
    assert.equal(testing.screen.getByRole("textbox", { name: "Six-digit authenticator code" }).getAttribute("autocomplete"), "one-time-code");
    assert.ok(testing.screen.getByRole("button", { name: "Enable authenticator" }));
    assert.match(uri, new RegExp(`secret=${secret}`));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("manual setup key can be copied with visible confirmation", async () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  let copied = "";
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { copied = value; } } });
  try {
    testing.render(<EnrollmentSetup title="Register an authenticator" provisioningUri="otpauth://totp/Auray?secret=SYNTHETICSECRET" totpSecret="SYNTHETICSECRET" />);
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Copy setup key" }));
    await testing.screen.findByRole("status");
    assert.equal(copied, "SYNTHETICSECRET");
    assert.equal(testing.screen.getByRole("status").textContent, "Setup key copied.");
  } finally {
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("QR rendering failure leaves manual enrollment available", async () => {
  const originalError = console.error;
  console.error = () => undefined;
  try {
    testing.render(<EnrollmentSetup title="Register a replacement authenticator" provisioningUri={`otpauth://totp/Auray?secret=${"A".repeat(4000)}`} totpSecret="SYNTHETICSECRET" />);
    await testing.screen.findByText(/QR code could not be displayed/);
    assert.equal(testing.screen.getByLabelText("Manual authenticator setup key").textContent, "SYNTHETICSECRET");
    assert.ok(testing.screen.getByRole("button", { name: "Copy setup key" }));
  } finally {
    console.error = originalError;
  }
});

test("missing provisioning URI still leaves manual enrollment available", () => {
  testing.render(<EnrollmentSetup title="Register an authenticator" totpSecret="SYNTHETICSECRET" />);
  assert.equal(testing.screen.queryByRole("img", { name: "Scan to add Auray to your authenticator" }), null);
  assert.equal(testing.screen.getByLabelText("Manual authenticator setup key").textContent, "SYNTHETICSECRET");
  assert.ok(testing.screen.getByRole("button", { name: "Copy setup key" }));
});

test("expired initial enrollment clears the secret and returns to sign in", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ nextStep: "enroll", provisioningUri: "otpauth://totp/Auray?secret=SYNTHETICSECRET", totpSecret: "SYNTHETICSECRET", expiresInSeconds: 0 });
  try {
    testing.render(<AdminSignIn />);
    testing.fireEvent.change(testing.screen.getByLabelText(/^Email/), { target: { value: "owner@example.test" } });
    testing.fireEvent.change(testing.screen.getByLabelText(/^Password/), { target: { value: "a long test password" } });
    testing.fireEvent.submit(testing.screen.getByRole("button", { name: "Continue" }).closest("form")!);
    await testing.screen.findByText(/Authenticator setup expired/);
    assert.ok(testing.screen.getByLabelText(/^Password/));
    assert.equal(testing.screen.queryByText("SYNTHETICSECRET"), null);
    assert.equal(testing.screen.queryByRole("img", { name: "Scan to add Auray to your authenticator" }), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
