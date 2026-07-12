import { Request, Response, NextFunction } from 'express';
import { Op } from 'sequelize';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';
import ApiKey from '../../db/models/ApiKey';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';
import { widgetService, CreateWidgetCentricDto } from '../../services/widget/widgetService';
import { kernelService } from '../../services/kernel/kernelService';
import {
  resolveForChannel,
  ensureKnowledgeContext,
} from '../../services/context/knowledgeContextResolver';
import sequelize from '../../config/db';

/**
 * Get all widgets for the authenticated user
 */
export const getWidgets = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    // Get user from database using Auth0 ID
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const userId = user.id;

    // Get all channels for this user
    const channels = await Channel.findAll({
      where: { userId },
      attributes: ['id']
    });

    const channelIds = channels.map(c => c.id);

    // Get the widgets this user OWNS.
    // KC-20/F-04: standalone widgets (channel_id IS NULL) are owned via user_id. The channelId arm is
    // kept for legacy widgets whose user_id is NULL.
    //
    // 🔴 THE LIST BUG, and it failed by a DIFFERENT mechanism from the dashboard's: there was no
    // short-circuit here at all — `channelIds` was passed straight to Sequelize, and an EMPTY array
    // renders `IN (NULL)`, which matches nothing. A user who owned only standalone widgets saw an
    // EMPTY /widgets page. Inside the OR that same empty array is harmless (the user_id arm carries it).
    //
    // A standalone widget's `channel` include comes back null — correct; the /widgets page tolerates it.
    const widgets = await Widget.findAll({
      where: { [Op.or]: [{ userId }, { channelId: channelIds }] },
      include: [
        {
          model: Channel,
          as: 'channel',
          attributes: ['id', 'name']
        }
      ],
      order: [['createdAt', 'DESC']]
    });

    res.status(200).json({
      status: 'success',
      data: { widgets }
    });
  } catch (error: any) {
    logger.error('Error fetching widgets:', error);
    next(error);
  }
};

/**
 * Get a single widget by ID
 */
export const getWidget = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    // Get user from database using Auth0 ID
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const userId = user.id;

    const widget = await Widget.findByPk(id, {
      include: [
        {
          model: Channel,
          as: 'channel',
          attributes: ['id', 'name', 'userId']
        },
        {
          model: ApiKey,
          as: 'apiKeys',
          attributes: ['id', 'keyPrefix', 'name', 'isActive', 'lastUsedAt']
        }
      ]
    });

    if (!widget) {
      res.status(404).json({ status: 'error', message: 'Widget not found' });
      return;
    }

    // Verify user owns the widget (handle both legacy channel-based and widget-centric ownership)
    const channel = (widget as any).channel;
    const isOwner = widget.userId === userId || (channel && channel.userId === userId);
    if (!isOwner) {
      res.status(403).json({ status: 'error', message: 'Forbidden' });
      return;
    }

    res.status(200).json({
      status: 'success',
      data: { widget }
    });
  } catch (error: any) {
    logger.error('Error fetching widget:', error);
    next(error);
  }
};

/**
 * Create a new widget
 */
export const createWidget = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { name, channelId, config, branding, showPoweredBy } = req.body;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    // Get user from database using Auth0 ID
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const userId = user.id;

    if (!name || !channelId) {
      res.status(400).json({ status: 'error', message: 'Name and channelId are required' });
      return;
    }

    // Verify user owns the channel
    const channel = await Channel.findByPk(channelId);
    if (!channel || channel.userId !== userId) {
      res.status(403).json({ status: 'error', message: 'Channel not found or forbidden' });
      return;
    }

    // 🔴 KC-15: a CHANNEL-BOUND widget points at its CHANNEL's context row — NEVER one of its
    // own. Computing a widget-slug context for a channel-bound widget is the F-05 bug: ingest
    // has always written channel-bound content into the CHANNEL's collection, so a private
    // context row here would split the widget's reads from its own content.
    //
    // 🔴 resolveForChannel runs BEFORE the transaction, deliberately. It is a READ, but for an
    // FK-less channel it lazily persists forward — and that `update()` does not know about our
    // transaction, so it would write OUTSIDE it. Resolving first keeps the heal on its own
    // (already-committed) footing and leaves the transaction below covering exactly the widget
    // insert + its linkage. Post-014 this is a pure FK fast-path read anyway (zero writes).
    const channelRef = await resolveForChannel(channel);

    const widget = await sequelize.transaction(async (t) => {
      // Attaches to the channel's EXISTING registry row post-014 (same pair -> same row).
      const kc = await ensureKnowledgeContext(
        {
          userId: channelRef.userId,     // the CHANNEL's owner — the F-02/F-05 fix (T-24-13)
          contextId: channelRef.contextId,
          origin: 'channel',
          displayName: channel.name,
        },
        t,
      );

      return Widget.create({
        name,
        channelId,
        knowledgeContextId: kc.id,
        config: config || {},
        branding: branding || { primaryColor: '#3B82F6', position: 'bottom-right' },
        showPoweredBy: showPoweredBy !== false,
        status: 'active'
      }, { transaction: t });
    });

    res.status(201).json({
      status: 'success',
      data: { widget },
      message: 'Widget created successfully'
    });
  } catch (error: any) {
    logger.error('Error creating widget:', error);
    next(error);
  }
};

/**
 * Update a widget
 */
export const updateWidget = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params;
    const { name, config, branding, showPoweredBy, status, homeViewConfig } = req.body;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    // Get user from database using Auth0 ID
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const userId = user.id;

    const widget = await Widget.findByPk(id, {
      include: [{
        model: Channel,
        as: 'channel',
        attributes: ['userId']
      }]
    });

    if (!widget) {
      res.status(404).json({ status: 'error', message: 'Widget not found' });
      return;
    }

    // Verify user owns the widget (handle both legacy channel-based and widget-centric ownership)
    const channel = (widget as any).channel;
    const isOwner = widget.userId === userId || (channel && channel.userId === userId);
    if (!isOwner) {
      res.status(403).json({ status: 'error', message: 'Forbidden' });
      return;
    }

    // Update fields
    if (name !== undefined) widget.name = name;
    if (config !== undefined) widget.config = { ...widget.config, ...config };
    if (branding !== undefined) widget.branding = { ...widget.branding, ...branding };
    if (showPoweredBy !== undefined) widget.showPoweredBy = showPoweredBy;
    if (status !== undefined) widget.status = status;
    if (homeViewConfig !== undefined) widget.homeViewConfig = homeViewConfig;

    await widget.save();

    res.status(200).json({
      status: 'success',
      data: { widget },
      message: 'Widget updated successfully'
    });
  } catch (error: any) {
    logger.error('Error updating widget:', error);
    next(error);
  }
};

/**
 * Delete a widget
 */
export const deleteWidget = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    // Get user from database using Auth0 ID
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const userId = user.id;

    const widget = await Widget.findByPk(id, {
      include: [{
        model: Channel,
        as: 'channel',
        attributes: ['userId']
      }]
    });

    if (!widget) {
      res.status(404).json({ status: 'error', message: 'Widget not found' });
      return;
    }

    // Verify user owns the widget (handle both legacy channel-based and widget-centric ownership)
    const channel = (widget as any).channel;
    const isOwner = widget.userId === userId || (channel && channel.userId === userId);
    if (!isOwner) {
      res.status(403).json({ status: 'error', message: 'Forbidden' });
      return;
    }

    // Delete associated API keys first
    await ApiKey.destroy({ where: { widgetId: id } });

    await widget.destroy();

    res.status(200).json({
      status: 'success',
      message: 'Widget deleted successfully'
    });
  } catch (error: any) {
    logger.error('Error deleting widget:', error);
    next(error);
  }
};

/**
 * Get embed code for a widget
 */
export const getEmbedCode = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    // Get user from database using Auth0 ID
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const userId = user.id;

    const widget = await Widget.findByPk(id, {
      include: [
        {
          model: Channel,
          as: 'channel',
          attributes: ['userId']
        },
        {
          model: ApiKey,
          as: 'apiKeys',
          where: { isActive: true },
          required: false,
          attributes: ['id', 'keyPrefix', 'name']
        }
      ]
    });

    if (!widget) {
      res.status(404).json({ status: 'error', message: 'Widget not found' });
      return;
    }

    // Verify user owns the widget (handle both legacy channel-based and widget-centric ownership)
    const channel = (widget as any).channel;
    const isOwner = widget.userId === userId || (channel && channel.userId === userId);
    if (!isOwner) {
      res.status(403).json({ status: 'error', message: 'Forbidden' });
      return;
    }

    const apiKeys = (widget as any).apiKeys || [];
    const baseUrl = process.env.WIDGET_CDN_URL || process.env.BASE_URL || 'https://your-domain.com';

    // Generate embed code snippets
    const scriptTagEmbed = `<!-- RAG Widget Chat -->
<script src="${baseUrl}/widget/rag-chat-widget.umd.js"></script>
<script>
  RAGChatWidget.render({
    apiKey: 'YOUR_API_KEY',
    widgetId: '${widget.id}',
    container: document.body
  });
</script>`;

    const reactEmbed = `import { ChatWidget } from '@llmexpert/chat-widget';

function App() {
  return (
    <ChatWidget
      apiKey="YOUR_API_KEY"
      widgetId="${widget.id}"
    />
  );
}`;

    const npmInstall = 'npm install @llmexpert/chat-widget';

    res.status(200).json({
      status: 'success',
      data: {
        widgetId: widget.id,
        widgetName: widget.name,
        apiKeys: apiKeys.map((key: any) => ({
          id: key.id,
          keyPrefix: key.keyPrefix,
          name: key.name
        })),
        embedCode: {
          scriptTag: scriptTagEmbed,
          react: reactEmbed,
          npmInstall
        }
      }
    });
  } catch (error: any) {
    logger.error('Error getting embed code:', error);
    next(error);
  }
};

// ============================================================================
// Widget-Centric Endpoints (Phase 4)
// These endpoints support the new widget-centric architecture where widgets
// own kernels and content sources directly, without requiring a channel.
// ============================================================================

/**
 * Create a widget without channel dependency (widget-centric mode)
 */
export const createWidgetCentric = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { name, description, config, branding, showPoweredBy } = req.body;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    if (!name) {
      res.status(400).json({ status: 'error', message: 'Name is required' });
      return;
    }

    const dto: CreateWidgetCentricDto = {
      name,
      description,
      config,
      branding,
      showPoweredBy
    };

    const widget = await widgetService.createWidgetCentric(user.id, dto);

    res.status(201).json({
      status: 'success',
      data: { widget },
      message: 'Widget created successfully'
    });
  } catch (error: any) {
    logger.error('Error creating widget-centric widget:', error);
    next(error);
  }
};

/**
 * Get all widgets for user (widget-centric mode)
 * Returns widgets owned directly by the user (userId set)
 */
export const getWidgetsCentric = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const widgets = await widgetService.getWidgetsByUser(user.id);

    res.status(200).json({
      status: 'success',
      data: { widgets }
    });
  } catch (error: any) {
    logger.error('Error fetching widgets-centric:', error);
    next(error);
  }
};

/**
 * Get a single widget with content (widget-centric mode)
 */
export const getWidgetCentric = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const widget = await widgetService.getWidgetWithContent(id, user.id);

    if (!widget) {
      res.status(404).json({ status: 'error', message: 'Widget not found' });
      return;
    }

    res.status(200).json({
      status: 'success',
      data: { widget }
    });
  } catch (error: any) {
    logger.error('Error fetching widget-centric:', error);
    next(error);
  }
};

/**
 * Delete a widget (widget-centric mode)
 * Handles full cleanup including vectors and kernel
 */
export const deleteWidgetCentric = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    await widgetService.deleteWidgetCentric(id, user.id);

    res.status(200).json({
      status: 'success',
      message: 'Widget deleted successfully'
    });
  } catch (error: any) {
    logger.error('Error deleting widget-centric:', error);
    if (error.message.includes('not found') || error.message.includes('access denied')) {
      res.status(404).json({ status: 'error', message: 'Widget not found or access denied' });
      return;
    }
    next(error);
  }
};

/**
 * Initialize kernel for a widget (widget-centric mode)
 * Can be called explicitly to pre-initialize kernel before adding content
 */
export const initializeKernel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const widget = await Widget.findByPk(id);
    if (!widget || widget.userId !== user.id) {
      res.status(404).json({ status: 'error', message: 'Widget not found' });
      return;
    }

    if (widget.kernelStatus === 'created') {
      res.status(200).json({
        status: 'success',
        data: {
          kernelStatus: widget.kernelStatus,
          qdrantCollectionStatus: widget.qdrantCollectionStatus,
          qdrantCollectionName: widget.qdrantCollectionName
        },
        message: 'Kernel already initialized'
      });
      return;
    }

    await widgetService.initializeWidgetKernel(widget);

    // Reload widget to get updated status
    await widget.reload();

    res.status(200).json({
      status: 'success',
      data: {
        kernelStatus: widget.kernelStatus,
        qdrantCollectionStatus: widget.qdrantCollectionStatus,
        qdrantCollectionName: widget.qdrantCollectionName
      },
      message: 'Kernel initialized successfully'
    });
  } catch (error: any) {
    logger.error('Error initializing kernel:', error);
    next(error);
  }
};

/**
 * Get kernel status for a widget (widget-centric mode)
 */
export const getKernelStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const widget = await Widget.findByPk(id);
    if (!widget || widget.userId !== user.id) {
      res.status(404).json({ status: 'error', message: 'Widget not found' });
      return;
    }

    // Optionally check Qdrant status
    if (widget.kernelStatus === 'created') {
      try {
        await kernelService.checkWidgetQdrantCollectionStatus(widget);
        await widget.reload();
      } catch (error: any) {
        logger.warn('Failed to check Qdrant status:', error.message);
      }
    }

    res.status(200).json({
      status: 'success',
      data: {
        kernelStatus: widget.kernelStatus,
        kernelError: widget.kernelError,
        kernelCreatedAt: widget.kernelCreatedAt,
        kernelLastUpdated: widget.kernelLastUpdated,
        qdrantCollectionStatus: widget.qdrantCollectionStatus,
        qdrantCollectionError: widget.qdrantCollectionError,
        qdrantCollectionName: widget.qdrantCollectionName,
        qdrantCollectionCreatedAt: widget.qdrantCollectionCreatedAt,
        qdrantCollectionLastUpdated: widget.qdrantCollectionLastUpdated,
        retryCount: widget.retryCount
      }
    });
  } catch (error: any) {
    logger.error('Error getting kernel status:', error);
    next(error);
  }
};
