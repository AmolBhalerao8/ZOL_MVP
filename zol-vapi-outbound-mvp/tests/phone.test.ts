import { describe, it, expect } from 'vitest';
import { normalizePhone, isValidPhone, normalizePhones } from '../src/lib/phone.js';

/**
 * Unit tests for phone number normalization using libphonenumber
 */

describe('Phone Normalization', () => {
  describe('normalizePhone', () => {
    it('should normalize US phone with parentheses', () => {
      const result = normalizePhone('(555) 123-4567');
      expect(result.isValid).toBe(true);
      expect(result.e164).toBe('+15551234567');
    });

    it('should normalize US phone with dashes', () => {
      const result = normalizePhone('555-123-4567');
      expect(result.isValid).toBe(true);
      expect(result.e164).toBe('+15551234567');
    });

    it('should normalize US phone with spaces', () => {
      const result = normalizePhone('555 123 4567');
      expect(result.isValid).toBe(true);
      expect(result.e164).toBe('+15551234567');
    });

    it('should normalize US phone without formatting', () => {
      const result = normalizePhone('5551234567');
      expect(result.isValid).toBe(true);
      expect(result.e164).toBe('+15551234567');
    });

    it('should normalize phone already in E.164 format', () => {
      const result = normalizePhone('+15551234567');
      expect(result.isValid).toBe(true);
      expect(result.e164).toBe('+15551234567');
    });

    it('should normalize phone with country code', () => {
      const result = normalizePhone('+1 555 123 4567');
      expect(result.isValid).toBe(true);
      expect(result.e164).toBe('+15551234567');
    });

    it('should normalize phone with 1 prefix', () => {
      const result = normalizePhone('1-555-123-4567');
      expect(result.isValid).toBe(true);
      expect(result.e164).toBe('+15551234567');
    });

    it('should reject invalid phone number', () => {
      const result = normalizePhone('123');
      expect(result.isValid).toBe(false);
      expect(result.e164).toBeNull();
      expect(result.error).toBeDefined();
    });

    it('should reject empty phone number', () => {
      const result = normalizePhone('');
      expect(result.isValid).toBe(false);
      expect(result.e164).toBeNull();
      expect(result.error).toBe('Phone number is empty');
    });

    it('should reject phone with letters', () => {
      const result = normalizePhone('555-ABC-1234');
      expect(result.isValid).toBe(false);
      expect(result.e164).toBeNull();
    });

    it('should preserve original phone in result', () => {
      const original = '(555) 123-4567';
      const result = normalizePhone(original);
      expect(result.original).toBe(original);
    });

    it('should trim whitespace', () => {
      const result = normalizePhone('  555-123-4567  ');
      expect(result.isValid).toBe(true);
      expect(result.e164).toBe('+15551234567');
    });
  });

  describe('isValidPhone', () => {
    it('should return true for valid phone', () => {
      expect(isValidPhone('555-123-4567')).toBe(true);
    });

    it('should return false for invalid phone', () => {
      expect(isValidPhone('123')).toBe(false);
    });

    it('should return false for empty phone', () => {
      expect(isValidPhone('')).toBe(false);
    });
  });

  describe('normalizePhones', () => {
    it('should normalize array of phones', () => {
      const phones = ['555-123-4567', '(555) 987-6543', 'invalid'];
      const results = normalizePhones(phones);

      expect(results).toHaveLength(3);
      expect(results[0]?.isValid).toBe(true);
      expect(results[0]?.e164).toBe('+15551234567');
      expect(results[1]?.isValid).toBe(true);
      expect(results[1]?.e164).toBe('+15559876543');
      expect(results[2]?.isValid).toBe(false);
    });

    it('should handle empty array', () => {
      const results = normalizePhones([]);
      expect(results).toHaveLength(0);
    });
  });
});
