import { PubSub } from '@google-cloud/pubsub';
import { logger } from '../../config/logger';

interface TranscriptionRequest {
  video_url: string;
  model_type?: 'openai' | 'fast';
  use_wav?: boolean;
  correlation?: Record<string, string>;
}

interface TranscriptionResponse {
  message_id: string;
  video_url: string;
  video_id: string;
  status: 'queued';
}

class TranscriptionTriggerService {
  private pubsub: PubSub;
  private topicName: string;

  constructor() {
    this.pubsub = new PubSub({
      projectId: process.env.GCP_PROJECT_ID
    });
    this.topicName = process.env.TRANSCRIPTION_PUBSUB_TOPIC || 'video-processing-requests';
  }

  /**
   * Trigger transcription for a YouTube video by publishing to Pub/Sub
   */
  async triggerTranscription(
    videoUrl: string, 
    options: {
      modelType?: 'openai' | 'fast';
      useWav?: boolean;
      // Routing context echoed back on the completion (e.g. { content_source_id }).
      // Without it the completion carries only the YouTube ID and must be guessed.
      correlation?: Record<string, string>;
    } = {}
  ): Promise<TranscriptionResponse> {
    try {
      // Extract video ID from URL for tracking
      const videoId = this.extractVideoId(videoUrl);
      
      if (!videoId) {
        throw new Error('Invalid YouTube URL - could not extract video ID');
      }

      // Prepare message payload matching your transcriptor's expected format
      const message: TranscriptionRequest = {
        video_url: videoUrl,
        model_type: options.modelType || 'openai',
        use_wav: options.useWav !== undefined ? options.useWav : true,
        ...(options.correlation ? { correlation: options.correlation } : {})
      };

      // Publish to Pub/Sub topic
      const topic = this.pubsub.topic(this.topicName);
      const messageBuffer = Buffer.from(JSON.stringify(message));
      
      logger.info(`Publishing transcription request for video: ${videoId}`, {
        videoUrl,
        topic: this.topicName,
        modelType: message.model_type,
        useWav: message.use_wav
      });

      const [messageId] = await topic.publish(messageBuffer);

      logger.info(`Transcription request published successfully`, {
        messageId,
        videoId,
        videoUrl
      });

      return {
        message_id: messageId,
        video_url: videoUrl,
        video_id: videoId,
        status: 'queued'
      };

    } catch (error: any) {
      logger.error('Failed to trigger transcription', {
        error: error.message,
        videoUrl,
        stack: error.stack
      });
      throw new Error(`Failed to trigger transcription: ${error.message}`);
    }
  }

  /**
   * Extract YouTube video ID from various URL formats
   */
  private extractVideoId(url: string): string | null {
    const patterns = [
      /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&\n?#]+)/,
      /^([a-zA-Z0-9_-]{11})$/ // Direct video ID
    ];

    for (const pattern of patterns) {
      const match = url.match(pattern);
      if (match && match[1]) {
        return match[1];
      }
    }

    return null;
  }

  /**
   * Check if Pub/Sub topic exists and is accessible
   */
  async healthCheck(): Promise<boolean> {
    try {
      const topic = this.pubsub.topic(this.topicName);
      const [exists] = await topic.exists();
      
      if (!exists) {
        logger.error(`Pub/Sub topic does not exist: ${this.topicName}`);
        return false;
      }

      logger.info(`Transcription service health check passed`, {
        topic: this.topicName,
        projectId: process.env.GCP_PROJECT_ID
      });
      
      return true;
    } catch (error: any) {
      logger.error('Transcription service health check failed', {
        error: error.message,
        topic: this.topicName
      });
      return false;
    }
  }
}

export const transcriptionTriggerService = new TranscriptionTriggerService();