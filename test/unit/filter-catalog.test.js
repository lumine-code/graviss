const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { buildSubjects } = require("../../lib/filter-types");
const { compileStep } = require("../../lib/filter-rules");
const {
  FilterCatalog,
  buildValueCatalog,
  expressionForValues,
  searchCatalog,
} = require("../../lib/filter-catalog");

describe("the model value catalogue", () => {
  let geometry;
  let subjects;

  beforeEach(() => {
    geometry = {
      filterTypes: [
        {
          id: "group:all|opaque",
          title: "Group",
          numeric: true,
          multiple: true,
          values: [
            { id: 11, title: "Deck" },
            { id: 12, title: "Piers" },
            { id: 99, title: "Unused" },
          ],
        },
        {
          id: "named",
          title: "Named",
          values: [
            { id: "A B", title: "Spaces" },
            { id: "A,B", title: "Comma" },
            { id: "A*", title: "Wildcard" },
            { id: 'A"B', title: "Quote" },
            { id: "UP", title: "Upper" },
            { id: "up", title: "Lower" },
          ],
        },
      ],
      elements: [
        {
          kind: "beam",
          number: 1,
          filterValues: { "group:all|opaque": [11, 11, 12], named: "A B" },
        },
        { kind: "truss", number: 2, filterValues: { "group:all|opaque": [12], named: "A*" } },
        { kind: "truss", number: 3, filterValues: { "group:all|opaque": [11], named: "UP" } },
        { kind: "shell", filterValues: {} },
      ],
    };
    subjects = buildSubjects(geometry);
  });

  function subject(title) {
    return subjects.find((entry) => entry.title === title);
  }

  it("counts distinct elements per real value and includes declared unused values", () => {
    assert.deepEqual(
      buildValueCatalog(geometry, subject("Group")).map(({ id, title, count }) => ({
        id,
        title,
        count,
      })),
      [
        { id: 11, title: "Deck", count: 2 },
        { id: 12, title: "Piers", count: 2 },
        { id: 99, title: "Unused", count: 0 },
      ],
    );
    assert.deepEqual(
      buildValueCatalog(geometry, subject("Group (trusses)")).map(({ id, count }) => ({
        id,
        count,
      })),
      [
        { id: 11, count: 1 },
        { id: 12, count: 1 },
        { id: 99, count: 0 },
      ],
    );
  });

  it("lists undeclared values held in the model without inventing element numbers", () => {
    const unlisted = { ...subject("Group"), values: [] };
    assert.deepEqual(
      buildValueCatalog(geometry, unlisted).map(({ id }) => id),
      [11, 12],
    );
    assert.deepEqual(buildValueCatalog(geometry, subject("Number")), []);
    assert.deepEqual(
      buildValueCatalog(geometry, subject("Kind")).map(({ count }) => count),
      [1, 1, 2],
    );
  });

  it("searches IDs and titles without changing source entries", () => {
    const entries = buildValueCatalog(geometry, subject("Group"));
    assert.deepEqual(
      searchCatalog(entries, "DECK").map(({ id }) => id),
      [11],
    );
    assert.deepEqual(
      searchCatalog(entries, "12").map(({ id }) => id),
      [12],
    );
    assert.deepEqual(searchCatalog(entries, "missing"), []);
    assert.equal(searchCatalog(entries, " "), entries);
    assert.equal(entries.length, 3);
  });

  it("serializes named picks as exact IDs, including separators, quotes and patterns", () => {
    const named = subject("Named");
    const entries = buildValueCatalog(geometry, named);
    for (const entry of entries) {
      const step = compileStep({ sign: "+", text: expressionForValues([entry], named) }, named);
      for (const candidate of entries) {
        assert.equal(
          step.select({ kind: "beam", filterValues: { named: candidate.id } }),
          candidate.id === entry.id,
        );
      }
    }
    assert.equal(
      expressionForValues(
        entries.filter(({ id }) => ["A B", "A,B"].includes(id)),
        named,
      ),
      '"A B", "A,B"',
    );
  });

  it("caches by model and subject identity while allowing a new model vocabulary", () => {
    const catalog = new FilterCatalog();
    const first = catalog.get(geometry, subjects, subject("Group"));
    assert.equal(catalog.get(geometry, subjects, subject("Group")), first);
    assert.notEqual(catalog.get({ ...geometry }, subjects, subject("Group")), first);
    const before = catalog.get(geometry, subjects, subject("Group"));
    assert.notEqual(catalog.get(geometry, [...subjects], subject("Group")), before);
  });

  it("refuses catalogue values the existing numeric expression cannot represent", () => {
    const numeric = { ...subject("Group"), values: [{ id: 1.5, title: "Fraction" }] };
    const entry = buildValueCatalog({ elements: [] }, numeric)[0];
    assert.equal(entry.selectable, false);
    assert.ok(entry.error.includes("not a number, a range"));
  });
});
