/* TABULA - seed.js : the invented dataset, "Quill & Compass Books", generated deterministically from a seed (about 50,000 rows):
 * authors, customers, books, orders, order_items, reviews. Everything is mock data: names are assembled from word lists, e-mail addresses use
 * the reserved example.test domain. Distributions are deliberately skewed and correlated (a few very active customers, country and city go
 * together, gold tier buys more) so the optimiser's independence assumptions are sometimes visibly wrong.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./heap.js'), require('./db.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.seed = factory(root.Tabula.heap, root.Tabula.db); }
})(typeof window !== 'undefined' ? window : globalThis, function (H, DBM) {
  'use strict';
  const DDL = [
    'CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL, country TEXT, born INTEGER)',
    'CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, country TEXT, city TEXT, joined TEXT, tier TEXT, age INTEGER)',
    'CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, author_id INTEGER REFERENCES authors(id), genre TEXT, price REAL CHECK (price > 0), pages INTEGER, year INTEGER, rating REAL, stock INTEGER DEFAULT 0)',
    'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), order_date TEXT NOT NULL, status TEXT, shipping TEXT, total REAL)',
    'CREATE TABLE order_items (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, book_id INTEGER NOT NULL REFERENCES books(id), qty INTEGER, unit_price REAL)',
    'CREATE TABLE reviews (id INTEGER PRIMARY KEY, book_id INTEGER REFERENCES books(id), customer_id INTEGER REFERENCES customers(id), stars INTEGER CHECK (stars BETWEEN 1 AND 5), posted TEXT, body TEXT)',
    'CREATE INDEX idx_customers_country ON customers (country)',
    'CREATE INDEX idx_books_author ON books (author_id)',
    'CREATE INDEX idx_books_genre ON books (genre)',
    'CREATE INDEX idx_orders_customer ON orders (customer_id)',
    'CREATE INDEX idx_orders_date ON orders (order_date)',
    'CREATE INDEX idx_items_order ON order_items (order_id)',
    'CREATE INDEX idx_items_book ON order_items (book_id)',
    'CREATE INDEX idx_reviews_book ON reviews (book_id)',
  ];
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const FIRST = 'Ada Ben Cora Dev Elio Faye Gus Hana Ines Jun Kofi Lena Milo Nia Omar Pia Quin Rosa Sol Tess Uma Vik Wren Xavi Yara Zed Alma Bram Cleo Dara Emil Flor Greta Hugo Iris Jonas Kira Leo Maya Nico Orla Pablo Rhea Sami Tove Ugo Vera Wes Yuki Zoe Anika Bruno Chiara Dmitri Esme Felix Gaia Hiro Isla Jamal Keiko Lars'.split(' ');
  const LAST = 'Abbott Bergman Castillo Dumont Eriksen Fontaine Garza Haruki Ibarra Jensen Kowalski Lindqvist Moreau Novak Okafor Petrov Quist Rahman Santos Tanaka Underhill Vasquez Winters Xu Yilmaz Zhang Alvarez Brandt Chaudhry Delgado Ekström Ferreira Gallo Hoang Iyer Jovanovic Kaplan Lombardi Mbeki Nakamura Ortega Pellegrini Quintero Rossi Sorensen Torres Ueda Varga Whitfield Yoon Zielinski Arslan Baptiste Cohen Duarte Evans Fischer Gupta Hansen Ivanova'.split(' ');
  const COUNTRIES = [['US', 30, ['Austin', 'Boston', 'Denver', 'Seattle', 'Chicago']], ['GB', 12, ['Leeds', 'Bristol', 'Glasgow']], ['DE', 10, ['Köln', 'Dresden', 'Hamburg']], ['FR', 8, ['Lyon', 'Nantes', 'Lille']], ['CA', 8, ['Calgary', 'Halifax', 'Ottawa']], ['AU', 6, ['Perth', 'Adelaide']], ['IN', 6, ['Pune', 'Kochi']], ['BR', 5, ['Recife', 'Curitiba']], ['JP', 5, ['Sendai', 'Kobe']], ['NO', 4, ['Oslo', 'Bergen']], ['ZA', 3, ['Durban']], ['MX', 3, ['Puebla', 'Monterrey']]];
  const GENRES = [['fiction', 24], ['mystery', 14], ['science fiction', 11], ['fantasy', 11], ['history', 8], ['biography', 7], ['science', 6], ['cooking', 5], ['travel', 4], ['poetry', 3], ['children', 5], ['graphic novel', 2]];
  const ADJ = 'Quiet Last Golden Hidden Broken Distant Paper Winter Silver Hollow Burning Gentle Forgotten Crimson Salt Midnight Small Endless Borrowed Northern'.split(' ');
  const NOUN = 'Harbour Lantern Orchard Atlas Garden Compass Letters Station Archive Ferry Meridian Cartographer Almanac Tide Orchard Clockmaker Violin Bridge Thread Season'.split(' ');
  const BODY = ['Loved it', 'Slow start, strong finish', 'Not for me', 'Beautifully written', 'Would read again', 'A little long', 'Perfect gift', 'Great pacing', 'Disappointing ending', 'Clever and warm'];
  const wpick = (r, list) => { let t = 0; for (const x of list) t += x[1]; let u = r() * t; for (const x of list) { u -= x[1]; if (u <= 0) return x; } return list[list.length - 1]; };
  const pick = (r, a) => a[Math.floor(r() * a.length)];
  const pad = (n) => (n < 10 ? '0' : '') + n;
  const date = (day) => { const d = new Date(Date.UTC(2019, 0, 1) + day * 86400000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const round2 = (x) => Math.round(x * 100) / 100;

  /** returns { authors, customers, books, orders, order_items, reviews } row arrays */
  function generate(seed, scale) {
    scale = scale || 1; const r = rng(seed || 20261129);
    const nAuth = Math.round(300 * scale), nCust = Math.round(3000 * scale), nBook = Math.round(2000 * scale), nOrd = Math.round(14000 * scale), nRev = Math.round(3000 * scale);
    const authors = [], customers = [], books = [], orders = [], items = [], reviews = [];
    for (let i = 1; i <= nAuth; i++) authors.push([i, `${pick(r, FIRST)} ${pick(r, LAST)}`, wpick(r, COUNTRIES.map((c) => [c[0], c[1]]))[0], 1920 + Math.floor(r() * 76)]);
    const tierOf = new Array(nCust + 1);
    for (let i = 1; i <= nCust; i++) {
      const c = wpick(r, COUNTRIES.map((x) => [x, x[1]]))[0]; const name = `${pick(r, FIRST)} ${pick(r, LAST)}`;
      const u = r(), tier = u < 0.7 ? 'standard' : u < 0.92 ? 'silver' : 'gold'; tierOf[i] = tier;
      const age = Math.max(18, Math.min(84, Math.round(44 + (r() + r() + r() - 1.5) * 28)));
      customers.push([i, name, `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${i}@example.test`, c[0], pick(r, c[2]), date(Math.floor(r() * r() * 2860)), tier, age]);
    }
    const price = [0];
    for (let i = 1; i <= nBook; i++) {
      const g = wpick(r, GENRES)[0]; const p = round2(Math.round((6 + Math.exp(r() * 2.6 + (g === 'cooking' || g === 'science' ? 0.5 : 0)) * 2) * 20) / 20 - 0.05);
      price.push(p); const year = 1950 + Math.floor(Math.pow(r(), 0.45) * 77);
      books.push([i, `The ${pick(r, ADJ)} ${pick(r, NOUN)}${r() < 0.15 ? ' ' + 'II III IV'.split(' ')[Math.floor(r() * 3)] : ''}`, 1 + Math.floor(Math.pow(r(), 1.6) * nAuth), g, p, 80 + Math.floor(r() * r() * 820), year, r() < 0.1 ? null : Math.round((1 + r() * 4) * 10) / 10, Math.floor(r() * r() * 200)]);
    }
    let itemId = 1;
    for (let i = 1; i <= nOrd; i++) {
      // a few customers order a lot (power law); gold tier orders more
      let cust = 1 + Math.floor(Math.pow(r(), 2.2) * nCust); if (tierOf[cust] === 'standard' && r() < 0.25) cust = 1 + Math.floor(Math.pow(r(), 1.4) * nCust);
      const day = Math.floor(1100 + Math.pow(r(), 0.7) * (2860 - 1100)); const u = r();
      const nItems = 1 + Math.floor(r() * r() * 6 + (tierOf[cust] === 'gold' ? 1 : 0)); let total = 0;
      for (let k = 0; k < nItems; k++) { const bk = 1 + Math.floor(Math.pow(r(), 1.5) * nBook), q = 1 + Math.floor(r() * r() * 4); items.push([itemId++, i, bk, q, price[bk]]); total += q * price[bk]; }
      orders.push([i, cust, date(day), u < 0.62 ? 'delivered' : u < 0.9 ? 'shipped' : u < 0.96 ? 'pending' : 'cancelled', r() < 0.7 ? 'standard' : r() < 0.8 ? 'express' : 'pickup', round2(total)]);
    }
    for (let i = 1; i <= nRev; i++) reviews.push([i, 1 + Math.floor(Math.pow(r(), 1.5) * nBook), 1 + Math.floor(r() * nCust), 1 + Math.floor(Math.min(4.99, Math.pow(r(), 0.6) * 5)), date(1200 + Math.floor(r() * 1660)), r() < 0.2 ? null : pick(r, BODY)]);
    return { authors, customers, books, orders, order_items: items, reviews };
  }
  /** build the dataset inside an Engine (fresh database). Returns row counts and timings. */
  function build(engine, opts) {
    opts = opts || {}; const t0 = Date.now(); const s = engine.session(), db = engine.db;
    for (const q of DDL) s.execute(q);
    const t1 = Date.now(); const data = generate(opts.seed, opts.scale); const t2 = Date.now(); const counts = {};
    for (const name of ['authors', 'customers', 'books', 'orders', 'order_items', 'reviews']) { db.bulkInsert(name, data[name]); counts[name] = data[name].length; if (opts.progress) opts.progress(name); }
    for (const name of Object.keys(counts)) engine.statsFor(name);
    return { counts, total: Object.values(counts).reduce((a, b) => a + b, 0), ms: { ddl: t1 - t0, generate: t2 - t1, load: Date.now() - t2 } };
  }
  return { DDL, generate, build, rng };
});
