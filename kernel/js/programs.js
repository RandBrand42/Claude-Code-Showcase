/* KERNEL - programs.js : the tutorial programs offered in the picker. Each is a complete Kern program; `tip` says what to watch.
 * opts are VM options for the demo (the garbage demo lowers the GC threshold so a collection happens within a few hundred steps). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Kernel = root.Kernel || {}; root.Kernel.programs = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const list = [
    {
      id: 'tree', title: 'Linked list and tree', short: 'Heap graph', blurb: 'Objects linked by references, built by a recursive function.',
      tip: 'Watch the Heap panel: each new object pulses as it is allocated. Step Into (F11) the insert calls and see the call stack grow.',
      src: `// A linked list and a binary search tree. Watch the heap graph grow.
class Node {
  constructor(value) {
    this.value = value;
    this.next = null;
  }
}

let head = null;
for (let i = 1; i <= 3; i++) {
  const node = new Node(i * 10);
  node.next = head;
  head = node;
}

function insert(tree, value) {
  if (tree == null) {
    return { value: value, left: null, right: null };
  }
  if (value < tree.value) {
    tree.left = insert(tree.left, value);
  } else {
    tree.right = insert(tree.right, value);
  }
  return tree;
}

let tree = null;
for (const v of [50, 30, 70, 20, 40, 60]) {
  tree = insert(tree, v);
}

function walk(t, out) {
  if (t == null) return out;
  walk(t.left, out);
  out.push(t.value);
  walk(t.right, out);
  return out;
}
print(walk(tree, []));
`,
    },
    {
      id: 'hello', title: 'Hello, Kernel', short: 'Basics', blurb: 'Variables, a loop, a template string and a function.',
      tip: 'Press F11 (or Step) to run one statement at a time. Try Step Back (Alt+Left) to rewind: the console un-prints.',
      src: `// Welcome to Kern: a small JavaScript-flavoured language.
// Step through this and watch every panel react.
let name = "Kernel";
const greeting = \`Hello, \${name}!\`;
print(greeting);

let total = 0;
for (let i = 1; i <= 5; i++) {
  total += i * i;
  print("i =", i, "running total =", total);
}

function shout(text) {
  return text.toUpperCase() + "!";
}
print(shout("bytecode all the way down"));
`,
    },
    {
      id: 'fib', title: 'Fibonacci recursion', short: 'Call stack', blurb: 'Every call pushes a frame. See the stack grow and unwind.',
      tip: 'Step Into (F11) repeatedly: each fib() call adds a frame to the Call Stack. Set a breakpoint on the return line and press Run.',
      src: `// Recursion: every call pushes a frame onto the call stack.
function fib(n) {
  if (n < 2) {
    return n;
  }
  return fib(n - 1) + fib(n - 2);
}

print("fib(5) =", fib(5));
print("fib(10) =", fib(10));
`,
    },
    {
      id: 'closures', title: 'Closures and upvalues', short: 'Upvalues', blurb: 'Captured variables live in heap cells shared by closures.',
      tip: 'Look for the small "cell" objects in the heap graph: closures point at the variables they captured.',
      src: `// A variable captured by an inner function lives in a heap "cell" (an upvalue).
function makeCounter(start, step) {
  let count = start;
  return function () {
    count += step;
    return count;
  };
}

const a = makeCounter(0, 1);
const b = makeCounter(100, 10);
print(a(), a(), a());
print(b(), b());

// Each loop iteration gets its own cell for i:
const fns = [];
for (let i = 0; i < 3; i++) {
  fns.push(() => i * i);
}
print(fns.map(f => f()));
`,
    },
    {
      id: 'gc', title: 'Garbage factory', short: 'Garbage collector', blurb: 'Most objects die young. Watch the mark and sweep phases.',
      tip: 'Press Collect (G) to watch the collector mark everything reachable from the roots, then sweep the rest. The automatic threshold is low here.',
      opts: { gcThreshold: 40 },
      src: `// Garbage factory: most objects are used once and dropped.
let keep = [];

function makeGarbage(n) {
  let scratch = [];
  for (let i = 0; i < n; i++) {
    scratch.push({ id: i, tag: [i, i * 2] });
  }
  return scratch.length;
}

for (let round = 1; round <= 6; round++) {
  makeGarbage(6);
  keep.push({ round: round });
  print("round", round, "kept", keep.length);
}

// A cycle that nothing points to any more is still garbage:
let a = { name: "a" };
let b = { name: "b", peer: a };
a.peer = b;
a = null;
b = null;
print("cycle released");
`,
    },
    {
      id: 'mandelbrot', title: 'ASCII Mandelbrot', short: 'Throughput', blurb: 'Pure arithmetic: hundreds of thousands of instructions.',
      tip: 'Drag the speed slider to the right and press Run. The timeline lets you scrub through the whole computation, backwards included.',
      src: `// The Mandelbrot set, printed with ASCII shading.
const palette = " .:-=+*#%@";
const width = 56;
const height = 20;
const limit = 30;

for (let py = 0; py < height; py++) {
  let row = "";
  for (let px = 0; px < width; px++) {
    const cr = (px / width) * 3.2 - 2.1;
    const ci = (py / height) * 2.2 - 1.1;
    let zr = 0;
    let zi = 0;
    let n = 0;
    while (n < limit && zr * zr + zi * zi <= 4) {
      const t = zr * zr - zi * zi + cr;
      zi = 2 * zr * zi + ci;
      zr = t;
      n++;
    }
    row += palette[floor(n * 9 / limit)];
  }
  print(row);
}
`,
    },
    {
      id: 'errors', title: 'Exceptions', short: 'try / catch', blurb: 'Errors unwind the stack to the nearest catch; one is left uncaught.',
      tip: 'Step into parseAge and watch the throw unwind two frames at once. The last line fails on purpose: the debugger stops at the instruction.',
      expectError: true,
      src: `// Exceptions unwind the call stack to the nearest catch.
function parseAge(text) {
  const n = num(text);
  if (n != n) {
    throw Error("not a number: " + text);
  }
  if (n < 0) {
    throw Error("negative age: " + n);
  }
  return n;
}

function safeAge(text) {
  try {
    return parseAge(text);
  } catch (e) {
    print("caught ->", e.message);
    return -1;
  }
}

print(safeAge("42"));
print(safeAge("abc"));
print(safeAge("-5"));

// Built-in runtime errors can be caught too:
try {
  const items = [1, 2, 3];
  items[7] = 1;
} catch (e) {
  print(e.name + ": " + e.message);
}

// This one is not caught: execution stops at the failing instruction.
print(10 / 0);
`,
    },
    {
      id: 'sorting', title: 'Sorting', short: 'Arrays', blurb: 'Insertion sort by hand, then the built-in merge sort.',
      tip: 'Watch the array in the Heap panel change in place. Scrub the timeline to replay any comparison.',
      src: `// Insertion sort, one shift at a time.
function insertionSort(a) {
  for (let i = 1; i < a.length; i++) {
    const key = a[i];
    let j = i - 1;
    while (j >= 0 && a[j] > key) {
      a[j + 1] = a[j];
      j--;
    }
    a[j + 1] = key;
  }
  return a;
}

const data = [7, 3, 9, 1, 8, 2, 5];
print("before:", data);
insertionSort(data);
print("after: ", data);

// The standard library has a stable merge sort written in Kern itself:
print([5, 2, 9, 1].sort((x, y) => y - x));
`,
    },
    {
      id: 'classes', title: 'Classes and inheritance', short: 'Classes', blurb: 'Methods, this, extends and super.',
      tip: 'Step into describe(): this.area() dispatches to the subclass method. Class objects and instances show up in the heap graph.',
      src: `class Shape {
  constructor(name) {
    this.name = name;
  }
  area() {
    return 0;
  }
  describe() {
    return this.name + " with area " + round(this.area() * 100) / 100;
  }
}

class Circle extends Shape {
  constructor(r) {
    super("circle");
    this.r = r;
  }
  area() {
    return PI * this.r ** 2;
  }
}

class Rect extends Shape {
  constructor(w, h) {
    super("rect");
    this.w = w;
    this.h = h;
  }
  area() {
    return this.w * this.h;
  }
}

const shapes = [new Circle(2), new Rect(3, 4)];
for (const s of shapes) {
  print(s.describe());
}
`,
    },
  ];
  return { list, byId: (id) => list.find((p) => p.id === id) || null };
});
