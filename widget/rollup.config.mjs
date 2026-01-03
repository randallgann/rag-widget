import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import postcss from 'rollup-plugin-postcss';
import terser from '@rollup/plugin-terser';

const packageJson = {
  main: 'dist/index.js',
  module: 'dist/index.esm.js'
};

export default [
  // ESM and CJS builds for npm package
  {
    input: 'src/index.ts',
    output: [
      {
        file: packageJson.main,
        format: 'cjs',
        sourcemap: true,
        exports: 'named'
      },
      {
        file: packageJson.module,
        format: 'esm',
        sourcemap: true
      }
    ],
    plugins: [
      resolve(),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        declaration: true,
        declarationDir: 'dist'
      }),
      postcss({
        extract: 'styles.css',
        minimize: true
      })
    ],
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime']
  },
  // UMD build for CDN/script tag usage
  {
    input: 'src/index.ts',
    output: {
      file: 'dist/index.umd.js',
      format: 'umd',
      name: 'RAGChatWidget',
      sourcemap: true,
      globals: {
        react: 'React',
        'react-dom': 'ReactDOM',
        'react/jsx-runtime': 'React',
        'react/jsx-dev-runtime': 'React'
      }
    },
    plugins: [
      resolve(),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        declaration: false
      }),
      postcss({
        inject: true, // Inject CSS into JS for UMD
        minimize: true
      }),
      terser()
    ],
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime']
  }
];
