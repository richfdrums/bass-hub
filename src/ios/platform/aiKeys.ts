// API keys on the iPad, in its Keychain (KeychainPlugin.swift). Never in the
// database: snapshots would carry them to other devices.

import { AiError, type AiKeyStore } from '../../core/ai/client';
import { Keychain } from './plugins';

const refused = (err: unknown) => new AiError(err instanceof Error ? err.message : String(err));

export const keychainAiKeys: AiKeyStore = {
  async get(provider) {
    try {
      return (await Keychain.get({ account: provider })).value;
    } catch (err) {
      throw refused(err);
    }
  },
  async set(provider, key) {
    try {
      await Keychain.set({ account: provider, value: key });
    } catch (err) {
      throw refused(err);
    }
  },
  async remove(provider) {
    try {
      await Keychain.remove({ account: provider });
    } catch (err) {
      throw refused(err);
    }
  },
};
