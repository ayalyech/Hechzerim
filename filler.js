/*
 * כוח לעובדים - החזרים: לוגיקה משותפת (ללא תלות בממשק).
 * - קטלוג סוגי ההחזר ותעריפים
 * - מילוי טופס ההחזרים הארגוני (xlsx) – רק תאי הקלט משתנים
 * - שמות קבצים לחשבוניות, חישוב החזר משוער
 * עובד גם בדפדפן (window.Kabalot) וגם ב-Node (module.exports) לבדיקות.
 */
(function (root) {
  'use strict';

  const TRAVEL_TYPES = ['תחבורה ציבורית', 'נסיעות', 'נסיעות (שטח)', 'חנייה'];
  const EXPENSE_TYPES = ['כיבוד', 'הדפסות/צילומים', 'משרדיות', 'דואר ושליחויות', 'הוצאה אחרת'];
  const KM_TYPES = ['נסיעות', 'נסיעות (שטח)'];
  const HEBREW_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
  const MONTHLY_OFFSET = 246;
  const FORM_ROWS = 50;
  const FIRST_ROW = 5;
  const STATUSES = { PENDING: 'ממתין להגשה', SUBMITTED: 'הוגש', APPROVED: 'אושר', PAID: 'שולם' };

  const sheetOf = (type) => (TRAVEL_TYPES.includes(type) ? 'TRAVEL' : 'EXPENSE');
  const usesKm = (type) => KM_TYPES.includes(type);
  const needsReceipt = (type) => !usesKm(type);

  /** תעריף לק"מ לפי הנוהל: עד 31.12.2026 – 0.90; מ-2027 – 1.20 (רגיל) / 1.50 (שטח). */
  function kmRate(type, year) {
    if (year <= 2026) return 0.9;
    return type === 'נסיעות (שטח)' ? 1.5 : 1.2;
  }

  /** date = "YYYY-MM-DD" */
  const yearOf = (date) => parseInt(date.slice(0, 4), 10);
  const monthKey = (date) => date.slice(0, 7); // "YYYY-MM"

  function refund(r) {
    return usesKm(r.type) ? (r.km || 0) * kmRate(r.type, yearOf(r.date)) : (r.cost || 0);
  }

  /** החזר משוער לפי כללי הטופס: נסיעות פחות קיזוז חודשי (לא פחות מ-0) + הוצאות. */
  function estimate(records, jobPercent) {
    const travel = records.filter((r) => sheetOf(r.type) === 'TRAVEL');
    const travelSum = travel.reduce((s, r) => s + refund(r), 0);
    const months = new Set(travel.map((r) => monthKey(r.date))).size;
    const offset = MONTHLY_OFFSET * jobPercent * months;
    const travelAfter = travelSum > 0 ? Math.max(0, travelSum - offset) : 0;
    const expenses = records.filter((r) => sheetOf(r.type) === 'EXPENSE').reduce((s, r) => s + (r.cost || 0), 0);
    return { travel: travelSum, offset, travelAfter, expenses, total: travelAfter + expenses, months };
  }

  /** "נ-03 - 03-12-2026.png" – נ/ה לפי הגיליון, מספר השורה בעמודה "שורה", תאריך, סיומת. */
  function attachmentName(sheet, row, date, ext) {
    const code = (sheet === 'TRAVEL' ? 'נ' : 'ה') + '-' + String(row).padStart(2, '0');
    const [y, m, d] = date.split('-');
    const cleanExt = (ext || 'jpg').replace(/[^A-Za-z0-9]/g, '').toLowerCase() || 'jpg';
    return `${code} - ${d}-${m}-${y}.${cleanExt}`;
  }

  // ------------------------------------------------------------------ xlsx

  const esc = (s) =>
    String(s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function num(v) {
    if (!isFinite(v)) return '0';
    const r = Math.round(v * 10000) / 10000;
    return String(r);
  }

  /** מספר סידורי של תאריך באקסל. */
  function excelSerial(date) {
    const [y, m, d] = date.split('-').map(Number);
    return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  }

  function attr(tag, name) {
    const m = new RegExp('\\s' + reEsc(name) + '="([^"]*)"').exec(tag);
    return m ? m[1] : '';
  }

  function replaceCell(xml, ref, build) {
    const re = new RegExp('<c r="' + reEsc(ref) + '"(?=[\\s/>])([^>]*?)(/>|>[\\s\\S]*?</c>)');
    const m = re.exec(xml);
    if (!m) throw new Error('התא ' + ref + ' לא נמצא בתבנית');
    const sm = /\ss="(\d+)"/.exec(m[1]);
    return xml.slice(0, m.index) + build(sm ? sm[1] : null) + xml.slice(m.index + m[0].length);
  }
  const sAttr = (s) => (s != null ? ` s="${s}"` : '');
  const setText = (xml, ref, value) =>
    replaceCell(xml, ref, (s) => `<c r="${ref}"${sAttr(s)} t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`);
  const setNumber = (xml, ref, value) => replaceCell(xml, ref, (s) => `<c r="${ref}"${sAttr(s)}><v>${num(value)}</v></c>`);

  /** חלק מתאי התאריך בתבנית בעיצוב "כללי" – יוצרים עותק של העיצוב עם תבנית תאריך. */
  function StyleBook(stylesXml) {
    const m = /<cellXfs count="\d+">([\s\S]*?)<\/cellXfs>/.exec(stylesXml);
    if (!m) throw new Error('styles.xml: cellXfs not found');
    const xfs = m[1].match(/<xf\b[^>]*\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g) || [];
    const original = xfs.length;
    const cache = {};
    return {
      dateStyleFor(style) {
        const i = parseInt(style || '0', 10);
        if (!(i in xfs)) return i;
        const fm = /numFmtId="(\d+)"/.exec(xfs[i]);
        if (fm && fm[1] === '14') return i;
        if (cache[i] == null) {
          let clone = xfs[i].replace(/numFmtId="\d+"/, 'numFmtId="14"');
          clone = /applyNumberFormat/.test(clone)
            ? clone.replace(/applyNumberFormat="\d"/, 'applyNumberFormat="1"')
            : clone.replace('<xf ', '<xf applyNumberFormat="1" ');
          xfs.push(clone);
          cache[i] = xfs.length - 1;
        }
        return cache[i];
      },
      xml() {
        if (xfs.length === original) return stylesXml;
        return stylesXml.slice(0, m.index) + `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>` +
          stylesXml.slice(m.index + m[0].length);
      },
    };
  }

  function setDate(xml, ref, date, styles) {
    return replaceCell(xml, ref, (s) => `<c r="${ref}" s="${styles.dateStyleFor(s)}"><v>${excelSerial(date)}</v></c>`);
  }

  /**
   * ממלא את הטופס. header = {name, role, jobPercent, month (1-12), year}
   * מחזיר { blob/uint8 של xlsx, rows: Map(id -> {sheet,row}) }
   */
  async function fillForm(JSZip, templateData, header, records, outputType) {
    const sorted = records.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.serial || 0) - (b.serial || 0)));
    const travel = sorted.filter((r) => sheetOf(r.type) === 'TRAVEL');
    const expenses = sorted.filter((r) => sheetOf(r.type) === 'EXPENSE');
    if (travel.length > FORM_ROWS) throw Object.assign(new Error(`ב"החזרי נסיעות" יש ${travel.length} רשומות, והטופס מכיל ${FORM_ROWS} שורות בלבד.`), { tooMany: true });
    if (expenses.length > FORM_ROWS) throw Object.assign(new Error(`ב"החזרי הוצאות" יש ${expenses.length} רשומות, והטופס מכיל ${FORM_ROWS} שורות בלבד.`), { tooMany: true });

    const zip = await JSZip.loadAsync(templateData);
    const read = async (p) => {
      const f = zip.file(p);
      if (!f) throw new Error('חסר בתבנית: ' + p);
      return f.async('string');
    };

    const workbook = await read('xl/workbook.xml');
    const rels = await read('xl/_rels/workbook.xml.rels');
    const targets = {};
    (rels.match(/<Relationship\b[^>]*>/g) || []).forEach((t) => (targets[attr(t, 'Id')] = attr(t, 'Target')));
    const sheetPath = {};
    (workbook.match(/<sheet\b[^>]*>/g) || []).forEach((t) => {
      let p = (targets[attr(t, 'r:id')] || '').replace(/^\//, '');
      if (!p.startsWith('xl/')) p = 'xl/' + p;
      sheetPath[unesc(attr(t, 'name'))] = p;
    });
    const sp = (name) => {
      if (!sheetPath[name]) throw new Error(`לא נמצא הגיליון "${name}" בתבנית`);
      return sheetPath[name];
    };
    const summaryPath = sp('גיליון מסכם');
    const travelPath = sp('החזרי נסיעות');
    const expensePath = sp('החזרי הוצאות');

    const styles = StyleBook(await read('xl/styles.xml'));
    const rows = {};

    // ---- גיליון מסכם
    let s = await read(summaryPath);
    s = setText(s, 'E4', HEBREW_MONTHS[header.month - 1]);
    s = setNumber(s, 'H4', header.year);
    if (header.name) s = setText(s, 'C8', header.name);
    if (header.role) s = setText(s, 'F8', header.role);
    s = setNumber(s, 'I8', header.jobPercent);
    if (!/<sheetView\b[^>]*tabSelected/.test(s)) s = s.replace(/<sheetView\b/, '<sheetView tabSelected="1"');

    // ---- החזרי נסיעות
    let t = await read(travelPath);
    travel.forEach((r, i) => {
      const row = FIRST_ROW + i;
      t = setText(t, 'B' + row, r.type);
      t = setDate(t, 'C' + row, r.date, styles);
      if (r.description) t = setText(t, 'D' + row, r.description);
      if (r.origin) t = setText(t, 'E' + row, r.origin);
      if (r.destination) t = setText(t, 'F' + row, r.destination);
      t = usesKm(r.type) ? setNumber(t, 'G' + row, r.km || 0) : setNumber(t, 'H' + row, r.cost || 0);
      rows[r.id] = { sheet: 'TRAVEL', row: i + 1 };
    });

    // ---- החזרי הוצאות
    let x = await read(expensePath);
    expenses.forEach((r, i) => {
      const row = FIRST_ROW + i;
      x = setText(x, 'B' + row, r.type);
      x = setDate(x, 'C' + row, r.date, styles);
      if (r.description) x = setText(x, 'D' + row, r.description);
      if (r.budget) x = setText(x, 'E' + row, r.budget);
      x = setNumber(x, 'F' + row, r.cost || 0);
      rows[r.id] = { sheet: 'EXPENSE', row: i + 1 };
    });

    const updated = { [summaryPath]: s, [travelPath]: t, [expensePath]: x };
    const FORMULA_CACHE = /(<f\b[^>]*\/>|<f\b[^>]*>[^<]*<\/f>)(?:<v>[^<]*<\/v>|<v\/>)/g;
    for (const name of Object.keys(sheetPath)) {
      const p = sheetPath[name];
      let xml = updated[p] != null ? updated[p] : await read(p);
      if (p !== summaryPath) xml = xml.replace(/ tabSelected="1"/g, '');
      xml = xml.replace(FORMULA_CACHE, '$1'); // בלי תוצאות שמורות ישנות – חישוב מחדש בפתיחה
      zip.file(p, xml);
    }
    zip.file('xl/styles.xml', styles.xml());
    zip.file('xl/workbook.xml', workbook
      .replace(/<calcPr([^>]*?)\/>/, (m0, a) => (/fullCalcOnLoad/.test(a) ? m0 : `<calcPr${a} fullCalcOnLoad="1"/>`))
      .replace(/activeTab="\d+"/, 'activeTab="0"'));
    if (zip.file('xl/calcChain.xml')) {
      zip.remove('xl/calcChain.xml');
      zip.file('[Content_Types].xml', (await read('[Content_Types].xml')).replace(/<Override PartName="\/xl\/calcChain.xml"[^>]*\/>/, ''));
      zip.file('xl/_rels/workbook.xml.rels', rels.replace(/<Relationship\b[^>]*Target="calcChain.xml"[^>]*\/>/, ''));
    }
    const data = await zip.generateAsync({ type: outputType || 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    return { data, rows };
  }

  const api = {
    TRAVEL_TYPES, EXPENSE_TYPES, KM_TYPES, HEBREW_MONTHS, MONTHLY_OFFSET, FORM_ROWS, STATUSES,
    sheetOf, usesKm, needsReceipt, kmRate, refund, estimate, monthKey, attachmentName, excelSerial, fillForm,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Kabalot = api;
})(typeof window !== 'undefined' ? window : globalThis);
