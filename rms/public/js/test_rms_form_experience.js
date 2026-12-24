const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  vm = require("node:vm");
const registrations = {};
const documentEvents = {};
const context = {
  window: {
    jQuery: () => ({ on: (events, handler) => (documentEvents[events] = handler) }),
    locals: {
      "POS User Store": { row1: { store: "A" }, row2: { store: "B" } },
    },
  },
  frappe: { ui: { form: { on: (dt, h) => (registrations[dt] = h) } } },
  requestAnimationFrame() {},
  document: {},
  __: (x) => x,
};
vm.createContext(context);
vm.runInContext(
  fs.readFileSync(__dirname + "/rms_form_experience.js", "utf8"),
  context
);
const UX = context.window.RMSFormExperience;
assert.equal(Object.keys(registrations).length, 24);
const registered = {};
const frm = {
  doctype: "POS User",
  doc: { stores: [{ store: "A" }, { store: "B" }] },
  fields_dict: {
    stores: {},
    allowed_brands: {},
    allowed_order_types: {},
    allowed_preparation_areas: {},
  },
  set_query: (name, table, fn) => (registered[table + "." + name] = fn),
};
UX.setupQueries(frm);
assert.equal(
  registered["stores.pos_profile"]({}, "POS User Store", "row1").filters
    .stores[0],
  "A"
);
assert.equal(
  registered["stores.pos_profile"]({}, "POS User Store", "row2").filters
    .stores[0],
  "B",
  "each row uses its own store"
);
assert.equal(
  registered["allowed_preparation_areas.preparation_area"]().filters.kds_only,
  1
);
frm.doc.stores = [{ store: "C" }];
assert.equal(
  registered["allowed_brands.restaurant_brand"]().filters.stores[0],
  "C",
  "scope must follow current document state"
);
const control = (name, required = true, hidden = false, readonly = false) => ({
  df: { fieldname: name, reqd: required, hidden, read_only: readonly },
  wrapper: { getClientRects: () => [{}] },
  get_status: () => (hidden ? "None" : "Write"),
});
const test = {
  doc: { zero: 0, empty: "", rows: [] },
  fields: [
    control("zero"),
    control("empty"),
    control("rows"),
    control("hidden", true, true),
    control("readonly", true, false, true),
  ],
};
assert.deepEqual(
  Array.from(UX.missingFields(test), (c) => c.df.fieldname),
  ["empty", "rows"]
);
assert.equal(
  test.doc.zero,
  0,
  "UX must not normalize or clear business values"
);
console.log(
  "PASS: RMS parent form coverage, per-row scoped links, live scope changes and zero-safe required-field guidance."
);

(async () => {
  const group = {
    doc: { allow_collapse: 0, collapsed_by_default: 1 },
    async set_value(key, value) {
      this.doc[key] = value;
    },
  };
  await registrations["Modifier Group"].allow_collapse(group);
  assert.equal(
    group.doc.collapsed_by_default,
    0,
    "disabling collapse must not leave an impossible hidden default"
  );
  const ingredients = [{ item: "FLOUR", qty: 1 }];
  const product = {
    doc: { with_recipe: 0, recipe: ingredients, additional_recipe: [] },
    async set_value(key, value) {
      this.doc[key] = value;
    },
  };
  let explained = false;
  context.frappe.msgprint = () => {
    explained = true;
  };
  await registrations["Selling Product"].with_recipe(product);
  assert.equal(product.doc.with_recipe, 1);
  assert.equal(
    product.doc.recipe,
    ingredients,
    "turning off a populated recipe must preserve ingredient rows"
  );
  assert.equal(
    explained,
    true,
    "show the user how to disable a populated recipe"
  );
  console.log(
    "PASS: dependent collapse flags and recipe edits preserve a valid configuration without deleting ingredient rows."
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

{
  const layout = (doctype) => {
    const folder = doctype.toLowerCase().replaceAll(" ", "_");
    const { fields } = JSON.parse(
      fs.readFileSync(
        `${__dirname}/../../rms/doctype/${folder}/${folder}.json`,
        "utf8"
      )
    );
    let tab = null;
    const tabs = {};
    for (const field of fields) {
      if (field.fieldtype === "Tab Break") tab = field.fieldname;
      else if (field.fieldtype === "Section Break")
        (tabs[tab] ||= []).push(field);
    }
    return tabs;
  };
  for (const doctype of ["Selling Product", "Store", "POS User"]) {
    const tabs = layout(doctype);
    const names = Object.keys(tabs);
    assert.ok(
      names.length > 1 && names.length <= 4,
      `${doctype} is grouped into a few tabs`
    );
    assert.ok(!names.includes("null"), `${doctype} has no section outside a tab`);
    for (const section of Object.values(tabs).flat())
      assert.ok(
        !section.collapsible,
        `${doctype}: ${section.fieldname} is visible when its tab opens`
      );
  }
  console.log("PASS: large forms use a few tabs with every section visible.");
}
{
  const classes = new Set();
  const wrapper = { classList: { add: (name) => classes.add(name) } };
  const [events, handler] = Object.entries(documentEvents)[0];
  assert.match(events, /form-load/);
  handler({}, { doctype: "Item", wrapper });
  assert.ok(classes.has("rms-form"), "forms of other apps get the same layout");
  console.log("PASS: every form in the system uses the shared layout.");
}
