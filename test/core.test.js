import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from '../src/core.js';

// A page as readPages() returns it: "|" separates table columns, characters are 5 units wide.
function page(...rows) {
  const lines = rows.map((row, i) => {
    const text = row.replaceAll('|', '\t');
    const y = 20 * (i + 1);
    const boxes = [...text].map((c, k) => (/\s/.test(c) ? null : { x0: 5 * k, x1: 5 * k + 5, y0: y - 10, y1: y }));
    return { text, boxes, y, height: 10 };
  });
  return [{ number: 1, width: 600, height: 800, lines }];
}

function status(field, xmlValue, pages, more = {}) {
  return compare({ values: { [field]: xmlValue }, ...more }, pages).find((r) => r.key === field).status;
}

test('amounts: German, English, French and Swiss notation', () => {
  for (const printed of ['1.234,56', '1,234.56', '1 234,56', "1'234.56", '1234,56', '1.234,56 €']) {
    assert.equal(status('gross', 123456, page(`Gesamtbetrag|${printed}`)), 'found', printed);
  }
});

test('a space may group thousands or separate two numbers, but "120 000,00" does not contain 0.00', () => {
  assert.equal(status('net', 19800, page('Nettobetrag|20 198,00')), 'found');
  assert.equal(status('net', 0, page('Nettobetrag|120 000,00')), 'differs');
});

test('a wrong total is not excused because the number stands elsewhere on the page', () => {
  const pages = page('1|Papier|2|50,00|100,00', 'Nettobetrag|100,00', 'zzgl. 19 % MwSt.|19,00', 'Gesamtbetrag|119,00');
  assert.equal(status('gross', 11900, pages), 'found');
  assert.equal(status('gross', 10000, pages), 'differs');
  assert.equal(status('net', 11900, pages), 'differs');
});

test('tax printed per rate only: the sum counts, a different total does not', () => {
  const pages = page('Umsatzsteuer 7 %|275,00|19,25', 'Umsatzsteuer 19 %|198,00|37,62');
  assert.equal(status('tax', 5687, pages), 'found');
  assert.equal(status('tax', 6587, pages), 'differs');
});

test('dates: written forms match, delivery and due dates do not stand in for the invoice date', () => {
  for (const printed of ['05.03.2025', '5.3.2025', '5. März 2025', '2025-03-05', '05/03/2025', 'March 5, 2025']) {
    assert.equal(status('date', '2025-03-05', page(`Rechnungsdatum:|${printed}`)), 'found', printed);
  }
  const pages = page('Rechnungsdatum: 05.03.2025', 'Lieferdatum: 01.03.2025', 'Zahlbar bis 04.04.2025');
  assert.equal(status('date', '2025-04-04', pages), 'differs');
  assert.equal(status('date', '2025-03-05', page('Lieferdatum: 01.03.2025')), 'missing');
});

test('IBAN: spaces are ignored, another valid IBAN is a contradiction, a customer number is not', () => {
  const pages = page('IBAN DE08 7009 0100 1234 5678 90 BIC GENODEF1M04');
  assert.equal(status('iban', 'DE08700901001234567890', pages), 'found');
  assert.equal(status('iban', 'DE02120300000000202051', pages), 'differs');
  assert.equal(status('iban', 'DE02120300000000202051', page('Vertrag DE99 1234 5678 9012 3456 78')), 'missing');
});

test('the VAT ID of the buyer does not contradict that of the seller', () => {
  const pages = page('USt-IdNr.: DE234567890');
  assert.equal(status('vatId', 'DE123456789', pages), 'differs');
  assert.equal(status('vatId', 'DE123456789', pages, { buyerVatId: 'DE234567890' }), 'missing');
});

test('invoice number: label above or beside, printed with spaces, references to other invoices ignored', () => {
  assert.equal(status('number', 'RE-2025/017', page('Rechnungsnummer|Datum', 'RE-2025/017|05.03.2025')), 'found');
  assert.equal(status('number', 'RE-2025/071', page('Rechnungsnummer|Datum', 'RE-2025/017|05.03.2025')), 'differs');
  assert.equal(status('number', '2025001', page('Rechnung Nr. 2025 001')), 'found');
  assert.equal(status('number', 'K-2', page('Korrektur zur Rechnung Nr. R-1')), 'missing');
});

test('a page without text is no contradiction', () => {
  const values = { number: '1', date: '2025-03-05', gross: 11900, iban: 'DE08700901001234567890' };
  for (const { status: s } of compare({ values }, page())) assert.match(s, /missing|absent/);
});
