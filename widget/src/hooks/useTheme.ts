import { useMemo } from 'react';

type ThemeProp = 'auto' | 'dark' | 'light';

export function useTheme(theme: ThemeProp = 'auto'): string | undefined {
  return useMemo(() => {
    if (theme === 'dark') return 'dark';
    if (theme === 'light') return 'light';
    return undefined;
  }, [theme]);
}
