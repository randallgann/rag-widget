import { describe, it, expect } from 'vitest';
import type {
  WidgetView,
  TicketCategory,
  Bookmark,
  HomeViewConfig,
} from './index';

describe('Home View Types', () => {
  describe('WidgetView', () => {
    it('should accept "home" as a valid view', () => {
      const view: WidgetView = 'home';
      expect(view).toBe('home');
    });

    it('should accept "chat" as a valid view', () => {
      const view: WidgetView = 'chat';
      expect(view).toBe('chat');
    });
  });

  describe('TicketCategory', () => {
    it('should have required properties', () => {
      const category: TicketCategory = {
        id: 'tech-support',
        label: 'Technical Issue',
        icon: 'wrench',
        enabled: true,
      };

      expect(category.id).toBe('tech-support');
      expect(category.label).toBe('Technical Issue');
      expect(category.icon).toBe('wrench');
      expect(category.enabled).toBe(true);
    });

    it('should allow disabled category', () => {
      const category: TicketCategory = {
        id: 'billing',
        label: 'Billing Issue',
        icon: 'credit-card',
        enabled: false,
      };

      expect(category.enabled).toBe(false);
    });
  });

  describe('Bookmark', () => {
    it('should have required properties', () => {
      const bookmark: Bookmark = {
        id: 'docs',
        label: 'Documentation',
        icon: 'book',
        url: 'https://docs.example.com',
      };

      expect(bookmark.id).toBe('docs');
      expect(bookmark.label).toBe('Documentation');
      expect(bookmark.icon).toBe('book');
      expect(bookmark.url).toBe('https://docs.example.com');
    });
  });

  describe('HomeViewConfig', () => {
    it('should have required enabled property', () => {
      const config: HomeViewConfig = {
        enabled: true,
        greeting: 'Need help?',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: [],
      };

      expect(config.enabled).toBe(true);
    });

    it('should allow optional logoUrl', () => {
      const configWithLogo: HomeViewConfig = {
        enabled: true,
        greeting: 'Welcome!',
        logoUrl: 'https://example.com/logo.png',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: [],
      };

      expect(configWithLogo.logoUrl).toBe('https://example.com/logo.png');

      const configWithoutLogo: HomeViewConfig = {
        enabled: true,
        greeting: 'Welcome!',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: [],
      };

      expect(configWithoutLogo.logoUrl).toBeUndefined();
    });

    it('should support ticket categories array', () => {
      const config: HomeViewConfig = {
        enabled: true,
        greeting: 'How can we help?',
        showStartChat: true,
        ticketCategories: [
          { id: 'tech', label: 'Technical Issue', icon: 'wrench', enabled: true },
          { id: 'billing', label: 'Billing Issue', icon: 'credit-card', enabled: true },
        ],
        bookmarks: [],
      };

      expect(config.ticketCategories).toHaveLength(2);
      expect(config.ticketCategories[0].id).toBe('tech');
    });

    it('should support bookmarks array', () => {
      const config: HomeViewConfig = {
        enabled: true,
        greeting: 'Need assistance?',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: [
          { id: 'docs', label: 'Docs', icon: 'book', url: 'https://docs.example.com' },
          { id: 'status', label: 'Status', icon: 'activity', url: 'https://status.example.com' },
        ],
      };

      expect(config.bookmarks).toHaveLength(2);
      expect(config.bookmarks[1].url).toBe('https://status.example.com');
    });

    it('should support disabled home view', () => {
      const config: HomeViewConfig = {
        enabled: false,
        greeting: '',
        showStartChat: false,
        ticketCategories: [],
        bookmarks: [],
      };

      expect(config.enabled).toBe(false);
    });
  });
});
