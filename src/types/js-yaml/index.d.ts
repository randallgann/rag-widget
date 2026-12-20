// js-yaml 4 ships no types and @types/js-yaml is not installed. A typeRoots package (tsconfig "typeRoots" lists
// ./src/types), so ts-jest and tsc both see it. The talks scripts use only load() (scripts/talks/seeds.ts).
declare module 'js-yaml' {
  export function load(text: string, options?: { filename?: string }): unknown;
}
