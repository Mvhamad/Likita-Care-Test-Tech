import { csvCell } from './history.service.js';

describe('csvCell', () => {
  it('quotes separators and quotes', () => {
    expect(csvCell('patiente repositionnée; capteur "vérifié"')).toBe('"patiente repositionnée; capteur ""vérifié"""');
    expect(csvCell(42)).toBe('42');
  });

  it('neutralises text a spreadsheet would run as a formula', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+33 6')).toBe("'+33 6");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });
});
