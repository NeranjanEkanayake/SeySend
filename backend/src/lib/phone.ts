import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { config } from "../config.js";

/**
 * Normalizes user input to a WhatsApp ID: country code + national number, digits only.
 * `+` and `00` are international. Numbers without a country code use DEFAULT_PHONE_COUNTRY.
 */
export function normalizePhone(input: string): string | null {
  const cleaned = input.trim().replace(/[^\d+]/g, "");
  if (!cleaned) return null;
  const international = cleaned.startsWith("+") || cleaned.startsWith("00");
  const withPlus = cleaned.startsWith("00") ? `+${cleaned.slice(2)}` : cleaned;
  const parsed = international
    ? parsePhoneNumberFromString(withPlus)
    : parsePhoneNumberFromString(withPlus, config.DEFAULT_PHONE_COUNTRY as CountryCode);
  if (parsed && (parsed.isValid() || parsed.isPossible())) {
    return parsed.number.replace("+", "");
  }
  // WhatsApp already delivers some IDs libphonenumber rejects. Keep an explicit international number.
  const digits = withPlus.replace(/\D/g, "");
  if (international && digits.length >= 8 && digits.length <= 15) return digits;
  return null;
}

/**
 * Digit strings to match against Contact.phone (stored without +).
 * Covers the typed digits, a leading-zero national form, and the normalized E.164 digits.
 */
export function phoneSearchNeedles(search: string): string[] {
  const digits = search.replace(/\D/g, "");
  if (!digits) return [];
  const variants = new Set<string>();
  if (digits.length >= 3) variants.add(digits);
  const national = digits.replace(/^0+/, "");
  if (national.length >= 3 && national !== digits) variants.add(national);

  const normalized =
    normalizePhone(search) ??
    (digits.startsWith("0") ? normalizePhone(national) : null) ??
    (!digits.startsWith("0") ? normalizePhone(`+${digits}`) : null);
  if (normalized && normalized.length >= 3) variants.add(normalized);

  return [...variants];
}
