/**
 * Get the landing page URL based on the current environment
 * In production/Kubernetes: returns the origin (e.g., https://rag-widget.local)
 * In development: returns http://localhost:3003
 */
export const getLandingPageUrl = (): string => {
  // Check if we're in a Kubernetes/production environment
  if (window.location.hostname.includes('rag-widget.local') || 
      window.location.hostname !== 'localhost') {
    // In production/Kubernetes, the landing page is at the same origin
    return window.location.origin;
  }
  
  // In development, the landing page runs on a different port
  return 'http://localhost:3003';
};

/**
 * Handle logout and redirect to the appropriate landing page
 */
export const handleLogout = async (authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>): Promise<void> => {
  try {
    const response = await authenticatedFetch('/api/auth/logout', {
      method: 'POST'
    });
    
    if (response.ok) {
      const data = await response.json();
      
      // If the server provides an Auth0 logout URL, use it
      if (data.logoutUrl) {
        window.location.href = data.logoutUrl;
        return;
      }
    }
    
    // Fallback to local redirect if no Auth0 logout URL
    window.location.href = getLandingPageUrl();
  } catch (error) {
    console.error('Logout failed:', error);
    // Even if logout fails, redirect to landing page
    window.location.href = getLandingPageUrl();
  }
};

/**
 * The URL without a retired post-login checkout intent (`intent=checkout&plan=creator|studio`, from
 * the landing page's old plan buttons), or null when there is none to remove. Subscriptions and
 * the Creator/Studio split are gone (Issue #34 P2, R2): such a login lands on the dashboard, and no
 * checkout starts.
 */
export const withoutRetiredCheckoutIntent = (href: string): string | null => {
  const url = new URL(href);
  if (!url.searchParams.has('intent') && !url.searchParams.has('plan')) {
    return null;
  }
  url.searchParams.delete('intent');
  url.searchParams.delete('plan');
  return url.toString();
};
