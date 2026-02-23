interface UseRoleReturn {
  isAdmin: boolean;
}

/**
 * Derives role information from the authenticated user object.
 * Returns { isAdmin: false } when user is null or undefined (safe default for loading state).
 */
export function useRole(
  user: { role?: 'admin' | 'user' } | null | undefined
): UseRoleReturn {
  return {
    isAdmin: user?.role === 'admin'
  };
}
