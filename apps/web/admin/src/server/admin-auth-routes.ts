import {
  adminError,
  adminJson,
  appendAdminCookies,
  apiPayloadData,
  callAdminApi,
  clearAdminCookies,
  isAdminApiResult,
  onlyKeys,
  readJsonObject,
  refreshAdminSessionCookies,
  type AdminBffDependencies,
} from "./admin-bff";

function dataRecord(payload: unknown): Record<string, unknown> | null {
  const value = apiPayloadData(payload);
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function opaqueToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export async function loginRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 2048);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["email", "password"]) || typeof parsed.email !== "string" || parsed.email.length > 320 ||
      typeof parsed.password !== "string" || parsed.password.length < 8 || parsed.password.length > 256)
    return adminError(400, "LOGIN_INPUT_INVALID", "Enter a valid email and password.");
  const result = await callAdminApi(request, "/v1/admin/auth/login", "POST", "none", { email: parsed.email, password: parsed.password }, dependencies);
  if (!isAdminApiResult(result)) return result;
  if (result.status < 200 || result.status >= 300) return adminJson(result.payload, result.status);
  const data = dataRecord(result.payload);
  if (!data || !opaqueToken(data.challengeToken) || !opaqueToken(data.challengeCsrfToken) ||
      !["enroll", "verify", "recovery"].includes(String(data.nextStep)))
    return adminError(502, "OWNER_RESPONSE_INVALID", "The sign-in response could not be verified.");
  const safe = {
    nextStep: data.nextStep,
    expiresInSeconds: data.expiresInSeconds,
    ...(typeof data.provisioningUri === "string" ? { provisioningUri: data.provisioningUri } : {}),
    ...(typeof data.totpSecret === "string" ? { totpSecret: data.totpSecret } : {}),
  };
  return appendAdminCookies(adminJson(safe), [
    { name: "challenge", value: data.challengeToken, maxAge: 300 },
    { name: "csrf", value: data.challengeCsrfToken, maxAge: 300 },
    { name: "session", value: null },
    { name: "recovery", value: null },
  ]);
}

async function finishOwnerAuthentication(
  result: Exclude<Awaited<ReturnType<typeof callAdminApi>>, Response>,
): Promise<Response> {
  if (result.status < 200 || result.status >= 300) return adminJson(result.payload, result.status);
  const data = dataRecord(result.payload);
  if (!data || !opaqueToken(data.sessionToken) || !opaqueToken(data.csrfToken) ||
      !Number.isSafeInteger(data.idleTimeoutSeconds) || Number(data.idleTimeoutSeconds) < 1 || Number(data.idleTimeoutSeconds) > 86_400)
    return adminError(502, "OWNER_RESPONSE_INVALID", "The sign-in response could not be verified.");
  const recoveryCodes = Array.isArray(data.recoveryCodes) && data.recoveryCodes.every((value) => typeof value === "string") ? data.recoveryCodes : undefined;
  return appendAdminCookies(adminJson({
    ...(recoveryCodes ? { recoveryCodes } : {}),
    idleTimeoutSeconds: data.idleTimeoutSeconds,
  }), [
    { name: "session", value: data.sessionToken, maxAge: data.idleTimeoutSeconds as number },
    { name: "challenge", value: null },
    { name: "recovery", value: null },
    { name: "csrf", value: data.csrfToken },
  ]);
}

export async function verifyMfaRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 1024);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["code"]) || typeof parsed.code !== "string" || !/^\d{6}$/.test(parsed.code))
    return adminError(400, "MFA_CODE_INVALID", "Enter the six-digit code from your authenticator.");
  const result = await callAdminApi(request, "/v1/admin/auth/mfa/verify", "POST", "challenge", { code: parsed.code }, dependencies);
  if (!isAdminApiResult(result)) return result.status === 401 ? clearAdminCookies(result) : result;
  if (result.status === 401) return clearAdminCookies(adminJson(result.payload, result.status));
  return finishOwnerAuthentication(result);
}

export async function recoverMfaRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 1024);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["recoveryCode"]) || typeof parsed.recoveryCode !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(parsed.recoveryCode))
    return adminError(400, "RECOVERY_CODE_INVALID", "Enter an unused recovery code.");
  const result = await callAdminApi(request, "/v1/admin/auth/mfa/recovery", "POST", "challenge", { recoveryCode: parsed.recoveryCode }, dependencies);
  if (!isAdminApiResult(result)) return result.status === 401 ? clearAdminCookies(result) : result;
  if (result.status < 200 || result.status >= 300) {
    return result.status === 401 ? clearAdminCookies(adminJson(result.payload, result.status)) : adminJson(result.payload, result.status);
  }
  const data = dataRecord(result.payload);
  if (!data || !opaqueToken(data.recoveryGrantToken) || !opaqueToken(data.recoveryGrantCsrfToken))
    return adminError(502, "OWNER_RESPONSE_INVALID", "The recovery response could not be verified.");
  return appendAdminCookies(adminJson({ nextStep: data.nextStep, expiresInSeconds: data.expiresInSeconds }), [
    { name: "challenge", value: null },
    { name: "recovery", value: data.recoveryGrantToken, maxAge: typeof data.expiresInSeconds === "number" ? data.expiresInSeconds : 900 },
    { name: "csrf", value: data.recoveryGrantCsrfToken, maxAge: typeof data.expiresInSeconds === "number" ? data.expiresInSeconds : 900 },
    { name: "session", value: null },
  ]);
}

export async function recoveryEnrollmentRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.body !== null) return adminError(400, "REQUEST_INVALID");
  const result = await callAdminApi(request, "/v1/admin/auth/mfa/recovery-enrollment", "POST", "recovery", {}, dependencies);
  if (!isAdminApiResult(result)) return result.status === 401 ? clearAdminCookies(result) : result;
  if (result.status === 401) return clearAdminCookies(adminJson(result.payload, result.status));
  return adminJson(result.payload, result.status);
}

export async function confirmRecoveryEnrollmentRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 2048);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["code", "password"]) || typeof parsed.code !== "string" || !/^\d{6}$/.test(parsed.code) ||
      (parsed.password !== undefined && (typeof parsed.password !== "string" || parsed.password.length < 8 || parsed.password.length > 256)))
    return adminError(400, "RECOVERY_ENROLLMENT_INVALID", "Review the authenticator code and password.");
  const body: Record<string, unknown> = { code: parsed.code };
  if (parsed.password !== undefined) body.password = parsed.password;
  const result = await callAdminApi(request, "/v1/admin/auth/mfa/recovery-enrollment/confirm", "POST", "recovery", body, dependencies);
  if (!isAdminApiResult(result)) return result.status === 401 ? clearAdminCookies(result) : result;
  if (result.status === 401) return clearAdminCookies(adminJson(result.payload, result.status));
  return finishOwnerAuthentication(result);
}

export async function rotateRecoveryCodesRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 1024);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["code"]) || typeof parsed.code !== "string" || !/^\d{6}$/.test(parsed.code))
    return adminError(400, "MFA_CODE_INVALID", "Enter the six-digit code from your authenticator.");
  const result = await callAdminApi(request, "/v1/admin/auth/mfa/recovery-codes/rotate", "POST", "session", { code: parsed.code }, dependencies);
  if (!isAdminApiResult(result)) return result;
  if (result.status === 401) return clearAdminCookies(adminJson(result.payload, result.status));
  const data = dataRecord(result.payload);
  return refreshAdminSessionCookies(adminJson(data && Array.isArray(data.recoveryCodes) ? { recoveryCodes: data.recoveryCodes } : result.payload, result.status), request, result.status);
}

export async function requestPasswordResetRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 1024);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["email"]) || typeof parsed.email !== "string" || parsed.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsed.email))
    return adminError(400, "EMAIL_INVALID", "Enter a valid email address.");
  const result = await callAdminApi(request, "/v1/admin/auth/password/forgot", "POST", "none", { email: parsed.email }, dependencies);
  return isAdminApiResult(result) ? adminJson({ accepted: true }, result.status) : result;
}

export async function completePasswordResetRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 2048);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["token", "proofType", "proof", "password"]) || !opaqueToken(parsed.token) ||
      !["totp", "recovery_code"].includes(String(parsed.proofType)) || typeof parsed.proof !== "string" ||
      (parsed.proofType === "totp" ? !/^\d{6}$/.test(parsed.proof) : !/^[A-Za-z0-9_-]{22}$/.test(parsed.proof)) ||
      typeof parsed.password !== "string" || parsed.password.length < 8 || parsed.password.length > 256)
    return adminError(400, "PASSWORD_RESET_INPUT_INVALID", "Review your password and authenticator or recovery code.");
  const result = await callAdminApi(request, "/v1/admin/auth/password/reset", "POST", "none", parsed, dependencies);
  if (!isAdminApiResult(result)) return result;
  const response = result.status >= 200 && result.status < 300 ? adminJson({ ok: true }, result.status) : adminJson(result.payload, result.status);
  return result.status >= 200 && result.status < 300 ? clearAdminCookies(response) : response;
}

export async function changePasswordRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 2048);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["currentPassword", "code", "newPassword"]) ||
      typeof parsed.currentPassword !== "string" || parsed.currentPassword.length < 8 || parsed.currentPassword.length > 256 ||
      typeof parsed.code !== "string" || !/^\d{6}$/.test(parsed.code) ||
      typeof parsed.newPassword !== "string" || parsed.newPassword.length < 8 || parsed.newPassword.length > 256)
    return adminError(400, "PASSWORD_CHANGE_INPUT_INVALID", "Review your current password, authenticator code and new password.");
  const result = await callAdminApi(request, "/v1/admin/auth/password/change", "POST", "session", parsed, dependencies);
  if (!isAdminApiResult(result)) return result;
  if (result.status === 401) return clearAdminCookies(adminJson(result.payload, result.status));
  return finishOwnerAuthentication(result);
}

export async function requestEmailChangeRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 2048);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["email", "currentPassword", "code"]) || typeof parsed.email !== "string" || parsed.email.length > 320 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsed.email) || typeof parsed.currentPassword !== "string" ||
      parsed.currentPassword.length < 8 || parsed.currentPassword.length > 256 || typeof parsed.code !== "string" || !/^\d{6}$/.test(parsed.code))
    return adminError(400, "EMAIL_CHANGE_INPUT_INVALID", "Review the email address, current password and authenticator code.");
  const result = await callAdminApi(request, "/v1/admin/auth/email/change", "POST", "session", parsed, dependencies);
  if (!isAdminApiResult(result)) return result;
  if (result.status === 401) return clearAdminCookies(adminJson(result.payload, result.status));
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

export async function verifyEmailChangeRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const parsed = await readJsonObject(request, 1024);
  if (parsed instanceof Response) return parsed;
  if (!onlyKeys(parsed, ["token"]) || !opaqueToken(parsed.token)) return adminError(400, "EMAIL_VERIFICATION_TOKEN_INVALID", "This verification link is invalid or expired.");
  const result = await callAdminApi(request, "/v1/admin/auth/email/verify", "POST", "none", parsed, dependencies);
  if (!isAdminApiResult(result)) return result;
  const response = adminJson(result.payload, result.status);
  return result.status >= 200 && result.status < 300 || result.status === 401 ? clearAdminCookies(response) : response;
}

export async function sessionRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method !== "GET") return adminError(405, "METHOD_NOT_ALLOWED");
  const result = await callAdminApi(request, "/v1/admin/auth/session", "GET", "session", undefined, dependencies);
  if (!isAdminApiResult(result)) return result;
  if (result.status === 401) return clearAdminCookies(adminJson(result.payload, result.status));
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

export async function logoutRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const result = await callAdminApi(request, "/v1/admin/auth/logout", "POST", "session", {}, dependencies);
  if (!isAdminApiResult(result)) return result;
  const response = adminJson(result.payload, result.status);
  return result.status >= 200 && result.status < 300 || result.status === 401 ? clearAdminCookies(response) : response;
}
