// OpenDocument spreadsheets (.ods, LibreOffice Calc's own format), both ways: every sheet, values and
// formulas (OpenFormula: [.A1:.B2], [$Other.C3], ";" between arguments), bold/italic/underline/strike,
// text and fill colour, alignment, wrapping, borders, number formats (number, percent, currency, date),
// column widths and row heights, merged cells, hidden rows and columns, notes and frozen rows/columns.
import { withTimelineTables } from './timelinesheet.js';
import { tidyBook } from './formulatidy.js';
import JSZip from 'jszip';
import { parseDocument } from 'htmlparser2';
import { tablesOf, plainTableRefs as rangesForTables } from './tablerefs.js';
import { colName } from './sheetnames.js';
import { CALCEXT_NS, rulesToCalcext, rulesFromCalcext } from './odscf.js';
import { ruleToOdsCondition, ruleFromOdsCondition } from './odsrules.js';
import { filterToOds, filterFromOds } from './odsfilter.js';
import { chartObject, chartFrame, chartFromObject } from './odschart.js';
import { threadFromNote, threadFromComment, linkCell } from './excel.js';
import { formulaResults } from './sheetvalues.js';

export const ODS_MIME = 'application/vnd.oasis.opendocument.spreadsheet';
// (characters XML can't hold — control characters such as CHAR(1) gives, a lone surrogate — are left out: one would
// make the whole file unreadable)
const x = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// ---- dropdowns (Sheets' list validations) as OpenDocument content validations, both ways
const MULTI = 'Several choices', MULTI_STRICT = 'Several choices (only these)'; // as in excel.js: marks a several-choices dropdown
const odsQuote = (name) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${String(name).replace(/'/g, "''")}'`);
/** A dropdown as a content validation's condition: its choices written out, or the cells they come from. */
export function validationCondition(v, sheetName) {
  if (v.type === 'checkbox') return 'of:cell-content-is-in-list("TRUE";"FALSE")';
  const src = /^(?:('(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_]*)!)?([A-Z]{1,3})(\d+):([A-Z]{1,3})(\d+)$/i.exec(String(v.source || '').trim());
  if (src) return `of:cell-content-is-in-list([$${src[1] || odsQuote(sheetName)}.$${src[2].toUpperCase()}$${src[3]}:.$${src[4].toUpperCase()}$${src[5]}])`;
  const values = (v.values || []).map(String).filter(Boolean);
  return values.length ? `of:cell-content-is-in-list(${values.map((t) => `"${t.replace(/"/g, '""')}"`).join(';')})` : null;
}
/** A content validation's condition (with whether only the choices are allowed, and its help title) as a dropdown, or null. */
export function validationFromCondition(cond, { strict = false, title = '' } = {}, sheetName = '') {
  const m = /^(?:of:|oooc:)?cell-content-is-in-list\(([\s\S]*)\)$/.exec(String(cond || '').trim());
  if (!m) return null;
  const arg = m[1].trim();
  const multi = title === MULTI || title === MULTI_STRICT;
  const only = multi ? title === MULTI_STRICT : strict;
  const r = /^\[?\$?('(?:[^']|'')+'|[^.[\]'$]+)?\.\$?([A-Z]{1,3})\$?(\d+):(?:\$?(?:'(?:[^']|'')+'|[^.[\]'$]+))?\.\$?([A-Z]{1,3})\$?(\d+)\]?$/i.exec(arg);
  if (r) {
    const sheet = r[1] ? r[1].replace(/^'|'$/g, '').replace(/''/g, "'") : '';
    const prefix = sheet && sheet !== sheetName ? `${odsQuote(sheet)}!` : '';
    return { type: 'list', source: `${prefix}${r[2].toUpperCase()}${r[3]}:${r[4].toUpperCase()}${r[5]}`, strict: only, ...(multi && { multi: true }) };
  }
  const values = [];
  const re = /"((?:[^"]|"")*)"/g;
  let q;
  while ((q = re.exec(arg))) values.push(q[1].replace(/""/g, '"').trim());
  const list = [...new Set(values.filter(Boolean))].slice(0, 200);
  if (!list.length) return null;
  if (list.length === 2 && list.every((t) => /^(TRUE|FALSE)$/i.test(t)) && new Set(list.map((t) => t.toUpperCase())).size === 2) return { type: 'checkbox' };
  return { type: 'list', values: list, strict: only, ...(multi && { multi: true }) };
}

const colIndex = (s) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
const COLOR = /^#[0-9a-f]{6}$/i;
const CELL = /^([A-Z]{1,3})(\d+)$/;

// ---- formulas ----
const REF = String.raw`\$?[A-Za-z]{1,3}\$?\d+`;
const SHEET = String.raw`(?:'(?:[^']|'')+'|[A-Za-z_][\w.]*)`;
// Function names as OpenDocument stores them, where they differ from Excel's (and Sheets'): Excel's own functions with
// COM.MICROSOFT. before them (COM.MICROSOFT.STDEV.S), the old statistics with LEGACY., and three by other names.
// Written plainly, LibreOffice shows #NAME?. (Checked against LibreOffice: each of these works only so.)
const COM_MICROSOFT = [
  'AGGREGATE', 'BETA.DIST', 'BINOM.DIST', 'BINOM.INV', 'CEILING.MATH', 'CHISQ.DIST', 'CHISQ.DIST.RT', 'CHISQ.INV', 'CHISQ.INV.RT', 'CHISQ.TEST',
  'CONCAT', 'CONFIDENCE.NORM', 'CONFIDENCE.T', 'COVARIANCE.P', 'COVARIANCE.S', 'WEIBULL.DIST', 'WORKDAY.INTL', 'Z.TEST', 'ENCODEURL', 'EXPON.DIST',
  'F.DIST', 'F.DIST.RT', 'F.INV', 'F.INV.RT', 'F.TEST', 'FLOOR.MATH', 'FORECAST.LINEAR', 'GAMMA.DIST', 'GAMMA.INV', 'HYPGEOM.DIST', 'IFS',
  'ISO.CEILING', 'LOGNORM.DIST', 'LOGNORM.INV', 'MAXIFS', 'MINIFS', 'MODE.MULT', 'MODE.SNGL', 'NEGBINOM.DIST', 'NETWORKDAYS.INTL', 'NORM.DIST',
  'NORM.INV', 'NORM.S.DIST', 'NORM.S.INV', 'PERCENTILE.EXC', 'PERCENTILE.INC', 'PERCENTRANK.EXC', 'PERCENTRANK.INC', 'POISSON.DIST', 'QUARTILE.EXC',
  'QUARTILE.INC', 'RANK.AVG', 'RANK.EQ', 'STDEV.P', 'STDEV.S', 'SWITCH', 'T.DIST', 'T.DIST.2T', 'T.DIST.RT', 'T.INV', 'T.INV.2T', 'T.TEST',
  'TEXTJOIN', 'VAR.P', 'VAR.S'];
const ODS_NAMES = new Map([
  ...COM_MICROSOFT.map((n) => [n, `COM.MICROSOFT.${n}`]),
  ...['CHIDIST', 'CHIINV', 'CHITEST', 'NORMSDIST', 'NORMSINV'].map((n) => [n, `LEGACY.${n}`]),
  ['FORMULATEXT', 'FORMULA'], ['SKEW.P', 'SKEWP'], ['ECMA.CEILING', 'COM.MICROSOFT.CEILING'],
]);
const FROM_ODS = new Map([...ODS_NAMES].map(([a, b]) => [b, a]));
const NAME_RE = /("(?:[^"]|"")*")|(?<![A-Za-z0-9_.$])([A-Za-z_][A-Za-z0-9_.]*)(?=\s*\()/g;
const namesToOds = (f) => f.replace(NAME_RE, (m, str, name) => str || ODS_NAMES.get(name.toUpperCase()) || name);
/** An OpenDocument function name back as Sheets': its table, then any COM.MICROSOFT. or LEGACY. left off. */
const namesFromOds = (f) => f.replace(NAME_RE, (m, str, name) => {
  if (str) return str;
  const up = name.toUpperCase();
  return FROM_ODS.get(up) || (/^(COM\.MICROSOFT|LEGACY)\./.test(up) ? up.replace(/^(COM\.MICROSOFT|LEGACY)\./, '') : name);
});

/** A Sheets formula ("=SUM(A1:B2, Other!C3)") as OpenFormula ("of:=SUM([.A1:.B2];[$Other.C3])"). */
export function formulaToOds(f) {
  const body = String(f).replace(/^=/, '');
  const re = new RegExp(`("(?:[^"]|"")*")|(?:(${SHEET})!)?(${REF})(?::(${REF}))?(?![\\w(])|([{}])|(,)|(;)`, 'g');
  let depth = 0; // inside an array {1,2;3,4}: columns ";", rows "|"
  const out = body.replace(re, (m, str, sheet, a, b, brace, comma, semi) => {
    if (str) return str;
    if (brace) { depth += brace === '{' ? 1 : -1; return brace; }
    if (comma) return ';';
    if (semi) return depth ? '|' : ';';
    const sh = sheet ? `$${sheet}` : '';
    return b ? `[${sh}.${a}:${sh ? sh : ''}.${b}]` : `[${sh}.${a}]`;
  });
  return `of:=${namesToOds(out)}`;
}
/** An OpenFormula ("of:=SUM([.A1:.B2];[$'My sheet'.C3])") as a Sheets formula ("=SUM(A1:B2,'My sheet'!C3)"). */
export function formulaFromOds(f) {
  const body = String(f).replace(/^(?:of|oooc|msoxl):/i, '').replace(/^=/, '');
  let depth = 0;
  const out = body.replace(/("(?:[^"]|"")*")|\[([^\]]*)\]|([{}])|(;)|(\|)/g, (m, str, ref, brace, semi, bar) => {
    if (str) return str;
    if (brace) { depth += brace === '{' ? 1 : -1; return brace; }
    if (semi) return depth ? ',' : ',';
    if (bar) return ';';
    // [.A1], [.A1:.B2], [$Sheet2.A1:.B2], [$'My sheet'.A1], [.A:.A]
    const parts = ref.split(':').map((p) => {
      const mm = /^\$?((?:'(?:[^']|'')+'|[^.]*))?\.(\$?[A-Za-z]*\$?\d*)$/.exec(p.trim());
      return mm ? { sheet: mm[1] || '', at: mm[2] } : null;
    });
    if (parts.some((p) => !p)) return m;
    const sheet = parts[0].sheet;
    const pre = sheet ? `${sheet}!` : '';
    return pre + parts.map((p) => p.at).join(':');
  });
  // (LibreOffice writes TRUE and FALSE as TRUE() and FALSE(): back as they're usually typed)
  return `=${namesFromOds(out).replace(/("(?:[^"]|"")*")|(?<![A-Za-z0-9_.])(TRUE|FALSE)\(\)/gi, (m, str, b) => str || b.toUpperCase())}`;
}

// ---- sheet → .ods ----
const DATA_STYLES = {
  number: (f) => `<number:number-style style:name="N_${f.key}"><number:number number:decimal-places="${f.dp ?? 2}" number:min-decimal-places="${f.dp ?? 2}" number:min-integer-digits="1" number:grouping="true"/></number:number-style>`,
  percent: (f) => `<number:percentage-style style:name="N_${f.key}"><number:number number:decimal-places="${f.dp ?? 0}" number:min-decimal-places="${f.dp ?? 0}" number:min-integer-digits="1"/><number:text>%</number:text></number:percentage-style>`,
  currency: (f) => `<number:currency-style style:name="N_${f.key}"><number:currency-symbol>${x(f.cur || 'MYR')}</number:currency-symbol><number:text> </number:text><number:number number:decimal-places="${f.dp ?? 2}" number:min-decimal-places="${f.dp ?? 2}" number:min-integer-digits="1" number:grouping="true"/></number:currency-style>`,
  date: (f) => `<number:date-style style:name="N_${f.key}">${{
    iso: '<number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/>',
    short: '<number:day number:style="long"/><number:text>/</number:text><number:month number:style="long"/><number:text>/</number:text><number:year number:style="long"/>',
    month: '<number:month number:textual="true"/><number:text> </number:text><number:year number:style="long"/>',
    long: '<number:day-of-week number:style="long"/><number:text>, </number:text><number:day/><number:text> </number:text><number:month number:textual="true" number:style="long"/><number:text> </number:text><number:year number:style="long"/>',
  }[f.ds] || '<number:day/><number:text> </number:text><number:month number:textual="true"/><number:text> </number:text><number:year number:style="long"/>'}</number:date-style>`,
};
/** A custom code of dates and times only ("dd/mm/yyyy hh:mm", "h:mm AM/PM"): its parts as ODF number:… elements, or null. */
function dateTimeParts(code) {
  const c = String(code || '');
  const bare = c.replace(/"[^"]*"/g, '').toLowerCase();
  if (!/[dmyhs]/.test(bare) || /[0#?@%]/.test(bare)) return null;
  const toks = c.match(/"[^"]*"|\\.|yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM|am\/pm|[^"\\ydmhsAa]+|./gi) || [];
  const out = [];
  let afterHour = false, hasDate = false, hasTime = false;
  toks.forEach((t, i) => {
    const l = t.toLowerCase();
    const nextIsSec = toks.slice(i + 1).find((x) => /^[a-z]/i.test(x))?.toLowerCase().startsWith('s');
    if (l === 'yyyy' || l === 'yy') { out.push(`<number:year${l === 'yyyy' ? ' number:style="long"' : ''}/>`); hasDate = true; }
    else if (l === 'dddd' || l === 'ddd') { out.push(`<number:day-of-week${l === 'dddd' ? ' number:style="long"' : ''}/>`); hasDate = true; }
    else if (l === 'dd' || l === 'd') { out.push(`<number:day${l === 'dd' ? ' number:style="long"' : ''}/>`); hasDate = true; }
    else if (/^m{1,4}$/.test(l) && (afterHour || nextIsSec) && l.length <= 2) { out.push(`<number:minutes${l === 'mm' ? ' number:style="long"' : ''}/>`); hasTime = true; }
    else if (/^m{1,4}$/.test(l)) { out.push(l.length >= 3 ? `<number:month number:textual="true"${l === 'mmmm' ? ' number:style="long"' : ''}/>` : `<number:month${l === 'mm' ? ' number:style="long"' : ''}/>`); hasDate = true; }
    else if (l === 'hh' || l === 'h') { out.push(`<number:hours${l === 'hh' ? ' number:style="long"' : ''}/>`); hasTime = true; afterHour = true; return; }
    else if (l === 'ss' || l === 's') { out.push(`<number:seconds${l === 'ss' ? ' number:style="long"' : ''}/>`); hasTime = true; }
    else if (l === 'am/pm') out.push('<number:am-pm/>');
    else out.push(`<number:text>${x(t.startsWith('"') ? t.slice(1, -1) : t.startsWith('\\') ? t.slice(1) : t)}</number:text>`);
    if (!/^[^a-z]*$/i.test(t)) afterHour = false;
  });
  return { xml: out.join(''), kind: hasDate ? 'date' : hasTime ? 'time' : null };
}
// ---- custom number codes ("0.0,\"k\"", "#,##0.00 \"kg\"", "0;(0)", "[Red]0.00;[Blue]-0.00", "#,##0;-#,##0;\"zero\"") as
// OpenDocument number styles, the way LibreOffice writes them: text parts, a display factor for trailing commas, a colour,
// and for several sections a main style (the negative one, or with three the zero one) mapping to the others.
const ODF_COLOURS = { red: '#ff0000', blue: '#0000ff', green: '#00ff00', black: '#000000', white: '#ffffff', magenta: '#ff00ff', cyan: '#00ffff', yellow: '#ffff00' };
const splitSections = (code) => { const out = []; let cur = '', q = false, br = false; for (const ch of code) { if (ch === '"') q = !q; else if (!q && ch === '[') br = true; else if (!q && ch === ']') br = false; if (ch === ';' && !q && !br) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
/** One section of a number code as an ODF style's inside ({ kind: 'number' | 'percentage', xml }), or null when it has what isn't kept. */
function numberSection(sec, textOnly = false) {
  let s = sec, colour = '', cond = null;
  for (let m; (m = /^\[([^\]]*)\]/.exec(s));) { // [Red] and [>100], in either order
    const c = /^(<=|>=|<>|<|>|=)\s*(-?\d+(?:\.\d+)?)$/.exec(m[1]);
    if (c) cond = `value()${c[1] === '<>' ? '!=' : c[1]}${Number(c[2])}`;
    else if (ODF_COLOURS[m[1].toLowerCase()]) colour = `<style:text-properties fo:color="${ODF_COLOURS[m[1].toLowerCase()]}"/>`;
    else return null;
    s = s.slice(m[0].length);
  }
  // A fraction: "# ?/?", "# ??/16", "?/?" (no whole number), "0 ?/8"
  const fr = /^\s*(?:([#0]+)\s+)?(\?+|#+|0+)\/(\?+|#+|0+|\d+)\s*$/.exec(s);
  if (fr) {
    const [, whole, num, den] = fr;
    const denAttr = /^\d+$/.test(den) ? `number:denominator-value="${den}"` : `number:min-denominator-digits="1" number:max-denominator-value="${10 ** den.length - 1}"`;
    return { kind: 'number', cond, xml: `${colour}<number:fraction${whole !== undefined ? ` number:min-integer-digits="${(whole.match(/0/g) || []).length}"` : ''} number:min-numerator-digits="${num.length}" ${denAttr}/>` };
  }
  if (/\[|@|[eE][+-]|\?|\//.test(s.replace(/"[^"]*"/g, ''))) return null; // text sections, exponents and the like: not kept
  const parts = []; let text = '', number = null, pct = false;
  const flush = () => { if (text) parts.push(`<number:text>${x(text)}</number:text>`); text = ''; };
  for (let i = 0; i < s.length;) {
    const ch = s[i];
    if (ch === '"') { const j = s.indexOf('"', i + 1); text += s.slice(i + 1, j < 0 ? s.length : j); i = j < 0 ? s.length : j + 1; continue; }
    if (ch === '\\') { text += s[i + 1] ?? ''; i += 2; continue; }
    if (ch === '_') { text += ' '; i += 2; continue; }
    if (ch === '*') { i += 2; continue; }
    if (!number && /[#0.]/.test(ch)) {
      const m = /^[#0,]*(?:\.[#0]*)?,*/.exec(s.slice(i))[0];
      const [intPart, fracPart = ''] = m.replace(/,+$/, '').split('.');
      const scale = (/,+$/.exec(m) || [''])[0].length;
      flush();
      const dp = (fracPart.match(/[#0]/g) || []).length, minDp = (fracPart.match(/0/g) || []).length;
      number = `<number:number number:decimal-places="${dp}" number:min-decimal-places="${minDp}" number:min-integer-digits="${(intPart.match(/0/g) || []).length}"${intPart.includes(',') ? ' number:grouping="true"' : ''}${scale ? ` number:display-factor="${1000 ** scale}"` : ''}/>`;
      parts.push(number);
      i += m.length;
      continue;
    }
    if (ch === '%') pct = true;
    text += ch; i++;
  }
  flush();
  if (!number && !textOnly) return null;
  return { kind: number ? (pct ? 'percentage' : 'number') : null, cond, xml: colour + parts.join('') }; // (a later section can be text alone: "zero")
}
/** A custom number code as ODF number styles (the sub-styles, then the main one), or null when it can't be kept. */
function numberCodeStyles(code, name) {
  const hasCond = /\[(?:<|>|=)/.test(String(code || '').replace(/"[^"]*"/g, ''));
  const secs = splitSections(String(code || '')).slice(0, 3).map((sec, i) => numberSection(sec, i > 0 || hasCond)); // (with conditions any section can be text alone)
  if (!secs.length || secs.some((s) => !s) || new Set(secs.map((s) => s.kind).filter(Boolean)).size > 1) return null;
  const kind = secs.find((s) => s.kind)?.kind || 'number', style = (n, inner, sub) => `<number:${kind}-style style:name="${n}"${sub ? ' style:volatile="true"' : ''}>${inner}</number:${kind}-style>`;
  if (secs.some((s) => s.cond)) { // [>100]0;0.00 — each section but the last needs its condition
    if (secs.length < 2 || secs.slice(0, -1).some((s) => !s.cond) || secs[secs.length - 1].cond) return null;
    const subs = secs.slice(0, -1);
    return subs.map((s, i) => style(`${name}P${i}`, s.xml, true)).join('')
      + style(name, `${secs[secs.length - 1].xml}${subs.map((s, i) => `<style:map style:condition="${x(s.cond)}" style:apply-style-name="${name}P${i}"/>`).join('')}`);
  }
  if (secs.length === 1) return style(name, secs[0].xml);
  if (secs.length === 2) return style(`${name}P0`, secs[0].xml, true) + style(name, `${secs[1].xml}<style:map style:condition="value()&gt;=0" style:apply-style-name="${name}P0"/>`);
  return style(`${name}P0`, secs[0].xml, true) + style(`${name}P1`, secs[1].xml, true)
    + style(name, `${secs[2].xml}<style:map style:condition="value()&gt;0" style:apply-style-name="${name}P0"/><style:map style:condition="value()&lt;0" style:apply-style-name="${name}P1"/>`);
}
/** An ODF number or percentage style back as one section of a code ("#,##0.0,\"k\""). */
function sectionFromStyle(el) {
  let code = '';
  for (const k of el.children || []) {
    if (k.type !== 'tag') continue;
    if (k.name === 'style:text-properties') { const c = String(k.attribs?.['fo:color'] || '').toLowerCase(); const n = Object.entries(ODF_COLOURS).find(([, v]) => v === c)?.[0]; if (n) code = `[${n[0].toUpperCase()}${n.slice(1)}]${code}`; }
    else if (k.name === 'number:fraction') {
      const a = k.attribs || {}, mi = a['number:min-integer-digits'];
      const den = a['number:denominator-value'] || '?'.repeat(String(a['number:max-denominator-value'] || '9').length);
      code += `${mi !== undefined ? `${Number(mi) ? '0'.repeat(Number(mi)) : '#'} ` : ''}${'?'.repeat(Number(a['number:min-numerator-digits'] || 1))}/${den}`;
    } else if (k.name === 'number:number') {
      const a = k.attribs || {}, dp = Number(a['number:decimal-places'] || 0), minDp = Math.min(dp, Number(a['number:min-decimal-places'] ?? dp)), minInt = Number(a['number:min-integer-digits'] ?? 1);
      const int = a['number:grouping'] === 'true' ? `#,##${minInt ? '0' : '#'}` : minInt ? '0'.repeat(minInt) : '#';
      const factor = Number(a['number:display-factor'] || 1);
      code += `${int}${dp ? `.${'0'.repeat(minDp)}${'#'.repeat(dp - minDp)}` : ''}${','.repeat(factor >= 1000 ? Math.round(Math.log10(factor) / 3) : 0)}`;
    } else if (k.name === 'number:text') {
      const t = textOf(k), [, lead, mid, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(t);
      code += lead + (mid === '' || /^[()\-+$€£¥%:/.]*$/.test(mid) ? mid : `"${mid.replace(/"/g, '')}"`) + trail; // (spaces outside the quotes, as usually written)
    }
  }
  return code;
}
/** ODF date-style or time-style parts back as a custom code ("dd/mm/yyyy hh:mm"), or null. */
function codeFromParts(el) {
  let code = '';
  for (const k of el.children || []) {
    if (k.type !== 'tag') continue;
    const long = k.attribs?.['number:style'] === 'long';
    if (k.name === 'number:year') code += long ? 'yyyy' : 'yy';
    else if (k.name === 'number:month') code += k.attribs?.['number:textual'] === 'true' ? (long ? 'mmmm' : 'mmm') : long ? 'mm' : 'm';
    else if (k.name === 'number:day') code += long ? 'dd' : 'd';
    else if (k.name === 'number:day-of-week') code += long ? 'dddd' : 'ddd';
    else if (k.name === 'number:hours') code += long ? 'hh' : 'h';
    else if (k.name === 'number:minutes') code += long ? 'mm' : 'm';
    else if (k.name === 'number:seconds') code += long ? 'ss' : 's';
    else if (k.name === 'number:am-pm') code += 'AM/PM';
    else if (k.name === 'number:text') { const t = textOf(k); code += /^[\s/:.,-]*$/.test(t) ? t : `"${t.replace(/"/g, '')}"`; }
  }
  return code || null;
}
/** A day and time as kept here ("2026-11-20 14:30") or a time as a fraction of a day, as ODF writes them. */
const isDayTime = (v) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(v) && !Number.isNaN(Date.parse(`${v.replace(' ', 'T')}Z`));
const odfTime = (fraction) => { const s = Math.round(fraction * 86400); return `PT${Math.floor(s / 3600)}H${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}M${String(s % 60).padStart(2, '0')}S`; };
const isNum = (v) => v !== '' && !Number.isNaN(Number(v)) && /^[-+]?(\d|\.\d)/.test(String(v).trim());
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

// ---- comment threads on cells: Calc keeps one comment a cell, by whoever wrote it; a thread's replies go in it the way
// Excel writes them for older programs ("Reply (name):" and the reply, indented), so they come back as replies.
const odsComments = new WeakMap(); // book → [{ sheet, cell, author, at, text, replies }]
/** The comment threads a spreadsheet read from an .ods file had (see sheetFromOds). */
export const commentsOfOds = (book) => odsComments.get(book) || [];
function threadAnnotation(t) {
  const lines = [...String(t.text).split('\n'), ...(t.replies || []).flatMap((r) => [`Reply${r.author ? ` (${String(r.author).replace(/[()\n]/g, '')})` : ''}:`, ...String(r.text || '').split('\n').map((l) => `    ${l}`)])];
  return `<office:annotation><dc:creator>${x(t.author || 'Workspace')}</dc:creator><dc:date>${new Date(Number.isFinite(t.at) ? t.at : Date.now()).toISOString().slice(0, 19)}</dc:date>${lines.map((l) => `<text:p>${x(l)}</text:p>`).join('')}</office:annotation>`;
}
export async function odsFromSheet(data, { comments = [], pictureData } = {}) {
  data = withTimelineTables(data); // (a timeline sheet as the table of its cards)
  const sheets = data?.sheets?.length ? data.sheets : [{ name: 'Sheet1', cells: {} }];
  // Pictures over the cells: each file read once, kept in Pictures/ (as LibreOffice keeps them).
  const pictureFiles = new Map(); // file id → { path, data, mime }
  if (pictureData) {
    for (const p of sheets.flatMap((sh) => Object.values(sh?.pictures || {}).slice(0, 50))) {
      if (!p?.file || pictureFiles.has(p.file)) continue;
      let got = null;
      try { got = await pictureData(p.file); } catch { got = null; }
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/webp': 'webp' }[got?.mime];
      pictureFiles.set(p.file, ext ? { path: `Pictures/picture${pictureFiles.size + 1}.${ext}`, data: got.data, mime: got.mime } : null);
    }
  }
  const tables = tablesOf(sheets);
  const cellStyles = new Map(), dataStyles = new Map(), colStyles = new Map(), rowStyles = new Map();
  const dataStyle = (f) => {
    if (f.num === 'custom') { // a code of dates and times: an ODF date or time style; of numbers: number styles
      const key = `c${[...String(f.code)].map((ch) => ch.charCodeAt(0).toString(36)).join('')}`.slice(0, 60) + String(dataStyles.size);
      const known = [...dataStyles.entries()].find(([, v]) => v.code === f.code);
      if (known) return `N_${known[0]}`;
      const p = dateTimeParts(f.code);
      const xml = p?.kind ? `<number:${p.kind}-style style:name="N_${key}">${p.xml}</number:${p.kind}-style>` : numberCodeStyles(f.code, `N_${key}`);
      if (!xml) return null; // (sections with conditions, text, fractions, exponents: not kept in .ods)
      dataStyles.set(key, Object.assign(new String(xml), { code: f.code }));
      return `N_${key}`;
    }
    if (!DATA_STYLES[f.num]) return null;
    const key = `${f.num}_${f.dp ?? ''}_${f.cur || ''}_${f.ds || ''}`.replace(/[^\w]/g, '');
    if (!dataStyles.has(key)) dataStyles.set(key, DATA_STYLES[f.num]({ ...f, key }));
    return `N_${key}`;
  };
  const cellStyle = (f) => {
    const key = JSON.stringify(f);
    if (cellStyles.has(key)) return cellStyles.get(key).name;
    const ds = dataStyle(f);
    const tp = [f.b && 'fo:font-weight="bold"', f.i && 'fo:font-style="italic"', f.u && 'style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"', f.s && 'style:text-line-through-style="solid"', COLOR.test(f.color || '') && `fo:color="${f.color}"`].filter(Boolean).join(' ');
    const border = (side) => (String(f.bd || '').includes(side[0]) ? `fo:border-${side}="0.5pt solid #000000"` : '');
    const cp = [COLOR.test(f.fill || '') && `fo:background-color="${f.fill}"`, f.wrap && 'fo:wrap-option="wrap"', f.va && `style:vertical-align="${f.va === 'middle' ? 'middle' : f.va}"`, ...['top', 'bottom', 'left', 'right'].map(border), f.align && 'style:text-align-source="fix"',
      f.rot && `style:rotation-angle="${{ up: 90, down: 270, tiltup: 45, tiltdown: 315 }[f.rot] ?? 0}"`].filter(Boolean).join(' ');
    const pp = f.align ? `<style:paragraph-properties fo:text-align="${{ left: 'start', center: 'center', right: 'end' }[f.align] || 'start'}"/>` : '';
    const name = `ce${cellStyles.size + 1}`;
    cellStyles.set(key, { name, xml: `<style:style style:name="${name}" style:family="table-cell" style:parent-style-name="Default"${ds ? ` style:data-style-name="${ds}"` : ''}>${cp ? `<style:table-cell-properties ${cp}/>` : ''}${pp}${tp ? `<style:text-properties ${tp}/>` : ''}</style:style>` });
    return name;
  };
  const sized = (map, prefix, family, prop, len) => {
    const key = `${len}`;
    if (!map.has(key)) map.set(key, { name: `${prefix}${map.size + 1}`, xml: `<style:style style:name="${prefix}${map.size + 1}" style:family="${family}"><style:${family}-properties ${prop}="${len}"${family === 'table-row' ? ' style:use-optimal-row-height="false"' : ''}/></style:style>` }); // (a row set to its height: kept, however near the usual)
    return map.get(key).name;
  };
  const pxToCm = (px) => `${(Number(px) * 2.54 / 96).toFixed(3)}cm`;
  let tablesXml = '';
  const settings = [];
  const validations = []; // content validations (dropdowns), for every sheet
  const cfStyles = []; // the cell styles conditional formatting applies (named styles)
  const databaseRanges = []; // the sheets' filters
  const tableStyles = []; // the sheets' own table styles (for a tab colour)
  const namedRanges = [], namesUsed = new Set(); // the sheets' named ranges
  const chartObjects = []; // the charts' objects (Object 1, Object 2…)
  for (const [si, s] of sheets.entries()) {
    const resultOf = formulaResults({ sheets }, si);
    const threadAt = new Map((comments || []).filter((t) => (t.sheet || 0) === si && /^[A-Z]{1,3}\d{1,7}$/.test(t.cell || '') && t.text).map((t) => [t.cell, t]));
    const cells = s.cells || {}, formats = s.formats || {};
    // Alternating colours: each cell's fill (its own fill wins), the heading row bold.
    const fmt = (key) => formats[key];
    const banded = {};
    for (const band of s.bands || []) {
      const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(String(band.range || ''));
      if (!m) continue;
      const [c1, r1, c2, r2] = [colIndex(m[1]), +m[2], colIndex(m[3]), +m[4]];
      if (r2 - r1 > 5000 || c2 - c1 > 200) continue;
      for (let r = r1; r <= r2; r++) {
        const kind = band.header !== false && r === r1 ? 'head' : band.footer && r === r2 && r2 > r1 ? 'foot' : (r - r1 - (band.header !== false ? 1 : 0)) % 2 === 0 ? 'odd' : 'even';
        if (!COLOR.test(band[kind] || '')) continue;
        for (let c = c1; c <= c2; c++) banded[`${colName(c)}${r}`] = { fill: band[kind], ...(kind === 'head' && { b: 1 }) };
      }
    }
    // The used area: every cell with something in it, a format, a note or a merge.
    let maxR = 0, maxC = 0;
    const touch = (key) => { const m = CELL.exec(key); if (!m) return; maxR = Math.max(maxR, +m[2]); maxC = Math.max(maxC, colIndex(m[1])); };
    [cells, formats, s.notes || {}, banded, Object.fromEntries(threadAt)].forEach((o) => Object.keys(o).forEach(touch));
    for (const mg of s.merges || []) String(mg).split(':').forEach(touch);
    for (const r of s.hide?.rows || []) maxR = Math.max(maxR, r + 1);
    for (const c of s.hide?.cols || []) maxC = Math.max(maxC, c);
    maxR = Math.min(Math.max(maxR, 1), 100000); maxC = Math.min(maxC, 1023);
    // Merges: the top-left cell spans, the rest are covered.
    const spans = new Map(), covered = new Set();
    for (const mg of s.merges || []) {
      const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(String(mg));
      if (!m) continue;
      const [c1, r1, c2, r2] = [colIndex(m[1]), +m[2], colIndex(m[3]), +m[4]];
      spans.set(`${colName(c1)}${r1}`, { cols: c2 - c1 + 1, rows: r2 - r1 + 1 });
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (r !== r1 || c !== c1) covered.add(`${colName(c)}${r}`);
    }
    // Dropdowns: each a content validation, named on every cell of its range (up to 2000 rows).
    const validationOf = new Map();
    for (const v of s.validations || []) {
      if (v.type !== 'list' && v.type !== 'checkbox' && v.type !== 'rule') continue;
      const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(String(v.range || ''));
      const sheetName = String(s.name || 'Sheet').slice(0, 100);
      const cond = m && (v.type === 'rule' ? ruleToOdsCondition(v) : validationCondition(v, sheetName));
      if (!cond) continue;
      const [c1, r1] = [colIndex(m[1]), +m[2]];
      const [c2, r2] = m[3] ? [Math.min(colIndex(m[3]), 1023), Math.min(+m[4], r1 + 1999)] : [c1, r1];
      const vname = `val${validations.length + 1}`;
      const help = v.multi ? `<table:help-message table:title="${v.strict ? MULTI_STRICT : MULTI}" table:display="true"><text:p>Pick one or more of the choices, separated by commas</text:p></table:help-message>` : '';
      if (v.type === 'rule') { // refused (stop) or kept with a warning, with its message
        validations.push(`<table:content-validation table:name="${vname}" table:condition="${x(cond)}" table:allow-empty-cell="true" table:base-cell-address="${x(`${odsQuote(sheetName)}.${m[1]}${m[2]}`)}"><table:error-message table:message-type="${v.strict ? 'stop' : 'warning'}"${v.message ? ' table:title="Not valid"' : ''} table:display="true">${v.message ? `<text:p>${x(String(v.message).slice(0, 255))}</text:p>` : ''}</table:error-message></table:content-validation>`);
      } else validations.push(`<table:content-validation table:name="${vname}" table:condition="${x(cond)}" table:allow-empty-cell="true" table:base-cell-address="${x(`${odsQuote(sheetName)}.${m[1]}${m[2]}`)}" table:display-list="unsorted">${help}<table:error-message table:display="${(v.strict && !v.multi) || v.type === 'checkbox'}" table:message-type="stop"/></table:content-validation>`);
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) { validationOf.set(`${colName(c)}${r}`, vname); maxR = Math.max(maxR, r); maxC = Math.max(maxC, c); }
    }
    const hiddenRows = new Set(s.hide?.rows || []), hiddenCols = new Set(s.hide?.cols || []);
    // The filter: LibreOffice's AutoFilter over its range, and the rows it hides marked as filtered out.
    const fx = filterToOds(s.filter, cells, String(s.name || 'Sheet').slice(0, 100));
    if (fx) { databaseRanges.push(fx.xml); for (const r of fx.hiddenRows) maxR = Math.max(maxR, r); }
    const filteredRows = fx?.hiddenRows || new Set();
    // Grouped rows and columns: each run in a row or column group, a collapsed one hidden (as LibreOffice's outline).
    const groupsOn = (axis) => (s.groups || []).filter((g) => g.axis === axis && g.from >= 0 && g.to >= g.from && g.to < (axis === 'row' ? 100000 : 1024)).sort((a, b) => a.from - b.from);
    const rowGroups = groupsOn('row'), colGroups = groupsOn('col');
    for (const g of rowGroups) maxR = Math.max(maxR, g.to + 1);
    for (const g of colGroups) maxC = Math.max(maxC, g.to);
    const groupAt = (list, i) => list.find((g) => g.from <= i && i <= g.to);
    const open = (list, i, tag) => { const g = list.find((x) => x.from === i); return g ? `<table:table-${tag}-group${g.collapsed ? ' table:display="false"' : ''}>` : ''; };
    const close = (list, i, tag) => (list.some((x) => x.to === i) ? `</table:table-${tag}-group>` : '');
    // Pictures over the cells: each tied to the cell its corner is over, placed from that cell's corner (as LibreOffice
    // keeps them, so they stay put whatever size its rows and columns are by default).
    const picAt = new Map(); // cell → frames
    let loose = '';
    for (const [k, p] of Object.values(s.pictures || {}).slice(0, 50).entries()) {
      const f = pictureFiles.get(p?.file);
      if (!f) continue;
      const alt = String(p.alt || `Picture ${k + 1}`).slice(0, 200);
      let c = 0, cx = Math.max(0, (Number(p.x) || 0) - 46), r = 0, cy = Math.max(0, (Number(p.y) || 0) - 24);
      for (let w; c < 1023 && cx >= (w = s.colWidths?.[colName(c)] ?? 100); c++) cx -= w;
      for (let h; r < 99999 && cy >= (h = s.rowHeights?.[String(r + 1)] ?? 24); r++) cy -= h;
      const frame = (fx, fy) => `<draw:frame draw:z-index="${k}" draw:name="${x(alt)}" svg:width="${pxCm(p.w || 200)}" svg:height="${pxCm(p.h || 150)}" svg:x="${pxCm(fx)}" svg:y="${pxCm(fy)}"><draw:image xlink:href="${x(f.path)}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad" draw:mime-type="${x(f.mime)}"><text:p/></draw:image><svg:desc>${x(alt)}</svg:desc></draw:frame>`;
      const key = `${colName(c)}${r + 1}`;
      if (covered.has(key)) { loose += frame(Math.max(0, (Number(p.x) || 0) - 46), Math.max(0, (Number(p.y) || 0) - 24)); continue; } // (inside merged cells: on the sheet)
      picAt.set(key, (picAt.get(key) || '') + frame(cx, cy));
      maxC = Math.max(maxC, c); maxR = Math.max(maxR, r + 1);
    }
    let cols = '';
    for (let c = 0; c <= maxC; c++) {
      const w = s.colWidths?.[colName(c)];
      const folded = groupAt(colGroups, c)?.collapsed;
      cols += `${open(colGroups, c, 'column')}<table:table-column table:style-name="${sized(colStyles, 'co', 'table-column', 'style:column-width', pxToCm(w || 100))}"${hiddenCols.has(c) || folded ? ' table:visibility="collapse"' : ''} table:default-cell-style-name="Default"/>${close(colGroups, c, 'column')}`;
    }
    // The rest of the columns as wide as Sheets has them (100 pixels), so LibreOffice lays the sheet out as Sheets does.
    if (maxC < 1023) cols += `<table:table-column table:style-name="${sized(colStyles, 'co', 'table-column', 'style:column-width', pxToCm(100))}" table:number-columns-repeated="${1023 - maxC}" table:default-cell-style-name="Default"/>`;
    let rows = '';
    for (let r = 1; r <= maxR; r++) {
      const h = s.rowHeights?.[String(r)];
      let row = `${open(rowGroups, r - 1, 'row')}<table:table-row table:style-name="${sized(rowStyles, 'ro', 'table-row', 'style:row-height', pxToCm(h || 24))}"${hiddenRows.has(r - 1) || groupAt(rowGroups, r - 1)?.collapsed ? ' table:visibility="collapse"' : filteredRows.has(r) ? ' table:visibility="filter"' : ''}>`;
      for (let c = 0; c <= maxC; c++) {
        const key = `${colName(c)}${r}`;
        if (covered.has(key)) { row += '<table:covered-table-cell/>'; continue; }
        const raw0 = cells[key];
        const f = { ...(banded[key] || {}), ...(fmt(key) || {}) };
        const attrs = [];
        if (Object.keys(f).length) attrs.push(`table:style-name="${cellStyle(f)}"`);
        if (validationOf.has(key)) attrs.push(`table:content-validation-name="${validationOf.get(key)}"`);
        const sp = spans.get(key);
        if (sp) attrs.push(`table:number-columns-spanned="${sp.cols}" table:number-rows-spanned="${sp.rows}"`);
        let inner = '';
        if (raw0 !== undefined && raw0 !== null && raw0 !== '') {
          let v = String(raw0);
          if (v.startsWith('=')) {
            if (tables.length) v = `=${rangesForTables(v.slice(1), tables, r, c, s.name)}`;
            attrs.push(`table:formula="${x(formulaToOds(v))}"`);
            const res = f.num === 'date' ? null : resultOf(key); // (its result too, for programs that show without working out)
            if (f.num === 'date') attrs.push('office:value-type="date"');
            else if (res && 'number' in res) { attrs.push(`office:value-type="${f.num === 'percent' ? 'percentage' : f.num === 'currency' ? 'currency' : 'float'}" office:value="${res.number}"${f.num === 'currency' ? ` office:currency="${x(f.cur || 'MYR')}"` : ''}`); inner = `<text:p>${x(String(res.number))}</text:p>`; }
            else if (res && 'bool' in res) { attrs.push(`office:value-type="boolean" office:boolean-value="${res.bool}"`); inner = `<text:p>${res.bool ? 'TRUE' : 'FALSE'}</text:p>`; }
            else if (res && 'text' in res && res.text !== '') { attrs.push('office:value-type="string"'); inner = `<text:p>${x(res.text)}</text:p>`; }
            else if (res && 'error' in res) { attrs.push('office:value-type="string"'); inner = `<text:p>${x(res.error)}</text:p>`; }
            else if (f.num === 'percent') attrs.push('office:value-type="percentage"');
          } else if (isNum(v) && f.num === 'custom' && dateTimeParts(f.code)?.kind === 'time' && Number(v) >= 0 && Number(v) < 1) {
            attrs.push(`office:value-type="time" office:time-value="${odfTime(Number(v))}"`); // a time of day
            inner = `<text:p>${x(v)}</text:p>`;
          } else if (isNum(v)) {
            const type = f.num === 'percent' ? 'percentage' : f.num === 'currency' ? 'currency' : 'float';
            attrs.push(`office:value-type="${type}" office:value="${Number(v)}"${type === 'currency' ? ` office:currency="${x(f.cur || 'MYR')}"` : ''}`);
            inner = `<text:p>${x(v)}</text:p>`;
          } else if (/^(TRUE|FALSE)$/i.test(v)) {
            attrs.push(`office:value-type="boolean" office:boolean-value="${/^TRUE$/i.test(v)}"`);
            inner = `<text:p>${v.toUpperCase()}</text:p>`;
          } else if (isDayTime(v)) {
            attrs.push(`office:value-type="date" office:date-value="${v.replace(' ', 'T')}${v.length === 16 ? ':00' : ''}"`);
            inner = `<text:p>${v}</text:p>`;
          } else if (isDay(v)) {
            if (!f.num) { // shown as a date, not a number of days
              const st = `table:style-name="${cellStyle({ ...f, num: 'date', ds: 'iso' })}"`;
              if (attrs[0]?.startsWith('table:style-name=')) attrs[0] = st; else attrs.unshift(st);
            }
            attrs.push(`office:value-type="date" office:date-value="${v}"`);
            inner = `<text:p>${v}</text:p>`;
          } else {
            attrs.push('office:value-type="string"');
            inner = v.split('\n').map((l) => `<text:p>${x(l)}</text:p>`).join('');
          }
        }
        const note = s.notes?.[key];
        if (note) inner = `<office:annotation><text:p>${String(note).split('\n').map(x).join('</text:p><text:p>')}</text:p></office:annotation>${inner}`;
        else if (threadAt.has(key)) inner = threadAnnotation(threadAt.get(key)) + inner; // (a cell's own note wins, as in Excel)
        if (picAt.has(key)) inner += picAt.get(key);
        row += attrs.length || inner ? `<table:table-cell ${attrs.join(' ')}>${inner}</table:table-cell>` : '<table:table-cell/>';
      }
      rows += `${row}</table:table-row>${close(rowGroups, r - 1, 'row')}`;
    }
    const name = String(s.name || 'Sheet').slice(0, 100);
    // Conditional formatting, as LibreOffice keeps it (its cell styles named for this sheet: CF1x1…).
    const cf = rulesToCalcext(s.rules, name, formulaToOds, `CF${sheets.indexOf(s) + 1}x`); // (letters and digits only: LibreOffice renames others)
    cfStyles.push(...cf.styles);
    // Charts: each an embedded chart object drawing from these cells, in a frame where it sits.
    let frames = '';
    for (const ch of Object.values(s.charts || {})) {
      const obj = chartObject(ch, name, cells);
      if (!obj) continue;
      frames += chartFrame(ch, chartObjects.length, name);
      chartObjects.push(obj);
    }
    frames += loose;
    for (const [nm, target] of Object.entries(s.names || {})) { // named ranges (on the whole file, as in LibreOffice and Excel)
      const m = /^([A-Z]{1,3})(\d+)(?::([A-Z]{1,3})(\d+))?$/i.exec(String(target || '').trim());
      if (!m || !/^[A-Za-z_][A-Za-z0-9_.]{0,99}$/.test(nm) || /^[A-Za-z]{1,3}\d+$/.test(nm) || namesUsed.has(nm.toLowerCase())) continue; // (a name once in the file: the first sheet's)
      namesUsed.add(nm.toLowerCase());
      const sh = `$${odsQuote(name)}`, abs = (col, row) => `$${col.toUpperCase()}$${row}`;
      namedRanges.push(`<table:named-range table:name="${x(nm)}" table:base-cell-address="${x(`${sh}.$A$1`)}" table:cell-range-address="${x(`${sh}.${abs(m[1], m[2])}${m[3] ? `:.${abs(m[3], m[4])}` : ''}`)}"/>`);
    }
    // Its tab colour: on a table style of its own, as LibreOffice keeps it.
    // Hidden (one is always shown), as LibreOffice keeps it: table:display on the same style.
    const tab = /^#([0-9a-f]{6})$/i.exec(String(s.tabColor || ''));
    const hideIt = !!s.hidden && sheets.some((o) => !o.hidden);
    if (tab || hideIt) tableStyles.push(`<style:style style:name="ta${tableStyles.length + 1}" style:family="table"><style:table-properties table:display="${hideIt ? 'false' : 'true'}"${tab ? ` table:tab-color="#${tab[1].toLowerCase()}"` : ''}/></style:style>`);
    tablesXml += `<table:table table:name="${x(name)}"${tab || hideIt ? ` table:style-name="ta${tableStyles.length}"` : ''}>${frames ? `<table:shapes>${frames}</table:shapes>` : ''}${cols}${rows}${cf.xml}</table:table>`;
    if (s.frozen?.rows || s.frozen?.cols) settings.push({ name, rows: s.frozen.rows || 0, cols: s.frozen.cols || 0 });
  }
  const NS = `${CALCEXT_NS} xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" ` + 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" office:version="1.3"';
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS}><office:automatic-styles>${[...dataStyles.values()].join('')}${[...colStyles.values(), ...rowStyles.values(), ...cellStyles.values()].map((s) => s.xml).join('')}${tableStyles.join('')}</office:automatic-styles><office:body><office:spreadsheet>${validations.length ? `<table:content-validations>${validations.join('')}</table:content-validations>` : ''}${tablesXml}${namedRanges.length ? `<table:named-expressions>${namedRanges.join('')}</table:named-expressions>` : ''}${databaseRanges.length ? `<table:database-ranges>${databaseRanges.join('')}</table:database-ranges>` : ''}</office:spreadsheet></office:body></office:document-content>`;
  const styles = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles ${NS}><office:styles><style:default-style style:family="table-cell"><style:text-properties fo:font-size="10pt"/></style:default-style><style:style style:name="Default" style:family="table-cell"/>${cfStyles.join('')}</office:styles></office:document-styles>`;
  // Frozen rows and columns live in the view settings.
  const item = (n, t, v) => `<config:config-item config:name="${n}" config:type="${t}">${v}</config:config-item>`;
  const settingsXml = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-settings ${NS}><office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry>${item('ViewId', 'string', 'view1')}<config:config-item-map-named config:name="Tables">${settings.map((t) => `<config:config-item-map-entry config:name="${x(t.name)}">${item('HorizontalSplitMode', 'short', t.cols ? 2 : 0)}${item('VerticalSplitMode', 'short', t.rows ? 2 : 0)}${item('HorizontalSplitPosition', 'int', t.cols)}${item('VerticalSplitPosition', 'int', t.rows)}${item('ActiveSplitRange', 'short', 2)}${item('PositionLeft', 'int', 0)}${item('PositionRight', 'int', t.cols)}${item('PositionTop', 'int', 0)}${item('PositionBottom', 'int', t.rows)}</config:config-item-map-entry>`).join('')}</config:config-item-map-named>${sheets[0]?.hidden && sheets.some((o) => !o.hidden) ? item('ActiveTable', 'string', String(sheets.find((o) => !o.hidden).name || 'Sheet').slice(0, 100)) : ''}</config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set></office:settings></office:document-settings>`;
  const meta = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta ${NS}><office:meta><meta:generator>Workspace</meta:generator></office:meta></office:document-meta>`;
  const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">
<manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${ODS_MIME}"/>
${['content.xml', 'styles.xml', 'meta.xml', 'settings.xml'].map((f) => `<manifest:file-entry manifest:full-path="${f}" manifest:media-type="text/xml"/>`).join('\n')}
${[...pictureFiles.values()].filter(Boolean).map((f) => `<manifest:file-entry manifest:full-path="${f.path}" manifest:media-type="${f.mime}"/>`).join('\n')}
${chartObjects.map((o, k) => `<manifest:file-entry manifest:full-path="Object ${k + 1}/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.chart"/><manifest:file-entry manifest:full-path="Object ${k + 1}/content.xml" manifest:media-type="text/xml"/>`).join('\n')}
</manifest:manifest>`;
  const zip = new JSZip();
  zip.file('mimetype', ODS_MIME, { compression: 'STORE' });
  zip.file('content.xml', content);
  zip.file('styles.xml', styles);
  zip.file('meta.xml', meta);
  zip.file('settings.xml', settingsXml);
  chartObjects.forEach((o, k) => zip.file(`Object ${k + 1}/content.xml`, o));
  for (const f of pictureFiles.values()) if (f) zip.file(f.path, f.data, { compression: 'STORE', createFolders: false });
  zip.file('META-INF/manifest.xml', manifest);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: ODS_MIME });
}

// ---- .ods → sheet ----
const kids = (el) => el?.children || [];
const tags = (el, name) => kids(el).filter((k) => k.type === 'tag' && (!name || k.name === name));
const textOf = (el) => (el.type === 'text' ? el.data : el.name === 'text:s' ? ' '.repeat(Number(el.attribs['text:c']) || 1) : el.name === 'text:tab' ? '\t' : el.name === 'text:line-break' ? '\n' : el.name === 'office:annotation' ? '' : kids(el).map(textOf).join(''));
const pxCm = (px) => `${(Math.max(0.01, Number(px) || 0) * 2.54 / 96).toFixed(3)}cm`;
const lengthPx = (v) => { const m = /^([\d.]+)(cm|mm|in|pt|px)$/.exec(String(v || '')); if (!m) return null; const n = Number(m[1]); return Math.round({ cm: n * 96 / 2.54, mm: n * 96 / 25.4, in: n * 96, pt: n * 4 / 3, px: n }[m[2]]); };

/** Read an .ods file as a spreadsheet's content: { sheets }. */
export async function sheetFromOds(buffer, { savePicture } = {}) {
  const zip = await JSZip.loadAsync(buffer);
  const contentXml = await zip.file('content.xml')?.async('string');
  if (!contentXml) throw new Error('Not an OpenDocument spreadsheet');
  const parse = (s) => parseDocument(s || '', { xmlMode: true, decodeEntities: true });
  const root = parse(contentXml), stylesRoot = parse(await zip.file('styles.xml')?.async('string'));
  const styles = new Map(), dataStyles = new Map();
  const readStyles = (node) => {
    for (const el of tags(node)) {
      if (el.name === 'style:style') {
        const get = (n) => tags(el, n)[0]?.attribs || {};
        const def = { parent: el.attribs['style:parent-style-name'], data: el.attribs['style:data-style-name'], tablep: get('style:table-properties'), tp: get('style:text-properties'), cp: get('style:table-cell-properties'), pp: get('style:paragraph-properties'), colp: get('style:table-column-properties'), rowp: get('style:table-row-properties') };
        styles.set(el.attribs['style:name'], def);
        // (also by the name it's shown under: what LibreOffice's conditional formats refer to, for a style it renamed)
        const shown = el.attribs['style:display-name'];
        if (shown && !styles.has(shown)) styles.set(shown, def);
      } else if (/^number:(number|percentage|currency|date|time)-style$/.test(el.name)) {
        const n = tags(el, 'number:number')[0]?.attribs || {};
        const kind = el.name.slice(7, -6);
        const parts = tags(el).map((k) => k.name);
        const sym = textOf(tags(el, 'number:currency-symbol')[0] || { children: [] }).trim();
        const dp = n['number:decimal-places'] !== undefined ? Math.min(10, Number(n['number:decimal-places'])) : undefined;
        const ds = kind !== 'date' ? undefined : parts.includes('number:day-of-week') ? 'long' : parts[0] === 'number:year' ? 'iso' : parts.includes('number:day') ? (tags(el, 'number:month')[0]?.attribs['number:textual'] === 'true' ? undefined : 'short') : 'month';
        if (kind === 'number' || kind === 'percentage') numberEls.set(el.attribs['style:name'], el);
        if (kind === 'time' || (kind === 'date' && parts.includes('number:hours'))) { const code = codeFromParts(el); if (code) { dataStyles.set(el.attribs['style:name'], { num: 'custom', code }); readStyles(el); continue; } }
        dataStyles.set(el.attribs['style:name'], kind === 'number' ? { num: 'number', ...(dp !== undefined && { dp }) } : kind === 'percentage' ? { num: 'percent', ...(dp !== undefined && { dp }) } : kind === 'currency' ? { num: 'currency', cur: { '€': 'EUR', $: 'USD', '£': 'GBP', '¥': 'JPY', RM: 'MYR' }[sym] || sym || 'MYR', ...(dp !== undefined && { dp }) } : kind === 'date' ? { num: 'date', ...(ds && { ds }) } : {});
      }
      readStyles(el);
    }
  };
  const numberEls = new Map();
  readStyles(stylesRoot); readStyles(root);
  // Number styles beyond a plain number or percentage: back as the custom code they were (sections from their maps)
  for (const [name, el] of numberEls) {
    const own = (el.children || []).filter((k) => k.type === 'tag');
    const maps = own.filter((k) => k.name === 'style:map');
    const isPct = el.name === 'number:percentage-style';
    const extraText = own.some((k) => k.name === 'number:text' && !(isPct && textOf(k).trim() === '%')); // (a percentage's own % is just that)
    // (a plain number is one with thousands separators, as Sheets' Number format has them: 0.000 without is its own code)
    const grouped = isPct || own.some((k) => k.name === 'number:number' && k.attribs['number:grouping'] === 'true');
    const plain = grouped && !maps.length && !extraText && !own.some((k) => k.name === 'style:text-properties' || k.name === 'number:fraction') && !own.some((k) => k.name === 'number:number' && k.attribs['number:display-factor']);
    if (plain || el.attribs['style:volatile'] === 'true') continue;
    const sub = (cond) => { const m = maps.find((k) => k.attribs['style:condition'] === cond); const e = m && numberEls.get(m.attribs['style:apply-style-name']); return e ? sectionFromStyle(e) : null; };
    const main = sectionFromStyle(el);
    let code;
    if (!maps.length) code = main;
    else if (sub('value()>=0') !== null) code = `${sub('value()>=0')};${main}`;
    else if (maps.length === 2 && sub('value()>0') !== null && sub('value()<0') !== null) code = `${sub('value()>0')};${sub('value()<0')};${main}`;
    else { // conditions of its own: [>100]0;0.00
      const secs = maps.map((k) => {
        const c = /^value\(\)\s*(<=|>=|!=|<>|<|>|=)\s*(-?[\d.]+)$/.exec(k.attribs['style:condition'] || ''), e = numberEls.get(k.attribs['style:apply-style-name']);
        return c && e ? `[${c[1] === '!=' ? '<>' : c[1]}${c[2]}]${sectionFromStyle(e)}` : null;
      });
      if (secs.every((s) => s !== null)) code = [...secs, main].join(';').replace(/\[([<>=!]+[^\]]*)\]\[(Red|Blue|Green|Black|White|Magenta|Cyan|Yellow)\]/g, '[$2][$1]');
    }
    if (code) dataStyles.set(name, { num: 'custom', code });
  }
  const formatOf = (name) => {
    const f = {};
    const chain = [];
    for (let s = styles.get(name), i = 0; s && i < 10; s = styles.get(s.parent), i++) chain.unshift(s);
    let data = null;
    const tp = {}, cp = {}, pp = {};
    for (const s of chain) { Object.assign(tp, s.tp); Object.assign(cp, s.cp); Object.assign(pp, s.pp); if (s.data) data = s.data; }
    if (/bold|[6-9]00/.test(tp['fo:font-weight'] || '')) f.b = 1;
    if (tp['fo:font-style'] === 'italic') f.i = 1;
    if (tp['style:text-underline-style'] && tp['style:text-underline-style'] !== 'none') f.u = 1;
    if (tp['style:text-line-through-style'] && tp['style:text-line-through-style'] !== 'none') f.s = 1;
    if (COLOR.test(tp['fo:color'] || '') && tp['fo:color'].toLowerCase() !== '#000000') f.color = tp['fo:color'].toLowerCase();
    if (COLOR.test(cp['fo:background-color'] || '') && cp['fo:background-color'].toLowerCase() !== '#ffffff') f.fill = cp['fo:background-color'].toLowerCase();
    if (cp['fo:wrap-option'] === 'wrap') f.wrap = 1;
    if (['top', 'middle', 'bottom'].includes(cp['style:vertical-align'])) f.va = cp['style:vertical-align'];
    const side = (s) => { const v = cp[`fo:border-${s}`] || cp['fo:border']; return v && v !== 'none' && !/^0+(\.0+)?(pt|cm|mm|in|px)?(\s|$)/.test(v); };
    const bd = ['top', 'bottom', 'left', 'right'].filter(side).map((s) => s[0]).join('');
    if (bd) f.bd = bd;
    const al = { start: 'left', left: 'left', center: 'center', end: 'right', right: 'right' }[pp['fo:text-align']];
    if (al) f.align = al;
    const rot = { 90: 'up', 270: 'down', 45: 'tiltup', 315: 'tiltdown' }[Number(cp['style:rotation-angle'])];
    if (rot) f.rot = rot;
    if (data && dataStyles.has(data)) Object.assign(f, dataStyles.get(data));
    return f;
  };
  // Frozen rows and columns, from the view settings.
  const frozenOf = new Map();
  const settings = parse(await zip.file('settings.xml')?.async('string'));
  (function find(n) {
    for (const el of tags(n)) {
      if (el.name === 'config:config-item-map-named' && el.attribs['config:name'] === 'Tables') {
        for (const t of tags(el, 'config:config-item-map-entry')) {
          const v = (k) => Number(textOf(tags(t, 'config:config-item').find((i) => i.attribs['config:name'] === k) || { children: [] })) || 0;
          const rows = v('VerticalSplitMode') === 2 ? v('VerticalSplitPosition') : 0, cols = v('HorizontalSplitMode') === 2 ? v('HorizontalSplitPosition') : 0;
          if (rows || cols) frozenOf.set(t.attribs['config:name'], { rows: Math.min(50, rows), cols: Math.min(26, cols) });
        }
      } else find(el);
    }
  })(settings);

  const out = [], threads = [];
  const body = (function find(n) { for (const k of tags(n)) { if (k.name === 'office:spreadsheet') return k; const f = find(k); if (f) return f; } return null; })(root);
  // Dropdowns: the content validations, by name (read for each sheet, as a reference to its own cells is relative to it).
  const validationDefs = new Map();
  for (const v of tags(tags(body, 'table:content-validations')[0] || { children: [] }, 'table:content-validation')) {
    const err = tags(v, 'table:error-message')[0], help = tags(v, 'table:help-message')[0];
    validationDefs.set(v.attribs['table:name'], { cond: v.attribs['table:condition'], strict: err?.attribs['table:display'] === 'true' && (err.attribs['table:message-type'] || 'stop') === 'stop', title: help?.attribs['table:title'] || '', message: err ? tags(err, 'text:p').map((p) => textOf(p)).join('\n').trim() : '' });
  }
  for (const t of tags(body, 'table:table')) {
    const name = String(t.attribs['table:name'] || `Sheet${out.length + 1}`).slice(0, 30);
    const tp = styles.get(t.attribs['table:style-name'])?.tablep || {};
    const hiddenSheet = tp['table:display'] === 'false'; // hidden there
    const tabColor = /^#[0-9a-f]{6}$/i.test(tp['table:tab-color'] || tp['tableooo:tab-color'] || '') ? (tp['table:tab-color'] || tp['tableooo:tab-color']).toLowerCase() : null; // its tab colour
    const cells = {}, formats = {}, notes = {}, colWidths = {}, rowHeights = {}, merges = [], hideRows = [], hideCols = [];
    const validated = new Map(); // content validation name → the cells naming it ([col, row])
    // Columns: widths, hidden ones, and each one's default cell style.
    const colDefault = [];
    let c0 = 0;
    const columns = [];
    // (a column group: a marker before and after its columns, to find where it starts and ends)
    (function cols(n) { for (const k of tags(n)) { if (k.name === 'table:table-column') columns.push(k); else if (k.name === 'table:table-column-group') { columns.push({ group: 'start', display: k.attribs['table:display'] }); cols(k); columns.push({ group: 'end' }); } else if (/^table:table-(header-)?columns$/.test(k.name)) cols(k); } })(t);
    const groups = [], openCols = [];
    // The sheet's own default width: its last columns, repeated to the edge of the sheet (LibreOffice writes them so).
    const tail = [...columns].reverse().find((k) => !k.group);
    const tailPx = tail && (Number(tail.attribs['table:number-columns-repeated']) || 1) >= 100 ? lengthPx(styles.get(tail.attribs['table:style-name'])?.colp?.['style:column-width']) : null;
    const isDefault = (px) => (tailPx ? px === tailPx : Math.abs(px - 85) <= 4 || Math.abs(px - 100) <= 2);
    for (const col of columns) {
      if (col.group === 'start') { openCols.push({ from: c0, display: col.display }); continue; }
      if (col.group === 'end') { const g = openCols.pop(); if (g && !openCols.length && c0 > g.from) groups.push({ axis: 'col', from: g.from, to: c0 - 1, display: g.display }); continue; }
      const rep = Math.min(Number(col.attribs['table:number-columns-repeated']) || 1, 1024 - c0);
      const st = styles.get(col.attribs['table:style-name']);
      const px = lengthPx(st?.colp?.['style:column-width']);
      for (let i = 0; i < rep && c0 < 702; i++, c0++) {
        if (px && !isDefault(px) && rep < 100) colWidths[colName(c0)] = Math.max(20, Math.min(1000, px));
        if (col.attribs['table:visibility'] === 'collapse' && rep < 100) hideCols.push(c0);
        colDefault[c0] = col.attribs['table:default-cell-style-name'];
      }
    }
    // Rows (in groups and header-rows too).
    const rowEls = [];
    const cellOf = new Map(); // draw:frame → [column, row] of the cell it's tied to
    (function rws(n) { for (const k of tags(n)) { if (k.name === 'table:table-row') rowEls.push(k); else if (k.name === 'table:table-row-group') { rowEls.push({ group: 'start', display: k.attribs['table:display'] }); rws(k); rowEls.push({ group: 'end' }); } else if (/^table:table-(header-)?rows$/.test(k.name)) rws(k); } })(t);
    let r = 1;
    const openRows = [];
    for (const row of rowEls) {
      if (row.group === 'start') { openRows.push({ from: r - 1, display: row.display }); continue; }
      if (row.group === 'end') { const g = openRows.pop(); if (g && !openRows.length && r - 1 > g.from) groups.push({ axis: 'row', from: g.from, to: r - 2, display: g.display }); continue; } // (an outermost group: Sheets' don't nest)
      const rep = Number(row.attribs['table:number-rows-repeated']) || 1;
      const cellsIn = tags(row).filter((k) => k.name === 'table:table-cell' || k.name === 'table:covered-table-cell');
      // (Empty rows still count when a cell has a dropdown: LibreOffice writes a dropdown's empty rows as one repeated row.)
      const empty = cellsIn.every((k) => !kids(k).length && !k.attribs['table:formula'] && k.attribs['office:value-type'] === undefined && !k.attribs['table:content-validation-name']);
      if (empty && rep > 1) { r += rep; if (r > 100000) break; continue; } // the rest of the sheet, empty
      const rst = styles.get(row.attribs['table:style-name']);
      for (let i = 0; i < Math.min(rep, 1000) && r <= 100000; i++, r++) {
        const h = lengthPx(rst?.rowp?.['style:row-height']);
        if (h && rst?.rowp?.['style:use-optimal-row-height'] !== 'true' && (rst?.rowp?.['style:use-optimal-row-height'] === 'false' ? h !== 24 : Math.abs(h - 17) > 3)) rowHeights[String(r)] = Math.max(16, Math.min(600, h));
        if (row.attribs['table:visibility'] === 'collapse') hideRows.push(r - 1);
        let c = 0;
        for (const cell of cellsIn) {
          const crep = Number(cell.attribs['table:number-columns-repeated']) || 1;
          const has = kids(cell).length || cell.attribs['table:formula'] || cell.attribs['office:value-type'];
          const vname = cell.attribs['table:content-validation-name'];
          if (vname && validationDefs.has(vname)) for (let j = 0; j < Math.min(crep, 1024) && c + j < 702; j++) { if (!validated.has(vname)) validated.set(vname, []); validated.get(vname).push([c + j, r]); }
          if (i === 0) for (const fr of tags(cell, 'draw:frame')) cellOf.set(fr, [c, r - 1]); // (a picture or chart tied to this cell: placed from its corner)
          if (!has && cell.attribs['table:style-name'] === undefined) { c += crep; continue; }
          for (let j = 0; j < Math.min(crep, has ? 1000 : 50) && c < 702; j++, c++) {
            if (cell.name === 'table:covered-table-cell') continue;
            const key = `${colName(c)}${r}`;
            const type = cell.attribs['office:value-type'];
            const formula = cell.attribs['table:formula'];
            let v = null;
            if (formula) { v = formulaFromOds(formula); if (/^=(TRUE|FALSE)$/i.test(v)) v = v.slice(1).toUpperCase(); } // (=TRUE(): LibreOffice's way of saving a TRUE cell)
            else if (type === 'float' || type === 'percentage' || type === 'currency') v = String(Number(cell.attribs['office:value']));
            else if (type === 'boolean') v = cell.attribs['office:boolean-value'] === 'true' ? 'TRUE' : 'FALSE';
            else if (type === 'date') {
              const dv = String(cell.attribs['office:date-value'] || ''), t = /T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(dv);
              v = t && !(t[1] === '00' && t[2] === '00' && (t[3] || '00') === '00') ? `${dv.slice(0, 10)} ${t[1]}:${t[2]}${t[3] && t[3] !== '00' ? `:${t[3]}` : ''}` : dv.slice(0, 10);
            } else if (type === 'time') {
              const m = /^-?PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(cell.attribs['office:time-value'] || '');
              v = m ? String(Math.round(((Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) / 86400) * 1e10) / 1e10) : textOf({ children: tags(cell, 'text:p') });
            }
            else {
              const ps = tags(cell, 'text:p');
              if (ps.length) v = ps.map(textOf).join('\n');
              // A link cell (LibreOffice's Insert → Hyperlink, or an Excel link it kept): its whole text one link to a
              // web page or an email address, kept as =HYPERLINK(…) as an Excel file's are.
              const links = (function find(n, acc = []) { for (const k of tags(n)) { if (k.name === 'text:a') acc.push(k); else find(k, acc); } return acc; })(cell);
              if (v && links.length === 1 && textOf(links[0]).trim() === v.trim()) v = linkCell({ text: v.trim(), hyperlink: links[0].attribs['xlink:href'] });
            }
            if (v !== null && v !== '') cells[key] = v;
            const f = formatOf(cell.attribs['table:style-name'] || colDefault[c]);
            if (Object.keys(f).length && (has || f.fill || f.bd)) formats[key] = f;
            const note = tags(cell, 'office:annotation')[0];
            if (note) {
              const text = tags(note, 'text:p').map(textOf).join('\n').trim();
              const who = textOf({ children: tags(note, 'dc:creator') }).trim();
              const when = textOf({ children: tags(note, 'dc:date') }).trim();
              // By someone (not Calc's "Unknown Author" for a note from Excel): a comment thread; Excel's old-style copy of
              // a thread too. Otherwise a note.
              const xl = threadFromNote(text);
              const thread = xl || (who && who !== 'Unknown Author' ? threadFromComment(text, who, Date.parse(when + (/(Z|[+-]\d\d:?\d\d)$/.test(when) ? '' : 'Z')) || null) : null);
              if (thread && threads.length < 1000) threads.push({ sheet: out.length, cell: key, ...thread });
              else if (text) notes[key] = text.slice(0, 2000);
            }
            const sc = Number(cell.attribs['table:number-columns-spanned']) || 1, sr = Number(cell.attribs['table:number-rows-spanned']) || 1;
            if (sc > 1 || sr > 1) merges.push(`${key}:${colName(c + sc - 1)}${r + sr - 1}`);
          }
        }
      }
    }
    // Dropdowns: each validation's cells as ranges (one rectangle when they make one, else a run down each column).
    const validations = [];
    for (const [vname, at] of validated) {
      const d = validationDefs.get(vname);
      const def = validationFromCondition(d.cond, d, t.attribs['table:name']) || ruleFromOdsCondition(d.cond, d);
      if (!def) continue;
      const cs = at.map(([c]) => c), rs = at.map(([, r]) => r);
      const [cmin, cmax, rmin, rmax] = [Math.min(...cs), Math.max(...cs), Math.min(...rs), Math.max(...rs)];
      const ranges = [];
      if (new Set(at.map(([c, r]) => `${c}:${r}`)).size === (cmax - cmin + 1) * (rmax - rmin + 1)) ranges.push(`${colName(cmin)}${rmin}:${colName(cmax)}${rmax}`);
      else for (const c of [...new Set(cs)].sort((a, b) => a - b)) {
        const rows = [...new Set(at.filter(([cc]) => cc === c).map(([, r]) => r))].sort((a, b) => a - b);
        let start = rows[0], prev = rows[0];
        for (const r of [...rows.slice(1), null]) { if (r === prev + 1) { prev = r; continue; } ranges.push(`${colName(c)}${start}:${colName(c)}${prev}`); start = prev = r; }
      }
      for (const range of ranges) if (validations.length < 500) validations.push({ id: `v${validations.length + 1}`, range, ...def });
    }
    // Conditional formatting LibreOffice keeps (calcext:conditional-formats), with the looks its styles give.
    const cfEl = tags(t, 'calcext:conditional-formats')[0];
    const rules = cfEl ? rulesFromCalcext(cfEl, { tags, formulaFromOds, look: (st) => { const f = formatOf(st); return { fill: f.fill, color: f.color, bold: !!f.b }; } }) : [];
    // The filter LibreOffice keeps for this sheet (an AutoFilter), with the values each column hides.
    const filter = filterFromOds(tags(tags(body, 'table:database-ranges')[0] || { children: [] }, 'table:database-range'), t.attribs['table:name'], cells, tags);
    // Where a cell's corner is on Sheets' grid (its widths and heights, the rest as Sheets draws them).
    const cellOrigin = (c, r0) => {
      let ox = 46, oy = 24;
      for (let k = 0; k < Math.min(c, 702); k++) ox += colWidths[colName(k)] ?? 100;
      for (let k = 1; k <= Math.min(r0, 100000); k++) oy += rowHeights[String(k)] ?? 24;
      return { x: ox, y: oy };
    };
    // Charts: the chart objects in frames on this sheet (in its shapes, or anchored in a cell), drawing from its cells.
    const charts = {};
    const framesIn = (n, acc = []) => { for (const k of tags(n)) { if (k.name === 'draw:frame' && tags(k, 'draw:object').length) acc.push(k); else if (k.name !== 'draw:frame') framesIn(k, acc); } return acc; };
    for (const fr of framesIn(t).slice(0, 20)) {
      const href = String(tags(fr, 'draw:object')[0].attribs['xlink:href'] || '').replace(/^\.\//, '').replace(/\/$/, '');
      const objXml = href && await zip.file(`${href}/content.xml`)?.async('string');
      if (!objXml) continue;
      const find = (n, name) => { for (const k of tags(n)) { if (k.name === name) return k; const f = find(k, name); if (f) return f; } return null; };
      const ch = chartFromObject(parse(objXml), fr, t.attribs['table:name'], { tags, textOf, find });
      if (ch && cellOf.has(fr)) { const o = cellOrigin(...cellOf.get(fr)); ch.x += o.x - 46; ch.y += o.y - 24; } // (its place measured from its cell; before, every chart LibreOffice tied to a cell came in at the top left)
      if (ch) charts[`o${Object.keys(charts).length + 1}`] = ch;
    }
    // Pictures: frames holding an image kept in the file, over the cells (tied to a cell, or to the sheet).
    const pictures = {};
    if (savePicture) {
      const imageFrames = (function find(n, acc = []) { for (const k of tags(n)) { if (k.name === 'draw:frame') { if (tags(k, 'draw:image').length && !tags(k, 'draw:object').length) acc.push(k); } else find(k, acc); } return acc; })(t);
      for (const fr of imageFrames.slice(0, 50)) {
        const href = String(tags(fr, 'draw:image')[0].attribs['xlink:href'] || '').replace(/^\.\//, '');
        const ext = /\.(png|jpe?g|gif|bmp|webp)$/i.exec(href)?.[1]?.toLowerCase();
        const data = ext && !/^[a-z]+:/i.test(href) && await zip.file(href)?.async('nodebuffer');
        if (!data) continue; // (a linked picture, or a kind a browser can't show: .svm, .wmf, .emf)
        const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' }[ext];
        const alt = (tags(fr, 'svg:desc')[0] ? textOf(tags(fr, 'svg:desc')[0]) : '') || tags(fr, 'svg:title').map(textOf).join('') || fr.attribs['draw:name'] || '';
        let file = null;
        try { file = await savePicture(href.split('/').pop(), data, mime); } catch { file = null; }
        if (!file) continue;
        const o = cellOf.has(fr) ? cellOrigin(...cellOf.get(fr)) : { x: 46, y: 24 };
        const w = Math.max(8, lengthPx(fr.attribs['svg:width']) || 200), h = Math.max(8, lengthPx(fr.attribs['svg:height']) || 150);
        pictures[`p${Object.keys(pictures).length + 1}`] = { file, ...(alt.trim() && { alt: alt.trim().slice(0, 200) }), x: o.x + (lengthPx(fr.attribs['svg:x']) || 0), y: o.y + (lengthPx(fr.attribs['svg:y']) || 0), w, h };
      }
    }
    // Groups: collapsed when LibreOffice says so (or all their rows or columns are hidden); what they hide is theirs.
    const sheetGroups = groups.map((g) => {
      const hidden = g.axis === 'row' ? hideRows : hideCols;
      const inside = (i) => i >= g.from && i <= g.to;
      const all = Array.from({ length: g.to - g.from + 1 }, (_, k) => g.from + k).every((i) => hidden.includes(i));
      const collapsed = g.display === 'false' || all;
      if (collapsed) { const keep = hidden.filter((i) => !inside(i)); hidden.splice(0, hidden.length, ...keep); }
      return { axis: g.axis, from: g.from, to: g.to, collapsed };
    }).filter((g) => g.to - g.from < 5000).sort((a, b) => (a.axis === b.axis ? a.from - b.from : a.axis < b.axis ? -1 : 1));
    const frozen = frozenOf.get(t.attribs['table:name']);
    const hide = hideRows.length || hideCols.length ? { ...(hideRows.length && { rows: hideRows }), ...(hideCols.length && { cols: hideCols }) } : null;
    out.push({ ...(Object.keys(pictures).length && { pictures }), ...(Object.keys(charts).length && { charts }), ...(filter && { filter }), ...(validations.length && { validations }), ...(rules.length && { rules }), name, ...(tabColor && { tabColor }), ...(hiddenSheet && { hidden: true }), cells, colWidths, ...(Object.keys(rowHeights).length && { rowHeights }), ...(merges.length && { merges }), ...(Object.keys(formats).length && { formats }), ...(frozen && { frozen }), ...(hide && { hide }), ...(sheetGroups.length && { groups: sheetGroups }), ...(Object.keys(notes).length && { notes }) });
  }
  // Named ranges ("Sales" = $Sheet1.$A$2:.$A$10): on the sheet they point into, as Sheets keeps them.
  for (const nr of tags(tags(body, 'table:named-expressions')[0] || { children: [] }, 'table:named-range')) {
    const nm = nr.attribs['table:name'] || '';
    const m = /^\$?('(?:[^']|'')+'|[^.]+)\.\$?([A-Z]{1,3})\$?(\d+)(?::(?:\$?(?:'(?:[^']|'')+'|[^.]+))?\.\$?([A-Z]{1,3})\$?(\d+))?$/i.exec(nr.attribs['table:cell-range-address'] || '');
    if (!m || !/^[A-Za-z_][A-Za-z0-9_.]{0,99}$/.test(nm) || /^[A-Za-z]{1,3}\d+$/.test(nm)) continue;
    const sheetName = m[1].replace(/^'|'$/g, '').replace(/''/g, "'");
    const sh = out.find((x) => x.name === sheetName.slice(0, 30));
    if (!sh) continue;
    const a = `${m[2]}${m[3]}`.toUpperCase(), b = m[4] ? `${m[4]}${m[5]}`.toUpperCase() : a;
    (sh.names ||= {})[nm] = a === b ? a : `${a}:${b}`;
  }
  // The hidden sheet of dropdown choices our Excel download writes (here when such a file was saved as .ods):
  // its choices back in the dropdowns, and the sheet left out.
  const hidden = out.find((x) => x.name === '_choices');
  if (hidden && out.length > 1) {
    out.splice(out.indexOf(hidden), 1);
    for (const sh of out) {
      sh.validations = sh.validations?.map((v) => {
        const m = /^_choices!([A-Z]+)(\d+):([A-Z]+)(\d+)$/i.exec(v.source || '');
        if (!m) return v;
        const values = [];
        for (let r = Number(m[2]); r <= Number(m[4]); r++) { const t = hidden.cells[`${m[1].toUpperCase()}${r}`]; if (t !== undefined && t !== '') values.push(String(t)); }
        const { source, ...rest } = v;
        return { ...rest, values: [...new Set(values)].slice(0, 200) };
      });
    }
  }
  if (!out.length) out.push({ name: 'Sheet1', cells: {}, colWidths: {} });
  const book = tidyBook({ sheets: out }); // (function names in capitals, sheet names as the sheets have them)
  odsComments.set(book, threads);
  return book;
}
