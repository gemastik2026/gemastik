import { Buffer } from "node:buffer";
import yazl from "yazl";

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= requiredValue(data[i]);
    for (let j = 0; j < 8; j++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const combined = new Uint8Array(typeBytes.length + data.length);
  combined.set(typeBytes, 0);
  combined.set(data, typeBytes.length);
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, data.length);
  const crcVal = crc32(combined);
  const crcBytes = new Uint8Array(4);
  new DataView(crcBytes.buffer).setUint32(0, crcVal);
  const result = new Uint8Array(4 + combined.length + 4);
  result.set(len, 0);
  result.set(combined, 4);
  result.set(crcBytes, 4 + combined.length);
  return result;
}

export const pdfFixture: Uint8Array = (() => {
  const body = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>
endobj
xref
0 4
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
trailer
<< /Size 4 /Root 1 0 R >>
startxref
190
%%EOF
`;
  return new TextEncoder().encode(body);
})();

export const utf8Fixture: Uint8Array = new TextEncoder().encode(
  "Hello, world! This is a plain text file with valid UTF-8 content.",
);

export const markdownFixture: Uint8Array = new TextEncoder().encode(
  "# Test Document\n\nThis is a **markdown** file with `code` and [links](https://example.com).",
);

export const htmlFixture: Uint8Array = new TextEncoder().encode(
  "<!DOCTYPE html><html><head><title>Test</title></head><body><p>Hello</p></body></html>",
);

export const pngFixture: Uint8Array = (() => {
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = new Uint8Array(13);
  const dv = new DataView(ihdrData.buffer);
  dv.setUint32(0, 1);
  dv.setUint32(4, 1);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;
  const ihdr = pngChunk("IHDR", ihdrData);
  const iend = pngChunk("IEND", new Uint8Array(0));
  const result = new Uint8Array(signature.length + ihdr.length + iend.length);
  result.set(signature, 0);
  result.set(ihdr, signature.length);
  result.set(iend, signature.length + ihdr.length);
  return result;
})();

export const jpegFixture: Uint8Array = (() => {
  const parts: Uint8Array[] = [];
  parts.push(new Uint8Array([0xff, 0xd8]));

  const app0Data = new Uint8Array(16);
  app0Data.set(new TextEncoder().encode("JFIF\x00"), 0);
  app0Data[5] = 0x01;
  app0Data[6] = 0x01;
  app0Data[7] = 0x00;
  const app0Len = new Uint8Array(2);
  new DataView(app0Len.buffer).setUint16(0, app0Data.length + 2);
  const app0Marker = new Uint8Array([0xff, 0xe0]);
  const app0Chunk = new Uint8Array(app0Marker.length + app0Len.length + app0Data.length);
  app0Chunk.set(app0Marker, 0);
  app0Chunk.set(app0Len, app0Marker.length);
  app0Chunk.set(app0Data, app0Marker.length + app0Len.length);
  parts.push(app0Chunk);

  const sofData = new Uint8Array(11);
  sofData[0] = 8;
  new DataView(sofData.buffer).setUint16(1, 1);
  new DataView(sofData.buffer).setUint16(3, 1);
  sofData[5] = 3;
  sofData[6] = 0x01;
  sofData[7] = 0x11;
  sofData[8] = 0x00;
  sofData[9] = 0x02;
  sofData[10] = 0x11;
  const sofLen = new Uint8Array(2);
  new DataView(sofLen.buffer).setUint16(0, sofData.length + 2);
  const sofMarker = new Uint8Array([0xff, 0xc0]);
  const sofChunk = new Uint8Array(sofMarker.length + sofLen.length + sofData.length);
  sofChunk.set(sofMarker, 0);
  sofChunk.set(sofLen, sofMarker.length);
  sofChunk.set(sofData, sofMarker.length + sofLen.length);
  parts.push(sofChunk);

  const sosData = new Uint8Array(6);
  sosData[0] = 3;
  sosData[1] = 0x01;
  sosData[2] = 0x00;
  sosData[3] = 0x02;
  sosData[4] = 0x11;
  sosData[5] = 0x3f;
  const sosLen = new Uint8Array(2);
  new DataView(sosLen.buffer).setUint16(0, sosData.length + 2);
  const sosMarker = new Uint8Array([0xff, 0xda]);
  const sosChunk = new Uint8Array(sosMarker.length + sosLen.length + sosData.length);
  sosChunk.set(sosMarker, 0);
  sosChunk.set(sosLen, sosMarker.length);
  sosChunk.set(sosData, sosMarker.length + sosLen.length);
  parts.push(sosChunk);

  parts.push(new Uint8Array([0xff, 0xd9]));

  const total = parts.reduce((a, b) => a + b.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    result.set(p, offset);
    offset += p.length;
  }
  return result;
})();

export const webFixture: Uint8Array = (() => {
  const webpHeader = new Uint8Array(20);
  webpHeader.set(new TextEncoder().encode("RIFF"), 0);
  new DataView(webpHeader.buffer).setUint32(4, 12, true);
  webpHeader.set(new TextEncoder().encode("WEBP"), 8);
  webpHeader.set(new TextEncoder().encode("VP8 "), 12);
  const vp8ChunkSize = new Uint8Array(4);
  new DataView(vp8ChunkSize.buffer).setUint32(0, 4, true);
  webpHeader.set(vp8ChunkSize, 16);
  return webpHeader;
})();

function zipBuffer(files: Array<{ name: string; content: string }>): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve) => {
    const zipfile = new yazl.ZipFile();
    for (const f of files) {
      zipfile.addBuffer(Buffer.from(f.content, "utf8"), f.name);
    }
    const chunks: Buffer[] = [];
    zipfile.outputStream.on("data", (chunk: Buffer) => chunks.push(chunk));
    zipfile.end();
    zipfile.outputStream.on("end", () => {
      resolve(new Uint8Array(Buffer.concat(chunks)));
    });
  });
}

function buildRawZipEntry(name: string, content: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const crcVal = crc32(content);
  const hdr = new Uint8Array(30);
  const dv = new DataView(hdr.buffer);
  dv.setUint32(0, 0x04034b50, true);
  dv.setUint16(4, 20, true);
  dv.setUint16(6, 0, true);
  dv.setUint16(8, 0, true);
  dv.setUint16(10, 0, true);
  dv.setUint16(12, 0, true);
  dv.setUint32(14, crcVal, true);
  dv.setUint32(18, content.length, true);
  dv.setUint32(22, content.length, true);
  dv.setUint16(26, nameBytes.length, true);
  dv.setUint16(28, 0, true);
  const result = new Uint8Array(hdr.length + nameBytes.length + content.length);
  result.set(hdr, 0);
  result.set(nameBytes, hdr.length);
  result.set(content, hdr.length + nameBytes.length);
  return result;
}

function buildRawZip(entries: Array<{ name: string; content: Uint8Array }>): Uint8Array {
  const parts = entries.map((e) => buildRawZipEntry(e.name, e.content));
  const total = parts.reduce((a, b) => a + b.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    result.set(p, offset);
    offset += p.length;
  }
  return result;
}

function buildDataDescriptorZip(entries: Array<{ name: string; content: Uint8Array }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name);
    const crcVal = crc32(entry.content);
    const localHeader = new Uint8Array(30);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x08, true);
    localView.setUint16(8, 0, true);
    localView.setUint32(14, 0, true);
    localView.setUint32(18, 0, true);
    localView.setUint32(22, 0, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true);

    const descriptor = new Uint8Array(16);
    const descriptorView = new DataView(descriptor.buffer);
    descriptorView.setUint32(0, 0x08074b50, true);
    descriptorView.setUint32(4, crcVal, true);
    descriptorView.setUint32(8, entry.content.length, true);
    descriptorView.setUint32(12, entry.content.length, true);

    localParts.push(localHeader, nameBytes, entry.content, descriptor);

    const centralHeader = new Uint8Array(46);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x08, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint32(16, crcVal, true);
    centralView.setUint32(20, entry.content.length, true);
    centralView.setUint32(24, entry.content.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, localOffset, true);

    centralParts.push(centralHeader, nameBytes);
    localOffset += localHeader.length + nameBytes.length + entry.content.length + descriptor.length;
  }

  const centralOffset = localOffset;
  const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
  const endOfCentralDirectory = new Uint8Array(22);
  const eocdView = new DataView(endOfCentralDirectory.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, centralOffset, true);

  const parts = [...localParts, ...centralParts, endOfCentralDirectory];
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export async function initializeFixtures(): Promise<{
  docxFixture: Uint8Array;
  descriptorDocx: Uint8Array;
  xlsxFixture: Uint8Array;
  pptxFixture: Uint8Array;
  macroDocx: Uint8Array;
  traversalDocx: Uint8Array;
  bombXlsx: Uint8Array;
}> {
  const ctData = new TextEncoder().encode(`<?xml version="1.0"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
  const ctXlsxData = new TextEncoder().encode(`<?xml version="1.0"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
</Types>`);
  const ctPptxData = new TextEncoder().encode(`<?xml version="1.0"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
</Types>`);
  const docData = new TextEncoder().encode(`<?xml version="1.0"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body>
</w:document>`);
  const xlData = new TextEncoder().encode(`<?xml version="1.0"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sheet1" sheetId="1"/></sheets></workbook>`);
  const pptData = new TextEncoder().encode(`<?xml version="1.0"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst/></p:presentation>`);

  const [docx, xlsx, pptx] = await Promise.all([
    zipBuffer([
      { name: "[Content_Types].xml", content: new TextDecoder().decode(ctData) },
      { name: "word/document.xml", content: new TextDecoder().decode(docData) },
    ]),
    zipBuffer([
      { name: "[Content_Types].xml", content: new TextDecoder().decode(ctXlsxData) },
      { name: "xl/workbook.xml", content: new TextDecoder().decode(xlData) },
    ]),
    zipBuffer([
      { name: "[Content_Types].xml", content: new TextDecoder().decode(ctPptxData) },
      { name: "ppt/presentation.xml", content: new TextDecoder().decode(pptData) },
    ]),
  ]);
  const descriptorDocx = buildDataDescriptorZip([
    { name: "[Content_Types].xml", content: ctData },
    { name: "word/document.xml", content: docData },
  ]);

  const macroDocx = buildRawZip([
    { name: "[Content_Types].xml", content: ctData },
    { name: "word/document.xml", content: docData },
    { name: "word/vbaProject.bin", content: new TextEncoder().encode("fakevba") },
  ]);

  const traversalDocx = buildRawZip([
    { name: "[Content_Types].xml", content: ctData },
    { name: "word/document.xml", content: docData },
    { name: "../word/document.xml", content: docData },
  ]);

  const bombXlsx = await zipBuffer([
    { name: "[Content_Types].xml", content: new TextDecoder().decode(ctXlsxData) },
    { name: "xl/workbook.xml", content: "A".repeat(200000) },
  ]);

  return {
    docxFixture: docx,
    descriptorDocx,
    xlsxFixture: xlsx,
    pptxFixture: pptx,
    macroDocx,
    traversalDocx,
    bombXlsx,
  };
}

export const spoofedPdf: Uint8Array = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

export const truncatedPdf: Uint8Array = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n",
);

export const hugeDimensionPng: Uint8Array = (() => {
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = new Uint8Array(13);
  const dv = new DataView(ihdrData.buffer);
  dv.setUint32(0, 100000);
  dv.setUint32(4, 100000);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;
  const ihdr = pngChunk("IHDR", ihdrData);
  const iend = pngChunk("IEND", new Uint8Array(0));
  const result = new Uint8Array(signature.length + ihdr.length + iend.length);
  result.set(signature, 0);
  result.set(ihdr, signature.length);
  result.set(iend, signature.length + ihdr.length);
  return result;
})();

export const invalidUtf8: Uint8Array = new Uint8Array([0xff, 0xfe, 0x80, 0x00, 0xfe]);

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
