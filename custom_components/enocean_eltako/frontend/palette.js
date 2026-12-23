// "Search and commands": the dialog behind the magnifier in the header and Ctrl/Cmd+K. It finds
// devices, pages and actions and only opens views and forms: it never sends a telegram and never
// starts a read of the bus. The pure part (scoring, groups, moving through them) is exported for
// scripts/check_panel.mjs; the methods are added to the panel class (this = the panel).

const VERSION = new URL(import.meta.url).search;
const { ICON, esc, svg } = await import(`./shared.js${VERSION}`);
const { TEXT } = await import(`./texts.js${VERSION}`);

export const LIMIT = 6; // hits per group
const GROUPS = ["devices", "pages", "actions"];
const CATEGORY_ICONS = { lighting: "bulb", covers: "slats", climate: "thermometer", buttons: "button", sensors: "thermometer", meters: "flash", virtual: "cloud" };

// ---- the rules of the search --------------------------------------------------------------------

export const norm = (text) => String(text ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const compact = (text) => text.replace(/[\s:.\-›/]/g, "");

function tokenScore(token, raw) {
  const text = norm(raw);
  if (!text) return 0;
  if (text === token) return 100;
  // a short number counts as a whole number only: "1" finds address 1, not 11
  if (/^\d{1,3}$/.test(token)) return new RegExp(`(^|\\D)${token}(\\D|$)`).test(text) ? 40 : 0;
  if (text.startsWith(token)) return 60;
  const at = text.indexOf(token);
  if (at < 0) return 0;
  return /[\s›.:\-/(„"“]/.test(text[at - 1]) ? 40 : 20;
}

// IDs from three characters on, with or without separators: "0022 8b", "00-22-8B", "00228b"
function idScore(token, id) {
  const bare = compact(token);
  if (bare.length < 3 || !/^[0-9a-f]+$/.test(bare)) return 0;
  const text = compact(norm(id));
  return text === bare ? 100 : text.includes(bare) ? 30 : 0;
}

/** The ID of the entry that the whole query is a part of, to show why it was found. */
export function hitId(query, ids = []) {
  const q = norm(query).trim();
  return ids.find((id) => idScore(q, id)) ?? "";
}

/** How well an entry answers the query; null when one of its words is not found. */
export function score(query, entry) {
  const q = norm(query).trim();
  const whole = Math.max(0, ...(entry.ids ?? []).map((id) => idScore(q, id)));
  // parked senders are found by their ID only
  if (entry.onlyId) return whole || null;
  let total = 0;
  for (const token of q.split(/\s+/).filter(Boolean)) {
    // a plain number is a bus address first
    const address = (entry.addrs ?? []).some((a) => String(a) === token) ? 1000 : 0;
    const best = Math.max(address, 3 * tokenScore(token, entry.name ?? entry.label), ...(entry.keywords ?? []).map((k) => tokenScore(token, k)), ...(entry.ids ?? []).map((id) => idScore(token, id)));
    // an ID typed in blocks ("0022 8b") is found as a whole
    if (!best) return whole || null;
    total += best;
  }
  return total;
}

const wantsTeach = (query) => norm(query).split(/\s+/).some((w) => w.length >= 3 && ["einlernen", "teach"].some((x) => x.startsWith(w)));

/**
 * The groups of hits for a query. The actions of the chosen device (the selected one, else the first
 * hit) lead the actions.
 */
export function search(entries, query, chosen = "") {
  const on = norm(query).trim() !== "";
  const teach = wantsTeach(query);
  const groups = GROUPS.map((id) => {
    const own = entries.filter((e) => e.group === id && (!e.teachOnly || teach));
    const items = on
      ? own.map((entry, i) => ({ entry, i, s: score(query, entry) })).filter((x) => x.s !== null).sort((a, b) => b.s - a.s || a.entry.label.length - b.entry.label.length || a.i - b.i).map((x) => x.entry)
      : own.filter((e) => !e.searchOnly);
    return { id, items: items.slice(0, LIMIT) };
  });
  const device = groups[0].items.find((e) => e.id === chosen) ?? groups[0].items[0] ?? null;
  const extra = device?.actions ?? [];
  groups[2].items = [...extra, ...groups[2].items.filter((x) => !extra.some((y) => y.id === x.id))].slice(0, LIMIT);
  return { device: device?.id ?? "", groups: groups.filter((g) => g.items.length) };
}

/** The selection after an arrow key (every hit in turn) or Tab (the next group). */
export function move(groups, sel, key, shift = false) {
  const sizes = groups.map((g) => g.items.length);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (!total) return 0;
  if (key === "ArrowDown") return (sel + 1) % total;
  if (key === "ArrowUp") return (sel - 1 + total) % total;
  const starts = sizes.map((_, i) => sizes.slice(0, i).reduce((a, b) => a + b, 0));
  const here = starts.filter((s) => s <= sel).length - 1;
  return starts[(here + (shift ? -1 : 1) + starts.length) % starts.length];
}

export const PALETTE_STYLE = `
  .palscrim { position: fixed; inset: 0; z-index: 45; padding: 10vh 16px 16px; background: rgb(0 0 0 / 40%); }
  .palscrim[hidden] { display: none; }
  .pal { display: flex; flex-direction: column; max-width: 560px; max-height: 80vh; margin: 0 auto; overflow: hidden; background: var(--surface); border-radius: 16px; box-shadow: 0 6px 24px rgb(0 0 0 / 28%); }
  .palin { flex: none; display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-bottom: 1px solid var(--line); color: var(--muted); }
  .palin:focus-within { box-shadow: inset 0 -2px 0 var(--accent); }
  .palin input { flex: 1; min-width: 0; height: 36px; border: 0; background: none; font: inherit; font-size: 16px; color: var(--text); text-overflow: ellipsis; }
  .palin input:focus-visible { outline: none; }
  .palin input::placeholder { color: var(--muted); opacity: 1; }
  .pallist { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 0 0 8px; overscroll-behavior: contain; }
  .palgrp { padding: 12px 16px 4px; font-size: calc(12px * var(--fs)); font-weight: 500; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
  .palopt { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 6px 16px; cursor: pointer; }
  .palopt:hover { background: var(--soft); }
  .palopt[aria-selected="true"] { background: var(--accent-soft); color: var(--accent-hover); }
  .palopt .ic { width: 28px; height: 28px; flex: none; display: grid; place-items: center; border-radius: 8px; background: var(--soft); color: var(--muted); }
  .palopt .ic svg { width: 16px; height: 16px; }
  .palopt[aria-selected="true"] .ic { background: var(--surface); color: var(--accent); }
  .palopt b { flex: 0 0 auto; max-width: 75%; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .palopt small { flex: 0 1 auto; min-width: 0; margin-left: auto; padding-left: 8px; font-size: calc(13px * var(--fs)); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .palnone { margin: 0; padding: 20px 16px 12px; color: var(--muted); }
  .palfoot { flex: none; display: flex; flex-wrap: wrap; gap: 6px 16px; padding: 10px 16px; border-top: 1px solid var(--line); font-size: calc(13px * var(--fs)); color: var(--muted); }
  .pal kbd { font: 11px "Roboto Mono", ui-monospace, SFMono-Regular, Menlo, monospace; padding: 0 5px; border: 1px solid var(--line); border-radius: 5px; background: var(--soft); color: var(--muted); }
  .pal .palclose { display: none; margin-right: -8px; }
  @media (max-width: 760px) {
    .palscrim { padding: 0; }
    .pal { max-width: none; height: 100vh; height: 100dvh; max-height: none; border-radius: 0; padding: env(safe-area-inset-top, 0) 0 env(safe-area-inset-bottom, 0); }
    .palfoot, .palin kbd { display: none; }
    .pal .palclose { display: inline-grid; place-items: center; width: 44px; height: 44px; }
  }
`;

export const paletteView = {
  // ---- opening and closing -----------------------------------------------------------------

  _searchShortcut() {
    // switched off in the Home Assistant profile: only the magnifier is left
    if (this._hass?.enableShortcuts === false) return "";
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    return mac ? "⌘K" : this._t.palette.ctrlK;
  },

  _searchLabel() {
    const button = this.shadowRoot.getElementById("searchBtn");
    const key = this._searchShortcut();
    const title = key ? `${this._t.palette.title} (${key})` : this._t.palette.title;
    button.title = title;
    button.setAttribute("aria-label", title);
    if (key) button.setAttribute("aria-keyshortcuts", "Control+K Meta+K");
    else button.removeAttribute("aria-keyshortcuts");
  },

  // Ctrl/Cmd+K, in the capture phase: Home Assistant's own quick search listens on the window and
  // leaves a handled key alone
  _searchKey(e) {
    if (!this._ready || !this._hass || this._hass.enableShortcuts === false) return;
    if (e.key?.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.defaultPrevented) return;
    // a dialog of Home Assistant over the panel keeps its keys
    const path = e.composedPath();
    if (!path.includes(this) && path.some((el) => /DIALOG|QUICK-BAR/.test(el.tagName ?? ""))) return;
    e.preventDefault();
    if (e.repeat) return;
    if (this._pal) this._closeSearch();
    else this._openSearch();
  },

  // a dialog of the panel holds what was typed: the search does not open over it
  _searchBlocked() {
    const root = this.shadowRoot;
    return Boolean(root.querySelector(".bv-ask, .bw-host") || (this._view === "installation" && root.querySelector('#installation [role="dialog"]')));
  },

  _openSearch() {
    if (this._pal || this._searchBlocked()) return;
    this._closeAddMenu();
    this._toggleMenu(false);
    let back = null;
    try {
      back = this.shadowRoot.activeElement;
    } catch (err) {
      // the focused element was removed by a redraw (happy-dom throws here)
    }
    const P = this._t.palette;
    const pal = { query: "", sel: 0, device: "", groups: [], entries: this._searchEntries(), back };
    this._pal = pal;
    const host = this.shadowRoot.getElementById("palscrim");
    host.innerHTML = `<div class="pal" role="dialog" aria-modal="true" aria-label="${esc(P.title)}">
      <div class="palin">${svg(ICON.search)}<input id="palq" type="text" role="combobox" aria-expanded="true" aria-controls="pallist" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="${esc(P.placeholder)}" aria-label="${esc(P.title)}"><kbd aria-hidden="true">Esc</kbd><button class="icon-btn palclose" title="${esc(P.close)}" aria-label="${esc(P.close)}">${svg(ICON.close)}</button></div>
      <div class="pallist" id="pallist" role="listbox" aria-label="${esc(P.title)}"></div><div class="sr-only" id="palcount" aria-live="polite"></div>
      <div class="palfoot" aria-hidden="true">${P.keys.map(([key, text]) => `<span><kbd>${esc(key)}</kbd> ${esc(text)}</span>`).join("")}</div></div>`;
    host.hidden = false;
    for (const el of this._searchBehind()) el.setAttribute("inert", "");
    this._searchFind("");
    this.shadowRoot.getElementById("palq").focus();
    // bus addresses and places come with the documentation: the devices show at once, these follow
    if (this._view !== "installation" || !this._in.doc) {
      this._loadInstallation().then(() => {
        if (this._pal !== pal) return;
        const chosen = this._searchItem(pal.sel)?.id;
        pal.entries = this._searchEntries();
        Object.assign(pal, search(pal.entries, pal.query, pal.device));
        const at = pal.groups.flatMap((g) => g.items).findIndex((x) => x.id === chosen);
        pal.sel = Math.max(0, at);
        this._searchDraw();
      });
    }
  },

  // the page under the dialog
  _searchBehind() {
    return [...this.shadowRoot.children].filter((el) => el.matches("header, main"));
  },

  _closeSearch(restore = true) {
    const pal = this._pal;
    if (!pal) return;
    this._pal = null;
    const host = this.shadowRoot.getElementById("palscrim");
    host.hidden = true;
    host.innerHTML = "";
    for (const el of this._searchBehind()) el.removeAttribute("inert");
    if (restore) (pal.back?.isConnected ? pal.back : this.shadowRoot.getElementById("searchBtn")).focus({ preventScroll: true });
  },

  _searchFind(query) {
    const pal = this._pal;
    Object.assign(pal, { query, sel: 0 }, search(pal.entries, query));
    this._searchDraw();
  },

  _searchItem(at) {
    return this._pal.groups.flatMap((g) => g.items)[at];
  },

  _searchSelect(at) {
    const pal = this._pal;
    pal.sel = at;
    const item = this._searchItem(at);
    // the devices lead the list: the index stays when only the actions below change
    if (item?.group === "devices" && item.id !== pal.device) Object.assign(pal, search(pal.entries, pal.query, item.id));
    this._searchDraw();
  },

  _searchDraw() {
    const $ = (id) => this.shadowRoot.getElementById(id);
    const pal = this._pal;
    const P = this._t.palette;
    let n = 0;
    const option = (x) => {
      const at = n++;
      const sub = x.group === "devices" ? [hitId(pal.query, x.ids) || (x.unknown ? x.ids[0] : ""), ...x.sub].filter(Boolean).join(" · ") : x.sub;
      return `<div class="palopt" role="option" id="o-${at}" data-i="${at}" aria-selected="${at === pal.sel}"><span class="ic">${svg(ICON[x.icon])}</span><b>${esc(x.label)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</div>`;
    };
    $("pallist").innerHTML = pal.groups.length
      ? pal.groups.map((g) => `<div role="group" aria-labelledby="palg-${g.id}"><div class="palgrp" id="palg-${g.id}">${esc(P.groups[g.id])}</div>${g.items.map(option).join("")}</div>`).join("")
      : `<p class="palnone">${esc(P.none(pal.query.trim()))}</p>`;
    $("palcount").textContent = n ? P.hits(n) : P.none(pal.query.trim());
    if (n) $("palq").setAttribute("aria-activedescendant", `o-${pal.sel}`);
    else $("palq").removeAttribute("aria-activedescendant");
    $(`o-${pal.sel}`)?.scrollIntoView?.({ block: "nearest" });
  },

  async _searchRun(at) {
    const item = this._searchItem(at);
    if (!item) return;
    this._closeSearch(false);
    if (!(await this._setGuard())) return;
    await item.run();
  },

  _searchBind() {
    const host = this.shadowRoot.getElementById("palscrim");
    this.shadowRoot.getElementById("searchBtn").addEventListener("click", () => this._openSearch());
    host.addEventListener("input", (e) => this._searchFind(e.target.value));
    // a press inside the dialog leaves the focus in the input, so the keys keep working
    host.addEventListener("mousedown", (e) => {
      if (!e.target.closest("input, button")) e.preventDefault();
    });
    host.addEventListener("click", (e) => {
      const option = e.target.closest(".palopt");
      if (option) this._searchRun(Number(option.dataset.i));
      else if (e.target === host || e.target.closest(".palclose")) this._closeSearch();
    });
    host.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this._closeSearch();
      } else if (e.key === "Enter" && !e.target.closest(".palclose")) {
        e.preventDefault();
        if (e.repeat || e.isComposing) return;
        // a key held down must not go on into the form that opens
        const swallow = (ev) => ev.key === "Enter" && ev.repeat && ev.preventDefault();
        window.addEventListener("keydown", swallow, true);
        window.addEventListener("keyup", () => window.removeEventListener("keydown", swallow, true), { capture: true, once: true });
        this._searchRun(this._pal.sel);
      } else if (["ArrowDown", "ArrowUp", "Tab"].includes(e.key)) {
        e.preventDefault();
        this._searchSelect(move(this._pal.groups, this._pal.sel, e.key, e.shiftKey));
      }
    });
  },

  // ---- where a hit leads ---------------------------------------------------------------------

  _searchFocus(selector) {
    const el = this.shadowRoot.querySelector(selector) ?? this.shadowRoot.getElementById("viewTitle");
    if (el.id === "viewTitle") el.tabIndex = -1;
    el.focus({ preventScroll: true });
  },

  _searchView(view) {
    this._setView(view);
    this.scrollIntoView?.({ block: "start" }); // a page starts at its top
    this._searchFocus("#viewTitle");
  },

  // a form above its list, after the list has scrolled to the row
  _searchForm(id) {
    requestAnimationFrame(() => this.shadowRoot.getElementById(id)?.scrollIntoView?.({ block: "center" }));
  },

  _searchDevice(devKey) {
    this._showDevice(devKey);
    this._searchFocus(`.dev[data-dev="${CSS.escape(devKey)}"] .expand`);
  },

  _searchTelegrams(text) {
    this._resetFilters(); // a set filter must not hide what was asked for
    this._setText(text);
    this._searchView("telegrams");
  },

  // the Installation, with unsaved input of its drawer asked about first
  async _searchInstallation(then) {
    if (!(await this._bvGuard())) return;
    this._in.back = null;
    if (!this._in.doc) await this._loadInstallation();
    this._setView("installation");
    if (!this._in.doc) return;
    await then(this._in);
    if (this._bw) return; // a dialog was opened: the focus stays in it
    this._searchFocus('#installation [role="tab"][aria-selected="true"]');
  },

  _searchTab(tab) {
    return this._searchInstallation(() => this._instSetTab(tab));
  },

  _searchBusPage(sub) {
    return this._searchInstallation((state) => {
      state.tab = "devices";
      return this._bvSub(sub);
    });
  },

  // the card below the devices of the bus reading, unfolded
  _searchFeedbackList() {
    return this._searchBusPage("read").then(() => {
      Object.assign(this._in.bus, { fbOpen: true });
      this._renderInstallation();
      this.shadowRoot.querySelector("[data-bv-fb]")?.scrollIntoView({ block: "start" });
    });
  },

  _searchPlace(module) {
    return this._searchInstallation((state) => {
      state.tab = "devices";
      const bus = state.doc.installation?.modules.find((m) => m.id === module)?.bus;
      if (bus) state.bus.id = bus;
      return this._bvGo("place", module);
    });
  },

  _searchDrawer(type, id, busId) {
    return this._searchInstallation((state) => {
      Object.assign(state, { tab: "devices", view: "bus" });
      Object.assign(state.bus, { id: busId, sub: "list", drawer: { type, id }, history: [] });
      this._renderInstallation();
    });
  },

  // the device list of the installation with one row marked
  _searchList(view, row, name) {
    return this._searchInstallation((state) => {
      this._instList(view);
      Object.assign(state, { q: "", miss: { loc: false, fuse: false } });
      state.folded.clear();
      const marked = () => this.shadowRoot.querySelector(`#installation [data-in-row="${CSS.escape(row)}"].hl`);
      state.hl = row;
      this._renderInstallation();
      if (marked()) return;
      // on a later page: the list narrowed to it
      Object.assign(state, { q: name, hl: row });
      this._renderInstallation();
    });
  },

  _searchSettings(tab) {
    this._cfg.tab = tab;
    this._searchView("settings");
    this._searchFocus(this._narrow?.matches ? "#settings [data-set-back]" : `#setTab-${tab}`);
  },

  // ---- what there is to find ------------------------------------------------------------------

  _searchEntries() {
    return [...this._searchDevices(), ...this._searchPages(), ...this._searchActions()];
  },

  // one record per device: set up in Home Assistant, written down, on the bus, or only heard
  _searchRecords() {
    const t = this._t;
    const doc = this._in.doc;
    const records = new Map();
    const record = (key) => {
      if (!records.has(key)) records.set(key, { key, ids: new Set(), senders: new Set(), addrs: new Set(), words: new Set() });
      return records.get(key);
    };
    const add = (set, ...values) => values.forEach((v) => v !== "" && v != null && set.add(v));
    // the first value wins: what Home Assistant says before what is written down
    const fill = (r, values) => {
      for (const [k, v] of Object.entries(values)) if (v && !r[k]) r[k] = v;
    };

    for (const g of this._gateways) {
      for (const d of g.radio_devices || []) {
        const r = record(`${g.entry_id}|${d.note_key || d.id}`);
        fill(r, { ha: true, row: true, name: d.device, area: d.area, model: d.model || d.models?.join(" / "), category: d.category, sub: d.key, canTeach: d.teach?.length });
        add(r.ids, d.id);
        add(r.senders, ...(d.teach || []).map((s) => s.id));
      }
    }
    for (const gw of doc?.gateways ?? []) {
      for (const d of gw.devices ?? []) {
        const r = record(`${gw.entry_id}|${d.note_key}`);
        fill(r, { ha: true, name: d.name, area: d.area, model: d.model, category: d.category, sub: d.key, virtual: d.virtual, place: d.location });
        add(r.ids, d.id, ...(d.ids ?? []).map((x) => x.id));
        add(r.senders, ...(d.senders ?? []).map((s) => s.id));
        add(r.addrs, String(d.bus_address ?? ""));
      }
      for (const m of gw.manual ?? []) {
        const r = record(`${gw.entry_id}|manual|${m.id}`);
        fill(r, { hand: true, name: m.name || t.inst.funk.unnamed, model: m.model, place: m.location, list: `manual|${m.id}`, category: "buttons" });
        add(r.ids, m.address);
        add(r.addrs, String(m.bus_address ?? ""));
      }
    }

    if (doc?.installation) {
      const v = this._bv();
      for (const m of doc.installation.modules) {
        const place = this._bvPlace(v, m);
        const tile = place ? m.id : "";
        const used = m.channels.filter((c) => !c.unused);
        for (const c of used) {
          const link = c.device_key ? `${c.entry_id}|${c.device_key}` : c.manual_id ? `${c.entry_id}|manual|${c.manual_id}` : "";
          let r = records.get(link);
          if (!r) {
            r = record(`channel|${m.id}|${c.n}`);
            fill(r, { doc: true, name: this._bvChannel(v, m, c).name, channel: `${m.id}:${c.n}`, bus: m.bus });
            add(r.ids, c.feedback_id);
          }
          // the cabinet says where it is, whatever was typed at the device
          if (tile && !r.tile) Object.assign(r, { tile, place });
          fill(r, { model: m.type, module: m.id, bus: m.bus });
          add(r.addrs, String(this._bvAddr(m, c) ?? ""));
          add(r.words, c.function, m.name);
        }
        if (!used.length) {
          const r = record(`module|${m.id}`);
          fill(r, { doc: true, name: m.name || m.type, model: m.type, tile, place, module: m.id, bus: m.bus });
          add(r.addrs, String(m.first_address ?? ""));
        }
      }
    }

    // unknown senders: not the IDs of a device above, and each only once
    const known = new Set([...records.values()].flatMap((r) => [...r.ids, ...r.senders]));
    const unknown = (g, id) => {
      if (known.has(id)) return;
      known.add(id);
      const r = record(`unknown|${id}`);
      const label = this._labelOf(g.entry_id, id);
      fill(r, { unknown: true, own: label, name: label || t.unknownDevice, onlyId: Boolean(this._parkedKind(g.entry_id, id)) });
      r.ids.add(id);
    };
    for (const g of this._gateways) {
      for (const u of g.heard_unknown || []) unknown(g, u.id);
      for (const row of this._rows) if (row.gateway === g.entry_id && row.dir === "rx" && !row.device) unknown(g, row.sender);
    }
    return [...records.values()];
  },

  _searchDevices() {
    const t = this._t;
    const P = t.palette;
    const records = this._searchRecords().map((r) => {
      const ids = [...new Set([...r.ids, ...r.senders])];
      const addrs = [...r.addrs];
      const kind = r.unknown ? P.notSetUp : r.doc || r.hand ? t.inst.busv.documented : "";
      const entry = {
        id: r.key, group: "devices", searchOnly: true, label: r.name || r.key, ids, addrs, unknown: r.unknown, onlyId: r.onlyId,
        // "Unknown sender" is no name to search for: it would answer to "send"
        ...(r.unknown && !r.own ? { name: "" } : {}),
        icon: r.unknown ? "help" : CATEGORY_ICONS[r.category] || "tower",
        sub: [r.area, addrs.length ? P.address(addrs.join(", ")) : "", kind].filter(Boolean),
        keywords: [r.area, r.model, r.place, ...addrs.flatMap((a) => [TEXT.en.palette.address(a), TEXT.de.palette.address(a)]), ...r.words].filter(Boolean),
      };
      entry.run = () => {
        if (r.unknown) return this._searchTelegrams(ids[0]);
        if (r.row) return this._searchDevice(r.sub);
        if (r.ha) return this._searchList(r.virtual ? "virt" : "all", r.sub, r.name);
        if (r.tile) return this._searchPlace(r.tile);
        if (r.channel) return this._searchDrawer("channel", r.channel, r.bus);
        if (r.module) return this._searchDrawer("module", r.module, r.bus);
        return this._searchList("all", r.list, r.name);
      };
      const act = (id, label, sub, icon, run, more = {}) => ({ id: `${id}|${r.key}`, group: "actions", label, sub, icon, searchOnly: true, run, ...more });
      const teach = r.row && r.canTeach ? act("teach", P.teachOf(r.name), t.viewDevices, "teach", () => {
        this._searchDevice(r.sub);
        this._openTeach(r.sub);
        // on Cancel: nothing is sent by a second Enter
        this.shadowRoot.querySelector("#teachForm [data-teach-cancel]")?.focus({ preventScroll: true });
        this._searchForm("teachForm");
      }, { teachOnly: true, keywords: [TEXT.en.teach, TEXT.de.teach, r.area].filter(Boolean) }) : null;
      entry.actions = [
        r.tile && r.ha && r.sub ? act("place", P.placeOf(r.name), r.place, "pin", () => this._searchPlace(r.tile)) : null,
        r.row ? act("telegrams", P.telegramsOf(r.name), t.viewTelegrams, "signal", () => this._searchTelegrams(r.name)) : null,
        r.hand && ids.length ? act("telegrams", P.telegramsOf(r.name), t.viewTelegrams, "signal", () => this._searchTelegrams(ids[0])) : null,
        teach,
      ].filter(Boolean);
      return { entry, teach };
    });
    // "Teach in: …" of every device is found when the teach-in is searched for
    return [...records.map((x) => x.entry), ...records.map((x) => x.teach).filter(Boolean)];
  },

  _searchPages() {
    const t = this._t;
    const doc = this._in.doc;
    // cabinets need a server that documents the bus; unknown until the documentation is here
    const cabinets = !doc || Boolean(doc.installation);
    const inst = (T, name) => `${T.viewInstallation} › ${T.inst.tabNames[name]}`;
    const sub = (T, name) => `${inst(T, "cabinets")} › ${T.palette.busPages[name]}`;
    const set = (T, name) => `${T.settings.title} › ${T.settings.tabs[name]}`;
    const page = (id, icon, label, run, shown = true) => shown ? {
      id: `page|${id}`, group: "pages", icon, label: label(t), run,
      keywords: [label(TEXT.en), label(TEXT.de), ...(TEXT.en.palette.words[id] ?? []), ...(TEXT.de.palette.words[id] ?? [])],
    } : null;
    const tab = (name, icon, shown = true, id = name) => page(id, icon, (T) => inst(T, name), () => this._searchTab(name), shown);
    return [
      page("devices", "bulb", (T) => T.viewDevices, () => this._searchView("devices")),
      page("telegrams", "signal", (T) => T.viewTelegrams, () => this._searchView("telegrams")),
      tab("cabinets", "tower", cabinets),
      tab("devices", "list", true, "deviceList"),
      tab("links", "list"),
      page("general", "settings", (T) => set(T, "general"), () => this._searchSettings("general")),
      tab("senders", "button"),
      tab("gwsenders", "list"),
      tab("log", "list"),
      ...["addresses", "supplies", "checks"].map((name) => page(name, { addresses: "table", supplies: "flash", checks: "check" }[name], (T) => sub(T, name), () => this._searchBusPage(name), cabinets)),
      page("feedback", "list", (T) => sub(T, "feedback"), () => this._searchFeedbackList(), Boolean(Object.keys(doc?.installation_fam14 ?? {}).length)),
      page("takeover", "upload", (T) => T.viewTakeover, () => this._searchView("takeover"), Boolean(this._tk?.available)),
      page("gateways", "settings", (T) => set(T, "gateways"), () => this._searchSettings("gateways")),
      page("about", "help", (T) => set(T, "about"), () => this._searchSettings("about")),
    ].filter(Boolean);
  },

  _searchActions() {
    const t = this._t;
    const P = t.palette;
    const doc = this._in.doc;
    const some = this._gateways.length > 0;
    const list = ["devices", "telegrams"].includes(this._view);
    const action = (id, icon, label, sub, run, { shown = true, searchOnly = false } = {}) => shown ? {
      id: `action|${id}`, group: "actions", icon, label: label(t), sub, run, searchOnly,
      keywords: [label(TEXT.en), label(TEXT.de), ...(TEXT.en.palette.words[id] ?? []), ...(TEXT.de.palette.words[id] ?? [])],
    } : null;
    const look = (mode) => action(mode, "settings", (T) => `${T.look.title}: ${T.look.modes[mode]}`, `${t.settings.title} › ${t.settings.tabs.general}`, () => this._setLook({ mode }), { searchOnly: true });
    return [
      action("send", "send", (T) => `${T.send} …`, t.viewTelegrams, () => {
        this._searchView("telegrams");
        this._toggleSend(true);
        this.shadowRoot.getElementById("sendSender").focus({ preventScroll: true });
        this._searchForm("sendForm");
      }, { shown: this._gateways.some((g) => g.loaded) }),
      action("read", "refresh", (T) => `${T.inst.busv.readBus} …`, `${t.viewInstallation} › ${t.inst.tabNames.cabinets}`, () => this._searchBusPage("read"), { shown: some && (!doc || Boolean(doc.installation?.buses.length)) }),
      action("teachBus", "teach", (T) => `${T.inst.busv.write.openNew} (${T.inst.busv.write.experimental})`, `${t.viewInstallation} › ${t.inst.tabNames.senders}`, () => this._searchInstallation(async () => {
        await this._instSetTab("senders");
        this._bwOpen();
      }), { shown: some && (!doc || Boolean(doc.installation?.buses.length)), searchOnly: true }),
      action("add", "plus", (T) => T.inst.addDevice, "Home Assistant ↗", () => this._navigate("/config/integrations/integration/enocean_eltako")),
      action("print", "print", (T) => T.inst.print, t.viewInstallation, () => this._documentation("print"), { shown: some }),
      action("printCabinets", "print", (T) => T.inst.busv.print, `${t.viewInstallation} › ${t.inst.tabNames.cabinets}`, () => this._bvPrint(), { shown: Boolean(doc?.installation?.buses.length && doc.installation.cabinets.length) }),
      action("pause", this._paused ? "play" : "pause", (T) => (this._paused ? T.palette.resume : T.palette.pause), t.viewTelegrams, () => {
        if (!list) this._searchView("telegrams");
        this._togglePause();
      }, { shown: some, searchOnly: true }),
      action("csv", "download", (T) => T.doc.csvItem, t.viewInstallation, () => this._documentation("csv"), { shown: some, searchOnly: true }),
      action("json", "download", (T) => T.doc.jsonItem, t.viewInstallation, () => this._documentation("json"), { shown: some, searchOnly: true }),
      look("light"),
      look("dark"),
    ].filter(Boolean);
  },
};
