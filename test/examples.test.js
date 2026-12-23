// Runs the whole chain, from the PDF file to the comparison, on the three invoices shown on the page.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { compare, extractXml, readInvoice, readPages } from '../src/core.js';
import * as pdfjs from '../vendor/pdf.min.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', import.meta.url).href;
const example = (name) => readFile(new URL(`../examples/${name}.pdf`, import.meta.url));

async function outcomes(name) {
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await example(name)), verbosity: 0 }).promise;
  const invoice = readInvoice(await extractXml(pdf), DOMParser);
  const results = compare(invoice, await readPages(pdf, pdfjs.Util.transform));
  await pdf.loadingTask.destroy();
  return Object.fromEntries(results.map((r) => [r.key, r.status]));
}

const allFound = { number: 'found', date: 'found', net: 'found', tax: 'found', gross: 'found', due: 'found', iban: 'found', vatId: 'found' };

test('matching invoice: every value is found', async () => {
  assert.deepEqual(await outcomes('match'), allFound);
});

test('exchanged IBAN: only the IBAN differs', async () => {
  assert.deepEqual(await outcomes('iban'), { ...allFound, iban: 'differs' });
});

test('the exchanged IBAN is the only thing changed in that file', async () => {
  const swap = (bytes, from, to) => bytes.toString('latin1').replace(from, to);
  assert.equal(
    swap(await example('match'), 'DE88 2008 0000 0970 3757 00', 'DE89 3704 0044 0532 0130 00'),
    (await example('iban')).toString('latin1'),
  );
});

test('corpus invoice with other quantities in the XML: all four amounts differ', async () => {
  assert.deepEqual(await outcomes('amounts'), { ...allFound, net: 'differs', tax: 'differs', gross: 'differs', due: 'differs' });
});
