# Progress

## 2026-12-23 — Product image upload and sidebar photo

Fixed "has been modified after you have opened it" when attaching a product image (Arab Streaming 0.2.24), and made the Selling Product photo fill the form sidebar.

Checked: upload, save and reload through the form on the master; the image streamed to the slave and displays there; attaching a file on either site leaves `modified` unchanged. Deployed to both development sites. No production deployment.

Remaining:

- Push Arab Streaming `develop`; the slave received that commit directly.
- Change the Administrator and sudo passwords.
