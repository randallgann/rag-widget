/** The four source fields of a transcribe / add-sources request. */
export interface SourceFields {
  url?: string;
  urls?: string[];
  channel_url?: string;
  channel_urls?: string[];
}

/**
 * The request's sources as one de-duplicated list: url, urls, channel_url and channel_urls are
 * interchangeable (each entry is parsed by parseYouTubeUrl as a video, channel, handle or
 * playlist, whatever field it came in). Ingest expands exactly this list, and the x402 R14 cap
 * classifies exactly this list.
 */
export function sourceList(input: SourceFields): string[] {
  const sources = [
    input.url,
    ...(Array.isArray(input.urls) ? input.urls : []),
    input.channel_url,
    ...(Array.isArray(input.channel_urls) ? input.channel_urls : []),
  ]
    .filter((s): s is string => typeof s === 'string')
    .map(s => s.trim())
    .filter(s => s.length > 0);
  return Array.from(new Set(sources));
}
