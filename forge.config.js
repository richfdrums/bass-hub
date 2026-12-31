const { FusesPlugin } = require('@electron-forge/plugin-fuses');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');

// Signing is optional. Without BASSHUB_SIGN_IDENTITY the app stays ad hoc
// signed, builds anywhere, and works, but macOS refuses it access to the iCloud
// folder (~/Library/Mobile Documents). `npm run package:signed` sets the
// variable from this Mac's code-signing identity; nothing personal is stored here.
// Apple's timestamp server is skipped: it is asked once per file, which takes
// minutes, and only notarized apps need it.
const signIdentity = process.env.BASSHUB_SIGN_IDENTITY;

module.exports = {
  packagerConfig: {
    asar: true,
    icon: './src/assets/icon',
    ...(signIdentity ? { osxSign: { identity: signIdentity, optionsForFile: () => ({ timestamp: 'none' }) } } : {}),
    // Was Electron's default (com.electron.bass-hub), which macOS uses to
    // find the app that owns the bass-hub:// links and other Bass Hub data.
    appBundleId: 'com.richfredericks.basshub',
    protocols: [{ name: 'Bass Hub link', schemes: ['bass-hub'] }],
  },
  rebuildConfig: {},
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      config: {},
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin'],
    },
    {
      name: '@electron-forge/maker-deb',
      config: {},
    },
    {
      name: '@electron-forge/maker-rpm',
      config: {},
    },
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-vite',
      config: {
        build: [
          {
            entry: 'src/main.js',
            config: 'vite.main.config.mjs',
            target: 'main',
          },
          {
            entry: 'src/preload.ts',
            config: 'vite.preload.config.mjs',
            target: 'preload',
          },
        ],
        renderer: [
          {
            name: 'main_window',
            config: 'vite.renderer.config.mjs',
          },
        ],
      },
    },
    {
      name: '@electron-forge/plugin-auto-unpack-natives',
      config: {},
    },
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};
