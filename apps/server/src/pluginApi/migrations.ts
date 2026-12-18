import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { POSTGRES_FUNCTIONS, TABLE_FUNCTIONS } from './postgresFunctions.js'

/**
 * A plugin's migrations (0.9.21, the Plugin API): a Drizzle-kit folder, run after Slandr's own in a journal table of
 * the plugin's (`<prefix>migrations`, in Drizzle's schema). Before any runs, what Drizzle would run is read: the files
 * its `meta/_journal.json` names, each in the folder itself (a name that leaves it is refused), as Drizzle reads them,
 * each part between breakpoints as Postgres reads one query.
 *
 * **An allow-list.** A plugin's migration may:
 *   - create, change and drop its own tables, indexes, sequences and types (CREATE, ALTER and DROP TABLE, INDEX,
 *     SEQUENCE and TYPE), each named with its prefix, in the public schema;
 *   - change the rows of its own tables (INSERT, UPDATE, DELETE, TRUNCATE), reading any table as it does (copying from
 *     an old table of its own, say).
 * Anything else is refused, with the statement named: a view, a function, a trigger, a rule, a policy, an extension,
 * a schema, DO, SET, GRANT, COMMENT, a SELECT on its own… So is a name outside its prefix in what it makes, changes,
 * drops, writes or makes a foreign key to, a schema other than public, a table inheriting from (or a partition of) one
 * not its own, and a row change inside a WITH or a subquery. Nor may its own be tied to Slandr's objects otherwise: a
 * column's, attribute's or sequence's type is Postgres's or its own, a stored expression (a default, a check, a generated
 * column, an index, a partition key) calls Postgres's built-in functions only (postgresFunctions.ts), and one that takes
 * a table or sequence by its name (nextval, currval, setval…) or a cast to regclass names its own, as a plain string; a
 * constraint's name is its own, renamed too. Strings (continued over a newline as Postgres continues them), quoted names, dollar quotes and
 * comments (`--` ending at \n or \r) are read by one tokenizer, left to right, whichever opens first, as Postgres
 * reads them.
 *
 * **A guard rail, not a sandbox:** it catches a plugin's mistakes (a table outside its own prefix), not a plugin written
 * to get round it (a function call in a value written to its rows isn't read, for one, and a part that turns
 * standard_conforming_strings off through one changes how Postgres reads the next). A plugin is trusted code an Admin chooses to install,
 * since it runs in Slandr's own process. Slandr names none of its own tables `plugin_…`.
 */

export interface MigrationProblem {
  file: string
  /** What the statement does, and to what: "creates the table \"user_notes\"" */
  what: string
}

// ---------------------------------------------------------------- the tokenizer

type Token =
  /** A bare word (a keyword or a name), in lower case as Postgres folds it. */
  | { t: 'word'; v: string; raw: string }
  /** A "quoted" name, as written (case kept, "" read as "). */
  | { t: 'quoted'; v: string; raw: string }
  /**
   * A string of any kind ('…', E'…', $$…$$, B'…', X'…', N'…'). Its contents are read only where it names something (a
   * sequence for nextval): `v`, as Postgres reads a '…', E'…' or $$…$$ string, continued segments joined; null otherwise.
   */
  | { t: 'string'; v: string | null; raw: string }
  /** A number, a $1 parameter, an operator, or punctuation: ( ) , ; . [ ] */
  | { t: 'other'; v: string; raw: string }

const WORD_START = /[A-Za-z_\u0080-￿]/
const WORD_PART = /[A-Za-z0-9_$\u0080-￿]/
const OPERATOR = /[+\-*/<>=~!@#%^&|`?]/
const SPACE = /[ \t\n\r\f\v]/

class Unreadable extends Error {}

/** SQL as Postgres's lexer reads it (standard_conforming_strings on, its default since 9.1). */
export function tokenize(sql: string): Token[] {
  const out: Token[] = []
  let i = 0
  const n = sql.length
  // Where a string goes on after its closing quote, as Postgres's `quotecontinue` reads it: spaces, tabs and form feeds,
  // then a newline (\n or \r), then any more white space or `--` comments each ended by a newline, then a quote. The
  // next segment is the same string, read in the same way (an E string's backslashes stay escapes). -1: it doesn't.
  const continued = (from: number) => {
    let j = from
    while (j < n && /[ \t\f]/.test(sql[j])) j++
    if (sql[j] !== '\n' && sql[j] !== '\r') return -1
    for (;;) {
      if (SPACE.test(sql[j] ?? '')) { j++; continue }
      if (sql[j] === '-' && sql[j + 1] === '-') {
        while (j < n && sql[j] !== '\n' && sql[j] !== '\r') j++
        if (j >= n) return -1
        continue
      }
      return sql[j] === "'" ? j : -1
    }
  }
  // A '…' string from i (at its opening quote), backslash escapes read only in an E string; a quoted name ("…") never
  // continues
  // Its value as it goes, as Postgres reads it: '' a quote, and in an E string \\ \' and the like the character after
  // the backslash (an escape that stands for another, \n or \x41, leaves the value unread: null)
  let value: string | null = ''
  const quoted = (escapes: boolean, quote: string) => {
    let j = i + 1
    value = ''
    for (;;) {
      if (j >= n) throw new Unreadable(`has a ${quote === '"' ? 'quoted name' : 'string'} that never ends`)
      const c = sql[j]
      if (escapes && c === '\\') {
        const e = sql[j + 1] ?? ''
        value = value !== null && /^[\\'"]$/.test(e) ? value + e : null
        j += 2
        continue
      }
      if (c === quote) {
        if (sql[j + 1] === quote) { if (value !== null) value += quote; j += 2; continue }
        const next = quote === "'" ? continued(j + 1) : -1
        if (next < 0) return j + 1
        j = next + 1
        continue
      }
      if (value !== null) value += c
      j++
    }
  }
  while (i < n) {
    const c = sql[i]
    // White space as Postgres has it (a no-break space isn't: it's part of a name)
    if (SPACE.test(c)) { i++; continue }
    // Comments: -- to the line's end (\n or \r, as Postgres ends one), /* … */ nested as Postgres nests them
    if (c === '-' && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n' && sql[i] !== '\r') i++; continue }
    if (c === '/' && sql[i + 1] === '*') {
      let depth = 0
      do {
        if (i >= n) throw new Unreadable('has a /* comment that never ends')
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2 } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2 } else i++
      } while (depth > 0)
      continue
    }
    if (c === "'") { const end = quoted(false, "'"); out.push({ t: 'string', v: value, raw: sql.slice(i, end) }); i = end; continue }
    if (c === '"') {
      const end = quoted(false, '"')
      const raw = sql.slice(i, end)
      out.push({ t: 'quoted', v: raw.slice(1, -1).replace(/""/g, '"'), raw })
      i = end
      continue
    }
    // A dollar quote ($$…$$, $tag$…$tag$): a string, whatever is in it; $1 is a parameter
    if (c === '$') {
      const m = /^\$([A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/.exec(sql.slice(i))
      if (m) {
        const close = sql.indexOf(m[0], i + m[0].length)
        if (close < 0) throw new Unreadable('has a dollar-quoted string that never ends')
        out.push({ t: 'string', v: sql.slice(i + m[0].length, close), raw: sql.slice(i, close + m[0].length) })
        i = close + m[0].length
        continue
      }
      let j = i + 1
      while (j < n && /[0-9]/.test(sql[j])) j++
      out.push({ t: 'other', v: sql.slice(i, j), raw: sql.slice(i, j) })
      i = j
      continue
    }
    if (WORD_START.test(c)) {
      // U&'…' and U&"…" (Unicode escapes): a name spelled so could be any name, so they're refused outright
      if ((c === 'u' || c === 'U') && sql[i + 1] === '&' && (sql[i + 2] === "'" || sql[i + 2] === '"')) throw new Unreadable('spells a name or a string with Unicode escapes (U&…)')
      // E'…' (backslash escapes), B'…', X'…', N'…': strings
      if (/[eEbBxXnN]/.test(c) && sql[i + 1] === "'") {
        const start = i
        i++
        const end = quoted(c === 'e' || c === 'E', "'")
        out.push({ t: 'string', v: /[eEnN]/.test(c) ? value : null, raw: sql.slice(start, end) })
        i = end
        continue
      }
      let j = i + 1
      while (j < n && WORD_PART.test(sql[j])) j++
      const raw = sql.slice(i, j)
      out.push({ t: 'word', v: raw.toLowerCase(), raw })
      i = j
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      let j = i + 1
      while (j < n && /[0-9A-Za-z_.]/.test(sql[j])) j++
      out.push({ t: 'other', v: sql.slice(i, j), raw: sql.slice(i, j) })
      i = j
      continue
    }
    if (OPERATOR.test(c)) {
      // An operator runs on until a comment starts inside it, as Postgres reads one
      let j = i + 1
      while (j < n && OPERATOR.test(sql[j]) && !(sql[j] === '-' && sql[j + 1] === '-') && !(sql[j] === '/' && sql[j + 1] === '*')) j++
      out.push({ t: 'other', v: sql.slice(i, j), raw: sql.slice(i, j) })
      i = j
      continue
    }
    // ( ) , ; . [ ] : and anything else, one character each
    out.push({ t: 'other', v: c, raw: c })
    i++
  }
  return out
}

/** The statements of one query, split on its semicolons (a semicolon in a string or a quoted name is in its token). */
function statements(tokens: Token[]): Token[][] {
  const out: Token[][] = [[]]
  for (const tok of tokens) {
    if (tok.t === 'other' && tok.v === ';') out.push([])
    else out[out.length - 1].push(tok)
  }
  return out.filter((s) => s.length)
}

// ---------------------------------------------------------------- reading one statement

/** Its first words as written, for a message: CREATE RULE plugin_foo__r AS … */
const head = (tokens: Token[], count = 5) => tokens.slice(0, count).map((x) => x.raw).join(' ').replace(/[ \t\n\r\f\v]+/g, ' ') + (tokens.length > count ? ' …' : '')

const KINDS = { table: 'table', index: 'index', sequence: 'sequence', type: 'type' } as const
type Kind = keyof typeof KINDS
const VERB = { create: 'creates', alter: 'changes', drop: 'drops' } as const

// Postgres's own types, by their first word (`double precision`, `timestamp with time zone`, `character varying`): a
// plugin's column, attribute or sequence may be one of these or a type of its own, never one of Slandr's (an enum, a
// table's row type), which would tie Slandr's own later migrations to the plugin's table
const BUILT_IN_TYPES = new Set(['smallint', 'integer', 'int', 'int2', 'int4', 'int8', 'bigint', 'serial', 'serial2', 'serial4', 'serial8', 'smallserial',
  'bigserial', 'real', 'float', 'float4', 'float8', 'double', 'numeric', 'decimal', 'money', 'text', 'varchar', 'character', 'char', 'bpchar', 'name',
  'boolean', 'bool', 'bytea', 'date', 'time', 'timetz', 'timestamp', 'timestamptz', 'interval', 'uuid', 'json', 'jsonb', 'xml', 'inet', 'cidr',
  'macaddr', 'macaddr8', 'bit', 'varbit', 'tsvector', 'tsquery', 'point', 'line', 'lseg', 'box', 'path', 'polygon', 'circle', 'oid', 'regclass',
  'int4range', 'int8range', 'numrange', 'tsrange', 'tstzrange', 'daterange', 'int4multirange', 'int8multirange', 'nummultirange', 'tsmultirange',
  'tstzmultirange', 'datemultirange', 'pg_lsn'])
// SQL's own forms that read like a call but aren't functions in pg_catalog: coalesce(…), greatest(…), trim(…)…
const SQL_FORMS = new Set(['coalesce', 'nullif', 'greatest', 'least', 'trim'])
// Words SQL writes like a call that aren't one: `x IN (…)`, `CAST(… AS t)`, `ROW(…)`, `ARRAY(…)`, `(a AND (b))`…
const NOT_CALLS = new Set(['in', 'any', 'all', 'some', 'cast', 'row', 'array', 'and', 'or', 'not', 'exists', 'values', 'case', 'when', 'then', 'else',
  'between', 'is', 'like', 'ilike', 'similar', 'overlaps', 'filter', 'over', 'within', 'distinct', 'select', 'from', 'where', 'as', 'on', 'using', 'with'])
const SEQUENCES = new Set(['nextval', 'currval', 'setval'])
// Where a column's default ends (the next of its constraints)
const AFTER_DEFAULT = new Set(['not', 'null', 'constraint', 'primary', 'unique', 'check', 'references', 'generated', 'collate', 'deferrable', 'initially'])
// What starts a table's constraint, not a column, in its list
const TABLE_CONSTRAINTS = new Set(['constraint', 'primary', 'unique', 'check', 'foreign', 'exclude', 'like'])

class Reader {
  i = 0
  readonly problems: string[] = []
  constructor(readonly tokens: Token[], readonly prefix: string) {}

  get done() { return this.i >= this.tokens.length }
  /** The word at i + ahead, or '' (a quoted name is never a keyword). */
  word(ahead = 0) { const tok = this.tokens[this.i + ahead]; return tok?.t === 'word' ? tok.v : '' }
  is(...words: string[]) { return words.every((w, k) => this.word(k) === w) }
  /** Takes these words if they come next. */
  take(...words: string[]) { if (!this.is(...words)) return false; this.i += words.length; return true }
  punct(v: string, ahead = 0) { const tok = this.tokens[this.i + ahead]; return tok?.t === 'other' && tok.v === v }
  say(what: string) { this.problems.push(what) }
  own(name: string) { return name.startsWith(this.prefix) }

  /**
   * A name at i, maybe with its schema: its last part as Postgres reads it ("Quoted" as written, bare in lower case).
   * A schema other than public is a problem of its own. Null when what's there isn't a name.
   */
  name(): { name: string; parts: number } | null {
    const parts: string[] = []
    for (;;) {
      const tok = this.tokens[this.i]
      if (!tok || (tok.t !== 'word' && tok.t !== 'quoted')) return parts.length ? { name: parts[parts.length - 1], parts: parts.length } : null
      parts.push(tok.v)
      this.i++
      if (!this.punct('.')) break
      this.i++
    }
    if (parts.length === 2 && parts[0] !== 'public') this.say(`names the schema "${parts[0]}" (a plugin's own are in public)`)
    if (parts.length > 2) this.say(`names "${parts.join('.')}", in another database or schema`)
    return { name: parts[parts.length - 1], parts: parts.length }
  }

  /** A name that must be the plugin's own, said as `what` "<name>" when it isn't. */
  ownName(what: string): string | null {
    const found = this.name()
    if (!found) return null
    if (!this.own(found.name)) this.say(`${what} "${found.name}"`)
    return found.name
  }

  /** Past a ( … ) group at i. */
  skipGroup() {
    if (!this.punct('(')) return
    let depth = 0
    do {
      if (this.punct('(')) depth++
      else if (this.punct(')')) depth--
      this.i++
    } while (depth > 0 && !this.done)
  }

  /**
   * The rest of the statement, from i: a foreign key names only its own tables, a row change sits nowhere inside it (a
   * WITH, a subquery), and (for ALTER) what moves an object or hands it to another role is refused, and a new name is
   * its own.
   */
  rest(altering?: Kind | 'new table') {
    let depth = 0
    for (; !this.done; ) {
      if (this.punct('(')) { depth++; this.i++; continue }
      if (this.punct(')')) { depth--; this.i++; continue }
      const w = this.word()
      const before = this.word(-1)
      if (w === 'references') {
        this.i++
        this.ownName('makes a foreign key to the table')
        continue
      }
      // A constraint's name: its own, as an index it makes is (UNIQUE, PRIMARY KEY) and as Postgres's own names are
      if (w === 'constraint') { this.i++; this.ownName('names the constraint'); continue }
      // What it keeps as an expression: a default, a check, a generated column
      if (w === 'default' && before !== 'drop') { this.i++; this.stored(this.defaultEnd(), 'a default'); continue }
      if (w === 'check' && this.punct('(', 1)) { this.i++; this.stored(this.groupEnd(), 'a check'); continue }
      if (w === 'as' && before === 'always' && this.punct('(', 1)) { this.i++; this.stored(this.groupEnd(), 'a generated column'); continue }
      if (SEQUENCES.has(w) && this.punct('(', 1)) { this.namedCall(); continue }
      // ON DELETE / ON UPDATE (a foreign key's), DO UPDATE (ON CONFLICT), FOR [NO KEY] UPDATE (a lock): not row changes
      if (['insert', 'update', 'delete', 'merge', 'truncate'].includes(w) && !['on', 'do', 'for', 'key'].includes(before)) {
        this.say(`changes rows inside it ("${this.tokens[this.i].raw}" in a WITH or a subquery)`)
        this.i++
        continue
      }
      // A partition key's expressions are stored as a default's are
      if (altering === 'new table' && depth === 0 && this.is('partition', 'by')) {
        this.i += 3
        if (this.punct('(')) this.stored(this.groupEnd(), 'a partition key')
        continue
      }
      if (altering === 'new table' && depth === 0 && w === 'inherits') {
        this.i++
        if (!this.punct('(')) continue
        this.i++
        while (!this.done && !this.punct(')')) { if (this.punct(',') || !this.ownName('inherits from the table')) this.i++ }
        continue
      }
      if (altering && altering !== 'new table' && depth === 0) {
        if (this.is('set', 'schema')) { this.say(`moves the ${altering} to another schema (SET SCHEMA)`); this.i += 2; continue }
        if (this.is('owner', 'to')) { this.say(`hands the ${altering} to another role (OWNER TO)`); this.i += 2; continue }
        if (this.is('rename', 'to')) { this.i += 2; this.ownName(`renames the ${altering} to`); continue }
        // A constraint renamed (its index with it): the new name its own, as a new constraint's is
        if (this.is('rename', 'constraint')) {
          this.i += 2
          this.name()
          if (this.take('to')) this.ownName('renames a constraint to')
          continue
        }
        if (w === 'inherit' && before !== 'no') { this.i++; this.ownName('makes it inherit from the table'); continue }
        if (this.is('attach', 'partition') || this.is('detach', 'partition')) { this.i += 2; this.ownName('attaches or detaches the partition'); continue }
        if (this.is('owned', 'by')) { this.i += 2; this.ownedBy(); continue }
        // A column added, a column's or attribute's new type, a table made of a type, a sequence's type
        if (w === 'add' && !TABLE_CONSTRAINTS.has(this.word(1)) && this.word(1) !== 'value') {
          this.i++
          if (!this.take('column')) this.take('attribute')
          this.take('if', 'not', 'exists')
          const column = this.tokens[this.i]
          this.i++
          if (column) this.typeAt(`gives "${column.v}" the type`)
          continue
        }
        // TYPE after ALTER [COLUMN] <name> [SET DATA], or a type's own ALTER TYPE … (a column named "type" isn't one)
        if (w === 'type' && this.alterColumnType()) { this.i++; this.typeAt('gives it the type'); continue }
        if (w === 'as' && altering === 'sequence') { this.i++; this.typeAt('gives it the type'); continue }
        if (w === 'of' && altering === 'table') { this.i++; this.typeAt('makes it a table of the type'); continue }
      }
      this.i++
    }
  }

  /**
   * A type at i (a column's, an attribute's, a sequence's, a cast's): one of Postgres's own, or the plugin's own (in
   * public); anything else is said, as `what` "<type>". Moves past the type's name.
   */
  typeAt(what: string) {
    const parts: string[] = []
    const bare: boolean[] = []
    while (!this.done) {
      // One read of the token, so its kind narrows what it holds (a name's text, never a string's null)
      const tok = this.tokens[this.i]
      if (tok.t !== 'word' && tok.t !== 'quoted') break
      parts.push(tok.v)
      bare.push(tok.t === 'word')
      this.i++
      if (!this.punct('.')) break
      this.i++
    }
    if (!parts.length) return
    const name = parts[parts.length - 1]
    const schema = parts.length > 1 ? parts[parts.length - 2] : null
    if ((schema === null || schema === 'pg_catalog') && BUILT_IN_TYPES.has(name)) return
    if ((schema === null || schema === 'public') && this.own(name)) return
    this.say(`${what} "${parts.join('.')}", which is neither one of Postgres's types nor its own`)
  }

  /**
   * What a string names as a regclass ('plugin_x__seq', 'public."Name"'): its last part as Postgres reads it, or null
   * when it isn't a string Slandr reads.
   */
  regclass(tok: Token | undefined) {
    if (tok?.t !== 'string' || tok.v === null) return null
    return (tok.v.match(/(?:"(?:[^"]|"")*"|[^."]+)/g) ?? []).map((p) => (p.startsWith('"') ? p.slice(1, -1).replace(/""/g, '"') : p.toLowerCase())).pop() ?? ''
  }

  /**
   * A function at i that takes a table, an index or a sequence by its name (nextval, currval, setval, pg_relation_size…):
   * its first argument a plain string naming its own, else said. Moves past the function's name and its (.
   */
  namedCall() {
    // (its callers have just read a name here: a word or a quoted name, never a string)
    const fn = String(this.tokens[this.i].v)
    const arg = this.tokens[this.i + 2]
    // ('name') or ('name'::regclass), as Drizzle and pg_dump write it
    let k = 3
    if (this.punct(':', k) && this.punct(':', k + 1) && this.word(k + 2) === 'regclass') k += 3
    const alone = this.punct(',', k) || this.punct(')', k)
    this.i += alone ? k : 2
    const what = SEQUENCES.has(fn) ? 'the sequence' : 'the table'
    const named = alone ? this.regclass(arg) : null
    if (named === null) this.say(`calls ${fn}() without naming ${what} as a plain string ('${SEQUENCES.has(fn) ? 'its_sequence' : 'its_table'}'), so what it names can't be read`)
    else if (!this.own(named)) this.say(`calls ${fn}() on ${what} "${named}"`)
  }

  /**
   * What a stored expression (a default, a check, a generated column, an index's columns and predicate) from i to `end`
   * reaches: only Postgres's built-in functions and types, and its own tables and sequences by name. Leaves i at `end`.
   */
  stored(end: number, where: string) {
    while (this.i < end && !this.done) {
      const tok = this.tokens[this.i]
      // A call: a name, bare or "quoted" (Postgres calls "uuidv7"() as it calls uuidv7()), then (
      if ((tok.t === 'word' || tok.t === 'quoted') && this.punct('(', 1) && !(tok.t === 'word' && NOT_CALLS.has(tok.v))) {
        const schema = this.punct('.', -1) ? this.tokens[this.i - 2]?.v : null
        const builtIn = (schema === null || schema === 'pg_catalog') && (POSTGRES_FUNCTIONS.has(tok.v) || (tok.t === 'word' && SQL_FORMS.has(tok.v)))
        if (builtIn && TABLE_FUNCTIONS.has(tok.v)) { this.namedCall(); continue }
        if (!builtIn) this.say(`calls ${tok.t === 'quoted' ? tok.raw : `"${tok.v}"`}${schema ? ` (in "${schema}")` : ''}() in ${where}, which isn't one of the Postgres functions a stored expression may call (pluginApi/postgresFunctions.ts lists them)`)
        this.i++
        continue
      }
      // A cast: x::type, CAST(x AS type); a string cast to regclass ties the expression to what it names
      if (this.punct(':') && this.punct(':', 1)) {
        const before = this.tokens[this.i - 1]
        this.i += 2
        if (this.word() === 'regclass' && before?.t === 'string') {
          const named = this.regclass(before)
          if (named === null || !this.own(named)) this.say(`casts ${named === null ? 'a string it doesn\'t name plainly' : `"${named}"`} to a table (regclass) in ${where}`)
        }
        this.typeAt(`casts in ${where} to the type`)
        continue
      }
      if (tok.t === 'word' && tok.v === 'as') { this.i++; this.typeAt(`casts in ${where} to the type`); continue }
      // An index's method and an operator class or collation's name aren't calls
      if (tok.t === 'word' && (tok.v === 'using' || tok.v === 'collate')) { this.i += 2; continue }
      this.i++
    }
  }

  /** Whether the TYPE at i is a column's new type: ALTER [COLUMN] <name> [SET DATA] TYPE, as Postgres has it. */
  alterColumnType() {
    let k = this.i - 1
    if (this.word(-1) === 'data' && this.word(-2) === 'set') k -= 2
    const column = this.tokens[k]
    // (COLUMN itself is reserved: ALTER COLUMN type … names a column "type")
    if (!column || (column.t !== 'word' && column.t !== 'quoted') || (column.t === 'word' && column.v === 'column')) return false
    const back = this.tokens[k - 1]?.t === 'word' ? this.tokens[k - 1].v : ''
    if (back === 'column' || back === 'attribute') return this.tokens[k - 2]?.t === 'word' && this.tokens[k - 2].v === 'alter'
    return back === 'alter'
  }

  /** Past the ( … ) group at i: the index just after it. */
  groupEnd(from = this.i) {
    let depth = 0, k = from
    do {
      const t = this.tokens[k]
      if (t?.t === 'other' && t.v === '(') depth++
      else if (t?.t === 'other' && t.v === ')') depth--
      k++
    } while (depth > 0 && k < this.tokens.length)
    return k
  }

  /** Where a default's expression at i ends: the next of the column's constraints, or the element's end. */
  defaultEnd() {
    let depth = 0, k = this.i
    for (; k < this.tokens.length; k++) {
      const t = this.tokens[k]
      if (t.t === 'other' && t.v === '(') depth++
      else if (t.t === 'other' && t.v === ')') { if (depth === 0) break; depth-- }
      else if (depth === 0 && t.t === 'other' && t.v === ',') break
      else if (depth === 0 && t.t === 'word' && AFTER_DEFAULT.has(t.v)) break
    }
    return k
  }

  /**
   * A table's columns and constraints, the ( … ) group at i (CREATE TABLE's list, a composite type's attributes): each
   * column's type its own or Postgres's, and LIKE only one of its own tables. Leaves i where it was.
   */
  elements(what: string) {
    const at = this.i, end = this.groupEnd()
    this.i = at + 1
    let start = true
    let depth = 0
    while (this.i < end - 1) {
      if (this.punct('(')) { depth++; this.i++; start = false; continue }
      if (this.punct(')')) { depth--; this.i++; continue }
      if (depth === 0 && this.punct(',')) { this.i++; start = true; continue }
      if (start) {
        start = false
        const w = this.word()
        if (w === 'like') { this.i++; this.ownName('copies the columns of the table'); continue }
        if (TABLE_CONSTRAINTS.has(w)) { this.i++; continue }
        const column = this.tokens[this.i]
        this.i++
        this.typeAt(`gives ${what} "${column.v}" the type`)
        continue
      }
      this.i++
    }
    this.i = at
  }

  /** A sequence's OWNED BY table.column (or NONE): the table its own. */
  ownedBy() {
    if (this.take('none')) return
    const parts: string[] = []
    while (!this.done) {
      const tok = this.tokens[this.i]
      if (tok.t !== 'word' && tok.t !== 'quoted') break
      parts.push(tok.v)
      this.i++
      if (!this.punct('.')) break
      this.i++
    }
    const table = parts.length >= 2 ? parts[parts.length - 2] : ''
    if (parts.length === 3 && parts[0] !== 'public') this.say(`names the schema "${parts[0]}" (a plugin's own are in public)`)
    if (!this.own(table)) this.say(`gives the sequence to a column of the table "${table}"`)
  }
}

/** What's wrong with one statement, or nothing: it's one a plugin's migration may run, on its own things only. */
function checkStatement(tokens: Token[], prefix: string): string[] {
  const r = new Reader(tokens, prefix)
  const refuse = () => [`runs "${head(tokens)}", which a plugin's migration may not`]

  // WITH … ahead of a row change: each part read as a query (no row change inside), then the statement itself
  if (r.take('with')) {
    r.take('recursive')
    for (;;) {
      if (!r.name()) return refuse()
      if (r.punct('(')) r.skipGroup()
      if (!r.take('as')) return refuse()
      r.take('not'); r.take('materialized')
      if (!r.punct('(')) return refuse()
      const from = r.i
      r.skipGroup()
      const inner = new Reader(tokens.slice(from + 1, r.i - 1), prefix)
      inner.rest()
      r.problems.push(...inner.problems)
      if (!r.punct(',')) break
      r.i++
    }
    if (!['insert', 'update', 'delete'].includes(r.word())) return refuse()
  }

  const verb = r.word()
  if (verb === 'create' || verb === 'alter' || verb === 'drop') {
    r.i++
    const unique = verb === 'create' && r.take('unique')
    const unlogged = verb === 'create' && !unique && r.take('unlogged')
    const kind = r.word() as Kind
    if (!Object.hasOwn(KINDS, kind) || (unique && kind !== 'index') || (unlogged && kind !== 'table')) return refuse()
    r.i++
    const does = `${VERB[verb]} the ${kind}`
    if (verb === 'drop') {
      r.take('concurrently')
      r.take('if', 'exists')
      for (;;) {
        if (!r.ownName(does)) return refuse()
        if (!r.punct(',')) break
        r.i++
      }
      if (!r.take('cascade')) r.take('restrict')
      return r.done ? r.problems : refuse()
    }
    if (verb === 'alter') {
      r.take('if', 'exists')
      if (kind === 'table') r.take('only')
      if (!r.ownName(does)) return refuse()
      r.rest(kind)
      return r.problems
    }
    // CREATE
    if (kind === 'index') {
      r.take('concurrently')
      r.take('if', 'not', 'exists')
      if (!r.is('on')) r.ownName('creates the index')
      if (!r.take('on')) return refuse()
      r.take('only')
      r.ownName('creates an index on the table')
      const from = r.i
      r.stored(tokens.length, 'an index')
      r.i = from
      r.rest()
      return r.problems
    }
    r.take('if', 'not', 'exists')
    if (!r.ownName(does)) return refuse()
    if (kind === 'table') {
      if (r.take('partition', 'of')) r.ownName('makes a partition of the table')
      else if (r.take('of')) r.ownName('makes a table of the type')
      if (r.punct('(')) r.elements('the column')
      // Its columns and constraints (a foreign key's table its own), INHERITS ( … ) its own, AS a query, and the rest
      r.rest('new table')
      return r.problems
    }
    if (kind === 'type' && r.take('as')) {
      const composite = r.punct('(')
      if (composite) r.elements('the attribute')
      // A range's subtype is a type like a column's (its other options name functions: refused, as a stored expression's)
      if (!composite && r.take('range') && r.punct('(')) {
        const end = r.groupEnd()
        for (r.i++; r.i < end; r.i++) {
          if (r.word() === 'subtype' && r.punct('=', 1)) { r.i += 2; r.typeAt('makes a range of the type'); r.i-- }
          else if (/^(subtype_opclass|collation|canonical|subtype_diff|multirange_type_name)$/.test(r.word()) && r.punct('=', 1)) { r.say(`names "${r.tokens[r.i + 2]?.raw ?? ''}" as its range's ${r.word()}, which a plugin's migration may not`); r.i += 2 }
        }
        r.i = end
      }
    }
    r.rest(kind === 'sequence' ? 'sequence' : undefined)
    return r.problems
  }

  if (verb === 'insert') {
    r.i++
    if (!r.take('into')) return refuse()
    if (!r.ownName('writes rows into the table')) return refuse()
    r.rest()
    return r.problems
  }
  if (verb === 'update') {
    r.i++
    r.take('only')
    if (!r.ownName('changes rows of the table')) return refuse()
    r.rest()
    return r.problems
  }
  if (verb === 'delete') {
    r.i++
    if (!r.take('from')) return refuse()
    r.take('only')
    if (!r.ownName('deletes rows of the table')) return refuse()
    r.rest()
    return r.problems
  }
  if (verb === 'truncate') {
    r.i++
    r.take('table')
    for (;;) {
      r.take('only')
      if (!r.ownName('truncates the table')) return refuse()
      if (r.punct('*')) r.i++
      if (!r.punct(',')) break
      r.i++
    }
    if (!r.take('restart', 'identity')) r.take('continue', 'identity')
    if (!r.take('cascade')) r.take('restrict')
    return r.done ? r.problems : refuse()
  }
  return refuse()
}

/** What in one query (a part between Drizzle's breakpoints, as Postgres gets it) a plugin's migration may not do. */
export function outsidePrefix(sql: string, prefix: string, file = ''): MigrationProblem[] {
  let tokens: Token[]
  try {
    tokens = tokenize(sql)
  } catch (err) {
    if (err instanceof Unreadable) return [{ file, what: err.message }]
    throw err
  }
  return statements(tokens).flatMap((s) => checkStatement(s, prefix).map((what) => ({ file, what })))
}

/**
 * Exactly what Drizzle will run from a plugin's folder, read for what it may not do: the journal's entries, each a
 * file in the folder itself, and their SQL as Drizzle reads it (each part between breakpoints read as a query of its
 * own). A folder, journal or file that isn't there, or an entry naming a file outside the folder, is a problem too.
 */
export function checkMigrations(folder: string, prefix: string): MigrationProblem[] {
  if (!existsSync(folder)) return [{ file: folder, what: 'is its migrations folder, which isn’t there' }]
  const journalFile = path.join(folder, 'meta', '_journal.json')
  let tags: string[]
  try {
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries?: { tag?: unknown }[] }
    tags = (journal.entries ?? []).map((e) => String(e.tag))
  } catch {
    return [{ file: 'meta/_journal.json', what: 'is missing or isn’t a Drizzle journal' }]
  }
  const problems: MigrationProblem[] = []
  for (const tag of tags) {
    const file = path.resolve(folder, `${tag}.sql`)
    if (!tag || /[\\/]/.test(tag) || tag.includes('..') || path.dirname(file) !== path.resolve(folder)) problems.push({ file: tag, what: 'is a journal entry naming a file outside its folder' })
    else if (!existsSync(file)) problems.push({ file: `${tag}.sql`, what: 'is in its journal but not in its folder' })
  }
  if (problems.length) return problems
  // As Drizzle reads them: one per journal entry, in its order, each split into the queries it runs
  const migrations = readMigrationFiles({ migrationsFolder: folder })
  return migrations.flatMap((m, i) => m.sql.flatMap((query) => outsidePrefix(query, prefix, `${tags[i]}.sql`)))
}

/** The journal table a plugin's migrations are kept in: `<prefix>migrations` (candr-insights: plugin_candr_insights__migrations). */
export const journalOf = (tablePrefix: string) => `${tablePrefix}migrations`
