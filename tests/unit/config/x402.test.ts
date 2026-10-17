import { describe, it, expect } from '@jest/globals';
import { DEFAULT_ASSETS } from '@x402/evm';
import { x402Config, x402Problem, X402_NETWORKS } from '../../../src/config/x402';
import { x402Env, PAY_TO } from '../../helpers/x402Fixtures';

// Fake PEM armour, assembled at runtime so no secret scanner mistakes this file for a key.
const PEM_ARMOUR = (edge: 'BEGIN' | 'END') => `-----${edge} EC ${'PRIVATE'} KEY-----`;

/** T3-P2: x402Config / x402Problem. Fake secret values only; asserted never to leak. */

const FAKE_KEY_ID = 'organizations/test-org/apiKeys/test-key-id-0001';
const FAKE_SECRET = `${PEM_ARMOUR('BEGIN')}\nTESTONLYnotarealkeyTESTONLYnotarealkey==\n${PEM_ARMOUR('END')}\n`;

describe('x402Config', () => {
  it('a correctly configured Sepolia deployment has no problem and defaults to x402.org, 120 s', () => {
    const config = x402Config(x402Env());
    expect(config).toMatchObject({
      enabled: true, network: 'eip155:84532', payTo: PAY_TO,
      facilitatorUrl: 'https://x402.org/facilitator', publicOrigin: 'https://llmexpert.test', maxTimeoutSeconds: 120, cdp: null,
    });
    expect(x402Problem(config)).toBeNull();
  });

  it('defaults the network to Base Sepolia and Base to the CDP facilitator; trailing slashes are stripped', () => {
    expect(x402Config(x402Env({ X402_NETWORK: undefined })).network).toBe('eip155:84532');
    expect(x402Config(x402Env({ X402_NETWORK: 'eip155:8453' })).facilitatorUrl).toBe('https://api.cdp.coinbase.com/platform/v2/x402');
    expect(x402Config(x402Env({ X402_FACILITATOR_URL: 'https://f.example/x402///' })).facilitatorUrl).toBe('https://f.example/x402');
  });

  it("only 'true' enables it", () => {
    for (const v of [undefined, '', 'TRUE', '1', 'yes', 'false']) {
      expect(x402Config(x402Env({ X402_ENABLED: v })).enabled).toBe(false);
    }
  });

  it.each([
    [{ X402_NETWORK: 'base' }, 'bad-network'],
    [{ X402_NETWORK: 'eip155:1' }, 'bad-network'],
    [{ X402_PAY_TO: undefined }, 'no-pay-to'],
    [{ X402_PAY_TO: '0x123' }, 'no-pay-to'],
    [{ X402_FACILITATOR_URL: 'http://x402.org/facilitator' }, 'no-facilitator-url'],
    [{ X402_FACILITATOR_URL: 'not a url' }, 'no-facilitator-url'],
    [{ CDP_API_KEY_ID: FAKE_KEY_ID }, 'auth-misconfigured'],
    [{ CDP_API_KEY_SECRET: FAKE_SECRET }, 'auth-misconfigured'],
    [{ X402_NETWORK: 'eip155:8453' }, 'auth-misconfigured'], // the CDP facilitator needs its key
    [{ X402_PUBLIC_ORIGIN: undefined }, 'no-public-origin'],
    [{ X402_PUBLIC_ORIGIN: 'http://llmexpert.io' }, 'no-public-origin'],
    [{ X402_PUBLIC_ORIGIN: 'https://llmexpert.io/v1' }, 'no-public-origin'],
  ] as [Record<string, string | undefined>, string][])('%p -> %s', (overrides, code) => {
    expect(x402Problem(x402Config(x402Env(overrides)))?.code).toBe(code);
  });

  it('Base with both CDP variables is configured', () => {
    const config = x402Config(x402Env({ X402_NETWORK: 'eip155:8453', CDP_API_KEY_ID: FAKE_KEY_ID, CDP_API_KEY_SECRET: FAKE_SECRET }));
    expect(x402Problem(config)).toBeNull();
    expect(config.cdp).toEqual({ apiKeyId: FAKE_KEY_ID, apiKeySecret: FAKE_SECRET.trim() });
  });

  it('an out-of-range timeout falls back to 120', () => {
    expect(x402Config(x402Env({ X402_MAX_TIMEOUT_SECONDS: '90' })).maxTimeoutSeconds).toBe(90);
    for (const v of ['0', '5', '601', 'abc', '1.5']) {
      expect(x402Config(x402Env({ X402_MAX_TIMEOUT_SECONDS: v })).maxTimeoutSeconds).toBe(120);
    }
  });

  it('no problem text ever contains a secret or the pay-to value', () => {
    const variants: Record<string, string | undefined>[] = [
      { CDP_API_KEY_ID: FAKE_KEY_ID }, { CDP_API_KEY_SECRET: FAKE_SECRET },
      { X402_NETWORK: 'eip155:8453' }, { X402_PAY_TO: 'bad' }, { X402_NETWORK: 'nope', CDP_API_KEY_ID: FAKE_KEY_ID },
    ];
    for (const v of variants) {
      const text = x402Problem(x402Config(x402Env(v)))?.text ?? '';
      expect(text).not.toBe('');
      for (const needle of [FAKE_KEY_ID, FAKE_SECRET.trim(), 'TESTONLY', PAY_TO]) {
        expect(text).not.toContain(needle);
      }
    }
  });
});

describe('the USDC network table (pineywoodsweb on-chain-verified facts)', () => {
  it('Base mainnet USDC is "USD Coin" v2; Base Sepolia USDC is "USDC" v2', () => {
    expect(X402_NETWORKS['eip155:8453']).toMatchObject({
      chainId: 8453, asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', eip712: { name: 'USD Coin', version: '2' }, money: true,
    });
    expect(X402_NETWORKS['eip155:84532']).toMatchObject({
      chainId: 84532, asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', eip712: { name: 'USDC', version: '2' }, money: false,
    });
  });

  it("agrees with @x402/evm's own default asset table (address, domain, 6 decimals)", () => {
    const table = DEFAULT_ASSETS as unknown as Record<string, { asset: string; name: string; version: string; decimals: number }[]>;
    for (const network of ['eip155:8453', 'eip155:84532']) {
      const sdk = table[network][0];
      const ours = X402_NETWORKS[network];
      expect({ asset: sdk.asset, name: sdk.name, version: sdk.version, decimals: sdk.decimals })
        .toEqual({ asset: ours.asset, name: ours.eip712.name, version: ours.eip712.version, decimals: 6 });
    }
  });
});
