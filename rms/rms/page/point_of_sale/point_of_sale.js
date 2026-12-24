// ERPNext ships a Page with this name. RMS keeps its own so that old links and
// bookmarks open the retail till instead of the ERPNext register.
frappe.pages["point-of-sale"].on_page_load = () => window.location.replace("/retail-pos");
