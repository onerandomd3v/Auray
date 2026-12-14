export type PhoneRegion = Readonly<{ country: string; callingCode: string }>;
export declare function normalizePhoneNumber(value: string, defaultCountry?: string): string | null;
export declare function getPhoneRegions(): PhoneRegion[];
