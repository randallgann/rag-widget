interface UseSurfaceReturn {
  surface: 'creator' | 'studio';
  isCreator: boolean;
  isStudio: boolean;
}

/**
 * Derives product surface information from the authenticated user object.
 * Returns { surface: 'studio', isCreator: false, isStudio: true } when user is
 * null or undefined — safe default for loading state. Matches the DB column default
 * so a still-loading user is never unexpectedly placed on the Creator tier.
 */
export function useSurface(
  user: { productSurface?: 'creator' | 'studio' } | null | undefined
): UseSurfaceReturn {
  const surface = user?.productSurface ?? 'studio';
  return {
    surface,
    isCreator: surface === 'creator',
    isStudio: surface === 'studio',
  };
}
