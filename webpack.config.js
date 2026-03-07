const path = require('path');
const webpack = require('webpack');
const TerserPlugin = require('terser-webpack-plugin');

// Default to production mode for all builds
// This ensures CSP compatibility and smaller bundles
// For local development with webpack --watch, NODE_ENV will be undefined and use production
// Debug components will still show based on runtime NODE_ENV in the browser
const mode = 'production';

module.exports = {
  mode: mode,
  entry: './src/views/index.tsx',
  output: {
    path: path.resolve(__dirname, 'public/js'),
    filename: 'bundle.js',
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.jsx'],
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        use: 'ts-loader',
        exclude: /node_modules/,
      },
      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader', 'postcss-loader'],
      },
    ],
  },
  plugins: [
    // Removed DefinePlugin - using config API for environment detection
  ],
  devtool: mode === 'production' ? 'source-map' : 'eval-source-map',
  optimization: {
    minimizer: [
      new TerserPlugin({
        terserOptions: {
          compress: {
            drop_console: false,
            // Strip direct console.log calls from the bundle. The logger
            // uses a private _log alias that survives this transform.
            pure_funcs: ['console.log'],
          },
        },
      }),
    ],
  },
};