/**
 * verifyChartTools.mjs — StockMind's instrument bar and its TOOLS drawer (spec Section 241)
 *
 *   - the bar keeps what changes on nearly every visit: the instrument, its exchange, the live price,
 *     the NOT SAVED badge, the one primary act, and one line saying what money is in effect
 *   - TOOLS is a drawer beside the content, closed by default, holding the money, the data for this
 *     chart, the news and the direction filter, each control moved and none removed (I11)
 *   - every control exists exactly once, on the side it belongs to
 *   - the notes about the candles in view stay on the page
 *
 * The model is run; the page is read as source for what a render cannot show.
 */
import fs from 'fs';
import {
  TOOLS_OPEN_BY_DEFAULT, TOOLS_LABEL, TOOLS_HINT, TOOLS_SECTIONS, toolsSummary,
} from '../src/pages/StockMind/toolsModel.js';
import { riskBudget } from '../src/pages/StockMind/positionMath.js';

let pass = 0;
let fail = 0;
const check = (label, ok, detail) => {
  if (ok) { pass += 1; console.log(`  PASS  ${label}`); } else { fail += 1; console.log(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`); }
};
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length)).replace(/(^|[^:])\/\/[^\r\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
const sm = strip(fs.readFileSync(new URL('../src/pages/StockMind/StockMind.jsx', import.meta.url), 'utf8'));

console.log('\nStockMind - the instrument bar and TOOLS\n');

console.log('--- the model ---');
check('TOOLS is closed by default (238.3)', TOOLS_OPEN_BY_DEFAULT === false);
check('the toggle says what it does in both states', TOOLS_LABEL.closed === '⚙ TOOLS' && /CLOSE/.test(TOOLS_LABEL.open) && Object.isFrozen(TOOLS_LABEL));
check('its hint says the chart narrows while it is open', /narrows/.test(TOOLS_HINT) && /widens/.test(TOOLS_HINT));
check('three sections, in order: money, data for this chart, news', TOOLS_SECTIONS.map((s) => s.id).join() === 'money,data,news'
  && TOOLS_SECTIONS.every((s) => s.label && s.hint) && Object.isFrozen(TOOLS_SECTIONS));
const ok = toolsSummary(riskBudget(100000, 1, 1500, null));
check('the money in effect, in one line: the amount at risk and where it comes from', ok.tone === 'muted'
  && ok.text === `${(1000).toLocaleString()} at risk: 1% of ${(100000).toLocaleString()}`, ok.text);
const noCap = toolsSummary(riskBudget('', 1, 1500, null));
check('no capital: the line says what is missing, and warns', noCap.tone === 'warn' && /capital/.test(noCap.text));
const noRisk = toolsSummary(riskBudget(100000, 0, 1500, null));
check('no risk: the same', noRisk.tone === 'warn' && /risk/.test(noRisk.text));
check('nothing at all reads as "set it in TOOLS", never as a number', toolsSummary(null).tone === 'warn'
  && /TOOLS/.test(toolsSummary(null).text) && toolsSummary({ ok: true, amount: NaN, capital: 5, pct: 1 }).tone === 'warn');
check('no sentence prints undefined or NaN, or invites a trade', [ok, noCap, noRisk, toolsSummary(null)]
  .every((v) => !/undefined|NaN|\b(buy|sell|order)\b/i.test(v.text)));

console.log('\n--- the page: state and placement ---');
check('the drawer state starts from the model', /const \[toolsOpen, setToolsOpen\] = useState\(TOOLS_OPEN_BY_DEFAULT\);/.test(sm));
check('the summary is the model\'s, from the same budget the drawer shows', /const summary = toolsSummary\(budget\);/.test(sm));
const iRow = sm.indexOf("<div style={{ flex: 1, display: 'flex', minHeight: 0 }}>");
const iCol = sm.indexOf("<div style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: '20px'");
const iAside = sm.indexOf('<aside id="stockmind-tools"');
const iFoot = sm.indexOf('<footer');
check('the content sits in a row, and can narrow (minWidth: 0)', iRow > 0 && iCol > iRow);
check('the drawer is beside the content, not inside its scroll and not over it', iAside > iCol && iAside < iFoot
  && sm.slice(iCol, iAside).includes("tab === 'setup' && (") && !/position:\s*'(absolute|fixed)'/.test(sm.slice(iAside, iFoot)));
check('it renders only where the bar does, and only while open', /\{showsInstrumentForm\(tab\) && toolsOpen && \(\s*<aside id="stockmind-tools"/.test(sm));
check('it has a width ceiling, so a narrow window keeps most of its chart', /width: 'min\(360px, 45%\)', flexShrink: 0, overflow: 'auto'/.test(sm));
check('it closes from inside, and the toggle names what it controls',
  /onClick=\{\(\) => setToolsOpen\(false\)\}\s*aria-label="Close tools"/.test(sm)
  && /aria-expanded=\{toolsOpen\} aria-controls="stockmind-tools"\s*onClick=\{\(\) => setToolsOpen\(\(o\) => !o\)\} title=\{TOOLS_HINT\}/.test(sm)
  && /\{toolsOpen \? TOOLS_LABEL\.open : TOOLS_LABEL\.closed\}/.test(sm));

console.log('\n--- every control once, on its side ---');
const iBar = sm.indexOf('showsInstrumentForm(tab) && (<>');
const iBarEnd = sm.indexOf('</>)}', iBar);
const bar = sm.slice(iBar, iBarEnd);
const drawer = sm.slice(iAside, sm.indexOf('</aside>', iAside));
const once = (re) => (sm.match(new RegExp(re, 'g')) || []).length === 1;
for (const [what, re] of [['the instrument search', 'id="stockmind-symbol"'], ['the exchange', 'id="stockmind-exchange"'],
  ['live prices', '<KiteLive currentUser=\\{currentUser\\}'], ['Generate Signals', "'⚡ Generate Signals'"],
  ['the TOOLS toggle', 'aria-controls="stockmind-tools"']]) {
  check(`the bar holds ${what}, once`, once(re) && new RegExp(re).test(bar));
}
check('the bar holds the NOT SAVED badge', /badge\.show && \(/.test(bar));
check('the bar says why Generate Signals is greyed, or else the money in effect',
  /\{cannotPredict \|\| summary\.text\}/.test(bar) && /disabled=\{!!cannotPredict\}/.test(bar));
for (const [what, re] of [['capital', 'id="stockmind-capital"'], ['risk %', 'id="stockmind-risk"'], ['the base price', 'id="stockmind-base"'],
  ['from disk', 'onClick=\\{\\(\\) => loadBars\\(false\\)\\}'], ['fetch to view', 'onClick=\\{\\(\\) => loadBars\\(true, false\\)\\}'],
  ['fetch and keep', 'onClick=\\{\\(\\) => loadBars\\(true, true\\)\\}'], ['the Kite fetch', '<KiteFetch currentUser=\\{currentUser\\}'],
  ['save', "setDsMode\\(dsMode === 'save' \\? null : 'save'\\)"], ['saved datasets', "setDsMode\\(dsMode === 'list' \\? null : 'list'\\)"],
  ['read news', 'onClick=\\{loadNews\\}'], ['the direction filter', 'id="stockmind-direction"']]) {
  check(`the drawer holds ${what}, once, and the bar does not`, once(re) && new RegExp(re).test(drawer) && !new RegExp(re).test(bar));
}
check('the drawer leads to HELP and to nothing else off the page', /onClick=\{\(\) => setTab\('help'\)\}/.test(drawer) && !/navigate\(/.test(drawer));
check('its sections are the model\'s headings', [0, 1, 2].every((i) => drawer.includes(`{TOOLS_SECTIONS[${i}].label}`)));
check('every definition the form carried is still offered (InfoTips)',
  ['instrument', 'exchange', 'notSaved'].every((id) => bar.includes(`<InfoTip id="${id}" />`))
  && ['riskAmount', 'capital', 'riskPct', 'basePrice', 'fetchView', 'fetchProvider', 'directionFilter'].every((id) => drawer.includes(`<InfoTip id="${id}" />`)));

console.log('\n--- what stays on the page ---');
check('the saved-datasets panel opens on the page, where its list has room', /dsMode && \(\s*<DatasetPanel/.test(bar));
check('the note about the candles in view stays on the page', /barsNote && bars\.length > 0 && \(/.test(bar) && !/barsNote/.test(drawer));
check('so does a failed signal request', /status === 'error' && error && \(/.test(bar));
check('the old numbered groups are gone', !/1 · WHAT ARE YOU LOOKING AT|2 · HOW MUCH ARE YOU RISKING|3 · WHAT DO YOU WANT/.test(sm));

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
