import { describe, it, expect } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';

/**
 * KC-05 / D-03 GUARDRAIL — the `cc-${` collection-name template may exist in exactly
 * ONE place in `src/`: the knowledge-context resolver. Every other construction site is
 * a duplicate copy of the naming rules, and disagreement between those copies is the
 * direct cause of defects F-01/F-02/F-03/F-05.
 *
 * `tests/` is deliberately NOT scanned: the byte-parity oracle in
 * knowledgeContextResolver.test.ts legitimately builds `cc-` strings, and it must stay
 * an INDEPENDENT reimplementation of chat-copilot's naming to be worth anything.
 */

const SRC_ROOT = path.resolve(__dirname, '../../../../src');
const RESOLVER = 'services/context/knowledgeContextResolver.ts';

/** The literal template `cc-${` — i.e. an interpolated collection name being hand-built. */
const TEMPLATE = /cc-\$\{/;

/**
 * Files that STILL carry a `cc-${` template and are scheduled for conversion.
 * 22-02 removes its entries; 22-03 removes the rest and asserts this list is empty.
 *
 * NEVER ADD TO THIS LIST. Adding an entry means a new duplicate template was
 * introduced — which is exactly what KC-05 exists to prevent. This is a ratchet,
 * not a suppression: assertion 3 below forces it to shrink.
 */
const PENDING_CONVERSION: string[] = [
  'services/widget/widgetService.ts',                   // -> 22-02
  'services/kernel/kernelService.ts',                   // -> 22-02
  'services/guardrails/intentClassifier.ts',            // -> 22-02
  'services/transcription/transcriptMemoryService.ts',  // -> 22-03
  'services/youtube/channelService.ts',                 // -> 22-03
  'api/controllers/folderController.ts',                // -> 22-03
  'services/demo/demoWidgetService.ts',                 // -> 22-03
];

/** Every .ts/.tsx file under src/, as a POSIX path relative to src/. */
function collectSourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectSourceFiles(absolute));
    } else if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
      found.push(path.relative(SRC_ROOT, absolute).split(path.sep).join('/'));
    }
  }
  return found;
}

const filesWithTemplate = collectSourceFiles(SRC_ROOT).filter((relativePath) =>
  TEMPLATE.test(fs.readFileSync(path.join(SRC_ROOT, relativePath), 'utf8')),
);

const REMEDY =
  'Build collection names with collectionName()/collectionNamePrefix()/collectionNameForWidget() ' +
  'from src/services/context/knowledgeContextResolver.ts (D-03).';

describe('KC-05 guardrail: the cc- collection-name template lives in exactly one module (D-03)', () => {
  it('only the resolver and pending-conversion files contain the cc- template', () => {
    const offenders = filesWithTemplate
      .filter((f) => !PENDING_CONVERSION.includes(f))
      .sort();

    // The remedy rides along in the assertion so a failing build names the offending
    // file(s) AND says what to do about them.
    expect({ filesWithCcTemplate: offenders, remedy: REMEDY }).toEqual({
      filesWithCcTemplate: [RESOLVER],
      remedy: REMEDY,
    });
  });

  it('the resolver itself still owns the template', () => {
    // Guards against someone deleting the template and silently breaking naming.
    expect(filesWithTemplate).toContain(RESOLVER);
  });

  it('the pending-conversion allowlist is stale-free (it may only ever shrink)', () => {
    const converted = PENDING_CONVERSION.filter((f) => !filesWithTemplate.includes(f)).sort();

    expect(converted).toEqual([]);
  });
});
