import { Request, Response } from 'express';
import { x402Config, x402Problem } from '../../config/x402';
import { configuredHouseCollections } from '../../services/search/houseCollections';

/**
 * GET /.well-known/x402 (T3, ruling R9): a small, static description of what this deployment
 * sells over x402. The real discovery path is the Bazaar extension inside the 402 (cataloged
 * by the facilitator after a settlement); this file is the cheap, unofficial companion.
 *
 * Never advertise a price we cannot take: with x402 disabled or misconfigured (x402Problem)
 * the list is empty. Prices are per request (a quote), so none is listed here. A house-collection
 * search (TC3) is listed only when its collection is configured.
 */

export interface WellKnownResource {
  url: string;
  method: 'POST';
  network: string;
  asset: string;
  payTo: string;
  description: string;
}

export function wellKnownX402Body(env: NodeJS.ProcessEnv = process.env): { version: 2; resources: WellKnownResource[] } {
  const config = x402Config(env);
  if (!config.enabled || x402Problem(config) || !config.networkInfo || !config.payTo || !config.publicOrigin) {
    return { version: 2, resources: [] };
  }
  const common = { method: 'POST' as const, network: config.network, asset: config.networkInfo.asset, payTo: config.payTo };
  return {
    version: 2,
    resources: [
      { url: `${config.publicOrigin}/v1/transcribe`, ...common, description: 'Transcribe YouTube videos into a searchable collection; priced per quote (402 carries the amount and extra.quote_id).' },
      { url: `${config.publicOrigin}/v1/collections/{id}/query`, ...common, description: 'Ask a question of a collection you paid for; flat fee per query.' },
      ...configuredHouseCollections(env).map(house => ({
        url: `${config.publicOrigin}/v1/search/${house.slug}`,
        ...common,
        description: `${house.description}; flat fee per question, cited with video URL and start time.`,
      })),
    ],
  };
}

export const wellKnownX402 = (req: Request, res: Response) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json(wellKnownX402Body());
};
