// Gridline: formula evaluation against known values, one block per function family.   node gridline/tests/functions.test.mjs
import { newBook, fill, runner, ERR, Spark, functions, fmt } from './_h.mjs';
const t = runner('functions');

const wb = newBook(['S', 'Other']);
fill(wb, 'S', 'A1', [[1, 'a', 10], [2, 'b', 20], [3, 'a', 30], [4, 'c', 40], [5, 'a', 50]]);
fill(wb, 'S', 'E8', [[1, 2, 3, 4], ['w', 'x', 'y', 'z']]);
fill(wb, 'S', 'E10', [[-100, 60, 60]]);
fill(wb, 'S', 'E12', [[' padded ', 'X']]);
fill(wb, 'Other', 'A1', [[7]]);
const sid = wb.sheet('S').sid;
const used = new Set();
const ev = (src) => { for (const m of src.matchAll(/([A-Z][A-Z0-9.]*)\(/g)) used.add(m[1]); return wb.preview(sid, src); };
const E = (src, expected) => t.eq(ev(src), expected, src);
const N = (src, expected, eps) => t.near(ev(src), expected, src, eps);
const ERRS = (src, code) => t.eq(ev(src), ERR[code], src);

// ---- operators & literals
E('=1+2*3', 7); E('=(1+2)*3', 9); E('=10-2*3', 4); E('=-2^2', 4); E('=2^3^2', 64); E('=2^-1', 0.5); E('=-50%', -0.5); E('=5%', 0.05); E('=200*10%', 20);
E('="a"&"b"&1', 'ab1'); E('=1<2', true); E('="a"="A"', true); E('=1="1"', false); E('=2>=2', true); E('=1<>2', true); E('=TRUE+1', 2); E('=1E3', 1000);
ERRS('=1/0', 'DIV0'); ERRS('=1+"x"', 'VALUE'); ERRS('=UNKNOWNFN(1)', 'NAME'); ERRS('=SUM(Nope!A1)', 'REF'); ERRS('=1+NA()', 'NA'); ERRS('=#REF!+1', 'REF'); ERRS('=0^0', 'NUM');
E('=A1+B1', ERR.VALUE); E('=A1+C1', 11); E('=Other!A1*2', 14); E("='Other'!A1+1", 8); E('=$A$1+A$2+$A3', 6);

// ---- math & aggregation
E('=SUM(A1:A5)', 15); E('=SUM(A1:A5,10)', 25); E('=SUM(1,"2",TRUE)', 4); E('=SUM(B1:B5)', 0); E('=SUM(A:A)', 15); E('=SUM(1:1)', 11);
E('=PRODUCT(A1:A3)', 6); E('=SUMSQ(A1:A3)', 14); E('=AVERAGE(A1:A5)', 3); E('=MIN(C1:C5)', 10); E('=MAX(C1:C5)', 50); E('=MIN(B1:B2)', 0);
ERRS('=AVERAGE(B1:B5)', 'DIV0');
E('=COUNT(A1:C5)', 10); E('=COUNTA(A1:C5)', 15); E('=COUNTBLANK(A1:A7)', 2);
E('=COUNTIF(B1:B5,"a")', 3); E('=COUNTIF(A1:A5,">2")', 3); E('=COUNTIF(A1:A5,"<>3")', 4); E('=COUNTIF(B1:B5,"a*")', 3); E('=COUNTIF(B1:B5,"?")', 5); E('=COUNTIF(A1:A5,3)', 1);
E('=COUNTIFS(B1:B5,"a",A1:A5,">1")', 2);
E('=SUMIF(B1:B5,"a",C1:C5)', 90); E('=SUMIF(A1:A5,">3")', 9); E('=SUMIFS(C1:C5,B1:B5,"a",A1:A5,"<5")', 40);
E('=AVERAGEIF(B1:B5,"a",C1:C5)', 30); E('=AVERAGEIFS(C1:C5,B1:B5,"a",A1:A5,">1")', 40); E('=MAXIFS(C1:C5,B1:B5,"a")', 50); E('=MINIFS(C1:C5,B1:B5,"a")', 10);
E('=SUMIF(A1:A5,">1",C1:C4)', 140);   // sum_range is resized to the criteria range, as in Excel
N('=STDEV.S(A1:A5)', Math.sqrt(2.5)); N('=STDEVP(A1:A5)', Math.sqrt(2)); E('=VAR.S(A1:A5)', 2.5); E('=VAR.P(A1:A5)', 2);
E('=SUMPRODUCT(A1:A5,C1:C5)', 550); E('=SUMPRODUCT((B1:B5="a")*C1:C5)', 90); E('=SUMPRODUCT(--(A1:A5>2))', 3);
E('=ROUND(2.5,0)', 3); E('=ROUND(-2.5,0)', -3); E('=ROUND(1.2345,2)', 1.23); E('=ROUND(1234,-2)', 1200); E('=ROUND(2.675,2)', 2.68);
E('=ROUNDUP(3.14159,2)', 3.15); E('=ROUNDDOWN(3.14159,2)', 3.14); E('=ROUNDUP(-3.1,0)', -4); E('=TRUNC(-3.9)', -3);
E('=CEILING(4.2,0.5)', 4.5); E('=FLOOR(4.7,0.5)', 4.5); E('=ABS(-3)', 3); E('=SQRT(16)', 4); ERRS('=SQRT(-1)', 'NUM'); E('=POWER(2,10)', 1024);
E('=MOD(7,3)', 1); E('=MOD(-7,3)', 2); ERRS('=MOD(1,0)', 'DIV0'); E('=INT(-1.5)', -2); E('=SIGN(-9)', -1); E('=EXP(0)', 1); E('=LN(1)', 0); E('=LOG10(1000)', 3); E('=LOG(8,2)', 3); N('=PI()', Math.PI);

// ---- statistics
E('=MEDIAN(A1:A5)', 3); E('=MEDIAN(1,2,3,4)', 2.5); E('=MODE(1,2,2,3)', 2); E('=VAR(A1:A5)', 2.5); E('=VARP(A1:A5)', 2); N('=STDEV(A1:A5)', Math.sqrt(2.5)); N('=STDEV.P(A1:A5)', Math.sqrt(2));
E('=LARGE(C1:C5,2)', 40); E('=SMALL(C1:C5,2)', 20); ERRS('=LARGE(C1:C5,9)', 'NUM'); E('=RANK(30,C1:C5)', 3); E('=RANK(30,C1:C5,1)', 3); E('=PERCENTILE(A1:A5,0.25)', 2); N('=CORREL(A1:A5,C1:C5)', 1);

// ---- logic & information
E('=IF(A1>0,"y","n")', 'y'); E('=IF(1>2,"y")', false); E('=IF(TRUE,1,1/0)', 1); E('=IF(FALSE,1/0,2)', 2);
E('=IFS(A1>5,"big",A1>0,"pos")', 'pos'); ERRS('=IFS(FALSE,1)', 'NA'); E('=IFERROR(1/0,"x")', 'x'); E('=IFERROR(5,"x")', 5); E('=IFNA(NA(),9)', 9); ERRS('=IFNA(1/0,9)', 'DIV0');
E('=AND(TRUE,1,A1>0)', true); E('=AND(TRUE,FALSE)', false); E('=OR(FALSE,0)', false); E('=OR(FALSE,A1=1)', true); E('=NOT(FALSE)', true); E('=XOR(TRUE,TRUE)', false);
E('=SWITCH(2,1,"a",2,"b","z")', 'b'); E('=SWITCH(9,1,"a","z")', 'z'); E('=CHOOSE(2,"a","b","c")', 'b'); E('=TRUE()', true); E('=FALSE()', false);
E('=ISNUMBER(A1)', true); E('=ISNUMBER(B1)', false); E('=ISTEXT(B1)', true); E('=ISBLANK(A9)', true); E('=ISBLANK(A1)', false); E('=ISERROR(1/0)', true); E('=ISNA(NA())', true); E('=ISNA(1/0)', false);
E('=SUM(IF(B1:B5="a",C1:C5,0))', 90);

// ---- lookup & reference
E('=XLOOKUP("c",B1:B5,C1:C5)', 40); E('=XLOOKUP("z",B1:B5,C1:C5,"none")', 'none'); ERRS('=XLOOKUP("z",B1:B5,C1:C5)', 'NA');
E('=XLOOKUP(25,C1:C5,A1:A5,,-1)', 2); E('=XLOOKUP(25,C1:C5,A1:A5,,1)', 3); E('=XLOOKUP("a",B1:B5,C1:C5,,0,-1)', 50); E('=XLOOKUP("A*",B1:B5,C1:C5,,2)', 10); E('=XLOOKUP("B",B1:B5,C1:C5)', 20);
E('=VLOOKUP(3,A1:C5,3,FALSE)', 30); E('=VLOOKUP(3.5,A1:C5,3,TRUE)', 30); ERRS('=VLOOKUP(9,A1:C5,3,FALSE)', 'NA'); ERRS('=VLOOKUP(1,A1:C5,9,0)', 'REF');
E('=HLOOKUP(3,E8:H9,2,FALSE)', 'y'); E('=HLOOKUP(2.5,E8:H9,2)', 'x');
E('=INDEX(C1:C5,3)', 30); E('=INDEX(A1:C5,2,3)', 20); E('=SUM(INDEX(A1:C5,0,3))', 150); E('=SUM(INDEX(A1:C5,2,0))', 22); ERRS('=INDEX(A1:C5,9,1)', 'REF');
E('=MATCH("c",B1:B5,0)', 4); E('=MATCH(30,C1:C5,0)', 3); E('=MATCH(35,C1:C5,1)', 3); E('=MATCH("b*",B1:B5,0)', 2); ERRS('=MATCH(99,C1:C5,0)', 'NA');
E('=INDEX(C1:C5,MATCH("c",B1:B5,0))', 40); E('=ROW(A3)', 3); E('=COLUMN(C1)', 3); E('=ROWS(A1:C5)', 5); E('=COLUMNS(A1:C5)', 3); E('=ROW()', 1);

// ---- arrays
E('=COUNTUNIQUE(B1:B5)', 3); E('=ROWS(UNIQUE(B1:B5))', 3); E('=INDEX(SORT(C1:C5,1,-1),1)', 50); E('=SUM(FILTER(C1:C5,A1:A5>2))', 120); E('=SUM(SEQUENCE(4))', 10); E('=SUM(SEQUENCE(2,2,1,2))', 16);
t.ok(ev('=SPARKLINE(A1:A5)') instanceof Spark && ev('=SPARKLINE(A1:A5)').data.length === 5, 'SPARKLINE returns a Spark'); E('=LEN(SPARKLINE(A1:A5,"bar"))', 5);

// ---- text
E('=CONCAT("a",1,B1:B2)', 'a1ab'); E('=CONCATENATE("x","y")', 'xy'); E('=TEXTJOIN("-",TRUE,B1:B3)', 'a-b-a'); E('=LEN("hello")', 5); E('=UPPER("abC")', 'ABC'); E('=LOWER("AbC")', 'abc');
E('=PROPER("hello wORLD")', 'Hello World'); E('=TRIM(E12)', 'padded'); E('=TRIM("  a   b ")', 'a b'); E('=LEFT("abcdef",2)', 'ab'); E('=LEFT("abc")', 'a'); E('=RIGHT("abcdef",3)', 'def'); E('=MID("abcdef",2,3)', 'bcd');
E('=SUBSTITUTE("a-b-c","-","+")', 'a+b+c'); E('=SUBSTITUTE("a-b-c","-","+",2)', 'a-b+c'); E('=REPT("ab",3)', 'ababab'); E('=FIND("c","abcabc")', 3); E('=FIND("c","abcabc",4)', 6); E('=SEARCH("C","abc")', 3);
ERRS('=FIND("x","abc")', 'VALUE'); E('=EXACT("a","A")', false); E('=EXACT("a","a")', true); E('=VALUE("12.5")', 12.5); ERRS('=VALUE("abc")', 'VALUE'); E('=VALUE("$1,200")', 1200);
E('=TEXT(1234.5,"#,##0.00")', '1,234.50'); E('=TEXT(0.256,"0.0%")', '25.6%'); E('=TEXT(46000,"yyyy-mm-dd")', '2025-12-09'); E('=TEXT(46000,"mmm yyyy")', 'Dec 2025'); E('=TEXT(5,"$0.00")', '$5.00'); E('=TEXT(46000,"dddd")', 'Tuesday');

// ---- dates
const serial = (y, m, d) => fmt.ymdToSerial(y, m, d);
E('=DATE(2026,11,29)', serial(2026, 11, 29)); E('=TEXT(DATE(2026,2,30),"yyyy-mm-dd")', '2026-03-02'); E('=TEXT(DATE(2026,14,1),"yyyy-mm-dd")', '2027-02-01');
E('=YEAR(DATE(2026,11,29))', 2026); E('=MONTH(DATE(2026,11,29))', 11); E('=DAY(DATE(2026,11,29))', 29); E('=WEEKDAY(DATE(2026,11,29))', 1); E('=WEEKDAY(DATE(2026,11,29),2)', 7); E('=WEEKDAY(DATE(2026,11,30),2)', 1);
E('=TODAY()', serial(2026, 11, 29)); t.near(ev('=NOW()'), serial(2026, 11, 29) + 0.5, 'NOW'); E('=DAYS(DATE(2026,12,25),DATE(2026,11,29))', 26); E('=YEAR("2026-03-01")', 2026);
E('=DATEDIF(DATE(2020,1,15),DATE(2026,3,10),"Y")', 6); E('=DATEDIF(DATE(2020,1,15),DATE(2026,3,10),"M")', 73); E('=DATEDIF(DATE(2026,1,1),DATE(2026,1,31),"D")', 30);
E('=DATEDIF(DATE(2020,1,15),DATE(2026,3,10),"MD")', 23); E('=DATEDIF(DATE(2020,1,15),DATE(2026,3,10),"YM")', 1); E('=DATEDIF(DATE(2020,1,15),DATE(2026,3,10),"YD")', 54); ERRS('=DATEDIF(DATE(2026,3,10),DATE(2020,1,15),"Y")', 'NUM');
E('=TEXT(EDATE(DATE(2026,1,31),1),"yyyy-mm-dd")', '2026-02-28'); E('=TEXT(EDATE(DATE(2026,3,15),-3),"yyyy-mm-dd")', '2025-12-15'); E('=TEXT(EOMONTH(DATE(2026,1,15),1),"yyyy-mm-dd")', '2026-02-28'); E('=TEXT(EOMONTH(DATE(2026,1,15),0),"yyyy-mm-dd")', '2026-01-31');
E('=NETWORKDAYS(DATE(2026,11,23),DATE(2026,11,29))', 5); E('=NETWORKDAYS(DATE(2026,11,23),DATE(2026,11,29),DATE(2026,11,26))', 4); E('=NETWORKDAYS(DATE(2026,11,29),DATE(2026,11,23))', -5); E('=TEXT(WORKDAY(DATE(2026,11,27),1),"yyyy-mm-dd")', '2026-11-30');

// ---- finance
N('=NPV(0.1,100,100)', 173.553719, 1e-6); N('=IRR(E10:G10)', 0.130662386, 1e-6); ERRS('=IRR(A1:A5)', 'NUM'); N('=PMT(0.005,360,200000)', -1199.10105, 1e-6); N('=PMT(0,10,1000)', -100); N('=FV(0.05,10,-100)', 1257.789254, 1e-6); N('=PV(0.05,10,-100)', 772.173493, 1e-6);

// ---- number formats used by TEXT and cells
t.eq(fmt.format(1234567.891, '#,##0.00'), '1,234,567.89', 'fmt group'); t.eq(fmt.format(-1200, fmt.NF.usd), '-$1,200', 'fmt negative usd'); t.eq(fmt.format(2500000, fmt.NF.mil), '$2.50M', 'fmt scale'); t.eq(fmt.format(1234, fmt.NF.compact), '$1.2K', 'fmt compact');
t.eq(fmt.format(46000.75, 'mmm d, yyyy h:mm AM/PM'), 'Dec 9, 2025 6:00 PM', 'fmt datetime'); t.eq(fmt.format(0.1 + 0.2, 'General'), '0.3', 'fmt general'); t.eq(fmt.parseInput('12%').value, 0.12, 'parse pct'); t.eq(fmt.parseInput('$1,200.50').nf, '$#,##0.00', 'parse usd');
t.eq(fmt.parseInput('2026-03-01').value, serial(2026, 3, 1), 'parse date'); t.eq(fmt.editText(0.125, '0.0%'), '12.5%', 'edit pct');

// ---- coverage: how many distinct functions the formulas above exercised
const defined = functions.names.length, covered = [...used].filter((n) => functions.table[n]);
t.ok(covered.length >= 60, `at least 60 functions exercised (got ${covered.length})`);
const missing = functions.names.filter((n) => !used.has(n)); console.log(`  functions defined: ${defined}, exercised: ${covered.length}${missing.length ? ', not exercised: ' + missing.join(' ') : ''}`);
t.done();
