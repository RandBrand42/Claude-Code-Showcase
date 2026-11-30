/* CHRONICLE - seed.js : the invented project the whole app plays with ("Tally", a tiny statistics library), the seeded history of the
 * playground repository, and the scripted history used by the "play a scripted history" demo. Everything here is mock data. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./repo.js'), require('./commands.js'));
  else { root.Chron = root.Chron || {}; root.Chron.seed = factory(root.Chron.repo, root.Chron.commands); }
})(typeof window !== 'undefined' ? window : globalThis, function (R, C) {
  'use strict';
  const FILES = {
    'README.md': '# Tally\n\nA tiny statistics library for small scripts.\n\n```js\nconst { mean } = require("tally");\nmean([1, 2, 3]); // 2\n```\n',
    'package.json': '{\n  "name": "tally",\n  "version": "0.1.0",\n  "main": "src/index.js",\n  "license": "MIT"\n}\n',
    '.gitignore': 'node_modules/\n*.log\n',
    'src/stats.js': 'function mean(xs) {\n  let total = 0;\n  for (const x of xs) total += x;\n  return total / xs.length;\n}\n\nfunction median(xs) {\n  const s = xs.slice().sort((a, b) => a - b);\n  const mid = Math.floor(s.length / 2);\n  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;\n}\n\nmodule.exports = { mean, median };\n',
    'src/format.js': 'function formatNumber(n, digits = 2) {\n  return n.toFixed(digits);\n}\n\nmodule.exports = { formatNumber };\n',
    'src/index.js': 'module.exports = Object.assign({}, require("./stats"), require("./format"));\n',
    'test/stats.test.js': 'const assert = require("assert");\nconst { mean, median } = require("../src");\n\nassert.strictEqual(mean([1, 2, 3]), 2);\nassert.strictEqual(median([3, 1, 2]), 2);\nconsole.log("ok");\n',
  };
  const T0 = 1795000000; // 2026-11-18 10:26:40 UTC: every seeded commit is dated relative to this
  /** A runner that executes git/shell lines with a fixed clock so seeded hashes are the same on every load. */
  function runner(repo, sh, startTs) {
    let ts = startTs || T0;
    return {
      repo,
      at(t) { ts = t; },
      run(line, gap) { ts += gap === undefined ? 1800 : gap; repo.env = { GIT_AUTHOR_DATE: `${ts} +0000`, GIT_COMMITTER_DATE: `${ts} +0000` }; const r = sh.run(line); repo.env = {}; return r; },
      write(path, text, gap) { repo.writeFile(path, text); },
      get ts() { return ts; },
    };
  }
  const ensureDirsOk = (repo, path, text) => repo.writeFile(path, text);

  /** The default playground: a lived-in repository with branches, a merge, a tag, and a few uncommitted changes. */
  function createPlayground(repo, sh) {
    const x = runner(repo, sh), w = (p, t) => ensureDirsOk(repo, p, t), g = (l, gap) => x.run(l, gap);
    x.at(T0 - 86400 * 9);
    for (const k of ['README.md', 'package.json', '.gitignore']) w(k, FILES[k]);
    g('git add .'); g('git commit -m "Initial commit: README and package manifest"');
    w('src/stats.js', FILES['src/stats.js']); w('src/index.js', FILES['src/index.js']); g('git add src'); g('git commit -m "Add mean and median"');
    w('src/stats.js', FILES['src/stats.js'].replace('module.exports = { mean, median };', 'function mode(xs) {\n  const counts = new Map();\n  for (const x of xs) counts.set(x, (counts.get(x) || 0) + 1);\n  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];\n}\n\nmodule.exports = { mean, median, mode };'));
    g('git commit -am "Add mode"');
    g('git switch -c feature/variance');
    w('src/stats.js', B().text(repo.work.get('src/stats.js').data).replace('module.exports = { mean, median, mode };', 'function variance(xs) {\n  const m = mean(xs);\n  return mean(xs.map((x) => (x - m) ** 2));\n}\n\nmodule.exports = { mean, median, mode, variance };'));
    g('git commit -am "Add variance"');
    w('src/stats.js', B().text(repo.work.get('src/stats.js').data).replace('module.exports = { mean, median, mode, variance };', 'function stddev(xs) {\n  return Math.sqrt(variance(xs));\n}\n\nmodule.exports = { mean, median, mode, variance, stddev };'));
    g('git commit -am "Add standard deviation"');
    g('git switch main');
    w('test/stats.test.js', FILES['test/stats.test.js']); g('git add test'); g('git commit -m "Add first tests"');
    w('src/format.js', FILES['src/format.js']); g('git add src/format.js'); g('git commit -m "Add number formatting helper"');
    g('git tag -a v0.1.0 -m "First release"');
    g('git switch -c docs'); w('docs/usage.md', '# Using Tally\n\nRequire the package and call the functions you need.\n'); g('git add docs'); g('git commit -m "Write a short usage guide"');
    w('docs/usage.md', '# Using Tally\n\nRequire the package and call the functions you need.\n\n## Statistics\n\n`mean`, `median` and `mode` take an array of numbers.\n'); g('git commit -am "Document the statistics functions"');
    g('git switch main');
    w('src/format.js', 'function formatNumber(n, digits = 2) {\n  return n.toFixed(digits);\n}\n\nfunction formatPercent(n) {\n  return (n * 100).toFixed(1) + "%";\n}\n\nmodule.exports = { formatNumber, formatPercent };\n'); g('git commit -am "Add percent formatting"');
    g('git merge feature/variance -m "Merge branch \'feature/variance\'"');
    g('git switch -c fix/empty-input'); w('src/stats.js', B().text(repo.work.get('src/stats.js').data).replace('function mean(xs) {\n', 'function mean(xs) {\n  if (!xs.length) return NaN;\n')); g('git commit -am "Return NaN for the mean of an empty list"');
    g('git switch main');
    w('README.md', FILES['README.md'] + '\n## Status\n\nEarly days: the API may change.\n'); g('git commit -am "Note the project status in the README"');
    // a lived-in work tree: one modified file, one staged change, one new file
    w('src/format.js', B().text(repo.work.get('src/format.js').data).replace('toFixed(digits)', 'toFixed(digits).replace(/\\.0+$/, "")'));
    w('docs/notes.md', '# Notes\n\n- think about weighted means\n');
    w('README.md', B().text(repo.work.get('README.md').data) + '\nSee docs/usage.md.\n'); g('git add README.md', 0);
    repo.emit({ type: 'seed' });
    return repo;
  }
  const B = () => (typeof window !== 'undefined' ? window.Chron.bytes : require('./bytes.js'));

  // ---------------------------------------------------------------- the scripted history (demo)
  const DEMO = [
    ['say', 'A whole project history in one minute: every command runs in the real engine.'],
    ['sh', 'git init'],
    ['sh', 'echo "# Tally\\n\\nA tiny statistics library." > README.md'],
    ['sh', 'echo "function mean(xs) {\\n  let t = 0;\\n  for (const x of xs) t += x;\\n  return t / xs.length;\\n}\\nmodule.exports = { mean };" > stats.js'],
    ['sh', 'git add .'], ['sh', 'git commit -m "Initial commit"'],
    ['say', 'A branch is only a label: creating one adds no commit.'],
    ['sh', 'git switch -c feature/median'],
    ['sh', 'echo "function median(xs) {\\n  const s = xs.slice().sort((a, b) => a - b);\\n  const m = s.length >> 1;\\n  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;\\n}" >> stats.js'],
    ['sh', 'git commit -am "Add median"'],
    ['sh', 'echo "// median is exported below" >> stats.js'], ['sh', 'git commit -am "Comment the exports"'],
    ['sh', 'git switch main'],
    ['say', 'main moved on meanwhile, so the histories have diverged.'],
    ['sh', 'echo "\\nSee stats.js for the API." >> README.md'], ['sh', 'git commit -am "Point the README at stats.js"'],
    ['sh', 'git merge feature/median -m "Merge branch feature/median"'],
    ['sh', 'git tag -a v0.1.0 -m "First release"'],
    ['say', 'Two people edit the same line: a merge conflict.'],
    ['sh', 'git switch -c wording'], ['sh', 'sed -i "s/tiny statistics/small statistics/" README.md'], ['sh', 'git commit -am "Reword the tagline"'],
    ['sh', 'git switch main'], ['sh', 'sed -i "s/tiny statistics/friendly statistics/" README.md'], ['sh', 'git commit -am "Make the tagline friendlier"'],
    ['sh', 'git merge wording'], ['sh', 'git diff'],
    ['sh', 'echo "# Tally\\n\\nA friendly small statistics library.\\n\\nSee stats.js for the API." > README.md'], ['sh', 'git add README.md'], ['sh', 'git commit -m "Merge branch wording"'],
    ['say', 'Rebase replays commits one by one on a new base.'],
    ['sh', 'git switch -c stddev'], ['sh', 'echo "function stddev(xs) {\\n  const m = mean(xs);\\n  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));\\n}" >> stats.js'], ['sh', 'git commit -am "Add stddev"'],
    ['sh', 'git switch main'], ['sh', 'echo "node_modules/" > .gitignore'], ['sh', 'git add .gitignore'], ['sh', 'git commit -m "Ignore node_modules"'],
    ['sh', 'git switch stddev'], ['sh', 'git rebase main'],
    ['sh', 'git switch main'], ['sh', 'git merge stddev'],
    ['say', 'Resetting moves a branch; the reflog remembers where it was.'],
    ['sh', 'git reset --hard HEAD~2'], ['sh', 'git reflog -n 4'], ['sh', 'git reset --hard HEAD@{1}'],
    ['say', 'Stash parks uncommitted work; gc packs the objects with deltas.'],
    ['sh', 'echo "// TODO: weighted mean" >> stats.js'], ['sh', 'git stash'], ['sh', 'git stash pop'], ['sh', 'git commit -am "Leave a TODO"'],
    ['sh', 'git gc'], ['sh', 'git count-objects -v'],
    ['sh', 'git log --oneline --graph --all'],
    ['say', 'That is the whole model. Click any hash to take its bytes apart.'],
  ];
  return { FILES, createPlayground, runner, DEMO, T0 };
});
