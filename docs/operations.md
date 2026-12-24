# RMS operations

## Connect a Store

1. Deploy matching RMS code on both sites. On the Master, choose **Master** in the first-run wizard and complete native ERPNext company setup. Successful setup enables the Master streaming engine.
2. Create or select an enabled Store on the Master and issue an enabled Instance Key whose user can see it. RMS prepares the Store’s Branch routing identity automatically. A Store already paired to another Slave is excluded from discovery.
3. Arab Streaming 0.2.18 or later owns the Store connection wizard and manual branch synchronization. Use **Connect** in the wizard, then **Sync Branch** on the Slave’s Master Instance when ready. Review the Master’s Streaming Rules first. Shared records can span multiple Stores.

[Arab Streaming operations](https://github.com/00JIMMY00/arab_streaming/blob/develop/README.md) · [Store discovery and pairing](../rms/streaming_targets.py)

**Document IDs.** Set each Store's **Abbreviation** on the Master; it reaches the Slave with the Store. Upgrade the Slave before saving it. Documents the Slave creates afterwards are named like `MAADI-PSINV-24122026-0001`. [Naming](../rms/document_ids.py)

## Streaming ownership

| Data | Default behavior |
| --- | --- |
| Company, accounts, products, menus, prices and store configuration | The Master publishes shared definitions to Slaves. |
| Operational and financial documents | A Slave sends its branch’s activity to the Master, including POS orders, reservations and the ERPNext transactions covered by policy. |
| Customer, Contact, Address, Customer Group and Industry Type | Both peers can create and update these shared records. |
| Ledger rows, approval challenges, print jobs and the RMS local sync journal | Ledgers derive from their source transactions. Challenges, jobs and the journal stay local. |

RMS seeds defaults during installation and migration. A connected site can have operator changes or a published policy. Check its active rules for password handling, permissions and copy scope. The November 2026 audit covered a single Master/Slave pair, including offline recovery and ledger comparisons. Multi-Slave relay, independent action restrictions in each direction of a shared rule, and fleet load still need verification for the deployed engine version.

**Stock cost.** Enter **Valuation Rate** on the Master's Selling Product; it reaches every Slave with the Item. Products saved without one before this version need a rate before a branch sells them. After upgrading a connected pair, update the Slave first, then the Master, and on the Master open the Item **Streaming Rule** and copy existing records to each Branch following the rule. The copy sends one Item at a time, about 14 a minute on the development sites. [Costing rules](../rms/streaming_costing.py)

[Default rules and branch resolution](../rms/streaming_policy.py) · [Field exclusions and integration hooks](../rms/hooks.py) · [Replay and closing](../rms/streaming_closing.py)

## POS and back office

- **Store selection** combines user assignments with branch ownership. The Master excludes Slave-operated Stores and their replicated sessions from local till checks. A Slave operates its paired Store. [Branch selection tests](../rms/api/test_pos_branch_selection.py)
- **Orders and payment.** Order IDs use the Store code, local creation date and a daily sequence. Item-based guest checks can settle and print separately. The order stays open for unpaid checks. The Restaurant Brand controls rounding of the payable total. [Order naming](../rms/order_naming.py) · [Guest checks and checkout](../rms/api/pos.py) · [Rounding](../rms/pos_rounding.py)
- **Menu configuration.** A Selling Product can override a shared modifier group’s selection requirements for that product. Check its configuration when a choice is required on one item and optional on another. [Selling Product validation](../rms/rms/doctype/selling_product/selling_product.py)
- **Approvals.** Discount, void, return and expense workflows depend on the operation and the operator’s permissions. Check the server-side approval flow when changing cashier controls. [Approval logic](../rms/pos_operation_approval.py) · [POS API](../rms/api/pos.py)
- **Management and reporting.** Use the shipped workspace and report definitions for current navigation and calculations. Demo menus and prices come from an explicitly invoked seed that takes an image manifest. [Management workspace](../rms/rms/workspace/management/management.json) · [Reports](../rms/rms/report) · [Demo seed](../rms/demo.py)

## Retail POS design rules

Every Retail POS screen follows **Go, See, Do**. A cashier who knows one screen can use the others.

| Zone | Purpose | Rule for new work |
| --- | --- | --- |
| **Go** · sidebar | Reach any page, held orders, settings and the shift. | Add a page to one group in `Rail.tsx`. Keep pages one level deep. Phones show Sell, Invoices and Payments, with the rest under **More**. |
| **See** · middle | Products, a list or a form. | Start the page with `TransactionHeading`. Put search and filters directly above the content. |
| **Do** · bottom end | The one main action, in the same place as **Charge**. | Pass `action` to `TransactionHeading`. Give a page one main action at most. Secondary actions stay in the heading. |

Red is for removing or refunding. Green is for the main action. Use lime for the current page, counts and change due. Touch controls are at least 44 pixels high. Text is available in English and Arabic.

To add a setting, add one entry to a section's `items` in `Settings` (`RegisterTools.tsx`) with a title, a short explanation, search keywords and a control. Use `Segments` for a choice and `Switch` for on or off. The page and the settings search read the same list. Display preferences apply immediately and are saved per cashier in the browser.

[Sidebar](../retail_pos/src/pos/Rail.tsx) · [Page heading and main action](../retail_pos/src/TransactionLayout.tsx) · [Settings](../retail_pos/src/RegisterTools.tsx) · [Colors and sizes](../retail_pos/src/pos/pos.css)

## Thermal printing

Register each receipt or kitchen queue in **Network Printer Settings**. Enter the CUPS server address in **Server IP**, enter its **Port** (normally 631), then select the queue from **Printer Name**. Configure the physical printer’s IP when adding its queue on the CUPS server. Install the CUPS development headers (on Ubuntu, `libcups2-dev`) before installing the bench dependencies. RMS submits rendered ESC/POS receipts through PyCUPS to a queue configured for raw data.

On the branch bench, merge the following entry into the existing `workers` object in `sites/common_site_config.json`.

```json
{
  "rms_print": {"timeout": 300, "background_workers": 2},
  "rms_checkout": {"timeout": 300, "background_workers": 1}
}
```

From the branch bench directory, supervise two `bench rms-print-worker` processes and one `bench rms-checkout-worker` process. The print workers preload the renderer. The checkout worker adds 5 to Frappe's normal process niceness on Linux, giving the print workers higher CPU priority when they compete for CPU time. Bind general-purpose workers to `short,default,long` so the dedicated workers handle `rms_print` and `rms_checkout`. On a Supervisor-managed bench, apply these commands in the worker configuration. Restart the workers after upgrading RMS or the rendering libraries. Keep the Frappe scheduler enabled to recover committed jobs after a worker interruption. Keep the database and workers on a host with private connectivity to the printer. Install DejaVu Sans regular/bold and Pillow with RAQM support. Run `bench --site SITE migrate` and build the retail client with `npm --prefix retail_pos run build` from the RMS application directory. [Frappe custom queues](https://docs.frappe.io/framework/user/en/api/background_jobs)

Choose **Receipt Printer** on the POS Profile. **Print Receipt After Payment** enables automatic receipt printing. F4 opens the next cart immediately. For F4 and automatic receipts using a CUPS queue, the register queues printing and invoice saving together. For browser printing with F4, the cashier selects **Print receipt** to continue checkout through the browser print dialog. The restaurant payment workflow dispatches its receipt after payment. Set **Has Printer** and **Printer** on each Preparation Area that sends kitchen tickets. Use the same device for both roles when they share a printer. Reload open registers after changing their printer assignment.

Select an enabled POS Invoice HTML/Jinja format in **POS Profile → Print Format**. An empty selection uses **RMS XP80 Thermal Receipt**. Edit the selected **Print Format** to change the HTML/Jinja or Custom CSS for POS sale and return receipts. The supplied template uses the image from Letter Head **we**. Set **Receipt bottom spacing (mm)** on the selected Print Format to add blank paper before the cut. Saving affects newly requested originals. Each job preserves its rendered content and logo for retries and copies.

**Print Dispatch Job** shows the printer or queue recorded when the job was sent, alongside the linked printer settings. Open a job to see its connection, dispatch phase, error, timing, and attempt timeline. For server CUPS jobs, use the recorded **CUPS job ID** to find the submission in CUPS. **Print Dispatch Queue** shows the latest 100 matching jobs and offers **View slip** for the frozen thermal image. Use **Retry** for a definite failure. **Check printer** means output may already exist. Inspect the paper before choosing **Print copy**. **Submitted · output unverified** means the job reached the transport. The list checks up to 20 recent CUPS submissions on load and refresh. A paused queue shows **CUPS stopped** and the printer message when CUPS provides one. **CUPS complete · output unverified** records spooler completion for this raw connection.

If CUPS is unreachable before submission, RMS reconnects once and schedules up to two further attempts. The oldest job keeps its place until it succeeds or exhausts those attempts. Once CUPS accepts a job, its job number appears in the dispatch history.

### Locate a delay after submission

On the computer hosting the queue, run `lpstat -v` to confirm the queue name and connection. For workstation USB, use the cashier computer. For server CUPS, use the branch print server. Run `sh tools/cups-timings.sh QUEUE` with `ipptool` installed. This reads up to 20 finished jobs. Times have one-second resolution. A dash means the timestamp was unavailable. Processing ends when CUPS finishes the job, which can precede paper output.

If processing consistently takes four seconds on a socket queue, check for two unanswered two-second SNMP supply queries before the connection to port 9100. On a PPD-based queue with this symptom, a CUPS administrator can disable supply polling with `sudo lpadmin -p QUEUE -o cupsSNMPSupplies=false`. This affects every application using that queue. Send two test slips and check processing times and both cuts. To re-enable polling, use `sudo lpadmin -p QUEUE -o cupsSNMPSupplies=true`.

If jobs spend minutes in RMS before reaching CUPS, check `logs/rms_print.log` and `logs/rms_checkout.log` for queue validation errors. Confirm that the web processes and workers loaded the custom queues above. Check existing jobs before retrying because scheduled recovery can submit them.

### Resume a stopped network queue

For raw POS network queues, configure the queue on its CUPS server with `lpadmin -p QUEUE -o printer-error-policy=abort-job`. A failed transfer then ends that individual CUPS job and subsequent jobs can continue when the printer comes back. [CUPS error policies](https://openprinting.github.io/cups/doc/man-lpadmin.html)

When **Print Dispatch Job** shows **CUPS stopped**, open the job to find the server queue, CUPS job ID, and spooler error. Check the queue on the CUPS server with `lpstat -p QUEUE -l` and list its waiting jobs with `lpstat -W not-completed -o QUEUE`. For a separate CUPS instance, set `CUPS_SERVER` to that instance’s host or Unix socket. A queue using `stop-printer` can keep accepting jobs after a delivery error while holding all further output.

After restoring the printer connection, resume the affected queue with `cupsenable QUEUE`. Check that its existing jobs drain. If back-to-back jobs stop the queue again, hold the later jobs in CUPS and release them one at a time after each handoff. Cashiers can switch to an available workstation USB printer for new sales while the server queue is down. Check the paper and the original CUPS job before printing a copy of a receipt still in the network queue. [CUPS queue controls](https://openprinting.github.io/cups/doc/man-cupsenable.html) · [CUPS error policies](https://openprinting.github.io/cups/doc/admin.html)

On a **Print Dispatch Job**, managers can use **Actions → Reprint** to submit a saved slip again. A waiting original is cancelled before the replacement is delivered. **Actions → Ignore** cancels a waiting CUPS job or drops a queued RMS job while keeping its audit record. If the spooler is actively processing a job, wait and refresh before acting.

To commission a register, send a marked bilingual sample and inspect the last line and cut on paper. Submit two slips together, then open their job records to verify FIFO sequence and separate receipts.

## Treasuries and cashier devices

Set these up on the Master. They stream to the Store's Slave.

1. Create a **Treasury** of type **Main Safe** for the Store, then one **Cashier Drawer** for each cashier computer. Leave the accounts empty to create them automatically.
2. Open the Store's **POS Configuration** tab. Add one row per computer with its drawer. Select a **Server CUPS** printer, or leave the printer empty for USB or the cashier's usual printer.
3. Give each cashier who works at the same time a separate POS Profile under **POS User → Assigned Stores**. The Slave cannot create one automatically.
4. Save, copy each device link and bookmark it on that computer. Links use the connected Slave's address.

Once a Store has a device with a drawer, shifts open only from a device link, and `/retail-pos` without a link ID shows a message instead of the register. It stays open for cashiers who also work in a Store without drawers. This also applies to the restaurant Point of Sale page in Desk. A cashier with an open shift cannot sell from another device. Shifts opened before the devices were added continue on the old accounts until they close.

The first shift on a drawer takes its opening cash from the main safe. Later shifts start from the cash left at the last close. At close, the cashier counts the cash and enters the amount handed to the main safe. A count difference posts to **Cashier Short and Over**.

Cash always posts to the drawer. Other payment methods post to the account on their Mode of Payment, unless the treasury lists a different one. A new payment method therefore needs only its Mode of Payment and POS Profile. Add it while the profile's shifts are closed.

**Drawer Balances**, under Management, shows the cash in every drawer during the day. System Managers see all Stores. Other managers see the Stores they are assigned to, and Stores with no assigned users. If a branch loses its connection, the Master marks its balances as possibly out of date.

Upgrading moves old POS Printer Links rows into the Store when the site has exactly one. With several Stores, the migration prints the rows so you can add them to the right Store.

## USB receipt printer on the cashier computer

Open Retail POS over HTTPS on the computer with the USB cable. In **Settings → Devices & printing**, choose **USB printer (QZ Tray)** and select **Save printer**. A saved Workstation USB assignment already appears as that choice. Switching to USB in this picker applies to the current browser, and saving a network printer ends the browser override. Install QZ Tray and an OS printer queue that supports raw ESC/POS on the cashier computer. [QZ Tray downloads](https://qz.io/download/) · [QZ raw printing setup](https://qz.io/docs/raw)

On each workstation, create its own pair in QZ Tray **Advanced → Site Manager**. Import that workstation's certificate and matching PKCS#8 private key in POS Settings, then select **Save signing pair**. Select **Find printers**, approve and remember the verified identity in QZ Tray, and choose the local printer. The browser profile stores the certificate and a non-exportable signing key. [QZ signing documentation](https://qz.io/docs/signing)

Use **Test print** twice and inspect both slips and cuts. Once the POS has loaded a receipt, the same browser can print it with Frappe temporarily unreachable. Sales and refunds use the POS Profile’s HTML/Jinja print format. Frappe sends its prepared bitmap with the sale or invoice details. The browser freezes that bitmap in its local queue and submits it through QZ Tray.

On `personal2`, the `POS-80-3` USB queue uses `usb-unidir-default=true`. Its CUPS backend previously waited eight seconds for a status reply after each raw receipt. This queue setting disables the USB status backchannel for every application using that queue. USB writes still report transfer errors. To restore bidirectional operation, run `lpadmin -p POS-80-3 -R usb-unidir-default` on the workstation. [CUPS USB backend](https://github.com/OpenPrinting/cups/blob/v2.4.1/backend/usb-libusb.c) · [CUPS queue defaults](https://openprinting.github.io/cups/doc/man-lpadmin.html)

The first launch after the local queue upgrade indexes existing history. If the register asks to update the local print queue, finish any open sales, close older POS tabs, then reopen the register.

The USB **Save and print** shortcut sends the slip to QZ Tray before saving the sale. The slip uses the selected format and includes a **Pending save** label and a checkout reference. If saving later fails, **Retry sale** retries saving without resending a slip that QZ accepted for that cart and pricing.

The receipt dialog shows the print status for that receipt. QZ acceptance appears as **Submitted · output unverified**. Restart QZ Tray to retry a setup failure. If QZ loses contact during submission, inspect the local queue and paper before printing another copy. Legacy server-managed USB jobs remain visible in **Print Dispatch Queue**.

## Browser receipt printing

For existing browser-dialog assignments, open the POS on the cashier computer and use **Test print** or **Print receipt**. The POS loads the saved thermal slip and calls the browser's native print command. Select the installed receipt printer and its 80 mm paper size in the system dialog. The audit status **Print dialog requested** records the browser handoff. Printing and cancelling both return control to the POS.
