// The settings view of the panel, opened by the gear in the header. A sidebar with three pages: General
// (appearance, reset of the view), Gateways (the options of one gateway, saved together) and About
// (version, help, support), and below them the link to the integration. Its methods are added to the
// panel class (this = the panel).

const VERSION = new URL(import.meta.url).search;
const { ICON, esc, svg } = await import(`./shared.js${VERSION}`);
const { MODES, SCHEMES, SIZES, tokens } = await import(`./theme.js${VERSION}`);

export const SETTINGS_TABS = ["general", "gateways", "about"];
// the headings of the sidebar and the pages below each
const SIDEBAR = [["settings", ["general", "gateways"]], ["app", ["about"]]];

const SUPPORT = [
  ["https://buymeacoffee.com/bertel2020", "Buy Me a Coffee", "coffee"],
  ["https://ko-fi.com/bertel2020", "Ko-fi", "heart"],
  ["https://paypal.me/RobertoMartins", "PayPal", "paypal"],
];

// outline icons of the About page (24x24, stroked)
const LINE = {
  look: "M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2s0-2.5 1.5-2.5h2.5c2 0 3.500-1 3.500-3.500C21 7 17 3 12 3zM7.5 11h.01M10 7.500h.01M14.500 7.500h.01",
  view: "M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5",
  reception: "M12 12v8M8.5 8.5a5 5 0 0 1 7 0M5.5 5.5a9 9 0 0 1 13 0M12 12h.01",
  sending: "M21 3 3 10.500l7 3 3 7zM10 13.500 21 3",
  bus: "M3 8h18M7 8v5M12 8v5M17 8v5M5 13h4v5H5zM10 13h4v5h-4zM15 13h4v5h-4z",
  naming: "M4 4h7l9 9-7 7-9-9zM8 8h.01",
  mark: "M5 5v14M5 5h7M5 12h5M5 19h7M15 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14",
  guide: "M12 6c-2-1.5-5-2-8-1v13c3-1 6-.5 8 1 2-1.5 5-2 8-1V5c-3-1-6-.5-8 1zM12 6v13",
  news: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  bug: "M8 10a4 4 0 0 1 8 0v4a4 4 0 0 1-8 0zM9.5 7 8 4.5M14.5 7 16 4.5M8 12H3.5M20.5 12H16M8.5 16 5 19M15.5 16 19 19M12 12v6",
  star: "m12 4 2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.8-5 2.8 1.1-5.5L4 9.7 9.6 9z",
  coffee: "M5 10h11v5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM16 11h1.5a2.5 2.5 0 0 1 0 5H16M8 4v3M11 4v3M14 4v3",
  heart: "M12 19.5C7 16 4 13 4 9.5A4 4 0 0 1 12 8a4 4 0 0 1 8 1.5c0 3.5-3 6.5-8 10z",
  paypal: "M7 20 9.5 4H14a4.5 4.5 0 0 1 0 9h-4M9 17h2.5a4.5 4.5 0 0 0 4.5-4",
};
const line = (name) => `<svg class="lineico" viewBox="0 0 24 24" aria-hidden="true"><path d="${LINE[name]}"/></svg>`;

// everything the panel keeps in the browser is in one of these two lists (CI checks it):
// what "Reset view" clears ...
export const VIEW_KEYS = [
  "enocean_eltako_monitor", // the view shown, page size, sort order, filters
  "enocean_eltako_dev_group",
  "enocean_eltako_cabinets_hidden",
  "enocean_eltako_cabinets_state",
  "enocean_eltako_bus_list",
  "enocean_eltako_bus_columns",
  "enocean_eltako_installation_columns",
  "enocean_eltako_installation_fields",
  "enocean_eltako_installation_group",
  "enocean_eltako_installation_pool_closed",
];
// ... and what it leaves: the appearance, and what was chosen for a takeover that is under way
export const KEPT_KEYS = ["enocean_eltako_look", "enocean_eltako_takeover_carry"];

// the limits of the options flow (config_flow.py), checked again by the server
const NUMBERS = { forget_unknown_days: [0, 3650], message_delay: [0, 1000] };
const MODE_VALUES = ["always", "on_demand"];
const REPEATER_VALUES = ["unchanged", "off", "1", "2"];
const RELOAD_AFTER = 3000; // ms until the reloaded gateway is asked for its state again

export const SETTINGS_STYLE = `
  .panel[data-view="settings"] { background: none; border: 0; box-shadow: none; overflow: visible; }
  .panel[data-view="settings"] > .bar { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); }
  .panel[data-view="settings"] > .bar #refresh { display: none; }
  .panel:not([data-view="settings"]) .settings { display: none; }
  .settings { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 16px 24px; align-items: start; padding: 12px 12px 0; }
  .panel:not([data-view="settings"]) .settings { display: none; }
  .settitle { grid-column: 1 / -1; margin: 0; font-size: calc(24px * var(--fs)); font-weight: 500; }
  .settabs { display: flex; flex-direction: column; gap: 2px; }
  .sethead { display: block; margin: 0; padding: 4px 12px; font-size: calc(12px * var(--fs)); font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--text); }
  .settabs > .sethead:not(:first-child), .setside > .sethead { margin-top: 12px; padding-top: 16px; border-top: 1px solid var(--line); }
  .settabs button, .settings .intout { display: flex; align-items: center; gap: 8px; min-height: 40px; box-sizing: border-box; padding: 6px 12px; border-radius: 10px; text-align: left; font-size: calc(14px * var(--fs)); color: var(--text); text-decoration: none; white-space: nowrap; }
  .settabs button:hover, .intout:hover { background: var(--line); }
  .settabs button[aria-selected="true"] { color: var(--on-accent); background: var(--accent); font-weight: 500; }
  .intout svg { width: 16px; height: 16px; }
  #setPane { display: flex; flex-direction: column; gap: 20px; min-width: 0; }
  #setPane form { display: flex; flex-direction: column; gap: 20px; }
  .panehead h3 { margin: 0; font-size: calc(20px * var(--fs)); font-weight: 500; }
  .panehead p { margin: 4px 0 0; font-size: calc(13px * var(--fs)); color: var(--muted); }
  .setchips { display: inline-flex; flex-wrap: wrap; align-self: flex-start; max-width: 100%; }
  .setbox { display: flex; flex-direction: column; padding: 20px; background: var(--surface); border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow); }
  .setbox h3 { margin: 0; font-size: calc(16px * var(--fs)); font-weight: 500; }
  .setbox > h3 { padding-bottom: 8px; }
  .chead { display: flex; align-items: center; gap: 12px; padding-bottom: 12px; margin-bottom: 4px; border-bottom: 1px solid var(--line); }
  .chead > i { display: grid; place-items: center; flex: none; width: 38px; height: 38px; border-radius: 11px; background: var(--accent-soft); color: var(--accent); }
  .lineico { flex: none; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .setrow { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 24px; min-height: 44px; padding: 10px 0; }
  .setrow + .setrow { border-top: 1px solid var(--line-2); }
  .setname { flex: 1 1 220px; min-width: 0; }
  .setname b { display: block; font-weight: 500; }
  .setrow small, .setlink small { display: block; font-size: calc(12px * var(--fs)); color: var(--muted); }
  .setrow input[type="number"] { width: 90px; min-height: 36px; box-sizing: border-box; text-align: right; padding: 6px 8px; font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--input-line); border-radius: 8px; }
  .setrow input[aria-invalid="true"] { border-color: var(--bad); }
  .setnum { display: flex; align-items: center; gap: 8px; }
  .setunit { min-width: 40px; color: var(--muted); }
  /* the choices of this page: equal segments, the chosen one filled with the accent */
  .seg, .setchips { gap: 1px; background: var(--input-line); border: 1px solid var(--input-line); border-radius: var(--control-radius); overflow: hidden; }
  .seg { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); flex: 0 1 calc(480px * var(--fs)); }
  .settings .seg button, .settings .setchips button.chip { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 38px; padding: 0 14px; border: 0; border-radius: 0; background: var(--surface); color: var(--text); font-size: calc(13px * var(--fs)); font-weight: 500; }
  .settings .seg button[aria-checked="true"], .settings .setchips button.chip[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); }
  .settings .seg button:focus-visible, .settings .setchips button.chip:focus-visible { outline-offset: -3px; }
  .settings .seg button[aria-checked="true"]:focus-visible, .settings .setchips button.chip[aria-pressed="true"]:focus-visible { outline-color: var(--on-accent); }
  .seg .dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
  .seg button[aria-checked="true"] .dot { box-shadow: 0 0 0 2px var(--on-accent); }
  .switch { position: relative; flex: none; width: 38px; height: 22px; border-radius: 11px; background: var(--input-line); }
  .switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgb(0 0 0 / 30%); transition: left .15s; }
  .switch[aria-checked="true"] { background: var(--accent); }
  .switch[aria-checked="true"]::after { left: 18px; }
  .settings .setlink { display: flex; align-items: center; gap: 10px; box-sizing: border-box; min-height: 44px; margin: 0; padding: 4px 0; text-align: left; color: inherit; text-decoration: none; }
  .settings .setlink + .setlink:not(.supbtn) { border-top: 1px solid var(--line-2); }
  .settings button.setlink { width: 100%; border-top: 1px solid var(--line-2); }
  .settings .setlink:hover { color: var(--accent-hover); }
  .helpnote { display: block; padding-top: 6px; font-size: calc(13px * var(--fs)); color: var(--muted); }
  .supbtns { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding-top: 12px; }
  .settings .supbtns .supbtn { justify-content: center; min-width: 176px; padding: 4px 16px; gap: 8px; border: 1px solid var(--input-line); border-radius: var(--control-radius); font-weight: 500; white-space: nowrap; }
  .setfoot small { flex: 1 1 200px; }
  .setsave .setrow { padding: 0; }
  .settings .chip.primary[aria-disabled="true"], .settings .chip.primary[aria-disabled="true"]:hover { background: var(--neutral-soft); border-color: transparent; color: var(--muted); cursor: default; }
  .setsave { padding-block: 12px; }
  .setstatus { display: block; font-size: calc(13px * var(--fs)); color: var(--ok); }
  .setstatus:not(:empty) { padding-block: 4px; }
  .setstatus.bad { color: var(--bad); }
  .abouthead { flex-direction: row; flex-wrap: wrap; align-items: center; gap: 16px; }
  .abouttile { display: grid; place-items: center; flex: none; width: 52px; height: 52px; border-radius: 14px; background: var(--accent-soft); color: var(--accent); }
  .abouttile svg { width: 30px; height: 30px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .abouthead a { color: inherit; }
  .abouthead h2 { margin: 0; font-size: calc(18px * var(--fs)); font-weight: 500; }
  .abouthead p { margin: 4px 0 0; color: var(--muted); }
  .aboutgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr)); gap: 20px; }
  .aboutgrid p { margin: 0; color: var(--muted); }
  @media (max-width: 760px) {
    .settings { grid-template-columns: minmax(0, 1fr); gap: 12px; }
    .setside { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    .settabs { display: contents; }
    .setside .sethead { display: none; }
    .settings { padding: 8px 0 0; }
    .settabs button, .settings .intout { min-height: 44px; padding-inline: 12px; }
    .settings .intout { margin-left: auto; }
  }
  @media (prefers-reduced-motion: reduce) { .switch::after { transition: none; } }
`;

const row = (label, control) => `<div class="setrow"><span>${esc(label)}</span>${control}</div>`;
const field = (id, name, hint, control) => `<div class="setrow"><span class="setname"><b id="${id}">${esc(name)}</b><small id="${id}Hint">${esc(hint)}</small></span>${control}</div>`;
const described = (id) => `aria-labelledby="${id}" aria-describedby="${id}Hint"`;
// a card; with an icon its head is the one with the tile and the line below
const box = (head, body, icon = "") => `<div class="setbox">${icon ? `<div class="chead"><i>${line(icon)}</i><h3>${esc(head)}</h3></div>` : `<h3>${esc(head)}</h3>`}${body}</div>`;
const paneHead = (title, note) => `<div class="panehead"><h3>${esc(title)}</h3><p>${esc(note)}</p></div>`;
// a segmented choice: one of the buttons is checked, the arrow keys move the choice
const seg = (attrs, choices, chosen, data) => `<span class="seg" role="radiogroup" ${attrs}>${choices
  .map(([value, text, extra = ""]) => `<button type="button" role="radio" aria-checked="${chosen === value}" tabindex="${chosen === value ? 0 : -1}" ${data} data-value="${esc(value)}">${extra}${esc(text)}</button>`)
  .join("")}</span>`;

const external = (href, text, icon, look = "") => `<a class="setlink ${look}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${line(icon)}<span>${esc(text)}</span></a>`;

// what a switch or a segmented choice of the gateway's form says; a number field is read as typed
const formValue = (control) => {
  if (control.getAttribute("role") === "switch") return control.getAttribute("aria-checked") === "true";
  if (control.getAttribute("role") === "radiogroup") return control.querySelector('[aria-checked="true"]')?.dataset.value;
  return control.value;
};

export const settingsState = () => ({ tab: "general", gateway: "", about: null });

export const settingsView = {
  _renderSettings() {
    const tabs = this.shadowRoot.getElementById("setTabs");
    if (!tabs) return;
    const t = this._t.settings;
    const state = this._cfg;
    const tab = (name) => `<button role="tab" id="setTab-${name}" data-set-tab="${name}" aria-controls="setPane" aria-selected="${state.tab === name}" tabindex="${state.tab === name ? 0 : -1}">${esc(t.tabs[name])}</button>`;
    this._replace(tabs, SIDEBAR.map(([group, names]) => `<span class="sethead" role="presentation">${esc(t.groups[group])}</span>${names.map(tab).join("")}`).join(""));
    const pane = this.shadowRoot.getElementById("setPane");
    pane.setAttribute("aria-labelledby", `setTab-${state.tab}`);
    const html = { general: () => this._setGeneralHtml(), gateways: () => this._setGatewaysHtml(), about: () => this._setAboutHtml() }[state.tab]();
    this._replace(pane, html);
    this._markDirty();
  },

  _setGeneralHtml() {
    const t = this._t.settings;
    const look = this._t.look;
    const dark = this.hasAttribute("dark");
    const choice = (kind, choices) => row(look[kind], seg(`aria-label="${esc(look[kind])}"`, choices, this._look[kind], `data-look="${kind}"`));
    const dot = (name) => `<i class="dot" style="background:${tokens({ ...this._look, scheme: name }, dark)["--accent"]}"></i>`;
    const appearance = choice("scheme", Object.keys(SCHEMES).map((name) => [name, look.schemes[name], dot(name)])) +
      choice("mode", MODES.map((name) => [name, look.modes[name]])) +
      choice("size", Object.keys(SIZES).map((name) => [name, look.sizes[name]]));
    const view = field("setReset", t.reset, t.resetHint, `<button type="button" class="chip" data-set-reset aria-describedby="setResetHint">${esc(t.resetAction)}</button>`) +
      `<span class="setstatus" id="setResetStatus" role="status"></span>`;
    return `${paneHead(t.tabs.general, t.lookNote)}${box(look.title, appearance, "look")}${box(t.view, view, "view")}`;
  },

  _setAboutHtml() {
    const t = this._t.settings;
    const about = this._cfg.about;
    const loaded = this._gateways.filter((g) => g.loaded);
    const facts = [
      about?.version ? `${t.version} ${about.version}` : "",
      t.gatewayCount(this._gateways.length),
      loaded.length ? t.deviceCount(loaded.reduce((n, g) => n + (g.devices ?? 0), 0)) : "",
    ].filter(Boolean).join(" · ");
    // the repository and the issue tracker are the manifest's
    const repo = about?.documentation;
    const source = repo ? ` · <a href="${esc(repo)}" target="_blank" rel="noopener noreferrer">${esc(t.source)}</a>` : "";
    // the diagnostics of each running gateway, as Home Assistant offers them on the integration's page
    const diagnostics = loaded
      .map((g) => `<button type="button" class="setlink" data-set-diag="${esc(g.entry_id)}">${line("download")}<span>${esc(loaded.length > 1 ? `${t.diagnostics} · ${g.title}` : t.diagnostics)}</span></button>`)
      .join("");
    const help = repo
      ? external(`${repo}/blob/main/${t.guideFile}`, t.guide, "guide") + external(`${repo}/blob/main/${t.newsFile}`, t.news, "news") + (about.issue_tracker ? external(about.issue_tracker, t.report, "bug") : "")
      : "";
    const extra = diagnostics ? `${diagnostics}<small class="helpnote">${esc(t.diagnosticsHint)}</small><span class="setstatus" id="setDiagStatus" role="status"></span>` : "";
    const support = `<p>${esc(t.hobby)}</p><div class="supbtns">${repo ? external(repo, t.star, "star", "supbtn") : ""}${SUPPORT.map(([href, text, icon]) => external(href, text, icon, "supbtn")).join("")}</div>`;
    return `<div class="setbox abouthead"><span class="abouttile"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${LINE.mark}"/></svg></span><div><h2>EnOcean Eltako</h2><p id="setFacts">${esc(facts)}${source}</p></div></div><div class="aboutgrid">${box(t.help, help + extra)}${box(t.support, support)}</div>`;
  },

  _setGatewaysHtml() {
    const t = this._t.settings;
    if (!this._gateways.length) return `<div class="setbox">${this._noGateway()}</div>`;
    const state = this._cfg;
    const gw = this._gateways.find((g) => g.entry_id === state.gateway) || this._gateways.find((g) => g.entry_id === this._filter.gateway) || this._gateways[0];
    state.gateway = gw.entry_id;
    const s = gw.settings ?? {};
    const chips = this._gateways.length > 1
      ? `<div class="setchips" role="group" aria-label="${esc(t.tabs.gateways)}">${this._gateways.map((g) => `<button type="button" class="chip" data-set-gw="${esc(g.entry_id)}" aria-pressed="${g === gw}">${esc(g.title)}</button>`).join("")}</div>`
      : "";
    const toggle = (key, id) => `<button type="button" class="switch" role="switch" aria-checked="${!!s[key]}" data-set="${key}" ${described(id)}></button>`;
    const number = (key, id, unit) => `<span class="setnum"><input type="number" inputmode="numeric" min="${NUMBERS[key][0]}" max="${NUMBERS[key][1]}" step="1" value="${esc(s[key])}" data-set="${key}" ${described(id)}><span class="setunit">${esc(unit)}</span></span>`;
    const pick = (key, id, values, labels) => seg(`data-set="${key}" ${described(id)}`, values.map((v) => [v, labels[v]]), s[key], "");
    const sections = [
      ["reception", [
        ["discovery", () => field("setDiscovery", t.discovery, t.discoveryHint, toggle("discovery", "setDiscovery"))],
        ["forget_unknown_days", () => field("setForget", t.forget, t.forgetHint, number("forget_unknown_days", "setForget", t.days))],
        ["proxy_replay", () => field("setReplay", t.replay, t.replayHint, toggle("proxy_replay", "setReplay"))],
      ]],
      ["sending", [
        ["message_delay", () => field("setDelay", t.delay, t.delayHint, number("message_delay", "setDelay", "ms"))],
        ["repeater", () => field("setRepeater", t.repeater, t.repeaterHint, pick("repeater", "setRepeater", REPEATER_VALUES, t.repeaters))],
      ]],
      ["bus", [["mode", () => field("setMode", t.mode, t.modeHint, pick("mode", "setMode", MODE_VALUES, t.modes))]]],
      ["naming", [["entity_prefix", () => field("setPrefix", t.prefix, t.prefixHint, toggle("entity_prefix", "setPrefix"))]]],
    ];
    // which settings this gateway has is the server's to say: the same as in the options flow
    const boxes = sections.map(([name, shown]) => {
      const fields = shown.filter(([key]) => key in s).map(([, html]) => html()).join("");
      return fields ? box(t.sections[name], fields, name) : "";
    }).join("");
    const kind = [
      "mode" in s ? t.bus : t.radio,
      "proxy_replay" in s ? "TCP" : t.serial,
      ..."repeater" in s ? ["ESP3"] : [],
    ].join(" · ");
    // with several gateways the chosen chip names it
    const meta = this._gateways.length > 1 ? kind : `${gw.title} · ${kind}`;
    const save = `<div class="setbox setsave"><div class="setrow"><small>${esc(t.reconnects)}</small><button type="submit" class="chip primary" aria-disabled="true">${esc(t.save)}</button></div><span class="setstatus" id="setStatus" role="status"></span></div>`;
    return `${paneHead(t.tabs.gateways, meta)}${chips}<form data-set-form="${esc(gw.entry_id)}" novalidate>${boxes}${save}</form>`;
  },

  // Save is grey while the form says what the gateway already has
  _markDirty() {
    const form = this.shadowRoot.querySelector("#setPane form[data-set-form]");
    const gw = form && this._gateways.find((g) => g.entry_id === form.dataset.setForm);
    if (!gw) return;
    const changed = [...form.querySelectorAll("[data-set]")].some((control) => {
      const value = formValue(control);
      const key = control.dataset.set;
      return control.matches("input") ? control.value.trim() !== String(gw.settings[key]) : value !== gw.settings[key];
    });
    form.querySelector('button[type="submit"]').setAttribute("aria-disabled", String(!changed));
  },

  _setStatus(text, bad = false, id = "setStatus") {
    const status = this.shadowRoot.getElementById(id);
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("bad", bad);
  },

  async _downloadDiagnostics(entryId) {
    try {
      // the download is a plain link: Home Assistant signs its address for it
      const { path } = await this._hass.callWS({ type: "auth/sign_path", path: `/api/diagnostics/config_entry/${entryId}` });
      const link = document.createElement("a");
      link.href = path;
      link.download = "";
      this.shadowRoot.append(link);
      link.click();
      link.remove();
    } catch (err) {
      this._setStatus(this._t.settings.diagnosticsFailed, true, "setDiagStatus");
    }
  },

  async _loadAbout() {
    if (this._cfg.about) return;
    try {
      this._cfg.about = await this._hass.callWS({ type: "enocean_eltako/about" });
    } catch (err) {
      return; // the next opening of the view asks again
    }
    if (this._view === "settings") this._renderSettings();
  },

  _openSettingsTab(tab) {
    this._cfg.tab = tab;
    this._renderSettings();
    this._syncUrl();
  },

  _settingsClick(e) {
    const find = (selector) => this.shadowRoot.querySelector(selector);
    const tab = e.target.closest("[data-set-tab]");
    if (tab) {
      this._openSettingsTab(tab.dataset.setTab);
      return;
    }
    const chip = e.target.closest("[data-set-gw]");
    if (chip) {
      this._cfg.gateway = chip.dataset.setGw;
      this._renderSettings();
      find(`[data-set-gw="${chip.dataset.setGw}"]`)?.focus({ preventScroll: true });
      return;
    }
    const radio = e.target.closest('[role="radio"]');
    if (radio?.dataset.look) {
      const { look, value } = radio.dataset;
      this._setLook({ [look]: value }); // applied at once
      find(`[data-look="${look}"][data-value="${value}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (radio) {
      // a choice of the gateway's form: kept until saved
      for (const other of radio.parentElement.children) {
        other.setAttribute("aria-checked", String(other === radio));
        other.tabIndex = other === radio ? 0 : -1;
      }
      this._markDirty();
      this._setStatus("");
      return;
    }
    const toggle = e.target.closest('[role="switch"]');
    if (toggle) {
      toggle.setAttribute("aria-checked", String(toggle.getAttribute("aria-checked") !== "true"));
      this._markDirty();
      this._setStatus("");
      return;
    }
    const diag = e.target.closest("[data-set-diag]");
    if (diag) {
      this._downloadDiagnostics(diag.dataset.setDiag);
      return;
    }
    if (e.target.closest("[data-set-reset]")) {
      this._resetView();
      this._setStatus(this._t.settings.resetDone, false, "setResetStatus");
    }
  },

  _settingsKey(e) {
    // arrow keys within the sidebar and within a segmented choice
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const item = e.target.closest?.('[role="tab"], [role="radio"]');
    if (!step || !item) return;
    e.preventDefault();
    const items = [...item.parentElement.querySelectorAll(`[role="${item.getAttribute("role")}"]`)]; // not the headings
    const next = items[(items.indexOf(item) + step + items.length) % items.length];
    next.focus();
    next.click();
  },

  async _saveSettings(form) {
    const t = this._t.settings;
    const gw = this._gateways.find((g) => g.entry_id === form.dataset.setForm);
    if (!gw) return;
    const values = {};
    for (const control of form.querySelectorAll("[data-set]")) {
      const key = control.dataset.set;
      if (control.getAttribute("role")) {
        const value = formValue(control);
        if (value !== undefined) values[key] = value;
      } else {
        const [min, max] = NUMBERS[key];
        const value = control.value.trim() === "" ? NaN : Number(control.value);
        const valid = Number.isInteger(value) && value >= min && value <= max;
        control.setAttribute("aria-invalid", String(!valid));
        if (!valid) {
          this._setStatus(t.invalid(min, max), true);
          control.focus();
          return;
        }
        values[key] = value;
      }
    }
    if (Object.entries(values).every(([key, value]) => gw.settings[key] === value)) {
      this._setStatus(t.unchanged);
      return;
    }
    try {
      await this._hass.callWS({ type: "enocean_eltako/gateway_settings", entry_id: gw.entry_id, settings: values });
    } catch (err) {
      this._setStatus(t.failed, true);
      return;
    }
    gw.settings = { ...gw.settings, ...values };
    this._renderSettings();
    this.shadowRoot.querySelector('#setPane button[type="submit"]')?.focus({ preventScroll: true });
    this._setStatus(t.saved);
    setTimeout(() => this.isConnected && this._refreshStatus(), RELOAD_AFTER); // the gateway reloads
  },
};
