/**
 * workspacesModel.js — StockMind's five workspaces, one purpose each (Sections 238.3 and 240).
 *
 * Master: "I'm seeing stock mind and related things have more congested in UI ... keep things in UI
 * unclustered and un congested." The page had six tabs named after tools (CHART, STRATEGISE, YOUR BOOK,
 * ENGINE, HELP, WORKSPACE), and the instrument form with a dozen controls sat above every one of them.
 * It now has five workspaces named after what master is doing, and the form appears only where an
 * instrument is being chosen.
 *
 * NOTHING WAS REMOVED (I11). The board and the help stay, as two quieter items at the end of the strip:
 * they are ways of looking, not places to work. Every panel the old tabs held is in one of the five.
 *
 * PURE: no React, so the suite reads the same list the page renders.
 */

export const WORKSPACES = Object.freeze([
  Object.freeze({ id: 'today', label: 'TODAY', hint: 'The day against its goal, what needs you, and how your kept strategies are' }),
  Object.freeze({ id: 'chart', label: 'CHART', hint: 'One instrument on one chart, with its projection and the selected levels' }),
  Object.freeze({ id: 'strategies', label: 'STRATEGIES', hint: 'Signals now, build and test, evolve and keep, the projection, and the evidence under them' }),
  Object.freeze({ id: 'trades', label: 'TRADES', hint: 'Your Zerodha account as Kite holds it, and the positions Rāma records' }),
  Object.freeze({ id: 'setup', label: 'SETUP', hint: 'The Zerodha login, the engine, and its models' }),
]);

/** Ways of looking rather than places to work, so they sit apart and quieter. */
export const VIEWS = Object.freeze([
  Object.freeze({ id: 'board', label: '◈ BOARD', hint: 'Several panels at once, arranged and popped out' }),
  Object.freeze({ id: 'help', label: '? HELP', hint: 'Every field on this page explained, and a glossary' }),
]);

export const DEFAULT_WORKSPACE = 'today';

/** The workspaces where an instrument is being chosen, and so the only ones that show the form. */
const PICKS_INSTRUMENT = Object.freeze(['chart', 'strategies', 'board']);

export const showsInstrumentForm = (id) => PICKS_INSTRUMENT.includes(id);

export const isWorkspace = (id) => [...WORKSPACES, ...VIEWS].some((w) => w.id === id);
