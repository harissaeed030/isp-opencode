// Minimal dependency-free PDF 1.4 table/report generator (Helvetica, WinAnsi Latin-1).

function clean(text) {
  return String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
    .replace(/([\\()])/g, '\\$1');
}

function truncate(text, max) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…`.replace(/…/g, '.') : s;
}

const PAGE_W = 842;
const PAGE_H = 595;
const MARGIN = 42;

function escapePdfString(s) {
  return clean(s);
}

/** Build a real, valid PDF buffer with a title and a tabular body. */
export function buildPdf({ title = 'ISP Suite Report', headers = [], rows = [], org = 'ISP Suite' }) {
  const colCount = Math.max(1, headers.length);
  const usable = PAGE_W - MARGIN * 2;
  const colW = usable / colCount;
  const linesPerPage = 32;
  const pages = [];
  const totalRows = rows.length;
  const pageCount = Math.max(1, Math.ceil(totalRows / linesPerPage));

  for (let p = 0; p < pageCount; p++) {
    const ops = [];
    ops.push('0.13 0.27 0.52 rg');
    ops.push(`${MARGIN} ${PAGE_H - MARGIN} ${usable} 34 re f`);
    ops.push('1 1 1 rg');
    ops.push('BT /F2 15 Tf 1 0 0 1 ' + `${MARGIN + 12} ${PAGE_H - MARGIN + 11}` + ' Tm (' + escapePdfString(title) + ') Tj ET');
    ops.push('0.35 0.40 0.48 rg');
    ops.push(`BT /F1 8 Tf 1 0 0 1 ${MARGIN} ${PAGE_H - MARGIN - 14} Tm (${escapePdfString(org)}   |   Generated ${new Date().toISOString()}   |   Page ${p + 1} of ${pageCount}) Tj ET`);

    const tableTop = PAGE_H - MARGIN - 34;
    const rowH = 14;
    ops.push('0.90 0.93 0.97 rg');
    ops.push(`${MARGIN} ${tableTop - rowH} ${usable} ${rowH} re f`);
    ops.push('0.10 0.14 0.20 rg');
    for (let c = 0; c < colCount; c++) {
      const label = truncate(headers[c] || '', Math.floor(colW / 5));
      ops.push(`BT /F2 9 Tf 1 0 0 1 ${MARGIN + c * colW + 4} ${tableTop - rowH + 4} Tm (${escapePdfString(label)}) Tj ET`);
    }

    const slice = rows.slice(p * linesPerPage, (p + 1) * linesPerPage);
    slice.forEach((row, i) => {
      const y = tableTop - rowH * (i + 2);
      if (i % 2 === 1) {
        ops.push('0.97 0.98 0.99 rg');
        ops.push(`${MARGIN} ${y} ${usable} ${rowH} re f`);
      }
      ops.push('0.20 0.25 0.32 rg');
      for (let c = 0; c < colCount; c++) {
        const text = truncate(row[c] ?? '', Math.floor(colW / 5));
        ops.push(`BT /F1 8.5 Tf 1 0 0 1 ${MARGIN + c * colW + 4} ${y + 4} Tm (${escapePdfString(text)}) Tj ET`);
      }
    });
    pages.push(ops.join('\n'));
  }

  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const catalogId = add(''); // placeholder 1
  const pagesId = add(''); // placeholder 2
  const font1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const font2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const pageIds = [];
  for (const content of pages) {
    const stream = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;
    const contentId = add(stream);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> /Contents ${contentId} 0 R >>`));
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
