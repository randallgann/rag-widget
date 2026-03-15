/**
 * Color utility functions for the RAG Chat Widget.
 *
 * Used to compute derived colors (gradient end, assistant bubble tint)
 * from the developer-supplied primary color.
 */

/**
 * Convert a hex color string to HSL values.
 * @param hex - 7-character hex color (e.g., '#007bff')
 * @returns Tuple of [hue (0-360), saturation (0-100), lightness (0-100)]
 */
export function hexToHsl(hex: string): [number, number, number] {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        break;
      case g:
        h = ((b - r) / d + 2) / 6;
        break;
      case b:
        h = ((r - g) / d + 4) / 6;
        break;
    }
  }

  return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
}

/**
 * Generate a gradient end color by rotating the hue of the primary color
 * by 40 degrees.
 * @param primaryHex - Primary color as hex string (e.g., '#007bff')
 * @returns HSL color string (e.g., 'hsl(251, 100%, 50%)')
 */
export function generateGradientEnd(primaryHex: string): string {
  const [h, s, l] = hexToHsl(primaryHex);
  const rotatedHue = (h + 40) % 360;
  return `hsl(${rotatedHue}, ${s}%, ${l}%)`;
}

/**
 * Generate a light tint of the primary color for assistant message bubbles.
 * Returns an rgba() value at 8% opacity.
 * @param primaryHex - Primary color as hex string (e.g., '#007bff')
 * @returns RGBA color string (e.g., 'rgba(0, 123, 255, 0.08)')
 */
export function generateAssistantBubbleColor(primaryHex: string): string {
  const r = parseInt(primaryHex.slice(1, 3), 16);
  const g = parseInt(primaryHex.slice(3, 5), 16);
  const b = parseInt(primaryHex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, 0.08)`;
}
