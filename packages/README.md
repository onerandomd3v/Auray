# Shared workspace packages

Add packages only for capabilities genuinely shared across applications. Do not move NestJS business logic here.

- `brand`: shared visual assets and tokens.
- `phone-number`: country-aware parsing and E.164 normalization shared by the storefront and API. Callers must supply an explicit region when parsing national-format input; the API remains authoritative for checkout validation.
