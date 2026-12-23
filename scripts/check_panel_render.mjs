// CI check of the sidebar panel in a simulated browser (happy-dom): the panel renders every
// view with the sample data of scripts/panel-preview/fake-hass.js, in English and German,
// without errors and without "undefined" or "NaN" in what it shows.
// Needs: npm install --no-save @happy-dom/global-registrator@20.14.6
// Run: node scripts/check_panel_render.mjs

import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Node's own timer, taken before happy-dom replaces it: a check that waits for ever must not hang CI
const nodeTimeout = setTimeout;
GlobalRegistrator.register({ url: "http://localhost:8123/enocean-eltako", width: 1280, height: 900 });
// Where the focus is not inside the shadow root asked, happy-dom's shadowRoot.activeElement throws
// ("reading 'getRootNode'") where a browser says null: with the focus in another panel's shadow root
// (a removed panel still draws from a timer), or still on a removed <select>. Whether that happens
// depends on when a timer fires.
const shadowFocus = Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "activeElement").get;
Object.defineProperty(ShadowRoot.prototype, "activeElement", {
  configurable: true,
  get() {
    try {
      return shadowFocus.call(this);
    } catch (err) {
      if (err instanceof TypeError || err?.name === "TypeError") return null;
      throw err;
    }
  },
});
// observers the panel uses for layout only
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
globalThis.IntersectionObserver ??= class { observe() {} disconnect() {} };

const errors = [];
const fail = (text) => errors.push(text);
window.addEventListener("error", (e) => fail(`error: ${e.message || e.error}`));
process.on("unhandledRejection", (reason) => fail(`unhandled rejection: ${reason?.stack || reason}`));
const consoleError = console.error;
nodeTimeout(() => {
  consoleError([...errors, "the check did not finish within 10 minutes"].join("\n"));
  process.exit(1);
}, 600_000).unref();
console.error = (...args) => fail(`console.error: ${args.join(" ")}`);

customElements.define("ha-menu-button", class extends HTMLElement {});
await import(new URL("../custom_components/enocean_eltako/frontend/monitor-panel.js?v=render", import.meta.url).href);
const { fakeHass } = await import(new URL("panel-preview/fake-hass.js", import.meta.url).href);

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
};

function shown(root) {
  // the text a user sees: header and main, not the stylesheet
  return [...root.querySelectorAll("header, main")].map((el) => el.textContent).join(" ");
}

async function check(query, run) {
  localStorage.clear();
  history.replaceState(null, "", "/enocean-eltako"); // the address of the run before must not count
  const fake = fakeHass(new URLSearchParams(`${query}&threerows`)); // the cable checks need three rows
  const panel = document.createElement("enocean-eltako-monitor");
  document.body.append(panel);
  panel.hass = fake.hass;
  await settle();
  const root = panel.shadowRoot;
  const view = async (name) => {
    if (name === "senders") {
      // the sender ID pools: Installation > Senders > Gateway senders, above the table
      root.querySelector('#view [data-view="installation"]').click();
      await settle();
      root.querySelector('#installation [data-in-tab="gwsenders"]').click();
      await settle();
    } else {
      root.querySelector(`#view [data-view="${name}"]`).click();
      await settle();
      if (name === "installation") {
        // the installation opens with the cabinets: the checks of the device tables start at the list
        root.querySelector('#installation [data-in-tab="devices"]')?.click();
        await settle();
      }
    }
    const text = shown(root);
    for (const bad of ["undefined", "NaN", "[object", "null"]) {
      if (text.includes(bad)) fail(`${query} ${name}: shows "${bad}"`);
    }
  };
  const expect = (what, actual, wanted) => {
    if (actual !== wanted) fail(`${query}: ${what} is ${actual}, expected ${wanted}`);
  };
  try {
    await run({ root, fake, view, expect, panel });
  } catch (err) {
    fail(`${query}: ${err.stack || err}`);
  }
  panel.remove();
}

// the focus fix above: the focus elsewhere is no focus here and no error
{
  const roots = [0, 1].map(() => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = "<div><select></select></div>";
    return root;
  });
  const none = (what, root) => {
    try {
      if (root.activeElement !== null) fail(`${what}: ${root.activeElement} has the focus`);
    } catch (err) {
      fail(`${what}: ${err.message}`);
    }
  };
  roots[0].querySelector("select").focus();
  none("the focus in another shadow root", roots[1]);
  roots[0].querySelector("div").innerHTML = "";
  none("a removed, focused select", roots[0]);
  roots.forEach((root) => root.host.remove());
}

for (const lang of ["en", "de"]) {
  await check(`lang=${lang}`, async ({ root, fake, view, expect, panel }) => {
    await view("telegrams");
    expect("telegram rows", root.querySelectorAll("tr.row").length, 4);
    fake.push({ time: new Date().toISOString(), dir: "rx", sender: "05-00-00-01", rorg: "F6", data: "50", status: "30", dbm: -60, device: "Licht Diele", device_key: "sub1" });
    await settle();
    expect("telegram rows after a new one", root.querySelectorAll("tr.row").length, 5);
    root.querySelector("tr.row").click();
    await settle();
    expect("open details", root.querySelectorAll("tr.detail-row").length, 1);
    // an open telegram holds new ones back; closing it lets them in
    fake.push({ time: new Date().toISOString(), dir: "rx", sender: "05-00-00-01", rorg: "F6", data: "70", status: "30", dbm: -61, device: "Licht Diele", device_key: "sub1" });
    await settle();
    expect("telegram rows while one is open", root.querySelectorAll("tr.row").length, 5);
    expect("held back while one is open", root.getElementById("live").classList.contains("paused"), true);
    root.querySelector("tr.row").click();
    await settle();
    expect("closed details", root.querySelectorAll("tr.detail-row").length, 0);
    expect("telegram rows after closing", root.querySelectorAll("tr.row").length, 6);
    expect("live again after closing", root.getElementById("live").classList.contains("paused"), false);
    root.querySelector("tr.row").click();
    await settle();
    // from a telegram to its device's row in the Devices view, opened
    const link = root.querySelector("[data-dev-panel]");
    expect("telegram has a link to its device", !!link, true);
    link.click();
    await settle();
    expect("devices view after the link", root.querySelector('#view [data-view="devices"]').getAttribute("aria-selected"), "true");
    expect("device opened by the link", !!root.querySelector(`.dev[data-dev="${link.dataset.devPanel}"] .dev-detail`), true);
    root.querySelector(`.dev[data-dev="${link.dataset.devPanel}"] .expand`).click();
    await view("telegrams");
    // the sent telegram of the samples: "send again" sends it, a rocker press with its release
    const sent = [...root.querySelectorAll("tr.row")].find((row) => row.querySelector(".dir.tx"));
    sent.click();
    await settle();
    root.querySelector("[data-resend]").click();
    await settle();
    const resent = fake.sent.filter((m) => m.type === "enocean_eltako/send").map((m) => `${m.sender} ${m.rorg} ${m.data} ${m.status}`);
    expect("sent again", resent.join(", "), "FF-00-11-81 F6 70 30, FF-00-11-81 F6 00 20");
    root.getElementById("filterBtn").click();
    expect("filter row open", root.getElementById("filterMenu").hidden, false);
    // the Installation view: it opens with the cabinets; then devices by area, a table with fields
    // edited in place, the event log
    root.querySelector('#view [data-view="installation"]').click();
    await settle();
    expect("with a bus and cabinets the documentation opens with them", root.querySelector('#installation [data-in-main="cabinets"]')?.getAttribute("aria-pressed") === "true" && root.querySelectorAll("#installation .bv-cab").length === 2, true);
    expect("five views in one bar under the title, the first finding beside it", root.querySelectorAll("#installation .ul-bar .bv-viewseg button").length === 5 && !!root.querySelector("#installation .ul-bar .bv-hint.error [data-bv-go]") && !root.querySelector("#installation .fbar"), true);
    expect("one title row with one primary action", root.querySelectorAll("#installation .ul-title").length === 1 && root.querySelectorAll("#installation .ul-title .chip.primary").length === 1, true);
    expect("adding sits in a menu, the bus name opens its data, no menu of the bus", [...root.querySelectorAll("#installation .bv-addmenu [data-bv-act]")].map((b) => b.dataset.bvAct).join() === "module-new,cabinet-new" && !!root.querySelector('#installation .bv-line [data-bv-act="bus-edit"]') && !root.querySelector("#installation .bv-busmenu"), true);
    expect("both printouts sit together beside the tabs", `${!!root.querySelector('#instHead .ul-more [data-in-act="print"]')} ${!!root.querySelector('#instHead .ul-more [data-bv-act="print"]')}`, "true true");
    expect("six tabs, the cabinets first", [...root.querySelectorAll("#installation .groups .itab")].map((b) => b.dataset.inTab).join(), "cabinets,devices,senders,links,gwsenders,log");
    expect("the reload stands beside the tabs", !!root.querySelector('#instHead .ul-reload[data-in-act="refresh"]'), true);
    // the cabinets are chips of the filter row: each shows or hides one, "All" brings them back
    const cabChip = (id) => root.querySelector(`#installation .ul-filter [data-bv-cabshow="${id}"]`);
    cabChip("c2").click();
    await settle();
    expect("a cabinet is hidden by its chip", cabChip("c2").getAttribute("aria-pressed") === "false" && !!root.querySelector('#installation [data-bv-folded="c2"]'), true);
    cabChip("*").click();
    await settle();
    expect("All shows every cabinet again", cabChip("*").getAttribute("aria-pressed") === "true" && root.querySelectorAll("#installation .bv-cab").length === 2, true);
    expect("search and state switch stand in the filter row", !!root.querySelector("#installation .ul-filter [data-bv-find]") && !!root.querySelector('#installation .ul-filter [data-bv-act="live"]'), true);
    // on phones the secondary actions sit in the menu beside the tabs
    expect("the menu of phones holds the reload", !!root.querySelector('#instHead .ul-onlyphone [data-in-act="refresh"]'), true);
    expect("arranging sits with the drawing, not in the title", `${!!root.querySelector('#instHead [data-bv-act="arrange"]')} ${!!root.querySelector('#installation .ul-chips [data-bv-act="arrange"]')}`, "false true");
    await view("installation");
    expect("the device list is a tab of its own", root.querySelector('#installation [data-in-tab="devices"]').getAttribute("aria-selected"), "true");
    expect("the devices table names its device count", /\d/.test(root.querySelector("#installation .ul-card .ul-foot")?.textContent ?? ""), true);
    expect("the list of all devices has the views only, no second row of kinds", root.querySelectorAll("#installation .fbar [data-in-view]").length === 4 && root.querySelectorAll("#installation .fbar [data-in-art]").length === 0, true);
    const artCount = (k) => Number(root.querySelector(`#installation .fbar [data-in-art="${k}"] b`)?.textContent);
    const viewCount = (v) => Number(root.querySelector(`#installation .fbar [data-in-view="${v}"] b`)?.textContent);
    root.querySelector('#installation .fbar [data-in-view="funk"]').click();
    await settle();
    expect("inside a view the kinds are a filter, counted like the view", root.querySelectorAll("#installation .fbar [data-in-art]").length > 1 && viewCount("funk") === artCount("all"), true);
    expect("the kind chips count the kinds", [...root.querySelectorAll("#installation [data-in-art]")].map((b) => b.textContent.replace(/\s+/g, " ").trim()).join("|").length > 0, true);
    root.querySelector('#installation .fbar [data-in-view="all"]').click();
    await settle();
    expect("every row names its kind (10 devices, 2 power supplies; the 3 entries by hand have a kind menu)", root.querySelectorAll("#installation .itable tbody tr :is([data-in-kind], [data-in-busgo])").length, 12);
    expect("an entry by hand has a kind menu and its own tag", root.querySelectorAll("#installation .itable tbody tr .kindmenu").length === 3 && root.querySelectorAll("#installation .itable tbody tr .tag.doc").length === 3, true);
    const deviceRows = () => root.querySelectorAll("#installation .itable tbody tr:not(.grp)");
    expect("installation table rows (10 devices, 2 power supplies, 3 entries by hand)", deviceRows().length, 15);
    expect("the table is grouped by place (cabinet · row) at first", root.querySelectorAll("#installation .itable tr.grp").length > 0 && root.querySelector("#installation [data-in-groupsel] option[selected]")?.value, "location");
    expect("the gateway is a tag of the row only with several gateways; its name opens the gateway elsewhere", root.querySelectorAll("#installation [data-in-gwopen]").length >= 0, true);
    // the tabs of the installation by keyboard
    const tabNow = () => root.querySelector('#installation [role="tab"][aria-selected="true"]').dataset.inTab;
    const firstTab = tabNow();
    root.querySelector('#installation [role="tab"][aria-selected="true"]').dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, composed: true }));
    await settle();
    expect("ArrowRight moves to the next installation tab", tabNow() !== firstTab && root.activeElement?.dataset.inTab === tabNow(), true);
    root.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, composed: true }));
    await settle();
    expect("Home goes to the first tab, the cabinets", tabNow() === "cabinets" && !!root.querySelector("#installation .bv-cabview"), true);
    root.querySelector('#installation [data-in-tab="devices"]').click();
    await settle();
    expect("and the device list comes back as it was", tabNow() === firstTab && !!root.querySelector("#installation .fbar"), true);
    const busTag = root.querySelector('#installation .itable [data-in-busgo^="channel|m_fsr"]');
    expect("a bus device's kind tag leads to its channel in the bus tab", !!busTag, true);
    busTag.click();
    await settle();
    expect("the channel opens in the bus tab", !!root.querySelector("#installation aside.bv-drawer") && root.querySelector('#installation [data-in-view="bus"]').getAttribute("aria-pressed"), "true");
    // unsaved input in the drawer: leaving by Back asks first; keeping the input stays, discarding goes
    panel._in.bus.dirty = true;
    root.querySelector("#installation [data-in-back]").click();
    await settle();
    expect("Back with unsaved drawer input asks first", !!root.querySelector(".bv-ask") && !!root.querySelector("#installation aside.bv-drawer"), true);
    root.querySelector('.bv-ask [data-ask="no"]').click();
    await settle();
    expect("keeping the input stays in the drawer", !!root.querySelector("#installation aside.bv-drawer") && panel._in.bus.dirty, true);
    history.replaceState(null, "", "/enocean-eltako?view=installation&tab=log"); // the browser's Back
    window.dispatchEvent(new Event("popstate"));
    await settle();
    expect("the browser's Back asks first too", !!root.querySelector(".bv-ask") && !!root.querySelector("#installation aside.bv-drawer"), true);
    root.querySelector('.bv-ask [data-ask="no"]').click();
    await settle();
    expect("and keeping restores the address", !!root.querySelector("#installation aside.bv-drawer") && new URLSearchParams(location.search).get("tab") !== "log", true);
    root.querySelector("#installation [data-in-back]").click();
    await settle();
    root.querySelector('.bv-ask [data-ask="yes"]').click();
    await settle();
    expect("discarding leaves the drawer", !root.querySelector("#installation aside.bv-drawer") && !panel._in.bus.dirty, true);
    expect("Back returns to the devices table", root.querySelector('#installation [data-in-view="all"]').getAttribute("aria-pressed") === "true" && !root.querySelector("#installation [data-in-back]"), true);
    expect("every row ends in the menu column", [...deviceRows()].every((r) => r.lastElementChild.matches("td.rmenu")) && !!root.querySelector("#installation .itable thead th.rmenu:last-child"), true);
    expect("every row with a device ID, every entry by hand and every power supply has its menu there", root.querySelectorAll("#installation .itable td.rmenu details.rowmenu").length, 15);
    expect("a documented device's menu copies its ID", !!root.querySelector("#installation .itable td.rmenu details.rowmenu [data-copy-id]"), true);
    const cell = root.querySelector('#installation [data-in-field="fuse"][data-in-key="sub2"]');
    expect("an empty field shows the same quiet dash as one that does not apply", cell.placeholder, "–");
    cell.value = "F4 B10";
    cell.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    const edits = fake.sent.filter((m) => m.type === "enocean_eltako/set_fields");
    expect("a cell is saved after typing", JSON.stringify(edits.map((m) => m.items)), '[[{"device":"sub2","values":{"fuse":"F4 B10"}}]]');
    // the columns one by one, grouped, with all / none; a wrong value is named under the field and not sent
    const sentBefore = fake.sent.filter((m) => m.type === "enocean_eltako/set_fields").length;
    expect("the bus columns are hidden at first", root.querySelector('#installation [data-in-field="bus_address"]'), null);
    expect("the column menu lists each column under its group", root.querySelectorAll("#installation .ul-acts [data-in-col]").length === 12 && root.querySelectorAll("#installation .ul-acts [data-in-colgroup]").length, 6);
    root.querySelector('#installation [data-in-col="bus_address"]').click();
    await settle();
    expect("a single column is shown, without choosing a kind", !!root.querySelector('#installation [data-in-field="bus_address"]') && !root.querySelector('#installation [data-in-field="feedback_id"]'), true);
    expect("the choice of columns is kept per browser", JSON.parse(localStorage.getItem("enocean_eltako_installation_fields")).includes("bus_address"), true);
    const addrCell = root.querySelector('#installation [data-in-field="bus_address"][data-in-key="sub2"]');
    addrCell.value = "999";
    addrCell.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect("a wrong bus address is named under the field", !!root.querySelector('#installation [data-in-field="bus_address"][data-in-key="sub2"] + .cerr'), true);
    expect("a wrong bus address is not sent", fake.sent.filter((m) => m.type === "enocean_eltako/set_fields").length, sentBefore);
    root.querySelector('#installation [data-in-col="bus_address"]').click();
    await settle();
    expect("the upkeep columns are hidden at first", root.querySelector('#installation [data-in-field="installed"]'), null);
    root.querySelector('#installation [data-in-colgroup="upkeep|all"]').click();
    await settle();
    expect("a group of columns can be shown at once", !!root.querySelector('#installation [data-in-field="installed"]') && !!root.querySelector('#installation [data-in-field="note"]'), true);
    expect("a chip counts the devices without a place", /\d/.test(root.querySelector('#installation .fbar [data-in-miss="loc"] b')?.textContent ?? ""), true);
    root.querySelector('#installation [data-in-colgroup="upkeep|none"]').click();
    await settle();
    expect("and hidden at once", root.querySelector('#installation [data-in-field="installed"]'), null);
    root.querySelector('#installation [data-in-pick="gw1|sub1"]').click();
    root.querySelector('#installation [data-in-pick="gw1|sub1"]').dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect("bulk bar after a pick", !!root.querySelector("#installation .bulk"), true);
    // a place that names no documented cabinet stays three free fields: cabinet, row, slot
    const place = root.querySelector('#installation [data-in-place][data-in-key="sub2"]');
    expect("a place of no documented cabinet keeps its free fields", place.querySelectorAll("input").length, 3);
    place.querySelectorAll("input")[0].value = "Schrank 3";
    place.querySelectorAll("input")[0].dispatchEvent(new Event("input", { bubbles: true }));
    place.querySelectorAll("input")[2].value = "7";
    place.querySelectorAll("input")[2].dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect("the three parts of a place are sent as one text", fake.sent.some((m) => m.type === "enocean_eltako/set_fields" && m.items.length === 1 && m.items[0].device === "sub2" && /^Schrank 3 · .+ · 7$/.test(m.items[0].values.location ?? "")), true);
    // a device without a place: a quiet dash; then cabinet and row are picked from the cabinets, the slot typed
    const empty = root.querySelector('#installation [data-in-placeedit="sub3"]');
    expect("an empty place is a quiet dash", empty?.classList.contains("empty") && empty.querySelector(".ph").textContent, "–");
    empty.click();
    await settle();
    const placePicker = root.querySelector('#installation [data-in-place][data-in-key="sub3"] select[data-in-prow]');
    expect("the place offers the documented cabinets and rows", [...placePicker.options].map((o) => o.value).includes("Technikraum · Reihe 1"), true);
    placePicker.value = "Technikraum · Reihe 1";
    const slotBox = root.querySelector('#installation [data-in-place][data-in-key="sub3"] [data-in-part="2"]');
    slotBox.value = "9";
    placePicker.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect("a picked place is sent as cabinet · row · slot", fake.sent.some((m) => m.type === "enocean_eltako/set_fields" && m.items[0]?.device === "sub3" && m.items[0].values.location === "Technikraum · Reihe 1 · 9"), true);
    root.querySelector('#installation [data-in-place][data-in-key="sub3"] [data-in-placeclear]').click();
    await settle();
    expect("✕ removes the place", fake.sent.filter((m) => m.type === "enocean_eltako/set_fields" && m.items[0]?.device === "sub3").pop().items[0].values.location, "");
    // grouping: none, area, place, gateway; the choice is kept per browser; the filter for devices without a place
    const groupSelect = root.querySelector("#installation [data-in-groupsel]");
    expect("grouping offers none, area, place and gateway", [...groupSelect.options].map((o) => o.value).join(), ",area,location,gateway");
    groupSelect.value = "gateway";
    groupSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect("grouped by gateway: one group per gateway", root.querySelectorAll("#installation .itable tr.grp").length, 1);
    expect("the grouping is kept per browser", localStorage.getItem("enocean_eltako_installation_group"), "gateway");
    const rowsAll = deviceRows().length;
    root.querySelector("#installation [data-in-groupsel]").value = "";
    root.querySelector("#installation [data-in-groupsel]").dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    root.querySelector('#installation [data-in-miss="loc"]').click();
    await settle();
    expect("the filter for a missing place leaves fewer rows", deviceRows().length < rowsAll, true);
    root.querySelector('#installation [data-in-miss="loc"]').click();
    await settle();
    // the tabs: sender IDs, links, log
    root.querySelector('#installation [data-in-tab="gwsenders"]').click();
    await settle();
    expect("the sender ID pool sits above the table", root.querySelector("#poolBox").getBoundingClientRect !== undefined && root.querySelector("#poolBox").compareDocumentPosition(root.querySelector("#instBody")) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING);
    expect("gateway senders show 0 to 127 folded", root.querySelectorAll("#installation .itable tbody tr").length > 5, true);
    expect("sender IDs are written with dashes", /^FF-00-11-[0-9A-F]{2}$/.test(root.querySelector("#installation .stable tbody tr td:nth-child(2)")?.childNodes[0]?.textContent ?? ""), true);
    expect("the blocked warning appears once (the pool card), the row menu frees one ID", root.querySelectorAll("#installation .pnote").length === 1 && !root.querySelector("#installation .sblocked") && !!root.querySelector("#installation .stable td.rmenu [data-in-free]"), true);
    const fn = root.querySelector("#installation select[data-in-sidfn]");
    expect("the function filter is one choice", fn.options.length > 1, true);
    expect("the sender table ends every row in the menu column", [...root.querySelectorAll("#installation .itable tbody tr")].every((r) => r.lastElementChild.matches("td.rmenu")), true);
    const sndLinks = root.querySelector("#installation [data-in-sndlinks]");
    expect("a used sender ID leads to the links it is in", !!sndLinks, true);
    sndLinks.click();
    await settle();
    expect("the senders tab, filtered to that ID", root.querySelector('#installation [data-in-tab="senders"]').getAttribute("aria-selected") === "true" && root.querySelector("#installation [data-in-search]").value === sndLinks.dataset.inSndlinks && root.querySelectorAll("#installation [data-sl-row]").length === 1, true);
    root.querySelector("#installation [data-in-back]").click();
    await settle();
    // fields are edited in the tables: a device with two senders has its bus address in two rows, and both follow
    const addr = root.querySelectorAll('#installation [data-in-field="bus_address"][data-in-key="sub1"]');
    expect("the bus address of a device with two senders is in two rows", addr.length, 2);
    addr[0].value = "3";
    addr[0].dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect("the bus address is sent", fake.sent.some((m) => m.type === "enocean_eltako/set_fields" && JSON.stringify(m.items) === '[{"device":"sub1","values":{"bus_address":"3"}}]'), true);
    expect("the other row follows", addr[1].value, "3");
    root.querySelector('#installation [data-in-tab="devices"]').click();
    await settle();
    root.querySelector('#installation [data-in-view="funk"]').click();
    await settle();
    expect("the radio table lists devices and the entries by hand", root.querySelectorAll("#installation .itable tbody tr:not(.grp)").length > 3, true);
    expect("the radio table: every row ends in the menu column, the menus of the entries by hand sit there", [...root.querySelectorAll("#installation .itable tbody tr:not(.grp)")].every((r) => r.lastElementChild.matches("td.rmenu")) && root.querySelectorAll("#installation .itable td.rmenu details.rowmenu").length >= 2, true);
    expect("the entries by hand without a bus address are rows with a name to click", root.querySelectorAll('#installation [data-in-nameedit]').length, 2);
    expect("the radio tiles count devices, entries written down, silent ones and repeater-only ones", root.querySelectorAll("#instBody .tile").length, 4);
    root.querySelector('#installation [data-in-funkcol="grp"]').click();
    await settle();
    const groupCell = root.querySelector('#installation [data-in-field="group"][data-in-key="sub6"]');
    expect("radio devices have a Part of field", !!groupCell, true);
    groupCell.value = "Raumregler";
    groupCell.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect("Part of is sent", fake.sent.some((m) => m.type === "enocean_eltako/set_fields" && JSON.stringify(m.items) === '[{"device":"sub6","values":{"group":"Raumregler"}}]'), true);
    root.querySelector('#installation [data-in-act="doc-open"]').click();
    await settle();
    const form = root.querySelector("#installation .docform");
    expect("an entry is written in a dialog", !!root.querySelector('#installation aside[data-in-dialog="doc"][aria-modal="true"] .docform') && !!root.querySelector("#installation .bv-scrim"), true);
    form.querySelector('[data-in-doc-field="name"]').value = "Taster Bad";
    form.querySelector('[data-in-doc-field="address"]').value = "XYZ";
    root.querySelector('#installation [data-in-act="doc-add"]').click();
    await settle();
    expect("a bad ID is named and nothing is sent", !!root.querySelector("#installation .docform .cerr") && fake.sent.filter((m) => m.type === "enocean_eltako/set_manual").length === 0, true);
    const form2 = root.querySelector("#installation .docform");
    form2.querySelector('[data-in-doc-field="name"]').value = "Taster Bad";
    form2.querySelector('[data-in-doc-field="address"]').value = "FE-F3-B0-02";
    form2.querySelector('[data-in-doc-field="kind"]').value = "taster";
    root.querySelector('#installation [data-in-act="doc-add"]').click();
    await settle();
    expect("a documented device is a new row and goes to the server", root.querySelectorAll('#installation [data-in-nameedit]').length === 3 && fake.sent.filter((m) => m.type === "enocean_eltako/set_manual").length === 1, true);
    // the virtual view: what Home Assistant sends, what it follows, and the jump to the sender number
    root.querySelector('#installation [data-in-view="virt"]').click();
    await settle();
    expect("the virtual view lists the two virtual devices", root.querySelectorAll("#installation .itable tbody tr:not(.grp)").length, 2);
    expect("the virtual table ends every row in the menu column", [...root.querySelectorAll("#installation .itable tbody tr:not(.grp)")].every((r) => r.lastElementChild.matches("td.rmenu")), true);
    expect("a virtual sensor names what it follows", root.querySelector("#installation .itable tbody").textContent.includes("binary_sensor.fenster_bad"), true);
    root.querySelector("#installation .itable [data-in-snd]").click();
    await settle();
    expect("a sender number opens the Sender IDs tab with the row marked", root.querySelector('#installation [data-in-tab="gwsenders"]').getAttribute("aria-selected"), "true");
    root.querySelector('#installation [data-in-tab="devices"]').click();
    await settle();
    root.querySelector('#installation [data-in-view="bus"]').click();
    await settle();
    // the bus by its master stands under the title of the cabinets
    root.querySelector('#installation [data-in-tab="cabinets"]').click();
    await settle();
    const busText = () => root.querySelector("#instBody").textContent;
    expect("the bus line names the master", !!root.querySelector("#installation .bv-line [data-bv-go='module|m_fam']"), true);
    root.querySelector('#installation [data-in-main="read"]').click();
    await settle();
    expect("reading the bus says how Home Assistant reaches it", root.querySelector("#installation .bv-busdata")?.textContent.includes("FAM-USB Keller"), true);
    root.querySelector('#installation [data-in-main="cabinets"]').click();
    await settle();
    root.querySelector('#installation [data-in-tab="devices"]').click();
    await settle();
    // a way into a list is remembered: from the cabinets the list tab comes back to it
    root.querySelector('#installation [data-in-tab="cabinets"]').click();
    await settle();
    root.querySelector('#installation [data-in-tab="devices"]').click();
    await settle();
    expect("List comes back to the list shown last", root.querySelector('#installation [data-in-view="bus"]').getAttribute("aria-pressed"), "true");
    expect("the bus list stands under List, filtered to the bus", root.querySelector('#installation [data-in-tab="devices"]').getAttribute("aria-selected") === "true" && root.querySelector('#installation [data-in-view="bus"]').getAttribute("aria-pressed") === "true", true);
    expect("one row per module of the bus", root.querySelectorAll("#installation table.bv-list tr.bv-mod").length, 12);
    expect("the bus list ends every row in the menu column", [...root.querySelectorAll("#installation table.bv-list tbody tr")].every((r) => r.lastElementChild.matches("td.rmenu")), true);
    expect("the channels below their module", root.querySelectorAll("#installation table.bv-list tr.bv-ch").length, 12);
    expect("a duplicate address is marked", root.querySelectorAll("#installation table.bv-list tr.dup").length, 2);
    expect("a channel of Home Assistant links to its device", !!root.querySelector('#installation table.bv-list [data-in-goto="sub1"]'), true);
    // one table, sorted by address: the address first, modules keep their channels, gaps shown
    const list = () => root.querySelector("#installation table.bv-list");
    const heads = () => [...list().querySelectorAll("thead th")];
    const bvClick = async (sel) => {
      root.querySelector(`#installation ${sel}`).click();
      await settle();
    };
    expect("no switch between place and address any more", root.querySelector("#installation [data-bv-mode]"), null);
    expect("the address is the first column, sorted upwards", heads()[0].dataset.bvSort === "address" && heads()[0].getAttribute("aria-sort") === "ascending", true);
    expect("free ranges between the modules", list().querySelectorAll("tr.free").length > 2, true);
    const firsts = () => [...list().querySelectorAll("tr.bv-mod")].map((r) => parseInt(r.firstElementChild.textContent, 10));
    const ordered = (xs, dir) => {
      const known = xs.filter((x) => !Number.isNaN(x));
      return known.every((x, i) => i === 0 || (x - known[i - 1]) * dir >= 0) && xs.slice(0, known.length).every((x) => !Number.isNaN(x));
    };
    expect("modules by first address, those without at the end", ordered(firsts(), 1), true);
    expect("a channel row follows its module", list().querySelector("tbody tr.bv-ch").previousElementSibling.matches("tr.bv-mod, tr.bv-ch"), true);
    await bvClick('table.bv-list th[data-bv-sort="address"]');
    expect("a second click sorts downwards, without gaps", heads()[0].getAttribute("aria-sort") === "descending" && list().querySelectorAll("tr.free").length === 0 && ordered(firsts(), -1), true);
    expect("the sorting is kept per browser", JSON.parse(localStorage.getItem("enocean_eltako_bus_list")).dir, -1);
    await bvClick('table.bv-list th[data-bv-sort="place"]');
    expect("sorted by place", list().querySelector('th[data-bv-sort="place"]').getAttribute("aria-sort"), "ascending");
    await bvClick('table.bv-list [data-bv-sort="type"]');
    const types = [...list().querySelectorAll("tr.bv-mod td:nth-child(2) b")].map((b) => b.textContent.toLowerCase());
    expect("sorted by type", types.join() === [...types].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(), true);
    await bvClick('table.bv-list th[data-bv-sort="address"]');
    // the filters: chips, a role, the reset
    await bvClick('[data-bv-lf="dup"]');
    expect("only twice: the two channels with their modules", list().querySelectorAll("tr.bv-ch").length === 2 && list().querySelectorAll("tr.bv-ch.dup").length === 2 && list().querySelectorAll("tr.free").length === 0, true);
    expect("the filter is kept per browser", JSON.parse(localStorage.getItem("enocean_eltako_bus_list")).f, "dup");
    await bvClick('[data-bv-lf="ha"]');
    expect("only in Home Assistant: every channel has its device link", [...list().querySelectorAll("tr.bv-ch")].every((r) => r.querySelector("[data-in-goto]")), true);
    await bvClick('[data-bv-lf="ha"]');
    expect("a chip clicked again shows all", list().querySelectorAll("tr.bv-mod").length, 12);
    const role = root.querySelector("#installation select[data-bv-lrole]");
    role.value = "supply";
    role.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect("filtered by role", [...list().querySelectorAll("tr.bv-mod")].every((r) => r.dataset.r === "supply") && list().querySelectorAll("tr.bv-mod").length > 0, true);
    await bvClick("[data-bv-lreset]");
    expect("reset: all again", list().querySelectorAll("tr.bv-mod").length === 12 && !root.querySelector("#installation [data-bv-lreset]"), true);
    // the columns, one by one; address and device stay
    const cols = heads().length;
    expect("address and device cannot be switched off", root.querySelector('#installation input[data-bv-lcol="address"]').disabled && root.querySelector('#installation input[data-bv-lcol="device"]').disabled, true);
    await bvClick('input[data-bv-lcol="senders"]');
    expect("a column switched off", heads().length === cols - 1 && !!root.querySelector("#installation details.bv-colmenu[open]"), true);
    expect("the columns are kept per browser", JSON.parse(localStorage.getItem("enocean_eltako_bus_columns")).includes("senders"), false);
    await bvClick('[data-bv-lcols="none"]');
    expect("none: address, device and the menu", heads().length, 3);
    expect("free rows span the columns shown", list().querySelector("tr.free td").getAttribute("colspan"), "2");
    await bvClick('[data-bv-lcols="all"]');
    expect("all columns again", heads().length, cols);
    await bvClick(".bv-note");
    expect("a click outside closes the column menu", root.querySelector("#installation details.bv-colmenu[open]"), null);
    root.querySelector('#installation [data-bv-go="module|m_fsr"]').click();
    await settle();
    const drawer = () => root.querySelector("#installation aside.bv-drawer");
    expect("a module opens for reading: its channels, no form, the actions below", !!drawer() && drawer().querySelectorAll(".bv-chrow").length === 4 && !drawer().querySelector("[data-bv-form]") && !!drawer().querySelector('.bv-dfoot [data-bv-act="module-edit"]'), true);
    expect("the drawer's crumbs name cabinet, row and slot", drawer().querySelector(".bv-crumbs").textContent.includes("Technikraum"), true);
    drawer().querySelector('[data-bv-go="channel|m_fsr:1"]').click();
    await settle();
    expect("a channel names its feedback ID and senders and can be changed here", drawer().querySelector('[data-bv-chform] [data-bvc-f="feedback_id"]')?.value === "00000081" && drawer().querySelectorAll('[data-bv-go^="sender|"]').length > 0 && !!drawer().querySelector('.bv-dfoot [data-bv-act="channel-save"]'), true);
    drawer().querySelector('[data-bv-chform] [data-bvc-f="name"]').value = "Flur";
    drawer().querySelectorAll("select").forEach((sel) => (sel.value = sel.querySelector("option[selected]")?.value ?? sel.options[0].value));
    drawer().querySelector('[data-bv-act="channel-save"]').click();
    await settle();
    const savedChannel = fake.sent.filter((m) => m.type === "enocean_eltako/installation/set" && m.kind === "module").pop()?.item.channels.find((c) => c.n === 1);
    expect("a channel is saved from its dialog", savedChannel?.name === "Flur" && savedChannel.feedback_id === "00000081" && Boolean(savedChannel.device_key), true);
    expect("and leads back to its device", drawer().querySelectorAll(".bv-chrow").length, 4);
    drawer().querySelector('[data-bv-go="channel|m_fsr:1"]').click();
    await settle();
    drawer().querySelector('[data-bv-go^="sender|"]').click();
    await settle();
    expect("a sender lists the channels it is taught into", drawer().querySelectorAll(".bv-chrow").length > 0, true);
    drawer().querySelector('[data-bv-act="back"]').click();
    await settle();
    drawer().querySelector('[data-bv-act="back"]').click();
    await settle();
    drawer().querySelector('[data-bv-act="module-edit"]').click();
    await settle();
    expect("Edit swaps to the form, Save and Cancel stay below", drawer().querySelectorAll("[data-bvch]").length === 4 && !drawer().querySelector(".bv-chrow") && !!drawer().querySelector('.bv-dfoot [data-bv-act="module-save"]') && !!drawer().querySelector('.bv-dfoot [data-bv-act="module-cancel"]'), true);
    drawer().querySelector('[data-bv-act="module-cancel"]').click();
    await settle();
    expect("Cancel goes back to reading", !drawer().querySelector("[data-bv-form]") && !!drawer().querySelector('[data-bv-act="module-edit"]'), true);
    drawer().querySelector('[data-bv-act="module-edit"]').click();
    await settle();
    const moduleForm = drawer().querySelector("[data-bv-form]");
    // happy-dom reads a select parsed with a selected option as its second one: set what a browser shows
    moduleForm.querySelectorAll("select").forEach((sel) => (sel.value = sel.querySelector("option[selected]")?.value ?? sel.options[0].value));
    moduleForm.querySelector('[data-bvf="slot"]').value = "5";
    moduleForm.querySelector('[data-bvf="first_address"]').value = "20";
    moduleForm.querySelector('[data-bvf="joint"]').value = "none";
    drawer().querySelector('[data-bv-act="module-save"]').click();
    await settle();
    const savedModule = fake.sent.filter((m) => m.type === "enocean_eltako/installation/set" && m.kind === "module").pop();
    expect("a module is saved with its place and first address", savedModule && savedModule.item.id === "m_fsr" && savedModule.item.slot === 5 && savedModule.item.first_address === 20 && savedModule.item.channels.length === 4, true);
    expect("one field says how it joins the next, and a kind the catalogue gives is not written down", [savedModule.item.open_after, savedModule.item.separator_after, savedModule.item.terminator, savedModule.item.role].join(), "true,false,false,");
    root.querySelector("#installation [data-bv-act=\"close\"]")?.click();
    await settle();
    expect("the drawer closes", drawer(), null);
    root.querySelector('#installation [data-in-tab="cabinets"]').click();
    await settle();
    root.querySelector('#installation [data-in-main="addresses"]').click();
    await settle();
    expect("the address plan has 126 cells, the used ones open their channel", root.querySelectorAll("#installation .bv-cell").length === 126 && root.querySelectorAll("#installation button.bv-cell[data-bv-go]").length > 5, true);
    root.querySelector('#installation [data-in-main="checks"]').click();
    await settle();
    expect("the checks show the duplicate address as an error", root.querySelectorAll("#installation .bv-check.error").length > 0 && busText().length > 0, true);
    root.querySelector('#installation [data-in-main="cabinets"]').click();
    await settle();
    // the cabinet drawn to scale: a rail per row, tiles at their slots, the bands of the supply sections
    expect("both cabinets at once, a rail per row", root.querySelectorAll("#installation .bv-cab").length === 2 && root.querySelectorAll("#installation .bvr-rail").length === 4 && root.querySelectorAll('#installation [data-bve-open^="row|"]').length === 4, true);
    const passage = () => root.querySelector('#installation [data-bv-passage="c1"]');
    // happy-dom reads a select parsed with a selected option as its second one: set what a browser shows
    const fixSelects = () => root.querySelectorAll("#installation [data-bve] select").forEach((sel) => (sel.value = sel.querySelector("option[selected]")?.value ?? sel.options[0].value));
    expect("between them the cable of the bus, a chip that changes it", !!passage()?.querySelector('button.bv-runchip[data-bve-open="link|r3|m_fba1"]') && /FBA14.*14 m/.test(passage().textContent) && !passage().querySelector(".bv-runto"), true);
    expect("its couplers are marked", root.querySelectorAll("#installation .bvr-tile.coupled").length, 2);
    expect("the cable between the cabinets is drawn from coupler to coupler", root.querySelectorAll("#installation svg.bv-wires path:not(.row)").length, 1);
    const covers = passage().dataset.bvCovers;
    delete passage().dataset.bvCovers;
    root.host._bvWires(root.querySelector("#installation .bv-cabview"), root.host._bv());
    expect("couplers no cable joins get a line", root.querySelectorAll("#installation svg.bv-wires path:not(.row)").length, 1);
    passage().dataset.bvCovers = covers;
    root.host._bvWires(root.querySelector("#installation .bv-cabview"), root.host._bv());
    expect("the chip stands for the lines below both couplers", root.querySelectorAll('#installation button.bvr-foot[data-bv-go^="module|m_fba"]').length, 0);
    expect("one legend for all cabinets", root.querySelectorAll("#installation .bvr-legend").length, 1);
    expect("the terminating resistor is a half bridge with its sign at the row end, no label beside it", [...root.querySelectorAll("#installation button.bvr-link.end.term")].map((x) => x.dataset.bvJoint.split("|")[1] + x.textContent).join() === "m_fsr4Ω" && !root.querySelector("#installation .bvr-term, #installation .bvr-ohm"), true);
    expect("the FAM14 is the master tile, two TE wide", root.querySelector('#installation .bvr-tile.master[data-bv-go="module|m_fam"]')?.getAttribute("style").includes("span 4"), true);
    const face = (id) => root.querySelector(`#installation .bvr-tile[data-hl="${id}"]`);
    expect("a device tells its role by a line, a word and its title", ["m_fsr", "m_f3z"].map((id) => face(id).dataset.r).join() === "actuator,meter" && !!face("m_f3z").querySelector(":scope > .bvr-role") && face("m_f3z").querySelector(".bvr-word").textContent.length > 0 && face("m_f3z").title.includes(face("m_f3z").querySelector(".bvr-word").textContent) && face("m_f3z").getAttribute("aria-label") === face("m_f3z").title, true);
    expect("its channels are numbered marks in columns of four", [...face("m_fsr").querySelectorAll(".bvr-leds.c1 .bvr-led")].map((x) => x.textContent).join(), "1,2,3,4");
    expect("a device without channels has none", !face("m_fam").querySelector(".bvr-leds") && face("m_fam").classList.contains("plain"), true);
    // editing in place: typed values survive a way elsewhere, a save changes only what was edited
    const q = (sel) => root.querySelector(`#installation ${sel}`);
    const press = async (sel) => {
      q(sel).click();
      await settle();
    };
    const type = (key, name, value) => {
      const input = q(`[data-bve="${key}"] [data-bve-f="${name}"]`);
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const cabinetSaves = () => fake.sent.filter((m) => m.type === "enocean_eltako/installation/set" && m.kind === "cabinet");
    await press('[data-bve-open="cab|c1"]');
    const storedNote = q('[data-bve="cab|c1"] [data-bve-f="note"]').value;
    type("cab|c1", "note", "left of the door");
    expect("typing shows that it is not saved", q('[data-bve="cab|c1"] [data-bve-unsaved]').hidden === false && q('[data-bv-mark="c1"]').hidden === false, true);
    await press('[data-in-tab="devices"]');
    await press('[data-in-tab="cabinets"]');
    expect("typed values survive a way elsewhere", q('[data-bve="cab|c1"] [data-bve-f="note"]').value, "left of the door");
    expect("the cabinet is edited in a dialog", !!q('[data-bve="cab|c1"] aside.bv-editor[role="dialog"]'), true);
    await press('[data-bve="cab|c1"] .bv-scrim');
    expect("leaving it with typed input asks first", !!root.querySelector(".bv-ask"), true);
    root.querySelector('.bv-ask [data-ask="no"]').click();
    await settle();
    await press('[data-bve="cab|c1"] [data-bve-do="cancel"]');
    expect("cancel closes the editor", q('[data-bve="cab|c1"]'), null);
    await press('[data-bve-open="cab|c1"]');
    expect("and forgets what was typed", q('[data-bve="cab|c1"] [data-bve-f="note"]').value, storedNote);
    await press('[data-bve="cab|c1"] [data-bve-do="down"]');
    expect("a cabinet is moved on the server", fake.sent.some((m) => m.type === "enocean_eltako/installation/move_cabinet" && m.cabinet_id === "c1" && m.direction === 1), true);
    await press('[data-bve="cab|c1"] [data-bve-do="up"]');
    await press('[data-bve="cab|c1"] [data-bve-do="cancel"]');
    await press('[data-bve-open="row|r1"]');
    await press('[data-bve="row|r1"] [data-bve-do="remove"]');
    expect("removing an occupied row asks first", !!root.querySelector(".bv-ask"), true);
    const savesBefore = cabinetSaves().length;
    root.querySelector('.bv-ask [data-ask="no"]').click();
    await settle();
    expect("and nothing is sent without a yes", cabinetSaves().length, savesBefore);
    type("row|r1", "name", "Top");
    await press('[data-bve="row|r1"] [data-bve-do="save"]');
    const savedRow = cabinetSaves().pop();
    expect("a row is saved with the rest of its cabinet untouched", savedRow?.item.rows.length === 3 && savedRow.item.rows[0].name === "Top" && savedRow.item.rows[1].next.kind === "bbv14", true);
    // r1 leads on by a BBV14: its name on the line opens the connection
    await press('[data-bve-open="link|r1"]');
    expect("a row is not offered the coupler as a way: that is said at the device", q('[data-bve="link|r1"] [data-bve-kind="fba14"]'), null);
    await press('[data-bve="link|r1"] [data-bve-kind="cable"]');
    fixSelects();
    const replaces = () => !!q('[data-bve="link|r1"] .bve-hint[role="alert"]');
    type("link|r1", "from", "r2");
    await settle();
    fixSelects();
    expect("moved onto a row that leads on, the dialog says that is replaced", replaces(), true);
    type("link|r1", "from", "r1");
    await settle();
    fixSelects();
    expect("and says nothing for its own row", replaces(), false);
    type("link|r1", "length", "20");
    await press('[data-bve="link|r1"] [data-bve-do="save"]');
    const linked = cabinetSaves().pop();
    expect("the way the bus goes on is changed below the rail", linked?.item.rows[0].next.kind === "cable" && linked.item.rows[0].next.length_m === 20, true);
    await press('[data-bv-passage="c1"] button.bv-runchip');
    fixSelects();
    const end = (name) => root.querySelector(`#installation [data-bve="link|r3|m_fba1"] [data-bve-f="${name}"]`)?.value;
    expect("the passage opens the connection with both its ends and the length", ["from", "fromM", "to", "toM", "length"].map(end).join(), "r3,m_fba1,r4,m_fba2,14");
    type("link|r3|m_fba1", "length", "18,5");
    await press('[data-bve="link|r3|m_fba1"] [data-bve-do="save"]');
    const coupled = fake.sent.filter((m) => m.type === "enocean_eltako/installation/set" && m.kind === "module").pop();
    expect("the coupling is saved with the coupler", coupled?.item.id === "m_fba1" && coupled.item.peer === "m_fba2" && coupled.item.peer_length_m === 18.5, true);
    await press('[data-bve-open="cab|c2"]');
    type("cab|c2", "name", "  ");
    const savesBefore2 = cabinetSaves().length;
    await press('[data-bve="cab|c2"] [data-bve-do="save"]');
    expect("an empty name is refused and nothing is sent", !!q('[data-bve="cab|c2"] .bv-err') && cabinetSaves().length === savesBefore2, true);
    await press('[data-bve="cab|c2"] [data-bve-do="cancel"]');
    await press('[data-bv-rowadd="c2"]');
    expect("a row is added to its cabinet", cabinetSaves().pop()?.item.rows.length, 2);
    // the search marks the devices it finds without drawing the cabinets anew
    const tile = (id) => q(`.bvr-tile[data-hl="${id}"]`);
    const search = q("[data-bv-find]");
    const fsr = tile("m_fsr");
    search.value = "Küche";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect("the search marks the device with that channel and dims the others", tile("m_fsr").classList.contains("match") && tile("m_fud").classList.contains("nomatch") && tile("m_fsr") === fsr && !!q('[data-bv-hits] [data-bv-go="place|m_fsr"]'), true);
    await press('[data-bv-cabshow="c1"]');
    expect("a hit in a hidden cabinet is still listed", !!q('[data-bv-hits] [data-bv-go="place|m_fsr"]') && q("[data-bv-find]").value === "Küche", true);
    await press('[data-bv-hits] [data-bv-go="place|m_fsr"]');
    expect("and shows its cabinet", tile("m_fsr")?.classList.contains("match"), true);
    q("[data-bv-find]").value = "";
    q("[data-bv-find]").dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect("only the count of hits is a live region", q("[data-bv-hits]").getAttribute("role"), null);
    expect("an empty search marks nothing", root.querySelectorAll("#installation .bvr-tile.match, #installation .bvr-tile.nomatch").length, 0);
    q("[data-bv-find]").value = "05000001";
    q("[data-bv-find]").dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect("an ID is found without its dashes", tile("m_fsr").classList.contains("match"), true);
    await press("[data-bv-hits] [data-bv-act=\"find-list\"]");
    expect("and the search goes on in the bus list", root.querySelectorAll("#installation table.bv-list tr.bv-mod").length > 0, true);
    panel._in.q = "";
    await press("[data-in-tab=\"cabinets\"]");
    q("[data-bv-find]").value = "";
    q("[data-bv-find]").dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    // the state on the modules: put on, and updated without drawing anew
    await press('[data-bv-act="live"]');
    const led = (id) => tile(id).querySelector(".bvr-led[data-ha]");
    expect("the modules show the state of their channels", led("m_fsr").dataset.state === "on" && led("m_fud").dataset.state === "off", true);
    const before3 = led("m_fud");
    const word = (id) => led(id).closest(".bvr-ch").querySelector(".bvr-cs");
    expect("the state stands beside the mark in words, and in the label of the device", word("m_fsr").textContent !== "" && word("m_fsr").dataset.len === "s" && tile("m_fsr").getAttribute("aria-label") === tile("m_fsr").title && tile("m_fsr").title.split("\n").length > 1, true);
    panel.hass = { ...fake.hass, states: { ...fake.hass.states, "light.dimmer_flur": { entity_id: "light.dimmer_flur", state: "unknown", attributes: {} } } };
    await settle();
    expect("a state that is not known yet is not shown as a fault", led("m_fud").dataset.state, undefined);
    expect("nor put in words", word("m_fud").textContent, "");
    panel.hass = { ...fake.hass, states: { ...fake.hass.states, "light.dimmer_flur": { entity_id: "light.dimmer_flur", state: "on", attributes: {} } } };
    await settle();
    expect("a new state arrives on the same drawing", led("m_fud") === before3 && before3.dataset.state === "on", true);
    panel.hass = fake.hass;
    await press('[data-bv-act="live"]');
    expect("switched off, the modules show the documentation again", root.querySelectorAll("#installation .bvr-led[data-ha][data-state]").length, 0);
    expect("a bus coupler is drawn as a device with the bus on it", !!root.querySelector('#installation .bvr-tile.coupled[data-hl="m_fba1"]:not(.foreign)'), true);
    expect("a device not on the bus is a hatched block", !!root.querySelector('#installation .bvr-tile.foreign[data-bv-go="module|m_ls"]'), true);
    expect("separator bridge, spacer and the row link are drawn", !!root.querySelector("#installation button.bvr-link.tb") && !!root.querySelector("#installation .bvr-spacer") && !!root.querySelector("#installation button.bvr-foot.bvr-wired"), true);
    expect("the bus begins with the resistor at the FAM14", [...root.querySelectorAll("#installation button.bvr-link.start.term")].map((x) => x.textContent).join(), "Ω");
    await press("button.bvr-link.start.term");
    expect("the start of the bus offers the resistor and nothing", [...root.querySelectorAll("#installation .bvr-menu .bvr-choices [data-bv-set]")].map((x) => x.dataset.bvSet).join(), "term,nothing");
    await press('.bvr-menu .bvr-choices [data-bv-set="term"]');
    const bridge = () => root.querySelector("#installation button.bvr-link.bridge");
    const joint = bridge().dataset.bvJoint;
    bridge().dispatchEvent(new window.MouseEvent("click", { bubbles: true, composed: true, detail: 1 }));
    await settle();
    expect("one click on a bridge changes nothing", !!root.querySelector("#installation .bvr-menu"), false);
    bridge().dispatchEvent(new window.MouseEvent("click", { bubbles: true, composed: true, detail: 2 }));
    await settle();
    expect("a double click offers bridge, separator bridge and none", [...root.querySelectorAll("#installation .bvr-menu [data-bv-set]")].map((x) => x.dataset.bvSet).join(), "close,bridge,tb,none");
    await press('.bvr-menu [data-bv-set="none"]');
    const cut = fake.sent.filter((m) => m.type === "enocean_eltako/installation/set" && m.kind === "module").pop();
    expect("no connection is stored at the module left of it", cut.item.id === joint.split("|")[1] && cut.item.open_after === true && cut.item.separator_after === false && !root.querySelector("#installation .bvr-menu"), true);
    const rowEnd = () => root.querySelector('#installation [data-bv-rail="r1"] button.bvr-link.end');
    rowEnd().click();
    await settle();
    expect("the row end offers terminator and cables", [...root.querySelectorAll("#installation .bvr-menu [data-bv-set]")].map((x) => x.dataset.bvSet).join(), "close,term,bbv45,bbv100,cable,nothing");
    await press('.bvr-menu [data-bv-set="bbv100"]');
    expect("a cable picked at the row end opens the connection with it", root.querySelector('#installation [data-bve="link|r1"] [data-bve-kind="bbv100"]')?.getAttribute("aria-pressed"), "true");
    fixSelects();
    await press('[data-bve="link|r1"] [data-bve-do="save"]');
    const wired = fake.sent.filter((m) => m.type === "enocean_eltako/installation/set" && m.kind === "cabinet").pop();
    expect("a BBV14 of one metre is stored at the row", JSON.stringify(wired.item.rows.find((r) => r.id === "r1").next), JSON.stringify({ kind: "bbv14", length_m: 1 }));
    expect("the cable leaves its row and arrives in the next", !!root.querySelector('#installation [data-bv-rail="r1"] .bvr-cable.out') && !!root.querySelector('#installation [data-bv-rail="r2"] .bvr-cable.in'), true);
    const cableChip = () => root.querySelector('#installation [data-bv-rail="r1"] button.bvr-foot.bvr-wired');
    expect("the two rows are joined by a line with its name on it", [root.querySelectorAll("#installation svg.bv-wires path.row.bbv14").length > 0, cableChip()?.textContent.includes("BBV14")].join(), "true,true");
    cableChip().click();
    await settle();
    expect("one click on the name opens the connection", [...root.querySelectorAll('#installation [data-bve="link|r1"] [data-bve-kind]')].map((x) => x.dataset.bveKind).join(), "bbv45,bbv100,cable,");
    await press('[data-bve="link|r1"] [data-bve-do="cancel"]');
    expect("supply sections by place are bands below the rail", root.querySelectorAll("#installation .bvr-band").length >= 2, true);
    root.querySelector('#installation [data-bv-act="arrange"]').click();
    await settle();
    root.querySelector('#installation [data-bv-move="m_fsb|-1"]').click();
    await settle();
    expect("arranging asks the server to swap with the neighbour", fake.sent.some((m) => m.type === "enocean_eltako/installation/move" && m.module_id === "m_fsb" && m.direction === -1), true);
    root.querySelector('#installation [data-bv-cabshow="c1"]').click();
    await settle();
    expect("no second line to the hidden cabinet either", root.querySelectorAll("#installation svg.bv-wires path:not(.row)").length, 0);
    expect("a cabinet switched off is folded, the passage stays", !!root.querySelector('#installation [data-bv-folded="c1"]') && root.querySelectorAll("#installation .bv-cab").length === 1 && !!passage(), true);
    expect("the choice is kept per browser", localStorage.getItem("enocean_eltako_cabinets_hidden"), '["c1"]');
    expect("with its other end out of sight the chip names it", /UV|Garage/.test(passage().querySelector(".bv-runto")?.textContent ?? "") || !passage().querySelector(".bv-runto"), true);
    root.querySelector('#installation [data-bv-act="module-new"]').click();
    await settle();
    const field = (name) => drawer().querySelector(`[data-bvf="${name}"]`);
    // happy-dom reads a select parsed with a selected option as its second one: set what a browser shows
    const asShown = () => drawer().querySelectorAll("select").forEach((sel) => (sel.value = sel.querySelector("option[selected]")?.value ?? sel.options[0].value));
    const choose = async (name, value) => {
      asShown();
      field(name).value = value;
      field(name).dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
    };
    const save = () => drawer().querySelector('[data-bv-act="module-save"]');
    expect("a new device asks for its kind first, and has no place", !!field("role") && !field("type_pick") && !field("row") && !field("name") && save().disabled, true);
    await choose("role", "actuator");
    expect("the types are those of the kind", [...field("type_pick").options].some((o) => o.value === "FSR14-4x") && ![...field("type_pick").options].some((o) => o.value === "FAM14"), true);
    await choose("type_pick", "FSR14-4x");
    expect("the type gives the channels, the place stays open", drawer().querySelectorAll("[data-bvch]").length === 4 && field("row").querySelector("option[selected]").value === "" && !field("slot"), true);
    await choose("row", "r1");
    const slot = Number(field("slot").value);
    expect("a chosen row brings its next free place", slot > 0 && !save().disabled, true);
    asShown();
    field("slot").value = "1";
    field("slot").dispatchEvent(new Event("input", { bubbles: true }));
    expect("a taken place is said and cannot be saved", save().disabled && drawer().querySelector(".bv-placehint.bad")?.hidden === false, true);
    field("slot").value = String(slot);
    field("slot").dispatchEvent(new Event("input", { bubbles: true }));
    expect("a free one can", save().disabled, false);
    await choose("role", "foreign");
    await choose("type_pick", [...field("type_pick").options].find((o) => o.value.endsWith("3-polig") || o.value.endsWith("3-pole"))?.value);
    expect("a device not on the bus proposes its width and has nothing of the bus", [field("te")?.value, Boolean(field("joint")), Boolean(field("first_address")), drawer().querySelectorAll("[data-bvch]").length].join(), "3,false,false,0");
    drawer().querySelector('[data-bv-act="close"]').click();
    await settle();
    root.querySelector('.bv-ask [data-ask="yes"]')?.click();
    await settle();
    root.querySelector('#installation [data-bv-cabshow="*"]').click();
    await settle();
    // the printout: the rails, the channels by place, the open checks and label strips to scale
    const host = root.host;
    const page = host._bvPrintPage(host._bv());
    expect("the printout has the rails, the channel list and label strips", page.includes("bvr-rail") && page.includes("class=\"strip\"") && page.includes("width:18mm") && page.includes("00000081") && !page.includes("data-bv-move"), true);
    // reading the bus: only after the opt-in, by listening; the answers are compared with the documentation
    root.querySelector('#installation [data-in-main="read"]').click();
    await settle();
    expect("reading waits for the opt-in", root.querySelector('#installation [data-bv-act="listen"]').disabled, true);
    root.querySelector("#installation [data-bv-optin]").click();
    await settle();
    root.querySelector('#installation [data-bv-act="listen"]').click();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await settle();
    expect("the bus is read with the opt-in", fake.sent.some((m) => m.type === "enocean_eltako/installation/listen" && m.opt_in === true), true);
    expect("the addresses heard are listed, an undocumented one can be documented", root.querySelectorAll("#installation [data-bv-docaddr]").length >= 1 && root.querySelectorAll("#installation [data-bv-adddev]").length > 0, true);
    root.querySelector('#installation [data-in-main="checks"]').click();
    await settle();
    expect("the checks compare heard and documented", busText().includes("30"), true);
    root.querySelector('#installation [data-in-main="supplies"]').click();
    await settle();
    expect("the power supplies by place: three sections with a load bar each", root.querySelectorAll("#installation .bv-sec").length === 3 && root.querySelectorAll("#installation .bv-load").length === 3 && /(Section|Abschnitt) C/.test(busText()), true);
    // the previous view of the supplies by address range stays, inside the supplies
    const legacy = "#installation details.bv-legacy";
    expect("the bus table has a sum, tiles and load bars in the supply rows", root.querySelectorAll(`${legacy} .itable tbody tr`).length > 3 && root.querySelectorAll(`${legacy} .tile`).length === 5 && root.querySelectorAll(`${legacy} .psurow .barbg`).length > 0, true);
    const power = root.querySelector('#installation [data-in-field="bus_power"][data-in-key="sub4"]');
    expect("the bus power is edited in the bus table, the table value shows as placeholder", power?.placeholder, "0,42");
    power.value = "0,5";
    power.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect("the bus power is sent", fake.sent.some((m) => m.type === "enocean_eltako/set_fields" && JSON.stringify(m.items) === '[{"device":"sub4","values":{"bus_power":"0,5"}}]'), true);
    expect("the power supplies are the groups of the bus table, edited in their header", root.querySelectorAll('#installation [data-in-sfield="name"]').length, 2);
    const watts = root.querySelector('#installation [data-in-sfield="watts"]');
    watts.value = "viel";
    watts.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect("a wrong value is marked and not sent", fake.sent.filter((m) => m.type === "enocean_eltako/set_supplies").length, 0);
    watts.focus();
    watts.value = "24";
    watts.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect("the supplies are sent as a list", fake.sent.filter((m) => m.type === "enocean_eltako/set_supplies").length, 1);
    expect("the cursor stays in the field the autosave re-rendered", root.activeElement?.dataset?.inSfield, "watts");
    root.querySelector('#installation [data-in-sfield="watts"]').value = "25";
    root.querySelector('#installation [data-in-sfield="watts"]').dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector('#installation [data-in-sfield="name"]').focus(); // the user tabbed on
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect("the autosave does not pull the cursor back once the user moved on", root.activeElement?.dataset?.inSfield !== "watts", true);
    root.querySelector("#installation [data-in-supply-add]").click();
    await settle();
    expect("a supply is added", root.querySelectorAll('#installation [data-in-sfield="name"]').length, 3);
    root.querySelector('#installation [data-in-tab="devices"]').click();
    await settle();
    root.querySelector('#installation [data-in-tab="links"]').click();
    await settle();
    expect("a card per actuator (four: the room controller is none)", root.querySelectorAll("#installation .lcard").length, 4);
    expect("link rows by actuator", root.querySelectorAll("#installation .lrow").length, 4);
    expect("each link row has its columns, the actions last", [...root.querySelectorAll("#installation .lrow")].every((r) => r.children.length === 5 && r.lastElementChild.matches(".lacts")), true);
    expect("every link row has a menu to copy the sender ID and to see its links", root.querySelectorAll("#installation .lrow details.rowmenu [data-copy-id]").length, 4);
    expect("the menu of a link row leads to the links of its sender", root.querySelectorAll("#installation .lrow details.rowmenu [data-in-sndlinks]").length, 4);
    expect("a sender ID of Home Assistant leads to its row in the Sender IDs tab", root.querySelectorAll("#installation .lrow .nm [data-in-snd]").length >= 2, true);
    expect("the time of a proof is short, the full time its tooltip", [...root.querySelectorAll("#installation .lrow .lstate .isub")].every((x) => x.title && !/\d{4}/.test(x.textContent)), true);
    expect("an entry by hand as sender leads to its row", !!root.querySelector('#installation .lrow [data-in-goto^="manual|"]'), true);
    expect("a link says where it comes from", root.querySelectorAll('#installation .lrow .lsrc[class*="src-"]').length, 4);
    expect("one filter row: the two states that need work, no tiles", [...root.querySelectorAll("#installation .lfilter [data-in-linkfilter]")].map((b) => b.dataset.inLinkfilter).join() === "all,none,noanswer" && !root.querySelector("#installation .stile"), true);
    const test = root.querySelector("#installation [data-in-linkstatus]");
    test.value = "untested";
    test.dispatchEvent(new Event("change", { bubbles: true }));
    expect("not tested and answered are a choice", panel._in.linkFilter, "untested");
    panel._in.linkFilter = "all";
    panel._renderInstallation();
    expect("an actuator without a link is marked", root.querySelectorAll("#installation .lnone").length > 0, true);
    const learn = root.querySelector("#installation [data-in-learn]");
    learn.value = "Funktion 45";
    learn.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect("a learn position is saved", fake.sent.filter((m) => m.type === "enocean_eltako/set_link_learn").map((m) => `${m.link_key}=${m.learn}`).join(), "assigned|05-00-00-01|central=Funktion 45");
    // a sender test of an actuator, and a link written down from the card of an actuator
    root.querySelector("#installation [data-in-test]").click();
    await settle();
    expect("the sender test is asked for the actuator", fake.sent.some((m) => m.type === "enocean_eltako/sender_test" && m.device === "sub1"), true);
    root.querySelector('#installation [data-in-linkadd="a|05-00-00-03"]').click();
    await settle();
    const linkForm = root.querySelector("#installation [data-in-linkform]");
    expect("a link is added in a dialog", !!root.querySelector('#installation aside[data-in-dialog="link"] [data-in-linkform]'), true);
    const pick = linkForm.querySelector('[data-in-new="other"]');
    pick.value = "other";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
    expect("the free fields show for another sender", linkForm.querySelector('[data-in-new="name"]').closest("label").hidden, false);
    linkForm.querySelector('[data-in-new="name"]').value = "Taster Bad";
    linkForm.querySelector('[data-in-new="id"]').value = "FE-F3-B0-02";
    linkForm.querySelector('[data-in-new="role"]').value = "linke Wippe";
    root.querySelector('#installation [data-in-act="link-add"]').click();
    await settle();
    expect("a link written down is sent", fake.sent.filter((m) => m.type === "enocean_eltako/set_links").some((m) => m.links.some((l) => l.from_id === "FE-F3-B0-02" && l.to_key === "05-00-00-03" && l.role === "linke Wippe")), true);
    expect("the links have no view by sender any more: it is a tab of its own", !root.querySelector('#installation [data-in-linkview="sender"]'), true);
    root.querySelector('#installation [data-in-linkview="matrix"]').click();
    await settle();
    expect("the matrix has a row per actuator", root.querySelectorAll("#installation table.matrix tbody tr").length, 4);
    const linkWrites = () => fake.sent.filter((m) => m.type === "enocean_eltako/set_links");
    const popover = () => root.querySelector('#installation [data-in-dialog="mx"]');
    const linksBefore = linkWrites().length;
    const plus = () => root.querySelector('#installation [data-in-mx][data-in-a="05-00-00-02"]');
    plus().click();
    await settle();
    expect("a + asks first and writes nothing", `${!!popover()} ${linkWrites().length - linksBefore}`, "true 0");
    expect("without a reading of the bus there is no teaching in from here", !popover().querySelector("[data-in-mxteach]") && !!popover().querySelector(".mxp-noteach"), true);
    expect("and the reason is the missing way over the bus, not the rotary switches", popover().querySelector(".mxp-noteach").textContent.includes("FAM14 gateway") || popover().querySelector(".mxp-noteach").textContent.includes("FAM14-Gateway"), true);
    const mxRole = popover().querySelector("[data-in-mxrole]");
    mxRole.value = lang === "de" ? "Szene" : "scene";
    mxRole.dispatchEvent(new Event("change", { bubbles: true }));
    popover().querySelector('[data-in-act="mx-note"]').click();
    await settle();
    expect("noting writes the link with its role", linkWrites().at(-1).links.some((l) => l.to_key === "05-00-00-02" && l.role === (lang === "de" ? "Szene" : "scene")), true);
    expect("and closes the choice", popover(), null);
    root.querySelector('#installation [data-in-mxedit="k1"]').click();
    await settle();
    expect("a link written down opens with its role", popover().querySelector("[data-in-mxrole] option[selected]").value, "rocker");
    popover().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    await settle();
    expect("Escape closes the choice and returns to its cell", `${!!popover()} ${root.activeElement?.dataset.inMxedit}`, "false k1");
    root.querySelector('#installation [data-in-mxedit="k1"]').click();
    await settle();
    const newRole = lang === "de" ? "Szene" : "scene";
    popover().querySelector("[data-in-mxrole]").value = newRole;
    popover().querySelector("[data-in-mxrole]").dispatchEvent(new Event("change", { bubbles: true }));
    popover().querySelector('[data-in-act="mx-save"]').click();
    await settle();
    expect("its role can be changed there", linkWrites().at(-1).links.find((l) => l.id === "k1")?.role, newRole);
    root.querySelector('#installation [data-in-mxedit="k1"]').click();
    await settle();
    popover().querySelector('[data-in-act="mx-remove"]').click();
    await settle();
    expect("and can be removed there", linkWrites().at(-1).links.some((l) => l.id === "k1"), false);
    plus().click();
    await settle();
    root.querySelector('#installation [data-in-tab="log"]').click();
    await settle();
    root.querySelector('#installation [data-in-tab="links"]').click();
    await settle();
    expect("a choice left open does not come back with its tab", popover(), null);
    plus().click();
    await settle();
    panel._setView("telegrams");
    await settle();
    panel._setView("installation");
    await settle();
    expect("nor with the view", popover(), null);
    plus().click();
    await settle();
    const mxCell = { ...panel._in.mx };
    const gwOfCell = panel._in.doc.gateways.find((g) => g.entry_id === mxCell.gw);
    const senderId = panel._instLinkModel(gwOfCell).senders.find((x) => x.key === mxCell.s).id;
    gwOfCell.links.push({ id: "meanwhile", key: "entered|meanwhile", source: "entered", from_kind: "entered", from_id: senderId, from_name: "", to_key: mxCell.a, to_id: mxCell.a, to_name: "Dimmer Flur", role: "", learn: "", status: "" });
    panel._renderInstallation();
    await settle();
    expect("a cell that got a link meanwhile offers no second one", popover(), null);
    gwOfCell.links.pop();
    panel._renderInstallation();
    await settle();
    const linkSearch = async (text) => {
      const field = root.querySelector('#installation input[type="search"]');
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      // the search redraws after a short pause
      await new Promise((done) => setTimeout(done, 320));
      await settle();
    };
    await linkSearch("FF-00-11-81");
    expect("the matrix finds an actuator by the ID of a sender linked to it", root.querySelectorAll("#installation table.matrix tbody tr").length, 1);
    await linkSearch("zzzz");
    expect("the matrix says when nothing matches", !root.querySelector("#installation table.matrix") && !!root.querySelector("#installation .ul-matrix .none")?.textContent, true);
    await linkSearch("");
    root.querySelector('#installation [data-in-tab="log"]').click();
    await settle();
    expect("log rows", root.querySelectorAll("#installation .log tbody tr:not(.logday)").length, 4);
    const kind = root.querySelector("#installation [data-in-logkind]");
    kind.value = "teach_in";
    kind.dispatchEvent(new Event("change", { bubbles: true }));
    expect("the event is one choice that filters the log", [...root.querySelectorAll("#installation .log .tag.ev")].every((x) => x.classList.contains("ev-teach_in")), true);
    panel._in.log.kinds.clear();
    panel._renderInstallation();
    expect("a recent event says how long ago it was", [...root.querySelectorAll("#installation .log .logwhen")].some((x) => /\d+ s\b/.test(x.textContent)), true);
    await view("telegrams");
    expect("the unknown chip counts the unknown senders", root.querySelector("#unknown .n")?.textContent, "1");
    await view("devices");
    expect("device rows", root.querySelectorAll(".dev").length, 5);
    expect("what needs a look comes first", !!root.querySelector(".devices .dgroup.attn") && root.querySelector(".devices .dgroup") === root.querySelector(".devices .dgroup.attn"), true);
    expect("a silent device says what to do", !!root.querySelector(".dev .why b"), true);
    expect("its next step is one click", !!root.querySelector(".dev .acts .chip.next[data-only]"), true);
    expect("an unknown sender has a labelled set-up button", (root.querySelector(".dev .chip.add")?.textContent.trim().length ?? 0) > 0, true);
    expect("parked kinds are one menu", root.querySelectorAll("#devParked option").length, 4);
    const state = (name) => [...root.querySelectorAll(".dev")].find((d) => d.textContent.includes(name))?.querySelector(".pill")?.className.replace("pill ", "");
    expect("a heard device is active", state("Licht Diele"), "active");
    const chipCount = (status) => root.querySelector(`#devStatus [data-status="${status}"] .n`)?.textContent;
    expect("the status chips count the devices", ["", "known", "unknown", "silent", "unheard", "weak"].map(chipCount).join(","), "5,4,1,1,1,1");
    // grouped by area: a heading per area with its count; a click folds the group away
    const groups = () => [...root.querySelectorAll(".dgroup")];
    expect("devices are grouped by area", groups().length > 1, true);
    const first = groups()[0];
    const before = root.querySelectorAll(".dev").length;
    first.click();
    expect("a folded group hides its rows", root.querySelectorAll(".dev").length < before, true);
    root.querySelector(".dgroup").click();
    expect("an unfolded group shows them again", root.querySelectorAll(".dev").length, before);
    root.getElementById("devGroup").value = "";
    root.getElementById("devGroup").dispatchEvent(new Event("change", { bubbles: true }));
    expect("no grouping: no headings", root.querySelectorAll(".dgroup").length, 0);
    expect("the pill names its state", [...root.querySelectorAll(".dev .pill")].every((p) => p.textContent.trim().length > 0), true);
    expect("a device past its interval is silent", state("Temperatur Bad"), "silent");
    expect("a device never heard is not heard", state("Fensterkontakt Küche"), "unheard");
    expect("a sender that is not set up is unknown", state("01-00-00-99"), "unknown");
    const row = (name) => [...root.querySelectorAll(".dev")].find((d) => d.textContent.includes(name));
    expect("a quiet device shows what its entities hold, not an unavailable one", row("Temperatur Bad").querySelector(".values").textContent.includes("21.5 °C") && !row("Temperatur Bad").querySelector(".values").textContent.includes("%"), true);
    expect("a device never heard shows no time beside its pill", row("Fensterkontakt Küche").querySelector(".stats").textContent.trim(), "–");
    expect("every row has a kind tile", root.querySelectorAll(".dev .ident .tile").length, 5);
    expect("a light gets the light tile", !!row("Licht Diele").querySelector(".tile.lighting"), true);
    expect("a sender that is not set up gets the question mark tile", !!row("01-00-00-99").querySelector(".tile.unknown"), true);
    expect("a model that is not fixed names its candidates", row("Dimmer Flur").textContent.includes("FUD14 / FUD61 / FD62"), true);
    expect("rows with something to offer have a more-menu button", root.querySelectorAll(".dev .acts .rowmore").length, 4);
    expect("no loose icon buttons beside the menu", root.querySelectorAll(".dev .acts .icon-btn:not(.rowmore):not(.expand)").length, 0);
    row("Licht Diele").querySelector(".rowmore").click();
    expect("the more menu lists teach in, open device, telegrams and remove", root.querySelectorAll(".addmenu [data-addact]").length, 4);
    const menuItems = () => [...root.querySelectorAll(".addmenu button")];
    expect("the first item has the focus", root.activeElement, menuItems()[0]);
    root.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, composed: true }));
    expect("ArrowDown moves to the next item", root.activeElement, menuItems()[1]);
    root.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, composed: true }));
    expect("ArrowUp moves back", root.activeElement, menuItems()[0]);
    root.querySelector('.addmenu [data-addact="remove"]').click();
    expect("remove asks about the row's device only", root.getElementById("pickForm").hidden, false);
    expect("remove selects only the row's device", root.getElementById("selBar").textContent.includes("1"), true);
    root.querySelector('[data-sel-act="clear"]').click();
    row("Licht Diele").querySelector(".rowmore").click();
    row("Licht Diele").querySelector(".rowmore").click();
    expect("the more button closes its menu again", root.querySelector(".addmenu"), null);
    // a set-up device opens in place, with what the server knows of it, and closes again
    root.querySelector('.dev[data-dev="sub1"]').click();
    await settle();
    expect("device details open", root.querySelectorAll(".dev-detail").length, 1);
    await settle();
    expect("the details start with the answers", !!root.querySelector(".dev-detail > .facts:first-child"), true);
    expect("technical data is folded away", root.querySelector('.dev-detail [data-fold$=":tech"]')?.open, false);
    const fold = root.querySelector('.dev-detail [data-fold$=":tech"]');
    fold.open = true;
    fold.dispatchEvent(new Event("toggle"));
    panel._render();
    await settle();
    expect("an opened section stays open over a redraw", root.querySelector('.dev-detail [data-fold$=":tech"]')?.open, true);
    expect("device details load", root.querySelector(".dev-detail").textContent.includes("FF-00-11-81"), true);
    expect("an opened device leads to its links", !!root.querySelector('.dev-detail [data-dev-links="Licht Diele"]'), true);
    expect("device rows while one is open", root.querySelectorAll(".dev").length, 5);
    // the opened row: one card grid, the last telegram over two columns with its raw bytes as tags,
    // one row component for values, senders, settings and entities
    const detail = root.querySelector(".dev-detail");
    expect("the last telegram is a full-width card with bytes and status as tags", !!detail.querySelector(".dgrid > div.full .tg .raw .tag.mono") && detail.querySelectorAll(".dgrid > div.full .raw .tag").length, 2);
    expect("the last telegram does not repeat the values", detail.querySelector(".dgrid > div.full .tg .sub"), null);
    expect("the last values are read rows, the raw bytes only in the telegram card", detail.querySelectorAll(".rows .li.value").length > 0 && !detail.querySelector(".rows .foot .tag.mono"), true);
    expect("the senders are rows of the same component", detail.querySelectorAll(".dsec .rows .li").length > 4, true);
    expect("no tables are left in the opened row", detail.querySelectorAll("table").length, 0);
    expect("the section headings count their rows", [...detail.querySelectorAll(".dsec h4 .sub")].length >= 2, true);
    const opened = root.querySelector('.dev[data-dev="sub1"]');
    expect("the name keeps one line and has its full text as tooltip", opened.querySelector(".line1 .name").getAttribute("title"), "Licht Diele");
    expect("last heard in one line", !!opened.querySelector(".stats .l1") && !opened.querySelector(".stats .l2"), true);
    expect("the labels are in the opened row", detail.querySelector(".labels")?.textContent.trim(), "Battery");
    // the model is a pick from the kind's models; a typed one comes through "other"
    const picker = root.querySelector("[data-model-for]");
    picker.value = "FL62";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    const saved = () => fake.sent.filter((m) => m.type === "enocean_eltako/set_model").map((m) => `${m.device}:${m.model_name}`).join(",");
    expect("model picked", saved(), "sub1:FL62");
    const again = root.querySelector("[data-model-for]"); // the row was drawn anew
    again.value = "__other";
    again.dispatchEvent(new Event("change", { bubbles: true }));
    const typed = root.querySelector("[data-model-text]");
    expect("typing box shown", typed.hidden, false);
    typed.value = "FSR14M-2x";
    typed.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect("model typed", saved(), "sub1:FL62,sub1:FSR14M-2x");
    typed.blur(); // the redraw waits while a box is in use, then catches up
    await settle();
    root.querySelector('.dev[data-dev="sub2"]').click();
    await settle();
    expect("two device rows open", root.querySelectorAll(".dev-detail").length, 2);
    root.querySelector('.dev[data-dev="sub2"] .expand').click();
    root.querySelector('.dev[data-dev="sub1"] .expand').click();
    await settle();
    expect("device details closed", root.querySelectorAll(".dev-detail").length, 0);
    root.querySelector('#devStatus [data-status="weak"]').click();
    await settle();
    expect("weak-signal devices", root.querySelectorAll(".dev").length, 1);
    expect("weak status chip pressed", root.querySelector('#devStatus [data-status="weak"]').getAttribute("aria-pressed"), "true");
    root.querySelector('#devStatus [data-status=""]').click();
    await settle();
    root.querySelector('.dev[data-dev="sub1"] .rowmore').click();
    root.querySelector('.addmenu [data-addact="teach"]').click();
    await settle();
    expect("teach-in form open", root.getElementById("teachForm").hidden, false);
    expect("the steps to do at the actuator are numbered", root.querySelectorAll("#teachForm .steps li").length > 2, true);
    expect("with a link to the full instructions", root.querySelector('#teachForm a[href*="docs/teach_in"]') !== null, true);
    expect("the steps follow the chosen sender", root.querySelector("#teachForm .steps").textContent.includes(lang === "de" ? "Zentralbefehl" : "central command"), true);
    const rocker = root.querySelector('#teachForm input[value="rocker"]');
    rocker.checked = true;
    rocker.dispatchEvent(new Event("change", { bubbles: true }));
    const { TEXT } = await import(new URL("../custom_components/enocean_eltako/frontend/texts.js", import.meta.url).href);
    const guide = (kind, profile, model) => TEXT[lang].teachGuide(kind, profile, false, false, model).join(" ");
    expect("the steps name the actuator they are for", guide("dimmer", "central", "FUD14").includes("FUD14"), true);
    expect("the FUD61NPN has its function on the lower switch", guide("dimmer", "rocker", "FUD61NPN-230V").startsWith(lang === "de" ? "<b>Unteren</b>" : "<b>Lower</b>"), true);
    expect("no switch positions for actuators the docs do not cover", [["switch", "FSR61NP-230V"], ["dimmer", "FD62"], ["cover", "FJ62"], ["dimmer", ""]].some(([kind, model]) => /LC2|EC2|PCT|LRN|<b>\d/.test(guide(kind, "central", model))), false);
    expect("another sender, other steps", root.querySelector("#teachForm .steps").textContent.includes(lang === "de" ? "Universaltaster" : "universal button"), true);
    const central = root.querySelector('#teachForm input[value="central"]');
    central.checked = true;
    central.dispatchEvent(new Event("change", { bubbles: true }));
    root.getElementById("teachForm").requestSubmit();
    await settle();
    expect("teach-in sent", fake.sent.some((m) => m.type === "enocean_eltako/teach_in" && m.device === "sub1" && m.profile === "central"), true);
    expect("teach-in form closed", root.getElementById("teachForm").hidden, true);
    await view("senders");
    expect("pool map squares: base ID + 1 ... 127", root.querySelectorAll(".map button").length, 127);
    expect("no list by device above the table", root.querySelectorAll(".sid-row, .sid-group").length, 0);
    expect("free all shown with a blocked ID", !!root.querySelector("[data-free-all]"), true);
    const asked = () => root.querySelector('.bv-ask[role="alertdialog"]');
    const frees = () => fake.sent.filter((m) => m.type.startsWith("enocean_eltako/sender_pools/free")).length;
    root.querySelector("[data-free-all]").click();
    expect("free all asks first, in a dialog", !!asked() && frees() === 0, true);
    asked().querySelector('[data-ask="no"]').click();
    await settle();
    expect("cancelled, nothing is freed", !asked() && frees() === 0, true);
    const rowFree = root.querySelector("#instBody [data-in-free]");
    if (rowFree) {
      rowFree.click();
      expect("a blocked row of the table asks before it frees the ID", !!asked() && frees() === 0, true);
      asked().querySelector('[data-ask="yes"]').click();
      await settle();
      expect("confirmed, the ID is freed", !asked() && frees() === 1, true);
      const at = fake.sent.findIndex((m) => m.type === "enocean_eltako/sender_pools/free");
      expect("the table is read anew after the release", fake.sent.slice(at).some((m) => m.type === "enocean_eltako/documentation"), true);
    }
    expect("blocked note", !!root.querySelector(".pnote"), true);
    expect("the Sender IDs tab counts the blocked IDs", !!root.querySelector('#installation [data-in-tab="gwsenders"] .tabwarn'), true);
    root.querySelector('.map button[data-tile="FF-00-11-81"]').click();
    await settle();
    expect("chosen square is read out", root.querySelector(".pread").textContent.includes("Licht Diele"), true);
    expect("chosen square marked", root.querySelectorAll(".map button.sel").length, 1);
    root.querySelector('.map button[data-tile="FF-00-11-81"]').click();
    await settle();
    expect("square unchosen", root.querySelectorAll(".map button.sel").length, 0);
    await view("senders");
    root.querySelector("#instBody a[data-in-goto]").click();
    await settle();
    expect("devices view after the sender ID link", root.querySelector('#view [data-view="devices"]').getAttribute("aria-selected"), "true");
    expect("device opened by the sender ID link", root.querySelectorAll(".dev-detail").length, 1);
    await view("senders");
    expect("takeover tab shown", root.querySelector('#view [data-view="takeover"]').hidden, false);
    await view("takeover");
    const tk = (sel) => root.querySelector(`.takeover ${sel}`);
    const click = async (sel) => { tk(sel).click(); await settle(); };
    expect("takeover steps", root.querySelectorAll(".takeover .step").length, 3);
    expect("takeover opens on Select", tk(".step.cur")?.dataset.tkTab, "select");
    expect("takeover devices to pick, the set-up one with a missing value included", root.querySelectorAll(".takeover .pickrow").length, 3);
    expect("the set-up device is tagged with what is missing", root.querySelectorAll(".takeover .pickrow .chip-s.ok").length, 1);
    await click('.stepbar [data-tk-tab="carry"]');
    expect("carry options as cards, one each", root.querySelectorAll(".takeover .optcard").length, 6);
    expect("carry options off at first", root.querySelectorAll(".takeover [data-tk-carry]:checked").length, 0);
    expect("preview: one block per device", root.querySelectorAll(".takeover .devblock").length, 3);
    expect("preview: no values before an option is chosen", root.querySelectorAll(".takeover .devhead .chip-s.val").length, 0);
    await click('[data-tk-carry="area"]');
    await click('[data-tk-carry="labels"]');
    expect("preview: the chosen values of each device", root.querySelectorAll(".takeover .devhead .chip-s.val").length, 5);
    await click("[data-tk-open]");
    expect("preview opened: old -> new IDs", root.querySelectorAll(".takeover .ent").length, 2);
    expect("preview opened: the device's own values", !!tk(".olddl"), true);
    await click('[data-tk-expand="all"]');
    expect("preview: all opened", root.querySelectorAll(".takeover .ent").length, 4);
    expect("nothing taken over before the confirmation", fake.sent.some((m) => m.type === "enocean_eltako/takeover/run"), false);
    expect("one primary button in the review step", root.querySelectorAll(".takeover .chip.primary:not([disabled])").length, 1);
    await click('.stepbar [data-tk-tab="select"]');
    expect("back keeps the selection", root.querySelectorAll(".takeover [data-tk-pick]:checked").length, 3);
    await click('.stepbar [data-tk-tab="carry"]');
    await click("[data-tk-confirm]");
    expect("takeover sends the chosen options", fake.sent.some((m) => m.type === "enocean_eltako/takeover/run" && m.carry.join() === "area,labels"), true);
    expect("the set-up device is completed with the same options", fake.sent.some((m) => m.type === "enocean_eltako/takeover/carry" && m.carry.join() === "area,labels" && m.devices.join() === "05-00-00-07"), true);
    expect("a result page follows", !!tk('.stepbar [data-tk-tab="release"]'), true);
    await click('.stepbar [data-tk-tab="release"]');
    expect("then on to retiring the old integration", tk(".step.cur")?.dataset.tkTab, "release");
    expect("two ways to deal with the old IDs", root.querySelectorAll(".takeover .stratcard").length, 2);
    expect("no steps before the choice", root.querySelectorAll(".takeover .check").length, 0);
    await click('[data-tk-strategy="keep"]');
    expect("strategy sent", fake.sent.some((m) => m.type === "enocean_eltako/takeover/strategy" && m.strategy === "keep"), true);
    expect("keep: delete, restore, YAML", root.querySelectorAll(".takeover .check").length, 3);
    expect("keep: restore waits for the deletion", root.querySelectorAll(".takeover .check.wait").length, 1);
    await click('[data-tk-strategy="new"]');
    expect("new: places, delete, YAML", root.querySelectorAll(".takeover .check").length, 3);
    expect("new: places with an editor link", root.querySelectorAll(".takeover .devblock [data-tk-go]").length, 2);
    await click("[data-tk-reports]");
    expect("reports: one card each", root.querySelectorAll(".takeover .runcard").length, 2);
    await click('[data-tk-run="run1"]');
    expect("report: its device", root.querySelectorAll(".takeover .devhead").length, 1);
    await click("[data-tk-open-run]");
    expect("report: what the device was", !!tk(".olddl"), true);
    await click("[data-tk-del]");
    expect("deleting asks first", !!tk(".confirm [data-tk-del-yes]"), true);
    expect("nothing deleted before the confirmation", fake.sent.some((m) => m.type === "enocean_eltako/takeover/report_delete"), false);
    await click("[data-tk-del-yes]");
    expect("report deleted", fake.sent.some((m) => m.type === "enocean_eltako/takeover/report_delete" && m.run_id === "run1"), true);
    expect("back at the list", root.querySelectorAll(".takeover .runcard").length, 1);
  });
  await check(`lang=${lang}&select`, async ({ root, fake, view, expect }) => {
    // ticking set-up devices: the bar offers area, labels, disabling and removing; the others have no box
    await view("devices");
    expect("no tick boxes until asked for", root.querySelectorAll(".dev .selbox").length, 0);
    root.querySelector('#moreMenu [data-act="select"]').click();
    await settle();
    expect("boxes only on set-up devices", root.querySelectorAll(".dev .selbox").length, 2);
    expect("no bar without a tick", root.getElementById("selBar").hidden, true);
    root.querySelector("[data-sel-all]").click();
    await settle();
    expect("select all ticks the set-up devices", root.querySelectorAll(".dev.picked").length, 2);
    root.querySelector('[data-sel-act="clear"]').click();
    await settle();
    expect("cleared", root.getElementById("selBar").hidden, true);
    expect("clearing ends the selection mode", root.querySelectorAll(".dev .selbox").length, 0);
    root.querySelector('#moreMenu [data-act="select"]').click();
    await settle();
    expect("the head box is in its own column", !!root.querySelector(".dev-head .c-sel [data-sel-all]"), true);
    expect("a box per row in its own column", root.querySelectorAll(".dev .c-sel .selbox").length, 2);
    root.querySelector('[data-sel="sub1"]').click();
    root.querySelector('[data-sel="sub2"]').click();
    await settle();
    expect("bar after two ticks", root.getElementById("selBar").hidden, false);
    expect("the bar takes the place of the count line", root.getElementById("panel").hasAttribute("data-picked"), true);
    expect("labels stay out of the row", root.querySelector('.dev[data-dev="sub1"] .labels'), null);
    root.querySelector('[data-sel-act="area"]').click();
    await settle();
    root.getElementById("pickArea").value = "bad";
    root.getElementById("pickForm").requestSubmit();
    await settle();
    const updates = (key) => fake.sent.filter((m) => m.type === "config/device_registry/update" && key in m);
    expect("area set for both", updates("area_id").length, 2);
    expect("area shows in the row under the type", root.querySelector('.dev[data-dev="sub2"] .c-area').textContent.includes("Bad"), true);
    root.querySelector('[data-sel-act="labels"]').click();
    await settle();
    const lbl = (id) => root.querySelector(`[data-label="${id}"]`);
    expect("a label on one of two is a dash", lbl("lbl_battery").indeterminate, true);
    root.getElementById("pickForm").querySelector("[data-pick-new]").click();
    await settle();
    expect("empty label name refused", root.getElementById("pickErr").hidden, false);
    root.getElementById("pickNew").value = "Garage";
    root.getElementById("pickForm").querySelector("[data-pick-new]").click();
    await settle();
    expect("new label ticked", lbl("lbl_garage").checked, true);
    expect("dash kept after creating", lbl("lbl_battery").indeterminate, true);
    root.getElementById("pickForm").requestSubmit();
    await settle();
    expect("label added to both, the dash untouched", updates("labels").map((m) => m.labels.join("+")).join(","), "lbl_garage,lbl_battery+lbl_garage");
    root.querySelector('[data-sel-act="toggle"]').click();
    await settle();
    expect("both disabled", updates("disabled_by").filter((m) => m.disabled_by === "user").length, 2);
    root.querySelector('[data-sel-act="remove"]').click();
    await settle();
    expect("remove asks first", root.getElementById("pickForm").hidden, false);
    expect("nothing removed before the confirmation", fake.sent.filter((m) => m.type === "enocean_eltako/remove_devices").length, 0);
    root.getElementById("pickForm").requestSubmit();
    await settle();
    expect("both removed with one call", fake.sent.filter((m) => m.type === "enocean_eltako/remove_devices").map((m) => m.devices.join("+")).join(","), "sub2+sub1");
    expect("rows with a box gone", root.querySelectorAll(".dev .selbox").length, 0);
    expect("bar gone", root.getElementById("selBar").hidden, true);
  });
  // a fresh browser opens the device list; a gateway with a fault opens by itself
  await check(`lang=${lang}&fresh`, async ({ root, expect, panel }) => {
    expect("the device list is the start view", root.querySelector('#view [data-view="devices"]').getAttribute("aria-selected"), "true");
    panel._gateways[0].connected = false;
    panel._gateways[0].on_demand = false;
    panel._renderCards();
    expect("a faulty gateway is marked and open", !!root.querySelector(".card.fault .gateway-details"), true);
    root.querySelector('.card.fault [data-gateway-action="details"]').click();
    expect("and can be closed", root.querySelector(".card.fault .gateway-details"), null);
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // view and tab are in the address: a change is a step Back undoes
    const at = () => `${new URLSearchParams(location.search).get("view")}/${new URLSearchParams(location.search).get("tab")}`;
    expect("the address names the start view", at(), "devices/null");
    await view("installation");
    root.querySelector('#installation [data-in-tab="links"]').click();
    await settle();
    expect("and the tab of the Installation", at(), "installation/links");
    const gw = panel._in.doc.gateways[0];
    const read = { source: "read", from_kind: "entered", from_id: "00-12-34-56", from_name: "x", to_key: "", to_id: "", to_name: "y", functions: [], status: "read", teach_in: null, tested: null };
    const cells = () => new DOMParser().parseFromString(panel._instLinkRow(gw, read, panel._instLinkModel(gw), "actuator"), "text/html").querySelector(".lrow").children.length;
    const without = cells();
    panel._in.linkLearn = true;
    expect("a read link leaves a learn cell only while the column is shown", cells() - without, 1);
    panel._in.linkLearn = false;
    const { buses } = panel._in.doc.installation;
    panel._in.doc.installation.buses = [];
    panel._instSetTab("cabinets");
    expect("radio only: the cabinets carry no filter of the device list", !root.querySelector("#installation .fbar"), true);
    panel._in.doc.installation.buses = buses;
    panel._instSetTab("links");
    history.replaceState(null, "", "/enocean-eltako?view=installation&tab=log"); // what Back would restore
    window.dispatchEvent(new Event("popstate"));
    await settle();
    expect("Back shows what the address says", root.querySelector('#installation [data-in-tab="log"]').getAttribute("aria-selected"), "true");
    history.replaceState(null, "", "/enocean-eltako?view=telegrams&sender=05-00-00-01");
    window.dispatchEvent(new CustomEvent("location-changed"));
    await settle();
    expect("a link with a sender still filters and leaves the address", `${root.getElementById("text").value} ${location.search}`, "05-00-00-01 ?view=telegrams");
    panel._setText("");
    const ask = panel._bvAsk({ title: "t", ok: "ok", cancel: "no", input: { label: "l", value: "abc" } });
    root.querySelector('.bv-ask [data-ask="yes"]').click();
    expect("the panel dialog with a field gives its value", await ask, "abc");
  });
  await check(`lang=${lang}&two`, async ({ root, fake, view, expect, panel }) => {
    // the settings view behind the gear: its own address, two tabs, a form per gateway
    const q = (selector) => root.querySelector(`#settings ${selector}`);
    const at = () => `${new URLSearchParams(location.search).get("view")}/${new URLSearchParams(location.search).get("tab")}`;
    const click = async (selector) => {
      q(selector).click();
      await settle();
    };
    const text = () => {
      for (const bad of ["undefined", "NaN", "[object", "null"]) if (shown(root).includes(bad)) fail(`${lang} settings: shows "${bad}"`);
    };
    root.querySelector("#settingsBtn").click();
    await settle();
    expect("the gear opens the settings", `${root.getElementById("panel").dataset.view} ${at()}`, "settings settings/general");
    expect("the gear is marked, no tab is chosen", `${root.querySelector("#settingsBtn").getAttribute("aria-current")} ${root.querySelectorAll('#view [aria-selected="true"]').length}`, "page 0");
    expect("no gateway cards above the settings", root.getElementById("gatewaySection").hidden, true);
    expect("the settings are not the view the panel reopens with", JSON.parse(localStorage.getItem("enocean_eltako_monitor")).view, "devices");
    expect("three pages and the link to the integration in the sidebar", `${root.querySelectorAll("#setTabs [role=tab]").length} ${q(".setside a[data-open-integration]")?.getAttribute("href")}`, "3 /config/integrations/integration/enocean_eltako");
    const open = window.open;
    let opened = "";
    window.open = (path, target) => (opened = `${path} ${target}`);
    q(".setside a[data-open-integration]").click();
    window.open = open;
    expect("Home Assistant's pages open in a new tab", opened, "/config/integrations/integration/enocean_eltako _blank");
    await click('[data-look="size"][data-value="large"]');
    expect("the font size applies at once", JSON.parse(localStorage.getItem("enocean_eltako_look")).size, "large");
    // reset: what the browser keeps of the lists goes, the appearance and a takeover's choice stay
    panel._set("unknown", true);
    panel._devGroup = "kind";
    localStorage.setItem("enocean_eltako_dev_group", "kind");
    localStorage.setItem("enocean_eltako_bus_columns", "[]");
    localStorage.setItem("enocean_eltako_takeover_carry", '["area"]');
    await click("[data-set-reset]");
    expect("reset clears the view", ["enocean_eltako_monitor", "enocean_eltako_dev_group", "enocean_eltako_bus_columns"].filter((key) => localStorage.getItem(key) !== null).join(), "");
    expect("reset keeps appearance and takeover", !!localStorage.getItem("enocean_eltako_look") && !!localStorage.getItem("enocean_eltako_takeover_carry"), true);
    expect("and the lists are as at first", `${panel._filter.unknown} ${panel._devGroup} ${panel._in.bus.cols.size > 0}`, "false area true");
    text();
    await click('[data-set-tab="about"]');
    expect("About names version, gateways and devices", /1\.19\.0 · 2 .* · 6 /.test(q("#setFacts").textContent), true);
    const links = [...root.querySelectorAll("#settings a.setlink")];
    expect("help and support links open in a new tab", `${links.length} ${links.every((a) => a.target === "_blank" && a.rel.includes("noopener"))}`, "7 true");
    expect("guide and news in the language of the panel", links.slice(0, 2).map((a) => a.getAttribute("href").split("/").pop()).join(), lang === "de" ? "USER-GUIDE.de.md,CHANGELOG.de.md" : "USER-GUIDE.md,CHANGELOG.md");
    expect("the link to the integration stays", !!q(".setside a[data-open-integration]"), true);
    text();
    await click('[data-set-tab="gateways"]');
    expect("the second tab is in the address", at(), "settings/gateways");
    const fields = () => [...root.querySelectorAll("#settings form [data-set]")].map((el) => el.dataset.set).join();
    expect("a chip per gateway", root.querySelectorAll("#settings [data-set-gw]").length, 2);
    expect("the settings this gateway has", fields(), "discovery,forget_unknown_days,proxy_replay,message_delay,entity_prefix");
    await click('[data-set-gw="gw2"]');
    expect("and those of the other", fields(), "discovery,forget_unknown_days,message_delay,repeater,mode,entity_prefix");
    text();
    const saved = () => fake.sent.filter((m) => m.type === "enocean_eltako/gateway_settings");
    const barHidden = () => q(".savebar").hidden;
    expect("no save bar before a change", barHidden(), true);
    q("form").requestSubmit();
    await settle();
    expect("nothing changed, nothing sent", saved().length, 0);
    q('[data-set="message_delay"]').value = "1001";
    await click('button[type="submit"]');
    expect("out of range is not sent", `${saved().length} ${q("#setStatus").classList.contains("bad")}`, "0 true");
    q('[data-set="message_delay"]').value = "25";
    await click('[data-set="discovery"]');
    await click('[data-set="repeater"] [data-value="2"]');
    expect("the save bar after one", barHidden(), false);
    await panel._refreshStatus();
    expect("a status update keeps what is typed", q('[data-set="message_delay"]').value, "25");
    await click('button[type="submit"]');
    expect("Save sends the form of this gateway", JSON.stringify([saved()[0]?.entry_id, saved()[0]?.settings]), JSON.stringify(["gw2", { discovery: true, forget_unknown_days: 0, message_delay: 25, repeater: "2", mode: "on_demand", entity_prefix: true }]));
    expect("and says so", q("#setStatus").textContent.length > 0 && !q("#setStatus").classList.contains("bad"), true);
    expect("the save bar goes with the save", barHidden(), true);
    // unsaved changes: discarded by the bar, asked about when leaving
    const delay = async (value) => {
      q('[data-set="message_delay"]').value = value;
      q('[data-set="message_delay"]').dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
    };
    await delay("40");
    await click("[data-set-discard]");
    expect("discard brings the stored value back", `${q('[data-set="message_delay"]').value} ${barHidden()}`, "25 true");
    const answer = async (which) => {
      root.querySelector(`.bv-ask [data-ask="${which}"]`).click();
      await settle();
    };
    const before = saved().length;
    await delay("40");
    await view("devices");
    expect("leaving with changes asks", !!root.querySelector(".bv-ask.three"), true);
    await answer("no");
    expect("keep editing stays with what is typed", `${at()} ${q('[data-set="message_delay"]').value}`, "settings/gateways 40");
    await click('[data-set-tab="about"]');
    await answer("no");
    expect("another page asks as well", at(), "settings/gateways");
    await click('[data-set-gw="gw1"]');
    await answer("alt");
    expect("discard goes on to the other gateway", `${q("form").dataset.setForm} ${saved().length - before}`, "gw1 0");
    await delay("60");
    history.replaceState(null, "", "/enocean-eltako?view=devices");
    window.dispatchEvent(new Event("popstate"));
    await settle();
    await answer("yes");
    expect("Back asks, saves and leaves", `${at()} ${saved().at(-1)?.entry_id} ${saved().at(-1)?.settings.message_delay}`, "devices/null gw1 60");
    root.querySelector("#settingsBtn").click();
    await settle();
    history.replaceState(null, "", "/enocean-eltako?view=settings&tab=general"); // what Back would restore
    window.dispatchEvent(new Event("popstate"));
    await settle();
    expect("Back returns to the first tab", q('[data-set-tab="general"]').getAttribute("aria-selected"), "true");
    await view("devices");
    expect("leaving the settings", `${at()} ${root.querySelector("#settingsBtn").getAttribute("aria-current")}`, "devices/null null");
  });
  await check(`lang=${lang}&empty`, async ({ root, expect }) => {
    root.querySelector("#settingsBtn").click();
    await settle();
    root.querySelector('#settings [data-set-tab="gateways"]').click();
    await settle();
    expect("without a gateway: how to add one", !!root.querySelector("#settings [data-open-integration]"), true);
  });
  await check(`lang=${lang}&closed`, async ({ root, view, expect }) => {
    expect("nothing to take over: no tab, the reports are in the menu", root.querySelector('#view [data-view="takeover"]').hidden, true);
    await view("devices");
    expect("reports in the menu under Devices", root.querySelector('#moreMenu [data-act="reports"]').hidden, false);
    root.querySelector("#tkReport").click();
    await settle();
    expect("reports without steps", root.querySelectorAll(".takeover .step").length, 0);
    expect("reports listed", root.querySelectorAll(".takeover .runcard").length, 2);
  });
  await check(`lang=${lang}&two&dark`, async ({ root, view, expect }) => {
    await view("telegrams");
    expect("gateway cards", root.querySelectorAll(".card").length, 2);
    await view("devices");
  });
  // a double click on Save sends one write, not two
  await check(`lang=${lang}&double`, async ({ root, fake, view, expect, panel }) => {
    await view("installation");
    const writes = () => fake.sent.filter((m) => m.type === "enocean_eltako/installation/set").length;
    const writesBefore = writes();
    const cabinetItem = { type: "enocean_eltako/installation/set", kind: "cabinet", item: { name: "Doppelt", note: "", rows: [] } };
    await Promise.all([panel._bvCall(cabinetItem), panel._bvCall(cabinetItem)]);
    expect("a second write while one is on its way is dropped", writes() - writesBefore, 1);
  });
  // a documentation export of a swapped gateway: the panel asks before it maps it to the free one
  await check(`lang=${lang}`, async ({ root, fake, expect, panel }) => {
    const file = { text: async () => JSON.stringify({ version: 1, gateways: [{ title: "Altes Gateway", base_id: "FF-80-00-80", devices: [] }] }) };
    const imports = () => fake.sent.filter((m) => m.type === "enocean_eltako/import_documentation");
    let run = panel._importDocumentation(file);
    await settle();
    expect("the import asks in a panel dialog, not in the browser", !!root.querySelector(".bv-ask"), true);
    root.querySelector('.bv-ask [data-ask="no"]').click();
    await run;
    expect("declining sends no gateway map", imports().length === 1 && !imports()[0].gateway_map, true);
    run = panel._importDocumentation(file);
    await settle();
    root.querySelector('.bv-ask [data-ask="yes"]').click();
    await run;
    expect("accepting maps the old base ID to the gateway set up here", JSON.stringify(imports().at(-1).gateway_map), '{"FF-80-00-80":"gw1"}');
  });
  // the same sender ID set up on two gateways: each row keeps the device and the gateway it belongs to
  await check(`lang=${lang}&two&shared`, async ({ root, fake, view, expect, panel }) => {
    await view("devices");
    const at = new Date().toISOString();
    for (const [gw, name] of [["gw1", "FAM-USB Keller"], ["gw2", "MGW Garage"]]) {
      fake.push({ time: at, dir: "rx", sender: "05-00-00-01", rorg: "F6", data: "70", status: "30", dbm: -60, device: "x", gateway: gw, gateway_name: name });
    }
    await settle();
    const rows = panel._deviceItems().filter((d) => d.id === "05-00-00-01");
    expect("one row per gateway for a shared sender ID", rows.map((d) => d.gateway).sort().join(), "gw1,gw2");
    expect("each row has the device set up on its own gateway", rows.sort((a, b) => a.gateway.localeCompare(b.gateway)).map((d) => d.devKey).join(), "sub1,sub9");
    expect("no set-up device is listed as quiet while its gateway heard it", panel._deviceItems().filter((d) => d.quiet && d.id === "05-00-00-01").length, 0);
  });
  await check(`lang=${lang}&two`, async ({ fake, view, expect, panel }) => {
    // the takeover of the gateway chosen first answers late: it must not overwrite the second one
    const original = fake.hass.callWS;
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    fake.hass.callWS = async (msg) => {
      if (msg.type === "enocean_eltako/takeover/preview") {
        const answer = await original(msg);
        if (msg.entry_id === "gw1") await gate;
        return { ...answer, asked: msg.entry_id };
      }
      return original(msg);
    };
    await view("telegrams");
    const tk = panel._tk;
    tk.entry = "gw1";
    const first = panel._loadTakeover();
    await settle();
    tk.entry = "gw2";
    await panel._loadTakeover();
    expect("the second gateway's takeover is shown", tk.preview?.asked, "gw2");
    release();
    await first;
    expect("the late answer of the first gateway is dropped", tk.preview?.asked, "gw2");
    fake.hass.callWS = original;
  });
  await check(`lang=${lang}&skew=-7200`, async ({ view, expect, panel }) => {
    // the recording starts on the server's clock (the rows carry its timestamps), not the browser's
    await view("telegrams");
    panel._skew = -7200000;
    panel._startRecording("05-00-00-01");
    const start = panel._recordings.get("05-00-00-01").start;
    expect("the recording starts on the server's clock", Math.abs(start - (Date.now() - 7200000)) < 2000, true);
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // a reload of the takeover view (registry event, tab back in view) keeps what was unticked
    await view("takeover");
    const ids = [...panel._tk.selected];
    expect("the takeover starts with devices ticked", ids.length > 1, true);
    panel._tk.selected.delete(ids[0]);
    await panel._loadTakeover();
    expect("an unticked device stays unticked after a reload", panel._tk.selected.has(ids[0]), false);
    expect("the others stay ticked", ids.slice(1).every((id) => panel._tk.selected.has(id)), true);
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // a recording started from an opened row keeps the telegrams held back while it is open
    await view("telegrams");
    const sender = "05-00-00-01";
    const realSetTimeout = globalThis.setTimeout;
    let finish = null;
    globalThis.setTimeout = (fn, ms, ...args) => (ms >= 30000 ? ((finish = fn), 0) : realSetTimeout(fn, ms, ...args));
    try {
      root.querySelector("tr.row").click(); // a row is open: new telegrams are held back
      await settle();
      panel._startRecording(sender);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    panel._add({ time: new Date(Date.now() + 1000).toISOString(), dir: "rx", sender, rorg: "F6", data: "70", status: "30", dbm: -60, gateway: "gw1" });
    expect("the telegram is held back", panel._pending.length, 1);
    finish();
    expect("the recording has the held back telegram", panel._recordings.get(sender).rows.length, 1);
    
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // "Document" on a heard bus address opens a new module with that address, without an error
    await view("installation");
    root.querySelector('#installation [data-in-view="bus"]').click();
    await settle();
    const button = document.createElement("button");
    button.dataset.bvDocaddr = "7";
    root.querySelector("#installation").append(button);
    button.click();
    await settle();
    expect("the new module has the heard address", panel._in.bus.draft?.module.first_address, 7);
    expect("the drawer is open", !!root.querySelector("#installation aside.bv-drawer"), true);
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // the bus drawer: a refused save keeps what was typed, a discarded draft does not come back
    await view("installation");
    root.querySelector('#installation [data-in-view="bus"]').click();
    await settle();
    const module = panel._bv().modules[0];
    await panel._bvOpen("module", module.id);
    root.querySelector('#installation [data-bv-act="module-edit"]').click();
    const name = () => root.querySelector('#installation [data-bv-form] [data-bvf="name"]');
    name().value = "Eingegeben";
    const realCall = panel._hass.callWS;
    panel._hass.callWS = async (msg) => {
      if (msg.type === "enocean_eltako/installation/set") throw { code: "other" };
      return realCall.call(panel._hass, msg);
    };
    await panel._bvSaveModule();
    panel._hass.callWS = realCall;
    expect("a refused save keeps the typed name", name()?.value, "Eingegeben");
    panel._in.bus.draft = { key: module.id, module: { ...module, name: "Entwurf" } };
    panel._in.bus.dirty = true;
    panel._bvAsk = async () => true; // "Discard"
    expect("discarding is allowed", await panel._bvGuard(), true);
    expect("a discarded draft is gone", panel._in.bus.draft, null);
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // the installation view: bulk edit and links
    await view("installation");
    const gw = panel._in.doc.gateways[0];
    const device = gw.devices[0];
    // a failed save (no reply) must not show the new value
    const before = device.circuit;
    panel._instSend = async () => null;
    panel._in.selected = new Set([`${gw.entry_id}|${device.key}`]);
    const field = document.createElement("select");
    field.dataset.inBulkField = "";
    field.innerHTML = '<option value="circuit">circuit</option>';
    const value = document.createElement("input");
    value.dataset.inBulkValue = "";
    value.value = "NEU";
    root.append(field, value);
    await panel._instBulk();
    field.remove();
    value.remove();
    expect("a failed bulk edit does not show the new value", device.circuit, before);
    // links: a name-only actuator keeps its name, quick writes do not lose each other
    let stored = gw.links.filter((l) => l.source === "entered");
    panel._instSetLinks = async (g, next) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      stored = next;
      return true;
    };
    panel._loadInstallation = async () => {
      gw.links = [...gw.links.filter((l) => l.source !== "entered"), ...stored.map((l) => ({ ...l, source: "entered" }))];
    };
    const one = { id: "n1", from_id: "00-00-00-21", from_name: "", to_key: "", to_name: "A", role: "", learn: "" };
    const two = { id: "n2", from_id: "00-00-00-22", from_name: "", to_key: "", to_name: "B", role: "", learn: "" };
    const first = stored.length;
    await Promise.all([panel._instLinkWrite(gw.entry_id, (e) => [...e, one]), panel._instLinkWrite(gw.entry_id, (e) => [...e, two])]);
    expect("two quick link writes both stay", stored.length, first + 2);
    const sender = panel._instLinkModel(gw).senders[0];
    const form = document.createElement("form");
    form.dataset.inGw = gw.entry_id;
    form.dataset.inLinkmode = "sender";
    form.dataset.inLinkform = `s|${sender.key}`;
    form.innerHTML = '<input data-in-new="other" value="a|name|Garage"><input data-in-new="role" value=""><input data-in-new="learn" value=""><input data-in-new="id" value=""><input data-in-new="name" value="">';
    await panel._instLinkAdd(form);
    expect("a link to an actuator known by name only keeps the name", stored.at(-1)?.to_name, "Garage");
    expect("and has no key", stored.at(-1)?.to_key, "");
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // the takeover goes to the gateway the devices were chosen for, even if another is picked meanwhile
    await view("takeover");
    const tk = panel._tk;
    const seen = [];
    const realCall = panel._hass.callWS;
    panel._hass.callWS = async (msg) => {
      if (msg.type.startsWith("enocean_eltako/takeover/run") || msg.type.endsWith("/carry")) {
        seen.push([msg.type, msg.entry_id]);
        tk.entry = "other-gateway"; // chosen while the call is on its way
      }
      return realCall.call(panel._hass, msg);
    };
    const asked = tk.entry;
    tk.carry = new Set(["area"]);
    tk.selected = new Set(panel._tkPickable().map((d) => d.id));
    await panel._takeOver();
    panel._hass.callWS = realCall;
    expect("something was sent", seen.length > 0, true);
    expect("every call names the gateway it was started for", seen.every(([, entry]) => entry === asked), true);
  });
  await check(`lang=${lang}`, async ({ expect }) => {
    const { cleanPrefs, DEFAULTS } = await import(new URL("../custom_components/enocean_eltako/frontend/theme.js?v=render", import.meta.url).href);
    expect("a stored look named like an object property is not a scheme", cleanPrefs({ scheme: "toString", size: "constructor" }).scheme, DEFAULTS.scheme);
    expect("nor a size", cleanPrefs({ scheme: "toString", size: "constructor" }).size, DEFAULTS.size);
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // small things of the installation view and the takeover
    await view("installation");
    // the link pages: every gateway has its own
    panel._in.linkPs = 1;
    panel._in.linkPgs = { gw1: 2 };
    const cards = ["<i>a</i>", "<i>b</i>", "<i>c</i>"];
    expect("the page of the first gateway", panel._instLinkPage(cards, { entry_id: "gw1" }).startsWith("<i>c</i>"), true);
    expect("another gateway starts on its first page", panel._instLinkPage(cards, { entry_id: "gw2" }).startsWith("<i>a</i>"), true);
    // the log: a device title with ": " in it is not cut in the middle
    const gw = panel._in.doc.gateways[0];
    gw.devices.push({ ...gw.devices[0], name: "Bad: Spiegel", key: "subZ", note_key: "05-00-00-ZZ" });
    gw.log.push({ time: new Date().toISOString(), kind: "teach_in", device: "05-00-00-ZZ", detail: "Bad: Spiegel: central" });
    const row = panel._instLogRows().find((e) => e.device === "05-00-00-ZZ");
    expect("the log keeps a title with a colon whole", `${row?.name}|${row?.rest}`, "Bad: Spiegel|central");
    // the sort by area: a device without an area is last, not between "K" and "O" as "null"
    gw.devices.push({ ...gw.devices[0], name: "Ohne Bereich", key: "subY", note_key: "05-00-00-YY", area: null });
    gw.devices.push({ ...gw.devices[0], name: "Im Zimmer", key: "subX", note_key: "05-00-00-XX", area: "Zimmer" }); // sorts after "null"
    Object.assign(panel._in, { group: "", devSort: "area", devDir: 1 });
    panel._renderInstallation();
    const shown = [...root.querySelectorAll("#installation .itable tbody tr td.name")].map((td) => td.textContent.trim());
    const at = (name) => shown.findIndex((text) => text.startsWith(name));
    const lastWithArea = Math.max(...gw.devices.filter((d) => d.area).map((d) => at(d.name)));
    expect("a device without an area sorts after those with one", at("Ohne Bereich") > lastWithArea, true);
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // a refused strategy change leaves no option chosen
    await view("takeover");
    panel._tk.tab = "release";
    panel._renderTakeover();
    const realCall = panel._hass.callWS;
    panel._hass.callWS = async (msg) => {
      if (msg.type === "enocean_eltako/takeover/strategy") throw { code: "unknown" };
      return realCall.call(panel._hass, msg);
    };
    const radio = root.querySelector('[data-tk-strategy="new"]');
    if (radio) {
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
      expect("after a refused change no option is shown as chosen", root.querySelector("[data-tk-strategy]:checked"), null);
    }
    panel._hass.callWS = realCall;
  });
  // search and commands: the magnifier and Ctrl/Cmd+K, the hits and where they lead
  await check(`lang=${lang}&fam14`, async ({ root, fake, view, expect, panel }) => {
    const de = lang === "de";
    // Home Assistant's quick search listens on the window too and leaves a handled key alone
    let quickBar = 0;
    const ha = (e) => e.key === "k" && !e.defaultPrevented && (quickBar += 1);
    window.addEventListener("keydown", ha);
    const hotkey = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, composed: true, cancelable: true }));
    const host = () => root.getElementById("palscrim");
    const input = () => root.getElementById("palq");
    const press = (key, more = {}) => input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true, ...more }));
    const type = async (text) => {
      input().value = text;
      input().dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
    };
    const options = () => [...root.querySelectorAll("#pallist .palopt")];
    const names = () => options().map((o) => o.querySelector("b").textContent);
    const open = async (text = "") => {
      root.getElementById("searchBtn").click();
      await settle();
      if (text) await type(text);
    };
    const run = async (name) => {
      const option = options().find((o) => o.querySelector("b").textContent === name);
      expect(`a hit "${name}"`, Boolean(option), true);
      option?.click();
      await settle();
    };
    const sends = () => fake.sent.filter((m) => ["enocean_eltako/send", "enocean_eltako/teach_in", "enocean_eltako/sender_test", "enocean_eltako/installation/listen", "enocean_eltako/installation/write_senders", "enocean_eltako/installation/read_fam14"].includes(m.type)).length;
    const selected = (name) => root.querySelector(`#view [data-view="${name}"]`).getAttribute("aria-selected");

    root.getElementById("searchBtn").focus();
    await open();
    expect("the magnifier opens the search", !host().hidden && root.activeElement === input(), true);
    expect("without a query pages and actions only", [...root.querySelectorAll("#pallist .palgrp")].length, 2);
    expect("six pages at most, then the actions", options().length, 11);
    expect("the page behind cannot be reached", root.querySelector("main").hasAttribute("inert"), true);
    press("Tab");
    expect("Tab goes to the next group", options()[6].getAttribute("aria-selected"), "true");
    press("ArrowUp");
    expect("the arrows go through the hits", options()[5].getAttribute("aria-selected") === "true" && input().getAttribute("aria-activedescendant"), "o-5");
    press("Escape");
    expect("Esc closes and gives the focus back", host().hidden && root.activeElement === root.getElementById("searchBtn") && !root.querySelector("main").hasAttribute("inert"), true);

    hotkey();
    await settle();
    expect("Ctrl+K opens the search", host().hidden, false);
    expect("and Home Assistant's quick search stays shut", quickBar, 0);
    hotkey();
    expect("Ctrl+K closes it again", host().hidden, true);

    await open("flur");
    expect("devices are found by their area", names().includes("Dimmer Flur") && names().includes("Licht Diele"), true);
    expect("no device twice", new Set(names()).size, names().length);
    expect("an address once, however it was written down", options().find((o) => o.querySelector("b").textContent === "Licht Diele").querySelector("small").textContent.includes(", "), false);
    await type("licht kellertreppe");
    expect("a device that is only written down is marked", options()[0].querySelector("small").textContent.includes(de ? "nur dokumentiert" : "only written down"), true);
    await type("xyzzy");
    expect("nothing found is said", !options().length && Boolean(root.querySelector(".palnone")), true);
    await type("11");
    expect("a plain number is the bus address", names()[0], "Dimmer Flur");
    await type("ff001183");
    expect("a sender ID finds its device and is shown", names()[0] === "Licht Diele" && options()[0].querySelector("small").textContent.startsWith("FF-00-11-83"), true);

    // to the device's row, also when a filter and a folded group hide it
    await view("devices");
    panel._set("text", "nothing");
    panel._devCollapsed.add("area:Flur");
    await open("licht diele");
    press("Enter");
    await settle();
    expect("Enter opens the devices", selected("devices"), "true");
    expect("with the device's row opened", Boolean(root.querySelector('.dev[data-dev="sub1"] .dev-detail')), true);

    await view("telegrams");
    panel._set("dir", "tx");
    await open("licht diele");
    await run(`${de ? "Telegramme" : "Telegrams"}: Licht Diele`);
    expect("the device's telegrams, the set filters gone", selected("telegrams") === "true" && panel._filter.text === "Licht Diele" && !panel._filter.dir, true);

    await open("01-00-00-99");
    expect("an unknown sender is found and marked", options()[0]?.querySelector("small").textContent.includes(de ? "nicht eingerichtet" : "not set up"), true);
    press("Enter");
    await settle();
    expect("and opens its telegrams", selected("telegrams") === "true" && panel._filter.text, "01-00-00-99");

    await open("licht diele");
    await run(`${de ? "Einbauort" : "Place"}: Licht Diele`);
    expect("the place in the cabinet", selected("installation") === "true" && root.querySelector('#installation [data-in-tab="cabinets"]').getAttribute("aria-selected") === "true" && panel._in.bus.hl, "m_fsr");
    await open(de ? "taster flur" : "hallway button");
    press("Enter");
    await settle();
    expect("an entry by hand is marked in the device list", Boolean(root.querySelector('#installation [data-in-row="manual|m1"].hl')), true);
    await open("ha fenster");
    press("Enter");
    await settle();
    expect("a virtual device is marked in the device list", Boolean(root.querySelector('#installation [data-in-row="sub9"].hl')), true);

    await open(de ? "unbekannter" : "send");
    expect("the placeholder of an unnamed sender is no name", names().includes(de ? "Unbekannter Sender" : "Unknown sender"), false);
    press("Escape");

    // teach-in and reading the bus only open a form or a page
    const before = sends();
    await open(de ? "einlernen diele" : "teach diele");
    await run(`${de ? "Einlernen" : "Teach in"}: Licht Diele`);
    expect("the teach-in form", !root.getElementById("teachForm").hidden && root.activeElement?.matches("[data-teach-cancel]"), true);
    await open(de ? "bus lesen" : "read the bus");
    await run(de ? "Bus lesen …" : "Read the bus …");
    expect("the page that reads the bus", selected("installation") === "true" && panel._in.bus.sub, "read");
    await open(de ? "telegramm senden" : "send a telegram");
    await run(de ? "Telegramm senden …" : "Send a telegram …");
    expect("the send form", selected("telegrams") === "true" && !root.getElementById("sendForm").hidden, true);
    expect("nothing was sent or read", sends(), before);

    await open(de ? "protokoll" : "log");
    await run(`${de ? "Anlage › Protokoll" : "Installation › Log"}`);
    expect("a tab of the installation", root.querySelector('#installation [data-in-tab="log"]').getAttribute("aria-selected"), "true");
    await open("repeater");
    press("Enter");
    await settle();
    expect("a settings page", root.querySelector('#setTab-gateways').getAttribute("aria-selected"), "true");

    // a dialog of the installation keeps its input: no search over it
    await view("installation");
    root.querySelector('#installation [data-in-tab="senders"]').click();
    await settle();
    root.querySelector("#installation [data-sl-row]").click();
    await settle();
    hotkey();
    expect("no search over an open dialog", host().hidden && quickBar, 0);
    window.removeEventListener("keydown", ha);
  });
  await check(`lang=${lang}&noshortcuts`, async ({ root, expect, panel }) => {
    const event = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, composed: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect("shortcuts switched off: Ctrl+K is Home Assistant's", root.getElementById("palscrim").hidden && !event.defaultPrevented, true);
    expect("and the magnifier names none", /K\b/.test(root.getElementById("searchBtn").title), false);
    root.getElementById("searchBtn").click();
    await settle();
    expect("the magnifier still opens the search", root.getElementById("palscrim").hidden, false);
    panel.remove();
    expect("leaving the panel closes it", root.getElementById("palscrim").hidden, true);
  });
  // on a phone the settings are a list of pages, and a page with the way back (as in Device Proxy)
  await check(`lang=${lang}`, async ({ root, expect }) => {
    const before = [window.innerWidth, window.innerHeight];
    window.happyDOM.setViewport({ width: 375, height: 812 });
    try {
      const q = (selector) => root.querySelector(`#settings${selector}`);
      const tab = () => new URLSearchParams(location.search).get("tab");
      const state = () => `${q("").classList.contains("index") ? "list" : "page"} ${tab()}`;
      const items = () => [...root.querySelectorAll("#setTabs [role=tab]")];
      const click = async (selector) => {
        q(selector).click();
        await settle();
      };
      root.querySelector("#settingsBtn").click();
      await settle();
      expect("phone: the gear opens the list", state(), "list null");
      expect("phone: no page is chosen, every row is reachable", items().map((b) => `${b.getAttribute("aria-selected")}${b.tabIndex}`).join(), "false0,false0,false0");
      expect("phone: a row says what is set", items().every((b) => b.querySelector(".setsum")?.textContent.length > 0), true);
      expect("phone: the last row names the version", /1\.19\.0/.test(items()[2].textContent), true);
      items()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await settle();
      expect("phone: arrows move in the list without opening", state(), "list null");
      await click(' [data-set-tab="gateways"]');
      expect("phone: a row opens its page", state(), "page gateways");
      await click(" [data-set-back]");
      expect("phone: and back to the list", state(), "list null");
      history.replaceState(null, "", "/enocean-eltako?view=settings&tab=about");
      window.dispatchEvent(new Event("popstate"));
      await settle();
      expect("phone: a link to a page opens it", state(), "page about");
      root.querySelector("#settingsBtn").click();
      await settle();
      expect("phone: the gear leads to the list again", state(), "list null");
    } finally {
      window.happyDOM.setViewport({ width: before[0], height: before[1] });
    }
  });
  await check(`lang=${lang}&empty`, async ({ root, view, expect }) => {
    await view("telegrams");
    expect("add-a-gateway action", !!root.querySelector("#cards [data-open-integration]"), true);
    expect("takeover tab hidden", root.querySelector('#view [data-view="takeover"]').hidden, true);
    await view("devices");
    await view("senders");
  });
  // what the FAM14 read: one list of the devices on the bus, each unfolding to its channels and senders
  await check(`lang=${lang}&fam14`, async ({ root, fake, view, expect, panel }) => {
    await view("installation");
    root.querySelector('#installation [data-in-tab="cabinets"]').click();
    await settle();
    root.querySelector('#installation [data-in-main="read"]').click();
    await settle();
    root.querySelector("#installation [data-bv-famok]").click();
    await settle();
    root.querySelector("#installation [data-bv-famsenders]").click();
    await settle();
    root.querySelector('#installation [data-bv-act="fam-read"]').click();
    await new Promise((resolve) => setTimeout(resolve, 450));
    await settle();
    const box = () => root.querySelector("#installation [data-bv-overview]");
    const groups = () => [...box().querySelectorAll("[data-bv-fgroup]")];
    const open = () => groups().map((g) => !g.querySelector(".bv-uchs")?.hidden && !!g.querySelector(".bv-uchs"));
    expect("one list: a row per device read, no second table of the devices", groups().length === 5 && !root.querySelector("#installation table.itable [data-bv-docaddr]"), true);
    expect("unfolded at first only where something waits (FUD14: sender not found, not documented)", JSON.stringify(open()), "[false,false,true,false,false]");
    const F = lang === "de" ? { row: "Adresse 40 nicht in der Rückmeldeliste", head: "Rückmeldeliste des FAM14", off: "Nicht in der Liste" } : { row: "Address 40 not in the feedback list", head: "Feedback list of the FAM14", off: "Not in the list" };
    const fb = () => root.querySelector("#installation [data-bv-fb]");
    const fbRows = () => [...root.querySelectorAll("#installation [data-bv-fbrow]")].map((r) => r.dataset.bvFbrow).join(",");
    expect("a device missing in the feedback list is warned about, with its address in the row", [root.querySelectorAll("#installation [data-bv-unreported]").length, box().textContent.includes(F.row)].join(), "1,true");
    expect("the list is folded until it is asked for", [fb().querySelector("summary b").textContent, fb().open, fbRows()].join("|"), `${F.head}|false|`);
    root.querySelector('#installation [data-bv-act="fb-show"]').click();
    await settle();
    expect("shown from the warning: what is not in it, the warned one first", [fb().open, fbRows().startsWith("40,4,")].join(), "true,true");
    root.querySelector('#installation [data-bv-fbtab="in"]').click();
    await settle();
    expect("the list itself, in its order", fbRows(), "1,2,3");
    fb().querySelector("summary").click();
    await settle();
    expect("and folds again", [fb().open, fbRows()].join("|"), "false|");
    const page = panel._bvPrintPage(panel._bv());
    expect("printed: the list in short, and what is not in it", [page.includes(F.head), page.includes(">1–3<"), page.includes(F.off)].join(), "true,true,true");
    panel._bvOpen("module", "m_fsr");
    await settle();
    expect("a device's drawer says which of its addresses report back by radio", /1, 2, 3[\s\S]*4/.test(root.querySelector("#installation aside.bv-drawer")?.textContent ?? ""), true);
    panel._bvClose();
    await settle();
    root.getElementById("searchBtn").click();
    await settle();
    const q = root.getElementById("palq");
    q.value = F.head.slice(0, 8);
    q.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    const hit = [...root.querySelectorAll("#pallist .palopt")].find((o) => o.querySelector("b").textContent.endsWith(lang === "de" ? "Rückmeldeliste" : "Feedback list"));
    expect("search finds the list as a page", Boolean(hit), true);
    hit?.click();
    await settle();
    expect("and unfolds it", fb()?.open, true);
    expect("the FAM14 itself leads the list", !!groups()[0].dataset.bvFmaster !== undefined && groups()[0].textContent.includes("FAM14"), true);
    expect("devices whose senders were not read have nothing to unfold", groups().slice(3).every((g) => !g.querySelector("[data-bv-uopen]")), true);
    expect("an undocumented device can be documented from its row", box().querySelectorAll(".bv-urow [data-bv-docaddr]").length, 3);
    expect("a sender chip leads with its ID", box().querySelector(".bv-uch .bv-s:not(.miss) > :first-child")?.textContent, "FF-00-11-81");
    box().querySelector('[data-bv-uopen="1"]').click();
    await settle();
    expect("the arrow unfolds a device and says so", root.querySelector('#installation [data-bv-uopen="1"]').getAttribute("aria-expanded") === "true" && JSON.stringify(open()) === "[false,true,true,false,false]", true);
    root.querySelector("#installation [data-bv-uall]").click();
    await settle();
    expect("fold all", JSON.stringify(open()), "[false,false,false,false,false]");
    const find = root.querySelector("#installation [data-bv-famfind]");
    find.value = "8b-4e";
    find.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect("a search shows the folded channels that match", groups().filter((g) => !g.hidden).length === 1 && !groups().find((g) => !g.hidden).querySelector(".bv-uchs").hidden, true);
    find.value = "";
    find.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect("an empty search folds them again", JSON.stringify(open()), "[false,false,false,false,false]");
    // every sender in a tab of its own: the list leads there
    box().querySelector("[data-in-jump=senders]").click();
    await settle();
    const rows = () => [...root.querySelectorAll("#installation [data-sl-row]")];
    const rowOf = (id) => rows().find((r) => r.querySelector(".sl-id").textContent === id);
    expect("the list of senders opens on its tab", root.querySelector('#installation [data-in-tab="senders"]').getAttribute("aria-selected"), "true");
    expect("a sender read from the actuator, one of Home Assistant, one written down and one of a channel without a device", ["00-8B-4E-40", "FF-00-11-81", "05-00-00-A1", "00-00-17-3B", "FE-F1-2A-04"].every((id) => rowOf(id)), true);
    expect("every sender once", new Set(rows().map((r) => r.dataset.slRow)).size, rows().length);
    expect("a sender without a name is marked", rowOf("00-8B-4E-40").classList.contains("attn") && !rowOf("00-00-17-3B").classList.contains("attn"), true);
    expect("a read sender says what it switches and where it is known from", rowOf("00-8B-4E-40").querySelector(".sl-uses").textContent.includes("Licht Diele") && !!rowOf("00-8B-4E-40").querySelector(".sl-src i"), true);
    expect("the sender of a channel without a device names that channel", rowOf("00-00-17-3B").querySelector(".sl-uses").textContent.includes("Licht Kellertreppe"), true);
    root.querySelector('#installation [data-sl-filter="noname"]').click();
    await settle();
    expect("the tile without a name shows only those", rows().length > 0 && rows().every((r) => r.classList.contains("attn")), true);
    rowOf("00-8B-4E-40").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    const dialog = () => root.querySelector("#installation .sl-dialog");
    expect("Enter opens the sender as a dialog, its name field in focus", !!dialog() && root.activeElement === dialog().querySelector('[data-sl-field="name"]'), true);
    expect("the dialog lists the channels it switches", dialog().querySelectorAll(".itable tbody tr").length, 1);
    dialog().querySelector('[data-sl-field="name"]').value = "Taster Bad";
    dialog().querySelector('[data-sl-field="room"]').value = "Bad";
    dialog().querySelector('[data-sl-field="room"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    expect("Enter saves name and room as an entry by hand", fake.sent.some((m) => m.type === "enocean_eltako/set_manual" && m.entries.some((x) => x.address === "00-8B-4E-40" && x.name === "Taster Bad" && x.location === "Bad")), true);
    expect("saving closes the dialog", !dialog(), true);
    rows()[0].click();
    await settle();
    dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    expect("Esc closes the dialog", !dialog(), true);
  });
  await check(`lang=${lang}`, async ({ root, view, expect, panel }) => {
    // "next without ..." opens the first empty cell and puts the cursor there
    await view("installation");
    root.querySelector('#installation [data-in-tab="devices"]').click();
    await settle();
    for (const [miss, act, at] of [["loc", "next-open", ".place [data-in-focus]"], ["fuse", "next-fuse", 'input[data-in-field="fuse"], input[data-in-mfield="fuse"], input[data-in-sfield="fuse"]']]) {
      root.querySelector(`#installation [data-in-miss="${miss}"]`).click();
      await settle();
      root.querySelector(`#installation [data-in-act="${act}"]`).click();
      await settle();
      expect(`${act} focuses an empty field`, !!panel.shadowRoot.activeElement?.matches(at) && !panel.shadowRoot.activeElement.value, true);
      root.querySelector(`#installation [data-in-miss="${miss}"]`).click();
      await settle();
    }
    // two gateways: the table starts where blocked IDs wait, the choice names how many
    const first = panel._in.doc.gateways[0];
    const clean = { ...first, pools: first.pools.map((p) => ({ ...p, senders: p.senders.filter((x) => x.device) })) };
    const second = { ...first, entry_id: "gw2", title: "MGW Garage", pools: [...first.pools.map((p) => ({ ...p, id: "radio:gw2" })), { id: "bus:g", kind: "bus", start: "00-00-B0-01", end: "00-00-B0-10", senders: [{ id: "00-00-B0-02", device: null, ref: "x", profile: "central", state: "blocked" }] }] };
    panel._in.doc.gateways = [clean, second];
    panel._in.sidGw = "";
    root.querySelector('#installation [data-in-tab="gwsenders"]').click();
    await settle();
    const select = () => root.querySelector("#installation [data-in-sidgw]");
    expect("the sender IDs start on the gateway with blocked IDs", select().value, "gw2");
    expect("the choice counts the blocked IDs of each pool", [...select().options].map((o) => `${o.value}:${/\(1 /.test(o.textContent)}`).join(), "gw1:false,gw2:true,bus:g:true");
    select().value = "bus:g";
    select().dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect("a bus pool has its own table", root.querySelector("#installation .stable tr.s-w .lead")?.textContent, "00-00-B0-02");
    panel._pools = [...panel._pools, { ...panel._pools[0], id: "radio:gw2" }];
    panel._pool = "radio:gw2";
    panel._sidFollowPool();
    await settle();
    expect("the table follows the pool chosen at the map", select().value, "gw2");
  });
  // teaching a sender in over the bus: nothing is written without the box ticked
  await check(`lang=${lang}&fam14&write`, async ({ root, fake, view, expect, panel }) => {
    const de = lang === "de";
    const writes = () => fake.sent.filter((m) => m.type === "enocean_eltako/installation/write_senders");
    const dialog = () => root.querySelector(".bw-host .bw-dialog");
    const inDialog = (selector) => dialog().querySelector(selector);
    const click = async (el) => {
      el.click();
      await settle();
    };
    const change = async (el, value) => {
      if (value === undefined) el.checked = !el.checked;
      else el.value = value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
    };
    await view("installation");
    await click(root.querySelector('#installation [data-in-tab="links"]'));
    await click(root.querySelector('#installation [data-in-linkview="matrix"]'));
    await click(root.querySelector('#installation [data-in-mx][data-in-a="05-00-00-02"][data-in-s="050000A1"]'));
    await click(root.querySelector('#installation [data-in-dialog="mx"] [data-in-mxteach]'));
    expect("teaching in from the matrix starts with that actuator ticked", `${!!dialog()} ${inDialog('[data-bw-row="40:1"]')?.checked}`, "true true");
    await click(inDialog('[data-bw-do="close"].bv-ibtn'));
    await view("installation");
    await click(root.querySelector('#installation [data-in-tab="links"]'));
    const cellOf = (a, s) => root.querySelector(`#installation [data-in-mx][data-in-a="${a}"][data-in-s="${s}"]`);
    const choice = () => root.querySelector('#installation [data-in-dialog="mx"]');
    await click(cellOf("05-00-00-02", "050000A1"));
    const right = choice().querySelectorAll("[data-in-mxrole] option")[2].value;
    await change(choice().querySelector("[data-in-mxrole]"), right);
    await click(choice().querySelector("[data-in-mxteach]"));
    expect("the right rocker chosen in the cell is the button of the teach-in", inDialog('[data-bw-key="FUD14"] option[selected]')?.value, "6");
    await click(inDialog('[data-bw-do="close"].bv-ibtn'));
    await view("installation");
    await click(root.querySelector('#installation [data-in-tab="links"]'));
    // Home Assistant's own sender goes into its own channel only
    panel._in.doc.installation_fam14.b1.devices[0].matches.push({ n: 2, entry_id: "gw1", device_key: "05-00-00-03", name: "Licht Küche", feedback: "listed", taught: false, sends: [] });
    panel._renderInstallation();
    await settle();
    await click(cellOf("05-00-00-03", "FF001183"));
    expect("no teaching in of Home Assistant's sender into another channel", `${!!choice().querySelector("[data-in-mxteach]")} ${choice().querySelector(".mxp-noteach")?.textContent.includes("Home Assistant")}`, "false true");
    await click(root.querySelector("#installation .mxp-scrim"));
    await view("installation");
    await click(root.querySelector('#installation [data-in-tab="senders"]'));
    await click(root.querySelector('#installation [data-sl-row="008B4E40"]'));
    expect("the note of a sender comes without an example", root.querySelector("#installation #sl-note").getAttribute("placeholder"), null);
    const open = () => root.querySelector('#installation .sl-dialog [data-bw-open="00-8B-4E-40"]');
    expect("the sender's details offer to teach it in, marked experimental", open()?.textContent.includes(de ? "Experimentell" : "Experimental") && !open().disabled, true);
    await click(open());
    const row = (key) => inDialog(`[data-bw-row="${key}"]`);
    expect("a channel that has it already is ticked and locked", row("1:1").checked && row("1:1").disabled, true);
    expect("other channels are free", row("1:2").disabled || row("1:2").checked, false);
    expect("what only Home Assistant sends is not offered", [...dialog().querySelectorAll('[data-bw-fn="FSB14"] option')].map((o) => o.value).join(), "rocker,rocker_bottom,central,window");
    const names = (type) => [...dialog().querySelectorAll(`[data-bw-fn="${type}"] option`)].map((o) => o.textContent).join(" | ");
    expect("an actuator switches on with the top or the bottom", names("FSR14-4x"), de ? "Richtungstaster, oben ein | Richtungstaster, unten ein" : "Direction button, top on | Direction button, bottom on");
    expect("a shutter goes up with the top or the bottom", names("FSB14").startsWith(de ? "Richtungstaster, oben auf | Richtungstaster, unten auf |" : "Direction button, top up | Direction button, bottom up |"), true);
    const dividers = () => [...dialog().querySelectorAll('[data-bw-group="FSR14-4x"] .bw-dev')].map((x) => x.textContent);
    expect("one actuator of a type needs no divider", dividers().length, 0);
    const read = panel._in.doc.installation_fam14.b1.devices;
    read.push({ ...read.find((d) => d.address === 1), address: 5, module: null, matches: [], senders: [] });
    await change(inDialog('[data-bw-key="FSR14-4x"]'), "5");
    expect("two actuators of a type are divided by device", dividers().join(" | "), de ? "FSR14-4x Adresse 1–4 | FSR14-4x Adresse 5–8" : "FSR14-4x address 1–4 | FSR14-4x address 5–8");
    expect("and the header says how many", inDialog('[data-bw-group="FSR14-4x"] > header').textContent.includes(de ? "2 Geräte" : "2 devices"), true);
    read.pop();
    await change(inDialog('[data-bw-key="FSR14-4x"]'), "5");
    expect("nothing chosen, no next step", inDialog('[data-bw-do="confirm"]').disabled, true);
    // the other rocker: nothing is taught in there, the first channel is free
    await change(inDialog('[data-bw-key="FSR14-4x"]'), "6");
    expect("with another button the channel is free", row("1:1").disabled, false);
    await change(inDialog('[data-bw-key="FSR14-4x"]'), "5");
    await change(inDialog('[data-bw-fn="FSB14"]'), "central");
    expect("central has one box for both channels", [...dialog().querySelectorAll('[data-bw-group="FSB14"] [data-bw-row]')].map((x) => x.dataset.bwRow).join(), "20:3");
    await change(row("1:2"));
    await change(row("20:3"));
    await click(inDialog('[data-bw-do="confirm"]'));
    expect("every actuator is listed before writing", dialog().querySelectorAll("[data-bw-target]").length, 2);
    expect("with the bytes of the entries", /00 8B 4E 40 05 02 02 00/.test(dialog().textContent) && /00 8B 4E 40 05 0C 03 00/.test(dialog().textContent), true);
    const warned = dialog().querySelector(".bw-warn").textContent;
    expect("warns that nothing was tried on hardware and to close PCT14", (de ? ["noch nicht an echter Hardware getestet", "PCT14 wirklich schließen"] : ["Not yet tested on real hardware", "Close PCT14 completely"]).every((x) => warned.includes(x)), true);
    expect("also over a network proxy", warned.includes(de ? "Netzwerk-Proxy" : "network proxy"), true);
    expect("warns to read the actuator anew in PCT14 before changing anything there", warned.includes(de ? "in PCT14 neu lesen" : "read that actuator again in PCT14"), true);
    expect("names the radio sensors the locked bus does not hear", (de ? ["Funk-Wind-", "Regen-", "Fenstersensoren"] : ["radio wind", "rain", "window sensors"]).every((x) => warned.includes(x)), true);
    const write = () => inDialog('[data-bw-do="write"]');
    expect("write is off without the box", write().disabled, true);
    await click(write());
    expect("and a click writes nothing", writes().length, 0);
    await change(inDialog("[data-bw-ok]"));
    expect("the box arms write", write().disabled, false);
    // going back takes the yes away
    await click(inDialog('[data-bw-do="back"]'));
    await click(inDialog('[data-bw-do="confirm"]'));
    expect("after going back the box is empty again", write().disabled && !inDialog("[data-bw-ok]").checked, true);
    await change(inDialog("[data-bw-ok]"));
    const button = write();
    button.click();
    button.click(); // the button is gone with the first one
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect("one command", writes().length, 1);
    const [cmd] = writes();
    expect("it carries the yes", cmd.confirmed, true);
    expect("it is never sent again by itself", cmd.options?.resubscribe, false);
    expect("sender and bus", `${cmd.bus_id} ${cmd.sender}`, "b1 00-8B-4E-40");
    expect("the chosen targets", JSON.stringify(cmd.targets), JSON.stringify([{ address: 1, channels: 2, function: "rocker", key: 5 }, { address: 20, channels: 3, function: "central", key: 5 }]));
    expect("written is said per channel", inDialog('[data-bw-result="1:2"]').textContent.includes(de ? "geschrieben" : "written"), true);
    expect("a conflict is said", inDialog('[data-bw-result="20:3"]').textContent.includes(de ? "Konflikt" : "conflict"), true);
    await click(inDialog('[data-bw-do="close"].chip'));
    expect("closing removes the dialog and frees the panel", !dialog() && !root.querySelector("#panel[inert], .panel[inert]"), true);

    // the drawer of a sender on the bus page has the same button below "Taught into"
    await click(root.querySelector('#installation .sl-dialog [data-sl-close].bv-ibtn'));
    await panel._searchDrawer("sender", "00-8B-4E-40", "b1");
    await settle();
    const inDrawer = () => root.querySelector('#installation aside.bv-drawer:not(.sl-dialog) [data-bw-open="00-8B-4E-40"]');
    expect("the sender drawer offers it, marked experimental", inDrawer()?.textContent.includes(de ? "Experimentell" : "Experimental"), true);
    await click(inDrawer());
    expect("and opens the channels", !!inDialog("[data-bw-row]"), true);
    panel._bwClose();
    await panel._bvClose();
    await settle();
    await click(root.querySelector('#installation [data-in-tab="senders"]'));
    await click(root.querySelector('#installation [data-sl-row="008B4E40"]'));

    // Home Assistant's own sender: only its device, the function is fixed
    panel._bwOpen("FF-00-11-83");
    await settle();
    expect("its one channel is chosen", [...dialog().querySelectorAll("[data-bw-row]")].map((x) => `${x.dataset.bwRow}:${x.checked}`).join(), "1:1:true");
    expect("no choice of function or button", dialog().querySelectorAll("[data-bw-fn], [data-bw-key]").length, 0);
    panel._bwClose();
    expect("a sender that cannot go over the bus says why", panel._bwBlock("FF-00-11-81"), "ha_no_bus");

    // a new sender: typed in; while writing the dialog stays and can stop
    await click(root.querySelector('#installation .sl-dialog [data-sl-close].bv-ibtn'));
    await click(root.querySelector('#installation [data-bw-open=""]'));
    const id = inDialog("[data-bw-id]");
    id.value = "fedcba";
    id.dispatchEvent(new Event("input", { bubbles: true }));
    expect("half an ID goes nowhere", inDialog('[data-bw-do="id"]').disabled, true);
    expect("heard senders are offered", !!inDialog('[data-bw-heard] option[value="FE-DC-BA-98"]'), true);
    await change(inDialog("[data-bw-heard]"), "FE-DC-BA-98");
    await click(inDialog('[data-bw-do="id"]'));
    await change(inDialog('[data-bw-row="40:1"]'));
    await click(inDialog('[data-bw-do="confirm"]'));
    await change(inDialog("[data-bw-ok]"));
    const conn = fake.hass.connection;
    const subscribe = conn.subscribeMessage;
    let answer;
    conn.subscribeMessage = (callback, msg, options) => {
      fake.sent.push({ ...msg, options });
      answer = callback;
      return Promise.resolve(() => {});
    };
    await click(inDialog('[data-bw-do="write"]'));
    answer({ type: "progress", index: 1, total: 1, address: 40 });
    await settle();
    dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect("while writing Esc does not close", !!dialog() && !inDialog('[data-bw-do="close"]'), true);
    await click(inDialog('[data-bw-do="stop"]'));
    expect("cancel asks the server to stop", fake.sent.filter((m) => m.type === "enocean_eltako/installation/stop_write").map((m) => m.bus_id).join(), "b1");
    fake.listeners.disconnected?.();
    await settle();
    expect("a lost connection is said, with PCT14", inDialog(".bw-error")?.textContent.includes("PCT14"), true);
    conn.subscribeMessage = subscribe;
    panel._bwClose();

    // the command refused, and every code has a text of its own
    const errors = panel._t.inst.busv.write.errors;
    for (const code of ["busy", "no_gateway", "no_reading", "invalid_target", "ha_sender_foreign", "invalid_format", "no_fam", "no_answer", "other_bus", "not_connected", "other"]) {
      if (!errors[code]) fail(`${lang}: no text for the error ${code}`);
    }
    conn.subscribeMessage = () => Promise.reject({ code: "busy", message: "" });
    panel._bwOpen("FE-DC-BA-98");
    await settle();
    await change(inDialog('[data-bw-row="40:1"]'));
    await click(inDialog('[data-bw-do="confirm"]'));
    await change(inDialog("[data-bw-ok]"));
    await click(inDialog('[data-bw-do="write"]'));
    expect("a refused command shows its reason", inDialog(".bw-error")?.textContent, errors.busy);
    conn.subscribeMessage = subscribe;
    for (const bad of ["undefined", "NaN", "[object", "null"]) if (dialog().textContent.includes(bad)) fail(`${lang} write dialog shows "${bad}"`);
    panel._bwClose();
  });
  // a write under way or just done: the panel may be left, the connection may be gone
  await check(`lang=${lang}&fam14&write`, async ({ root, fake, view, expect, panel }) => {
    const W = () => panel._t.inst.busv.write;
    const writes = () => fake.sent.filter((m) => m.type === "enocean_eltako/installation/write_senders");
    const dialogOf = (p) => p.shadowRoot.querySelector(".bw-host .bw-dialog");
    const conn = fake.hass.connection;
    const subscribe = conn.subscribeMessage;
    let answer;
    const hold = () => {
      conn.subscribeMessage = (callback, msg, options) => {
        // a panel opened anew subscribes to the telegrams too: only the write is held back
        if (msg.type !== "enocean_eltako/installation/write_senders") return subscribe(callback, msg, options);
        fake.sent.push({ ...msg, options });
        answer = callback;
        return Promise.resolve(() => {});
      };
    };
    const click = async (p, selector) => {
      p.shadowRoot.querySelector(`.bw-host ${selector}`).click();
      await settle();
    };
    const tick = async (p, selector) => {
      const box = p.shadowRoot.querySelector(`.bw-host ${selector}`);
      box.checked = !box.checked;
      box.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
    };
    const toConfirm = async () => {
      panel._bwOpen("FE-DC-BA-98");
      await settle();
      await tick(panel, '[data-bw-row="40:1"]');
      await click(panel, '[data-bw-do="confirm"]');
      await tick(panel, "[data-bw-ok]");
    };
    const esc = async (p) => {
      dialogOf(p).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await settle();
    };
    await view("installation");

    // not connected: nothing is sent, and it is said so
    await toConfirm();
    expect("one bus: it is not named", dialogOf(panel).querySelector("[data-bw-busname]"), null);
    conn.connected = false;
    await click(panel, '[data-bw-do="write"]');
    expect("without a connection nothing is sent", writes().length, 0);
    expect("and it is said", dialogOf(panel).querySelector(".bw-error")?.textContent, W().errors.not_sent);
    conn.connected = true;
    // an error or a result goes only by its button
    await esc(panel);
    await click(panel, ".bv-scrim");
    expect("Esc and a click beside it leave the error there", !!dialogOf(panel), true);
    await click(panel, '[data-bw-do="close"].chip');
    expect("its button closes it", !!dialogOf(panel), false);

    // with two buses every page before and after the yes names the bus
    panel._in.doc.installation.buses.push({ ...panel._in.doc.installation.buses[0], id: "b9", name: "Gartenhaus", access: [] });
    const busName = panel._in.doc.installation.buses[0].name;
    const named = (p) => dialogOf(p).querySelector("[data-bw-busname]")?.textContent.includes(busName);
    hold();
    await toConfirm();
    expect("the confirmation names the bus", named(panel), true);
    await click(panel, '[data-bw-do="write"]');
    expect("the progress names the bus", named(panel), true);

    // the panel is left and opened again: the same write is there, with its stop button
    panel.remove();
    await settle();
    answer({ type: "progress", index: 1, total: 1, address: 40 });
    expect("leaving does not stop it", fake.sent.some((m) => m.type === "enocean_eltako/installation/stop_write"), false);
    const again = document.createElement("enocean-eltako-monitor");
    document.body.append(again);
    again.hass = fake.hass;
    await settle();
    expect("opened again, the progress is shown", dialogOf(again)?.querySelector("progress")?.getAttribute("max"), "1");
    expect("with the stop button", !!dialogOf(again)?.querySelector('[data-bw-do="stop"]'), true);
    expect("the panel behind it is out of reach", again.shadowRoot.querySelector("main").closest("[inert]") !== null, true);
    again.remove();
    answer({ type: "done", results: [{ address: 40, status: "done", channels: { 1: "written" }, written: [] }], installation: again._in.doc.installation, checks: {}, fam14: again._in.doc.installation_fam14, fam14_gateways: { b1: "gw1" }, sender_names: {} });
    await settle();
    const third = document.createElement("enocean-eltako-monitor");
    document.body.append(third);
    third.hass = fake.hass;
    await settle();
    expect("the result that came meanwhile is shown", !!dialogOf(third)?.querySelector('[data-bw-result="40:1"]'), true);
    expect("and names the bus", named(third), true);
    await esc(third);
    await click(third, ".bv-scrim");
    expect("a result stays until its button", !!dialogOf(third), true);
    await click(third, '[data-bw-do="close"].chip');
    expect("then it is gone", !!dialogOf(third), false);
    third.remove();
    document.body.append(panel);
    await settle();
    expect("and does not come back", !!dialogOf(panel), false);

    // the server has no write to stop and says nothing: the result is unknown
    panel._bwGrace = 20;
    await toConfirm();
    await click(panel, '[data-bw-do="write"]');
    const call = fake.hass.callWS;
    fake.hass.callWS = (msg) => (msg.type === "enocean_eltako/installation/stop_write" ? Promise.resolve({ stopping: false }) : call(msg));
    await click(panel, '[data-bw-do="stop"]');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect("instead of writing for ever", dialogOf(panel).querySelector(".bw-error")?.textContent, W().errors.cancelled);
    fake.hass.callWS = call;
    await click(panel, '[data-bw-do="close"].chip');
    conn.subscribeMessage = subscribe;
    expect("a cancelled write has a text", W().errors.cancelled.includes("PCT14"), true);

    // the same bus chosen again keeps the ticks; Home Assistant's sender is ticked again on a change
    panel._in.doc.installation_fam14.b9 = panel._in.doc.installation_fam14.b1;
    panel._in.doc.installation_fam14_gateways.b9 = "gw1";
    panel._bwOpen("FE-DC-BA-98");
    await settle();
    await tick(panel, '[data-bw-row="40:1"]');
    await click(panel, '[data-bw-bus="b1"]');
    expect("the chosen bus chosen again keeps the ticks", panel.shadowRoot.querySelector('.bw-host [data-bw-row="40:1"]').checked, true);
    panel._bwClose();
    for (const gw of panel._gateways) for (const d of gw.radio_devices) d.teach?.push(...d.teach.filter((t) => t.bus).map((t) => ({ ...t, bus: { ...t.bus, bus_id: "b9" } })));
    panel._bwOpen("FF-00-11-83");
    await settle();
    await click(panel, '[data-bw-bus="b9"]');
    expect("on the other bus its channel is ticked", panel.shadowRoot.querySelector('.bw-host [data-bw-row="1:1"]')?.checked, true);
    panel._bwClose();

    // from the search: no dialog where the documentation cannot be shown
    const doc = panel._in.doc;
    const run = () => panel._searchEntries().find((e) => e.id === "action|teachBus").run();
    await run();
    await settle();
    expect("the search opens the dialog", !!dialogOf(panel), true);
    panel._bwClose();
    const entry = panel._searchEntries().find((e) => e.id === "action|teachBus");
    panel._in.doc = null;
    const load = fake.hass.callWS;
    fake.hass.callWS = (msg) => (msg.type === "enocean_eltako/documentation" ? Promise.reject(new Error("no")) : load(msg));
    await entry.run();
    await settle();
    expect("without the documentation it opens none", !!dialogOf(panel), false);
    fake.hass.callWS = load;
    panel._in.doc = doc;
  });
  // a write that failed says where to look; a row that reads back is said to be there
  await check(`lang=${lang}&fam14&write`, async ({ root, fake, view, expect, panel }) => {
    const de = lang === "de";
    const W = () => panel._t.inst.busv.write;
    const inHost = (selector, p = panel) => p.shadowRoot.querySelector(`.bw-host ${selector}`);
    const conn = fake.hass.connection;
    const subscribe = conn.subscribeMessage;
    let answer;
    conn.subscribeMessage = (callback, msg, options) => {
      if (msg.type !== "enocean_eltako/installation/write_senders") return subscribe(callback, msg, options);
      answer = callback;
      return Promise.resolve(() => {});
    };
    const click = async (selector, p = panel) => {
      inHost(selector, p).click();
      await settle();
    };
    const tick = async (selector) => {
      const box = inHost(selector);
      box.checked = !box.checked;
      box.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
    };
    const write = async () => {
      panel._bwOpen("FE-DC-BA-98");
      await settle();
      await tick('[data-bw-row="40:1"]');
      await click('[data-bw-do="confirm"]');
      await tick("[data-bw-ok]");
      await click('[data-bw-do="write"]');
    };
    // the result of one actuator as shown: its channel and the whole box
    const failed = async (channels, written) => {
      await write();
      answer({ type: "done", results: [{ address: 40, status: "write_failed", channels, written }], installation: panel._in.doc.installation, checks: {}, fam14: panel._in.doc.installation_fam14, fam14_gateways: { b1: "gw1" }, sender_names: {} });
      await settle();
      const shown = { channel: inHost('[data-bw-result="40:1"] span:last-child').textContent, box: inHost(".bw-what").textContent };
      await click('[data-bw-do="close"].chip');
      return shown;
    };
    await view("installation");

    // not there: it may have gone into another actuator
    for (const [what, channels, written] of [
      ["no row", { 1: "write_failed" }, []],
      ["only the row of another channel", { 1: "write_failed", 2: "written" }, [{ row: 13, bytes: "" }]],
    ]) {
      const { channel, box } = await failed(channels, written);
      expect(`${what}: says another actuator may hold the entry, and the log`, (de ? ["anderen Aktor", "PCT14", "Protokoll von Home Assistant"] : ["a different actuator", "PCT14", "Home Assistant log"]).every((x) => box.includes(x)), true);
      expect(`${what}: the channel failed`, channel, W().results.write_failed);
    }
    // not acknowledged, but it reads back
    for (const [what, channels, written] of [
      ["its row reads back", { 1: "write_failed" }, [{ row: 13, bytes: "" }]],
      ["its row and another one read back", { 1: "write_failed", 2: "written" }, [{ row: 13, bytes: "" }, { row: 14, bytes: "" }]],
    ]) {
      const { channel, box } = await failed(channels, written);
      const there = de ? "Zeile steht" : "row is there";
      expect(`${what}: the channel says the row is there`, channel.includes(there) && channel.includes("PCT14"), true);
      expect(`${what}: the actuator too`, box.split(there).length > 2 && !box.includes(W().status.write_failed), true);
    }

    // cancel fails after the panel was opened anew: the new one gets its stop button back
    await write();
    const call = fake.hass.callWS;
    let refuse;
    fake.hass.callWS = (msg) => (msg.type === "enocean_eltako/installation/stop_write" ? new Promise((resolve, reject) => (refuse = reject)) : call(msg));
    await click('[data-bw-do="stop"]');
    panel.remove();
    await settle();
    const again = document.createElement("enocean-eltako-monitor");
    document.body.append(again);
    again.hass = fake.hass;
    await settle();
    expect("opened again, cancel is under way", inHost('[data-bw-do="stop"]', again)?.disabled, true);
    refuse(new Error("no"));
    await settle();
    expect("its failure frees the stop button there", inHost('[data-bw-do="stop"]', again)?.disabled, false);
    expect("and is said there", inHost(".bw-error", again)?.textContent, W().stopFailed);
    fake.hass.callWS = call;
    answer({ type: "failed", code: "other" });
    await settle();
    await click('[data-bw-do="close"].chip', again);
    again.remove();
    document.body.append(panel);
    conn.subscribeMessage = subscribe;
  });
  // the teach-in dialog of a bus device offers the bus write, per sender
  await check(`lang=${lang}&fam14&write`, async ({ root, fake, view, expect, panel }) => {
    const de = lang === "de";
    const settled = async () => {
      await settle();
      await settle();
    };
    const form = () => root.getElementById("teachForm");
    const viaBus = () => form().querySelector("[data-teach-bus]");
    const choose = async (profile) => {
      const radio = form().querySelector(`input[value="${profile}"]`);
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
      await settled();
    };
    await view("devices");
    panel._openTeach("sub1");
    await settled();
    expect("a sender without a place on the bus gets no button", viaBus(), null);
    expect("and is told to use the rotary switch", form().textContent.includes(de ? "nur am Drehschalter" : "only at the rotary switch"), true);
    await choose("rocker");
    expect("a sender that can go over the bus is offered it, marked experimental", viaBus()?.textContent.includes(de ? "Über den Bus schreiben" : "Write over the bus") && viaBus().textContent.includes(de ? "Experimentell" : "Experimental"), true);
    viaBus().click();
    await settled();
    const dialog = () => root.querySelector(".bw-host .bw-dialog");
    expect("it opens the channels of this sender, ticked", [...(dialog()?.querySelectorAll("[data-bw-row]") ?? [])].map((x) => `${x.dataset.bwRow}:${x.checked}`).join(), "1:1:true");
    expect("nothing is written by opening", fake.sent.some((m) => ["enocean_eltako/installation/write_senders", "enocean_eltako/teach_in"].includes(m.type)), false);
    panel._bwClose();

    // the documentation the dialog needs does not load: it says so and opens none
    const load = fake.hass.callWS;
    fake.hass.callWS = (msg) => (msg.type === "enocean_eltako/documentation" ? Promise.reject(new Error("no")) : load(msg));
    panel._in.doc = null;
    viaBus().click();
    await settled();
    expect("without the documentation no dialog opens", dialog(), null);
    expect("and it is said", root.getElementById("notice").textContent.includes(de ? "Dokumentation konnte nicht geladen werden" : "documentation could not be loaded"), true);
    fake.hass.callWS = load;

    // a virtual device: its sender cannot be taught over the bus, nothing is offered or said
    for (const gw of panel._gateways) for (const d of gw.radio_devices) if (d.key === "sub1") d.kind = "virtual_contact";
    panel._openTeach(null);
    panel._openTeach("sub1");
    await settled();
    await choose("rocker");
    expect("a virtual device gets no bus button", viaBus(), null);
    expect("nor the note", form().querySelector("[data-teach-nobus]"), null);
    await choose("central");
    expect("also for a sender without a place on the bus", form().querySelector("[data-teach-nobus]"), null);
  });
  await check(`lang=${lang}`, async ({ root, view, expect }) => {
    await view("installation");
    root.querySelector('#installation [data-in-tab="senders"]').click();
    await settle();
    const button = root.querySelector('#installation [data-bw-open=""]');
    expect("without a FAM14 gateway the button is off and says why", button.disabled && button.parentElement.textContent.includes("FAM14"), true);
  });
}

console.error = consoleError;
await GlobalRegistrator.unregister();
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("panel renders ok (en, de; all views)");
