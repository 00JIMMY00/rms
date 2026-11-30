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
