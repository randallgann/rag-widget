import Folder from '../db/models/Folder';

/**
 * Validation result interface
 */
export interface ValidationResult {
  isValid: boolean;
  error?: string;
}

/**
 * Reserved names that cannot be used as collection names
 */
const RESERVED_NAMES = ['default', 'system', 'admin', 'memory', 'test'];

/**
 * Generate a URL-safe slug from a name
 * Follows Qdrant collection naming constraints:
 * - 1-255 characters
 * - Only alphanumeric, hyphens, and underscores
 *
 * @param name - The name to slugify
 * @returns URL-safe slug
 */
export function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '') // Remove special chars except space/hyphen
    .replace(/\s+/g, '-') // Spaces to hyphens
    .replace(/-+/g, '-') // Collapse multiple hyphens
    .replace(/^-|-$/g, '') // Remove leading/trailing hyphens
    .substring(0, 100); // Limit length (leaving room for prefix cc-{userId}-)
}

/**
 * Validate a collection name
 *
 * @param name - The name to validate
 * @returns Validation result with isValid boolean and optional error message
 */
export function validateCollectionName(name: string): ValidationResult {
  if (!name || name.trim().length === 0) {
    return { isValid: false, error: 'Collection name is required' };
  }

  if (name.length > 100) {
    return { isValid: false, error: 'Collection name cannot exceed 100 characters' };
  }

  if (name.length < 2) {
    return { isValid: false, error: 'Collection name must be at least 2 characters' };
  }

  // Allow letters, numbers, spaces, hyphens, underscores
  if (!/^[a-zA-Z0-9\s_-]+$/.test(name)) {
    return {
      isValid: false,
      error: 'Collection name can only contain letters, numbers, spaces, hyphens, and underscores'
    };
  }

  // Check reserved names
  if (RESERVED_NAMES.includes(name.toLowerCase())) {
    return { isValid: false, error: `"${name}" is a reserved name` };
  }

  return { isValid: true };
}

/**
 * Validate a slug (the URL-safe version of a name)
 *
 * @param slug - The slug to validate
 * @returns Validation result
 */
export function validateSlug(slug: string): ValidationResult {
  if (!slug || slug.trim().length === 0) {
    return { isValid: false, error: 'Slug is required' };
  }

  if (slug.length > 255) {
    return { isValid: false, error: 'Slug cannot exceed 255 characters' };
  }

  // Only allow alphanumeric, hyphens, and underscores (Qdrant constraints)
  if (!/^[a-z0-9_-]+$/.test(slug)) {
    return {
      isValid: false,
      error: 'Slug can only contain lowercase letters, numbers, hyphens, and underscores'
    };
  }

  // Check reserved names
  if (RESERVED_NAMES.includes(slug.toLowerCase())) {
    return { isValid: false, error: `"${slug}" is a reserved name` };
  }

  return { isValid: true };
}

/**
 * Ensure a slug is unique for a given user
 * If the slug already exists, append a counter (e.g., my-collection-2)
 *
 * @param userId - The user's ID
 * @param baseSlug - The base slug to make unique
 * @returns Promise resolving to a unique slug
 */
export async function ensureUniqueSlug(
  userId: string,
  baseSlug: string
): Promise<string> {
  let slug = baseSlug;
  let counter = 1;

  // Keep checking until we find a unique slug
  while (await Folder.findOne({ where: { userId, slug } })) {
    slug = `${baseSlug}-${counter++}`;
    // Safety check to prevent infinite loops
    if (counter > 1000) {
      throw new Error('Unable to generate unique slug after 1000 attempts');
    }
  }

  return slug;
}

/**
 * Generate a unique slug from a name for a user
 * Combines name validation, slug generation, and uniqueness check
 *
 * @param userId - The user's ID
 * @param name - The name to convert to a slug
 * @param skipValidation - If true, skip strict name validation (useful for external names like YouTube channels)
 * @returns Promise resolving to a unique, valid slug
 * @throws Error if name validation fails (when skipValidation is false)
 */
export async function generateUniqueSlug(
  userId: string,
  name: string,
  skipValidation: boolean = false
): Promise<string> {
  // Validate the name first (unless skipped for external sources)
  if (!skipValidation) {
    const validation = validateCollectionName(name);
    if (!validation.isValid) {
      throw new Error(validation.error);
    }
  }

  // Generate the base slug
  const baseSlug = generateSlug(name);

  // Handle edge case where the name results in an empty slug
  if (!baseSlug || baseSlug.length === 0) {
    throw new Error('Unable to generate slug from name - name results in empty slug');
  }

  // Validate the generated slug
  const slugValidation = validateSlug(baseSlug);
  if (!slugValidation.isValid) {
    throw new Error(`Generated slug is invalid: ${slugValidation.error}`);
  }

  // Ensure uniqueness
  return ensureUniqueSlug(userId, baseSlug);
}
