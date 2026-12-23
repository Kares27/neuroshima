import { NEUROSHIMA } from "../config.js";
import { NeuroshimaRosterSheet, prepareMemberProfile, resolveMember } from "./actor-sheet-base.js";

const label = key => game.i18n.localize(`NEUROSHIMA.Group.${key}`);
const stock = item => item?._source?.system?.quantity ?? item?.system?.quantity ?? 1;

/** Create a separate stack, then debit the group only after the recipient accepts it. */
async function giveItem(group, recipient, item, amount) {
  const available = stock(item);
  const data = item.toObject();
  delete data._id;
  delete data.folder;
  if (data.flags?.neuroshima) delete data.flags.neuroshima.containerId;
  if ("quantity" in data.system) data.system.quantity = amount;
  if ("equipped" in data.system) data.system.equipped = false;
  if (item.type === "weapon") {
    data.system.magazine = "";
    data.system.directAmmo = "";
  }
  const [created] = await recipient.createEmbeddedDocuments("Item", [data], { neuroshimaGroupTransfer: true });
  if (!created) throw new Error(label("GiveFailed"));
  try {
    if (group.items.get(item.id) !== item || stock(item) !== available) throw new Error(label("GiveChanged"));
    if (amount === available) {
      await item.delete();
      if (group.items.has(item.id)) throw new Error(label("GiveFailed"));
    } else {
      await item.update({ "system.quantity": available - amount });
      if (stock(item) !== available - amount) throw new Error(label("GiveFailed"));
    }
  } catch (error) {
    await created.delete();
    throw error;
  }
  return created;
}

/** Persistent party with its own inventory, fame and faction relations. */
export class NeuroshimaGroupSheet extends NeuroshimaRosterSheet {
  static DEFAULT_OPTIONS = {
    classes: ["neuroshima", "sheet", "actor", "actor-group"],
    position: { width: 690, height: 630 },
    window: { title: "NEUROSHIMA.Sheet.ActorGroup", resizable: true },
    actions: {
      placeMembers() {
        return this._placeMembers(this.document.system.members.map(actorUuid => ({ actorUuid, count: 1 })));
      },
      removeMember(event, target) {
        if (!this.isEditable || !this.document.isOwner) return;
        const members = this.document.system.members.filter(uuid => uuid !== target.dataset.id);
        return this.document.update({ "system.members": members });
      },
      async addReputation() {
        if (!this.isEditable || !this.document.isOwner) return;
        const [item] = await this.document.createEmbeddedDocuments("Item", [{
          type: "reputation", name: game.i18n.localize("TYPES.Item.reputation")
        }]);
        return item?.sheet.render(true);
      },
      rollReputation: this.prototype._onRollReputation,
      sortReputationItems: this.prototype._onSortReputationItems,
      rollReputationItem: this.prototype._onRollReputationItem
    }
  };

  static PARTS = {
    group: { template: "systems/neuroshima/templates/actors/group/group-sheet.hbs", scrollable: [".roster-list"] }
  };

  static TABS = {
    primary: {
      initial: "members",
      tabs: ["members", "inventory", "reputation", "description"].map(id => ({ id, group: "primary" }))
    }
  };

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    if (context.isLimitedView) return context;
    const { actor, system, editable } = context;
    context.canDeploy = editable && game.user.isGM;
    context.members = await Promise.all(system.members.map(async uuid => {
      const member = await resolveMember(uuid);
      const profile = prepareMemberProfile(member, { id: uuid, uuid });
      profile.typeLabel = member ? game.i18n.localize(`TYPES.Actor.${member.type}`) : "";
      if (context.showWeight && profile.showHP && member.system.encumbrance?.enabled) {
        profile.load = member.system.encumbrance;
      }
      return profile;
    }));
    context.carriers = context.members.filter(member => member.canOpen);
    const items = actor.items.filter(item => item.type === "reputation").map(item => ({
      id: item.id, name: item.name, type: item.type, img: item.img, system: item.system,
      effects: item.effects, sort: item.sort
    })).sort((a, b) => a.sort - b.sort);
    this._prepareReputation(context, items);
    return context;
  }

  async _onDropActor(event, data) {
    if (!this.isEditable || !this.document.isOwner || !data?.uuid) return;
    const actor = await resolveMember(data.uuid);
    if (!actor) return ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Group.DropMembers"));
    const { members } = this.document.system;
    if (members.includes(actor.uuid)) return ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Group.Duplicate"));
    this.tabGroups.primary = "members";
    return this.document.update({ "system.members": [...members, actor.uuid] });
  }

  _onDragOver(event) {
    const card = event.target.closest("[data-recipient]");
    if (!card || card.classList.contains("transfer-target")) return;
    card.classList.add("transfer-target");
    card.addEventListener("dragleave", () => card.classList.remove("transfer-target"), { once: true });
  }

  async _onDropItem(event, data) {
    const card = event?.target?.closest("[data-recipient]");
    if (!card) return super._onDropItem(event, data);
    card.classList.remove("transfer-target");
    if (this._givingItem || !this.isEditable || !this.document.isOwner) return;
    this._givingItem = true;
    try {
      const group = this.document;
      const uuid = card.dataset.recipient;
      const source = data.documentName === "Item" ? data : await CONFIG.Item.documentClass.fromDropData(data);
      const item = group.items.get(source?.id);
      if (!item || source.uuid !== item.uuid || !NEUROSHIMA.lootTypes.includes(item.type)) {
        return ui.notifications.warn(label("GiveSource"));
      }
      const recipient = await resolveMember(uuid);
      if (!group.system.members.includes(uuid) || !recipient?.isOwner || recipient.inCompendium) {
        return ui.notifications.warn(label("GiveDenied"));
      }
      const max = stock(item);
      if (!Number.isSafeInteger(max) || max < 1) return ui.notifications.warn(label("GiveChanged"));
      const escape = foundry.utils.escapeHTML;
      const amount = await foundry.applications.api.DialogV2.prompt({
        window: { title: label("GiveTitle") },
        content: `<p><b>${escape(item.name)}</b> → ${escape(recipient.name)}</p>
          <div class="form-group"><label for="give-count">${game.i18n.localize("NEUROSHIMA.Items.Fields.Quantity")} (1–${max})</label>
          <input id="give-count" type="number" name="amount" min="1" max="${max}" step="1" value="1" required autofocus></div>`,
        ok: { label: label("Give"), callback: (_, button) => button.form.elements.amount.valueAsNumber },
        rejectClose: false
      });
      if (amount == null || amount === false) return;
      const target = await resolveMember(uuid);
      if (!group.isOwner || !group.system.members.includes(uuid) || !target?.isOwner || target.inCompendium) {
        return ui.notifications.warn(label("GiveDenied"));
      }
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > max || group.items.get(item.id) !== item || stock(item) !== max) {
        return ui.notifications.warn(label("GiveChanged"));
      }
      return await giveItem(group, target, item, amount);
    } catch (error) {
      console.error(error);
      ui.notifications.error(label("GiveFailed"));
    } finally {
      this._givingItem = false;
    }
  }

  async _onChangeForm(formConfig, event) {
    const input = event.target;
    const id = input.dataset?.reputationId;
    if (!id) return super._onChangeForm(formConfig, event);
    if (!this.isEditable || !this.document.isOwner) return;
    const item = this.document.items.get(id);
    if (item?.type !== "reputation") return;
    const value = input.valueAsNumber;
    if (!Number.isSafeInteger(value) || !input.validity.valid) {
      input.value = item.system.value;
      return;
    }
    return item.update({ "system.value": value });
  }
}
