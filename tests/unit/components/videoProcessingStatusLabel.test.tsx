/**
 * Issue #30 §0b + R1: the badge for a stored 'pending' status. A video never selected for processing
 * reads "Not processed" (zinc); one selected and waiting on a shared transcript (stage
 * 'waiting_cache') reads "Queued" (yellow). The stored value stays 'pending'; other statuses keep
 * their labels and colours.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

let mockProcessingVideos: Record<string, unknown> = {};
jest.mock('../../../src/contexts/VideoProcessingContext', () => ({
  __esModule: true,
  useVideoProcessing: () => ({ processingVideos: mockProcessingVideos }),
}));

import { VideoProcessingStatus } from '../../../src/components/video-processing-status';

beforeEach(() => {
  mockProcessingVideos = {};
});

function badge(): HTMLElement {
  return screen.getByText((_c, el) => el?.tagName === 'SPAN' && /\bbg-/.test(el.className) && el.closest('div') !== null);
}

describe('VideoProcessingStatus pending label', () => {
  it('pending (not selected) reads "Not processed" in zinc, never the raw word', () => {
    render(<VideoProcessingStatus videoId="v1" initialStatus="pending" />);
    expect(screen.getByText('Not processed')).toBeInTheDocument();
    expect(screen.queryByText(/pending/i)).toBeNull();
    expect(badge().className).toMatch(/text-zinc-700/);
    expect(badge().className).not.toMatch(/yellow/);
  });

  it('the default status (pending) reads "Not processed"', () => {
    render(<VideoProcessingStatus videoId="v1" />);
    expect(screen.getByText('Not processed')).toBeInTheDocument();
  });

  it('pending at stage waiting_cache reads "Queued" in yellow', () => {
    render(<VideoProcessingStatus videoId="v1" initialStatus="pending" initialStage="waiting_cache" />);
    expect(screen.getByText('Queued')).toBeInTheDocument();
    expect(screen.queryByText('Not processed')).toBeNull();
    expect(badge().className).toMatch(/yellow/);
  });

  it('a live pending waiting_cache entry from the context reads "Queued"', () => {
    mockProcessingVideos = { v1: { processingStatus: 'pending', processingProgress: 0, processingStage: 'waiting_cache' } };
    render(<VideoProcessingStatus videoId="v1" initialStatus="pending" />);
    expect(screen.getByText('Queued')).toBeInTheDocument();
  });

  it('pending at another stage still reads "Not processed"', () => {
    render(<VideoProcessingStatus videoId="v1" initialStatus="pending" initialStage="downloading" />);
    expect(screen.getByText('Not processed')).toBeInTheDocument();
  });

  it.each<['processing' | 'completed' | 'failed', RegExp, RegExp]>([
    ['processing', /processing/, /blue/],
    ['completed', /completed ✓/, /green/],
    ['failed', /failed ✗/, /red/],
  ])('%s keeps its label and colour', (status, label, colour) => {
    render(<VideoProcessingStatus videoId="v1" initialStatus={status} />);
    expect(badge()).toHaveTextContent(label);
    expect(badge().className).toMatch(colour);
  });
});
