const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");

describe("graviss package conventions", () => {
  it("keeps canonical metadata, discovery terms, and its background tip aligned", () => {
    assert.equal(firstProseLine(readme), manifest.description);
    assert.ok(manifest.description.length < 80);
    assert.ok(manifest.keywords.length >= 3);
    assert.ok(manifest.keywords.length <= 8);
    assert.equal(
      manifest.keywords.some((keyword) => manifest.name.includes(keyword)),
      false,
    );
    assert.equal(
      manifest.keywords.some((keyword) => FORBIDDEN_KEYWORDS.has(keyword)),
      false,
    );
    assert.equal(
      manifest.providedServices["background-tips.provider"].versions["1.0.0"],
      "provideBackgroundTips",
    );
    // Three, because the package now has three headline features rather than
    // one: framing a model, narrowing it, and reading an analysis over it.
    const contribution = require("../../lib/main").provideBackgroundTips();
    assert.equal(contribution.packageName, "graviss");
    assert.ok(contribution.tips.length >= 1);
    assert.ok(contribution.tips.length <= 3);
    // The settings view renders a schema in the order it declares, and names
    // every entry from its own title, so neither is optional.
    for (const setting of Object.values(manifest.configSchema)) {
      assert.ok(setting.title);
      assert.ok(setting.description);
      assert.equal(setting.order, undefined);
    }
  });

  it("ships convention-shaped documentation, service contracts, and CI", () => {
    assert.ok(featureBullets(readme).length >= 3);
    assert.ok(featureBullets(readme).length <= 9);
    assert.ok(readme.includes("## Installation"));
    assert.ok(readme.includes("## Commands"));
    assert.ok(readme.includes("## Customization"));
    assert.ok(readme.includes("## Services"));
    assert.doesNotMatch(readme, /keymaps|keybindings/i);
    const features = readme.match(/## Features\r?\n([\s\S]*?)(?=\r?\n## )/)?.[1] || "";
    for (const [image, imagePath] of readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
      assert.ok(features.includes(image));
      assert.match(imagePath, /\.png$/);
      assert.equal(fs.existsSync(path.join(root, imagePath)), true);
    }
    assert.ok(manifest.files.includes("docs"));
    const contract = fs.readFileSync(path.join(root, "docs", "graviss.source.md"), "utf8");
    for (const heading of [
      "## Registration",
      "## Contract",
      "## Minimal example",
      "## Teardown",
      "## Versioning",
    ]) {
      assert.ok(contract.includes(heading));
    }
    assert.equal(fs.existsSync(path.join(root, ".github", "workflows", "ci.yml")), true);
  });

  it("keeps pane actions local and exposes public style properties", () => {
    // Read the way the keymap loader reads it: comments are welcome in a
    // keymap file, and this spec must not be the one place that refuses them.
    const keymapText = fs
      .readFileSync(path.join(root, "keymaps", "main.json"), "utf8")
      .replace(/^\s*\/\/.*$/gm, "");
    const keymap = JSON.parse(keymapText);
    // Two scopes, and the second one is why the panels are not `.graviss`:
    // every single letter the viewer binds would fire while a filter expression
    // was being typed if they were. Nothing global, and nothing modified - a
    // package that reached for ctrl- would be taking a key from every other
    // surface in the window.
    assert.deepEqual(Object.keys(keymap), [
      ".graviss:not(.graviss-editing-quick-filter)",
      ".graviss-panel",
    ]);
    assert.deepEqual(Object.keys(keymap[".graviss-panel"]), [
      "escape",
      "alt-pageup",
      "alt-pagedown",
    ]);
    for (const scope of Object.keys(keymap)) {
      assert.equal(
        Object.keys(keymap[scope]).some((stroke) => /^ctrl-/.test(stroke)),
        false,
      );
    }
    // A panel's root must not carry native-key-bindings either: it would put
    // every core binding above the escape that gets back to the model. The
    // inputs inside it carry their own.
    for (const source of ["graviss-panel.js", "filter-panel.js", "results-panel.js"]) {
      const text = fs.readFileSync(path.join(root, "lib", source), "utf8");
      assert.doesNotMatch(text, /graviss-panel [^"'`]*native-key-bindings/);
    }
    const styles = fs.readFileSync(path.join(root, "styles", "main.css"), "utf8");
    assert.ok(styles.includes("--graviss-axis-x-color"));
    assert.ok(styles.includes("--graviss-axis-y-color"));
    assert.ok(styles.includes("--graviss-axis-z-color"));
  });
});

const FORBIDDEN_KEYWORDS = new Set([
  "lumine",
  "editor",
  "package",
  "plugin",
  "extension",
  "tool",
  "tools",
  "utility",
  "code",
  "visual",
  "simple",
  "easy",
  "support",
  "helper",
  "ui",
  "files",
  "lines",
  "panes",
]);

function firstProseLine(markdown) {
  return markdown
    .split(/\r?\n/)
    .slice(1)
    .find((line) => line.trim());
}

function featureBullets(markdown) {
  const section = markdown.match(/## Features\r?\n([\s\S]*?)(?=\r?\n## )/)?.[1] || "";
  return section.match(/^- \*\*/gm) || [];
}
