module.exports = {
  preset: '@react-native/jest-preset',
  setupFiles: ['<rootDir>/jest.setup.js'],
  // Server tests run in plain Node (no React Native transforms needed).
  testPathIgnorePatterns: ['/node_modules/'],
};
