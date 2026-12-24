# IntuneSettingsCatalogData

Nightly fetch of the full Microsoft Intune Settings Catalog from Microsoft Graph (beta API). Data is published as GitHub Release assets for consumption by downstream tools.

## Release Assets

| File | Size | Description |
|------|------|-------------|
| `settings.json` | ~65 MB | All setting definitions (polymorphic — choice, simple, group, etc.) |
| `categories.json` | ~561 KB | Category hierarchy with parent/child relationships |
| `last-updated.json` | ~60 B | ISO timestamp + schema version of the settings and categories |
| `names.json` | ~95 KB | Readable names for Microsoft IDs, for example Entra roles and apps |

**Download (no auth required):**

```
https://github.com/royklo/IntuneSettingsCatalogData/releases/latest/download/settings.json
https://github.com/royklo/IntuneSettingsCatalogData/releases/latest/download/categories.json
https://github.com/royklo/IntuneSettingsCatalogData/releases/latest/download/last-updated.json
https://github.com/royklo/IntuneSettingsCatalogData/releases/latest/download/names.json
```

## How It Works

A GitHub Actions workflow runs daily at 06:00 UTC:
1. Authenticates with Microsoft Graph via Azure AD service principal
2. Fetches all configuration settings and categories (including orphan categories)
3. Compares with previous data — skips release if unchanged
4. Publishes assets to a rolling `latest` release + a dated tag (`vYYYY-MM-DD`)

## Names

`names.json` turns an ID into a name. IDs are lowercase and sorted:

```json
{ "schemaVersion": 1, "roles": { "62e90394-69f5-4237-9190-012177145e10": "Global Administrator" }, "apps": {}, "passkeys": {}, "guestUserTypes": {}, "deviceClasses": {} }
```

- **Look an ID up in all sections.** A Conditional Access policy, for example, also lists the guest user types as roles.
- **Two IDs can have the same name**, for example two versions of a security key. Compare IDs, not names.
- **Updated daily** after the settings, without changing `last-updated.json`.
- **A name that is published stays.** New IDs are added. If a source gives another name, or an ID disappears, nothing changes in the file.
- **To correct a name**, change it in `data/names.json`.
- **A source that looks broken is skipped** as a whole.

The same job checks whether Microsoft added or removed something in Conditional Access. Everything that needs a look is reported once, in an issue with the label `names-check`.

Sources: the [Entra roles](https://learn.microsoft.com/entra/identity/role-based-access-control/permissions-reference), [passkey models](https://learn.microsoft.com/entra/identity/authentication/concept-fido2-hardware-vendor) and [first-party apps](https://learn.microsoft.com/troubleshoot/entra/entra-id/governance/verify-first-party-apps-sign-in) in the Microsoft docs, and [merill/microsoft-info](https://github.com/merill/microsoft-info) (MIT license) for the other apps. Some app names are technical, because that is the only name Microsoft gives them.

## Secrets Required

| Secret | Purpose |
|--------|---------|
| `AZURE_TENANT_ID` | Azure AD tenant ID |
| `AZURE_CLIENT_ID` | Service principal app ID |
| `AZURE_CLIENT_SECRET` | Service principal secret |

The app registration needs `DeviceManagementConfiguration.Read.All` (Application permission).

## Local Development

```bash
npm install
AZURE_TENANT_ID=xxx AZURE_CLIENT_ID=xxx AZURE_CLIENT_SECRET=xxx npm run fetch-settings

# Names: no sign-in needed
npm run fetch-names
npm test
```
