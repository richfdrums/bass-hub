// API keys on the Mac, in the login Keychain. Never in the database: snapshots
// would carry them to other devices.
//
// This goes through Apple's `security` tool instead of Electron's safeStorage,
// because macOS ties a Keychain item to the program that made it. Bass Hub's
// signature changes with every build, so a key saved with safeStorage can't be
// read, or even replaced, after the next `npm run package`.

import { execFile } from 'node:child_process';
import { AiError, type AiKeyStore } from '../../core/ai/client';

const TOOL = '/usr/bin/security';
/** What `security` exits with when there is no such item. */
const NOT_FOUND = 44;

/** Resolves with the exit code instead of rejecting: "not found" is a normal answer here. */
function security(args: string[], input?: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = execFile(TOOL, args, (err, stdout) => {
      resolve({ code: !err ? 0 : typeof err.code === 'number' ? err.code : 1, output: stdout });
    });
    child.stdin?.end(input);
  });
}

export function keychainAiKeys(service: string): AiKeyStore {
  const store: AiKeyStore = {
    async get(provider) {
      const { code, output } = await security(['find-generic-password', '-s', service, '-a', provider, '-w']);
      if (code === NOT_FOUND) return null;
      if (code !== 0) throw new AiError("Couldn't read the saved key from your Mac's Keychain.");
      return output.trim();
    },

    async set(provider, key) {
      // Sent as input, because other programs can see a command's arguments.
      const hex = Buffer.from(key).toString('hex');
      await security(['-i'], `add-generic-password -U -s "${service}" -a ${provider} -X ${hex}\n`);
      // `security -i` doesn't report failures, so check that it was stored.
      if ((await store.get(provider)) !== key) {
        throw new AiError("Couldn't save the key to your Mac's Keychain.");
      }
    },

    async remove(provider) {
      const { code } = await security(['delete-generic-password', '-s', service, '-a', provider]);
      if (code !== 0 && code !== NOT_FOUND) {
        throw new AiError("Couldn't remove the key from your Mac's Keychain.");
      }
    },
  };
  return store;
}
