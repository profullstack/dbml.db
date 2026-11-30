import { createGateway } from '@profullstack/x402-gateway';

/**
 * The paid tier. Over the free rate limit, a caller is offered a day pass
 * ($1 by default, USDC over x402 or CoinPay checkout) instead of a bare 429.
 * Needs a scoped CoinPay key (payments:create) and an EVM payout address;
 * without them the throttle answers 429 and the free tier is all there is.
 */
export function createPaywall(env = process.env) {
  const apiKey = env.COINPAY_X402_KEY;
  const payTo = env.CRAWL_PAY_TO;
  if (!apiKey || !payTo) return null;
  return createGateway({
    siteUrl: (env.SITE_URL || 'https://dbml.db.pit.world').replace(/\/$/, ''),
    coinpay: { apiKey },
    payTo,
    priceCents: Number(env.PASS_PRICE_CENTS || 100),
    passMinutes: 1440,
    contact: 'mailto:hello@profullstack.com',
    // API and MCP calls are what we sell; the gateway's crawler rules stay off
    // the page routes, which only the throttle meters.
    appPaths: ['/health', '/docs', '/llms.txt'],
  });
}
