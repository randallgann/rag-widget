import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  createFolder,
  getUserFolders,
  getFolderById,
  updateFolder,
  deleteFolder,
  getFolderTree,
  getCollections,
  createCollection,
  getCollectionById,
} from '../controllers/folderController';

const router = Router();

/**
 * @route   POST /api/folders
 * @desc    Create a new folder
 * @access  Private
 * @body    name, parentId?, contentType?
 */
router.post('/', validateAuth0Token, requireAuth, createFolder);

/**
 * @route   GET /api/folders
 * @desc    Get user's folders
 * @access  Private
 * @query   parentId (optional - get children of specific folder)
 */
router.get('/', validateAuth0Token, requireAuth, getUserFolders);

/**
 * @route   GET /api/folders/tree
 * @desc    Get complete folder tree structure
 * @access  Private
 */
router.get('/tree', validateAuth0Token, requireAuth, getFolderTree);

// Collection routes (collections are root-level folders used as knowledge bases)
// These routes must come BEFORE the /:id routes to avoid /collections being treated as an ID

/**
 * @route   GET /api/folders/collections
 * @desc    Get user's collections with item counts
 * @access  Private
 */
router.get('/collections', validateAuth0Token, requireAuth, getCollections);

/**
 * @route   POST /api/folders/collections
 * @desc    Create a new collection
 * @access  Private
 * @body    name
 */
router.post('/collections', validateAuth0Token, requireAuth, createCollection);

/**
 * @route   GET /api/folders/collections/:id
 * @desc    Get collection by ID with details
 * @access  Private
 */
router.get('/collections/:id', validateAuth0Token, requireAuth, getCollectionById);

/**
 * @route   GET /api/folders/:id
 * @desc    Get folder by ID
 * @access  Private
 */
router.get('/:id', validateAuth0Token, requireAuth, getFolderById);

/**
 * @route   PUT /api/folders/:id
 * @desc    Update a folder
 * @access  Private
 * @body    name?, parentId?, contentType?
 */
router.put('/:id', validateAuth0Token, requireAuth, updateFolder);

/**
 * @route   DELETE /api/folders/:id
 * @desc    Delete a folder
 * @access  Private
 */
router.delete('/:id', validateAuth0Token, requireAuth, deleteFolder);

export default router;
