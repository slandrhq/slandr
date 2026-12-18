# Slandr Extension Exception

**Version 1.4**

## Purpose

This is an additional permission under section 7 of GNU AGPL version 3. Each copyright holder who applies this Exception grants the following permissions directly to every recipient for material that holder owns or is authorized to license on these terms. Candr Software LLC maintains Slandr and makes this grant for rights it controls. Each contributor who expressly submits material under the AGPL with this identified Exception makes the same grant for that material. Nothing here authorizes a change to another holder's grant.

## 1. Definitions

Slandr means the server, web client and other Slandr code identified in a release as covered by the AGPL and this Exception. The Public Interface comprises only items expressly designated in that release's archived interface/manifest.json and versioned documentation incorporated there. Categories include REST and its authentication mechanisms, real-time events, webhooks, the Plugin API and the Theming Interface. The Plugin API comprises the designated server, client and build-time entries and their documented operations. Each designation applies within its recorded version, context and scope. The applicable archived release record controls over a later website or runtime response.

Interface Definitions are the designated separately licensed interface materials described in section 6. An Integration is a separate-process program that communicates with Slandr solely over network protocols through the Public Interface. A Plugin is a module loaded, linked, compiled or rendered through the Plugin API whose interactions with Slandr use only the Public Interface. It may also use independent third-party libraries on their own terms, including a runtime copy Slandr also uses, and its own designated routes, table namespace and cache keys. Shared libraries confer no access rights to Slandr's private state.

A Theme consists solely of permitted data, design-token values and designated assets applied through the Theming Interface. It contains no executable code, embedded scripts or event handlers, including in SVGs, and no styles targeting internal elements or classes. A styling preset or client hook for Plugins does not enlarge the Theme definition. An Independent Work means an Integration, Plugin or Theme that, apart from the combination or interaction permitted here, incorporates or adapts no Slandr material other than Interface Definitions used under their applicable licenses. Build-generated mixing of eligible components does not alter the eligibility of the underlying Plugin. Slandr material in mixed output retains its Slandr license.

## 2. Integrations

To the extent copyright permission is necessary because of the permitted interaction, you may make, modify, run, host and convey an Integration that is an Independent Work on terms authorized by its rights holders, including proprietary terms. That interaction alone creates no obligation under this grant to release the Integration's source. Slandr and its modifications remain subject to the AGPL.

## 3. Plugins

You may load an Independent Work Plugin into Slandr's server process, link it to designated entry points, compile, inline or bundle its client portion into the same files as Slandr, run the combination, make it available over a network and convey it in images, downloads or files delivered to browsers or other clients. This permission extends to combinations that would otherwise require licensing the whole under the AGPL. Any person, including a competing supplier or its customers, may rely on this permission without approval, registration or payment to the maintainer. Obtain the Plugin holder's permission for the acts you undertake.

For obligations under AGPL sections 1, 5, 6 and 13, you may omit eligible Plugin source, separate plugin binaries and materials solely required to build the Plugin. You need not provide materials to reproduce the combined files with that Plugin included. Provide the Corresponding Source for the actual Slandr portion wherever required, including all Slandr modifications, interfaces, inputs and build/install/run scripts required for that portion. Provide a documented build that works with eligible Plugins omitted. Preserve all other applicable AGPL delivery, network offer, installation information and notice obligations and all third-party terms.

When relying on this permission to convey the combination, include the AGPL, this Exception, applicable notices, the release identifier and a component notice identifying the Slandr and Plugin portions, their licenses and the location of required source. A notice accompanying an optimized client bundle or linked from its retained notice may identify those components by name and version. Preserve required legal notices in the interface. Plugin terms must leave recipients free to exercise AGPL rights in Slandr.

## 4. Themes

You may make, use, modify, sell, host and convey a Theme that is an Independent Work under terms authorized by its rights holders, including delivery alongside Slandr to browsers and client applications. This permission relieves the Theme from AGPL obligations arising solely from that combination. Preserve Slandr's applicable license, source and notices. Include this Exception when relying on it for conveyance.

## 5. Limits

Slandr modifications, including changes behind designated entries to support Plugins, remain governed by the AGPL. An extension that copies core implementation, uses private modules, tables, functions, components or class names, or exceeds the Theme definition must find another legal basis for the affected acts. Build-generated inclusion permitted by section 3 preserves the AGPL on embedded core material. Existing independently applicable legal notices remain effective. This Exception supplies no trademark license, new branding obligation, third-party copyright permission or additional patent grant.

## 6. Interface Definitions

The identified interface materials in @slandr/interface and @slandr/plugin, including designated server, client and tailwind entries, may be used on the MIT terms included in their packages. Preserve their license and copyright notices and any identified third-party terms. The AGPL implementation behind an entry point retains its own license. Merely sharing a dependency does not classify it as an AGPL System Library.

## 7. Modified versions and removal

You may remove this additional permission from your copy or portions of it as AGPL section 7 provides. You may extend it to modifications for which you have adequate authority. Identify any fork-specific interface designations separately. Once the permission is removed from material, obtain another sufficient basis for a combined distribution requiring permission for that material. Removal from one copy leaves prior authorized grants for other copies intact.

## 8. Changes

Archive the interface manifest and incorporated documentation with each release. A later designation, change or removal applies according to that later release's record. It does not withdraw permissions already granted for an earlier version. A designation or version increment alone cannot expand copyright permission for another holder's material. A broader exception for existing contributed code requires adequate authorization from the affected holders. API designation supplies no warranty of compatibility, continued support or security.
