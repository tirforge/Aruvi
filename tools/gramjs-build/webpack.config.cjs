// Bundle config follows gabrielmaialva33/ssg (browser GramJS session
// generator): webpack + NodePolyfillPlugin + ProvidePlugin for
// Buffer/process. crypto.createHash etc. come from crypto-browserify.
const path = require("path");
const webpack = require("webpack");
const NodePolyfillPlugin = require("node-polyfill-webpack-plugin");

module.exports = {
  entry: "./entry.js",
  target: "web",
  experiments: { outputModule: true },
  output: {
    filename: "gramjs.bundle.mjs",
    path: path.resolve(__dirname, "dist"),
    library: { type: "module" },
    clean: true,
  },
  resolve: {
    extensions: [".js"],
    fallback: {
      fs: false,
      path: require.resolve("path-browserify"),
      net: false,
      tls: false,
      child_process: false,
      crypto: require.resolve("crypto-browserify"),
      stream: require.resolve("stream-browserify"),
      buffer: require.resolve("buffer/"),
      os: require.resolve("os-browserify/browser"),
      util: require.resolve("util/"),
      assert: false,
      constants: false,
    },
  },
  plugins: [
    new webpack.ProvidePlugin({
      Buffer: ["buffer", "Buffer"],
      process: "process/browser",
    }),
    new webpack.DefinePlugin({
      global: "window",
    }),
    new NodePolyfillPlugin(),
  ],
  mode: "production",
  devtool: false,
  optimization: { minimize: true },
};
