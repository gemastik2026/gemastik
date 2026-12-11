import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { extractText } from "../../src/workers/text-extraction";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

describe("structured office extraction", () => {
  it("preserves DOCX paragraph and table order", () => {
    const docXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>Paragraf Pertama</w:t></w:r></w:p>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Nilai</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Budi</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>95</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
          <w:p><w:r><w:t>Paragraf Penutup</w:t></w:r></w:p>
        </w:body>
      </w:document>`;
    const bytes = zipSync({ "word/document.xml": strToU8(docXml) });
    const text = extractText(bytes, DOCX_MIME);
    expect(text).toBe(
      "Paragraf Pertama\n\n| Nama | Nilai |\n| Budi | 95 |\n\nParagraf Penutup",
    );
  });

  it("sorts PPTX slides numerically beyond slide 9", () => {
    const makeSlide = (title: string) =>
      `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:sld>`;
    const bytes = zipSync({
      "ppt/slides/slide10.xml": strToU8(makeSlide("Kesimpulan")),
      "ppt/slides/slide2.xml": strToU8(makeSlide("Latar Belakang")),
      "ppt/slides/slide1.xml": strToU8(makeSlide("Judul")),
    });
    const text = extractText(bytes, PPTX_MIME);
    expect(text).toBe(
      "## Slide 1\nJudul\n\n## Slide 2\nLatar Belakang\n\n## Slide 10\nKesimpulan",
    );
  });

  it("preserves XLSX sheet names, headers, and cell alignment", () => {
    const workbookXml = `<?xml version="1.0"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets>
          <sheet name="Anggaran" sheetId="1" r:id="rId1"/>
          <sheet name="Realisasi" sheetId="2" r:id="rId2"/>
        </sheets>
      </workbook>`;
    const relsXml = `<?xml version="1.0"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
      </Relationships>`;
    const sharedStringsXml = `<?xml version="1.0"?>
      <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <si><t>Program</t></si>
        <si><t>Pagu</t></si>
        <si><t>Inovasi Digital</t></si>
        <si><t>Status</t></si>
        <si><t>Selesai</t></si>
      </sst>`;
    const sheet1Xml = `<?xml version="1.0"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="B1" t="s"><v>1</v></c>
          </row>
          <row r="2">
            <c r="A2" t="s"><v>2</v></c>
            <c r="B2"><v>1500000</v></c>
          </row>
        </sheetData>
      </worksheet>`;
    const sheet2Xml = `<?xml version="1.0"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="C1" t="s"><v>3</v></c>
          </row>
          <row r="2">
            <c r="A2" t="s"><v>2</v></c>
            <c r="C2" t="s"><v>4</v></c>
          </row>
        </sheetData>
      </worksheet>`;

    const bytes = zipSync({
      "xl/workbook.xml": strToU8(workbookXml),
      "xl/_rels/workbook.xml.rels": strToU8(relsXml),
      "xl/sharedStrings.xml": strToU8(sharedStringsXml),
      "xl/worksheets/sheet1.xml": strToU8(sheet1Xml),
      "xl/worksheets/sheet2.xml": strToU8(sheet2Xml),
    });

    const text = extractText(bytes, XLSX_MIME);
    expect(text).toContain("## Sheet: Anggaran");
    expect(text).toContain("| Program | Pagu |");
    expect(text).toContain("| Inovasi Digital | 1500000 |");
    expect(text).toContain("## Sheet: Realisasi");
    expect(text).toContain("| Program |  | Status |");
    expect(text).toContain("| Inovasi Digital |  | Selesai |");
  });
});
