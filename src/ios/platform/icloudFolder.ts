// iPad implementation of CloudFolder over ICloudPlugin.swift.

import type { PluginListenerHandle } from '@capacitor/core';
import type { CloudFile, CloudFolder, CloudStatus } from '../../core/cloudFolder';
import { ICloud } from './plugins';

export const icloudFolder: CloudFolder = {
  status: () => ICloud.status() as Promise<CloudStatus>,
  async list(dir = '') {
    return (await ICloud.list({ dir })).files;
  },
  async download(path) {
    await ICloud.download({ path });
  },
  async fetch(path) {
    return (await ICloud.fetch({ path })).path;
  },
  async put(path, source) {
    await ICloud.put({ path, source });
  },
  async remove(path) {
    await ICloud.remove({ path });
  },
  async watch(listener) {
    const handle: PluginListenerHandle = await ICloud.addListener('changed', (event: { files: CloudFile[] }) =>
      listener(event.files),
    );
    await ICloud.startWatching();
    return () => {
      void handle.remove();
      void ICloud.stopWatching();
    };
  },
};
