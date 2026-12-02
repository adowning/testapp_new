/**
 * Money display helpers.
 *
 * State and transport carry integer minor units ONLY — these functions are the
 * single place a float (or a decimal point) is ever produced, and they do it
 * at render time. Nothing here feeds a calculation back into the app.
 */

import type { Minor } from "@rgs/shared";

/** `100` → `"1.00 EUR"`. Integer string math — no float division. */
export function formatMinor(minor: Minor, currency = "EUR"): string {
  const negative = minor < 0;
  const digits = Math.abs(minor).toString().padStart(3, "0");
  const whole = digits.slice(0, digits.length - 2);
  const frac = digits.slice(digits.length - 2);
  return `${negative ? "-" : ""}${whole}.${frac} ${currency}`;
}

/** Text input → minor units. Returns null for anything that isn't whole cents. */
export function parseMinorInput(raw: string): Minor | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}
