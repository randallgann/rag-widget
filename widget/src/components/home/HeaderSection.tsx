import React from 'react';

export interface HeaderSectionProps {
  greeting: string;
  logoUrl?: string;
}

export const HeaderSection: React.FC<HeaderSectionProps> = ({
  greeting,
  logoUrl,
}) => {
  return (
    <div className="rag-home-header">
      {logoUrl && (
        <img
          src={logoUrl}
          alt="Logo"
          className="rag-home-logo"
        />
      )}
      <h2 className="rag-home-greeting">{greeting}</h2>
    </div>
  );
};
