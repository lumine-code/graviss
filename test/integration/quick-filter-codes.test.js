const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { buildSubjects } = require("../../lib/filter-types");
const { compileStep } = require("../../lib/filter-rules");
const {
  KIND_CODES,
  buildQuickFilterAliases,
  validateQuickFilterCodes,
} = require("../../lib/quick-filter-codes");

describe("quick-filter code registry", () => {
  it("keeps the six FE kind codes fixed and supplies bare selectors without inventing numbers", () => {
    assert.equal(Object.isFrozen(KIND_CODES), true);
    assert.deepEqual(KIND_CODES, {
      B: "beam",
      Q: "shell",
      T: "truss",
      C: "cable",
      S: "spring",
      K: "coupling",
    });
    const aliases = buildQuickFilterAliases({ elements: [{ kind: "coupling" }] });
    assert.deepEqual([...aliases.keys()], ["N", "B", "Q", "T", "C", "S", "K"]);
    assert.equal(aliases.get("N").kinds, null);
    assert.equal(aliases.get("N").quickAll, true);
    assert.equal(aliases.get("N").read({ number: 123 }), 123);
    assert.equal(aliases.get("N").read({ kind: "coupling" }), null);
    for (const [code, kind] of Object.entries(KIND_CODES)) {
      const subject = aliases.get(code);
      assert.equal(subject.key, `@number|${kind}`);
      assert.deepEqual(subject.kinds, [kind]);
      assert.equal(subject.quickAll, true);
      assert.equal(subject.numeric, true);
      assert.equal(subject.read({ number: 123 }), 123);
      assert.ok(subject.title.toLowerCase().includes(kind));
    }
  });

  it("never derives a provider code from its id or title", () => {
    const geometry = {
      elements: [{ kind: "beam", filterValues: { group: 11 } }],
      filterTypes: [{ id: "group", title: "Group", numeric: true }],
    };
    const subjects = buildSubjects(geometry);
    assert.equal(buildQuickFilterAliases(geometry, subjects).has("G"), false);
    assert.doesNotThrow(() => validateQuickFilterCodes(geometry.filterTypes));
  });

  it("normalizes lowercase and multiletter codes without mutating source metadata or subjects", () => {
    const geometry = {
      elements: [{ kind: "beam", filterValues: { selections: ["DECK"] } }],
      filterTypes: [
        { id: "selections", title: "Selections", quickFilterCode: "sG", multiple: true },
      ],
    };
    const subjects = buildSubjects(geometry);
    const base = subjects.find(({ key }) => key === "selections");
    const aliases = buildQuickFilterAliases(geometry, subjects);
    const alias = aliases.get("SG");
    assert.notEqual(alias, base);
    assert.equal(alias.code, "SG");
    assert.equal(alias.title, base.title);
    assert.equal(alias.read, base.read);
    assert.equal(alias.multiple, true);
    assert.equal(alias.numeric, false);
    assert.equal("quickAll" in alias, false);
    assert.equal(aliases.get("SGB").read, base.read);
    assert.equal(geometry.filterTypes[0].quickFilterCode, "sG");
    assert.equal("code" in base, false);
  });

  it("creates a virtual GB subject for a single-kind dimension without changing the catalogue", () => {
    const geometry = {
      elements: [
        { kind: "beam", filterValues: { group: 11 } },
        { kind: "beam", filterValues: { group: 12 } },
      ],
      filterTypes: [
        { id: "group", title: "Group", numeric: true, quickFilterCode: "G", kinds: ["beam"] },
      ],
    };
    const subjects = buildSubjects(geometry);
    assert.equal(
      subjects.some(({ key }) => key === "group|beam"),
      false,
    );
    const alias = buildQuickFilterAliases(geometry, subjects).get("GB");
    assert.equal(alias.key, "group|beam");
    assert.deepEqual(alias.kinds, ["beam"]);
    assert.ok(alias.title.includes("beam"));
    assert.equal("quickAll" in alias, false);
    const step = compileStep({ sign: "+", text: "11" }, alias);
    assert.deepEqual(
      geometry.elements.map((element) => step.select(element)),
      [true, false],
    );
    assert.equal(
      subjects.some(({ key }) => key === "group|beam"),
      false,
    );
  });

  it("scopes all provider kind suffixes safely when no kinds were declared", () => {
    const geometry = {
      elements: Object.values(KIND_CODES).map((kind) => ({
        kind,
        filterValues: { group: 11 },
      })),
      filterTypes: [{ id: "group", title: "Group", numeric: true, quickFilterCode: "G" }],
    };
    const subjects = buildSubjects(geometry);
    const base = subjects.find(({ key }) => key === "group");
    const aliases = buildQuickFilterAliases(geometry, subjects);
    for (const [code, kind] of Object.entries(KIND_CODES)) {
      const alias = aliases.get(`G${code}`);
      assert.equal(alias.key, `group|${kind}`);
      assert.ok(alias.title.includes(base.title));
      assert.ok(alias.title.toLowerCase().includes(kind));
      assert.equal(alias.read, base.read);
      assert.equal(alias.numeric, true);
      assert.deepEqual(alias.kinds, [kind]);
      const step = compileStep({ sign: "+", text: "11" }, alias);
      for (const element of geometry.elements) {
        assert.equal(step.select(element), element.kind === kind);
      }
    }
  });

  it("intersects declared kinds with the model while preserving opaque type ids", () => {
    const id = "group:all|beam";
    const geometry = {
      elements: [
        { kind: "beam", filterValues: { [id]: 11 } },
        { kind: "shell", filterValues: { [id]: 11 } },
      ],
      filterTypes: [
        {
          id,
          title: "Opaque group",
          numeric: true,
          quickFilterCode: "G",
          kinds: ["beam", "truss"],
        },
      ],
    };
    const aliases = buildQuickFilterAliases(geometry, buildSubjects(geometry));
    assert.equal(aliases.get("G").type, id);
    assert.equal(aliases.get("GB").key, `${id}|beam`);
    assert.equal(aliases.get("GB").type, id);
    assert.equal(aliases.get("GB").read(geometry.elements[0]), 11);
    assert.equal(aliases.has("GQ"), false);
    assert.equal(aliases.has("GT"), false);
  });

  it("keeps an opaque base id distinct from another dimension's generated panel key", () => {
    const geometry = {
      elements: [
        { kind: "beam", filterValues: { "group|beam": 1, group: 12 } },
        { kind: "beam", filterValues: { "group|beam": 2, group: 1 } },
        { kind: "shell", filterValues: { group: 12 } },
      ],
      filterTypes: [
        {
          id: "group|beam",
          title: "Opaque dimension",
          numeric: true,
          quickFilterCode: "H",
          kinds: ["beam"],
        },
        { id: "group", title: "Group", numeric: true, quickFilterCode: "G" },
      ],
    };
    const subjects = buildSubjects(geometry);
    assert.equal(subjects.filter(({ key }) => key === "group|beam").length, 2);
    const aliases = buildQuickFilterAliases(geometry, subjects);
    assert.equal(aliases.get("H").type, "group|beam");
    assert.equal(aliases.get("H").title, "Opaque dimension");
    const opaque = compileStep({ sign: "+", text: "1" }, aliases.get("H"));
    const scoped = compileStep({ sign: "+", text: "12" }, aliases.get("GB"));
    assert.deepEqual(
      geometry.elements.map((element) => opaque.select(element)),
      [true, false, false],
    );
    assert.deepEqual(
      geometry.elements.map((element) => scoped.select(element)),
      [true, false, false],
    );
  });

  it("rejects non-ASCII, empty and non-letter codes with their metadata location", () => {
    for (const quickFilterCode of ["", "1", "G1", "G_B", "G B", "Ł", 12, true]) {
      assert.throws(
        () => validateQuickFilterCodes([{ quickFilterCode }], "filters"),
        (error) =>
          error instanceof RangeError &&
          /filters\[0\]\.quickFilterCode.*ASCII letters/.test(error.message),
      );
    }
  });

  it("rejects reserved and duplicate codes case-insensitively", () => {
    for (const quickFilterCode of ["n", ...Object.keys(KIND_CODES)]) {
      assert.throws(
        () => validateQuickFilterCodes([{ quickFilterCode }]),
        (error) => error instanceof RangeError && /conflicts.*built-in codes/.test(error.message),
      );
    }
    assert.throws(
      () => validateQuickFilterCodes([{ quickFilterCode: "G" }, { quickFilterCode: "g" }]),
      (error) =>
        error instanceof RangeError && /conflicts at "G".*filterTypes\[0\]/.test(error.message),
    );
  });

  it("reserves generated suffixes even for kinds absent from the source, in either order", () => {
    const base = { id: "group", quickFilterCode: "G", kinds: ["shell"] };
    for (const suffix of Object.keys(KIND_CODES)) {
      const other = { id: "other", quickFilterCode: `g${suffix.toLowerCase()}` };
      for (const types of [
        [base, other],
        [other, base],
      ]) {
        assert.throws(
          () => validateQuickFilterCodes(types),
          (error) => error instanceof RangeError && /conflicts/.test(error.message),
        );
      }
    }
    assert.throws(
      () => validateQuickFilterCodes([{ quickFilterCode: "SG" }, { quickFilterCode: "SGB" }]),
      (error) => error instanceof RangeError && /conflicts at "SGB"/.test(error.message),
    );
  });
});
