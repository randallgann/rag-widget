import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';

// Create mock functions that can be used in mocks
const mockFn = () => jest.fn();
type MockFn = jest.Mock<any>;

// Mock heroicons before importing the component
jest.mock('@heroicons/react/16/solid', () => ({
  __esModule: true,
  HomeIcon: () => <span data-testid="home-icon">HomeIcon</span>,
  PlusIcon: () => <span data-testid="plus-icon">PlusIcon</span>,
  TrashIcon: () => <span data-testid="trash-icon">TrashIcon</span>,
  ArrowPathIcon: () => <span data-testid="arrow-path-icon">ArrowPathIcon</span>,
  ExclamationTriangleIcon: () => <span data-testid="exclamation-icon">ExclamationIcon</span>,
  LinkIcon: () => <span data-testid="link-icon">LinkIcon</span>,
  BookmarkIcon: () => <span data-testid="bookmark-icon">BookmarkIcon</span>
}));

// Import component after mocks
import { HomeViewSettings } from '../../../src/components/home-view-settings';

describe('HomeViewSettings Component', () => {
  let mockAuthenticatedFetch: MockFn;
  let mockOnUpdate: MockFn;

  const defaultWidgetData = {
    data: {
      widget: {
        id: 'widget-123',
        name: 'Test Widget',
        homeViewConfig: null
      }
    }
  };

  const widgetWithHomeViewConfig = {
    data: {
      widget: {
        id: 'widget-123',
        name: 'Test Widget',
        homeViewConfig: {
          enabled: true,
          greeting: 'Welcome to support!',
          logoUrl: 'https://example.com/logo.png',
          showStartChat: true,
          ticketCategories: [],
          bookmarks: [
            { id: 'bm1', label: 'Docs', icon: '📚', url: 'https://docs.example.com' }
          ]
        }
      }
    }
  };

  beforeEach(() => {
    jest.clearAllMocks();

    mockAuthenticatedFetch = jest.fn() as MockFn;
    mockOnUpdate = jest.fn() as MockFn;
  });

  describe('Loading State', () => {
    it('should show loading skeleton while fetching data', async () => {
      // Create a promise that we can resolve later
      let resolvePromise: (value: any) => void;
      const fetchPromise = new Promise((resolve) => {
        resolvePromise = resolve;
      });

      mockAuthenticatedFetch.mockReturnValue(fetchPromise);

      const { container } = render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      // Should show loading state (animate-pulse skeleton)
      const skeleton = container.querySelector('.animate-pulse');
      expect(skeleton).toBeInTheDocument();

      // Resolve the promise
      await act(async () => {
        resolvePromise!({
          ok: true,
          json: () => Promise.resolve(defaultWidgetData)
        });
      });
    });
  });

  describe('Initial Render', () => {
    it('should fetch widget data on mount', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(defaultWidgetData)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(mockAuthenticatedFetch).toHaveBeenCalledWith('/api/widgets/widget-123');
      });
    });

    it('should display "Home View Settings" heading', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(defaultWidgetData)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Home View Settings')).toBeInTheDocument();
      });
    });

    it('should show "Enable Home View" checkbox', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(defaultWidgetData)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Enable Home View')).toBeInTheDocument();
      });
    });

    it('should populate form with existing homeViewConfig data', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        // Check enabled badge is shown
        expect(screen.getByText('Enabled')).toBeInTheDocument();
      });

      // Check greeting field has correct value
      const greetingInput = screen.getByPlaceholderText('Need help?') as HTMLInputElement;
      expect(greetingInput.value).toBe('Welcome to support!');

      // Check logo URL
      const logoInput = screen.getByPlaceholderText('https://example.com/logo.png') as HTMLInputElement;
      expect(logoInput.value).toBe('https://example.com/logo.png');
    });
  });

  describe('Enable/Disable Home View', () => {
    it('should show configuration fields when enabled', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Greeting Text')).toBeInTheDocument();
        expect(screen.getByText('Logo URL (optional)')).toBeInTheDocument();
        expect(screen.getByText('Show "Start Chat" Button')).toBeInTheDocument();
        expect(screen.getByText('Quick Links / Bookmarks')).toBeInTheDocument();
      });
    });

    it('should hide configuration fields when disabled', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(defaultWidgetData)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Enable Home View')).toBeInTheDocument();
      });

      // Fields should not be visible when disabled
      expect(screen.queryByText('Greeting Text')).not.toBeInTheDocument();
      expect(screen.queryByText('Quick Links / Bookmarks')).not.toBeInTheDocument();
    });

    it('should toggle visibility when checkbox is clicked', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(defaultWidgetData)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Enable Home View')).toBeInTheDocument();
      });

      // Find and click the checkbox
      const checkbox = screen.getByRole('checkbox', { name: /enable home view/i });
      fireEvent.click(checkbox);

      // Fields should now be visible
      await waitFor(() => {
        expect(screen.getByText('Greeting Text')).toBeInTheDocument();
      });
    });
  });

  describe('Bookmark Management', () => {
    it('should display existing bookmarks', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        // Check bookmark label is displayed
        expect(screen.getByDisplayValue('Docs')).toBeInTheDocument();
        expect(screen.getByDisplayValue('https://docs.example.com')).toBeInTheDocument();
      });
    });

    it('should add new bookmark when "Add Link" is clicked', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Add Link')).toBeInTheDocument();
      });

      // Click add link button
      fireEvent.click(screen.getByText('Add Link'));

      // Should now have two bookmark entries (original + new)
      await waitFor(() => {
        const labelInputs = screen.getAllByPlaceholderText('Documentation');
        expect(labelInputs.length).toBe(2);
      });
    });

    it('should remove bookmark when delete button is clicked', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByDisplayValue('Docs')).toBeInTheDocument();
      });

      // Find and click delete button
      const deleteButton = screen.getByTitle('Remove bookmark');
      fireEvent.click(deleteButton);

      // Bookmark should be removed
      await waitFor(() => {
        expect(screen.queryByDisplayValue('Docs')).not.toBeInTheDocument();
      });
    });

    it('should show empty state when no bookmarks exist', async () => {
      const widgetNoBookmarks = {
        data: {
          widget: {
            id: 'widget-123',
            homeViewConfig: {
              enabled: true,
              greeting: 'Hello',
              showStartChat: true,
              ticketCategories: [],
              bookmarks: []
            }
          }
        }
      };

      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetNoBookmarks)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText(/No quick links added yet/)).toBeInTheDocument();
      });
    });

    it('should disable Add Link button when 6 bookmarks exist', async () => {
      const widgetMaxBookmarks = {
        data: {
          widget: {
            id: 'widget-123',
            homeViewConfig: {
              enabled: true,
              greeting: 'Hello',
              showStartChat: true,
              ticketCategories: [],
              bookmarks: [
                { id: 'bm1', label: 'Link 1', icon: '📚', url: 'https://1.com' },
                { id: 'bm2', label: 'Link 2', icon: '📚', url: 'https://2.com' },
                { id: 'bm3', label: 'Link 3', icon: '📚', url: 'https://3.com' },
                { id: 'bm4', label: 'Link 4', icon: '📚', url: 'https://4.com' },
                { id: 'bm5', label: 'Link 5', icon: '📚', url: 'https://5.com' },
                { id: 'bm6', label: 'Link 6', icon: '📚', url: 'https://6.com' }
              ]
            }
          }
        }
      };

      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetMaxBookmarks)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        const addButton = screen.getByText('Add Link').closest('button');
        expect(addButton).toBeDisabled();
      });
    });
  });

  describe('Form Dirty State', () => {
    it('should show save/reset buttons when form is modified', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByPlaceholderText('Need help?')).toBeInTheDocument();
      });

      // Modify greeting
      const greetingInput = screen.getByPlaceholderText('Need help?');
      fireEvent.change(greetingInput, { target: { value: 'New greeting' } });

      // Save and Reset buttons should appear
      await waitFor(() => {
        expect(screen.getByText('Save Changes')).toBeInTheDocument();
        expect(screen.getByText('Reset')).toBeInTheDocument();
      });
    });

    it('should not show save/reset buttons initially', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(defaultWidgetData)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Enable Home View')).toBeInTheDocument();
      });

      expect(screen.queryByText('Save Changes')).not.toBeInTheDocument();
      expect(screen.queryByText('Reset')).not.toBeInTheDocument();
    });
  });

  describe('Save Configuration', () => {
    it('should call PUT endpoint with homeViewConfig when saved', async () => {
      mockAuthenticatedFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(widgetWithHomeViewConfig)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ success: true })
        });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
          onUpdate={mockOnUpdate}
        />
      );

      await waitFor(() => {
        expect(screen.getByPlaceholderText('Need help?')).toBeInTheDocument();
      });

      // Modify greeting to trigger dirty state
      const greetingInput = screen.getByPlaceholderText('Need help?');
      fireEvent.change(greetingInput, { target: { value: 'Updated greeting' } });

      // Click save
      await waitFor(() => {
        expect(screen.getByText('Save Changes')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Save Changes'));

      await waitFor(() => {
        expect(mockAuthenticatedFetch).toHaveBeenCalledWith(
          '/api/widgets/widget-123',
          expect.objectContaining({
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: expect.stringContaining('Updated greeting')
          })
        );
      });
    });

    it('should show success message after successful save', async () => {
      mockAuthenticatedFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(widgetWithHomeViewConfig)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ success: true })
        });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByPlaceholderText('Need help?')).toBeInTheDocument();
      });

      // Trigger dirty state
      fireEvent.click(screen.getByRole('checkbox', { name: /show "start chat" button/i }));

      await waitFor(() => {
        expect(screen.getByText('Save Changes')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Save Changes'));

      await waitFor(() => {
        expect(screen.getByText('Home view settings saved successfully')).toBeInTheDocument();
      });
    });

    it('should call onUpdate callback after successful save', async () => {
      mockAuthenticatedFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(widgetWithHomeViewConfig)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ success: true })
        });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
          onUpdate={mockOnUpdate}
        />
      );

      await waitFor(() => {
        expect(screen.getByPlaceholderText('Need help?')).toBeInTheDocument();
      });

      // Trigger dirty state
      const greetingInput = screen.getByPlaceholderText('Need help?');
      fireEvent.change(greetingInput, { target: { value: 'Changed' } });

      await waitFor(() => {
        expect(screen.getByText('Save Changes')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Save Changes'));

      await waitFor(() => {
        expect(mockOnUpdate).toHaveBeenCalledWith(true);
      });
    });
  });

  describe('Error Handling', () => {
    it('should display error message when fetch fails', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: false,
        json: () => Promise.resolve({ message: 'Widget not found' })
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Widget not found')).toBeInTheDocument();
      });
    });

    it('should display error message when save fails', async () => {
      mockAuthenticatedFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(widgetWithHomeViewConfig)
        })
        .mockResolvedValueOnce({
          ok: false,
          json: () => Promise.resolve({ message: 'Failed to update widget' })
        });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByPlaceholderText('Need help?')).toBeInTheDocument();
      });

      // Trigger dirty state and save
      fireEvent.change(screen.getByPlaceholderText('Need help?'), {
        target: { value: 'Test' }
      });

      await waitFor(() => {
        expect(screen.getByText('Save Changes')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Save Changes'));

      await waitFor(() => {
        expect(screen.getByText('Failed to update widget')).toBeInTheDocument();
      });
    });
  });

  describe('Preview Section', () => {
    it('should show preview when home view is enabled', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Preview')).toBeInTheDocument();
      });
    });

    it('should display greeting text in preview', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        // The preview should show the greeting from config
        const greetingElements = screen.getAllByText('Welcome to support!');
        expect(greetingElements.length).toBeGreaterThan(0);
      });
    });

    it('should show "Start new chat" button in preview when showStartChat is enabled', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Start new chat')).toBeInTheDocument();
      });
    });

    it('should not show preview when home view is disabled', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(defaultWidgetData)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Enable Home View')).toBeInTheDocument();
      });

      expect(screen.queryByText('Preview')).not.toBeInTheDocument();
    });
  });

  describe('Ticket Categories (Coming Soon)', () => {
    it('should show "Coming Soon" badge for ticket categories', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Ticket Categories')).toBeInTheDocument();
        expect(screen.getByText('Coming Soon')).toBeInTheDocument();
      });
    });
  });

  describe('Reset Functionality', () => {
    it('should refetch widget data when reset is clicked', async () => {
      mockAuthenticatedFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(widgetWithHomeViewConfig)
      });

      render(
        <HomeViewSettings
          widgetId="widget-123"
          authenticatedFetch={mockAuthenticatedFetch}
        />
      );

      await waitFor(() => {
        expect(screen.getByPlaceholderText('Need help?')).toBeInTheDocument();
      });

      // Trigger dirty state
      fireEvent.change(screen.getByPlaceholderText('Need help?'), {
        target: { value: 'Modified greeting' }
      });

      await waitFor(() => {
        expect(screen.getByText('Reset')).toBeInTheDocument();
      });

      // Click reset
      fireEvent.click(screen.getByText('Reset'));

      // Should refetch widget data
      await waitFor(() => {
        expect(mockAuthenticatedFetch).toHaveBeenCalledTimes(2);
        expect(mockAuthenticatedFetch).toHaveBeenLastCalledWith('/api/widgets/widget-123');
      });
    });
  });
});
