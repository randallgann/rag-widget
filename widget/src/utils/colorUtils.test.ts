import { describe, it, expect } from 'vitest';
import { hexToHsl, generateGradientEnd, generateAssistantBubbleColor } from './colorUtils';

describe('colorUtils', () => {
  describe('hexToHsl', () => {
    it('converts #007bff (blue) to approximately [211, 100, 50]', () => {
      const [h, s, l] = hexToHsl('#007bff');
      expect(h).toBeGreaterThanOrEqual(209);
      expect(h).toBeLessThanOrEqual(213);
      expect(s).toBeGreaterThanOrEqual(99);
      expect(s).toBeLessThanOrEqual(100);
      expect(l).toBeGreaterThanOrEqual(49);
      expect(l).toBeLessThanOrEqual(51);
    });

    it('converts #000000 (black) to [0, 0, 0]', () => {
      const [h, s, l] = hexToHsl('#000000');
      expect(h).toBe(0);
      expect(s).toBe(0);
      expect(l).toBe(0);
    });

    it('converts #ffffff (white) to [0, 0, 100]', () => {
      const [h, s, l] = hexToHsl('#ffffff');
      expect(h).toBe(0);
      expect(s).toBe(0);
      expect(l).toBe(100);
    });

    it('converts #ff0000 (red) to [0, 100, 50]', () => {
      const [h, s, l] = hexToHsl('#ff0000');
      expect(h).toBe(0);
      expect(s).toBe(100);
      expect(l).toBe(50);
    });

    it('converts #00ff00 (green) to [120, 100, 50]', () => {
      const [h, s, l] = hexToHsl('#00ff00');
      expect(h).toBe(120);
      expect(s).toBe(100);
      expect(l).toBe(50);
    });
  });

  describe('generateGradientEnd', () => {
    it('returns an HSL string with hue rotated ~40 degrees from #007bff', () => {
      const result = generateGradientEnd('#007bff');
      // #007bff hue is ~211, rotated by 40 = ~251
      expect(result).toMatch(/^hsl\(\d+,\s*\d+%,\s*\d+%\)$/);
      // Extract hue from result
      const hueMatch = result.match(/^hsl\((\d+)/);
      expect(hueMatch).not.toBeNull();
      const hue = parseInt(hueMatch![1], 10);
      expect(hue).toBeGreaterThanOrEqual(249);
      expect(hue).toBeLessThanOrEqual(253);
    });

    it('wraps hue past 360 degrees', () => {
      // #ff0000 has hue 0, rotated by 40 = 40
      const result = generateGradientEnd('#ff0000');
      const hueMatch = result.match(/^hsl\((\d+)/);
      expect(hueMatch).not.toBeNull();
      const hue = parseInt(hueMatch![1], 10);
      expect(hue).toBe(40);
    });
  });

  describe('generateAssistantBubbleColor', () => {
    it('returns rgba with 8% opacity for #007bff', () => {
      const result = generateAssistantBubbleColor('#007bff');
      expect(result).toBe('rgba(0, 123, 255, 0.08)');
    });

    it('returns rgba with 8% opacity for #ff0000', () => {
      const result = generateAssistantBubbleColor('#ff0000');
      expect(result).toBe('rgba(255, 0, 0, 0.08)');
    });

    it('returns rgba with 8% opacity for #000000', () => {
      const result = generateAssistantBubbleColor('#000000');
      expect(result).toBe('rgba(0, 0, 0, 0.08)');
    });
  });
});
