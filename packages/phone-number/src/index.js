const { getCountries, getCountryCallingCode, parsePhoneNumberFromString } = require("libphonenumber-js/min");

const COUNTRY_CODES = new Set(getCountries());

/** Parse a phone number with explicit region context for national-format input. */
exports.normalizePhoneNumber = function normalizePhoneNumber(value, defaultCountry) {
  if (typeof value !== "string") return null;
  const compact = value.trim().replace(/[\s().-]/g, "");
  if (!compact || /[^+\d]/.test(compact) || (compact.match(/\+/g)?.length ?? 0) > 1 || (compact.includes("+") && !compact.startsWith("+"))) return null;
  if (defaultCountry && !COUNTRY_CODES.has(defaultCountry)) return null;
  const legacyNigeriaInternational = !defaultCountry && /^234\d{10}$/.test(compact);
  // Give region-aware parsing the original international dialling prefix first:
  // `00` is a dial-out prefix in the selected region, not part of a global number.
  const international = legacyNigeriaInternational ? `+${compact}` : compact;
  if (!international.startsWith("+") && !defaultCountry && !international.startsWith("00")) return null;
  try {
    let parsed = international.startsWith("+")
      ? parsePhoneNumberFromString(international)
      : defaultCountry
        ? parsePhoneNumberFromString(international, defaultCountry)
        : international.startsWith("00")
          ? parsePhoneNumberFromString("+" + international.slice(2))
          : undefined;
    // Some previously supported callers send 00 as their international prefix
    // even where the selected region uses a longer prefix (for example NG uses 009).
    if (!parsed?.isValid() && defaultCountry && international.startsWith("00"))
      parsed = parsePhoneNumberFromString("+" + international.slice(2));
    return parsed?.isValid() ? parsed.number : null;
  } catch {
    return null;
  }
};

/** Country regions are used to make national-format parsing context visible and explicit. */
exports.getPhoneRegions = function getPhoneRegions() {
  return getCountries().map((country) => ({ country, callingCode: getCountryCallingCode(country) }));
};
