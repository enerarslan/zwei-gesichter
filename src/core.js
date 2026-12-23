// Reads both faces of a hybrid invoice and compares them.
// Shared by the page (src/page.js) and the evaluation (eval/run.js).

export const FIELDS = [
  { key: 'number', type: 'id' },
  { key: 'date', type: 'date' },
  { key: 'net', type: 'amount' },
  { key: 'tax', type: 'amount' },
  { key: 'gross', type: 'amount' },
  { key: 'due', type: 'amount' },
  { key: 'iban', type: 'iban' },
  { key: 'vatId', type: 'vatId' },
];

// ---------- XML side ----------

export async function extractXml(pdf) {
  const attachments = (await pdf.getAttachments()) ?? new Map();
  const names = [...attachments.keys()].filter((name) => /\.xml$/i.test(name));
  const invoice = names.find((n) => /factur-x|xrechnung/i.test(n)) ?? names.find((n) => /zugferd/i.test(n)) ?? names[0];
  if (!invoice) return null;
  const content = await pdf.getAttachmentContent(invoice);
  return new TextDecoder().decode(content).replace(/^\uFEFF/, '');
}

// Element names differ between ZUGFeRD 1 and 2 (Factur-X); the last segments are the same.
const CONTEXT = ['ExchangedDocumentContext', 'SpecifiedExchangedDocumentContext'];
const HEADER = ['ExchangedDocument', 'HeaderExchangedDocument'];
const TRANSACTION = ['SupplyChainTradeTransaction', 'SpecifiedSupplyChainTradeTransaction'];
const AGREEMENT = ['ApplicableHeaderTradeAgreement', 'ApplicableSupplyChainTradeAgreement'];
const SETTLEMENT = ['ApplicableHeaderTradeSettlement', 'ApplicableSupplyChainTradeSettlement'];
const TOTALS = ['SpecifiedTradeSettlementHeaderMonetarySummation', 'SpecifiedTradeSettlementMonetarySummation'];

function select(node, ...path) {
  return path.reduce(
    (nodes, names) => nodes.flatMap((n) => [...n.childNodes].filter((c) => [names].flat().includes(c.localName))),
    [node],
  );
}

// The text is decoded already, so its XML declaration is dropped: a wrong encoding there would stop the parser.
function parseXml(xmlText, DOMParser) {
  try {
    return new DOMParser().parseFromString(xmlText.replace(/^\s*<\?xml[^>]*>/, ''), 'text/xml').documentElement;
  } catch {
    return null;
  }
}

export function readInvoice(xmlText, DOMParser) {
  const root = parseXml(xmlText, DOMParser);
  if (!/^CrossIndustry(Invoice|Document)$/.test(root?.localName)) return null;

  const text = (...path) => select(root, ...path).map((n) => n.textContent.trim()).filter(Boolean);
  const vatIds = (party) =>
    select(root, TRANSACTION, AGREEMENT, party, 'SpecifiedTaxRegistration', 'ID')
      .filter((id) => id.getAttribute('schemeID') === 'VA')
      .map((id) => compact(id.textContent));
  const amount = (name) => {
    const nodes = select(root, TRANSACTION, SETTLEMENT, TOTALS, name);
    const currency = text(TRANSACTION, SETTLEMENT, 'InvoiceCurrencyCode')[0];
    const node = nodes.find((n) => n.getAttribute('currencyID') === currency) ?? nodes[0];
    return node ? toCents(node.textContent) : undefined;
  };

  return {
    guideline: text(CONTEXT, 'GuidelineSpecifiedDocumentContextParameter', 'ID')[0], // names the profile
    seller: text(TRANSACTION, AGREEMENT, 'SellerTradeParty', 'Name')[0],
    values: {
      number: text(HEADER, 'ID')[0],
      date: text(HEADER, 'IssueDateTime', 'DateTimeString')[0]?.replace(/^(\d{4})(\d\d)(\d\d).*/, '$1-$2-$3'),
      net: amount('TaxBasisTotalAmount'),
      tax: amount('TaxTotalAmount'),
      gross: amount('GrandTotalAmount'),
      due: amount('DuePayableAmount'),
      iban: compact(
        text(TRANSACTION, SETTLEMENT, 'SpecifiedTradeSettlementPaymentMeans', 'PayeePartyCreditorFinancialAccount', 'IBANID')[0],
      ),
      vatId: vatIds('SellerTradeParty')[0],
    },
    currency: text(TRANSACTION, SETTLEMENT, 'InvoiceCurrencyCode')[0],
    buyerVatId: vatIds('BuyerTradeParty')[0],
    buyerIban: compact(
      text(TRANSACTION, SETTLEMENT, 'SpecifiedTradeSettlementPaymentMeans', 'PayerPartyDebtorFinancialAccount', 'IBANID')[0],
    ),
  };
}

const compact = (s) => s?.replace(/\s/g, '').toUpperCase() || undefined;
const toCents = (s) => Math.round(Number(s) * 100);

// ---------- PDF side ----------

// Returns the text of each page as lines. A line keeps one box per character, so that any
// match in its text can be marked on the page. Wide gaps (table columns) become tabs.
export async function readPages(pdf, transform) {
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const viewport = page.getViewport({ scale: 1 });
    const { items } = await page.getTextContent();
    const words = items
      .filter((item) => item.str?.trim())
      .map((item) => {
        const [, skew, , scaleY, x, y] = transform(viewport.transform, item.transform);
        return { text: item.str, x, y, width: item.width, height: Math.abs(scaleY), rotated: Math.abs(skew) > 0.1 };
      })
      .filter((word) => !word.rotated && word.height > 0);
    pages.push({ number, width: viewport.width, height: viewport.height, lines: toLines(words) });
  }
  return pages;
}

function toLines(words) {
  const rows = [];
  for (const word of words.sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && word.y - row.y < 0.4 * Math.min(word.height, row.height)) row.words.push(word);
    else rows.push({ y: word.y, height: word.height, words: [word] });
  }
  return rows.map(({ y, height, words }) => {
    let text = '';
    const boxes = [];
    let end = null;
    for (const word of words.sort((a, b) => a.x - b.x)) {
      const gap = end === null ? 0 : word.x - end;
      if (gap > word.height) { text += '\t'; boxes.push(null); }
      else if (gap > 0.15 * word.height && !/\s$/.test(text)) { text += ' '; boxes.push(null); }
      const unit = word.width / [...word.text].reduce((sum, c) => sum + relativeWidth(c), 0);
      let x0 = word.x;
      for (const character of word.text) {
        const x1 = x0 + relativeWidth(character) * unit;
        text += character;
        for (let i = 0; i < character.length; i++) boxes.push({ x0, x1, y0: word.y - word.height, y1: word.y });
        x0 = x1;
      }
      end = word.x + word.width;
    }
    return { text, boxes, y, height };
  });
}

// pdf.js gives the width of a whole text item only; this is close enough to mark a part of it.
function relativeWidth(character) {
  if (/[\s.,:;'’|!ijltfrI()[\]/-]/.test(character)) return 0.55;
  return /[A-ZÄÖÜmw%@#]/.test(character) ? 1.25 : 1;
}

// ---------- values printed on the page ----------

const MONTHS = ['jan', 'feb|fév', 'mär|mar|mrz', 'apr|avr', 'mai|may', 'jun|juin', 'jul|juil', 'aug|aoû', 'sep', 'okt|oct', 'nov', 'dez|dec|déc'];
const monthNumber = (name) => MONTHS.findIndex((month) => new RegExp(`^(${month})`, 'i').test(name)) + 1;

function isoDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return [];
  return [`${year.length === 2 ? '20' : ''}${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`];
}

const IBAN_LENGTH = { AT: 20, BE: 16, CH: 21, CZ: 24, DE: 22, DK: 18, ES: 24, FR: 27, GB: 22, IT: 27, LU: 20, NL: 18, PL: 28 };

// The pattern may run into the next word ("... 3201 BIC"), so cut to the length the country uses.
const readIban = ([text]) => [compact(text).slice(0, IBAN_LENGTH[text.slice(0, 2)])];

export function isValidIban(iban) {
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (c) => c.charCodeAt(0) - 55);
  return BigInt(digits) % 97n === 1n;
}

// A printed value can have several readings: "03/04/2025" is 3 April or March 4th, and
// "20 198,00" is 20,198.00 or a quantity of 20 followed by 198.00. Every reading is kept.
const PRINTED = {
  amount: [
    [/(?<![\d.,])(?:\d{1,3}(?:[.,'’ \u00a0\u202f]\d{3})+|\d+)[.,]\d\d(?![.,]?\d)/g, ([text]) => {
      const parts = text.split(/[ \u00a0\u202f]/);
      const starts = parts.map((_, i) => i).filter((i) => i === 0 || !parts[i].startsWith('0')); // "120 000,00" is not 0.00
      return starts.map((i) => Number(parts.slice(i).join('').replace(/\D/g, '')));
    }],
  ],
  date: [
    [/(?<!\d)(\d{4})-(\d\d)-(\d\d)(?!\d)/g, ([, y, m, d]) => isoDate(y, +m, +d)],
    [/(?<![\d.])(\d{1,2})([./-]) ?(\d{1,2})\2 ?(\d{4}|\d\d)(?![\d.])/g, ([, a, separator, b, y]) =>
      separator === '.' ? isoDate(y, +b, +a) : [...isoDate(y, +b, +a), ...isoDate(y, +a, +b)]],
    [/(?<!\d)(\d{1,2})(?:\.|er)? ?(\p{L}{3,9})\.? (\d{4})(?!\d)/gu, ([, d, name, y]) => isoDate(y, monthNumber(name), +d)],
    [/(\p{L}{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?, ?(\d{4})(?!\d)/gu, ([, name, d, y]) => isoDate(y, monthNumber(name), +d)],
  ],
  iban: [
    [/(?<![A-Z0-9])[A-Z]{2}\d\d(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?(?![A-Z0-9])/g, readIban],
  ],
  vatId: [
    [/(?<![A-Z0-9])(?:DE ?\d{3} ?\d{3} ?\d{3}|FR ?[A-Z0-9]{2} ?\d{3} ?\d{3} ?\d{3}|(?:AT ?U|BE|BG|CHE|CY|CZ|DK|EE|EL|ES|FI|GB|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK) ?[A-Z0-9]?\d{7,11}[A-Z]?(?:B\d\d)?)(?! ?[A-Z0-9])/g,
      ([text]) => [compact(text)]],
  ],
  id: [
    [/(?<![\p{L}\d])(?=[\p{L}_/-]*\d)[\p{L}\d]+(?:[./_-]+[\p{L}\d]+)*/gu,
      ([text]) => [compact(text)]],
  ],
};

// "Tax amount 70": only looked for on lines without decimals, because rates and quantities look the same.
const WHOLE_AMOUNT = [[/(?<=[\s:])\d{1,3}(?:[.'’]?\d{3})*(?=(?:,-+)? ?(?:€|EUR)?\s*$)/g, ([text]) => [Number(text.replace(/\D/g, '')) * 100]]];

// Identifiers are also searched literally: they may be printed with odd spacing or break the usual pattern.
export function printedValues(pages, type, expectedId) {
  const literal = expectedId ? [[literalPattern(expectedId), () => [expectedId]]] : [];
  const patterns = [...literal, ...PRINTED[type]];
  const found = [];
  for (const page of pages) {
    page.lines.forEach((line, lineIndex) => {
      let onLine = matchLine(line, patterns);
      if (type === 'amount' && !onLine.length) onLine = matchLine(line, WHOLE_AMOUNT).map((v) => ({ ...v, whole: true }));
      if (type === 'id') {
        const dates = matchLine(line, PRINTED.date);
        onLine = onLine.filter((v) => !dates.some((date) => date.start <= v.start && v.end <= date.end));
      }
      found.push(...onLine.map((v) => ({ ...v, page, line, lineIndex })));
    });
  }
  return addFields(found, type);
}

// All matches on a line from left to right; where two patterns start at the same character, the first counts.
function matchLine(line, patterns) {
  const found = new Map();
  for (const [pattern, read] of patterns) {
    for (const match of line.text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      const readings = read(match);
      if (readings.length && !found.has(start)) found.set(start, { readings, text: match[0], start, end, ...extent(line, start, end) });
    }
  }
  return [...found.values()].sort((a, b) => a.start - b.start);
}

function literalPattern(id) {
  const characters = [...id].map((c) => c.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&'));
  return new RegExp(`(?<![\\p{L}\\d])${characters.join('\\s?')}(?![\\p{L}\\d])`, 'giu');
}

function extent(line, start, end) {
  const boxes = line.boxes.slice(start, end).filter(Boolean);
  return {
    x0: Math.min(...boxes.map((b) => b.x0)), x1: Math.max(...boxes.map((b) => b.x1)),
    y0: Math.min(...boxes.map((b) => b.y0)), y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

// ---------- labels: which field does a printed value stand for? ----------

// First match wins, so "Rechnungssumme netto (zzgl. USt.)" is net, not gross and not tax.
const LABELS = {
  amount: [
    ['other', /einzelpreis|nettopreis|bruttopreis|unit price|zuschl|abschl|rabatt|nachlass|skonto|anzahlung|bereits|bezahlt|position|zwischensumme|versand|fracht|porto|paid|allowance|discount|acompte|remise/i],
    ['due', /zahlbetrag|zu (zahlen|überweisen)|offener|fälliger|restbetrag|(amount|balance) due|(amount|due) payable|[àa] payer/i],
    ['net', /netto|(ohne|exkl\.?|excl\.?) (ust|mwst|umsatz|mehrwert|vat|tax)|(betrag|summe|total).*zzgl|before tax|net (total|amount)|total net|subtotal|\bht\b|hors taxe/i],
    ['gross', /brutto|(gesamt|rechnungs|end)(betrag|beitrag|summe)|(summe|betrag|beitrag|total).*(inkl|incl)|grand total|total amount|invoice total|\bttc\b/i],
    ['tax', /steuer(betrag)?\b|\bust\b|\bmwst\b|\bvat\b|\btva\b|\btax(es)?\b/i],
  ],
  date: [
    ['other', /liefer|leistung|bestell|auftrag|vertrag|zahl|fällig|skonto|zeitraum|druck|deliver|order|due|payment|livraison|échéance|commande/i],
    ['date', /datum|\bdate\b|(rechnung(?!en)|gutschrift|beleg|invoice|facture).*\b(vo[mn]|of|du|issued)\b|(rechnung|\bden)[\s,]*$/i],
  ],
  iban: [['iban', /iban/i]],
  vatId: [
    ['other', /ihre|kunde|käufer|empfänger|customer|buyer|client|acheteur/i],
    ['vatId', /ust|umsatzsteuer|vat|tva/i],
  ],
  id: [
    ['other', /\bzur? |gemäß|bezug|korrigiert|ursprung|ursprüng/i],
    ['number', /((?<!be)rechnungs?|belegs?|gutschrifts?|invoice|facture|avoir|credit note)[\s-]*(nr|nummer|number|no|n°|num)?[\s.:#-]*$/i],
    ['other', /kunde|bestell|auftrag|liefer|vertrag|artikel|customer|order|client|commande/i],
    ['number', /((?<!be)rechnung(?!en)|gutschrift|invoice|facture|avoir|credit note).* (nr|nummer|number|no|n°|num)[\s.:#-]*$/i],
  ],
};

// pdf.js sometimes reads tight kerning as a space ("Br uttosumme"), hence the second try without spaces.
function classify(type, text) {
  if (type === 'amount' && LABELS.amount[0][1].test(text)) return 'other';
  for (const cell of text.split('\t').reverse()) {
    for (const spelling of [cell, cell.replaceAll(' ', '')]) {
      const field = LABELS[type].find(([, pattern]) => pattern.test(spelling))?.[0];
      if (field) return field;
    }
  }
}

// Attaches a field to every printed value: from the text to its left, else from the text above it.
function addFields(values, type) {
  values.forEach((value, i) => {
    const before = value.line.text.slice(0, value.start);
    const previous = values[i - 1]?.line === value.line ? values[i - 1] : null;
    const field = type === 'id'
      ? classify(type, before.replace(/[\s:]+$/, '').split('\t').at(-1))
      : classify(type, before.slice(previous?.end ?? 0));
    if (field === 'tax' && previous && (previous.field ?? 'other') === 'other') {
      value.field = 'other'; // item row: "2  Paper  9.90  19 % VAT  198.00"
    } else if (field) {
      Object.assign(value, { field, near: 'left' });
    } else if (previous?.near === 'left' && type !== 'id') {
      Object.assign(value, { field: previous.field, near: 'left' });
      if (type === 'amount') delete previous.field; // "VAT 7 %  275.00  19.25": the last amount is the one named
    } else {
      Object.assign(value, { field: classifyAbove(value, type), near: 'above' });
    }
  });
  return values;
}

function classifyAbove(value, type) {
  const ownCell = value.line.text.slice(0, value.start).split('\t').at(-1);
  for (let i = value.lineIndex - 1; i >= 0; i--) {
    const line = value.page.lines[i];
    if (value.line.y - line.y > (type === 'amount' ? 10 : 2.5) * value.line.height) return;
    // Item tables also have a column "Nettobetrag"; only a header naming net and gross heads the totals.
    if (type === 'amount' && !(names(line, 'net') && names(line, 'gross'))) continue;
    const cells = [...line.text.matchAll(/[^\t]+/g)].map((m) => ({ text: m[0], ...extent(line, m.index, m.index + m[0].length) }));
    const distance = (cell) => Math.max(0, cell.x0 - value.x1, value.x0 - cell.x1);
    const nearest = cells.sort((a, b) => distance(a) - distance(b))[0];
    if (distance(nearest) < 15 * value.line.height) return classify(type, `${nearest.text} ${ownCell}`);
  }
}
const names = (line, field) => line.text.split('\t').some((cell) => classify('amount', cell) === field);

// ---------- comparison ----------

// Returns one entry per field:
//   found    the XML value is printed on the page
//   differs  another value stands where the page names this field
//   missing  neither the XML value nor a value for this field was found; this is no contradiction
//   absent   the XML does not contain the field
export function compare(invoice, pages) {
  return FIELDS.map(({ key, type }) => {
    const expected = invoice.values[key];
    if (expected === undefined) return { key, type, status: 'absent' };
    const outcome = {
      amount: () => compareAmount(key, Math.abs(expected), pages),
      date: () => compareLabelled(key, expected, printedValues(pages, 'date')),
      id: () => compareLabelled(key, compact(expected), printedValues(pages, 'id', compact(expected))),
      iban: () => compareIdentifier(expected, invoice.buyerIban, printedValues(pages, 'iban', expected), isValidIban),
      vatId: () => compareIdentifier(expected, invoice.buyerVatId, printedValues(pages, 'vatId', expected), () => false),
    }[type]();
    return { key, type, expected, ...outcome };
  });
}

// Credit notes are printed with or without a minus sign, so amounts are compared without sign.
function compareAmount(key, expected, pages) {
  const printed = printedValues(pages, 'amount');
  const hits = printed.filter((v) => v.readings.includes(expected));
  const labelled = hits.filter((v) => v.field === key);
  if (labelled.length) return { status: 'found', at: labelled };

  // Whole numbers may confirm a value but are too common on a page to contradict one.
  const amounts = printed.filter((v) => !v.whole);

  // With several tax rates a page may only print one line per rate.
  const lines = amounts.filter((v) => v.field === key && v.near === 'left');
  if (lines.length > 1 && lines.reduce((sum, v) => sum + v.readings[0], 0) === expected) return { status: 'found', at: lines, sum: true };
  if (lines.length) return { status: 'differs', at: [lines.at(-1)] };

  // If the page names no amount due, its reader pays the gross amount.
  const standsFor = (v) => v.field === key || (key === 'due' && v.field === 'gross');
  const elsewhere = hits.filter((v) => !v.whole);
  if (elsewhere.some(standsFor)) return { status: 'found', at: elsewhere.filter(standsFor) };
  if (elsewhere.length) return { status: 'found', at: elsewhere, unlabelled: true };
  const weaker = amounts.filter(standsFor);
  return weaker.length ? { status: 'differs', at: [weaker.at(-1)] } : { status: 'missing' };
}

function compareLabelled(key, expected, printed) {
  const hits = printed.filter((v) => v.readings.includes(expected));
  const named = printed.filter((v) => v.field === key);
  const labelled = hits.filter((v) => v.field === key);
  if (labelled.length) return { status: 'found', at: labelled };
  if (named.length) return { status: 'differs', at: [named[0]] };
  return hits.length ? { status: 'found', at: hits, unlabelled: true } : { status: 'missing' };
}

// A valid IBAN is recognisable without a label; anything else needs one to count as a contradiction.
function compareIdentifier(expected, buyers, printed, isUnmistakable) {
  const isExpected = (v) => v.readings.includes(expected);
  const sellers = printed.filter((v) => v.field !== 'other');
  if (sellers.some(isExpected)) return { status: 'found', at: sellers.filter(isExpected) };
  const others = sellers.filter((v) => !v.readings.includes(buyers) && (v.field || isUnmistakable(v.readings[0])));
  if (others.length) return { status: 'differs', at: others };
  return printed.some(isExpected) ? { status: 'found', at: printed.filter(isExpected), unlabelled: true } : { status: 'missing' };
}
