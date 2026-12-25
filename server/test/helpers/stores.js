// The stores the store-level tests run on: the file store, or a host's own in its place. GLITCHLESS_TEST_STORES names
// a module whose default export maps a name to make(options), so another store runs the same tests (SPEC §7):
//   GLITCHLESS_TEST_STORES=./my-stores.js npm test -w glitchless-server
// make(options) gives a fresh, empty store; options are the FileStore's ({ legacyProject }). It returns
//   store         the store
//   settle()      optional: waits until what was written can be read, for a store that writes in the background
//   close()       optional: frees what the store holds
//   blobs(kind)   optional: the stored files of a kind ('reports'), to check that a delete removed them
//   clears        false for a store that can't clear a game's data (DELETE /v1/data)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FileStore } from '../../src/stores/file.js';
import { tempDir } from '../../../scripts/temp-dir.mjs';

export function fileStore(options = {}) {
  const store = new FileStore(tempDir('store'), options);
  const blobs = (kind) => (fs.existsSync(path.join(store.dir, kind)) ? fs.readdirSync(path.join(store.dir, kind)) : []);
  const close = () => fs.rmSync(store.dir, { recursive: true, force: true });
  return { store, blobs, close };
}

const { GLITCHLESS_TEST_STORES: named } = process.env;
export const STORES = named ? (await import(pathToFileURL(path.resolve(named)).href)).default : { file: fileStore };
