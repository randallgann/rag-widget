import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TicketCategoryList } from './TicketCategoryList';
import type { TicketCategory } from '../../types';

const mockCategories: TicketCategory[] = [
  { id: 'tech', label: 'Technical Issue', icon: 'wrench', enabled: true },
  { id: 'billing', label: 'Billing Issue', icon: 'credit-card', enabled: true },
  { id: 'other', label: 'Other', icon: 'help', enabled: false },
];

describe('TicketCategoryList', () => {
  it('should render section title', () => {
    render(
      <TicketCategoryList
        categories={mockCategories}
        onCategoryClick={() => {}}
      />
    );

    expect(screen.getByText('Submit a ticket')).toBeInTheDocument();
  });

  it('should render only enabled categories', () => {
    render(
      <TicketCategoryList
        categories={mockCategories}
        onCategoryClick={() => {}}
      />
    );

    expect(screen.getByText('Technical Issue')).toBeInTheDocument();
    expect(screen.getByText('Billing Issue')).toBeInTheDocument();
    expect(screen.queryByText('Other')).not.toBeInTheDocument();
  });

  it('should call onCategoryClick with category id when clicked', () => {
    const onCategoryClick = vi.fn();
    render(
      <TicketCategoryList
        categories={mockCategories}
        onCategoryClick={onCategoryClick}
      />
    );

    fireEvent.click(screen.getByText('Technical Issue'));

    expect(onCategoryClick).toHaveBeenCalledWith('tech');
  });

  it('should render nothing when no enabled categories', () => {
    const disabledCategories: TicketCategory[] = [
      { id: 'tech', label: 'Technical Issue', icon: 'wrench', enabled: false },
    ];

    const { container } = render(
      <TicketCategoryList
        categories={disabledCategories}
        onCategoryClick={() => {}}
      />
    );

    expect(container.querySelector('.rag-ticket-section')).not.toBeInTheDocument();
  });

  it('should render nothing when categories array is empty', () => {
    const { container } = render(
      <TicketCategoryList categories={[]} onCategoryClick={() => {}} />
    );

    expect(container.querySelector('.rag-ticket-section')).not.toBeInTheDocument();
  });

  it('should have correct CSS classes', () => {
    const { container } = render(
      <TicketCategoryList
        categories={mockCategories}
        onCategoryClick={() => {}}
      />
    );

    expect(container.querySelector('.rag-ticket-section')).toBeInTheDocument();
    expect(container.querySelector('.rag-ticket-category')).toBeInTheDocument();
  });
});
