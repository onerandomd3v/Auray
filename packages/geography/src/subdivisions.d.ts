export type Subdivision = Readonly<{ code: string; name: string; parent: string; countryCode: string }>;
export function getSubdivisions(country: string): readonly Subdivision[];
export function normalizeSubdivision(country: string, value: string): Subdivision | undefined;
export function normalizeSubdivisionName(country: string, value: string): string | undefined;
export function hasSubdivisions(country: string): boolean;
