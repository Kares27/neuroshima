import { mergeWithDeletions } from "../helpers/foundry-compat.js";
import { isBeastAbility } from "../helpers/combat-helper.js";
import { buildInstalledMap } from "../helpers/item-helper.js";
import { createAmmoSnapshot } from "../combat/combat.js";

/** Convert actor-owned references to the data used by standalone world items. */
function worldItemSource(item) {
  const data = item.toObject();
  const { system, flags } = data;
  const actor = item.parent;
  delete data._id;
  delete data.folder;
  delete data.ownership;
  if (flags?.neuroshima) {
    delete flags.neuroshima.containerId;
    delete flags.neuroshima.modParentId;
  }
  if (item.type === "weapon") {
    system.magazine = "";
    system.directAmmo = "";
  }
  if (["weapon", "armor"].includes(item.type) && system.mods) {
    system.mods = buildInstalledMap(item, system.mods);
    for (const [id, snapshot] of Object.entries(system.mods)) {
      if (id.startsWith("__")) continue;
      const mod = actor.items.get(id);
      if (mod?.type !== `${item.type}-mod` || snapshot.uuid !== mod.uuid) continue;
      snapshot.itemData = worldItemSource(mod);
      delete snapshot.uuid;
    }
  }
  if (item.type === "magazine") {
    for (const stack of system.contents ?? []) {
      if (!stack.ammoId) continue;
      const ammo = actor.items.get(stack.ammoId);
      if (ammo?.type === "ammo") stack.ammoSnapshot ??= createAmmoSnapshot(ammo);
      stack.ammoId = "";
    }
  }
  if (item.type === "container") {
    const contents = actor.items.filter(child => child.type !== "container"
      && child.getFlag("neuroshima", "containerId") === item.id);
    if (contents.length) system.contents = contents.map(child => ({
      _id: foundry.utils.randomID(), name: child.name, img: child.img, type: child.type,
      quantity: child.system.quantity ?? 1, weight: child.system.weight ?? 0,
      cost: child.system.cost ?? 0, itemData: worldItemSource(child)
    }));
  }
  return data;
}

/** Separate actor copies from same-ID world items before Foundry decides whether to sort or create. */
export class NeuroshimaItemDirectory extends foundry.applications.sidebar.tabs.ItemDirectory {
  _rosterCopies = new WeakSet();

  async _getDroppedEntryFromData(data) {
    const entry = await super._getDroppedEntryFromData(data);
    const roster = ["group", "encounter"].includes(entry?.parent?.type);
    if (!roster && !(isBeastAbility(entry) && entry.parent)) return entry;
    const source = roster ? worldItemSource(entry) : entry.toObject();
    source._id = foundry.utils.randomID();
    // Document#clone retains its original parent in v13, so construct an unsaved world copy.
    const copy = new this.documentClass(source, { parent: null, pack: null, strict: false });
    if (roster) this._rosterCopies.add(copy);
    return copy;
  }

  async _createDroppedEntry(entry, updates = {}) {
    const roster = this._rosterCopies.has(entry);
    if (!roster && !isBeastAbility(entry)) return super._createDroppedEntry(entry, updates);
    const data = mergeWithDeletions(entry.toObject(), updates);
    return this.documentClass.create(data, {
      fromCompendium: entry.inCompendium,
      neuroshimaRosterCopy: roster,
      keepEmbeddedIds: true
    });
  }
}
