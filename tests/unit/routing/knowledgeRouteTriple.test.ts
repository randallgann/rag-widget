import { describe, it, expect } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';

/**
 * THE ROUTING TRIPLE (KC-23).
 *
 * `/knowledge` must be registered in THREE places. Missing any one of them fails **silently**:
 *
 *   - App.tsx only        -> direct browser load falls through Express
 *   - app.ts only         -> React Router never mounts the page
 *   - ingress leg missing -> the request is served by the `frontend` service on :3003 and the user
 *                            gets the MARKETING LANDING PAGE. HTTP 200. No error. No 404. No clue.
 *
 * And for the ingress leg, PRESENCE IS NOT ENOUGH: a `/knowledge` entry placed *after* the `/`
 * catch-all is matched by the catch-all first and is runtime-identical to absence. So this file
 * asserts ORDER, not merely presence.
 *
 * Two ways an ordering check like this dies, both guarded against below:
 *
 *   1. It matches a COMMENT. Every file is comment-stripped before matching (T-25-16).
 *   2. It passes VACUOUSLY. A regex that finds nothing yields -1, and `-1 < anything` is true — so a
 *      naive `<` comparison "passes" for a file containing NEITHER entry. Both offsets are guarded
 *      with `> -1` before any comparison (T-25-30).
 *
 * This test reads real files from disk. It runs no commands and touches no cluster.
 */

const ROOT = path.resolve(__dirname, '../../../');

const APP_TSX = path.join(ROOT, 'src/views/App.tsx');
const APP_TS = path.join(ROOT, 'src/app.ts');
const INGRESS = path.join(ROOT, 'kubernetes/ingress.yml');
const LAYOUT = path.join(ROOT, 'src/components/DashboardLayout.tsx');

/**
 * Blank out comment lines, preserving line count so line indices still map to the real file.
 * Handles line comments, YAML hashes, HTML comments, block comments and JSX block comments.
 * A comment mentioning `/knowledge` must never be able to satisfy a leg.
 */
function stripComments(src: string): string {
  return src
    .split('\n')
    .map((line) => {
      const t = line.trim();
      if (
        t.startsWith('//') ||
        t.startsWith('#') ||
        t.startsWith('*') ||
        t.startsWith('/*') ||
        t.startsWith('{/*') ||
        t.startsWith('<!--')
      ) {
        return '';
      }
      return line;
    })
    .join('\n');
}

function readStripped(file: string): string {
  expect(fs.existsSync(file)).toBe(true);
  return stripComments(fs.readFileSync(file, 'utf8'));
}

describe('The /knowledge routing triple (KC-23)', () => {
  describe('the comment-stripper itself works (a gate on the gate)', () => {
    it('blanks a comment that mentions /knowledge, so prose can never satisfy a leg', () => {
      const src = ['// - path: /knowledge', '  # - path: /knowledge', '{/* path="/knowledge" */}'].join('\n');
      expect(stripComments(src).trim()).toBe('');
    });

    it('preserves real code lines and the line count', () => {
      const src = '- path: /knowledge\n# a comment\n  pathType: Prefix';
      const out = stripComments(src);
      expect(out.split('\n')).toHaveLength(3);
      expect(out).toContain('- path: /knowledge');
      expect(out).not.toContain('a comment');
    });
  });

  describe('Leg 1 — src/views/App.tsx (React Router)', () => {
    it('registers a Route for path="/knowledge"', () => {
      const src = readStripped(APP_TSX);
      expect(src).toMatch(/path="\/knowledge"/);
    });

    it('lazy-loads the page via import(\'./knowledge\')', () => {
      const src = readStripped(APP_TSX);
      expect(src).toMatch(/import\(['"]\.\/knowledge['"]\)/);
    });

    it('passes authenticatedFetch and user to the page (the CLAUDE.md lazy-loaded auth pattern)', () => {
      const src = readStripped(APP_TSX);
      const start = src.indexOf('path="/knowledge"');
      expect(start).toBeGreaterThan(-1);

      // Slice to the NEXT <Route, so the window is exactly this Route's element and the
      // assertion cannot be satisfied by a neighbouring route's props.
      const nextRoute = src.indexOf('<Route', start);
      const block = nextRoute > -1 ? src.slice(start, nextRoute) : src.slice(start);

      expect(block).toContain('authenticatedFetch={authenticatedFetch}');
      expect(block).toContain('user={authState.user}');
    });

    it('places the Route BEFORE the authenticated catch-all — using lastIndexOf, because App.tsx has TWO path="*" routes (T-25-29)', () => {
      const src = readStripped(APP_TSX);

      // There really are two: one in the unauthenticated branch, one in the authenticated Switch.
      // indexOf would find the FIRST (unauthenticated) one, conclude the correctly-placed
      // /knowledge route comes "after" the catch-all, and FAIL AGAINST CORRECT CODE.
      const catchAlls = src.match(/path="\*"/g) || [];
      expect(catchAlls.length).toBeGreaterThanOrEqual(2);

      const knowledgeIdx = src.indexOf('path="/knowledge"');
      const catchAllIdx = src.lastIndexOf('path="*"');

      // Guard BOTH offsets before comparing: -1 < anything is true (T-25-30).
      expect(knowledgeIdx).toBeGreaterThan(-1);
      expect(catchAllIdx).toBeGreaterThan(-1);

      expect(knowledgeIdx).toBeLessThan(catchAllIdx);
    });
  });

  describe('Leg 2 — src/app.ts (Express SPA fallback)', () => {
    it("the SPA fallback array that sendFile's index.html contains '/knowledge'", () => {
      const src = readStripped(APP_TS);

      // Whole-file, multi-line match: grep is line-oriented and could not see this reliably.
      const m = src.match(/app\.get\(\s*\[([\s\S]*?)\][\s\S]{0,400}?sendFile\([\s\S]{0,120}?index\.html/);
      expect(m).not.toBeNull();

      const array = (m as RegExpMatchArray)[1];
      expect(array).toContain("'/knowledge'");
      expect(array).toContain("'/knowledge/*'");
    });
  });

  describe('Leg 3 — kubernetes/ingress.yml (the SILENT one)', () => {
    const knowledgeRe = /^\s*-\s*path:\s*\/knowledge\s*$/;
    const catchAllRe = /^\s*-\s*path:\s*\/\s*$/;

    it('contains a - path: /knowledge entry', () => {
      const lines = readStripped(INGRESS).split('\n');
      expect(lines.findIndex((l) => knowledgeRe.test(l))).toBeGreaterThan(-1);
    });

    it('routes /knowledge to api-service on port 3001 (not the landing page)', () => {
      const lines = readStripped(INGRESS).split('\n');
      const i = lines.findIndex((l) => knowledgeRe.test(l));
      expect(i).toBeGreaterThan(-1);

      const block = lines.slice(i, i + 8).join('\n');
      expect(block).toContain('name: api-service');
      expect(block).toContain('number: 3001');
    });

    it('ORDERING — the /knowledge entry appears BEFORE the / catch-all (presence in the wrong place == absence)', () => {
      const lines = readStripped(INGRESS).split('\n');

      const knowledgeLine = lines.findIndex((l) => knowledgeRe.test(l));
      // The catch-all "must be last" — take the final bare `- path: /`.
      const catchAllLine = lines.reduce((acc, l, idx) => (catchAllRe.test(l) ? idx : acc), -1);

      // BOTH guards, not one. A file containing NEITHER entry yields -1 and -1, and an
      // unguarded `-1 < -1`... is false here, but `-1 < 143` would pass vacuously for a file
      // that lost the /knowledge entry entirely. Guard both, symmetrically (T-25-30).
      expect(knowledgeLine).toBeGreaterThan(-1);
      expect(catchAllLine).toBeGreaterThan(-1);

      expect(knowledgeLine).toBeLessThan(catchAllLine);
    });

    it('sanity — the catch-all we compared against really is the landing page (frontend:3003)', () => {
      const lines = readStripped(INGRESS).split('\n');
      const catchAllLine = lines.reduce((acc, l, idx) => (catchAllRe.test(l) ? idx : acc), -1);
      expect(catchAllLine).toBeGreaterThan(-1);

      const block = lines.slice(catchAllLine, catchAllLine + 8).join('\n');
      expect(block).toContain('name: frontend');
      expect(block).toContain('number: 3003');
    });
  });

  describe('Nav — src/components/DashboardLayout.tsx', () => {
    it("navItems contains href: '/knowledge'", () => {
      const src = readStripped(LAYOUT);
      expect(src).toContain("href: '/knowledge'");
    });

    it('the Knowledge nav item is NOT adminOnly — every user has a knowledge estate', () => {
      const src = readStripped(LAYOUT);
      const line = src.split('\n').find((l) => l.includes("href: '/knowledge'"));
      expect(line).toBeDefined();
      expect(line).not.toMatch(/adminOnly/);
    });
  });
});
