import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useTheme } from './useTheme';

describe('useTheme', () => {
  it('should return "dark" when theme is "dark"', () => {
    const { result } = renderHook(() => useTheme('dark'));
    expect(result.current).toBe('dark');
  });

  it('should return "light" when theme is "light"', () => {
    const { result } = renderHook(() => useTheme('light'));
    expect(result.current).toBe('light');
  });

  it('should return undefined when theme is "auto"', () => {
    const { result } = renderHook(() => useTheme('auto'));
    expect(result.current).toBeUndefined();
  });

  it('should return undefined when no argument is passed (default is auto)', () => {
    const { result } = renderHook(() => useTheme());
    expect(result.current).toBeUndefined();
  });
});
