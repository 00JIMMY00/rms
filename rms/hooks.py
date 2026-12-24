app_name = "rms"
app_title = "RMS"
app_publisher = "RMS Project"
app_description = "Integrated enterprise resource planning"
app_email = ""
app_license = "MIT"
required_apps = ["erpnext", "arab_streaming"]
arab_streaming_connection_target_providers = ["rms.streaming_targets.provide"]
app_logo_url = "/assets/rms/images/rms-mark.svg"
app_home = "/rms"

add_to_apps_screen = [
	{
		"name": "rms",
		"logo": "/assets/rms/images/rms-mark.svg",
		"title": "RMS",
		# Desk routes are validated as Workspaces by the app launcher.
		# Use our entry page so Point of Sale (a Page) is not replaced by a workspace.
		"route": "/rms",
		"sequence_id": 10,
	}
]

app_include_js = [
	"/assets/frappe/node_modules/js-sha256/build/sha256.min.js",
	"/assets/frappe/node_modules/qz-tray/qz-tray.js",
	"/assets/rms/js/local_print.js?v=7",
	"/assets/rms/js/usb_print.js?v=7",
	"/assets/rms/js/rms_reporting.js?v=analytics-5",
	"/assets/rms/js/rms_management_workspace.js?v=studio-10",
	"/assets/rms/js/rms_search.js?v=3",
	"/assets/rms/js/rms_desk.js?v=desk-a-130",
	"/assets/rms/js/rms_form_experience.js?v=forms-12",
	"/assets/rms/js/rms_form_layout.js?v=2",
	"/assets/rms/js/approval_notifications.js?v=5",
]
app_include_css = [
	"/assets/rms/css/rms_desk.css?v=desk-a-20",
	"/assets/rms/css/point_of_sale.css?v=pos-a-119",
	"/assets/rms/css/table_management.css?v=tables-21",
	"/assets/rms/css/rms_management_studio.css?v=studio-20",
	"/assets/rms/css/rms_form_experience.css?v=forms-26",
	"/assets/rms/css/rms_reporting.css?v=analytics-4",
	"/assets/rms/css/rms_shell.css?v=7",
	"/assets/rms/css/rms_search.css?v=2",
]
update_website_context = "rms.interface_preferences.website_context"

website_route_rules = [
	{"from_route": prefix + ("/" + path if path else ""), "to_route": "retail-pos"}
	for prefix in ("/retail-pos", "/retail-pos/<string:register_id>")
	for path in (
		"",
		"invoices",
		"invoices/<any(paid,partial,unpaid,returned):status>",
		"invoices/view/<string:invoice_name>",
		"payments",
		"payments/<any(receive,pay,deposit):mode>",
		"settings",
		"settings/devices",
		"purchasing",
		"purchasing/overview",
		"purchasing/invoices",
		"purchasing/invoices/<string:invoice_name>",
		"purchasing/material-requests",
		"purchasing/new-invoice",
		"purchasing/new-material-request",
		"purchasing/from-request/<string:request_name>",
	)
	if path or "<" in prefix
]

scheduler_events = {"cron": {"* * * * *": ["rms.print_queue.recover", "rms.checkout_queue.recover", "rms.api.pos.recover_queued_closings"]}}

setup_wizard_success = "rms.streaming_policy.ensure_deletion_defaults"
after_migrate = ["rms.receipt_format.install", "rms.api.retail_inventory.install_fields", "arab_streaming.onboarding.install_defaults", "rms.setup.ensure_treasury_fields", "rms.setup.ensure_streaming_reference_roles", "rms.setup.ensure_stock_type_translation", "rms.setup.ensure_pos_roles", "rms.branding.apply_branding", "rms.analytics.install.ensure_analytics", "rms.streaming_policy.ensure_defaults", "rms.streaming_policy.ensure_deletion_defaults", "rms.streaming_targets.install"]
after_install = ["rms.receipt_format.install", "rms.api.retail_documents.install", "rms.api.retail_inventory.install_fields", "rms.setup.ensure_retail_invoice_fields", "arab_streaming.onboarding.install_defaults", "rms.setup.ensure_treasury_fields", "rms.setup.ensure_streaming_reference_roles", "rms.setup.ensure_stock_type_translation", "rms.branding.apply_branding", "rms.streaming_policy.ensure_defaults", "rms.streaming_policy.ensure_deletion_defaults", "rms.streaming_targets.install"]

# Native controllers generate prices, audit journals and print jobs locally.
arab_streaming_local_doctypes = ["Approval Challenge", "Print Dispatch Job", "RMS Sync Event", "RMS Sync Settings", "Item Price", "Loyalty Point Entry", "POS Invoice Merge Log"]
# Optional HRMS/Lending extensions belong to those apps' local installations.
# The RMS release contains ERPNext, Arab Streaming and RMS only.
arab_streaming_local_fields = {
	"POS Return": ["approval_challenge"],
	# A copy of the linked Item's rate, which streams with the Item.
	"Selling Product": ["valuation_rate"],
	"Company": [
		"default_employee_advance_account", "default_expense_claim_payable_account",
		"default_payroll_payable_account", "custom_hr_damage_component",
		"custom_hr_damage_receivable", "custom_hr_internal_enabled",
		"custom_hr_require_payroll_review", "custom_hr_saudi_policy_enabled",
		"custom_hr_sick_deduction_component", "custom_hr_sick_leave_type",
		"collection_offset_logic_based_on", "collection_offset_sequence_for_settlement_collection",
		"collection_offset_sequence_for_standard_asset", "collection_offset_sequence_for_sub_standard_asset",
		"collection_offset_sequence_for_written_off_asset", "days_past_due_threshold",
		"interest_day_count_convention", "irac_provisioning_configuration",
		"loan_classification_ranges", "loan_restructure_limit",
		"min_days_bw_disbursement_first_repayment", "watch_period_post_loan_restructure_in_days",
	],
	"Item Default": [
		"default_receivable_account", "default_suspense_account",
		"default_waiver_account", "default_write_off_account",
	],
	"Customer": ["is_npa"],
}
arab_streaming_branch_resolvers = {"rms_store": "rms.streaming_policy.resolve_branch", "rms_operation_store": "rms.streaming_policy.resolve_operation_branch"}
arab_streaming_managed_branch_routing = True
arab_streaming_after_apply = ["rms.streaming_policy.remember_branch"]
arab_streaming_default_providers = ["rms.streaming_policy.connection_defaults"]

from rms.streaming import doc_events as rms_sync_doc_events

doc_events = {**rms_sync_doc_events, "POS Closing Entry": {
	"on_change": "rms.streaming_closing.capture_native_change",
}, "POS Invoice": {
	"on_change": "rms.streaming_closing.capture_native_change",
	"before_validate": "rms.streaming_closing.preserve_invoice_rounding",
	"before_update_after_submit": "rms.tender_change.write",
}, "Sales Invoice": {
	"validate": "rms.api.retail_credit.preserve_receivable_terms",
	"before_validate": ["rms.streaming_costing.keep_consolidated_payable", "rms.streaming_costing.value_on_master", "rms.pos_rounding.preserve_consolidated_pos_no_rounding", "rms.api.retail_loyalty.preserve_consolidated_loyalty", "rms.stock.prevent_duplicate_return_stock"],
	"before_update_after_submit": "rms.streaming_costing.keep_master_values",
}, "Stock Entry": {
	"before_validate": "rms.streaming_costing.value_on_master",
	"before_update_after_submit": "rms.streaming_costing.keep_master_values",
}}
for _dt in ("Material Request", "Quotation", "Sales Order", "Delivery Note", "Sales Invoice", "Purchase Order", "Purchase Receipt", "Purchase Invoice", "Payment Entry"):
	_events = doc_events.setdefault(_dt, {})
	_existing = _events.get("validate", [])
	_events["validate"] = ([_existing] if isinstance(_existing, str) else list(_existing)) + ["rms.api.retail_documents.validate_document"]

_profile_validators = doc_events.setdefault("POS Profile", {}).get("validate", [])
doc_events["POS Profile"]["validate"] = ([_profile_validators] if isinstance(_profile_validators, str)
	else list(_profile_validators)) + ["rms.api.thermal_print.validate_profile"]

_payment_cancel = doc_events["Payment Entry"].get("before_cancel", [])
doc_events["Payment Entry"]["before_cancel"] = ([_payment_cancel] if isinstance(_payment_cancel, str) else list(_payment_cancel)) + ["rms.api.retail_documents.validate_document"]
doc_events["POS Order"] = {**doc_events.get("POS Order", {}), "on_update": "rms.table_service.finish_reservation"}

_item_update = doc_events.setdefault("Item", {}).get("on_update", [])
doc_events["Item"]["on_update"] = ([_item_update] if isinstance(_item_update, str) else list(_item_update)) + ["rms.rms.doctype.selling_product.selling_product.mirror_item_valuation_rate", "rms.rms.doctype.selling_product.selling_product.mirror_item_barcodes"]

from rms.naming import TITLE_MASTERS as _rms_title_masters

for _doctype in _rms_title_masters:
	doc_events[_doctype] = {
		**doc_events.get(_doctype, {}),
		"autoname": "rms.naming.name_from_title",
		"before_validate": "rms.naming.validate_display_title",
	}

# "*" handlers run after the DocType ones, and RMS loads after Arab Streaming.
doc_events["*"] = {"autoname": "rms.document_ids.autoname"}

extend_doctype_class = {
	"POS Invoice": "rms.pos_rounding.POSInvoiceRoundingMixin",
	"Sales Invoice": "rms.pos_invoice.RetailStockPostingMixin",
}

# Frappe 15 does not implement extend_doctype_class. Use its supported override
# mechanism so recalculation during invoice validation retains the same rounding.
import frappe as _frappe

if int(_frappe.__version__.split(".")[0]) < 16:
	override_doctype_class = {"POS Invoice": "rms.pos_invoice.RMSPOSInvoice", "Sales Invoice": "rms.pos_invoice.RMSConsolidatedSalesInvoice", "POS Closing Entry": "rms.streaming_closing.RMSPOSClosingEntry"}

# Transaction Deletion Record must keep RMS catalog and setup records intact.
company_data_to_be_ignored = [
	"Selling Product",
	"Product Category",
	"Restaurant Brand",
	"Store",
	"Store Menu",
	"Store Brand Assignment",
	"Store Working Hour",
	"Store Order Type Tax",
	"Store User Assignment",
	"Store POS Device",
	"Treasury",
	"Treasury Account",
	"Dining Area",
	"Dining Table",
	"Preparation Area",
	"Modifier Group",
	"Order Type",
	"Order Type Account Mapping",
	"POS User",
	"POS User Store",
	"POS User Brand",
	"POS User Preparation Area",
	"POS User Order Type",
	"Expense Category",
	"RMS Sync Settings",
]

doctype_list_js = {
	"Network Printer Settings": "public/js/network_printer_settings_list.js",
	"Selling Product": "public/js/selling_product_list.js",
}

doctype_js = {
	"Network Printer Settings": "public/js/network_printer_settings.js",
	"Store": "public/js/store_streaming.js",
	"Approval Challenge": "public/js/approval_challenge.js",
	"POS User": "public/js/pos_user.js",
	"POS Closing Entry": "public/js/pos_closing_entry.js",
	"Selling Product": "public/js/selling_product.js",
	"POS Return": "public/js/pos_return.js",
	"Shift Expense": "public/js/shift_expense.js",
}

permission_query_conditions = {
	"Table Reservation": "rms.table_service.reservation_permission_query",
	"Reservation Payment": "rms.reservation_payments.permission_query",
	"POS Return": "rms.api.pos.get_pos_return_permission_query",
	"Shift Expense": "rms.api.pos.get_shift_expense_permission_query",
	"Approval Challenge": "rms.api.pos.get_approval_challenge_permission_query",
	"Print Dispatch Job": "rms.api.printing.get_print_dispatch_job_permission_query",
}

has_permission = {
	"Table Reservation": "rms.table_service.reservation_has_permission",
	"Reservation Payment": "rms.table_service.reservation_has_permission",
	"POS Return": "rms.api.pos.has_pos_return_permission",
	"Shift Expense": "rms.api.pos.has_shift_expense_permission",
	"Approval Challenge": "rms.api.pos.has_approval_challenge_permission",
	"Print Dispatch Job": "rms.api.printing.has_print_dispatch_job_permission",
}


auth_hooks = ["rms.cashier_access.guard_request"]
