export const maximumOnHand = 2_147_483_647;

export function validateOnHand(value: string): { value: number } | { error: string } {
  if (!/^\d+$/.test(value)) return { error: "Enter a non-negative whole number." };
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity > maximumOnHand) {
    return { error: `Enter a whole number from 0 to ${maximumOnHand.toLocaleString("en-US")}.` };
  }
  return { value: quantity };
}
