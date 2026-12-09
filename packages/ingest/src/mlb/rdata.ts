/**
 * A reader for R's serialization format (the `.RData` files of the Lahman R package, docs/MLB-DATA-SOURCES.md), enough
 * for data frames: XDR (big-endian) streams of format version 2 or 3, with logical, integer, double, string and list
 * vectors, attributes (names, row.names, class, factor levels), references and the ALTREP forms R writes for compact
 * sequences and wrappers. Input is the decompressed bytes (the package's files are xz: `xz -dc`).
 *
 * Pure and small on purpose: the files are read once by `pnpm mlb:history`; nothing here runs in a job.
 */

/** An R value as read: a vector with its attributes. Strings are JS strings or null (NA). */
export type RValue =
  | { kind: "null" }
  | { kind: "logical"; values: Array<boolean | null>; attributes: RAttributes }
  | { kind: "integer"; values: Array<number | null>; attributes: RAttributes }
  | { kind: "double"; values: Array<number | null>; attributes: RAttributes }
  | { kind: "string"; values: Array<string | null>; attributes: RAttributes }
  | { kind: "list"; values: RValue[]; attributes: RAttributes }
  | { kind: "pairlist"; items: Array<{ tag: string | null; value: RValue }>; attributes: RAttributes }
  | { kind: "symbol"; name: string }
  | { kind: "other"; type: number };

export type RAttributes = Record<string, RValue>;

const NILVALUE_SXP = 254;
const REFSXP = 255;
const GLOBALENV_SXP = 253;
const UNBOUNDVALUE_SXP = 252;
const MISSINGARG_SXP = 251;
const BASENAMESPACE_SXP = 250;
const EMPTYENV_SXP = 242;
const BASEENV_SXP = 241;
const ALTREP_SXP = 238;
const ATTRLISTSXP = 239;
const ATTRLANGSXP = 240;

const SYMSXP = 1;
const LISTSXP = 2;
const LANGSXP = 6;
const CHARSXP = 9;
const LGLSXP = 10;
const INTSXP = 13;
const REALSXP = 14;
const STRSXP = 16;
const VECSXP = 19;
const EXPRSXP = 20;

const NA_INTEGER = -2147483648;

class Reader {
  private pos = 0;
  private readonly view: DataView;
  private readonly refs: RValue[] = [];
  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  int(): number {
    const v = this.view.getInt32(this.pos, false);
    this.pos += 4;
    return v;
  }
  double(): number {
    const v = this.view.getFloat64(this.pos, false);
    this.pos += 8;
    return v;
  }
  raw(n: number): Uint8Array {
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  length(): number {
    const n = this.int();
    if (n !== -1) return n;
    const upper = this.int();
    const lower = this.int();
    return upper * 2 ** 32 + (lower >>> 0);
  }

  header(): void {
    const magic = new TextDecoder().decode(this.bytes.subarray(0, 5));
    if (magic === "RDX2\n" || magic === "RDX3\n") this.pos = 5;
    const fmt = new TextDecoder().decode(this.raw(2));
    if (fmt !== "X\n") throw new Error(`rdata: only the XDR format is read (found ${JSON.stringify(fmt)})`);
    const version = this.int();
    this.int(); // writer's R version
    this.int(); // minimal reader version
    if (version === 3) {
      const n = this.int();
      this.raw(n); // native encoding name
    } else if (version !== 2) {
      throw new Error(`rdata: serialization version ${version} is not read`);
    }
  }

  item(): RValue {
    const flags = this.int();
    const type = flags & 0xff;
    const hasAttr = (flags & (1 << 9)) !== 0;
    const hasTag = (flags & (1 << 10)) !== 0;
    switch (type) {
      case NILVALUE_SXP:
      case GLOBALENV_SXP:
      case UNBOUNDVALUE_SXP:
      case MISSINGARG_SXP:
      case BASENAMESPACE_SXP:
      case EMPTYENV_SXP:
      case BASEENV_SXP:
        return { kind: "null" };
      case REFSXP: {
        let index = flags >> 8;
        if (index === 0) index = this.int();
        const ref = this.refs[index - 1];
        if (!ref) throw new Error(`rdata: reference ${index} before its definition`);
        return ref;
      }
      case SYMSXP: {
        const name = this.charsxp();
        const sym: RValue = { kind: "symbol", name: name ?? "" };
        this.refs.push(sym);
        return sym;
      }
      case LISTSXP:
      case LANGSXP:
      case ATTRLISTSXP:
      case ATTRLANGSXP:
        return this.pairlist(flags);
      case CHARSXP: {
        // A bare CHARSXP outside a string vector (rare): its value as a one-string vector.
        const n = this.int();
        const s = n === -1 ? null : new TextDecoder().decode(this.raw(n));
        return { kind: "string", values: [s], attributes: {} };
      }
      case LGLSXP: {
        const n = this.length();
        const values: Array<boolean | null> = [];
        for (let i = 0; i < n; i++) {
          const v = this.int();
          values.push(v === NA_INTEGER ? null : v !== 0);
        }
        return { kind: "logical", values, attributes: hasAttr ? this.attributes() : {} };
      }
      case INTSXP: {
        const n = this.length();
        const values: Array<number | null> = [];
        for (let i = 0; i < n; i++) {
          const v = this.int();
          values.push(v === NA_INTEGER ? null : v);
        }
        return { kind: "integer", values, attributes: hasAttr ? this.attributes() : {} };
      }
      case REALSXP: {
        const n = this.length();
        const values: Array<number | null> = [];
        for (let i = 0; i < n; i++) {
          const v = this.double();
          values.push(Number.isNaN(v) ? null : v);
        }
        return { kind: "double", values, attributes: hasAttr ? this.attributes() : {} };
      }
      case STRSXP: {
        const n = this.length();
        const values: Array<string | null> = [];
        for (let i = 0; i < n; i++) {
          this.int(); // the CHARSXP's own flags
          values.push(this.charsxpBody());
        }
        return { kind: "string", values, attributes: hasAttr ? this.attributes() : {} };
      }
      case VECSXP:
      case EXPRSXP: {
        const n = this.length();
        const values: RValue[] = [];
        for (let i = 0; i < n; i++) values.push(this.item());
        return { kind: "list", values, attributes: hasAttr ? this.attributes() : {} };
      }
      case ALTREP_SXP:
        return this.altrep();
      default:
        throw new Error(`rdata: R type ${type} is not read (offset ${this.pos})`);
    }
    // hasTag is only meaningful for pairlists, handled there.
    void hasTag;
  }

  private charsxp(): string | null {
    this.int(); // flags of the CHARSXP
    return this.charsxpBody();
  }
  private charsxpBody(): string | null {
    const n = this.int();
    if (n === -1) return null;
    return new TextDecoder().decode(this.raw(n));
  }

  private attributes(): RAttributes {
    const list = this.item();
    const out: RAttributes = {};
    if (list.kind === "pairlist") for (const it of list.items) if (it.tag !== null) out[it.tag] = it.value;
    return out;
  }

  /** A pairlist, walked iteratively (data frames' attribute lists and save()'s top level). */
  private pairlist(firstFlags: number): RValue {
    const items: Array<{ tag: string | null; value: RValue }> = [];
    let flags = firstFlags;
    let attributes: RAttributes = {};
    for (;;) {
      const type = flags & 0xff;
      if (type === NILVALUE_SXP) break;
      if (type !== LISTSXP && type !== LANGSXP && type !== ATTRLISTSXP && type !== ATTRLANGSXP) {
        // An improper list's last CDR: keep it as an untagged item.
        this.pos -= 4;
        items.push({ tag: null, value: this.item() });
        break;
      }
      const hasAttr = (flags & (1 << 9)) !== 0;
      const hasTag = (flags & (1 << 10)) !== 0;
      if (hasAttr) {
        const a = this.attributes();
        if (items.length === 0) attributes = a;
      }
      let tag: string | null = null;
      if (hasTag) {
        const t = this.item();
        tag = t.kind === "symbol" ? t.name : null;
      }
      items.push({ tag, value: this.item() });
      flags = this.int();
    }
    return { kind: "pairlist", items, attributes };
  }

  /** ALTREP: the class (a pairlist of class symbol, package symbol, type), its state, its attributes. */
  private altrep(): RValue {
    const info = this.item();
    const state = this.item();
    const attr = this.item();
    const attributes: RAttributes = {};
    if (attr.kind === "pairlist") for (const it of attr.items) if (it.tag !== null) attributes[it.tag] = it.value;
    const cls = info.kind === "pairlist" && info.items[0]?.value.kind === "symbol" ? info.items[0].value.name : "";
    if (cls === "compact_intseq" || cls === "compact_realseq") {
      if (state.kind !== "double") throw new Error(`rdata: ${cls} state is not a double vector`);
      const [n, start, step] = state.values as number[];
      const values = Array.from({ length: n! }, (_, i) => start! + i * step!);
      return cls === "compact_intseq" ? { kind: "integer", values, attributes } : { kind: "double", values, attributes };
    }
    if (cls.startsWith("wrap_")) {
      const inner = state.kind === "list" ? state.values[0] : undefined;
      if (!inner) throw new Error(`rdata: ${cls} without its vector`);
      return withAttributes(inner, attributes);
    }
    if (cls === "deferred_string") {
      const arg = state.kind === "pairlist" ? state.items[0]?.value : undefined;
      if (!arg || (arg.kind !== "integer" && arg.kind !== "double")) throw new Error("rdata: deferred_string without its numbers");
      return { kind: "string", values: arg.values.map((v) => (v === null ? null : String(v))), attributes };
    }
    throw new Error(`rdata: ALTREP class ${cls || "?"} is not read`);
  }
}

function withAttributes(v: RValue, attributes: RAttributes): RValue {
  if ("attributes" in v) return { ...v, attributes: { ...v.attributes, ...attributes } } as RValue;
  return v;
}

/**
 * The objects a `save()` file holds, by name. `bytes` are the decompressed file (starting "RDX2"/"RDX3", or a bare
 * serialization stream starting "X\n").
 */
export function readRData(bytes: Uint8Array): Record<string, RValue> {
  const r = new Reader(bytes);
  r.header();
  const top = r.item();
  if (top.kind !== "pairlist") throw new Error("rdata: the file does not hold a list of named objects");
  const out: Record<string, RValue> = {};
  for (const it of top.items) if (it.tag !== null) out[it.tag] = it.value;
  return out;
}

export type RCell = string | number | boolean | null;

const classOf = (v: RValue): string[] => {
  if (!("attributes" in v)) return [];
  const c = v.attributes.class;
  return c && c.kind === "string" ? (c.values.filter((x) => x !== null) as string[]) : [];
};

/** One column as plain cells: factors become their level names, Dates become "YYYY-MM-DD". */
function column(v: RValue): RCell[] {
  const cls = classOf(v);
  if (v.kind === "integer" && cls.includes("factor")) {
    const levels = v.attributes.levels;
    const names = levels && levels.kind === "string" ? levels.values : [];
    return v.values.map((i) => (i === null ? null : (names[i - 1] ?? null)));
  }
  if ((v.kind === "double" || v.kind === "integer") && cls.includes("Date")) {
    return v.values.map((d) => (d === null ? null : new Date(d * 86_400_000).toISOString().slice(0, 10)));
  }
  if (v.kind === "integer" || v.kind === "double" || v.kind === "string" || v.kind === "logical") return v.values;
  throw new Error(`rdata: a data frame column of kind ${v.kind} is not read`);
}

/** A data frame as rows keyed by column name. */
export function dataFrameRows(v: RValue): Array<Record<string, RCell>> {
  if (v.kind !== "list" || !classOf(v).includes("data.frame")) throw new Error("rdata: not a data frame");
  const names = v.attributes.names;
  if (!names || names.kind !== "string") throw new Error("rdata: a data frame without column names");
  const cols = v.values.map(column);
  const n = cols[0]?.length ?? 0;
  if (cols.some((c) => c.length !== n)) throw new Error("rdata: data frame columns of different lengths");
  const keys = names.values.map((k, i) => k ?? `V${i + 1}`);
  const rows: Array<Record<string, RCell>> = [];
  for (let i = 0; i < n; i++) {
    const row: Record<string, RCell> = {};
    for (let j = 0; j < keys.length; j++) row[keys[j]!] = cols[j]![i]!;
    rows.push(row);
  }
  return rows;
}
