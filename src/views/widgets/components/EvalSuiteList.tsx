import React from 'react';

interface EvalSuiteListProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  activeRunId: string | null;
}

export const EvalSuiteList: React.FC<EvalSuiteListProps> = (_props) => (
  <div>Suite list placeholder</div>
);
