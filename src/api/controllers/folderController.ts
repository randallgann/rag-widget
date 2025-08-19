import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import Folder from '../../db/models/Folder';
import { userService } from '../../services/userService';
import { logger } from '../../config/logger';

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

    // Create folder
    const folder = await Folder.create({
      userId: user.id,
      name: name.trim(),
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

    // Delete folder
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