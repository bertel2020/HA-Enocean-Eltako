// The tab "Buttons & senders" of the installation: every sender of every gateway and bus in one
// list, with what it switches and where that is known from (Home Assistant's own sender IDs, the
// documentation, the actuators' memory read through a FAM14). A row opens its details as a
// dialog, where a sender Home Assistant does not hold gets its name and room. Its methods belong
// to the installation view (installation.js).

const VERSION = new URL(import.meta.url).search;
const { esc } = await import(`./shared.js${VERSION}`);

const plain = (id) => String(id ?? "").replaceAll("-", "").toUpperCase();
const dashed = (id) => plain(id).match(/../g)?.join("-") ?? "";
const RADIO_ID = /^[0-9A-F]{8}$/;
const KINDS = ["radio", "bus", "ha"];
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [data-in-goto], [tabindex]:not([tabindex="-1"])';

export const SENDLIST_STYLE = `
  .installation .sl-cols, .installation .sl-row { display: grid; grid-template-columns: 112px minmax(0, 1.3fr) minmax(0, 1.1fr) minmax(0, 2fr) 104px 16px; gap: 12px; align-items: center; padding: 9px 14px; }
  .installation .sl-cols { background: var(--soft); font-size: calc(13px * var(--fs)); color: var(--muted); font-weight: 500; }
  .installation .sl-group { padding: 6px 14px; background: var(--soft); border-top: 1px solid var(--line); font-size: calc(13px * var(--fs)); font-weight: 500; color: var(--muted); }
  .installation .sl-row { border-top: 1px solid var(--line); cursor: pointer; }
  .installation .sl-row:hover { background: var(--soft); }
  .installation .sl-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .installation .sl-row.attn { box-shadow: inset 4px 0 0 var(--warn); }
  .installation .sl-id { font: 600 calc(13.5px * var(--fs)) / 1.25 "Roboto Mono", ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .02em; overflow-wrap: anywhere; }
  .installation .sl-id.ha { color: var(--accent); }
  .installation .sl-sub { display: block; color: var(--muted); font-size: calc(13px * var(--fs)); overflow-wrap: anywhere; }
  .installation .sl-unnamed { color: var(--warn); font-style: italic; }
  .installation .sl-kind { display: inline-flex; align-items: center; gap: 6px; font-size: calc(13px * var(--fs)); }
  .installation .sl-dot { width: 9px; height: 9px; border-radius: 50%; flex: none; background: var(--k-taster, var(--ok)); }
  .installation .sl-dot.bus { background: var(--k-bus, var(--muted)); }
  .installation .sl-dot.ha { background: var(--accent); }
  .installation .sl-uses { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
  .installation .sl-uses .tag { max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  .installation .sl-src { display: flex; gap: 4px; flex-wrap: wrap; }
  .installation .sl-src i { font-style: normal; font-size: calc(12px * var(--fs)); border: 1px solid var(--line); border-radius: 6px; padding: 0 5px; color: var(--text); background: var(--soft); }
  .installation .sl-chev { color: var(--muted); justify-self: end; }
  .installation .sl-none { padding: 12px 14px; margin: 0; color: var(--muted); }
  .installation .sl-dl { display: grid; grid-template-columns: 130px minmax(0, 1fr); gap: 10px 14px; margin: 0; align-items: center; }
  .installation .sl-dl dt { color: var(--muted); font-size: calc(13px * var(--fs)); }
  .installation .sl-dl dd { margin: 0; min-width: 0; }
  .installation .sl-note { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .installation .sl-dl textarea { resize: vertical; }
  .installation .sl-dl input, .installation .sl-dl textarea { font: inherit; width: 100%; max-width: 360px; box-sizing: border-box; padding: 6px 10px; border: 1px solid var(--input-line); border-radius: var(--control-radius); background: var(--surface); color: var(--text); }
  .installation .sl-dialog h3 { margin: 0; font-size: calc(15px * var(--fs)); font-weight: 500; }
  .installation .sl-dialog .itable th:first-child, .installation .sl-dialog .itable td:first-child { width: 45%; padding-left: 12px; }
  .installation .sl-dialog .itable td a { cursor: pointer; color: var(--text); text-decoration: underline; text-decoration-color: var(--muted); text-underline-offset: 3px; }
  .installation .sl-acts { display: flex; flex-wrap: wrap; gap: 8px; }
  @media (max-width: 760px) {
    .installation .sl-cols { display: none; }
    .installation .sl-row { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "id chev" "name name" "kind kind" "uses uses"; gap: 4px; }
    .installation .sl-row > :nth-child(1) { grid-area: id; }
    .installation .sl-row > :nth-child(2) { grid-area: name; }
    .installation .sl-row > :nth-child(3) { grid-area: kind; }
    .installation .sl-row > :nth-child(4) { grid-area: uses; }
    .installation .sl-row > :nth-child(5) { display: none; }
    .installation .sl-row > :nth-child(6) { grid-area: chev; }
    .installation .sl-dl { grid-template-columns: 1fr; gap: 4px; }
    /* each channel as a block of lines, at its full height; Save on its own, the rest as links */
    .installation .sl-dialog .tablewrap { overflow: visible; }
    .installation .sl-dialog .itable thead { display: none; }
    .installation .sl-dialog .itable tr { display: block; padding: 8px 12px; }
    .installation .sl-dialog .itable td, .installation .sl-dialog .itable td:first-child { display: block; width: auto; height: auto; padding: 0; border: 0; }
    .installation .sl-dialog .sl-acts { justify-content: space-between; column-gap: 16px; }
    .installation .sl-dialog .sl-acts > .chip { border: 0; background: none; padding-inline: 0; color: var(--accent); min-height: 40px; }
    .installation .sl-dialog .bv-dfoot > .chip { flex: 1 1 0; justify-content: center; min-height: 40px; }
    .installation .sl-dialog .bv-dfoot > .grow { display: none; }
    .installation .sl-dialog input, .installation .sl-dialog textarea, .installation .sl-dialog select { min-height: 40px; box-sizing: border-box; }
    .installation .sl-dialog .bv-dbody .chip { white-space: normal; max-width: 100%; }
  }
`;

export const sendlistView = {
  // every sender once: what it is, what it switches, and where each fact comes from
  _slModel() {
    const doc = this._in.doc;
    const F = this._t.inst.busv.fam;
    const all = doc?.gateways ?? [];
    const names = doc.installation_sender_names ?? {};
    const rows = new Map();
    const own = new Map(); // Home Assistant's sender IDs: plain ID -> the device and profile
    for (const gw of all) {
      for (const pool of gw.pools ?? []) {
        for (const s of pool.senders ?? []) if (s.state === "assigned" && s.device) own.set(plain(s.id), { device: s.device, profile: s.profile });
      }
    }
    const row = (id, gw, name = "") => {
      const key = id ? plain(id) : `name|${name}`;
      if (!rows.has(key)) rows.set(key, { key, id: id ? dashed(id) : "", gw: gw?.entry_id ?? "", uses: [], src: new Set(), device: null, manual: null, entered: "", heard: null });
      return rows.get(key);
    };
    const use = (r, item) => {
      if (!r.uses.some((u) => u.name === item.name && u.role === item.role)) r.uses.push(item);
    };
    for (const gw of all) {
      const byNote = new Map(gw.devices.map((d) => [d.note_key, d]));
      const byId = new Map(gw.devices.filter((d) => d.id && !d.virtual).map((d) => [plain(d.id), d]));
      for (const d of gw.devices) {
        if (d.category !== "buttons" || d.virtual || !d.id) continue;
        const r = row(d.id, gw);
        r.device ??= { gw: gw.entry_id, d };
        r.src.add("noted");
      }
      for (const m of gw.manual ?? []) {
        // an entry by hand with a radio ID that is no actuator and no device of the bus
        if (!RADIO_ID.test(plain(m.address)) || m.bus_address || m.kind === "aktor") continue;
        const r = row(m.address, gw);
        r.manual ??= { gw: gw.entry_id, id: m.id };
        r.src.add("noted");
      }
      for (const l of gw.links) {
        if (!l.from_id && !l.from_name) continue;
        const r = row(l.from_id, gw, l.from_name);
        const target = byNote.get(l.to_key);
        use(r, { name: l.to_name, key: target?.key ?? "", detail: target ? [target.model, target.id].filter(Boolean).join(" · ") : l.to_id ?? "", role: this._instLinkRole(l, target?.model) || "", read: l.source === "read" || l.in_actuator === true });
        if (l.source === "read" || l.in_actuator) r.src.add("read");
        if (l.source === "assigned") r.src.add("ha");
        else if (l.source !== "read") r.src.add("noted");
        if (l.from_kind === "entered" && l.from_name) r.entered ||= l.from_name;
        if (l.from_kind === "ha") r.assigned ??= { device: l.to_name, profile: l.role };
        const device = byId.get(plain(l.from_id));
        if (device && !r.device) r.device = { gw: gw.entry_id, d: device };
      }
    }
    // read senders of channels Home Assistant has no device for
    for (const u of doc.installation_unlinked ?? []) {
      const gwId = doc.installation_fam14_gateways?.[u.bus_id];
      const gw = all.find((g) => g.entry_id === gwId) ?? all[0];
      for (const s of u.senders) {
        const r = row(s.id, gw);
        use(r, { name: u.name || `${u.model || F.unknown} · ${F.addressN(u.address)}`, key: "", detail: u.name ? `${u.model || F.unknown} · ${F.addressN(u.address)}` : "", role: this._bvFunction(u.model, s.function), read: true });
        r.src.add("read");
        if (s.name) r.entered ||= s.name;
      }
    }
    const heard = new Map(all.flatMap((gw) => (gw.heard ?? []).map((h) => [plain(h.id), { last: Date.parse(h.last) / 1000, dbm: h.dbm, gw: gw.title }])));
    const manualOf = (r) => (r.manual ? all.find((g) => g.entry_id === r.manual.gw)?.manual.find((m) => m.id === r.manual.id) : null);
    for (const r of rows.values()) {
      const mine = own.get(plain(r.id)) ?? r.assigned ?? (names[r.id]?.profile ? { device: names[r.id].name, profile: names[r.id].profile } : null);
      const manual = manualOf(r);
      r.own = mine;
      r.kind = mine ? "ha" : r.id.startsWith("00-00-") ? "bus" : "radio";
      r.name = mine ? "Home Assistant" : r.device?.d.name || manual?.name || names[r.id]?.name || r.entered || "";
      r.room = r.device ? r.device.d.area || r.device.d.location || "" : manual?.location || "";
      r.model = r.device?.d.model || manual?.model || "";
      // the note: the device's own one, else the free text of the entry by hand
      r.note = (r.device ? r.device.d.note : manual?.function) || "";
      const signal = r.device?.d.signal;
      r.heard = signal?.last ? { last: signal.last, dbm: signal.rssi } : heard.get(plain(r.id)) ?? null;
    }
    return [...rows.values()];
  },

  _slFilters() {
    return { all: () => true, radio: (r) => r.kind === "radio", bus: (r) => r.kind === "bus", ha: (r) => r.kind === "ha", noname: (r) => r.kind !== "ha" && !r.name };
  },

  _slTab() {
    const t = this._t;
    const S = t.inst.sl;
    const state = this._in;
    const rows = this._slModel();
    const filters = this._slFilters();
    const filter = filters[state.slFilter] ? state.slFilter : "all";
    const names = { all: S.tiles.all, radio: S.tiles.radio, bus: S.tiles.bus, ha: S.tiles.ha, noname: S.tiles.noname };
    const chip = (name, tone = "") => {
      const n = rows.filter(filters[name]).length;
      return `<button class="ul-chip ${n ? tone : ""}" data-sl-filter="${name}" aria-pressed="${filter === name}">${esc(names[name])} <b>${n}</b></button>`;
    };
    const chips = `${chip("all")}${chip("radio")}${chip("bus")}${chip("ha")}${chip("noname", "w")}`;
    const option = (value, text) => `<option value="${value}" ${state.slGroup === value ? "selected" : ""}>${esc(`${S.groupBy}: ${text}`)}</option>`;
    const group = `<select data-sl-group aria-label="${esc(S.groupBy)}">${option("room", S.byRoom)}${option("kind", S.byKind)}${option("", S.groupNone)}</select>`;
    const sub = `<p>${esc(S.intro)}</p>`;
    // reading the bus is what fills the "FAM14" source
    const main = state.doc.installation?.buses?.length ? `<button class="chip primary" data-in-main="read">${esc(t.inst.busv.readBus)}</button>` : "";
    // a sender that is nowhere yet: its ID typed in or picked from the heard ones
    const add = state.doc.installation?.buses?.length ? this._bwButton() : "";
    if (!rows.length) return { sub, main, body: `${add}<div class="none">${esc(S.empty)}</div>` };
    const q = state.q.trim().toLowerCase();
    const shown = rows.filter(filters[filter]).filter((r) => !q || this._slFind(r).includes(q));
    const groupOf = (r) => (state.slGroup === "room" ? (r.kind === "ha" ? S.kinds.ha : r.room || S.noRoom) : state.slGroup === "kind" ? S.kinds[r.kind] : "");
    const groups = new Map();
    const order = (r) => [r.name ? 0 : 1, (r.name || "").toLowerCase(), r.id];
    for (const r of shown.sort((a, b) => { const x = order(a); const y = order(b); return x[0] - y[0] || x[1].localeCompare(y[1]) || x[2].localeCompare(y[2]); })) {
      const key = groupOf(r);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    // rooms by name, then the senders without a room, then Home Assistant's own
    const rank = (key) => (state.slGroup === "kind" ? KINDS.findIndex((k) => S.kinds[k] === key) : key === S.kinds.ha ? 2 : key === S.noRoom ? 1 : 0);
    const keys = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    const list = keys.map((key) => `${key ? `<div class="sl-group">${esc(key)} · ${groups.get(key).length}</div>` : ""}${groups.get(key).map((r) => this._slRow(r)).join("")}`).join("");
    const cols = `<div class="sl-cols" aria-hidden="true"><span>${esc(S.cols.id)}</span><span>${esc(S.cols.name)}</span><span>${esc(S.cols.kind)}</span><span>${esc(S.cols.uses)}</span><span>${esc(S.cols.src)}</span><span></span></div>`;
    const table = this._ulCard(`${cols}${list || `<p class="sl-none">${esc(this._t.inst.busv.fam.noneFound)}</p>`}`, this._ulFoot(S.count(shown.length, rows.length)), "sl-list");
    return { sub, main, body: `${add}${this._ulFilter({ chips, selects: group, search: this._ulSearch(S.search) })}${table}${this._slDialog(rows)}` };
  },

  _slFind(r) {
    return [r.id, plain(r.id), r.name, r.room, r.note, r.model, r.own?.device, ...r.uses.flatMap((u) => [u.name, u.role, u.detail])].filter(Boolean).join(" ").toLowerCase();
  },

  _slWhat(r) {
    // the kind of a sender and, below it, the type or what it does in the actuators
    const S = this._t.inst.sl;
    const roles = [...new Set(r.uses.map((u) => u.role).filter(Boolean))];
    const sub = r.kind === "ha" ? this._profile(r.own.profile) : r.model || roles.join(", ");
    return `<span class="sl-kind"><span class="sl-dot ${r.kind}"></span>${esc(S.kinds[r.kind])}</span>${sub ? `<span class="sl-sub">${esc(sub)}</span>` : ""}`;
  },

  _slSources(r) {
    const S = this._t.inst.sl;
    const list = r.kind === "ha" ? ["ha", "read"] : ["noted", "read"];
    const on = list.filter((x) => r.src.has(x));
    return `<span class="sl-src">${on.map((x) => `<i title="${esc(S.srcHint[x])}">${esc(S.src[x])}</i>`).join("") || "–"}</span>`;
  },

  _slRow(r) {
    const S = this._t.inst.sl;
    const name = r.kind === "ha"
      ? `${esc(r.name)}<span class="sl-sub">${esc(r.own.device)}</span>`
      : r.name ? `${esc(r.name)}${r.room ? `<span class="sl-sub">${esc(r.room)}</span>` : ""}` : `<span class="sl-unnamed">${esc(S.noName)}</span>`;
    const note = r.note ? `<span class="sl-sub sl-note" title="${esc(r.note)}">${esc(r.note)}</span>` : "";
    const uses = r.uses.length ? r.uses.map((u) => `<span class="tag" title="${esc([u.detail, u.role].filter(Boolean).join(" · "))}">${esc(u.name)}</span>`).join("") : `<span class="isub">${esc(S.nothing)}</span>`;
    const label = `${r.id || r.name}${r.name && r.id ? ` · ${r.name}` : ""}`;
    return `<div class="sl-row${r.kind !== "ha" && !r.name ? " attn" : ""}" role="button" tabindex="0" data-sl-row="${esc(r.key)}" aria-label="${esc(S.details(label))}"><span class="sl-id mono${r.kind === "ha" ? " ha" : ""}">${esc(r.id || "–")}</span><span>${name}${note}</span><span>${this._slWhat(r)}</span><span class="sl-uses">${uses}</span>${this._slSources(r)}<span class="sl-chev" aria-hidden="true">›</span></div>`;
  },

  _slDialog(rows) {
    const state = this._in;
    const r = state.slOpen ? rows.find((x) => x.key === state.slOpen) : null;
    if (!r) return "";
    const t = this._t;
    const S = t.inst.sl;
    const editable = r.kind !== "ha" && !r.device && r.id && r.gw;
    const draft = state.slDraft ?? { name: r.name, room: r.room, note: r.note };
    // a device keeps its note itself; a sender without one in an entry by hand
    const noted = editable || (r.kind !== "ha" && !!r.device);
    const rooms = [...new Set(this._slModel().map((x) => x.room).concat((state.doc.gateways ?? []).flatMap((g) => g.devices.map((d) => d.area))).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const field = (name, value, extra = "") => `<input data-sl-field="${name}" value="${esc(value)}" maxlength="80" autocomplete="off" ${extra}>`;
    const heard = r.heard ? S.heard(t.ago(Math.max(0, Math.round(this._now() / 1000 - r.heard.last))), r.heard.dbm) : S.notHeard;
    const about = r.kind === "ha"
      ? `<dt>${esc(S.name)}</dt><dd>${esc(S.ownHint(r.own.device, this._profile(r.own.profile)))}</dd>`
      : editable
        ? `<dt><label for="sl-name">${esc(S.name)}</label></dt><dd>${field("name", draft.name, `id="sl-name" placeholder="${esc(S.namePh)}"`)}</dd><dt><label for="sl-room">${esc(S.room)}</label></dt><dd>${field("room", draft.room, 'id="sl-room" list="sl-rooms"')}<datalist id="sl-rooms">${rooms.map((x) => `<option value="${esc(x)}">`).join("")}</datalist></dd>`
        : `<dt>${esc(S.name)}</dt><dd>${r.name ? esc(r.name) : `<span class="sl-unnamed">${esc(S.noName)}</span>`}${r.device ? `<span class="sl-sub">${esc(S.inHa)}</span>` : ""}</dd>${r.room ? `<dt>${esc(S.room)}</dt><dd>${esc(r.room)}</dd>` : ""}`;
    const note = noted
      ? `<dt><label for="sl-note">${esc(S.note)}</label></dt><dd><textarea data-sl-field="note" id="sl-note" rows="2" maxlength="${r.device ? 500 : 200}" placeholder="${esc(S.notePh)}">${esc(draft.note ?? "")}</textarea></dd>`
      : "";
    const what = `<dt>${esc(S.cols.kind)}</dt><dd>${this._slWhat(r)}</dd><dt>${esc(S.lastHeard)}</dt><dd>${esc(heard)}</dd><dt>${esc(S.cols.src)}</dt><dd>${this._slSources(r)}</dd>`;
    const uses = r.uses.length
      ? `<div class="tablewrap"><table class="itable"><thead><tr><th>${esc(S.channel)}</th><th>${esc(S.function)}</th><th>${esc(S.cols.src)}</th></tr></thead><tbody>${r.uses.map((u) => `<tr><td>${u.key ? `<a data-in-goto="${esc(u.key)}" tabindex="0">${esc(u.name)}</a>` : `<b>${esc(u.name)}</b>`}${u.detail ? `<div class="isub">${esc(u.detail)}</div>` : ""}</td><td>${esc(u.role || "–")}</td><td><span class="tag">${esc(u.read ? S.src.read : S.src[r.kind === "ha" ? "ha" : "noted"])}</span></td></tr>`).join("")}</tbody></table></div>`
      : `<p class="isub" style="margin:0">${esc(S.nothing)}</p>`;
    const acts = [
      r.device ? `<button class="chip" data-in-goto="${esc(r.device.d.key)}">${esc(S.openDevice)}</button>` : "",
      editable ? `<button class="chip" data-in-walldoc="${esc(r.id)}" data-in-gw="${esc(r.manual?.gw ?? r.gw)}" title="${esc(r.manual ? "" : this._t.inst.links.documentHint)}">${esc(r.manual ? S.showEntry : this._t.inst.links.document)}</button>` : "",
      r.id ? `<button class="chip" data-sl-telegrams="${esc(r.id)}">${esc(S.telegrams)}</button>` : "",
      r.id ? `<button class="chip" data-copy-id="${esc(r.id)}">${esc(t.copyId)}</button>` : "",
    ].join("");
    const title = `<span class="sl-id mono${r.kind === "ha" ? " ha" : ""}">${esc(r.id || r.name)}</span>${r.kind !== "ha" && r.name && r.id ? ` <span>${esc(r.name)}</span>` : ""}`;
    return `<div class="bv-scrim" data-sl-close></div><aside class="bv-drawer sl-dialog" role="dialog" aria-modal="true" aria-label="${esc(S.details(r.id || r.name))}"><div class="bv-dhead"><div class="bar"><h2 class="grow">${title}</h2><button class="bv-ibtn" data-sl-close title="${esc(S.close)}" aria-label="${esc(S.close)}">✕</button></div></div><div class="bv-dbody"><dl class="sl-dl">${about}${note}${what}</dl>${editable ? `<p class="isub" style="margin:0">${esc(S.nameHint)}</p>` : ""}<h3>${esc(S.switchesN(r.uses.length))}</h3>${uses}${r.id ? this._bwButton(r.id) : ""}<div class="sl-acts">${acts}</div></div>${noted ? `<div class="bv-dfoot"><span class="grow"></span><button class="chip" data-sl-close>${esc(t.inst.busv.cancel)}</button><button class="chip primary" data-sl-save>${esc(S.save)}</button></div>` : ""}</aside>`;
  },

  _slOpen(key) {
    Object.assign(this._in, { slOpen: key, slDraft: null });
    this._renderInstallation();
    const box = this.shadowRoot.querySelector("#installation .sl-dialog");
    (box?.querySelector('[data-sl-field="name"]') ?? box?.querySelector(".bv-ibtn"))?.focus();
  },

  // before the dialog goes away: true to go on, false to stay with what was typed
  _slGuard() {
    const state = this._in;
    const r = state.slOpen && state.slDraft ? this._slModel().find((x) => x.key === state.slOpen) : null;
    if (!r || Object.entries(state.slDraft).every(([name, value]) => value === (r[name] ?? ""))) return Promise.resolve(true);
    const B = this._t.inst.busv;
    return this._bvAsk({ title: B.discardTitle, ok: B.discardOk, cancel: B.keepEditing });
  },

  async _slDismiss() {
    if (await this._slGuard()) this._slClose();
  },

  _slClose() {
    const key = this._in.slOpen;
    Object.assign(this._in, { slOpen: "", slDraft: null });
    this._renderInstallation();
    if (key) this.shadowRoot.querySelector(`#installation [data-sl-row="${CSS.escape(key)}"]`)?.focus();
  },

  async _slSave() {
    // name and room of a sender Home Assistant does not hold: its entry by hand, made where none is
    const state = this._in;
    const r = this._slModel().find((x) => x.key === state.slOpen);
    if (!r) return;
    const box = this.shadowRoot.querySelector("#installation .sl-dialog");
    const value = (name) => (box?.querySelector(`[data-sl-field="${name}"]`)?.value ?? "").trim();
    const name = value("name");
    const room = value("room");
    const note = value("note");
    const all = state.doc.gateways ?? [];
    if (r.device) {
      if (note !== r.note) {
        try {
          await this._hass.callWS({ type: "enocean_eltako/set_note", entry_id: r.device.gw, device: r.device.d.key, text: note });
        } catch (err) {
          this._notice(this._t.doc.noteFailed);
          return;
        }
      }
      this._slClose();
      await this._loadInstallation();
      return;
    }
    let gw = r.manual ? all.find((g) => g.entry_id === r.manual.gw) : null;
    let entry = gw?.manual.find((m) => m.id === r.manual.id);
    if (!entry) {
      if (!name && !room && !note) return this._slClose();
      gw = all.find((g) => g.entry_id === r.gw) ?? all[0];
      if (!gw) return;
      entry = { id: Math.random().toString(36).slice(2, 10), name: "", address: r.id, function: "", bus_address: "", feedback_id: "", bus_power: "", kind: "taster", location: "", power: "", circuit: "", fuse: "", installed: "", model: "" };
      gw.manual = [...gw.manual, entry];
    }
    Object.assign(entry, { name, location: room, function: note });
    if (!(await this._instSaveManual(gw))) return;
    this._slClose();
    // the names of read senders come from the server: read the documentation again
    await this._loadInstallation();
  },

  _slClick(e) {
    // true when the click was this tab's
    const state = this._in;
    const filter = e.target.closest("[data-sl-filter]");
    if (filter) {
      state.slFilter = filter.dataset.slFilter;
      this._renderInstallation();
      return true;
    }
    if (e.target.closest("[data-sl-close]")) {
      this._slDismiss();
      return true;
    }
    if (e.target.closest("[data-sl-save]")) {
      this._slSave();
      return true;
    }
    // a way out of the dialog: ask first when something was typed
    const leave = e.target.closest(".sl-dialog :is([data-sl-telegrams], [data-in-goto], [data-in-walldoc])");
    if (leave && state.slDraft) {
      e.preventDefault();
      this._slGuard().then((go) => {
        if (!go) return;
        state.slDraft = null;
        this.shadowRoot.contains(leave) ? leave.click() : this._renderInstallation();
      });
      return true;
    }
    const telegrams = e.target.closest("[data-sl-telegrams]");
    if (telegrams) {
      Object.assign(state, { slOpen: "", slDraft: null });
      this._setText(telegrams.dataset.slTelegrams);
      this._setView("telegrams");
      return true;
    }
    if (e.target.closest("[data-in-goto], [data-in-walldoc]") && state.slOpen) Object.assign(state, { slOpen: "", slDraft: null });
    const row = e.target.closest("[data-sl-row]");
    if (row) {
      this._slOpen(row.dataset.slRow);
      return true;
    }
    return false;
  },

  _slInput(e) {
    // typing in the dialog keeps what was typed when the tab draws again
    if (!e.target.matches?.("[data-sl-field]")) return false;
    const box = e.target.closest(".sl-dialog");
    this._in.slDraft = Object.fromEntries([...box.querySelectorAll("[data-sl-field]")].map((input) => [input.dataset.slField, input.value]));
    return true;
  },

  _slChange(e) {
    if (!e.target.matches?.("[data-sl-group]")) return false;
    this._in.slGroup = e.target.value;
    this._renderInstallation();
    return true;
  },

  _slKey(e) {
    // true when the key was this tab's: a row opens with Enter or Space, the dialog is modal
    const row = e.target.closest?.("[data-sl-row]");
    if (row && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      this._slOpen(row.dataset.slRow);
      return true;
    }
    if (!this._in.slOpen || this._in.tab !== "senders") return false;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this._slDismiss();
      return true;
    }
    if (e.key === "Enter" && e.target.matches?.("input[data-sl-field]")) {
      e.preventDefault();
      this._slSave();
      return true;
    }
    if (e.key === "Enter" && e.target.matches?.("a[data-in-goto]")) {
      e.preventDefault();
      e.target.click();
      return true;
    }
    if (e.key !== "Tab") return false;
    const box = this.shadowRoot.querySelector("#installation .sl-dialog");
    const items = [...(box?.querySelectorAll(FOCUSABLE) ?? [])].filter((el) => el.offsetParent !== null);
    if (!items.length) return true;
    const at = items.indexOf(this.shadowRoot.activeElement);
    const wrap = e.shiftKey ? at <= 0 : at < 0 || at === items.length - 1;
    if (wrap) {
      e.preventDefault();
      items[e.shiftKey ? items.length - 1 : 0].focus();
    }
    return true;
  },
};
