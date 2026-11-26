// True when the `moov` box appears before `mdat` in the top-level boxes of the
// probed bytes (a "faststart" MP4 that can play while still downloading).
export function isFastStartMp4(data: Buffer): boolean {
  if (!data || data.length < 8) return false;
  let offset = 0;
  while (offset + 8 <= data.length) {
    let size = data.readUInt32BE(offset);
    const type = data.toString("ascii", offset + 4, offset + 8);
    if (size === 1) {
      if (offset + 16 > data.length) return false;
      size = Number(data.readBigUInt64BE(offset + 8));
      if (size < 16) return false;
    } else if (size < 8) {
      return false;
    }
    if (type === "moov") return true;
    if (type === "mdat") return false;
    offset += size;
  }
  return false;
}
