import * as pdfjs from '../vendor/pdf.min.js';
import { compare, extractXml, readInvoice, readPages } from './core.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', import.meta.url).href;

const RENDER_SCALE = 2.5; // sharp enough for high-density screens and for the enlarged excerpts
const NAMES = {
  number: 'Rechnungsnummer', date: 'Rechnungsdatum', net: 'Nettobetrag', tax: 'Umsatzsteuer',
  gross: 'Gesamtbetrag', due: 'Zahlbetrag', iban: 'IBAN', vatId: 'USt-IdNr. des Verkäufers',
};
const ORDER = ['differs', 'missing', 'unlabelled', 'found', 'absent'];
const kindOf = ({ status, unlabelled }) => (unlabelled ? 'unlabelled' : status);
const isGrossForDue = ({ key, at }) => key === 'due' && at?.[0].field === 'gross';

const paper = document.querySelector('#paper');
const verdict = document.querySelector('#verdict');
const values = document.querySelector('#values');
const fileInput = document.querySelector('#file');
const exampleButtons = document.querySelectorAll('[data-example]');

// ---------- opening a file ----------

for (const button of exampleButtons) button.addEventListener('click', () => openExample(button.dataset.example));

fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) openFile(fileInput.files[0]);
  fileInput.value = ''; // so that the same file can be chosen again
});

document.addEventListener('dragover', (event) => {
  event.preventDefault();
  document.body.classList.add('dragging');
});
document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) document.body.classList.remove('dragging');
});
document.addEventListener('drop', (event) => {
  event.preventDefault();
  document.body.classList.remove('dragging');
  if (event.dataTransfer.files[0]) openFile(event.dataTransfer.files[0]);
});

async function openExample(name) {
  const response = await fetch(`examples/${name}.pdf`);
  await show(await response.arrayBuffer(), name);
}

const openFile = async (file) => show(await file.arrayBuffer(), null);

let latest = 0; // a file opened later wins, even if an earlier one is still rendering

async function show(bytes, example) {
  const turn = ++latest;
  for (const button of exampleButtons) button.setAttribute('aria-pressed', String(button.dataset.example === example));

  let opened;
  try {
    opened = await read(bytes);
  } catch (error) {
    if (turn !== latest) return;
    const reason = error.name === 'PasswordException' ? 'Die PDF ist mit einem Passwort geschützt.' : 'Die Datei ist keine lesbare PDF.';
    showMessage('Nicht lesbar', `${reason} Bitte eine andere Datei öffnen.`);
    paper.replaceChildren();
    return;
  }
  if (turn !== latest) return;

  const { xml, invoice, results, sheets } = opened;
  paper.replaceChildren(...sheets.map((sheet) => sheet.element));
  paper.scrollTop = 0;
  if (!xml) {
    showMessage('Kein XML enthalten', 'Diese PDF hat nur ein Gesicht: In ihr steckt kein XML. Es ist also keine ZUGFeRD-Rechnung, und es gibt nichts zu vergleichen.');
  } else if (!invoice) {
    showMessage('Unbekanntes XML', 'In der PDF steckt ein XML, aber keine Rechnung im ZUGFeRD- oder Factur-X-Format.');
  } else {
    showResults(results, invoice.currency, sheets);
  }
}

async function read(bytes) {
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  const xml = await extractXml(pdf);
  const invoice = xml && readInvoice(xml, DOMParser);
  const results = invoice && compare(invoice, await readPages(pdf, pdfjs.Util.transform));
  const sheets = await renderPages(pdf);
  await pdf.loadingTask.destroy();
  return { xml, invoice, results, sheets };
}

async function renderPages(pdf) {
  const sheets = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const viewport = page.getViewport({ scale: RENDER_SCALE });
    const canvas = create('canvas', { width: viewport.width, height: viewport.height, role: 'img', ariaLabel: `Seite ${number} von ${pdf.numPages}` });
    await page.render({ canvas, viewport }).promise;
    sheets.push({ canvas, element: create('div', { className: 'sheet' }, canvas) });
  }
  return sheets;
}

// ---------- results ----------

function showMessage(title, text) {
  verdict.replaceChildren(create('strong', {}, title), create('p', {}, text));
  values.replaceChildren();
}

function showResults(results, currency, sheets) {
  const inXml = results.filter((r) => r.status !== 'absent');
  const count = (status) => inXml.filter((r) => r.status === status).length;
  const differing = inXml.filter((r) => r.status === 'differs');

  verdict.replaceChildren(create('strong', {}, headline(differing, inXml)), create('p', {}, [
    `${count('found')} von ${inXml.length} Werten aus dem XML stehen auch auf der Seite.`,
    count('missing') ? ` ${count('missing')} nicht auffindbar, bitte selbst nachsehen.` : '',
  ].join('')));

  addMarks(results, currency, sheets);
  const sorted = [...results].sort((a, b) => ORDER.indexOf(kindOf(a)) - ORDER.indexOf(kindOf(b)));
  values.replaceChildren(...sorted.map((result) => row(result, currency, sheets)));
  const first = paper.querySelector('.mark.differs');
  if (first) paper.scrollTop = topWhenCentred(first);
}

function headline(differing, inXml) {
  if (!differing.length) {
    if (inXml.every((r) => r.status === 'missing')) return 'Kein Vergleich möglich. Auf der Seite wurde keiner der Werte gefunden.';
    return inXml.every((r) => kindOf(r) === 'found') ? 'Seite und XML sagen dasselbe.' : 'Kein Widerspruch gefunden, aber nicht alles ist eindeutig.';
  }
  if (differing.length === 1 && differing[0].key === 'iban') return 'Im XML steht ein anderes Konto als auf der Seite.';
  if (differing.length === 1 && isGrossForDue(differing[0])) return 'Der Zahlbetrag im XML ist ein anderer als der Gesamtbetrag der Seite.';
  if (differing.every((r) => r.type === 'amount')) return 'Im XML stehen andere Beträge als auf der Seite.';
  return 'Seite und XML widersprechen sich.';
}

function row(result, currency, sheets) {
  const { key, status, expected, at } = result;
  const content = [create('span', { className: 'name' }, NAMES[key])];
  if (status === 'absent') {
    content.push(create('span', { className: 'note' }, 'steht nicht im XML'));
  } else {
    const value = format(result, expected, currency);
    const printed = at?.[0].text;
    content.push(create('span', { className: 'value' }, ...(status === 'differs' ? markDifferences(value, printed) : [value])));
    content.push(create('span', { className: 'note' }, note(result)));
    if (status === 'differs') content.push(excerpt(sheets, at[0]));
  }
  const element = at
    ? create('button', { type: 'button', title: 'Auf der Seite zeigen', onclick: () => showOnPage(key) }, ...content)
    : create('div', {}, ...content);
  return create('li', { className: kindOf(result) }, element);
}

function note(result) {
  const { status, at, sum, unlabelled } = result;
  if (status === 'missing') return 'nicht auffindbar, das ist kein Widerspruch';
  if (status === 'differs' && isGrossForDue(result)) return 'weicht ab. Die Seite nennt keinen Zahlbetrag, nur diesen Gesamtbetrag:';
  if (status === 'differs') return 'weicht ab. Auf der Seite steht:';
  if (unlabelled) return 'steht auf der Seite, aber ohne passende Beschriftung';
  if (sum) return `gefunden als Summe von ${at.length} Steuerzeilen`;
  return isGrossForDue(result) ? 'gefunden als Gesamtbetrag' : 'gefunden';
}

function format({ type }, value, currency) {
  if (type === 'amount') return `${(value / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })} ${currency === 'EUR' ? '€' : currency ?? ''}`.trim();
  if (type === 'date') return value.replace(/^(\d{4})-(\d\d)-(\d\d)$/, '$3.$2.$1');
  if (type === 'iban') return value.replace(/(.{4})(?=.)/g, '$1 ');
  return value;
}

// One or two changed characters are easy to overlook, so they are underlined.
function markDifferences(value, printed) {
  const [a, b] = [value, printed].map((text) => [...text].filter((c) => c !== ' '));
  if (a.length !== b.length || a.filter((c, i) => c !== b[i]).length > 2) return [value];
  let position = 0;
  return [...value].map((c) => (c === ' ' || c === b[position++] ? c : create('u', {}, c)));
}

// ---------- the page ----------

const percent = (part, whole) => `${(100 * part) / whole}%`;

function addMarks(results, currency, sheets) {
  const marks = new Map(); // gross and due often stand for the same printed amount
  for (const result of results) {
    for (const printed of result.at ?? []) {
      const { page, x0, x1, y0, y1 } = printed;
      const place = [page.number, x0, y0].join();
      const mark = marks.get(place) ?? create('span', { className: 'mark', ariaHidden: 'true' });
      mark.dataset.fields = `${mark.dataset.fields ?? ''} ${result.key}`.trim();
      mark.classList.add(kindOf(result));
      if (result.status === 'differs' && !mark.firstChild) {
        const text = `XML: ${format(result, result.expected, currency)}`;
        const side = x1 + 7 * text.length + 30 < page.width ? 'right' : 'left';
        mark.append(create('span', { className: `callout ${side}` }, text));
      }
      Object.assign(mark.style, {
        left: percent(x0, page.width), top: percent(y0, page.height),
        width: percent(x1 - x0, page.width), height: percent(1.2 * (y1 - y0), page.height),
      });
      marks.set(place, mark);
      sheets[page.number - 1].element.append(mark);
    }
  }
}

// Cuts the printed line out of the rendered page, so that the evidence stands next to the claim.
function excerpt(sheets, { page, line, x0, x1, y0, y1 }) {
  const wordStarts = line.boxes.filter((box, i) => box && !/\S/.test(line.text[i - 1] ?? ' ') && box.x0 >= x0 - 160);
  const left = wordStarts[0].x0 - 4;
  const right = Math.max(...line.boxes.filter((box) => box && box.x1 < x1 + 15).map((box) => box.x1)) + 4;
  const area = [left, y0 - 1, right - left, 1.2 * (y1 - y0) + 3].map((length) => length * RENDER_SCALE);
  const canvas = create('canvas', { width: area[2], height: area[3], className: 'excerpt', role: 'img', ariaLabel: `Ausschnitt der Seite: ${line.text.replaceAll('\t', ' ')}` });
  canvas.getContext('2d').drawImage(sheets[page.number - 1].canvas, ...area, 0, 0, area[2], area[3]);
  return canvas;
}

function showOnPage(key) {
  const marks = [...paper.querySelectorAll('.mark')];
  for (const mark of marks) mark.classList.toggle('active', mark.dataset.fields.split(' ').includes(key));
  const first = marks.find((mark) => mark.classList.contains('active'));
  const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
  // On a wide screen the invoice scrolls in its own area, on a phone the whole page does.
  if (paper.scrollHeight > paper.clientHeight) paper.scrollTo({ top: topWhenCentred(first), behavior });
  else first.scrollIntoView({ block: 'center', behavior });
}

const topWhenCentred = (mark) => mark.parentElement.offsetTop + mark.offsetTop - paper.offsetTop - paper.clientHeight / 2;

function create(tag, properties, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

openExample('iban');
