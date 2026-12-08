const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  resolver: {
    // Native build output (android/build, .cxx, .gradle) changes while Gradle runs and
    // crashes Metro's file watcher; it never contains JavaScript the app needs.
    blockList: [/[\\/]android[\\/](app[\\/])?(build|\.cxx|\.gradle)[\\/].*/],
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
