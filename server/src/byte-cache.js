// FIFO by both entry count and payload bytes. A large answer is still served, but can't displace
// everything else for a value that won't fit. Callers measure the bytes they already read or send.
export class ByteCache {
  constructor(maxBytes, maxEntries = 200) {
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
    this.entries = new Map();
    this.bytes = 0;
  }

  get(key) {
    return this.entries.get(key)?.value;
  }

  keys() {
    return this.entries.keys();
  }

  set(key, value, bytes) {
    this.delete(key);
    if (bytes > this.maxBytes) return;
    this.entries.set(key, { value, bytes });
    this.bytes += bytes;
    while (this.bytes > this.maxBytes || this.entries.size > this.maxEntries) this.delete(this.entries.keys().next().value);
  }

  delete(key) {
    const entry = this.entries.get(key);
    if (entry) this.bytes -= entry.bytes;
    this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }
}
