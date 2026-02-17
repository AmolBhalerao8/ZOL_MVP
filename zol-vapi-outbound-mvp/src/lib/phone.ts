import { PhoneNumberUtil, PhoneNumberFormat } from 'google-libphonenumber';
import { createLogger } from './logger.js';

const logger = createLogger('phone');
const phoneUtil = PhoneNumberUtil.getInstance();

/**
 * Phone number normalization using libphonenumber.
 * Converts various phone formats to E.164 standard (+1XXXXXXXXXX).
 * 
 * Examples:
 * - "(555) 123-4567" -> "+15551234567"
 * - "555-123-4567" -> "+15551234567"
 * - "5551234567" -> "+15551234567"
 * - "+1 555 123 4567" -> "+15551234567"
 */

export interface PhoneValidationResult {
  isValid: boolean;
  e164: string | null;
  original: string;
  error?: string;
}

/**
 * Normalize a phone number to E.164 format
 * @param phone - Raw phone number in any format
 * @param defaultRegion - Default region code (default: 'US')
 * @returns Validation result with E.164 format if valid
 */
export function normalizePhone(phone: string, defaultRegion = 'US'): PhoneValidationResult {
  const original = phone.trim();
  
  if (!original) {
    return {
      isValid: false,
      e164: null,
      original,
      error: 'Phone number is empty',
    };
  }

  try {
    const parsed = phoneUtil.parse(original, defaultRegion);
    
    if (!phoneUtil.isValidNumber(parsed)) {
      logger.debug({ phone: original }, 'Invalid phone number');
      return {
        isValid: false,
        e164: null,
        original,
        error: 'Invalid phone number',
      };
    }

    const e164 = phoneUtil.format(parsed, PhoneNumberFormat.E164);
    
    logger.debug({ original, e164 }, 'Phone normalized');
    
    return {
      isValid: true,
      e164,
      original,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.debug({ phone: original, error: message }, 'Phone parsing failed');
    
    return {
      isValid: false,
      e164: null,
      original,
      error: message,
    };
  }
}

/**
 * Batch normalize multiple phone numbers
 * @param phones - Array of raw phone numbers
 * @param defaultRegion - Default region code
 * @returns Array of validation results
 */
export function normalizePhones(phones: string[], defaultRegion = 'US'): PhoneValidationResult[] {
  return phones.map((phone) => normalizePhone(phone, defaultRegion));
}

/**
 * Check if a phone number is valid without normalizing
 */
export function isValidPhone(phone: string, defaultRegion = 'US'): boolean {
  return normalizePhone(phone, defaultRegion).isValid;
}
