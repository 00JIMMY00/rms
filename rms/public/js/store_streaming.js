frappe.ui.form.on('Store', {
	setup(frm) {
		frm.set_query('treasury', 'pos_devices', () => ({
			filters: { store: frm.doc.name, treasury_type: 'Cashier Drawer', enabled: 1 },
		}));
	},
	refresh(frm) {
		show_device_links(frm);
		const field = frm.fields_dict.streaming_connection;
		if (!field) return;
		const data = frm.doc.__onload?.rms_streaming_connection;
		if (!data) { field.$wrapper.empty(); return; }
		const esc = frappe.utils.escape_html, peer = data.peer;
		const value = peer ? `<a href="/app/${frappe.router.slug(data.doctype)}/${encodeURIComponent(peer.name)}">${esc(peer.domain || peer.name)}</a> · ${esc(__(peer.connection_status))}` : esc(__('No Slave is connected to this Store. Select this Store when connecting a Slave.'));
		field.$wrapper.html(`<label class="control-label">${__('Streaming connection')}</label><p>${value}</p>`);
	}
});

// Cashiers sell on the Store's own site, so links use the connected Slave's address.
function device_link_base(frm) {
	const data = frm.doc.__onload?.rms_streaming_connection;
	const domain = data?.doctype === 'Slave Instance' ? data.peer?.domain : '';
	if (!domain) return window.location.origin;
	return (/^https?:\/\//.test(domain) ? domain : `https://${domain}`).replace(/\/+$/, '');
}

function show_device_links(frm) {
	const field = frm.fields_dict.pos_device_links;
	if (!field) return;
	const esc = frappe.utils.escape_html, base = device_link_base(frm);
	const rows = (frm.doc.pos_devices || []).filter(row => row.enabled && row.register_id && !row.__islocal);
	if (!rows.length) {
		field.$wrapper.html(`<p class="text-muted">${__('Save the Store to get a link for each device.')}</p>`);
		return;
	}
	field.$wrapper.html(`<label class="control-label">${__('Device links')}</label>` + rows.map(row => {
		const link = `${base}/retail-pos/${encodeURIComponent(row.register_id)}`;
		return `<div class="flex align-center" style="gap: 8px; margin-bottom: 8px; flex-wrap: wrap">
			<strong>${esc(row.device_name)}</strong>
			<a href="${esc(link)}" target="_blank" rel="noopener" dir="ltr">${esc(link)}</a>
			<button type="button" class="btn btn-default btn-xs" data-link="${esc(link)}">${__('Copy link')}</button>
		</div>`;
	}).join(''));
	field.$wrapper.find('[data-link]').on('click', event => frappe.utils.copy_to_clipboard(event.currentTarget.dataset.link));
}
