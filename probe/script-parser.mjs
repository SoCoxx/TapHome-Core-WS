// Checks the syntax of a TapHome script or formula: would a Core with this protocol version be able to read it?
// No TapHome software is needed. What the language contains (functions with their number of parameters, data types, enums,
// and since which protocol version) is in schema/script-language.json; the grammar is here. It accepts and refuses the same
// texts as the Core, also where the Core is odd (see the comments); script-check.mjs --app compares it with the app's engine.
//
//   checkScript(text, { protocol, vars, deviceVars, constants, sleep, customErrors, assume })
//     -> { ok: true, assumed: [names] }  or  { ok: false, line, error, assumed }
//   protocol      the Core's protocol version (default: of the Core the tools were tested with)
//   vars          names the script may read and set, such as module variables
//   deviceVars    names of device values (formula rules and conditions); constants: names it may only read
//   sleep, customErrors   false where the Core doesn't allow SLEEP or ADDERROR/ADDWARNING/ADDINFO, as in rules
//   assume        true: an unknown name is taken for a variable and listed in "assumed" instead of being an error
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// in TapHome-MCP the schema folder is under shared/
const SCHEMA = [join(HERE, '..', 'schema'), join(HERE, '..', '..', 'shared', 'schema')].find((d) => existsSync(join(d, 'script-language.json')));
export const LANGUAGE_FILE = join(SCHEMA ?? join(HERE, '..', 'schema'), 'script-language.json');
const up = (s) => s.toUpperCase();
const byName = (o) => new Map(Object.entries(o).map(([name, v]) => [up(name), { name, ...v }]));
let language = null;
export function loadLanguage() {
  if (language) return language;
  const { functions, types } = JSON.parse(readFileSync(LANGUAGE_FILE, 'utf8'));
  language = { functions: byName(functions), types: byName(types) };
  for (const t of language.types.values()) if (t.values) t.values = new Map(Object.entries(t.values).map(([k, [value, since]]) => [up(k), { value, since }]));
  return language;
}
export const testedProtocol = () => JSON.parse(readFileSync(join(SCHEMA, 'tested.json'), 'utf8')).core.protocolVersion;

const NEW_ENGINE = 90; // from here on the engine has properties of device values and checks nested properties
const isSpace = (c) => c !== undefined && /[\s\u0085]/.test(c) && c !== '\ufeff';
const isLetter = (c) => c !== undefined && /\p{L}/u.test(c);
const isDigit = (c) => c !== undefined && /\p{N}/u.test(c);
const WORD_END = new Set('(),\n&*+-/"<>\\:=;!');
// longest first; [text, priority (lower binds tighter), comparison]
const OPERATORS = [['<<=', 2], ['>>=', 2], ['+=', 1], ['-=', 1], ['*=', 0], ['/=', 0], ['<<', 2], ['>>', 2], ['<>', 4, true], ['!=', 4, true], ['<=', 3, true], ['>=', 3, true],
  ['&=', 5], ['|=', 6], ['^=', 6], ['+', 1], ['-', 1], ['*', 0], ['/', 0], ['<', 3, true], ['>', 3, true], ['&', 5], ['|', 6], ['^', 6], ['=', 4, true]];
const WORD_OPERATORS = [['OR', 9], ['AND', 7], ['XOR', 8]];

class ScriptError extends Error {}
const fail = (m) => { throw new ScriptError(m); };

// What the parser keeps of an expression: { kind }, with { value } for a number and { block: true } for IF, WHILE and
// comments, which need no semicolon after them.
class Parser {
  constructor(text, o) {
    this.s = text; this.i = 0; this.o = o; this.lang = loadLanguage();
    const set = (l) => new Set((l ?? []).map(up));
    this.vars = set(o.vars); this.deviceVars = set(o.deviceVars); this.constants = set(o.constants);
    this.locals = new Set(); this.assumed = new Map();
  }
  get char() { return this.s[this.i]; }
  get end() { return this.i >= this.s.length; }
  get line() { return this.s.slice(0, this.i).split('\n').length; }
  // The Core doesn't look at the last characters of the text here: "MIN(1, )" is an error at the very end, but fine before a ";".
  followedBy(t) {
    let i = this.i;
    while (i < this.s.length - t.length && isSpace(this.s[i])) i++;
    return i < this.s.length - t.length && this.s.startsWith(t, i);
  }
  space(stop) {
    const from = this.i;
    while (!this.end && isSpace(this.char) && !stop?.includes(this.char)) this.i++;
    return this.i > from;
  }
  word(stop) {
    let i = this.i;
    while (i < this.s.length && !isSpace(this.s[i]) && !WORD_END.has(this.s[i]) && !stop.includes(this.s[i])) i++;
    return this.s.slice(this.i, i);
  }
  operator(list) {
    const op = list.find(([t]) => up(this.s.substr(this.i, t.length)) === t);
    if (op) this.i += op[0].length;
    return op;
  }
  has(name) { return this.locals.has(name) || this.vars.has(name) || this.assumed.has(name); }
  defined(name) { return this.has(name) || this.deviceVars.has(name) || this.constants.has(name); }
  // a word that only newer Cores know is an ordinary name for this one
  tooNew(x) { return x?.since > this.o.protocol; }
  since(n, what) { if (n > this.o.protocol) fail(`${what} needs a newer Core (protocol ${n}, this one has ${this.o.protocol})`); }

  // ---------- statements ----------
  script() {
    while (!this.end) {
      const x = this.expression(';');
      if (!x) { if (this.char === ';') { this.i++; this.space(); } continue; }
      if (this.end) break;
      if (!x.block) { if (this.char !== ';') fail(`Unexpected character '${this.char}' at the end of statement, expected ';'`); this.i++; }
    }
  }
  // the statements of a block; stops at one of the keywords, or at an empty statement
  block(keywords) {
    for (;;) {
      const x = this.expression(';', { keywords });
      if (!x) return;
      if (this.end) fail(`Unexpected end, expected ${keywords.at(-1)}`);
      if (!x.block) { if (this.char !== ';') fail(`Unexpected character '${this.char}' at the end of statement, expected ';'`); this.i++; }
    }
  }
  // An empty statement ends a block early: IF then finds no END, and a loop would keep the Core busy forever.
  empty(keyword) {
    if (this.char === ';') fail(`Empty statement in a block: a ';' after END, LOOP or another ';' is not allowed inside IF, WHILE and DO`);
    fail(`Unexpected '${this.word('') || this.char}', expected ${keyword}`);
  }
  keyword(stop) { this.space(); return this.end ? null : up(this.word(stop)); }
  ifStatement(stop) {
    this.expression('\n');
    this.block(['ELSE', 'ELSEIF', 'END']);
    let w = this.keyword(stop);
    while (w === 'ELSEIF') {
      this.i += w.length;
      this.expression('\n');
      this.block(['ELSE', 'ELSEIF', 'END']);
      w = this.keyword(stop);
    }
    if (w === 'ELSE') { this.i += w.length; this.block(['END']); w = this.keyword(stop); }
    if (w === null) fail('Unexpected end of IF statement, expected END');
    if (w !== 'END') this.empty('END');
    this.i += w.length;
    return { kind: 'if', block: true };
  }
  condition() {
    this.space();
    if (this.end) fail('Expected a condition');
    const paren = this.char === '(';
    if (paren) this.i++;
    this.space();
    if (this.end) fail('Unexpected end, expected a condition');
    const x = this.expression(paren ? ')' : '\n');
    if (paren) { if (this.char !== ')') fail("Expected ')' after the condition"); this.i++; }
    return x;
  }
  loopBody(stop) {
    for (;;) {
      const from = this.i;
      this.block(['LOOP']);
      const w = this.keyword(stop);
      if (w === null) fail('Unexpected end of the loop, expected LOOP');
      if (w === 'LOOP') { this.i += w.length; return; }
      if (this.i === from || this.char === ';') this.empty('LOOP');
    }
  }
  whileStatement(stop) {
    if (!this.condition()) fail('Expected a condition');
    if (this.end) fail('Unexpected end of WHILE, expected LOOP');
    this.loopBody(stop);
    return { kind: 'while', block: true };
  }
  doStatement(stop) {
    this.space();
    if (this.end) fail('Unexpected end of DO, expected LOOP');
    this.loopBody(stop);
    if (this.keyword(stop) !== 'WHILE') fail('Expected WHILE and a condition after LOOP');
    this.i += 5;
    this.condition();
    return { kind: 'while', block: true };
  }
  // after the type (or VAR): name [:= value]
  declaration(what, stop, type) {
    this.space();
    const name = this.end ? '' : this.word(stop);
    if (!name) fail(`Expected a variable name after '${what}'`);
    if (!isLetter(name[0])) fail(`Variable name '${name}' must start with a letter`);
    if ([...name].some((c) => !isLetter(c) && !isDigit(c))) fail(`Variable name '${name}': only letters and digits are allowed`);
    this.i += name.length;
    this.space();
    if (this.followedBy(':=')) {
      this.i += 2;
      if (!this.expression(';', { type: type?.values && type }) && !type) fail(`Missing value of the variable '${name}'`);
    } else if (!type) fail(`Variable '${name}' must have an initial value`);
    const key = up(name);
    if (this.defined(key)) fail(`'${name}' is already used for a variable or constant`);
    this.locals.add(key);
    return { kind: 'declaration' };
  }

  // ---------- expressions ----------
  // Reads up to one of the "stop" characters. null: there was nothing. "single": only one operand, for ! and a sign.
  // "type": an enum whose values may be written without its name.
  expression(stop, { single = false, keywords = null, type = null } = {}) {
    const items = [], ops = [];
    let afterValue = false, first = false;
    const value = (x) => { items.push(x); afterValue = first = true; };
    while (!this.end && !(single && first)) {
      const c = this.char;
      if (stop.includes(c)) break;
      if (c === '#') {
        if (items.length) fail('A comment must start on a new line, after a complete statement');
        while (!this.end && this.char !== '\n') this.i++;
        value({ kind: 'comment', block: true });
        break;
      }
      if (isLetter(c)) {
        const w = this.word(stop);
        if (keywords?.includes(up(w))) break;
        const x = this.name(w, stop, type);
        if (x.leave) return x.leave; // IF, WHILE, DO, BREAK and CONTINUE end the expression, whatever was before them
        if (x.op) { this.addOperator(items, ops, x.op); afterValue = false; first = true; } else value(x);
        continue;
      }
      if (isDigit(c)) { value(this.number()); continue; }
      if ((c === '-' || c === '+') && !afterValue) {
        this.i++; this.space();
        if (this.end) fail(`Unexpected end after '${c}'`);
        if (isDigit(this.char)) { const n = this.decimal(); value({ kind: 'number', value: c === '-' ? -n : n }); continue; }
        if (!this.expression(',)', { single: true })) fail(`Missing value after '${c}'`);
        value({ kind: 'sign' });
        continue;
      }
      if (c === '!' && this.s[this.i + 1] !== '=') {
        this.i++;
        if (!this.expression(',)', { single: true })) fail("Missing value after '!'");
        value({ kind: 'not' });
        continue;
      }
      if (c === '"' || c === "'") { value(this.string(c)); continue; }
      if (c === '(') {
        this.i++;
        if (!this.expression(')')) fail("Missing expression between '(' and ')'");
        this.space();
        if (this.char !== ')') fail(this.end ? "Unexpected end, expected ')'" : `Unexpected character '${this.char}', expected ')'`);
        this.i++;
        value({ kind: 'parentheses' });
        continue;
      }
      if (c === '{') { value(this.collection()); continue; }
      const op = this.operator(OPERATORS);
      if (op) { this.addOperator(items, ops, op); afterValue = false; first = true; } else if (!this.space(stop)) fail(`Unexpected character '${c}'`);
    }
    return this.merge(items, ops);
  }
  addOperator(items, ops, op) {
    if (!items.length) fail(`An expression can't start with the operator '${op[0]}'`);
    ops.push(op);
  }
  // Joins the operands by priority. Only one thing can still go wrong there: a comparison with a literal NaN.
  merge(items, ops) {
    if (!items.length) return null;
    if (ops.length ? items.length !== ops.length + 1 : false) fail(items.length > ops.length + 1 ? 'Missing operator between two values' : `Missing value after the operator '${ops.at(-1)[0]}'`);
    if (!ops.length && items.length > 1) fail('Missing operator between two values');
    while (ops.length) {
      let at = 0;
      for (let k = 1; k < ops.length; k++) if (ops[k][1] < ops[at][1]) at = k;
      if (ops[at][2] && [items[at], items[at + 1]].some((x) => Number.isNaN(x.value))) fail('A comparison with NaN is always false, use ISNAN()');
      items.splice(at, 2, { kind: 'operation' });
      ops.splice(at, 1);
    }
    return items[0];
  }
  decimal() {
    const from = this.i;
    while (!this.end && (isDigit(this.char) || this.char === '.')) this.i++;
    const t = this.s.slice(from, this.i);
    if (!/^[0-9]+\.?[0-9]*$/.test(t)) fail(`Incorrect number '${t}'`);
    return Number(t);
  }
  number() {
    for (const [mark, digits] of [['x', /[a-fA-F\p{N}]/u], ['b', /[01]/]]) {
      if (this.char !== '0' || this.s[this.i + 1] !== mark) continue;
      const from = this.i;
      this.i += 2;
      while (!this.end && digits.test(this.char)) this.i++;
      if (this.i - from <= 2) fail(`Number '0${mark}' has no digits`);
      return { kind: 'bits' };
    }
    return { kind: 'number', value: this.decimal() };
  }
  // "text" or 'c'; the escapes are those of .NET regular expressions
  string(quote) {
    const from = ++this.i;
    let length = 0;
    while (!this.end && this.char !== quote) {
      length++;
      if (this.char !== '\\') { this.i++; continue; }
      const m = /^\\(?:[0-7]{1,3}|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|c[@-_a-z]|[abefnrtv]|[^\p{L}\p{Mn}\p{Nd}\p{Pc}\u200c\u200d])/u.exec(this.s.slice(this.i, this.i + 8));
      if (!m) { this.i = from; fail(`Unknown escape '${this.s.slice(this.s.indexOf('\\', from)).slice(0, 2)}' in a text; write \\\\ for a backslash`); }
      this.i += m[0].length;
    }
    if (this.end) { this.i = from; fail(`Unexpected end, the text that starts here has no closing ${quote}`); }
    this.i++;
    if (quote === "'" && length !== 1) fail(`'…' holds exactly one character, use "…" for a text`);
    return { kind: 'text' };
  }
  collection() {
    this.i++;
    let n = 0;
    for (let c = '{'; c !== '}';) {
      if (this.end) fail("Unexpected end, expected '}'");
      if (this.expression('},')) n++; else if (this.followedBy('}')) break;
      if (this.end) fail("Unexpected end, expected '}' or ','");
      c = this.char;
      if (c === ',') this.i++;
    }
    if (!n) fail('A collection needs at least one element');
    this.i++;
    return { kind: 'collection' };
  }
  // value of an enum, written as "Name" or "Type.Name"
  enumValue(type, w) {
    const v = up(w).startsWith(`${up(type.name)}.`) ? w.slice(type.name.length + 1) : w;
    const known = type.values.get(up(v)) ?? (/^\d+$/.test(v) ? [...type.values.values()].find((x) => x.value === Number(v)) : undefined);
    if (this.tooNew(known) && this.defined(up(w))) return undefined;
    if (known) this.since(known.since, `${type.name}.${v}`);
    return known;
  }
  // everything that starts with a letter
  name(w, stop, type) {
    const { functions, types } = this.lang, W = up(w), dot = w.indexOf('.');
    const take = (n = w.length) => { this.i += n; };
    if (type && this.enumValue(type, w)) { take(); return { kind: 'enum' }; }
    const later = /^\s*/.exec(this.s.slice(this.i + w.length))[0], paren = this.s[this.i + w.length + later.length] === '(';
    const known = (x, name) => (this.tooNew(x) && name ? undefined : x);
    const fn = known(functions.get(W), !paren), dataType = known(types.get(W), this.defined(W));
    if (dataType) {
      const from = this.i;
      take();
      const call = fn && this.followedBy('(');
      if (!call) { this.since(dataType.since, `The data type ${dataType.name}`); return this.declaration(w, stop, dataType); }
      this.i = from;
    }
    if (W === 'COLLECTION') { take(); return this.collectionDeclaration(stop); }
    if (W === 'NAN') { take(); return { kind: 'number', value: NaN }; }
    if (W === 'NULL' || W === 'TRUE' || W === 'FALSE') { take(); return { kind: 'constant' }; }
    if (W === 'VAR') { take(); return this.declaration(w, stop, null); }
    if (this.deviceVars.has(W) || this.has(W)) { take(); return this.variable(stop, `the value of '${w}'`, { kind: 'variable' }); }
    if (this.constants.has(W)) { take(); return { kind: 'constant' }; }
    if (dot > 0) {
      const base = w.slice(0, dot), property = w.slice(dot + 1), enumType = types.get(up(base));
      if (enumType?.values) { if (!this.enumValue(enumType, w)) fail(`${enumType.name} has no value '${property}'`); take(); return { kind: 'enum' }; }
      const fixed = this.constants.has(up(base)), modern = this.o.protocol >= NEW_ENGINE;
      if (this.has(up(base)) || fixed || (modern && this.deviceVars.has(up(base)))) {
        if (!property || (modern && (!isLetter(property[0]) || property.split('.').includes('')))) fail(`Expected a property name after '${base}.'`);
        take();
        if (this.followedBy(':=')) {
          if (fixed) fail(`Can't set a property of the constant '${base}'`);
          if (modern && property.includes('.')) fail(`Can't set a property of a property (${w})`);
        }
        return this.variable(stop, null, { kind: 'property' });
      }
    }
    if (W === 'WHILE') { take(); return { leave: this.whileStatement(stop) }; }
    if (W === 'DO') { take(); return { leave: this.doStatement(stop) }; }
    if (W === 'BREAK' || W === 'CONTINUE') { take(); return { leave: { kind: 'jump' } }; }
    if (fn) return this.call(fn, w, stop);
    const op = this.operator(WORD_OPERATORS); // by the first letters: "ORx" is OR and x
    if (op) return { op };
    if (paren && !later.includes('\n')) fail(`Unknown function '${w}'`);
    if (!this.o.assume) fail(`Unknown variable or constant '${w}'`);
    this.assumed.set(W, w);
    take();
    return this.variable(stop, `the value of '${w}'`, { kind: 'variable' });
  }
  // a variable was read; is it set here?   "needs" null: the Core doesn't mind a missing value after := of a property
  variable(stop, needs, x) {
    if (!this.followedBy(':=')) return x;
    this.space();
    this.i += 2;
    if (!this.expression(stop) && needs) fail(`Missing ${needs} after ':='`);
    return { kind: 'assignment' };
  }
  collectionDeclaration(stop) {
    this.space();
    if (this.char !== '<') fail("Expected '<' after 'Collection'");
    this.i++;
    const w = this.end ? '' : this.word('>');
    if (!w) fail("Expected the type of the elements after 'Collection<'");
    const type = this.lang.types.get(up(w));
    if (!type) fail(`Unsupported type '${w}' of the elements of a collection`);
    this.i += w.length;
    if (this.char !== '>') fail("Expected '>'");
    this.i++;
    this.since(type.since, `The data type ${type.name}`);
    return this.declaration('Collection', stop, {});
  }
  call(fn, w, stop) {
    const from = this.i;
    this.i += w.length;
    if (this.end) fail(`Expected '(' after the function name '${w}'`);
    if (this.space() && this.end) fail(`Unexpected end, expected '(' after '${w}'`);
    if (this.char !== '(') {
      if (fn.name !== 'IF') fail(`Expected '(' after the function name '${w}'`);
      this.i = from + w.length;
      return { leave: this.ifStatement(stop) };
    }
    this.i++;
    if (this.end) fail("Unexpected end, expected ')'");
    this.space();
    if (this.end) fail("Unexpected end, expected ')'");
    const args = [];
    for (let c = this.char; c !== ')';) {
      if (this.end) fail(`Unexpected end in the parameters of ${fn.name}`);
      const type = fn.enums?.[args.length] && this.lang.types.get(up(fn.enums[args.length]));
      const x = this.expression(',)', { type });
      if (!x) { if (this.followedBy(')')) break; fail(`Missing parameter ${args.length + 1} of ${fn.name}`); }
      args.push(x);
      if (this.end) fail(`Unexpected end in the parameters of ${fn.name}, expected ')' or ','`);
      c = this.char;
      if (c === ',') this.i++;
    }
    this.i++;
    if (fn.name === 'IF' && args.length === 1) { // IF (condition) and a new line: the statement, not the function
      this.i = from + w.length;
      return { leave: this.ifStatement(stop) };
    }
    this.since(fn.since, `The function ${fn.name}`);
    const n = args.length;
    if (n < fn.min) fail(`${fn.name} needs at least ${fn.min} parameter${fn.min === 1 ? '' : 's'}, it has ${n}`);
    if (n > fn.max) fail(`${fn.name} takes at most ${fn.max} parameter${fn.max === 1 ? '' : 's'}, it has ${n}`);
    if (fn.even && n % 2) fail(`${fn.name} needs a value, pairs of a case and a result, and a default: an even number of parameters, it has ${n}`);
    if (fn.name === 'SLEEP' && this.o.sleep === false) fail('SLEEP is not allowed here');
    if (/^ADD(ERROR|WARNING|INFO)$/.test(fn.name) && this.o.customErrors === false) fail(`${fn.name} is not allowed here`);
    if (fn.name === 'HYSTERESIS' && args[1].kind === 'number' && args[2].kind === 'number' && args[1].value <= args[2].value) fail('HYSTERESIS: the upper threshold must be higher than the lower one');
    return { kind: 'call' };
  }
}

export function checkScript(text, options = {}) {
  const p = new Parser(text ?? '', { ...options, protocol: options.protocol ?? testedProtocol() });
  const assumed = () => [...p.assumed.values()];
  try { p.script(); return { ok: true, assumed: assumed() }; } catch (e) {
    if (!(e instanceof ScriptError)) throw e;
    return { ok: false, line: p.line, error: e.message, assumed: assumed() };
  }
}
