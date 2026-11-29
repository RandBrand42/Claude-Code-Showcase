// Gridline: tokenizer, Pratt parser, reference shifting, A1 helpers, CSV parser.   node gridline/tests/formula.test.mjs
import { runner, refs, formula, csv } from './_h.mjs';
const t = runner('formula');
const toks = (s) => formula.tokenize(s).filter((x) => x.t !== 'ws');

// ---- A1 helpers
t.eq(refs.colName(0), 'A', 'col 0'); t.eq(refs.colName(25), 'Z', 'col 25'); t.eq(refs.colName(26), 'AA', 'col 26'); t.eq(refs.colName(701), 'ZZ', 'col 701'); t.eq(refs.colName(702), 'AAA', 'col 702'); t.eq(refs.colName(16383), 'XFD', 'last col');
t.eq(refs.colIndex('XFD'), 16383, 'XFD index'); t.eq(refs.colIndex('XFE'), -1, 'XFE invalid'); t.eq(refs.colIndex('ab'), 27, 'lowercase');
t.eq(JSON.stringify(refs.parseCell('$B$3')), JSON.stringify({ r: 2, c: 1, ac: true, ar: true }), 'parseCell'); t.eq(refs.parseCell('B3').ar, false, 'relative row'); t.eq(refs.parseCell('A0'), null, 'row 0 invalid');
const k = refs.key(5, 99999, 12); t.eq([refs.keySheet(k), refs.keyRow(k), refs.keyCol(k)], [5, 99999, 12], 'key round trip');
t.eq(refs.key(511, refs.MAXROW - 1, refs.MAXCOL - 1) < Number.MAX_SAFE_INTEGER, true, 'keys fit in 2^53');

// ---- tokenizer
t.eq(toks('=SUM(A1:B2,3)').map((x) => x.t), ['op', 'func', 'lp', 'ref', 'comma', 'num', 'rp'], 'token kinds');
const r1 = toks('$A$1')[0].ref; t.eq([r1.c1, r1.r1, r1.ac1, r1.ar1, r1.kind], [0, 0, true, true, 'cell'], '$A$1');
const r2 = toks('Sheet2!B3:C4')[0].ref; t.eq([r2.sheet, r2.r1, r2.c1, r2.r2, r2.c2, r2.kind], ['Sheet2', 2, 1, 3, 2, 'range'], 'sheet range');
const r3 = toks("'Q1 Plan'!A1")[0].ref; t.eq(r3.sheet, 'Q1 Plan', 'quoted sheet'); t.eq(toks("'It''s'!A1")[0].ref.sheet, "It's", 'escaped quote in sheet name');
t.eq(toks('A:C')[0].ref.kind, 'col', 'whole column'); t.eq(toks('2:4')[0].ref.kind, 'row', 'whole row'); t.eq(toks('$A:$A')[0].ref.ac1, true, 'abs whole col');
t.eq(toks('LOG10(5)')[0].t, 'func', 'LOG10( is a function not a cell'); t.eq(toks('LOG10')[0].t, 'ref', 'LOG10 alone is a cell reference (column LOG, row 10)'); t.eq(toks('TRUE')[0].t, 'bool', 'bool'); t.eq(toks('foo')[0].t, 'name', 'name');
t.eq(toks('"a ""q"" b"')[0].v, 'a "q" b', 'string escapes'); t.eq(toks('#DIV/0!')[0].t, 'err', 'error literal'); t.eq(toks('1.5E-3')[0].v, 0.0015, 'sci number'); t.eq(toks('.5')[0].v, 0.5, 'leading dot');
t.eq(toks('A1<=B1<>C1').map((x) => x.v).filter(Boolean).slice(0, 1), ['<='], 'two-char ops'); t.eq(toks('STDEV.P(A1)')[0].v, 'STDEV.P', 'dotted function');
t.eq(toks('"abc')[0].t, 'bad', 'unterminated string is a bad token (lenient)'); t.eq(toks('A1 + B1').length, 3, 'whitespace is dropped by the filter');
const withPos = formula.tokenize('=A1+B2'); t.eq([withPos[1].s, withPos[1].e], [1, 3], 'token positions');

// ---- parser structure
const P = (s) => formula.parse(s).ast;
t.eq(P('=1+2*3').op, '+', 'precedence: + at the root'); t.eq(P('=1+2*3').b.op, '*', 'precedence: * below');
t.eq(P('=-2^2').t, 'bin', 'unary minus binds tighter than ^'); t.eq(P('=2^3^2').a.op, '^', 'left-associative ^'); t.eq(P('=1=2<3').op, '<', 'comparison is left-assoc: (1=2)<3');
t.eq(P('=50%').t, 'pct', 'percent'); t.eq(P('=A1&B1&C1').a.op, '&', 'concat left assoc');
t.eq(P('=IF(A1,,3)').args[1].t, 'empty', 'empty argument'); t.eq(P('=PI()').args.length, 0, 'no-arg call'); t.eq(P('=SUM(1,(2+3))').args.length, 2, 'nested parens');
t.eq(formula.parse('=SUM(A1:A3)+B1+Z9').refs.length, 3, 'refs collected');
for (const bad of ['=1+', '=(1', '=SUM(1,', '=1 2', '=@', '=SUM(1))', '="open', '=*2']) t.throws(() => formula.parse(bad), 'syntax error: ' + bad);
try { formula.parse('=1+*2'); } catch (e) { t.ok(e instanceof formula.ParseError && e.pos === 3, 'ParseError carries a position'); }

// ---- shifting (copy / paste / fill)
const S = formula.shift;
t.eq(S('=A1', 1, 1), '=B2', 'relative shift'); t.eq(S('=$A$1', 5, 5), '=$A$1', 'absolute stays'); t.eq(S('=$A1+B$1', 2, 2), '=$A3+D$1', 'mixed');
t.eq(S('=SUM(A1:B2)', 1, 0), '=SUM(A2:B3)', 'range shifts'); t.eq(S('=Sheet2!A1', 1, 0), '=Sheet2!A2', 'sheet ref shifts'); t.eq(S("='Q1 Plan'!$A1", 0, 2), "='Q1 Plan'!$A1", 'quoted sheet, abs col');
t.eq(S('=A:A', 3, 1), '=B:B', 'whole column shifts columns only'); t.eq(S('=1:1', 2, 3), '=3:3', 'whole row shifts rows only'); t.eq(S('=A1', -1, 0), '=#REF!', 'off the top becomes #REF!');
t.eq(S('=B1+"A1"', 1, 0), '=B2+"A1"', 'strings are not references'); t.eq(S('=LOG10(A1)', 1, 0), '=LOG10(A2)', 'function names untouched'); t.eq(S('=SUM( A1 , B1 )', 1, 0), '=SUM( A2 , B2 )', 'spacing preserved');
t.eq(S('hello', 1, 1), 'hello', 'non-formula text untouched'); t.eq(S('=A1', 0, 0), '=A1', 'zero shift');

// ---- pointing mode helper
t.eq(formula.canPoint('=SUM(', 5), true, 'after ('); t.eq(formula.canPoint('=A1+', 4), true, 'after +'); t.eq(formula.canPoint('=A1', 3), false, 'after a ref'); t.eq(formula.canPoint('=', 1), true, 'after ='); t.eq(formula.canPoint('=SUM(A1,', 8), true, 'after comma');

// ---- CSV
t.eq(csv.parse('a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']], 'crlf'); t.eq(csv.parse('a,"b,c","d""e"\n'), [['a', 'b,c', 'd"e']], 'quotes'); t.eq(csv.parse('"x\ny",2'), [['x\ny', '2']], 'embedded newline');
t.eq(csv.parse('a;b\n1;2'), [['a', 'b'], ['1', '2']], 'semicolon detected'); t.eq(csv.parse('a\tb\n1\t2'), [['a', 'b'], ['1', '2']], 'tab detected'); t.eq(csv.parse('﻿a,b'), [['a', 'b']], 'BOM stripped'); t.eq(csv.parse('a,,c\n,,'), [['a', '', 'c'], ['', '', '']], 'empty fields');
t.eq(csv.stringify([['a', 'b,c'], ['d"e', 'f\ng']]), 'a,"b,c"\r\n"d""e","f\ng"', 'stringify quoting'); t.eq(csv.parse(csv.stringify([['x y', ' lead', 'q"q', 'a,b', 'n\nl', '']])), [['x y', ' lead', 'q"q', 'a,b', 'n\nl', '']], 'stringify/parse inverse');
t.done();
