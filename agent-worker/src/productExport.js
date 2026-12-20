
export function productExportFileNames(files) {
  const used = new Set();
  return (Array.isArray(files) ? files : []).map((file, index) => {
    const base = String(file?.name || "").toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "deliverable";
    let candidate = base;
    let collision = 1;
    while (used.has(candidate)) {
      candidate = `${index + 1}_${collision}_${base}`;
      collision++;
    }
    used.add(candidate);
    return candidate;
  });
}
const decoder = new TextDecoder("utf-8", { fatal: true });
function readU16(bytes, offset) { return bytes[offset] | (bytes[offset + 1] << 8); }
function readU32(bytes, offset) { return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0; }
function updateCrc32(crc, bytes) {
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return crc >>> 0;
}
function crc32(bytes) {
  return (updateCrc32(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}
async function verifyMemberPayload(bytes, offset, compressedSize, uncompressedSize, expectedCrc, method) {
  const payload = bytes.subarray(offset, offset + compressedSize);
  if (method === 0) {
    if (compressedSize !== uncompressedSize || crc32(payload) !== expectedCrc) {
      throw new Error("PRODUCT_EXPORT_ZIP_CRC_MISMATCH");
    }
    return;
  }
  let stream;
  try {
    stream = new Blob([payload]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  } catch {
    throw new Error("PRODUCT_EXPORT_ZIP_DECOMPRESSION_UNAVAILABLE");
  }
  const reader = stream.getReader();
  let crc = 0xffffffff, expanded = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      expanded += value.byteLength;
      if (expanded > uncompressedSize || expanded > 50 * 1024 * 1024) {
        await reader.cancel().catch(() => {});
        throw new Error("PRODUCT_EXPORT_ZIP_EXPANSION_MISMATCH");
      }
      crc = updateCrc32(crc, value);
    }
  } catch (error) {
    if (error?.message?.startsWith("PRODUCT_EXPORT_")) throw error;
    throw new Error("PRODUCT_EXPORT_ZIP_DEFLATE_INVALID");
  } finally {
    reader.releaseLock();
  }
  if (expanded !== uncompressedSize || ((crc ^ 0xffffffff) >>> 0) !== expectedCrc) {
    throw new Error("PRODUCT_EXPORT_ZIP_CRC_MISMATCH");
  }
}
export async function inspectProductZip(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 300 || bytes.byteLength > 50 * 1024 * 1024) throw new Error("PRODUCT_EXPORT_SIZE_INVALID");
  const minimum = Math.max(0, bytes.length - 65557);
  let endOffset = -1;
  for (let offset = bytes.length - 22; offset >= minimum; offset--) {
    if (readU32(bytes, offset) === 0x06054b50) { endOffset = offset; break; }
  }
  if (endOffset < 0) throw new Error("PRODUCT_EXPORT_ZIP_DIRECTORY_MISSING");
  const disk = readU16(bytes, endOffset + 4);
  const centralDisk = readU16(bytes, endOffset + 6);
  const diskEntries = readU16(bytes, endOffset + 8);
  const entryCount = readU16(bytes, endOffset + 10);
  const centralSize = readU32(bytes, endOffset + 12);
  const centralOffset = readU32(bytes, endOffset + 16);
  const commentLength = readU16(bytes, endOffset + 20);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== entryCount || entryCount === 0xffff ||
      centralSize === 0xffffffff || centralOffset === 0xffffffff ||
      endOffset + 22 + commentLength !== bytes.length || centralOffset + centralSize !== endOffset) {
    throw new Error("PRODUCT_EXPORT_ZIP_LAYOUT_INVALID");
  }
  const names = [];
  const unique = new Set();
  let cursor = centralOffset;
  let expandedBytes = 0;
  const localRanges = [];
  const localOffsets = new Set();
  let hasReadme = false, hasCover = false, productFileCount = 0;
  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > endOffset || readU32(bytes, cursor) !== 0x02014b50) throw new Error("PRODUCT_EXPORT_ZIP_ENTRY_INVALID");
    const flags = readU16(bytes, cursor + 8), method = readU16(bytes, cursor + 10);
    const crc = readU32(bytes, cursor + 16);
    const compressedSize = readU32(bytes, cursor + 20), uncompressedSize = readU32(bytes, cursor + 24);
    const nameLength = readU16(bytes, cursor + 28), extraLength = readU16(bytes, cursor + 30);
    const entryCommentLength = readU16(bytes, cursor + 32), localOffset = readU32(bytes, cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + entryCommentLength;
    if (next > endOffset || nameLength === 0 || (flags & 1) !== 0 || (flags & ~0x080e) !== 0 ||
        ![0, 8].includes(method) || compressedSize === 0xffffffff ||
        uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error("PRODUCT_EXPORT_ZIP_ENTRY_UNSUPPORTED");
    }
    let name;
    try { name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength)); }
    catch { throw new Error("PRODUCT_EXPORT_ZIP_FILENAME_INVALID"); }
    const pathParts = name.split("/");
    const safeParts = name.endsWith("/") ? pathParts.slice(0, -1) : pathParts;
    if (name.startsWith("/") || name.includes("\\") || /^(?:[a-z]:|\\\\)/i.test(name) ||
        safeParts.some(part => !part || part === "." || part === "..") ||
        /[\u0000-\u001f\u007f]/.test(name) || unique.has(name)) {
      throw new Error("PRODUCT_EXPORT_ZIP_PATH_INVALID");
    }
    unique.add(name);
    if (uncompressedSize > 50 * 1024 * 1024 || expandedBytes + uncompressedSize > 50 * 1024 * 1024) {
      throw new Error("PRODUCT_EXPORT_EXPANDED_SIZE_INVALID");
    }
    expandedBytes += uncompressedSize;
    if (localOffset + 30 > centralOffset || localOffsets.has(localOffset) ||
        readU32(bytes, localOffset) !== 0x04034b50) throw new Error("PRODUCT_EXPORT_ZIP_LOCAL_HEADER_INVALID");
    localOffsets.add(localOffset);
    const localFlags = readU16(bytes, localOffset + 6), localMethod = readU16(bytes, localOffset + 8);
    const localCrc = readU32(bytes, localOffset + 14);
    const localCompressedSize = readU32(bytes, localOffset + 18), localUncompressedSize = readU32(bytes, localOffset + 22);
    const localNameLength = readU16(bytes, localOffset + 26), localExtraLength = readU16(bytes, localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    if (localNameLength !== nameLength || localFlags !== flags || localMethod !== method ||
        dataOffset + compressedSize > centralOffset) throw new Error("PRODUCT_EXPORT_ZIP_DATA_INVALID");
    if ((flags & 0x0008) === 0 &&
        (localCrc !== crc || localCompressedSize !== compressedSize || localUncompressedSize !== uncompressedSize)) {
      throw new Error("PRODUCT_EXPORT_ZIP_LOCAL_METADATA_MISMATCH");
    }
    let localName;
    try { localName = decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength)); }
    catch { throw new Error("PRODUCT_EXPORT_ZIP_FILENAME_INVALID"); }
    if (localName !== name) throw new Error("PRODUCT_EXPORT_ZIP_NAME_MISMATCH");
    const dataEnd = dataOffset + compressedSize;
    let memberEnd = dataEnd;
    if ((flags & 0x0008) !== 0) {
      // Streaming ZIP writers may place a data descriptor after the compressed bytes.
      // Accept the optional signature, but always require its CRC and sizes to match
      // the central directory; never let the descriptor run into the next header.
      if (dataEnd + 12 > centralOffset) throw new Error("PRODUCT_EXPORT_ZIP_DESCRIPTOR_INVALID");
      const hasSignature = readU32(bytes, dataEnd) === 0x08074b50;
      const descriptorOffset = dataEnd + (hasSignature ? 4 : 0);
      if (descriptorOffset + 12 > centralOffset ||
          readU32(bytes, descriptorOffset) !== crc ||
          readU32(bytes, descriptorOffset + 4) !== compressedSize ||
          readU32(bytes, descriptorOffset + 8) !== uncompressedSize) {
        throw new Error("PRODUCT_EXPORT_ZIP_DESCRIPTOR_INVALID");
      }
      memberEnd = descriptorOffset + 12;
    }
    localRanges.push([localOffset, memberEnd]);
    // Verify both stored and DEFLATE members against their declared expanded size and CRC.
    await verifyMemberPayload(bytes, dataOffset, compressedSize, uncompressedSize, crc, method);
    if (!name.endsWith("/")) {
      if (uncompressedSize <= 0) throw new Error("PRODUCT_EXPORT_EMPTY_FILE");
      if (name === "README.md") { hasReadme = true; if (uncompressedSize < 40) throw new Error("PRODUCT_EXPORT_README_INVALID"); }
      if (name === "product/cover.jpg") {
        hasCover = true;
        const cover = bytes.subarray(dataOffset, dataOffset + compressedSize);
        // Cover is stored uncompressed by the package builder; require JPEG SOI/EOI markers.
        if (method !== 0 || uncompressedSize < 1000 || cover[0] !== 0xff || cover[1] !== 0xd8 ||
            cover[cover.length - 2] !== 0xff || cover[cover.length - 1] !== 0xd9) {
          throw new Error("PRODUCT_EXPORT_COVER_INVALID");
        }
      }
      if (name.startsWith("product/") && name !== "product/cover.jpg") productFileCount++;
      names.push(name);
    }
    cursor = next;
  }
  localRanges.sort((a, b) => a[0] - b[0]);
  for (let index = 1; index < localRanges.length; index++) {
    if (localRanges[index][0] < localRanges[index - 1][1]) {
      throw new Error("PRODUCT_EXPORT_ZIP_MEMBER_OVERLAP");
    }
  }
  if (cursor !== endOffset || !hasReadme || !hasCover || productFileCount < 2) throw new Error("PRODUCT_EXPORT_PACKAGE_INCOMPLETE");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return {
    sha256: Array.from(digest, value => value.toString(16).padStart(2, "0")).join(""),
    bytes: bytes.byteLength, entries: names
  };
}
