import React, { useState } from 'react';
import { CheckCircleIcon, XMarkIcon } from '@heroicons/react/16/solid';
import { Heading } from '../../../components/heading';
import { Text } from '../../../components/text';
import { Button } from '../../../components/button';

interface DemoAdoptionBannerProps {
  demoWidgetId: string;
  channelName?: string;
  onDismiss: () => void;
}

const DISMISS_KEY = 'demo_adoption_banner_dismissed';

const DemoAdoptionBanner: React.FC<DemoAdoptionBannerProps> = ({
  demoWidgetId,
  channelName,
  onDismiss,
}) => {
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  const handleDismiss = () => {
    localStorage.setItem(DISMISS_KEY, 'true');
    setDismissed(true);
    onDismiss();
  };

  const isExpired = !demoWidgetId;

  return (
    <div className="bg-card border border-primary/20 rounded-xl p-4 mb-6 flex items-start gap-4">
      <CheckCircleIcon className="w-6 h-6 text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
      <div className="flex-1 min-w-0">
        {isExpired ? (
          <>
            <Heading level={4} className="font-medium">
              Demo expired
            </Heading>
            <Text color="subtle">
              Your demo expired, but your account is ready — add your first channel to get started.
            </Text>
          </>
        ) : (
          <>
            <Heading level={4} className="font-medium">
              Your demo channel is ready
            </Heading>
            <Text color="subtle">
              {channelName
                ? `We've attached ${channelName} to your account. Full processing is running in the background — you'll get more answers as it completes.`
                : "We've attached your channel to your account. Full processing is running in the background — you'll get more answers as it completes."}
            </Text>
          </>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss demo adoption banner"
        onClick={handleDismiss}
        className="shrink-0 text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-300 transition-colors"
      >
        <XMarkIcon className="w-5 h-5" />
      </button>
    </div>
  );
};

export default DemoAdoptionBanner;
