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
  .settings { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 20px; align-items: start; }
  .panel:not([data-view="settings"]) .settings { display: none; }
  .settabs { display: flex; flex-direction: column; gap: 2px; }
  .sethead { display: block; margin: 10px 8px 2px; font-size: calc(12px * var(--fs)); color: var(--muted); }
  .setside > .settabs > .sethead:first-child { margin-top: 0; }
  .settabs button, .settings .intout { display: flex; align-items: center; gap: 8px; min-height: 40px; box-sizing: border-box; padding: 6px 16px; border-radius: 10px; text-align: left; font-size: calc(15px * var(--fs)); color: var(--muted); text-decoration: none; white-space: nowrap; }
  .settabs button:hover, .intout:hover { color: var(--text); background: var(--accent-soft); }
  .settabs button[aria-selected="true"] { color: var(--accent-hover); background: var(--accent-soft); font-weight: 500; }
  .intout svg { width: 16px; height: 16px; }
  .setchips { display: inline-flex; flex-wrap: wrap; max-width: 100%; gap: 2px; margin-bottom: 8px; padding: 3px; border-radius: 10px; background: var(--neutral-soft); }
  .setmeta { margin: 0 4px 8px; font-size: calc(13px * var(--fs)); color: var(--muted); }
  .setgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr)); gap: 12px; align-items: start; margin-bottom: 12px; }
  .setgrid .setbox { margin: 0; }
  .setbox { margin-bottom: 12px; padding: 8px 0; background: var(--surface); border: 1px solid var(--line); border-radius: 16px; }
  .setbox h3 { margin: 0; padding: 8px 16px 4px; font-size: calc(14px * var(--fs)); font-weight: 500; color: var(--muted); }
  .setrow { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; min-height: 44px; padding: 8px 16px; }
  .setrow + .setrow { border-top: 1px solid var(--line-2); }
  .setname { flex: 1 1 220px; min-width: 0; }
  .setname b { display: block; font-weight: 500; }
  .setrow small, .setlink small { display: block; font-size: calc(12px * var(--fs)); color: var(--muted); }
  .setrow input[type="number"] { width: 90px; min-height: 36px; box-sizing: border-box; text-align: right; padding: 6px 8px; font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--input-line); border-radius: 8px; }
  .setrow input[aria-invalid="true"] { border-color: var(--bad); }
  .seg { display: inline-flex; flex-wrap: wrap; max-width: 100%; border: 1px solid var(--input-line); border-radius: 18px; overflow: hidden; }
  .settings .seg button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: 1 0 auto; min-height: 36px; padding: 0 12px; font-size: calc(13px * var(--fs)); }
  .settings .seg button[aria-checked="true"] { color: var(--accent-hover); background: var(--accent-soft); font-weight: 500; }
  .setnum { display: flex; align-items: center; gap: 8px; }
  .setunit { min-width: 40px; color: var(--muted); }
  /* the choices of this page: a track with the chosen one raised */
  .settings .seg { display: flex; flex: 0 1 300px; gap: 2px; padding: 3px; border: 0; border-radius: 10px; background: var(--neutral-soft); }
  .settings .seg button, .settings .setchips button.chip { min-height: 32px; padding: 0 10px; border: 0; border-radius: 7px; background: none; color: var(--muted); }
  .settings .seg button { flex: 1 1 auto; }
  .settings .seg button[aria-checked="true"], .settings .setchips button.chip[aria-pressed="true"] { background: var(--surface); color: var(--text); box-shadow: 0 1px 3px var(--shadow-c); font-weight: 500; }
  :host([dark]) .settings .seg button[aria-checked="true"], :host([dark]) .settings .setchips button.chip[aria-pressed="true"] { background: var(--input-line); }
  .seg .dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
  .switch { position: relative; flex: none; width: 38px; height: 22px; border-radius: 11px; background: var(--input-line); }
  .switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgb(0 0 0 / 30%); transition: left .15s; }
  .switch[aria-checked="true"] { background: var(--accent); }
  .switch[aria-checked="true"]::after { left: 18px; }
  .settings .setlink { display: flex; align-items: center; gap: 12px; box-sizing: border-box; min-height: 44px; margin: 0 16px; padding: 4px 0; text-align: left; color: inherit; text-decoration: none; }
  .settings .setlink + .setlink:not(.supbtn) { border-top: 1px solid var(--line); }
  .settings button.setlink { width: calc(100% - 32px); border-top: 1px solid var(--line); }
  .helpnote { display: block; padding: 0 16px 6px; font-size: calc(13px * var(--fs)); color: var(--muted); }
  .supbtns { display: flex; flex-direction: column; gap: 10px; padding: 4px 16px 8px; }
  .settings .supbtns .supbtn { margin: 0; padding: 4px 16px; gap: 8px; border: 1px solid var(--input-line); border-radius: 10px; white-space: nowrap; }
  .setlink:hover, .setlink:focus-visible { background: var(--accent-soft); }
  .setlink .lineico { flex: none; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .setsave { padding: 0; }
  .settings .chip.primary[aria-disabled="true"], .settings .chip.primary[aria-disabled="true"]:hover { background: var(--neutral-soft); border-color: transparent; color: var(--muted); cursor: default; }
  .setfoot small { flex: 1 1 200px; }
  .setstatus { display: block; padding: 0 16px; font-size: calc(13px * var(--fs)); color: var(--ok); }
  .setstatus:not(:empty) { padding-block: 4px; }
  .setstatus.bad { color: var(--bad); }
  .abouthead { display: flex; align-items: center; gap: 16px; padding: 16px; }
  .abouttile { display: grid; place-items: center; flex: none; width: 52px; height: 52px; border-radius: 14px; background: var(--accent-soft); color: var(--accent); }
  .abouttile svg { width: 30px; height: 30px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .abouthead a { color: inherit; }
  .abouthead h2 { margin: 0; font-size: calc(18px * var(--fs)); font-weight: 500; }
  .abouthead p { margin: 4px 0 0; color: var(--muted); }
  .aboutgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-bottom: 12px; }
  .aboutgrid .setbox { margin: 0; }
  .aboutgrid p { margin: 0; padding: 0 16px 6px; color: var(--muted); }
  @media (max-width: 760px) {
    .settings { grid-template-columns: minmax(0, 1fr); gap: 12px; }
    .setside { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    .settabs { display: contents; }
    .setside .sethead { display: none; }
    .settabs button, .settings .intout { min-height: 44px; padding-inline: 12px; }
    .settings .intout { margin-left: auto; }
  }
  @media (prefers-reduced-motion: reduce) { .switch::after { transition: none; } }
`;

const row = (label, control) => `<div class="setrow"><span>${esc(label)}</span>${control}</div>`;
const field = (id, name, hint, control) => `<div class="setrow"><span class="setname"><b id="${id}">${esc(name)}</b><small id="${id}Hint">${esc(hint)}</small></span>${control}</div>`;
const described = (id) => `aria-labelledby="${id}" aria-describedby="${id}Hint"`;
const box = (head, body) => `<div class="setbox"><h3>${esc(head)}</h3>${body}</div>`;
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
    return `<div class="setgrid">${box(look.title, appearance)}${box(t.view, view)}</div>`;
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
      return fields ? box(t.sections[name], fields) : "";
    }).join("");
    const kind = [
      "mode" in s ? t.bus : t.radio,
      "proxy_replay" in s ? "TCP" : t.serial,
      ..."repeater" in s ? ["ESP3"] : [],
    ].join(" · ");
    // with several gateways the chosen chip names it
    const meta = this._gateways.length > 1 ? kind : `${gw.title} · ${kind}`;
    const save = `<div class="setbox setsave"><div class="setrow"><small>${esc(t.reconnects)}</small><button type="submit" class="chip primary" aria-disabled="true">${esc(t.save)}</button></div><span class="setstatus" id="setStatus" role="status"></span></div>`;
    return `${chips}<p class="setmeta">${esc(meta)}</p><form data-set-form="${esc(gw.entry_id)}" novalidate><div class="setgrid">${boxes}</div>${save}</form>`;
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
