// Fails when a number in the README no longer matches the recorded results.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (name) => readFile(new URL(`../${name}`, import.meta.url), 'utf8');
const readme = (await read('README.md')).replace(/\s+/g, ' ');
const results = JSON.parse(await read('eval/results.json'));
const { runs } = JSON.parse(await read('eval/blind-runs.json'));

const total = (tally, ...outcomes) => Object.values(tally).flatMap((t) => outcomes.map((o) => t[o] ?? 0)).reduce((a, b) => a + b, 0);
const shown = ['found', 'unlabelled', 'differs', 'missing'];
const verdicts = (flagged, verdict) => flagged.filter((f) => f.verdict === verdict).length;
const states = (sentence) => assert.ok(readme.includes(sentence), `README should say: ${sentence}`);

test('differences in the corpus', () => {
  const { readable, contradicting, contradictingCanBeEInvoice, distinct, distinctContradicting, flagged, renderedFromXml } = results.development;
  states(`In ${contradicting} von ${readable} PDFs`);
  states(`${distinctContradicting} von ${distinct} verschiedenen Rechnungen`);
  states(`höchstens ${contradictingCanBeEInvoice} der ${contradicting} Dateien`);
  states(`${flagged.length} Felder: ${verdicts(flagged, 'real')} echte Unterschiede, ${verdicts(flagged, 'undecidable')} nicht entscheidbar`);
  states(`Bei ${renderedFromXml} der ${readable} und allen ${results.test.readable} PDFs aus Lauf 2`);
});

test('table of the two blind runs', () => {
  const row = (label, pick) => {
    const cells = runs.map(({ unchanged, changed, flagged }) => {
      const [before, after] = [pick(unchanged), pick(changed)];
      const wrong = flagged.filter((f) => f.verdict === 'toolError' && f.field in before).length;
      return `${total(after, 'differs')} von ${total(after, ...shown)} | ${wrong} von ${total(before, ...shown)}`;
    });
    return `| ${label} | ${cells.join(' | ')} |`;
  };
  const labels = { number: 'Rechnungsnummer', date: 'Datum', net: 'Netto', tax: 'Steuer', gross: 'Brutto', due: 'Zahlbetrag', iban: 'IBAN', vatId: 'USt-IdNr.' };
  for (const [key, label] of Object.entries(labels)) states(row(label, (tally) => ({ [key]: tally[key] })));
  states(row('Summe', (tally) => tally));
  for (const { changed } of runs) assert.equal(total(changed, 'found'), 0);
});

test('weak points', () => {
  const [first] = runs;
  states(`${total(first.swapped, 'found')} von ${total(first.swapped, ...shown)} Fällen`);
  states(`${first.flagged.length} Meldungen im ersten Lauf waren ${verdicts(first.flagged, 'real')} echte Unterschiede und ${verdicts(first.flagged, 'toolError')} Fehlalarme`);
});
