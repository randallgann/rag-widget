const path = require('path');
const webpack = require('webpack');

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
    // Define NODE_ENV for client-side code based on runtime environment
    // Since we build in production mode, we need to check the actual NODE_ENV
    new webpack.DefinePlugin({
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'development'),
    }),
  ],
  devtool: mode === 'production' ? 'source-map' : 'eval-source-map',
};