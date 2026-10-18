import React from 'react';
import clsx from 'clsx';

/**
 * llmexpert.io brand mark: the outline brain the landing page draws in its
 * header (Lucide `brain`, ISC licence), inlined so no icon package is needed.
 * Stroke follows `currentColor`; the default class paints it `text-primary`.
 */
export function BrainMark({ className, ...props }: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={clsx('size-6 shrink-0 text-primary', className)}
      {...props}
    >
      <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
      <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
      <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
      <path d="M17.599 6.5a3 3 0 0 0 .399-1.375" />
      <path d="M6.003 5.125A3 3 0 0 0 6.401 6.5" />
      <path d="M3.477 10.896a4 4 0 0 1 .585-.396" />
      <path d="M19.938 10.5a4 4 0 0 1 .585.396" />
      <path d="M6 18a4 4 0 0 1-1.967-.516" />
      <path d="M19.967 17.484A4 4 0 0 1 18 18" />
    </svg>
  );
}

/** Mark + PT Mono wordmark, as in the landing page's navbar. */
export function BrandLockup({
  className,
  size = 'md',
}: {
  className?: string;
  size?: 'md' | 'lg';
}) {
  return (
    <span
      className={clsx('inline-flex items-center gap-2', className)}
      aria-label="llmexpert.io"
    >
      <BrainMark className={size === 'lg' ? 'size-8' : 'size-6'} />
      <span
        className={clsx(
          'font-logo font-bold tracking-[-0.02em] text-foreground',
          size === 'lg' ? 'text-2xl' : 'text-lg'
        )}
      >
        llmexpert.io
      </span>
    </span>
  );
}
