/**
 * Money helpers. Integer minor units everywhere — no float ever touches an
 * amount that will be posted to a ledger.
 *
 * `parseDecimalToMinor` is the single decimal→minor boundary: it takes the
 * provider wire value (number or string) and returns whole minor units using
 * integer math only (string-split based, never `Math.round(x * 100)`).
 */

/** Whole minor units (cents). Integer by contract. */
export type Minor = number;

/** Thrown when a value is not a valid integer minor-unit amount. */
export class MoneyError extends Error {
  readonly code = "ERR_INVALID_AMOUNT";
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

/** Asserts `value` is a non-negative safe integer amount of minor units. */
export function minorUnit(value: number, label = "amount"): Minor {
  if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must be an integer number of minor units, got ${String(value)}`);
  }
  if (value < 0) {
    throw new MoneyError(`${label} must be non-negative, got ${String(value)}`);
  }
  return value;
}

const DECIMAL = /^-?\d+(?:\.\d+)?$/;

/**
 * Decimal string/number → minor units via integer-safe string math.
 * `exponent` is the minor-unit exponent (2 for cents).
 *
 * Rejects float input that would need rounding beyond `exponent` digits:
 * a provider sending "1.005" with exponent 2 is a contract violation, not a
 * rounding puzzle — fail closed instead of inventing money.
 */
export function parseDecimalToMinor(raw: number | string, exponent = 2): Minor {
  const text = typeof raw === "number" ? String(raw) : raw.trim();
  if (text === "" || !DECIMAL.test(text) && !(typeof raw === "number" && Number.isFinite(raw))) {
    throw new MoneyError(`parseDecimalToMinor: not a finite decimal: ${JSON.stringify(raw)}`);
  }
  const normalized = typeof raw === "number" ? trimExponential(text) : text;
  const negative = normalized.startsWith("-");
  const unsigned = negative ? normalized.slice(1) : normalized;
  const dot = unsigned.indexOf(".");
  const whole = dot === -1 ? unsigned : unsigned.slice(0, dot);
  const frac = dot === -1 ? "" : unsigned.slice(dot + 1);

  if (frac.length > exponent) {
    const dropped = frac.slice(exponent);
    if (/[1-9]/.test(dropped)) {
      throw new MoneyError(
        `parseDecimalToMinor: ${JSON.stringify(raw)} has more than ${exponent} decimal digits`,
      );
    }
  }
  const padded = frac.padEnd(exponent, "0").slice(0, exponent);
  const digits = `${whole}${padded}`;
  if (!/^\d+$/.test(digits)) {
    throw new MoneyError(`parseDecimalToMinor: not a finite decimal: ${JSON.stringify(raw)}`);
  }
  const minor = Number(digits);
  if (!Number.isSafeInteger(minor)) {
    throw new MoneyError(`parseDecimalToMinor: out of safe range: ${JSON.stringify(raw)}`);
  }
  return negative ? -minor : minor;
}

/** Minor units → provider-facing decimal string (e.g. `100` → `"100.00"`). */
export function minorToDecimal(minor: Minor, exponent = 2): string {
  const negative = minor < 0;
  const digits = Math.abs(minor).toString().padStart(exponent + 1, "0");
  const whole = digits.slice(0, digits.length - exponent);
  const frac = digits.slice(digits.length - exponent);
  return `${negative ? "-" : ""}${whole}${exponent > 0 ? `.${frac}` : ""}`;
}

/** Display formatting only — never a source of truth for an amount. */
export function formatMinor(minor: Minor, locale = "en-US", currency = "EUR"): string {
  return (minor / 100).toLocaleString(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Node's String(1e21) yields "1e+21"; normalize that back to plain digits. */
function trimExponential(text: string): string {
  if (!text.includes("e") && !text.includes("E")) return text;
  const [mantissa, expPart] = text.split(/[eE]/);
  const exp = Number(expPart ?? "0");
  const negative = (mantissa ?? "").startsWith("-");
  const unsigned = negative ? (mantissa ?? "").slice(1) : (mantissa ?? "");
  const dot = unsigned.indexOf(".");
  const digits = dot === -1 ? unsigned : unsigned.slice(0, dot) + unsigned.slice(dot + 1);
  const pointPos = (dot === -1 ? unsigned.length : dot) + exp;
  if (pointPos <= 0) return `${negative ? "-" : ""}0.${"0".repeat(-pointPos)}${digits}`;
  if (pointPos >= digits.length) {
    return `${negative ? "-" : ""}${digits}${"0".repeat(pointPos - digits.length)}`;
  }
  return `${negative ? "-" : ""}${digits.slice(0, pointPos)}.${digits.slice(pointPos)}`;
}
