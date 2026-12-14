const { getCountries, getCountryCallingCode, parsePhoneNumberFromString } = require("libphonenumber-js/min");

const COUNTRY_CODES = new Set(getCountries());

/** Parse a phone number with explicit region context for national-format input. */
exports.normalizePhoneNumber = function normalizePhoneNumber(value, defaultCountry) {
  if (typeof value !== "string") return null;
  const compact = value.trim().replace(/[\s().-]/g, "");
  if (!compact || /[^+\d]/.test(compact) || (compact.match(/\+/g)?.length ?? 0) > 1 || (compact.includes("+") && !compact.startsWith("+"))) return null;
  if (defaultCountry && !COUNTRY_CODES.has(defaultCountry)) return null;
  const legacyNigeriaInternational = !defaultCountry && /^234\d{10}$/.test(compact);
  const international = compact.startsWith("00") ? `+${compact.slice(2)}` : legacyNigeriaInternational ? `+${compact}` : compact;
  if (!international.startsWith("+") && (!defaultCountry || !COUNTRY_CODES.has(defaultCountry))) return null;
  try {
    const parsed = international.startsWith("+")
      ? parsePhoneNumberFromString(international)
      : parsePhoneNumberFromString(international, defaultCountry);
    return parsed?.isValid() ? parsed.number : null;
  } catch {
    return null;
  }
};

/** Country regions are used to make national-format parsing context visible and explicit. */
exports.getPhoneRegions = function getPhoneRegions() {
  return getCountries().map((country) => ({ country, callingCode: getCountryCallingCode(country) }));
};
