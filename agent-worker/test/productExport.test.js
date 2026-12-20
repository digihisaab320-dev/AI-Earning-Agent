import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { inspectProductZip, productExportFileNames } from "../src/productExport.js";

function makeZip(entries) {
  const crc32 = data => {
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const local = [], central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const filename = Buffer.from(name), crc = crc32(data), header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, data);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(filename.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, filename);
    offset += header.length + filename.length + data.length;
  }
  const directoryBytes = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directoryBytes, end]);
}

const coverBytes = () => { const bytes = Buffer.alloc(1200, 1); bytes[0] = 0xff; bytes[1] = 0xd8; bytes[1198] = 0xff; bytes[1199] = 0xd9; return bytes; };

const validEntries = () => [
  ["product/cover.jpg", coverBytes()],
  ["product/guide.txt", Buffer.from("A useful product guide with real content.")],
  ["product/planner.txt", Buffer.from("A useful product planner with real content.")],
  ["README.md", Buffer.from("# Product\n\nInstructions and listing details for the customer.\n")]
];

test("Worker inspects actual ZIP bytes, matches required package files and calculates SHA-256", async () => {
  const zip = makeZip(validEntries());
  const result = await inspectProductZip(zip);
  assert.equal(result.entries.length, 4);
  assert.deepEqual(result.entries, ["product/cover.jpg", "product/guide.txt", "product/planner.txt", "README.md"]);
  assert.equal(result.bytes, zip.length);
  assert.equal(result.sha256, createHash("sha256").update(zip).digest("hex"));
});

test("Worker rejects incomplete, unsafe and malformed ZIP packages", async () => {
  const incomplete = makeZip([
    ["product/cover.jpg", coverBytes()],
    ["product/guide.txt", Buffer.from("A useful product guide with real content.")],
    ["README.md", Buffer.from("# Product\n\nInstructions and listing details for the customer.\n")]
  ]);
  await assert.rejects(() => inspectProductZip(incomplete), /PRODUCT_EXPORT_PACKAGE_INCOMPLETE/);
  const unsafe = makeZip([
    ["product/cover.jpg", coverBytes()],
    ["product/..\\escape.txt", Buffer.from("unsafe path")],
    ["product/planner.txt", Buffer.from("A useful product planner with real content.")],
    ["README.md", Buffer.from("# Product\n\nInstructions and listing details for the customer.\n")]
  ]);
  await assert.rejects(() => inspectProductZip(unsafe), /PRODUCT_EXPORT_ZIP_PATH_INVALID/);
  await assert.rejects(() => inspectProductZip(Buffer.alloc(300)), /PRODUCT_EXPORT_ZIP_DIRECTORY_MISSING/);
});

test("Worker rejects local ZIP headers that disagree with the central directory", async () => {
  const zip = makeZip(validEntries());
  zip.writeUInt32LE(0x12345678, 14);
  await assert.rejects(() => inspectProductZip(zip), /PRODUCT_EXPORT_ZIP_LOCAL_METADATA_MISMATCH/);
});

test("Worker rejects oversized expanded product archives", async () => {
  const zip = makeZip(validEntries());
  const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  const expandedSize = 50 * 1024 * 1024 + 1;
  zip.writeUInt32LE(expandedSize, 24);
  zip.writeUInt32LE(expandedSize, central + 24);
  await assert.rejects(() => inspectProductZip(zip), /PRODUCT_EXPORT_EXPANDED_SIZE_INVALID/);
});

test("Worker rejects stored ZIP payloads whose bytes no longer match their CRC", async () => {
  const zip = makeZip(validEntries());
  const marker = Buffer.from("A useful product guide with real content.");
  const offset = zip.indexOf(marker);
  assert.notEqual(offset, -1);
  zip[offset + 4] ^= 0x01;
  await assert.rejects(() => inspectProductZip(zip), /PRODUCT_EXPORT_ZIP_CRC_MISMATCH/);
});


function makeDeflatedZip(entries, withDescriptor = false) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, raw] of entries) {
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    const useDeflate = name !== "product/cover.jpg";
    const compressed = useDeflate ? deflateRawSync(data) : data;
    const method = useDeflate ? 8 : 0;
    const filename = Buffer.from(name), crc = (() => {
      let value = 0xffffffff;
      for (const byte of data) {
        value ^= byte;
        for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
      }
      return (value ^ 0xffffffff) >>> 0;
    })();
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(withDescriptor ? 8 : 0, 6);
    header.writeUInt16LE(method, 8);
    if (!withDescriptor) {
      header.writeUInt32LE(crc, 14);
      header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(data.length, 22);
    }
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, compressed);
    if (withDescriptor) {
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(compressed.length, 8);
      descriptor.writeUInt32LE(data.length, 12);
      local.push(descriptor);
    }
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(withDescriptor ? 8 : 0, 8);
    directory.writeUInt16LE(method, 10);
    directory.writeUInt32LE(crc, 16); directory.writeUInt32LE(compressed.length, 20);
    directory.writeUInt32LE(data.length, 24); directory.writeUInt16LE(filename.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, filename);
    offset += header.length + filename.length + compressed.length + (withDescriptor ? 16 : 0);
  }
  const directoryBytes = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directoryBytes, end]);
}

test("Worker verifies DEFLATE member expansion size and CRC", async () => {
  const entries = validEntries();
  const zip = makeDeflatedZip(entries);
  const result = await inspectProductZip(zip);
  assert.equal(result.entries.length, 4);
  const marker = Buffer.from("A useful product guide with real content.");
  const offset = zip.indexOf(deflateRawSync(marker));
  assert.notEqual(offset, -1);
  zip[offset + 1] ^= 0x20;
  await assert.rejects(() => inspectProductZip(zip), /PRODUCT_EXPORT_ZIP_DEFLATE_INVALID|PRODUCT_EXPORT_ZIP_CRC_MISMATCH/);
});


test("Worker accepts matching ZIP data descriptors and rejects tampered descriptors", async () => {
  const zip = makeDeflatedZip(validEntries(), true);
  const result = await inspectProductZip(zip);
  assert.equal(result.entries.length, 4);
  const damaged = makeDeflatedZip(validEntries(), true);
  const firstCompressed = deflateRawSync(validEntries()[1][1]);
  const descriptor = damaged.indexOf(firstCompressed) + firstCompressed.length;
  damaged.writeUInt32LE(0, descriptor + 4);
  await assert.rejects(() => inspectProductZip(damaged), /PRODUCT_EXPORT_ZIP_DESCRIPTOR_INVALID/);
});


test("Worker rejects unsafe normalized paths and non-JPEG cover payloads", async () => {
  const badPath = makeZip([
    ["product/cover.jpg", coverBytes()],
    ["product//nested.txt", Buffer.from("unsafe normalized path")],
    ["product/planner.txt", Buffer.from("A useful product planner with real content.")],
    ["README.md", Buffer.from("# Product\n\nInstructions and listing details for the customer.\n")]
  ]);
  await assert.rejects(() => inspectProductZip(badPath), /PRODUCT_EXPORT_ZIP_PATH_INVALID/);
  const badCoverEntries = validEntries();
  badCoverEntries[0][1] = Buffer.alloc(1200, 1);
  await assert.rejects(() => inspectProductZip(makeZip(badCoverEntries)), /PRODUCT_EXPORT_COVER_INVALID/);
});


test("product export filenames remain unique after sanitization and collision suffixes", () => {
  assert.deepEqual(productExportFileNames([
    { name: "my file.md" },
    { name: "my@file.md" },
    { name: "2_1_my_file.md" },
    { name: "my file.md" }
  ]), [
    "my_file.md",
    "2_1_my_file.md",
    "3_1_2_1_my_file.md",
    "4_1_my_file.md"
  ]);
});
