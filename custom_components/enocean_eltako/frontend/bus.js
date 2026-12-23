// The Bus view of the Installation (Devices > Bus): the Eltako bus as it is documented, grouped by
// its master (FAM14), not by gateway. A gateway appears as the way Home Assistant reaches the bus
// (a FAM-USB by radio, an FGW14-USB on the bus). One row per module (the device on the DIN rail)
// with its channels, the address plan, the power supplies, the checks of the server, the cabinets
// with their rows, and a drawer for a module, a channel, a sender or the bus. Everything comes
// from the documentation command (installation, installation_checks, bus_types); edits go to
// installation/set and installation/remove. Its methods are added to the panel (this = the panel).

const VERSION = new URL(import.meta.url).search;
const { esc, svg, ICON } = await import(`./shared.js${VERSION}`);
const { SENDERS_STYLE, sendersView } = await import(`./senders.js${VERSION}`);
const { BW_STYLE, writeView } = await import(`./bus_write.js${VERSION}`);

const MAIN = ["cabinets", "addresses", "supplies", "checks", "read"]; // the views of the cabinets tab
const LISTEN = [0, 30, 60, 120]; // seconds a reading of the bus may listen
const ADDRESSES = 126;
const RESERVE = 2 / 3; // the mark of the load bar: from here another supply is advised
const NEXT = ["", "bbv14", "fba14", "cable"];
const LEVELS = ["error", "warning", "info"];
const OFF = ["foreign", "accessory"]; // on the rail, not on the bus
// IDs are found without their dashes too: "05000001" finds 05-00-00-01
const searchable = (parts) => {
  const text = parts.filter((x) => x != null && x !== "").join(" \n ").toLowerCase();
  return `${text} \n ${text.replace(/(?<=[0-9a-f]{2})-(?=[0-9a-f]{2})/g, "")}`;
};
const typeKey = (type) => String(type ?? "").replace(/\s+/g, "").toUpperCase();
const isCoupler = (m) => typeKey(m.type) === "FBA14"; // a bus coupler: one at each end of a cable
// the kinds a device can be, as the form offers them; and those without bus addresses
const KINDS = ["actuator", "input", "meter", "gateway", "master", "supply", "accessory", "other", "foreign"];
const NO_CHANNELS = ["master", "supply", "foreign", "accessory"];
// devices not on the bus, in groups, with the usual width in TE: a proposal, to be overwritten
const FOREIGN = [["protect", [["mcb1", 1], ["mcb3", 3], ["rcd2", 2], ["rcd4", 4], ["rcbo", 2], ["spd", 4], ["fuse3", 4.5]]],
  ["switch", [["main", 3], ["contactor", 1], ["impulse", 1], ["bell", 3], ["psu", 3], ["meter", 4]]],
  ["misc", [["terminal", 1], ["socket", 2.5], ["spare", 1]]]];
const blankModule = (bus) => ({ id: "", bus, type: "", role: "", name: "", row: null, slot: null, te: null, spacer_before: false, separator_after: false, open_after: false, terminator: false, start_open: false, first_address: null, supply_watts: "", legacy_range: "", legacy_location: "", placeholder: false, power: "", circuit: "", fuse: "", installed: "", revision: "", note: "", channels: [] });
const filled = (c) => Boolean(c.device_key || c.manual_id || c.name || c.feedback_id || c.function);
const fmtNum = (n) => String(n).replace(".", ",");
const watts = (text) => (/^\d{1,4}([.,]\d{1,3})?$/.test(String(text ?? "").trim()) ? Number(String(text).trim().replace(",", ".")) : null);

const HIDDEN_KEY = "enocean_eltako_cabinets_hidden"; // the cabinets switched off, per browser
const loadHidden = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(HIDDEN_KEY));
    if (Array.isArray(saved)) return new Set(saved);
  } catch (err) {
    // no storage: all cabinets
  }
  return new Set();
};
const saveHidden = (hidden) => {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
  } catch (err) {
    // not saved: shown for this visit
  }
};

const LIVE_KEY = "enocean_eltako_cabinets_state"; // whether the modules show their state, per browser
const loadLive = () => {
  try {
    return localStorage.getItem(LIVE_KEY) === "1";
  } catch (err) {
    return false;
  }
};
const saveLive = (live) => {
  try {
    localStorage.setItem(LIVE_KEY, live ? "1" : "0");
  } catch (err) {
    // not saved: shown for this visit
  }
};
const ON = ["on", "open", "opening", "closing"]; // states of an entity that read as switched on
const OFF_STATES = ["off", "closed"];
const LIVE_DOMAINS = ["light", "switch", "cover", "climate", "binary_sensor", "sensor"]; // which entity speaks for a device
const LIVE = ["on", "off", "value", "unavailable", "silent"];
const HITS_SHOWN = 12;

const LIST_KEY = "enocean_eltako_bus_list"; // sorting and filters of the bus list, per browser
const LIST_DEFAULT = { sort: "address", dir: 1, f: "", role: "", place: "" };
const loadList = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(LIST_KEY));
    if (saved && typeof saved === "object") return { ...LIST_DEFAULT, ...saved, dir: saved.dir === -1 ? -1 : 1 };
  } catch (err) {
    // no storage: the default
  }
  return { ...LIST_DEFAULT };
};
const saveList = (list) => {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify(list));
  } catch (err) {
    // not saved: shown for this visit
  }
};

const COLS_KEY = "enocean_eltako_bus_columns"; // the columns of the bus list, per browser
const LIST_COLUMNS = ["address", "device", "place", "ha", "senders", "feedback", "power", "supply"];
const LIST_FIXED = ["address", "device"];
const loadCols = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(COLS_KEY));
    if (Array.isArray(saved)) return new Set(saved.filter((c) => LIST_COLUMNS.includes(c)));
  } catch (err) {
    // no storage: all columns
  }
  return new Set(LIST_COLUMNS);
};
const saveCols = (cols) => {
  try {
    localStorage.setItem(COLS_KEY, JSON.stringify([...cols]));
  } catch (err) {
    // not saved: shown for this visit
  }
};

// a resistor, for the terminating resistor 120 Ω
const RESISTOR = `<svg viewBox="0 0 24 12" aria-hidden="true"><path d="M0 6h4l2-5 3 10 3-10 3 10 3-10 2 5h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;

export const busState = () => ({ joint: "", id: "", sub: "list", list: loadList(), cols: loadCols(), drawer: null, history: [], error: "", legacyOpen: false, draft: null, dirty: false, saving: false, cabinet: "", hl: "", cab: "", hidden: loadHidden(), arrange: false, editors: {}, helpOpen: false, find: "", live: loadLive(), optIn: false, listenOpen: false, seconds: 60, listening: null, left: 0, famOk: false, famSenders: false, famFind: "", famOpen: {}, fbOpen: null, fbTab: null, fam: null, famError: "" });

// the DIN rail drawn to scale in TE (one grid column is half a TE): in the panel and in the print
export const RAIL_CSS = `
  .bvr-row { display: grid; gap: 6px; border-radius: 8px; padding: 2px; }
  .bvr-row.hl { box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 45%, transparent); }
  .bvr-label { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; font-size: calc(13px * var(--fs, 1)); }
  .bvr-label b { font-weight: 500; }
  .bvr-wrap { overflow-x: auto; padding-bottom: 4px; }
  /* a device front in Eltako blue (#005ca9, an approximation). The shades are mixed with the tokens of
     the panel, so they need no dark branch. --u is one px at the chosen font size; 1em of a tile is ten
     of them, so its container queries (in em) move with the font size too. */
  .bvr-rail, .bvr-legend, .bv-term { --term: color-mix(in srgb, #8a4fc7 78%, var(--text)); }
  .bvr-rail, .bvr-legend {
    --u: calc(1px * var(--fs, 1)); --elt: #005ca9; --elt-deep: #003b6f;
    --elt-ink: color-mix(in srgb, var(--elt) 58%, var(--text));
    --elt-line: color-mix(in srgb, var(--elt) 38%, var(--input-line, var(--line)));
    --elt-tint: color-mix(in srgb, var(--elt) 9%, var(--surface));
    --case: color-mix(in srgb, var(--muted) 14%, var(--surface));
    --case-line: color-mix(in srgb, var(--muted) 45%, var(--surface)); }
  .bvr-rail { position: relative; isolation: isolate; display: grid; grid-template-columns: repeat(var(--cols), minmax(20px, 1fr)); grid-template-rows: auto calc(22 * var(--u)); row-gap: 6px; min-width: calc(var(--cols) * 20px); padding: calc(20 * var(--u)) 0 4px; border-radius: 8px; border: 1px solid var(--line); background: var(--soft); }
  /* one tick per TE above the devices */
  .bvr-rail::before { content: ""; position: absolute; inset: 0 0 auto; height: 5px; background: linear-gradient(90deg, var(--input-line, var(--line)) 1px, transparent 1px) 0 0 / calc(100% / (var(--cols) / 2)) 100%; }
  /* the DIN rail behind the devices, seen where a place is free */
  .bvr-bg { grid-row: 1; grid-column: 1 / -1; align-self: center; height: 74px; z-index: 0; border-block: 1px solid var(--case-line);
    background:
      linear-gradient(var(--case-line) 0 0) 0 12px / 100% 1px no-repeat,
      linear-gradient(var(--case-line) 0 0) 0 60px / 100% 1px no-repeat,
      radial-gradient(circle at 5px 5px, var(--soft) 4.5px, transparent 5px) 6px 31px / 34px 10px repeat-x,
      radial-gradient(circle at 5px 5px, var(--soft) 4.5px, transparent 5px) 17px 31px / 34px 10px repeat-x,
      linear-gradient(90deg, transparent 11px, var(--soft) 11px 22px, transparent 22px) 0 31px / 34px 10px repeat-x,
      linear-gradient(color-mix(in srgb, var(--muted) 30%, var(--surface)) 0 12px, color-mix(in srgb, var(--muted) 16%, var(--surface)) 12px 60px, color-mix(in srgb, var(--muted) 34%, var(--surface)) 60px); }
  .bvr-tile { position: relative; z-index: 1; grid-row: 1; container-type: inline-size; box-sizing: border-box; min-width: 0; margin: 0 1px; padding: 0; display: flex; flex-direction: column; align-items: stretch; overflow: hidden; text-align: center; font: inherit; font-size: calc(10 * var(--u)); color: var(--text); background: var(--surface); border: 1px solid var(--elt-line); border-radius: 4px; box-shadow: 0 1px 2px var(--shadow-c, transparent); }
  button.bvr-tile { cursor: pointer; }
  button.bvr-tile:hover { border-color: var(--elt-ink); }
  button.bvr-tile:not(.foreign):hover { background: var(--elt-tint); }
  button.bvr-tile:focus-visible { outline: 3px solid var(--focus); outline-offset: 1px; z-index: 4; }
  /* the terminals above and below; the bus bridges lie on the upper ones */
  .bvr-clamp { flex: none; box-sizing: border-box; height: calc(13 * var(--u)); background: var(--case); border-bottom: 1px solid var(--case-line); }
  .bvr-clamp.low { margin-top: auto; border-bottom: 0; border-top: 1px solid var(--case-line); }
  /* the head: the addresses, which break after the dash where the device is narrow */
  .bvr-adr { flex: none; box-sizing: border-box; height: calc(28 * var(--u)); display: grid; place-content: center; background: var(--elt); color: #fff; font-size: calc(12 * var(--u)); line-height: calc(13 * var(--u)); font-weight: 650; font-variant-numeric: tabular-nums; }
  .bvr-adr.watt { background: var(--case); color: var(--text); }
  .bvr-adr.none { background: var(--warn-soft, var(--soft)); color: var(--warn); border-bottom: 1px dashed var(--warn); }
  .bvr-tile.master { border-color: var(--elt-deep); }
  .bvr-tile.master .bvr-adr { background: var(--elt-deep); font-size: calc(11 * var(--u)); letter-spacing: .06em; }
  /* the role: a line of its colour under the head, with a pattern of its own; the word follows where there is room */
  .bvr-role { flex: none; box-sizing: border-box; height: 6px; border-top: 1px solid var(--surface); background: var(--k); }
  [data-r="meter"] > .bvr-role { background: repeating-linear-gradient(90deg, var(--k) 0 5px, transparent 5px 7px); }
  [data-r="input"] > .bvr-role { background: radial-gradient(circle, var(--k) 2.3px, transparent 2.6px) 0 50% / 6px 100% round; }
  [data-r="gateway"] > .bvr-role { background: linear-gradient(var(--k) 0 2px, transparent 2px 3px, var(--k) 3px); }
  [data-r="other"] > .bvr-role { background: linear-gradient(var(--k) 0 0) 0 50% / 100% 1.5px no-repeat; }
  .bvr-tile[data-r="master"] > .bvr-role { border-color: var(--elt-deep); background: var(--elt-deep); }
  .bvr-tile[data-r="supply"] > .bvr-role { border-color: var(--case); background: var(--case); border-bottom: 1px solid var(--case-line); }
  .bvr-word { display: none; margin-top: auto; font-size: calc(10 * var(--u)); line-height: calc(12 * var(--u)); color: var(--muted); }
  /* the type: upright where the device is narrow, across with its name where it is wide */
  .bvr-face { flex: none; box-sizing: border-box; height: calc(86 * var(--u)); padding: 3px 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; min-width: 0; }
  .bvr-type { writing-mode: vertical-rl; transform: rotate(180deg); max-height: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(12 * var(--u)); line-height: calc(16 * var(--u)); font-weight: 650; color: var(--elt-ink); }
  .bvr-name { display: none; font-size: calc(11 * var(--u)); line-height: calc(14 * var(--u)); color: var(--muted); overflow: hidden; overflow-wrap: anywhere; hyphens: auto; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
  .bvr-tile.plain .bvr-face { height: auto; flex: 1 0 auto; min-height: calc(158 * var(--u) + 11px); } /* no channels: the type has their room, the device keeps its height */
  .bvr-tile.foreign .bvr-face { min-height: calc(186 * var(--u) + 17px); } /* it has no head and no role line either */
  .bvr-tile.plain .bvr-type { max-height: calc(148 * var(--u)); }
  .bvr-type wbr { display: none; }
  /* the channels: four lines of the same height on every device, so the first one stands on one line along the rail */
  .bvr-leds { flex: none; display: grid; grid-auto-flow: column; grid-template-rows: repeat(4, calc(18 * var(--u))); justify-content: center; align-items: center; column-gap: 1px; padding: 4px 0 6px; border-top: 1px solid var(--line); }
  .bvr-ch { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: calc(11 * var(--u)); line-height: calc(14 * var(--u)); }
  .bvr-cn, .bvr-cs { display: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bvr-cn { flex: 1 1 0; text-align: left; }
  .bvr-cs { color: var(--muted); }
  .bvr-led[data-state="on"] ~ .bvr-cs { color: var(--ok); font-weight: 650; }
  .bvr-led[data-state="value"] ~ .bvr-cs { color: var(--text); font-variant-numeric: tabular-nums; }
  .bvr-led[data-state="unavailable"] ~ .bvr-cs { color: var(--bad); }
  .bvr-led[data-state="silent"] ~ .bvr-cs { color: var(--warn); }
  /* a channel, its number inside: every state has a shape of its own, not the colour alone */
  .bvr-led { position: relative; flex: none; box-sizing: border-box; width: calc(15 * var(--u)); height: calc(15 * var(--u)); display: inline-grid; place-content: center; border-radius: 4px; font-size: calc(9.5 * var(--u)); line-height: 1; font-style: normal; font-weight: 650; font-variant-numeric: tabular-nums; letter-spacing: -.03em; color: var(--elt-ink); background: color-mix(in srgb, var(--elt-ink) 22%, var(--surface)); }
  .bvr-led.two { font-size: calc(8.5 * var(--u)); letter-spacing: -.05em; }
  .bvr-led.doc { background: transparent; border: 1px dashed var(--elt-ink); border-radius: 50%; }
  .bvr-led.free { background: transparent; color: transparent; }
  .bvr-led.free::before { content: ""; position: absolute; inset: 0; margin: auto; width: 4px; height: 4px; border-radius: 50%; background: var(--input-line, var(--line)); }
  .bvr-led[data-state="on"] { border-radius: 50%; background: var(--ok); color: var(--surface); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ok) 32%, transparent); }
  .bvr-led[data-state="off"] { border-radius: 50%; background: transparent; color: var(--muted); border: 1.5px solid var(--muted); }
  .bvr-led[data-state="value"] { background: var(--elt); color: #fff; }
  .bvr-led[data-state="unavailable"] { border-radius: 2px; color: var(--bad); border: 1.5px solid var(--bad); background: radial-gradient(circle, var(--surface) calc(4.5 * var(--u)), transparent calc(5 * var(--u))), linear-gradient(to top right, transparent calc(50% - .8px), var(--bad) calc(50% - .8px) calc(50% + .8px), transparent calc(50% + .8px)); }
  .bvr-led[data-state="silent"] { color: var(--warn); background: transparent; font-size: calc(8.5 * var(--u)); }
  .bvr-led[data-state="silent"]::before { content: ""; position: absolute; inset: 14%; border: 1.5px solid var(--warn); border-radius: 2px; transform: rotate(45deg); }
  /* more columns than fit: small marks without their numbers */
  @container (max-width: 1.65em) { .bvr-leds .bvr-led { width: 8px; height: 8px; font-size: 0; } }
  @container (max-width: 3.1em) { .bvr-leds.c2 .bvr-led { width: 8px; height: 8px; font-size: 0; } }
  @container (max-width: 4.9em) { .bvr-leds.c3 .bvr-led { width: 8px; height: 8px; font-size: 0; } }
  @container (max-width: 6.5em) { .bvr-leds.c4 .bvr-led { width: 8px; height: 8px; font-size: 0; } }
  /* wide enough for words; a value that does not fit is left to the title, a cut number would mislead */
  @container (min-width: 7.4em) {
    .bvr-adr { font-size: calc(13 * var(--u)); }
    .bvr-face { padding: 5px 3px 3px; justify-content: flex-start; }
    .bvr-type { writing-mode: horizontal-tb; transform: none; box-sizing: border-box; max-width: 100%; flex: none; font-size: calc(13.5 * var(--u)); white-space: normal; overflow-wrap: anywhere; max-height: calc(32 * var(--u)); }
    .bvr-type wbr { display: inline; }
    .bvr-name { display: -webkit-box; }
    .bvr-word { display: block; }
    .bvr-tile.plain .bvr-word { margin-top: 2px; }
    .bvr-tile.plain .bvr-name { -webkit-line-clamp: 5; }
    .bvr-leds { column-gap: 3px; }
    .bvr-leds.c1 { justify-content: stretch; grid-template-columns: minmax(0, 1fr); padding-inline: 6px; }
    .bvr-leds.c1 .bvr-cs { flex: 1 1 0; text-align: right; }
    .bvr-leds.c1 .bvr-cs[data-len="s"] { display: block; }
  }
  @container (min-width: 8.5em) { .bvr-leds.c1 .bvr-cs[data-len="m"] { display: block; } }
  @container (min-width: 15em) {
    .bvr-type { font-size: calc(15 * var(--u)); line-height: calc(19 * var(--u)); max-height: calc(38 * var(--u)); }
    .bvr-leds.c1 .bvr-cn, .bvr-leds.c1 .bvr-cs[data-len] { display: block; }
    .bvr-leds.c1 .bvr-cs { flex: 0 1 auto; max-width: 60%; }
    .bvr-leds { column-gap: 8px; }
  }
  /* only written down: no solid blue, a dashed outline */
  .bvr-tile.doc { border-style: dashed; border-color: var(--elt-ink); box-shadow: none; }
  .bvr-tile.doc .bvr-adr:not(.none) { background: var(--elt-tint); color: var(--elt-ink); border-bottom: 1px dashed var(--elt-ink); }
  /* on the rail, not on the bus: no blue, no address */
  .bvr-tile.foreign { border: 1px dashed var(--case-line); box-shadow: none; background: repeating-linear-gradient(45deg, var(--soft) 0 6px, var(--surface) 6px 12px); }
  .bvr-tile.foreign .bvr-type { color: var(--text); font-weight: 500; font-size: calc(12 * var(--u)); background: var(--surface); border-radius: 3px; padding: 2px 1px; }
  .bvr-tile.foreign.coupled { border: 1px solid var(--accent); box-shadow: 0 0 0 1px var(--accent); }
  /* the worst finding, on the lower terminals where it covers no text: a triangle warns, a disc is an error */
  .bvr-flag { position: absolute; z-index: 2; bottom: 0; right: 3px; width: 14px; height: 12px; display: grid; place-items: end center; font-size: 9px; font-weight: 800; font-style: normal; line-height: 9.5px; color: var(--surface); background: var(--warn); clip-path: polygon(50% 0, 100% 100%, 0 100%); }
  .bvr-flag.bad { width: 12px; place-items: center; line-height: 12px; background: var(--bad); clip-path: circle(50%); }
  .bvr-tile.flag-warn { border-color: var(--warn); }
  .bvr-tile.flag-bad { border-color: var(--bad); }
  /* the plug-in bridges on the upper terminals, from the middle of one TE to the middle of the
     next, in the colour of Eltako's parts; the notches mark where two of them meet */
  .bvr-link { --edge: #155576; grid-row: 1; align-self: start; z-index: 5; position: relative; box-sizing: border-box; min-width: 0; height: calc(13 * var(--u)); margin: 1px 0 0; padding: 0; display: flex; align-items: center; justify-content: center; border: 0; border-block: 1px solid var(--edge); border-radius: 0; font: inherit; font-size: calc(8.5 * var(--u)); font-weight: 700; font-style: normal; line-height: 1; white-space: nowrap; color: #fff;
    background: linear-gradient(var(--edge) 0 0) 0 2px / 4px 3px, linear-gradient(var(--edge) 0 0) 0 calc(100% - 2px) / 4px 3px, linear-gradient(var(--edge) 0 0) 100% 2px / 4px 3px, linear-gradient(var(--edge) 0 0) 100% calc(100% - 2px) / 4px 3px, #2b7fb0;
    background-repeat: no-repeat; }
  button.bvr-link { cursor: pointer; touch-action: manipulation; }
  button.bvr-link:hover { filter: brightness(1.12); }
  button.bvr-link:focus-visible { outline: 3px solid var(--focus); outline-offset: 1px; }
  .bvr-link.start { margin-left: 2px; }
  .bvr-link.end { margin-right: 2px; border-right: 1px solid var(--edge); }
  /* a half with nothing to bridge to takes a cover cap: a plain piece in the same blue, without
     notches. Two devices without a connection get one each */
  .bvr-link.blind { margin-inline: 2px; border: 1px solid var(--edge); background: #2b7fb0; }
  .bvr-link.none { border: 0; background: none; }
  .bvr-link.none::before, .bvr-link.none::after { content: ""; position: absolute; top: 0; bottom: 0; width: calc(50% - 2px); box-sizing: border-box; border: 1px solid var(--edge); background: #2b7fb0; }
  .bvr-link.none::before { left: 1px; }
  .bvr-link.none::after { right: 1px; }
  /* the cable to the next row or cabinet, leaving its half bridge upwards */
  .bvr-cable { --wire: #3a5fbf; position: absolute; bottom: 100%; width: 12px; height: 7px; border-top: 3px solid var(--wire); pointer-events: none; }
  .bvr-cable.out { left: calc(100% - 5px); border-left: 3px solid var(--wire); }
  .bvr-cable.in { right: calc(100% - 5px); border-right: 3px solid var(--wire); }
  .bvr-cable[data-kind="cable"] { --wire: #3a7d44; }
  .bvr-cable b { position: absolute; bottom: 4px; font-size: calc(10 * var(--u)); line-height: calc(12 * var(--u)); font-weight: 600; color: var(--text); white-space: nowrap; }
  .bvr-cable.out b { right: 100%; }
  .bvr-cable.in b { left: 100%; }
  /* the menu stands below its bridge; the room to its left gives way first */
  .bvr-choices { display: flex; flex-direction: column; gap: 8px; }
  .installation .bvr-choices button { font: inherit; text-align: left; padding: 10px 14px; border-radius: var(--control-radius, 8px); border: 1px solid var(--input-line, var(--line)); background: var(--surface); color: var(--text); cursor: pointer; }
  .installation .bvr-choices button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); font-weight: 600; background: var(--accent-soft); }
  .installation .bvr-choices button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
  /* half a TE left free: Eltako's DS14, a plain blue block between the terminals */
  .bvr-spacer { grid-row: 1; z-index: 1; margin: calc(13 * var(--u)) 1px; border: 1px solid #6f9fbd; border-radius: 2px; background: #b9d5e6; color: #10394f; display: flex; align-items: center; justify-content: center; min-width: 0; overflow: hidden; }
  .bvr-spacer span { writing-mode: vertical-rl; transform: rotate(180deg); font-size: calc(9 * var(--u)); font-weight: 700; white-space: nowrap; }
  .bv-term { display: inline-flex; gap: 5px; align-items: center; border-radius: 99px; padding: 1px 9px; font-size: calc(12px * var(--fs, 1)); font-weight: 600; color: var(--term); background: color-mix(in srgb, var(--term) 14%, var(--surface)); }
  .bv-term svg { width: 16px; height: 10px; }
  /* the supply sections below the rail, told by their letter */
  .bvr-band { grid-row: 2; z-index: 1; box-sizing: border-box; min-width: 0; margin: 0 1px; display: flex; align-items: center; gap: 6px; height: calc(22 * var(--u)); padding: 0 6px 0 0; border: 0; border-radius: 4px; overflow: hidden; font: inherit; font-size: calc(11 * var(--u)); line-height: 1; text-align: left; color: var(--text); background: color-mix(in srgb, var(--sec) 13%, var(--surface)); box-shadow: inset 0 3px var(--sec); }
  button.bvr-band { cursor: pointer; }
  button.bvr-band:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
  .bvr-band b { flex: none; box-sizing: border-box; align-self: stretch; display: grid; place-items: center; min-width: calc(20 * var(--u)); padding: 3px 4px 0; background: color-mix(in srgb, var(--sec) 38%, var(--surface)); box-shadow: inset 0 3px var(--sec); }
  .bvr-band span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-top: 3px; line-height: 1.4; }
  .bvr-band.bad { --sec: var(--bad) !important; color: var(--bad); font-weight: 600; }
  .bvr-band.bad b { background: color-mix(in srgb, var(--sec) 26%, var(--surface)); }
  /* where a jump leads and what the search finds: a double ring; what it does not find steps back
     (its parts, not the tile itself: the rail would shine through) */
  .bvr-tile.match, .bvr-tile.hl { z-index: 4; box-shadow: 0 0 0 2px var(--surface), 0 0 0 5px var(--accent); }
  .bvr-tile.nomatch > * { opacity: .38; }
  .bvr-moves { grid-row: 1; align-self: end; z-index: 5; display: flex; justify-content: center; gap: 2px; padding-bottom: 3px; pointer-events: none; }
  .bvr-moves button { pointer-events: auto; flex: 0 1 22px; min-width: 16px; height: 22px; padding: 0; border-radius: 11px; border: 1px solid var(--input-line, var(--line)); background: var(--surface); color: var(--text); cursor: pointer; font-size: 12px; line-height: 1; }
  .bvr-moves button:hover { border-color: var(--accent); color: var(--accent); }
  .bvr-rail.edit .bvr-tile { padding-bottom: 28px; }
  .bvr-foot { font-size: 12px; color: var(--muted); display: flex; gap: 10px; flex-wrap: wrap; }
  .bvr-legend { display: grid; gap: 8px; font-size: 12px; color: var(--muted); }
  .bvr-legend > div { display: flex; gap: 6px 16px; flex-wrap: wrap; align-items: center; }
  .bvr-legend > div > span { display: inline-flex; align-items: center; gap: 6px; }
  .bve-hint { flex-basis: 100%; margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--accent-soft); font-size: calc(13px * var(--fs)); }
  .bve-hint.warn { background: var(--warn-soft); color: var(--warn); }
  .bvr-legend b { font-weight: 600; color: var(--text); }
  .bvr-legend .bvr-flag { position: static; }
  .bvr-legend .bvr-role { width: 24px; }
  .bvr-legend .bvr-link { margin: 0; width: 30px; height: 13px; }
  .bvr-legend .bvr-cable { position: static; width: 18px; height: 0; }
  .bvr-legend .bvr-gap { width: 9px; height: 14px; border: 1px solid #6f9fbd; border-radius: 2px; background: #b9d5e6; }
  [data-r="master"], [data-r="gateway"] { --k: var(--k-bus, #2f6fb5); }
  [data-r="actuator"] { --k: var(--k-aktor, #d77f1f); }
  [data-r="meter"] { --k: var(--k-sensor, #139a87); }
  [data-r="input"] { --k: var(--k-taster, #7b5cc9); }
  [data-r="supply"], [data-r="foreign"], [data-r="accessory"], [data-r="other"] { --k: var(--k-psu, #6b7b8d); }`;
// the supply sections: blue and grey in turn, each in two shades; none is the colour of a role
const SECTION_COLORS = ["color-mix(in srgb, #005ca9 70%, var(--text))", "color-mix(in srgb, var(--muted) 55%, var(--surface))", "color-mix(in srgb, var(--muted) 45%, var(--text))", "#7fc0f2"];
// a type or an address range, escaped, that may break after a dash or slash
const soft = (text) => String(text).split(/(?<=[-/–])/).map(esc).join("<wbr>");
// how long the words of a state are: decides from which width of the device they show
const wordLen = (text) => (text.length <= 5 ? "s" : text.length <= 8 ? "m" : "l");

export const BUS_STYLE = `
  .installation .bv-bar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .installation .bv-bar .grow { flex: 1 1 auto; }
  .installation button.bv-lnk { all: unset; cursor: pointer; color: var(--text); text-decoration: underline; text-decoration-color: var(--muted); text-underline-offset: 3px; overflow-wrap: anywhere; }
  .installation button.bv-lnk:hover { text-decoration: underline; }
  .installation button.bv-lnk:focus-visible { outline: 2px solid var(--focus); border-radius: 3px; }
  .installation .bv-cnt { font-size: calc(12px * var(--fs)); font-weight: 500; padding: 0 6px; border-radius: 8px; background: var(--bad-soft); color: var(--bad); margin-left: 4px; }
  .installation .bv-cnt.warn { background: var(--warn-soft); color: var(--warn); }
  .installation [data-r="master"], .installation [data-r="gateway"] { --k: var(--k-bus); }
  .installation [data-r="actuator"] { --k: var(--k-aktor); }
  .installation [data-r="meter"] { --k: var(--k-sensor); }
  .installation [data-r="input"] { --k: var(--k-taster); }
  .installation [data-r="supply"], .installation [data-r="foreign"], .installation [data-r="accessory"], .installation [data-r="other"] { --k: var(--k-psu); }
  .installation .itable tr.bv-mod td { background: color-mix(in srgb, var(--k) 7%, var(--surface)); border-top: 1px solid var(--line); vertical-align: top; }
  .installation .itable tr.bv-mod > td:first-child { box-shadow: inset 3px 0 0 var(--k); }
  .installation .itable tr.bv-ch > td:first-child { box-shadow: inset 3px 0 0 color-mix(in srgb, var(--k) 35%, transparent); }
  .installation .itable tr.bv-ch td { vertical-align: top; }
  .installation .itable tr.bv-unused td { color: var(--muted); font-style: italic; }
  .installation .itable tr.dup td { background: color-mix(in srgb, var(--bad) 10%, var(--surface)); }
  .installation .tag.bad { background: var(--bad-soft); color: var(--bad); }
  .installation .tag.ent { background: var(--accent-soft); color: var(--accent); font-family: "Roboto Mono", ui-monospace, SFMono-Regular, Menlo, monospace; }
  .installation button.tag.ent:hover { text-decoration: underline; }
  .installation .bv-cell.off { opacity: .25; }
  .installation .ul-pad { padding: 14px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .installation .bv-addr { display: grid; grid-template-columns: repeat(auto-fill, minmax(58px, 1fr)); gap: 4px; }
  .installation .bv-cell { min-height: 44px; border-radius: 6px; border: 1px solid var(--line); background: var(--soft); font-size: calc(13px * var(--fs)); display: grid; align-content: center; justify-items: center; padding: 2px; color: var(--muted); font-family: inherit; }
  .installation .bv-cell b { font-family: "Roboto Mono", ui-monospace, SFMono-Regular, Menlo, monospace; font-size: calc(12px * var(--fs)); color: var(--text); font-weight: 600; }
  .installation button.bv-cell { cursor: pointer; background: color-mix(in srgb, var(--k) 18%, var(--surface)); border-color: color-mix(in srgb, var(--k) 45%, var(--line)); }
  .installation button.bv-cell.doc { border-style: dashed; }
  .installation button.bv-cell.dup { background: var(--bad-soft); border: 2px solid var(--bad); }
  .installation .bv-cell .t { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(12px * var(--fs)); }
  .installation .bv-secs { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
  .installation .bv-sec { border: 1px solid var(--line); border-left: 4px solid var(--k-psu); border-radius: var(--radius); box-shadow: var(--shadow); padding: 12px 14px; display: grid; gap: 8px; min-width: 0; }
  .installation .bv-sec.over { border-left-color: var(--bad); }
  .installation .bv-sec.reserve { border-left-color: var(--warn); }
  .installation .bv-load { position: relative; height: 12px; border-radius: 6px; background: var(--soft); border: 1px solid var(--line); margin-bottom: 14px; }
  .installation .bv-load i { display: block; height: 100%; border-radius: 6px; background: var(--accent); }
  .installation .bv-load i.reserve { background: var(--warn); }
  .installation .bv-load i.over { background: var(--bad); }
  .installation .bv-load .mark { position: absolute; top: -4px; bottom: -4px; border-left: 2px dotted var(--muted); }
  .installation .bv-load .mark span { position: absolute; top: 14px; left: -10px; font-size: calc(12px * var(--fs)); color: var(--muted); white-space: nowrap; }
  .installation .bv-checks { display: grid; gap: 8px; }
  .installation .bv-check { display: grid; grid-template-columns: 26px minmax(0, 1fr); gap: 10px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); }
  .installation .bv-check .ic { width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: calc(13px * var(--fs)); }
  .installation .bv-check.error { border-color: var(--bad-line); } .installation .bv-check.error .ic { background: var(--bad-soft); color: var(--bad); }
  .installation .bv-check.warning { border-color: var(--warn-line); } .installation .bv-check.warning .ic { background: var(--warn-soft); color: var(--warn); }
  .installation .bv-check.info .ic { background: var(--accent-soft); color: var(--accent); }
  .installation .bv-check.ok .ic { background: var(--ok-soft); color: var(--ok); }
  .installation .bv-check b { font-weight: 500; }
  .installation .bv-check .chips { margin-top: 4px; }
  .installation .chip.small { min-height: 26px; padding: 0 10px; font-size: calc(12px * var(--fs)); }
  .bv-ask-scrim { position: fixed; inset: 0; background: rgba(0, 0, 0, .4); z-index: 40; display: grid; place-items: center; padding: 16px; }
  .bv-ask { background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 14px; box-shadow: 0 12px 40px var(--shadow-c); padding: 18px; width: min(420px, 100%); display: grid; gap: 12px; }
  .bv-ask h2 { margin: 0; font-size: calc(16px * var(--fs)); font-weight: 600; overflow-wrap: anywhere; }
  .bv-ask p { margin: 0; color: var(--muted); overflow-wrap: anywhere; white-space: pre-line; }
  .bv-ask ul { list-style: none; margin: 0; padding: 0; max-height: 40vh; overflow: auto; border-block: 1px solid var(--line); }
  .bv-ask li { display: grid; gap: 2px; padding: 8px 0; overflow-wrap: anywhere; }
  .bv-ask li + li { border-top: 1px solid var(--line); }
  .bv-ask li b { font-weight: 600; font-variant-numeric: tabular-nums; }
  .bv-ask li span { color: var(--muted); font-size: calc(13px * var(--fs)); }
  .bv-ask .bv-askin { display: grid; gap: 4px; margin: 8px 0 12px; }
  .bv-ask .bv-askin input { font: inherit; padding: 8px 10px; border: 1px solid var(--input-line, var(--line)); border-radius: 8px; background: var(--surface); color: inherit; }
  .bv-ask .bar { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; position: static; padding: 0; border: 0; background: none; }
  .bv-ask.three [data-ask="no"] { margin-right: auto; }
  @media (max-width: 760px) {
    /* three answers: a sheet from below, one button per line, the main one first */
    .bv-ask-scrim:has(.three) { place-items: end center; }
    .bv-ask.three .bar { flex-direction: column-reverse; flex-wrap: nowrap; align-items: stretch; }
    .bv-ask.three .bar button { justify-content: center; min-height: 44px; margin: 0; }
  }
  .installation .bv-scrim { position: fixed; inset: 0; background: rgba(0, 0, 0, .4); z-index: 20; }
  /* the details of a device, channel, sender or bus: a dialog in the middle, on a phone the whole screen */
  .installation aside.bv-drawer { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); width: min(760px, calc(100vw - 32px)); max-height: min(88vh, 900px); background: var(--surface); border: 1px solid var(--line); border-radius: 16px; box-shadow: 0 16px 48px var(--shadow-c); z-index: 21; display: flex; flex-direction: column; overflow: hidden; color: var(--text); animation: bv-pop .14s ease-out; }
  @keyframes bv-pop { from { opacity: 0; transform: translate(-50%, -48%) scale(.98); } }
  @media (prefers-reduced-motion: reduce) { .installation aside.bv-drawer { animation: none; } }
  @media (max-width: 600px) { .installation aside.bv-drawer { inset: 0; transform: none; width: auto; max-height: none; border: 0; border-radius: 0; animation: none; } }
  .installation .bv-dhead { padding: 12px 20px; border-bottom: 1px solid var(--line); display: grid; gap: 6px; }
  .installation .bv-dhead .bar { display: flex; gap: 6px; align-items: center; position: static; padding: 0; border: 0; background: none; }
  .installation .bv-dhead .grow { flex: 1; min-width: 0; }
  .installation .bv-dhead h2 { font-size: calc(18px * var(--fs)); font-weight: 500; margin: 0; overflow-wrap: anywhere; }
  .installation .bv-dtitle { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .installation .bv-crumbs { font-size: calc(13px * var(--fs)); color: var(--muted); display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
  .installation .bv-crumbs .sep { opacity: .6; }
  .installation .bv-dbody { padding: 16px 20px 24px; overflow-y: auto; display: grid; gap: 14px; align-content: start; }
  .installation .bv-ibtn { width: 32px; height: 32px; border-radius: 16px; border: 1px solid var(--line); background: var(--surface); cursor: pointer; display: grid; place-items: center; color: var(--text); padding: 0; font: inherit; }
  .installation .bv-ibtn:hover { background: var(--soft); }
  .installation .bv-ibtn:disabled { opacity: .35; cursor: default; }
  .installation .bv-ibtn svg { width: 18px; height: 18px; }
  .installation dl.bv-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 5px 14px; margin: 0; font-size: calc(13px * var(--fs)); }
  .installation dl.bv-kv dt { color: var(--muted); }
  .installation dl.bv-kv dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
  .installation dl.bv-kv .mono, .installation .bv-chrow .mono { white-space: normal; overflow-wrap: anywhere; }
  .installation .bv-dbody { overflow-x: hidden; flex: 1 1 auto; min-height: 0; }
  .installation .bv-dfoot { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 20px; border-top: 1px solid var(--line); flex: none; }
  .installation .bv-dfoot .grow { flex: 1; }
  .installation .bv-subh { margin: 0; font-size: calc(13px * var(--fs)); font-weight: 500; color: var(--muted); }
  /* One column for all row actions and one height, so the channel rows line up whatever their button or second line says. */
  .installation .bv-chlist:has(> .bv-chline) { grid-template-columns: minmax(0, 1fr) auto; grid-auto-rows: 1fr; column-gap: 0; }
  .installation .bv-chline { display: grid; grid-template-columns: subgrid; grid-column: 1 / -1; align-items: center; }
  .installation .bv-chline .bv-chrow { height: 100%; min-width: 0; grid-template-columns: 42px minmax(0, 1fr); align-items: center; }
  .installation .bv-chline > .chip, .installation .bv-chline > .tag { margin-left: 8px; justify-content: center; text-align: center; }
  .installation .bv-box { border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; display: grid; gap: 8px; }
  .installation .bv-box.edit { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 5%, var(--surface)); }
  .installation .bv-box h3 { margin: 0; }
  /* dragging a device onto a rail: what is dragged, the ghost at the pointer, where it lands */
  .installation [data-bv-drag] { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; }
  .installation .chip[data-bv-drag] { cursor: grab; }
  .installation.bv-dragging, .installation.bv-dragging * { cursor: grabbing !important; }
  .installation .bv-dragsrc:not(.bvr-tile), .installation .bvr-tile.bv-dragsrc > * { opacity: .45; }
  .installation .bv-ghost { position: fixed; left: 0; top: 0; z-index: 30; pointer-events: none; display: grid; gap: 2px; max-width: 260px; padding: 6px 10px; border-radius: 10px; background: var(--surface); border: 1px solid var(--accent); box-shadow: 0 6px 18px rgb(0 0 0 / .25); font-size: calc(13px * var(--fs)); font-weight: 500; color: var(--text); }
  .installation .bv-ghost span { font-size: calc(13px * var(--fs)); font-weight: 400; color: var(--muted); }
  .installation .bv-ghost.ok span { color: var(--accent); }
  .installation .bv-ghost.bad { border-color: var(--bad); }
  .installation .bv-ghost.bad span { color: var(--bad); }
  .installation .bvr-drop { grid-row: 1 / -1; z-index: 4; margin: 0 1px; border-radius: 5px; pointer-events: none; border: 2px dashed var(--accent); background: color-mix(in srgb, var(--accent) 16%, transparent); }
  .installation .bvr-drop.bad { border-color: var(--bad); background: color-mix(in srgb, var(--bad) 14%, transparent); }
  .installation .bv-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
  .installation .bv-form label { display: grid; gap: 3px; font-size: calc(13px * var(--fs)); color: var(--muted); min-width: 0; }
  .installation .bv-form label.wide { grid-column: 1 / -1; }
  .installation .bv-form.half { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .installation .bv-form label.check { display: flex; align-items: center; gap: 6px; color: var(--text); grid-column: 1 / -1; }
  /* a new entry: the dialog's title already names it, no second heading and no box in the box */
  .installation .bv-box.edit.solo { border: 0; padding: 0; background: none; }
  .installation .bv-form input:not([type="checkbox"]), .installation .bv-form select, .installation .bv-chedit input, .installation .bv-chedit select { font: inherit; font-size: calc(13px * var(--fs)); padding: 6px 8px; border: 1px solid var(--input-line); border-radius: 6px; background: var(--surface); color: var(--text); min-width: 0; width: 100%; box-sizing: border-box; }
  .installation .bv-form input:focus, .installation .bv-form select:focus, .installation .bv-chedit input:focus, .installation .bv-chedit select:focus { outline: 2px solid var(--focus); outline-offset: 0; border-color: var(--accent); }
  .installation .bv-err { color: var(--bad); font-size: calc(12px * var(--fs)); }
  .installation .bv-chlist { display: grid; gap: 6px; }
  .installation .bv-list th:first-child, .installation .bv-list td:first-child { min-width: 150px; }
  .installation .bv-list th:nth-child(2), .installation .bv-list td:nth-child(2) { min-width: 170px; }
  .installation .bv-chrow { display: grid; grid-template-columns: 42px minmax(0, 1fr) auto; gap: 8px; align-items: start; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--soft); cursor: pointer; text-align: left; color: var(--text); width: 100%; font: inherit; }
  .installation .bv-chrow:hover { border-color: var(--accent); }
  .installation .bv-chrow .no { font-family: "Roboto Mono", ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; font-size: calc(12px * var(--fs)); text-align: center; padding: 2px 0; border-radius: 6px; background: var(--surface); border: 1px solid var(--line); }
  .installation .bv-chrow .nm { font-weight: 500; }
  .installation .bv-note { font-size: calc(13px * var(--fs)); color: var(--muted); border-left: 3px solid var(--line); padding: 2px 0 2px 10px; margin: 0; }
  .installation .bv-cab { border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow); padding: 12px 14px; display: grid; gap: 10px; }
  .installation details.bv-legacy > summary { cursor: pointer; font-weight: 500; padding: 6px 0; }
${SENDERS_STYLE}${BW_STYLE}  .installation details.bv-listen > summary { cursor: pointer; padding: 6px 0; }
  .installation .fb-body { display: grid; gap: 10px; }
  .installation .fb-body > p { margin: 0; }
  .installation .fb-cols, .installation .fb-row { display: grid; grid-template-columns: 40px 64px minmax(0, 1.1fr) minmax(0, 1.3fr) 112px minmax(0, 1.2fr); gap: 6px 12px; align-items: center; padding: 8px 12px; }
  .installation .fb-cols { background: var(--soft); font-size: calc(13px * var(--fs)); font-weight: 500; color: var(--muted); }
  .installation .fb-row { border-top: 1px solid var(--line); }
  .installation .fb-row.attn { box-shadow: inset 4px 0 0 var(--warn); }
  .installation .fb-id { white-space: nowrap; }
  .installation .bv-fbwarn { color: var(--warn); }
  @media (max-width: 760px) {
    .installation .fb-cols { display: none; }
    .installation .fb-row { grid-template-columns: 48px minmax(0, 1fr) auto; grid-template-areas: "addr name name" ". type id" ". ha ha"; gap: 2px 8px; }
    .installation .fb-nr { display: none; } .installation .fb-ad { grid-area: addr; } .installation .fb-ty { grid-area: type; }
    .installation .fb-na { grid-area: name; } .installation .fb-id { grid-area: id; } .installation .fb-ha { grid-area: ha; }
    .installation .fb-ha:empty { display: none; }
  }
  .installation details.bv-listen > summary > b { margin-left: 8px; font-weight: 500; }
  .installation details.bv-listen > :not(summary) { margin-top: 10px; }
  .installation .bv-err.top { margin: 0; }
  .installation .bv-list td.bv-a { white-space: nowrap; }
  .installation .bv-list tr.bv-ch td.bv-a { padding-left: 12px; }
  .installation .bv-bar select { font: inherit; font-size: calc(13px * var(--fs)); padding: 5px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: inherit; max-width: 100%; }
  .installation .bv-lchips { margin: -4px 0 0; }
  .installation .bv-bar .bv-grow { flex: 1; }
  .installation .bv-list td.bv-place { min-width: 150px; }
  .installation details.bv-colmenu label:has(input:disabled) { opacity: .6; cursor: default; }
  .installation label.bv-optin { display: flex; gap: 8px; align-items: center; font-size: calc(13px * var(--fs)); }
  .installation .bv-cab.hl { box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 45%, transparent); }
  .installation .bv-tbtn { font: inherit; font-size: calc(13px * var(--fs)); font-weight: 500; color: var(--accent); background: none; border: 0; border-radius: 8px; padding: 4px 10px; min-height: 28px; cursor: pointer; }
  .installation .bv-tbtn:hover { background: var(--accent-soft); }
  .installation .bv-tbtn.danger { color: var(--bad); }
  .installation .bv-tbtn:focus-visible, .installation button.bvr-foot:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
  .installation .bv-cabhead .bv-tbtn, .installation .bvr-label .bv-tbtn { margin-left: auto; }
  .installation button.bvr-foot { justify-self: start; display: inline-flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; font: inherit; font-size: calc(13px * var(--fs)); background: none; border: 1px solid transparent; border-radius: 8px; padding: 4px 8px; min-height: 28px; cursor: pointer; text-align: left; color: var(--muted); }
  .installation button.bvr-foot:hover { border-color: var(--input-line); color: var(--text); }
  .installation button.bvr-foot b { font-weight: 500; color: var(--accent); }
  .installation aside.bv-drawer.bv-editor { width: min(480px, calc(100vw - 32px)); }
  @media (max-width: 600px) { .installation aside.bv-drawer.bv-editor { width: auto; } }
  .installation .bve label, .installation .bve .bve-field { display: grid; gap: 3px; font-size: calc(13px * var(--fs)); color: var(--muted); min-width: 0; }
  .installation .bve input, .installation .bve select { font: inherit; font-size: calc(14px * var(--fs)); color: var(--text); background: var(--surface); border: 1px solid var(--input-line); border-radius: 8px; padding: 0 10px; min-height: 38px; width: 100%; box-sizing: border-box; }
  .installation .bve input.num { width: 120px; }
  .installation .bve input:focus, .installation .bve select:focus { outline: 2px solid var(--focus); outline-offset: 0; border-color: var(--accent); }
  .installation .bve .seg { background: var(--surface); flex-wrap: wrap; }
  .installation .bve .seg button { min-height: 36px; flex: 1 0 auto; padding-inline: 8px; }
  .installation .bve .chip { min-height: 38px; }
  /* the forms of the dialogs: sections one below the other, the findings folded away */
  .installation .bv-fwrap { display: grid; gap: 18px; min-width: 0; }
  .installation .bv-fsec { display: grid; gap: 8px; min-width: 0; }
  .installation .bv-fsec h3 { margin: 0; font-size: calc(12px * var(--fs)); font-weight: 600; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); }
  .installation .bv-fsec .isub, .installation .bv-fwrap > .bv-note { margin: 0; }
  .installation .bv-fwrap input:not([type="checkbox"]), .installation .bv-fwrap select, .installation [data-bv-chform] input, .installation [data-bv-chform] select { font: inherit; font-size: calc(14px * var(--fs)); color: var(--text); background: var(--surface); border: 1px solid var(--input-line); border-radius: 8px; padding: 0 10px; min-height: 38px; width: 100%; min-width: 0; box-sizing: border-box; }
  .installation [data-bv-chform] { align-items: start; }
  .installation [data-bv-chform] > label, .installation [data-bv-chform] > div { align-content: start; }
  .installation .bv-fwrap input:focus, .installation .bv-fwrap select:focus, .installation [data-bv-chform] input:focus, .installation [data-bv-chform] select:focus { outline: 2px solid var(--focus); outline-offset: 0; border-color: var(--accent); }
  .installation .bv-placehint { margin: 0; font-size: calc(13px * var(--fs)); color: var(--muted); }
  .installation .bv-placehint.bad { color: var(--bad); font-weight: 500; }
  .installation .bv-placehint[hidden] { display: none; }
  .installation .bv-hints { border-radius: 10px; background: var(--warn-soft); }
  .installation .bv-hints > summary { cursor: pointer; padding: 8px 12px; color: var(--warn); font-weight: 500; }
  .installation .bv-hints .bv-checks { padding: 0 8px 8px; }
  .installation .bv-chhead, .installation .bv-chedit { display: grid; grid-template-columns: 30px minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 1fr); gap: 6px 8px; align-items: center; }
  .installation .bv-chhead { font-size: calc(13px * var(--fs)); color: var(--muted); }
  .installation .bv-chedit .cap { display: none; font-size: calc(13px * var(--fs)); color: var(--muted); }
  /* the channel dialog: what can be changed on the left, how it is installed on the right */
  .installation .bv-chcols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .installation [data-bv-chform] { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .installation .bv-fbfield { display: grid; gap: 3px; min-width: 0; }
  .installation .bv-field { display: flex; align-items: center; gap: 4px; min-width: 0; border: 1px solid var(--input-line); border-radius: 8px; background: var(--surface); }
  .installation .bv-field:focus-within { outline: 2px solid var(--focus); border-color: var(--accent); }
  .installation [data-bv-chform] .bv-field input, .installation [data-bv-chform] .bv-field input:focus { border: 0; outline: 0; background: transparent; min-height: 36px; flex: 1; }
  .installation .bv-field .chip { flex: none; margin-right: 5px; }
  .installation .bv-inst { background: var(--soft); min-width: 0; }
  @media (max-width: 600px) { .installation .bv-chcols { grid-template-columns: minmax(0, 1fr); } }
  .installation .bv-dfoot .danger { color: var(--bad); }
  /* on phones the side action stands above as a link, the others share the line; "Close" repeats the X */
  @media (max-width: 600px) {
    .installation .bv-dfoot > .aside, .installation .bv-dfoot > .danger { order: -1; flex: 0 0 100%; justify-content: flex-start; text-align: left; border: 0; background: none; padding-left: 0; }
    .installation .bv-dfoot > .aside { color: var(--accent); }
    .installation .bv-dfoot > .grow, .installation .bv-dfoot > .dup { display: none; }
    .installation .bv-dfoot > .chip:not(.aside) { flex: 1 1 0; justify-content: center; }
    .installation [data-bv-form] .bv-form > label:has(> [data-bvf="name"]) { grid-column: 1 / -1; }
  }
  @media (max-width: 560px) {
    .installation .bv-chhead { display: none; }
    .installation .bv-chedit { grid-template-columns: 30px minmax(0, 1fr) minmax(0, 1fr); }
    .installation .bv-chedit select { grid-column: span 2; }
    .installation .bv-chedit .no { grid-row: span 2; align-self: start; padding-top: 8px; }
    .installation .bv-chedit .cap { display: block; }
  }
  .installation .bv-addrow { justify-self: start; }
  @media (max-width: 560px) {
    .installation .bve .bve-field, .installation .bve .seg { width: 100%; }
    .installation .bve .seg { display: grid; grid-template-columns: 1fr 1fr; }
    .installation .bve .seg button { border: 0; box-shadow: 1px 0 var(--line), 0 1px var(--line); }
    .installation .bve .seg button:last-child:nth-child(odd) { grid-column: 1 / -1; }
  }
  .installation .bv-cabview { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .installation .bv-cabview > * { min-width: 0; }
  .installation .bv-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
  .installation .bv-line p { margin: 0; flex: 1 1 300px; min-width: 0; font-size: calc(13px * var(--fs)); color: var(--muted); }
  .installation .bv-line p > b { color: var(--text); font-weight: 500; font-size: calc(15px * var(--fs)); margin-right: 8px; }
  .installation .bv-hint { display: flex; align-items: center; gap: 8px; padding: 2px 6px 2px 12px; border-radius: 10px; background: var(--warn-soft); font-size: calc(13px * var(--fs)); }
  .installation .bv-hint.error { background: var(--bad-soft); }
  .installation .bv-hint i { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--warn); }
  .installation .bv-hint.error i { background: var(--bad); }
  .installation .bv-hint p { margin: 0; flex: 1 1 auto; min-width: 0; color: var(--text); }
  .installation .bv-hint b { font-weight: 500; }
  .installation .bv-tbtn[aria-pressed="true"] { background: var(--accent-soft); }
  .installation details.bv-help > summary { cursor: pointer; font-size: calc(13px * var(--fs)); color: var(--muted); padding: 2px 0; width: fit-content; }
  .installation details.bv-help > p { margin-top: 6px; }
  @media (max-width: 720px) {
    .installation .bv-line p { flex: 1 1 0; }
    .installation .bv-line .bv-access, .installation .bv-line .bv-base { display: none; }
  }
  /* the cable between two coupled FBA14, beside and between the rails; isolated, so that it stays
     below the bars that stick to the top */
  .installation .bv-cabview { position: relative; isolation: isolate; }
  .installation .bv-cabview > svg.bv-wires { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; z-index: 2; grid-column: auto; }
  .installation .bv-wires path { fill: none; stroke: var(--accent); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
  .installation .bv-wires circle { fill: var(--accent); }
  .installation .bv-wires path:not(.row) { stroke: #3a7d44; stroke-width: 3; }
  .installation .bv-wires circle { fill: #3a7d44; }
  .installation .bv-run[data-bv-covers]::before, .installation .bv-run[data-bv-covers]::after { border-color: #3a7d44; }
  .installation .bv-wires path.row { stroke: #3a5fbf; stroke-width: 3; stroke-linecap: butt; }
  .installation .bv-wires path.row.cable { stroke: #3a7d44; }
  .installation button.bvr-foot.bvr-wired { justify-self: center; position: relative; z-index: 3; margin: 2px 0; padding: 2px 14px; border-radius: 99px; border: 2px solid #3a5fbf; background: var(--surface); color: var(--text); font-weight: 600; }
  .installation button.bvr-foot.bvr-wired[data-kind="cable"] { border-color: #3a7d44; }
  .installation .bv-pair { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 8px; padding: 10px 12px 12px; border-radius: 10px; background: var(--accent-soft); border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); }
  .installation .bv-pair p { grid-column: 1 / -1; margin: 0; }
  @media (max-width: 560px) { .installation .bv-pair { grid-template-columns: minmax(0, 1fr); } }
  .installation .bv-hits { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; font-size: calc(13px * var(--fs)); color: var(--muted); }
  .installation .bv-hits:not(.idle) { margin-top: 8px; }
  .installation .bv-hits .bv-hitlist { display: contents; }
  .installation .bv-hits .chip { max-width: 100%; white-space: normal; text-align: left; height: auto; }
  .installation .chip.bv-cabchip { gap: 8px; }
  .installation .bv-cabchip i { width: 16px; height: 16px; flex: none; display: inline-grid; place-content: center; border-radius: 5px; border: 2px solid var(--muted); }
  .installation .bv-cabchip[aria-pressed="true"] i { background: var(--accent); border-color: var(--accent); }
  .installation .bv-cabchip[aria-pressed="true"] i::after { content: ""; width: 8px; height: 4px; border: solid var(--surface); border-width: 0 0 2px 2px; transform: translateY(-1px) rotate(-45deg); }
  .installation .chip.bv-cabchip[aria-pressed="false"] { color: var(--muted); background: var(--surface); border-style: dashed; }
  .installation .bv-folded { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; border: 1px dashed var(--input-line); border-radius: var(--radius); padding: 10px 14px; }
  .installation .bv-folded b { font-weight: 500; }
  .installation .bv-folded .chip { margin-left: auto; }
  /* the cable from one cabinet to the next: it bridges the gap of the list, its label changes it. It runs
     in the cards' left padding, so it crosses no heading, button or device */
  .installation .bv-run { position: relative; display: flex; margin: -10px 0; padding: 18px 0 18px 24px; }
  .installation .bv-run::before { content: ""; position: absolute; left: 3px; top: 0; bottom: 0; border-left: 3px solid var(--accent); }
  .installation .bv-run::after { content: ""; position: absolute; left: 4px; top: 50%; width: 20px; margin-top: -1.5px; border-top: 3px solid var(--accent); }
  .installation .bv-run.open::before, .installation .bv-run.open::after { border-color: var(--warn); border-style: dashed; }
  .installation button.bv-runchip { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; min-height: 32px; padding: 4px 14px; border-radius: 16px; border: 1px solid var(--accent); background: var(--surface); color: var(--text); font: inherit; font-size: calc(13px * var(--fs)); text-align: left; cursor: pointer; }
  .installation button.bv-runchip:hover { background: var(--accent-soft); }
  .installation button.bv-runchip:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .installation .bv-runchip b { font-weight: 600; }
  .installation .bv-runchip svg { width: 14px; height: 14px; fill: var(--accent); }
  .installation .bv-runto { color: var(--muted); }
  .installation .bv-run.open button.bv-runchip { border-color: var(--warn); background: var(--warn-soft); color: var(--warn); }
  .installation .bv-run.open .bv-runchip svg { fill: var(--warn); }
  .installation .bv-run.open .bv-runto { color: inherit; }
  .installation .bv-cab .bv-cabhead { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
  .installation .bv-cab .bv-cabhead h3 { margin: 0; }
  ${RAIL_CSS}
  @media (max-width: 560px) {
    .installation .bv-hide-s { display: none; }
  }`;

export const busView = {
  ...sendersView,
  ...writeView,

  // ---- the data, looked up ------------------------------------------------------------------

  _bv() {
    // everything the view needs, computed once per draw
    const doc = this._in.doc;
    const data = doc.installation;
    const types = doc.bus_types ?? {};
    const rows = new Map();
    data.cabinets.forEach((c, i) => c.rows.forEach((r, j) => rows.set(r.id, { cab: c, row: r, pos: [i, j] })));
    const devices = new Map();
    const manual = new Map();
    const gws = new Map();
    for (const gw of doc.gateways ?? []) {
      gws.set(gw.entry_id, gw);
      for (const d of gw.devices ?? []) devices.set(`${gw.entry_id}|${d.note_key}`, { gw, d });
      for (const m of gw.manual ?? []) manual.set(`${gw.entry_id}|${m.id}`, { gw, m });
    }
    const buses = data.buses;
    const bus = buses.find((b) => b.id === this._in.bus.id) ?? buses[0] ?? null;
    const checks = (bus && doc.installation_checks?.buses?.[bus.id]) || { items: [], supplies: { mode: "range", supplies: [], unfed: [] }, used: 0, duplicates: [] };
    const modules = bus ? data.modules.filter((m) => m.bus === bus.id) : [];
    const byId = new Map(data.modules.map((m) => [m.id, m]));
    return { doc, data, types, rows, devices, manual, gws, buses, bus, checks, modules, byId };
  },

  _bvType(v, m) {
    return v.types[typeKey(m.type)] ?? null;
  },

  // the bus strip lies on it: a device of the bus, or a coupler that carries it on
  _bvBridged(v, m) {
    return !OFF.includes(this._bvRole(v, m)) || isCoupler(m);
  },

  // the last device of a row is where the bus goes on: the connection is made from there too
  _bvConnButton(v, m) {
    const B = this._t.inst.busv;
    const at = v.byId.get(m.id);
    if (!at?.row || !this._bvBridged(v, at) || v.modules.some((x) => x.row === at.row && x.slot > at.slot && this._bvBridged(v, x))) return "";
    const key = `link|${at.row}${isCoupler(at) ? `|${at.id}` : ""}`;
    return `<span class="bve-field">${esc(B.rowNext)}<button type="button" class="chip" data-bve-open="${esc(key)}">${esc(B.conn.edit)}</button></span>`;
  },

  _bvRole(v, m) {
    return m.role || this._bvType(v, m)?.role || "other";
  },

  _bvTe(v, m) {
    return m.te || this._bvType(v, m)?.te || 1;
  },

  _bvCount(v, m) {
    // how many addresses a module takes: the catalog's, at least its highest channel
    if (["master", "supply", "foreign", "accessory"].includes(this._bvRole(v, m))) return 0;
    const n = Math.max(this._bvType(v, m)?.addresses ?? 0, ...m.channels.map((c) => c.n), 0);
    return n || 1;
  },

  _bvRange(v, m) {
    const n = this._bvCount(v, m);
    if (m.first_address == null || !n) return null;
    return n === 1 ? `${m.first_address}` : `${m.first_address}–${m.first_address + n - 1}`;
  },

  _bvAddr(m, c) {
    return m.first_address == null ? null : m.first_address + c.n - 1;
  },

  _bvPower(v, m) {
    const own = watts(m.power);
    if (own !== null) return { w: own, from: "user" };
    const table = this._bvType(v, m)?.power;
    return table != null ? { w: table, from: "table" } : { w: null, from: "" };
  },

  _bvTitle(v, m) {
    // the type and the name a module was given; a placeholder master says it is one
    const B = this._t.inst.busv;
    const type = m.type || B.unknownType;
    if (m.placeholder) return `${type} (${B.placeholder})`;
    return m.name ? `${type} · ${m.name}` : type;
  },

  _bvSlot(v, m) {
    const te = this._bvTe(v, m);
    return te <= 1 ? fmtNum(m.slot) : `${fmtNum(m.slot)}–${fmtNum(m.slot + te - 1)}`;
  },

  _bvPlace(v, m) {
    const found = m.row ? v.rows.get(m.row) : null;
    if (!found) return "";
    return `${found.cab.name} · ${found.row.name} · ${this._t.inst.busv.slot} ${this._bvSlot(v, m)}`;
  },

  _bvChannel(v, m, c) {
    // what a channel is: a device in Home Assistant, an entry by hand, or only a name here
    const ha = c.device_key ? v.devices.get(`${c.entry_id}|${c.device_key}`) : null;
    const hand = c.manual_id ? v.manual.get(`${c.entry_id}|${c.manual_id}`) : null;
    const B = this._t.inst.busv;
    const name = c.unused ? B.free : ha?.d.name || hand?.m.name || c.name || (c.device_key ? c.device_key : B.channelN(c.n));
    return { ha, hand, name, missing: Boolean(c.device_key && !ha) };
  },

  _bvChannels(v) {
    // every channel of the bus that is not free, with its address
    return v.modules.flatMap((m) => m.channels.filter((c) => !c.unused).map((c) => ({ m, c, a: this._bvAddr(m, c) })));
  },

  _bvOrder(v, list) {
    // the bus order: cabinet, row, slot; modules without a place at the end
    const pos = (m) => v.rows.get(m.row)?.pos;
    return [...list].sort((a, b) => {
      const x = pos(a);
      const y = pos(b);
      if (!x || !y) return !x - !y || this._bvTitle(v, a).localeCompare(this._bvTitle(v, b));
      return x[0] - y[0] || x[1] - y[1] || a.slot - b.slot;
    });
  },

  _bvSupplyOf(v, m) {
    // the supply (or section) that feeds a module, from the server's load calculation
    return (v.checks.supplies?.supplies ?? []).find((s) => s.members.includes(m.id) || s.module === m.id || (s.modules ?? []).includes(m.id)) ?? null;
  },

  _bvMasterSupply(v, m) {
    // what the FAM14 itself delivers, as the server reckons it: written down, its integrated 12 W
    // (up to production week 07/22), or 0 W when the FSNT14 that came with it sits beside it
    for (const s of v.checks.supplies?.supplies ?? []) {
      const found = (s.master_supply ?? []).find((x) => x.module === m.id);
      if (found) return found;
    }
    const own = watts(m.supply_watts);
    return own != null ? { watts: own, from: "entered" } : { watts: this._bvType(v, m)?.supply ?? 12, from: "integrated" };
  },

  _bvMasterText(v, m, long = false) {
    const B = this._t.inst.busv;
    const own = this._bvMasterSupply(v, m);
    if (!own.watts) return B.masterViaFsnt;
    return long ? B.masterDelivers(fmtNum(own.watts), own.from) : B.masterSupply(fmtNum(own.watts));
  },

  _bvSupplyName(v, s) {
    const B = this._t.inst.busv;
    const m = s.module ? v.byId.get(s.module) : null;
    if (!m) return s.state === "none" ? B.noSupply : B.famSupply;
    return this._bvRole(v, m) === "master" ? B.famSupply : this._bvTitle(v, m);
  },

  _bvLinks(v, entryId, noteKey) {
    // the senders taught into a device of Home Assistant (the links of the documentation)
    const gw = v.gws.get(entryId);
    return (gw?.links ?? []).filter((l) => l.to_key === noteKey);
  },

  // ---- links ------------------------------------------------------------------------------------

  _bvL(type, id, label, cls = "bv-lnk") {
    return `<button class="${cls}" data-bv-go="${type}|${esc(id)}">${label}</button>`;
  },

  _bvHaLink(v, ha) {
    // a device of Home Assistant: its row in the Devices view, else its row in the table
    const B = this._t.inst.busv;
    const entity = ha.d.name;
    return `<button class="tag ent" data-in-goto="${esc(ha.d.key)}" title="${esc(B.openDevice)}">${esc(entity)}</button>`;
  },

  // ---- the view -----------------------------------------------------------------------------------

  _busView() {
    const v = this._bv();
    const B = this._t.inst.busv;
    const state = this._in.bus;
    if (!state.id && v.bus) state.id = v.bus.id;
    if (!v.bus) {
      return { body: `<div class="gwempty"><p>${esc(B.noBus)}</p><button class="chip" data-bv-act="bus-new">${esc(B.addBus)}</button></div>${this._bvDrawer(v)}` };
    }
    if (state.sub === "list") {
      const page = this._bvList(v);
      return { ...page, body: `${page.body}${this._bvDrawer(v)}` };
    }
    // the cabinets tab: the bus in one line, its looks, what adds to it and what works on it
    const body = { addresses: () => this._bvAddresses(v), supplies: () => this._bvSupplies(v), checks: () => this._bvChecksView(v), cabinets: () => this._bvCabinets(v), read: () => this._bvRead(v) }[state.sub]();
    return {
      sub: this._bvLine(v),
      bar: this._bvViewSwitch(state.sub),
      main: this._bvAddMenu(),
      // the list of all checks already says what the hint would
      hint: state.sub === "checks" ? "" : this._bvHint(v),
      body: `${this._bvFrame(v)}${body}${this._bvDrawer(v)}`,
    };
  },

  // the views of the tab, side by side: none of them hides in a menu
  _bvViewSwitch(current) {
    const B = this._t.inst.busv;
    const found = this._bvFound(this._bv()).length;
    const label = (m) => (m === "read" ? esc(B.readBus) : m === "checks" ? `${esc(B.subs.checks)}${found ? ` <b class="bv-n">${found}</b>` : ""}` : esc(B.main[m]));
    const seg = MAIN.map((m) => `<button data-in-main="${m}" aria-pressed="${current === m}">${label(m)}</button>`).join("");
    return `<div class="seg bv-viewseg" role="group" aria-label="${esc(B.views)}">${seg}</div>`;
  },

  // the choice of the bus, once there are several
  _bvFrame(v) {
    const B = this._t.inst.busv;
    const state = this._in.bus;
    if (!state.id) state.id = v.bus.id;
    return v.buses.length > 1 ? `<div class="bv-bar"><span class="isub">${esc(B.bus)}:</span>${v.buses.map((b) => `<button class="ul-chip" data-bv-bus="${esc(b.id)}" aria-pressed="${b.id === v.bus.id}">${esc(this._bvBusName(v, b))}</button>`).join("")}</div>` : "";
  },

  _bvFound(v) {
    return v.checks.items.filter((i) => i.level !== "info").sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
  },

  _bvHint(v) {
    const B = this._t.inst.busv;
    const found = this._bvFound(v);
    if (!found.length) return "";
    // where the first finding has nowhere to lead, the list of all checks does
    const jump = this._bvFindingJump(v, found[0]) || `<button class="bv-tbtn" data-bv-sub="checks">${esc(B.allChecks(found.length))}</button>`;
    return `<div class="bv-hint ${found[0].level}"><i aria-hidden="true"></i><p><span class="sr-only">${esc(B.levels[found[0].level])}: </span><b>${esc(this._bvFindingTitle(found[0]))}</b></p>${jump}</div>`;
  },

  _bvAddMenu() {
    const B = this._t.inst.busv;
    const item = (attrs, label) => `<button ${attrs}>${esc(label)}</button>`;
    const add = item('data-bv-act="module-new"', B.addModule) + item('data-bv-act="cabinet-new"', B.addCabinet);
    return `<details class="imenu bv-addmenu"><summary class="chip primary">+ ${esc(B.addMenu)}</summary><div class="items">${add}</div></details>`;
  },

  _bvFindingTitle(item) {
    const words = this._t.inst.busv.checks[item.code];
    if (!words) return item.code;
    return typeof words.title === "function" ? words.title(item.args ?? {}) : words.title;
  },

  // to what the first finding is about: its device in the cabinet, else its drawer, else its row
  _bvFindingJump(v, item) {
    const target = (item.targets ?? []).find((x) => ["module", "channel", "row"].includes(x.type));
    if (!target) return "";
    const id = target.type === "channel" ? target.id.split(":")[0] : target.id;
    const to = target.type === "row" ? `row|${id}` : v.byId.get(id)?.row ? `place|${id}` : `module|${id}`;
    return `<button class="bv-tbtn" data-bv-go="${esc(to)}">${esc(this._t.inst.busv.look)}</button>`;
  },

  _bvBusName(v, b) {
    const B = this._t.inst.busv;
    if (b.name) return b.name;
    const gw = b.access.map((a) => v.gws.get(a.entry_id)?.title).find(Boolean);
    return gw ? B.busOver(gw) : B.bus;
  },

  _bvLine(v) {
    // the bus in one line: its name opens its data, then its master and the base ID
    const B = this._t.inst.busv;
    const master = v.byId.get(v.bus.master ?? "");
    const who = master ? this._bvL("module", master.id, esc(this._bvTitle(v, master))) : `<span class="tag bad">${esc(B.noMaster)}</span>`;
    return `<div class="bv-line"><p><button class="bv-lnk bv-busname" data-bv-act="bus-edit" data-bv-id="${esc(v.bus.id)}" title="${esc(B.editBus)}">${esc(this._bvBusName(v, v.bus))}</button> · ${who} <span class="bv-base">· ${esc(B.baseId)} <span class="mono">${esc(v.bus.base_id || "–")}</span></span></p></div>`;
  },

  _bvBusData(v) {
    // above reading the bus: where the master sits and how Home Assistant reaches it
    const B = this._t.inst.busv;
    const master = v.byId.get(v.bus.master ?? "");
    const place = master ? this._bvPlace(v, master) : "";
    const access = v.bus.access.map((a) => `${v.gws.get(a.entry_id)?.title ?? B.gatewayGone} (${a.via === "wired" ? B.wired : B.radio})`).join(", ");
    const path = v.bus.access.some((a) => a.via === "wired") ? B.wiredPath : B.radioPath;
    const where = !master ? "" : place ? `${this._bvL("place", master.id, esc(place))} · ` : `<span class="tag warn">${esc(B.noPlace)}</span> · `;
    return `<div class="bv-box bv-busdata"><p>${where}<span class="bv-access" title="${esc(path)}">${esc(access || B.noAccess)}</span></p><button class="chip" data-bv-act="bus-edit" data-bv-id="${esc(v.bus.id)}">${esc(B.editBus)}</button></div>`;
  },

  // ---- list: module, then its channels ----------------------------------------------------------

  _bvList(v) {
    // one table: address first, then device and channel, place, Home Assistant, senders ...;
    // sorted by a click on a column head, filtered by the search and the chips; a module stays
    // together with its channels, free address ranges show between modules when sorted by address
    const t = this._t;
    const B = t.inst.busv;
    const state = this._in;
    const L = state.bus.list;
    const q = state.q.trim().toLowerCase();
    const dups = new Set(v.checks.duplicates ?? []);
    const info = (m, c) => this._bvChannel(v, m, c);
    const text = (m, c) => searchable([m.type, m.name, this._bvPlace(v, m), this._bvRange(v, m), ...(c ? [info(m, c).name, info(m, c).ha?.d.id, info(m, c).ha?.d.area, info(m, c).hand?.m.address, c.feedback_id, c.function, this._bvAddr(m, c)] : [])]);
    // the filters: one of the chips, a role, a cabinet or row
    const chanPass = (m, c) => {
      const a = this._bvAddr(m, c);
      if (L.f === "dup" && !(a != null && dups.has(a))) return false;
      if (L.f === "noaddr" && a != null) return false;
      if (L.f === "ha" && !c.device_key) return false;
      if (L.f === "doc" && (c.device_key || c.unused)) return false;
      return !q || text(m, c).includes(q);
    };
    const modPass = (m) => {
      if (L.role && this._bvRole(v, m) !== L.role) return false;
      if (L.place) {
        const found = m.row ? v.rows.get(m.row) : null;
        if (L.place === "none" ? found : !found || (L.place.startsWith("c:") ? found.cab.id !== L.place.slice(2) : found.row.id !== L.place.slice(2))) return false;
      }
      return true;
    };
    const channelFilter = ["dup", "ha", "doc"].includes(L.f);
    const shown = [];
    for (const m of v.modules) {
      if (!modPass(m)) continue;
      const head = !q || text(m).includes(q);
      const headOk = L.f === "noaddr" ? this._bvCount(v, m) > 0 && m.first_address == null : !channelFilter;
      const chs = m.channels.filter((c) => chanPass(m, c) || (head && headOk && !channelFilter && L.f !== "noaddr"));
      if ((head && headOk) || chs.length) shown.push({ m, chs: L.f === "noaddr" && head && headOk ? m.channels : chs });
    }
    // the order: address (none last), place (bus order), type, name; asc or desc
    const order = new Map(this._bvOrder(v, v.modules).map((m, i) => [m.id, i]));
    const key = {
      address: (m) => (m.first_address == null ? null : m.first_address),
      place: (m) => (m.row ? order.get(m.id) : null),
      type: (m) => (m.type ? m.type.toLowerCase() : null),
      name: (m) => (m.name || info(m, m.channels[0] ?? { n: 1 }).name || "").toLowerCase() || null,
    }[L.sort] ?? ((m) => m.first_address);
    shown.sort((x, y) => {
      const a = key(x.m);
      const b = key(y.m);
      if (a == null || b == null) return (a == null) - (b == null) || this._bvTitle(v, x.m).localeCompare(this._bvTitle(v, y.m));
      return (typeof a === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true })) * L.dir || this._bvTitle(v, x.m).localeCompare(this._bvTitle(v, y.m));
    });
    // the columns: address and device always, the others as chosen in the column menu
    const shownCols = LIST_COLUMNS.filter((c) => LIST_FIXED.includes(c) || state.bus.cols.has(c));
    const cls = { address: "bv-a mono", place: "bv-place", senders: "bv-hide-s", feedback: "mono bv-hide-s", power: "num", supply: "bv-hide-s" };
    const cells = (row) => shownCols.map((c) => `<td${cls[c] ? ` class="${cls[c]}"` : ""}>${row[c] ?? ""}</td>`).join("");
    const chRow = (m, c) => {
      const a = this._bvAddr(m, c);
      const x = info(m, c);
      const senders = x.ha ? this._bvLinks(v, c.entry_id, c.device_key).map((l) => `<button class="tag" data-bv-go="sender|${esc(l.from_id || l.from_name)}">${esc(l.from_name || (l.source === "assigned" ? this._profile(l.role) : l.from_id))}</button>`).join("") : "";
      const ha = x.ha ? this._bvHaLink(v, x.ha) : c.unused ? "" : x.missing ? `<span class="tag warn">${esc(B.haMissing)}</span>` : `<span class="tag doc">${esc(x.hand ? B.byHand : B.documented)}</span>`;
      const addr = a != null ? `<span class="mono">${a}</span>${dups.has(a) ? ` <span class="tag bad">${esc(B.twice)}</span>` : ""}` : `<span class="tag warn">${esc(B.none)}</span>`;
      return `<tr class="bv-ch${c.unused ? " bv-unused" : ""}${a != null && dups.has(a) ? " dup" : ""}" data-r="${this._bvRole(v, m)}">${cells({ address: addr, device: `<span class="isub">${esc(B.channelShort(c.n))}</span> ${c.unused ? esc(B.free) : this._bvL("channel", `${m.id}:${c.n}`, esc(x.name))}${x.ha ? `<div class="isub mono">${esc(x.ha.d.id)}</div>` : ""}`, ha, senders: `<div class="chips">${senders}</div>`, feedback: esc(c.feedback_id || "–") })}</tr>`;
    };
    const modRow = (m) => {
      const p = this._bvPower(v, m);
      const sup = this._bvSupplyOf(v, m);
      const role = this._bvRole(v, m);
      const place = this._bvPlace(v, m);
      const power = OFF.includes(role) ? '<span class="isub">–</span>' : role === "master" ? `<span class="isub">${esc(this._bvMasterText(v, m))}</span>` : role === "supply" ? `<span class="isub">${esc(B.delivers(fmtNum(watts(m.supply_watts) ?? this._bvType(v, m)?.supply ?? 12)))}</span>` : p.w != null ? `${esc(fmtNum(p.w))} W${p.from === "user" ? ` <span class="tag">${esc(B.entered)}</span>` : ""}` : `<span class="tag warn">${esc(B.noValue)}</span>`;
      const range = this._bvRange(v, m) ?? (this._bvCount(v, m) ? `<span class="tag warn">${esc(B.none)}</span>` : "–");
      const tags = [m.placeholder ? `<span class="tag doc">${esc(B.placeholder)}</span>` : "", role === "master" ? `<span class="tag kind" data-r="master">${esc(B.roles.master)}</span>` : role === "supply" ? `<span class="tag kind" data-r="supply">${esc(B.roles.supply)}</span>` : OFF.includes(role) ? `<span class="tag doc">${esc(B.roles[role])}</span>` : ""].join("");
      return `<tr class="bv-mod" data-r="${role}" data-in-row="bv|${esc(m.id)}">${cells({ address: `<b>${range}</b>`, device: `${this._bvL("module", m.id, `<b>${esc(m.type || B.unknownType)}</b>`)} ${m.name ? esc(m.name) : ""} ${tags}<div class="isub">${esc(B.te(fmtNum(this._bvTe(v, m))))}${m.legacy_location ? ` · ${esc(B.before)} „${esc(m.legacy_location)}“` : ""}</div>`, place: place ? this._bvL("place", m.id, esc(place)) : `<span class="tag warn">${esc(B.noPlace)}</span>`, power, supply: sup ? this._bvL("supply", sup.module ?? "", esc(this._bvSupplyName(v, sup))) : '<span class="isub">–</span>' })}</tr>`;
    };
    // free address ranges between modules: sorted by address, upwards, without a filter
    const gaps = L.sort === "address" && L.dir > 0 && !q && !L.f && !L.role && !L.place;
    const free = (from, to) => `<tr class="free"><td colspan="${shownCols.length}">${esc(B.freeRange(from === to ? `${from}` : `${from}–${to}`))}</td></tr>`;
    let body = "";
    let prev = 0;
    let unaddressed = false;
    for (const { m, chs } of shown) {
      const first = m.first_address;
      if (gaps && first != null && first > prev + 1) body += free(prev + 1, first - 1);
      if (gaps && first == null && !unaddressed && this._bvCount(v, m)) {
        if (prev < ADDRESSES) body += free(prev + 1, ADDRESSES);
        body += `<tr class="free"><td colspan="${shownCols.length}"><b>${esc(B.withoutAddress)}</b></td></tr>`;
        unaddressed = true;
        prev = ADDRESSES;
      }
      body += modRow(m) + chs.map((c) => chRow(m, c)).join("");
      if (first != null) prev = Math.max(prev, first + this._bvCount(v, m) - 1);
    }
    if (gaps && !unaddressed && prev < ADDRESSES) body += free(prev + 1, ADDRESSES);
    const th = (col, label, cls = "") => `<th class="sortable${cls ? ` ${cls}` : ""}" data-bv-sort="${col}"${L.sort === col ? ` aria-sort="${L.dir > 0 ? "ascending" : "descending"}"` : ""}><span>${esc(label)}</span><i class="sarrow">${L.sort === col && L.dir < 0 ? "↓" : "↑"}</i></th>`;
    const heads = { address: th("address", B.cols.address), device: th("name", B.cols.device).replace("</th>", ` <button class="tag bv-sorttype" data-bv-sort="type"${L.sort === "type" ? ' aria-pressed="true"' : ""}>${esc(B.sortType)} ${L.sort === "type" && L.dir < 0 ? "↓" : "↑"}</button></th>`), place: th("place", B.cols.place), type: "", ha: `<th>${esc(B.cols.ha)}</th>`, senders: `<th class="bv-hide-s">${esc(B.cols.senders)}</th>`, feedback: `<th class="bv-hide-s">${esc(B.cols.feedback)}</th>`, power: `<th class="num">${esc(B.cols.power)}</th>`, supply: `<th class="bv-hide-s">${esc(B.cols.supply)}</th>` };
    const head = `<tr>${shownCols.map((c) => heads[c]).join("")}<th class="rmenu"></th></tr>`;
    const colMenu = `<details class="colmenu bv-colmenu" ${this._in.colMenu ? "open" : ""}><summary class="chip">${esc(this._t.inst.columns)}</summary><div class="items"><div class="colgroup"><button class="tag" data-bv-lcols="all">${esc(this._t.inst.colAll)}</button><button class="tag" data-bv-lcols="none">${esc(this._t.inst.colNone)}</button></div>${LIST_COLUMNS.map((c) => `<label><input type="checkbox" data-bv-lcol="${c}" ${LIST_FIXED.includes(c) ? "checked disabled" : state.bus.cols.has(c) ? "checked" : ""}>${esc(B.cols[c])}</label>`).join("")}<span class="isub">${esc(B.colsHint)}</span></div></details>`;
    const unassigned = (this._in.doc.installation_checks?.unassigned ?? []).filter((u) => v.bus.access.some((a) => a.entry_id === u.entry_id));
    const assign = unassigned.length
      ? `<div class="bv-box"><div class="bv-bar"><b>${esc(B.unassignedTitle(unassigned.length))}</b><span class="isub">${esc(B.unassignedHint)}</span></div><div class="chips">${unassigned.map((u) => {
          const found = v.devices.get(`${u.entry_id}|${u.device_key}`);
          return `<button class="chip small" data-bv-assign="${esc(u.entry_id)}|${esc(u.device_key)}">+ ${esc(found ? `${found.d.name}${found.d.model ? ` (${found.d.model})` : ""}` : u.device_key)}</button>`;
        }).join("")}</div></div>`
      : "";
    // the filter chips count what they would leave
    const all = v.modules.flatMap((m) => m.channels.map((c) => [m, c]));
    const counts = {
      "": v.modules.length,
      dup: all.filter(([m, c]) => !c.unused && this._bvAddr(m, c) != null && dups.has(this._bvAddr(m, c))).length,
      noaddr: v.modules.filter((m) => this._bvCount(v, m) && m.first_address == null).length,
      ha: all.filter(([, c]) => c.device_key).length,
      doc: all.filter(([, c]) => !c.device_key && !c.unused).length,
    };
    const chip = (f) => `<button class="ul-chip${f === "dup" && counts[f] ? " w" : ""}" data-bv-lf="${f}" aria-pressed="${L.f === f}">${esc(B.listFilters[f || "all"])} <b>${counts[f]}</b></button>`;
    const roles = [...new Set(v.modules.map((m) => this._bvRole(v, m)))];
    const roleSel = `<select data-bv-lrole aria-label="${esc(B.role)}"><option value="">${esc(B.role)}: ${esc(B.listFilters.all)}</option>${roles.map((r) => `<option value="${r}"${L.role === r ? " selected" : ""}>${esc(B.roles[r] ?? r)}</option>`).join("")}</select>`;
    const places = v.data.cabinets.flatMap((c) => [[`c:${c.id}`, c.name], ...c.rows.map((r) => [`r:${r.id}`, `${c.name} · ${r.name}`])]);
    const placeSel = `<select data-bv-lplace aria-label="${esc(B.cols.place)}"><option value="">${esc(B.cols.place)}: ${esc(B.listFilters.all)}</option>${places.map(([id, n]) => `<option value="${esc(id)}"${L.place === id ? " selected" : ""}>${esc(n)}</option>`).join("")}<option value="none"${L.place === "none" ? " selected" : ""}>${esc(B.noPlace)}</option></select>`;
    const filtered = L.f || L.role || L.place || q;
    const reset = filtered ? `<button class="ul-chip" data-bv-lreset>${esc(B.listReset)}</button>` : "";
    const table = this._ulCard(`<div class="tablewrap"><table class="itable bv-list"><thead>${head}</thead><tbody>${body ? body.replace(/<\/tr>/g, '<td class="rmenu"></td></tr>') : `<tr><td colspan="${shownCols.length + 1}" class="none">${esc(B.nothing)}</td></tr>`}</tbody></table></div>`, this._ulFoot(B.listCount(v.modules.length)));
    // the column menu belongs to the title row, its choices to the menu of phones
    const items = colMenu.slice(colMenu.indexOf('<div class="items">') + 19, colMenu.lastIndexOf("</div></details>"));
    return {
      chips: ["", "dup", "noaddr", "ha", "doc"].map(chip).join(""),
      selects: `${roleSel}${placeSel}${reset}`,
      search: this._ulSearch(B.search),
      second: colMenu,
      more: this._ulSub(this._t.inst.columns, items),
      body: `${assign}${table}<p class="bv-note">${esc(B.listNote)}</p>`,
    };
  },

  // ---- the address plan -----------------------------------------------------------------------

  _bvAddresses(v) {
    const B = this._t.inst.busv;
    const map = new Map();
    for (const x of this._bvChannels(v)) if (x.a != null) map.set(x.a, [...(map.get(x.a) ?? []), x]);
    const cells = [];
    const q = this._in.q.trim().toLowerCase();
    const want = this._in.bus.addr ?? "all";
    const dups = [...map.values()].filter((list) => list.length > 1).length;
    // what the filter leaves out is dimmed, the plan keeps its shape
    const off = (used, dup, text) => ((want === "used" && !used) || (want === "free" && used) || (want === "dup" && !dup) || (q && !text.toLowerCase().includes(q)) ? " off" : "");
    for (let a = 1; a <= ADDRESSES; a++) {
      const list = map.get(a);
      if (!list) {
        cells.push(`<div class="bv-cell${off(false, false, String(a))}"><b>${a}</b><span class="t">${esc(B.freeShort)}</span></div>`);
        continue;
      }
      const x = list[0];
      const doc = !x.c.device_key;
      const title = list.map((y) => `${y.m.type} ${B.channelShort(y.c.n)}: ${this._bvChannel(v, y.m, y.c).name}`).join(" / ");
      cells.push(`<button class="bv-cell${list.length > 1 ? " dup" : ""}${doc ? " doc" : ""}${off(true, list.length > 1, `${a} ${title}`)}" data-r="${this._bvRole(v, x.m)}" data-bv-go="channel|${esc(x.m.id)}:${x.c.n}" title="${esc(title)}" aria-label="${esc(`${a}: ${title}`)}"><b>${a}</b><span class="t">${list.length > 1 ? "2×!" : esc(String(x.m.type).replace("-", ""))}</span></button>`);
    }
    const chip = (name, n, tone = "") => `<button class="ul-chip ${n ? tone : ""}" data-bv-addr="${name}" aria-pressed="${want === name}">${esc(B.addrFilters[name])} <b>${n}</b></button>`;
    const chips = `${chip("all", ADDRESSES)}${chip("used", map.size)}${chip("free", ADDRESSES - map.size)}${chip("dup", dups, "w")}`;
    const plan = `<div class="ul-card ul-pad"><div class="bv-bar"><h3 style="margin:0">${esc(B.planTitle)}</h3><span class="isub">${esc(B.planSub(map.size, ADDRESSES - map.size))}</span></div><div class="bv-addr">${cells.join("")}</div><p class="bv-note">${esc(B.planNote)}</p></div>`;
    return `${this._ulFilter({ chips, search: this._ulSearch(B.search) })}${plan}`;
  },

  // ---- power supplies -------------------------------------------------------------------------

  _bvSupplies(v) {
    const t = this._t;
    const B = t.inst.busv;
    const loads = v.checks.supplies ?? { mode: "range", supplies: [], unfed: [] };
    const lang = this._hass?.language || "en";
    const w = (n) => `${Number(n ?? 0).toLocaleString(lang, { maximumFractionDigits: 2 })} W`;
    const cards = loads.supplies.map((s) => {
      const pct = s.capacity ? Math.min(100, (s.load / s.capacity) * 100) : 100;
      const owner = s.module ? v.byId.get(s.module) : null;
      const feeders = (s.modules ?? (s.module ? [s.module] : [])).map((id) => v.byId.get(id)).filter(Boolean);
      const names = feeders.length ? feeders.map((m) => this._bvL("module", m.id, esc(this._bvRole(v, m) === "master" ? B.famSupply : this._bvTitle(v, m)))).join(" + ") : owner ? this._bvL("module", owner.id, esc(this._bvSupplyName(v, s))) : esc(this._bvSupplyName(v, s));
      const name = s.section ? `${esc(B.section(s.section))} · ${names}` : names;
      const members = s.members.map((id) => v.byId.get(id)).filter(Boolean).map((m) => {
        const p = this._bvPower(v, m);
        return `<tr><td>${this._bvL("module", m.id, esc(this._bvTitle(v, m)))}</td><td class="mono">${esc(this._bvRange(v, m) ?? "–")}</td><td class="num">${p.w != null ? esc(w(p.w)) : `<span class="tag warn">${esc(B.noValue)}</span>`}${p.from === "user" ? ` <span class="tag">${esc(B.entered)}</span>` : ""}</td></tr>`;
      }).join("");
      const tag = { ok: ["ok", B.state.ok], reserve: ["warn", B.state.reserve], over: ["bad", B.state.over], none: ["bad", B.noSupply] }[s.state];
      const where = s.range ? B.feedsRange(s.range.replace("-", "–")) : loads.mode === "place" ? B.feedsSection : B.feedsAll;
      return `<div class="bv-sec ${s.state}"><div class="bv-bar"><b>${name}</b><span class="tag ${tag[0]}">${esc(tag[1])}</span><span class="grow"></span><span class="isub">${esc(where)}</span></div><div class="bv-load" title="${esc(`${w(s.load)} / ${w(s.capacity)}`)}"><i class="${s.state === "ok" ? "" : s.state}" style="width:${pct}%"></i>${s.capacity ? `<span class="mark" style="left:${RESERVE * 100}%"><span>${esc(w(s.capacity * RESERVE))}</span></span>` : ""}</div><div class="bv-bar"><b>${esc(w(s.load))}</b><span class="isub">${esc(B.ofCapacity(w(s.capacity), s.capacity ? Math.round((s.load / s.capacity) * 100) : "–"))}${s.without_value.length ? ` · ${esc(B.withoutValue(s.without_value.length))}` : ""}</span></div>${members ? `<div class="tablewrap"><table class="itable"><thead><tr><th>${esc(B.cols.device)}</th><th>${esc(B.cols.address)}</th><th class="num">${esc(B.cols.power)}</th></tr></thead><tbody>${members}</tbody></table></div>` : ""}</div>`;
    }).join("");
    const unfed = loads.unfed.map((id) => v.byId.get(id)).filter(Boolean);
    const unfedBox = unfed.length ? `<div class="bv-box"><b>${esc(loads.mode === "place" ? B.unplacedConsumers : B.unfedTitle)}</b><div class="chips">${unfed.map((m) => `<button class="chip small" data-bv-go="module|${esc(m.id)}">${esc(this._bvTitle(v, m))} · ${esc(this._bvRange(v, m) ?? "–")}</button>`).join("")}</div></div>` : "";
    // the view of before: the supplies with their address ranges, per gateway, edited as they always were
    const legacy = v.bus.access.map((a) => (this._in.doc.gateways ?? []).find((g) => g.entry_id === a.entry_id)).filter(Boolean)
      .map((gw) => `<section class="gw">${this._instGwHead(gw)}${this._instBusOf(gw)}</section>`).join("");
    const legacyBox = legacy ? `<details class="bv-legacy" data-bv-legacy${this._in.bus.legacyOpen ? " open" : ""}><summary>${esc(B.legacyTitle)}</summary><p class="bv-note">${esc(B.legacyNote)}</p>${legacy}</details>` : "";
    return `<p class="bv-note">${esc(loads.mode === "place" ? B.modePlace : B.modeRange)}</p><div class="bv-secs">${cards || `<div class="none">${esc(B.nothing)}</div>`}</div>${unfedBox}${legacyBox}`;
  },

  // ---- checks ---------------------------------------------------------------------------------

  _bvTarget(v, target) {
    // a chip that jumps to what a finding is about
    const B = this._t.inst.busv;
    if (target.type === "module") {
      const m = v.byId.get(target.id);
      return m ? `<button class="chip small" data-bv-go="module|${esc(m.id)}">${esc(this._bvTitle(v, m))}</button>` : "";
    }
    if (target.type === "channel") {
      const [mid, n] = target.id.split(":");
      const m = v.byId.get(mid);
      const c = m?.channels.find((x) => String(x.n) === n);
      return c ? `<button class="chip small" data-bv-go="channel|${esc(target.id)}">${esc(`${m.type} ${B.channelShort(c.n)} · ${this._bvChannel(v, m, c).name}`)}</button>` : "";
    }
    if (target.type === "device") {
      const [entryId, key] = target.id.split("|");
      const found = v.devices.get(`${entryId}|${key}`);
      return `<button class="chip small" data-bv-assign="${esc(target.id)}">+ ${esc(found?.d.name ?? key)}</button>`;
    }
    if (target.type === "heard") return `<button class="chip small" data-bv-sub="read">${esc(B.addressN(target.id))}</button>`;
    if (target.type === "row") {
      const found = v.rows.get(target.id);
      return found ? `<button class="chip small" data-bv-go="row|${esc(target.id)}">${esc(`${found.cab.name} · ${found.row.name}`)}</button>` : "";
    }
    if (target.type === "view") return `<button class="chip small" data-bv-sub="${esc(target.id)}">${esc(B.subs[target.id] ?? target.id)}</button>`;
    if (target.type === "bus") return `<button class="chip small" data-bv-act="bus-edit" data-bv-id="${esc(target.id)}">${esc(B.editBus)}</button>`;
    return "";
  },

  _bvCheck(v, item) {
    const B = this._t.inst.busv;
    const words = B.checks[item.code] ?? { title: () => item.code, text: "" };
    const icon = { error: "!", warning: "!", info: "i", ok: "✓" }[item.level];
    const title = typeof words.title === "function" ? words.title(item.args ?? {}) : words.title;
    const targets = (item.targets ?? []).map((x) => this._bvTarget(v, x)).join("");
    return `<div class="bv-check ${item.level}"><span class="ic" aria-hidden="true">${icon}</span><div><b>${esc(title)}</b>${words.text ? `<div class="isub">${esc(words.text)}</div>` : ""}${targets ? `<div class="chips">${targets}</div>` : ""}</div></div>`;
  },

  _bvChecksView(v) {
    const B = this._t.inst.busv;
    const items = v.checks.items;
    const group = (level) => {
      const list = items.filter((i) => i.level === level);
      return list.length ? `<h3>${esc(B.levels[level])} (${list.length})</h3><div class="bv-checks">${list.map((i) => this._bvCheck(v, i)).join("")}</div>` : "";
    };
    const codes = new Set(items.map((i) => i.code));
    const passed = [["address_twice", B.passed.addresses], ["feedback_twice", B.passed.feedback], ["no_master", B.passed.master], ["supply_over", B.passed.supply]]
      .filter(([code]) => !codes.has(code) && !(code === "no_master" && codes.has("two_masters")) && !(code === "supply_over" && codes.has("section_without_supply")))
      .map(([, text]) => `<div class="bv-check ok"><span class="ic" aria-hidden="true">✓</span><div><b>${esc(text)}</b></div></div>`);
    return `${LEVELS.map(group).join("")}${passed.length ? `<h3>${esc(B.levels.ok)}</h3><div class="bv-checks">${passed.join("")}</div>` : ""}`;
  },

  // ---- cabinets and rows ------------------------------------------------------------------------

  _bvFlag(v, m) {
    // the worst finding about a module, as a dot on its tile
    const mine = this._bvMine(v, m).map((i) => i.level);
    return mine.includes("error") ? "bad" : mine.includes("warning") ? "warn" : "";
  },

  _bvSections(v) {
    // the sections of the rail by place (with a colour each); none while the address ranges decide
    const loads = v.checks.supplies ?? { mode: "range", supplies: [] };
    if (loads.mode !== "place") return [];
    return loads.supplies.map((s, i) => ({ ...s, color: SECTION_COLORS[i % SECTION_COLORS.length], ids: new Set([...s.members, ...(s.modules ?? [])]) }));
  },

  _bvRail(v, row, { edit = false, print = false, coupled, covered = null, foot = true } = {}) {
    // one row of a cabinet: the modules at their slots, spacers, separator bridges, the
    // terminating resistor and, below the rail, the bands of the supply sections
    const B = this._t.inst.busv;
    const lang = this._hass?.language || "en";
    const w = (n) => `${Number(n ?? 0).toLocaleString(lang, { maximumFractionDigits: 2 })} W`;
    const cols = Math.round(row.te * 2);
    const mods = v.data.modules.filter((m) => m.row === row.id && m.slot != null).sort((a, b) => a.slot - b.slot);
    const items = [];
    for (const m of mods) {
      const te = this._bvTe(v, m);
      const col = Math.round(m.slot * 2 - 1);
      const span = Math.max(1, Math.round(te * 2));
      const role = this._bvRole(v, m);
      const title = `${this._bvTitle(v, m)} · ${B.roles[role] ?? role} · ${this._bvPlace(v, m)}`;
      const says = (text) => `title="${esc(text)}"${print ? "" : ` aria-label="${esc(text)}"`}`;
      const clamp = '<span class="bvr-clamp"></span>';
      if (m.spacer_before && col > 1) items.push(`<div class="bvr-spacer" style="grid-column:${col - 1} / span 1" title="${esc(B.spacerShort)}"><span>DS14</span></div>`);
      const moves = edit ? `<div class="bvr-moves" style="grid-column:${col} / span ${span}"><button data-bv-move="${esc(m.id)}|-1" title="${esc(B.moveLeft)}" aria-label="${esc(`${m.type} ${B.moveLeft}`)}">◀</button><button data-bv-move="${esc(m.id)}|1" title="${esc(B.moveRight)}" aria-label="${esc(`${m.type} ${B.moveRight}`)}">▶</button></div>` : "";
      const tag = print ? "div" : "button";
      const go = print ? "" : ` data-bv-go="module|${esc(m.id)}" data-bv-drag="${esc(m.id)}"`;
      // a bus coupler has no address, but the bus runs over it: drawn like any device
      if (OFF.includes(role) && !isCoupler(m)) {
        items.push(`<${tag} class="bvr-tile foreign plain${coupled?.has(m.id) ? " coupled" : ""}${this._in.bus.hl === m.id ? " hl" : ""}" data-r="foreign"${go} data-hl="${esc(m.id)}" style="grid-column:${col} / span ${span}" ${says(title)}>${clamp}<span class="bvr-face"><span class="bvr-type">${soft(m.name || m.type || B.roles.foreign)}</span><span class="bvr-name">${esc(B.notOnBusTe(fmtNum(te)))}</span></span><span class="bvr-clamp low"></span></${tag}>${moves}`);
      } else {
        const count = this._bvCount(v, m);
        const leds = Array.from({ length: Math.min(count, 16) }, (_, i) => {
          const c = m.channels.find((x) => x.n === i + 1);
          const cls = !c || c.unused ? "free" : c.device_key ? "" : "doc";
          const title = `${B.channelShort(i + 1)}: ${c ? this._bvChannel(v, m, c).name : B.chUnknown}`;
          const of = !print && c?.device_key && !c.unused ? ` data-ha="${esc(`${c.entry_id}|${c.device_key}`)}" data-title="${esc(title)}"` : "";
          const name = c && !c.unused ? this._bvChannel(v, m, c).name : "";
          const word = !c ? "" : c.unused ? B.free : c.device_key ? "" : B.documented;
          return `<span class="bvr-ch" title="${esc(title)}"><i class="bvr-led${cls ? ` ${cls}` : ""}${i > 8 ? " two" : ""}" title="${esc(title)}"${of}>${i + 1}</i><span class="bvr-cn">${esc(name)}</span><span class="bvr-cs"${word ? ` data-len="${wordLen(word)}"` : ""}>${esc(word)}</span></span>`;
        }).join("");
        const flag = print ? "" : this._bvFlag(v, m);
        const range = this._bvRange(v, m);
        const adr = isCoupler(m) ? `<span class="bvr-adr watt">${esc(B.couplerTag)}</span>` : role === "master" ? `<span class="bvr-adr">${esc(B.masterTag)}</span>` : role === "supply" ? `<span class="bvr-adr watt">${esc(w(watts(m.supply_watts) ?? this._bvType(v, m)?.supply ?? 12))}</span>` : range ? `<span class="bvr-adr"><span>${soft(range)}</span></span>` : `<span class="bvr-adr none">${esc(B.none)}</span>`;
        const label = role === "master" ? this._bvMasterText(v, m) : m.name || "";
        const word = role === "master" || isCoupler(m) ? "" : `<span class="bvr-word">${esc(B.roles[role] ?? role)}</span>`;
        const documented = m.channels.length && !m.channels.some((c) => c.device_key) ? " doc" : "";
        const low = '<span class="bvr-clamp low"></span>';
        const text = [title, m.terminator ? B.terminatorShort : "", flag ? B.levels[flag === "bad" ? "error" : "warning"] : ""].filter(Boolean).join(" · ");
        items.push(`<${tag} class="bvr-tile${role === "master" ? " master" : ""}${coupled?.has(m.id) ? " coupled" : ""}${count ? "" : " plain"}${m.terminator ? " term" : ""}${documented}${flag ? ` flag-${flag}` : ""}${this._in.bus.hl === m.id ? " hl" : ""}" data-r="${esc(role)}"${go} data-hl="${esc(m.id)}" style="grid-column:${col} / span ${span}" ${says(text)}>${clamp}${adr}<span class="bvr-role"></span>${flag ? `<span class="bvr-flag${flag === "bad" ? " bad" : ""}" aria-hidden="true">!</span>` : ""}<span class="bvr-face"><span class="bvr-type">${soft(m.type || B.unknownType)}</span>${label ? `<span class="bvr-name">${esc(label)}</span>` : ""}${word}</span>${count ? `<span class="bvr-leds c${Math.ceil(Math.min(count, 16) / 4)}">${leds}</span>` : ""}${low}</${tag}>${moves}`);
      }
    }
    items.push(...this._bvBridges(v, row, mods.filter((m) => this._bvBridged(v, m)), print));
    for (const s of this._bvSections(v)) {
      const inRow = mods.filter((m) => s.ids.has(m.id));
      if (!inRow.length) continue;
      const a = Math.min(...inRow.map((m) => Math.round(m.slot * 2 - 1) - (m.spacer_before ? 1 : 0)));
      const b = Math.max(...inRow.map((m) => Math.round(m.slot * 2 - 1) + Math.round(this._bvTe(v, m) * 2)));
      const feeders = (s.modules ?? []).map((id) => v.byId.get(id)).filter(Boolean).map((m) => (this._bvRole(v, m) === "master" ? "FAM14" : m.type)).join(" + ") || B.noSupply;
      const bad = s.state === "over" || s.state === "none";
      const tag = print ? "div" : "button";
      items.push(`<${tag} class="bvr-band${bad ? " bad" : ""}" style="--sec:${s.color};grid-column:${Math.max(a, 1)} / ${Math.min(b, cols + 1)}"${print ? "" : ` data-bv-sub="supplies"`} title="${esc(`${B.section(s.section)}: ${w(s.load)} / ${w(s.capacity)}`)}"><b>${bad ? "! " : ""}${esc(s.section)}</b><span>${esc(`${feeders} · ${w(s.load)}`)}</span></${tag}>`);
    }
    const used = mods.reduce((n, m) => n + this._bvTe(v, m) + (m.spacer_before ? 0.5 : 0), 0);
    const foreign = mods.filter((m) => OFF.includes(this._bvRole(v, m))).length;
    const goes = row.next?.kind ? B.busOn(B.next[row.next.kind], row.next.length_m) : B.busNone;
    // a coupler says itself where it leads, and is changed at the device
    const here = v.rows.get(row.id)?.cab;
    const couplers = mods.filter(isCoupler);
    const ways = couplers.filter((m) => !covered?.has(m.id)).map((m) => {
      const other = v.byId.get(m.peer);
      const there = other ? v.rows.get(other.row) : null;
      let words = B.couplerAlone;
      if (other) {
        const links = v.checks.links ?? [];
        const direction = links.some((l) => l.coupler === m.id) ? "to" : links.some((l) => l.coupler === other.id) ? "from" : "with";
        words = `${B.couplerWay[direction](there ? `${there.cab.id === here?.id ? "" : `${there.cab.name}, `}${there.row.name}` : B.noPlace)}${m.peer_length_m != null ? `, ${B.about(fmtNum(m.peer_length_m))}` : ""}`;
      }
      return print ? `<div class="bvr-foot">↳ ${esc(words)}</div>` : `<button class="bvr-foot" data-bve-open="link|${esc(`${row.id}|${m.id}`)}">↳ ${esc(words)} <b>${esc(other ? B.change : B.couple)}</b></button>`;
    }).join("");
    // at the lowest rail of a cabinet that leads on by a coupler there is no second way to ask about
    const last = here?.rows.at(-1)?.id === row.id;
    const asked = foot && !(last && !row.next?.kind && couplers.some((m) => m.peer));
    // on paper only what is written down; on screen the line is the button that changes it
    // into the next row of the same cabinet the cable is drawn, and its name stands on the line
    const below = here?.rows[here.rows.findIndex((r) => r.id === row.id) + 1];
    const opens = `data-bve-open="link|${esc(row.id)}"`;
    const button = !asked ? "" : below && row.next?.kind
      ? `<button class="bvr-foot bvr-wired" data-kind="${esc(row.next.kind)}" data-bv-wired="${esc(`${row.id}|${below.id}`)}" ${opens} aria-label="${esc(`${goes} · ${B.change}`)}" title="${esc(goes)}">${esc(this._bvCableName(row.next))} <span aria-hidden="true">✎</span></button>`
      : `<button class="bvr-foot" data-bve-open="link|${esc(row.id)}">↳ ${esc(goes)} <b>${esc(B.change)}</b></button>`;
    const next = print ? `${row.next?.kind ? `<div class="bvr-foot">↳ ${esc(goes)}</div>` : ""}${ways}` : `${ways}${button}`;
    const cab = v.rows.get(row.id)?.cab;
    const devices = print || !cab ? "" : ` <button class="tag" data-in-rowdevices="${esc(`${cab.name} · ${row.name}`)}" title="${esc(this._t.inst.rowDevicesHint)}">→ ${esc(this._t.inst.tabNames.devices)}</button>`;
    return `<div class="bvr-row${this._in.bus.hl === row.id ? " hl" : ""}" data-bv-rail="${esc(row.id)}"><div class="bvr-label"><b>${esc(row.name)}</b><span class="isub">${esc(B.rowUse2(fmtNum(used), row.te, mods.length - foreign, foreign))}</span>${devices}${print ? "" : `<button class="bv-tbtn" data-bve-open="row|${esc(row.id)}" aria-label="${esc(`${row.name}: ${B.editRow}`)}">${esc(B.edit)}</button>`}</div><div class="bvr-wrap"><div class="bvr-rail${edit ? " edit" : ""}" style="--cols:${cols}"><div class="bvr-bg"></div>${items.join("")}</div></div>${print ? "" : this._bvJointMenu(v, row)}${next}</div>`;
  },

  _bvBridges(v, row, mods, print) {
    // the bridge strip of a rail. Grid lines are half TE, so the middle of a TE is a line
    const B = this._t.inst.busv;
    const at = mods.map((m) => {
      const col = Math.round(m.slot * 2 - 1);
      const span = Math.max(1, Math.round(this._bvTe(v, m) * 2));
      const mids = Array.from({ length: Math.max(1, Math.floor(span / 2)) }, (_, i) => col + 2 * i + 1);
      return { m, col, end: col + span, mids };
    });
    const out = [];
    const tag = print ? "div" : "button";
    const piece = (from, to, cls, inner, key, label) => {
      const act = key && !print ? ` data-bv-joint="${esc(key)}" type="button" title="${esc(`${label} · ${B.jointHint}`)}" aria-label="${esc(label)}" aria-expanded="${this._in.bus.joint === key}"` : label ? ` title="${esc(label)}"` : ' aria-hidden="true"';
      const el = key ? tag : "div";
      out.push(`<${el} class="bvr-link${cls}"${act} style="grid-column:${from} / ${to}">${inner}</${el}>`);
    };
    const mark = (m) => (m.terminator ? " Ω" : "");
    at.forEach((p, i) => {
      for (let k = 1; k < p.mids.length; k++) piece(p.mids[k - 1], p.mids[k], "", "");
      const next = at[i + 1];
      const touching = next && (next.col === p.end || (next.m.spacer_before && next.col === p.end + 1));
      const last = p.mids.at(-1);
      if (touching) {
        const kind = p.m.separator_after ? "tb" : p.m.open_after ? "none" : "bridge";
        const word = kind === "bridge" && next.m.spacer_before ? B.longBridge : B.joints[kind];
        piece(last, next.mids[0], ` ${kind}`, `${kind === "tb" ? "+12V" : ""}${mark(p.m)}`, `${row.id}|${p.m.id}|link`, B.jointOf(this._bvTitle(v, p.m), this._bvTitle(v, next.m), word));
      } else if (!next) {
        const kind = p.m.terminator ? "term" : row.next?.kind || "blind";
        const cable = !p.m.terminator && row.next?.kind ? this._bvCableMark("out", row.next) : "";
        piece(last, p.end, ` end ${kind}`, p.m.terminator ? "Ω" : cable, `${row.id}|${p.m.id}|end`, `${B.rowEnd}: ${p.m.terminator ? B.ends.term : row.next?.kind ? B.busOn(B.next[row.next.kind], row.next.length_m) : B.blind}`);
      } else if (p.m.terminator) {
        // with nothing but a coupler further along, this is still the row end one can change
        const key = at.slice(i + 1).every((x) => isCoupler(x.m)) ? `${row.id}|${p.m.id}|end` : "";
        piece(last, p.end, " end term", "Ω", key, B.ends.term);
      } else {
        piece(last, p.end, " end blind", "", "", B.blind); // a gap to the next device
      }
    });
    // where the bus comes in from the row above, or from another cabinet
    const rows = v.rows.get(row.id)?.cab.rows ?? [];
    const from = (v.checks.links ?? []).find((l) => l.to_row === row.id && l.kind && !l.coupler);
    const coming = rows[rows.findIndex((r) => r.id === row.id) - 1]?.next ?? from;
    // the FAM14 carries the first of its two resistors itself: the bus begins there
    at.forEach((p, i) => {
      const prev = at[i - 1];
      if (prev && prev.end >= p.col - (p.m.spacer_before ? 1 : 0)) return; // the bridge from the left covers it
      const half = [p.col, p.mids[0]];
      const key = `${row.id}|${p.m.id}|start`;
      if (this._bvRole(v, p.m) === "master") {
        const open = Boolean(p.m.start_open);
        piece(...half, ` start ${open ? "blind" : "term"}`, open ? "" : "Ω", key, open ? `${B.busStart}: ${B.blind}` : B.startResistor);
      } else if (!i && coming?.kind) {
        piece(...half, " start", this._bvCableMark("in", coming), "", B.busOn(B.next[coming.kind], coming.length_m));
      } else {
        piece(...half, " start blind", "", i ? "" : key, i ? B.blind : `${B.rowStart}: ${B.blind}`);
      }
    });
    return out;
  },

  _bvCableName(link) {
    const name = link.kind === "cable" ? this._t.inst.busv.cableShort : link.kind.toUpperCase();
    const length = link.length_m == null ? "" : link.length_m < 2 ? ` ${Math.round(link.length_m * 100)} cm` : ` ${fmtNum(link.length_m)} m`;
    return `${name}${length}`;
  },

  _bvCableMark(side, link) {
    return `<span class="bvr-cable ${side}" data-kind="${esc(link.kind)}"><b>${esc(this._bvCableName(link))}</b></span>`;
  },

  _bvJointMenu(v, row) {
    // the choices for the bridge or row end that was double-clicked
    const [rowId, moduleId, where] = this._in.bus.joint.split("|");
    const m = rowId === row.id ? v.byId.get(moduleId) : null;
    if (!m) return "";
    const B = this._t.inst.busv;
    let chosen = m.separator_after ? "tb" : m.open_after ? "none" : "bridge";
    let choices = ["bridge", "tb", "none"].map((k) => [k, B.joints[k]]);
    if (where === "end") {
      const { kind, length_m } = row.next ?? {};
      chosen = m.terminator ? "term" : kind === "bbv14" ? (length_m === 1 ? "bbv100" : length_m === 0.45 ? "bbv45" : "") : kind === "cable" ? "cable" : kind ? "" : "nothing";
      choices = ["term", "bbv45", "bbv100", "cable", "nothing"].map((k) => [k, k === "nothing" ? B.blind : B.ends[k]]);
    } else if (where === "start" && this._bvRole(v, m) !== "master") {
      chosen = "cap";
      choices = [["cap", B.blind]];
    } else if (where === "start") {
      chosen = m.start_open ? "nothing" : "term";
      choices = [["term", B.ends.term], ["nothing", B.blind]];
    }
    const title = where === "end" ? B.rowEnd : where === "start" ? (this._bvRole(v, m) === "master" ? B.busStart : B.rowStart) : B.jointTitle;
    const buttons = choices.map(([k, text]) => `<button type="button" data-bv-set="${k}" aria-pressed="${k === chosen}">${esc(text)}</button>`).join("");
    const next = where !== "link" ? null : v.data.modules.filter((x) => x.row === row.id && x.slot > m.slot).sort((a, b) => a.slot - b.slot)[0];
    const full = `${title} · ${this._bvTitle(v, m)}${next ? ` → ${this._bvTitle(v, next)}` : ""}`;
    return `<div class="bv-scrim" data-bv-set="close"></div><aside class="bv-drawer bv-editor bvr-menu" role="dialog" aria-modal="true" aria-label="${esc(full)}"><div class="bv-dhead"><div class="bar"><h2 class="grow">${esc(full)}</h2><button type="button" class="bv-ibtn" data-bv-set="close" title="${esc(B.close)}" aria-label="${esc(B.close)}">✕</button></div></div><div class="bv-dbody"><div class="bvr-choices" role="group" aria-label="${esc(title)}">${buttons}</div></div></aside>`;
  },

  _bvCloseJoint() {
    const key = this._in.bus.joint;
    this._in.bus.joint = "";
    this._renderInstallation();
    this._bvFocus(`[data-bv-joint="${CSS.escape(key)}"]`);
  },

  async _bvSetJoint(choice) {
    if (choice === "close" || choice === "cap") return this._bvCloseJoint(); // the cap is all there is
    const [rowId, moduleId, where] = this._in.bus.joint.split("|");
    const v = this._bv();
    const m = v.byId.get(moduleId);
    const found = v.rows.get(rowId);
    if (!m || !found) return this._bvCloseJoint();
    if (where === "end" && ["bbv45", "bbv100", "cable"].includes(choice)) {
      this._in.bus.joint = "";
      return this._bvEdit(`link|${rowId}`, { kind: choice });
    }
    const set = where === "end" ? { terminator: choice === "term" } : where === "start" ? { start_open: choice !== "term" } : { separator_after: choice === "tb", open_after: choice === "none" };
    if (Object.keys(set).some((k) => Boolean(m[k]) !== set[k]) && !(await this._bvCall({ type: "enocean_eltako/installation/set", kind: "module", item: { ...m, ...set } }))) return;
    if (where === "end" && found.row.next?.kind && !(await this._bvPutCabinet(found.cab.id, (c) => (c.rows.find((r) => r.id === rowId).next = { kind: "", length_m: null })))) return;
    await this._bvReload();
    this._bvCloseJoint();
  },

  _bvLegend({ print = false } = {}) {
    // what the lines and marks on the devices mean; the states have a legend of their own while they show
    const B = this._t.inst.busv;
    const roles = ["actuator", "meter", "input", "gateway", "other"].map((r) => `<span data-r="${r}"><i class="bvr-role"></i>${esc(B.roles[r])}</span>`).join("");
    const mark = (cls, text) => `<span><i class="bvr-led${cls}">${cls === " free" ? "" : 1}</i>${esc(text)}</span>`;
    const flags = print ? "" : `<span><i class="bvr-flag">!</i>${esc(B.levels.warning)}</span><span><i class="bvr-flag bad">!</i>${esc(B.levels.error)}</span>`;
    return `<div class="bvr-legend"><div><b>${esc(B.roleLine)}</b>${roles}</div><div><b>${esc(B.marks)}</b>${this._in.bus.live && !print ? "" : mark("", B.linkedMark)}${mark(" doc", B.documented)}${mark(" free", B.free)}${flags}<span><i class="bvr-link"></i>${esc(B.joints.bridge)}</span><span><i class="bvr-link">+12V</i>${esc(B.joints.tb)}</span><span><i class="bvr-link">Ω</i>${esc(B.ends.term)}</span><span><i class="bvr-link blind"></i>${esc(B.blind)}</span><span><i class="bvr-cable"></i>BBV14</span><span><i class="bvr-gap"></i>${esc(B.spacerShort)}</span></div></div>`;
  },

  _bvCabinets(v) {
    const B = this._t.inst.busv;
    const state = this._in.bus;
    // what an editor was for may have been removed elsewhere meanwhile
    for (const key of Object.keys(state.editors)) if (!this._bvStored(key)) delete state.editors[key];
    const cabinets = v.data.cabinets;
    const several = cabinets.length > 1;
    const shown = (c) => !several || !state.hidden.has(c.id);
    const devicesIn = (c) => v.data.modules.filter((m) => c.rows.some((r) => r.id === m.row)).length;
    const switches = several ? cabinets.map((c) => `<button class="ul-chip bv-cabchip" data-bv-cabshow="${esc(c.id)}" aria-pressed="${shown(c)}">${esc(c.name)} <b>${devicesIn(c)}</b><span data-bv-mark="${esc(c.id)}" title="${esc(B.unsaved)}"${this._bvUnsaved(c.id) ? "" : " hidden"}>•<span class="sr-only"> ${esc(B.unsaved)}</span></span></button>`).join("") : "";
    const showAll = several ? `<button class="ul-chip" data-bv-cabshow="*" aria-pressed="${cabinets.every(shown)}">${esc(B.listFilters.all)} <b>${cabinets.reduce((n, c) => n + devicesIn(c), 0)}</b></button>` : "";
    const unplaced = v.modules.filter((m) => !m.row && !m.placeholder);
    const tray = unplaced.length ? `<div class="bv-box"><b>${esc(B.withoutPlace(unplaced.length))}</b><div class="chips">${unplaced.map((m) => `<button class="chip small" data-bv-go="module|${esc(m.id)}" data-bv-drag="${esc(m.id)}">${esc(this._bvTitle(v, m))}${this._bvRange(v, m) ? ` · ${esc(this._bvRange(v, m))}` : ""}</button>`).join("")}</div><span class="isub">${esc(B.withoutPlaceHint)}</span></div>` : "";
    const sections = (v.checks.supplies?.mode ?? "range") === "place" ? "" : `<p class="bv-note">${esc(B.bandsLater)}</p>`;
    // how the bus gets from one cabinet to the next, and the couplers that carry it
    const links = v.checks.links ?? [];
    const coupled = new Set(v.data.modules.filter((m) => isCoupler(m) && m.peer).map((m) => m.id));
    // where a cable runs from the lowest rail straight into the first rail of the cabinet below,
    // the drawing says it all; otherwise its label names the other end
    const straight = (l) => {
      const at = cabinets.findIndex((c) => c.id === l.from_cabinet);
      const to = cabinets[at + 1];
      return to?.id === l.to_cabinet && cabinets[at].rows.at(-1)?.id === l.from_row && to.rows[0]?.id === l.to_row;
    };
    const covered = new Set(links.filter((l) => l.coupler && straight(l)).flatMap((l) => [l.coupler, v.byId.get(l.coupler)?.peer]));
    const passage = (l) => {
      const from = v.rows.get(l.from_row);
      const to = v.rows.get(l.to_row);
      const medium = l.kind === "fba14" ? "FBA14" : B.passage[l.kind];
      const how = l.kind ? `<b>${esc(medium)}</b>${l.length_m != null ? `<span>${esc(B.about(fmtNum(l.length_m)))}</span>` : ""}` : `<span>${esc(B.passageOpen)}</span>`;
      let where = "";
      if (from && to && !(straight(l) && shown(to.cab))) {
        const end = `${to.cab.name}, ${to.row.name}`;
        where = `<span class="bv-runto">${esc(from.cab.rows.at(-1)?.id === l.from_row ? B.passageTo(end) : `${from.row.name} → ${end}`)}</span>`;
      }
      // the editor sits under the rail it belongs to: a hidden cabinet is shown to change it
      return `<div class="bv-run${l.kind ? "" : " open"}" data-bv-passage="${esc(l.from_cabinet)}"${l.coupler && straight(l) ? ` data-bv-covers="${esc(l.coupler)}"` : ""}><button class="bv-runchip" data-bve-open="link|${esc(l.coupler ? `${l.from_row}|${l.coupler}` : l.from_row)}">${how}${where}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75zM20.7 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75z"/></svg><span class="sr-only">${esc(B.change)}</span></button></div>`;
    };
    const card = (c) => {
      if (!shown(c)) {
        const devices = devicesIn(c);
        return `<div class="bv-folded" data-bv-folded="${esc(c.id)}"><b>${esc(c.name)}</b><span class="isub">${esc(B.folded(c.rows.length, devices))}</span><button class="chip small" data-bv-cabshow="${esc(c.id)}">${esc(B.show)}</button></div>`;
      }
      // a passage below says how the bus leaves: the same words under the last rail would repeat it
      const leaving = links.find((l) => l.from_cabinet === c.id);
      const rails = c.rows.map((r, i) => this._bvRail(v, r, { edit: state.arrange, coupled, covered, foot: !(leaving?.from_row === r.id && i === c.rows.length - 1) })).join("");
      return `<section class="bv-cab${state.hl === c.id ? " hl" : ""}" data-bv-cab="${esc(c.id)}"><div class="bv-cabhead"><h3>${esc(c.name)}</h3><span class="isub">${esc(B.cabinetSub(c.rows.length))}${c.note ? ` · ${esc(c.note)}` : ""}</span><button class="bv-tbtn" data-bve-open="cab|${esc(c.id)}">${esc(B.editCabinet)}</button></div>${state.error && state.cabinet === c.id && !Object.values(state.editors).some((x) => x.cabinet === c.id) ? `<div class="bv-err top" role="alert">${esc(state.error)}</div>` : ""}${rails || `<div class="isub">${esc(B.noRows)}</div>`}<button class="chip small bv-addrow" data-bv-rowadd="${esc(c.id)}">+ ${esc(B.addRow)}</button></section>`;
    };
    const all = cabinets.map((c) => card(c) + links.filter((l) => l.from_cabinet === c.id).map(passage).join("")).join("");
    const legend = state.live ? `<div class="bvr-legend bv-livelegend"><div><b>${esc(B.states)}</b>${LIVE.map((s) => `<span><i class="bvr-led" data-state="${s}">1</i>${esc(B.live[s])}</span>`).join("")}<span><i class="bvr-led">1</i>${esc(B.linkedNoState)}</span><span data-bv-livesum></span></div></div>` : "";
    const foot = cabinets.some(shown) ? `${legend}${this._bvLegend()}${sections}` : "";
    const any = cabinets.some(shown);
    const find = cabinets.length ? `<input class="isearch ul-search" type="search" data-bv-find placeholder="${esc(B.find)}" aria-label="${esc(B.find)}" autocomplete="off">` : "";
    const live = any ? `<button class="ul-chip" data-bv-act="live" aria-pressed="${state.live}">${esc(B.showState)}</button>` : "";
    // arranging belongs to the drawing, not to the title: there it would move the other views' buttons
    const arrange = any ? `<button class="ul-chip" data-bv-act="arrange" aria-pressed="${Boolean(state.arrange)}">${esc(state.arrange ? B.arrangeDone : B.arrange)}</button>` : "";
    const chips = `${showAll}${switches}${several && live ? '<span class="ul-sep" aria-hidden="true"></span>' : ""}${live}${arrange}`;
    const hits = cabinets.length ? `<div class="bv-hits idle" data-bv-hits><span role="status" data-bv-count></span><span class="bv-hitlist" data-bv-list></span></div>` : "";
    // the explanation of places and air waits below the cabinets; what the arrows do shows while they do it
    const arrangeNote = state.arrange ? `<p class="bv-note">${esc(B.arrangeHint)}</p>` : "";
    const help = state.arrange ? "" : `<details class="bv-help"${state.helpOpen ? " open" : ""}><summary>${esc(B.help)}</summary><p class="bv-note">${esc(B.cabinetsHint)}</p></details>`;
    return `<div class="bv-cabview${state.live ? " bv-live" : ""}">${this._ulFilter({ chips, search: find })}${hits}${arrangeNote}${tray}${all ? all + foot : `<div class="none">${esc(B.noCabinets)}</div>`}${help}</div>${Object.keys(state.editors).map((key) => this._bvEditor(v, key)).join("")}`;
  },

  // ---- the printout: rails, channel list, open checks, label strips ----------------------------

  _bvPrintPage(v) {
    const B = this._t.inst.busv;
    const lang = this._hass?.language || "en";
    const bus = v.bus;
    const master = v.byId.get(bus.master ?? "");
    const access = bus.access.map((a) => `${v.gws.get(a.entry_id)?.title ?? B.gatewayGone} (${a.via === "wired" ? B.wired : B.radio})`).join(", ");
    const save = this._in.bus.hl;
    this._in.bus.hl = "";
    const cabinets = v.data.cabinets.filter((c) => c.rows.some((r) => v.modules.some((m) => m.row === r.id))).map((c) => `<section class="cab"><h2>${esc(c.name)}</h2>${c.note ? `<p class="sub">${esc(c.note)}</p>` : ""}${c.rows.map((r) => this._bvRail(v, r, { print: true })).join("")}</section>`).join("");
    this._in.bus.hl = save;
    const rows = this._bvOrder(v, v.modules).map((m) => {
      const head = `<tr class="mod"><td>${esc(this._bvPlace(v, m) || B.noPlace)}</td><td><b>${esc(this._bvTitle(v, m))}</b></td><td class="mono">${esc(this._bvRange(v, m) ?? "–")}</td><td></td><td></td><td>${esc([m.circuit, m.fuse].filter(Boolean).join(" · "))}</td></tr>`;
      const chs = m.channels.filter((c) => !c.unused).map((c) => {
        const info = this._bvChannel(v, m, c);
        return `<tr><td class="sub">${esc(B.channelN(c.n))}</td><td>${esc(info.name)}</td><td class="mono">${esc(this._bvAddr(m, c) ?? "–")}</td><td class="mono">${esc(c.feedback_id || "–")}</td><td>${esc(info.ha ? info.ha.d.name : info.hand ? B.byHand : B.documented)}</td><td></td></tr>`;
      }).join("");
      return head + chs;
    }).join("");
    const words = (i) => {
      const w = B.checks[i.code];
      return w ? (typeof w.title === "function" ? w.title(i.args ?? {}) : w.title) : i.code;
    };
    const open = v.checks.items.filter((i) => i.level !== "info").map((i) => `<li><b>${esc(B.levels[i.level])}:</b> ${esc(words(i))}</li>`).join("");
    const strips = v.data.cabinets.flatMap((c) => c.rows.map((r) => {
      const mods = v.data.modules.filter((m) => m.row === r.id && m.slot != null).sort((a, b) => a.slot - b.slot);
      if (!mods.length) return "";
      let at = 1;
      const cells = [];
      for (const m of mods) {
        const start = m.slot - (m.spacer_before ? 0.5 : 0);
        if (start > at) cells.push(`<div class="cell gap" style="width:${(start - at) * 18}mm"></div>`);
        if (m.spacer_before) cells.push(`<div class="cell gap" style="width:9mm"></div>`);
        const names = m.channels.filter((c) => !c.unused).map((c) => `${c.n} ${this._bvChannel(v, m, c).name}`);
        cells.push(`<div class="cell" style="width:${this._bvTe(v, m) * 18}mm"><b>${esc(OFF.includes(this._bvRole(v, m)) ? m.name || m.type : m.type || "")}</b><span class="mono">${esc(this._bvRange(v, m) ?? "")}</span>${names.map((n) => `<span>${esc(n)}</span>`).join("")}</div>`);
        at = m.slot + this._bvTe(v, m);
      }
      return `<div class="strip"><div class="sub">${esc(`${c.name} · ${r.name}`)}</div><div class="cells">${cells.join("")}</div></div>`;
    })).join("");
    const tokens = "--bg:#fff;--surface:#fff;--soft:#f5f7f9;--line:#d5dbe2;--line-2:#eef0f3;--input-line:#c3cbd5;--text:#1b1f24;--muted:#5b6270;--accent:#0a6aa8;--on-accent:#fff;--ok:#1e6b34;--warn:#8a4b00;--warn-soft:#fff1de;--warn-line:#f3d19e;--bad:#a1261b;--focus:#7db8e0;--k-bus:#2f6fb5;--k-sensor:#139a87;--k-taster:#7b5cc9;--k-aktor:#d77f1f;--k-psu:#6b7b8d;--fs:1";
    return `<!doctype html><html lang="${esc(lang)}"><head><meta charset="utf-8"><title>${esc(B.printTitle(this._bvBusName(v, bus)))}</title><style>
      :root { ${tokens}; } body { font: 12px/1.4 Roboto, system-ui, sans-serif; color: var(--text); background: #fff; margin: 0; padding: 12mm; }
      h1 { font-size: 18px; margin: 0 0 4px; } h2 { font-size: 15px; margin: 16px 0 6px; } .sub { color: var(--muted); } .mono { font-family: "Roboto Mono", ui-monospace, SFMono-Regular, Menlo, monospace; }
      table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: 3px 6px; border-bottom: 1px solid var(--line); vertical-align: top; } tr.mod td { background: var(--soft); border-top: 1px solid var(--line); }
      .cab h2 { break-after: avoid; } .bvr-row { margin-bottom: 8px; break-inside: avoid; } .bvr-wrap { overflow: visible; } .bvr-rail { min-width: 0; }
      .labels { break-before: page; } .strip { margin: 0 0 6mm; break-inside: avoid; } .cells { display: flex; flex-wrap: wrap; }
      .cell { box-sizing: border-box; height: 16mm; border: 0.3mm solid #000; padding: 1mm; overflow: hidden; display: flex; flex-direction: column; font-size: 7pt; line-height: 1.15; } .cell b { font-size: 8pt; } .cell span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cell.gap { border-style: dashed; border-color: #999; }
      @page { size: A4 landscape; margin: 10mm; } @media print { body { padding: 0; } * { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
      ${RAIL_CSS}
    </style></head><body>
      <h1>${esc(B.printTitle(this._bvBusName(v, bus)))}</h1>
      <p class="sub">${esc(B.master)}: ${esc(master ? this._bvTitle(v, master) : B.noMaster)}${bus.base_id ? ` · ${esc(B.baseId)} ${esc(bus.base_id)}` : ""} · ${esc(B.access)}: ${esc(access || "–")} · ${esc(new Date().toLocaleString(lang))}</p>
      ${cabinets ? `${cabinets}${this._bvLegend({ print: true })}` : `<p class="sub">${esc(B.noCabinets)}</p>`}
      <h2>${esc(B.printChannels)}</h2><table><thead><tr><th>${esc(B.cols.place)}</th><th>${esc(B.cols.device)}</th><th>${esc(B.cols.address)}</th><th>${esc(B.cols.feedback)}</th><th>${esc(B.cols.ha)}</th><th>${esc(B.circuitFuse)}</th></tr></thead><tbody>${rows}</tbody></table>
      ${this._bvTaughtPrint(v)}
      ${this._bvFbPrint(v)}
      <h2>${esc(B.printChecks)}</h2>${open ? `<ul>${open}</ul>` : `<p class="sub">${esc(B.tiles.fine)}</p>`}
      ${strips ? `<section class="labels"><h2>${esc(B.printLabels)}</h2><p class="sub">${esc(B.printLabelsHint)}</p>${strips}</section>` : ""}
    </body></html>`;
  },

  _bvPrint() {
    const v = this._bv();
    if (!v.bus) return;
    const page = this._bvPrintPage(v);
    const win = window.open("", "_blank");
    if (!win) {
      this._download(page, "text/html", `enocean-bus-${new Date().toISOString().slice(0, 10)}.html`); // pop-ups blocked
      this._notice(this._t.doc.popupBlocked, true);
      return;
    }
    win.document.write(page);
    win.document.close();
    win.focus();
    win.print();
  },

  // ---- the drawer ---------------------------------------------------------------------------------

  _bvCrumbs(parts) {
    return `<div class="bv-crumbs">${parts.map((p, i) => (i === parts.length - 1 ? `<span>${esc(p[0])}</span>` : `${p[1] ? this._bvL(p[1], p[2], esc(p[0])) : esc(p[0])}<span class="sep">›</span>`)).join("")}</div>`;
  },

  _bvModuleCrumbs(v, m) {
    const B = this._t.inst.busv;
    const found = m.row ? v.rows.get(m.row) : null;
    const bus = v.buses.find((b) => b.id === m.bus);
    return [[bus ? this._bvBusName(v, bus) : B.bus, "view", "list"], ...(found ? [[found.cab.name, "cabinet", found.cab.id], [found.row.name, "row", found.row.id], [`${B.slot} ${this._bvSlot(v, m)}`, "place", m.id]] : [[B.noPlace, null]])];
  },

  _bvDrawer(v) {
    const state = this._in.bus;
    const d = state.drawer;
    if (!d) return "";
    const B = this._t.inst.busv;
    let html = "";
    if (d.type === "module") html = this._bvModuleDrawer(v, d.id);
    else if (d.type === "channel") html = this._bvChannelDrawer(v, d.id);
    else if (d.type === "sender") html = this._bvSenderDrawer(v, d.id);
    else if (d.type === "bus") html = this._bvBusDrawer(v, d.id);
    if (!html) return "";
    return `<div class="bv-scrim" data-bv-act="close"></div><aside class="bv-drawer" role="dialog" aria-modal="true" aria-label="${esc(B.details)}">${html}</aside>`;
  },

  _bvDHead(crumbs, title, tags) {
    const B = this._t.inst.busv;
    const back = this._in.bus.history.length;
    return `<div class="bv-dhead"><div class="bar"><button class="bv-ibtn" data-bv-act="back" title="${esc(B.back)}" aria-label="${esc(B.back)}"${back ? "" : " disabled"}>←</button><div class="grow">${crumbs}</div><button class="bv-ibtn" data-bv-act="close" title="${esc(B.close)}" aria-label="${esc(B.close)}" data-bv-focus>${svg(ICON.close)}</button></div><div class="bv-dtitle"><h2>${title}</h2>${tags}</div></div>`;
  },

  _bvMine(v, m) {
    // the findings about a module or one of its channels
    return v.checks.items.filter((i) => i.targets.some((x) => (x.type === "module" && x.id === m.id) || (x.type === "channel" && x.id.startsWith(`${m.id}:`))));
  },

  _bvModuleDrawer(v, id) {
    const t = this._t;
    const B = t.inst.busv;
    const isNew = id === "new";
    const draft = this._in.bus.draft;
    const m = draft?.key === id ? draft.module : v.byId.get(id);
    if (!m) return "";
    const role = this._bvRole(v, m);
    const p = this._bvPower(v, m);
    const s = isNew ? null : this._bvSupplyOf(v, m);
    const found = m.row ? v.rows.get(m.row) : null;
    const typeInfo = this._bvType(v, m);
    // the findings about it: a duplicate names the other channel, any other only its own channels
    const own = (x) => x.type === "channel" && x.id.startsWith(`${m.id}:`);
    const editing = isNew || Boolean(this._in.bus.drawer?.edit) || draft?.key === id;
    const twice = new Set(); // channels of this device that share their address
    const mine = isNew ? [] : this._bvMine(v, m).map((i) => {
      if (i.code === "address_twice") for (const x of i.targets) if (own(x)) twice.add(x.id);
      if (i.code === "address_twice") {
        // say which of the two is the open one, and lead to the other
        const here = i.targets.find((x) => own(x) || (x.type === "module" && x.id === m.id));
        const there = i.targets.find((x) => x.id.split(":")[0] !== m.id);
        const other = there && v.byId.get(there.id.split(":")[0]);
        if (here && other) {
          const mineName = here.type === "channel" ? B.channelN(here.id.split(":")[1]) : m.type;
          const words = B.checks[i.code];
          return `<div class="bv-check ${i.level}"><span class="ic" aria-hidden="true">!</span><div><b>${esc(words.title(i.args ?? {}))}</b><div class="isub">${esc(B.dupHere(mineName, `${other.type} „${this._bvTitle(v, other)}“`, i.args?.address))}</div><div class="chips"><button class="chip small" data-bv-go="module|${esc(other.id)}">${esc(B.openNamed(other.type || other.name))}</button></div></div></div>`;
        }
      }
      const pair = ["address_twice", "feedback_twice"].includes(i.code);
      const targets = i.targets.filter((x) => (pair ? !(x.type === "module" && x.id === m.id) : own(x)));
      const args = !pair && "count" in (i.args ?? {}) ? { ...i.args, count: Math.max(targets.length, 1) } : i.args;
      return this._bvCheck(v, { ...i, args, targets });
    });
    const access = v.bus?.access?.[0]?.entry_id ?? "";
    const chs = m.channels.map((c) => {
      const info = this._bvChannel(v, m, c);
      const a = this._bvAddr(m, c);
      const sub = [c.function, c.feedback_id ? `${B.feedback} ${c.feedback_id}` : "", info.ha || c.unused ? "" : info.missing ? B.haMissing : info.hand ? B.byHand : B.documented].filter(Boolean).join(" · ");
      const act = twice.has(`${m.id}:${c.n}`) ? `<span class="tag warn">${esc(B.dupTag)}</span>`
        : info.ha ? `<button class="chip small" data-in-goto="${esc(info.ha.d.key)}">${esc(B.openHa)}</button>`
        : c.unused || info.hand ? "" : `<button class="chip small" data-open-integration="${esc(c.entry_id || access)}">${esc(B.setUpCh)}</button>`;
      return `<div class="bv-chline"><button class="bv-chrow" data-bv-go="channel|${esc(m.id)}:${c.n}"><span class="no">${a ?? "–"}</span><span><span class="nm">${esc(B.channelShort(c.n))} · ${esc(info.name)}</span><div class="isub">${esc(sub)}</div></span></button>${act}</div>`;
    }).join("");
    // what the last reading through the FAM14 says about this device (the FAM14 itself included)
    const seen = this._in.doc.installation_fam14?.[m.bus];
    const read = role === "master" ? seen : seen?.devices.find((d) => d.module === m.id && d.address === m.first_address);
    const version = read?.version ? `<dt>${esc(B.fam.version)}</dt><dd>${esc(read.version)} <span class="isub">${esc([read.code, B.fam.readAgo(this._t.ago(Math.max(0, Math.round(this._now() / 1000 - seen.time))))].filter(Boolean).join(" · "))}</span></dd>` : "";
    const kv = isNew ? "" : `<dl class="bv-kv">
      <dt>${esc(B.place)}</dt><dd>${found ? `${this._bvL("cabinet", found.cab.id, esc(found.cab.name))} · ${this._bvL("row", found.row.id, esc(found.row.name))} · ${this._bvL("place", m.id, esc(`${B.slot} ${this._bvSlot(v, m)}`))}` : `<span class="tag warn">${esc(B.noPlace)}</span>${m.legacy_location ? ` <span class="isub">${esc(B.before)} „${esc(m.legacy_location)}“</span>` : ""}`}</dd>
      <dt>${esc(B.width)}</dt><dd>${esc(B.te(fmtNum(this._bvTe(v, m))))}${m.spacer_before ? ` · ${esc(B.spacerShort)}` : ""}${m.separator_after ? ` · ${esc(B.separatorShort)}` : ""}</dd>${version}${m.terminator ? `<dt>${esc(B.busEnd)}</dt><dd><span class="bv-term">${RESISTOR}${esc(B.terminatorShort)}</span></dd>` : ""}
      ${this._bvCount(v, m) ? `<dt>${esc(B.addresses)}</dt><dd class="mono">${esc(this._bvRange(v, m) ?? B.none)} <span class="isub">(${esc(B.consecutive(this._bvCount(v, m)))})</span></dd>` : ""}
      ${this._bvFbModule(v, m, seen)}
      ${role === "master" ? `<dt>${esc(B.baseId)}</dt><dd class="mono">${esc(v.buses.find((b) => b.id === m.bus)?.base_id || "–")}</dd>` : ""}
      <dt>${esc(B.power)}</dt><dd>${role === "master" ? esc(this._bvMasterText(v, m, true)) : role === "supply" ? esc(B.delivers(fmtNum(watts(m.supply_watts) ?? typeInfo?.supply ?? 12))) : p.w != null ? `${esc(fmtNum(p.w))} W <span class="isub">${esc(p.from === "user" ? B.entered : B.fromTable)}</span>` : `<span class="tag warn">${esc(B.noValue)}</span>`}</dd>
      <dt>${esc(B.supply)}</dt><dd>${s ? this._bvL("supply", s.module ?? "", esc(this._bvSupplyName(v, s))) : "–"}${m.legacy_range ? ` <span class="tag">${esc(B.rangeBefore(m.legacy_range.replace("-", "–")))}</span>` : ""}</dd>
      ${isCoupler(m) ? `<dt>${esc(B.peerRow)}</dt><dd>${v.byId.get(m.peer) ? `${this._bvL("module", m.peer, esc(this._bvPlace(v, v.byId.get(m.peer)) || B.noPlace))}${m.peer_length_m != null ? ` · ${esc(B.about(fmtNum(m.peer_length_m)))}` : ""}` : `<span class="tag warn">${esc(B.noPeerTag)}</span>`}</dd>` : ""}
      <dt>${esc(B.circuitFuse)}</dt><dd>${esc(m.circuit || "–")} · ${esc(m.fuse || "–")}</dd>
      ${m.installed ? `<dt>${esc(B.installed)}</dt><dd>${esc(m.installed)}</dd>` : ""}
      ${m.note ? `<dt>${esc(B.note)}</dt><dd>${esc(m.note)}</dd>` : ""}
    </dl>`;
    const tags = `<span class="tag kind" data-r="${role}">${esc(B.roles[role] ?? role)}</span>${m.placeholder ? `<span class="tag doc">${esc(B.placeholder)}</span>` : ""}${typeInfo?.assumed?.length ? `<span class="tag" title="${esc(B.assumedHint)}">${esc(B.assumed)}</span>` : ""}`;
    const title = isNew ? esc(B.newModule) : esc(this._bvTitle(v, m));
    const crumbs = this._bvCrumbs([...this._bvModuleCrumbs(v, m), [m.type || B.unknownType]]);
    const list = mine.length ? `<div class="bv-checks">${mine.join("")}</div>` : "";
    // while editing the findings take one line, so the form starts at the top
    const checks = editing && list ? `<details class="bv-hints"><summary>${esc(B.hints(mine.length))}</summary>${list}</details>` : list;
    const remove = isNew ? "" : `<button class="bv-tbtn danger" data-bv-act="module-remove">${esc(B.removeModule)}</button>`;
    const body = editing
      ? `${checks}${this._bvModuleForm(v, m, isNew)}`
      : `${checks}${chs ? `<div class="bv-box"><div class="bv-bar"><h3>${esc(B.channels)}</h3><span class="isub">${esc(B.channelsHint(m.channels.length))}</span></div><div class="bv-chlist">${chs}</div></div>` : ""}<h3 class="bv-subh">${esc(B.installSupply)}</h3>${kv}${this._bvTaughtBox(v, m)}`;
    const foot = editing
      ? `${remove}<span class="grow"></span><button class="chip" data-bv-act="${isNew ? "close" : "module-cancel"}">${esc(B.cancelEdit)}</button><button class="chip primary" data-bv-act="module-save"${this._bvCanSave(v, m) ? "" : " disabled"}>${esc(isNew ? B.create : B.save)}</button>`
      : `${remove}<span class="grow"></span>${found ? `<button class="chip" data-bv-go="place|${esc(m.id)}">${esc(B.showInCabinet)}</button>` : ""}<button class="chip dup" data-bv-act="close">${esc(B.close)}</button><button class="chip primary" data-bv-act="module-edit">${esc(B.editAction)}</button>`;
    return this._bvDHead(crumbs, title, isNew ? "" : tags) + `<div class="bv-dbody">${body}</div><div class="bv-dfoot">${foot}</div>`;
  },

  _bvKind(v, m) {
    // the kind the form shows: none until one is chosen for a new device
    return m.role || m.type ? this._bvRole(v, m) : "";
  },

  _bvForeignTe(type) {
    const B = this._t.inst.busv;
    for (const [, items] of FOREIGN) for (const [key, te] of items) if (B.foreignTypes[key] === type) return te;
    return null;
  },

  _bvFormTe(v, m) {
    return Number(m.te) || this._bvType(v, m)?.te || this._bvForeignTe(m.type) || 1;
  },

  _bvFormCount(v, m) {
    // channels of the form: the catalog's addresses, one for a type it does not list
    const kind = this._bvKind(v, m);
    if (!kind || !m.type || NO_CHANNELS.includes(kind)) return 0;
    const t = this._bvType(v, m);
    return Math.min(Math.max(t ? t.addresses ?? 1 : 1, ...m.channels.filter(filled).map((c) => c.n)), 16);
  },

  _bvPlaceState(v, m) {
    // which rows have room for this device, where the next free place is, and what is wrong
    const B = this._t.inst.busv;
    const te = this._bvFormTe(v, m);
    const spacer = m.spacer_before ? 0.5 : 0;
    const taken = (rowId) => v.data.modules.filter((x) => x.id !== m.id && x.row === rowId && x.slot != null).map((x) => [x.slot - (x.spacer_before ? 0.5 : 0), x.slot + this._bvTe(v, x)]);
    const fits = (row, slot, used = taken(row.id)) => Number.isInteger(slot * 2) && slot >= 1 && slot - spacer >= 1 && slot + te <= row.te + 1 && used.every(([a, b]) => slot + te <= a || slot - spacer >= b);
    const free = (row) => {
      const used = taken(row.id);
      for (let at = 1; at + te <= row.te + 1; at += 0.5) if (fits(row, at, used)) return at;
      return null;
    };
    const rows = v.data.cabinets.flatMap((c) => c.rows.map((r) => ({ ...r, label: `${c.name} · ${r.name}` })));
    const full = rows.filter((r) => free(r) == null).map((r) => r.id);
    const row = rows.find((r) => r.id === m.row);
    const bad = Boolean(row) && !(m.slot != null && fits(row, Number(m.slot)));
    const hint = bad ? (free(row) == null ? B.rowNoRoom(fmtNum(te)) : B.slotTaken(fmtNum(free(row))))
      : rows.length && full.length === rows.length ? B.allFull(fmtNum(te)) : full.length ? B.someFull(full.length, fmtNum(te)) : "";
    return { te, rows, full, bad, hint, free: row ? free(row) : null, freeIn: (id) => (rows.find((r) => r.id === id) ? free(rows.find((r) => r.id === id)) : null) };
  },

  _bvCanSave(v, m) {
    return Boolean(this._bvKind(v, m) && m.type) && !this._bvPlaceState(v, m).bad;
  },

  _bvModuleForm(v, m, isNew) {
    const B = this._t.inst.busv;
    const state = this._in.bus;
    const kind = this._bvKind(v, m);
    const t = this._bvType(v, m);
    const foreign = kind === "foreign";
    const onBus = kind && !["foreign", "accessory"].includes(kind);
    const listed = foreign
      ? FOREIGN.flatMap(([, items]) => items.map(([key]) => B.foreignTypes[key]))
      : Object.values(v.types).filter((x) => x.role === kind).map((x) => x.name);
    const typed = state.draft?.free || Boolean(m.type && !listed.some((x) => typeKey(x) === typeKey(m.type)));
    const ready = Boolean(kind) && (Boolean(m.type) || typed);
    const field = (name, label, value, extra = "", cls = "") => `<label class="${cls}"><span>${esc(label)}</span><input data-bvf="${name}" value="${esc(value ?? "")}" autocomplete="off" ${extra}></label>`;
    const select = (name, label, options, cls = "") => `<label class="${cls}"><span>${esc(label)}</span><select data-bvf="${name}">${options}</select></label>`;
    const option = (value, label, chosen, off = false) => `<option value="${esc(value)}"${chosen ? " selected" : ""}${off ? " disabled" : ""}>${esc(label)}</option>`;
    const kinds = option("", B.choose, !kind) + KINDS.map((k) => option(k, B.roles[k], k === kind)).join("");
    const name = (x) => option(x, x, !typed && typeKey(x) === typeKey(m.type));
    const groups = foreign
      ? FOREIGN.map(([group, items]) => `<optgroup label="${esc(B.foreignGroups[group])}">${items.map(([key]) => name(B.foreignTypes[key])).join("")}</optgroup>`).join("")
      : listed.map(name).join("");
    const pick = kind ? select("type_pick", B.type, `${option("", B.choose, !m.type && !typed)}${groups}${option("*", B.otherType, typed)}`) : "";
    const free = typed ? field("type", B.typeFree, m.type) : "";
    const buses = v.buses.length > 1 ? select("bus", B.bus, v.buses.map((b) => option(b.id, this._bvBusName(v, b), b.id === m.bus)).join("")) : "";
    const count = this._bvFormCount(v, m);
    const facts = t
      ? B.facts([t.te ? B.te(fmtNum(t.te)) : "", count ? B.addressCount(count) : "", t.power != null ? B.takes(fmtNum(t.power)) : "", t.supply ? B.delivers(fmtNum(t.supply)) : ""].filter(Boolean).join(" · "))
      : foreign && this._bvForeignTe(m.type) ? B.usualWidth(fmtNum(this._bvForeignTe(m.type))) : typed && !foreign && m.type ? B.notListed : "";
    const inputs = ["input", "meter"].includes(kind);
    const channels = ready && count ? this._bvFormChannels(v, m, kind, count) : "";

    const place = this._bvPlaceState(v, m);
    const rowOptions = option("", B.noPlaceOption, !m.row) + place.rows.map((r) => {
      const full = place.full.includes(r.id) && r.id !== m.row;
      return option(r.id, `${r.label} (${B.te(r.te)})${full ? ` – ${B.full}` : ""}`, r.id === m.row, full);
    }).join("");
    const joint = m.terminator ? "term" : m.separator_after ? "tb" : m.open_after ? "none" : "bridge";
    let pair = "";
    if (isCoupler(m)) {
      // the other couplers of this bus; one already coupled elsewhere says so: choosing it frees that one
      const others = this._bvOrder(v, v.data.modules.filter((x) => x.id !== m.id && x.bus === m.bus && isCoupler(x)));
      const options = others.map((x) => option(x.id, `${[this._bvPlace(v, x) || B.noPlace, x.name].filter(Boolean).join(" · ")}${x.peer && x.peer !== m.id ? ` ${B.peerTaken}` : ""}`, x.id === m.peer)).join("");
      pair = `<div class="bv-pair"><label><span>${esc(B.peer)}</span><select data-bvf="peer"><option value="">${esc(B.noPeer)}</option>${options}</select></label>${field("peer_length_m", B.peerLength, m.peer_length_m ?? "", 'inputmode="decimal"')}<p class="isub">${esc(others.length ? B.peerHint : B.peerNone)}</p></div>`;
    }
    const supplies = ["master", "supply"].includes(kind);
    const watt = supplies
      ? field("supply_watts", kind === "master" ? B.masterWattsField : B.supplyWatts, m.supply_watts, `inputmode="decimal" placeholder="${esc(kind === "master" ? B.masterWattsPh : fmtNum(t?.supply ?? 12))}"`) + (kind === "supply" ? field("legacy_range", B.rangeField, m.legacy_range, 'placeholder="1-126"') : "")
      : onBus ? field("power", B.powerField, m.power, `inputmode="decimal" placeholder="${esc(t?.power != null ? fmtNum(t.power) : "W")}"`) : "";
    const section = (title, body) => `<section class="bv-fsec"><h3>${esc(title)}</h3>${body}</section>`;
    const device = `<div class="bv-form">${select("role", B.role, kinds)}${pick}${free}${ready ? field("name", B.name, m.name, `placeholder="${esc(foreign ? B.namePhForeign : B.namePh)}"`) : ""}${buses}</div>${facts ? `<p class="isub">${esc(facts)}</p>` : ""}`;
    const fit = ready ? section(B.sectionPlace, `<div class="bv-form">
        ${select("row", B.cabinetRow, rowOptions, "wide")}
        <p class="bv-placehint wide${place.bad ? " bad" : ""}" role="status"${place.hint ? "" : " hidden"}>${esc(place.hint)}</p>
        ${m.row ? field("slot", B.slotField, m.slot ?? "", 'type="number" min="1" max="48" step="0.5"') : ""}
        ${field("te", B.widthField, m.te ?? "", `type="number" min="0.5" max="48" step="0.5" placeholder="${esc(fmtNum(this._bvFormTe(v, { ...m, te: null })))}"`)}
        ${count ? field("first_address", B.firstAddress, m.first_address ?? "", `type="number" min="1" max="${ADDRESSES}" placeholder="1–${ADDRESSES}"`) : ""}
        ${foreign && !isCoupler(m) ? "" : select("joint", B.jointRight, ["bridge", "tb", "none", "term"].map((j) => option(j, B.jointOptions[j], j === joint)).join(""))}${this._bvConnButton(v, m)}
        ${pair}
        <label class="check wide"><input type="checkbox" data-bvf="spacer_before"${m.spacer_before ? " checked" : ""}>${esc(B.spacer)}</label>
      </div>`) : "";
    const rest = ready ? section(B.sectionElectric, `<div class="bv-form">${watt}${field("circuit", B.circuit, m.circuit)}${field("fuse", B.fuse, m.fuse)}${field("installed", B.installed, m.installed, 'type="date"')}${field("note", B.note, m.note, "", "wide")}</div>`) : "";
    return `<div class="bv-fwrap" data-bv-form="${esc(isNew ? "new" : m.id)}">${section(B.sectionDevice, device)}${channels ? section(inputs ? B.inputs : B.channels, channels) : ""}${fit}${rest}
      ${state.error ? `<div class="bv-err" role="alert">${esc(state.error)}</div>` : ""}</div>`;
  },

  _bvChannelOptions(v, m, c, kind, every = false) {
    // the devices of Home Assistant on the gateways of this bus that are not a channel elsewhere;
    // those of the same kind as the device first, the others only when asked for
    const B = this._t.inst.busv;
    const bus = v.buses.find((b) => b.id === m.bus) ?? v.bus;
    const taken = new Set(v.data.modules.filter((x) => x.id !== m.id).flatMap((x) => x.channels.filter((y) => y.device_key).map((y) => `${y.entry_id}|${y.device_key}`)));
    const candidates = [...v.devices.entries()].filter(([k, x]) => !x.d.virtual && !taken.has(k) && (bus?.access ?? []).some((a) => a.entry_id === x.gw.entry_id)).sort((a, b) => a[1].d.name.localeCompare(b[1].d.name));
    const value = c.unused ? "unused" : c.device_key ? `ha|${c.entry_id}|${c.device_key}` : c.manual_id ? `manual|${c.entry_id}|${c.manual_id}` : c.name || c.function ? "doc" : "";
    const option = (v2, label) => `<option value="${esc(v2)}"${v2 === value ? " selected" : ""}>${esc(label)}</option>`;
    const device = ([k, x]) => option(`ha|${k}`, `${x.d.name}${x.d.model ? ` (${x.d.model})` : ""}`);
    const fitting = candidates.filter(([, x]) => v.types[typeKey(x.d.model ?? "")]?.role === kind);
    const others = candidates.filter((x) => !fitting.includes(x));
    const all = every || !fitting.length;
    const own = c.device_key && !candidates.some(([k]) => k === `${c.entry_id}|${c.device_key}`) ? option(value, this._bvChannel(v, m, c).name) : "";
    const hand = c.manual_id ? option(value, `${this._bvChannel(v, m, c).name} (${B.byHand})`) : "";
    const chosen = others.filter(([k]) => `ha|${k}` === value);
    const rest = all ? others : chosen;
    return `${option("", B.chUnknown)}${option("unused", B.free)}${option("doc", B.chDocumented)}${hand}${own}${fitting.length ? `<optgroup label="${esc(B.fitting)}">${fitting.map(device).join("")}</optgroup>` : ""}${rest.length ? `<optgroup label="${esc(B.otherDevices)}">${rest.map(device).join("")}</optgroup>` : ""}${!all && others.length > chosen.length ? `<option value="more">${esc(B.allDevices)}</option>` : ""}`;
  },

  _bvFormChannels(v, m, kind, count) {
    const B = this._t.inst.busv;
    const inputs = ["input", "meter"].includes(kind);
    const suggested = (n) => this._bvSuggestFeedback(v, m, { n }) ?? "";
    const rows = Array.from({ length: count }, (_, i) => {
      const n = i + 1;
      const c = m.channels.find((x) => x.n === n) ?? { n, device_key: null, manual_id: null, entry_id: null, name: "", function: "", feedback_id: "", unused: false };
      const word = inputs ? B.inputN(n) : B.channelN(n);
      return `<div class="bv-chedit" data-bvch="${n}"><span class="no">${esc(inputs ? B.inputShort(n) : B.channelShort(n))}</span><select data-bvc-f="link" aria-label="${esc(word)}">${this._bvChannelOptions(v, m, c, kind)}</select><label><span class="cap">${esc(B.chName)}</span><input data-bvc-f="name" value="${esc(c.name)}" aria-label="${esc(`${word}: ${B.chName}`)}" autocomplete="off"></label><label><span class="cap">${esc(B.feedback)}</span><input data-bvc-f="feedback_id" class="mono" value="${esc(c.feedback_id)}" placeholder="${esc(c.unused ? "" : suggested(n))}" aria-label="${esc(`${word}: ${B.feedback}`)}" maxlength="16" autocomplete="off"></label></div>`;
    }).join("");
    const takeAll = suggested(1) ? `<p class="isub">${esc(B.feedbackSource)} · <button type="button" class="bv-lnk" data-bv-act="feedback-all">${esc(B.takeAll)}</button></p>` : "";
    return `<div class="bv-chhead" aria-hidden="true"><span></span><span>${esc(B.haDevice)}</span><span>${esc(B.chName)}</span><span>${esc(B.feedback)}</span></div><div class="bv-chlist">${rows}</div>${takeAll}${count > 1 ? `<p class="isub">${esc(B.addressRule)}</p>` : ""}`;
  },

  _bvChannelDrawer(v, id) {
    const B = this._t.inst.busv;
    const [mid, n] = id.split(":");
    const m = v.byId.get(mid);
    const c = m?.channels.find((x) => String(x.n) === n);
    if (!c) return "";
    const info = this._bvChannel(v, m, c);
    const a = this._bvAddr(m, c);
    const others = a == null ? [] : v.data.modules.filter((x) => x.bus === m.bus).flatMap((x) => x.channels.filter((y) => !y.unused && this._bvAddr(x, y) === a && !(x.id === m.id && y.n === c.n)).map((y) => ({ x, y })));
    const s = this._bvSupplyOf(v, m);
    const gw = info.ha?.gw ?? (c.entry_id ? v.gws.get(c.entry_id) : null);
    const links = info.ha ? this._bvLinks(v, c.entry_id, c.device_key) : [];
    const senders = links.map((l) => {
      const ha = l.source === "assigned";
      const name = l.from_name || (ha ? this._profile(l.role) : l.from_id);
      return `<button class="bv-chrow" data-bv-go="sender|${esc(l.from_id || l.from_name)}"><span class="no">${ha ? "HA" : "⌁"}</span><span><span class="nm">${esc(name)}</span><div class="isub"><span class="mono">${esc(l.from_id)}</span>${l.role && !ha ? ` · ${esc(l.role)}` : ""}${l.learn ? ` · ${esc(l.learn)}` : ""}</div></span><span class="tag">${esc(B.source[l.source] ?? l.source)}</span></button>`;
    }).join("");
    const crumbs = this._bvCrumbs([...this._bvModuleCrumbs(v, m), [m.type || B.unknownType, "module", m.id], [B.channelN(c.n)]]);
    const state = this._in.bus;
    const kind = this._bvRole(v, m);
    const tags = `${others.length ? `<span class="tag bad">${esc(B.twice)}</span>` : ""}${info.ha ? "" : `<span class="tag doc">${esc(info.missing ? B.haMissing : info.hand ? B.byHand : B.documented)}</span>`}`;
    // without a device of Home Assistant there is no gateway to start the way at
    const end = `${m.type} ${B.channelShort(c.n)}`;
    const path = gw ? B.path(gw.title, v.bus?.access.find((x) => x.entry_id === gw.entry_id)?.via === "wired", a ?? "?", end) : B.busPath(a ?? "?", end);
    const form = `<div class="bv-form" data-bv-chform="${esc(id)}"><label><span>${esc(B.haDevice)}</span><select data-bvc-f="link">${this._bvChannelOptions(v, m, c, kind)}</select></label><label><span>${esc(B.chName)}</span><input data-bvc-f="name" value="${esc(c.name)}" placeholder="${esc(B.chNamePh)}" autocomplete="off"></label>${this._bvFeedbackField(v, m, c)}</div>`;
    const foot = `<div class="bv-dfoot"><button class="chip aside" data-bv-act="channel-module">${esc(B.editModule)}</button><span class="grow"></span><button class="chip" data-bv-act="channel-cancel">${esc(B.cancelEdit)}</button><button class="chip primary" data-bv-act="channel-save">${esc(B.save)}</button></div>`;
    return this._bvDHead(crumbs, esc(info.name), tags) + `<div class="bv-dbody"><div class="bv-chcols">${form}<div class="bv-box bv-inst"><h3>${esc(B.sectionPlace)}</h3><dl class="bv-kv">
      <dt>${esc(B.module)}</dt><dd>${this._bvL("module", m.id, esc(this._bvTitle(v, m)))} · ${esc(B.channelOf(c.n, this._bvCount(v, m)))}</dd>
      <dt>${esc(B.place)}</dt><dd>${m.row ? this._bvL("place", m.id, esc(this._bvPlace(v, m))) : `<span class="tag warn">${esc(B.noPlace)}</span>`}</dd>
      <dt>${esc(B.address)}</dt><dd class="mono">${a ?? esc(B.none)}${others.length ? ` · ${esc(B.alsoAt)} ${others.map(({ x, y }) => this._bvL("channel", `${x.id}:${y.n}`, esc(this._bvChannel(v, x, y).name))).join(", ")}` : ""}</dd>
      ${info.ha ? `<dt>${esc(B.inHa)}</dt><dd>${this._bvHaLink(v, info.ha)} <span class="isub">${esc(info.ha.d.area ?? "")}</span></dd>` : ""}
      ${info.ha ? `<dt>${esc(B.radioId)}</dt><dd class="mono">${esc(info.ha.d.id)} <span class="isub">${esc(B.belongsTo(info.ha.gw.title))}</span></dd>` : ""}
      ${c.function ? `<dt>${esc(B.functionField)}</dt><dd>${esc(c.function)}</dd>` : ""}
      <dt>${esc(B.supply)}</dt><dd>${s ? this._bvL("supply", s.module ?? "", esc(this._bvSupplyName(v, s))) : "–"}</dd>
      <dt>${esc(B.way)}</dt><dd class="isub">${esc(path)}</dd>
    </dl></div></div>${state.error ? `<div class="bv-err" role="alert">${esc(state.error)}</div>` : ""}<div class="bv-box"><div class="bv-bar"><h3>${esc(B.senders)}</h3><span class="isub">${esc(B.sendersHint)}</span></div><div class="bv-chlist">${senders || `<p class="isub" style="margin:0">${esc(info.ha ? B.noSenders : B.sendersOnlyHa)}</p>`}</div></div></div>${foot}`;
  },

  _bvSenderDrawer(v, id) {
    // a sender (a button, Home Assistant's own ID) and every channel it is taught into
    const B = this._t.inst.busv;
    const links = [];
    for (const gw of v.gws.values()) for (const l of gw.links ?? []) if ((l.from_id || l.from_name) === id) links.push({ gw, l });
    if (!links.length) return "";
    const first = links[0].l;
    const ha = first.source === "assigned";
    const name = first.from_name || (ha ? B.haSender : id);
    const channelOf = (gw, key) => {
      for (const m of v.data.modules) for (const c of m.channels) if (c.entry_id === gw.entry_id && c.device_key === key) return { m, c };
      return null;
    };
    const rows = links.map(({ gw, l }) => {
      const found = channelOf(gw, l.to_key);
      const target = found ? this._bvL("channel", `${found.m.id}:${found.c.n}`, esc(l.to_name)) : `<button class="bv-lnk" data-in-goto="${esc(gw.devices.find((d) => d.note_key === l.to_key)?.key ?? "")}">${esc(l.to_name)}</button>`;
      return `<div class="bv-chrow" style="cursor:default"><span class="no">${found ? esc(this._bvAddr(found.m, found.c) ?? "–") : "–"}</span><span><span class="nm">${target}</span><div class="isub">${esc([found ? `${found.m.type} ${B.channelShort(found.c.n)}` : B.notOnBus, l.source === "assigned" ? this._profile(l.role) : l.role, l.learn].filter(Boolean).join(" · "))}</div></span><span class="tag">${esc(B.source[l.source] ?? l.source)}</span></div>`;
    }).join("");
    const numbers = ha ? this._bvSenderNumber(links[0].gw, first.from_id) : null;
    const crumbs = this._bvCrumbs([[v.bus ? this._bvBusName(v, v.bus) : B.bus, "view", "list"], [B.sender], [name]]);
    return this._bvDHead(crumbs, esc(name), `<span class="tag">${esc(ha ? B.haSender : B.radioSender)}</span><span class="mono">${esc(first.from_id)}</span>`) + `<div class="bv-dbody"><dl class="bv-kv"><dt>ID</dt><dd class="mono">${esc(first.from_id || "–")}</dd>${numbers != null ? `<dt>${esc(B.pool)}</dt><dd>${esc(links[0].gw.title)} · ${esc(B.number(numbers))} <button class="bv-lnk" data-in-snd="${esc(links[0].gw.entry_id)}|${numbers}">${esc(B.toSenderTab)}</button></dd>` : ""}</dl><div class="bv-box"><div class="bv-bar"><h3>${esc(B.taughtInto)}</h3><span class="isub">${esc(B.channelsCount(links.length))}</span></div><div class="bv-chlist">${rows}</div></div>${first.from_id ? this._bwButton(first.from_id) : ""}</div>`;
  },

  _bvSuggestFeedback(v, m, c) {
    // the FAM14 radios a channel's confirmation with its base ID plus the address (Eltako): a suggestion only
    const bus = v.buses.find((b) => b.id === m.bus);
    const a = this._bvAddr(m, c);
    if (!bus?.base_id || a == null || a < 1 || a > ADDRESSES) return null;
    const n = parseInt(bus.base_id.replace(/-/g, ""), 16) + a;
    return n.toString(16).toUpperCase().padStart(8, "0").replace(/(..)(?=.)/g, "$1-");
  },

  _bvFeedbackField(v, m, c) {
    // the suggestion sits inside the empty field, "Take" beside it; with another ID entered the
    // line below names it
    const B = this._t.inst.busv;
    const hint = this._bvSuggestFeedback(v, m, c);
    const same = hint && c.feedback_id && c.feedback_id.replace(/[-: ]/g, "").toUpperCase() === hint.replace(/-/g, "");
    const take = hint && !same ? `<button type="button" class="chip small" data-bv-feedback="${esc(m.id)}:${c.n}|${esc(hint)}">${esc(B.take)}</button>` : "";
    const note = !hint ? "" : same ? `<span class="tag ok">${esc(B.feedbackMatches)}</span>` : esc(c.feedback_id ? B.feedbackSuggest(hint) : B.feedbackSource);
    return `<div class="bv-fbfield"><label for="bvc-feedback">${esc(B.feedback)}</label><div class="bv-field"><input id="bvc-feedback" data-bvc-f="feedback_id" class="mono" value="${esc(c.feedback_id)}" placeholder="${esc(take ? hint : "")}" maxlength="16" autocomplete="off">${take}</div>${note ? `<div class="isub">${note}</div>` : ""}</div>`;
  },

  // ---- reading the bus through the FAM14: locks the bus, writes nothing to it --------

  _bvFam(v) {
    const B = this._t.inst.busv;
    const F = B.fam;
    const state = this._in.bus;
    const gateway = this._in.doc.installation_fam14_gateways?.[v.bus.id];
    const seen = this._in.doc.installation_fam14?.[v.bus.id];
    if (!gateway && !seen) return "";
    const running = Boolean(state.fam);
    const button = running
      ? `<button class="chip" data-bv-act="fam-stop">${esc(B.listenStop)}</button>`
      : `<button class="chip primary" data-bv-act="fam-read"${state.famOk && gateway && !state.listening ? "" : " disabled"}>${esc(F.read)}</button>`;
    // a greyed button says why
    const why = running ? ""
      : !gateway ? `<p class="bv-note">${esc(F.noGateway)} <button class="chip small" data-bv-act="bus-edit" data-bv-id="${esc(v.bus.id)}">${esc(B.editBus)}</button></p>`
      : state.listening ? `<p class="bv-note">${esc(F.whileListening)}</p>` : "";
    const control = `<div class="bv-box edit"><div class="bv-bar"><b>${esc(F.title)}</b></div><p class="bv-note">${esc(F.note)}</p>
      <label class="bv-optin"><input type="checkbox" data-bv-famok${state.famOk ? " checked" : ""}${running ? " disabled" : ""}>${esc(F.optIn)}</label>
      <label class="bv-optin"><input type="checkbox" data-bv-famsenders${state.famSenders ? " checked" : ""}${running ? " disabled" : ""}>${esc(F.withSenders)}</label>
      ${running ? this._bvProgress(state.fam, seen) : ""}<div class="bv-bar">${button}</div>${why}${state.famError ? `<div class="bv-err" role="alert">${esc(state.famError)}</div>` : ""}</div>`;
    if (!seen) return control;
    const types = new Set(Object.values(this._in.doc.bus_types ?? {}).map((t) => t.name));
    // what a device is documented as: a column of the list of devices
    const docOf = (d) => {
      // the server says which module has one of these addresses, the same one it would skip
      const m = v.byId.get(d.module);
      const as = m
        ? `${this._bvL("module", m.id, esc(m.name || m.type))}${m.first_address !== d.address ? ` <span class="tag warn">${esc(F.overlaps)}</span>` : d.model && m.type !== d.model ? ` <span class="tag warn">${esc(F.otherType(m.type))}</span>` : ""}`
        : `${d.matches?.length ? `${esc(d.matches.map((x) => x.name).join(", "))} ` : ""}<span class="tag warn">${esc(B.notDocumented)}</span> <button class="chip small" data-bv-docaddr="${esc(d.address)}" data-bv-doctype="${esc(types.has(d.model) ? d.model : "")}">${esc(B.document)}</button>`;
      return `${as}${this._bvRowState(d, seen)}${this._bvRowFeedback(d)}`;
    };
    const base = v.bus.base_id === seen.base_id
      ? `<span class="tag ok">${esc(F.baseMatches)}</span>`
      : `<button class="chip small" data-bv-takebase="${esc(seen.base_id)}">${esc(B.take)}</button>`;
    const ago = this._t.ago(Math.max(0, Math.round(this._now() / 1000 - seen.time)));
    const open = seen.devices.filter((d) => !v.byId.has(d.module));
    const unwritten = seen.devices.filter((d) => d.senders_open).length;
    const all = open.length || unwritten
      ? `<div class="bv-bar"><button class="chip" data-bv-act="fam-document">${esc(open.length ? F.documentAll(open.length) : F.documentSenders)}</button>${open.length ? `<span class="isub">${esc(F.inHa(open.filter((d) => d.matches?.length).length))}</span>` : ""}<span class="isub">${esc(F.documentHint)}</span></div>`
      : "";
    const result = state.famDone;
    const otherBus = result?.other_bus && (this._in.doc.installation.buses.find((b) => b.id === result.other_bus)?.name || B.bus);
    const done = result
      ? `<p class="bv-note" role="status">${esc(otherBus ? F.otherBus(otherBus) : F.documented(result))}${result.skipped.map((s) => `<br>${esc(F.skipped(s.address, F.reasons[s.reason] ?? s.reason))}`).join("")}</p>`
      : "";
    const untaught = running ? [] : seen.devices.flatMap((d) => (d.matches ?? []).filter((x) => x.taught === false));
    const steps = untaught.length
      ? `<div class="bv-bar"><span class="tag warn">⚠ ${esc(F.untaughtN(untaught.length))}</span><span class="isub">${esc(F.untaughtHint)}</span>${untaught.map((x) => this._bvOpenButton(v, x, F.openDevice(x.name))).join("")}</div>`
      : "";
    const summary = `<div class="bv-box" data-bv-result><div class="bv-bar"><b>${esc(F.result(seen.devices.length))}</b><span class="isub">${esc(ago)}</span></div><div class="bv-bar"><span>${esc(F.base(seen.base_id))}</span>${base}</div>${seen.silent ? `<p class="bv-note">${esc(F.silent(seen.silent))}</p>` : ""}${all}${done}${steps}${this._bvFbResult(seen, running)}</div>`;
    const devices = this._bvFamList(v, seen, running, docOf);
    return `${control}${summary}${devices}${running ? "" : this._bvFbCard(v, seen)}`;
  },

  // to the device in the panel, where it is taught in
  _bvOpenButton(v, match, text) {
    const key = v.gws.get(match.entry_id)?.devices.find((d) => d.note_key === match.device_key)?.key;
    return key ? `<button class="chip small" data-in-goto="${esc(key)}">${esc(text)}</button>` : "";
  },

  // ---- the FAM14's feedback list: the addresses whose confirmations it sends by radio -------

  // every channel address found on the bus: its device and, if Home Assistant has it, the match
  _bvFbChannels(seen) {
    const found = new Map();
    for (const d of seen.devices) {
      const count = Math.max(d.channels, 1);
      for (let n = 1; n <= count; n += 1) found.set(d.address + n - 1, { d, n, of: count, match: d.matches?.find((x) => x.n === n) });
    }
    return found;
  },

  // Home Assistant's devices at these addresses that get no feedback because of the list
  _bvFbMissing(seen) {
    return [...this._bvFbChannels(seen)].filter(([, x]) => x.match?.feedback === "missing").map(([address, x]) => ({ address, ...x }));
  },

  _bvRowFeedback(d) {
    const missing = (d.matches ?? []).filter((x) => x.feedback === "missing").map((x) => d.address + x.n - 1);
    return missing.length ? `<br><span class="isub bv-fbwarn">${esc(this._t.inst.busv.fam.fb.row(missing.join(", "), missing.length))}</span>` : "";
  },

  _bvFbResult(seen, running) {
    if (running) return "";
    const F = this._t.inst.busv.fam.fb;
    if (seen.feedback_list && !seen.feedback_list.length) return `<p class="bv-note">${esc(F.emptyNote)}</p>`;
    const missing = this._bvFbMissing(seen);
    if (!missing.length) return "";
    return `<div class="bv-bar" data-bv-unreported><span class="tag warn">⚠ ${esc(F.missingN(missing.length))}</span><span class="isub">${esc(F.missingHint(missing.map((x) => F.named(x.match.name, x.address)).join(", ")))}</span><button class="chip small" data-bv-act="fb-show">${esc(F.show)}</button></div>`;
  },

  _bvFbCard(v, seen) {
    const F = this._t.inst.busv.fam.fb;
    const state = this._in.bus;
    const list = seen.feedback_list;
    const known = Boolean(list?.length);
    const channels = this._bvFbChannels(seen);
    const listed = new Set(list ?? []);
    const off = [...channels.keys()].filter((a) => !listed.has(a));
    const summary = list === undefined ? F.old : list === null ? F.unreadable : !list.length ? F.empty : F.summary(list.length, off.length);
    // open by itself where reading again is what helps
    const open = state.fbOpen ?? (list === undefined || list === null);
    let body = `<p class="bv-note">${esc(F.note)}</p>`;
    if (list === undefined) body += `<p class="isub">${esc(F.oldHint)}</p>`;
    else if (list === null) body += `<p class="isub">${esc(F.unreadableHint)}</p>`;
    else if (known && open) {
      const missing = new Set(this._bvFbMissing(seen).map((x) => x.address));
      const tab = state.fbTab ?? (missing.size ? "off" : "in");
      const chip = (key, label, n, tone = "") => `<button class="ul-chip ${tone}" data-bv-fbtab="${key}" aria-pressed="${tab === key}">${esc(label)} <b>${n}</b></button>`;
      // what an address is documented as, for those Home Assistant does not have
      const written = new Map();
      for (const m of v.modules) for (const c of m.channels) if (!c.unused && this._bvAddr(m, c) != null) written.set(this._bvAddr(m, c), { m, c });
      const base = parseInt(seen.base_id.replace(/-/g, ""), 16);
      const radioId = (a) => (base + a).toString(16).toUpperCase().padStart(8, "0").match(/../g).join("-");
      const rows = (tab === "in" ? list : off.sort((a, b) => missing.has(b) - missing.has(a) || a - b)).map((a, i) => {
        const x = channels.get(a);
        const doc = written.get(a);
        const key = x?.match && v.gws.get(x.match.entry_id)?.devices.find((d) => d.note_key === x.match.device_key)?.key;
        const name = x?.match ? (key ? `<button class="bv-lnk" data-in-goto="${esc(key)}">${esc(x.match.name)}</button>` : esc(x.match.name))
          : doc ? this._bvL("channel", `${doc.m.id}:${doc.c.n}`, esc(this._bvChannel(v, doc.m, doc.c).name))
            : `<span class="isub">${esc(x ? F.noName : F.noDevice)}</span>`;
        const warn = missing.has(a);
        const how = !x?.match ? `<span class="isub">${esc(this._t.inst.busv.notInHa)}</span>`
          : warn ? `<span class="tag warn">⚠ ${esc(F.lost)}</span> <span class="isub">${esc(F.radioOnly)}</span>`
            : F.how[x.match.feedback] && tab === "off" ? `<span class="isub">${esc(F.how[x.match.feedback])}</span>` : "";
        return `<div class="fb-row${warn ? " attn" : ""}" data-bv-fbrow="${a}"><span class="fb-nr isub mono">${tab === "in" ? i + 1 : "–"}</span><span class="fb-ad mono">${a}</span><span class="fb-ty">${x ? `<b>${esc(x.d.model || this._t.inst.busv.unknownType)}</b>${x.of > 1 ? ` <span class="isub">${esc(this._t.inst.busv.channelN(x.n))}</span>` : ""}` : "–"}</span><span class="fb-na">${name}</span><span class="fb-id mono isub">${esc(radioId(a))}</span><span class="fb-ha">${how}</span></div>`;
      }).join("");
      body += `<div class="ul-chips">${chip("in", F.inList, list.length)}${chip("off", F.offList, off.length, missing.size ? "w" : "")}</div>
        <div class="bv-ulist"><div class="fb-cols">${F.cols.map((c) => `<span>${esc(c)}</span>`).join("")}</div>${rows}</div>`;
    }
    return `<details class="bv-listen bv-fb" data-bv-fb="${open ? 1 : 0}"${open ? " open" : ""}><summary><b>${esc(F.title)}</b> <span class="isub">${esc(summary)}</span></summary><div class="bv-box fb-body">${body}</div></details>`;
  },

  // the line of a device's drawer: which of its addresses report back by radio
  _bvFbModule(v, m, seen) {
    const list = seen?.feedback_list;
    const count = this._bvCount(v, m);
    if (!list?.length || m.first_address == null || !count) return "";
    const F = this._t.inst.busv.fam.fb;
    const mine = Array.from({ length: count }, (_, i) => m.first_address + i);
    const missing = this._bvFbMissing(seen).map((x) => x.address).filter((a) => mine.includes(a));
    const quiet = mine.filter((a) => !list.includes(a) && !missing.includes(a));
    const on = mine.filter((a) => list.includes(a));
    return `<dt>${esc(F.byRadio)}</dt><dd><span class="mono">${esc(on.join(", ") || "–")}</span>${missing.length ? ` <span class="tag warn">⚠ ${esc(F.row(missing.join(", "), missing.length))}</span>` : ""}${quiet.length ? ` <span class="isub">${esc(F.row(quiet.join(", "), quiet.length))}</span>` : ""}</dd>`;
  },

  _bvFbPrint(v) {
    const seen = this._in.doc.installation_fam14?.[v.bus.id];
    const list = seen?.feedback_list;
    if (!list?.length) return "";
    const F = this._t.inst.busv.fam.fb;
    // 3, 4, 5 and 6 as "3–6"
    const runs = [];
    for (const a of list) {
      const last = runs.at(-1);
      if (last && last[1] === a - 1) last[1] = a;
      else runs.push([a, a]);
    }
    const text = runs.map(([a, b]) => (a === b ? `${a}` : b === a + 1 ? `${a}, ${b}` : `${a}–${b}`)).join(", ");
    const rows = [...this._bvFbChannels(seen)].filter(([a]) => !list.includes(a)).map(([a, x]) => `<tr><td class="mono">${a}</td><td>${esc(x.d.model || this._t.inst.busv.unknownType)}${x.of > 1 ? `, ${esc(this._t.inst.busv.channelN(x.n))}` : ""}</td><td>${esc(x.match?.name ?? "–")}</td></tr>`).join("");
    const date = new Date(seen.time * 1000).toLocaleDateString(this._hass?.language || "en");
    return `<h2>${esc(F.title)}</h2><p class="sub">${esc(F.readOn(date, list.length))}</p><p>${esc(F.sends)} <span class="mono">${esc(text)}</span></p>${rows ? `<h3>${esc(F.offList)}</h3><table><thead><tr><th>${esc(F.cols[1])}</th><th>${esc(F.cols[2])}</th><th>${esc(F.cols[5])}</th></tr></thead><tbody>${rows}</tbody></table>` : ""}`;
  },

  // while the senders are read, each row says how far it is
  _bvRowState(d, seen) {
    const run = this._in.bus.fam;
    const F = this._t.inst.busv.fam;
    // left out of the senders: while they are read, and afterwards when they were read
    const read = run ? run.phase === "senders" : seen.devices.some((x) => x.senders);
    if (read && d.senders_readable === false) return `<br><span class="isub">${esc(F.notRead)}</span>`;
    if (!run && d.senders_time) return `<br><span class="isub">${esc(F.sendersOf(new Date(d.senders_time * 1000).toLocaleDateString(this._hass?.language || "en")))}</span>`;
    if (run?.phase !== "senders") return "";
    const done = run.done?.[d.address];
    if (done !== undefined) return `<br><span class="tag ok">✓ ${esc(F.senderCount(done))}</span>`;
    if (run.address === d.address) return `<br><span class="isub"><span class="bv-spin"></span>${esc(F.readingNow)}</span>`;
    return run.pending?.includes(d.address) ? `<br><span class="isub">${esc(F.waiting)}</span>` : "";
  },

  async _bvFamRead() {
    const state = this._in.bus;
    const bus = this._bv().bus;
    if (!bus || !state.famOk || state.fam) return;
    const run = { address: 0, found: 0, wanted: state.famSenders, started: Date.now() };
    Object.assign(state, { fam: run, famError: "", famDone: null, famOpen: {} });
    const fail = (code) => {
      const errors = this._t.inst.busv.fam.errors;
      state.famError = errors[code] ?? errors.other;
    };
    const done = (event) => {
      if (state.fam !== run) return; // stopped meanwhile
      if (event.type === "progress") {
        if (event.phase) run.sendersStarted ??= Date.now();
        Object.assign(run, event.phase ? { phase: event.phase, address: event.address, index: event.index, total: event.total, done: event.done, pending: event.pending, devices: this._in.doc.installation_fam14?.[bus.id]?.devices.length } : { address: event.address, found: event.found });
        this._renderInstallation();
        return;
      }
      if (event.type === "devices") {
        // the list is kept already; the senders are still being read
        this._bvTakeDoc(event);
        this._renderInstallation();
        return;
      }
      if (event.type === "failed") fail(event.code);
      else {
        this._bvTakeDoc(event);
        this._loadInstallation(); // the links show what was read too
      }
      this._bvFamStop();
    };
    const conn = this._hass.connection;
    // the server stops the reading with the connection; a new one needs a yes of its own
    run.lost = () => {
      if (state.fam !== run) return;
      fail("connection_lost");
      this._bvFamStop();
    };
    conn.addEventListener?.("disconnected", run.lost);
    run.unlisten = () => conn.removeEventListener?.("disconnected", run.lost);
    try {
      run.sub = conn.subscribeMessage(done, { type: "enocean_eltako/installation/read_fam14", bus_id: bus.id, opt_in: true, senders: state.famSenders }, { resubscribe: false });
      this._bvTick(run);
      this._renderInstallation();
      await run.sub;
    } catch (err) {
      run.unlisten();
      state.fam = null;
      fail(typeof err?.code === "string" ? err.code : "connection_lost");
      this._renderInstallation();
    }
  },

  async _bvFamDocument() {
    const F = this._t.inst.busv.fam;
    const bus = this._bv().bus;
    if (!bus || !(await this._bvAsk({ title: F.documentTitle, text: F.documentText, ok: F.documentOk, cancel: this._t.inst.busv.cancel }))) return;
    const state = this._in.bus;
    try {
      const res = await this._hass.callWS({ type: "enocean_eltako/installation/document_fam14", bus_id: bus.id });
      this._bvTakeDoc(res);
      Object.assign(state, { famDone: res.result, famError: "" });
      this._loadInstallation();
    } catch (err) {
      Object.assign(state, { famDone: null, famError: F.errors.other });
    }
    this._renderInstallation();
  },

  async _bvFamStop() {
    const state = this._in.bus;
    const run = state.fam;
    state.fam = null;
    run?.unlisten?.();
    this._renderInstallation();
    if (run?.sub) {
      try {
        const unsubscribe = await run.sub;
        await unsubscribe?.(); // the server unlocks the bus if it is still reading
      } catch (err) {
        // the session ended already
      }
    }
  },

  // ---- reading the bus: only listening, the server sends nothing -------------------

  _bvRead(v) {
    return `${this._bvBusData(v)}${this._bvFam(v)}${this._bvListenView(v)}`;
  },

  _bvListenView(v) {
    const B = this._t.inst.busv;
    const state = this._in.bus;
    const seen = this._in.doc.installation_observed?.[v.bus.id];
    const running = Boolean(state.listening);
    const options = LISTEN.map((n) => `<option value="${n}"${state.seconds === n ? " selected" : ""}>${esc(B.listenFor(n))}</option>`).join("");
    // with the FAM14 box above, listening is the second way and stays folded until it is wanted
    const folded = Boolean(this._in.doc.installation_fam14_gateways?.[v.bus.id] || this._in.doc.installation_fam14?.[v.bus.id]);
    const head = `<b>${esc(B.readTitle)}</b>`;
    const fold = (content) => (folded ? `<details class="bv-listen"${state.listenOpen || running || state.error ? " open" : ""}><summary>${head}</summary>${content}</details>` : content);
    const control = `<div class="bv-box edit">${folded ? "" : `<div class="bv-bar">${head}</div>`}<p class="bv-note">${esc(B.readNote)}</p>
      <label class="bv-optin"><input type="checkbox" data-bv-optin${state.optIn ? " checked" : ""}${running ? " disabled" : ""}>${esc(B.optIn)}</label>
      <div class="bv-bar"><label class="isub">${esc(B.duration)} <select data-bv-seconds${running ? " disabled" : ""}>${options}</select></label>${running ? `<button class="chip" data-bv-act="listen-stop">${esc(B.listenStop)}</button><span class="isub" role="status">${esc(B.listening(state.left, state.heard ?? 0))}</span>` : `<button class="chip primary" data-bv-act="listen"${state.optIn ? "" : " disabled"}>${esc(B.listen)}</button>`}</div>${state.error && state.sub === "read" ? `<div class="bv-err" role="alert">${esc(state.error)}</div>` : ""}</div>`;
    if (!seen) return fold(`${control}<p class="bv-note">${esc(B.notReadYet)}</p>`);
    const documented = new Map();
    for (const m of v.modules) for (const c of m.channels) if (!c.unused && this._bvAddr(m, c) != null) documented.set(this._bvAddr(m, c), [...(documented.get(this._bvAddr(m, c)) ?? []), { m, c }]);
    const known = new Set((this._in.doc.gateways ?? []).flatMap((g) => g.devices.flatMap((d) => [d.id, ...(d.ids ?? []).map((x) => x.id)])));
    const ago = (t) => this._t.ago(Math.max(0, Math.round(this._now() / 1000 - t)));
    const rows = Object.entries(seen.answers).map(([a, x]) => {
      const docs = documented.get(Number(a)) ?? [];
      const as = docs.length ? docs.map(({ m, c }) => this._bvL("channel", `${m.id}:${c.n}`, esc(`${m.type} ${B.channelShort(c.n)} · ${this._bvChannel(v, m, c).name}`))).join("<br>") : `<span class="tag warn">${esc(B.notDocumented)}</span> <button class="chip small" data-bv-docaddr="${esc(a)}">${esc(B.document)}</button>`;
      const inHa = known.has(x.sender) || docs.some(({ c }) => c.device_key);
      const add = inHa ? `<span class="tag ok">${esc(B.inHaShort)}</span>` : `<button class="chip small" data-bv-adddev="${esc(x.sender)}" data-bv-gw="${esc(x.gateway ?? "")}">${esc(this._t.addAsDevice)}</button>`;
      return `<tr><td class="mono">${esc(a)}</td><td class="mono">${esc(x.sender)}</td><td class="bv-hide-s">${esc(x.wired ? B.viaWire : B.viaRadio)}</td><td>${esc(B.kinds[x.kind] ?? x.kind)}</td><td class="isub">${esc(ago(x.time))}</td><td>${as}</td><td>${add}</td></tr>`;
    }).join("");
    const base = v.bus.base_id
      ? `<div class="isub">${esc(B.baseUsed(v.bus.base_id))}</div>`
      : seen.candidates.length
        ? `<div class="bv-bar"><span>${esc(B.baseCandidate(seen.candidates[0][0], seen.candidates[0][1]))}</span><button class="chip small" data-bv-takebase="${esc(seen.candidates[0][0])}">${esc(B.take)}</button></div>`
        : `<div class="isub">${esc(B.noBase)}</div>`;
    return fold(`${control}<div class="bv-box"><div class="bv-bar"><b>${esc(B.readResult(Object.keys(seen.answers).length, seen.heard))}</b><span class="isub">${esc(B.listenFor(seen.seconds))}</span></div>${base}<div class="tablewrap"><table class="itable"><thead><tr><th>${esc(B.cols.address)}</th><th>ID</th><th class="bv-hide-s">${esc(B.heardVia)}</th><th>${esc(B.lastTelegram)}</th><th>${esc(B.when)}</th><th>${esc(B.documentedAs)}</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="7" class="none">${esc(B.nothingHeard)}</td></tr>`}</tbody></table></div></div><p class="bv-note">${esc(B.readSources)}</p>`);
  },

  async _bvListen() {
    const state = this._in.bus;
    const bus = this._bv().bus;
    if (!bus || !state.optIn || state.listening) return;
    Object.assign(state, { left: state.seconds, heard: 0, error: "" });
    const msg = { type: "enocean_eltako/installation/listen", bus_id: bus.id, seconds: state.seconds, opt_in: true };
    const done = (event) => {
      if (event.type === "progress") {
        Object.assign(state, { left: event.left, heard: event.heard });
        this._renderInstallation();
        return;
      }
      const doc = this._in.doc;
      Object.assign(doc, { installation: event.installation, installation_checks: event.checks, installation_observed: event.observed });
      this._bvStopListen();
    };
    const conn = this._hass.connection;
    const lost = () => {
      conn.removeEventListener?.("disconnected", lost);
      if (!state.listening) return;
      state.error = this._t.inst.busv.errors.connection_lost;
      this._bvStopListen();
    };
    conn.addEventListener?.("disconnected", lost);
    try {
      state.listening = conn.subscribeMessage(done, msg, { resubscribe: false });
      this._renderInstallation();
      await state.listening;
    } catch (err) {
      state.listening = null;
      state.error = this._t.inst.busv.errors[err?.code] ?? this._t.inst.busv.errors.other;
      this._renderInstallation();
    }
  },

  async _bvStopListen() {
    const state = this._in.bus;
    const pending = state.listening;
    state.listening = null;
    this._renderInstallation();
    if (pending) {
      try {
        const unsubscribe = await pending;
        await unsubscribe?.();
      } catch (err) {
        // the session ended already
      }
    }
  },

  _bvSenderNumber(gw, id) {
    if (!gw.base_id || !id) return null;
    const n = parseInt(String(id).replace(/-/g, ""), 16) - parseInt(String(gw.base_id).replace(/-/g, ""), 16);
    return n >= 0 && n <= 127 ? n : null;
  },

  _bvBusDrawer(v, id) {
    const B = this._t.inst.busv;
    const state = this._in.bus;
    const isNew = id === "new";
    const bus = isNew ? { id: "", name: "", base_id: "", access: [], note: "" } : v.buses.find((b) => b.id === id);
    if (!bus) return "";
    const gws = [...v.gws.values()];
    const access = gws.map((gw) => {
      const on = bus.access.some((a) => a.entry_id === gw.entry_id);
      return `<label class="check"><input type="checkbox" data-bvb-access="${esc(gw.entry_id)}"${on ? " checked" : ""}>${esc(gw.title)}${gw.model_name && gw.model_name !== gw.title ? ` <span class="isub">${esc(gw.model_name)}</span>` : ""}</label>`;
    }).join("");
    const crumbs = this._bvCrumbs([[isNew ? B.newBus : this._bvBusName(v, bus)]]);
    return this._bvDHead(crumbs, esc(isNew ? B.newBus : this._bvBusName(v, bus)), "") + `<div class="bv-dbody"><div class="bv-fwrap" data-bv-busform="${esc(bus.id)}"><div class="bv-form half">
      <label><span>${esc(B.name)}</span><input data-bvb="name" value="${esc(bus.name)}" placeholder="${esc(B.busNamePh)}" autocomplete="off"></label>
      <label><span>${esc(B.baseId)}</span><input data-bvb="base_id" class="mono" value="${esc(bus.base_id)}" placeholder="FF-9A-1C-80" maxlength="11" autocomplete="off"></label>
      <label class="wide"><span>${esc(B.note)}</span><input data-bvb="note" value="${esc(bus.note)}" autocomplete="off"></label>
    </div><div class="bv-bar"><b>${esc(B.access)}</b><span class="isub">${esc(B.accessHint)}</span></div><div class="bv-form">${access}</div>
    ${state.error ? `<div class="bv-err" role="alert">${esc(state.error)}</div>` : ""}
    </div><p class="bv-note">${esc(B.baseIdHint)}</p></div><div class="bv-dfoot">${isNew ? "" : `<button class="bv-tbtn danger" data-bv-act="bus-remove">${esc(B.removeBus)}</button>`}<span class="grow"></span><button class="chip" data-bv-act="close">${esc(B.cancelEdit)}</button><button class="chip primary" data-bv-act="bus-save">${esc(B.save)}</button></div>`;
  },

  // ---- events ---------------------------------------------------------------------------------

  async _bvOpen(type, id) {
    const state = this._in.bus;
    if (!(await this._bvGuard())) return;
    if (state.drawer) state.history.push({ type: state.drawer.type, id: state.drawer.id });
    else state.opener = this._bvTrigger ?? "";
    state.dirty = false;
    state.drawer = { type, id };
    state.error = "";
    if (state.draft && state.draft.key !== id) state.draft = null;
    this._renderInstallation();
    this.shadowRoot.querySelector("#installation [data-bv-focus]")?.focus();
  },

  async _bvGo(type, id) {
    const state = this._in.bus;
    if (["module", "channel", "sender", "bus"].includes(type)) return this._bvOpen(type, id);
    if (type === "supply") return id ? this._bvOpen("module", id) : this._bvSub("supplies");
    if (!(await this._bvGuard())) return;
    const v = this._bv();
    if (type === "view") return this._bvSub(id);
    let hl = id;
    let cab = type === "cabinet" ? id : "";
    if (type === "place") {
      hl = id; // the tile itself
      cab = v.rows.get(v.byId.get(id)?.row)?.cab.id ?? "";
    }
    if (type === "row") cab = v.rows.get(id)?.cab.id ?? "";
    if (type === "cabinet" || type === "row" || type === "place") {
      this._in.view = "bus";
      Object.assign(state, { drawer: null, history: [], dirty: false, sub: "cabinets", hl, cab: cab || state.cab });
      if (state.hidden.delete(cab)) saveHidden(state.hidden);
      this._renderInstallation();
      this.shadowRoot.querySelector(`#installation [data-hl="${CSS.escape(hl)}"], #installation [data-bv-rail="${CSS.escape(hl)}"], #installation [data-bv-cab="${CSS.escape(hl)}"]`)?.scrollIntoView?.({ block: "center", inline: "center" });
      setTimeout(() => {
        if (state.hl === hl) {
          state.hl = "";
          this.shadowRoot.querySelectorAll("#installation .hl").forEach((el) => el.classList.remove("hl"));
        }
      }, 2000);
    }
  },

  async _bvSub(sub) {
    if (!(await this._bvGuard())) return;
    this._in.view = "bus";
    if (sub === "list") this._in.listView = "bus";
    Object.assign(this._in.bus, { sub, drawer: null, history: [], dirty: false });
    this._renderInstallation();
  },

  async _bvClose() {
    if (!(await this._bvGuard())) return;
    const state = this._in.bus;
    Object.assign(state, { drawer: null, history: [], error: "", draft: null, dirty: false });
    this._renderInstallation();
    // back to where the drawer was opened from
    if (state.opener) this.shadowRoot.querySelector(`#installation ${state.opener}`)?.focus();
    state.opener = "";
  },

  // unsaved input in the drawer: ask before it is thrown away; true when the caller may go on
  async _bvGuard() {
    const state = this._in.bus;
    if (!state.dirty || !state.drawer) return true;
    const B = this._t.inst.busv;
    if (!(await this._bvAsk({ title: B.discardTitle, text: B.discardText, ok: B.discard, cancel: B.keepEditing }))) return false;
    state.dirty = false;
    state.draft = null; // discarded: reopening the module shows what is stored, not the draft
    return true;
  },

  // a small dialog of the panel in place of the browser's confirm(); resolves true on the main button
  _bvAsk({ title, text = "", list = [], ok, alt = "", cancel, input = null }) {
    const root = this.shadowRoot;
    const before = root.activeElement;
    const host = document.createElement("div");
    host.className = "installation";
    host.innerHTML = `<div class="bv-ask-scrim"><div class="bv-ask${alt ? " three" : ""}" role="alertdialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ""}${list.length ? `<ul>${list.map((row) => `<li><b>${esc(row.title)}</b><span>${esc(row.detail)}</span></li>`).join("")}</ul>` : ""}${input ? `<label class="bv-askin"><span>${esc(input.label)}</span><input value="${esc(input.value)}" autocomplete="off"></label>` : ""}<div class="bar"><button class="chip" data-ask="no">${esc(cancel)}</button>${alt ? `<button class="chip" data-ask="alt">${esc(alt)}</button>` : ""}<button class="chip primary" data-ask="yes">${esc(ok)}</button></div></div></div>`;
    const app = [...root.children].filter((el) => el !== host);
    app.forEach((el) => el.setAttribute?.("inert", ""));
    root.appendChild(host);
    const [no, other, yes] = ["no", "alt", "yes"].map((k) => host.querySelector(`[data-ask="${k}"]`));
    const field = host.querySelector("input");
    const stops = [field, no, other, yes].filter(Boolean);
    if (field) {
      field.focus();
      field.select();
    } else no.focus();
    return new Promise((resolve) => {
      const done = (answer) => {
        host.remove();
        app.forEach((el) => el.removeAttribute?.("inert"));
        before?.focus?.();
        resolve(answer && field ? field.value : answer);
      };
      host.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-ask]");
        if (btn) done(btn.dataset.ask === "alt" ? "alt" : btn.dataset.ask === "yes");
        else if (e.target.classList.contains("bv-ask-scrim")) done(false);
      });
      host.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          done(false);
        } else if (e.key === "Enter" && e.target === field) {
          e.preventDefault();
          done(true);
        } else if (e.key === "Tab") {
          e.preventDefault();
          stops[(stops.indexOf(e.target) + (e.shiftKey ? stops.length - 1 : 1)) % stops.length].focus();
        }
      });
    });
  },

  _busKey(e) {
    const editor = this.shadowRoot.querySelector("#installation aside.bv-editor");
    if (editor && !this._in.bus.drawer) {
      const key = editor.parentElement.dataset.bve;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this._bvEditDo(key, "dismiss");
      } else if (e.key === "Enter" && e.target.matches("input")) {
        e.preventDefault();
        this._bvEditDo(key, "save");
      } else if (e.key === "Tab") this._bvTrapTab(e, editor);
      return;
    }
    if (e.key === "Escape" && this._in?.bus?.joint && !this._in.bus.drawer) {
      e.preventDefault();
      this._bvCloseJoint();
    } else if (e.key === "Tab" && this._in?.bus?.joint && !this._in.bus.drawer) {
      this._bvTrapTab(e, this.shadowRoot.querySelector("#installation aside.bvr-menu"));
    }
    if (!this._in?.bus?.drawer) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this._bvClose();
    } else if (e.key === "Tab") {
      // the drawer is modal: Tab stays inside it
      this._bvTrapTab(e, this.shadowRoot.querySelector("#installation aside.bv-drawer"));
    }
  },

  _bvTrapTab(e, dialog) {
    const items = [...(dialog?.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, a[href], [tabindex]:not([tabindex="-1"])') ?? [])].filter((el) => el.offsetParent !== null);
    if (!items.length) return;
    const at = items.indexOf(this.shadowRoot.activeElement);
    const wrap = e.shiftKey ? at <= 0 : at < 0 || at === items.length - 1;
    if (!wrap) return;
    e.preventDefault();
    items[e.shiftKey ? items.length - 1 : 0].focus();
  },

  _busClick(e) {
    // true when the click was the bus view's
    const state = this._in.bus;
    if (this._in.colMenu && !e.target.closest(".colmenu")) {
      this._in.colMenu = false;
      this.shadowRoot.querySelector("#installation details.bv-colmenu")?.removeAttribute("open");
    }
    if (e.target.closest("[data-in-goto], [data-in-snd]") && state.drawer) Object.assign(state, { drawer: null, history: [], draft: null });
    const el = e.target.closest("[data-bv-go], [data-bv-sub], [data-bv-act], [data-bv-bus], [data-bv-assign], [data-bv-rowadd], [data-bve-open], [data-bv-joint], [data-bv-set], [data-bve-do], [data-bve-kind], [data-bv-move], [data-bv-cabshow], [data-bv-feedback], [data-bv-takebase], [data-bv-adddev], [data-bv-docaddr], [data-bv-optin], [data-bv-famok], [data-bv-famsenders], [data-bv-uopen], [data-bv-urow], [data-bv-uall], [data-bv-sort], [data-bv-lf], [data-bv-lreset], [data-bv-lcol], [data-bv-lcols], [data-bv-addr], [data-bv-fbtab]");
    if (!el || !this.shadowRoot.getElementById("installation")?.contains(el)) {
      const legacy = e.target.closest("details.bv-legacy > summary");
      if (legacy) state.legacyOpen = !legacy.parentElement.open;
      const help = e.target.closest("details.bv-help > summary");
      if (help) state.helpOpen = !help.parentElement.open;
      const listen = e.target.closest("details.bv-listen > summary");
      if (listen?.parentElement.matches("[data-bv-fb]")) {
        // its rows are only built while it is open
        e.preventDefault();
        state.fbOpen = listen.parentElement.dataset.bvFb !== "1"; // as drawn, not as the browser toggled it
        this._renderInstallation();
        return true;
      }
      if (listen) state.listenOpen = !listen.parentElement.open;
      return false;
    }
    if (el.disabled) return true;
    // the drawer gives focus back to what opened it: the data attributes find the element again after a redraw
    this._bvTrigger = [...el.attributes].filter((a) => a.name.startsWith("data-") && a.name !== "data-bv-focus").map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join("");
    const d = el.dataset;
    if (d.bvGo) {
      const [type, ...rest] = d.bvGo.split("|");
      this._bvGo(type, rest.join("|"));
    } else if (d.bvSub) this._bvSub(d.bvSub);
    else if (d.bvBus) {
      Object.assign(state, { id: d.bvBus, drawer: null, history: [] });
      this._renderInstallation();
    } else if (d.bvFbtab) {
      state.fbTab = d.bvFbtab;
      this._renderInstallation();
    } else if (d.bvLcol || d.bvLcols) {
      // the column menu stays open while columns are switched
      this._in.colMenu = true;
      if (d.bvLcols) state.cols = new Set(d.bvLcols === "all" ? LIST_COLUMNS : LIST_FIXED);
      else if (!LIST_FIXED.includes(d.bvLcol)) state.cols.has(d.bvLcol) ? state.cols.delete(d.bvLcol) : state.cols.add(d.bvLcol);
      saveCols(state.cols);
      this._renderInstallation();
    } else if (d.bvSort || "bvLf" in d || "bvLreset" in d) {
      // the list: a column head sorts (again: the other way), a chip filters, reset clears
      const L = state.list;
      if (d.bvSort) Object.assign(L, L.sort === d.bvSort ? { dir: -L.dir } : { sort: d.bvSort, dir: 1 });
      else if ("bvLf" in d) L.f = L.f === d.bvLf ? "" : d.bvLf;
      else {
        Object.assign(L, { f: "", role: "", place: "" });
        this._in.q = "";
      }
      saveList(L);
      this._renderInstallation();
    } else if (d.bvAssign) this._bvAssign(d.bvAssign);
    else if ("bvOptin" in d) {
      state.optIn = el.checked;
      this._renderInstallation();
    } else if (d.bvUopen || d.bvUrow) {
      // a device of the list folds and unfolds: by its row or by its arrow
      const address = d.bvUopen || d.bvUrow;
      const open = el.closest("[data-bv-fgroup]")?.dataset.open === "1";
      state.famOpen[address] = !open;
      this._bvTrigger = `[data-bv-uopen="${CSS.escape(address)}"]`;
      this._renderInstallation();
      this._bvFocus(this._bvTrigger);
    } else if ("bvUall" in d) {
      const box = el.closest("[data-bv-overview]");
      const rows = [...box.querySelectorAll("[data-bv-fgroup] [data-bv-urow]")];
      const open = !rows.every((r) => r.closest("[data-bv-fgroup]").dataset.open === "1");
      for (const r of rows) state.famOpen[r.dataset.bvUrow] = open;
      this._renderInstallation();
      this._bvFocus("[data-bv-uall]");
    } else if ("bvFamsenders" in d) {
      state.famSenders = el.checked;
      this._renderInstallation();
    } else if ("bvFamok" in d) {
      state.famOk = el.checked;
      this._renderInstallation();
    } else if (d.bvFeedback) this._bvTakeFeedback(d.bvFeedback);
    else if (d.bvTakebase) {
      const v = this._bv();
      this._bvCall({ type: "enocean_eltako/installation/set", kind: "bus", item: { ...v.bus, base_id: d.bvTakebase } }).then((r) => r && this._bvReload());
    } else if (d.bvAdddev) this._addDevice(d.bvAdddev, d.bvGw || undefined);
    else if (d.bvDocaddr) {
      // the draft exists once the guard has answered: set the address then
      this._bvAct("module-new", el).then((go) => {
        if (!go) return;
        state.draft.module.first_address = Number(d.bvDocaddr);
        if (d.bvDoctype) state.draft.module.type = d.bvDoctype;
        this._renderInstallation();
      });
    } else if (d.bvRowadd) this._bvAddRow(d.bvRowadd);
    else if (d.bvMove) {
      const [id, dir] = d.bvMove.split("|");
      this._bvMove(id, Number(dir));
    } else if (d.bvCabshow) this._bvShowCabinet(d.bvCabshow);
    else if (d.bvAddr) {
      state.addr = d.bvAddr;
      this._renderInstallation();
    }
    else if (d.bveOpen && state.drawer) this._bvClose().then(() => state.drawer || this._bvEdit(d.bveOpen));
    else if (d.bveOpen) this._bvEdit(d.bveOpen);
    else if (d.bvJoint) {
      // a double click (detail 2), two taps in short succession, or Enter and Space (detail 0)
      const again = state.tap?.key === d.bvJoint && e.timeStamp - state.tap.at < 500;
      state.tap = { key: d.bvJoint, at: e.timeStamp };
      if (e.detail === 1 && !again) return true;
      state.tap = null;
      state.joint = state.joint === d.bvJoint ? "" : d.bvJoint;
      this._renderInstallation();
      this._bvFocus(state.joint ? '.bvr-menu [aria-pressed="true"], .bvr-menu button' : `[data-bv-joint="${CSS.escape(d.bvJoint)}"]`);
    } else if (d.bvSet) this._bvSetJoint(d.bvSet);
    else if (d.bveDo) this._bvEditDo(el.closest("[data-bve]").dataset.bve, d.bveDo);
    else if ("bveKind" in d) {
      const key = el.closest("[data-bve]").dataset.bve;
      this._in.bus.editors[key].values.kind = d.bveKind;
      this._renderInstallation();
      this._bvFocus(`[data-bve="${CSS.escape(key)}"] [data-bve-kind="${CSS.escape(d.bveKind)}"]`);
    }
    else this._bvAct(d.bvAct, el);
    return true;
  },

  // The search and the states are put on the drawn cabinets and not drawn into them: typing keeps
  // its cursor, and the rails keep where they are scrolled to while states come in.
  _bvDecorate(statesOnly = false) {
    if (!statesOnly) this._bvSendersDecorate();
    const view = this.shadowRoot?.querySelector("#installation .bv-cabview");
    if (!view) return;
    const state = this._in.bus;
    const input = view.querySelector("[data-bv-find]");
    if (input && input.value !== state.find) input.value = state.find;
    const query = state.find.trim().toLowerCase();
    if (statesOnly && !state.live) return;
    const v = this._bv();
    if (!statesOnly) this._bvWatchWires(view);
    if (!statesOnly) this._bvWatchDrag(view);
    if (!statesOnly) this._bvDecorateFind(view, v, query);
    if (state.live) this._bvDecorateState(view, v);
    // what the search found may have changed the height above a rail
    if (!statesOnly) this._bvWires(view, v);
  },

  // the lines follow the rails: when the view changes its size and when a rail is scrolled
  _bvWatchWires(view) {
    if (view.dataset.wired) return;
    view.dataset.wired = "1";
    view.addEventListener("scroll", () => this._bvWires(view, this._bv()), true);
    this._wireSize?.disconnect();
    this._wireSize = globalThis.ResizeObserver ? new ResizeObserver(() => view.isConnected && this._bvWires(view, this._bv())) : null;
    this._wireSize?.observe(view);
  },

  _bvWires(view, v) {
    const pairs = v.data.modules.filter((m) => isCoupler(m) && m.peer && m.id < m.peer && v.byId.get(m.peer));
    const box = view.getBoundingClientRect();
    // one end of a cable: its coupler on the rail, or the line of its cabinet while that is hidden
    const end = (m) => {
      const tile = view.querySelector(`.bvr-tile[data-hl="${CSS.escape(m.id)}"]`);
      if (tile) {
        const r = tile.getBoundingClientRect();
        const rail = tile.closest(".bvr-wrap").getBoundingClientRect();
        const x = Math.min(Math.max(r.left + r.width / 2, rail.left + 6), rail.right - 6);
        return { tile: true, x: x - box.left, top: r.top - box.top, bottom: r.bottom - box.top, above: rail.top - box.top - 3, below: rail.bottom - box.top + 3, left: tile.closest(".bv-cab").getBoundingClientRect().left - box.left };
      }
      const cabinet = v.rows.get(m.row)?.cab.id;
      const folded = cabinet ? view.querySelector(`[data-bv-folded="${CSS.escape(cabinet)}"]`) : null;
      if (!folded) return null;
      const r = folded.getBoundingClientRect();
      return { tile: false, top: r.top - box.top, bottom: r.bottom - box.top, left: r.left - box.left };
    };
    const drawn = pairs.map((m, index) => {
      const ends = [end(m), end(v.byId.get(m.peer))];
      if (!ends[0] || !ends[1]) return "";
      const [a, b] = ends.sort((x, y) => x.top - y.top);
      // between two cabinets it runs along the stem of the passage, through its name
      const stem = view.querySelector(`[data-bv-covers="${CSS.escape(m.id)}"], [data-bv-covers="${CSS.escape(m.peer)}"]`);
      // with one of its cabinets hidden, the passage alone says where the cable leads
      if (stem && !(a.tile && b.tile)) return "";
      const side = stem ? stem.getBoundingClientRect().left - box.left + 4.5 : a.left + Math.max(3, 8 - index * 3); // else the margin left of the rails
      // FBA14 are wired from below: down out of one, along the side, and up into the other
      let path;
      if (a.tile && b.tile && a.above === b.above) path = `M${a.x} ${a.bottom} V${a.below} H${b.x} V${b.bottom}`;
      else {
        const from = a.tile ? `M${a.x} ${a.bottom} V${a.below} H${side}` : `M${side} ${a.bottom}`;
        const to = b.tile ? `V${b.below} H${b.x} V${b.bottom}` : `V${b.top}`;
        path = `${from} ${to}`;
      }
      const dots = [a.tile ? [a.x, a.bottom] : [side, a.bottom], b.tile ? [b.x, b.bottom] : [side, b.top]];
      return `<path d="${path}"></path>${dots.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.5"></circle>`).join("")}`;
    }).join("");
    // from a row's end around the rails to the start of the row below, over the name of the cable
    const rows = [...view.querySelectorAll("[data-bv-wired]")].map((chip) => {
      const [from, to] = chip.dataset.bvWired.split("|").map((id) => view.querySelector(`[data-bv-rail="${CSS.escape(id)}"]`));
      const out = from?.querySelector(".bvr-cable.out");
      const rail = to?.querySelector(".bvr-wrap");
      if (!out || !rail) return "";
      const wrap = from.querySelector(".bvr-wrap").getBoundingClientRect();
      const into = rail.getBoundingClientRect();
      const a = out.getBoundingClientRect();
      const mark = to.querySelector(".bvr-cable.in")?.getBoundingClientRect();
      // a rail scrolled aside keeps its end of the line at its edge
      const inside = (x, r) => Math.min(Math.max(x, r.left), r.right) - box.left;
      const x = inside(a.right, wrap);
      const y = a.top + 1.5 - box.top;
      const tx = inside(mark ? mark.left : into.left + 8, into);
      const ty = (mark ? mark.top + 1.5 : into.top + 10) - box.top;
      const c = chip.getBoundingClientRect();
      const mid = c.top + c.height / 2 - box.top;
      return `<path class="row ${esc(chip.dataset.kind)}" d="M${x} ${y} H${wrap.right - box.left + 7} V${mid} H${into.left - box.left - 7} V${ty} H${tx}"></path>`;
    }).join("");
    const lines = rows + drawn;
    let layer = view.querySelector(":scope > svg.bv-wires");
    if (!layer) {
      if (!lines) return;
      view.insertAdjacentHTML("beforeend", '<svg class="bv-wires" aria-hidden="true"></svg>');
      layer = view.querySelector(":scope > svg.bv-wires");
    }
    if (layer.dataset.drawn !== lines) {
      layer.dataset.drawn = lines;
      layer.innerHTML = lines;
    }
  },

  _bvDecorateFind(view, v, query) {
    const B = this._t.inst.busv;
    const found = query ? this._bvOrder(v, v.data.modules.filter((m) => this._bvFindText(v, m).includes(query))) : [];
    const ids = new Set(found.map((m) => m.id));
    for (const tile of view.querySelectorAll(".bvr-tile[data-hl]")) {
      tile.classList.toggle("match", Boolean(query) && ids.has(tile.dataset.hl));
      tile.classList.toggle("nomatch", Boolean(query) && !ids.has(tile.dataset.hl));
    }
    const chips = found.slice(0, HITS_SHOWN).map((m) => `<button class="chip small" data-bv-go="${m.row ? "place" : "module"}|${esc(m.id)}">${esc([this._bvTitle(v, m), this._bvPlace(v, m) || B.noPlace].join(" · "))}</button>`).join("");
    const more = found.length > HITS_SHOWN ? `<span>+${found.length - HITS_SHOWN}</span>` : "";
    const html = !query ? "" : `${chips}${more}<button class="bv-tbtn" data-bv-act="find-list">${esc(B.findInList)}</button>`;
    const box = view.querySelector("[data-bv-hits]");
    if (!box) return;
    box.classList.toggle("idle", !query);
    const count = !query ? "" : found.length ? B.hits(found.length) : B.noHit;
    const said = box.querySelector("[data-bv-count]");
    if (said.textContent !== count) said.textContent = count;
    const list = box.querySelector("[data-bv-list]");
    if (list.dataset.drawn !== html) {
      list.dataset.drawn = html;
      list.innerHTML = html;
    }
  },

  // everything one may look for: the device on the rail and what its channels are
  _bvFindText(v, m) {
    const channels = m.channels.filter((c) => !c.unused).flatMap((c) => {
      const x = this._bvChannel(v, m, c);
      return [x.name, x.ha?.d.id, x.ha?.d.area, x.hand?.m.address, c.function, c.feedback_id, this._bvAddr(m, c)];
    });
    return searchable([m.type, m.name, this._bvPlace(v, m), this._bvRange(v, m), ...channels]);
  },

  // the radio devices of all gateways by entry and note key (and subentry, for servers before it)
  _bvInfos() {
    const infos = new Map();
    for (const g of this._gateways) {
      for (const d of g.radio_devices ?? []) {
        for (const key of [d.note_key, d.key]) if (key && !infos.has(`${g.entry_id}|${key}`)) infos.set(`${g.entry_id}|${key}`, d);
      }
    }
    return infos;
  },

  // the state of a device of Home Assistant: silent as its gateway judges it, else what its entity
  // says; null where nothing can be said (no entity that has a state worth showing, or none yet)
  _bvStateOf(v, infos, ref) {
    const info = infos.get(ref) ?? infos.get(`${ref.split("|")[0]}|${v.devices.get(ref)?.d.key}`);
    if (!info) return null;
    const states = this._hass?.states ?? {};
    const id = (info.entity_ids ?? []).filter((x) => states[x] && LIVE_DOMAINS.includes(x.split(".")[0])).sort((a, b) => LIVE_DOMAINS.indexOf(a.split(".")[0]) - LIVE_DOMAINS.indexOf(b.split(".")[0]))[0];
    const entity = id ? states[id] : null;
    const raw = entity?.state;
    const text = !entity || raw === "unknown" ? "" : this._hass.formatEntityState ? this._hass.formatEntityState(entity) : `${raw}${entity.attributes?.unit_of_measurement ? ` ${entity.attributes.unit_of_measurement}` : ""}`;
    if (info.silent) return { state: "silent", text };
    if (!entity || raw === "unknown") return null;
    const state = raw === "unavailable" ? "unavailable" : ON.includes(raw) || (id.startsWith("climate.") && raw !== "off") ? "on" : OFF_STATES.includes(raw) ? "off" : "value";
    return { state, text };
  },

  _bvDecorateState(view, v) {
    const B = this._t.inst.busv;
    const count = {};
    const tiles = new Map();
    const infos = this._bvInfos();
    for (const led of view.querySelectorAll(".bvr-led[data-ha]")) {
      const now = this._bvStateOf(v, infos, led.dataset.ha);
      const title = now ? `${led.dataset.title}: ${B.live[now.state]}${now.text ? ` (${now.text})` : ""}` : led.dataset.title;
      if (now) {
        count[now.state] = (count[now.state] ?? 0) + 1;
        if (led.dataset.state !== now.state) led.dataset.state = now.state;
      } else if (led.dataset.state) delete led.dataset.state;
      if (led.title !== title) led.title = title;
      const ch = led.closest(".bvr-ch");
      if (ch && ch.title !== title) ch.title = title;
      // the state in words, where the device is wide enough
      const said = ch?.querySelector(".bvr-cs");
      const word = now ? now.text || B.live[now.state] : "";
      if (said && said.textContent !== word) {
        said.textContent = word;
        if (word) said.dataset.len = wordLen(word);
        else delete said.dataset.len;
      }
      const tile = led.closest(".bvr-tile");
      if (tile) tiles.set(tile, [...(tiles.get(tile) ?? []), title]);
    }
    // the tile carries the same words: hovering anywhere on it and screen readers get them
    for (const [tile, lines] of tiles) {
      tile.dataset.plain ??= tile.title;
      const title = [tile.dataset.plain, ...lines].join("\n");
      if (tile.title === title) continue;
      tile.title = title;
      tile.setAttribute("aria-label", title);
    }
    const sum = view.querySelector("[data-bv-livesum]");
    const text = LIVE.filter((s) => count[s]).map((s) => `${count[s]} ${B.live[s]}`).join(", ") || B.noState;
    if (sum && sum.textContent !== text) sum.textContent = text;
  },

  _bvShowCabinet(id) {
    // one cabinet on or off, "*" all of them on
    const state = this._in.bus;
    if (id === "*") state.hidden.clear();
    else if (!state.hidden.delete(id)) state.hidden.add(id);
    else state.cab = id;
    saveHidden(state.hidden);
    state.error = "";
    this._renderInstallation();
  },

  _bvAct(act, el) {
    const state = this._in.bus;
    const v = this._bv();
    if (act === "close") this._bvClose();
    else if (act === "back") {
      this._bvGuard().then((go) => {
        if (!go) return;
        state.drawer = state.history.pop() ?? null;
        state.error = "";
        state.dirty = false;
        this._renderInstallation();
      });
    } else if (act === "module-new") {
      const blank = blankModule(v.bus?.id ?? "");
      return this._bvGuard().then((go) => {
        if (go) {
          state.draft = { key: "new", module: blank };
          this._bvOpen("module", "new");
        }
        return go;
      });
    } else if (act === "module-edit") {
      state.drawer.edit = true;
      this._renderInstallation();
      this.shadowRoot.querySelector('#installation [data-bv-form] [data-bvf="name"]')?.focus();
    } else if (act === "module-cancel") {
      this._bvGuard().then((go) => {
        if (!go) return;
        Object.assign(state, { draft: null, error: "", dirty: false });
        state.drawer.edit = false;
        this._renderInstallation();
        this.shadowRoot.querySelector('#installation [data-bv-act="module-edit"]')?.focus();
      });
    } else if (act === "module-save") this._bvSaveModule();
    else if (act === "channel-save") this._bvSaveChannel();
    else if (act === "feedback-all") this._bvTakeAllFeedback();
    else if (act === "channel-cancel") {
      state.dirty = false;
      this._bvLeaveChannel();
    } else if (act === "channel-module") {
      const [mid] = (state.drawer?.id ?? "").split(":");
      this._bvGuard().then(async (go) => {
        if (!go) return;
        state.draft = null;
        await this._bvOpen("module", mid);
        state.drawer.edit = true;
        this._renderInstallation();
        this.shadowRoot.querySelector('#installation [data-bv-form] [data-bvf="name"]')?.focus();
      });
    }
    else if (act === "module-remove") {
      const id = state.drawer?.id;
      const B = this._t.inst.busv;
      const m = v.byId.get(id);
      if (id) this._bvAsk({ title: m?.name || m?.type || B.module, text: B.removeConfirm, ok: B.remove, cancel: B.cancel }).then((yes) => yes && this._bvRemove("module", id));
    } else if (act === "bus-new") this._bvOpen("bus", "new");
    else if (act === "bus-edit") this._bvOpen("bus", el.dataset.bvId);
    else if (act === "bus-save") this._bvSaveBus();
    else if (act === "bus-remove") {
      const id = state.drawer?.id;
      const B = this._t.inst.busv;
      if (id) this._bvAsk({ title: B.removeBus, text: B.removeBusConfirm, ok: B.remove, cancel: B.cancel }).then((yes) => yes && this._bvRemove("bus", id));
    }
    else if (act === "print") this._bvPrint();
    else if (act === "listen") this._bvListen();
    else if (act === "listen-stop") this._bvStopListen();
    else if (act === "fam-read") this._bvFamRead();
    else if (act === "fam-stop") this._bvFamStop();
    else if (act === "fam-document") this._bvFamDocument();
    else if (act === "fb-show") {
      Object.assign(state, { fbOpen: true, fbTab: "off" });
      this._renderInstallation();
      this.shadowRoot.querySelector("[data-bv-fb]")?.scrollIntoView({ block: "start" });
    }
    else if (act === "arrange") {
      Object.assign(state, { arrange: !state.arrange, error: "" });
      this._renderInstallation();
    }
    else if (act === "cabinet-new") {
      // the new cabinet shows in the cabinets, wherever it was added from
      this._bvSub("cabinets").then(() => this._bvNewCabinet(this._bv()));
    } else if (act === "live") {
      state.live = !state.live;
      saveLive(state.live);
      this._renderInstallation();
    } else if (act === "find-list") {
      this._instList("bus");
      this._in.q = state.find;
      this._renderInstallation();
    }
  },

  _busInput(e) {
    const editor = e.target.closest?.("[data-bve]");
    if (editor) {
      this._bvKeep(editor);
      return true;
    }
    const filter = e.target.closest?.("select[data-bv-lrole], select[data-bv-lplace]");
    if (filter) {
      const L = this._in.bus.list;
      if (filter.matches("[data-bv-lrole]")) L.role = filter.value;
      else L.place = filter.value;
      saveList(L);
      this._renderInstallation();
      return true;
    }
    const seconds = e.target.closest?.("[data-bv-seconds]");
    if (seconds) {
      this._in.bus.seconds = Number(seconds.value);
      return true;
    }
    // kind, type, place and width decide what else the form shows: draw it anew with what was typed
    if (e.target.closest?.("[data-bv-form], [data-bv-busform], [data-bv-chform]")) this._in.bus.dirty = true;
    const chform = e.target.closest?.("[data-bv-chform]");
    if (chform) {
      if (e.type === "change" && e.target.value === "more") {
        // only this list grows: a redraw would lose what was typed beside it
        const [mid, n] = chform.dataset.bvChform.split(":");
        const v = this._bv();
        const m = v.byId.get(mid);
        const c = m?.channels.find((x) => String(x.n) === n);
        if (c) e.target.innerHTML = this._bvChannelOptions(v, m, c, this._bvRole(v, m), true);
      }
      return true;
    }
    const input = e.target.closest?.("[data-bv-form] [data-bvf], [data-bv-form] [data-bvc-f]");
    if (!input || e.type !== "change") return false;
    const name = input.dataset.bvf;
    if (input.value === "more" || ["role", "type_pick", "type", "row", "te", "slot", "spacer_before", "first_address", "bus"].includes(name)) this._bvFormChanged(name, input.value);
    return true;
  },

  _bvShowPlace() {
    const v = this._bv();
    const module = this._bvReadModule();
    const hint = this.shadowRoot.querySelector("#installation [data-bv-form] .bv-placehint");
    if (!module) return;
    const place = this._bvPlaceState(v, module);
    if (hint) {
      hint.textContent = place.hint;
      hint.hidden = !place.hint;
      hint.classList.toggle("bad", place.bad);
    }
    const save = this.shadowRoot.querySelector('#installation [data-bv-act="module-save"]');
    if (save) save.disabled = !this._bvCanSave(v, module);
  },

  async _bvFormChanged(name, value) {
    const state = this._in.bus;
    const v = this._bv();
    const key = state.drawer?.id ?? "new";
    const before = state.draft?.key === key && state.draft.module ? state.draft.module : v.byId.get(key);
    const free = name === "type_pick" ? value === "*" : name === "role" ? false : state.draft?.free;
    let allDevices = state.draft?.allDevices;
    if (value === "more") allDevices = true;
    const module = this._bvReadModule();
    if (!module || !before) return;
    if (name === "role") Object.assign(module, { type: "", te: null });
    // a device without bus addresses keeps none of what belongs to the bus
    if (name === "type_pick") module.te = module.role === "foreign" ? this._bvForeignTe(module.type) : null;
    if (name === "role" || name === "type_pick") {
      const count = this._bvFormCount(v, { ...module, channels: [] });
      // channels the new kind or type has no room for would be lost: ask first
      const lost = module.type || !count ? module.channels.filter((c) => filled(c) && c.n > count) : [];
      if (lost.length && (name === "type_pick" || ["foreign", "accessory", "master", "supply"].includes(module.role))) {
        const B = this._t.inst.busv;
        if (!(await this._bvAsk({ title: B.loseTitle, text: B.loseText(lost.map((c) => B.channelShort(c.n)).join(", ")), ok: B.loseOk, cancel: B.keepEditing }))) return this._renderInstallation();
        module.channels = module.channels.filter((c) => c.n <= count);
      }
    }
    // a new row takes the next free place; a new device follows its width too
    const place = this._bvPlaceState(v, module);
    if (module.row && (name === "row" || (key === "new" && name !== "slot" && place.bad))) module.slot = place.freeIn(module.row) ?? module.slot;
    state.draft = { key, module, free, allDevices };
    this._renderInstallation();
    this._bvFocus(`[data-bv-form] [data-bvf="${name}"]`);
  },

  _bvReadModule() {
    // the module as the drawer's form has it
    const state = this._in.bus;
    const form = this.shadowRoot.querySelector("#installation [data-bv-form]");
    if (!form) return null;
    const v = this._bv();
    const key = form.dataset.bvForm;
    const base = state.draft?.key === key && state.draft.module ? state.draft.module : v.byId.get(key);
    if (!base) return null;
    const val = (name) => form.querySelector(`[data-bvf="${name}"]`);
    const text = (name) => (val(name) ? val(name).value.trim() : base[name] ?? "");
    const num = (name) => (val(name) && val(name).value.trim() !== "" ? Number(val(name).value) : null);
    const module = {
      ...base,
      type: val("type") ? text("type") : val("type_pick") ? (val("type_pick").value === "*" ? "" : val("type_pick").value) : base.type,
      name: text("name"),
      role: val("role")?.value ?? base.role,
      bus: val("bus")?.value ?? base.bus,
      row: val("row")?.value || null,
      slot: val("slot") ? num("slot") : base.slot,
      te: num("te"),
      first_address: val("first_address") ? num("first_address") : base.first_address,
      power: val("power") ? text("power") : base.power,
      supply_watts: val("supply_watts") ? text("supply_watts") : base.supply_watts,
      legacy_range: val("legacy_range") ? text("legacy_range") : base.legacy_range,
      spacer_before: Boolean(val("spacer_before")?.checked),
      separator_after: val("joint") ? val("joint").value === "tb" : false,
      open_after: val("joint") ? val("joint").value === "none" : false,
      terminator: val("joint") ? val("joint").value === "term" : false,
      circuit: text("circuit"),
      fuse: text("fuse"),
      installed: text("installed"),
      note: text("note"),
      peer: val("peer") ? val("peer").value || null : base.peer ?? null,
      peer_length_m: val("peer_length_m") ? val("peer_length_m").value.trim() || null : base.peer_length_m ?? null,
    };
    // the form has no joint while it shows nothing of the place yet
    if (!val("joint") && !val("row")) Object.assign(module, { separator_after: base.separator_after, open_after: base.open_after, terminator: base.terminator, spacer_before: base.spacer_before, row: base.row, te: base.te });
    const rows = [...form.querySelectorAll("[data-bvch]")];
    if (rows.length) {
      module.channels = rows.map((row) => this._bvReadChannel(row, Number(row.dataset.bvch), base)).filter((c) => c.device_key || c.manual_id || c.unused || c.name || c.feedback_id || c.function);
    }
    if (module.row && module.slot == null) module.slot = 1;
    if (!module.row) module.slot = null;
    return module;
  },

  _bvReadChannel(row, n, module) {
    const link = row.querySelector('[data-bvc-f="link"]').value;
    const name = row.querySelector('[data-bvc-f="name"]').value.trim();
    const feedback = row.querySelector('[data-bvc-f="feedback_id"]').value.trim();
    const old = module.channels.find((c) => c.n === n) ?? {};
    const c = { n, entry_id: null, device_key: null, manual_id: null, name, function: old.function ?? "", feedback_id: feedback, unused: link === "unused" };
    const [kind, entryId, key] = link.split("|");
    if (kind === "ha") Object.assign(c, { entry_id: entryId, device_key: key });
    if (kind === "manual") Object.assign(c, { entry_id: entryId, manual_id: key });
    return c;
  },

  async _bvSaveChannel() {
    const form = this.shadowRoot.querySelector("#installation [data-bv-chform]");
    if (!form) return;
    const [mid, n] = form.dataset.bvChform.split(":");
    const m = this._bv().byId.get(mid);
    if (!m) return;
    const channel = this._bvReadChannel(form, Number(n), m);
    const channels = m.channels.map((c) => (c.n === channel.n ? channel : c)).filter((c) => c.device_key || c.manual_id || c.unused || c.name || c.feedback_id || c.function);
    if (!(await this._bvCall({ type: "enocean_eltako/installation/set", kind: "module", item: { ...m, channels } }))) return;
    this._in.bus.dirty = false;
    await this._bvReload();
    await this._bvLeaveChannel();
  },

  async _bvLeaveChannel() {
    // back to the device the channel was opened from; else the dialog closes
    const state = this._in.bus;
    if (!state.history.length) return this._bvClose();
    state.drawer = state.history.pop();
    state.error = "";
    this._renderInstallation();
  },

  async _bvCall(msg) {
    const state = this._in.bus;
    // a second click while a write is on its way would create the new item twice
    const write = msg.type === "enocean_eltako/installation/set";
    if (write && state.saving) return null;
    if (write) state.saving = true;
    try {
      const result = await this._hass.callWS(msg);
      state.error = "";
      return result;
    } catch (err) {
      state.error = this._t.inst.busv.errors[err?.code] ?? this._t.inst.busv.errors.other;
      this._renderInstallation();
      return null;
    } finally {
      if (write) state.saving = false;
    }
  },

  async _bvReload() {
    // the notes follow the store (bus address, supplies): the whole documentation is read again
    this._in.bus.dirty = false;
    await this._loadInstallation();
  },

  async _bvSaveModule() {
    const state = this._in.bus;
    const module = this._bvReadModule();
    if (!module) return;
    const written = { ...module, role: this._bvType(this._bv(), module)?.role === module.role ? "" : module.role };
    const { id, ...item } = written;
    // what was typed stays in the form if the server refuses it (the error redraws from the draft)
    state.draft = { key: state.drawer?.id ?? "new", module, free: state.draft?.free, allDevices: state.draft?.allDevices };
    const result = await this._bvCall({ type: "enocean_eltako/installation/set", kind: "module", item: id ? written : item });
    if (!result) return;
    state.draft = null;
    state.drawer = { type: "module", id: result.id };
    await this._bvReload();
  },

  _bvSaveBus() {
    const form = this.shadowRoot.querySelector("#installation [data-bv-busform]");
    if (!form) return;
    const v = this._bv();
    const id = form.dataset.bvBusform;
    const old = v.buses.find((b) => b.id === id) ?? { access: [] };
    const access = [...form.querySelectorAll("[data-bvb-access]")].filter((x) => x.checked).map((x) => {
      const had = old.access.find((a) => a.entry_id === x.dataset.bvbAccess);
      const gw = v.gws.get(x.dataset.bvbAccess);
      return had ?? { entry_id: x.dataset.bvbAccess, via: ["fgw14_usb", "fam14"].includes(gw?.model) ? "wired" : "radio" };
    });
    const read = (name) => form.querySelector(`[data-bvb="${name}"]`).value.trim();
    const item = { ...old, ...(id ? { id } : {}), name: read("name"), base_id: read("base_id"), note: read("note"), access };
    this._bvCall({ type: "enocean_eltako/installation/set", kind: "bus", item }).then(async (result) => {
      if (!result) return;
      Object.assign(this._in.bus, { id: result.id, drawer: null, history: [] });
      await this._bvReload();
    });
  },

  // ---- editing a cabinet, a row and the way the bus goes on, where they are ----------------------
  // An editor is one entry in state.editors, "cab|id", "row|id" or "link|rowid": the values when
  // it was opened (was) and as typed (values). It survives every redraw and way elsewhere until it
  // is saved or cancelled. Saving changes only the fields that were edited in what is stored by
  // then, so a change made elsewhere meanwhile stays.

  _bvStored(key) {
    const [type, id] = key.split("|");
    const cabinets = this._bv().data.cabinets;
    if (type === "cab") {
      const cabinet = cabinets.find((c) => c.id === id);
      return cabinet ? { type, cabinet, values: { name: cabinet.name, note: cabinet.note ?? "" } } : null;
    }
    const cabinet = cabinets.find((c) => c.rows.some((r) => r.id === id));
    const row = cabinet?.rows.find((r) => r.id === id);
    if (!row) return null;
    if (type === "row") return { type, cabinet, row, values: { name: row.name, te: String(row.te) } };
    return { type, cabinet, row, values: this._bvConn(row, key.split("|")[2]) };
  },

  // the connection that leaves (or reaches) a row: a coupled pair FBA14, else what the row says
  _bvConn(row, couplerId) {
    const v = this._bv();
    const links = v.checks.links ?? [];
    const text = (n) => (n == null ? "" : String(n));
    const here = v.modules.filter((m) => m.row === row.id && isCoupler(m));
    const paired = couplerId ? here.find((m) => m.id === couplerId) : row.next?.kind ? null : here.find((m) => m.peer && links.some((l) => l.coupler === m.id));
    const other = paired?.peer ? v.byId.get(paired.peer) : null;
    if (other) return { kind: "cable", length: text(paired.peer_length_m), from: row.id, to: other.row ?? "", fromM: paired.id, toM: other.id, coupled: paired.id };
    const next = row.next ?? {};
    const kind = next.kind === "bbv14" ? (next.length_m === 1 ? "bbv100" : next.length_m === 0.45 ? "bbv45" : "bbv14") : (next.kind ?? "");
    const to = next.to ?? links.find((l) => l.from_row === row.id && !l.coupler)?.to_row ?? this._bvBelow(row.id) ?? "";
    return { kind, length: text(next.length_m), from: row.id, to, fromM: couplerId || this._bvFreeCoupler(row.id), toM: this._bvFreeCoupler(to), coupled: "" };
  },

  _bvBelow(rowId) {
    const rows = this._bv().rows.get(rowId)?.cab.rows ?? [];
    return rows[rows.findIndex((r) => r.id === rowId) + 1]?.id;
  },

  _bvFreeCoupler(rowId) {
    return this._bv().modules.find((m) => m.row === rowId && isCoupler(m) && !m.peer)?.id ?? "";
  },

  // where the two ends are and what carries the bus: the same questions for every connection
  _bvConnForm(v, open, field) {
    const B = this._t.inst.busv;
    const x = open.values;
    const bbv = x.kind.startsWith("bbv");
    const cable = x.kind === "cable";
    const rows = v.data.cabinets.flatMap((c) => c.rows.map((r) => [r.id, `${c.name} · ${r.name}`]));
    const name = (id) => rows.find(([k]) => k === id)?.[1] ?? B.noPlace;
    const devices = (rowId) => v.modules.filter((m) => m.row === rowId && this._bvBridged(v, m)).sort((a, b) => a.slot - b.slot);
    const select = (key, label, options) => `<label class="long">${esc(label)}<select data-bve-f="${key}">${options.map(([k, text]) => `<option value="${esc(k)}"${k === x[key] ? " selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
    const coupler = (key, label, rowId) => select(key, label, [["", B.conn.noCoupler], ...v.modules.filter((m) => m.row === rowId && isCoupler(m)).map((m) => [m.id, [this._bvTitle(v, m), m.peer && m.peer !== x.fromM && m.peer !== x.toM ? B.peerTaken : ""].filter(Boolean).join(" ")])]);
    const fixed = (label, value) => `<span class="bve-field">${esc(label)}<b>${esc(value)}</b></span>`;
    const kinds = ["bbv45", "bbv100", ...(x.kind === "bbv14" ? ["bbv14"] : []), "cable", ...(open.was.kind === "fba14" ? ["fba14"] : []), ""].map((k) => `<button type="button" data-bve-kind="${k}" aria-pressed="${x.kind === k}">${esc(B.conn.kinds[k])}</button>`).join("");
    const below = this._bvBelow(x.from);
    const first = devices(below)[0];
    const last = devices(x.from).at(-1);
    let ends = select("from", B.conn.from, rows);
    if (bbv) ends += `${fixed(B.conn.fromDevice, last ? this._bvTitle(v, last) : "–")}${fixed(B.conn.to, below ? name(below) : "–")}${fixed(B.conn.toDevice, first ? this._bvTitle(v, first) : "–")}`;
    else if (cable) ends += `${coupler("fromM", B.conn.fromDevice, x.from)}${select("to", B.conn.to, [["", B.conn.noRow], ...rows.filter(([k]) => k !== x.from)])}${coupler("toM", B.conn.toDevice, x.to)}${field("length", B.lengthM, 'class="num" type="number" min="0" max="1000" step="0.5"', "short")}`;
    else if (x.kind === "fba14") ends += field("length", B.lengthM, 'class="num" type="number" min="0" max="1000" step="0.5"', "short");
    const paired = cable && x.fromM && x.toM;
    const hint = bbv ? (below ? B.conn.hintBbv : B.conn.hintNoBelow) : cable ? (paired ? B.conn.hintCable : B.conn.hintCoupler) : "";
    const warn = (bbv && !below) || (cable && !paired);
    // moved onto a row that leads on already: saving would drop that without a word
    const old = x.from === open.was.from ? null : this._bv().rows.get(x.from)?.row.next;
    const lost = old?.kind && (paired ? ["cable", "fba14"].includes(old.kind) : !(open.was.coupled && !x.kind));
    const oldKind = lost && (old.kind !== "bbv14" ? old.kind : old.length_m === 1 ? "bbv100" : old.length_m === 0.45 ? "bbv45" : "bbv14");
    const oldTo = lost && (old.to || (old.kind === "bbv14" ? below : ""));
    const replaces = lost ? `<p class="bve-hint warn" role="alert">${esc(B.conn.replaces(B.conn.kinds[oldKind], oldTo ? name(oldTo) : ""))}</p>` : "";
    return `<span class="bve-field">${esc(B.conn.type)}<span class="seg" role="group" aria-label="${esc(B.conn.type)}">${kinds}</span></span>${ends}${hint ? `<p class="bve-hint${warn ? " warn" : ""}">${esc(hint)}</p>` : ""}${replaces}`;
  },

  // what was chosen is written where it belongs: two couplers name each other, anything else is the row's
  async _bvSaveConn(open, length) {
    const x = open.values;
    const was = open.was;
    const couple = x.kind === "cable" && Boolean(x.fromM && x.toM);
    const setModule = async (id, set) => {
      const m = this._bv().byId.get(id);
      if (!m || !(await this._bvCall({ type: "enocean_eltako/installation/set", kind: "module", item: { ...m, ...set } }))) return false;
      await this._bvReload();
      return true;
    };
    const setRow = async (rowId, next) => {
      const found = this._bv().rows.get(rowId);
      if (!found) return true;
      const old = found.row.next ?? {};
      if ((old.kind ?? "") === next.kind && (old.length_m ?? null) === next.length_m && (old.to ?? "") === (next.to ?? "")) return true;
      if (!(await this._bvPutCabinet(found.cab.id, (c) => (c.rows.find((r) => r.id === rowId).next = next)))) return false;
      await this._bvReload();
      return true;
    };
    const none = { kind: "", length_m: null };
    if (was.coupled && (!couple || was.coupled !== x.fromM) && !(await setModule(was.coupled, { peer: null, peer_length_m: null }))) return false;
    // moved to another row: the one it left says nothing any more
    if (!was.coupled && was.from !== x.from && was.kind && !(await setRow(was.from, none))) return false;
    if (couple) {
      if (!(await setModule(x.fromM, { peer: x.toM, peer_length_m: length }))) return false;
      // a plain cable or the row's old note is replaced by the pair; a BBV14 leading on stays
      const said = this._bv().rows.get(x.from)?.row.next?.kind;
      return said === "cable" || said === "fba14" || (was.from === x.from && was.kind.startsWith("bbv")) ? setRow(x.from, none) : true;
    }
    if (was.coupled && !x.kind) return true;
    const next = {
      bbv45: { kind: "bbv14", length_m: 0.45 },
      bbv100: { kind: "bbv14", length_m: 1 },
      bbv14: { kind: "bbv14", length_m: null },
      cable: { kind: "cable", length_m: length, ...(x.to ? { to: x.to } : {}) },
      fba14: { kind: "fba14", length_m: length },
    }[x.kind] ?? none;
    if (!(await setRow(x.from, next))) return false;
    // the cable leaves at the row end: no terminating resistor there
    const v = this._bv();
    const end = v.modules.filter((m) => m.row === x.from && this._bvBridged(v, m)).sort((a, b) => a.slot - b.slot).at(-1);
    return next.kind && end?.terminator ? setModule(end.id, { terminator: false }) : true;
  },

  _bvEditor(v, key) {
    const open = this._in.bus.editors[key];
    if (!open) return "";
    const B = this._t.inst.busv;
    const [type, id] = key.split("|");
    const x = open.values;
    const field = (name, label, attrs = "", cls = "") => `<label class="${cls}">${esc(label)}<input data-bve-f="${name}" value="${esc(x[name])}" ${attrs} autocomplete="off"></label>`;
    const button = (act, label, cls = "chip", off = false) => `<button class="${cls}" data-bve-do="${act}"${off ? " disabled" : ""}>${esc(label)}</button>`;
    const unsaved = this._bvChanged(open) ? "" : " hidden";
    const message = open.error || (this._in.bus.cabinet === open.cabinet ? this._in.bus.error : "");
    const error = message ? `<div class="bv-err" role="alert">${esc(message)}</div>` : "";
    const found = this._bvStored(key);
    let body = "";
    let remove = "";
    let title = "";
    if (type === "cab") {
      const at = v.data.cabinets.findIndex((c) => c.id === id);
      title = B.editCabinet;
      remove = button("remove", B.cabinetRemove, "bv-tbtn danger");
      body = `${field("name", B.cabinetName)}${field("note", B.note, 'class="long"')}<span>${button("up", `↑ ${B.up}`, "chip", at <= 0)} ${button("down", `↓ ${B.down}`, "chip", at >= v.data.cabinets.length - 1)}</span>`;
    } else if (type === "row") {
      const rows = v.rows.get(id)?.cab.rows ?? [];
      const at = rows.findIndex((r) => r.id === id);
      title = B.rowDialog;
      remove = button("remove", B.rowRemove, "bv-tbtn danger");
      body = `${field("name", B.rowName)}${field("te", B.rowTe, 'class="num" type="number" min="1" max="48" step="1"', "short")}<span>${button("up", `↑ ${B.up}`, "chip", at <= 0)} ${button("down", `↓ ${B.down}`, "chip", at >= rows.length - 1)}</span>`;
    } else {
      title = B.conn.title;
      body = this._bvConnForm(v, open, field);
    }
    const where = type === "cab" ? found.cabinet.name : `${found.cabinet.name} · ${found.row.name}`;
    return `<div data-bve="${esc(key)}"><div class="bv-scrim" data-bve-do="dismiss"></div><aside class="bv-drawer bv-editor" role="dialog" aria-modal="true" aria-label="${esc(`${title}: ${where}`)}"><div class="bv-dhead"><div class="bar"><div class="grow isub">${esc(where)}</div><button class="bv-ibtn" data-bve-do="dismiss" title="${esc(B.close)}" aria-label="${esc(B.close)}">${svg(ICON.close)}</button></div><div class="bv-dtitle"><h2>${esc(title)}</h2></div></div><div class="bv-dbody bve">${body}${error}</div><div class="bv-dfoot">${remove}<span class="grow"></span><span class="isub" role="status" data-bve-unsaved${unsaved}>${esc(B.unsaved)}</span>${button("cancel", B.cancel)}${button("save", B.save, "chip primary")}</div></aside></div>`;
  },

  _bvChanged(open) {
    return Object.keys(open.values).some((k) => open.values[k] !== open.was[k]);
  },

  _bvUnsaved(cabinetId) {
    // whether a cabinet holds typed and unsaved input, for the mark on its switch
    return Object.entries(this._in.bus.editors).some(([key, open]) => open.cabinet === cabinetId && this._bvChanged(open));
  },

  _bvFocus(selector) {
    this.shadowRoot.querySelector(`#installation ${selector}`)?.focus();
  },

  _bvEdit(key, preset) {
    const state = this._in.bus;
    const found = this._bvStored(key);
    if (!found) return;
    for (const other of Object.keys(state.editors)) if (other !== key) delete state.editors[other];
    state.editors[key] ??= { cabinet: found.cabinet.id, was: found.values, values: { ...found.values }, error: "" };
    if (preset) Object.assign(state.editors[key].values, preset);
    // the editor sits in the cabinet: show it
    if (state.hidden.delete(found.cabinet.id)) saveHidden(state.hidden);
    this._renderInstallation();
    this._bvFocus(`[data-bve="${CSS.escape(key)}"] .bve :is(input, button)`);
  },

  _bvKeep(editor) {
    const open = this._in.bus.editors[editor.dataset.bve];
    if (!open) return;
    const before = { ...open.values };
    editor.querySelectorAll("[data-bve-f]").forEach((input) => (open.values[input.dataset.bveF] = input.value));
    const x = open.values;
    if ("from" in x && ["from", "to", "fromM", "toM"].some((k) => x[k] !== before[k])) {
      if (x.from !== before.from) {
        x.fromM = this._bvFreeCoupler(x.from);
        if (x.to === x.from) x.to = "";
      }
      if (x.from !== before.from || x.to !== before.to) x.toM = this._bvFreeCoupler(x.to);
      const focused = this.shadowRoot.activeElement?.dataset?.bveF;
      this._renderInstallation();
      if (focused) this._bvFocus(`[data-bve="${CSS.escape(editor.dataset.bve)}"] [data-bve-f="${focused}"]`);
      return;
    }
    const note = editor.querySelector("[data-bve-unsaved]");
    if (note) note.hidden = !this._bvChanged(open);
    const mark = this.shadowRoot.querySelector(`#installation [data-bv-mark="${CSS.escape(open.cabinet)}"]`);
    if (mark) mark.hidden = !this._bvUnsaved(open.cabinet);
  },

  _bvCloseEditor(key, draw = true) {
    delete this._in.bus.editors[key];
    if (!draw) return;
    this._renderInstallation();
    this._bvFocus(`[data-bve-open="${CSS.escape(key)}"]`);
  },

  // one change to what is stored of a cabinet now; true when the server has taken it
  async _bvPutCabinet(cabinetId, change) {
    const stored = this._bv().data.cabinets.find((c) => c.id === cabinetId);
    if (!stored) return false;
    const item = JSON.parse(JSON.stringify(stored));
    item.rows.forEach((r) => (r.next ??= { kind: "", length_m: null }));
    change(item);
    this._in.bus.cabinet = cabinetId;
    if (!(await this._bvCall({ type: "enocean_eltako/installation/set", kind: "cabinet", item }))) return false;
    this._in.bus.cabinet = "";
    return true;
  },

  async _bvNewCabinet(v) {
    const B = this._t.inst.busv;
    const item = { name: B.cabinetDefault(v.data.cabinets.length + 1), note: "", rows: [{ name: B.rowDefault(1), te: 12 }] };
    this._in.bus.cabinet = "";
    if (await this._bvCall({ type: "enocean_eltako/installation/set", kind: "cabinet", item })) await this._bvReload();
  },

  async _bvAddRow(cabinetId) {
    const B = this._t.inst.busv;
    const done = await this._bvPutCabinet(cabinetId, (c) => c.rows.push({ name: B.rowDefault(c.rows.length + 1), te: 12, next: { kind: "", length_m: null } }));
    if (done) await this._bvReload();
  },

  async _bvEditDo(key, act) {
    const state = this._in.bus;
    const open = state.editors[key];
    const found = this._bvStored(key);
    const B = this._t.inst.busv;
    if (act === "dismiss" && open && this._bvChanged(open) && !(await this._bvAsk({ title: B.discardTitle, text: B.discardText, ok: B.discard, cancel: B.keepEditing }))) return;
    if (act === "cancel" || act === "dismiss" || !open || !found) return this._bvCloseEditor(key);
    const { type, cabinet, row } = found;
    open.error = "";
    if (act === "up" || act === "down") {
      const step = act === "up" ? -1 : 1;
      let done;
      if (type === "cab") {
        state.cabinet = cabinet.id;
        done = !!(await this._bvCall({ type: "enocean_eltako/installation/move_cabinet", cabinet_id: cabinet.id, direction: step }));
        if (done) state.cabinet = "";
      } else {
        done = await this._bvPutCabinet(cabinet.id, (c) => {
          const at = c.rows.findIndex((r) => r.id === row.id);
          const [a, b] = [c.rows[at], c.rows[at + step]];
          if (!b) return;
          // how the bus goes on belongs to the position, not to the row
          [a.next, b.next] = [b.next, a.next];
          [c.rows[at], c.rows[at + step]] = [b, a];
        });
      }
      if (!done) return;
      if (type === "row") {
        const rows = cabinet.rows;
        const at = rows.findIndex((r) => r.id === row.id);
        const [a, b] = [`link|${row.id}`, `link|${rows[at + step].id}`];
        const [one, other] = [state.editors[a], state.editors[b]];
        delete state.editors[a];
        delete state.editors[b];
        if (one) state.editors[b] = one;
        if (other) state.editors[a] = other;
      }
      await this._bvReload();
      // at the end of its list the button is off: the focus goes to the other one
      return this._bvFocus(`[data-bve="${CSS.escape(key)}"] :is([data-bve-do="${act}"]:not(:disabled), [data-bve-do="${act === "up" ? "down" : "up"}"]:not(:disabled))`);
    }
    if (act === "remove") {
      if (type === "cab") {
        if (await this._bvAsk({ title: cabinet.name, text: B.removeCabinetConfirm, ok: B.remove, cancel: B.cancel })) await this._bvRemove("cabinet", cabinet.id);
        return;
      }
      // a row with devices in it: say which of them lose their place
      const v = this._bv();
      const placed = this._bvOrder(v, v.data.modules.filter((m) => m.row === row.id));
      if (placed.length && !(await this._bvAsk({ title: B.rowRemoveTitle(row.name), text: B.rowRemoveText(placed.length, placed.map((m) => this._bvTitle(v, m)).join(", ")), ok: B.rowRemove, cancel: B.cancel }))) return;
      const done = await this._bvPutCabinet(cabinet.id, (c) => {
        const at = c.rows.findIndex((r) => r.id === row.id);
        // the last row goes: the one above takes over where the bus went on
        const above = c.rows[at - 1];
        if (at === c.rows.length - 1 && above && ["", "bbv14"].includes(above.next.kind)) above.next = c.rows[at].next;
        c.rows.splice(at, 1);
      });
      if (!done) return;
      this._bvCloseEditor(key, false);
      delete state.editors[`link|${row.id}`];
      return this._bvReload();
    }
    // save: only what was edited
    const x = open.values;
    const edited = (name) => x[name] !== open.was[name];
    if (type === "row" && edited("te") && !(Number.isInteger(Number(x.te)) && Number(x.te) >= 1 && Number(x.te) <= 48)) open.error = B.errors.invalid_te_row;
    const length = x.length === "" || x.length == null ? null : Number(String(x.length).replace(",", "."));
    if (type === "link" && length !== null && !(length >= 0 && length <= 1000)) open.error = B.errors.invalid_length;
    if (type !== "link" && edited("name") && !x.name.trim()) open.error = B.errors.invalid_name;
    if (open.error) return this._renderInstallation();
    if (!this._bvChanged(open)) return this._bvCloseEditor(key);
    if (type === "link") {
      if (!(await this._bvSaveConn(open, length))) return this._renderInstallation();
      this._bvCloseEditor(key, false);
      this._renderInstallation();
      return this._bvFocus(`[data-bve-open="${CSS.escape(key)}"]`);
    }
    const done = await this._bvPutCabinet(cabinet.id, (c) => {
      if (type === "cab") {
        if (edited("name")) c.name = x.name.trim();
        if (edited("note")) c.note = x.note.trim();
        return;
      }
      const target = c.rows.find((r) => r.id === row.id);
      if (type === "row") {
        if (edited("name")) target.name = x.name.trim();
        if (edited("te")) target.te = Number(x.te);
      }
    });
    if (!done) return;
    this._bvCloseEditor(key, false);
    await this._bvReload();
    this._bvFocus(`[data-bve-open="${CSS.escape(key)}"]`);
  },

  async _bvRemove(kind, id) {
    if (!id) return;
    const state = this._in.bus;
    if (kind === "cabinet") state.cabinet = id;
    const result = await this._bvCall({ type: "enocean_eltako/installation/remove", kind, item_id: id });
    if (!result) return;
    if (kind === "cabinet") for (const [key, open] of Object.entries(state.editors)) if (open.cabinet === id) delete state.editors[key];
    Object.assign(state, { drawer: null, history: [], cabinet: "" });
    if (kind === "bus") state.id = "";
    await this._bvReload();
  },

  async _bvMove(id, direction) {
    // arrange: swap with the neighbour, or half a TE at the end of the row; the server checks it
    const state = this._in.bus;
    const v = this._bv();
    state.cabinet = v.rows.get(v.byId.get(id)?.row)?.cab.id ?? "";
    const result = await this._bvCall({ type: "enocean_eltako/installation/move", module_id: id, direction });
    if (!result) return;
    state.hl = id;
    await this._bvReload();
    const tile = this.shadowRoot.querySelector(`#installation [data-bv-move="${CSS.escape(id)}|${direction}"]`);
    tile?.focus();
    setTimeout(() => {
      if (state.hl === id) {
        state.hl = "";
        this.shadowRoot.querySelectorAll("#installation .bvr-tile.hl").forEach((el) => el.classList.remove("hl"));
      }
    }, 1600);
  },

  _bvTakeFeedback(ref) {
    // the suggested feedback ID (FAM14 base ID + address) put into the field; Save writes it, so
    // nothing else typed into the form is lost
    const [, hint] = ref.split("|");
    const field = this.shadowRoot.querySelector("#installation [data-bv-chform] .bv-fbfield");
    if (!field) return;
    field.querySelector("input").value = hint;
    field.querySelector("[data-bv-feedback]").remove();
    const note = field.querySelector(".isub");
    note.innerHTML = `<span class="tag ok">${esc(this._t.inst.busv.feedbackMatches)}</span>`;
    this._in.bus.dirty = true;
    field.querySelector("input").focus();
  },

  _bvTakeAllFeedback() {
    // every empty feedback ID of the device's channels, from the addresses as the form has them
    const module = this._bvReadModule();
    if (!module) return;
    const v = this._bv();
    for (const row of this.shadowRoot.querySelectorAll("#installation [data-bv-form] [data-bvch]")) {
      const input = row.querySelector('[data-bvc-f="feedback_id"]');
      if (input.value.trim() || row.querySelector('[data-bvc-f="link"]').value === "unused") continue;
      const hint = this._bvSuggestFeedback(v, module, { n: Number(row.dataset.bvch) });
      if (!hint) continue;
      input.value = hint;
      this._in.bus.dirty = true;
    }
  },

  async _bvAssign(ref) {
    // a device of Home Assistant that looks like a bus device gets a module of its own (one channel)
    const [entryId, key] = ref.split("|");
    const v = this._bv();
    const found = v.devices.get(`${entryId}|${key}`);
    const bus = v.buses.find((b) => b.access.some((a) => a.entry_id === entryId)) ?? v.bus;
    if (!bus) return;
    const item = { bus: bus.id, type: found?.d.model ?? "", channels: [{ n: 1, entry_id: entryId, device_key: key }] };
    const result = await this._bvCall({ type: "enocean_eltako/installation/set", kind: "module", item });
    if (!result) return;
    Object.assign(this._in.bus, { drawer: { type: "module", id: result.id }, history: [] });
    await this._bvReload();
  },

  // ---- placing by dragging ----------------------------------------------------------------------
  // A device without a place (a chip above the cabinets) or a tile on a rail is dragged onto a
  // rail: with the mouse after a few pixels, by touch after holding it a moment (a swipe still
  // scrolls). Where it would land shows on the rail, a place that is taken or too narrow is
  // refused here already; the server checks it again when it is saved.

  _bvWatchDrag(view) {
    if (view.dataset.drag) return;
    view.dataset.drag = "1";
    view.addEventListener("pointerdown", (e) => this._bvDragStart(e));
    view.addEventListener("contextmenu", (e) => this._bvDrag && e.preventDefault());
  },

  _bvDragStart(e) {
    const src = e.target.closest?.("[data-bv-drag]");
    if (!src || e.button !== 0 || this._bvDrag) return;
    const v = this._bv();
    const m = v.byId.get(src.dataset.bvDrag);
    if (!m) return;
    const drag = { id: m.id, te: this._bvTe(v, m), spacer: m.spacer_before ? 0.5 : 0, label: m.name || m.type || this._t.inst.busv.unknownType, x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY, pointer: e.pointerId, touch: e.pointerType === "touch", src, active: false, target: null, grab: null };
    // a tile keeps the spot where it was taken (in ½ TE from its spacer); a chip is held at its middle
    const rail = src.closest(".bvr-rail");
    const row = rail && v.rows.get(m.row)?.row;
    if (row) drag.grab = ((e.clientX - src.getBoundingClientRect().left) / rail.getBoundingClientRect().width) * Math.round(row.te * 2) + drag.spacer * 2;
    const move = (ev) => this._bvDragMove(ev);
    // once a touch drags, the page must not scroll under it; touch events stay with the element
    // they began on, also when a redraw has taken it out of the page
    const still = (ev) => drag.active && ev.cancelable && ev.preventDefault();
    const lost = () => this._bvDragEnd(false);
    const up = (ev) => ev.pointerId === drag.pointer && this._bvDragEnd(ev.type === "pointerup");
    const key = (ev) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      this._bvDragEnd(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", lost);
    src.addEventListener("touchmove", still, { passive: false });
    drag.off = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", lost);
      src.removeEventListener("touchmove", still);
      clearTimeout(drag.hold);
      cancelAnimationFrame(drag.raf);
    };
    this._bvDrag = drag;
    if (drag.touch) drag.hold = setTimeout(() => this._bvDragActivate(), 350);
  },

  _bvDragMove(e) {
    const drag = this._bvDrag;
    if (!drag || e.pointerId !== drag.pointer) return;
    // the button was let go where the page did not hear it (another window, say): no drop
    if (!drag.touch && e.buttons === 0) return this._bvDragEnd(false);
    [drag.px, drag.py] = [e.clientX, e.clientY];
    if (!drag.active) {
      const far = Math.hypot(drag.px - drag.x, drag.py - drag.y);
      // a touch that moves before it was held is a swipe: the page scrolls
      if (drag.touch) return far > 10 && this._bvDragEnd(false);
      if (far < 6) return;
      this._bvDragActivate();
    }
    e.preventDefault();
    this._bvDragOver();
  },

  _bvDragActivate() {
    const drag = this._bvDrag;
    // the ghost hangs on the panel's part, not on the cabinets: a redraw of them keeps it
    const root = this.shadowRoot.querySelector("#installation");
    if (!drag || drag.active || !root) return;
    drag.active = true;
    drag.root = root;
    drag.ghost = document.createElement("div");
    drag.ghost.className = "bv-ghost";
    root.appendChild(drag.ghost);
    root.classList.add("bv-dragging");
    if (drag.touch) navigator.vibrate?.(15);
    drag.scroller = this._bvScroller(root);
    const tick = () => {
      this._bvDragScroll();
      drag.raf = requestAnimationFrame(tick);
    };
    drag.raf = requestAnimationFrame(tick);
    this._bvDragOver();
  },

  _bvScroller(el) {
    // the box the page scrolls in: the panel's own, else the document
    for (let at = el; at; at = at.parentElement ?? at.getRootNode?.().host) {
      const style = getComputedStyle(at);
      if (/(auto|scroll)/.test(style.overflowY) && at.scrollHeight > at.clientHeight) return at;
    }
    return document.scrollingElement;
  },

  _bvDragScroll() {
    // near the edge of the page (or of a rail wider than the screen) it scrolls on by itself
    const drag = this._bvDrag;
    if (!drag?.active) return;
    const edge = 48;
    const speed = (d) => (d < edge ? Math.min(20, Math.ceil((edge - d) / 3)) : 0);
    const box = drag.scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : drag.scroller.getBoundingClientRect();
    const dy = speed(drag.py - Math.max(box.top, 0)) ? -speed(drag.py - Math.max(box.top, 0)) : speed(Math.min(box.bottom, innerHeight) - drag.py);
    let moved = false;
    if (dy) {
      const before = drag.scroller.scrollTop;
      drag.scroller.scrollTop += dy;
      moved = drag.scroller.scrollTop !== before;
    }
    const wrap = drag.target?.rail.closest(".bvr-wrap");
    if (wrap && wrap.scrollWidth > wrap.clientWidth) {
      const r = wrap.getBoundingClientRect();
      const dx = speed(drag.px - r.left) ? -speed(drag.px - r.left) : speed(r.right - drag.px);
      const before = wrap.scrollLeft;
      if (dx) wrap.scrollLeft += dx;
      moved = moved || wrap.scrollLeft !== before;
    }
    if (moved) this._bvDragOver();
  },

  _bvDropAt(rail, drag) {
    // the place under the pointer, where the device was taken at the pointer: on whole TE, on ½ TE only
    // where that fits and the whole TE does not (behind a spacer, say)
    const v = this._bv();
    const rowId = rail.closest("[data-bv-rail]")?.dataset.bvRail;
    const found = v.rows.get(rowId);
    if (!found) return null;
    const cols = Math.round(found.row.te * 2);
    const width = Math.round((drag.te + drag.spacer) * 2);
    const rect = rail.getBoundingClientRect();
    const at = ((drag.px - rect.left) / rect.width) * cols - (drag.grab ?? width / 2);
    const clamp = (n) => Math.max(0, Math.min(cols - width, n));
    const others = v.data.modules.filter((o) => o.id !== drag.id && o.row === rowId && o.slot != null);
    const check = (first) => {
      const start = 1 + first / 2;
      const end = start + drag.te + drag.spacer;
      if (width > cols) return { first, problem: "row_full" };
      const hit = others.some((o) => start < o.slot + this._bvTe(v, o) && o.slot - (o.spacer_before ? 0.5 : 0) < end);
      return { first, problem: hit ? "overlap" : null };
    };
    // whole TE for the device itself: its spacer sits in the half before
    const lead = Math.round(drag.spacer * 2);
    const whole = check(clamp(2 * Math.round((at + lead) / 2) - lead));
    const half = check(clamp(Math.round(at)));
    const pick = whole.problem && !half.problem ? half : whole;
    const slot = 1 + pick.first / 2 + drag.spacer;
    const m = v.byId.get(drag.id);
    return { rail, row: rowId, slot, cab: found.cab, rowName: found.row.name, col: pick.first + 1, span: Math.min(width, cols), problem: pick.problem, same: m?.row === rowId && m?.slot === slot };
  },

  _bvDragOver() {
    const drag = this._bvDrag;
    if (!drag?.active) return;
    const B = this._t.inst.busv;
    // what is dragged shows faint where it was, also when the cabinets were drawn anew meanwhile
    this.shadowRoot.querySelector(`#installation [data-bv-drag="${CSS.escape(drag.id)}"]`)?.classList.add("bv-dragsrc");
    const rail = this.shadowRoot.elementFromPoint(drag.px, drag.py)?.closest(".bvr-rail");
    const target = rail ? this._bvDropAt(rail, drag) : null;
    drag.target = target;
    this.shadowRoot.querySelectorAll("#installation .bvr-drop").forEach((el) => el.remove());
    if (target) {
      const mark = document.createElement("div");
      mark.className = `bvr-drop${target.problem ? " bad" : ""}`;
      mark.style.gridColumn = `${target.col} / span ${target.span}`;
      target.rail.appendChild(mark);
    }
    const where = target ? `${target.cab.name} · ${target.rowName} · ${B.slot} ${fmtNum(target.slot)}` : B.dropOnRow;
    drag.ghost.className = `bv-ghost${target ? (target.problem ? " bad" : " ok") : ""}`;
    drag.ghost.innerHTML = `${esc(drag.label)}<span>${esc(target?.problem ? B.errors[target.problem] : where)}</span>`;
    drag.ghost.style.transform = `translate(${Math.min(drag.px + 14, innerWidth - drag.ghost.offsetWidth - 8)}px, ${drag.py + 14}px)`;
  },

  async _bvDragEnd(drop) {
    const drag = this._bvDrag;
    if (!drag) return;
    drag.off();
    this._bvDrag = null;
    drag.ghost?.remove();
    drag.root?.classList.remove("bv-dragging");
    this.shadowRoot.querySelectorAll("#installation .bv-dragsrc").forEach((el) => el.classList.remove("bv-dragsrc"));
    this.shadowRoot.querySelectorAll("#installation .bvr-drop").forEach((el) => el.remove());
    if (!drag.active) return;
    // the click that ends a drag does not open the device
    const swallow = (e) => {
      e.stopPropagation();
      e.preventDefault();
    };
    this.shadowRoot.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => this.shadowRoot.removeEventListener("click", swallow, { capture: true }), 0);
    const target = drag.target;
    if (!drop || !target || target.same) return;
    const state = this._in.bus;
    state.cabinet = target.cab.id;
    if (target.problem) {
      state.error = this._t.inst.busv.errors[target.problem];
      this._renderInstallation();
      return;
    }
    const m = this._bv().byId.get(drag.id);
    if (!m) return;
    const result = await this._bvCall({ type: "enocean_eltako/installation/set", kind: "module", item: { ...m, row: target.row, slot: target.slot } });
    if (!result) return;
    state.hl = drag.id;
    await this._bvReload();
    setTimeout(() => {
      if (state.hl === drag.id) {
        state.hl = "";
        this.shadowRoot.querySelectorAll("#installation .bvr-tile.hl").forEach((el) => el.classList.remove("hl"));
      }
    }, 1600);
  },
};
