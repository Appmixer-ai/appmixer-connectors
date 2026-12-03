'use strict';

const lib = require('../../lib');

// A DATEV-Format booking batch (EXTF Buchungsstapel): line 1 the header (31 fields), line 2 the
// column names, then one line per booking. Semicolon-separated, CRLF, decimal comma, text in
// double quotes. The document date (Belegdatum) is DDMM; its year comes from the header dates.
// https://developer.datev.de/en/file-formats/details/datev-format/getting-started
// Column names as in DATEV's sample file of format version 13 (125 columns).

const MAX_RECORDS = 99999;
const BOM = '\uFEFF';

const COLUMNS = [
    'Umsatz (ohne Soll/Haben-Kz)', 'Soll/Haben-Kennzeichen', 'WKZ Umsatz', 'Kurs', 'Basisumsatz',
    'WKZ Basisumsatz', 'Konto', 'Gegenkonto (ohne BU-Schlüssel)', 'BU-Schlüssel', 'Belegdatum',
    'Belegfeld 1', 'Belegfeld 2', 'Skonto', 'Buchungstext', 'Postensperre', 'Diverse Adressnummer',
    'Geschäftspartnerbank', 'Sachverhalt', 'Zinssperre', 'Beleglink', 'Beleginfo – Art 1',
    'Beleginfo – Inhalt 1', 'Beleginfo – Art 2', 'Beleginfo – Inhalt 2', 'Beleginfo – Art 3',
    'Beleginfo – Inhalt 3', 'Beleginfo – Art 4', 'Beleginfo – Inhalt 4', 'Beleginfo – Art 5',
    'Beleginfo – Inhalt 5', 'Beleginfo – Art 6', 'Beleginfo – Inhalt 6', 'Beleginfo – Art 7',
    'Beleginfo – Inhalt 7', 'Beleginfo – Art 8', 'Beleginfo – Inhalt 8', 'KOST1 – Kostenstelle',
    'KOST2 – Kostenstelle', 'Kost Menge', 'EU-Land u. USt-IdNr.', 'EU-Steuersatz', 'Abw. Versteuerungsart',
    'Sachverhalt L+L', 'Funktionsergänzung L+L', 'BU 49 Hauptfunktionstyp', 'BU 49 Hauptfunktionsnummer',
    'BU 49 Funktionsergänzung', 'Zusatzinformation – Art 1', 'Zusatzinformation – Inhalt 1',
    'Zusatzinformation – Art 2', 'Zusatzinformation – Inhalt 2', 'Zusatzinformation – Art 3',
    'Zusatzinformation – Inhalt 3', 'Zusatzinformation – Art 4', 'Zusatzinformation – Inhalt 4',
    'Zusatzinformation – Art 5', 'Zusatzinformation – Inhalt 5', 'Zusatzinformation – Art 6',
    'Zusatzinformation – Inhalt 6', 'Zusatzinformation – Art 7', 'Zusatzinformation – Inhalt 7',
    'Zusatzinformation – Art 8', 'Zusatzinformation – Inhalt 8', 'Zusatzinformation – Art 9',
    'Zusatzinformation – Inhalt 9', 'Zusatzinformation – Art 10', 'Zusatzinformation – Inhalt 10',
    'Zusatzinformation – Art 11', 'Zusatzinformation – Inhalt 11', 'Zusatzinformation – Art 12',
    'Zusatzinformation – Inhalt 12', 'Zusatzinformation – Art 13', 'Zusatzinformation – Inhalt 13',
    'Zusatzinformation – Art 14', 'Zusatzinformation – Inhalt 14', 'Zusatzinformation – Art 15',
    'Zusatzinformation – Inhalt 15', 'Zusatzinformation – Art 16', 'Zusatzinformation – Inhalt 16',
    'Zusatzinformation – Art 17', 'Zusatzinformation – Inhalt 17', 'Zusatzinformation – Art 18',
    'Zusatzinformation – Inhalt 18', 'Zusatzinformation – Art 19', 'Zusatzinformation – Inhalt 19',
    'Zusatzinformation – Art 20', 'Zusatzinformation – Inhalt 20', 'Stück', 'Gewicht', 'Zahlweise',
    'Forderungsart', 'Veranlagungsjahr', 'Zugeordnete Fälligkeit', 'Skontotyp', 'Auftragsnummer',
    'Buchungstyp', 'USt-Schlüssel (Anzahlungen)', 'EU-Mitgliedstaat (Anzahlungen)',
    'Sachverhalt L+L (Anzahlungen)', 'EU-Steuersatz (Anzahlungen)', 'Erlöskonto (Anzahlungen)',
    'Herkunft-Kz', 'Leerfeld', 'KOST-Datum', 'SEPA-Mandatsreferenz', 'Skontosperre', 'Gesellschaftername',
    'Beteiligtennummer', 'Identifikationsnummer', 'Zeichnernummer', 'Postensperre bis', 'Bezeichnung',
    'Kennzeichen', 'Festschreibung', 'Leistungsdatum', 'Datum Zuord.', 'Fälligkeit', 'Generalumkehr',
    'Steuersatz', 'Land', 'Abrechnungsreferent', 'BVV-Position', 'EU-Mitgliedstaat u. UStID (Ursprung)',
    'EU-Steuersatz (Ursprung)', 'Abw. Skontokonto'
];

const COLUMN = {
    amount: 0,
    debitCredit: 1,
    account: 6,
    contraAccount: 7,
    buKey: 8,
    documentDate: 9,
    documentNumber: 10,
    documentNumber2: 11,
    postingText: 13,
    documentLink: 19,
    costCenter1: 36,
    costCenter2: 37
};

const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const quote = (text) => '"' + String(text).replace(/"/g, '""') + '"';

/**
 * A date input as YYYY-MM-DD. Accepts YYYY-MM-DD, an ISO date-time and yyyymmdd.
 * @param {*} value
 * @returns {string|null}
 */
const toDate = (value) => {

    if (value === undefined || value === null || value === '') {
        return null;
    }
    const text = String(value).trim();
    let match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text) || /^(\d{4})(\d{2})(\d{2})$/.exec(text);
    if (!match) {
        return null;
    }
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    if (date.getUTCFullYear() !== Number(match[1]) || date.getUTCMonth() !== Number(match[2]) - 1
        || date.getUTCDate() !== Number(match[3])) {
        return null;
    }
    return match[1] + '-' + match[2] + '-' + match[3];
};

const compact = (date) => date.replace(/-/g, '');

/**
 * The last day of a fiscal year that starts on the given day (twelve months).
 * @param {string} start YYYY-MM-DD
 * @returns {string}
 */
const fiscalYearEnd = (start) => {

    const [year, month, day] = start.split('-').map(Number);
    const end = new Date(Date.UTC(year + 1, month - 1, day));
    end.setUTCDate(end.getUTCDate() - 1);
    return end.toISOString().slice(0, 10);
};

/**
 * An amount as DATEV writes it: positive, two decimals, decimal comma.
 * @param {*} value
 * @returns {string|null}
 */
const toAmount = (value) => {

    let number = value;
    if (typeof value === 'string') {
        const text = value.trim();
        number = /^\d+,\d{1,2}$/.test(text) ? Number(text.replace(',', '.')) : Number(text);
    }
    if (typeof number !== 'number' || !Number.isFinite(number) || number <= 0 || number >= 1e10) {
        return null;
    }
    return number.toFixed(2).replace('.', ',');
};

/**
 * One booking as a line of 125 fields.
 * @param {object} context
 * @param {object} booking
 * @param {number} index
 * @param {{ from: string, to: string }} range
 * @returns {string}
 */
const bookingLine = (context, booking, index, range) => {

    const where = 'Booking ' + (index + 1) + ': ';
    const fail = (message) => {
        throw new context.CancelError(where + message);
    };
    if (!booking || typeof booking !== 'object' || Array.isArray(booking)) {
        fail('must be an object.');
    }
    const optionalText = (name, max, pattern, hint) => {
        const value = booking[name];
        if (value === undefined || value === null || value === '') {
            return '';
        }
        const text = String(value);
        if (/[\r\n]/.test(text)) {
            fail(name + ' must not contain line breaks.');
        }
        if (text.length > max) {
            fail(name + ' must have at most ' + max + ' characters.');
        }
        if (pattern && !pattern.test(text)) {
            fail(name + ' ' + hint);
        }
        return quote(text);
    };

    const fields = new Array(COLUMNS.length).fill('');

    const amount = toAmount(booking.amount);
    if (!amount) {
        fail('amount must be a positive number (use debitCredit for the direction).');
    }
    fields[COLUMN.amount] = amount;

    const debitCredit = String(booking.debitCredit || '').toUpperCase();
    if (debitCredit !== 'S' && debitCredit !== 'H') {
        fail('debitCredit must be "S" (debit, Soll) or "H" (credit, Haben).');
    }
    fields[COLUMN.debitCredit] = quote(debitCredit);

    for (const name of ['account', 'contraAccount']) {
        const text = booking[name] === undefined || booking[name] === null ? '' : String(booking[name]).trim();
        if (!/^\d{1,9}$/.test(text)) {
            fail(name + ' must be an account number of 1 to 9 digits.');
        }
        fields[COLUMN[name]] = text;
    }

    if (booking.buKey !== undefined && booking.buKey !== null && booking.buKey !== '') {
        const buKey = String(booking.buKey).trim();
        if (!/^\d{1,4}$/.test(buKey)) {
            fail('buKey must be a BU key of 1 to 4 digits.');
        }
        fields[COLUMN.buKey] = quote(buKey);
    }

    const documentDate = toDate(booking.documentDate);
    if (!documentDate) {
        fail('documentDate must be a date (YYYY-MM-DD).');
    }
    if (documentDate < range.from || documentDate > range.to) {
        fail('documentDate ' + documentDate + ' is outside the batch period ' + range.from + ' to ' + range.to + '.');
    }
    fields[COLUMN.documentDate] = documentDate.slice(8, 10) + documentDate.slice(5, 7);

    fields[COLUMN.documentNumber] = optionalText('documentNumber', 36, /^[A-Za-z0-9$&%*+\-/]*$/,
        'may contain only letters A-Z, digits and $ & % * + - /.');
    fields[COLUMN.documentNumber2] = optionalText('documentNumber2', 12);
    fields[COLUMN.postingText] = optionalText('postingText', 60);
    fields[COLUMN.costCenter1] = optionalText('costCenter1', 36);
    fields[COLUMN.costCenter2] = optionalText('costCenter2', 36);

    if (booking.documentLink !== undefined && booking.documentLink !== null && booking.documentLink !== '') {
        const link = String(booking.documentLink).trim();
        const value = GUID_PATTERN.test(link) ? 'BEDI "' + link + '"' : link;
        if (value.length > 210 || /[\r\n]/.test(value)) {
            fail('documentLink must have at most 210 characters and no line breaks.');
        }
        fields[COLUMN.documentLink] = quote(value);
    }

    return fields.join(';');
};

/**
 * The header line (31 fields).
 * @param {object} options
 * @returns {string}
 */
const headerLine = ({
    consultantNumber, clientNumber, fiscalYearStart, accountLength, from, to, label, currency, chartOfAccounts, now
}) => {

    const created = now.toISOString().replace(/[-:TZ.]/g, '').slice(0, 17);
    return [
        quote('EXTF'), // 1 format identifier
        700, // 2 version number
        21, // 3 data category: Buchungsstapel
        quote('Buchungsstapel'), // 4 format name
        13, // 5 format version
        created, // 6 created at (YYYYMMDDHHMMSSFFF)
        '', // 7 imported (set by DATEV)
        quote(''), // 8 origin (replaced by DATEV on import)
        quote('Appmixer'), // 9 exported by
        quote(''), // 10 imported by (set by DATEV)
        consultantNumber, // 11 consultant number
        clientNumber, // 12 client number
        compact(fiscalYearStart), // 13 fiscal year start
        accountLength, // 14 account length
        compact(from), // 15 date from
        compact(to), // 16 date to
        quote(label), // 17 label
        quote(''), // 18 dictation code
        1, // 19 booking type: financial accounting
        0, // 20 accounting purpose: independent
        0, // 21 lock (Festschreibung): no, the tax advisor can still edit the bookings
        quote(currency), // 22 currency
        '', // 23 reserved
        quote(''), // 24 derivative code
        '', // 25 reserved
        '', // 26 reserved
        quote(chartOfAccounts || ''), // 27 chart of accounts (SKR)
        '', // 28 industry solution ID
        '', // 29 reserved
        quote(''), // 30 reserved
        quote('') // 31 application information
    ].join(';');
};

module.exports = {

    COLUMNS,
    headerLine,
    bookingLine,
    toAmount,
    toDate,

    async receive(context) {

        const {
            bookings: rawBookings, fiscalYearStart: rawFiscalYearStart, accountLength: rawAccountLength,
            dateFrom, dateTo, label: rawLabel, currency: rawCurrency, chartOfAccounts: rawChart, fileName: rawFileName
        } = context.messages.in.content;

        if (rawBookings === undefined || rawBookings === null || rawBookings === '') {
            throw new context.CancelError('Bookings is required!');
        }
        if (!rawFiscalYearStart) {
            throw new context.CancelError('Fiscal Year Start is required!');
        }
        if (rawAccountLength === undefined || rawAccountLength === null || rawAccountLength === '') {
            throw new context.CancelError('Account Length is required!');
        }

        let bookings = rawBookings;
        if (typeof bookings === 'string') {
            try {
                bookings = JSON.parse(bookings);
            } catch (e) {
                throw new context.CancelError('Bookings must be a JSON array of bookings.');
            }
        }
        if (!Array.isArray(bookings) || bookings.length === 0) {
            throw new context.CancelError('Bookings must be a non-empty JSON array of bookings.');
        }
        if (bookings.length > MAX_RECORDS) {
            throw new context.CancelError('A booking batch holds at most ' + MAX_RECORDS + ' bookings; split them into several files.');
        }

        const fiscalYearStart = toDate(rawFiscalYearStart);
        if (!fiscalYearStart) {
            throw new context.CancelError('Fiscal Year Start must be a date (YYYY-MM-DD or yyyymmdd).');
        }
        const accountLength = Number(rawAccountLength);
        if (!Number.isInteger(accountLength) || accountLength < 4 || accountLength > 8) {
            throw new context.CancelError('Account Length must be a whole number from 4 to 8.');
        }

        const documentDates = bookings.map(booking => toDate(booking && booking.documentDate)).filter(Boolean).sort();
        const from = dateFrom ? toDate(dateFrom) : documentDates[0];
        const to = dateTo ? toDate(dateTo) : documentDates[documentDates.length - 1];
        if (!from || !to) {
            throw new context.CancelError('Date From and Date To must be dates (YYYY-MM-DD); when empty, every booking needs a documentDate.');
        }
        if (from > to) {
            throw new context.CancelError('Date From must not be after Date To.');
        }
        const yearEnd = fiscalYearEnd(fiscalYearStart);
        if (from < fiscalYearStart || to > yearEnd) {
            throw new context.CancelError('The batch period ' + from + ' to ' + to + ' must lie in the fiscal year '
                + fiscalYearStart + ' to ' + yearEnd + '. Create one file per fiscal year.');
        }

        const label = rawLabel ? String(rawLabel) : 'Buchungsstapel';
        if (label.length > 30 || /[\r\n]/.test(label)) {
            throw new context.CancelError('Label must have at most 30 characters and no line breaks.');
        }
        const currency = rawCurrency ? String(rawCurrency).trim().toUpperCase() : 'EUR';
        if (!/^[A-Z]{3}$/.test(currency)) {
            throw new context.CancelError('Currency must be a 3-letter currency code such as EUR.');
        }
        const chartOfAccounts = rawChart === undefined || rawChart === null || rawChart === ''
            ? '' : String(rawChart).trim().padStart(2, '0');
        if (chartOfAccounts && !/^\d{2}$/.test(chartOfAccounts)) {
            throw new context.CancelError('Chart of Accounts must be two digits, for example 03.');
        }

        const baseName = rawFileName
            ? String(rawFileName).trim().replace(/^EXTF_/i, '').replace(/\.csv$/i, '')
            : 'Buchungsstapel_' + compact(from) + '_' + compact(to);
        if (!/^[A-Za-z0-9_-]{1,51}$/.test(baseName)) {
            throw new context.CancelError('File Name may have at most 51 letters, digits, "-" and "_".');
        }
        const fileName = 'EXTF_' + baseName + '.csv';

        const { consultantNumber, clientNumber } = lib.clientIdentity(context);
        const range = { from, to };
        const lines = [
            headerLine({
                consultantNumber, clientNumber, fiscalYearStart, accountLength, from, to,
                label, currency, chartOfAccounts, now: new Date()
            }),
            COLUMNS.join(';'),
            ...bookings.map((booking, index) => bookingLine(context, booking, index, range))
        ];
        const content = Buffer.from(BOM + lines.join('\r\n') + '\r\n', 'utf8');

        const file = await context.saveFileStream(fileName, content);
        return context.sendJson({
            fileId: file.fileId,
            fileName,
            numberOfRecords: bookings.length,
            dateFrom: from,
            dateTo: to,
            fiscalYearStart
        }, 'out');
    }
};
