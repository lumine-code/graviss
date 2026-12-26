const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  compileRules,
  countRules,
  countingRules,
  isReadableExpression,
  isValidNumberFilter,
  parseNameFilter,
  parseNumberFilter,
  startsWhole,
} = require("../../lib/filter-rules");
const { buildSubjects, subjectsByKey } = require("../../lib/filter-types");

describe("parseNumberFilter", () => {
  it("reads the spelling every FEM tool writes a selection in", () => {
    const matches = parseNumberFilter("1-10,15,1*,11??");
    // A range, ends included.
    assert.equal(matches(1), true);
    assert.equal(matches(10), true);
    assert.equal(matches(11), true); // 11?? has four digits, but 1* takes it
    assert.equal(matches(0), false);
    // One number.
    assert.equal(matches(15), true);
    // `*` is any run of digits, including none.
    assert.equal(matches(1), true);
    assert.equal(matches(1999), true);
    assert.equal(matches(2000), false);
    // `?` is exactly one digit.
    const two = parseNumberFilter("11??");
    assert.equal(two(1100), true);
    assert.equal(two(1199), true);
    assert.equal(two(110), false);
    assert.equal(two(11000), false);
  });

  it("takes whitespace as a separator and a range written backwards", () => {
    const matches = parseNumberFilter("  5 - 7 , 20  30 ");
    assert.equal(
      [5, 6, 7, 20, 30].every((number) => matches(number)),
      true,
    );
    assert.equal(matches(21), false);
    assert.equal(parseNumberFilter("9-3")(5), true);
  });

  it("is nothing at all when nothing was asked", () => {
    assert.equal(parseNumberFilter(""), null);
    assert.equal(parseNumberFilter("   "), null);
    assert.equal(parseNumberFilter(null), null);
  });

  it("refuses a term it cannot read rather than quietly meaning something else", () => {
    assert.throws(
      () => parseNumberFilter("1-10,beam"),
      (error) => error instanceof Error && /not a number, a range/.test(error.message),
    );
    assert.throws(() => parseNumberFilter("1.5"), Error);
    assert.equal(isValidNumberFilter("1-10,15,1*"), true);
    assert.equal(isValidNumberFilter("beam"), false);
  });

  it("admits nothing for an element that has no number", () => {
    const matches = parseNumberFilter("1*");
    assert.equal(matches(undefined), false);
    assert.equal(matches(Number.NaN), false);
  });
});

describe("parseNameFilter", () => {
  const subject = { titles: new Map([["PP", "Pier piles"]]) };

  it("names a value by its id or by the title it was shown under", () => {
    assert.equal(parseNameFilter("PP", subject)("PP"), true);
    assert.equal(parseNameFilter("pier*", subject)("PP"), true);
    assert.equal(parseNameFilter("PP", subject)("QQ"), false);
  });

  it("takes the same wildcards the number expression does, and ignores case", () => {
    assert.equal(parseNameFilter("p?", subject)("PP"), true);
    assert.equal(parseNameFilter("p*", subject)("PXYZ"), true);
    assert.equal(parseNameFilter("p?", subject)("PXYZ"), false);
  });

  it("continues accepting unquoted names and patterns", () => {
    assert.doesNotThrow(() => parseNameFilter("1-10,beam,,,***", subject));
    assert.equal(parseNameFilter("", subject), null);
    assert.equal(isReadableExpression("1-10,beam", { numeric: true }), false);
    assert.equal(isReadableExpression("1-10,beam", { numeric: false }), true);
  });

  it("reads JSON-quoted values as exact case-sensitive IDs without matching titles", () => {
    const ids = ["Pier piles", "PP,QQ", "PP*", "PP?", 'A"B', "A\\B", "\u03c0\nvalue"];
    for (const id of ids) {
      const match = parseNameFilter(JSON.stringify(id), subject);
      assert.equal(match(id), true);
      assert.equal(match("PP"), false);
    }
    const exact = parseNameFilter('"PP"', subject);
    assert.equal(exact("PP"), true);
    assert.equal(exact("pp"), false);
    assert.equal(parseNameFilter('"Pier piles"', subject)("PP"), false);
    assert.equal(parseNameFilter('"PP" , "QQ" p*', subject)("PX"), true);
  });

  it("reports malformed quoted values rather than selecting a different set", () => {
    for (const text of ['"PP', '"PP"QQ', '"bad\\x"', '"line\nbreak"']) {
      assert.throws(() => parseNameFilter(text, subject), RangeError);
      assert.equal(isReadableExpression(text, subject), false);
    }
    assert.equal(isReadableExpression('"PP"', subject), true);
  });
});

describe("compileRules", () => {
  // A beam and a truss that carry a group, and a coupling that carries neither
  // a group nor a number - which is the case every absence rule turns on.
  const GEOMETRY = {
    elements: [
      { id: "beam-1", kind: "beam", number: 11, filterValues: { group: 1, set: ["a"] } },
      { id: "beam-2", kind: "beam", number: 12, filterValues: { group: 2 } },
      { id: "truss-1", kind: "truss", number: 21, filterValues: { group: 1 } },
      { id: "coupling-1", kind: "coupling" },
    ],
    filterTypes: [
      { id: "group", title: "Group", numeric: true },
      { id: "set", title: "Set", multiple: true },
    ],
  };
  const subjects = subjectsByKey(buildSubjects(GEOMETRY));
  const kept = (rules) => {
    const filter = compileRules(rules, subjects);
    return GEOMETRY.elements.filter(filter ?? (() => true)).map((element) => element.id);
  };

  it("shows the whole model when nobody has asked for anything", () => {
    assert.equal(compileRules([], subjects), null);
    assert.equal(compileRules(undefined, subjects), null);
    // A row with no dimension chosen is not a question yet, so putting one on
    // the screen must not move the model underneath it.
    assert.equal(compileRules([{ sign: "+", type: "", text: "1" }], subjects), null);
    assert.equal(
      countingRules([
        { sign: "+", type: "" },
        { sign: "+", type: "group" },
      ]).length,
      1,
    );
  });

  it("starts from nothing when the list opens by adding", () => {
    assert.equal(startsWhole([{ sign: "+", type: "group", text: "1" }]), false);
    assert.deepEqual(kept([{ sign: "+", type: "group", text: "1" }]), ["beam-1", "truss-1"]);
  });

  it("starts from the whole model when the list opens by taking away", () => {
    assert.equal(startsWhole([{ sign: "-", type: "@number", text: "11" }]), true);
    // Everything except the one element named - which is the reading that makes
    // "hide this" a one-rule list rather than needing a leading "add all".
    assert.deepEqual(kept([{ sign: "-", type: "@number", text: "11" }]), [
      "beam-2",
      "truss-1",
      "coupling-1",
    ]);
  });

  it("lets the last rule that names an element decide it", () => {
    assert.deepEqual(kept([{ sign: "+", type: "group", text: "1,2" }]), [
      "beam-1",
      "beam-2",
      "truss-1",
    ]);
    assert.deepEqual(
      kept([
        { sign: "+", type: "group", text: "1,2" },
        { sign: "-", type: "@kind", text: "truss" },
      ]),
      ["beam-1", "beam-2"],
    );
    // And put back again by a later rule, which is what an ordered fold is for.
    assert.deepEqual(
      kept([
        { sign: "+", type: "group", text: "1,2" },
        { sign: "-", type: "@kind", text: "truss" },
        { sign: "+", type: "@number", text: "21" },
      ]),
      ["beam-1", "beam-2", "truss-1"],
    );
  });

  it("means something different when the same two rules are the other way round", () => {
    const add = { sign: "+", type: "@kind", text: "truss" };
    const drop = { sign: "-", type: "group", text: "1" };
    // Adding first starts from nothing: the truss arrives, then group one takes
    // it straight back out and nothing is left.
    assert.deepEqual(kept([add, drop]), []);
    // Subtracting first starts from the whole model: group one goes, then the
    // truss comes back. Same two rules, and not remotely the same picture.
    assert.deepEqual(kept([drop, add]), ["beam-2", "truss-1", "coupling-1"]);
  });

  it("does not narrow an element by a dimension it was never placed on", () => {
    // Both directions. The coupling carries no group, so a group question
    // neither adds it nor takes it away - it leaves it where the rules before
    // had put it.
    assert.ok(kept([{ sign: "-", type: "group", text: "1" }]).includes("coupling-1"));
    assert.ok(!kept([{ sign: "+", type: "group", text: "1" }]).includes("coupling-1"));
    // A number is an identity every numbered element shares, so an element the
    // source numbered nothing is not any of the numbers asked for.
    assert.ok(!kept([{ sign: "+", type: "@number", text: "1*" }]).includes("coupling-1"));
    assert.ok(kept([{ sign: "-", type: "@number", text: "1*" }]).includes("coupling-1"));
  });

  it("takes a blank expression as every value of that dimension, not every element", () => {
    // The union of every value that could have been listed - so the grouped
    // elements, and not the ungrouped coupling beside them.
    assert.deepEqual(kept([{ sign: "+", type: "group", text: "" }]), [
      "beam-1",
      "beam-2",
      "truss-1",
    ]);
    assert.deepEqual(kept([{ sign: "+", type: "group" }]), ["beam-1", "beam-2", "truss-1"]);
    // And it is the kind restriction, not the expression, that says "trusses".
    assert.deepEqual(kept([{ sign: "+", type: "group", kinds: ["truss"] }]), ["truss-1"]);
  });

  it("matches any of the values a many-valued dimension holds", () => {
    assert.deepEqual(kept([{ sign: "+", type: "set", text: "a" }]), ["beam-1"]);
    assert.deepEqual(kept([{ sign: "+", type: "set", text: "b" }]), []);
  });

  it("names nothing for a dimension this model has not got, and still votes on the start", () => {
    // A document opened against the wrong database. The rule names nothing, so
    // nothing is added - but it is still the first rule, so the list still
    // starts from nothing and the model is empty rather than whole.
    assert.deepEqual(kept([{ sign: "+", type: "storey", text: "3" }]), []);
    // The reverse: a leading unresolvable subtraction leaves the model whole
    // rather than blanking it.
    assert.equal(kept([{ sign: "-", type: "storey", text: "3" }]).length, 4);
    // Seeding from the first rule that happened to compile would show the
    // complement of what was asked for.
    assert.deepEqual(
      kept([
        { sign: "+", type: "storey", text: "3" },
        { sign: "+", type: "@kind", text: "truss" },
      ]),
      ["truss-1"],
    );
  });

  it("names nothing for an expression nobody can read, and still votes on the start", () => {
    assert.deepEqual(kept([{ sign: "+", type: "group", text: "1-10,beam" }]), []);
    assert.equal(kept([{ sign: "-", type: "group", text: "1-10,beam" }]).length, 4);
  });
});

describe("countRules", () => {
  const GEOMETRY = {
    elements: [
      { id: "beam-1", kind: "beam", number: 11, filterValues: { group: 1 } },
      { id: "beam-2", kind: "beam", number: 12, filterValues: { group: 2 } },
      { id: "truss-1", kind: "truss", number: 21, filterValues: { group: 1 } },
    ],
    filterTypes: [{ id: "group", title: "Group", numeric: true }],
  };
  const subjects = subjectsByKey(buildSubjects(GEOMETRY));

  it("says how many elements each rule names, and how many survive them all", () => {
    const counts = countRules(
      GEOMETRY.elements,
      [
        { sign: "+", type: "group", text: "1" },
        { sign: "-", type: "@kind", text: "truss" },
      ],
      subjects,
    );
    // What each rule is about, not what it contributed on the day: a net figure
    // is meaningless once a later rule overrules it, and it would flicker as
    // rows are dragged.
    assert.deepEqual(counts.named, [2, 1]);
    assert.equal(counts.shown, 1);
    assert.equal(counts.total, 3);
  });

  it("reports nothing for a rule nobody can read, which is the diagnosis", () => {
    const counts = countRules(
      GEOMETRY.elements,
      [{ sign: "+", type: "group", text: "nonsense" }],
      subjects,
    );
    assert.deepEqual(counts.named, [0]);
    assert.equal(counts.steps[0].readable, false);
    const missing = countRules(GEOMETRY.elements, [{ sign: "+", type: "storey" }], subjects);
    assert.equal(missing.steps[0].resolved, false);
  });
});

describe("buildSubjects", () => {
  const GEOMETRY = {
    elements: [
      { id: "b", kind: "beam", number: 1, filterValues: { group: 1 } },
      { id: "t", kind: "truss", number: 2, filterValues: { group: 2 } },
      { id: "c", kind: "coupling" },
    ],
    filterTypes: [{ id: "group", title: "Group", numeric: true }],
  };

  it("offers what Graviss owns and what the source declared", () => {
    const titles = buildSubjects(GEOMETRY).map((subject) => subject.title);
    assert.ok(titles.includes("Kind"));
    assert.ok(titles.includes("Number"));
    assert.ok(titles.includes("Group"));
  });

  it("generates a variant per kind that dimension is ever about", () => {
    const keys = buildSubjects(GEOMETRY).map((subject) => subject.key);
    // The coupling carries neither a group nor a number, so neither dimension
    // offers a coupling variant - narrowing to it could only ever name nothing.
    assert.ok(keys.includes("group|beam"));
    assert.ok(keys.includes("group|truss"));
    assert.ok(!keys.includes("group|coupling"));
    assert.ok(keys.includes("@number|beam"));
    // A kind narrowed to a kind is a question that can only agree with itself.
    assert.deepEqual(
      keys.filter((key) => key.startsWith("@kind")),
      ["@kind"],
    );
  });

  it("offers no variant where narrowing would say nothing", () => {
    const single = buildSubjects({
      elements: [{ id: "b", kind: "beam", number: 1, filterValues: { group: 1 } }],
      filterTypes: [{ id: "group", title: "Group", numeric: true }],
    });
    assert.deepEqual(
      single.map((subject) => subject.key),
      ["@kind", "@number", "group"],
    );
  });

  it("carries a colour only where the subject is about exactly one kind", () => {
    const subjects = subjectsByKey(buildSubjects(GEOMETRY));
    assert.equal(subjects.get("group").color, null);
    assert.equal(subjects.get("group|truss").color, "truss");
    // A beam is drawn in the member colour the scheme names rather than one of
    // its own, so the mapping is not the identity.
    assert.equal(subjects.get("group|beam").color, "element");
  });

  it("names the six kinds for the dimension Graviss owns", () => {
    const kind = subjectsByKey(buildSubjects(GEOMETRY)).get("@kind");
    assert.deepEqual(
      kind.values.map((value) => value.id),
      ["beam", "truss", "coupling"],
    );
    assert.equal(kind.titles.get("truss"), "Trusses");
  });
});
