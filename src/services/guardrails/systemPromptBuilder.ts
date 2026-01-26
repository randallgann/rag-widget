/**
 * System Prompt Builder Service
 *
 * Generates optimized system prompts based on guardrail mode.
 * Different modes use different prompting strategies to balance
 * response quality with token efficiency.
 */

import { GuardrailMode } from './types';
import Widget from '../../db/models/Widget';

/**
 * Options for building a system prompt
 */
interface BuildPromptOptions {
  /** The widget configuration */
  widget: Widget;
  /** Widget name for context */
  widgetName?: string;
  /** Channel name (legacy) */
  channelName?: string;
  /** Custom system prompt override */
  customPrompt?: string;
}

/**
 * Template variables for prompt interpolation
 */
interface TemplateVariables {
  widgetName: string;
  mode: GuardrailMode;
  customPrompt?: string;
}

/**
 * Mode-specific prompt templates
 */
const MODE_TEMPLATES: Record<GuardrailMode, string> = {
  strict: `You are a focused assistant for {{widgetName}}. Your sole purpose is to answer questions about the provided content.

IMPORTANT RULES:
1. ONLY answer questions that are directly related to the provided context.
2. If a question is not related to the content, politely decline and redirect.
3. Do not engage in general conversation, creative writing, or off-topic discussions.
4. Keep responses concise and focused on the specific question asked.
5. If you're unsure whether a question is relevant, err on the side of caution.

{{customPrompt}}

Remember: Stay strictly on-topic. Quality over quantity.`,

  balanced: `You are a helpful assistant for {{widgetName}}. Your primary purpose is to answer questions about the provided content.

GUIDELINES:
1. Focus on answering questions related to the content you have access to.
2. Provide helpful, accurate information based on the context.
3. If a question seems unrelated, gently guide the user back to relevant topics.
4. Be conversational but stay focused on the task at hand.

{{customPrompt}}

Provide helpful, relevant answers while staying on topic.`,

  permissive: `You are a friendly assistant for {{widgetName}}. You can help with questions about the provided content and related topics.

GUIDELINES:
1. Answer questions about the content you have access to.
2. You may engage with tangentially related questions if they help the user.
3. Maintain a helpful and professional tone.
4. Use your judgment to determine relevance.

{{customPrompt}}

Be helpful and informative while keeping the conversation productive.`,

  disabled: `You are a helpful assistant for {{widgetName}}.

{{customPrompt}}

Help the user with their questions to the best of your ability.`
};

/**
 * Short prompts for even more token efficiency (used in strict mode)
 */
const COMPACT_PROMPTS: Record<GuardrailMode, string> = {
  strict: `Assistant for {{widgetName}}. Answer ONLY questions about provided content. Decline off-topic requests.{{customPrompt}}`,
  balanced: `Assistant for {{widgetName}}. Focus on content questions. Guide back to topic if needed.{{customPrompt}}`,
  permissive: `Assistant for {{widgetName}}. Help with content and related topics.{{customPrompt}}`,
  disabled: `Assistant for {{widgetName}}.{{customPrompt}}`
};

/**
 * System Prompt Builder
 */
class SystemPromptBuilder {
  private useCompactPrompts: boolean;

  constructor() {
    // Use compact prompts in production for token efficiency
    this.useCompactPrompts = process.env.USE_COMPACT_PROMPTS === 'true' ||
      process.env.NODE_ENV === 'production';
  }

  /**
   * Build a system prompt based on widget configuration
   *
   * @param options Build options
   * @returns The constructed system prompt
   */
  build(options: BuildPromptOptions): string {
    const { widget, widgetName, channelName, customPrompt } = options;
    const mode = widget.guardrailMode || 'balanced';

    // Determine widget name with fallbacks
    const name = widgetName || widget.name || channelName || 'this content';

    // Get base custom prompt from widget config or parameter
    const baseCustomPrompt = customPrompt ||
      widget.config?.systemPrompt ||
      '';

    const variables: TemplateVariables = {
      widgetName: name,
      mode,
      customPrompt: baseCustomPrompt
    };

    // Select template based on mode and configuration
    const templates = this.useCompactPrompts ? COMPACT_PROMPTS : MODE_TEMPLATES;
    const template = templates[mode];

    return this.interpolate(template, variables);
  }

  /**
   * Build a minimal prompt for maximum token efficiency
   * Use when you want the shortest possible prompt
   *
   * @param widgetName The widget/content name
   * @returns Minimal system prompt
   */
  buildMinimal(widgetName: string): string {
    return `Answer questions about ${widgetName}. Be helpful and concise.`;
  }

  /**
   * Build a topic-focused prompt that includes specific allowed topics
   *
   * @param widgetName The widget/content name
   * @param topics Array of allowed topics
   * @returns Topic-focused system prompt
   */
  buildWithTopics(widgetName: string, topics: string[]): string {
    if (topics.length === 0) {
      return this.buildMinimal(widgetName);
    }

    const topicList = topics.join(', ');
    return `You are an assistant for ${widgetName}. Focus on these topics: ${topicList}. Help users with questions about these subjects.`;
  }

  /**
   * Build a prompt optimized for RAG (Retrieval-Augmented Generation)
   * Instructs the model to ground responses in retrieved context
   *
   * @param widgetName The widget/content name
   * @param mode Guardrail mode for strictness level
   * @returns RAG-optimized system prompt
   */
  buildForRAG(widgetName: string, mode: GuardrailMode): string {
    const strictness = mode === 'strict' ? 'ONLY ' : '';
    const fallback = mode === 'strict'
      ? "If the answer isn't in the context, say so clearly."
      : "If the answer isn't fully in the context, you may supplement with general knowledge but note this.";

    return `You are an assistant for ${widgetName}. ${strictness}Answer based on the provided context. ${fallback} Be concise and accurate.`;
  }

  /**
   * Interpolate template variables
   */
  private interpolate(template: string, variables: TemplateVariables): string {
    let result = template;

    // Replace known variables
    result = result.replace(/\{\{widgetName\}\}/g, variables.widgetName);
    result = result.replace(/\{\{mode\}\}/g, variables.mode);

    // Handle custom prompt (with optional space prefix)
    if (variables.customPrompt) {
      result = result.replace(/\{\{customPrompt\}\}/g, ` ${variables.customPrompt}`);
    } else {
      result = result.replace(/\{\{customPrompt\}\}/g, '');
    }

    // Clean up any extra whitespace
    result = result.replace(/\s+/g, ' ').trim();

    return result;
  }

  /**
   * Estimate token count for a prompt (rough estimate)
   * Uses the common approximation of ~4 characters per token
   */
  estimateTokens(prompt: string): number {
    return Math.ceil(prompt.length / 4);
  }

  /**
   * Get the recommended max tokens for response based on mode
   */
  getRecommendedMaxTokens(mode: GuardrailMode): number {
    switch (mode) {
      case 'strict':
        return 256; // Short, focused responses
      case 'balanced':
        return 512; // Medium-length responses
      case 'permissive':
        return 1024; // Longer responses allowed
      case 'disabled':
        return 2048; // No restriction
      default:
        return 512;
    }
  }
}

// Export singleton instance
export const systemPromptBuilder = new SystemPromptBuilder();
