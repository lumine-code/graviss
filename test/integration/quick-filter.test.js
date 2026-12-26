const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  compileQuickFilter,
  normalizeQuickFilter,
  parseQuickFilter,
} = require("../../lib/quick-filter");

describe("the quick filter language", () => {
  const group = {
    key: "source:group|opaque",
    type: "source:group|opaque",
    title: "Group",
    numeric: true,
    read: (element) => element.filterValues?.group ?? null,
  };
  const named = {
    key: "source:named|opaque",
    type: "source:named|opaque",
    title: "Named set",
    numeric: false,
    read: (element) => element.filterValues?.named ?? null,
    titles: new Map([["DECK", "Main deck"]]),
  };
  const number = {
    key: "@number",
    type: "@number",
    title: "Number",
    numeric: true,
    quickAll: true,
    read: (element) => (Number.isFinite(element.number) ? element.number : null),
  };
  let aliases;

  beforeEach(() => {
    aliases = new Map([
      ["G", group],
      ["GB", { ...group, key: "source:group|opaque|beam", kinds: ["beam"] }],
      ["GQ", { ...group, key: "source:group|opaque|shell", kinds: ["shell"] }],
      ["SG", named],
      ["SGB", { ...named, key: "source:named|opaque|beam", kinds: ["beam"] }],
      ["N", number],
      ["B", { ...number, key: "@number|beam", kinds: ["beam"] }],
      ["Q", { ...number, key: "@number|shell", kinds: ["shell"] }],
      ["S", { ...number, key: "@number|spring", kinds: ["spring"] }],
    ]);
  });

  it("normalizes whitespace everywhere and reads compact ordered clauses", () => {
    const text = " + g 12 - 15 ; - q 1 ? ? 1 * ";
    assert.equal(normalizeQuickFilter(text), "+g12-15;-q1??1*");
    assert.deepEqual(parseQuickFilter(text, aliases), [
      { sign: "+", type: group.type, text: "12-15" },
      { sign: "-", type: "@number", kinds: ["shell"], text: "1??1*" },
    ]);
    // Whitespace cannot separate number terms in this language.
    assert.equal(parseQuickFilter("G1 2,3", aliases)[0].text, "12,3");
  });

  it("reads the complete selector code and uses colons for unquoted named expressions", () => {
    assert.deepEqual(parseQuickFilter('SG"DECK";SGB"DECK"', aliases), [
      { sign: "+", type: named.type, text: '"DECK"' },
      { sign: "+", type: named.type, kinds: ["beam"], text: '"DECK"' },
    ]);
    assert.deepEqual(parseQuickFilter("SG:BEARING", aliases), [
      { sign: "+", type: named.type, text: "BEARING" },
    ]);
    assert.throws(
      () => parseQuickFilter("SGBEARING", aliases),
      (error) =>
        error instanceof Error && /unknown filter selector "SGBEARING"/.test(error.message),
    );
    assert.throws(
      () => parseQuickFilter("SGDECK", aliases),
      (error) => error instanceof Error && /unknown filter selector "SGDECK"/.test(error.message),
    );
    assert.throws(
      () => parseQuickFilter("SG*", aliases),
      (error) => error instanceof Error && /put a colon/.test(error.message),
    );
    assert.throws(
      () => parseQuickFilter("SG12", aliases),
      (error) => error instanceof Error && /put a colon/.test(error.message),
    );
    assert.throws(
      () => parseQuickFilter("SGUNKNOWN:DECK", aliases),
      (error) =>
        error instanceof Error && /unknown filter selector "SGUNKNOWN"/.test(error.message),
    );
  });

  it("preserves quoted semicolons and JSON escapes as part of named expressions", () => {
    const escaped = JSON.stringify('A";B');
    const text = `SG"A;B";SG${escaped};-GB12`;
    assert.deepEqual(parseQuickFilter(text, aliases), [
      { sign: "+", type: named.type, text: '"A;B"' },
      { sign: "+", type: named.type, text: escaped },
      { sign: "-", type: group.type, kinds: ["beam"], text: "12" },
    ]);
    const compiled = compileQuickFilter(text, aliases);
    assert.equal(compiled.predicate({ kind: "beam", filterValues: { named: 'A";B' } }), true);
    assert.equal(compiled.predicate({ kind: "beam", filterValues: { named: "A;B" } }), true);
    assert.equal(compiled.predicate({ kind: "beam", filterValues: { named: "A" } }), false);
  });

  it("removes literal quoted whitespace while retaining encoded JSON escapes", () => {
    const compiled = compileQuickFilter('SG"A B"', aliases);
    assert.equal(compiled.text, 'SG"AB"');
    assert.equal(compiled.predicate({ kind: "beam", filterValues: { named: "AB" } }), true);
    assert.equal(compiled.predicate({ kind: "beam", filterValues: { named: "A B" } }), false);
    const escaped = compileQuickFilter('SG"A\\u0020B"', aliases);
    assert.equal(escaped.predicate({ kind: "beam", filterValues: { named: "A B" } }), true);
  });

  it("keeps named patterns, title matching and exact case-sensitive IDs", () => {
    assert.equal(
      compileQuickFilter("SG:main*", aliases).predicate({
        kind: "beam",
        filterValues: { named: "DECK" },
      }),
      true,
    );
    assert.equal(
      compileQuickFilter("SG:deck", aliases).predicate({
        kind: "beam",
        filterValues: { named: "DECK" },
      }),
      true,
    );
    assert.equal(
      compileQuickFilter('SG"deck"', aliases).predicate({
        kind: "beam",
        filterValues: { named: "DECK" },
      }),
      false,
    );
  });

  it("applies additions and subtractions in order with the first sign choosing the seed", () => {
    const elements = [
      { id: "b", kind: "beam", number: 1001, filterValues: { group: 12 } },
      { id: "q", kind: "shell", number: 1001, filterValues: { group: 12 } },
      { id: "t", kind: "truss", number: 1001, filterValues: { group: 16 } },
    ];
    const kept = (text) =>
      elements.filter(compileQuickFilter(text, aliases).predicate).map(({ id }) => id);
    assert.deepEqual(kept("G12-15;-Q1??1*"), ["b"]);
    assert.deepEqual(kept("-G12;+Q1001"), ["q", "t"]);
    assert.deepEqual(kept("+Q1001;-G12"), []);
    assert.deepEqual(kept("GB12;+Q1001"), ["b", "q"]);
  });

  it("matches all values of a bare provider selector within its declared domain", () => {
    const predicate = compileQuickFilter("GB", aliases).predicate;
    assert.equal(predicate({ kind: "beam", filterValues: { group: 1 } }), true);
    assert.equal(predicate({ kind: "beam", filterValues: {} }), false);
    assert.equal(predicate({ kind: "shell", filterValues: { group: 1 } }), false);
    const base = { ...group, kinds: ["beam"] };
    aliases.set("BASE", base);
    assert.deepEqual(parseQuickFilter("BASE", aliases), [
      { sign: "+", type: group.type, text: "" },
    ]);
    assert.equal(
      compileQuickFilter("BASE", aliases).predicate({ kind: "shell", filterValues: { group: 1 } }),
      false,
    );
  });

  it("includes unnumbered core members for bare selectors but requires numbers for patterns", () => {
    const unnumbered = { kind: "beam" };
    assert.equal(compileQuickFilter("B", aliases).predicate(unnumbered), true);
    assert.equal(compileQuickFilter("B:", aliases).predicate(unnumbered), true);
    assert.equal(compileQuickFilter("B,", aliases).predicate(unnumbered), true);
    assert.equal(compileQuickFilter("B1*", aliases).predicate(unnumbered), false);
    assert.equal(compileQuickFilter("B", aliases).predicate({ kind: "shell" }), false);
    assert.equal(compileQuickFilter("N", aliases).predicate({ kind: "coupling" }), true);
    assert.equal(compileQuickFilter("-B", aliases).predicate(unnumbered), false);
    assert.equal(compileQuickFilter("-B", aliases).predicate({ kind: "coupling" }), true);
  });

  it("disables the quick predicate for empty text and permits one trailing separator", () => {
    assert.deepEqual(parseQuickFilter(" \n \t ", aliases), []);
    assert.deepEqual(compileQuickFilter(null, aliases), { text: "", rules: [], predicate: null });
    assert.deepEqual(parseQuickFilter("G12;", aliases), [
      { sign: "+", type: group.type, text: "12" },
    ]);
    assert.equal(compileQuickFilter("G12; ", aliases).text, "G12;");
  });

  it("rejects the whole query for unknown selectors, empty clauses or malformed expressions", () => {
    for (const text of [
      "X12",
      "G1;;Q2",
      ";G1",
      ";",
      "G1;X2",
      "G1;Qbad",
      'SG"A',
      'G1;SG"A\\x"',
      "G:1-",
      "++G1",
      "G1;-",
    ]) {
      assert.throws(() => parseQuickFilter(text, aliases), RangeError);
      assert.throws(() => compileQuickFilter(text, aliases), RangeError);
    }
    assert.throws(
      () => parseQuickFilter("G1;Q:bad", aliases),
      (error) =>
        error instanceof Error && /Clause 2 \(Q\): "bad" is not a number/.test(error.message),
    );
    assert.throws(
      () => parseQuickFilter('UNKNOWN"unterminated', aliases),
      (error) => error instanceof Error && /unknown filter selector/.test(error.message),
    );
    const previous = compileQuickFilter("G12", aliases);
    assert.throws(() => compileQuickFilter("G12;Qbad", aliases), Error);
    assert.equal(previous.predicate({ kind: "beam", filterValues: { group: 12 } }), true);
  });

  it("copies scoped rule kinds without mutating aliases or exposing subject objects", () => {
    const rules = parseQuickFilter("GB12", aliases);
    rules[0].kinds.push("shell");
    assert.deepEqual(aliases.get("GB").kinds, ["beam"]);
    assert.deepEqual([...aliases.keys()], ["G", "GB", "GQ", "SG", "SGB", "N", "B", "Q", "S"]);
    assert.deepEqual(Object.keys(rules[0]), ["sign", "type", "kinds", "text"]);
  });
});
