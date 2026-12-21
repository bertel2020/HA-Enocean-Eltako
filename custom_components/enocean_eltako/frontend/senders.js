// The senders taught into the actuators, as read through the FAM14: the progress of a reading,
// the overview by device and by sender, the names given to unknown senders, and what the
// documentation and its printout show of them. Its methods belong to the bus view (bus.js).

const VERSION = new URL(import.meta.url).search;
const { esc } = await import(`./shared.js${VERSION}`);

const ADDRESSES = 126;
const duration = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const kindOf = (s, who) => (who?.profile ? "ha" : s.id.startsWith("00-00-") ? "bus" : "radio");

export const SENDERS_STYLE = `
  .installation .bv-steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin: 0; padding: 0; list-style: none; }
  .installation .bv-steps li { border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; display: grid; }
  .installation .bv-steps li.done { background: var(--ok-soft); border-color: transparent; }
  .installation .bv-steps li.now { background: var(--accent-soft); border-color: var(--accent); }
  .installation .bv-progress progress { width: 100%; height: 12px; accent-color: var(--accent); }
  .installation .bv-progress { display: grid; gap: 8px; }
  .installation .bv-spin { display: inline-block; width: 10px; height: 10px; margin-right: 6px; border-radius: 50%; border: 2px solid var(--accent); border-right-color: transparent; animation: bv-spin .8s linear infinite; }
  @keyframes bv-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .installation .bv-spin { animation: none; } }
  .installation .bv-stiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
  .installation .bv-stile { border: 1px solid var(--line); border-radius: 10px; padding: 8px 12px; }
  .installation .bv-stile strong { display: block; font-size: calc(20px * var(--fs)); font-weight: 500; }
  .installation .bv-stile.warn { background: var(--warn-soft); border-color: var(--warn-line); }
  .installation .bv-sdev { border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  .installation .bv-sdev > header { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 12px; background: var(--soft); }
  .installation .bv-sdev > header .isub { flex: 1; }
  .installation .bv-sch { display: grid; grid-template-columns: minmax(140px, 220px) minmax(0, 1fr); gap: 6px 12px; padding: 8px 12px; border-top: 1px solid var(--line); }
  .installation .bv-sch > div:first-child { display: grid; align-content: start; }
  @media (max-width: 600px) { .installation .bv-sch { grid-template-columns: 1fr; } }
  .installation .bv-schips { display: flex; flex-wrap: wrap; gap: 6px; align-items: start; }
  .installation .bv-s { display: grid; border: 1px solid var(--line); border-radius: 9px; padding: 3px 10px; }
  .installation .bv-s.ha { background: var(--accent-soft); border-color: var(--accent); }
  .installation .bv-s.miss { background: var(--warn-soft); border: 1px dashed var(--warn); }
  .installation .bv-s.miss .isub { color: var(--warn); }
  .installation .bv-sid { font-size: calc(13.5px * var(--fs)); font-weight: 600; letter-spacing: .02em; }
  .installation .bv-s.ha .bv-sid { color: var(--accent); }
  .installation .bv-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: center; }
  .installation .bv-legend > span { display: inline-flex; gap: 6px; align-items: center; }
  .installation .bv-legend .bv-s { display: inline-block; width: 18px; height: 12px; padding: 0; border-radius: 4px; }
  .installation .bv-ulist { border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  .installation .bv-ucols, .installation .bv-urow { display: grid; grid-template-columns: 64px minmax(0, 1.1fr) 48px minmax(0, 1.8fr) 160px 32px; gap: 6px 12px; align-items: center; padding: 8px 12px; }
  .installation .bv-ucols { background: var(--soft); font-size: calc(12px * var(--fs)); font-weight: 500; color: var(--muted); }
  .installation .bv-udev { border-top: 1px solid var(--line); }
  .installation .bv-urow.can { cursor: pointer; }
  .installation .bv-urow.can:hover, .installation .bv-udev.open > .bv-urow { background: var(--soft); }
  .installation .bv-udev.open > .bv-urow { border-bottom: 1px solid var(--line); }
  .installation .bv-udev.attn > .bv-urow { box-shadow: inset 4px 0 0 var(--warn); }
  .installation .bv-uaddr { font-weight: 500; }
  .installation .bv-ustate { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
  .installation .bv-utoggle { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 8px; background: none; color: var(--muted); cursor: pointer; }
  .installation .bv-utoggle:hover { background: var(--neutral-soft, var(--line)); }
  .installation .bv-utoggle svg { width: 20px; height: 20px; transition: transform .15s; }
  .installation .bv-utoggle[aria-expanded="true"] svg { transform: rotate(90deg); }
  @media (prefers-reduced-motion: reduce) { .installation .bv-utoggle svg { transition: none; } }
  .installation .bv-uch { display: grid; grid-template-columns: 64px minmax(0, 220px) minmax(0, 1fr); gap: 6px 12px; padding: 8px 12px; align-items: start; }
  .installation .bv-uch + .bv-uch { border-top: 1px dashed var(--line); }
  .installation .bv-uch .bv-uaddr { font-weight: 400; padding-top: 2px; }
  .installation .bv-uname { display: grid; }
  .installation .bv-uch.off .bv-uname b { font-weight: 400; color: var(--muted); }
  @media (max-width: 600px) {
    .installation .bv-ucols { display: none; }
    .installation .bv-urow { grid-template-columns: auto minmax(0, 1fr) 32px; grid-template-areas: "addr type tog" "doc doc doc" "state state state"; }
    .installation .bv-urow .bv-uaddr { grid-area: addr; } .installation .bv-urow .bv-utype { grid-area: type; } .installation .bv-urow .bv-uver { display: none; }
    .installation .bv-urow .bv-udoc { grid-area: doc; } .installation .bv-urow .bv-ustate { grid-area: state; justify-content: flex-start; } .installation .bv-urow .bv-utog { grid-area: tog; }
    .installation .bv-uch { grid-template-columns: auto minmax(0, 1fr); } .installation .bv-uch .bv-schips { grid-column: 1 / -1; }
  }
  .installation .bv-srow { display: grid; grid-template-columns: minmax(150px, 1.2fr) minmax(120px, 1fr) minmax(0, 1.6fr); gap: 6px 12px; padding: 8px 0; border-top: 1px solid var(--line); align-items: start; }
  @media (max-width: 600px) { .installation .bv-srow { grid-template-columns: 1fr; } }
  .installation .bv-sfind, .installation .bv-sname { font: inherit; font-size: calc(13px * var(--fs)); padding: 6px 9px; border: 1px solid var(--input-line); border-radius: 8px; background: var(--surface); color: var(--text); min-width: 0; }
  .installation .bv-sfind { width: min(100%, 260px); }
`;

export const sendersView = {
  // ---- while it reads ---------------------------------------------------------------------------

  // the devices a reading leaves out when it reads the senders: their memory layout is not known
  _bvSkipped(seen) {
    return (seen?.devices ?? []).filter((d) => d.senders_readable === false);
  },

  _bvSkippedList(seen, v = null) {
    const F = this._t.inst.busv.fam;
    return this._bvSkipped(seen).map((d) => {
      const at = v?.byId.get(d.module);
      const name = at?.name && at.name !== d.model ? `${at.name} · ` : "";
      return `${name}${F.skippedDevice(d.model || `${F.unknown} ${d.code}`, d.address)}`;
    }).join(", ");
  },

  _bvProgress(run, seen) {
    const F = this._t.inst.busv.fam;
    const senders = run.phase === "senders";
    const skipped = senders ? this._bvSkipped(seen).length : 0;
    const step = (n, title, sub, state) => `<li class="${state}"${state === "now" ? ' aria-current="step"' : ""}><b>${state === "now" ? '<span class="bv-spin"></span>' : state === "done" ? "✓ " : ""}${esc(title)}</b><span class="isub">${esc(sub)}</span></li>`;
    const found = senders ? run.devices : run.found;
    const steps = [
      step(1, F.stepBase, run.address || senders ? F.stepBaseDone : F.stepBaseNow, run.address || senders ? "done" : "now"),
      step(2, F.stepDevices, F.stepFound(found ?? 0), senders ? "done" : run.address ? "now" : ""),
      run.wanted ? step(3, F.stepSenders, senders ? [F.stepOf(run.index, run.total), skipped ? F.stepSkipped(skipped) : ""].filter(Boolean).join(" · ") : "", senders ? "now" : "") : "",
    ].join("");
    const max = senders ? run.total : ADDRESSES;
    const value = senders ? run.index - 1 : run.address;
    const what = senders ? F.readingSenders(run.index, run.total, run.address) : F.reading(run.address, run.found);
    const so = Object.values(run.done ?? {}).reduce((a, b) => a + b, 0);
    return `<div class="bv-progress"><ol class="bv-steps">${steps}</ol>
      <div class="bv-bar"><b role="status">${esc(what)}</b><span class="bv-grow"></span>${senders ? `<span class="isub">${esc(F.sendersSoFar(so))}</span>` : ""}</div>
      <progress value="${value}" max="${max}" aria-label="${esc(what)}"></progress>
      ${skipped ? `<p class="isub" style="margin:0">${esc(F.skippedHead(skipped))} ${esc(this._bvSkippedList(seen))}</p>` : ""}
      <span class="isub" data-bv-elapsed>${esc(this._bvElapsed(run))}</span></div>`;
  },

  _bvElapsed(run) {
    const F = this._t.inst.busv.fam;
    const now = Date.now();
    let text = F.elapsed(duration(now - run.started));
    // estimated from the devices read so far; the first two say too little
    if (run.phase === "senders" && run.index > 2) {
      const each = (now - run.sendersStarted) / (run.index - 1);
      text += ` · ${F.remaining(duration(each * (run.total - run.index + 1)))}`;
    }
    return text;
  },

  _bvTick(run) {
    // the clock runs on between the events, without drawing the page again
    run.timer = setInterval(() => {
      if (this._in.bus.fam !== run) return clearInterval(run.timer);
      const el = this.shadowRoot?.querySelector("#installation [data-bv-elapsed]");
      if (el) el.textContent = this._bvElapsed(run);
    }, 1000);
  },

  // ---- what was read ----------------------------------------------------------------------------

  _bvFunction(model, n) {
    const F = this._t.inst.busv.fam;
    // a shutter's direction buttons open and close instead of switching
    return (String(model).startsWith("FSB") ? F.shutterFunctions[n] : null) ?? F.functions[n] ?? F.functionNo(n);
  },

  _bvWho(s, who) {
    const F = this._t.inst.busv.fam;
    const kind = kindOf(s, who);
    if (kind === "ha") return F.haSender(who.name);
    return who?.name || (kind === "bus" ? F.busSender : F.radioSender);
  },

  // two rows that differ only by the button of a wall switch say which one
  _bvButton(s, all) {
    const twin = all.some((o) => o !== s && o.id === s.id && o.function === s.function && o.key !== s.key);
    return twin ? ` · ${this._t.inst.busv.fam.buttonN(s.key)}` : "";
  },

  _bvChip(s, who, model, { own = "", all = [] } = {}) {
    const kind = kindOf(s, who);
    // at its own channel Home Assistant needs no device name
    const title = kind === "ha" && who.name === own ? "Home Assistant" : this._bvWho(s, who);
    // the ID leads: it is what the actuator, the PCT14 and the button's label show
    return `<span class="bv-s${kind === "ha" ? " ha" : ""}"><span class="bv-sid mono">${esc(s.id)}</span><span class="isub">${esc(title)} · ${esc(this._bvFunction(model, s.function) + this._bvButton(s, all))}</span></span>`;
  },

  // per channel its senders; channel 0: a row that names none of several channels
  _bvByChannel(count, senders) {
    const out = new Map(Array.from({ length: Math.max(count, 1) }, (_, i) => [i + 1, []]));
    for (const s of senders) {
      const mine = count <= 1 ? [1] : [...out.keys()].filter((n) => n && s.channels & (1 << (n - 1)));
      if (!mine.length) out.set(0, out.get(0) ?? []);
      for (const n of mine.length ? mine : [0]) out.get(n).push(s);
    }
    return out;
  },

  _bvReadDevices(v, seen) {
    // every device of the reading; where its senders were read, a name and the senders for each channel
    const F = this._t.inst.busv.fam;
    return seen.devices.map((d) => {
      const at = v.byId.get(d.module);
      const module = at?.first_address === d.address ? at : null;
      const channels = d.senders ? [...this._bvByChannel(d.channels, d.senders)].map(([n, senders]) => {
        const c = module?.channels.find((x) => x.n === n);
        const match = (d.matches ?? []).find((x) => x.n === n);
        const named = c ? this._bvChannel(v, module, c) : null;
        const name = !n ? F.channelUnknown : (named && !c.unused && (named.ha || named.hand || c.name) ? named.name : match?.name) || F.channelN(n);
        return { n, name, match, senders, address: n ? d.address + n - 1 : null };
      }) : [];
      const last = d.address + Math.max(d.channels, 1) - 1;
      const range = last > d.address ? `${d.address}–${last}` : String(d.address);
      return { d, model: d.model || F.unknown, range, channels, missing: channels.filter((c) => c.match?.taught === false).length };
    });
  },

  // the devices on the bus as one list: folded, a row per device as in a table; unfolded, its channels
  // with the senders taught into them. docOf(d) is the cell saying what the device is documented as.
  _bvFamList(v, seen, running, docOf) {
    const F = this._t.inst.busv.fam;
    const B = this._t.inst.busv;
    const state = this._in.bus;
    const devices = this._bvReadDevices(v, seen);
    const read = running ? [] : devices.filter((x) => x.d.senders);
    const left = this._bvSkipped(seen).length;
    const skipped = left && read.length ? `<p class="bv-note" style="margin:0">${esc(F.skippedHead(left))} ${esc(this._bvSkippedList(seen, v))}<br><span class="isub">${esc(F.skippedWhy)}</span></p>` : "";
    const partial = read.some((x) => !x.d.senders_complete) ? `<span class="tag warn">${esc(F.partial)}</span>` : "";
    const sender = read.length && state.famView === "sender";
    let toolbar = "";
    if (read.length) {
      const channels = read.flatMap((x) => x.channels);
      const linked = channels.filter((c) => c.match?.taught !== undefined);
      const missing = linked.filter((c) => c.match.taught === false).length;
      const ids = { radio: new Set(), bus: new Set() };
      for (const x of read) for (const s of x.d.senders) ids[kindOf(s, s)]?.add(s.id);
      const tile = (value, label, warn) => `<div class="bv-stile${warn ? " warn" : ""}"><strong>${esc(value)}</strong>${esc(label)}</div>`;
      const tiles = `<div class="bv-stiles">${linked.length ? tile(`${linked.length - missing} / ${linked.length}`, F.tileHa) : ""}${missing ? tile(missing, F.tileMissing(missing), true) : ""}${tile(ids.radio.size, F.tileRadio)}${tile(ids.bus.size, F.tileBus)}</div>`;
      const tab = (name, label) => `<button class="chip" data-bv-sview="${name}" aria-pressed="${state.famView === name}">${esc(label)}</button>`;
      const all = read.every((x) => this._bvFamOpen(v, x));
      const toggle = sender ? "" : `<button class="chip" data-bv-uall>${esc(all ? F.collapseAll : F.expandAll)}</button>`;
      toolbar = `${tiles}${skipped}<div class="bv-bar">${tab("device", F.byDevice)}${tab("sender", F.bySender)}<span class="bv-grow"></span><input type="search" class="bv-sfind" data-bv-famfind value="${esc(state.famFind)}" placeholder="${esc(F.find)}" aria-label="${esc(F.find)}">${toggle}</div>`;
    }
    const body = sender ? this._bvBySender(read) : this._bvByDevice(v, devices, running, docOf);
    return `<div class="bv-box" data-bv-overview><div class="bv-bar"><b>${esc(F.devicesHead)}</b>${partial}</div>${toolbar}
      ${body}<p class="isub" data-bv-fnone hidden style="margin:0">${esc(F.noneFound)}</p></div>`;
  },

  // unfolded: as chosen, else where something waits: a sender not found, not documented, read in part
  _bvFamOpen(v, x) {
    const attention = x.missing > 0 || !v.byId.has(x.d.module) || !x.d.senders_complete;
    return this._in.bus.famOpen[x.d.address] ?? attention;
  },

  _bvByDevice(v, devices, running, docOf) {
    const F = this._t.inst.busv.fam;
    const B = this._t.inst.busv;
    const chevron = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8.6 5.6 7.2 7l5 5-5 5 1.4 1.4L15 12z"/></svg>`;
    const list = devices.map((x) => {
      const has = !running && x.channels.length > 0;
      const open = has && this._bvFamOpen(v, x);
      const attention = has && (x.missing > 0 || !v.byId.has(x.d.module));
      const doc = docOf(x.d);
      const state = has ? `${x.missing ? `<span class="tag warn">⚠ ${esc(F.missingN(x.missing))}</span>` : ""}${x.d.senders_complete ? "" : `<span class="tag warn">${esc(F.partial)}</span>`}<span class="tag">${esc(F.sendersN(x.d.senders.length))}</span>` : "";
      const toggle = has ? `<button class="bv-utoggle" data-bv-uopen="${x.d.address}" aria-expanded="${open}" aria-label="${esc(F.channelsOf(x.model, x.range))}">${chevron}</button>` : "";
      const own = has ? "" : ` data-bv-find-text="${esc([x.model, x.range, x.d.code].join(" ").toLowerCase())}"`;
      const head = `<div class="bv-urow${has ? " can" : ""}"${has ? ` data-bv-urow="${x.d.address}"` : ""}${own}><span class="bv-uaddr mono">${esc(x.range)}</span><span class="bv-utype"><b>${esc(x.model)}</b> <span class="isub mono">${esc(x.d.code)}</span></span><span class="bv-uver isub">${esc(x.d.version)}</span><span class="bv-udoc">${doc}</span><span class="bv-ustate">${state}</span><span class="bv-utog">${toggle}</span></div>`;
      if (!has) return `<div class="bv-udev" data-bv-fgroup>${head}</div>`;
      const docName = v.byId.get(x.d.module)?.name ?? "";
      const rows = x.channels.map((c) => {
        const miss = c.match?.taught === false
          ? `<span class="bv-s miss"><span class="bv-sid mono">${esc(c.match.sends.join(" · "))}</span><span class="isub">⚠ ${esc(F.notTaught)}</span></span>${this._bvOpenButton(v, c.match, F.teachIn)}`
          : "";
        const chips = c.senders.map((s) => this._bvChip(s, s, x.model, { own: c.match?.name, all: c.senders })).join("");
        const sub = c.n ? [x.d.channels > 1 && c.name !== F.channelN(c.n) ? F.channelN(c.n) : "", c.match ? "" : F.notInHa].filter(Boolean).join(" · ") : "";
        const find = [x.model, x.range, x.d.code, docName, c.name, c.match?.name, ...c.senders.flatMap((s) => [s.id, s.name]), ...(c.match?.sends ?? [])].join(" ").toLowerCase();
        const empty = !chips && !miss;
        return `<div class="bv-uch${empty ? " off" : ""}" data-bv-find-text="${esc(find)}"><span class="bv-uaddr mono isub">${esc(c.address ?? "")}</span><div class="bv-uname"><b>${esc(c.name)}</b>${sub ? `<span class="isub">${esc(sub)}</span>` : ""}</div><div class="bv-schips">${miss}${chips || (miss ? "" : `<span class="isub">${esc(F.noSender)}</span>`)}</div></div>`;
      }).join("");
      return `<div class="bv-udev${open ? " open" : ""}${attention ? " attn" : ""}" data-bv-fgroup${open ? ' data-open="1"' : ""}>${head}<div class="bv-uchs"${open ? "" : " hidden"}>${rows}</div></div>`;
    }).join("");
    const legend = devices.some((x) => !running && x.channels.length)
      ? `<div class="bv-legend isub"><span><span class="bv-s ha"></span>${esc(F.legendHa)}</span><span><span class="bv-s"></span>${esc(F.legendOther)}</span><span><span class="bv-s miss"></span>${esc(F.legendMiss)}</span></div>`
      : "";
    const cols = `<div class="bv-ucols" aria-hidden="true"><span>${esc(B.cols.address)}</span><span>${esc(F.type)}</span><span class="bv-uver">${esc(F.version)}</span><span>${esc(B.documentedAs)}</span><span class="bv-ustate">${esc(F.senderHead)}</span><span></span></div>`;
    return `${legend}<div class="bv-ulist">${cols}${list || `<p class="isub" style="margin:0;padding:10px 12px">${esc(F.none)}</p>`}</div>`;
  },

  _bvBySender(devices) {
    const F = this._t.inst.busv.fam;
    const all = new Map();
    for (const x of devices) {
      for (const c of x.channels) {
        for (const s of c.senders) {
          const item = all.get(s.id) ?? { s, functions: new Set(), uses: new Set() };
          item.functions.add(this._bvFunction(x.model, s.function));
          item.uses.add(c.match?.name || (c.n && c.name !== F.channelN(c.n) ? c.name : `${x.model} · ${F.addressN(c.address ?? x.range)}`));
          all.set(s.id, item);
        }
      }
    }
    const order = { ha: 0, radio: 2, bus: 3 };
    const rank = ({ s }) => (kindOf(s, s) !== "ha" && s.name ? 1 : order[kindOf(s, s)]);
    const rows = [...all.values()].sort((a, b) => rank(a) - rank(b) || a.s.id.localeCompare(b.s.id)).map(({ s, functions, uses }) => {
      const find = [s.id, s.name, ...uses].join(" ").toLowerCase();
      return `<div class="bv-srow" data-bv-find-text="${esc(find)}"><div><b class="bv-sid mono">${esc(s.id)}</b><div class="isub">${esc(this._bvWho(s, s))}</div>${this._bvNaming(s)}</div><div>${[...functions].map((f) => esc(f)).join("<br>")}</div><div class="bv-schips">${[...uses].map((u) => `<span class="tag">${esc(u)}</span>`).join("")}</div></div>`;
    }).join("");
    return `<p class="isub" style="margin:0">${esc(F.bySenderHint)}</p><div>${rows}</div>`;
  },

  // the name of a sender Home Assistant does not know
  _bvNaming(s) {
    if (s.name && !s.own) return "";
    const F = this._t.inst.busv.fam;
    const naming = this._in.bus.naming;
    if (naming?.id !== s.id) return `<button class="chip small" data-bv-sname="${esc(s.id)}">${esc(s.name ? F.rename : F.nameIt)}</button>`;
    return `<div class="bv-bar"><input class="bv-sname" data-bv-snameinput value="${esc(naming.value)}" maxlength="80" aria-label="${esc(F.nameOf(s.id))}"><button class="chip small primary" data-bv-snamesave>${esc(this._t.inst.busv.save)}</button><button class="chip small" data-bv-snamecancel>${esc(this._t.inst.busv.cancel)}</button></div>`;
  },

  async _bvNameSave() {
    const state = this._in.bus;
    const naming = state.naming;
    if (!naming) return;
    const res = await this._bvCall({ type: "enocean_eltako/installation/name_sender", sender_id: naming.id, name: naming.value.trim(), bus_id: this._bv().bus.id });
    if (!res) return;
    state.naming = null;
    // the name is an entry of the documentation: read it again, the radio view shows it too
    await this._bvReload();
  },

  _bvTakeDoc(res) {
    // the bus documentation as a command answers it
    Object.assign(this._in.doc, { installation: res.installation, installation_checks: res.checks, installation_fam14: res.fam14, installation_fam14_gateways: res.fam14_gateways, installation_sender_names: res.sender_names });
  },

  // typed text filters what is drawn, without drawing again: the cursor stays
  _bvSendersDecorate() {
    const view = this.shadowRoot?.getElementById("installation");
    if (view && !view.dataset.senders) {
      view.dataset.senders = "1";
      view.addEventListener("input", (e) => this._bvSendersInput(e));
    }
    const box = view?.querySelector("[data-bv-overview]");
    if (!box) return;
    const query = box.querySelector("[data-bv-famfind]") ? this._in.bus.famFind.trim().toLowerCase() : "";
    let shown = 0;
    for (const row of box.querySelectorAll("[data-bv-find-text]")) {
      row.hidden = Boolean(query) && !row.dataset.bvFindText.includes(query);
      if (!row.hidden) shown += 1;
    }
    for (const group of box.querySelectorAll("[data-bv-fgroup]")) {
      group.hidden = !group.querySelector("[data-bv-find-text]:not([hidden])");
      const channels = group.querySelector(".bv-uchs");
      if (channels) channels.hidden = !query && !group.dataset.open;
    }
    box.querySelector("[data-bv-fnone]").hidden = shown > 0;
  },

  _bvSendersInput(e) {
    const state = this._in.bus;
    if (e.target.matches?.("[data-bv-famfind]")) {
      state.famFind = e.target.value;
      this._bvSendersDecorate();
    } else if (e.target.matches?.("[data-bv-snameinput]") && state.naming) state.naming.value = e.target.value;
  },

  // ---- in the documentation ---------------------------------------------------------------------

  _bvTaughtChannels(v, m) {
    const F = this._t.inst.busv.fam;
    const names = v.doc.installation_sender_names ?? {};
    const count = Math.max(this._bvCount(v, m), 1);
    return [...this._bvByChannel(count, m.taught ?? [])].map(([n, senders]) => {
      const c = m.channels.find((x) => x.n === n);
      const name = !n ? F.channelUnknown : c ? this._bvChannel(v, m, c).name : F.channelN(n);
      return { n, name, senders: senders.map((s) => ({ s, who: names[s.id] })) };
    });
  },

  _bvDate(iso) {
    return new Date(`${iso}T12:00:00`).toLocaleDateString(this._hass?.language || "en");
  },

  _bvTaughtBox(v, m) {
    if (!m.taught_date) return "";
    const F = this._t.inst.busv.fam;
    const rows = this._bvTaughtChannels(v, m).map(({ n, name, senders }) => `<div class="bv-sch"><div><b>${esc(name)}</b><span class="isub">${esc(n ? F.channelN(n) : "")}</span></div><div class="bv-schips">${senders.map(({ s, who }) => this._bvChip(s, who, m.type, { own: name, all: senders.map((x) => x.s) })).join("") || `<span class="isub">${esc(F.noSender)}</span>`}</div></div>`).join("");
    return `<div class="bv-box"><div class="bv-bar"><h3>${esc(F.taughtBox)}</h3><span class="isub">${esc(F.taughtFrom(this._bvDate(m.taught_date)))}</span>${m.taught_complete ? "" : `<span class="tag warn">${esc(F.partial)}</span>`}</div><div class="bv-sdev">${rows}</div></div>`;
  },

  _bvTaughtPrint(v) {
    const F = this._t.inst.busv.fam;
    const rows = this._bvOrder(v, v.modules).filter((m) => m.taught?.length).map((m) => {
      const head = `<tr class="mod"><td colspan="4"><b>${esc(this._bvTitle(v, m))}</b> · ${esc(F.taughtFrom(this._bvDate(m.taught_date)))}</td></tr>`;
      return head + this._bvTaughtChannels(v, m).flatMap(({ name, senders }) => senders.map(({ s, who }) => `<tr><td>${esc(name)}</td><td>${esc(this._bvWho(s, who))}</td><td>${esc(this._bvFunction(m.type, s.function) + this._bvButton(s, senders.map((x) => x.s)))}</td><td class="mono">${esc(s.id)}</td></tr>`)).join("");
    }).join("");
    return rows ? `<h2>${esc(F.taughtBox)}</h2><table><tbody>${rows}</tbody></table>` : "";
  },
};
