// Runs the comparison on every sample invoice, then again with one XML value manipulated at a time.
// Writes eval/results.json. Download the samples first: npm run corpus
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { DOMParser } from '@xmldom/xmldom';
import * as pdfjs from '../vendor/pdf.min.js';
import { FIELDS, compare, extractXml, printedValues, readInvoice, readPages } from '../src/core.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', import.meta.url).href;
const here = (name) => new URL(name, import.meta.url);

// ---------- manipulation: reproducible, because every choice depends only on file and field ----------

const choose = (options, ...key) => options[createHash('sha256').update(key.join('|')).digest().readUInt32BE() % options.length];

function changeOneDigit(text, key) {
  const positions = [...text.matchAll(/\d/g)].map((m) => m.index);
  const at = choose(positions, key, 'position');
  const digits = [...'0123456789'].filter((d) => d !== text[at] && !(at === 0 && d === '0'));
  return text.slice(0, at) + choose(digits, key, 'digit') + text.slice(at + 1);
}

function changeIban(iban, key) {
  const account = iban.slice(4, -10) + changeOneDigit(iban.slice(-10), key);
  const digits = (account + iban.slice(0, 2) + '00').replace(/[A-Z]/g, (c) => c.charCodeAt(0) - 55);
  return iban.slice(0, 2) + String(98n - (BigInt(digits) % 97n)).padStart(2, '0') + account;
}

function changeDate(date, key) {
  const days = choose([...Array(30).keys()], key) + 1;
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
}

const MANIPULATE = {
  id: changeOneDigit,
  vatId: changeOneDigit,
  iban: changeIban,
  date: changeDate,
  amount: (cents, key) => Number(changeOneDigit(String(Math.abs(cents)), key)),
};

function otherValueOnPage(type, original, pages, key) {
  const normal = type === 'amount' ? Math.abs(original) : original;
  const others = printedValues(pages, type).filter((v) => !v.whole).map((v) => v.readings[0]).filter((v) => v !== normal);
  return others.length ? choose(others, key, 'other') : undefined;
}

// ---------- run ----------

async function readInvoiceFile(url) {
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await readFile(url)), verbosity: 0 }).promise;
  const xml = await extractXml(pdf);
  const invoice = xml && readInvoice(xml, DOMParser);
  const pages = invoice && await readPages(pdf, pdfjs.Util.transform);
  await pdf.loadingTask.destroy();
  return { invoice, pages, problem: invoice ? null : xml ? 'XML is not a ZUGFeRD invoice' : 'no embedded XML' };
}

const reviewed = JSON.parse(await readFile(here('reviewed.json'), 'utf8')).files;

// Every flagged field needs a verdict from someone who looked at the page, otherwise the run fails.
function verdictFor(file, field) {
  const review = reviewed[file];
  if (!review?.fields.includes(field)) throw new Error(`Not reviewed yet: ${field} in ${file}. Look at the page, then add it to eval/reviewed.json`);
  return review.verdict;
}

// The BMF letter of 15 October 2024 (no. 30) accepts ZUGFeRD as an e-invoice from version 2.0.1 on, except for the profiles
// MINIMUM and BASIC-WL. ZUGFeRD 1 and these two profiles do not refer to EN 16931 in their guideline ID, all others do.
// The ID does not name the subversion (2.0 or 2.0.1), so the count is an upper limit.
const canBeEInvoice = (invoice) => /^urn:cen\.eu:en16931:/.test(invoice.guideline);

const emptyTally = () => Object.fromEntries(FIELDS.map(({ key }) => [key, { found: 0, unlabelled: 0, differs: 0, missing: 0, absent: 0 }]));
const outcomeOf = ({ status, unlabelled }) => (unlabelled ? 'unlabelled' : status);

async function evaluate(set) {
  const folder = here(`../corpus/${set}/`);
  const files = (await readdir(folder)).sort();
  const invoices = new Map(); // the same invoice is often published several times
  const result = {
    files: files.length, readable: 0, distinct: 0, renderedFromXml: 0, contradicting: 0, distinctContradicting: 0,
    canBeEInvoice: 0, contradictingCanBeEInvoice: 0,
    unreadable: [], flagged: [], unchanged: emptyTally(), changed: emptyTally(), swapped: emptyTally(),
  };

  for (const file of files) {
    const { invoice, pages, problem } = await readInvoiceFile(new URL(encodeURIComponent(file), folder));
    if (problem) {
      result.unreadable.push({ file, problem });
      continue;
    }
    result.readable++;
    if (canBeEInvoice(invoice)) result.canBeEInvoice++;
    if (pages[0].lines.some((line) => /Lesbarmachung der XML/.test(line.text))) result.renderedFromXml++;

    let contradicts = false;
    for (const field of compare(invoice, pages)) {
      const { key, type, status, expected, at } = field;
      result.unchanged[key][outcomeOf(field)]++;
      if (status === 'differs') {
        const verdict = verdictFor(file, key);
        contradicts ||= verdict === 'real';
        result.flagged.push({ file, guideline: invoice.guideline, field: key, xml: expected, page: at.map((v) => v.text).join(', '), verdict });
      }
      if (status !== 'found') continue;

      const id = `${file}|${key}`;
      const tests = { changed: MANIPULATE[type](expected, id), swapped: otherValueOnPage(type, expected, pages, id) };
      for (const [test, value] of Object.entries(tests)) {
        if (value === undefined) continue;
        const manipulated = { ...invoice, values: { ...invoice.values, [key]: value } };
        result[test][key][outcomeOf(compare(manipulated, pages).find((r) => r.key === key))]++;
      }
    }
    const identity = JSON.stringify([invoice.seller, invoice.values]);
    invoices.set(identity, invoices.get(identity) || contradicts);
    if (contradicts) result.contradicting++;
    if (contradicts && canBeEInvoice(invoice)) result.contradictingCanBeEInvoice++;
  }
  result.distinct = invoices.size;
  result.distinctContradicting = [...invoices.values()].filter(Boolean).length;
  return result;
}

const results = { development: await evaluate('development'), test: await evaluate('test') };
await writeFile(here('results.json'), JSON.stringify(results, null, 1) + '\n');
for (const [set, result] of Object.entries(results)) {
  for (const test of ['unchanged', 'changed', 'swapped']) {
    console.log(`\n${set}, ${result.readable} of ${result.files} PDFs, XML ${test}`);
    console.table(result[test]);
  }
}
