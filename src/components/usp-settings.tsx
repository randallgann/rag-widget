import React, { useState, useEffect, useCallback } from 'react';
import { Button } from './button';
import { Heading } from './heading';
import { Text } from './text';
import { Badge } from './badge';
import {
  SparklesIcon,
  ArrowPathIcon,
  CheckIcon,
  ClockIcon,
  ChartBarIcon,
  ExclamationTriangleIcon
} from '@heroicons/react/16/solid';

interface USPSettingsProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  onUpdate?: (enabled: boolean) => void;
}

interface USPData {
  enabled: boolean;
  businessSector: string | null;
  isGenerating: boolean;
  lastGenerated: string | null;
  lastError: string | null;
  activeUSP: {
    id: string;
    text: string;
    displayCount: number;
    generatedAt: string;
    expiresAt: string | null;
    version: number;
  } | null;
}

// Business sector options for USP generation
const BUSINESS_SECTORS = [
  { value: 'technology', label: 'Technology & Software' },
  { value: 'ecommerce', label: 'E-commerce & Retail' },
  { value: 'healthcare', label: 'Healthcare & Medical' },
  { value: 'finance', label: 'Finance & Banking' },
  { value: 'education', label: 'Education & Training' },
  { value: 'marketing', label: 'Marketing & Advertising' },
  { value: 'real-estate', label: 'Real Estate' },
  { value: 'travel', label: 'Travel & Hospitality' },
  { value: 'food', label: 'Food & Restaurant' },
  { value: 'legal', label: 'Legal Services' },
  { value: 'consulting', label: 'Consulting & Professional Services' },
  { value: 'manufacturing', label: 'Manufacturing & Industrial' },
  { value: 'nonprofit', label: 'Non-profit & Charity' },
  { value: 'entertainment', label: 'Entertainment & Media' },
  { value: 'other', label: 'Other' }
];

export const USPSettings: React.FC<USPSettingsProps> = ({
  widgetId,
  authenticatedFetch,
  onUpdate
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uspData, setUspData] = useState<USPData | null>(null);
  const [selectedSector, setSelectedSector] = useState<string>('');

  // Fetch USP data
  const fetchUSPData = useCallback(async () => {
    try {
      setError(null);
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/usp`);

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Failed to fetch USP settings');
      }

      const data = await response.json();
      setUspData(data.data);
      setSelectedSector(data.data.businessSector || '');
    } catch (err: any) {
      console.error('Error fetching USP data:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [widgetId, authenticatedFetch]);

  // Toggle USP feature
  const toggleUSP = async (enabled: boolean) => {
    if (enabled && !selectedSector) {
      setError('Please select a business sector before enabling USP');
      return;
    }

    try {
      setSaving(true);
      setError(null);

      const response = await authenticatedFetch(`/api/widgets/${widgetId}/usp`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          businessSector: selectedSector
        })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Failed to update USP settings');
      }

      // Refresh data
      await fetchUSPData();

      if (onUpdate) {
        onUpdate(enabled);
      }
    } catch (err: any) {
      console.error('Error toggling USP:', err);
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  // Update business sector
  const updateSector = async (sector: string) => {
    setSelectedSector(sector);

    // If USP is already enabled, update on the server
    if (uspData?.enabled) {
      try {
        setSaving(true);
        setError(null);

        const response = await authenticatedFetch(`/api/widgets/${widgetId}/usp`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: true,
            businessSector: sector
          })
        });

        if (!response.ok) {
          const data = await response.json();
          throw new Error(data.error || 'Failed to update business sector');
        }

        await fetchUSPData();
      } catch (err: any) {
        console.error('Error updating sector:', err);
        setError(err.message);
      } finally {
        setSaving(false);
      }
    }
  };

  // Regenerate USP
  const regenerateUSP = async () => {
    try {
      setRegenerating(true);
      setError(null);

      const response = await authenticatedFetch(`/api/widgets/${widgetId}/usp/regenerate`, {
        method: 'POST'
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Failed to regenerate USP');
      }

      // Start polling for completion
      setTimeout(() => fetchUSPData(), 2000);
      setTimeout(() => fetchUSPData(), 5000);
      setTimeout(() => {
        fetchUSPData();
        setRegenerating(false);
      }, 10000);
    } catch (err: any) {
      console.error('Error regenerating USP:', err);
      setError(err.message);
      setRegenerating(false);
    }
  };

  // Format date for display
  const formatDate = (dateString: string | null): string => {
    if (!dateString) return 'Never';
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  // Load data on mount
  useEffect(() => {
    fetchUSPData();
  }, [fetchUSPData]);

  // Polling for generation status
  useEffect(() => {
    if (uspData?.isGenerating) {
      const interval = setInterval(fetchUSPData, 3000);
      return () => clearInterval(interval);
    }
  }, [uspData?.isGenerating, fetchUSPData]);

  if (loading) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
        <div className="animate-pulse">
          <div className="h-4 bg-zinc-200 dark:bg-zinc-700 rounded w-1/4 mb-4"></div>
          <div className="h-20 bg-zinc-200 dark:bg-zinc-700 rounded mb-4"></div>
          <div className="h-8 bg-zinc-200 dark:bg-zinc-700 rounded w-1/6"></div>
        </div>
      </div>
    );
  }

  const isGenerating = uspData?.isGenerating || regenerating;

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center space-x-3">
          <SparklesIcon className="w-5 h-5 text-purple-500" />
          <Heading level={3} className="text-lg font-medium">Unique Selling Point (USP)</Heading>
          {uspData?.enabled && (
            <Badge color="green">Enabled</Badge>
          )}
          {isGenerating && (
            <Badge color="yellow">Generating...</Badge>
          )}
        </div>
      </div>

      <Text color="subtle" className="text-sm mb-4">
        Automatically generate a unique selling point based on your company data and market trends.
        The USP will be displayed at the beginning of the chat greeting.
      </Text>

      {/* Error display */}
      {error && (
        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md flex items-start gap-2">
          <ExclamationTriangleIcon className="w-5 h-5 text-red-500 flex-shrink-0" />
          <Text className="text-red-800 dark:text-red-200 text-sm">{error}</Text>
        </div>
      )}

      {/* Last error from generation */}
      {uspData?.lastError && (
        <div className="mb-4 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-md flex items-start gap-2">
          <ExclamationTriangleIcon className="w-5 h-5 text-yellow-500 flex-shrink-0" />
          <div>
            <Text className="text-yellow-800 dark:text-yellow-200 text-sm font-medium">Last generation had an error:</Text>
            <Text className="text-yellow-700 dark:text-yellow-300 text-sm">{uspData.lastError}</Text>
          </div>
        </div>
      )}

      {/* Business Sector Selection */}
      <div className="mb-4">
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">
          Business Sector
        </label>
        <select
          value={selectedSector}
          onChange={(e) => updateSector(e.target.value)}
          disabled={saving || isGenerating}
          className="w-full p-2 border border-zinc-300 dark:border-zinc-600 rounded-md bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent disabled:opacity-50"
        >
          <option value="">Select a business sector...</option>
          {BUSINESS_SECTORS.map(sector => (
            <option key={sector.value} value={sector.value}>
              {sector.label}
            </option>
          ))}
        </select>
        <Text color="subtle" className="text-xs mt-1">
          This helps generate more relevant and targeted USPs for your industry.
        </Text>
      </div>

      {/* Toggle Button */}
      <div className="mb-6">
        <Button
          onClick={() => toggleUSP(!uspData?.enabled)}
          disabled={saving || isGenerating}
          color={uspData?.enabled ? 'red' : 'blue'}
          className="text-sm"
        >
          {saving ? (
            <>
              <ArrowPathIcon className="w-4 h-4 mr-1 animate-spin" />
              Saving...
            </>
          ) : uspData?.enabled ? (
            'Disable USP'
          ) : (
            <>
              <SparklesIcon className="w-4 h-4 mr-1" />
              Enable USP
            </>
          )}
        </Button>
      </div>

      {/* Active USP Display */}
      {uspData?.enabled && (
        <>
          <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4 mb-4">
            <div className="flex items-center justify-between mb-2">
              <Text className="font-medium">Current USP</Text>
              <Button
                onClick={regenerateUSP}
                disabled={isGenerating}
                color="zinc"
                className="text-sm"
              >
                {isGenerating ? (
                  <>
                    <ArrowPathIcon className="w-4 h-4 mr-1 animate-spin" />
                    Generating...
                  </>
                ) : (
                  <>
                    <ArrowPathIcon className="w-4 h-4 mr-1" />
                    Regenerate
                  </>
                )}
              </Button>
            </div>

            {uspData.activeUSP ? (
              <div className="bg-gradient-to-r from-purple-50 to-blue-50 dark:from-purple-900/20 dark:to-blue-900/20 rounded-lg p-4 border border-purple-200 dark:border-purple-800">
                <Text className="text-zinc-800 dark:text-zinc-200 italic">
                  "{uspData.activeUSP.text}"
                </Text>
                <div className="mt-3 flex items-center gap-4 text-xs text-zinc-500 dark:text-zinc-400">
                  <span className="flex items-center gap-1">
                    <ClockIcon className="w-3 h-3" />
                    Generated: {formatDate(uspData.activeUSP.generatedAt)}
                  </span>
                  <span className="flex items-center gap-1">
                    <ChartBarIcon className="w-3 h-3" />
                    Displayed: {uspData.activeUSP.displayCount} times
                  </span>
                  <span>
                    Version: {uspData.activeUSP.version}
                  </span>
                </div>
              </div>
            ) : isGenerating ? (
              <div className="bg-zinc-50 dark:bg-zinc-800 rounded-lg p-4 border border-zinc-200 dark:border-zinc-700">
                <div className="flex items-center gap-2">
                  <ArrowPathIcon className="w-5 h-5 text-blue-500 animate-spin" />
                  <Text className="text-zinc-600 dark:text-zinc-400">
                    Generating your unique selling point... This may take a moment.
                  </Text>
                </div>
              </div>
            ) : (
              <div className="bg-zinc-50 dark:bg-zinc-800 rounded-lg p-4 border border-zinc-200 dark:border-zinc-700">
                <Text className="text-zinc-500 dark:text-zinc-400 text-sm">
                  No USP generated yet. Click "Regenerate" to create one.
                </Text>
              </div>
            )}
          </div>

          {/* Last Generated Info */}
          {uspData.lastGenerated && (
            <div className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400">
              <CheckIcon className="w-4 h-4 text-green-500" />
              <span>Last successful generation: {formatDate(uspData.lastGenerated)}</span>
            </div>
          )}
        </>
      )}

      {/* Info section when disabled */}
      {!uspData?.enabled && (
        <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4">
          <div className="bg-zinc-50 dark:bg-zinc-800 rounded-lg p-4">
            <Text className="text-sm text-zinc-600 dark:text-zinc-400">
              <strong>How it works:</strong>
              <ul className="mt-2 space-y-1 list-disc list-inside">
                <li>USPs are generated using AI based on your uploaded content and market trends</li>
                <li>The USP appears at the start of your chat widget's greeting message</li>
                <li>USPs are automatically refreshed weekly to stay relevant</li>
                <li>You can manually regenerate at any time</li>
              </ul>
            </Text>
          </div>
        </div>
      )}
    </div>
  );
};
