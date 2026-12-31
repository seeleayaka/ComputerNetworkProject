// Serialize the report pages drawn by this browser. Embedding each page as a
// JPEG preserves the system's CJK glyphs offline without shipping a font file.
// No external renderer, server upload, executable PDF actions or user markup.
export function pageDocument(images, width, height) {
  const parts = [], offsets = [0];
  let size = 0;
  const write = value => {
    const chunk = typeof value === 'string' ? new TextEncoder().encode(value) : value;
    parts.push(chunk);
    size += chunk.byteLength;
  };
  const object = (id, body, bytes) => {
    offsets[id] = size;
    write(id + ' 0 obj\n<< ' + body);
    if (bytes) {
      write(' /Length ' + bytes.length + ' >>\nstream\n');
      write(bytes);
      write('\nendstream');
    } else write(' >>');
    write('\nendobj\n');
  };
  write('%PDF-1.4\n');
  object(1, '/Type /Catalog /Pages 2 0 R');
  const kids = images.map((_, i) => (3 + 3 * i) + ' 0 R');
  object(2, '/Type /Pages /Count ' + kids.length + ' /Kids [' + kids.join(' ') + ']');
  images.forEach((image, index) => {
    const id = 3 + 3 * index;
    object(id, '/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Sheet ' +
      (id + 1) + ' 0 R >> >> /Contents ' + (id + 2) + ' 0 R');
    object(id + 1, '/Type /XObject /Subtype /Image /Width ' + width + ' /Height ' + height +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', image);
    object(id + 2, '', new TextEncoder().encode('q 595 0 0 842 0 0 cm /Sheet Do Q'));
  });
  const start = size;
  write('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
  for (const at of offsets.slice(1)) write(String(at).padStart(10, '0') + ' 00000 n \n');
  write('trailer\n<< /Root 1 0 R /Size ' + offsets.length + ' >>\nstartxref\n' + start + '\n%%EOF\n');
  return new Blob(parts, { type: 'application/pdf' });
}
