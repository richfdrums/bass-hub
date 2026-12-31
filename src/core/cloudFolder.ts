// The seam for the app's iCloud folder, the same on both devices. Each device
// writes its own database copy there and reads the other's. Nothing in
// src/core/ talks to iCloud directly: the Mac implements this in
// src/main/platform/icloudFolder.ts and the iPad in
// src/ios/platform/icloudFolder.ts (over ICloudPlugin.swift).
//
// Paths are relative to the folder, with "/" separators, e.g. "devices/ipad.db".
// Files move by local path, not as bytes: a database copy is about 1.5 MB.

export interface CloudFile {
  path: string;
  /** Bytes; null when iCloud hasn't said yet. */
  size: number | null;
  /** Milliseconds since the epoch; null when unknown. */
  modified: number | null;
  /** False while the file is only a placeholder that iCloud hasn't downloaded. */
  downloaded: boolean;
}

export type CloudStatus =
  | { available: true; path: string }
  | { available: false; reason: string };

export interface CloudFolder {
  /** Whether iCloud Drive can be used right now. */
  status(): Promise<CloudStatus>;
  /** Files directly inside `dir` ("" for the top), placeholders included. */
  list(dir?: string): Promise<CloudFile[]>;
  /** Asks iCloud for the file and resolves once it is on this device. */
  download(path: string): Promise<void>;
  /** Downloads if needed, then copies the file to a temp file and returns its local path. */
  fetch(path: string): Promise<string>;
  /** Replaces or creates the file from a local file, atomically. */
  put(path: string, source: string): Promise<void>;
  remove(path: string): Promise<void>;
  /**
   * Calls `listener` with the folder's whole file list when iCloud reports a
   * change, and once after the first scan. Returns a function that stops it.
   */
  watch(listener: (files: CloudFile[]) => void): Promise<() => void>;
}
