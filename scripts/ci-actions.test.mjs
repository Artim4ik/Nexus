import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflows = [
  '.github/workflows/desktop-core.yml',
  '.github/workflows/harness-v2.yml',
  '.github/workflows/nexus-packages.yml',
];

// Hosted runners support these major releases. Keep this gate separate from
// the product test count: it checks CI action runtime compatibility, not NEXUS.
const minimumMajors = new Map([
  ['actions/checkout', 7],
  ['actions/setup-node', 7],
  ['actions/setup-java', 6],
  ['actions/upload-artifact', 7],
  ['pnpm/action-setup', 6],
  ['android-actions/setup-android', 4],
  ['gradle/actions/setup-gradle', 6],
]);

test('CI workflows do not regress to deprecated GitHub Action runtimes', () => {
  const seen = new Set();

  for (const path of workflows) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const references = source.matchAll(
      /^\s*-\s*uses:\s*([\w.-]+(?:\/[\w.-]+)+)@([^\s#]+)/gm,
    );

    for (const [, action, version] of references) {
      const minimum = minimumMajors.get(action);
      if (minimum === undefined) continue;

      assert.match(version, /^v\d+$/, `${path}: ${action} must use a versioned major tag`);
      assert.ok(
        Number(version.slice(1)) >= minimum,
        `${path}: ${action}@${version} is below the supported v${minimum} baseline`,
      );
      seen.add(action);
    }
  }

  for (const action of minimumMajors.keys()) {
    assert.ok(seen.has(action), `Expected at least one ${action} reference in CI workflows`);
  }
});
