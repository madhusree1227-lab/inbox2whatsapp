export interface PhoneValidationResult {
  valid: boolean;
  normalized: string;
  formatted: string;
  error: string | null;
}

/**
 * Normalizes a WhatsApp recipient phone number to digits-only international format
 * (without leading '+'). Blank input means "Message Yourself" (self-chat).
 */
export function normalizeRecipientPhone(raw: string | null | undefined): string {
  return String(raw || '').replace(/\D/g, '');
}

/**
 * Validates a WhatsApp recipient phone number.
 * Blank string is valid (routes alerts to the user's own WhatsApp self-chat).
 * Non-blank numbers must contain 7 to 15 digits (E.164 digit range).
 */
export function validateRecipientPhone(raw: string | null | undefined): PhoneValidationResult {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return {
      valid: true,
      normalized: '',
      formatted: 'Self-chat (Message Yourself)',
      error: null,
    };
  }

  // Allow common phone characters: digits, spaces, '+', '-', '(', ')', '.'
  if (/[^0-9+\-().\s]/.test(trimmed)) {
    return {
      valid: false,
      normalized: '',
      formatted: trimmed,
      error: 'Phone number can only include digits, +, spaces, dashes, or parentheses.',
    };
  }

  const normalized = normalizeRecipientPhone(trimmed);
  if (normalized.length < 7 || normalized.length > 15) {
    return {
      valid: false,
      normalized,
      formatted: trimmed,
      error: 'Enter 7 to 15 digits including country code (e.g. +14155552671), or leave blank for self-chat.',
    };
  }

  return {
    valid: true,
    normalized,
    formatted: `+${normalized}`,
    error: null,
  };
}

/**
 * Validates a primary WhatsApp phone number used for pairing-code linking.
 * Unlike recipient self-chat numbers, a country-coded phone number is mandatory.
 * Returns normalized digits-only string required by whatsapp-web.js requestPairingCode().
 */
export function validatePairingPhone(raw: string | null | undefined): PhoneValidationResult {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      normalized: '',
      formatted: '',
      error: 'Enter the primary WhatsApp phone number including country code (e.g. +14155552671).',
    };
  }
  if (/[^0-9+\-().\s]/.test(trimmed)) {
    return {
      valid: false,
      normalized: '',
      formatted: trimmed,
      error: 'Phone number can only include digits, +, spaces, dashes, or parentheses.',
    };
  }
  const normalized = normalizeRecipientPhone(trimmed);
  if (normalized.length < 7 || normalized.length > 15) {
    return {
      valid: false,
      normalized,
      formatted: trimmed,
      error: 'Enter 7 to 15 digits including country code (e.g. +14155552671).',
    };
  }
  return {
    valid: true,
    normalized,
    formatted: `+${normalized}`,
    error: null,
  };
}

export function maskPairingPhone(rawDigits: string | null | undefined): string {
  const digits = normalizeRecipientPhone(rawDigits);
  if (digits.length < 5) return '****';
  const last4 = digits.slice(-4);
  return `+${'*'.repeat(Math.max(3, digits.length - 4))}${last4}`;
}

/**
 * Formats an 8-character pairing code as XXXX-XXXX for display.
 * Raw copy value should remain the normalized 8-character code.
 */
export function formatPairingCode(code: string | null | undefined): string {
  const clean = String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

