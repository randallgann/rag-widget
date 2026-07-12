import { Request, Response, NextFunction } from 'express';
import { Op } from 'sequelize';
import { AppError } from '../middlewares/errorHandler';
import Folder from '../../db/models/Folder';
import Channel from '../../db/models/Channel';
import Upload from '../../db/models/Upload';
import { userService } from '../../services/userService';
import { logger } from '../../config/logger';
import { validateCollectionName, generateUniqueSlug } from '../../utils/slugify';
import { refForFolder, collectionName } from '../../services/context/knowledgeContextResolver';
import sequelize from '../../config/db';

/**
 * Check if a folder with the same name already exists for a user at the same parent level
 * Case-insensitive comparison
 * @param userId - User ID
 * @param name - Folder name to check
 * @param parentId - Parent folder ID (null for root level)
 * @param excludeId - Optional folder ID to exclude (for update operations)
 * @returns True if a duplicate exists
 */
async function checkDuplicateFolderName(
  userId: string,
  name: string,
  parentId: string | null,
  excludeId?: string
): Promise<boolean> {
  const whereClause: any = {
    userId,
    parentId: parentId || null,
  };

  // Case-insensitive name comparison using LOWER()
  whereClause[Op.and] = sequelize.where(
    sequelize.fn('LOWER', sequelize.col('name')),
    name.trim().toLowerCase()
  );

  // Exclude the current folder if updating
  if (excludeId) {
    whereClause.id = { [Op.ne]: excludeId };
  }

  const existingFolder = await Folder.findOne({ where: whereClause });
  return !!existingFolder;
}

/**
 * Create a new folder
 * @route POST /api/folders
 */
export const createFolder = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { name, parentId, contentType } = req.body;

    if (!name) {
      throw new AppError('Folder name is required', 400);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Validate parent folder if provided
    if (parentId) {
      const parentFolder = await Folder.findOne({
        where: {
          id: parentId,
          userId: user.id,
        },
      });

      if (!parentFolder) {
        throw new AppError('Parent folder not found', 404);
      }
    }

    // Check for duplicate folder name at the same parent level (case-insensitive)
    const isDuplicate = await checkDuplicateFolderName(user.id, name, parentId || null);
    if (isDuplicate) {
      throw new AppError('A folder with this name already exists at this level', 400);
    }

    // Generate unique slug for the folder
    const slug = await generateUniqueSlug(user.id, name.trim());

    // Create folder
    const folder = await Folder.create({
      userId: user.id,
      name: name.trim(),
      slug,
      parentId: parentId || null,
      contentType: contentType || 'mixed',
    });

    return res.status(201).json({
      success: true,
      data: folder,
      message: 'Folder created successfully',
    });
  } catch (error) {
    logger.error('Create folder error:', error);
    next(error);
  }
};

/**
 * Get user folders
 * @route GET /api/folders
 */
export const getUserFolders = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const { parentId } = req.query;

    const where: any = { userId: user.id };
    if (parentId) {
      where.parentId = parentId;
    } else if (parentId !== 'all') {
      where.parentId = null; // Root folders only
    }

    const folders = await Folder.findAll({
      where,
      order: [['name', 'ASC']],
      include: [{
        model: Folder,
        as: 'children',
        attributes: ['id', 'name', 'contentType'],
      }],
    });

    return res.status(200).json({
      success: true,
      data: folders,
      message: 'Folders retrieved successfully',
    });
  } catch (error) {
    logger.error('Get user folders error:', error);
    next(error);
  }
};

/**
 * Get folder by ID
 * @route GET /api/folders/:id
 */
export const getFolderById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const folder = await Folder.findOne({
      where: {
        id,
        userId: user.id,
      },
      include: [
        {
          model: Folder,
          as: 'children',
          attributes: ['id', 'name', 'contentType', 'createdAt'],
        },
        {
          model: Folder,
          as: 'parent',
          attributes: ['id', 'name'],
        },
      ],
    });

    if (!folder) {
      throw new AppError('Folder not found', 404);
    }

    return res.status(200).json({
      success: true,
      data: folder,
      message: 'Folder retrieved successfully',
    });
  } catch (error) {
    logger.error('Get folder by ID error:', error);
    next(error);
  }
};

/**
 * Update folder
 * @route PUT /api/folders/:id
 */
export const updateFolder = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;
    const { name, parentId, contentType } = req.body;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Find folder
    const folder = await Folder.findOne({
      where: {
        id,
        userId: user.id,
      },
    });

    if (!folder) {
      throw new AppError('Folder not found', 404);
    }

    // Validate parent folder if changing
    if (parentId && parentId !== folder.parentId) {
      // Check if parent exists and belongs to user
      const parentFolder = await Folder.findOne({
        where: {
          id: parentId,
          userId: user.id,
        },
      });

      if (!parentFolder) {
        throw new AppError('Parent folder not found', 404);
      }

      // Prevent circular reference
      if (parentId === folder.id) {
        throw new AppError('Cannot set folder as its own parent', 400);
      }

      // TODO: Add more sophisticated circular reference checking for nested folders
    }

    // Check for duplicate folder name at the target parent level (case-insensitive)
    // Check is needed when name is changing OR when moving to a different parent
    const newName = name ? name.trim() : folder.name;
    const newParentId = parentId !== undefined ? parentId : folder.parentId;
    const nameChanging = name && name.trim().toLowerCase() !== folder.name.toLowerCase();
    const parentChanging = parentId !== undefined && parentId !== folder.parentId;

    if (nameChanging || parentChanging) {
      const isDuplicate = await checkDuplicateFolderName(user.id, newName, newParentId, folder.id);
      if (isDuplicate) {
        throw new AppError('A folder with this name already exists at this level', 400);
      }
    }

    // Update folder
    const updatedFolder = await folder.update({
      name: name ? name.trim() : folder.name,
      parentId: parentId !== undefined ? parentId : folder.parentId,
      contentType: contentType || folder.contentType,
    });

    return res.status(200).json({
      success: true,
      data: updatedFolder,
      message: 'Folder updated successfully',
    });
  } catch (error) {
    logger.error('Update folder error:', error);
    next(error);
  }
};

/**
 * Helper function to cleanup Qdrant collections for a folder
 * @param userId - User ID for the collection name
 * @param folderSlug - Folder slug for the collection name
 */
async function cleanupQdrantCollectionForFolder(userId: string, folderSlug: string): Promise<void> {
  const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';

  // KC-02: the resolver owns the naming rules (D-03). A folder's context is its slug.
  const ref = refForFolder(userId, folderSlug);
  const collections = [
    collectionName(ref, 'default'),  // Transcript/document embeddings
    collectionName(ref, 'memory')    // Chat message memory
  ];

  for (const name of collections) {
    try {
      const response = await fetch(`${qdrantUrl}/collections/${name}`, {
        method: 'DELETE',
      });

      if (response.ok) {
        logger.info(`Successfully deleted Qdrant collection: ${name}`);
      } else if (response.status === 404) {
        logger.debug(`Qdrant collection not found (already deleted or never created): ${name}`);
      } else {
        logger.warn(`Failed to delete Qdrant collection ${name}: ${response.status} ${response.statusText}`);
      }
    } catch (collectionError) {
      logger.error(`Error deleting Qdrant collection ${name}`, collectionError);
      // Continue with next collection even if one fails
    }
  }
}

/**
 * Delete folder
 * @route DELETE /api/folders/:id
 */
export const deleteFolder = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Find folder
    const folder = await Folder.findOne({
      where: {
        id,
        userId: user.id,
      },
    });

    if (!folder) {
      throw new AppError('Folder not found', 404);
    }

    // Check if folder is associated with a YouTube channel
    // YouTube channel folders should be deleted from the YouTube Channels section
    if (folder.contentType === 'youtube') {
      throw new AppError(
        'This folder is associated with a YouTube channel. Please delete the channel from the YouTube Channels section instead.',
        400
      );
    }

    // Also check if any channels reference this folder (safety check for mixed folders)
    const channelCount = await Channel.count({ where: { folderId: folder.id } });
    if (channelCount > 0) {
      throw new AppError(
        'This folder has associated YouTube channels. Please delete the channels first from the YouTube Channels section.',
        400
      );
    }

    // Check if folder has children
    const childCount = await Folder.count({
      where: {
        parentId: folder.id,
      },
    });

    if (childCount > 0) {
      throw new AppError('Cannot delete folder that contains subfolders', 400);
    }

    // Check if folder has content (uploads or videos)
    // Note: This check would need to be implemented when we have the relationships set up
    // For now, we'll allow deletion and rely on CASCADE DELETE or SET NULL

    // Step 1: Delete associated Qdrant collection(s) if folder has a slug
    if (folder.slug) {
      logger.info(`Cleaning up Qdrant collections for folder ${folder.id} (slug: ${folder.slug})`);
      try {
        await cleanupQdrantCollectionForFolder(user.id, folder.slug);
      } catch (error) {
        logger.error(`Failed to cleanup Qdrant collections for folder ${folder.id}`, error);
        // Continue with folder deletion even if Qdrant cleanup fails
      }
    }

    // Step 2: Delete folder from database
    await folder.destroy();

    return res.status(200).json({
      success: true,
      message: 'Folder deleted successfully',
    });
  } catch (error) {
    logger.error('Delete folder error:', error);
    next(error);
  }
};

/**
 * Get folder tree structure
 * @route GET /api/folders/tree
 */
export const getFolderTree = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Get all folders for the user
    const folders = await Folder.findAll({
      where: { userId: user.id },
      order: [['name', 'ASC']],
    });

    // Build tree structure
    const folderMap = new Map();
    const rootFolders: any[] = [];

    // First pass: create folder objects
    folders.forEach(folder => {
      folderMap.set(folder.id, {
        ...folder.toJSON(),
        children: [],
      });
    });

    // Second pass: build tree structure
    folders.forEach(folder => {
      const folderObj = folderMap.get(folder.id);
      if (folder.parentId) {
        const parent = folderMap.get(folder.parentId);
        if (parent) {
          parent.children.push(folderObj);
        }
      } else {
        rootFolders.push(folderObj);
      }
    });

    return res.status(200).json({
      success: true,
      data: rootFolders,
      message: 'Folder tree retrieved successfully',
    });
  } catch (error) {
    logger.error('Get folder tree error:', error);
    next(error);
  }
};

/**
 * Get user collections with item counts
 * Collections are root-level folders used as knowledge bases
 * @route GET /api/collections
 */
export const getCollections = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Get all root-level folders (collections) for the user
    const folders = await Folder.findAll({
      where: {
        userId: user.id,
        parentId: null, // Only root-level folders are collections
      },
      order: [['name', 'ASC']],
    });

    // Get item counts for each folder
    const collectionsWithCounts = await Promise.all(
      folders.map(async (folder) => {
        const [channelCount, uploadCount] = await Promise.all([
          Channel.count({ where: { folderId: folder.id } }),
          Upload.count({ where: { folderId: folder.id } }),
        ]);

        return {
          id: folder.id,
          name: folder.name,
          slug: folder.slug,
          contentType: folder.contentType,
          channelCount,
          uploadCount,
          itemCount: channelCount + uploadCount,
          createdAt: folder.createdAt,
          updatedAt: folder.updatedAt,
        };
      })
    );

    return res.status(200).json({
      success: true,
      data: {
        collections: collectionsWithCounts,
      },
      message: 'Collections retrieved successfully',
    });
  } catch (error) {
    logger.error('Get collections error:', error);
    next(error);
  }
};

/**
 * Create a new collection
 * @route POST /api/collections
 */
export const createCollection = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { name } = req.body;

    // Validate collection name
    const validation = validateCollectionName(name);
    if (!validation.isValid) {
      throw new AppError(validation.error || 'Invalid collection name', 400);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Check for duplicate collection name (case-insensitive)
    // Collections are root-level folders, so parentId is null
    const isDuplicate = await checkDuplicateFolderName(user.id, name, null);
    if (isDuplicate) {
      throw new AppError('A collection with this name already exists', 400);
    }

    // Generate unique slug for the collection
    const slug = await generateUniqueSlug(user.id, name.trim());

    // Create collection (root-level folder)
    const collection = await Folder.create({
      userId: user.id,
      name: name.trim(),
      slug,
      parentId: null, // Collections are root-level
      contentType: 'mixed', // Can contain both YouTube and uploaded content
    });

    return res.status(201).json({
      success: true,
      data: {
        id: collection.id,
        name: collection.name,
        slug: collection.slug,
        contentType: collection.contentType,
        channelCount: 0,
        uploadCount: 0,
        itemCount: 0,
        createdAt: collection.createdAt,
        updatedAt: collection.updatedAt,
      },
      message: 'Collection created successfully',
    });
  } catch (error) {
    logger.error('Create collection error:', error);
    next(error);
  }
};

/**
 * Get collection by ID with details
 * @route GET /api/collections/:id
 */
export const getCollectionById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Get the collection with its channels and uploads
    const collection = await Folder.findOne({
      where: {
        id,
        userId: user.id,
        parentId: null, // Must be a root-level folder (collection)
      },
      include: [
        {
          model: Channel,
          as: 'channels',
          attributes: ['id', 'name', 'status', 'createdAt'],
        },
        {
          model: Upload,
          as: 'uploads',
          attributes: ['id', 'title', 'originalFilename', 'processingStatus', 'createdAt'],
        },
      ],
    });

    if (!collection) {
      throw new AppError('Collection not found', 404);
    }

    const channelsData = (collection as any).channels || [];
    const uploadsData = (collection as any).uploads || [];

    return res.status(200).json({
      success: true,
      data: {
        id: collection.id,
        name: collection.name,
        slug: collection.slug,
        contentType: collection.contentType,
        channels: channelsData,
        uploads: uploadsData,
        channelCount: channelsData.length,
        uploadCount: uploadsData.length,
        itemCount: channelsData.length + uploadsData.length,
        createdAt: collection.createdAt,
        updatedAt: collection.updatedAt,
      },
      message: 'Collection retrieved successfully',
    });
  } catch (error) {
    logger.error('Get collection by ID error:', error);
    next(error);
  }
};