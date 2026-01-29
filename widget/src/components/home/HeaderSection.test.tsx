import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HeaderSection } from './HeaderSection';

describe('HeaderSection', () => {
  it('should render greeting text', () => {
    render(<HeaderSection greeting="Need help?" />);

    expect(screen.getByText('Need help?')).toBeInTheDocument();
  });

  it('should render logo when logoUrl is provided', () => {
    render(
      <HeaderSection
        greeting="Welcome!"
        logoUrl="https://example.com/logo.png"
      />
    );

    const logo = screen.getByAltText('Logo');
    expect(logo).toBeInTheDocument();
    expect(logo).toHaveAttribute('src', 'https://example.com/logo.png');
  });

  it('should not render logo when logoUrl is not provided', () => {
    render(<HeaderSection greeting="Hello!" />);

    expect(screen.queryByAltText('Logo')).not.toBeInTheDocument();
  });

  it('should have correct CSS class', () => {
    const { container } = render(<HeaderSection greeting="Test" />);

    expect(container.querySelector('.rag-home-header')).toBeInTheDocument();
  });
});
