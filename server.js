import express from 'express';
import cors from 'cors';
import NodeCache from 'node-cache';
import * as cheerio from 'cheerio';
import Parser from 'rss-parser';

const app = express();
const PORT = process.env.PORT || 3000;
const cache = new NodeCache({ stdTTL: 900 });

app.use(cors());
app.use(express.json());

const BRANDS_90S = ['Klein', 'Yeti', 'GT', 'Specialized Stumpjumper', 'Trek 950', 'Ritchey', 'Bontrager', 'Salsa', 'Bridgestone', 'Kona', 'Marin', 'Santa Cruz', 'Rocky Mountain', 'Cannondale', 'Fat Chance', 'Ibis', 'Proflex', 'Manitou', 'Gary Fisher', 'Schwinn Homegrown'];
const MODERN_UPGRADE_KEYWORDS = ['1x', 'dropper', 'tubeless', 'hope', 'paul components', 'white industries', 'chris king', 'velocity', 'maxxis', 'rebuilt', 'restored', 'upgraded', 'modern', 'refresh', 'new components', 'new drivetrain', 'restomod'];

function detectModernBuild(title, description = '') {
  const text = `${title} ${description}`.toLowerCase();
  return MODERN_UPGRADE_KEYWORDS.some(k => text.includes(k.toLowerCase()));
}

function enrichListing(listing) {
  return { ...listing, isModernBuild: detectModernBuild(listing.title, listing.description), decade: '90s' };
}

async function searchEbay(query, isDE = false) {
  const baseUrl = isDE ? 'https://www.ebay.de/sch/i.html' : 'https://www.ebay.com/sch/i.html';
  const params = new URLSearchParams({ _nkw: `${query} vintage 90s mountain bike`, _sacat: '177831', LH_TitleDesc: '1', _sop: '10' });
  try {
    const response = await fetch(`${baseUrl}?${params}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Accept': 'text/html' } });
    if (!response.ok) return [];
    const html = await response.text();
    const $ = cheerio.load(html);
    const listings = [];
    $('.s-item__wrapper').each((i, el) => {
      if (i === 0) return;
      const $item = $(el);
      const title = $item.find('.s-item__title').text().trim();
      const priceText = $item.find('.s-item__price').text().trim();
      const link = $item.find('.s-item__link').attr('href');
      const image = $item.find('.s-item__image-img').attr('src');
      const location = $item.find('.s-item__location').text().replace('from ', '').trim();
      const priceMatch = priceText.match(/[\d,.]+/);
      const price = priceMatch ? parseFloat(priceMatch[0].replace(/,/g, '')) : 0;
      if (title && title !== 'Shop on eBay' && link) {
        listings.push({ id: `ebay-${Buffer.from(link).toString('base64').slice(0, 20)}`, title, price, currency: priceText.includes('€') ? 'EUR' : 'USD', location: location || (isDE ? 'Germany' : 'USA'), url: link, image, source: 'eBay', date: new Date().toISOString(), description: '' });
      }
    });
    return listings;
  } catch (e) { console.error('eBay error:', e.message); return []; }
}

async function fetchEbayListings(brands) {
  const all = [];
  for (const brand of brands.slice(0, 5)) {
    await new Promise(r => setTimeout(r, 500));
    all.push(...await searchEbay(brand));
  }
  const seen = new Set();
  return all.filter(l => { const k = l.title.toLowerCase().slice(0, 50); if (seen.has(k)) return false; seen.add(k); return true; });
}

async function fetchPinkbikeListings() {
  const listings = [];
  for (const term of ['vintage', 'retro', '90s']) {
    try {
      await new Promise(r => setTimeout(r, 300));
      const response = await fetch(`https://www.pinkbike.com/buysell/list/?q=${term}+mountain+bike&category=2&region=3`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!response.ok) continue;
      const $ = cheerio.load(await response.text());
      $('.bsitem').each((i, el) => {
        const $item = $(el), $link = $item.find('.bsitem-title a'), title = $link.text().trim(), url = $link.attr('href');
        const priceMatch = $item.find('.bsitem-price').text().trim().match(/[\d,.]+/);
        if (title && url) listings.push({ id: `pb-${Buffer.from(url).toString('base64').slice(0, 20)}`, title, price: priceMatch ? parseFloat(priceMatch[0].replace(/,/g, '')) : 0, currency: 'USD', location: $item.find('.bsitem-location').text().trim() || 'Unknown', url: url.startsWith('http') ? url : `https://www.pinkbike.com${url}`, image: null, source: 'Pinkbike', date: new Date().toISOString(), description: '' });
      });
    } catch (e) { console.error('Pinkbike error:', e.message); }
  }
  const seen = new Set();
  return listings.filter(l => { if (seen.has(l.url)) return false; seen.add(l.url); return true; });
}

async function fetchCraigslistListings() {
  const parser = new Parser(), listings = [], cities = [{ name: 'San Francisco', url: 'sfbay' }, { name: 'Portland', url: 'portland' }];
  const keywords = ['klein', 'yeti', 'gt', 'stumpjumper', 'trek', 'ritchey', 'kona', 'cannondale', 'gary fisher'];
  const era = ['vintage', 'retro', '90s', '1990', '1991', '1992', '1993', '1994', '1995', '1996', '1997', '1998', '1999'];
  for (const city of cities) {
    try {
      await new Promise(r => setTimeout(r, 500));
      const response = await fetch(`https://${city.url}.craigslist.org/search/bia?format=rss&query=vintage+mountain+bike`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!response.ok) continue;
      const xml = await response.text();
      if (xml.includes('blocked')) continue;
      const feed = await parser.parseString(xml);
      for (const item of feed.items || []) {
        const title = item.title || '', lower = title.toLowerCase();
        if (keywords.some(k => lower.includes(k)) || era.some(e => lower.includes(e))) {
          const priceMatch = title.match(/\$\s*([\d,]+)/);
          listings.push({ id: `cl-${Buffer.from(item.link || '').toString('base64').slice(0, 20)}`, title: title.replace(/\$\s*[\d,]+/, '').trim(), price: priceMatch ? parseFloat(priceMatch[1].replace(/,/g, '')) : 0, currency: 'USD', location: city.name, url: item.link, image: null, source: 'Craigslist', date: item.isoDate || new Date().toISOString(), description: '' });
        }
      }
    } catch (e) { console.error('Craigslist error:', e.message); }
  }
  const seen = new Set();
  return listings.filter(l => { if (seen.has(l.url)) return false; seen.add(l.url); return true; });
}

async function fetchKleinanzeigenListings() {
  const listings = [], keywords = ['klein', 'yeti', 'gt', 'stumpjumper', 'trek', 'kona', 'cannondale'], era = ['vintage', 'retro', '90er', '90s', 'klassiker'];
  for (const query of ['vintage mountainbike', 'retro mtb']) {
    try {
      await new Promise(r => setTimeout(r, 500));
      const response = await fetch(`https://www.kleinanzeigen.de/s-fahrraeder/${encodeURIComponent(query)}/k0c217`, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'de-DE,de;q=0.9' } });
      if (!response.ok) continue;
      const $ = cheerio.load(await response.text());
      $('article.aditem').each((i, el) => {
        const $item = $(el), $link = $item.find('a.ellipsis'), title = $link.text().trim(), relativeUrl = $link.attr('href'), lower = title.toLowerCase();
        if (title && relativeUrl && (keywords.some(k => lower.includes(k)) || era.some(e => lower.includes(e)))) {
          const priceMatch = $item.find('.aditem-main--middle--price-shipping--price').text().trim().match(/([\d.]+)\s*€/);
          listings.push({ id: `ka-${Buffer.from(relativeUrl).toString('base64').slice(0, 20)}`, title, price: priceMatch ? parseFloat(priceMatch[1].replace(/\./g, '')) : 0, currency: 'EUR', location: $item.find('.aditem-main--top--left').text().trim() || 'Germany', url: `https://www.kleinanzeigen.de${relativeUrl}`, image: null, source: 'Kleinanzeigen', date: new Date().toISOString(), description: '' });
        }
      });
    } catch (e) { console.error('Kleinanzeigen error:', e.message); }
  }
  const seen = new Set();
  return listings.filter(l => { if (seen.has(l.url)) return false; seen.add(l.url); return true; });
}

// API Routes
app.get('/api/listings', async (req, res) => {
  const { brand, minPrice, maxPrice, source, modernOnly, search } = req.query;
  try {
    let allListings = cache.get('all_listings');
    if (!allListings) {
      console.log('Fetching fresh listings...');
      const results = await Promise.allSettled([fetchEbayListings(BRANDS_90S), fetchPinkbikeListings(), fetchCraigslistListings(), fetchKleinanzeigenListings()]);
      allListings = [];
      results.forEach(r => { if (r.status === 'fulfilled' && Array.isArray(r.value)) allListings.push(...r.value.map(enrichListing)); });
      allListings.sort((a, b) => new Date(b.date) - new Date(a.date));
      cache.set('all_listings', allListings);
      console.log(`Cached ${allListings.length} listings`);
    }
    let filtered = [...allListings];
    if (brand) filtered = filtered.filter(l => l.title.toLowerCase().includes(brand.toLowerCase()));
    if (minPrice) filtered = filtered.filter(l => l.price >= parseFloat(minPrice));
    if (maxPrice) filtered = filtered.filter(l => l.price <= parseFloat(maxPrice));
    if (source) filtered = filtered.filter(l => l.source.toLowerCase() === source.toLowerCase());
    if (modernOnly === 'true') filtered = filtered.filter(l => l.isModernBuild);
    if (search) filtered = filtered.filter(l => l.title.toLowerCase().includes(search.toLowerCase()));
    res.json({ total: filtered.length, listings: filtered, brands: BRANDS_90S });
  } catch (error) { console.error('Error:', error); res.status(500).json({ error: 'Failed to fetch' }); }
});

app.get('/api/brands', (req, res) => res.json(BRANDS_90S));
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.post('/api/refresh', (req, res) => { cache.flushAll(); res.json({ message: 'Cache cleared' }); });

// Serve HTML directly
const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>RetroRide - Vintage 90s MTB Aggregator</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    body { font-family: 'Inter', sans-serif; background: linear-gradient(135deg, #1a1a2e 0%, #16213e 50%, #0f3460 100%); min-height: 100vh; }
    .font-display { font-family: 'Bebas Neue', Impact, sans-serif; }
    .listing-card { transition: transform 0.2s ease, box-shadow 0.2s ease; }
    .listing-card:hover { transform: translateY(-4px); box-shadow: 0 12px 40px rgba(255, 107, 53, 0.2); }
    @keyframes pulse-glow { 0%, 100% { box-shadow: 0 0 5px rgba(0, 180, 162, 0.5); } 50% { box-shadow: 0 0 15px rgba(0, 180, 162, 0.8); } }
    .modern-badge { animation: pulse-glow 2s ease-in-out infinite; }
    .skeleton { background: linear-gradient(90deg, rgba(255,255,255,0.1) 25%, rgba(255,255,255,0.2) 50%, rgba(255,255,255,0.1) 75%); background-size: 200% 100%; animation: shimmer 1.5s infinite; }
    @keyframes shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
  </style>
</head>
<body>
  <div id="app"></div>
  <script>
    const BRANDS = ['Klein', 'Yeti', 'GT', 'Specialized', 'Trek', 'Ritchey', 'Bontrager', 'Salsa', 'Bridgestone', 'Kona', 'Marin', 'Santa Cruz', 'Rocky Mountain', 'Cannondale', 'Fat Chance', 'Ibis', 'Gary Fisher', 'Schwinn'];
    const SOURCE_COLORS = { 'eBay': 'bg-red-500', 'Pinkbike': 'bg-pink-500', 'Craigslist': 'bg-purple-600', 'Kleinanzeigen': 'bg-lime-500' };
    let state = { listings: [], loading: true, filters: { search: '', brand: '', source: '', modernOnly: false } };

    const demoListings = [
      { id: 'demo-1', title: '1995 Klein Attitude - Full XTR - Museum Quality', price: 2500, currency: 'USD', location: 'Portland, OR', url: '#', source: 'eBay', date: new Date().toISOString(), isModernBuild: false },
      { id: 'demo-2', title: '1993 Yeti ARC AS - Custom Build with Hope Brakes', price: 3200, currency: 'USD', location: 'Boulder, CO', url: '#', source: 'Pinkbike', date: new Date(Date.now() - 86400000).toISOString(), isModernBuild: true },
      { id: 'demo-3', title: 'GT Zaskar LE 1996 - All Original', price: 1200, currency: 'USD', location: 'San Francisco', url: '#', source: 'Craigslist', date: new Date(Date.now() - 172800000).toISOString(), isModernBuild: false },
      { id: 'demo-4', title: 'Specialized Stumpjumper M2 1994 - Restored with 1x Drivetrain', price: 1800, currency: 'EUR', location: 'Berlin', url: '#', source: 'Kleinanzeigen', date: new Date(Date.now() - 259200000).toISOString(), isModernBuild: true },
      { id: 'demo-5', title: 'Ritchey P-23 1991 - Tom Ritchey Signature', price: 4500, currency: 'USD', location: 'Seattle, WA', url: '#', source: 'eBay', date: new Date(Date.now() - 345600000).toISOString(), isModernBuild: false },
      { id: 'demo-6', title: '1997 Kona Explosif - Chris King / Paul Components Build', price: 2800, currency: 'USD', location: 'Vancouver', url: '#', source: 'Pinkbike', date: new Date(Date.now() - 432000000).toISOString(), isModernBuild: true }
    ];

    function formatPrice(p, c) { return p ? (c === 'EUR' ? '€' : '$') + p.toLocaleString() : 'Contact'; }
    function formatDate(d) { const diff = Math.floor((new Date() - new Date(d)) / 86400000); return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : diff < 7 ? diff + ' days ago' : new Date(d).toLocaleDateString(); }

    async function fetchListings() {
      state.loading = true; render();
      try {
        const p = new URLSearchParams();
        if (state.filters.search) p.append('search', state.filters.search);
        if (state.filters.brand) p.append('brand', state.filters.brand);
        if (state.filters.source) p.append('source', state.filters.source);
        if (state.filters.modernOnly) p.append('modernOnly', 'true');
        const r = await fetch('/api/listings?' + p);
        state.listings = r.ok ? (await r.json()).listings || [] : demoListings;
      } catch { state.listings = demoListings; }
      state.loading = false; render();
    }

    function render() {
      document.getElementById('app').innerHTML = \`
        <header class="bg-black/30 backdrop-blur-md border-b border-white/10 sticky top-0 z-50">
          <div class="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
            <div class="flex items-center gap-3">
              <div class="w-12 h-12 bg-gradient-to-br from-orange-500 to-teal-500 rounded-lg flex items-center justify-center">
                <svg class="w-8 h-8 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="5" cy="17" r="3"/><circle cx="19" cy="17" r="3"/><path d="M5 17L9 9L19 17M9 9L12 9L19 17"/></svg>
              </div>
              <div><h1 class="font-display text-3xl text-white">RETRORIDE</h1><p class="text-xs text-teal-400">90s MTB Aggregator</p></div>
            </div>
            <div class="flex items-center gap-4">
              <span class="text-white/60 text-sm hidden md:block">\${state.listings.length} bikes</span>
              <button onclick="handleRefresh()" class="px-4 py-2 bg-orange-500 hover:bg-orange-600 text-white rounded-lg font-medium">Refresh</button>
            </div>
          </div>
        </header>
        <div class="bg-black/20 border-b border-white/10">
          <div class="max-w-7xl mx-auto px-4 py-4 flex flex-wrap gap-4 items-center">
            <input type="text" placeholder="Search bikes..." value="\${state.filters.search}" oninput="updateFilter('search', this.value)" class="flex-1 min-w-[200px] px-4 py-2 bg-white/10 border border-white/20 rounded-lg text-white placeholder-white/50">
            <select onchange="updateFilter('brand', this.value)" class="px-4 py-2 bg-white/10 border border-white/20 rounded-lg text-white"><option value="" class="bg-gray-800">All Brands</option>\${BRANDS.map(b => '<option value="' + b + '" class="bg-gray-800"' + (state.filters.brand === b ? ' selected' : '') + '>' + b + '</option>').join('')}</select>
            <select onchange="updateFilter('source', this.value)" class="px-4 py-2 bg-white/10 border border-white/20 rounded-lg text-white"><option value="" class="bg-gray-800">All Sources</option><option value="eBay">eBay</option><option value="Pinkbike">Pinkbike</option><option value="Craigslist">Craigslist</option><option value="Kleinanzeigen">Kleinanzeigen</option></select>
            <label class="flex items-center gap-2 cursor-pointer text-white text-sm"><input type="checkbox" \${state.filters.modernOnly ? 'checked' : ''} onchange="updateFilter('modernOnly', this.checked)"> Modern Builds</label>
          </div>
        </div>
        <main class="max-w-7xl mx-auto px-4 py-8">
          \${state.loading ? '<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">' + Array(8).fill('<div class="bg-white/5 rounded-xl"><div class="h-48 skeleton"></div><div class="p-4"><div class="h-4 skeleton rounded w-3/4 mb-2"></div><div class="h-4 skeleton rounded w-1/2"></div></div></div>').join('') + '</div>' : renderListings()}
        </main>
        <footer class="bg-black/30 border-t border-white/10 py-8 mt-12 text-center"><p class="text-white/50 text-sm">RetroRide - Made for 90s MTB enthusiasts 🚵</p></footer>
      \`;
    }

    function renderListings() {
      if (!state.listings.length) return '<div class="text-center py-20"><div class="text-6xl mb-4">🔍</div><h2 class="text-2xl font-bold text-white">No bikes found</h2></div>';
      const stats = ['eBay', 'Pinkbike', 'Craigslist', 'Kleinanzeigen'].map(s => '<div class="flex items-center gap-2 bg-white/5 rounded-full px-4 py-2"><span class="w-3 h-3 rounded-full ' + SOURCE_COLORS[s] + '"></span><span class="text-white text-sm">' + s + ': ' + state.listings.filter(l => l.source === s).length + '</span></div>').join('');
      const cards = state.listings.map(l => \`<a href="\${l.url}" target="_blank" class="listing-card bg-white/5 rounded-xl overflow-hidden border border-white/10 hover:border-orange-500/50 group">
        <div class="relative h-48 bg-black/30 flex items-center justify-center text-6xl">🚵<span class="absolute top-3 left-3 px-2 py-1 text-xs font-bold text-white rounded \${SOURCE_COLORS[l.source]}">\${l.source}</span>\${l.isModernBuild ? '<span class="modern-badge absolute top-3 right-3 px-2 py-1 text-xs font-bold bg-teal-500 text-white rounded">MODERN</span>' : ''}</div>
        <div class="p-4"><h3 class="text-white font-medium line-clamp-2 mb-2 group-hover:text-orange-500">\${l.title}</h3><div class="text-2xl font-bold text-orange-500">\${formatPrice(l.price, l.currency)}</div><div class="flex justify-between mt-3 text-sm text-white/50"><span>\${l.location}</span><span>\${formatDate(l.date)}</span></div></div>
      </a>\`).join('');
      return '<div class="flex flex-wrap gap-4 mb-6">' + stats + '</div><div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">' + cards + '</div>';
    }

    let timer; function updateFilter(k, v) { state.filters[k] = v; clearTimeout(timer); timer = setTimeout(fetchListings, 300); }
    async function handleRefresh() { try { await fetch('/api/refresh', { method: 'POST' }); } catch {} fetchListings(); }
    fetchListings();
  </script>
</body>
</html>`;

app.get('*', (req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.send(HTML);
});

app.listen(PORT, () => console.log(`RetroRide running on port ${PORT}`));
