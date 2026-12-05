# RMS operations

## Connect a Store

1. Deploy matching RMS code on both sites. On the Master, choose **Master** in the first-run wizard and complete native ERPNext company setup. Successful setup enables the Master streaming engine.
2. Create or select an enabled Store on the Master and issue an enabled Instance Key whose user can see it. RMS prepares the Store’s Branch routing identity automatically. A Store already paired to another Slave is excluded from discovery.
3. As Administrator on a fresh Slave with no company or peer connection, choose **Slave**. Enter the Master’s HTTPS URL and the Instance Key’s Access Key and Secret. Select **Test connection and load Stores**, choose the Store, enter the Slave’s public HTTPS URL and start synchronization.
4. The Master’s published policy must allow inbound Company, Store and Branch. The initial copy selects setup and reference data and excludes financial history. The wizard completes after the full Company arrives and the Store matches its company and branch.
5. After an interrupted copy, use **Resume synchronization**. RMS keeps the resume identity in site configuration and the encrypted Secret in Master Instance. If the schema changed, start a new snapshot because resuming reuses the original payload.

[Wizard implementation](../rms/onboarding.py) · [Store discovery and pairing](../rms/streaming_targets.py)

## Streaming ownership

| Data | Default behavior |
| --- | --- |
| Company, accounts, products, menus, prices and store configuration | The Master publishes shared definitions to Slaves. |
| Operational and financial documents | A Slave sends its branch’s activity to the Master, including POS orders, reservations and the ERPNext transactions covered by policy. |
| Customer, Contact, Address, Customer Group and Industry Type | Both peers can create and update these shared records. |
| Ledger rows, approval challenges, print jobs and the RMS local sync journal | Ledgers derive from their source transactions. Challenges, jobs and the journal stay local. |

RMS seeds defaults during installation and migration. A connected site can have operator changes or a published policy. Check its active rules for password handling, permissions and copy scope. The November 2026 audit covered a single Master/Slave pair, including offline recovery and ledger comparisons. Multi-Slave relay, independent action restrictions in each direction of a shared rule, and fleet load still need verification for the deployed engine version.

[Default rules and branch resolution](../rms/streaming_policy.py) · [Field exclusions and integration hooks](../rms/hooks.py) · [Replay and closing](../rms/streaming_closing.py)

## POS and back office

- **Store selection** combines user assignments with branch ownership. The Master excludes Slave-operated Stores and their replicated sessions from local till checks. A Slave operates its paired Store. [Branch selection tests](../rms/api/test_pos_branch_selection.py)
- **Orders and payment.** Order IDs use the Store code, local creation date and a daily sequence. Item-based guest checks can settle and print separately. The order stays open for unpaid checks. The Restaurant Brand controls rounding of the payable total. [Order naming](../rms/order_naming.py) · [Guest checks and checkout](../rms/api/pos.py) · [Rounding](../rms/pos_rounding.py)
- **Menu configuration.** A Selling Product can override a shared modifier group’s selection requirements for that product. Check its configuration when a choice is required on one item and optional on another. [Selling Product validation](../rms/rms/doctype/selling_product/selling_product.py)
- **Approvals.** Discount, void, return and expense workflows depend on the operation and the operator’s permissions. Check the server-side approval flow when changing cashier controls. [Approval logic](../rms/pos_operation_approval.py) · [POS API](../rms/api/pos.py)
- **Management and reporting.** Use the shipped workspace and report definitions for current navigation and calculations. Demo menus and prices come from an explicitly invoked seed that takes an image manifest. [Management workspace](../rms/rms/workspace/management/management.json) · [Reports](../rms/rms/report) · [Demo seed](../rms/demo.py)

## Thermal printing

Register each printer in **Print Device**. For **Network Socket**, use its reserved LAN address and raw TCP port (usually 9100). Enable ESC/POS status checks only on models that answer both real-time status and buffered paper-status commands. The XP-80 on the development LAN answered both. Choose the printable dot width from the printer self-test. The conservative XP-80 profile uses 512 dots. [Xprinter programming manuals](https://www.xprintertech.com/download/xp-80c)

For **System Queue**, enter the name of the CUPS queue that accepts raw ESC/POS from the bench host. Install the CUPS client development headers (`libcups2-dev` on Debian or Ubuntu) and install the RMS `cups` extra with `./env/bin/pip install -e 'apps/rms[cups]'` from the bench root. The print worker uses the bench user's default CUPS server and submits the receipt bytes through PyCUPS. [PyCUPS build dependencies](https://github.com/OpenPrinting/pycups/blob/master/README)

On the branch bench, merge the following entry into the existing `workers` object in `sites/common_site_config.json`.

```json
{
  "rms_print": {"timeout": 300, "background_workers": 2},
  "rms_checkout": {"timeout": 300, "background_workers": 1}
}
```

From the branch bench directory, supervise two `bench rms-print-worker` processes and one `bench rms-checkout-worker` process. The print workers preload the renderer. The checkout worker adds 5 to Frappe's normal process niceness on Linux, giving the print workers higher CPU priority when they compete for CPU time. Bind general-purpose workers to `short,default,long` so the dedicated workers handle `rms_print` and `rms_checkout`. On a Supervisor-managed bench, apply these commands in the worker configuration. Restart the workers after upgrading RMS or the rendering libraries. Keep the Frappe scheduler enabled to recover committed jobs after a worker interruption. Keep the database and workers on a host with private connectivity to the printer. Install DejaVu Sans regular/bold and Pillow with RAQM support. Run `bench --site SITE migrate` and build the retail client with `npm --prefix retail_pos run build` from the RMS application directory. [Frappe custom queues](https://docs.frappe.io/framework/user/en/api/background_jobs)

Choose **Receipt Printer** on the POS Profile. **Print Receipt After Payment** enables automatic receipt printing. For retail F4 and automatic receipts using a Print Device, the register queues printing and invoice saving together. The receipt shows a pending-invoice reference, and the register clears the cart on invoice success even if the printer is still processing it. For a browser printer, saving follows the browser print dialog. The restaurant payment workflow dispatches its receipt after payment. Set **Has Printer** and **Print Device** on each Preparation Area that sends kitchen tickets. Use the same device for both roles when they share a printer. Reload open registers after changing their printer assignment.

Select an enabled POS Invoice HTML/Jinja format in **POS Profile → Print Format**. An empty selection uses **RMS XP80 Thermal Receipt**. Edit the selected **Print Format** to change the HTML/Jinja or Custom CSS for POS sale and return receipts. The supplied template uses the image from Letter Head **we**. Saving affects newly requested originals. Each job preserves its rendered content and logo for retries and copies.

**Print Dispatch Queue** shows the latest 100 matching jobs. Open a job for its timestamps and attempt history, or use **View slip** for its frozen thermal image. Use **Retry** for a definite failure. **Check printer** means output may already exist. Inspect the paper before choosing **Print copy**. For System Queue, **Sent to printer** means CUPS accepted the job.

To commission a register, send a marked bilingual sample and inspect the last line and cut on paper. Submit two slips together, then open their job records to verify FIFO sequence and separate receipts. A paper-status reply acknowledges processing by the printer interface. It cannot certify that a customer received the slip.
