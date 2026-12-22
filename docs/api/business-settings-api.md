# Business settings API

The owner-managed business settings API provides one record for customer-facing store identity and support contacts. It does not configure email sender identity, provider credentials, marketing, or customer accounts.

## Owner contract

The admin browser uses the same-origin BFF routes below. The BFF forwards to the NestJS API and keeps the API transport credential server-side.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/settings/business` | Read the current owner record, or `data: null` until initialized. |
| `PUT` | `/api/admin/settings/business` | Create or replace the settings record using optimistic concurrency. |

The upstream API routes are `/v1/admin/settings/business`. They require the existing single-owner session and BFF transport authorization. Mutations also require the configured admin `Origin` and the session CSRF token. The API independently verifies the active owner session on every request.

`PUT` requires the complete editable record. For a valid JSON object, the BFF rejects unknown or missing properties and wrong-type values with `400` and `error.code: "BUSINESS_SETTINGS_INPUT_INVALID"`. Malformed JSON, an empty body, or a non-object JSON value returns `400` with `error.code: "REQUEST_INVALID"`. Valid string values are trimmed before API format validation:

```json
{
  "expectedVersion": null,
  "businessName": "Auray Atelier",
  "supportEmail": "support@example.test",
  "supportPhone": "+2348012345678",
  "whatsappUrl": "https://wa.me/2348012345678",
  "businessAddress": "Lagos, Nigeria",
  "lowStockThreshold": 5
}
```

`lowStockThreshold` is a global integer from 0 through 100,000 available units. Existing settings resolve to 5 after migration, and new stores default to 5. Use `expectedVersion: null` only to initialize an empty store. For later updates, send the version returned by the preceding read or update. Successful owner responses include the customer-facing fields, `lowStockThreshold`, plus `version`, `createdAt`, and `updatedAt`:

```json
{
  "data": {
    "businessName": "Auray Atelier",
    "supportEmail": "support@example.test",
    "supportPhone": "+2348012345678",
    "whatsappUrl": "https://wa.me/2348012345678",
    "businessAddress": "Lagos, Nigeria",
    "lowStockThreshold": 5,
    "version": 1,
    "createdAt": "2026-11-19T10:00:00.000Z",
    "updatedAt": "2026-11-19T10:00:00.000Z"
  }
}
```

An update with a stale version returns `409` with `error.code: "BUSINESS_SETTINGS_VERSION_CONFLICT"` and `error.currentVersion` (or `null` if the record is absent). Validation errors return `422`; class-validator failures include safe `error.fieldErrors` entries with a field path and code. Values are trimmed before validation; empty optional contacts are stored as `null`. The business name is required and limited to 200 Unicode code points. Email is limited to 320 characters and validated as an address with a domain; normalization preserves the local part's case and lowercases the domain. Phone uses E.164 format. WhatsApp accepts only HTTPS `wa.me/<international-number>` or `api.whatsapp.com/send?phone=<international-number>` links without extra query parameters. Address text is optional and limited to 500 Unicode code points. Control characters are rejected.

## Public storefront contract

`GET /v1/store-info` is unauthenticated and read-only. Before owner initialization it returns `{ "data": null }`. After initialization it exposes exactly the public contact projection:

```json
{
  "data": {
    "businessName": "Auray Atelier",
    "supportEmail": "support@example.test",
    "supportPhone": "+2348012345678",
    "whatsappUrl": "https://wa.me/2348012345678",
    "businessAddress": "Lagos, Nigeria"
  }
}
```

Responses use `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=60`. The public projection omits owner version metadata, internal admin IDs, audit details, authentication data, provider configuration, and legacy `supportHours` storage.

If a legacy database row has a blank business name, the migration preserves it without seeding a replacement. The public endpoint treats that row as uninitialized until the owner saves a valid business name; the owner read keeps the row available for correction.

The storefront maps `businessName` to `StoreInfo.storeName`, `whatsappUrl` to `StoreInfo.whatsapp`, and the same-named email and phone properties directly. `businessAddress` can be used where the storefront contract supports it. Support hours are not part of the approved API contract, so the storefront must not depend on them from this endpoint.

The support email here is only a customer-facing contact. It does not update SendByte sender identity, verify a sending domain, or alter transactional email delivery.
