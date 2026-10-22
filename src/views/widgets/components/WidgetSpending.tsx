import React, { useEffect, useState } from 'react';
import { Heading } from '../../../components/heading';
import { Text } from '../../../components/text';
import { Button } from '../../../components/button';
import { Input } from '../../../components/input';
import { Badge } from '../../../components/badge';
import { createLogger } from '../../../utils/logger';

const logger = createLogger('WIDGET_SPENDING');

/** GET/PUT /api/widgets/:id/billing (Issue #34 D6). */
export interface WidgetBilling {
  exempt: boolean;
  feeUsd: string;
  dailyCapUsd: string | null;
  effectiveDailyCapUsd: string;
  defaultDailyCapUsd: string;
  spentTodayUsd: string;
  paused: 'balance_empty' | 'daily_cap' | null;
}

export const PAUSED_LABELS: Record<NonNullable<WidgetBilling['paused']>, string> = {
  daily_cap: 'Paused: daily cap reached',
  balance_empty: 'Paused: balance empty',
};

/** Two decimals for display ("1.00"), from an exact dollar string ("1" / "0.02"). */
const usd = (value: string) => Number(value).toFixed(2);

/** The "Paused: …" badge for the widget header; renders nothing while the widget answers. */
export function WidgetPausedBadge({ billing }: { billing: WidgetBilling | null }) {
  if (!billing?.paused) return null;
  return <Badge color="amber" data-testid="widget-paused-badge">{PAUSED_LABELS[billing.paused]}</Badge>;
}

/** Fetches the widget's billing view; `refresh` re-reads it. */
export function useWidgetBilling(widgetId: string | undefined, authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>) {
  const [billing, setBilling] = useState<WidgetBilling | null>(null);
  const refresh = async () => {
    if (!widgetId) return;
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/billing`);
      if (!response.ok) return;
      const body = await response.json();
      setBilling(body.data as WidgetBilling);
    } catch (error) {
      logger.error('Error reading widget billing', error);
    }
  };
  useEffect(() => {
    refresh();
  }, [widgetId]);
  return { billing, setBilling, refresh };
}

interface WidgetSpendingProps {
  widgetId: string;
  billing: WidgetBilling | null;
  onChange: (billing: WidgetBilling) => void;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

/**
 * The widget's spending settings: every answer costs the owner the flat fee, at most the daily
 * cap per UTC day ($1.00 unless set). Editable in dollars; empty restores the default.
 */
export function WidgetSpending({ widgetId, billing, onChange, authenticatedFetch }: WidgetSpendingProps) {
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    setDraft(billing?.dailyCapUsd ? usd(billing.dailyCapUsd) : '');
  }, [billing?.dailyCapUsd]);

  if (!billing) return null;

  const save = async (value: string | null) => {
    setSaving(true);
    setMessage(null);
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/billing`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyCapUsd: value }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setMessage({ type: 'error', text: body.message || 'Could not save the cap.' });
        return;
      }
      onChange(body.data as WidgetBilling);
      setMessage({ type: 'success', text: 'Saved.' });
    } catch (error) {
      logger.error('Error saving the widget cap', error);
      setMessage({ type: 'error', text: 'Could not save the cap.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="widget-spending">
      <div className="flex items-center gap-3 mb-2">
        <Heading level={3}>Spending</Heading>
        <WidgetPausedBadge billing={billing} />
      </div>
      {billing.exempt ? (
        <Text className="text-sm text-gray-500 dark:text-gray-400">This demo widget is free.</Text>
      ) : (
        <>
          <Text className="text-gray-500 dark:text-gray-400 text-sm mb-4">
            Each answer this widget gives costs you ${usd(billing.feeUsd)} from your balance, up to a daily cap. Spent
            today: ${usd(billing.spentTodayUsd)} of ${usd(billing.effectiveDailyCapUsd)}. Visitors see &ldquo;This
            assistant is unavailable right now.&rdquo; while it is paused.
          </Text>
          <form
            className="flex flex-col sm:flex-row sm:items-end gap-3"
            onSubmit={(event: React.FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              save(draft.trim() === '' ? null : draft.trim());
            }}
          >
            <label className="flex flex-col gap-1 text-sm text-gray-700 dark:text-gray-300">
              Daily cap (USD)
              <Input
                name="dailyCapUsd"
                inputMode="decimal"
                placeholder={`Default (${usd(billing.defaultDailyCapUsd)}/day)`}
                value={draft}
                onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)}
                aria-describedby="widget-cap-hint"
              />
            </label>
            <Button type="submit" color="indigo" disabled={saving}>
              {saving ? 'Saving…' : 'Save cap'}
            </Button>
            {billing.dailyCapUsd && (
              <Button type="button" plain disabled={saving} onClick={() => save(null)}>
                Use default
              </Button>
            )}
          </form>
          <p id="widget-cap-hint" className="mt-2 text-xs text-gray-500 dark:text-gray-400">
            At least ${usd(billing.feeUsd)}; leave empty for the default ${usd(billing.defaultDailyCapUsd)}/day.
          </p>
          {message && (
            <p className={`mt-2 text-sm ${message.type === 'error' ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`} role="status">
              {message.text}
            </p>
          )}
        </>
      )}
    </div>
  );
}
