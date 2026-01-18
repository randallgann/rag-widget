import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import postcss from 'rollup-plugin-postcss';
import terser from '@rollup/plugin-terser';

export default [
  // ESM build
  {
    input: 'src/index.ts',
    output: {
      file: 'dist/index.esm.js',
      format: 'esm',
      sourcemap: true
    },
    plugins: [
      resolve(),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        declaration: true,
        declarationDir: 'dist'
      }),
      postcss({
        inject: false,
        extract: 'styles.css',
        minimize: true
      })
    ]
  },
  // UMD build for script tag usage (primary distribution)
  {
    input: 'src/index.ts',
    output: {
      file: 'dist/rag-widget.umd.js',
      format: 'umd',
      name: 'RAGChatWidget',
      sourcemap: true,
      exports: 'named'
    },
    plugins: [
      resolve(),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json'
      }),
      postcss({
        inject: true, // Inject CSS into JS for single-file distribution
        minimize: true
      }),
      terser()
    ]
  }
];
