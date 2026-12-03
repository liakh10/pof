// What the built pages leave out (owner's rule, 2026-10-14 and 2026-12-03): the site does not talk about ending the project.
// The mechanism is in the repository; the public pages do not dwell on it. Applied at build time (site/build.mjs) to the
// report sources and to CHANGELOG.md; the source files are never changed.
//   a finding is hidden whole   its heading, or its row in a findings table, is about the topic; every later reference to its
//                               id goes too. Nothing is renumbered.
//   markdown                    a section under such a heading goes whole; a topic in a heading or a label is struck; a table
//                               column headed by it goes; table rows, list items (with their sub-items), code lines, clauses
//                               and sentences that mention it are left out; in a list of things only the item goes.
//   a commit subject            the same rules; a subject that opens on the topic is not listed.
// CLOSE_RE and ID_RE are the only site-specific parts.
export const CLOSE_RE = /wind[- ]?downs?|winddown|wind(?:s|ing)? down|close_(?:config|begin|zk|owner_record)|release_room|closing\.mjs|(?<!account )\bclosing\b(?! it needs)|clos(?:e|es|ed) the programs?|programs(?: are)? closed|config closed|closed config|every payer(?: and room creator)? got exactly its rents? back/i;
/** what no built page may say (site/test/publish.test.mjs and build --check) */
export const BAN_RE = new RegExp(`${CLOSE_RE.source}|shut ?down|sunset`, 'i');
const ID_RE = /\b(?:POF|ZK|FZ|A2|CR|RK|RV|LW)-\d{2}\b/;

const ID_AT_START = new RegExp(`^\\W*(${ID_RE.source.replace(/^\\b|\\b$/g, '')})\\b`);
const TOPIC = `(?:${CLOSE_RE.source})`;
const PAIR_A = new RegExp(`\\s+(?:and|or|\\+)\\s+(?:the\\s+)?${TOPIC}`, 'gi');     // "launch and wind-down scripts"
const PAIR_B = new RegExp(`${TOPIC}\\s+(?:and|or|\\+)\\s+(?:the\\s+)?`, 'gi');     // "wind-down and launch scripts"
const ANAPHOR = /^\W*(?:It|Its|This|That|These|Those|They|Their|Then|Both|Each|The same|Here|There|Such|Also|So|Afterwards|After that|Otherwise|Until then|Since then)\b/;

/** ids of findings that are about the topic, read from every source at once: a finding heading that names it, or its row in
 *  a findings table (led by the id) */
export function hiddenIds(sources) {
  const hidden = new Set();
  const base = make([]);
  for (const src of sources) for (const l of String(src).split('\n')) {
    const h = /^#{1,6}\s+(.*)$/.exec(l);
    if (h) { const m = ID_AT_START.exec(h[1]); if (m && CLOSE_RE.test(h[1])) hidden.add(m[1]); continue; }
    if (/^\s*\|/.test(l) && CLOSE_RE.test(l)) {
      // what the finding is (every cell but the last) names it; the last cell, its status, may only mention it in passing
      const cells = cellsOf(l); const m = ID_AT_START.exec(cells[0]);
      if (m && (cells.slice(0, -1).some(c => CLOSE_RE.test(c)) || !base.row(cells))) hidden.add(m[1]);
    }
  }
  return [...hidden];
}

const cellsOf = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/);
const pairStrike = s => s.replace(PAIR_A, '').replace(PAIR_B, '');

/** one filter over a fixed set of hidden ids */
function make(ids) {
  const idRes = ids.map(id => new RegExp(`\\b${id}\\b`));
  const raw = s => CLOSE_RE.test(s) || idRes.some(re => re.test(s));

  /** text with its code spans and bracketed groups folded into atoms, so that list and clause separators are top level only */
  function fold(text) {
    const atoms = [];
    const put = s => `\u0001${atoms.push(s) - 1}\u0002`;
    const open = s => { let t = s, prev; do { prev = t; t = t.replace(/\u0001(\d+)\u0002/g, (_, i) => atoms[+i]); } while (t !== prev); return t; };
    const hit = s => raw(open(s));
    const items = (s, sep) => s.split(sep).filter(x => !hit(x));
    // a code span that lists names loses the names about the topic: `open, close_begin, reap`
    let t = text.replace(/`[^`\n]*`/g, m => {
      if (!raw(m) || !m.includes(', ')) return put(m);
      const kept = items(m.slice(1, -1), ', ');
      return kept.length ? put('`' + kept.join(', ') + '`') : '';
    });
    // a bracketed group loses the items about the topic; a group that is only about it goes
    for (let prev; prev !== t;) {
      prev = t;
      t = t.replace(/(\s*)\(([^()]*)\)/g, (m, sp, inner) => {
        if (!hit(inner)) return sp + put(`(${inner})`);
        const sep = inner.includes('; ') ? '; ' : ', ';
        const all = inner.split(sep);
        // the opening item carries the group ("IA-23 failed on x, passed after the fix"), unless it is a bare name in a list
        if (hit(all[0]) && (all.length === 1 || all[0].trim().split(/\s+/).length > 3)) return '';
        const kept = trimParts(all, hit, { first: true });
        return kept.length && !kept.some(hit) ? sp + put(`(${kept.join(sep)})`) : '';
      });
    }
    return { t, open, hit };
  }

  /** the parts of a list without the ones about the topic; "x and y" parts lose only the half that is. The first part carries
   *  a clause, so it stays unless `first` says the list is a bare one (a table cell, a bracketed group of names) */
  function trimParts(parts, hit, { min = 2, first = false } = {}) {
    const kept = [];
    parts.forEach((p, n) => {
      if (!hit(p)) { kept.push(p); return; }
      const sub = p.split(' and ');
      const ok = sub.filter(x => !hit(x));
      if (sub.length > 1 && ok.length && (n || first)) kept.push(ok.join(' and '));      // "…, `spill` and the closing calls"
      else if ((!n && !first) || parts.length < min) kept.push(p);                          // not ours to cut: the clause decides
    });
    return kept;
  }

  /** "A, B and C" in a clause */
  function listTrim(clause, hit, min, first = false) {
    const end = (/[.!?:]+$/.exec(clause) || [''])[0];
    const parts = (end ? clause.slice(0, -end.length) : clause).split(', ');
    return trimParts(parts, hit, { min, first }).join(', ').replace(/,\s*$/, '') + end;
  }

  /** one sentence: null when it has to go */
  function sentence(s, min = 3, cell = false) {
    if (!raw(s)) return s;
    // ids in a list of ids: "IA-20, IA-23 fixed" → "IA-20 fixed"
    let x = s;
    for (const id of ids) {
      const tail = '(?:\\s*\\([^()]*\\))?';
      x = x.replace(new RegExp(`,\\s*\\b${id}\\b${tail}(?=\\s*(?:,|and\\b|[A-Za-z]|[;.)]|$))`, 'g'), '')
        .replace(new RegExp(`\\s+and\\s+\\b${id}\\b${tail}`, 'g'), '')
        .replace(new RegExp(`\\b${id}\\b${tail}\\s*,\\s*(?=${ID_RE.source})`, 'g'), '')
        .replace(new RegExp(`\\b${id}\\b\\s+and\\s+(?=${ID_RE.source})`, 'g'), '');
    }
    x = x.replace(/\*\*[^*]+\*\*/g, m => pairStrike(m));
    const f = fold(x);
    let t = f.t.replace(/\s*\S+=\S+/g, m => (f.hit(m) ? '' : m));     // unit=8/8 suite=35/35 closing=7/7
    // a clause that claims to list everything ("the only moves are …") goes whole rather than lose an item
    const SOLE = /\b(?:the only|no other|nothing else|nothing but|every one of)\b/i;
    const gone = c => c === null || f.hit(c);
    const clauses = t.split('; ').map(c => { const x = listTrim(c, f.hit, min, cell); return x !== c && SOLE.test(c) ? null : x; });
    if (gone(clauses[0])) {
      // "2026-11-25 · fuzz · seed 7 (…): FZ-19 confirmed fixed; residual note": what it reports goes, the entry stays
      const cut = clauses[0] === null ? -1 : clauses[0].lastIndexOf(': ');
      const head = cut > 0 ? clauses[0].slice(0, cut) : '';
      if (!head || f.hit(head) || head.trim().split(/\s+/).length < 4) return null;
      return f.open(head.replace(/\s+$/, '') + '.');
    }
    const kept = clauses.filter(c => !gone(c));
    let out = kept.join('; ');
    const end = (/[.!?]$/.exec(t.trim()) || [''])[0];
    if (end && !/[.!?:]$/.test(out.trim())) out = out.replace(/\s*$/, end);
    return f.open(out.replace(/\s+([,;])/g, '$1').replace(/\s+\.(?=\s|$)/g, '.'));
  }

  /** a paragraph or a list item joined into one line: '' when nothing is left (for an item: when its opening sentence goes) */
  function block(text, { item = false } = {}) {
    if (!raw(text)) return text;
    const lead = /^(\s*(?:[-*+]|\d+\.)\s+(?:\[[ x]\]\s+)?)?/.exec(text)[0];
    const { t, open } = (() => {      // sentences are split outside code spans
      const spans = [];
      const t = text.slice(lead.length).replace(/`[^`\n]*`/g, m => `\u0003${spans.push(m) - 1}\u0004`);
      return { t, open: s => s.replace(/\u0003(\d+)\u0004/g, (_, i) => spans[+i]) };
    })();
    const parts = t.split(/(?<=[.!?])\s+(?=[A-Z`*(\d\u0003])/).map(open);
    const out = [];
    let dropped = false;
    for (let i = 0; i < parts.length; i++) {
      if (dropped && ANAPHOR.test(parts[i])) continue;      // "It …", "This …" after a sentence that went
      const s = sentence(parts[i]);
      dropped = s === null || !s.trim();
      if (dropped) { if (item && i === 0) return ''; continue; }
      out.push(s);
    }
    return out.length ? lead + out.join(' ') : '';
  }

  /** the cells of one table row without what is about the topic; null when a cell was about it (the row goes) */
  function row(cells) {
    const cleaned = [];
    for (const c of cells) {
      if (!raw(c)) { cleaned.push(c); continue; }
      const pad = [/^\s*/.exec(c)[0], /\s*$/.exec(c)[0]];
      // a cell is terse: sentences when it has them, else one clause list
      const body = pairStrike(c.trim());
      const kept = /[.!?]\s+[A-Z`*(]/.test(body) ? block(body) : (sentence(body, 2, true) ?? '');
      if (!kept.trim() || raw(kept)) return null;
      cleaned.push(pad[0] + kept.trim() + pad[1]);
    }
    return cleaned;
  }

  function table(rows) {
    const out = [];
    let gone = 0;
    const head = cellsOf(rows[0]);
    const cut = new Set(head.map((c, i) => (CLOSE_RE.test(c) ? i : -1)).filter(i => i >= 0));
    if (cut.has(0) || cut.size >= head.length - 1 && cut.size) return out;      // the label column or every value column: no table
    rows.forEach((l, n) => {
      const all = cellsOf(l);
      const cells = all.filter((_, i) => !cut.has(i));
      const m = ID_AT_START.exec(cells[0]);
      const rule = /^[\s:|-]+$/.test(l);
      const cleaned = rule ? cells : m && ids.includes(m[1]) ? null : n === 0 ? cells.map(pairStrike) : row(cells);
      if (!cleaned) { gone++; return; }
      // an untouched row keeps its own line (and its indent, inside a list item)
      out.push(cleaned.length === all.length && cleaned.every((c, i) => c === all[i]) ? l : `${/^\s*/.exec(l)[0]}|${cleaned.join('|')}|`);
    });
    return gone && out.every((l, n) => n === 0 || /^[\s:|-]+$/.test(l.trim())) ? [] : out;      // a table left with no rows goes
  }

  function codeLine(l) {
    if (!raw(l)) return l;
    const m = /^(.*?)(\s+(?:#|\/\/)\s?)(.*)$/.exec(l);
    if (!m || raw(m[1])) return null;
    const f = fold(m[3]);
    const kept = f.t.split(/(?<=\S)(,\s+|\s+\+\s+)/).reduce((acc, part, i, all) => {
      if (i % 2) return acc;                                   // separators ride with the item after them
      if (!f.hit(part)) acc.push((acc.length ? all[i - 1] : '') + part);
      return acc;
    }, []).join('');
    const text = f.open(kept).trim();
    return text && !raw(text) ? m[1] + m[2] + text : m[1].replace(/\s+$/, '');
  }

  function markdown(src) {
    const lines = String(src).replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let skipLevel = 0, fence = false, para = [], paraItem = false, skipIndent = -1;
    const indentOf = l => /^\s*/.exec(l)[0].length;
    const flush = next => {
      if (!para.length) return;
      const joined = para.map((x, n) => (n ? x.trim() : x)).join(' ');
      const kept = raw(joined) ? block(joined, { item: paraItem }) : null;
      if (kept === null) out.push(...para);      // untouched text keeps its own lines
      else if (kept) out.push(kept);
      else if (paraItem) {
        // "- **Recorded runs:** each run ends with …" over sub-items: the label stays for them; otherwise they go with it
        const label = /^(\s*(?:[-*+]|\d+\.)\s+\*\*[^*]+:\*\*)\s/.exec(joined);
        const child = lines.slice(next).find(x => x.trim());
        const indent = indentOf(para[0]);
        if (label && !raw(label[1]) && child !== undefined && indentOf(child) > indent && /^\s*(?:[-*+]|\d+\.)\s/.test(child)) out.push(label[1]);
        else skipIndent = indent;
      }
      para = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const h = /^(#{1,6})\s+(.*)$/.exec(l);
      if (!fence && h) {
        flush(i); skipIndent = -1;
        const level = h[1].length;
        if (skipLevel && level > skipLevel) continue;
        skipLevel = 0;
        if (!raw(h[2])) { out.push(l); continue; }
        const own = ID_AT_START.exec(h[2]);
        if (own && (CLOSE_RE.test(h[2]) || ids.includes(own[1]))) { skipLevel = level; continue; }      // a hidden finding
        // "lives, exemption, CPI, wind-down": strike the topic; a heading that is only about it goes with its section
        let struck = listTrim(pairStrike(h[2]), raw, 2).trim();
        for (const re of idRes) struck = struck.replace(new RegExp(`\\s*\\(?${re.source}\\)?`, 'g'), '');
        if (!struck || raw(struck) || struck.endsWith(':')) { skipLevel = level; continue; }
        out.push(`${h[1]} ${struck}`);
        continue;
      }
      if (skipLevel) continue;
      if (/^\s*(```|~~~)/.test(l)) { flush(i); skipIndent = -1; fence = !fence; out.push(l); continue; }
      if (fence) { const c = codeLine(l); if (c !== null) out.push(c); continue; }
      const item = /^(\s*)([-*+]|\d+\.)\s+/.exec(l);
      if (item || !l.trim() || /^\s*\|/.test(l)) flush(i);
      if (skipIndent >= 0) {
        if (!l.trim()) { const next = lines.slice(i + 1).find(x => x.trim()); if (next !== undefined && indentOf(next) > skipIndent && !/^#{1,6}\s/.test(next)) continue; }
        else if (indentOf(l) > skipIndent) continue;
        skipIndent = -1;
      }
      if (/^\s*\|/.test(l)) {
        const rows = [l];
        while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) rows.push(lines[++i]);
        out.push(...table(rows));
        continue;
      }
      if (item || !l.trim()) {
        if (!l.trim()) { out.push(l); continue; }
        para = [l]; paraItem = true;      // a list item is its own paragraph (continuation lines join it)
        continue;
      }
      if (!para.length) paraItem = false;
      para.push(l);
    }
    flush(lines.length);
    // nothing about the topic may be left; a line that still is goes
    return out.filter(l => !CLOSE_RE.test(l)).join('\n').replace(/\n{3,}/g, '\n\n');
  }

  return { markdown, block, row };
}

/** a report or changelog source → what is published */
export function filterMarkdown(src, ids = hiddenIds([src])) { return make(ids).markdown(src); }

/** one commit subject → what /changelog lists, or '' when the commit is about the topic */
export function filterCommit(subject, ids = []) {
  const s = make(ids).block(String(subject), { item: true });
  return s && !CLOSE_RE.test(s) ? s : '';
}
