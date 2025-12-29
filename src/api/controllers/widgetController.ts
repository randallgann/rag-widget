import { Request, Response, NextFunction } from 'express';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';
import ApiKey from '../../db/models/ApiKey';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';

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

    // Get widgets for these channels
    const widgets = await Widget.findAll({
      where: { channelId: channelIds },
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

    // Verify user owns the channel
    const channel = (widget as any).channel;
    if (channel.userId !== userId) {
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

    const widget = await Widget.create({
      name,
      channelId,
      config: config || {},
      branding: branding || { primaryColor: '#3B82F6', position: 'bottom-right' },
      showPoweredBy: showPoweredBy !== false,
      status: 'active'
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
    const { name, config, branding, showPoweredBy, status } = req.body;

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

    // Verify user owns the channel
    const channel = (widget as any).channel;
    if (channel.userId !== userId) {
      res.status(403).json({ status: 'error', message: 'Forbidden' });
      return;
    }

    // Update fields
    if (name !== undefined) widget.name = name;
    if (config !== undefined) widget.config = { ...widget.config, ...config };
    if (branding !== undefined) widget.branding = { ...widget.branding, ...branding };
    if (showPoweredBy !== undefined) widget.showPoweredBy = showPoweredBy;
    if (status !== undefined) widget.status = status;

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

    // Verify user owns the channel
    const channel = (widget as any).channel;
    if (channel.userId !== userId) {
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

    // Verify user owns the channel
    const channel = (widget as any).channel;
    if (channel.userId !== userId) {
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

    const reactEmbed = `import { ChatWidget } from '@rag-widget/chat-widget';

function App() {
  return (
    <ChatWidget
      apiKey="YOUR_API_KEY"
      widgetId="${widget.id}"
    />
  );
}`;

    const npmInstall = 'npm install @rag-widget/chat-widget';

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
