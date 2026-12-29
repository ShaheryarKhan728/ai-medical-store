/** Money is integer paisa. 1 PKR = 100 paisa. */
export const rupees = (pkr: number): number => Math.round(pkr * 100);
export const formatPKR = (paisa: number): string =>
  "Rs " + (paisa / 100).toLocaleString("en-PK", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
