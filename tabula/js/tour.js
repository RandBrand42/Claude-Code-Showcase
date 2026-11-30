/* TABULA - tour.js : the guided tour, twelve queries over the bookshop dataset. Each says what to look at in the result and the plan. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Tabula = root.Tabula || {}; root.Tabula.tour = factory(); }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  return [
    { title: 'The most expensive books', tab: 'plan', sql: 'SELECT id, title, genre, price\nFROM books\nORDER BY price DESC\nLIMIT 10;',
      note: 'No index on price, so the plan scans every book and sorts all 2,000 rows before the LIMIT keeps ten. Add an index on price with CREATE INDEX and run it again: the Sort disappears and the scan stops after ten rows.', expect: /Sort/ },
    { title: 'A primary-key lookup', tab: 'plan', sql: 'SELECT *\nFROM customers\nWHERE id = 1234;',
      note: 'The optimiser sees an equality on a unique index and picks an Index Scan: a walk down a three-level B+tree (root, branch, leaf) and one heap fetch instead of reading 3,000 rows.', expect: /Index Scan using pk_customers/ },
    { title: 'Selective or not? The index decides', tab: 'plan', sql: "SELECT count(*)\nFROM orders\nWHERE order_date >= '2026-11-01';",
      note: "About 1 in 50 orders is this recent, so the date index wins. Change the date to '2022-01-01' (every order) and the same query flips to a sequential scan: reading everything through the index would cost more than reading the table once.", expect: /Index Scan using idx_orders_date/ },
    { title: 'Three tables, one cheap plan', tab: 'plan', sql: "SELECT c.name, o.order_date, b.title, oi.qty\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nJOIN order_items oi ON oi.order_id = o.id\nJOIN books b ON b.id = oi.book_id\nWHERE c.id = 17\nORDER BY o.order_date, b.title\nLIMIT 15;",
      note: 'Written customers-first, but the optimiser orders the joins by estimated size: it starts from the one customer and probes the other three tables through their indexes (Index Nested Loop). Try SET join_method = hash and compare the estimated cost.', expect: /Index Nested Loop/ },
    { title: 'Revenue by country', tab: 'plan', sql: 'SELECT c.country, count(*) AS orders, round(sum(o.total)) AS revenue\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nWHERE o.status <> \'cancelled\'\nGROUP BY c.country\nORDER BY revenue DESC;',
      note: 'All 14,000 orders meet all 3,000 customers: a Hash Join builds a table from the smaller side and streams the larger one past it, then a HashAggregate groups the result.', expect: /Hash/ },
    { title: 'A running total per customer', tab: 'results', sql: 'SELECT customer_id, order_date, total,\n       sum(total) OVER (PARTITION BY customer_id ORDER BY order_date, id) AS running_total,\n       row_number() OVER (PARTITION BY customer_id ORDER BY order_date, id) AS nth_order\nFROM orders\nWHERE customer_id <= 3\nORDER BY customer_id, order_date, id;',
      note: 'Window functions compute per row without collapsing rows. The default frame is "from the start of the partition to the current row (and its peers)", which is what makes sum() a running total.', expect: /WindowAgg/ },
    { title: 'The three priciest books in every genre', tab: 'results', sql: 'SELECT genre, title, price, rk\nFROM (\n  SELECT genre, title, price,\n         rank() OVER (PARTITION BY genre ORDER BY price DESC) AS rk\n  FROM books\n) ranked\nWHERE rk <= 3\nORDER BY genre, rk;',
      note: 'rank() leaves ties sharing a rank, so a genre can show more than three rows. A derived table is needed because WHERE cannot see window results.', expect: /WindowAgg/ },
    { title: 'A correlated subquery', tab: 'plan', sql: 'SELECT c.id, c.name, c.country\nFROM customers c\nWHERE EXISTS (\n  SELECT 1 FROM orders o\n  WHERE o.customer_id = c.id AND o.total > 250\n)\nORDER BY c.id\nLIMIT 20;',
      note: 'The SubPlan runs once per customer, but its predicate o.customer_id = c.id becomes an index probe, so each run is a handful of page reads. Look at "loops" on the subplan scan.', expect: /SubPlan/ },
    { title: 'Month over month with a CTE', tab: 'results', sql: "WITH monthly AS (\n  SELECT substr(order_date, 1, 7) AS month, round(sum(total)) AS revenue\n  FROM orders\n  GROUP BY 1\n)\nSELECT month, revenue,\n       revenue - lag(revenue) OVER (ORDER BY month) AS change\nFROM monthly\nORDER BY month DESC\nLIMIT 12;",
      note: 'The CTE is a named subquery computed once; lag() then looks one row back in month order.', expect: /WindowAgg/ },
    { title: 'A recursive CTE: the Collatz walk from 27', tab: 'results', sql: 'WITH RECURSIVE walk(n, step) AS (\n  SELECT 27, 0\n  UNION ALL\n  SELECT CASE WHEN n % 2 = 0 THEN n / 2 ELSE 3 * n + 1 END, step + 1\n  FROM walk\n  WHERE n <> 1\n)\nSELECT count(*) AS steps, max(n) AS peak FROM walk;',
      note: 'A recursive CTE feeds each round of output back in as the next round of input until nothing new appears. 27 takes 111 steps and reaches 9,232 on the way down to 1.', expect: /Recursive Union/ },
    { title: 'Set operations: fiction authors who never wrote poetry', tab: 'results', sql: "SELECT count(*) AS authors FROM (\n  SELECT author_id FROM books WHERE genre = 'fiction'\n  EXCEPT\n  SELECT author_id FROM books WHERE genre = 'poetry'\n) only_fiction;",
      note: 'EXCEPT removes duplicates and keeps rows from the left that never appear on the right. UNION and INTERSECT work the same way with a hash set underneath.', expect: /Except/ },
    { title: 'When the optimiser is wrong', tab: 'plan', sql: "SELECT *\nFROM customers\nWHERE country = 'NO' AND city = 'Oslo';",
      note: 'Country and city are not independent: every Oslo customer lives in NO. The optimiser multiplies the two selectivities and under-estimates by about 25x. The red node marks the bad estimate (est vs actual rows).', expect: /Seq Scan|Index Scan/ },
  ];
});
