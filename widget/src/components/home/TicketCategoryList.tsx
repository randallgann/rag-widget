import React from 'react';
import type { TicketCategory } from '../../types';

export interface TicketCategoryListProps {
  categories: TicketCategory[];
  onCategoryClick: (categoryId: string) => void;
}

const ChevronIcon: React.FC = () => (
  <svg
    className="rag-ticket-category__chevron"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M9 18l6-6-6-6"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const TicketCategoryList: React.FC<TicketCategoryListProps> = ({
  categories,
  onCategoryClick,
}) => {
  const enabledCategories = categories.filter((cat) => cat.enabled);

  if (enabledCategories.length === 0) {
    return null;
  }

  return (
    <div className="rag-ticket-section">
      <div className="rag-ticket-section__title">Submit a ticket</div>
      <div className="rag-ticket-list">
        {enabledCategories.map((category) => (
          <button
            key={category.id}
            type="button"
            className="rag-ticket-category"
            onClick={() => onCategoryClick(category.id)}
            aria-label={`Submit ${category.label} ticket`}
          >
            <span className="rag-ticket-category__icon">{category.icon}</span>
            <span className="rag-ticket-category__label">{category.label}</span>
            <ChevronIcon />
          </button>
        ))}
      </div>
    </div>
  );
};
