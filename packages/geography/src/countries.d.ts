export type Country = Readonly<{ code: string; alpha3: string; numeric: string; name: string }>;
export const countries: readonly Country[];
export function getCountry(code: string): Country | undefined;
export function normalizeCountryCode(value: string): string | undefined;
export function countryName(value: string): string;
export function isAssignedCountryCode(value: string): boolean;
