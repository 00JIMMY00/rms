const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const listeners = {};
const calls = [];
let modal = false;
const context = {
  window: {},
  document: {
    addEventListener: (name, handler) => (listeners[name] = handler),
    querySelector: () => modal,
    body: { classList: { contains: () => true } },
    documentElement: { dir: "ltr" },
  },
  __: (text, values = []) => text.replace("{0}", values[0]),
  frappe: {
    boot: { user: { can_read: ["Item", "Store"], can_create: ["Item"], all_reports: {} } },
    utils: {},
    search: {
      utils: {
        get_recent_pages: () => [
          { route: ["Form", "Item", "A-1"], value: "A-1" },
          { route: ["Form", "Item", "A-1"], value: "A-1" },
          { route: ["List", "Item"], value: "<b>Item</b> List" },
        ],
      },
    },
    xcall: async (method, args) => {
      calls.push([method, args]);
      if (method.endsWith("global_search.search"))
        return [
          { doctype: "Item", name: "A-1", content: "Item Name : Oreo ||| Name : A-1" },
          { doctype: "Sales Invoice", name: "S-1", content: "Customer Name : Walk-in ||| Total : 5" },
        ];
      return [{ name: "A-1", item_name: "Oreo" }];
    },
  },
};
vm.runInNewContext(fs.readFileSync(__dirname + "/rms_search.js", "utf8"), context);
const search = context.window.RMSSearch;
const plain = (value) => JSON.parse(JSON.stringify(value));

(async () => {
  assert.deepEqual(plain(search.recents().map((item) => item.label)), ["A-1", "Item List"], "repeated pages appear once, without markup");
  assert.deepEqual(plain(search.lists("").map((item) => item.route[1])), ["Item", "Store"], "only readable lists");
  assert.deepEqual(plain(search.actions("").map((item) => item.label)), ["New Item"], "only records the user may create");
  search.render = () => {};
  await search.searchDocuments("ore");
  assert.deepEqual(
    plain(search.documents),
    [
      { label: "Oreo", hint: "Item · A-1", route: ["Form", "Item", "A-1"] },
      { label: "Walk-in", hint: "Sales Invoice · S-1", route: ["Form", "Sales Invoice", "S-1"] },
    ],
    "one row per record, shown by name"
  );
  assert.ok(calls.every(([, args]) => !["Customer", "Supplier"].includes(args.doctype)), "unreadable doctypes are not queried");
  assert.equal(search.recents()[0].label, "Oreo", "recent records use the loaded name");

  const first = search.searchDocuments("ore");
  search.sequence++;
  search.documents = ["newer"];
  await first;
  assert.deepEqual(plain(search.documents), ["newer"], "a late reply must not replace newer results");
  const lists = [{ label: "Store", route: ["List", "Store"] }, { label: "Opportunity Lost Reason", route: ["List", "x"] }];
  assert.deepEqual(plain(search.closest(lists, "ore").map((item) => item.label)), ["Store"]);
  assert.equal(search.closest(lists, "zz").length, 2, "scattered matches remain when nothing contains the words");

  let opened = 0;
  search.open = () => opened++;
  const press = (extra) => {
    let stopped = false;
    listeners.keydown({ key: "k", ctrlKey: true, target: {}, preventDefault() {}, stopImmediatePropagation: () => (stopped = true), ...extra });
    return stopped;
  };
  assert.ok(press()); assert.ok(press({ key: "g" }));
  assert.ok(!press({ target: { closest: () => true } }), "text editors keep Ctrl+K");
  modal = true;
  assert.ok(!press(), "an open dialog keeps its own keys");
  assert.equal(opened, 2);
  console.log("PASS: search permissions, record names, late replies, close matches and shortcuts.");
})().catch((error) => { console.error(error); process.exit(1); });
