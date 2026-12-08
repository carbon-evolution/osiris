/**
 * OSIRIS — Financial markets feed fetcher (pure; no Next types).
 * Defense stocks, oil, commodities, crypto, indices via Yahoo Finance + CoinGecko,
 * plus chokepoint→commodity SCM alerts derived from the maritime feed.
 */

import { internalOrigin } from '@/lib/internalOrigin';

const DEFENSE_STOCKS = ['RTX', 'LMT', 'NOC', 'GD', 'BA', 'PLTR'];
const OIL_TICKERS = ['CL=F', 'BZ=F'];
const COMMODITY_TICKERS = ['GC=F', 'SI=F', 'HG=F', 'NG=F', 'ZW=F', 'ZC=F'];
const CRYPTO_TICKERS = ['BTC-USD', 'ETH-USD'];
const INDEX_TICKERS = ['ES=F', 'NQ=F'];

export interface Quote {
  price: number;
  change_percent: number;
  up: boolean;
}

interface Chokepoint { name?: string; risk?: string }

async function fetchYahoo(symbol: string): Promise<Quote | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=2d`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json',
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const result = data.chart?.result?.[0];
    if (!result) return null;
    const meta = result.meta;
    const closes = result.indicators?.quote?.[0]?.close || [];
    const currentPrice = meta.regularMarketPrice || closes[closes.length - 1];
    const prevClose = meta.chartPreviousClose || closes[0];
    if (!currentPrice || !prevClose) return null;
    const changePercent = ((currentPrice - prevClose) / prevClose) * 100;
    return {
      price: Math.round(currentPrice * 100) / 100,
      change_percent: Math.round(changePercent * 100) / 100,
      up: changePercent >= 0,
    };
  } catch { return null; }
}

async function fetchYahooV6(symbol: string): Promise<Quote | null> {
  try {
    const url = `https://query2.finance.yahoo.com/v6/finance/quote?symbols=${encodeURIComponent(symbol)}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const q = data.quoteResponse?.result?.[0];
    if (!q) return null;
    return {
      price: Math.round((q.regularMarketPrice || 0) * 100) / 100,
      change_percent: Math.round((q.regularMarketChangePercent || 0) * 100) / 100,
      up: (q.regularMarketChangePercent || 0) >= 0,
    };
  } catch { return null; }
}

async function fetchCoinGecko(): Promise<Record<string, Quote>> {
  try {
    const res = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true', {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return {};
    const data = await res.json();
    const result: Record<string, Quote> = {};
    if (data.bitcoin) {
      result['Bitcoin'] = {
        price: Math.round(data.bitcoin.usd * 100) / 100,
        change_percent: Math.round((data.bitcoin.usd_24h_change || 0) * 100) / 100,
        up: (data.bitcoin.usd_24h_change || 0) >= 0,
      };
    }
    if (data.ethereum) {
      result['Ethereum'] = {
        price: Math.round(data.ethereum.usd * 100) / 100,
        change_percent: Math.round((data.ethereum.usd_24h_change || 0) * 100) / 100,
        up: (data.ethereum.usd_24h_change || 0) >= 0,
      };
    }
    return result;
  } catch { return {}; }
}

async function fetchQuote(symbol: string): Promise<Quote | null> {
  let result = await fetchYahoo(symbol);
  if (!result) result = await fetchYahooV6(symbol);
  return result;
}

const COMMODITY_NAMES: Record<string, string> = {
  'GC=F': 'Gold', 'SI=F': 'Silver', 'HG=F': 'Copper',
  'NG=F': 'Natural Gas', 'ZW=F': 'Wheat', 'ZC=F': 'Corn',
};
const OIL_NAMES: Record<string, string> = { 'CL=F': 'WTI Crude', 'BZ=F': 'Brent Crude' };
const CRYPTO_NAMES: Record<string, string> = { 'BTC-USD': 'Bitcoin', 'ETH-USD': 'Ethereum' };
const INDEX_NAMES: Record<string, string> = { 'ES=F': 'S&P 500', 'NQ=F': 'Nasdaq 100' };

export interface MarketsPayload {
  stocks: Record<string, Quote>;
  oil: Record<string, Quote>;
  commodities: Record<string, Quote>;
  crypto: Record<string, Quote>;
  indices: Record<string, Quote>;
  scm_alerts: string[];
  timestamp: string;
}

export async function fetchMarkets(): Promise<MarketsPayload> {
  const [stockResults, oilResults, commodityResults, yahooResults, indexResults, cgCrypto] = await Promise.all([
    Promise.all(DEFENSE_STOCKS.map(async t => ({ symbol: t, data: await fetchQuote(t) }))),
    Promise.all(OIL_TICKERS.map(async t => ({ symbol: t, data: await fetchQuote(t) }))),
    Promise.all(COMMODITY_TICKERS.map(async t => ({ symbol: t, data: await fetchQuote(t) }))),
    Promise.all(CRYPTO_TICKERS.map(async t => ({ symbol: t, data: await fetchQuote(t) }))),
    Promise.all(INDEX_TICKERS.map(async t => ({ symbol: t, data: await fetchQuote(t) }))),
    fetchCoinGecko(),
  ]);

  const stocks: Record<string, Quote> = {};
  for (const { symbol, data } of stockResults) { if (data) stocks[symbol] = data; }
  const oil: Record<string, Quote> = {};
  for (const { symbol, data } of oilResults) { if (data) oil[OIL_NAMES[symbol] || symbol] = data; }
  const commodities: Record<string, Quote> = {};
  for (const { symbol, data } of commodityResults) { if (data) commodities[COMMODITY_NAMES[symbol] || symbol] = data; }
  const crypto: Record<string, Quote> = {};
  for (const { symbol, data } of yahooResults) { if (data) crypto[CRYPTO_NAMES[symbol] || symbol] = data; }
  for (const [name, data] of Object.entries(cgCrypto)) { if (!crypto[name]) crypto[name] = data; }
  const indices: Record<string, Quote> = {};
  for (const { symbol, data } of indexResults) { if (data) indices[INDEX_NAMES[symbol] || symbol] = data; }

  // SCM: chokepoint → commodity correlation (best-effort; maritime served from same app).
  const scm_alerts: string[] = [];
  try {
    const maritimeRes = await fetch(`${internalOrigin()}/api/maritime`, { signal: AbortSignal.timeout(3000) });
    if (maritimeRes.ok) {
      const maritimeData = (await maritimeRes.json()) as { chokepoints?: Chokepoint[] };
      const chokepoints = maritimeData.chokepoints || [];
      const hormuz = chokepoints.find((c) => c.name === 'Strait of Hormuz');
      const suez = chokepoints.find((c) => c.name === 'Suez Canal');
      const panama = chokepoints.find((c) => c.name === 'Panama Canal');
      if (hormuz && (hormuz.risk === 'CRITICAL' || hormuz.risk === 'HIGH')) {
        scm_alerts.push(`🚨 HORMUZ ${hormuz.risk}: High risk of WTI/Brent Crude price spike due to congestion.`);
      }
      if (suez && (suez.risk === 'CRITICAL' || suez.risk === 'HIGH')) {
        scm_alerts.push(`🚨 SUEZ ${suez.risk}: Potential supply chain delays impacting European markets and Energy.`);
      }
      if (panama && (panama.risk === 'CRITICAL' || panama.risk === 'HIGH')) {
        scm_alerts.push(`🚨 PANAMA ${panama.risk}: LNG and Agriculture (Corn/Wheat) shipment delays expected.`);
      }
    }
  } catch { /* maritime unreachable — alerts optional */ }

  // Total upstream failure (no quotes at all) → throw so cacheFirst keeps the last snapshot.
  const anyData = Object.keys(stocks).length + Object.keys(oil).length + Object.keys(commodities).length
    + Object.keys(crypto).length + Object.keys(indices).length;
  if (anyData === 0) throw new Error('all market sources unavailable');

  return { stocks, oil, commodities, crypto, indices, scm_alerts, timestamp: new Date().toISOString() };
}
