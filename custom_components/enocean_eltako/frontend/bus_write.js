// Experimental: teach a sender into actuators, written over the FAM14's bus. A dialog of its own
// (choose the channels, see what will be written, confirm, progress, result) on top of the panel.
// It changes the memory of real actuators: nothing is sent before the box "I understand" is
// ticked and "Write" is pressed, and the command is never sent a second time by itself
// (resubscribe: false). Its methods belong to the bus view (bus.js).
//
// Entry points: _bwBlock(id) says why a sender cannot be written ("" when it can), _bwButton(id)
// is the button with that reason, _bwOpen(id, opener) opens the dialog; an empty id asks for the
// sender first.

const VERSION = new URL(import.meta.url).search;
const { esc } = await import(`./shared.js${VERSION}`);

const MAX_TARGETS = 64;
const HEARD_SHOWN = 100;
const FOR_HA = ["controller", "dim"]; // what only Home Assistant sends
const STOP_GRACE = 3000; // ms the result may follow an answer "no write runs"
const STAYS = ["running", "result", "failed"]; // these pages do not go by Esc or a click beside them

// The write under way, or its result until it is closed: kept here, so that it is there again
// when the panel is left and opened anew (the state is that of the dialog; `panel` shows it).
let kept = null;

const bare = (id) => String(id ?? "").replace(/[\s:-]/g, "").toUpperCase();
/** "fedcba98" or "FE-DC-BA-98" as the command takes it; "" for what is no sender ID. */
export const senderId = (text) => {
  const id = String(text ?? "").trim().toUpperCase();
  if (!/^[0-9A-F]{2}([-: ]?[0-9A-F]{2}){3}$/.test(id) || /^(0{8}|F{8})$/.test(bare(id))) return "";
  return bare(id).match(/../g).join("-");
};
const hex = (n) => n.toString(16).toUpperCase().padStart(2, "0");
const numbers = (mask) => [1, 2, 3, 4, 5, 6, 7, 8].filter((n) => mask & (1 << (n - 1)));

export const BW_STYLE = `
  .installation .bw-tag, #teachForm .bw-tag { font-size: calc(11px * var(--fs)); font-weight: 600; border-radius: 6px; padding: 1px 6px; background: var(--warn-soft); color: var(--warn); white-space: nowrap; }
  .installation .bw-entry { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
  .installation .bw-entry > .chip { display: inline-flex; align-items: center; gap: 8px; }
  .installation .bw-entry > .chip:disabled { opacity: .55; cursor: default; }
  .installation aside.bw-dialog:focus { outline: none; }
  .installation .bw-dialog p { margin: 0; }
  /* no overflow: hidden here: the dialog's body is a grid, which would squeeze such a box and cut off its rows */
  .installation .bw-group { border: 1px solid var(--line); border-radius: 10px; }
  .installation .bw-group > header { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: end; padding: 8px 12px; background: var(--soft); border-radius: 9px 9px 0 0; }
  .installation .bw-group > header b { flex: 1 1 120px; align-self: center; }
  .installation .bw-dialog label.bw-pick { display: grid; gap: 2px; font-size: calc(13px * var(--fs)); color: var(--muted); min-width: 0; }
  .installation .bv-dbody > label.bw-pick > input, .installation .bv-dbody > label.bw-pick > select { width: 100%; }
  @media (max-width: 600px) { .installation .bw-group > header label.bw-pick { flex: 1 1 100%; } .installation .bw-group > header select { width: 100%; } }
  .installation .bw-group label.bw-pick { display: grid; gap: 2px; font-size: calc(13px * var(--fs)); color: var(--muted); min-width: 0; max-width: 100%; }
  .installation .bw-dialog select, .installation .bw-dialog input:not([type="checkbox"]) { font: inherit; font-size: calc(14px * var(--fs)); color: var(--text); background: var(--surface); border: 1px solid var(--input-line); border-radius: 8px; padding: 0 10px; min-height: 36px; max-width: 100%; box-sizing: border-box; }
  .installation .bw-dev { padding: 8px 12px; border-top: 1px solid var(--line); background: var(--soft); }
  .installation label.bw-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 4px 10px; align-items: center; padding: 8px 12px; border-top: 1px solid var(--line); cursor: pointer; min-height: 28px; }
  .installation label.bw-row:has(input:disabled) { cursor: default; color: var(--muted); }
  .installation .bw-row input, .installation .bw-ok input { width: 18px; height: 18px; accent-color: var(--accent); margin: 0; }
  .installation .bw-what { display: grid; gap: 2px; border: 1px solid var(--line); border-radius: 10px; padding: 8px 12px; min-width: 0; }
  .installation .bw-bytes { font-size: calc(12px * var(--fs)); overflow-wrap: anywhere; }
  .installation .bw-warn { border-radius: 10px; background: var(--warn-soft); padding: 10px 12px; margin: 0; padding-left: 28px; display: grid; gap: 4px; }
  .installation label.bw-ok { display: flex; gap: 10px; align-items: center; font-weight: 500; cursor: pointer; }
  .installation .bw-error { border-radius: 10px; background: var(--bad-soft); padding: 10px 12px; }
  .installation .bw-state { display: flex; flex-wrap: wrap; gap: 4px 10px; justify-content: space-between; }
  .installation .bw-state .bad { color: var(--bad); font-weight: 600; }
  .installation .bw-state .warn { color: var(--warn); font-weight: 600; }
  .installation .bw-state .ok { color: var(--ok); font-weight: 600; }
  .installation .bw-dialog progress { width: 100%; height: 12px; accent-color: var(--accent); }
  .installation .bv-dfoot .chip:disabled { opacity: .5; cursor: default; }
`;

export const writeView = {
  // ---- what can be written --------------------------------------------------------------------

  // the buses that have a FAM14 gateway and a reading
  _bwBuses() {
    const doc = this._in.doc;
    return Object.keys(doc?.installation_fam14_gateways ?? {}).filter((id) => doc.installation_fam14?.[id]);
  },

  // Home Assistant's devices that send with this ID; `bus`: where it goes over a bus, else null
  _bwOwn(id) {
    return this._gateways.flatMap((gw) => (gw.radio_devices ?? []).flatMap((d) => (d.teach ?? []).filter((t) => bare(t.id) === bare(id)).map((t) => ({ name: d.device, profile: t.profile, bus: t.bus }))));
  },

  _bwBlock(id = "") {
    const doc = this._in.doc;
    if (!Object.keys(doc?.installation_fam14_gateways ?? {}).length) return "no_gateway";
    const buses = this._bwBuses();
    if (!buses.length) return "no_reading";
    const own = id ? this._bwOwn(id) : [];
    if (own.length) return own.some((x) => x.bus && buses.includes(x.bus.bus_id)) ? "" : "ha_no_bus";
    return buses.some((bus) => doc.installation_fam14[bus].devices.some((d) => d.write)) ? "" : "no_targets";
  },

  _bwButton(id = "") {
    const W = this._t.inst.busv.write;
    const blocked = this._bwBlock(id);
    const label = id ? W.open : W.openNew;
    return `<div class="bw-entry"><button class="chip" data-bw-open="${esc(id)}"${blocked ? " disabled" : ""}>${esc(label)} <span class="bw-tag">${esc(W.experimental)}</span></button>${blocked ? `<span class="isub">${esc(W.blocked[blocked])}</span>` : ""}</div>`;
  },

  // ---- opening and closing --------------------------------------------------------------------

  _bwOpen(id = "", opener = null) {
    this._bwRestore();
    if (this._bw) return;
    const sender = senderId(id);
    this._bw = { step: sender ? "targets" : "id", typed: "", sender: "", busId: "", busName: "", on: new Set(), fn: {}, key: {}, understood: false, run: null, results: null, sent: [], error: "", opener };
    if (sender) this._bwSender(sender);
    this._bwMount();
  },

  _bwMount() {
    this._bw.panel = this;
    const host = document.createElement("div");
    host.className = "installation bw-host";
    const root = this.shadowRoot;
    // as with the other dialogs of the panel: what is behind it takes no focus and no clicks
    this._bw.behind = [...root.children].filter((el) => !el.hasAttribute("inert"));
    this._bw.behind.forEach((el) => el.setAttribute("inert", ""));
    root.appendChild(host);
    host.addEventListener("click", (e) => this._bwClick(e));
    host.addEventListener("change", (e) => this._bwChange(e));
    host.addEventListener("input", (e) => this._bwInput(e));
    host.addEventListener("keydown", (e) => this._bwKey(e));
    this._bw.host = host;
    this._bwRender();
  },

  // called when the panel is shown: a write that was left is shown again
  _bwRestore() {
    const bw = kept;
    if (!bw || !this._ready || !this._t || bw.panel === this) return;
    if (bw.connection !== this._hass?.connection) {
      kept = null; // another Home Assistant: nothing of it
      return;
    }
    bw.host.remove();
    bw.behind.forEach((el) => el.removeAttribute("inert"));
    bw.panel._bw = null;
    Object.assign(bw, { opener: null, drawn: "" });
    this._bw = bw;
    this._bwMount();
    if (bw.step === "result") this._loadInstallation();
  },

  _bwClose() {
    const bw = this._bw;
    // while it writes the dialog stays: the progress and the stop button must not get lost
    if (!bw || bw.step === "running") return;
    this._bw = null;
    if (kept === bw) kept = null;
    bw.host.remove();
    bw.behind.forEach((el) => el.removeAttribute("inert"));
    bw.opener?.isConnected && bw.opener.focus();
  },

  _bwSender(sender) {
    const bw = this._bw;
    const own = this._bwOwn(sender);
    const buses = own.length ? this._bwBuses().filter((id) => own.some((x) => x.bus?.bus_id === id)) : this._bwBuses().filter((id) => this._in.doc.installation_fam14[id].devices.some((d) => d.write));
    Object.assign(bw, { sender, ha: own.length > 0, step: "targets", buses });
    this._bwChooseBus(buses.includes(this._in.bus.id) ? this._in.bus.id : buses[0] ?? "");
  },

  // the ticks belong to a bus; Home Assistant's own sender has one place there: ticked already
  _bwChooseBus(busId) {
    const bw = this._bw;
    Object.assign(bw, { busId, on: new Set() });
    for (const x of this._bwOwn(bw.sender)) if (x.bus?.bus_id === busId) bw.on.add(`${x.bus.address}:${x.bus.channels}`);
  },

  _bwName(id) {
    const own = this._bwOwn(id)[0];
    if (own) return `${own.name} · ${this._profile(own.profile)}`;
    return this._in.doc?.installation_sender_names?.[id]?.name ?? "";
  },

  // ---- the channels ---------------------------------------------------------------------------

  // the actuators of the chosen bus this sender can go to, by type, with the chosen function
  _bwGroups() {
    const bw = this._bw;
    const reading = this._in.doc.installation_fam14?.[bw.busId];
    if (!reading) return [];
    const own = bw.ha ? this._bwOwn(bw.sender).filter((x) => x.bus?.bus_id === bw.busId) : [];
    const v = this._bv();
    const F = this._t.inst.busv.fam;
    const groups = new Map();
    for (const d of reading.devices) {
      if (!d.write) continue;
      const fixed = own.filter((x) => x.bus.address === d.address);
      if (bw.ha && !fixed.length) continue;
      const type = d.model || d.code;
      const functions = d.write.functions.filter((f) => (bw.ha ? fixed.some((x) => x.bus.function === f.id) : !FOR_HA.includes(f.id)));
      if (!functions.length) continue;
      // Home Assistant's senders differ per actuator: each its own group
      const id = bw.ha ? `${type}@${d.address}` : type;
      if (!groups.has(id)) {
        const fn = functions.find((f) => f.id === bw.fn[id]) ?? functions[0];
        const keys = bw.ha ? [fixed.find((x) => x.bus.function === fn.id).bus.key] : fn.keys;
        const key = keys.includes(bw.key[id]) ? bw.key[id] : keys[0];
        groups.set(id, { id, type, functions, fn, keys, key, rows: [] });
      }
      const g = groups.get(id);
      const at = v.byId.get(d.module);
      const name = (n) => {
        const c = at?.first_address === d.address ? at.channels.find((x) => x.n === n) : null;
        const named = c && !c.unused ? this._bvChannel(v, at, c) : null;
        return (named && (named.ha || named.hand || c.name) ? named.name : d.matches?.find((x) => x.n === n)?.name) || F.channelN(n);
      };
      const every = (1 << d.write.channels) - 1;
      const masks = g.fn.all_channels ? [every] : numbers(every).map((n) => 1 << (n - 1)).filter((m) => !bw.ha || fixed.some((x) => x.bus.channels === m));
      for (const mask of masks) {
        const ns = numbers(mask);
        const taught = (d.senders ?? []).filter((s) => bare(s.id) === bare(bw.sender) && s.key === g.key);
        // what the actuator does with it: one channel needs no mask (a dimmer keeps something else there)
        const covers = (s) => (d.write.channels === 1 ? every : s.channels);
        const covered = taught.filter((s) => s.function === g.fn.number).reduce((m, s) => m | covers(s), 0);
        const state = (covered & mask) === mask ? "present" : taught.some((s) => s.function !== g.fn.number && covers(s) & mask) ? "conflict" : "";
        const key = `${d.address}:${mask}`;
        const checked = state === "present" || (!state && bw.on.has(key));
        g.rows.push({ key, d, mask, state, checked, name: ns.map(name).join(" + "), address: ns.map((n) => d.address + n - 1).join(", "), channels: ns });
      }
    }
    return [...groups.values()].filter((g) => g.rows.length);
  },

  // one target per actuator: its channels in one mask, so that it is read only once
  _bwTargets(groups) {
    return groups.flatMap((g) => {
      const byAddress = new Map();
      for (const r of g.rows) {
        if (r.state || !r.checked) continue;
        const t = byAddress.get(r.d.address) ?? { address: r.d.address, channels: 0, function: g.fn.id, key: g.key };
        t.channels |= r.mask;
        byAddress.set(r.d.address, t);
      }
      return [...byAddress.values()].map((target) => ({ target, g, rows: g.rows.filter((r) => r.d.address === target.address && r.checked && !r.state) }));
    });
  },

  _bwFunction(type, id) {
    const W = this._t.inst.busv.write;
    // a shutter's direction buttons open and close instead of switching
    return (String(type).startsWith("FSB") ? W.functions[`${id}Shutter`] : null) ?? W.functions[id] ?? id;
  },

  _bwKeyName(key) {
    const W = this._t.inst.busv.write;
    return W.keys[key] ?? W.keyN(key);
  },

  // ---- the dialog -----------------------------------------------------------------------------

  _bwRender() {
    const bw = this._bw;
    if (!bw) return;
    const W = this._t.inst.busv.write;
    let active = null;
    try {
      active = this.shadowRoot.activeElement;
    } catch (err) {
      // the panel is not in the page at the moment (happy-dom throws here)
    }
    const focus = active && bw.host.contains(active) ? [...active.attributes].filter((a) => a.name.startsWith("data-bw")).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join("") : "";
    const scroll = bw.host.querySelector(".bv-dbody")?.scrollTop ?? 0;
    const same = bw.drawn === bw.step;
    bw.drawn = bw.step;
    const page = this[{ id: "_bwIdStep", targets: "_bwTargetStep", confirm: "_bwConfirmStep", running: "_bwRunStep", result: "_bwResultStep", failed: "_bwFailStep" }[bw.step]]();
    const close = bw.step === "running" ? "" : `<button class="bv-ibtn" data-bw-do="close" title="${esc(W.close)}" aria-label="${esc(W.close)}">✕</button>`;
    const who = bw.sender ? `<div class="isub"><span class="mono">${esc(bw.sender)}</span>${this._bwName(bw.sender) ? ` · ${esc(this._bwName(bw.sender))}` : ""}</div>` : "";
    // from the confirmation on: which bus, where there are several
    const bus = bw.busName && !["id", "targets"].includes(bw.step) ? `<div class="isub" data-bw-busname>${esc(this._t.inst.busv.bus)}: <b>${esc(bw.busName)}</b></div>` : "";
    const title = W.titles[bw.step];
    bw.host.innerHTML = `<div class="bv-scrim" data-bw-do="dismiss"></div><aside class="bv-drawer bw-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1"><div class="bv-dhead"><div class="bar"><h2 class="grow">${esc(title)} <span class="bw-tag">${esc(W.experimental)}</span></h2>${close}</div>${who}${bus}</div><div class="bv-dbody">${page.body}</div><div class="bv-dfoot">${page.foot}</div></aside>`;
    if (same) bw.host.querySelector(".bv-dbody").scrollTop = scroll;
    const again = same && focus ? bw.host.querySelector(focus) : null;
    if (bw.host.isConnected) (again && !again.disabled ? again : bw.host.querySelector("aside")).focus();
  },

  _bwBack(label = this._t.inst.busv.write.close, act = "close") {
    return `<button class="chip" data-bw-do="${act}">${esc(label)}</button><span class="grow"></span>`;
  },

  _bwIdStep() {
    const W = this._t.inst.busv.write;
    const names = this._in.doc.installation_sender_names ?? {};
    const heard = new Map();
    for (const gw of this._in.doc.gateways ?? []) {
      for (const h of gw.heard ?? []) {
        const id = senderId(h.id);
        const last = Date.parse(h.last) || 0;
        if (id && !(heard.get(id)?.last >= last)) heard.set(id, { id, last });
      }
    }
    const options = [...heard.values()].sort((a, b) => b.last - a.last).slice(0, HEARD_SHOWN).map((h) => {
      const name = names[h.id]?.name;
      return `<option value="${h.id}">${esc(`${h.id}${name ? ` · ${name}` : ""} · ${this._t.ago(Math.max(0, Math.round((this._now() - h.last) / 1000)))}`)}</option>`;
    }).join("");
    const blocked = this._bwBlock();
    const id = senderId(this._bw.typed);
    const body = `${blocked ? `<p class="bw-error" role="alert">${esc(W.blocked[blocked])}</p>` : ""}<p>${esc(W.idHint)}</p>
      <label class="bw-pick">${esc(W.idField)} <input data-bw-id class="mono" value="${esc(this._bw.typed)}" placeholder="FE-DC-BA-98" maxlength="11" autocomplete="off" spellcheck="false"></label>
      ${options ? `<label class="bw-pick">${esc(W.heard)} <select data-bw-heard><option value="">${esc(W.choose)}</option>${options}</select></label>` : ""}`;
    return { body, foot: `${this._bwBack()}<button class="chip primary" data-bw-do="id"${id && !blocked ? "" : " disabled"}>${esc(W.next)}</button>` };
  },

  _bwTargetStep() {
    const bw = this._bw;
    const W = this._t.inst.busv.write;
    const blocked = this._bwBlock(bw.sender);
    if (blocked) return { body: `<p class="bw-error" role="alert">${esc(W.blocked[blocked])}</p>`, foot: this._bwBack() };
    const groups = this._bwGroups();
    const targets = this._bwTargets(groups);
    const v = this._bv();
    const buses = bw.buses.length > 1 ? `<div class="bv-bar"><span class="isub">${esc(this._t.inst.busv.bus)}:</span>${bw.buses.map((id) => {
      const bus = v.buses.find((b) => b.id === id);
      return `<button class="ul-chip" data-bw-bus="${esc(id)}" aria-pressed="${id === bw.busId}">${esc(bus ? this._bvBusName(v, bus) : id)}</button>`;
    }).join("")}</div>` : "";
    const unread = this._in.doc.installation_fam14[bw.busId]?.devices.some((d) => d.write && !d.senders);
    const option = (value, text, chosen) => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${esc(text)}</option>`;
    const list = groups.map((g) => {
      const fn = bw.ha
        ? `<span class="isub">${esc(this._bwFunction(g.type, g.fn.id))}${g.key ? ` · ${esc(this._bwKeyName(g.key))}` : ""}</span>`
        : `<label class="bw-pick">${esc(W.function)} <select data-bw-fn="${esc(g.id)}">${g.functions.map((f) => option(f.id, this._bwFunction(g.type, f.id), g.fn.id)).join("")}</select></label>${g.keys.length > 1 ? `<label class="bw-pick">${esc(W.key)} <select data-bw-key="${esc(g.id)}">${g.keys.map((k) => option(k, this._bwKeyName(k), g.key)).join("")}</select></label>` : ""}`;
      // several actuators of a type share the choice above; where one has several rows, each gets its own heading
      const devices = [...new Set(g.rows.map((r) => r.d))];
      const divided = devices.length > 1 && g.rows.length > devices.length;
      const heading = (d) => `<div class="bw-dev"><b>${esc(g.type)}</b> <span class="isub">${esc(W.at(`${d.address}–${d.address + d.write.channels - 1}`))}</span></div>`;
      const rows = g.rows.map((r, i) => `${divided && r.d !== g.rows[i - 1]?.d ? heading(r.d) : ""}<label class="bw-row"><input type="checkbox" data-bw-row="${r.key}"${r.checked ? " checked" : ""}${r.state ? " disabled" : ""}><span><b>${esc(r.name)}</b> <span class="isub">${esc(W.at(r.address))}</span></span>${r.state ? `<span class="tag${r.state === "conflict" ? " warn" : ""}">${esc(W.listed[r.state])}</span>` : "<span></span>"}</label>`).join("");
      return `<section class="bw-group" data-bw-group="${esc(g.id)}"><header><b>${esc(g.type)}${g.fn.all_channels ? ` <span class="isub">${esc(W.allChannels)}</span>` : ""}${devices.length > 1 ? ` <span class="isub">${esc(W.devicesN(devices.length))}</span>` : ""}</b>${fn}</header>${rows}</section>`;
    }).join("");
    const body = `<p>${esc(bw.ha ? W.haHint : W.targetsHint)}</p>${buses}${unread ? `<p class="bv-note">${esc(W.unread)}</p>` : ""}${list || `<p class="isub">${esc(W.blocked.no_targets)}</p>`}${targets.length > MAX_TARGETS ? `<p class="bw-error" role="alert">${esc(W.tooMany(MAX_TARGETS))}</p>` : ""}`;
    const ok = targets.length && targets.length <= MAX_TARGETS;
    return { body, foot: `${this._bwBack()}<span class="isub">${esc(W.chosen(targets.length))}</span><button class="chip primary" data-bw-do="confirm"${ok ? "" : " disabled"}>${esc(W.next)}</button>` };
  },

  _bwConfirmStep() {
    const bw = this._bw;
    const W = this._t.inst.busv.write;
    const id = bare(bw.sender).match(/../g).join(" ");
    const list = bw.sent.map(({ target, g, rows }) => {
      // the eight bytes of each new row, as they will stand in the actuator
      const lines = rows.map((r) => `<span class="bw-bytes">${esc(`${r.name} (${W.at(r.address)})`)}: <span class="mono">${id} ${hex(g.key)} ${hex(g.fn.number)} ${hex(r.d.write.channels === 1 ? 0 : r.mask)} 00</span></span>`).join("");
      return `<div class="bw-what" data-bw-target="${target.address}"><b>${esc(g.type)} · ${esc(W.at(target.address))}</b><span>${esc(this._bwFunction(g.type, g.fn.id))} (${esc(W.number(g.fn.number))})${g.key ? ` · ${esc(this._bwKeyName(g.key))}` : ""}</span>${lines}</div>`;
    }).join("");
    const body = `<p>${esc(W.confirmHint)}</p>${list}<ul class="bw-warn">${W.warnings.map((text) => `<li>${esc(text)}</li>`).join("")}</ul>
      <label class="bw-ok"><input type="checkbox" data-bw-ok${bw.understood ? " checked" : ""}> ${esc(W.understood)}</label>`;
    return { body, foot: `${this._bwBack(W.back, "back")}<button class="chip primary" data-bw-do="write"${bw.understood ? "" : " disabled"}>${esc(W.write)}</button>` };
  },

  _bwActuator(address) {
    const W = this._t.inst.busv.write;
    const found = this._bw.sent.find((x) => x.target.address === address);
    return `${found ? `${found.g.type} · ` : ""}${W.at(address)}`;
  },

  _bwRunStep() {
    const bw = this._bw;
    const W = this._t.inst.busv.write;
    const run = bw.run;
    const what = run.address == null ? W.starting : W.writing(run.index, run.total, this._bwActuator(run.address));
    const body = `<p role="status"><b>${esc(what)}</b></p><progress value="${Math.max(0, run.index - 1)}" max="${run.total}" aria-label="${esc(what)}"></progress>
      <p class="isub">${esc(W.keepOpen)}</p>${run.stopping ? `<p role="status">${esc(W.stopping)}</p>` : ""}${run.stopError ? `<p class="bw-error" role="alert">${esc(W.stopFailed)}</p>` : ""}`;
    return { body, foot: `<span class="grow"></span><button class="chip" data-bw-do="stop"${run.stopping ? " disabled" : ""}>${esc(W.stop)}</button>` };
  },

  _bwResultStep() {
    const bw = this._bw;
    const W = this._t.inst.busv.write;
    const tone = { written: "ok", present: "", conflict: "warn", full: "warn", write_failed: "bad", not_run: "warn" };
    const list = bw.results.map((result) => {
      const sent = bw.sent.find((x) => x.target.address === result.address);
      // more rows read back than channels were written: the failed one's row is there after all
      const there = result.status === "write_failed" && (result.written?.length ?? 0) > Object.values(result.channels).filter((state) => state === "written").length;
      const channels = Object.entries(result.channels).map(([mask, state]) => {
        const name = sent?.g.rows.find((r) => r.d.address === result.address && r.mask === Number(mask))?.name ?? numbers(Number(mask)).map((n) => this._t.inst.busv.fam.channelN(n)).join(" + ");
        return `<div class="bw-state" data-bw-result="${result.address}:${esc(mask)}"><span>${esc(name)}</span><span class="${tone[state] ?? "warn"}">${esc((there && state === "write_failed" ? W.there.channel : W.results[state]) ?? state)}</span></div>`;
      }).join("");
      const status = result.status === "done" ? "" : `<span class="${result.status === "write_failed" ? "bw-error" : "tag warn"}">${esc((there ? W.there.status : W.status[result.status]) ?? result.status)}</span>`;
      const rows = result.written?.length ? `<span class="isub">${esc(W.rows(result.written.map((x) => x.row).join(", ")))}</span>` : "";
      return `<div class="bw-what"><b>${esc(this._bwActuator(result.address))}</b>${status}${channels}${rows}</div>`;
    }).join("");
    return { body: list, foot: `<span class="grow"></span><button class="chip primary" data-bw-do="close">${esc(W.done)}</button>` };
  },

  _bwFailStep() {
    const W = this._t.inst.busv.write;
    const body = `<p class="bw-error" role="alert">${esc(W.errors[this._bw.error] ?? W.errors.other)}</p>`;
    return { body, foot: `${this._bwBack()}` };
  },

  // ---- writing --------------------------------------------------------------------------------

  async _bwWrite() {
    const bw = this._bw;
    if (!bw || bw.step !== "confirm" || !bw.understood) return;
    const conn = this._hass.connection;
    // without a connection the frontend would hold the command back and send it later
    if (conn.connected === false) {
      Object.assign(bw, { step: "failed", error: "not_sent", understood: false });
      this._bwRender();
      return;
    }
    const run = { index: 0, total: bw.sent.length, address: null, stopping: false, busId: bw.busId };
    Object.assign(bw, { step: "running", run, understood: false, connection: conn });
    kept = bw;
    let sub = null;
    // bw.panel, not this: the panel may have been opened anew meanwhile
    const current = () => bw.panel._bw === bw && bw.run === run && bw.step === "running";
    const end = (changes) => {
      if (!current()) return;
      clearTimeout(run.timer);
      conn.removeEventListener?.("disconnected", lost);
      Object.assign(bw, changes);
      bw.panel._bwRender();
    };
    run.end = end;
    // the command is not sent again after a reconnect, so no answer will come any more
    const lost = () => end({ step: "failed", error: "connection_lost" });
    const event = (e) => {
      if (!current()) return;
      if (e.type === "progress") {
        Object.assign(run, { index: e.index, total: e.total, address: e.address });
        bw.panel._bwRender();
        return;
      }
      if (e.type === "done") {
        if (bw.panel._in.doc) bw.panel._bvTakeDoc(e);
        bw.panel._loadInstallation(); // the links show what was written too
        end({ step: "result", results: e.results });
      } else end({ step: "failed", error: e.code in this._t.inst.busv.write.errors ? e.code : "other" });
      sub?.then((unsubscribe) => unsubscribe()).catch(() => {});
    };
    this._bwRender();
    conn.addEventListener?.("disconnected", lost);
    try {
      sub = conn.subscribeMessage(event, {
        type: "enocean_eltako/installation/write_senders",
        bus_id: bw.busId,
        sender: bw.sender,
        targets: bw.sent.map((x) => x.target),
        confirmed: true,
      // never again by itself: a write needs a yes of its own each time
      }, { resubscribe: false });
      await sub;
    } catch (err) {
      const errors = this._t.inst.busv.write.errors;
      // the frontend's own errors have numbers as codes: the connection
      end({ step: "failed", error: typeof err?.code !== "string" ? "connection_lost" : err.code in errors ? err.code : "other" });
    }
  },

  async _bwStop() {
    const bw = this._bw;
    const run = bw?.run;
    if (!run || run.stopping) return;
    Object.assign(run, { stopping: true, stopError: false });
    this._bwRender();
    let answer;
    try {
      answer = await this._hass.callWS({ type: "enocean_eltako/installation/stop_write", bus_id: run.busId });
    } catch (err) {
      Object.assign(run, { stopping: false, stopError: true });
      // bw.panel, not this: the panel may have been opened anew meanwhile
      if (bw.panel._bw === bw && bw.run === run && bw.step === "running") bw.panel._bwRender();
      return;
    }
    // no write runs there any more: its result is on the way, or never comes
    if (answer?.stopping === false) run.timer = setTimeout(() => run.end({ step: "failed", error: "cancelled" }), this._bwGrace ?? STOP_GRACE);
  },

  // ---- events ---------------------------------------------------------------------------------

  _bwClick(e) {
    const bw = this._bw;
    const bus = e.target.closest("[data-bw-bus]");
    if (bus) {
      if (bus.dataset.bwBus !== bw.busId) this._bwChooseBus(bus.dataset.bwBus);
      this._bwRender();
      return;
    }
    const act = e.target.closest("[data-bw-do]");
    if (!act || act.disabled) return;
    const what = act.dataset.bwDo;
    if (what === "close") this._bwClose();
    else if (what === "dismiss") {
      if (!STAYS.includes(bw.step)) this._bwClose();
    }
    else if (what === "id") {
      this._bwSender(senderId(bw.typed));
      this._bwRender();
    } else if (what === "confirm") {
      // what is shown on the next page is what gets written, word for word
      const v = this._bv();
      const found = v.buses.find((b) => b.id === bw.busId);
      Object.assign(bw, { sent: this._bwTargets(this._bwGroups()), step: "confirm", understood: false, busName: v.buses.length > 1 && found ? this._bvBusName(v, found) : "" });
      this._bwRender();
    } else if (what === "back") {
      Object.assign(bw, { step: "targets", understood: false });
      this._bwRender();
    } else if (what === "write") this._bwWrite();
    else if (what === "stop") this._bwStop();
  },

  _bwChange(e) {
    const bw = this._bw;
    const d = e.target.dataset;
    if (d.bwRow) e.target.checked ? bw.on.add(d.bwRow) : bw.on.delete(d.bwRow);
    else if (d.bwFn) bw.fn[d.bwFn] = e.target.value;
    else if (d.bwKey) bw.key[d.bwKey] = Number(e.target.value);
    else if ("bwOk" in d) bw.understood = e.target.checked;
    else if ("bwHeard" in d && e.target.value) bw.typed = e.target.value;
    else return;
    this._bwRender();
  },

  _bwInput(e) {
    if (!("bwId" in e.target.dataset)) return;
    this._bw.typed = e.target.value;
    // without drawing again: the cursor stays
    this._bw.host.querySelector('[data-bw-do="id"]').disabled = !senderId(e.target.value) || Boolean(this._bwBlock());
  },

  _bwKey(e) {
    // the dialog's keys are its own: nothing behind it may act on them
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      if (!STAYS.includes(this._bw.step)) this._bwClose();
    } else if (e.key === "Enter" && "bwId" in e.target.dataset) {
      e.preventDefault();
      this._bw.host.querySelector('[data-bw-do="id"]').click();
    } else if (e.key === "Tab") this._bvTrapTab(e, this._bw.host.querySelector("aside"));
  },
};
